"""Deterministic multi-seed LightGBM + MAPIE Split-Conformal ETA trainer and ONNX exporter."""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

import lightgbm as lgb
import numpy as np
import onnxruntime as ort
import onnxmltools
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
from mapie.regression import SplitConformalRegressor
from onnxmltools.convert.common.data_types import FloatTensorType
from sklearn.model_selection import train_test_split

from engine.shared.config import (
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
)
from engine.shared.geo import BENGALURU_DARK_STORES, road_distance_km

ETA_FEATURE_NAMES: Tuple[str, ...] = (
    "road_dist_km",
    "transit_speed_kmh",
    "item_count",
    "basket_weight_kg",
    "is_gated_society",
    "active_pickers",
    "pick_backlog",
    "packed_wait_count",
    "near_riders",
    "picker_utilization",
    "is_raining",
    "fleet_drop_active",
    "h3_speed_mult",
    "gridlock_extra_min",
    "analytical_base_min",
    "hour_of_day",
)

CALIBRATED_REGIMES: Tuple[str, ...] = (
    "NORMAL",
    "PEAK_SURGE",
    "RAIN_SURGE",
    "RAIN_AND_STOCKOUT",
    "CRISIS_OVERLOAD",
)

DEFAULT_SEEDS: Tuple[int, ...] = (2026, 2027, 2028, 2029)
DEFAULT_ROWS_PER_SEED: int = 3400
ONNX_INPUT_NAME: str = "float_input"
DEFAULT_PARQUET_PATH: Path = Path("data/models/eta_training.parquet")
DEFAULT_ONNX_PATH: Path = Path("data/models/eta_model.onnx")
DEFAULT_CALIBRATOR_PATH: Path = Path("data/models/conformal_calibrator.json")


@dataclass(frozen=True)
class TrainingArtifacts:
    """Paths and verification metrics returned by the ETA training pipeline."""

    parquet_path: Path
    onnx_path: Path
    calibrator_path: Path
    dataset_rows: int
    validation_mae_min: float
    empirical_coverage_80: float
    global_halfwidth_min: float
    regime_halfwidths_min: Dict[str, float]
    onnx_max_diff: float
    single_row_p99_ms: float
    onnx_sha256: str


def _diurnal_demand_factor(hour_of_day: float) -> float:
    """Return Bengaluru Q-commerce diurnal demand multiplier for hour in [7.0, 23.0]."""
    morning_peak = 0.45 * np.exp(-0.5 * ((hour_of_day - 9.25) / 1.1) ** 2)
    lunch_bump = 0.20 * np.exp(-0.5 * ((hour_of_day - 13.0) / 1.0) ** 2)
    evening_peak = 0.85 * np.exp(-0.5 * ((hour_of_day - 19.25) / 1.4) ** 2)
    return float(0.65 + morning_peak + lunch_bump + evening_peak)


def _assign_regime(
    is_raining: bool,
    stockout_active: bool,
    fleet_drop_active: bool,
    picker_util: float,
    pick_backlog: float,
    near_riders: int,
    demand_factor: float,
) -> str:
    """Classify synthetic observation into one of the five calibrated OperationalRegimes."""
    crisis_pressure = (
        (fleet_drop_active and is_raining and pick_backlog > 18.0)
        or (near_riders <= 1 and pick_backlog > 22.0)
        or (picker_util > 0.94 and pick_backlog > 24.0)
    )
    if crisis_pressure:
        return "CRISIS_OVERLOAD"
    if is_raining and stockout_active:
        return "RAIN_AND_STOCKOUT"
    if is_raining:
        return "RAIN_SURGE"
    if demand_factor >= 1.15 or picker_util >= 0.72 or fleet_drop_active or stockout_active:
        return "PEAK_SURGE"
    return "NORMAL"


def _compute_analytical_base_eta(
    road_dist_km: float,
    transit_speed_kmh: float,
    item_count: int,
    active_pickers: int,
    pick_backlog: float,
    packed_wait_count: int,
    near_riders: int,
    fleet_drop_active: bool,
    gridlock_extra_min: float,
    is_gated_society: bool,
) -> float:
    """Compute baseline analytical Little's Law + transit + handover ETA (minutes)."""
    pick_rate_per_min = max(0.35, active_pickers / 1.65)
    pick_queue_min = min(25.0, pick_backlog / pick_rate_per_min)
    pick_pack_min = max(0.5, 1.05 + 0.14 * item_count)

    pending_dispatch = packed_wait_count + 0.35 * pick_backlog
    effective_pool = max(1.0, float(near_riders) + 0.5 * max(1, active_pickers))
    throughput_per_min = max(0.35, 0.14 * effective_pool)
    unmatched = max(0.0, pending_dispatch - near_riders)
    littles_wait = unmatched / throughput_per_min if unmatched > 0.0 else 0.45
    if fleet_drop_active:
        littles_wait *= 1.25
    rider_sync_min = min(25.0, max(0.35, littles_wait))

    transit_min = (road_dist_km / max(4.0, transit_speed_kmh)) * 60.0
    base_handover = 1.45 if is_gated_society else 0.95
    handover_min = max(0.4, base_handover + gridlock_extra_min)

    total = pick_queue_min + pick_pack_min + rider_sync_min + transit_min + handover_min
    return float(max(1.5, total))


def _simulate_seed_rows(seed: int, n_rows: int) -> List[Dict[str, float | int | str]]:
    """Generate deterministic Bengaluru Q-commerce order observations for one RNG seed."""
    rng = np.random.default_rng(seed)
    store_weights = np.array([s.demand_weight for s in BENGALURU_DARK_STORES], dtype=np.float64)
    store_weights /= store_weights.sum()

    rows: List[Dict[str, float | int | str]] = []
    # Sample regime quotas to ensure every regime has dense coverage across the day
    regime_targets = rng.choice(
        CALIBRATED_REGIMES,
        size=n_rows,
        p=[0.36, 0.25, 0.16, 0.12, 0.11],
    )

    for idx in range(n_rows):
        target_regime = str(regime_targets[idx])
        store = BENGALURU_DARK_STORES[int(rng.choice(len(BENGALURU_DARK_STORES), p=store_weights))]

        if target_regime == "NORMAL":
            hour_of_day = float(rng.uniform(7.0, 17.2))
            is_raining = False
            stockout_active = False
            fleet_drop_active = bool(rng.random() < 0.04)
        elif target_regime == "PEAK_SURGE":
            hour_of_day = float(rng.choice([rng.uniform(8.3, 10.7), rng.uniform(17.8, 21.8)]))
            is_raining = False
            stockout_active = bool(rng.random() < 0.15)
            fleet_drop_active = bool(rng.random() < 0.18)
        elif target_regime == "RAIN_SURGE":
            hour_of_day = float(rng.uniform(16.0, 22.0))
            is_raining = True
            stockout_active = False
            fleet_drop_active = bool(rng.random() < 0.45)
        elif target_regime == "RAIN_AND_STOCKOUT":
            hour_of_day = float(rng.uniform(17.5, 21.5))
            is_raining = True
            stockout_active = True
            fleet_drop_active = bool(rng.random() < 0.55)
        else:  # CRISIS_OVERLOAD
            hour_of_day = float(rng.uniform(18.0, 21.2))
            is_raining = bool(rng.random() < 0.72)
            stockout_active = bool(rng.random() < 0.55)
            fleet_drop_active = True

        demand_factor = _diurnal_demand_factor(hour_of_day)
        if is_raining:
            demand_factor *= float(rng.uniform(1.22, 1.45))

        # Order spatial coordinates relative to assigned store (with failover tail)
        failover_tail = stockout_active and (rng.random() < 0.35)
        sigma_km = 1.45 if failover_tail else 0.92
        dx = float(rng.normal(0.0, sigma_km))
        dz = float(rng.normal(0.0, sigma_km))
        cust_x = store.x_km + dx
        cust_z = store.z_km + dz
        dist_km = road_distance_km(store.x_km, store.z_km, cust_x, cust_z, ROAD_DETOUR_FACTOR)
        dist_km = float(np.clip(dist_km, 0.25, 4.4))

        # Ornstein-Uhlenbeck-like H3 speed multiplier & rain / waterlogging caps
        ou_mean = 0.78 if demand_factor > 1.25 else 0.95
        h3_speed_mult = float(np.clip(rng.normal(ou_mean, 0.12), 0.45, 1.15))
        waterlogged = is_raining and (rng.random() < 0.18)
        if waterlogged:
            h3_speed_mult = float(np.clip(h3_speed_mult * rng.uniform(0.50, 0.72), 0.28, 0.75))

        base_speed = OPERATING_SPEED_RAIN_KMH if is_raining else OPERATING_SPEED_DRY_KMH
        legal_cap = MAX_SPEED_RAIN_KMH if is_raining else MAX_SPEED_DRY_KMH
        transit_speed_kmh = float(np.clip(base_speed * h3_speed_mult, 4.5, legal_cap))

        # Basket features
        item_count = int(np.clip(rng.poisson(3.8) + 1, 1, 14))
        basket_weight_kg = float(np.clip(0.35 * item_count + rng.gamma(1.6, 0.45), 0.3, 12.0))
        is_gated = bool(rng.random() < store.gated_society_share)

        # Dark-store picker & queue state
        is_peak_shift = 8.0 <= hour_of_day <= 11.0 or 17.5 <= hour_of_day <= 22.0
        nominal_pickers = store.pickers_peak if is_peak_shift else store.pickers_normal
        outage_dip = target_regime == "CRISIS_OVERLOAD" and (rng.random() < 0.30)
        active_pickers = max(2, nominal_pickers - (rng.integers(2, 5) if outage_dip else 0))

        base_backlog = demand_factor * active_pickers * rng.uniform(0.35, 1.15)
        if target_regime == "CRISIS_OVERLOAD":
            base_backlog += rng.uniform(10.0, 22.0)
        elif target_regime in ("RAIN_SURGE", "RAIN_AND_STOCKOUT"):
            base_backlog += rng.uniform(3.0, 11.0)
        pick_backlog = float(np.clip(base_backlog, 0.0, 42.0))

        picker_utilization = float(
            np.clip(pick_backlog / max(1.0, active_pickers * 2.2) + rng.uniform(0.10, 0.30), 0.05, 1.0)
        )
        packed_wait_count = int(np.clip(rng.poisson(max(0.4, 0.35 * pick_backlog)), 0, 25))

        # Rider availability & Little's Law sync interactions
        nominal_near = rng.poisson(6.5 if is_peak_shift else 5.0)
        if fleet_drop_active:
            nominal_near = int(round(nominal_near * rng.uniform(0.42, 0.72)))
        if target_regime == "CRISIS_OVERLOAD":
            nominal_near = min(nominal_near, int(rng.integers(0, 4)))
        near_riders = int(np.clip(nominal_near, 0, 18))

        # Gated society / GATE_GRIDLOCK handover residual
        gridlock_active = is_gated and (
            (18.0 <= hour_of_day <= 21.5 and rng.random() < 0.32)
            or (target_regime == "CRISIS_OVERLOAD" and rng.random() < 0.45)
        )
        gridlock_extra_min = float(rng.uniform(1.5, 4.6)) if gridlock_active else 0.0

        regime = _assign_regime(
            is_raining=is_raining,
            stockout_active=stockout_active,
            fleet_drop_active=fleet_drop_active,
            picker_util=picker_utilization,
            pick_backlog=pick_backlog,
            near_riders=near_riders,
            demand_factor=demand_factor,
        )

        analytical_base_min = _compute_analytical_base_eta(
            road_dist_km=dist_km,
            transit_speed_kmh=transit_speed_kmh,
            item_count=item_count,
            active_pickers=active_pickers,
            pick_backlog=pick_backlog,
            packed_wait_count=packed_wait_count,
            near_riders=near_riders,
            fleet_drop_active=fleet_drop_active,
            gridlock_extra_min=gridlock_extra_min,
            is_gated_society=is_gated,
        )

        # True nonlinear physical residual over analytical baseline:
        # 1. Batching consolidation wait (holding k=2/3 orders for nearby rider)
        batch_sync_bias = 0.55 if (not is_raining and packed_wait_count >= 2) else 0.30
        if is_raining and near_riders <= 3:
            batch_sync_bias += 0.95
        # 2. Nonlinear queue saturation at high picker utilization
        queue_nonlin = 1.85 * max(0.0, picker_utilization - 0.80) ** 2 * 10.0
        # 3. Fleet scarcity & backlog ratio interaction
        scarcity_ratio = max(0.0, (packed_wait_count + 0.4 * pick_backlog) - near_riders)
        fleet_nonlin = 0.11 * scarcity_ratio * (1.35 if fleet_drop_active else 0.70)
        # 4. Compound rain + road congestion drag on micro-TSP multi-stop detours
        rain_detour_drag = (0.45 * dist_km + 0.35) if is_raining else (0.12 * dist_km)
        if waterlogged:
            rain_detour_drag += 1.25
        # 5. Gated society elevator / security wait interaction with bulky baskets
        gate_nonlin = (
            (0.28 * basket_weight_kg + 0.22 * gridlock_extra_min) if is_gated else 0.0
        )
        # 6. Stockout failover / substitution extra pick time
        stockout_bias = 0.75 if stockout_active else 0.0

        noise_scale = 0.42
        if is_raining:
            noise_scale += 0.24
        if regime == "CRISIS_OVERLOAD":
            noise_scale += 0.38
        elif regime in ("RAIN_AND_STOCKOUT", "PEAK_SURGE"):
            noise_scale += 0.14
        if gridlock_extra_min > 0.0:
            noise_scale += 0.16

        # Symmetric Laplace-like operational noise + slight positive tail
        obs_noise = float(rng.normal(0.0, noise_scale) + rng.exponential(0.18) - 0.18)
        residual_min = float(
            np.clip(
                batch_sync_bias
                + queue_nonlin
                + fleet_nonlin
                + rain_detour_drag
                + gate_nonlin
                + stockout_bias
                - 0.65
                + obs_noise,
                -4.0,
                14.0,
            )
        )
        actual_deliv_min = float(max(2.0, analytical_base_min + residual_min))
        residual_min = actual_deliv_min - analytical_base_min

        rows.append(
            {
                "road_dist_km": float(dist_km),
                "transit_speed_kmh": float(transit_speed_kmh),
                "item_count": float(item_count),
                "basket_weight_kg": float(basket_weight_kg),
                "is_gated_society": 1.0 if is_gated else 0.0,
                "active_pickers": float(active_pickers),
                "pick_backlog": float(pick_backlog),
                "packed_wait_count": float(packed_wait_count),
                "near_riders": float(near_riders),
                "picker_utilization": float(picker_utilization),
                "is_raining": 1.0 if is_raining else 0.0,
                "fleet_drop_active": 1.0 if fleet_drop_active else 0.0,
                "h3_speed_mult": float(h3_speed_mult),
                "gridlock_extra_min": float(gridlock_extra_min),
                "analytical_base_min": float(analytical_base_min),
                "hour_of_day": float(hour_of_day),
                "actual_deliv_min": float(actual_deliv_min),
                "residual_min": float(residual_min),
                "regime": regime,
                "seed": int(seed),
            }
        )

    return rows


def generate_training_dataset(
    seeds: Sequence[int] = DEFAULT_SEEDS,
    rows_per_seed: int = DEFAULT_ROWS_PER_SEED,
    parquet_path: Path = DEFAULT_PARQUET_PATH,
) -> pd.DataFrame:
    """Generate multi-seed Bengaluru Q-commerce dataset and export to Parquet."""
    all_rows: List[Dict[str, float | int | str]] = []
    for seed in seeds:
        all_rows.extend(_simulate_seed_rows(int(seed), int(rows_per_seed)))

    df = pd.DataFrame(all_rows)
    for col in ETA_FEATURE_NAMES:
        df[col] = df[col].astype(np.float32)
    df["actual_deliv_min"] = df["actual_deliv_min"].astype(np.float32)
    df["residual_min"] = df["residual_min"].astype(np.float32)
    df["seed"] = df["seed"].astype(np.int32)

    parquet_path.parent.mkdir(parents=True, exist_ok=True)
    table = pa.Table.from_pandas(df, preserve_index=False)
    pq.write_table(table, parquet_path, compression="snappy")
    return df


def _fit_conformal_halfwidth(
    model: lgb.LGBMRegressor,
    X_cal: np.ndarray,
    y_cal: np.ndarray,
    confidence_level: float = 0.80,
) -> float:
    """Calibrate MAPIE SplitConformalRegressor and extract the symmetric half-width."""
    conformal = SplitConformalRegressor(
        estimator=model,
        confidence_level=confidence_level,
        conformity_score="absolute",
        prefit=True,
    )
    conformal.conformalize(X_cal, y_cal)
    _, y_pis = conformal.predict_interval(X_cal[:1])
    halfwidth = float((y_pis[0, 1, 0] - y_pis[0, 0, 0]) / 2.0)
    return round(max(0.25, halfwidth), 4)


def _export_and_verify_onnx(
    model: lgb.LGBMRegressor,
    X_val: np.ndarray,
    onnx_path: Path,
) -> Tuple[str, str, float, float, float]:
    """Export LGBMRegressor to ONNX and verify output parity and <5ms latency."""
    initial_types = [
        (ONNX_INPUT_NAME, FloatTensorType([None, len(ETA_FEATURE_NAMES)]))
    ]
    onnx_model = onnxmltools.convert_lightgbm(
        model,
        name="pulse_eta_residual_lgbm",
        initial_types=initial_types,
        target_opset=15,
    )
    onnx_path.parent.mkdir(parents=True, exist_ok=True)
    onnx_bytes = onnx_model.SerializeToString()
    onnx_path.write_bytes(onnx_bytes)
    onnx_sha256 = hashlib.sha256(onnx_bytes).hexdigest()

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(
        str(onnx_path),
        sess_options=opts,
        providers=["CPUExecutionProvider"],
    )
    input_name = session.get_inputs()[0].name
    output_name = session.get_outputs()[0].name
    if input_name != ONNX_INPUT_NAME:
        raise RuntimeError(f"Expected ONNX input '{ONNX_INPUT_NAME}', got '{input_name}'")

    lgb_preds = model.predict(X_val).astype(np.float32)
    ort_preds = session.run([output_name], {input_name: X_val})[0].reshape(-1).astype(np.float32)
    max_diff = float(np.max(np.abs(lgb_preds - ort_preds)))
    if max_diff > 1e-4:
        raise RuntimeError(
            f"ONNXRuntime parity check failed: max_diff={max_diff:.6f} > 1e-4"
        )

    # Warmup and benchmark single-row latency
    sample = X_val[:1]
    for _ in range(25):
        session.run([output_name], {input_name: sample})

    latencies_ms: List[float] = []
    for idx in range(200):
        row = X_val[idx % len(X_val) : (idx % len(X_val)) + 1]
        t0 = time.perf_counter()
        session.run([output_name], {input_name: row})
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)

    p99_ms = float(np.percentile(latencies_ms, 99))
    mean_ms = float(np.mean(latencies_ms))
    if p99_ms >= 5.0:
        raise RuntimeError(f"ONNX single-row P99 latency {p99_ms:.3f} ms >= 5.0 ms")

    return output_name, onnx_sha256, max_diff, p99_ms, mean_ms


def train_and_export(
    seeds: Sequence[int] = DEFAULT_SEEDS,
    rows_per_seed: int = DEFAULT_ROWS_PER_SEED,
    parquet_path: Path = DEFAULT_PARQUET_PATH,
    onnx_path: Path = DEFAULT_ONNX_PATH,
    calibrator_path: Path = DEFAULT_CALIBRATOR_PATH,
) -> TrainingArtifacts:
    """Run full ETA dataset generation, LGBM L1 training, MAPIE calibration, and ONNX export."""
    df = generate_training_dataset(
        seeds=seeds,
        rows_per_seed=rows_per_seed,
        parquet_path=parquet_path,
    )

    X = df[list(ETA_FEATURE_NAMES)].to_numpy(dtype=np.float32)
    y = df["residual_min"].to_numpy(dtype=np.float64)
    regimes = df["regime"].to_numpy(dtype=str)

    # Stratified 60% train / 20% calibration / 20% validation split
    X_train, X_temp, y_train, y_temp, _, r_temp = train_test_split(
        X, y, regimes, test_size=0.40, random_state=2026, stratify=regimes
    )
    X_cal, X_val, y_cal, y_val, r_cal, r_val = train_test_split(
        X_temp, y_temp, r_temp, test_size=0.50, random_state=2029, stratify=r_temp
    )

    model = lgb.LGBMRegressor(
        objective="regression_l1",
        n_estimators=220,
        learning_rate=0.05,
        num_leaves=31,
        min_child_samples=25,
        subsample=0.85,
        subsample_freq=1,
        colsample_bytree=0.85,
        reg_alpha=0.1,
        reg_lambda=0.5,
        random_state=2026,
        n_jobs=1,
        verbose=-1,
    )
    model.fit(X_train, y_train)

    # MAPIE Split-Conformal 80% calibration (global + per-regime)
    global_halfwidth = _fit_conformal_halfwidth(model, X_cal, y_cal, confidence_level=0.80)
    regime_halfwidths: Dict[str, float] = {}
    for regime_name in CALIBRATED_REGIMES:
        mask = r_cal == regime_name
        if int(np.sum(mask)) >= 30:
            regime_halfwidths[regime_name] = _fit_conformal_halfwidth(
                model, X_cal[mask], y_cal[mask], confidence_level=0.80
            )
        else:
            regime_halfwidths[regime_name] = global_halfwidth

    output_name, onnx_sha256, max_diff, p99_ms, mean_ms = _export_and_verify_onnx(
        model=model,
        X_val=X_val,
        onnx_path=onnx_path,
    )

    # Validation metrics on held-out split
    val_pred_residual = model.predict(X_val)
    validation_mae = float(np.mean(np.abs(y_val - val_pred_residual)))
    analytical_mae = float(np.mean(np.abs(y_val)))
    if validation_mae >= 2.0:
        raise RuntimeError(f"Validation MAE {validation_mae:.4f} >= 2.0 min threshold")

    val_halfwidths = np.array(
        [regime_halfwidths.get(r, global_halfwidth) for r in r_val],
        dtype=np.float64,
    )
    in_interval = np.abs(y_val - val_pred_residual) <= val_halfwidths
    empirical_coverage = float(np.mean(in_interval))
    global_coverage = float(np.mean(np.abs(y_val - val_pred_residual) <= global_halfwidth))
    if empirical_coverage < 0.76:
        raise RuntimeError(
            f"Empirical 80% coverage {empirical_coverage:.4f} < 0.76 threshold"
        )

    calibrator_payload = {
        "feature_names": list(ETA_FEATURE_NAMES),
        "onnx_input_name": ONNX_INPUT_NAME,
        "onnx_output_name": output_name,
        "confidence_level": 0.80,
        "alpha": 0.20,
        "global_halfwidth_min": round(global_halfwidth, 4),
        "regime_halfwidths_min": regime_halfwidths,
        "validation_mae_min": round(validation_mae, 4),
        "analytical_baseline_mae_min": round(analytical_mae, 4),
        "empirical_coverage_80": round(empirical_coverage, 4),
        "global_empirical_coverage_80": round(global_coverage, 4),
        "onnx_sha256": onnx_sha256,
        "dataset_rows": int(len(df)),
        "seeds": [int(s) for s in seeds],
        "onnx_parity_max_diff": round(max_diff, 8),
        "single_row_p99_ms": round(p99_ms, 4),
        "single_row_mean_ms": round(mean_ms, 4),
    }

    calibrator_path.parent.mkdir(parents=True, exist_ok=True)
    calibrator_path.write_text(json.dumps(calibrator_payload, indent=2), encoding="utf-8")

    return TrainingArtifacts(
        parquet_path=parquet_path,
        onnx_path=onnx_path,
        calibrator_path=calibrator_path,
        dataset_rows=int(len(df)),
        validation_mae_min=round(validation_mae, 4),
        empirical_coverage_80=round(empirical_coverage, 4),
        global_halfwidth_min=round(global_halfwidth, 4),
        regime_halfwidths_min=regime_halfwidths,
        onnx_max_diff=max_diff,
        single_row_p99_ms=round(p99_ms, 4),
        onnx_sha256=onnx_sha256,
    )


def main() -> None:
    """CLI entry point for training, calibrating, exporting, and verifying ETA ONNX model."""
    artifacts = train_and_export()
    print(
        json.dumps(
            {
                "dataset_rows": artifacts.dataset_rows,
                "parquet_path": str(artifacts.parquet_path),
                "onnx_path": str(artifacts.onnx_path),
                "calibrator_path": str(artifacts.calibrator_path),
                "validation_mae_min": artifacts.validation_mae_min,
                "empirical_coverage_80": artifacts.empirical_coverage_80,
                "global_halfwidth_min": artifacts.global_halfwidth_min,
                "regime_halfwidths_min": artifacts.regime_halfwidths_min,
                "onnx_max_diff": artifacts.onnx_max_diff,
                "single_row_p99_ms": artifacts.single_row_p99_ms,
                "onnx_sha256": artifacts.onnx_sha256,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
