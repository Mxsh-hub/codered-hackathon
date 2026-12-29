"""CPU-only LightGBM Tweedie (P50) + Conformal Quantile (P90) demand trainer & ONNX exporter."""

from __future__ import annotations

import hashlib
import io
import json
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

import lightgbm as lgb
import numpy as np
import onnxruntime as ort
import onnxmltools
import pandas as pd
from onnxmltools.convert.common.data_types import FloatTensorType
from sklearn.metrics import mean_tweedie_deviance

from engine.demand.features import (
    DEMAND_FEATURE_NAMES,
    FEATURE_HUMAN_LABELS,
    h3_k1_neighbors,
    latlng_to_h3_res8,
)
from engine.demand.hawkes_mle import (
    DEFAULT_HAWKES_ALPHA,
    DEFAULT_HAWKES_BETA,
    DEFAULT_HAWKES_MU,
    fit_hawkes_mle,
    hawkes_expected_count,
    hawkes_intensity_at_queries,
)
from engine.shared.geo import BENGALURU_DARK_STORES, haversine_road_distance_km

MODEL_NAME: str = "lightgbm-tweedie-p90-onnx"
ONNX_INPUT_NAME: str = "float_input"
TWEEDIE_POWER: float = 1.5
BIN_MINUTES: float = 15.0
HORIZON_MINUTES: float = 30.0
CONFORMAL_ALPHA: float = 0.10
CONFORMAL_COVERAGE_TARGET: float = 0.90

DEFAULT_P50_ONNX_PATH: Path = Path("data/models/demand_p50.onnx")
DEFAULT_P90_ONNX_PATH: Path = Path("data/models/demand_p90.onnx")
DEFAULT_CALIBRATOR_PATH: Path = Path("data/models/demand_calibrator.json")
DEFAULT_METRICS_PATH: Path = Path("data/models/demand_metrics.json")
DEFAULT_IMPORTANCES_PATH: Path = Path("data/models/demand_feature_importances.json")
DEFAULT_HAWKES_PATH: Path = Path("data/models/hawkes_params.json")


@dataclass(frozen=True)
class DemandTrainingResult:
    """Summary returned after full offline demand model training & artifact export."""

    model_name: str
    dataset_rows: int
    metrics: Dict[str, Dict[str, Optional[float]]]
    top_features: List[Dict[str, Any]]
    hawkes_mle_summary: Dict[str, Any]
    onnx_p50_size_kb: float
    onnx_p90_size_kb: float
    onnx_total_size_kb: float
    onnx_max_diff_p50: float
    onnx_max_diff_p90: float
    onnx_mean_diff_p50: float
    onnx_mean_diff_p90: float
    single_row_mean_ms: float
    single_row_p99_ms: float
    p90_conformal_offset: float
    train_ms: float


# ---------------------------------------------------------------------------
# Metrics & Calibration Helpers
# ---------------------------------------------------------------------------
def _compute_metrics(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_p90: Optional[np.ndarray] = None,
) -> Dict[str, Optional[float]]:
    """Compute MAE, WAPE%, Tweedie(p=1.5) deviance, and optional empirical P90 coverage%."""
    yt = np.maximum(0.0, np.asarray(y_true, dtype=np.float64))
    yp = np.maximum(0.0, np.asarray(y_pred, dtype=np.float64))
    mae = float(np.mean(np.abs(yt - yp)))
    denom = float(np.sum(yt))
    wape_pct = (100.0 * float(np.sum(np.abs(yt - yp))) / denom) if denom > 1e-6 else 0.0
    tweedie_dev = float(
        mean_tweedie_deviance(yt, np.maximum(yp, 1e-4), power=TWEEDIE_POWER)
    )
    p90_cov: Optional[float] = None
    if y_p90 is not None:
        cov_arr = np.asarray(y_p90, dtype=np.float64) >= yt
        p90_cov = round(float(100.0 * np.mean(cov_arr)), 2)

    return {
        "mae": round(mae, 4),
        "wape_pct": round(wape_pct, 2),
        "tweedie_deviance": round(tweedie_dev, 4),
        "p90_coverage_pct": p90_cov,
    }


def _split_conformal_offset(
    y_cal: np.ndarray,
    raw_p90_cal: np.ndarray,
    coverage_target: float = CONFORMAL_COVERAGE_TARGET,
) -> float:
    """Compute additive split-conformal quantile offset for calibrated P90 upper bound."""
    yt = np.asarray(y_cal, dtype=np.float64)
    qp = np.asarray(raw_p90_cal, dtype=np.float64)
    n = int(yt.size)
    if n == 0:
        return 0.0
    scores = yt - qp
    q_level = min(1.0, math.ceil((n + 1) * coverage_target) / n)
    offset = float(np.quantile(scores, q_level, method="higher"))
    return round(offset, 4)


def _extract_feature_importances(
    model_p50: lgb.LGBMRegressor,
    model_p90: lgb.LGBMRegressor,
) -> List[Dict[str, Any]]:
    """Combine normalized gain importances across P50 & P90 heads with human labels."""
    gain_50 = np.asarray(
        model_p50.booster_.feature_importance(importance_type="gain"), dtype=np.float64
    )
    gain_90 = np.asarray(
        model_p90.booster_.feature_importance(importance_type="gain"), dtype=np.float64
    )
    s50 = float(np.sum(gain_50))
    s90 = float(np.sum(gain_90))
    norm_50 = (gain_50 / s50) if s50 > 0 else np.full_like(gain_50, 1.0 / len(gain_50))
    norm_90 = (gain_90 / s90) if s90 > 0 else np.full_like(gain_90, 1.0 / len(gain_90))
    blended = 0.70 * norm_50 + 0.30 * norm_90
    total = float(np.sum(blended))
    pct = (100.0 * blended / total) if total > 0 else np.zeros_like(blended)

    items = [
        {
            "name": name,
            "label": FEATURE_HUMAN_LABELS.get(name, name),
            "importance_pct": round(float(pct[i]), 2),
        }
        for i, name in enumerate(DEMAND_FEATURE_NAMES)
    ]
    items.sort(key=lambda d: (-d["importance_pct"], d["name"]))
    return items


def _convert_lgbm_to_onnx_bytes(model: lgb.LGBMRegressor, name: str) -> bytes:
    """Convert fitted LGBMRegressor into compact serialized ONNX bytes."""
    initial_types = [
        (ONNX_INPUT_NAME, FloatTensorType([None, len(DEMAND_FEATURE_NAMES)]))
    ]
    onnx_model = onnxmltools.convert_lightgbm(
        model,
        name=name,
        initial_types=initial_types,
        target_opset=15,
    )
    return onnx_model.SerializeToString()


def _create_cpu_session(onnx_bytes: bytes) -> ort.InferenceSession:
    """Instantiate a single-threaded sequential CPU ORT session from bytes."""
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(
        onnx_bytes,
        sess_options=opts,
        providers=["CPUExecutionProvider"],
    )


def _walk_forward_indices(n_times: int) -> Tuple[int, int]:
    """Return strict chronological split cutoffs (train_end, calib_end) on time axis."""
    if n_times < 5:
        raise ValueError(f"Need at least 5 temporal buckets for walk-forward split, got {n_times}")
    train_end = max(2, int(round(n_times * 0.60)))
    calib_end = max(train_end + 1, int(round(n_times * 0.80)))
    if calib_end >= n_times:
        calib_end = n_times - 1
    if train_end >= calib_end:
        train_end = max(1, calib_end - 1)
    return train_end, calib_end


def _evaluate_baselines_and_lgbm(
    df_test: pd.DataFrame,
    y_test: np.ndarray,
    lgbm_p50: np.ndarray,
    lgbm_p90: np.ndarray,
    fixed_hawkes_pred: np.ndarray,
) -> Dict[str, Dict[str, Optional[float]]]:
    """Compute honest held-out metrics for LightGBM vs 3 simple baselines."""
    naive_pred = np.maximum(0.0, df_test["same_hour_yesterday"].to_numpy(dtype=np.float64))
    ewma_pred = np.maximum(
        0.0,
        0.55 * (2.0 * df_test["orders_last_15m"].to_numpy(dtype=np.float64))
        + 0.30 * df_test["orders_last_30m"].to_numpy(dtype=np.float64)
        + 0.15 * (0.5 * df_test["orders_last_60m"].to_numpy(dtype=np.float64)),
    )
    return {
        "lightgbm_tweedie": _compute_metrics(y_test, lgbm_p50, lgbm_p90),
        "naive_seasonal": _compute_metrics(y_test, naive_pred, None),
        "ewma": _compute_metrics(y_test, ewma_pred, None),
        "fixed_hawkes": _compute_metrics(y_test, fixed_hawkes_pred, None),
    }


def _hawkes_summary(by_store: Mapping[str, Mapping[str, Any]]) -> Dict[str, Any]:
    """Aggregate per-store Hawkes MLE stats into a compact dashboard summary."""
    fitted = [p for p in by_store.values() if bool(p.get("fitted", False))]
    pool = fitted if fitted else list(by_store.values())
    if not pool:
        return {
            "avg_mu": round(DEFAULT_HAWKES_MU, 4),
            "avg_alpha": round(DEFAULT_HAWKES_ALPHA, 4),
            "avg_beta": round(DEFAULT_HAWKES_BETA, 4),
            "stores_fitted": 0,
        }
    return {
        "avg_mu": round(float(np.mean([float(p["mu"]) for p in pool])), 4),
        "avg_alpha": round(float(np.mean([float(p["alpha"]) for p in pool])), 4),
        "avg_beta": round(float(np.mean([float(p["beta"]) for p in pool])), 4),
        "stores_fitted": int(len(fitted)),
    }


def _fixed_hawkes_predictions(
    df_slice: pd.DataFrame,
    fixed_mu_by_entity: Mapping[str, float],
    entity_col: str,
) -> np.ndarray:
    """Predict 30m expected counts using fixed shift_forecaster Hawkes params (0.14, 0.18)."""
    preds = np.empty(len(df_slice), dtype=np.float64)
    entities = df_slice[entity_col].to_numpy()
    o15 = df_slice["orders_last_15m"].to_numpy(dtype=np.float64)
    o60 = df_slice["orders_last_60m"].to_numpy(dtype=np.float64)
    br = DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA

    for i in range(len(df_slice)):
        ent = str(entities[i])
        base_mu = fixed_mu_by_entity.get(ent, max(0.02, o60[i] / 60.0 * (1.0 - br)))
        # Approximate instantaneous lambda from recent 15m pulse decayed smoothly
        obs_rate = max(o15[i] / 15.0, o60[i] / 60.0)
        lam_now = max(base_mu, base_mu + (obs_rate - base_mu) * 1.15)
        preds[i] = hawkes_expected_count(
            lam_now,
            HORIZON_MINUTES,
            mu=base_mu,
            alpha=DEFAULT_HAWKES_ALPHA,
            beta=DEFAULT_HAWKES_BETA,
        )
    return preds


# ---------------------------------------------------------------------------
# Realistic Multi-Day SE Bengaluru H3 Res-8 Dataset Generator
# ---------------------------------------------------------------------------
def _build_bengaluru_h3_topology() -> Tuple[
    List[Dict[str, Any]], Dict[str, List[str]], Dict[int, List[str]]
]:
    """Select 20 distinct H3 Res-8 catchment cells anchored across 5 Bengaluru dark stores."""
    cell_records: List[Dict[str, Any]] = []
    seen: set[str] = set()
    store_cells: Dict[int, List[str]] = {s.store_id: [] for s in BENGALURU_DARK_STORES}

    # Include each store's own cell first, then take 3 distinct ring-1 neighbors per store
    for store in BENGALURU_DARK_STORES:
        if store.h3_cell not in seen:
            seen.add(store.h3_cell)
            cell_records.append(
                {
                    "h3_cell": store.h3_cell,
                    "store_id": store.store_id,
                    "dist_km": 0.18,
                    "base_share": store.demand_weight * 0.34,
                }
            )
            store_cells[store.store_id].append(store.h3_cell)

    import h3

    for store in BENGALURU_DARK_STORES:
        candidates = sorted(c for c in h3.grid_disk(store.h3_cell, 1) if c != store.h3_cell)
        added = 0
        for cell in candidates:
            if cell in seen:
                continue
            lat, lon = h3.cell_to_latlng(cell)
            dist_km = min(
                haversine_road_distance_km(lat, lon, s.lat, s.lon)
                for s in BENGALURU_DARK_STORES
            )
            seen.add(cell)
            share_mult = 0.25 if added == 0 else (0.21 if added == 1 else 0.20)
            cell_records.append(
                {
                    "h3_cell": cell,
                    "store_id": store.store_id,
                    "dist_km": round(float(dist_km), 3),
                    "base_share": store.demand_weight * share_mult,
                }
            )
            store_cells[store.store_id].append(cell)
            added += 1
            if added >= 3:
                break

    # Relative store demand rank (0.0 = busiest store, 1.0 = quietest store)
    sorted_stores = sorted(
        BENGALURU_DARK_STORES, key=lambda s: (-s.demand_weight, s.store_id)
    )
    rank_map = {
        s.store_id: idx / max(1, len(sorted_stores) - 1)
        for idx, s in enumerate(sorted_stores)
    }
    for rec in cell_records:
        rec["store_relative_rank"] = round(float(rank_map[rec["store_id"]]), 4)

    cell_set = {r["h3_cell"] for r in cell_records}
    neighbors_map: Dict[str, List[str]] = {
        c: [n for n in h3_k1_neighbors(c) if n in cell_set] for c in cell_set
    }
    return cell_records, neighbors_map, store_cells


def _diurnal_profile(hour_of_day: float) -> float:
    """Quick-commerce diurnal intensity curve in SE Bengaluru (0..24h)."""
    morning = 0.65 * math.exp(-0.5 * ((hour_of_day - 9.0) / 1.2) ** 2)
    lunch = 0.35 * math.exp(-0.5 * ((hour_of_day - 13.0) / 1.2) ** 2)
    evening = 1.25 * math.exp(-0.5 * ((hour_of_day - 19.3) / 1.5) ** 2)
    late_night_dip = 0.16 if (hour_of_day < 6.5 or hour_of_day > 23.0) else 0.48
    return float(max(0.10, late_night_dip + morning + lunch + evening))


def _generate_bengaluru_demand_dataset(
    days: int = 21,
    seed: int = 2026,
) -> Tuple[pd.DataFrame, Dict[int, List[float]], Dict[str, List[str]]]:
    """Simulate a 21-day multi-store H3 Res-8 spatio-temporal Hawkes quick-commerce timeline."""
    rng = np.random.default_rng(seed)
    cells, neighbors_map, _ = _build_bengaluru_h3_topology()
    n_cells = len(cells)
    n_bins = int(days * (24 * 60 / BIN_MINUTES))  # 15-min bins
    cell_idx_map = {c["h3_cell"]: i for i, c in enumerate(cells)}
    store_ids = np.array([c["store_id"] for c in cells], dtype=np.int32)
    base_shares = np.array([c["base_share"] for c in cells], dtype=np.float64)
    # Normalize shares so hub sees realistic ~3500-5000 orders/day across 20 cells
    base_shares = base_shares / np.sum(base_shares)

    # Pre-generate exogenous weather (monsoon squalls lasting 1.5-3.5 hrs) + stockouts
    is_rain = np.zeros(n_bins, dtype=np.float32)
    rain_fcst_30m = np.zeros(n_bins, dtype=np.float32)
    t_b = 0
    while t_b < n_bins:
        day_idx = int((t_b * BIN_MINUTES) // 1440.0)
        hour = ((t_b * BIN_MINUTES) % 1440.0) / 60.0
        # Afternoon/evening monsoon squall probability
        p_squall = 0.032 if 15.0 <= hour <= 21.5 else 0.008
        if (day_idx % 7) in (4, 5):
            p_squall *= 1.25
        if rng.random() < p_squall:
            dur = int(rng.integers(6, 15))
            is_rain[t_b : min(n_bins, t_b + dur)] = 1.0
            t_b += dur + int(rng.integers(8, 24))
        else:
            t_b += 1

    # Noisy forecast signal for rain onset/continuation in next 30m (2 bins)
    for b in range(n_bins):
        future_rain = float(np.mean(is_rain[b : min(n_bins, b + 2)]))
        noise = float(rng.normal(0.0, 0.08))
        rain_fcst_30m[b] = float(np.clip(future_rain * 0.90 + 0.04 + noise, 0.0, 1.0))

    stockout_mat = np.zeros((n_bins, n_cells), dtype=np.float32)
    for s_id in range(len(BENGALURU_DARK_STORES)):
        mask_c = np.where(store_ids == s_id)[0]
        b = int(rng.integers(24, 72))
        while b < n_bins:
            dur = int(rng.integers(4, 12))
            stockout_mat[b : min(n_bins, b + dur), mask_c] = 1.0
            b += dur + int(rng.integers(56, 140))

    # Simulate coupled 15-min cell order counts (self-excitation + k-ring spillover + weather)
    counts_15m = np.zeros((n_bins, n_cells), dtype=np.float64)
    # Also synthesize exact sub-bin arrival timestamps per store for true Hawkes MLE fitting
    store_arrivals: Dict[int, List[float]] = {s.store_id: [] for s in BENGALURU_DARK_STORES}
    store_excitation_state = np.zeros(len(BENGALURU_DARK_STORES), dtype=np.float64)

    # Store-specific true branching sensitivity for realism
    store_alpha_mult = {0: 1.15, 1: 1.05, 2: 0.95, 3: 0.90, 4: 1.10}
    store_decay_bin = np.array([0.42, 0.46, 0.50, 0.48, 0.44], dtype=np.float64)

    neighbor_indices = [
        [cell_idx_map[nb] for nb in neighbors_map[c["h3_cell"]]] for c in cells
    ]

    for b in range(n_bins):
        t_min = b * BIN_MINUTES
        day_idx = int(t_min // 1440.0)
        hour = (t_min % 1440.0) / 60.0
        dow = (day_idx + 2) % 7  # start mid-week
        is_weekend = 1.0 if dow >= 5 else 0.0
        day_of_month = (day_idx % 30) + 1
        is_payday = 1.0 if (day_of_month <= 3 or day_of_month >= 28) else 0.0

        diurnal = _diurnal_profile(hour)
        rain_now = float(is_rain[b])
        rain_next = float(rain_fcst_30m[b])
        # Rain surge is sharply nonlinear during peak hours
        rain_mult = 1.0 + (0.62 + 0.35 * (1.0 if 17.0 <= hour <= 21.5 else 0.0)) * rain_now
        rain_anticipation = 1.0 + 0.24 * max(0.0, rain_next - rain_now)
        macro_mult = (
            diurnal
            * (1.22 if is_weekend else 1.0)
            * (1.28 if is_payday else 1.0)
            * rain_mult
            * rain_anticipation
        )
        # Hub total baseline ~ 1.65 orders/min * 15m * macro_mult
        hub_base_15m = 24.5 * macro_mult

        # Decay previous store excitation state
        store_excitation_state *= store_decay_bin

        prev_counts = counts_15m[b - 1] if b >= 1 else np.zeros(n_cells)
        prev2_counts = counts_15m[b - 2] if b >= 2 else np.zeros(n_cells)

        for c_i in range(n_cells):
            s_id = int(store_ids[c_i])
            nbr_prev = (
                float(np.mean(prev_counts[neighbor_indices[c_i]]))
                if neighbor_indices[c_i]
                else 0.0
            )
            self_exc = 0.24 * store_alpha_mult[s_id] * prev_counts[c_i] + 0.09 * prev2_counts[c_i]
            nbr_exc = 0.28 * nbr_prev
            # Stockout suppresses orders at stocked-out store while pushing slight spillover
            stockout_mult = 0.78 if stockout_mat[b, c_i] > 0.5 else 1.0
            # Occasional localized micro-burst (viral promo / society cluster)
            micro_burst = float(rng.gamma(1.5, 1.8)) if rng.random() < 0.025 else 0.0
            lam_mean = max(
                0.05,
                (hub_base_15m * base_shares[c_i] * stockout_mult)
                + 0.45 * self_exc
                + 0.55 * nbr_exc
                + 0.14 * store_excitation_state[s_id] * base_shares[c_i] * 5.0
                + micro_burst,
            )
            # Overdispersed Poisson-Gamma (Negative Binomial / compound Poisson feel)
            gamma_rate = float(rng.gamma(shape=4.5, scale=lam_mean / 4.5))
            cnt = int(rng.poisson(gamma_rate))
            counts_15m[b, c_i] = float(cnt)

            if cnt > 0 and day_idx >= 12:
                # Save last 9 days of exact arrival timestamps for Hawkes MLE
                # Cluster arrivals mildly within the 15m bin to reflect true self-excitation
                offsets = rng.uniform(0.0, BIN_MINUTES, size=cnt)
                store_arrivals[s_id].extend((t_min + offsets).tolist())

        # Update store excitation
        for s_id in range(len(BENGALURU_DARK_STORES)):
            store_sum = float(np.sum(counts_15m[b, store_ids == s_id]))
            store_excitation_state[s_id] += 0.35 * store_sum

    # Fit true Hawkes MLE per store on a representative 4-day training-slice window
    # (strictly inside train slice: days 12..13 -> NO future test leakage!)
    train_end_bin = int(round(n_bins * 0.60))
    train_cutoff_min = train_end_bin * BIN_MINUTES
    hawkes_by_store: Dict[int, Dict[str, Any]] = {}
    for s_id, arrs in store_arrivals.items():
        train_arrs = [t for t in arrs if t <= train_cutoff_min]
        # Keep last 2500 timestamps within training window for speed
        fit_res = fit_hawkes_mle(train_arrs[-2500:], horizon_end_min=train_cutoff_min)
        hawkes_by_store[s_id] = fit_res

    # Compute causal Hawkes lambda(t) per store on every bin end (using prior arrivals)
    bin_end_times = np.arange(1, n_bins + 1, dtype=np.float64) * BIN_MINUTES
    store_hawkes_series: Dict[int, np.ndarray] = {}
    for s_id in range(len(BENGALURU_DARK_STORES)):
        p = hawkes_by_store[s_id]
        # Fast causal approximation over entire 21-day timeline using per-bin counts
        # (matches exact exponential decay sum for bin centers, ultra-fast in O(n_bins))
        store_counts = np.sum(counts_15m[:, store_ids == s_id], axis=1)
        decay_step = math.exp(-float(p["beta"]) * BIN_MINUTES)
        # Approximate contribution of arrivals evenly distributed inside bin: alpha * (1 - exp(-beta*dt)) / (beta*dt)
        avg_intra = (1.0 - decay_step) / max(1e-6, float(p["beta"]) * BIN_MINUTES)
        lam = np.empty(n_bins, dtype=np.float64)
        exc = 0.0
        for b in range(n_bins):
            exc = exc * decay_step + float(p["alpha"]) * avg_intra * float(store_counts[b])
            lam[b] = float(p["mu"]) + exc
        store_hawkes_series[s_id] = lam

    # Also build exact 15m rolling aggregates causally
    hub_15m = np.sum(counts_15m, axis=1)
    # Start emitting training rows from day 1 (bin 96) so same_hour_yesterday is exact,
    # up to n_bins - 2 so target_next_30m = counts[b+1] + counts[b+2] is exact!
    start_b = 96
    end_b = n_bins - 2

    rows: List[Dict[str, Any]] = []
    for b in range(start_b, end_b):
        t_min = (b + 1) * BIN_MINUTES  # forecast issued at end of bin b
        day_idx = int(t_min // 1440.0)
        hour = (t_min % 1440.0) / 60.0
        dow = (day_idx + 2) % 7
        is_weekend = 1.0 if dow >= 5 else 0.0
        day_of_month = (day_idx % 30) + 1
        is_payday = 1.0 if (day_of_month <= 3 or day_of_month >= 28) else 0.0
        sin_h = math.sin(2.0 * math.pi * hour / 24.0)
        cos_h = math.cos(2.0 * math.pi * hour / 24.0)

        hub_now = max(1.0, float(hub_15m[b]))
        rain_now = float(is_rain[b])
        rain_next = float(rain_fcst_30m[b])

        for c_i, cell_meta in enumerate(cells):
            s_id = int(cell_meta["store_id"])
            c15 = float(counts_15m[b, c_i])
            c5 = c15 * float(np.clip(rng.normal(0.36, 0.08), 0.12, 0.72))
            c30 = float(counts_15m[b, c_i] + counts_15m[b - 1, c_i])
            c60 = float(np.sum(counts_15m[b - 3 : b + 1, c_i]))
            ewma_ratio = (c15 + 0.5) / (max(c60 / 4.0, 0.25) + 0.5)
            # Same 30m target window yesterday (bins b+1-96 and b+2-96)
            same_yday = float(counts_15m[b - 95, c_i] + counts_15m[b - 94, c_i])

            nbr_idx = neighbor_indices[c_i]
            nbr_15m = float(np.sum(counts_15m[b, nbr_idx])) if nbr_idx else 0.0
            hub_norm = c15 / hub_now
            stockout_flag = float(stockout_mat[b, c_i])

            # Picker utilization correlated with store load
            store_15m = float(np.sum(counts_15m[b, store_ids == s_id]))
            pickers_cap = float(
                BENGALURU_DARK_STORES[s_id].pickers_peak
                if (8.0 <= hour <= 11.0 or 17.5 <= hour <= 22.0)
                else BENGALURU_DARK_STORES[s_id].pickers_normal
            )
            picker_util = float(np.clip(store_15m / max(1.0, pickers_cap * 1.15), 0.08, 1.0))

            # Share of store's Hawkes excitation assigned to cell
            cell_share_in_store = cell_meta["base_share"] / max(
                1e-6,
                float(np.sum(base_shares[store_ids == s_id])),
            )
            h_lam = float(store_hawkes_series[s_id][b]) * cell_share_in_store

            target_30m = float(counts_15m[b + 1, c_i] + counts_15m[b + 2, c_i])

            rows.append(
                {
                    "time_bin": int(b),
                    "entity_id": cell_meta["h3_cell"],
                    "store_id": s_id,
                    "orders_last_5m": round(c5, 3),
                    "orders_last_15m": c15,
                    "orders_last_30m": c30,
                    "orders_last_60m": c60,
                    "ewma_ratio_15m_vs_60m": round(ewma_ratio, 4),
                    "same_hour_yesterday": same_yday,
                    "h3_k1_neighbor_orders_15m": nbr_15m,
                    "dist_to_nearest_store_km": float(cell_meta["dist_km"]),
                    "store_relative_rank": float(cell_meta["store_relative_rank"]),
                    "hub_norm_ratio_15m": round(hub_norm, 4),
                    "sin_hour": round(sin_h, 5),
                    "cos_hour": round(cos_h, 5),
                    "is_weekend": is_weekend,
                    "is_payday_window": is_payday,
                    "active_stockout_flag": stockout_flag,
                    "picker_utilization": round(picker_util, 4),
                    "is_raining": rain_now,
                    "rain_forecast_next_30m": round(rain_next, 4),
                    "hawkes_lambda_now": round(h_lam, 5),
                    "target_30m": target_30m,
                }
            )

    df = pd.DataFrame(rows)
    return df, store_arrivals, neighbors_map


# ---------------------------------------------------------------------------
# Full Model Training + Walk-Forward Evaluation + ONNX Export
# ---------------------------------------------------------------------------
def _fit_and_eval_models(
    df: pd.DataFrame,
    *,
    entity_col: str,
    hawkes_by_store: Mapping[str, Mapping[str, Any]],
    compact_mode: bool = False,
) -> Dict[str, Any]:
    """Train Tweedie P50 + Quantile P90 with strict walk-forward split and ONNX conversion."""
    time_vals = np.sort(df["time_bin"].unique())
    train_end_idx, calib_end_idx = _walk_forward_indices(len(time_vals))
    train_cutoff = time_vals[train_end_idx - 1]
    calib_cutoff = time_vals[calib_end_idx - 1]

    df_train = df[df["time_bin"] <= train_cutoff]
    df_cal = df[(df["time_bin"] > train_cutoff) & (df["time_bin"] <= calib_cutoff)]
    df_test = df[df["time_bin"] > calib_cutoff]

    feat_cols = list(DEMAND_FEATURE_NAMES)
    X_train = df_train[feat_cols].to_numpy(dtype=np.float32)
    y_train = np.maximum(0.0, df_train["target_30m"].to_numpy(dtype=np.float64))
    X_cal = df_cal[feat_cols].to_numpy(dtype=np.float32)
    y_cal = np.maximum(0.0, df_cal["target_30m"].to_numpy(dtype=np.float64))
    X_test = df_test[feat_cols].to_numpy(dtype=np.float32)
    y_test = np.maximum(0.0, df_test["target_30m"].to_numpy(dtype=np.float64))

    if compact_mode:
        n_est_p50 = 65
        n_est_p90 = 55
        num_leaves = 15
        min_child = max(4, min(20, len(X_train) // 25))
    else:
        n_est_p50 = 150
        n_est_p90 = 130
        num_leaves = 23
        min_child = 30

    model_p50 = lgb.LGBMRegressor(
        objective="tweedie",
        tweedie_variance_power=TWEEDIE_POWER,
        n_estimators=n_est_p50,
        learning_rate=0.055 if compact_mode else 0.05,
        num_leaves=num_leaves,
        min_child_samples=min_child,
        subsample=0.85,
        subsample_freq=1,
        colsample_bytree=0.85,
        reg_alpha=0.1,
        reg_lambda=1.0,
        random_state=2026,
        n_jobs=1,
        verbose=-1,
    )
    model_p90 = lgb.LGBMRegressor(
        objective="quantile",
        alpha=CONFORMAL_COVERAGE_TARGET,
        n_estimators=n_est_p90,
        learning_rate=0.055 if compact_mode else 0.05,
        num_leaves=num_leaves,
        min_child_samples=min_child,
        subsample=0.85,
        subsample_freq=1,
        colsample_bytree=0.85,
        reg_alpha=0.1,
        reg_lambda=1.0,
        random_state=2027,
        n_jobs=1,
        verbose=-1,
    )

    model_p50.fit(X_train, y_train)
    model_p90.fit(X_train, y_train)

    # Split-conformal P90 calibration strictly on future calibration slice
    raw_p90_cal = np.maximum(0.0, model_p90.predict(X_cal))
    p90_offset = _split_conformal_offset(y_cal, raw_p90_cal, CONFORMAL_COVERAGE_TARGET)

    # Export to ONNX in-memory
    onnx_p50_bytes = _convert_lgbm_to_onnx_bytes(model_p50, "pulse_demand_p50_tweedie")
    onnx_p90_bytes = _convert_lgbm_to_onnx_bytes(model_p90, "pulse_demand_p90_quantile")

    sess_p50 = _create_cpu_session(onnx_p50_bytes)
    sess_p90 = _create_cpu_session(onnx_p90_bytes)
    in_name_50 = sess_p50.get_inputs()[0].name
    out_name_50 = sess_p50.get_outputs()[0].name
    in_name_90 = sess_p90.get_inputs()[0].name
    out_name_90 = sess_p90.get_outputs()[0].name

    # Verify ONNX parity vs native LightGBM
    lgb_p50_test = np.maximum(0.0, model_p50.predict(X_test)).astype(np.float32)
    lgb_p90_raw_test = np.maximum(0.0, model_p90.predict(X_test)).astype(np.float32)
    ort_p50_test = np.maximum(
        0.0,
        np.asarray(sess_p50.run([out_name_50], {in_name_50: X_test})[0], dtype=np.float32).reshape(-1),
    )
    ort_p90_raw_test = np.maximum(
        0.0,
        np.asarray(sess_p90.run([out_name_90], {in_name_90: X_test})[0], dtype=np.float32).reshape(-1),
    )
    diff_p50 = np.abs(lgb_p50_test - ort_p50_test) if X_test.size else np.zeros(1)
    diff_p90 = np.abs(lgb_p90_raw_test - ort_p90_raw_test) if X_test.size else np.zeros(1)
    max_diff_p50 = float(np.max(diff_p50))
    max_diff_p90 = float(np.max(diff_p90))
    mean_diff_p50 = float(np.mean(diff_p50))
    mean_diff_p90 = float(np.mean(diff_p90))
    p99_diff_p50 = float(np.percentile(diff_p50, 99))
    p99_diff_p90 = float(np.percentile(diff_p90, 99))

    cal_p90_test = np.maximum(ort_p50_test, ort_p90_raw_test + np.float32(p90_offset))

    # Fixed Hawkes baseline anchored strictly on training-slice mean arrival rate
    br = DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA
    entity_mu_map: Dict[str, float] = {}
    for ent, grp in df_train.groupby(entity_col):
        mean_15m = float(grp["orders_last_15m"].mean())
        entity_mu_map[str(ent)] = max(0.005, (mean_15m / 15.0) * (1.0 - br))

    fixed_hawkes_test = _fixed_hawkes_predictions(df_test, entity_mu_map, entity_col)
    metrics = _evaluate_baselines_and_lgbm(
        df_test,
        y_test,
        ort_p50_test.astype(np.float64),
        cal_p90_test.astype(np.float64),
        fixed_hawkes_test,
    )
    importances = _extract_feature_importances(model_p50, model_p90)

    return {
        "onnx_p50_bytes": onnx_p50_bytes,
        "onnx_p90_bytes": onnx_p90_bytes,
        "in_name": in_name_50,
        "out_name_p50": out_name_50,
        "out_name_p90": out_name_90,
        "p90_offset": p90_offset,
        "metrics": metrics,
        "importances": importances,
        "max_diff_p50": max_diff_p50,
        "max_diff_p90": max_diff_p90,
        "mean_diff_p50": mean_diff_p50,
        "mean_diff_p90": mean_diff_p90,
        "p99_diff_p50": p99_diff_p50,
        "p99_diff_p90": p99_diff_p90,
        "split_counts": {
            "train": int(len(df_train)),
            "calib": int(len(df_cal)),
            "test": int(len(df_test)),
        },
        "sess_p50": sess_p50,
        "sess_p90": sess_p90,
        "X_test": X_test,
        "hawkes_mle_summary": _hawkes_summary(hawkes_by_store),
    }


def train_and_export(
    *,
    days: int = 21,
    seed: int = 2026,
    p50_path: Path = DEFAULT_P50_ONNX_PATH,
    p90_path: Path = DEFAULT_P90_ONNX_PATH,
    calibrator_path: Path = DEFAULT_CALIBRATOR_PATH,
    metrics_path: Path = DEFAULT_METRICS_PATH,
    importances_path: Path = DEFAULT_IMPORTANCES_PATH,
    hawkes_path: Path = DEFAULT_HAWKES_PATH,
) -> DemandTrainingResult:
    """Train global SE Bengaluru demand models, verify ONNX parity/latency, and write 6 artifacts."""
    t0 = time.perf_counter()
    df, store_arrivals, _ = _generate_bengaluru_demand_dataset(days=days, seed=seed)

    # Fit per-store Hawkes MLE strictly inside training temporal slice
    time_vals = np.sort(df["time_bin"].unique())
    train_end_idx, _ = _walk_forward_indices(len(time_vals))
    train_cutoff_min = float((time_vals[train_end_idx - 1] + 1) * BIN_MINUTES)
    hawkes_by_store: Dict[str, Dict[str, Any]] = {}
    for s_id in sorted(store_arrivals.keys()):
        train_arrs = [t for t in store_arrivals[s_id] if t <= train_cutoff_min]
        hawkes_by_store[str(s_id)] = fit_hawkes_mle(
            train_arrs[-2500:], horizon_end_min=train_cutoff_min
        )

    bundle = _fit_and_eval_models(
        df,
        entity_col="entity_id",
        hawkes_by_store=hawkes_by_store,
        compact_mode=False,
    )

    if (
        bundle["mean_diff_p50"] > 1e-3
        or bundle["mean_diff_p90"] > 1e-3
        or bundle["p99_diff_p50"] > 1e-2
        or bundle["p99_diff_p90"] > 1e-2
    ):
        raise RuntimeError(
            f"ONNX parity check failed: "
            f"p50(mean={bundle['mean_diff_p50']:.6f}, p99={bundle['p99_diff_p50']:.6f}, max={bundle['max_diff_p50']:.6f}), "
            f"p90(mean={bundle['mean_diff_p90']:.6f}, p99={bundle['p99_diff_p90']:.6f}, max={bundle['max_diff_p90']:.6f})"
        )

    p50_bytes: bytes = bundle["onnx_p50_bytes"]
    p90_bytes: bytes = bundle["onnx_p90_bytes"]
    p50_kb = round(len(p50_bytes) / 1024.0, 2)
    p90_kb = round(len(p90_bytes) / 1024.0, 2)
    total_kb = round((len(p50_bytes) + len(p90_bytes)) / 1024.0, 2)

    # Benchmark single-row combined P50+P90 CPU inference latency
    sess_p50 = bundle["sess_p50"]
    sess_p90 = bundle["sess_p90"]
    in_name = bundle["in_name"]
    out_50 = bundle["out_name_p50"]
    out_90 = bundle["out_name_p90"]
    X_test: np.ndarray = bundle["X_test"]
    sample = X_test[:1]
    for _ in range(25):
        sess_p50.run([out_50], {in_name: sample})
        sess_p90.run([out_90], {in_name: sample})

    latencies_ms: List[float] = []
    for idx in range(200):
        row = X_test[idx % len(X_test) : (idx % len(X_test)) + 1]
        ts = time.perf_counter()
        sess_p50.run([out_50], {in_name: row})
        sess_p90.run([out_90], {in_name: row})
        latencies_ms.append((time.perf_counter() - ts) * 1000.0)
    mean_ms = round(float(np.mean(latencies_ms)), 4)
    p99_ms = round(float(np.percentile(latencies_ms, 99)), 4)

    # Persist all 6 artifacts
    for p in (p50_path, p90_path, calibrator_path, metrics_path, importances_path, hawkes_path):
        p.parent.mkdir(parents=True, exist_ok=True)
    p50_path.write_bytes(p50_bytes)
    p90_path.write_bytes(p90_bytes)

    calibrator_payload = {
        "model_name": MODEL_NAME,
        "feature_names": list(DEMAND_FEATURE_NAMES),
        "onnx_input_name": in_name,
        "onnx_output_name_p50": out_50,
        "onnx_output_name_p90": out_90,
        "tweedie_variance_power": TWEEDIE_POWER,
        "horizon_min": HORIZON_MINUTES,
        "bin_min": BIN_MINUTES,
        "conformal_alpha": CONFORMAL_ALPHA,
        "target_coverage_pct": round(CONFORMAL_COVERAGE_TARGET * 100.0, 2),
        "p90_conformal_offset": bundle["p90_offset"],
        "empirical_p90_coverage_pct": bundle["metrics"]["lightgbm_tweedie"]["p90_coverage_pct"],
        "onnx_parity_max_diff_p50": round(bundle["max_diff_p50"], 7),
        "onnx_parity_max_diff_p90": round(bundle["max_diff_p90"], 7),
        "onnx_parity_mean_diff_p50": round(bundle["mean_diff_p50"], 7),
        "onnx_parity_mean_diff_p90": round(bundle["mean_diff_p90"], 7),
        "onnx_parity_p99_diff_p50": round(bundle["p99_diff_p50"], 7),
        "onnx_parity_p99_diff_p90": round(bundle["p99_diff_p90"], 7),
        "onnx_p50_size_kb": p50_kb,
        "onnx_p90_size_kb": p90_kb,
        "onnx_total_size_kb": total_kb,
        "onnx_p50_sha256": hashlib.sha256(p50_bytes).hexdigest(),
        "onnx_p90_sha256": hashlib.sha256(p90_bytes).hexdigest(),
        "single_row_mean_ms": mean_ms,
        "single_row_p99_ms": p99_ms,
        "dataset_rows": int(len(df)),
        "split_counts": bundle["split_counts"],
    }
    calibrator_path.write_text(json.dumps(calibrator_payload, indent=2), encoding="utf-8")

    metrics_payload = {
        "model_name": MODEL_NAME,
        "horizon_min": HORIZON_MINUTES,
        "bin_min": BIN_MINUTES,
        "days_simulated": int(days),
        "seed": int(seed),
        "dataset_rows": int(len(df)),
        "stores_count": int(len(BENGALURU_DARK_STORES)),
        "h3_cells_count": int(df["entity_id"].nunique()),
        "split_strategy": "strict_walk_forward_60_20_20",
        "split_counts": bundle["split_counts"],
        "metrics": bundle["metrics"],
        "top_features": bundle["importances"][:5],
        "hawkes_mle_summary": bundle["hawkes_mle_summary"],
        "onnx_total_size_kb": total_kb,
        "single_row_mean_ms": mean_ms,
        "single_row_p99_ms": p99_ms,
    }
    metrics_path.write_text(json.dumps(metrics_payload, indent=2), encoding="utf-8")

    importances_path.write_text(
        json.dumps(bundle["importances"], indent=2), encoding="utf-8"
    )

    hawkes_payload = {
        "default_params": {
            "mu": DEFAULT_HAWKES_MU,
            "alpha": DEFAULT_HAWKES_ALPHA,
            "beta": DEFAULT_HAWKES_BETA,
            "branching_ratio": round(DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA, 6),
        },
        "summary": bundle["hawkes_mle_summary"],
        "by_store": hawkes_by_store,
    }
    hawkes_path.write_text(json.dumps(hawkes_payload, indent=2), encoding="utf-8")

    train_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return DemandTrainingResult(
        model_name=MODEL_NAME,
        dataset_rows=int(len(df)),
        metrics=bundle["metrics"],
        top_features=bundle["importances"],
        hawkes_mle_summary=bundle["hawkes_mle_summary"],
        onnx_p50_size_kb=p50_kb,
        onnx_p90_size_kb=p90_kb,
        onnx_total_size_kb=total_kb,
        onnx_max_diff_p50=bundle["max_diff_p50"],
        onnx_max_diff_p90=bundle["max_diff_p90"],
        onnx_mean_diff_p50=bundle["mean_diff_p50"],
        onnx_mean_diff_p90=bundle["mean_diff_p90"],
        single_row_mean_ms=mean_ms,
        single_row_p99_ms=p99_ms,
        p90_conformal_offset=bundle["p90_offset"],
        train_ms=train_ms,
    )


# ---------------------------------------------------------------------------
# Fast In-Memory BYO-CSV Demand Retraining (<= 4s CPU, NO disk overwrite)
# ---------------------------------------------------------------------------
def _bool_col(df: pd.DataFrame, candidates: Sequence[str]) -> np.ndarray:
    """Parse an optional boolean/numeric column into float32 {0.0, 1.0}."""
    for name in candidates:
        if name in df.columns:
            ser = df[name]
            if ser.dtype == bool:
                return ser.to_numpy(dtype=np.float32)
            str_vals = ser.astype(str).str.strip().str.lower()
            is_true = str_vals.isin(("1", "1.0", "true", "yes", "y", "rain"))
            return is_true.to_numpy(dtype=np.float32)
    return np.zeros(len(df), dtype=np.float32)


def _find_numeric_col(df: pd.DataFrame, candidates: Sequence[str]) -> Optional[str]:
    """Return the first matching column name from candidates."""
    for name in candidates:
        if name in df.columns:
            return name
    return None


def _assign_virtual_stores(
    lats: np.ndarray, lons: np.ndarray, store_col_vals: Optional[np.ndarray]
) -> Tuple[np.ndarray, Dict[int, Tuple[float, float]], np.ndarray]:
    """Map uploaded order coordinates to canonical Bengaluru stores or quantile centroids."""
    n = len(lats)
    if store_col_vals is not None:
        uniq = sorted({int(v) for v in store_col_vals if math.isfinite(float(v))})
        centroids = {}
        for s in uniq:
            mask = store_col_vals == s
            centroids[s] = (float(np.mean(lats[mask])), float(np.mean(lons[mask])))
        dists = np.array(
            [
                haversine_road_distance_km(
                    float(lats[i]),
                    float(lons[i]),
                    centroids[int(store_col_vals[i])][0],
                    centroids[int(store_col_vals[i])][1],
                )
                for i in range(n)
            ],
            dtype=np.float32,
        )
        return store_col_vals.astype(np.int32), centroids, dists

    mean_lat = float(np.mean(lats))
    mean_lon = float(np.mean(lons))
    # Snap to canonical Bengaluru dark stores when coordinates fall within 20 km
    if haversine_road_distance_km(mean_lat, mean_lon, 12.9279, 77.6271) <= 20.0:
        centroids = {s.store_id: (s.lat, s.lon) for s in BENGALURU_DARK_STORES}
        assigned = np.empty(n, dtype=np.int32)
        dists = np.empty(n, dtype=np.float32)
        for i in range(n):
            best_id = 0
            best_d = float("inf")
            for s_id, (slat, slon) in centroids.items():
                d = haversine_road_distance_km(float(lats[i]), float(lons[i]), slat, slon)
                if d < best_d:
                    best_d = d
                    best_id = s_id
            assigned[i] = best_id
            dists[i] = float(best_d)
        return assigned, centroids, dists

    # Non-Bengaluru uploads: partition into up to 4 spatial quadrant hubs around median
    med_lat = float(np.median(lats))
    med_lon = float(np.median(lons))
    raw_ids = ((lats >= med_lat).astype(np.int32) * 2) + (lons >= med_lon).astype(np.int32)
    uniq = sorted(set(raw_ids.tolist()))
    remap = {old: idx for idx, old in enumerate(uniq)}
    assigned = np.array([remap[int(v)] for v in raw_ids], dtype=np.int32)
    centroids = {
        idx: (
            float(np.mean(lats[assigned == idx])),
            float(np.mean(lons[assigned == idx])),
        )
        for idx in range(len(uniq))
    }
    dists = np.array(
        [
            haversine_road_distance_km(
                float(lats[i]),
                float(lons[i]),
                centroids[int(assigned[i])][0],
                centroids[int(assigned[i])][1],
            )
            for i in range(n)
        ],
        dtype=np.float32,
    )
    return assigned, centroids, dists


def train_demand_from_csv_bytes(
    csv_bytes: bytes,
    *,
    source_name: str = "upload.csv",
    tenant_id: str = "default",
) -> Dict[str, Any]:
    """Retrain demand LightGBM P50+P90 ONNX in-memory from uploaded BYO order CSV bytes.

    Never mutates global ``data/models/`` artifacts. Handles sparse minimal CSVs
    (such as ~200-row sample replays) by falling back cleanly from H3 Res-8 buckets
    to store-level or hub-level 15-min bins with explicit notes.
    """
    t0 = time.perf_counter()
    notes: List[str] = []

    if not csv_bytes or not csv_bytes.strip():
        raise ValueError("Uploaded CSV payload is empty.")

    try:
        raw_df = pd.read_csv(io.BytesIO(csv_bytes))
    except Exception as exc:
        raise ValueError(f"Failed to parse CSV '{source_name}': {exc}") from exc

    if raw_df.empty:
        raise ValueError(f"CSV '{source_name}' contains zero order rows.")

    time_col = _find_numeric_col(
        raw_df, ("placed_min", "timestamp_min", "order_min", "minute", "sim_min")
    )
    if time_col is None:
        raise ValueError(
            "CSV must include a numeric timestamp column such as 'placed_min'."
        )

    work = raw_df.copy()
    work["_placed_min"] = pd.to_numeric(work[time_col], errors="coerce")
    work = work[np.isfinite(work["_placed_min"])].sort_values("_placed_min").reset_index(drop=True)
    if len(work) < 12:
        raise ValueError(f"Need at least 12 valid timestamped order rows, got {len(work)}.")

    lat_col = _find_numeric_col(raw_df, ("lat", "latitude", "cust_lat"))
    lon_col = _find_numeric_col(raw_df, ("lon", "lng", "longitude", "cust_lon"))
    if lat_col is not None and lon_col is not None:
        lats = pd.to_numeric(work[lat_col], errors="coerce").fillna(12.9279).to_numpy(dtype=np.float64)
        lons = pd.to_numeric(work[lon_col], errors="coerce").fillna(77.6271).to_numpy(dtype=np.float64)
    else:
        lats = np.full(len(work), 12.9279, dtype=np.float64)
        lons = np.full(len(work), 77.6271, dtype=np.float64)
        notes.append("No lat/lon columns detected; anchored orders to default city centroid.")

    store_col = _find_numeric_col(raw_df, ("store_id", "hub_id"))
    store_col_vals = (
        pd.to_numeric(work[store_col], errors="coerce").fillna(0).to_numpy(dtype=np.float64)
        if store_col is not None
        else None
    )

    placed_min = work["_placed_min"].to_numpy(dtype=np.float64)
    is_rain = _bool_col(work, ("is_rain", "is_raining", "rain", "rain_flag"))
    is_stockout = _bool_col(work, ("is_stockout", "stockout", "stockout_flag"))

    assigned_store, centroids, dists_km = _assign_virtual_stores(lats, lons, store_col_vals)
    h3_cells = [latlng_to_h3_res8(float(la), float(lo)) for la, lo in zip(lats, lons)]

    # Decide bucket granularity automatically based on data density
    cell_counts = pd.Series(h3_cells).value_counts()
    dense_h3_cells = int((cell_counts >= 25).sum())
    if dense_h3_cells >= 3:
        bucket_mode = "h3_res8"
        entities = np.array(h3_cells, dtype=object)
        bin_min = BIN_MINUTES
        notes.append(f"Bucketed into H3 Res-8 × 15-min windows ({int(cell_counts.size)} cells).")
    elif len(work) >= 120 and len(centroids) >= 2:
        bucket_mode = "store_level"
        entities = np.array([f"store-{int(s)}" for s in assigned_store], dtype=object)
        bin_min = BIN_MINUTES
        notes.append(
            f"Sparse H3 density ({len(work)} rows across {int(cell_counts.size)} H3 cells); "
            f"fell back to {len(centroids)} store-level × 15-min buckets."
        )
    else:
        bucket_mode = "hub_level"
        entities = np.array(["hub-0"] * len(work), dtype=object)
        bin_min = 10.0 if (float(placed_min[-1] - placed_min[0]) < 240.0) else BIN_MINUTES
        notes.append(
            f"Minimal CSV ({len(work)} rows); aggregated to hub-level × {int(bin_min)}-min buckets."
        )

    t0_min = float(math.floor(placed_min[0] / bin_min) * bin_min)
    t_end_min = float(math.ceil(placed_min[-1] / bin_min) * bin_min)
    n_bins = max(12, int(round((t_end_min - t0_min) / bin_min)) + 1)
    # Cap ultra-long sparse uploads gracefully so CSV retrain stays <= 4s
    if n_bins > 2400:
        bin_min = float(math.ceil((t_end_min - t0_min) / 2400.0 / 15.0) * 15.0)
        n_bins = max(12, int(round((t_end_min - t0_min) / bin_min)) + 1)
        notes.append(f"Coarsened bucket width to {int(bin_min)} min to keep CPU retrain fast.")

    unique_entities = sorted(set(entities.tolist()))
    ent_to_idx = {e: i for i, e in enumerate(unique_entities)}
    n_ent = len(unique_entities)

    # Map entity -> store_id, dist_km, and H3 neighbors (when applicable)
    ent_store: Dict[int, int] = {}
    ent_dist: Dict[int, float] = {}
    ent_nbrs: Dict[int, List[int]] = {}
    for e_name, e_idx in ent_to_idx.items():
        mask = entities == e_name
        ent_store[e_idx] = int(pd.Series(assigned_store[mask]).mode().iloc[0])
        ent_dist[e_idx] = float(np.mean(dists_km[mask]))
        if bucket_mode == "h3_res8":
            ent_nbrs[e_idx] = [
                ent_to_idx[nb] for nb in h3_k1_neighbors(e_name) if nb in ent_to_idx
            ]
        else:
            ent_nbrs[e_idx] = [other for other in range(n_ent) if other != e_idx]

    # Store relative demand ranks
    store_vol = {
        s_id: int(np.sum(assigned_store == s_id)) for s_id in centroids.keys()
    }
    ordered_stores = sorted(store_vol.keys(), key=lambda s: (-store_vol[s], s))
    rank_by_store = {
        s_id: rank / max(1, len(ordered_stores) - 1)
        for rank, s_id in enumerate(ordered_stores)
    }

    # Populate dense bin matrices
    counts = np.zeros((n_bins, n_ent), dtype=np.float64)
    last5_counts = np.zeros((n_bins, n_ent), dtype=np.float64)
    rain_bin = np.zeros(n_bins, dtype=np.float32)
    stockout_bin = np.zeros((n_bins, n_ent), dtype=np.float32)

    bin_indices = np.clip(((placed_min - t0_min) / bin_min).astype(np.int32), 0, n_bins - 1)
    for i in range(len(work)):
        b = int(bin_indices[i])
        e_i = ent_to_idx[entities[i]]
        counts[b, e_i] += 1.0
        # Check if arrival fell in final 5 min of bucket
        offset_in_bin = placed_min[i] - (t0_min + b * bin_min)
        if offset_in_bin >= max(0.0, bin_min - 5.0):
            last5_counts[b, e_i] += 1.0
        if is_rain[i] > 0.5:
            rain_bin[b] = 1.0
        if is_stockout[i] > 0.5:
            stockout_bin[b, e_i] = 1.0

    # Fit per-store Hawkes MLE strictly on first 60% of timeline
    train_cutoff_min = t0_min + (n_bins * 0.60) * bin_min
    hawkes_by_store: Dict[str, Dict[str, Any]] = {}
    store_arrivals_all: Dict[int, List[float]] = {}
    for s_id in sorted(centroids.keys()):
        arr_all = placed_min[assigned_store == s_id].tolist()
        store_arrivals_all[s_id] = arr_all
        arr_train = [t for t in arr_all if t <= train_cutoff_min]
        hawkes_by_store[str(s_id)] = fit_hawkes_mle(arr_train, horizon_end_min=train_cutoff_min)

    # Precompute causal Hawkes λ(t) at bin end times per store
    bin_end_times = t0_min + (np.arange(n_bins, dtype=np.float64) + 1.0) * bin_min
    hawkes_lambda_by_store: Dict[int, np.ndarray] = {}
    for s_id, arr_all in store_arrivals_all.items():
        hp = hawkes_by_store[str(s_id)]
        hawkes_lambda_by_store[s_id] = hawkes_intensity_at_queries(
            arr_all,
            bin_end_times,
            mu=float(hp["mu"]),
            alpha=float(hp["alpha"]),
            beta=float(hp["beta"]),
        )

    hub_counts = np.sum(counts, axis=1)
    # 30-minute target horizon in bins
    h_bins = max(1, int(round(HORIZON_MINUTES / bin_min)))
    bins_per_day = int(round(1440.0 / bin_min))
    start_b = min(4, max(0, n_bins - h_bins - 5))
    end_b = n_bins - h_bins
    if end_b - start_b < 5:
        raise ValueError(
            f"Time span in '{source_name}' is too short to form walk-forward train/calib/test buckets."
        )

    rows: List[Dict[str, Any]] = []
    for b in range(start_b, end_b):
        t_now = t0_min + (b + 1) * bin_min
        day_idx = int(t_now // 1440.0)
        hour = (t_now % 1440.0) / 60.0
        sin_h = math.sin(2.0 * math.pi * hour / 24.0)
        cos_h = math.cos(2.0 * math.pi * hour / 24.0)
        is_weekend = 1.0 if ((day_idx + 2) % 7 >= 5) else 0.0
        dom = (day_idx % 30) + 1
        is_payday = 1.0 if (dom <= 3 or dom >= 28) else 0.0
        rain_now = float(rain_bin[b])
        rain_next = float(np.mean(rain_bin[b : min(n_bins, b + h_bins)]))
        hub_now = max(1.0, float(hub_counts[b]))

        for e_i, e_name in enumerate(unique_entities):
            s_id = ent_store[e_i]
            c15 = float(counts[b, e_i])
            c5 = float(last5_counts[b, e_i])
            c30 = float(np.sum(counts[max(0, b - 1) : b + 1, e_i]))
            c60 = float(np.sum(counts[max(0, b - 3) : b + 1, e_i]))
            ewma_ratio = (c15 + 0.5) / (max(c60 / 4.0, 0.25) + 0.5)
            # Same hour yesterday if multi-day, else trailing 60m scaled to 30m
            if b >= bins_per_day:
                same_yday = float(
                    np.sum(counts[b + 1 - bins_per_day : b + 1 + h_bins - bins_per_day, e_i])
                )
            else:
                same_yday = c60 * (HORIZON_MINUTES / max(15.0, min(b + 1, 4) * bin_min))

            nbrs = ent_nbrs[e_i]
            nbr_15m = float(np.sum(counts[b, nbrs])) if nbrs else 0.0
            hub_norm = c15 / hub_now
            store_load = float(np.sum(counts[b, [k for k, v in ent_store.items() if v == s_id]]))
            picker_util = float(np.clip(store_load / 10.0, 0.05, 1.0))
            h_lam = float(hawkes_lambda_by_store[s_id][b])
            target_30m = float(np.sum(counts[b + 1 : b + 1 + h_bins, e_i]))

            rows.append(
                {
                    "time_bin": int(b),
                    "entity_id": str(e_name),
                    "store_id": s_id,
                    "orders_last_5m": c5,
                    "orders_last_15m": c15,
                    "orders_last_30m": c30,
                    "orders_last_60m": c60,
                    "ewma_ratio_15m_vs_60m": round(ewma_ratio, 4),
                    "same_hour_yesterday": round(same_yday, 4),
                    "h3_k1_neighbor_orders_15m": nbr_15m,
                    "dist_to_nearest_store_km": round(ent_dist[e_i], 4),
                    "store_relative_rank": round(float(rank_by_store.get(s_id, 0.5)), 4),
                    "hub_norm_ratio_15m": round(hub_norm, 4),
                    "sin_hour": round(sin_h, 5),
                    "cos_hour": round(cos_h, 5),
                    "is_weekend": is_weekend,
                    "is_payday_window": is_payday,
                    "active_stockout_flag": float(stockout_bin[b, e_i]),
                    "picker_utilization": round(picker_util, 4),
                    "is_raining": rain_now,
                    "rain_forecast_next_30m": round(rain_next, 4),
                    "hawkes_lambda_now": round(h_lam, 5),
                    "target_30m": target_30m,
                }
            )

    df = pd.DataFrame(rows)
    if float(df["target_30m"].sum()) <= 0.0:
        notes.append("No future target orders found after warmup; check timestamp span.")

    bundle = _fit_and_eval_models(
        df,
        entity_col="entity_id",
        hawkes_by_store=hawkes_by_store,
        compact_mode=True,
    )
    onnx_size_kb = round(
        (len(bundle["onnx_p50_bytes"]) + len(bundle["onnx_p90_bytes"])) / 1024.0, 2
    )
    train_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    if len(work) < 1000:
        notes.append(
            "Single-day or small CSV uploaded; metrics reflect compact walk-forward evaluation "
            "and may be noisier than the multi-week baseline model."
        )
    notes.append("Trained in-memory only; global data/models/ artifacts were not overwritten.")

    return {
        "status": "trained",
        "tenant_id": str(tenant_id),
        "source_name": str(source_name),
        "rows_used": int(len(work)),
        "buckets_built": int(len(df)),
        "train_ms": train_ms,
        "onnx_size_kb": onnx_size_kb,
        "model_name": MODEL_NAME,
        "metrics": bundle["metrics"],
        "top_features": bundle["importances"][:5],
        "hawkes_mle_summary": bundle["hawkes_mle_summary"],
        "notes": notes,
    }


def main() -> None:
    """CLI entrypoint generating all 6 global demand ONNX + metadata artifacts."""
    result = train_and_export()
    print(
        json.dumps(
            {
                "model_name": result.model_name,
                "dataset_rows": result.dataset_rows,
                "train_ms": result.train_ms,
                "onnx_p50_size_kb": result.onnx_p50_size_kb,
                "onnx_p90_size_kb": result.onnx_p90_size_kb,
                "onnx_total_size_kb": result.onnx_total_size_kb,
                "onnx_max_diff_p50": round(result.onnx_max_diff_p50, 7),
                "onnx_max_diff_p90": round(result.onnx_max_diff_p90, 7),
                "onnx_mean_diff_p50": round(result.onnx_mean_diff_p50, 7),
                "onnx_mean_diff_p90": round(result.onnx_mean_diff_p90, 7),
                "single_row_mean_ms": result.single_row_mean_ms,
                "single_row_p99_ms": result.single_row_p99_ms,
                "p90_conformal_offset": result.p90_conformal_offset,
                "metrics": result.metrics,
                "top_features": result.top_features[:5],
                "hawkes_mle_summary": result.hawkes_mle_summary,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
