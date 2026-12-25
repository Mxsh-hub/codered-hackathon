"""Baseline dispatch policy: Nearest Store + FIFO Picking + 1:1 Nearest Idle Rider + Static ETA."""

from __future__ import annotations

import time
from typing import Any, Dict, List, Optional, Sequence, Tuple

from engine.core.sku_graph import SKUGraph
from engine.core.store_router import StoreSelectionResult
from engine.shared.config import (
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
)
from engine.shared.contracts import (
    ActiveObstacle,
    BatchAssignment,
    DarkStoreState,
    DecomposedETA,
    DispatchPlan,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RepositionCommand,
    RescueCommand,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import BENGALURU_DARK_STORES, euclidean_km, local_km_to_h3, road_distance_km

BASELINE_STATIC_ETA_SPEED_KMH: float = 22.0
BASELINE_STORE_DWELL_MIN: float = 0.65
BASELINE_PICK_PACK_MIN: float = 1.8
BASELINE_HANDOVER_MIN: float = 0.85


def _canonical_stores() -> List[DarkStoreState]:
    """Build default DarkStoreState list from canonical Bengaluru geometry."""
    return [
        DarkStoreState(
            store_id=cfg.store_id,
            code=cfg.code,
            name=cfg.name,
            zone=cfg.zone,
            x_km=cfg.x_km,
            z_km=cfg.z_km,
            lat=cfg.lat,
            lon=cfg.lon,
            h3_cell=cfg.h3_cell,
            pickers_normal=cfg.pickers_normal,
            pickers_peak=cfg.pickers_peak,
            active_pickers=cfg.pickers_normal,
        )
        for cfg in BENGALURU_DARK_STORES
    ]


def _is_obstacle_active(obs: ActiveObstacle, sim_min: float) -> bool:
    """Return True if an ActiveObstacle is currently active at sim_min."""
    if not obs.active or sim_min < obs.start_min:
        return False
    if obs.end_min is not None and sim_min >= obs.end_min:
        return False
    return True


def _obstacle_targets_store(obs: ActiveObstacle, store_id: int) -> bool:
    """Return True if obstacle applies to store_id."""
    params = obs.params or {}
    if params.get("store_id") is not None:
        return int(params["store_id"]) == store_id
    store_ids = params.get("store_ids")
    if store_ids:
        return store_id in [int(sid) for sid in store_ids]
    return True


class BaselinePolicy:
    """
    Industry-standard baseline policy for fair identical-seed A/B comparison.

    Implements:
    - Geographically nearest dark store (cancels stock-out orders with zero swaps/failover)
    - Strict FIFO picking order (oldest ``placed_min`` first)
    - Strict 1:1 nearest currently IDLE rider dispatch (batch cap = 1, no en-route lookahead)
    - Static heuristic checkout ETA (ignores live queues, rain speed caps, and EWMA drift)
    - Mandatory hard safety lookahead (``consec_work_min + est_trip_min <= 118.0``)
    """

    def __init__(
        self,
        detour_factor: float = ROAD_DETOUR_FACTOR,
        static_eta_speed_kmh: float = BASELINE_STATIC_ETA_SPEED_KMH,
        safety_lookahead_cap_min: float = TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
        allow_swaps: bool = False,
    ) -> None:
        """Initialize BaselinePolicy with urban circuity, static ETA, and optional SKU swap flag."""
        self.detour_factor = float(detour_factor)
        self.static_eta_speed_kmh = max(5.0, float(static_eta_speed_kmh))
        self.safety_lookahead_cap_min = float(safety_lookahead_cap_min)
        self.allow_swaps = bool(allow_swaps)
        self._sku_graph: Optional[SKUGraph] = SKUGraph() if self.allow_swaps else None
        self.current_regime: str = OperationalRegime.NORMAL.value

    def _resolve_nearest_store(
        self, order: OrderEvent, stores: Sequence[DarkStoreState]
    ) -> DarkStoreState:
        """Return geographically nearest dark store (honoring explicit nearest_store_id)."""
        store_list = list(stores) if stores else _canonical_stores()
        store_map = {s.store_id: s for s in store_list}
        if (
            "nearest_store_id" in order.model_fields_set
            and order.nearest_store_id in store_map
        ):
            return store_map[order.nearest_store_id]
        return min(
            store_list,
            key=lambda s: euclidean_km(s.x_km, s.z_km, order.x_km, order.z_km),
        )

    @staticmethod
    def _has_store_stockout(
        order: OrderEvent,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]],
    ) -> bool:
        """Check whether assigned store lacks stock for any SKU in the order."""
        if order.is_stockout_sku:
            return True

        if sku_stocks is not None and store.store_id in sku_stocks:
            stock_map = sku_stocks[store.store_id]
            for sku_id in order.sku_ids:
                if stock_map.get(sku_id, 0) <= 0:
                    return True
            return False

        low_set = set(store.low_stock_skus)
        if store.stockout_active and low_set and any(sid in low_set for sid in order.sku_ids):
            return True

        for obs in snapshot.active_obstacles:
            if obs.obstacle_type != ObstacleType.SKU_STOCKOUT:
                continue
            if not _is_obstacle_active(obs, snapshot.sim_min):
                continue
            if not _obstacle_targets_store(obs, store.store_id):
                continue
            obs_skus = set((obs.params or {}).get("sku_ids") or [])
            if obs_skus and any(sid in obs_skus for sid in order.sku_ids):
                return True

        return False

    @staticmethod
    def _effective_safety_speed_kmh(
        snapshot: WorldSnapshot,
        store_h3: str,
        order_h3: str,
    ) -> float:
        """Estimate safe physical travel speed for 118m lookahead using public state only."""
        active_obs = [
            obs for obs in snapshot.active_obstacles if _is_obstacle_active(obs, snapshot.sim_min)
        ]
        is_raining = bool(snapshot.is_raining)
        rain_cap = snapshot.rain_speed_cap_kmh
        for obs in active_obs:
            if obs.obstacle_type == ObstacleType.WEATHER_STORM:
                is_raining = True
                params = obs.params or {}
                if params.get("speed_cap_kmh") is not None:
                    sc = float(params["speed_cap_kmh"])
                else:
                    mm_hr = float(params.get("intensity_mm_hr", 20.0))
                    sc = max(12.0, MAX_SPEED_RAIN_KMH - 0.10 * mm_hr)
                sc = max(5.0, min(MAX_SPEED_RAIN_KMH, sc))
                rain_cap = sc if rain_cap is None else min(rain_cap, sc)

        if is_raining:
            base = rain_cap if rain_cap is not None else OPERATING_SPEED_RAIN_KMH
            speed = max(5.0, min(MAX_SPEED_RAIN_KMH, float(base)))
        else:
            ambient = float(snapshot.metadata.get("ambient_speed_kmh", OPERATING_SPEED_DRY_KMH))
            speed = max(5.0, min(MAX_SPEED_DRY_KMH, ambient))

        # Account for public active ROAD_WATERLOGGING alerts so baseline stays <= 120m safe
        for obs in active_obs:
            if obs.obstacle_type != ObstacleType.ROAD_WATERLOGGING:
                continue
            cells = (obs.params or {}).get("h3_cells") or []
            if not cells or store_h3 in cells or order_h3 in cells:
                w_cap = max(4.0, float((obs.params or {}).get("speed_cap_kmh", 7.0)))
                speed = min(speed, w_cap)

        return max(4.0, speed)

    def evaluate_regime(self, snapshot: WorldSnapshot) -> OperationalRegime:
        """Compute baseline operational regime indicator for snapshot telemetry."""
        active_obs = [
            obs for obs in snapshot.active_obstacles if _is_obstacle_active(obs, snapshot.sim_min)
        ]
        is_raining = bool(snapshot.is_raining) or any(
            obs.obstacle_type == ObstacleType.WEATHER_STORM for obs in active_obs
        )
        has_stockout = any(s.stockout_active for s in snapshot.stores) or any(
            obs.obstacle_type == ObstacleType.SKU_STOCKOUT for obs in active_obs
        )
        if is_raining and has_stockout:
            return OperationalRegime.RAIN_AND_STOCKOUT
        if is_raining:
            return OperationalRegime.RAIN_SURGE
        if has_stockout:
            return OperationalRegime.STOCKOUT_ALERT
        hour = (7.0 + snapshot.sim_min / 60.0) % 24.0
        if (8.0 <= hour < 10.0) or (18.0 <= hour < 21.0):
            return OperationalRegime.PEAK_SURGE
        return OperationalRegime.NORMAL

    def _try_same_store_swaps(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]],
    ) -> Tuple[bool, Dict[str, str]]:
        """Attempt O(1) same-store SKU substitutions when allow_swaps is enabled."""
        if not self.allow_swaps or not order.accepts_substitution:
            return False, {}
        if self._sku_graph is None:
            self._sku_graph = SKUGraph()

        stock_map = sku_stocks.get(store.store_id) if sku_stocks is not None else None
        missing: List[str] = []
        if stock_map is not None:
            for sku_id in order.sku_ids:
                if stock_map.get(sku_id, 0) <= 0:
                    missing.append(sku_id)

        if not missing:
            low_set = set(store.low_stock_skus)
            obs_skus: set[str] = set()
            for obs in snapshot.active_obstacles:
                if obs.obstacle_type != ObstacleType.SKU_STOCKOUT:
                    continue
                if not _is_obstacle_active(obs, snapshot.sim_min):
                    continue
                if not _obstacle_targets_store(obs, store.store_id):
                    continue
                obs_skus.update((obs.params or {}).get("sku_ids") or [])
            missing = [
                sid for sid in order.sku_ids if sid in low_set or sid in obs_skus
            ]

        if not missing and order.is_stockout_sku and order.sku_ids:
            missing = [order.sku_ids[0]]

        if not missing:
            return False, {}

        subs: Dict[str, str] = {}
        for sku_id in missing:
            if stock_map is not None:
                cand = self._sku_graph.find_best_substitute(sku_id, stock_map)
            else:
                cands = self._sku_graph.get_substitutes(sku_id)
                cand = cands[0] if cands else None
            if cand is None:
                return False, {}
            subs[sku_id] = cand.sku_id
        return True, subs

    def route_order(
        self,
        order: OrderEvent,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
    ) -> StoreSelectionResult:
        """Route to nearest store; cancel stock-out orders unless allow_swaps succeeds."""
        nearest_store = self._resolve_nearest_store(order, snapshot.stores)
        if self._has_store_stockout(order, nearest_store, snapshot, sku_stocks):
            swap_ok, subs = self._try_same_store_swaps(
                order, nearest_store, snapshot, sku_stocks
            )
            if swap_ok:
                return StoreSelectionResult(
                    store_id=nearest_store.store_id,
                    was_failover=False,
                    stockout_detected=True,
                    substitutions_applied=subs,
                    bulky_throttled=False,
                    scarcity_penalty=0.0,
                    reason="baseline_same_store_swap",
                )
            return StoreSelectionResult(
                store_id=-1,
                was_failover=False,
                stockout_detected=True,
                substitutions_applied={},
                bulky_throttled=False,
                scarcity_penalty=0.0,
                reason="baseline_cancelled_stockout",
            )
        return StoreSelectionResult(
            store_id=nearest_store.store_id,
            was_failover=False,
            stockout_detected=False,
            substitutions_applied={},
            bulky_throttled=False,
            scarcity_penalty=0.0,
            reason="baseline_nearest_store",
        )

    def quote_checkout(
        self,
        order: OrderEvent,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> DecomposedETA:
        """Compute static naive heuristic ETA matching src/sim/engine.ts baseline."""
        _ = overrides
        nearest_store = self._resolve_nearest_store(order, snapshot.stores)
        routing = self.route_order(order, snapshot, sku_stocks=sku_stocks)

        dist_km = road_distance_km(
            nearest_store.x_km,
            nearest_store.z_km,
            order.x_km,
            order.z_km,
            detour_factor=self.detour_factor,
        )
        transit_min = round((dist_km / self.static_eta_speed_kmh) * 60.0, 3)
        total_min = round(BASELINE_PICK_PACK_MIN + transit_min + BASELINE_HANDOVER_MIN, 2)
        low_min = round(max(1.5, total_min - 1.5), 2)
        high_min = round(total_min + 1.5, 2)

        return DecomposedETA(
            pick_queue_min=0.0,
            pick_pack_min=BASELINE_PICK_PACK_MIN,
            rider_sync_min=0.0,
            transit_min=transit_min,
            handover_min=BASELINE_HANDOVER_MIN,
            residual_adjust_min=0.0,
            total_min=total_min,
            low_min=low_min,
            high_min=high_min,
            assigned_store_id=nearest_store.store_id,
            assigned_store_name=nearest_store.name,
            stockout_detected=routing.stockout_detected,
            substitution_available=False,
            flex_nudge_available=False,
        )

    def prioritize_pick_queue(
        self,
        store_id: int,
        queue: Sequence[OrderEvent],
        state: Optional[WorldSnapshot] = None,
    ) -> List[OrderEvent]:
        """Sort queued store orders strictly FIFO by placed_min."""
        _ = state
        queued = [
            order
            for order in queue
            if order.status == OrderStatus.QUEUED_PICK
            and (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            == store_id
        ]
        queued.sort(key=lambda o: (o.placed_min, o.order_id))
        return queued

    def prioritize_pick_queue_ids(
        self,
        store_id: int,
        orders: Sequence[OrderEvent],
    ) -> List[int]:
        """Return FIFO-ordered QUEUED_PICK order IDs for a store."""
        return [o.order_id for o in self.prioritize_pick_queue(store_id, orders)]

    def compute_repositioning(
        self, sim_time: float, state: WorldSnapshot
    ) -> List[RepositionCommand]:
        """Baseline performs zero proactive fleet repositioning."""
        _ = (sim_time, state)
        return []

    def on_regime_change(self, regime: str) -> None:
        """Record regime transition (Baseline does not adapt dispatch rules)."""
        self.current_regime = regime

    def handle_rider_incident(
        self,
        incident_rider: RiderState,
        affected_orders: List[OrderEvent],
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
    ) -> List[RescueCommand]:
        """Baseline performs no proactive rescue dispatch or express repick."""
        _ = (incident_rider, affected_orders, snapshot, sku_stocks)
        return []

    def solve_dispatch_tick(
        self, sim_time: float, state: WorldSnapshot
    ) -> DispatchPlan:
        """DispatchPolicy protocol adapter delegating to solve_tick."""
        _ = sim_time
        return self.solve_tick(state)

    def solve_tick(
        self,
        snapshot: WorldSnapshot,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> DispatchPlan:
        """Run one 15s Baseline FIFO 1:1 nearest-idle-rider dispatch tick."""
        _ = overrides
        t0 = time.perf_counter()

        stores = list(snapshot.stores) if snapshot.stores else _canonical_stores()
        store_map = {s.store_id: s for s in stores}
        pick_priorities: Dict[int, List[int]] = {}
        for store in stores:
            fifo_ids = self.prioritize_pick_queue_ids(store.store_id, snapshot.active_orders)
            if fifo_ids:
                pick_priorities[store.store_id] = fifo_ids

        packed_orders = [
            o for o in snapshot.active_orders if o.status == OrderStatus.PACKED_WAIT
        ]
        packed_orders.sort(key=lambda o: (o.placed_min, o.order_id))

        idle_riders = [
            r
            for r in snapshot.riders
            if r.status == RiderStatus.IDLE
            and not r.dropped_for_rain
            and r.consec_work_min < self.safety_lookahead_cap_min
        ]

        used_rider_ids: set[int] = set()
        assignments: List[BatchAssignment] = []
        deferred_order_ids: List[int] = []

        for order in packed_orders:
            sid = (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            store = store_map.get(sid) or self._resolve_nearest_store(order, stores)
            if store.shutdown_active:
                deferred_order_ids.append(order.order_id)
                continue

            store_h3 = store.h3_cell or local_km_to_h3(store.x_km, store.z_km)
            order_h3 = order.h3_cell or local_km_to_h3(order.x_km, order.z_km)
            eff_speed = self._effective_safety_speed_kmh(snapshot, store_h3, order_h3)

            drop_km = road_distance_km(
                store.x_km, store.z_km, order.x_km, order.z_km, self.detour_factor
            )

            best_rider: Optional[RiderState] = None
            best_key: Tuple[float, int] = (float("inf"), 10**9)
            best_approach_km = 0.0
            best_trip_min = 0.0

            for rider in idle_riders:
                if rider.rider_id in used_rider_ids:
                    continue
                approach_km = road_distance_km(
                    rider.x_km, rider.z_km, store.x_km, store.z_km, self.detour_factor
                )
                est_trip_min = (
                    ((approach_km + drop_km) / eff_speed) * 60.0
                    + BASELINE_STORE_DWELL_MIN
                    + order.handover_min
                )
                # Exact same hard safety lookahead (consec_work + est_trip <= 118.0 min)
                if rider.consec_work_min + est_trip_min > self.safety_lookahead_cap_min:
                    continue

                cand_key = (approach_km, rider.rider_id)
                if cand_key < best_key:
                    best_key = cand_key
                    best_rider = rider
                    best_approach_km = approach_km
                    best_trip_min = est_trip_min

            if best_rider is not None:
                used_rider_ids.add(best_rider.rider_id)
                assignments.append(
                    BatchAssignment(
                        rider_id=best_rider.rider_id,
                        store_id=store.store_id,
                        order_ids=[order.order_id],
                        route_stop_order_ids=[order.order_id],
                        estimated_trip_min=round(best_trip_min, 3),
                        dispatch_cost=round(best_approach_km + drop_km, 4),
                        is_enroute_lookahead=False,
                    )
                )
            else:
                deferred_order_ids.append(order.order_id)

        regime = self.evaluate_regime(snapshot)
        self.on_regime_change(regime.value)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        return DispatchPlan(
            session_id=snapshot.session_id,
            sim_min=snapshot.sim_min,
            regime=regime,
            assignments=assignments,
            deferred_order_ids=deferred_order_ids,
            pick_priorities=pick_priorities,
            rescue_commands=[],
            reposition_commands=[],
            solver_backend="BASELINE_FIFO",
            solver_latency_ms=round(elapsed_ms, 3),
            max_batch_cap=1,
            warnings=[],
        )
