"""API and core integration tests for the LightGBM+ONNX Demand ML Engine."""

from __future__ import annotations

import math
from types import SimpleNamespace
from typing import Any, Dict, List, Mapping, Sequence, Tuple

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.routes import ops as ops_routes
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.core.pulse_engine import PulseCoreEngine
from engine.core.repositioner import H3DemandRepositioner
from engine.core.shift_forecaster import forecast_store_bursts
from engine.demand import weather_client
from engine.shared.contracts import RuntimeMode
from engine.simulator.twin import SimPyWorldTwin


class _FakeLoadedDemandModel:
    """Deterministic stub mimicking OnnxDemandModel.is_loaded=True."""

    is_loaded = True

    def predict_records(
        self, records: Sequence[Mapping[str, Any]]
    ) -> List[Dict[str, float]]:
        """Return deterministic calibrated P50/P90 predictions proportional to 15m lag."""
        out: List[Dict[str, float]] = []
        for idx, rec in enumerate(records):
            lag15 = float(rec.get("orders_last_15m", 0.0) or 0.0)
            p50 = round(max(4.0, lag15 * 1.8 + 6.0 + idx * 0.5), 3)
            p90 = round(p50 * 1.32 + 2.0, 3)
            out.append(
                {
                    "p50": p50,
                    "p90": p90,
                    "spread": round(p90 - p50, 3),
                    "conformal_offset": 1.25,
                }
            )
        return out

    def get_metrics_summary(self) -> Dict[str, Any]:
        """Return stub evaluation metrics matching train_demand_lgbm schema."""
        return {
            "model_name": "lightgbm-tweedie-p90-onnx",
            "metrics": {
                "lightgbm_tweedie": {
                    "mae": 1.12,
                    "wape_pct": 18.4,
                    "tweedie_deviance": 0.91,
                    "p90_coverage_pct": 91.2,
                },
                "naive_seasonal": {"mae": 2.45, "wape_pct": 39.8},
                "ewma": {"mae": 1.78, "wape_pct": 28.6},
                "fixed_hawkes": {"mae": 1.65, "wape_pct": 26.9},
            },
            "single_row_mean_ms": 0.042,
        }

    def get_top_features(self, limit: int = 5) -> List[Dict[str, Any]]:
        """Return deterministic top feature drivers."""
        feats = [
            {"name": "orders_last_15m", "label": "15-min order velocity", "importance_pct": 31.4},
            {"name": "hawkes_lambda_now", "label": "Hawkes λ(t) excitation", "importance_pct": 22.1},
            {"name": "rain_forecast_next_30m", "label": "Rain forecast (30m)", "importance_pct": 15.8},
            {"name": "h3_k1_neighbor_orders_15m", "label": "H3 k-ring neighbor burst", "importance_pct": 12.2},
            {"name": "sin_hour", "label": "Diurnal hour cycle (sin)", "importance_pct": 8.9},
        ]
        return feats[:limit]

    def get_hawkes_params(self) -> Dict[str, Any]:
        """Return deterministic per-store Hawkes MLE parameters."""
        return {
            "default_params": {"mu": 0.08, "alpha": 0.14, "beta": 0.18, "branching_ratio": 0.78},
            "summary": {"avg_mu": 0.11, "avg_alpha": 0.16, "avg_beta": 0.24, "stores_fitted": 5},
            "by_store": {
                str(sid): {
                    "mu": 0.1 + sid * 0.01,
                    "alpha": 0.16,
                    "beta": 0.25,
                    "branching_ratio": 0.64,
                    "events": 120,
                    "fitted": True,
                }
                for sid in range(5)
            },
        }


def _build_session(
    *,
    session_id: str,
    tenant_id: str = "default",
    steps: int = 8,
) -> Tuple[GatewaySessionManager, ManagedSession, SimPyWorldTwin]:
    """Create a GatewaySessionManager holding an in-process SimPyWorldTwin session."""
    policy = PulseCoreEngine()
    twin = SimPyWorldTwin(
        scenario="SC-01",
        seed=2026,
        session_id=session_id,
        runtime_mode=RuntimeMode.SIMULATION,
        policy=policy,
        record_safety_ticks=False,
    )
    for _ in range(steps):
        twin.step_tick(policy)

    manager = GatewaySessionManager()
    stub_controller = SimpleNamespace(
        pulse_twin=twin,
        baseline_twin=None,
        client=None,
        _live_sim_min=twin.sim_min,
        _active_overrides={},
        close=lambda: None,
    )
    managed = ManagedSession(
        session_id=session_id,
        controller=stub_controller,  # type: ignore[arg-type]
        mode=RuntimeMode.SIMULATION,
        scenario_id="SC-01",
        seed=2026,
        tenant_id=tenant_id,
    )
    manager._sessions[session_id] = managed  # noqa: SLF001
    return (manager, managed, twin)


def _mock_weather(stores: Sequence[Any], allow_network: bool = True) -> Dict[int, Dict[str, Any]]:
    """Return deterministic offline-safe mock weather payload per store."""
    _ = allow_network
    out: Dict[int, Dict[str, Any]] = {}
    for idx, st in enumerate(stores):
        sid = int(st.get("store_id", idx) if isinstance(st, Mapping) else getattr(st, "store_id", idx))
        out[sid] = {
            "is_raining": False,
            "rain_mm_hr": 0.4,
            "rain_prob_30m": 0.35,
            "source": "open-meteo",
        }
    return out


def test_train_demand_on_monsoon_preset_and_validation_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST /api/v1/replay/train-demand trains on monsoon_peak_bengaluru and rejects bad inputs."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    app = create_app()
    client = TestClient(app)

    # 1. Train on bundled preset
    resp = client.post(
        "/api/v1/replay/train-demand",
        data={"preset_id": "monsoon_peak_bengaluru"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "trained"
    assert body["preset_id"] == "monsoon_peak_bengaluru"
    assert body["rows_used"] >= 50
    assert body["buckets_built"] >= 5
    assert body["train_ms"] >= 0.0
    assert body["onnx_size_kb"] > 0.0
    assert body["cost_per_order_inr"] == "₹0.006–₹0.033/order (ML + server)"

    # Metrics & baselines
    for key in ("lightgbm_tweedie", "naive_seasonal", "ewma", "fixed_hawkes"):
        assert key in body["metrics"], f"missing metric key {key}"
        assert math.isfinite(body["metrics"][key]["mae"])
        assert math.isfinite(body["metrics"][key]["wape_pct"])
    assert len(body["baselines"]) == 4

    # Top feature drivers
    assert len(body["top_features"]) >= 1
    for feat in body["top_features"]:
        assert isinstance(feat["name"], str) and feat["name"]
        assert isinstance(feat["label"], str)
        assert feat["importance_pct"] >= 0.0

    # Hawkes MLE summary
    assert isinstance(body["hawkes_mle_summary"], dict)
    assert "avg_alpha" in body["hawkes_mle_summary"]
    assert "avg_beta" in body["hawkes_mle_summary"]

    # 2. Missing file and preset_id -> 400
    r_missing = client.post("/api/v1/replay/train-demand")
    assert r_missing.status_code == 400

    # 3. Empty file upload -> 400
    r_empty = client.post(
        "/api/v1/replay/train-demand",
        files={"file": ("empty.csv", b"", "text/csv")},
    )
    assert r_empty.status_code == 400

    # 4. Invalid schema CSV upload -> 400
    r_bad = client.post(
        "/api/v1/replay/train-demand",
        files={"file": ("bad.csv", b"foo,bar\n1,2\n", "text/csv")},
    )
    assert r_bad.status_code == 400

    # 5. Unknown preset_id -> 404
    r_unknown = client.post(
        "/api/v1/replay/train-demand",
        data={"preset_id": "nonexistent_preset_xyz"},
    )
    assert r_unknown.status_code == 404


def test_engine_trace_ml_fields_loaded_and_unloaded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """engine-trace exposes h3_forecast_cells, ml_demand_metrics, and Hawkes ML fields."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    monkeypatch.setattr(weather_client, "get_weather_for_stores", _mock_weather)

    manager, _managed, _twin = _build_session(session_id="sess-ml-trace", steps=8)
    app = create_app(session_manager=manager)
    client = TestClient(app)

    # First verify loaded ONNX stub path
    monkeypatch.setattr(ops_routes, "_get_demand_model", lambda: _FakeLoadedDemandModel())
    resp = client.get("/api/v1/ops/sess-ml-trace/engine-trace")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    # ml_demand_metrics block
    ml_meta = body["ml_demand_metrics"]
    assert ml_meta["loaded"] is True
    assert ml_meta["model_name"] == "lightgbm-tweedie-p90-onnx"
    assert ml_meta["wape_pct"] == pytest.approx(18.4)
    assert ml_meta["p90_coverage_pct"] == pytest.approx(91.2)
    assert ml_meta["mae"] == pytest.approx(1.12)
    assert ml_meta["inference_ms"] == pytest.approx(0.042)
    assert ml_meta["weather_source"] == "open-meteo"
    assert ml_meta["cost_per_order_inr"] == "₹0.006–₹0.033/order (ML + server)"

    # h3_forecast_cells for 3D Now <-> ML +30m slider
    f_cells = body["h3_forecast_cells"]
    assert len(f_cells) >= 5
    for cell in f_cells:
        assert 0.0 <= cell["intensity"] <= 1.0
        assert cell["kind"] == "demand"
        assert cell["p50_30m"] is not None and cell["p50_30m"] >= 0.0
        assert cell["p90_30m"] is not None and cell["p90_30m"] >= cell["p50_30m"]

    # hawkes_stores enriched fields + future curve ml_p50/ml_p90
    assert len(body["hawkes_stores"]) == 5
    for hs in body["hawkes_stores"]:
        assert hs["ml_model_loaded"] is True
        assert hs["ml_p50_orders_30m"] is not None and hs["ml_p50_orders_30m"] >= 0.0
        assert hs["ml_p90_orders_30m"] is not None and hs["ml_p90_orders_30m"] >= hs["ml_p50_orders_30m"]
        assert hs["surge_probability"] is not None and 0.0 <= hs["surge_probability"] <= 1.0
        assert hs["weather_rain_prob_30m"] == pytest.approx(0.35)
        assert hs["hawkes_mle_alpha"] == pytest.approx(0.16)
        assert hs["hawkes_mle_beta"] == pytest.approx(0.25)
        assert len(hs["top_features"]) == 5
        for pt in hs["intensity_curve"]:
            if pt["t_min"] >= 0.0:
                assert pt["ml_p50"] is not None and pt["ml_p50"] >= 0.0
                assert pt["ml_p90"] is not None and pt["ml_p90"] >= pt["ml_p50"]
            else:
                assert pt["ml_p50"] is None
                assert pt["ml_p90"] is None

    # Unloaded fallback path stays healthy and populates heuristic h3_forecast_cells
    monkeypatch.setattr(ops_routes, "_get_demand_model", lambda: None)
    r_fb = client.get("/api/v1/ops/sess-ml-trace/engine-trace")
    assert r_fb.status_code == 200, r_fb.text
    fb_body = r_fb.json()
    assert fb_body["ml_demand_metrics"]["loaded"] is False
    assert len(fb_body["h3_forecast_cells"]) >= 5
    assert fb_body["hawkes_stores"][0]["ml_model_loaded"] is False


def test_shift_forecast_backward_compatibility_and_ml_enrichment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """shift-forecast keeps backward compatibility with or without a loaded demand model."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    monkeypatch.setattr(weather_client, "get_weather_for_stores", _mock_weather)
    monkeypatch.setattr(ops_routes, "_get_demand_model", lambda: _FakeLoadedDemandModel())

    app = create_app()
    client = TestClient(app)

    # Demo alias never auto-creates sessions and returns ML-enriched advisories
    r_demo = client.get("/api/v1/ops/demo/shift-forecast")
    assert r_demo.status_code == 200, r_demo.text
    body = r_demo.json()
    assert body["provenance"] == "synthetic_reference"
    assert len(body["advisories"]) == 5
    assert body["ml_demand_metrics"]["loaded"] is True
    assert app.state.session_manager.active_session_count() == 0

    for adv in body["advisories"]:
        # Existing required fields preserved
        for key in (
            "store_id",
            "store_code",
            "store_name",
            "horizon_min",
            "expected_orders_30m",
            "peak_arrival_rate_per_min",
            "current_pickers",
            "required_pickers",
            "recommended_flex_pickers",
            "lead_time_min",
            "urgency",
            "advisory",
        ):
            assert key in adv
        # New ML fields populated
        assert adv["ml_model_loaded"] is True
        assert adv["ml_p50_orders_30m"] is not None
        assert adv["ml_p90_orders_30m"] >= adv["ml_p50_orders_30m"]
        assert 0.0 <= adv["surge_probability"] <= 1.0
        assert adv["weather_rain_prob_30m"] == pytest.approx(0.35)
        assert adv["hawkes_mle_alpha"] == pytest.approx(0.16)
        assert adv["hawkes_mle_beta"] == pytest.approx(0.25)

    # Direct core call without new kwargs stays 100% backward compatible
    stores = [{"store_id": 0, "code": "DS-1", "name": "Koramangala", "active_pickers": 6}]
    plain = forecast_store_bursts(stores, {0: [1.0, 2.0, 3.0, 4.0]}, sim_min=5.0)
    assert len(plain) == 1
    assert plain[0].ml_model_loaded is False
    assert plain[0].ml_p50_orders_30m is None

    # Direct repositioner fallback matches baseline when demand model not loaded
    repo = H3DemandRepositioner(demand_model=None)
    repo._demand_model_load_attempted = True  # noqa: SLF001
    from engine.shared.contracts import OrderEvent

    orders = [
        OrderEvent(order_id=1, placed_min=9.0, x_km=-0.5, z_km=-0.3),
        OrderEvent(order_id=2, placed_min=9.5, x_km=-0.5, z_km=-0.3),
    ]
    repo.record_arrivals(orders, sim_min=10.0)
    base_fc = repo.forecast_2min_demand(10.0)
    assert len(base_fc) == 1
    repo_ml = H3DemandRepositioner(demand_model=_FakeLoadedDemandModel())
    repo_ml.record_arrivals(orders, sim_min=10.0)
    ml_fc = repo_ml.forecast_2min_demand(10.0)
    assert list(ml_fc.keys()) == list(base_fc.keys())
    assert next(iter(ml_fc.values())) != next(iter(base_fc.values()))
