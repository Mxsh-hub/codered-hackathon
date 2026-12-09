"""Mid-trip rider incident rescue and express re-pick recovery handler."""

from __future__ import annotations

import itertools
from typing import Dict, List, Optional, Sequence, Tuple

from engine.shared.config import (
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
)
from engine.shared.contracts import (
    DarkStoreState,
    OrderEvent,
    RescueCommand,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    local_km_to_h3,
    road_distance_km,
)

RESCUE_PRIORITY_BOOST: float = 15.0


def _effective_speed_bounds(snapshot: WorldSnapshot) -> Tuple[float, float]:
    """Return (base_speed_kmh, legal_cap_kmh) respecting dry/rain limits."""
    if snapshot.is_raining:
        cap = (
            snapshot.rain_speed_cap_kmh
            if snapshot.rain_speed_cap_kmh is not None
            else OPERATING_SPEED_RAIN_KMH
        )
        return (min(MAX_SPEED_RAIN_KMH, max(5.0, float(cap))), MAX_SPEED_RAIN_KMH)
    ambient = float(snapshot.metadata.get("ambient_speed_kmh", OPERATING_SPEED_DRY_KMH))
    return (min(MAX_SPEED_DRY_KMH, max(8.0, ambient)), MAX_SPEED_DRY_KMH)


def _leg_speed(
    ax: float,
    az: float,
    bx: float,
    bz: float,
    base_speed: float,
    legal_cap: float,
    h3_speed_mult: Dict[str, float],
    h3_a: Optional[str] = None,
    h3_b: Optional[str] = None,
) -> float:
    """Compute leg speed adjusted by observed H3 cell congestion multipliers."""
    if not h3_speed_mult:
        return max(4.0, min(legal_cap, base_speed))
    ca = h3_a or local_km_to_h3(ax, az)
    cb = h3_b or local_km_to_h3(bx, bz)
    mult = 0.5 * (h3_speed_mult.get(ca, 1.0) + h3_speed_mult.get(cb, 1.0))
    return max(4.0, min(legal_cap, base_speed * max(0.25, min(1.25, mult))))


def _route_orders_from_point(
    start_x: float,
    start_z: float,
    start_h3: Optional[str],
    orders: Sequence[OrderEvent],
    base_speed: float,
    legal_cap: float,
    detour_factor: float,
    h3_speed_mult: Dict[str, float],
    h3_handover_residual_min: Dict[str, float],
) -> Tuple[float, Dict[int, float]]:
    """Compute minimal delivery route duration and per-order relative completion times."""
    n = len(orders)
    if n == 0:
        return (0.0, {})

    order_h3s = [o.h3_cell or local_km_to_h3(o.x_km, o.z_km) for o in orders]

    if n <= 4:
        best_total = float("inf")
        best_rel: Dict[int, float] = {}
        for perm in itertools.permutations(range(n)):
            cx, cz, ch3 = start_x, start_z, start_h3
            cum = 0.0
            rel_map: Dict[int, float] = {}
            for idx in perm:
                order = orders[idx]
                oh3 = order_h3s[idx]
                km = road_distance_km(cx, cz, order.x_km, order.z_km, detour_factor)
                spd = _leg_speed(
                    cx, cz, order.x_km, order.z_km, base_speed, legal_cap, h3_speed_mult, ch3, oh3
                )
                handover = order.handover_min + max(0.0, h3_handover_residual_min.get(oh3, 0.0))
                cum += (km / spd) * 60.0 + handover
                rel_map[order.order_id] = cum
                cx, cz, ch3 = order.x_km, order.z_km, oh3
            if cum < best_total:
                best_total = cum
                best_rel = rel_map
        return (best_total, best_rel)

    # Greedy nearest-neighbor fallback for unexpectedly large batches (> 4 orders)
    remaining = list(range(n))
    cx, cz, ch3 = start_x, start_z, start_h3
    cum = 0.0
    rel_map = {}
    while remaining:
        best_idx = min(
            remaining,
            key=lambda idx: road_distance_km(
                cx, cz, orders[idx].x_km, orders[idx].z_km, detour_factor
            ),
        )
        remaining.remove(best_idx)
        order = orders[best_idx]
        oh3 = order_h3s[best_idx]
        km = road_distance_km(cx, cz, order.x_km, order.z_km, detour_factor)
        spd = _leg_speed(
            cx, cz, order.x_km, order.z_km, base_speed, legal_cap, h3_speed_mult, ch3, oh3
        )
        handover = order.handover_min + max(0.0, h3_handover_residual_min.get(oh3, 0.0))
        cum += (km / spd) * 60.0 + handover
        rel_map[order.order_id] = cum
        cx, cz, ch3 = order.x_km, order.z_km, oh3
    return (cum, rel_map)


def _available_stores(snapshot: WorldSnapshot) -> List[DarkStoreState]:
    """Return stores from snapshot, or synthesize canonical Bengaluru stores if empty."""
    if snapshot.stores:
        return list(snapshot.stores)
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


def _store_has_stock(
    store: DarkStoreState,
    affected_orders: Sequence[OrderEvent],
    sku_stocks: Optional[Dict[int, Dict[str, int]]],
) -> bool:
    """Check whether a dark store is open and stocked for all affected orders."""
    if store.shutdown_active:
        return False
    if sku_stocks is not None:
        stock_map = sku_stocks.get(store.store_id)
        if stock_map is not None:
            for order in affected_orders:
                for sku_id in order.sku_ids:
                    if stock_map.get(sku_id, 0) <= 0:
                        return False
            return True
    return not store.stockout_active


class IncidentRescueHandler:
    """Handles pre-pickup re-queuing and post-pickup mid-trip rescue vs express re-pick."""

    def __init__(
        self,
        detour_factor: float = ROAD_DETOUR_FACTOR,
        enroute_lookahead_min: float = 3.2,
    ) -> None:
        self.detour_factor = float(detour_factor)
        self.enroute_lookahead_min = float(enroute_lookahead_min)

    def _candidate_rescue_riders(
        self,
        incident_rider_id: int,
        snapshot: WorldSnapshot,
    ) -> List[Tuple[RiderState, float, float, float, float]]:
        """Return [(rider, free_at_min, start_x, start_z, rem_min), ...] eligible for rescue."""
        sim_min = snapshot.sim_min
        candidates: List[Tuple[RiderState, float, float, float, float]] = []
        for rider in snapshot.riders:
            if rider.rider_id == incident_rider_id or rider.dropped_for_rain:
                continue
            if rider.consec_work_min >= TRIP_SAFETY_LOOKAHEAD_CAP_MIN:
                continue
            if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                candidates.append((rider, sim_min, rider.x_km, rider.z_km, 0.0))
            elif rider.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH):
                rem_min = rider.busy_until_min - sim_min
                if 0.0 <= rem_min <= self.enroute_lookahead_min:
                    candidates.append(
                        (
                            rider,
                            rider.busy_until_min,
                            rider.next_free_x_km,
                            rider.next_free_z_km,
                            rem_min,
                        )
                    )
        return candidates

    def _evaluate_rescue_riders(
        self,
        incident_rider: RiderState,
        affected_orders: Sequence[OrderEvent],
        snapshot: WorldSnapshot,
        base_speed: float,
        legal_cap: float,
    ) -> Optional[Tuple[RiderState, float, Dict[int, float]]]:
        """Find fastest safety-eligible rescue rider for mid-trip rendezvous."""
        incident_h3 = incident_rider.h3_cell or local_km_to_h3(
            incident_rider.x_km, incident_rider.z_km
        )
        delivery_dur, rel_drop_mins = _route_orders_from_point(
            incident_rider.x_km,
            incident_rider.z_km,
            incident_h3,
            affected_orders,
            base_speed,
            legal_cap,
            self.detour_factor,
            snapshot.h3_observed_speed_mult,
            snapshot.h3_handover_residual_min,
        )
        transfer_dwell_min = 0.5
        best_result: Optional[Tuple[RiderState, float, Dict[int, float]]] = None
        best_finish = float("inf")

        for rider, free_at, sx, sz, rem_min in self._candidate_rescue_riders(
            incident_rider.rider_id, snapshot
        ):
            rdv_km = road_distance_km(
                sx, sz, incident_rider.x_km, incident_rider.z_km, self.detour_factor
            )
            rdv_spd = _leg_speed(
                sx,
                sz,
                incident_rider.x_km,
                incident_rider.z_km,
                base_speed,
                legal_cap,
                snapshot.h3_observed_speed_mult,
                h3_b=incident_h3,
            )
            rdv_drive_min = (rdv_km / rdv_spd) * 60.0
            rendezvous_trip = rdv_drive_min + transfer_dwell_min + delivery_dur

            if rider.consec_work_min + rem_min + rendezvous_trip > TRIP_SAFETY_LOOKAHEAD_CAP_MIN:
                continue

            finish_min = free_at + rendezvous_trip
            if finish_min < best_finish:
                best_finish = finish_min
                handover_start = free_at + rdv_drive_min + transfer_dwell_min
                revised_etas = {
                    o.order_id: round(
                        max(1.0, (handover_start + rel_drop_mins[o.order_id]) - o.placed_min), 2
                    )
                    for o in affected_orders
                }
                best_result = (rider, finish_min, revised_etas)

        return best_result

    def _evaluate_express_repick(
        self,
        incident_rider: RiderState,
        affected_orders: Sequence[OrderEvent],
        snapshot: WorldSnapshot,
        stores: Sequence[DarkStoreState],
        sku_stocks: Optional[Dict[int, Dict[str, int]]],
        base_speed: float,
        legal_cap: float,
    ) -> Optional[Tuple[DarkStoreState, float, Dict[int, float]]]:
        """Evaluate priority express re-pick at nearest open stocked dark store."""
        stocked_stores = [s for s in stores if _store_has_stock(s, affected_orders, sku_stocks)]
        if not stocked_stores:
            stocked_stores = [s for s in stores if not s.shutdown_active]
        if not stocked_stores:
            return None

        sim_min = snapshot.sim_min
        express_pick_min = max(0.8, 0.55 * sum(o.base_pick_min for o in affected_orders))
        candidates = self._candidate_rescue_riders(incident_rider.rider_id, snapshot)

        best_result: Optional[Tuple[DarkStoreState, float, Dict[int, float]]] = None
        best_finish = float("inf")

        for store in stocked_stores:
            store_h3 = store.h3_cell or local_km_to_h3(store.x_km, store.z_km)
            delivery_dur, rel_drop_mins = _route_orders_from_point(
                store.x_km,
                store.z_km,
                store_h3,
                affected_orders,
                base_speed,
                legal_cap,
                self.detour_factor,
                snapshot.h3_observed_speed_mult,
                snapshot.h3_handover_residual_min,
            )

            # Estimate rider sync to this store using nearest safety-eligible rider
            rider_ready_min = sim_min + 1.5
            for rider, free_at, sx, sz, rem_min in candidates:
                app_km = road_distance_km(
                    sx, sz, store.x_km, store.z_km, self.detour_factor
                )
                app_spd = _leg_speed(
                    sx,
                    sz,
                    store.x_km,
                    store.z_km,
                    base_speed,
                    legal_cap,
                    snapshot.h3_observed_speed_mult,
                    h3_b=store_h3,
                )
                app_min = (app_km / app_spd) * 60.0
                arrival_min = free_at + app_min
                dispatch_trip = (
                    max(arrival_min, sim_min + express_pick_min) - free_at
                ) + 0.35 + delivery_dur
                if (
                    rider.consec_work_min + rem_min + dispatch_trip
                    <= TRIP_SAFETY_LOOKAHEAD_CAP_MIN
                ):
                    if arrival_min < rider_ready_min:
                        rider_ready_min = arrival_min

            pickup_min = max(sim_min + express_pick_min, rider_ready_min) + 0.35
            finish_min = pickup_min + delivery_dur
            if finish_min < best_finish:
                best_finish = finish_min
                revised_etas = {
                    o.order_id: round(
                        max(1.0, (pickup_min + rel_drop_mins[o.order_id]) - o.placed_min), 2
                    )
                    for o in affected_orders
                }
                best_result = (store, finish_min, revised_etas)

        return best_result

    def on_rider_incident(
        self,
        incident_rider: RiderState,
        affected_orders: List[OrderEvent],
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
    ) -> List[RescueCommand]:
        """Compute immediate RescueCommand(s) for pre-pickup or mid-trip rider incidents."""
        if not affected_orders:
            return []

        base_speed, legal_cap = _effective_speed_bounds(snapshot)
        stores = _available_stores(snapshot)
        order_ids = [o.order_id for o in affected_orders]

        # Pre-pickup incident: cleanly unassign and re-queue orders with +15.0 priority boost
        if not incident_rider.has_picked_up:
            store_id = (
                incident_rider.assigned_store_id
                if incident_rider.assigned_store_id is not None
                else (
                    affected_orders[0].assigned_store_id
                    if affected_orders[0].assigned_store_id is not None
                    else affected_orders[0].nearest_store_id
                )
            )
            store = next((s for s in stores if s.store_id == store_id), stores[0])
            store_h3 = store.h3_cell or local_km_to_h3(store.x_km, store.z_km)
            _, rel_drop_mins = _route_orders_from_point(
                store.x_km,
                store.z_km,
                store_h3,
                affected_orders,
                base_speed,
                legal_cap,
                self.detour_factor,
                snapshot.h3_observed_speed_mult,
                snapshot.h3_handover_residual_min,
            )
            requeue_ready = snapshot.sim_min + 1.5
            revised_etas = {
                o.order_id: round(
                    max(1.0, (requeue_ready + rel_drop_mins[o.order_id]) - o.placed_min), 2
                )
                for o in affected_orders
            }
            return [
                RescueCommand(
                    incident_rider_id=incident_rider.rider_id,
                    affected_order_ids=order_ids,
                    recovery_action="REQUEUED",
                    fallback_store_id=store.store_id,
                    priority_boost=RESCUE_PRIORITY_BOOST,
                    revised_eta_min=revised_etas,
                    reason="Pre-pickup rider incident: orders cleanly requeued with +15.0 priority boost",
                )
            ]

        # Post-pickup incident: compare rendezvous rescue rider vs priority express re-pick
        rescue_opt = self._evaluate_rescue_riders(
            incident_rider, affected_orders, snapshot, base_speed, legal_cap
        )
        repick_opt = self._evaluate_express_repick(
            incident_rider, affected_orders, snapshot, stores, sku_stocks, base_speed, legal_cap
        )

        rescue_finish = rescue_opt[1] if rescue_opt is not None else float("inf")
        repick_finish = repick_opt[1] if repick_opt is not None else float("inf")

        if rescue_opt is not None and rescue_finish <= repick_finish:
            best_rider, _, revised_etas = rescue_opt
            return [
                RescueCommand(
                    incident_rider_id=incident_rider.rider_id,
                    affected_order_ids=order_ids,
                    recovery_action="RESCUE_RIDER_DISPATCHED",
                    rescue_rider_id=best_rider.rider_id,
                    priority_boost=RESCUE_PRIORITY_BOOST,
                    revised_eta_min=revised_etas,
                    reason=(
                        f"Mid-trip rendezvous rescue by rider {best_rider.rider_id} "
                        f"(faster than express repick)"
                    ),
                )
            ]

        if repick_opt is not None:
            best_store, _, revised_etas = repick_opt
            return [
                RescueCommand(
                    incident_rider_id=incident_rider.rider_id,
                    affected_order_ids=order_ids,
                    recovery_action="EXPRESS_REPICK",
                    fallback_store_id=best_store.store_id,
                    priority_boost=RESCUE_PRIORITY_BOOST,
                    revised_eta_min=revised_etas,
                    reason=(
                        f"Express priority repick at {best_store.code} ({best_store.name}) "
                        f"faster than mid-trip rendezvous"
                    ),
                )
            ]

        # Extreme fallback if no safety-eligible rider and all stores shut down
        revised_etas = {
            o.order_id: round(max(1.0, (snapshot.sim_min + 8.0) - o.placed_min), 2)
            for o in affected_orders
        }
        return [
            RescueCommand(
                incident_rider_id=incident_rider.rider_id,
                affected_order_ids=order_ids,
                recovery_action="REQUEUED",
                fallback_store_id=incident_rider.assigned_store_id,
                priority_boost=RESCUE_PRIORITY_BOOST,
                revised_eta_min=revised_etas,
                reason="No safety-eligible rescue rider or open stocked store; orders requeued",
            )
        ]
