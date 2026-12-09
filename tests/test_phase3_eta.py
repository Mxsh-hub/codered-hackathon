"""Phase 3 verification tests for ONNX LightGBM ETA, Split-Conformal CI, and PulseCoreEngine wiring."""

from __future__ import annotations

import ast
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List

import httpx
import lightgbm as lgb
import numpy as np
import pandas as pd
import pytest
from sklearn.model_selection import train_test_split

from engine.core.pulse_engine import (
    AnalyticalETAEstimator,
    ETAEstimatorProtocol,
    PulseCoreEngine,
)
from engine.eta import DecomposedETAEstimator, ETA_FEATURE_NAMES, OnnxETAModel
from engine.shared.config import MAX_SPEED_RAIN_KMH, settings
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    DecomposedETA,
    DomainEventType,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import BENGALURU_DARK_STORES, local_km_to_h3, local_km_to_latlon

REPO_ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = REPO_ROOT / "data" / "models"
ONNX_MODEL_PATH = MODELS_DIR / "eta_model.onnx"
CALIBRATOR_PATH = MODELS_DIR / "conformal_calibrator.json"
PARQUET_PATH = MODELS_DIR / "eta_training.parquet"

ENGINE_CORE_DIR = REPO_ROOT / "engine" / "core"
ENGINE_SHARED_DIR = REPO_ROOT / "engine" / "shared"
ENGINE_ETA_DIR = REPO_ROOT / "engine" / "eta"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _make_stores() -> List[DarkStoreState]:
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


def _make_order(
    order_id: int,
    x_km: float,
    z_km: float,
    nearest_store_id: int = 0,
    placed_min: float = 300.0,
    item_count: int = 4,
    basket_weight_kg: float = 1.8,
    is_gated_society: bool = False,
    promised_sla_min: float = 10.0,
) -> OrderEvent:
    lat, lon = local_km_to_latlon(x_km, z_km)
    return OrderEvent(
        order_id=order_id,
        placed_min=placed_min,
        x_km=x_km,
        z_km=z_km,
        lat=lat,
        lon=lon,
        h3_cell=local_km_to_h3(x_km, z_km),
        nearest_store_id=nearest_store_id,
        assigned_store_id=nearest_store_id,
        sku_ids=["sku-milk", "sku-bread"],
        item_count=item_count,
        basket_weight_kg=basket_weight_kg,
        is_gated_society=is_gated_society,
        status=OrderStatus.PACKED_WAIT,
        packed_min=placed_min + 1.5,
        promised_sla_min=promised_sla_min,
    )


def _make_rider(
    rider_id: int,
    x_km: float,
    z_km: float,
    home_store_id: int = 0,
    status: RiderStatus = RiderStatus.IDLE,
    consec_work_min: float = 15.0,
) -> RiderState:
    lat, lon = local_km_to_latlon(x_km, z_km)
    return RiderState(
        rider_id=rider_id,
        name=f"R-{rider_id:03d}",
        home_store_id=home_store_id,
        status=status,
        x_km=x_km,
        z_km=z_km,
        lat=lat,
        lon=lon,
        h3_cell=local_km_to_h3(x_km, z_km),
        consec_work_min=consec_work_min,
        next_free_x_km=x_km,
        next_free_z_km=z_km,
    )


def _collect_forbidden_imports(py_file: Path, forbidden: tuple[str, ...]) -> List[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    hits: List[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if any(
                    alias.name == f or alias.name.startswith(f"{f}.") for f in forbidden
                ):
                    hits.append(f"{py_file}: import {alias.name}")
        elif isinstance(node, ast.ImportFrom) and node.module:
            if any(
                node.module == f or node.module.startswith(f"{f}.") for f in forbidden
            ):
                hits.append(f"{py_file}: from {node.module} import ...")
    return hits


# ---------------------------------------------------------------------------
# 1. Artifacts, Calibration Metadata & Dataset Verification
# ---------------------------------------------------------------------------
def test_eta_training_artifacts_and_calibration_metrics() -> None:
    """Verify ONNX, calibrator JSON, and Parquet artifacts exist with valid metrics."""
    assert ONNX_MODEL_PATH.is_file(), f"Missing {ONNX_MODEL_PATH}"
    assert CALIBRATOR_PATH.is_file(), f"Missing {CALIBRATOR_PATH}"
    assert PARQUET_PATH.is_file(), f"Missing {PARQUET_PATH}"

    cal = json.loads(CALIBRATOR_PATH.read_text(encoding="utf-8"))
    assert cal["feature_names"] == list(ETA_FEATURE_NAMES)
    assert len(ETA_FEATURE_NAMES) == 16
    assert cal["onnx_input_name"] == "float_input"
    assert cal["onnx_output_name"] == "variable"
    assert cal["validation_mae_min"] < 2.0
    assert cal["empirical_coverage_80"] >= 0.75
    assert cal["dataset_rows"] >= 12000
    assert cal["global_halfwidth_min"] > 0.3
    for regime_name in (
        "NORMAL",
        "PEAK_SURGE",
        "RAIN_SURGE",
        "RAIN_AND_STOCKOUT",
        "CRISIS_OVERLOAD",
    ):
        assert regime_name in cal["regime_halfwidths_min"]
        assert cal["regime_halfwidths_min"][regime_name] > 0.3

    actual_sha256 = hashlib.sha256(ONNX_MODEL_PATH.read_bytes()).hexdigest()
    assert cal["onnx_sha256"] == actual_sha256

    df = pd.read_parquet(PARQUET_PATH)
    assert len(df) == cal["dataset_rows"]
    required_cols = set(ETA_FEATURE_NAMES) | {
        "actual_deliv_min",
        "residual_min",
        "regime",
        "seed",
    }
    assert required_cols.issubset(set(df.columns))
    assert not df[list(ETA_FEATURE_NAMES)].isna().any().any()


# ---------------------------------------------------------------------------
# 2. OnnxETAModel Parity, Latency (< 5 ms P99), & Missing-Path Fallback
# ---------------------------------------------------------------------------
def test_onnx_eta_model_lgbm_parity_latency_and_fallback(tmp_path: Path) -> None:
    """Verify LGBMRegressor parity, < 5.0 ms P99 over 200 calls, and missing-path fallback."""
    onnx_model = OnnxETAModel(
        model_path=ONNX_MODEL_PATH,
        calibrator_path=CALIBRATOR_PATH,
    )
    assert onnx_model.is_loaded is True
    assert onnx_model.calibrator_loaded is True
    assert onnx_model.input_name == "float_input"
    assert onnx_model.output_name == "variable"

    df = pd.read_parquet(PARQUET_PATH)
    X = df[list(ETA_FEATURE_NAMES)].to_numpy(dtype=np.float32)
    y = df["residual_min"].to_numpy(dtype=np.float64)
    regimes = df["regime"].to_numpy(dtype=str)

    X_train, X_temp, y_train, y_temp, _, r_temp = train_test_split(
        X, y, regimes, test_size=0.40, random_state=2026, stratify=regimes
    )
    _, X_val, _, y_val, _, r_val = train_test_split(
        X_temp, y_temp, r_temp, test_size=0.50, random_state=2029, stratify=r_temp
    )

    lgbm = lgb.LGBMRegressor(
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
    lgbm.fit(X_train, y_train)

    lgb_preds = lgbm.predict(X_val).astype(np.float32)
    ort_preds = onnx_model.predict_residuals(X_val)
    assert ort_preds.shape == (len(X_val),)

    max_diff = float(np.max(np.abs(lgb_preds - ort_preds)))
    assert max_diff < 1e-4, f"ONNX vs LGBM parity drift {max_diff:.6e} >= 1e-4"

    # Verify ONNX validation MAE & 80% conformal coverage directly
    ort_mae = float(np.mean(np.abs(y_val - ort_preds)))
    assert ort_mae < 2.0, f"ONNX validation MAE {ort_mae:.4f} >= 2.0"

    cal = json.loads(CALIBRATOR_PATH.read_text(encoding="utf-8"))
    regime_hw = cal["regime_halfwidths_min"]
    val_hw = np.array(
        [regime_hw.get(r, cal["global_halfwidth_min"]) for r in r_val],
        dtype=np.float64,
    )
    emp_cov = float(np.mean(np.abs(y_val - ort_preds) <= val_hw))
    assert emp_cov >= 0.75, f"ONNX empirical coverage {emp_cov:.4f} < 0.75"

    # Warmup and measure P99 single-row latency over 200 calls
    for idx in range(20):
        onnx_model.predict_residual(X_val[idx])

    latencies_ms: List[float] = []
    for idx in range(200):
        row = X_val[idx % len(X_val)]
        t0 = time.perf_counter()
        pred = onnx_model.predict_residual(row)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        assert isinstance(pred, float)

    p99_ms = float(np.percentile(latencies_ms, 99))
    assert p99_ms < 5.0, f"OnnxETAModel P99 latency {p99_ms:.3f} ms >= 5.0 ms"

    # Mapping input helper & invalid shape check
    sample_map = {
        name: float(X_val[0, col_idx])
        for col_idx, name in enumerate(ETA_FEATURE_NAMES)
    }
    assert abs(onnx_model.predict_from_mapping(sample_map) - float(ort_preds[0])) < 1e-5
    with pytest.raises(ValueError):
        onnx_model.predict_residual(np.zeros(10, dtype=np.float32))

    # Missing model path graceful fallback
    missing_model = OnnxETAModel(
        model_path=tmp_path / "missing_eta.onnx",
        calibrator_path=tmp_path / "missing_cal.json",
    )
    assert missing_model.is_loaded is False
    assert missing_model.calibrator_loaded is False
    assert missing_model.predict_residual(X_val[0]) == 0.0
    zeros = missing_model.predict_residuals(X_val[:5])
    assert zeros.shape == (5,)
    assert np.all(zeros == 0.0)
    assert missing_model.conformal_halfwidth(
        OperationalRegime.CRISIS_OVERLOAD, True, 2.0, 1.5
    ) > missing_model.conformal_halfwidth(OperationalRegime.NORMAL, False, 0.0, 0.0)


# ---------------------------------------------------------------------------
# 3. DecomposedETAEstimator Protocol, PulseCoreEngine Wiring & Adaptation
# ---------------------------------------------------------------------------
def test_decomposed_eta_protocol_wiring_and_obstacle_adaptation(tmp_path: Path) -> None:
    """Verify ETAEstimatorProtocol, PulseCoreEngine wiring, obstacle adaptation, and EWMA drift."""
    estimator = DecomposedETAEstimator()
    assert isinstance(estimator, ETAEstimatorProtocol)
    assert estimator.is_onnx_loaded is True

    engine = PulseCoreEngine()
    assert isinstance(engine.eta_estimator, DecomposedETAEstimator)
    assert isinstance(engine.eta_estimator, ETAEstimatorProtocol)
    assert engine.eta_estimator.is_onnx_loaded is True

    # Explicit AnalyticalETAEstimator override still works as fallback
    fallback_engine = PulseCoreEngine(eta_estimator=AnalyticalETAEstimator())
    assert isinstance(fallback_engine.eta_estimator, AnalyticalETAEstimator)

    stores = _make_stores()
    ds0 = stores[0]
    riders = [
        _make_rider(i, ds0.x_km, ds0.z_km, home_store_id=0) for i in range(1, 7)
    ]
    order = _make_order(101, ds0.x_km + 0.65, ds0.z_km - 0.55, nearest_store_id=0)
    order_h3 = order.h3_cell or local_km_to_h3(order.x_km, order.z_km)

    snap_base = WorldSnapshot(
        session_id="s-eta",
        sim_min=300.0,
        regime=OperationalRegime.NORMAL,
        stores=stores,
        riders=riders,
        active_orders=[order],
    )
    eta_base = estimator.estimate_eta(order, ds0, snap_base)
    assert isinstance(eta_base, DecomposedETA)
    assert eta_base.low_min < eta_base.total_min < eta_base.high_min

    # 1. WEATHER_STORM: rain speed cap <= 18 km/h -> higher transit & total ETA, flex nudge enabled
    storm_obs = ActiveObstacle(
        obstacle_id="obs-storm",
        obstacle_type=ObstacleType.WEATHER_STORM,
        start_min=295.0,
        end_min=340.0,
        params={"intensity_mm_hr": 28.0, "speed_cap_kmh": 15.0},
    )
    snap_storm = snap_base.model_copy(
        update={
            "regime": OperationalRegime.RAIN_SURGE,
            "active_obstacles": [storm_obs],
        }
    )
    eta_storm = estimator.estimate_eta(order, ds0, snap_storm)
    assert eta_storm.transit_min > eta_base.transit_min
    assert eta_storm.total_min > eta_base.total_min
    assert eta_storm.flex_nudge_available is True
    assert (eta_storm.high_min - eta_storm.low_min) > (eta_base.high_min - eta_base.low_min)

    # 2. ROAD_WATERLOGGING: localized H3 speed cap (7.0 km/h) raises transit_min dramatically
    waterlog_obs = ActiveObstacle(
        obstacle_id="obs-water",
        obstacle_type=ObstacleType.ROAD_WATERLOGGING,
        start_min=295.0,
        end_min=340.0,
        params={"h3_cells": [order_h3], "speed_cap_kmh": 7.0},
    )
    snap_water = snap_base.model_copy(update={"active_obstacles": [waterlog_obs]})
    eta_water = estimator.estimate_eta(order, ds0, snap_water)
    assert eta_water.transit_min > eta_base.transit_min * 2.0
    assert eta_water.total_min > eta_base.total_min

    # 3. GATE_GRIDLOCK: raises handover_min & total_min for affected H3 cell
    grid_obs = ActiveObstacle(
        obstacle_id="obs-grid",
        obstacle_type=ObstacleType.GATE_GRIDLOCK,
        start_min=295.0,
        end_min=340.0,
        severity=1.0,
        params={"h3_cells": [order_h3], "extra_handover_min": 3.2},
    )
    snap_grid = snap_base.model_copy(update={"active_obstacles": [grid_obs]})
    eta_grid = estimator.estimate_eta(order, ds0, snap_grid)
    assert eta_grid.handover_min >= eta_base.handover_min + 3.0
    assert eta_grid.total_min > eta_base.total_min

    # 4. FLEET_SHORTAGE: boosts rider_sync_min under backlog and activates flex nudge
    stores_busy = _make_stores()
    stores_busy[0].packed_wait_count = 10
    stores_busy[0].queue_count = 8
    fleet_obs = ActiveObstacle(
        obstacle_id="obs-fleet",
        obstacle_type=ObstacleType.FLEET_SHORTAGE,
        start_min=295.0,
        end_min=340.0,
        params={"dropout_pct": 25.0},
    )
    snap_busy = snap_base.model_copy(update={"stores": stores_busy})
    eta_busy = estimator.estimate_eta(order, stores_busy[0], snap_busy)
    snap_short = snap_busy.model_copy(update={"active_obstacles": [fleet_obs]})
    eta_short = estimator.estimate_eta(order, stores_busy[0], snap_short)
    assert eta_short.rider_sync_min > eta_busy.rider_sync_min
    assert eta_short.flex_nudge_available is True

    # 5. CRISIS_OVERLOAD: widest conformal interval + flex nudge escalation + bulky throttle via engine
    snap_crisis = snap_busy.model_copy(
        update={
            "regime": OperationalRegime.CRISIS_OVERLOAD,
            "is_raining": True,
            "rain_speed_cap_kmh": 24.0,  # exceeds 18.0 legal cap -> must clamp
            "fleet_drop_active": True,
            "riders": [
                _make_rider(
                    i,
                    ds0.x_km,
                    ds0.z_km,
                    home_store_id=0,
                    status=RiderStatus.DELIVERING_SINGLE,
                )
                for i in range(1, 7)
            ],
        }
    )
    bulky_order = _make_order(
        102, ds0.x_km + 0.5, ds0.z_km + 0.4, basket_weight_kg=10.5
    )
    quote_crisis = engine.quote_checkout_with_details(bulky_order, snap_crisis)
    assert quote_crisis.regime == OperationalRegime.CRISIS_OVERLOAD
    assert quote_crisis.routing.bulky_throttled is True
    assert quote_crisis.flex_nudge_credit_inr >= 16.0
    assert quote_crisis.eta.flex_nudge_available is True
    assert (quote_crisis.eta.high_min - quote_crisis.eta.low_min) > (
        eta_base.high_min - eta_base.low_min
    )
    # Verify safety cap respected in adaptation params
    params_crisis = engine.compute_adaptation_params(snap_crisis)
    assert params_crisis.rain_speed_cap_kmh is not None
    assert params_crisis.rain_speed_cap_kmh <= MAX_SPEED_RAIN_KMH

    # 6. Online EWMA drift & H3 observed speed updates via PulseCoreEngine
    assert engine.record_delivery_residual(
        "s-eta", store_id=0, predicted_eta_min=6.5, actual_deliv_min=10.5
    ) > 0.0
    lat_o, lon_o = local_km_to_latlon(order.x_km, order.z_km)
    engine.record_rider_telemetry(
        "s-eta",
        rider_id=1,
        lat=lat_o,
        lon=lon_o,
        speed_kmh=12.5,
        sim_min=301.0,
        h3_cell=order_h3,
    )
    snap_drift = snap_base.model_copy(
        update={
            "h3_observed_speed_mult": engine.get_observed_h3_speeds("s-eta"),
        }
    )
    eta_drift = engine.quote_checkout(order, snap_drift)
    assert eta_drift.transit_min > eta_base.transit_min
    assert eta_drift.residual_adjust_min > eta_base.residual_adjust_min
    assert eta_drift.total_min > eta_base.total_min

    # 7. DecomposedETAEstimator clean analytical fallback when ONNX model missing
    fallback_est = DecomposedETAEstimator(
        model_path=str(tmp_path / "absent.onnx"),
        calibrator_path=str(tmp_path / "absent.json"),
    )
    assert fallback_est.is_onnx_loaded is False
    eta_fb = fallback_est.estimate_eta(order, ds0, snap_base)
    assert eta_fb.residual_adjust_min == 0.0
    assert eta_fb.low_min < eta_fb.total_min < eta_fb.high_min


# ---------------------------------------------------------------------------
# 4. Live Port 8001 HTTP Subprocess Quote Latency (< 50 ms) & End-to-End Check
# ---------------------------------------------------------------------------
def test_live_port_8001_quote_under_50ms() -> None:
    """Spin up uvicorn on Port 8001 and verify ONNX-backed /quote responds < 50 ms."""
    env = dict(os.environ)
    env["PYTHONPATH"] = str(REPO_ROOT)
    env["REDIS_URL"] = "redis://127.0.0.1:59997/0"

    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "engine.core.service:app",
            "--host",
            "127.0.0.1",
            "--port",
            "8001",
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    try:
        with httpx.Client(base_url="http://127.0.0.1:8001", timeout=5.0) as client:
            healthy = False
            deadline = time.perf_counter() + 15.0
            while time.perf_counter() < deadline:
                if proc.poll() is not None:
                    out, err = proc.communicate(timeout=2)
                    pytest.fail(
                        f"uvicorn exited prematurely ({proc.returncode}): {out}\n{err}"
                    )
                try:
                    resp = client.get("/health")
                    if resp.status_code == 200:
                        healthy = True
                        break
                except httpx.RequestError:
                    time.sleep(0.15)
            assert healthy, "Port 8001 service did not become healthy in 15s"

            ds0 = BENGALURU_DARK_STORES[0]
            r_sess = client.post(
                "/v1/engine/sessions",
                json={
                    "session_id": "phase3-http-quote",
                    "runtime_mode": RuntimeMode.HYBRID.value,
                    "sim_min": 300.0,
                    "riders": [
                        _make_rider(1, ds0.x_km, ds0.z_km, home_store_id=0).model_dump(),
                        _make_rider(
                            2, ds0.x_km + 0.05, ds0.z_km + 0.05, home_store_id=0
                        ).model_dump(),
                    ],
                },
            )
            assert r_sess.status_code == 200

            quote_payload = {
                "order_id": 9001,
                "x_km": ds0.x_km + 0.45,
                "z_km": ds0.z_km - 0.35,
                "sku_ids": ["sku-milk", "sku-bread"],
                "item_count": 3,
                "basket_weight_kg": 1.6,
                "is_gated_society": True,
                "promised_sla_min": 10.0,
            }

            # Warmup HTTP + ONNX path
            for idx in range(3):
                warm = client.post(
                    "/v1/engine/sessions/phase3-http-quote/quote",
                    json={**quote_payload, "order_id": 9001 + idx},
                )
                assert warm.status_code == 200

            # Measure 10 live quote calls for < 50 ms budget
            wall_latencies_ms: List[float] = []
            server_latencies_ms: List[float] = []
            for idx in range(10):
                t0 = time.perf_counter()
                resp = client.post(
                    "/v1/engine/sessions/phase3-http-quote/quote",
                    json={**quote_payload, "order_id": 9100 + idx},
                )
                wall_ms = (time.perf_counter() - t0) * 1000.0
                assert resp.status_code == 200
                body = resp.json()
                assert body["low_min"] < body["total_min"] < body["high_min"]
                wall_latencies_ms.append(wall_ms)
                server_latencies_ms.append(float(body["quote_latency_ms"]))

            assert max(server_latencies_ms) < 50.0, (
                f"Server quote_latency_ms exceeded 50ms: {server_latencies_ms}"
            )
            assert float(np.median(wall_latencies_ms)) < 50.0, (
                f"HTTP quote median latency exceeded 50ms: {wall_latencies_ms}"
            )

            # Inject WEATHER_STORM + GATE_GRIDLOCK and verify HTTP quote adapts upward
            base_total = body["total_min"]
            order_h3 = local_km_to_h3(quote_payload["x_km"], quote_payload["z_km"])
            assert (
                client.post(
                    "/v1/engine/sessions/phase3-http-quote/events",
                    json={
                        "event_type": DomainEventType.OBSTACLE_INJECTED.value,
                        "sim_min": 301.0,
                        "payload": {
                            "obstacle_id": "http-storm-1",
                            "obstacle_type": ObstacleType.WEATHER_STORM.value,
                            "start_min": 300.0,
                            "end_min": 330.0,
                            "params": {"speed_cap_kmh": 15.0},
                        },
                    },
                ).status_code
                == 200
            )
            assert (
                client.post(
                    "/v1/engine/sessions/phase3-http-quote/events",
                    json={
                        "event_type": DomainEventType.OBSTACLE_INJECTED.value,
                        "sim_min": 301.0,
                        "payload": {
                            "obstacle_id": "http-grid-1",
                            "obstacle_type": ObstacleType.GATE_GRIDLOCK.value,
                            "start_min": 300.0,
                            "end_min": 330.0,
                            "params": {
                                "h3_cells": [order_h3],
                                "extra_handover_min": 3.0,
                            },
                        },
                    },
                ).status_code
                == 200
            )

            r_adapted = client.post(
                "/v1/engine/sessions/phase3-http-quote/quote",
                json={**quote_payload, "order_id": 9200},
            )
            assert r_adapted.status_code == 200
            adapted = r_adapted.json()
            assert adapted["total_min"] > base_total
            assert adapted["flex_nudge_available"] is True
            assert float(adapted["quote_latency_ms"]) < 50.0

            assert client.delete("/v1/engine/sessions/phase3-http-quote").status_code == 200
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


# ---------------------------------------------------------------------------
# 5. AST Isolation & Code Quality Audit
# ---------------------------------------------------------------------------
def test_ast_isolation_and_docstrings_for_phase3() -> None:
    """AST check: zero simulator/world imports and complete docstrings in engine/eta & core."""
    forbidden = ("engine.simulator", "engine.world")
    target_files: List[Path] = []
    for root in (ENGINE_CORE_DIR, ENGINE_SHARED_DIR):
        target_files.extend(sorted(root.rglob("*.py")))
    target_files.extend(
        [
            ENGINE_ETA_DIR / "__init__.py",
            ENGINE_ETA_DIR / "infer_onnx.py",
            ENGINE_ETA_DIR / "decomposed_eta.py",
            ENGINE_ETA_DIR / "train_lgbm.py",
        ]
    )

    violations: List[str] = []
    for py_file in target_files:
        assert py_file.is_file(), f"Missing expected file {py_file}"
        violations.extend(_collect_forbidden_imports(py_file, forbidden))
    assert not violations, f"Forbidden simulator/world imports: {violations}"

    missing_docstrings: List[str] = []
    audit_files = sorted(ENGINE_ETA_DIR.glob("*.py")) + [
        ENGINE_CORE_DIR / "pulse_engine.py"
    ]
    for py_file in audit_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        if not ast.get_docstring(tree):
            missing_docstrings.append(f"{py_file}: module")
        for node in ast.walk(tree):
            if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                if not ast.get_docstring(node):
                    missing_docstrings.append(f"{py_file}:{node.lineno} {node.name}")
    assert not missing_docstrings, f"Missing docstrings: {missing_docstrings}"
