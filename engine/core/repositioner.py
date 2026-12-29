"""Proactive H3 Resolution-8 demand forecasting and transportation LP rider repositioning."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from scipy.optimize import linprog

from engine.shared.config import (
    MANDATORY_BREAK_TRIGGER_MIN,
    ROAD_DETOUR_FACTOR,
)
from engine.shared.contracts import (
    DarkStoreState,
    OperationalRegime,
    OrderEvent,
    RepositionCommand,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    cell_neighbors,
    cell_to_local_km,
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
        max_dist_km: float = 2.0,
        detour_factor: float = ROAD_DETOUR_FACTOR,
        rider_cooldown_min: float = 10.0,
        supply_radius_km: float = 1.4,
        min_target_live_load: int = 4,
        min_deficit: int = 3,
        min_origin_surplus: int = 2,
        demand_model: Optional[Any] = None,
    ) -> None:
        self.interval_min = float(interval_min)
        self.lookback_window_min = float(lookback_window_min)
        self.min_dist_km = float(min_dist_km)
        self.max_dist_km = float(max_dist_km)
        self.detour_factor = float(detour_factor)
        self.rider_cooldown_min = float(rider_cooldown_min)
        self.supply_radius_km = float(supply_radius_km)
        self.min_target_live_load = int(min_target_live_load)
        self.min_deficit = int(min_deficit)
        self.min_origin_surplus = int(min_origin_surplus)

        self._demand_model: Optional[Any] = demand_model
        self._demand_model_load_attempted: bool = demand_model is not None

        self._last_reposition_min: float = -10.0
        self._last_rider_move_min: Dict[int, float] = {}
        self._seen_order_ids: Set[int] = set()
        self._cell_arrivals: Dict[str, List[float]] = {}
        self._cell_coords: Dict[str, Tuple[float, float]] = {}

    def _resolve_demand_model(self) -> Optional[Any]:
        """Lazily load OnnxDemandModel if available without ever crashing."""
        if self._demand_model is not None:
            return self._demand_model
        if self._demand_model_load_attempted:
            return None
        self._demand_model_load_attempted = True
        try:
            from engine.demand.infer_demand_onnx import OnnxDemandModel

            self._demand_model = OnnxDemandModel()
        except Exception:
            self._demand_model = None
        return self._demand_model

    def _cell_rate_and_lags(
        self, cell: str, sim_min: float
    ) -> Tuple[float, float, float, float]:
        """Compute (baseline_2m, count_5m, count_10m, count_30m) for an H3 cell."""
        timestamps = self._cell_arrivals.get(cell, ())
        cutoff_10 = sim_min - self.lookback_window_min
        recent_4 = sim_min - 4.0
        cutoff_5 = sim_min - 5.0
        cutoff_30 = sim_min - 30.0
        weighted_hits = 0.0
        c5 = 0.0
        c10 = 0.0
        c30 = 0.0
        for ts in timestamps:
            if ts >= cutoff_30 and ts <= sim_min:
                c30 += 1.0
            if ts >= cutoff_10 and ts <= sim_min:
                c10 += 1.0
                weighted_hits += 1.4 if ts >= recent_4 else 0.7
            if ts >= cutoff_5 and ts <= sim_min:
                c5 += 1.0
        rate_per_min = weighted_hits / max(1.0, self.lookback_window_min)
        return (rate_per_min * 2.0, c5, c10, c30)

    def _build_cell_record(
        self,
        *,
        cell: str,
        sim_min: float,
        store_id: int,
        dist_km: float,
        store_relative_rank: float,
        hub_norm_ratio_15m: float,
        neighbor_orders_15m: float,
        queue_count: int,
        picking_count: int,
        active_pickers: int,
        stockout_active: bool,
        is_raining: bool,
        rain_prob_30m: float,
        count_5m: float,
        count_15m: float,
        count_30m: float,
        count_60m: float,
        hawkes_lam: float,
    ) -> Dict[str, Any]:
        """Build a feature dict aligned exactly with engine.demand.features.DEMAND_FEATURE_NAMES."""
        minute_of_day = sim_min % 1440.0
        hour_of_day = minute_of_day / 60.0
        ewma_ratio = (count_15m + 0.5) / (max(count_60m / 4.0, 0.25) + 0.5)
        picker_util = min(
            1.0, (queue_count + picking_count) / max(1.0, float(active_pickers) * 2.0)
        )
        return {
            "orders_last_5m": float(count_5m),
            "orders_last_15m": float(count_15m),
            "orders_last_30m": float(count_30m),
            "orders_last_60m": float(count_60m),
            "ewma_ratio_15m_vs_60m": float(ewma_ratio),
            "same_hour_yesterday": float(max(count_30m, count_60m * 0.5)),
            "h3_k1_neighbor_orders_15m": float(neighbor_orders_15m),
            "dist_to_nearest_store_km": float(max(0.05, dist_km)),
            "store_relative_rank": float(max(0.0, min(1.0, store_relative_rank))),
            "hub_norm_ratio_15m": float(max(0.0, min(1.0, hub_norm_ratio_15m))),
            "sin_hour": math.sin(2.0 * math.pi * hour_of_day / 24.0),
            "cos_hour": math.cos(2.0 * math.pi * hour_of_day / 24.0),
            "is_weekend": 0.0,
            "is_payday_window": 0.0,
            "active_stockout_flag": 1.0 if stockout_active else 0.0,
            "picker_utilization": float(picker_util),
            "is_raining": 1.0 if is_raining else 0.0,
            "rain_forecast_next_30m": float(max(0.0, min(1.0, rain_prob_30m))),
            "hawkes_lambda_now": float(max(0.0, hawkes_lam)),
        }

    def _cell_window_counts(
        self, cell: str, sim_min: float
    ) -> Tuple[float, float, float, float]:
        """Compute causal (orders_5m, orders_15m, orders_30m, orders_60m) for one H3 cell."""
        timestamps = self._cell_arrivals.get(cell, ())
        c5 = c15 = c30 = c60 = 0.0
        for ts in timestamps:
            if ts > sim_min:
                continue
            age = sim_min - ts
            if age <= 5.0:
                c5 += 1.0
            if age <= 15.0:
                c15 += 1.0
            if age <= 30.0:
                c30 += 1.0
            if age <= 60.0:
                c60 += 1.0
        # Extrapolate 15m/30m/60m smoothly when lookback_window_min < 60
        if self.lookback_window_min < 15.0 and c15 > 0.0:
            scale = min(3.0, 15.0 / max(1.0, self.lookback_window_min))
            c15 *= scale
            c30 = max(c30, c15 * 1.9)
            c60 = max(c60, c30 * 1.9)
        return (c5, c15, c30, c60)

    def _store_rank_map(self, stores: Sequence[DarkStoreState]) -> Dict[int, float]:
        """Compute relative demand rank in [0, 1] across stores (0 = busiest)."""
        if not stores:
            return {}
        ordered = sorted(
            stores,
            key=lambda s: (-(s.queue_count + s.picking_count + s.orders_served), s.store_id),
        )
        denom = max(1, len(ordered) - 1)
        return {s.store_id: idx / denom for idx, s in enumerate(ordered)}

    @staticmethod
    def _hawkes_params_for_store(model: Any, store_id: int) -> Tuple[float, float, float]:
        """Read (mu, alpha, beta) from OnnxDemandModel.get_hawkes_params()."""
        mu, alpha, beta = 0.08, 0.14, 0.18
        if model is None or not hasattr(model, "get_hawkes_params"):
            return (mu, alpha, beta)
        try:
            raw = model.get_hawkes_params()
        except Exception:
            return (mu, alpha, beta)
        if not isinstance(raw, dict):
            return (mu, alpha, beta)
        by_store = raw.get("by_store") if isinstance(raw.get("by_store"), dict) else raw
        entry = by_store.get(str(store_id)) or by_store.get(store_id)
        if not isinstance(entry, dict):
            entry = raw.get("default_params") if isinstance(raw.get("default_params"), dict) else {}
        try:
            mu = float(entry.get("mu", mu))
            alpha = float(entry.get("alpha", alpha))
            beta = float(entry.get("beta", beta))
        except (TypeError, ValueError):
            return (0.08, 0.14, 0.18)
        if not (0.0 < alpha < beta):
            return (max(0.01, mu), 0.14, 0.18)
        return (max(0.01, mu), alpha, beta)

    @staticmethod
    def _eval_hawkes_lambda(
        arrivals: Sequence[float],
        sim_min: float,
        mu: float,
        alpha: float,
        beta: float,
    ) -> float:
        """Compute instantaneous Hawkes intensity using engine.demand.hawkes_mle when available."""
        try:
            from engine.demand.hawkes_mle import hawkes_lambda_now

            return hawkes_lambda_now(arrivals, sim_min, mu=mu, alpha=alpha, beta=beta)
        except Exception:
            exc = sum(
                alpha * math.exp(-beta * (sim_min - ts))
                for ts in arrivals
                if ts <= sim_min and (sim_min - ts) * beta <= 35.0
            )
            return float(max(0.0, mu + exc))

    @staticmethod
    def _extract_p50_p90(pred: Any) -> Tuple[Optional[float], Optional[float]]:
        """Safely extract (p50_30m, p90_30m) from a prediction dict."""
        if not isinstance(pred, dict):
            return (None, None)
        p50_raw = pred.get("p50_30m")
        if p50_raw is None:
            p50_raw = pred.get("p50")
        if p50_raw is None:
            p50_raw = pred.get("pred_p50")
        p90_raw = pred.get("p90_30m")
        if p90_raw is None:
            p90_raw = pred.get("p90")
        if p90_raw is None:
            p90_raw = pred.get("pred_p90")
        p50 = float(p50_raw) if isinstance(p50_raw, (int, float)) and math.isfinite(p50_raw) else None
        p90 = float(p90_raw) if isinstance(p90_raw, (int, float)) and math.isfinite(p90_raw) else None
        if p50 is not None:
            p50 = max(0.0, p50)
        if p90 is not None:
            p90 = max(p50 if p50 is not None else 0.0, p90)
        return (p50, p90)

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

    def forecast_2min_demand(
        self,
        sim_min: float,
        *,
        stores: Optional[Sequence[DarkStoreState]] = None,
        is_raining: bool = False,
        rain_prob_30m: float = 0.0,
    ) -> Dict[str, float]:
        """Forecast expected 2-minute order demand per H3 Res-8 cell.

        Uses the exact recency-weighted arrival rate as baseline and blends in
        ONNX LightGBM 30m->2m predictions when ``OnnxDemandModel.is_loaded``.
        """
        forecasts: Dict[str, float] = {}
        cell_lags: Dict[str, Tuple[float, float, float]] = {}

        for cell in self._cell_arrivals:
            baseline_2m, c5, c10, c30 = self._cell_rate_and_lags(cell, sim_min)
            if baseline_2m > 0.0:
                forecasts[cell] = round(baseline_2m, 4)
                cell_lags[cell] = (c5, c10, c30)

        if not forecasts:
            return forecasts

        model = self._resolve_demand_model()
        if model is None or not getattr(model, "is_loaded", False):
            return forecasts

        try:
            cells = list(forecasts.keys())
            store_list = list(stores) if stores else []
            rank_map = self._store_rank_map(store_list)
            counts_by_cell = {c: self._cell_window_counts(c, sim_min) for c in cells}
            hub_15m = max(1.0, sum(v[1] for v in counts_by_cell.values()))
            records: List[Dict[str, Any]] = []
            for cell in cells:
                cx, cz = self._cell_coords.get(cell) or cell_to_local_km(cell)
                if store_list:
                    nearest = min(
                        store_list, key=lambda s: euclidean_km(cx, cz, s.x_km, s.z_km)
                    )
                    dist_km = euclidean_km(cx, cz, nearest.x_km, nearest.z_km)
                    sid = nearest.store_id
                    q_cnt = nearest.queue_count
                    p_cnt = nearest.picking_count
                    act_p = nearest.active_pickers
                    s_stockout = bool(nearest.stockout_active)
                else:
                    dist_km = 0.5
                    sid = 0
                    q_cnt = p_cnt = 0
                    act_p = 6
                    s_stockout = False
                c5, c15, c30, c60 = counts_by_cell[cell]
                nbr_15m = sum(
                    counts_by_cell[nb][1]
                    for nb in cell_neighbors(cell, k=1)
                    if nb != cell and nb in counts_by_cell
                )
                mu, alpha, beta = self._hawkes_params_for_store(model, sid)
                h_lam = self._eval_hawkes_lambda(
                    self._cell_arrivals.get(cell, ()), sim_min, mu, alpha, beta
                )
                records.append(
                    self._build_cell_record(
                        cell=cell,
                        sim_min=sim_min,
                        store_id=sid,
                        dist_km=dist_km,
                        store_relative_rank=rank_map.get(sid, 0.5),
                        hub_norm_ratio_15m=c15 / hub_15m,
                        neighbor_orders_15m=nbr_15m,
                        queue_count=q_cnt,
                        picking_count=p_cnt,
                        active_pickers=act_p,
                        stockout_active=s_stockout,
                        is_raining=is_raining,
                        rain_prob_30m=rain_prob_30m,
                        count_5m=c5,
                        count_15m=c15,
                        count_30m=c30,
                        count_60m=c60,
                        hawkes_lam=h_lam,
                    )
                )
            preds = model.predict_records(records)
            if isinstance(preds, list) and len(preds) == len(cells):
                blended: Dict[str, float] = {}
                for cell, pred in zip(cells, preds):
                    p50_30m, _p90_30m = self._extract_p50_p90(pred)
                    if p50_30m is not None:
                        ml_2m = p50_30m / 15.0
                        blended[cell] = round(0.5 * forecasts[cell] + 0.5 * ml_2m, 4)
                    else:
                        blended[cell] = forecasts[cell]
                return blended
        except Exception:
            return forecasts

        return forecasts

    def forecast_h3_30m_cells(
        self,
        sim_min: float,
        *,
        stores: Sequence[DarkStoreState],
        is_raining: bool = False,
        rain_prob_30m: float = 0.0,
    ) -> List[Dict[str, Any]]:
        """Project 30-minute H3 Res-8 demand cells for the 3D Now <-> ML +30m slider."""
        store_list = list(stores)
        cell_set: Set[str] = set(self._cell_arrivals.keys())
        store_weights_by_cell: Dict[str, Tuple[DarkStoreState, float]] = {}

        for st in store_list:
            center_cell = st.h3_cell or local_km_to_h3(st.x_km, st.z_km)
            cell_set.add(center_cell)
            store_weights_by_cell[center_cell] = (st, 1.0)
            for nb in cell_neighbors(center_cell, k=1):
                cell_set.add(nb)
                if nb not in store_weights_by_cell:
                    store_weights_by_cell[nb] = (st, 0.55 if nb != center_cell else 1.0)

        if not cell_set:
            return []

        model = self._resolve_demand_model()
        model_loaded = model is not None and bool(getattr(model, "is_loaded", False))
        ordered_cells = sorted(cell_set)

        store_ml: Dict[int, Tuple[float, float]] = {}
        if model_loaded and store_list:
            try:
                rank_map = self._store_rank_map(store_list)
                store_loads = {
                    s.store_id: float(max(0, s.queue_count + s.picking_count))
                    for s in store_list
                }
                hub_load_15m = max(1.0, sum(max(1.0, v * 1.5) for v in store_loads.values()))
                store_records: List[Dict[str, Any]] = []
                for st in store_list:
                    load = store_loads[st.store_id]
                    c5 = max(0.5, load * 0.5)
                    c15 = max(1.0, load * 1.5)
                    c30 = max(2.0, load * 2.8)
                    c60 = max(4.0, load * 5.2)
                    mu, alpha, beta = self._hawkes_params_for_store(model, st.store_id)
                    store_arrs: List[float] = []
                    st_cell = st.h3_cell or local_km_to_h3(st.x_km, st.z_km)
                    for nb in [st_cell] + cell_neighbors(st_cell, k=1):
                        store_arrs.extend(self._cell_arrivals.get(nb, ()))
                    h_lam = self._eval_hawkes_lambda(
                        store_arrs, sim_min, mu, alpha, beta
                    )
                    store_records.append(
                        self._build_cell_record(
                            cell=st_cell,
                            sim_min=sim_min,
                            store_id=st.store_id,
                            dist_km=0.18,
                            store_relative_rank=rank_map.get(st.store_id, 0.5),
                            hub_norm_ratio_15m=c15 / hub_load_15m,
                            neighbor_orders_15m=c15 * 0.65,
                            queue_count=st.queue_count,
                            picking_count=st.picking_count,
                            active_pickers=st.active_pickers,
                            stockout_active=bool(st.stockout_active),
                            is_raining=is_raining,
                            rain_prob_30m=rain_prob_30m,
                            count_5m=c5,
                            count_15m=c15,
                            count_30m=c30,
                            count_60m=c60,
                            hawkes_lam=h_lam,
                        )
                    )
                preds = model.predict_records(store_records)
                if isinstance(preds, list) and len(preds) == len(store_list):
                    for st, pred in zip(store_list, preds):
                        p50, p90 = self._extract_p50_p90(pred)
                        if p50 is not None:
                            store_ml[st.store_id] = (
                                p50,
                                p90 if p90 is not None else p50 * 1.25,
                            )
            except Exception:
                store_ml = {}

        # Count how many candidate cells map to each store for clean spatial disaggregation
        cell_weight_sum: Dict[int, float] = {s.store_id: 0.0 for s in store_list}
        cell_assignments: List[Tuple[str, float, float, Optional[DarkStoreState], float, float]] = []
        for cell in ordered_cells:
            cx, cz = self._cell_coords.get(cell) or cell_to_local_km(cell)
            base_2m, _c5, _c10, _c30 = self._cell_rate_and_lags(cell, sim_min)
            obs_30m = base_2m * 15.0
            if cell in store_weights_by_cell:
                st, w_prior = store_weights_by_cell[cell]
            elif store_list:
                st = min(store_list, key=lambda s: euclidean_km(cx, cz, s.x_km, s.z_km))
                dist = euclidean_km(cx, cz, st.x_km, st.z_km)
                w_prior = max(0.25, math.exp(-dist / 1.5))
            else:
                st = None
                w_prior = 1.0
            weight = w_prior + 0.35 * obs_30m
            if st is not None:
                cell_weight_sum[st.store_id] = cell_weight_sum.get(st.store_id, 0.0) + weight
            cell_assignments.append((cell, cx, cz, st, weight, obs_30m))

        raw_rows: List[Tuple[str, float, float, float, float]] = []
        rain_factor = 1.0 + (0.28 if is_raining else 0.18 * max(0.0, min(1.0, rain_prob_30m)))
        for cell, cx, cz, st, weight, obs_30m in cell_assignments:
            if st is not None and st.store_id in store_ml:
                st_p50, st_p90 = store_ml[st.store_id]
                share = weight / max(1e-6, cell_weight_sum.get(st.store_id, 1.0))
                p50 = max(obs_30m * 0.5, st_p50 * share)
                p90 = max(p50 * 1.1, st_p90 * share)
            elif st is not None:
                load = float(st.queue_count + st.picking_count + st.packed_wait_count)
                prior = max(0.6, (load * 1.6 + float(st.active_pickers) * 0.45) * rain_factor)
                share = weight / max(1e-6, cell_weight_sum.get(st.store_id, 1.0))
                p50 = max(obs_30m, prior * share)
                p90 = p50 * (1.35 if is_raining else 1.24)
            else:
                p50 = max(0.2, obs_30m * rain_factor)
                p90 = p50 * 1.3
            raw_rows.append((cell, cx, cz, p50, p90))

        max_p90 = max((row[4] for row in raw_rows), default=1.0)
        eff_speed_mult = (
            0.72 if is_raining else round(max(0.65, 1.0 - 0.18 * max(0.0, min(1.0, rain_prob_30m))), 3)
        )

        result: List[Dict[str, Any]] = []
        for cell, cx, cz, p50, p90 in raw_rows:
            norm_intensity = min(1.0, max(0.08, p90 / max(1e-6, max_p90)))
            result.append(
                {
                    "h3_cell": cell,
                    "x_km": round(cx, 3),
                    "z_km": round(cz, 3),
                    "intensity": round(norm_intensity, 3),
                    "speed_mult": eff_speed_mult,
                    "kind": "demand",
                    "p50_30m": round(p50, 2),
                    "p90_30m": round(p90, 2),
                }
            )
        result.sort(key=lambda item: (-item["intensity"], -item["p90_30m"], item["h3_cell"]))
        return result[:80]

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
            # Higher dead-km weight so only short, high-deficit moves clear the LP threshold
            c[e_idx] = 3.0 * dist - (8.0 + 2.5 * def_mag + 1.0 * fscore)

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

        # 2. Each deficit store receives at most min(2, max(1, def_mag // 2)) riders
        for s_idx, (_store, def_mag, _fscore) in enumerate(deficit_stores):
            row = np.zeros(n_edges, dtype=np.float64)
            has_col = False
            for e_idx, (_er, es, _d) in enumerate(edges):
                if es == s_idx:
                    row[e_idx] = 1.0
                    has_col = True
            if has_col:
                rows.append(row)
                rhs.append(float(min(2, max(1, def_mag // 2))))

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
            if store_counts.get(store.store_id, 0) >= min(2, max(1, def_mag // 2)):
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

        # Avoid burning empty-km or starving stores during rain or crisis overload
        if snapshot.is_raining or snapshot.regime in (
            OperationalRegime.RAIN_SURGE,
            OperationalRegime.RAIN_AND_STOCKOUT,
            OperationalRegime.CRISIS_OVERLOAD,
        ):
            self._last_reposition_min = sim_min
            return []

        h3_forecast = self.forecast_2min_demand(
            sim_min,
            stores=stores,
            is_raining=bool(snapshot.is_raining),
        )
        store_forecast = self._store_forecast_scores(stores, h3_forecast)

        eligible_idle: List[RiderState] = [
            r
            for r in snapshot.riders
            if r.status == RiderStatus.IDLE
            and not r.dropped_for_rain
            and r.consec_work_min < MANDATORY_BREAK_TRIGGER_MIN
        ]
        if len(eligible_idle) < 4:
            self._last_reposition_min = sim_min
            return []

        # Assign idle riders to their nearest open store so supply is never double-counted
        nearest_idle_by_store: Dict[int, List[RiderState]] = {s.store_id: [] for s in stores}
        for rider in eligible_idle:
            nearest = min(
                stores,
                key=lambda s: euclidean_km(rider.x_km, rider.z_km, s.x_km, s.z_km),
            )
            if (
                euclidean_km(rider.x_km, rider.z_km, nearest.x_km, nearest.z_km)
                <= self.supply_radius_km
            ):
                nearest_idle_by_store[nearest.store_id].append(rider)

        # Count riders already en-route repositioning or completing trips near each store soon
        inbound_by_store: Dict[int, int] = {s.store_id: 0 for s in stores}
        for rider in snapshot.riders:
            if rider.dropped_for_rain or rider.consec_work_min >= MANDATORY_BREAK_TRIGGER_MIN:
                continue
            if rider.status == RiderStatus.REPOSITIONING and rider.assigned_store_id in inbound_by_store:
                inbound_by_store[rider.assigned_store_id] += 1
            elif rider.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH):
                rem = rider.busy_until_min - sim_min
                if 0.0 <= rem <= 3.0:
                    nearest_ret = min(
                        stores,
                        key=lambda s: euclidean_km(
                            rider.next_free_x_km, rider.next_free_z_km, s.x_km, s.z_km
                        ),
                    )
                    if (
                        euclidean_km(
                            rider.next_free_x_km,
                            rider.next_free_z_km,
                            nearest_ret.x_km,
                            nearest_ret.z_km,
                        )
                        <= self.supply_radius_km
                    ):
                        inbound_by_store[nearest_ret.store_id] += 1

        store_balance: Dict[int, int] = {}
        origin_surplus: Dict[int, int] = {}
        deficit_stores: List[Tuple[DarkStoreState, int, float]] = []

        for store in stores:
            idle_near = len(nearest_idle_by_store[store.store_id])
            inbound = inbound_by_store[store.store_id]
            fscore = store_forecast.get(store.store_id, 0.0)
            live_load = store.queue_count + store.picking_count + store.packed_wait_count
            pressure = live_load + 0.5 * fscore
            # Deficit sees inbound returning/repositioning riders so we don't over-dispatch
            balance = (idle_near + inbound) - math.ceil(pressure * 0.75)
            store_balance[store.store_id] = balance
            # Origin surplus ignores inbound riders and keeps a >= 1 idle buffer on-site
            origin_surplus[store.store_id] = idle_near - math.ceil(live_load * 0.85) - 1
            if live_load >= self.min_target_live_load and balance <= -self.min_deficit:
                deficit_stores.append((store, abs(balance), fscore))

        self._last_reposition_min = sim_min
        if not deficit_stores:
            return []

        deficit_stores.sort(key=lambda item: (-item[1], -item[2], item[0].store_id))

        surplus_riders: List[Tuple[RiderState, int]] = []
        for store in stores:
            if origin_surplus.get(store.store_id, 0) < self.min_origin_surplus:
                continue
            for rider in nearest_idle_by_store[store.store_id]:
                last_move = self._last_rider_move_min.get(rider.rider_id, -1e9)
                if (sim_min - last_move) < self.rider_cooldown_min:
                    continue
                surplus_riders.append((rider, store.store_id))

        if not surplus_riders:
            return []

        assignments = self._solve_transport_lp(
            surplus_riders, deficit_stores, origin_surplus
        )
        commands: List[RepositionCommand] = []
        for rider, target_store, fscore in assignments:
            self._last_rider_move_min[rider.rider_id] = sim_min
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
