"""Congestion-hysteresis, stockout-aware, and crisis-adaptive dark-store router."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG, SKUGraph
from engine.shared.config import (
    CONGESTION_HYSTERESIS_MIN,
    EMERGENCY_STORE_RADIUS_KM,
    MAX_STORE_RADIUS_KM,
    OPERATING_SPEED_DRY_KMH,
    ROAD_DETOUR_FACTOR,
)
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    WorldSnapshot,
)
from engine.shared.geo import road_distance_km

STOCKOUT_FAILOVER_RADIUS_KM = 3.5


@dataclass
class StoreSelectionResult:
    """Routing decision and diagnostics returned by HysteresisStoreRouter."""

    store_id: int
    was_failover: bool
    stockout_detected: bool
    substitutions_applied: Dict[str, str] = field(default_factory=dict)
    bulky_throttled: bool = False
    scarcity_penalty: float = 0.0
    reason: str = "nearest_home_store"


class HysteresisStoreRouter:
    """Dynamic dark-store router with 2.5-minute Braess-herding hysteresis guard."""

    def __init__(
        self,
        sku_graph: Optional[SKUGraph] = None,
        road_detour_factor: float = ROAD_DETOUR_FACTOR,
        hysteresis_min: float = CONGESTION_HYSTERESIS_MIN,
        max_store_radius_km: float = MAX_STORE_RADIUS_KM,
        emergency_store_radius_km: float = EMERGENCY_STORE_RADIUS_KM,
    ) -> None:
        self.sku_graph = sku_graph or SKUGraph()
        self.road_detour_factor = road_detour_factor
        self.hysteresis_min = hysteresis_min
        self.max_store_radius_km = max_store_radius_km
        self.emergency_store_radius_km = emergency_store_radius_km

    @staticmethod
    def _is_obstacle_active(obs: ActiveObstacle, sim_min: Optional[float]) -> bool:
        if not obs.active:
            return False
        if sim_min is None:
            return True
        if obs.end_min is not None and sim_min >= obs.end_min:
            return False
        return sim_min >= obs.start_min

    @staticmethod
    def _obstacle_targets_store(obs: ActiveObstacle, store_id: int) -> bool:
        params = obs.params or {}
        if "store_id" in params and params["store_id"] is not None:
            return int(params["store_id"]) == store_id
        store_ids = params.get("store_ids")
        if store_ids:
            return store_id in [int(sid) for sid in store_ids]
        return True

    def _active_obstacles_of_type(
        self,
        active_obstacles: Sequence[ActiveObstacle],
        obstacle_type: ObstacleType,
        sim_min: Optional[float],
    ) -> List[ActiveObstacle]:
        return [
            obs
            for obs in active_obstacles
            if obs.obstacle_type == obstacle_type and self._is_obstacle_active(obs, sim_min)
        ]

    def _outage_state(
        self,
        store: DarkStoreState,
        outage_obstacles: Sequence[ActiveObstacle],
    ) -> Tuple[bool, bool]:
        """Return (is_severe_outage, has_any_outage_obstacle) for a dark store."""
        if store.shutdown_active or store.active_pickers <= 0:
            return (True, True)
        has_any = False
        for obs in outage_obstacles:
            if not self._obstacle_targets_store(obs, store.store_id):
                continue
            has_any = True
            params = obs.params or {}
            if bool(params.get("full_shutdown", False)):
                return (True, True)
            if float(params.get("capacity_loss_pct", 0.0)) >= 75.0:
                return (True, True)
        return (False, has_any)

    def _compute_scarcity_penalty(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        store_stock: Optional[Dict[str, int]],
        van_delays: Sequence[ActiveObstacle],
        regime: OperationalRegime,
    ) -> float:
        """Compute A-SKU ScarcityPenalty at peak-bound stores during RESTOCK_VAN_DELAY."""
        matching = [
            obs for obs in van_delays if self._obstacle_targets_store(obs, store.store_id)
        ]
        if not matching:
            return 0.0

        a_skus_in_order = [
            sid
            for sid in order.sku_ids
            if (sku := self.sku_graph.get_sku(sid)) is not None and sku.abc_class == "A"
        ]
        is_peak_bound = (
            store.picker_utilization >= 0.65
            or (store.queue_count + store.picking_count) >= max(3, store.active_pickers // 2)
            or regime
            in (
                OperationalRegime.PEAK_SURGE,
                OperationalRegime.RAIN_SURGE,
                OperationalRegime.RAIN_AND_STOCKOUT,
                OperationalRegime.CRISIS_OVERLOAD,
            )
        )

        # Estimate remaining A-SKU buffer depletion (0.25..2.0)
        if store_stock is not None and a_skus_in_order:
            avg_units = sum(max(0, store_stock.get(sid, 0)) for sid in a_skus_in_order) / len(
                a_skus_in_order
            )
            depletion_term = max(0.3, min(2.0, 2.0 * (1.0 - min(avg_units, 60.0) / 60.0) + 0.25))
        elif store_stock is not None and store.low_stock_skus:
            depletion_term = 1.35
        elif a_skus_in_order:
            depletion_term = 1.0
        else:
            depletion_term = 0.65

        peak_mult = 1.4 if is_peak_bound else 0.75
        penalty = 0.0
        for obs in matching:
            delay_min = max(15.0, float((obs.params or {}).get("delay_min", 60.0)))
            severity = max(0.25, float(obs.severity))
            delay_factor = min(3.0, delay_min / 60.0) * severity
            penalty += 1.5 * delay_factor * peak_mult * depletion_term
        return round(penalty, 4)

    def _missing_skus_for_store(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        store_stock: Optional[Dict[str, int]],
        stockout_obstacles: Sequence[ActiveObstacle],
    ) -> Tuple[bool, List[str]]:
        """Detect missing SKUs or explicit stockout signals at a store."""
        missing: List[str] = []
        if store_stock is not None:
            for sid in order.sku_ids:
                if store_stock.get(sid, 0) <= 0:
                    missing.append(sid)
        else:
            low_set = set(store.low_stock_skus)
            if store.stockout_active and low_set:
                missing.extend(sid for sid in order.sku_ids if sid in low_set)
            for obs in stockout_obstacles:
                if not self._obstacle_targets_store(obs, store.store_id):
                    continue
                obs_skus = set((obs.params or {}).get("sku_ids", []))
                if obs_skus:
                    for sid in order.sku_ids:
                        if sid in obs_skus and sid not in missing:
                            missing.append(sid)

        flag_stockout = order.is_stockout_sku and store.store_id == order.nearest_store_id
        stockout_detected = bool(missing) or flag_stockout
        return (stockout_detected, missing)

    def _resolve_substitutions(
        self,
        order: OrderEvent,
        missing_skus: List[str],
        store_stock: Optional[Dict[str, int]],
        max_sub_weight_kg: Optional[float],
    ) -> Tuple[bool, Dict[str, str]]:
        """Attempt O(1) SKU substitution for missing items; return (ok, sub_map)."""
        if not order.accepts_substitution:
            return (False, {})

        subs: Dict[str, str] = {}
        for sid in missing_skus:
            if store_stock is not None:
                best = self.sku_graph.find_best_substitute(
                    sid, store_stock, max_weight_kg=max_sub_weight_kg
                )
            else:
                candidates = [
                    s
                    for s in self.sku_graph.get_substitutes(sid)
                    if max_sub_weight_kg is None or s.weight_kg <= max_sub_weight_kg
                ]
                best = candidates[0] if candidates else None
            if best is None:
                return (False, {})
            subs[sid] = best.sku_id

        # Handle synthetic flag-only stockouts (order.is_stockout_sku=True with empty sku_ids)
        if not missing_skus and order.is_stockout_sku:
            if store_stock is not None:
                fallback = self.sku_graph.find_best_substitute(
                    "sku-milk", store_stock, max_weight_kg=max_sub_weight_kg
                )
                if fallback is None:
                    return (False, {})
                subs["sku-milk"] = fallback.sku_id
            else:
                subs["sku-milk"] = "sku-sub-milk-nandini"

        return (True, subs)

    def _store_score(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        road_speed_kmh: float,
        scarcity_penalty: float,
    ) -> Tuple[float, float]:
        """Compute (total_score_min, road_dist_km) for routing comparison."""
        dist_km = road_distance_km(
            store.x_km,
            store.z_km,
            order.x_km,
            order.z_km,
            detour_factor=self.road_detour_factor,
        )
        queue_min = ((store.queue_count + store.picking_count) * 1.45) / max(
            1, store.active_pickers
        )
        drive_min = (dist_km / max(1.0, road_speed_kmh)) * 60.0
        return (queue_min + drive_min + scarcity_penalty, dist_km)

    def _select_failover_store(
        self,
        order: OrderEvent,
        home_store: DarkStoreState,
        stores: Sequence[DarkStoreState],
        sku_stocks: Optional[Dict[int, Dict[str, int]]],
        outage_obstacles: Sequence[ActiveObstacle],
        stockout_obstacles: Sequence[ActiveObstacle],
        van_delays: Sequence[ActiveObstacle],
        regime: OperationalRegime,
        road_speed_kmh: float,
        radius_km: float,
        max_sub_weight_kg: Optional[float],
    ) -> Optional[Tuple[DarkStoreState, Dict[str, str], float]]:
        """Pick lowest-cost operational store within radius_km (preferring full stock)."""
        best_direct: Optional[Tuple[float, DarkStoreState, float]] = None
        best_with_sub: Optional[Tuple[float, DarkStoreState, Dict[str, str], float]] = None

        for candidate in stores:
            if candidate.store_id == home_store.store_id:
                continue
            severe_outage, _ = self._outage_state(candidate, outage_obstacles)
            if severe_outage:
                continue

            cand_stock = sku_stocks.get(candidate.store_id) if sku_stocks is not None else None
            cand_scarcity = self._compute_scarcity_penalty(
                order, candidate, cand_stock, van_delays, regime
            )
            cand_score, dist_km = self._store_score(
                order, candidate, road_speed_kmh, cand_scarcity
            )
            if dist_km > radius_km:
                continue

            cand_stockout, cand_missing = self._missing_skus_for_store(
                order, candidate, cand_stock, stockout_obstacles
            )
            # Ignore flag-only stockout on alternate store when evaluating failover
            if not cand_missing and not (cand_stock is None and candidate.stockout_active and order.is_stockout_sku):
                if best_direct is None or cand_score < best_direct[0]:
                    best_direct = (cand_score, candidate, cand_scarcity)
                continue

            if cand_missing:
                sub_ok, cand_subs = self._resolve_substitutions(
                    order, cand_missing, cand_stock, max_sub_weight_kg
                )
                if sub_ok and (best_with_sub is None or cand_score < best_with_sub[0]):
                    best_with_sub = (cand_score, candidate, cand_subs, cand_scarcity)

        if best_direct is not None:
            return (best_direct[1], {}, best_direct[2])
        if best_with_sub is not None:
            return (best_with_sub[1], best_with_sub[2], best_with_sub[3])
        return None

    def select_store(
        self,
        order: OrderEvent,
        stores: Sequence[DarkStoreState],
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
        active_obstacles: Sequence[ActiveObstacle] = (),
        regime: OperationalRegime = OperationalRegime.NORMAL,
        road_speed_kmh: float = OPERATING_SPEED_DRY_KMH,
        sim_min: Optional[float] = None,
    ) -> StoreSelectionResult:
        """Select optimal dark store enforcing 2.5m hysteresis, emergency failover, and scarcity."""
        is_crisis = regime == OperationalRegime.CRISIS_OVERLOAD
        bulky_throttled = is_crisis and (
            order.basket_weight_kg > BULKY_WEIGHT_THRESHOLD_KG
            or any(self.sku_graph.is_bulky(sid) for sid in order.sku_ids)
        )
        max_sub_weight_kg = BULKY_WEIGHT_THRESHOLD_KG if is_crisis else None

        if not stores:
            return StoreSelectionResult(
                store_id=order.nearest_store_id,
                was_failover=False,
                stockout_detected=order.is_stockout_sku,
                substitutions_applied={},
                bulky_throttled=bulky_throttled,
                scarcity_penalty=0.0,
                reason="no_stores_available",
            )

        store_map = {s.store_id: s for s in stores}
        home_store = store_map.get(order.nearest_store_id)
        if home_store is None:
            home_store = min(
                stores,
                key=lambda s: road_distance_km(
                    s.x_km, s.z_km, order.x_km, order.z_km, self.road_detour_factor
                ),
            )

        outage_obstacles = self._active_obstacles_of_type(
            active_obstacles, ObstacleType.STORE_PICKER_OUTAGE, sim_min
        )
        stockout_obstacles = self._active_obstacles_of_type(
            active_obstacles, ObstacleType.SKU_STOCKOUT, sim_min
        )
        van_delays = self._active_obstacles_of_type(
            active_obstacles, ObstacleType.RESTOCK_VAN_DELAY, sim_min
        )

        home_stock = sku_stocks.get(home_store.store_id) if sku_stocks is not None else None
        home_scarcity = self._compute_scarcity_penalty(
            order, home_store, home_stock, van_delays, regime
        )
        home_severe_outage, home_any_outage = self._outage_state(home_store, outage_obstacles)
        home_stockout, home_missing = self._missing_skus_for_store(
            order, home_store, home_stock, stockout_obstacles
        )

        # 1. Immediate failover on STORE_PICKER_OUTAGE (shutdown or >=75% loss)
        if home_severe_outage:
            failover = self._select_failover_store(
                order=order,
                home_store=home_store,
                stores=stores,
                sku_stocks=sku_stocks,
                outage_obstacles=outage_obstacles,
                stockout_obstacles=stockout_obstacles,
                van_delays=van_delays,
                regime=regime,
                road_speed_kmh=road_speed_kmh,
                radius_km=self.emergency_store_radius_km,
                max_sub_weight_kg=max_sub_weight_kg,
            )
            if failover is not None:
                alt_store, alt_subs, alt_scarcity = failover
                return StoreSelectionResult(
                    store_id=alt_store.store_id,
                    was_failover=True,
                    stockout_detected=home_stockout,
                    substitutions_applied=alt_subs,
                    bulky_throttled=bulky_throttled,
                    scarcity_penalty=max(home_scarcity, alt_scarcity),
                    reason="immediate_failover_store_picker_outage",
                )
            return StoreSelectionResult(
                store_id=-1,
                was_failover=False,
                stockout_detected=home_stockout,
                substitutions_applied={},
                bulky_throttled=bulky_throttled,
                scarcity_penalty=home_scarcity,
                reason="store_outage_no_failover_in_4km",
            )

        # 2. Stockout handling: O(1) substitution first, else immediate failover
        if home_stockout:
            sub_ok, home_subs = self._resolve_substitutions(
                order, home_missing, home_stock, max_sub_weight_kg
            )
            if sub_ok:
                return StoreSelectionResult(
                    store_id=home_store.store_id,
                    was_failover=False,
                    stockout_detected=True,
                    substitutions_applied=home_subs,
                    bulky_throttled=bulky_throttled,
                    scarcity_penalty=home_scarcity,
                    reason="home_store_sku_substitution",
                )

            failover_radius = (
                self.emergency_store_radius_km
                if (is_crisis or home_any_outage or bool(outage_obstacles))
                else STOCKOUT_FAILOVER_RADIUS_KM
            )
            failover = self._select_failover_store(
                order=order,
                home_store=home_store,
                stores=stores,
                sku_stocks=sku_stocks,
                outage_obstacles=outage_obstacles,
                stockout_obstacles=stockout_obstacles,
                van_delays=van_delays,
                regime=regime,
                road_speed_kmh=road_speed_kmh,
                radius_km=failover_radius,
                max_sub_weight_kg=max_sub_weight_kg,
            )
            if failover is not None:
                alt_store, alt_subs, alt_scarcity = failover
                return StoreSelectionResult(
                    store_id=alt_store.store_id,
                    was_failover=True,
                    stockout_detected=True,
                    substitutions_applied=alt_subs,
                    bulky_throttled=bulky_throttled,
                    scarcity_penalty=max(home_scarcity, alt_scarcity),
                    reason="immediate_failover_sku_stockout",
                )
            return StoreSelectionResult(
                store_id=-1,
                was_failover=False,
                stockout_detected=True,
                substitutions_applied={},
                bulky_throttled=bulky_throttled,
                scarcity_penalty=home_scarcity,
                reason="cancelled_stockout_no_failover",
            )

        # 3. Normal congestion-aware diversion with strict 2.5-min hysteresis & radius cap
        home_score, _ = self._store_score(order, home_store, road_speed_kmh, home_scarcity)
        best_store = home_store
        best_score = home_score
        best_scarcity = home_scarcity

        diversion_radius = (
            self.emergency_store_radius_km
            if (is_crisis or home_any_outage)
            else self.max_store_radius_km
        )
        congested = (
            (home_store.picker_utilization > 0.85 and home_store.queue_count >= 5)
            or home_any_outage
            or home_scarcity >= 1.5
        )
        if congested:
            for candidate in stores:
                if candidate.store_id == home_store.store_id:
                    continue
                cand_severe_outage, _ = self._outage_state(candidate, outage_obstacles)
                if cand_severe_outage:
                    continue
                cand_stock = sku_stocks.get(candidate.store_id) if sku_stocks is not None else None
                cand_stockout, cand_missing = self._missing_skus_for_store(
                    order, candidate, cand_stock, stockout_obstacles
                )
                if cand_stockout or cand_missing:
                    continue
                cand_scarcity = self._compute_scarcity_penalty(
                    order, candidate, cand_stock, van_delays, regime
                )
                cand_score, dist_km = self._store_score(
                    order, candidate, road_speed_kmh, cand_scarcity
                )
                if dist_km > diversion_radius:
                    continue
                if cand_score + self.hysteresis_min < best_score:
                    best_score = cand_score
                    best_store = candidate
                    best_scarcity = cand_scarcity

        was_failover = best_store.store_id != home_store.store_id
        if was_failover:
            reason = "congestion_hysteresis_diversion"
        elif bulky_throttled:
            reason = "home_store_crisis_bulky_throttled"
        else:
            reason = "nearest_home_store"

        return StoreSelectionResult(
            store_id=best_store.store_id,
            was_failover=was_failover,
            stockout_detected=False,
            substitutions_applied={},
            bulky_throttled=bulky_throttled,
            scarcity_penalty=max(home_scarcity, best_scarcity) if was_failover else home_scarcity,
            reason=reason,
        )

    def select_store_for_snapshot(
        self,
        order: OrderEvent,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
        road_speed_kmh: Optional[float] = None,
    ) -> StoreSelectionResult:
        """Convenience wrapper resolving store routing directly from a WorldSnapshot."""
        speed = road_speed_kmh
        if speed is None:
            speed = (
                snapshot.rain_speed_cap_kmh
                if (snapshot.is_raining and snapshot.rain_speed_cap_kmh is not None)
                else OPERATING_SPEED_DRY_KMH
            )
        return self.select_store(
            order=order,
            stores=snapshot.stores,
            sku_stocks=sku_stocks,
            active_obstacles=snapshot.active_obstacles,
            regime=snapshot.regime,
            road_speed_kmh=speed,
            sim_min=snapshot.sim_min,
        )
