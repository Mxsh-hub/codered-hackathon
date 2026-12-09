"""Proactive H3 Resolution-8 demand forecasting and transportation LP rider repositioning."""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from scipy.optimize import linprog

from engine.shared.config import (
    MANDATORY_BREAK_TRIGGER_MIN,
    ROAD_DETOUR_FACTOR,
)
from engine.shared.contracts import (
    DarkStoreState,
    OrderEvent,
    RepositionCommand,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    euclidean_km,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)


def _open_stores(snapshot: WorldSnapshot) -> List[DarkStoreState]:
    """Return open dark stores from snapshot, falling back to canonical Bengaluru stores."""
    if snapshot.stores:
        return [s for s in snapshot.stores if not s.shutdown_active]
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


class H3DemandRepositioner:
    """Tracks H3 Res-8 arrivals, forecasts 2-min demand, and runs a transportation LP."""

    def __init__(
        self,
        interval_min: float = 2.0,
        lookback_window_min: float = 10.0,
        min_dist_km: float = 0.7,
        max_dist_km: float = 2.2,
        detour_factor: float = ROAD_DETOUR_FACTOR,
    ) -> None:
        self.interval_min = float(interval_min)
        self.lookback_window_min = float(lookback_window_min)
        self.min_dist_km = float(min_dist_km)
        self.max_dist_km = float(max_dist_km)
        self.detour_factor = float(detour_factor)

        self._last_reposition_min: float = -10.0
        self._seen_order_ids: Set[int] = set()
        self._cell_arrivals: Dict[str, List[float]] = {}
        self._cell_coords: Dict[str, Tuple[float, float]] = {}

    def record_arrivals(
        self, orders: Sequence[OrderEvent], sim_min: float
    ) -> None:
        """Record new order arrivals per H3 Res-8 cell and prune expired history."""
        cutoff = sim_min - self.lookback_window_min
        for order in orders:
            if order.order_id in self._seen_order_ids:
                continue
            self._seen_order_ids.add(order.order_id)
            cell = order.h3_cell or local_km_to_h3(order.x_km, order.z_km)
            ts = min(sim_min, order.placed_min)
            if ts >= cutoff:
                self._cell_arrivals.setdefault(cell, []).append(ts)
                self._cell_coords.setdefault(cell, (order.x_km, order.z_km))

        empty_cells: List[str] = []
        for cell, timestamps in self._cell_arrivals.items():
            kept = [t for t in timestamps if t >= cutoff]
            if kept:
                self._cell_arrivals[cell] = kept
            else:
                empty_cells.append(cell)
        for cell in empty_cells:
            self._cell_arrivals.pop(cell, None)
            self._cell_coords.pop(cell, None)

        if len(self._seen_order_ids) > 20_000:
            # Keep memory bounded across long multi-day runs
            self._seen_order_ids.clear()

    def forecast_2min_demand(self, sim_min: float) -> Dict[str, float]:
        """Forecast expected 2-minute order demand per H3 Res-8 cell."""
        cutoff = sim_min - self.lookback_window_min
        recent_cutoff = sim_min - 4.0
        horizon = 2.0
        forecasts: Dict[str, float] = {}

        for cell, timestamps in self._cell_arrivals.items():
            weighted_hits = 0.0
            for ts in timestamps:
                if ts < cutoff:
                    continue
                weighted_hits += 1.4 if ts >= recent_cutoff else 0.7
            if weighted_hits > 0.0:
                rate_per_min = weighted_hits / max(1.0, self.lookback_window_min)
                forecasts[cell] = round(rate_per_min * horizon, 4)

        return forecasts

    def _store_forecast_scores(
        self,
        stores: Sequence[DarkStoreState],
        h3_forecast: Dict[str, float],
    ) -> Dict[int, float]:
        """Aggregate 2-min H3 Res-8 demand forecasts onto nearest open dark store."""
        scores: Dict[int, float] = {s.store_id: 0.0 for s in stores}
        if not stores or not h3_forecast:
            return scores

        for cell, demand in h3_forecast.items():
            cx, cz = self._cell_coords.get(cell, (0.0, 0.0))
            nearest = min(stores, key=lambda s: euclidean_km(cx, cz, s.x_km, s.z_km))
            scores[nearest.store_id] += demand
        return scores

    def _solve_transport_lp(
        self,
        surplus_riders: Sequence[Tuple[RiderState, int]],
        deficit_stores: Sequence[Tuple[DarkStoreState, int, float]],
        store_surplus: Dict[int, int],
    ) -> List[Tuple[RiderState, DarkStoreState, float]]:
        """Solve transportation LP via scipy.optimize.linprog to assign surplus riders."""
        edges: List[Tuple[int, int, float]] = []
        for r_idx, (rider, _origin_sid) in enumerate(surplus_riders):
            for s_idx, (store, _def_mag, _fscore) in enumerate(deficit_stores):
                dist = road_distance_km(
                    rider.x_km, rider.z_km, store.x_km, store.z_km, self.detour_factor
                )
                if self.min_dist_km <= dist <= self.max_dist_km:
                    edges.append((r_idx, s_idx, dist))

        if not edges:
            return []

        n_edges = len(edges)
        c = np.zeros(n_edges, dtype=np.float64)
        for e_idx, (_r_idx, s_idx, dist) in enumerate(edges):
            _store, def_mag, fscore = deficit_stores[s_idx]
            c[e_idx] = dist - (20.0 + 3.0 * def_mag + 2.0 * fscore)

        rows: List[np.ndarray] = []
        rhs: List[float] = []

        # 1. Each surplus rider moves at most once
        for r_idx in range(len(surplus_riders)):
            row = np.zeros(n_edges, dtype=np.float64)
            has_col = False
            for e_idx, (er, _es, _d) in enumerate(edges):
                if er == r_idx:
                    row[e_idx] = 1.0
                    has_col = True
            if has_col:
                rows.append(row)
                rhs.append(1.0)

        # 2. Each deficit store receives at most min(3, deficit_magnitude) riders
        for s_idx, (_store, def_mag, _fscore) in enumerate(deficit_stores):
            row = np.zeros(n_edges, dtype=np.float64)
            has_col = False
            for e_idx, (_er, es, _d) in enumerate(edges):
                if es == s_idx:
                    row[e_idx] = 1.0
                    has_col = True
            if has_col:
                rows.append(row)
                rhs.append(float(min(3, max(1, def_mag))))

        # 3. Each surplus origin store retains enough idle riders to stay non-deficit
        origin_sids = sorted({origin_sid for _r, origin_sid in surplus_riders})
        for origin_sid in origin_sids:
            avail = store_surplus.get(origin_sid, 0)
            row = np.zeros(n_edges, dtype=np.float64)
            has_col = False
            for e_idx, (er, _es, _d) in enumerate(edges):
                if surplus_riders[er][1] == origin_sid:
                    row[e_idx] = 1.0
                    has_col = True
            if has_col:
                rows.append(row)
                rhs.append(float(max(0, avail)))

        a_ub = np.vstack(rows)
        b_ub = np.asarray(rhs, dtype=np.float64)

        res = linprog(
            c=c,
            A_ub=a_ub,
            b_ub=b_ub,
            bounds=(0.0, 1.0),
            method="highs",
        )
        if not res.success or res.x is None:
            return []

        selected: List[Tuple[RiderState, DarkStoreState, float]] = []
        used_riders: Set[int] = set()
        store_counts: Dict[int, int] = {}
        origin_used: Dict[int, int] = {}

        # Sort fractional/binary LP weights descending to honor all constraints deterministically
        ranked = sorted(range(n_edges), key=lambda idx: res.x[idx], reverse=True)
        for e_idx in ranked:
            if res.x[e_idx] <= 0.5:
                break
            r_idx, s_idx, _dist = edges[e_idx]
            rider, origin_sid = surplus_riders[r_idx]
            store, def_mag, fscore = deficit_stores[s_idx]
            if rider.rider_id in used_riders:
                continue
            if store_counts.get(store.store_id, 0) >= min(3, max(1, def_mag)):
                continue
            if origin_used.get(origin_sid, 0) >= store_surplus.get(origin_sid, 0):
                continue

            used_riders.add(rider.rider_id)
            store_counts[store.store_id] = store_counts.get(store.store_id, 0) + 1
            origin_used[origin_sid] = origin_used.get(origin_sid, 0) + 1
            selected.append((rider, store, fscore))

        return selected

    def reposition(
        self,
        snapshot: WorldSnapshot,
        force: bool = False,
    ) -> List[RepositionCommand]:
        """Every 2.0 sim minutes, run transportation LP to rebalance surplus idle riders."""
        sim_min = snapshot.sim_min
        if not force and (sim_min - self._last_reposition_min) < self.interval_min:
            return []

        self.record_arrivals(snapshot.active_orders, sim_min)
        stores = _open_stores(snapshot)
        if not stores:
            self._last_reposition_min = sim_min
            return []

        h3_forecast = self.forecast_2min_demand(sim_min)
        store_forecast = self._store_forecast_scores(stores, h3_forecast)

        eligible_idle: List[RiderState] = [
            r
            for r in snapshot.riders
            if r.status == RiderStatus.IDLE
            and not r.dropped_for_rain
            and r.consec_work_min < MANDATORY_BREAK_TRIGGER_MIN
        ]
        if not eligible_idle:
            self._last_reposition_min = sim_min
            return []

        store_balance: Dict[int, int] = {}
        deficit_stores: List[Tuple[DarkStoreState, int, float]] = []

        for store in stores:
            idle_near = sum(
                1
                for r in eligible_idle
                if euclidean_km(r.x_km, r.z_km, store.x_km, store.z_km) <= 0.9
            )
            fscore = store_forecast.get(store.store_id, 0.0)
            pressure = store.queue_count + store.picking_count + store.packed_wait_count + fscore
            balance = idle_near - math.ceil(pressure * 0.65)
            store_balance[store.store_id] = balance
            if balance <= -2:
                deficit_stores.append((store, abs(balance), fscore))

        self._last_reposition_min = sim_min
        if not deficit_stores:
            return []

        deficit_stores.sort(key=lambda item: (-item[1], -item[2], item[0].store_id))

        surplus_riders: List[Tuple[RiderState, int]] = []
        for rider in eligible_idle:
            nearest_store = min(
                stores,
                key=lambda s: euclidean_km(rider.x_km, rider.z_km, s.x_km, s.z_km),
            )
            if store_balance.get(nearest_store.store_id, 0) >= 1:
                surplus_riders.append((rider, nearest_store.store_id))

        if not surplus_riders:
            return []

        assignments = self._solve_transport_lp(
            surplus_riders, deficit_stores, store_balance
        )
        commands: List[RepositionCommand] = []
        for rider, target_store, fscore in assignments:
            target_h3 = target_store.h3_cell or local_km_to_h3(
                target_store.x_km, target_store.z_km
            )
            target_lat, target_lon = local_km_to_latlon(
                target_store.x_km, target_store.z_km
            )
            commands.append(
                RepositionCommand(
                    rider_id=rider.rider_id,
                    target_store_id=target_store.store_id,
                    target_h3_cell=target_h3,
                    target_x_km=target_store.x_km,
                    target_z_km=target_store.z_km,
                    target_lat=target_lat,
                    target_lon=target_lon,
                    predicted_demand_score=round(fscore, 4),
                )
            )
        return commands
