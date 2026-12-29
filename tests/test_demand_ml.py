"""Comprehensive unit and integration tests for the CPU-only spatio-temporal demand ML engine."""

from __future__ import annotations

import hashlib
import json
import math
import time
from pathlib import Path
from typing import Any, Dict

import httpx
import numpy as np
import pytest

from engine.demand import (
    DEMAND_FEATURE_NAMES,
    FEATURE_HUMAN_LABELS,
    OnnxDemandModel,
    build_feature_row,
    fit_hawkes_mle,
    get_weather_for_stores,
    hawkes_lambda_now,
    train_demand_from_csv_bytes,
)
from engine.demand.weather_client import clear_weather_cache
from engine.shared.geo import BENGALURU_DARK_STORES

MODEL_DIR = Path("data/models")
ARTIFACTS = (
    MODEL_DIR / "demand_p50.onnx",
    MODEL_DIR / "demand_p90.onnx",
    MODEL_DIR / "demand_calibrator.json",
    MODEL_DIR / "demand_metrics.json",
    MODEL_DIR / "demand_feature_importances.json",
    MODEL_DIR / "hawkes_params.json",
)


def test_feature_schema_and_builder() -> None:
    """Feature names, human labels, and float32 feature builder stay 100% aligned."""
    assert len(DEMAND_FEATURE_NAMES) >= 18
    assert len(set(DEMAND_FEATURE_NAMES)) == len(DEMAND_FEATURE_NAMES)
    assert set(DEMAND_FEATURE_NAMES).issubset(set(FEATURE_HUMAN_LABELS.keys()))

    row = build_feature_row(
        {
            "orders_last_5m": 2,
            "orders_last_15m": 5,
            "orders_last_30m": 9,
            "orders_last_60m": 16,
            "same_hour_yesterday": 7,
            "h3_k1_neighbor_orders_15m": 14,
            "dist_to_nearest_store_km": 0.45,
            "store_relative_rank": 0.0,
            "hub_norm_ratio_15m": 0.18,
            "hour_of_day": 19.0,
            "is_weekend": True,
            "is_payday_window": False,
            "active_stockout_flag": float("nan"),
            "picker_utilization": 0.84,
            "is_raining": True,
            "rain_forecast_next_30m": 0.72,
            "hawkes_lambda_now": 0.42,
        }
    )
    assert row.dtype == np.float32
    assert row.shape == (len(DEMAND_FEATURE_NAMES),)
    assert np.all(np.isfinite(row))
    idx = {name: i for i, name in enumerate(DEMAND_FEATURE_NAMES)}
    assert row[idx["is_weekend"]] == pytest.approx(1.0)
    assert row[idx["is_raining"]] == pytest.approx(1.0)
    assert row[idx["active_stockout_flag"]] == pytest.approx(0.0)
    assert row[idx["sin_hour"]] == pytest.approx(
        math.sin(2.0 * math.pi * 19.0 / 24.0), abs=1e-5
    )
    assert row[idx["ewma_ratio_15m_vs_60m"]] > 0.5


def test_hawkes_mle_stationarity_and_fallback() -> None:
    """Hawkes MLE fits stationary params on simulated bursts and falls back for <8 events."""
    sparse = fit_hawkes_mle([1.0, 2.5, 4.0], horizon_end_min=10.0)
    assert sparse["fitted"] is False
    assert sparse["events"] == 3
    assert sparse["alpha"] == pytest.approx(0.14)
    assert sparse["beta"] == pytest.approx(0.18)
    assert 0.0 < sparse["alpha"] < sparse["beta"]
    assert sparse["branching_ratio"] == pytest.approx(0.14 / 0.18, abs=1e-4)

    # Simulate an actual univariate exponential Hawkes burst sequence (mu=0.25, alpha=0.30, beta=0.60)
    rng = np.random.default_rng(42)
    mu_true, alpha_true, beta_true = 0.25, 0.30, 0.60
    t = 0.0
    horizon = 600.0
    arrivals = []
    lam_star = mu_true
    while t < horizon:
        u = float(rng.random())
        t += -math.log(max(u, 1e-12)) / max(lam_star, 1e-6)
        if t >= horizon:
            break
        lam_t = hawkes_lambda_now(arrivals, t, mu=mu_true, alpha=alpha_true, beta=beta_true)
        if rng.random() * lam_star <= lam_t:
            arrivals.append(t)
            lam_star = lam_t + alpha_true
        else:
            lam_star = lam_t

    fitted = fit_hawkes_mle(arrivals, horizon_end_min=horizon)
    assert fitted["fitted"] is True
    assert fitted["events"] == len(arrivals)
    assert 0.0 < fitted["alpha"] < fitted["beta"]
    assert 0.0 < fitted["branching_ratio"] < 0.96
    assert fitted["mu"] == pytest.approx(mu_true, abs=0.18)
    assert hawkes_lambda_now(arrivals, horizon, mu=fitted["mu"], alpha=fitted["alpha"], beta=fitted["beta"]) >= fitted["mu"]
    # Past events only (future arrival after sim_min must not affect intensity)
    lam_base = hawkes_lambda_now([1.0, 2.0], 3.0, mu=0.1, alpha=0.14, beta=0.18)
    lam_with_future = hawkes_lambda_now([1.0, 2.0, 9.0], 3.0, mu=0.1, alpha=0.14, beta=0.18)
    assert lam_base == pytest.approx(lam_with_future, abs=1e-9)


def test_weather_client_offline_and_ttl_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Weather client respects allow_network=False, caches live responses, and handles timeouts."""
    clear_weather_cache()
    stores = BENGALURU_DARK_STORES[:3]

    offline = get_weather_for_stores(stores, allow_network=False)
    assert set(offline.keys()) == {s.store_id for s in stores}
    for payload in offline.values():
        assert payload["source"] == "offline"
        assert payload["is_raining"] is False
        assert payload["rain_mm_hr"] == 0.0
        assert payload["rain_prob_30m"] == 0.0

    # Mock HTTP call to verify Open-Meteo parsing & 10-min TTL caching without real network dependency
    call_counter = {"count": 0}

    def fake_get(self: httpx.Client, url: str, params: Dict[str, Any] | None = None) -> httpx.Response:
        call_counter["count"] += 1
        req = httpx.Request("GET", url, params=params)
        return httpx.Response(
            200,
            request=req,
            json={
                "current": {"interval": 900, "precipitation": 0.6, "rain": 0.6},
                "minutely_15": {
                    "precipitation": [0.7, 0.4, 0.1, 0.0],
                    "precipitation_probability": [80, 65, 30, 10],
                },
            },
        )

    monkeypatch.setattr(httpx.Client, "get", fake_get)
    first = get_weather_for_stores(stores, allow_network=True)
    calls_after_first = call_counter["count"]
    assert calls_after_first >= 1
    for payload in first.values():
        assert payload["source"] == "open-meteo"
        assert payload["is_raining"] is True
        assert payload["rain_mm_hr"] > 0.5
        assert payload["rain_prob_30m"] == pytest.approx(0.80)

    # Second call should be 100% cache hit
    second = get_weather_for_stores(stores, allow_network=True)
    assert call_counter["count"] == calls_after_first
    assert second == first

    # Error fallback test
    clear_weather_cache()

    def failing_get(self: httpx.Client, url: str, params: Dict[str, Any] | None = None) -> httpx.Response:
        call_counter["count"] += 1
        raise httpx.ConnectTimeout("simulated timeout")

    monkeypatch.setattr(httpx.Client, "get", failing_get)
    before_fail = call_counter["count"]
    fb = get_weather_for_stores(stores, allow_network=True)
    # Short-circuits after first failure instead of waiting timeout * N
    assert call_counter["count"] - before_fail == 1
    assert all(v["source"] == "offline" for v in fb.values())
    clear_weather_cache()


def test_global_artifacts_and_onnx_inference() -> None:
    """All 6 trained artifacts exist, total ONNX < 1 MB, beats baselines, and infers in < 5ms."""
    for path in ARTIFACTS:
        assert path.is_file(), f"Missing artifact: {path}"

    total_onnx_bytes = (MODEL_DIR / "demand_p50.onnx").stat().st_size + (
        MODEL_DIR / "demand_p90.onnx"
    ).stat().st_size
    assert total_onnx_bytes < 1024 * 1024, f"ONNX total {total_onnx_bytes} bytes >= 1 MB"

    model = OnnxDemandModel()
    assert model.is_loaded is True
    assert model.calibrator_loaded is True

    metrics_summary = model.get_metrics_summary()
    m = metrics_summary["metrics"]
    assert set(m.keys()) == {"lightgbm_tweedie", "naive_seasonal", "ewma", "fixed_hawkes"}
    lgbm_m = m["lightgbm_tweedie"]
    for base_name in ("naive_seasonal", "ewma", "fixed_hawkes"):
        assert lgbm_m["mae"] < m[base_name]["mae"], f"Expected LightGBM MAE < {base_name}"
        assert lgbm_m["wape_pct"] < m[base_name]["wape_pct"], f"Expected LightGBM WAPE < {base_name}"
        assert lgbm_m["tweedie_deviance"] < m[base_name]["tweedie_deviance"], (
            f"Expected LightGBM Tweedie deviance < {base_name}"
        )
    assert 84.0 <= lgbm_m["p90_coverage_pct"] <= 96.5

    top_feats = model.get_top_features(5)
    assert len(top_feats) == 5
    assert all({"name", "label", "importance_pct"}.issubset(f.keys()) for f in top_feats)

    hawkes = model.get_hawkes_params()
    assert "by_store" in hawkes and len(hawkes["by_store"]) == 5
    for params in hawkes["by_store"].values():
        assert 0.0 < params["alpha"] < params["beta"]

    # Record prediction check: calm vs rain burst
    calm_rec = {
        "orders_last_5m": 0.5,
        "orders_last_15m": 1.0,
        "orders_last_30m": 2.0,
        "orders_last_60m": 4.0,
        "same_hour_yesterday": 2.0,
        "h3_k1_neighbor_orders_15m": 2.0,
        "dist_to_nearest_store_km": 0.4,
        "store_relative_rank": 0.5,
        "hub_norm_ratio_15m": 0.05,
        "hour_of_day": 15.0,
        "is_weekend": 0.0,
        "is_payday_window": 0.0,
        "active_stockout_flag": 0.0,
        "picker_utilization": 0.35,
        "is_raining": 0.0,
        "rain_forecast_next_30m": 0.02,
        "hawkes_lambda_now": 0.08,
    }
    surge_rec = {
        **calm_rec,
        "orders_last_5m": 4.0,
        "orders_last_15m": 9.0,
        "orders_last_30m": 17.0,
        "orders_last_60m": 28.0,
        "same_hour_yesterday": 8.0,
        "h3_k1_neighbor_orders_15m": 26.0,
        "hub_norm_ratio_15m": 0.14,
        "hour_of_day": 19.5,
        "is_weekend": 1.0,
        "is_payday_window": 1.0,
        "picker_utilization": 0.90,
        "is_raining": 1.0,
        "rain_forecast_next_30m": 0.92,
        "hawkes_lambda_now": 0.85,
    }
    preds = model.predict_records([calm_rec, surge_rec])
    assert len(preds) == 2
    assert 0.0 <= preds[0]["p50"] <= preds[0]["p90"]
    assert 0.0 <= preds[1]["p50"] <= preds[1]["p90"]
    assert preds[1]["p50"] > preds[0]["p50"]

    # Latency benchmark (< 5ms single row)
    sample_X = np.expand_dims(build_feature_row(surge_rec), axis=0)
    for _ in range(15):
        model.predict_batch(sample_X)
    t0 = time.perf_counter()
    for _ in range(50):
        model.predict_batch(sample_X)
    mean_ms = ((time.perf_counter() - t0) * 1000.0) / 50.0
    assert mean_ms < 5.0, f"Single-row mean inference latency {mean_ms:.3f} ms >= 5.0 ms"


def test_onnx_missing_artifacts_fallback(tmp_path: Path) -> None:
    """OnnxDemandModel degrades gracefully when model artifacts are absent."""
    missing = OnnxDemandModel(
        p50_path=tmp_path / "missing_p50.onnx",
        p90_path=tmp_path / "missing_p90.onnx",
        calibrator_path=tmp_path / "missing_cal.json",
        metrics_path=tmp_path / "missing_metrics.json",
        importances_path=tmp_path / "missing_imp.json",
        hawkes_path=tmp_path / "missing_hawkes.json",
    )
    assert missing.is_loaded is False
    out = missing.predict_records([{"orders_last_15m": 4.0, "orders_last_30m": 7.0, "orders_last_60m": 12.0}])
    assert len(out) == 1
    assert out[0]["p50"] > 0.0
    assert out[0]["p90"] >= out[0]["p50"]
    assert missing.get_metrics_summary() == {}
    assert missing.get_top_features(5) == []
    assert missing.get_hawkes_params() == {}


def test_byo_csv_retrain_in_memory_without_overwriting_disk() -> None:
    """BYO-CSV retrain handles sample ~204-row replay in <=4s without touching data/models/."""
    csv_path = Path("data/sample_replays/monsoon_peak_bengaluru.csv")
    csv_bytes = csv_path.read_bytes()

    hashes_before = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in ARTIFACTS
        if p.is_file()
    }

    t0 = time.perf_counter()
    res = train_demand_from_csv_bytes(
        csv_bytes,
        source_name="monsoon_peak_bengaluru.csv",
        tenant_id="tenant-alpha",
    )
    elapsed_s = time.perf_counter() - t0
    assert elapsed_s <= 4.0, f"BYO-CSV retrain took {elapsed_s:.2f}s > 4.0s"

    assert res["status"] == "trained"
    assert res["tenant_id"] == "tenant-alpha"
    assert res["source_name"] == "monsoon_peak_bengaluru.csv"
    assert res["rows_used"] == 204
    assert res["buckets_built"] > 0
    assert res["onnx_size_kb"] > 0.0
    assert res["model_name"] == "lightgbm-tweedie-p90-onnx"
    assert set(res["metrics"].keys()) == {
        "lightgbm_tweedie",
        "naive_seasonal",
        "ewma",
        "fixed_hawkes",
    }
    assert len(res["top_features"]) == 5
    assert "avg_alpha" in res["hawkes_mle_summary"]
    assert len(res["notes"]) >= 1

    # Confirm global artifacts on disk were NOT modified
    for p in ARTIFACTS:
        if p.name in hashes_before:
            assert hashlib.sha256(p.read_bytes()).hexdigest() == hashes_before[p.name]
    assert json.loads((MODEL_DIR / "demand_metrics.json").read_text(encoding="utf-8"))["dataset_rows"] > 1000
