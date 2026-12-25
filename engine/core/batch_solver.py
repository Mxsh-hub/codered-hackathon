"""Rolling-horizon spatio-temporal micro-batching and OR-Tools HiGHS MILP solver."""

from __future__ import annotations

import itertools
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from ortools.linear_solver import pywraplp
from scipy.optimize import linear_sum_assignment

from engine.shared.config import (
    DEFAULT_SOLVER_WALL_CLOCK_CAP_MS,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
)
from engine.shared.contracts import (
    BatchAssignment,
    DarkStoreState,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import (
    angle_diff_deg,
    bearing_rad,
    euclidean_km,
    get_dark_store_by_id,
    local_km_to_h3,
    road_distance_km,
)


@dataclass
class CandidateBatch:
    """Spatio-temporally feasible micro-batch at a single dark store."""

    store_id: int
    order_ids: Tuple[int, ...]
    orders: List[OrderEvent]
    ordered_drops: List[OrderEvent]
    drop_travel_mins: List[float]
    total_route_km: float
    max_ready_min: float
    min_slack_min: float
    gridlock_count: int = 0
    gridlock_penalty: float = 0.0


def _order_h3(order: OrderEvent) -> str:
    """Return cached or projected H3 Resolution-8 cell for an order."""
    return order.h3_cell or local_km_to_h3(order.x_km, order.z_km)


def _store_map(snapshot: WorldSnapshot) -> Dict[int, DarkStoreState]:
    """Build store_id -> DarkStoreState map with canonical Bengaluru fallback."""
    stores: Dict[int, DarkStoreState] = {s.store_id: s for s in snapshot.stores}
    return stores


def _resolve_store(
    store_id: int, stores: Dict[int, DarkStoreState]
) -> DarkStoreState:
    """Return DarkStoreState for store_id, synthesizing from canonical geo if absent."""
    if store_id in stores:
        return stores[store_id]
    geo = get_dark_store_by_id(store_id)
    synthesized = DarkStoreState(
        store_id=geo.store_id,
        code=geo.code,
        name=geo.name,
        zone=geo.zone,
        x_km=geo.x_km,
        z_km=geo.z_km,
        lat=geo.lat,
        lon=geo.lon,
        h3_cell=geo.h3_cell,
        pickers_normal=geo.pickers_normal,
        pickers_peak=geo.pickers_peak,
        active_pickers=geo.pickers_normal,
    )
    stores[store_id] = synthesized
    return synthesized


def _effective_base_speed(snapshot: WorldSnapshot) -> Tuple[float, float]:
    """Return (operating_speed_kmh, hard_legal_cap_kmh) respecting dry/rain safety caps."""
    if snapshot.is_raining:
        cap = (
            snapshot.rain_speed_cap_kmh
            if snapshot.rain_speed_cap_kmh is not None
            else OPERATING_SPEED_RAIN_KMH
        )
        return (min(MAX_SPEED_RAIN_KMH, max(5.0, float(cap))), MAX_SPEED_RAIN_KMH)

    ambient = float(snapshot.metadata.get("ambient_speed_kmh", OPERATING_SPEED_DRY_KMH))
    return (min(MAX_SPEED_DRY_KMH, max(8.0, ambient)), MAX_SPEED_DRY_KMH)


def _leg_speed_kmh(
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
    """Estimate leg travel speed incorporating observed H3 cell congestion multipliers."""
    if not h3_speed_mult:
        return max(4.0, min(legal_cap, base_speed))
    cell_a = h3_a or local_km_to_h3(ax, az)
    cell_b = h3_b or local_km_to_h3(bx, bz)
    mult = 0.5 * (h3_speed_mult.get(cell_a, 1.0) + h3_speed_mult.get(cell_b, 1.0))
    clamped_mult = max(0.25, min(1.25, mult))
    return max(4.0, min(legal_cap, base_speed * clamped_mult))


def _compute_gridlock_penalty(
    ordered_drops: Sequence[OrderEvent],
    h3_handover_residual_min: Dict[str, float],
) -> Tuple[int, float]:
    """Penalize bundling multiple orders in GATE_GRIDLOCK H3 cells."""
    if not h3_handover_residual_min:
        return (0, 0.0)
    gridlock_count = 0
    gridlock_sum = 0.0
    for order in ordered_drops:
        extra = max(0.0, h3_handover_residual_min.get(_order_h3(order), 0.0))
        if extra > 0.5:
            gridlock_count += 1
            gridlock_sum += extra
    k = len(ordered_drops)
    if k <= 1 or gridlock_count == 0:
        return (gridlock_count, 0.0)
    if gridlock_count >= 2:
        return (gridlock_count, 4.5 * (k - 1) + 2.0 * gridlock_sum)
    return (gridlock_count, 1.5 * gridlock_sum)


def _evaluate_micro_tsp(
    store: DarkStoreState,
    orders: Sequence[OrderEvent],
    base_speed: float,
    legal_cap: float,
    detour_factor: float,
    max_detour_min: float,
    h3_speed_mult: Dict[str, float],
    h3_handover_residual_min: Dict[str, float],
) -> Optional[CandidateBatch]:
    """Exact micro-TSP over permutations of k <= 3 orders (k! <= 6)."""
    k = len(orders)
    if k == 0 or k > 3:
        return None

    store_h3 = store.h3_cell or local_km_to_h3(store.x_km, store.z_km)
    order_h3s = [_order_h3(o) for o in orders]

    solo_mins: List[float] = []
    if k > 1:
        for idx, order in enumerate(orders):
            solo_km = road_distance_km(
                store.x_km, store.z_km, order.x_km, order.z_km, detour_factor
            )
            solo_spd = _leg_speed_kmh(
                store.x_km,
                store.z_km,
                order.x_km,
                order.z_km,
                base_speed,
                legal_cap,
                h3_speed_mult,
                store_h3,
                order_h3s[idx],
            )
            handover = order.handover_min + max(
                0.0, h3_handover_residual_min.get(order_h3s[idx], 0.0)
            )
            solo_mins.append((solo_km / solo_spd) * 60.0 + handover)

    best_score = float("inf")
    best_ordered: Optional[List[OrderEvent]] = None
    best_drop_mins: List[float] = []
    best_km = 0.0

    for perm in itertools.permutations(range(k)):
        cur_x, cur_z, cur_h3 = store.x_km, store.z_km, store_h3
        cum_time = 0.0
        cum_km = 0.0
        drop_mins: List[float] = []
        valid = True

        for pos_idx in perm:
            order = orders[pos_idx]
            target_h3 = order_h3s[pos_idx]
            leg_km = road_distance_km(cur_x, cur_z, order.x_km, order.z_km, detour_factor)
            leg_spd = _leg_speed_kmh(
                cur_x,
                cur_z,
                order.x_km,
                order.z_km,
                base_speed,
                legal_cap,
                h3_speed_mult,
                cur_h3,
                target_h3,
            )
            cum_km += leg_km
            cum_time += (leg_km / leg_spd) * 60.0
            handover = order.handover_min + max(
                0.0, h3_handover_residual_min.get(target_h3, 0.0)
            )
            cum_time += handover
            drop_mins.append(cum_time)

            if k > 1 and (cum_time - solo_mins[pos_idx]) > max_detour_min:
                valid = False
                break

            cur_x, cur_z, cur_h3 = order.x_km, order.z_km, target_h3

        if valid and cum_time < best_score:
            best_score = cum_time
            best_ordered = [orders[p] for p in perm]
            best_drop_mins = drop_mins
            best_km = cum_km

    if best_ordered is None:
        return None

    max_ready = max(
        (o.packed_min if o.packed_min is not None else o.placed_min + o.base_pick_min)
        for o in best_ordered
    )
    min_slack = min(
        (o.placed_min + o.promised_sla_min)
        - (o.packed_min if o.packed_min is not None else o.placed_min + o.base_pick_min)
        for o in best_ordered
    )
    gridlock_count, gridlock_penalty = _compute_gridlock_penalty(
        best_ordered, h3_handover_residual_min
    )

    return CandidateBatch(
        store_id=store.store_id,
        order_ids=tuple(o.order_id for o in best_ordered),
        orders=list(orders),
        ordered_drops=best_ordered,
        drop_travel_mins=best_drop_mins,
        total_route_km=best_km,
        max_ready_min=max_ready,
        min_slack_min=min_slack,
        gridlock_count=gridlock_count,
        gridlock_penalty=gridlock_penalty,
    )


class MicroBatchMILPSolver:
    """Two-stage rolling-horizon micro-batch generator and OR-Tools HiGHS MILP solver."""

    def __init__(
        self,
        solver_cap_ms: int = DEFAULT_SOLVER_WALL_CLOCK_CAP_MS,
        detour_factor: float = ROAD_DETOUR_FACTOR,
    ) -> None:
        self.solver_cap_ms = max(10, int(solver_cap_ms))
        self.detour_factor = float(detour_factor)

    @staticmethod
    def filter_eligible_orders(
        orders: Sequence[OrderEvent],
        sim_min: float,
        jit_lookahead_min: float = 1.25,
    ) -> List[OrderEvent]:
        """Select orders packed now or finishing picking within JIT lookahead."""
        eligible: List[OrderEvent] = []
        for order in orders:
            if order.status == OrderStatus.PACKED_WAIT:
                eligible.append(order)
            elif (
                jit_lookahead_min > 0.0
                and order.status in (OrderStatus.PICKING, OrderStatus.QUEUED_PICK)
                and order.packed_min is not None
                and order.packed_min <= sim_min + jit_lookahead_min
            ):
                eligible.append(order)
        return eligible

    @staticmethod
    def _rider_lookahead_state(
        rider: RiderState,
        sim_min: float,
        enroute_lookahead_min: float,
    ) -> Optional[Tuple[float, float, float, float, bool]]:
        """Return (free_at_min, start_x, start_z, rem_current_min, is_enroute) if eligible."""
        if rider.dropped_for_rain:
            return None
        if rider.consec_work_min >= TRIP_SAFETY_LOOKAHEAD_CAP_MIN:
            return None
        if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
            return (sim_min, rider.x_km, rider.z_km, 0.0, False)
        if (
            enroute_lookahead_min > 0.0
            and rider.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH)
        ):
            rem = rider.busy_until_min - sim_min
            if 0.0 <= rem <= enroute_lookahead_min:
                return (
                    rider.busy_until_min,
                    rider.next_free_x_km,
                    rider.next_free_z_km,
                    rem,
                    True,
                )
        return None

    def generate_candidate_batches(
        self,
        snapshot: WorldSnapshot,
        eligible_orders: Sequence[OrderEvent],
        max_batch_cap: int,
        stores: Dict[int, DarkStoreState],
    ) -> List[CandidateBatch]:
        """Stage A: Slack sorting, cone/proximity pruning, and exact micro-TSP."""
        base_speed, legal_cap = _effective_base_speed(snapshot)
        max_detour_min = 6.2 if snapshot.is_raining else 4.2
        cone_deg = 68.0 if snapshot.is_raining else 54.0
        inter_drop_cap = 0.98 if snapshot.is_raining else 0.78
        is_dense = len(eligible_orders) > 100

        orders_by_store: Dict[int, List[OrderEvent]] = {}
        for order in eligible_orders:
            sid = (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            orders_by_store.setdefault(sid, []).append(order)

        batches: List[CandidateBatch] = []
        sim_min = snapshot.sim_min

        for sid, store_orders in orders_by_store.items():
            store = _resolve_store(sid, stores)
            store_orders.sort(
                key=lambda o: (
                    (o.placed_min + o.promised_sla_min) - o.priority_boost * 0.25,
                    o.placed_min,
                    o.order_id,
                )
            )
            single_cap = min(len(store_orders), 18 if is_dense else 30)
            pair_cap = min(len(store_orders), 16 if is_dense else 24)
            order_batch_hits: Dict[int, int] = {}
            max_hits_per_order = 2 if is_dense else 4

            for i in range(single_cap):
                oi = store_orders[i]
                single = _evaluate_micro_tsp(
                    store,
                    [oi],
                    base_speed,
                    legal_cap,
                    self.detour_factor,
                    max_detour_min,
                    snapshot.h3_observed_speed_mult,
                    snapshot.h3_handover_residual_min,
                )
                if single is not None:
                    batches.append(single)

                if max_batch_cap < 2 or i >= pair_cap:
                    continue
                if order_batch_hits.get(oi.order_id, 0) >= max_hits_per_order:
                    continue

                ready_i = max(sim_min, oi.packed_min if oi.packed_min is not None else sim_min)
                bear_i = bearing_rad(store.x_km, store.z_km, oi.x_km, oi.z_km)
                pairs_added = 0

                for j in range(i + 1, pair_cap):
                    oj = store_orders[j]
                    if order_batch_hits.get(oj.order_id, 0) >= max_hits_per_order:
                        continue
                    ready_j = max(
                        sim_min, oj.packed_min if oj.packed_min is not None else sim_min
                    )
                    if abs(ready_i - ready_j) > 1.8:
                        continue
                    bear_j = bearing_rad(store.x_km, store.z_km, oj.x_km, oj.z_km)
                    inter_drop = euclidean_km(oi.x_km, oi.z_km, oj.x_km, oj.z_km)
                    if angle_diff_deg(bear_i, bear_j) > cone_deg and inter_drop > inter_drop_cap:
                        continue

                    pair = _evaluate_micro_tsp(
                        store,
                        [oi, oj],
                        base_speed,
                        legal_cap,
                        self.detour_factor,
                        max_detour_min,
                        snapshot.h3_observed_speed_mult,
                        snapshot.h3_handover_residual_min,
                    )
                    if pair is None:
                        continue
                    batches.append(pair)
                    order_batch_hits[oi.order_id] = order_batch_hits.get(oi.order_id, 0) + 1
                    order_batch_hits[oj.order_id] = order_batch_hits.get(oj.order_id, 0) + 1
                    pairs_added += 1

                    if max_batch_cap >= 3:
                        for m in range(j + 1, min(pair_cap, j + 10)):
                            om = store_orders[m]
                            if order_batch_hits.get(om.order_id, 0) >= max_hits_per_order:
                                continue
                            ready_m = max(
                                sim_min,
                                om.packed_min if om.packed_min is not None else sim_min,
                            )
                            if abs(ready_i - ready_m) > 1.8:
                                continue
                            d1 = euclidean_km(oi.x_km, oi.z_km, om.x_km, om.z_km)
                            d2 = euclidean_km(oj.x_km, oj.z_km, om.x_km, om.z_km)
                            if min(d1, d2) > inter_drop_cap:
                                continue
                            triple = _evaluate_micro_tsp(
                                store,
                                [oi, oj, om],
                                base_speed,
                                legal_cap,
                                self.detour_factor,
                                max_detour_min,
                                snapshot.h3_observed_speed_mult,
                                snapshot.h3_handover_residual_min,
                            )
                            if triple is not None:
                                batches.append(triple)
                                for oid in triple.order_ids:
                                    order_batch_hits[oid] = order_batch_hits.get(oid, 0) + 1
                                break

                    if pairs_added >= 2:
                        break

        return batches

    def _score_rider_batch(
        self,
        rider: RiderState,
        rider_state: Tuple[float, float, float, float, bool],
        batch: CandidateBatch,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        base_speed: float,
        legal_cap: float,
        mean_comp_rate: float,
        batch_synergy_bonus: float,
    ) -> Optional[Tuple[float, float, bool]]:
        """Apply hard safety lookahead filter and compute PULSE dispatch cost."""
        sim_min = snapshot.sim_min
        free_at_min, start_x, start_z, rem_current_min, is_enroute = rider_state

        max_age = max(max(0.0, sim_min - o.placed_min) for o in batch.ordered_drops)
        max_approach_km = 4.0 if max_age >= 7.0 else 3.2
        approach_km = road_distance_km(
            start_x, start_z, store.x_km, store.z_km, self.detour_factor
        )
        if approach_km > max_approach_km:
            return None

        approach_spd = _leg_speed_kmh(
            start_x,
            start_z,
            store.x_km,
            store.z_km,
            base_speed,
            legal_cap,
            snapshot.h3_observed_speed_mult,
            h3_b=store.h3_cell,
        )
        approach_min = (approach_km / approach_spd) * 60.0
        arrival_at_store_min = free_at_min + approach_min
        store_wait = max(0.0, batch.max_ready_min - arrival_at_store_min)
        pickup_min = max(arrival_at_store_min, batch.max_ready_min) + 0.45
        est_trip_dur = (pickup_min - free_at_min) + batch.drop_travel_mins[-1]

        # Mandatory hard safety lookahead filter BEFORE cost scoring
        if rider.consec_work_min + rem_current_min + est_trip_dur > TRIP_SAFETY_LOOKAHEAD_CAP_MIN:
            return None

        k = len(batch.ordered_drops)
        tot_deliv = 0.0
        sla_pen = 0.0
        priority_credit = 0.0
        for idx, order in enumerate(batch.ordered_drops):
            eta_i = pickup_min + batch.drop_travel_mins[idx]
            tot_deliv += max(0.0, eta_i - order.placed_min)
            deadline_i = order.placed_min + order.promised_sla_min
            # Marginal lateness avoids the sunk-cost inversion where deeply late or
            # failover orders incur sla_pen > defer_penalty and starve in PACKED_WAIT.
            sunk_late = max(0.0, sim_min - deadline_i)
            late = max(0.0, eta_i - deadline_i)
            marginal_late = max(0.0, late - sunk_late)
            capped_m = min(marginal_late, 10.0)
            sla_pen += (capped_m * capped_m) * 1.0 + marginal_late * 3.0
            if sunk_late > 0.0:
                sla_pen += min(sunk_late, 10.0) * 0.5
            priority_credit += order.priority_boost * 1.5

        active_hrs = max(0.5, (max(0.0, sim_min - rider.shift_start_min) + 15.0) / 60.0)
        r_rate = rider.orders_delivered / active_hrs
        rel_rate = r_rate / max(0.5, mean_comp_rate)
        fair_pen = 9.0 * max(0.0, rel_rate - 0.92) ** 2
        fair_bonus = -3.5 * max(0.0, 0.92 - rel_rate)
        fat_pen = 0.15 * max(0.0, rider.consec_work_min - 65.0)

        # Symmetry-breaking micro tie-breaker keeps branch-and-bound crisp on homogeneous fleets
        tie_break = 1e-4 * (rider.rider_id % 1000)

        cost = (
            1.0 * (tot_deliv / k)
            + sla_pen
            + 1.8 * approach_km
            + 1.5 * store_wait
            + fair_pen
            + fair_bonus
            + fat_pen
            - 2.5 * max_age
            - batch_synergy_bonus * (k - 1)
            + batch.gridlock_penalty
            - priority_credit
            + tie_break
        )
        return (cost, est_trip_dur, is_enroute)

    @staticmethod
    def _defer_penalty(order: OrderEvent, sim_min: float) -> float:
        """Urgency-scaled penalty for deferring order by one 15s tick."""
        age = max(0.0, sim_min - order.placed_min)
        deadline = order.placed_min + order.promised_sla_min
        slack = deadline - sim_min
        proj_late = max(0.0, (sim_min + 3.0) - deadline)
        capped_proj = min(proj_late, 20.0)
        return (
            85.0
            + 18.0 * age
            + 10.0 * max(0.0, 10.0 - slack)
            + 6.0 * order.priority_boost
            + 3.0 * (capped_proj * capped_proj + proj_late)
        )

    def _solve_scipy_fallback(
        self,
        eligible_orders: Sequence[OrderEvent],
        candidate_batches: Sequence[CandidateBatch],
        avail_riders: Sequence[RiderState],
        pair_scores: Dict[Tuple[int, int], Tuple[float, float, bool]],
        defer_penalties: Dict[int, float],
    ) -> Tuple[List[BatchAssignment], List[int]]:
        """Partitioned SciPy linear_sum_assignment fallback if MILP fails or hits edge limits."""
        remaining_orders: Set[int] = {o.order_id for o in eligible_orders}
        remaining_riders: List[int] = list(range(len(avail_riders)))
        assignments: List[BatchAssignment] = []

        # Net objective gain: cost - sum(defer_penalty[oid]) matches MILP objective algebraically
        batch_defer_credit: Dict[int, float] = {
            bi: sum(defer_penalties.get(oid, 65.0) for oid in batch.order_ids)
            for bi, batch in enumerate(candidate_batches)
        }
        batch_best_net: Dict[int, float] = {}
        for (bi, _ri), (cost, _dur, _enr) in pair_scores.items():
            net_cost = cost - batch_defer_credit[bi]
            if bi not in batch_best_net or net_cost < batch_best_net[bi]:
                batch_best_net[bi] = net_cost

        sorted_batch_indices = sorted(
            batch_best_net.keys(), key=lambda bi: batch_best_net[bi]
        )

        while remaining_riders and sorted_batch_indices:
            disjoint_batches: List[int] = []
            round_orders: Set[int] = set()
            next_pool: List[int] = []

            for bi in sorted_batch_indices:
                b_oids = set(candidate_batches[bi].order_ids)
                if not b_oids.issubset(remaining_orders):
                    continue
                if b_oids.isdisjoint(round_orders):
                    disjoint_batches.append(bi)
                    round_orders.update(b_oids)
                else:
                    next_pool.append(bi)

            if not disjoint_batches:
                break

            n_b = len(disjoint_batches)
            n_r = len(remaining_riders)
            big_m = 1e6
            # Pad with dummy columns of cost 0.0 (deferring batch saves 0 net gain)
            cost_mat = np.full((n_b, n_r + n_b), big_m, dtype=np.float64)
            for row, bi in enumerate(disjoint_batches):
                credit = batch_defer_credit[bi]
                for col, ri in enumerate(remaining_riders):
                    scored = pair_scores.get((bi, ri))
                    if scored is not None:
                        cost_mat[row, col] = scored[0] - credit
                cost_mat[row, n_r + row] = 0.0

            row_ind, col_ind = linear_sum_assignment(cost_mat)
            matched_any = False
            used_rider_indices: Set[int] = set()

            for row, col in zip(row_ind, col_ind):
                if col >= n_r or cost_mat[row, col] >= 0.0:
                    continue
                bi = disjoint_batches[row]
                ri = remaining_riders[col]
                cost, est_trip_dur, is_enroute = pair_scores[(bi, ri)]
                batch = candidate_batches[bi]
                rider = avail_riders[ri]
                assignments.append(
                    BatchAssignment(
                        rider_id=rider.rider_id,
                        store_id=batch.store_id,
                        order_ids=list(batch.order_ids),
                        route_stop_order_ids=list(batch.order_ids),
                        estimated_trip_min=round(est_trip_dur, 3),
                        dispatch_cost=round(cost, 4),
                        is_enroute_lookahead=is_enroute,
                    )
                )
                remaining_orders.difference_update(batch.order_ids)
                used_rider_indices.add(ri)
                matched_any = True

            if not matched_any:
                break
            remaining_riders = [ri for ri in remaining_riders if ri not in used_rider_indices]
            sorted_batch_indices = next_pool

        deferred = [o.order_id for o in eligible_orders if o.order_id in remaining_orders]
        return assignments, deferred

    def solve(
        self,
        snapshot: WorldSnapshot,
        eligible_orders: Optional[List[OrderEvent]] = None,
        max_batch_cap: Optional[int] = None,
        enroute_lookahead_min: float = 3.2,
        jit_lookahead_min: float = 1.25,
        batch_synergy_bonus: Optional[float] = None,
    ) -> Tuple[List[BatchAssignment], List[int], str, float]:
        """Solve joint micro-batch selection and rider assignment via OR-Tools HiGHS MILP."""
        t0 = time.perf_counter()

        orders_in = (
            list(eligible_orders)
            if eligible_orders is not None
            else self.filter_eligible_orders(snapshot.active_orders, snapshot.sim_min, jit_lookahead_min)
        )
        if not orders_in:
            return ([], [], "HIGHS", 0.0)

        hard_cap = MAX_BATCH_RAIN if snapshot.is_raining else MAX_BATCH_DRY
        eff_max_k = (
            max(1, min(int(max_batch_cap), hard_cap))
            if max_batch_cap is not None
            else hard_cap
        )

        # Collect safety-eligible idle, repositioning, and en-route lookahead riders
        avail_riders: List[RiderState] = []
        rider_states: List[Tuple[float, float, float, float, bool]] = []
        active_rates: List[float] = []
        for rider in snapshot.riders:
            if rider.status != RiderStatus.OFF_SHIFT:
                hrs = max(0.5, (max(0.0, snapshot.sim_min - rider.shift_start_min) + 15.0) / 60.0)
                active_rates.append(rider.orders_delivered / hrs)
            state = self._rider_lookahead_state(rider, snapshot.sim_min, enroute_lookahead_min)
            if state is not None:
                avail_riders.append(rider)
                rider_states.append(state)

        if not avail_riders:
            elapsed = (time.perf_counter() - t0) * 1000.0
            return ([], [o.order_id for o in orders_in], "HIGHS", elapsed)

        mean_comp_rate = max(0.5, sum(active_rates) / max(1, len(active_rates)))
        stores = _store_map(snapshot)
        candidate_batches = self.generate_candidate_batches(
            snapshot, orders_in, eff_max_k, stores
        )
        if not candidate_batches:
            elapsed = (time.perf_counter() - t0) * 1000.0
            return ([], [o.order_id for o in orders_in], "HIGHS", elapsed)

        base_speed, legal_cap = _effective_base_speed(snapshot)
        synergy_weight = (
            float(batch_synergy_bonus)
            if batch_synergy_bonus is not None
            else (8.5 if snapshot.is_raining else 6.5)
        )

        # Pre-rank safety-eligible riders per store so MILP stays sparse & < 400ms
        max_riders_per_store = 14 if len(orders_in) <= 100 else 8
        store_rider_indices: Dict[int, List[int]] = {}
        for sid in {b.store_id for b in candidate_batches}:
            store = _resolve_store(sid, stores)
            ranked_riders: List[Tuple[float, int]] = []
            for ri, rider in enumerate(avail_riders):
                _free, sx, sz, rem_cur, _enr = rider_states[ri]
                app_km = road_distance_km(sx, sz, store.x_km, store.z_km, self.detour_factor)
                if app_km <= 4.0:
                    rank_key = app_km + 0.04 * rider.consec_work_min + 0.5 * rem_cur + 1e-4 * rider.rider_id
                    ranked_riders.append((rank_key, ri))
            ranked_riders.sort(key=lambda item: item[0])
            store_rider_indices[sid] = [ri for _, ri in ranked_riders[:max_riders_per_store]]

        # Precompute safety-filtered (batch, rider) edges
        pair_scores: Dict[Tuple[int, int], Tuple[float, float, bool]] = {}
        for bi, batch in enumerate(candidate_batches):
            store = _resolve_store(batch.store_id, stores)
            for ri in store_rider_indices.get(batch.store_id, []):
                rider = avail_riders[ri]
                scored = self._score_rider_batch(
                    rider,
                    rider_states[ri],
                    batch,
                    store,
                    snapshot,
                    base_speed,
                    legal_cap,
                    mean_comp_rate,
                    synergy_weight,
                )
                if scored is not None:
                    pair_scores[(bi, ri)] = scored

        if not pair_scores:
            elapsed = (time.perf_counter() - t0) * 1000.0
            return ([], [o.order_id for o in orders_in], "HIGHS", elapsed)

        defer_penalties: Dict[int, float] = {
            o.order_id: self._defer_penalty(o, snapshot.sim_min) for o in orders_in
        }

        # Stage B: Exact Set-Partitioning MILP via OR-Tools HiGHS (CBC fallback)
        backend_name = "HIGHS"
        solver = pywraplp.Solver.CreateSolver("HIGHS")
        if solver is None:
            backend_name = "CBC"
            solver = pywraplp.Solver.CreateSolver("CBC")

        if solver is None or len(pair_scores) > 12_000:
            assignments, deferred = self._solve_scipy_fallback(
                orders_in, candidate_batches, avail_riders, pair_scores, defer_penalties
            )
            elapsed = (time.perf_counter() - t0) * 1000.0
            return (assignments, deferred, "SCIPY_LSA", elapsed)

        remaining_ms = max(
            40, self.solver_cap_ms - int((time.perf_counter() - t0) * 1000.0) - 30
        )
        solver.SuppressOutput()
        if backend_name == "HIGHS":
            is_dense = len(orders_in) > 100
            gap = "0.05" if is_dense else "0.01"
            presolve = "off" if is_dense else "choose"
            time_sec = max(0.05, remaining_ms / 1000.0)
            solver.SetSolverSpecificParametersAsString(
                f"output_flag = false\nmip_rel_gap = {gap}\nthreads = 1\npresolve = {presolve}\ntime_limit = {time_sec:.3f}"
            )

        covered_order_ids: Set[int] = set()
        for (bi, _ri) in pair_scores:
            covered_order_ids.update(candidate_batches[bi].order_ids)

        obj = solver.Objective()
        obj.SetMinimization()

        order_constraints: Dict[int, pywraplp.Constraint] = {}
        y_vars: Dict[int, pywraplp.Variable] = {}
        for order in orders_in:
            oid = order.order_id
            if oid not in covered_order_ids:
                continue
            # Exact set-partitioning constraint: sum_{r,b: i in b} x_{r,b} + y_i == 1
            ct = solver.Constraint(1.0, 1.0, f"ord_{oid}")
            y_var = solver.BoolVar(f"y_{oid}")
            ct.SetCoefficient(y_var, 1.0)
            obj.SetCoefficient(y_var, defer_penalties[oid])
            order_constraints[oid] = ct
            y_vars[oid] = y_var

        rider_constraints: Dict[int, pywraplp.Constraint] = {}
        x_vars: Dict[Tuple[int, int], Tuple[pywraplp.Variable, float, float, bool]] = {}

        for (bi, ri), (cost, est_dur, is_enr) in pair_scores.items():
            var = solver.BoolVar(f"x_{bi}_{ri}")
            x_vars[(bi, ri)] = (var, cost, est_dur, is_enr)
            obj.SetCoefficient(var, cost)

            r_ct = rider_constraints.get(ri)
            if r_ct is None:
                # Each rider assigned at most one micro-batch: sum_b x_{r,b} <= 1
                r_ct = solver.Constraint(-solver.infinity(), 1.0, f"rid_{ri}")
                rider_constraints[ri] = r_ct
            r_ct.SetCoefficient(var, 1.0)

            for oid in candidate_batches[bi].order_ids:
                o_ct = order_constraints.get(oid)
                if o_ct is not None:
                    o_ct.SetCoefficient(var, 1.0)

        solver.SetTimeLimit(remaining_ms)
        status = solver.Solve()

        if status not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
            assignments, deferred = self._solve_scipy_fallback(
                orders_in, candidate_batches, avail_riders, pair_scores, defer_penalties
            )
            elapsed = (time.perf_counter() - t0) * 1000.0
            return (assignments, deferred, "SCIPY_LSA", elapsed)

        assignments: List[BatchAssignment] = []
        for (bi, ri), (var, cost, est_dur, is_enr) in x_vars.items():
            if var.solution_value() > 0.5:
                batch = candidate_batches[bi]
                rider = avail_riders[ri]
                assignments.append(
                    BatchAssignment(
                        rider_id=rider.rider_id,
                        store_id=batch.store_id,
                        order_ids=list(batch.order_ids),
                        route_stop_order_ids=list(batch.order_ids),
                        estimated_trip_min=round(est_dur, 3),
                        dispatch_cost=round(cost, 4),
                        is_enroute_lookahead=is_enr,
                    )
                )

        deferred_order_ids = [
            order.order_id
            for order in orders_in
            if order.order_id not in y_vars or y_vars[order.order_id].solution_value() > 0.5
        ]
        elapsed = (time.perf_counter() - t0) * 1000.0
        return (assignments, deferred_order_ids, backend_name, elapsed)
