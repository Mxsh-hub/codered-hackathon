"""Focused tests for CFO unit economics, BYO-CSV/Parquet replay, and investor-pitch APIs."""

from __future__ import annotations

import io
import time

import httpx
import pandas as pd
import pytest

from api.main import create_app
from engine.evaluation.replay_auditor import (
    ReplayValidationError,
    list_replay_presets,
    load_preset_bytes,
    parse_replay_orders,
    run_counterfactual_replay_sync,
)
from engine.evaluation.unit_economics import (
    CfoAssumptions,
    compute_cfo_pnl,
    compute_cfo_pnl_from_breakdowns,
    compute_unit_economics,
    cost_per_order_inr,
)


def _wait_for_replay_completion(
    client: httpx.Client,
    job_id: str,
    timeout_sec: float = 40.0,
) -> dict:
    """Poll GET /api/v1/replay/jobs/{job_id} until completed or failed."""
    deadline = time.perf_counter() + timeout_sec
    while time.perf_counter() < deadline:
        resp = client.get(f"/api/v1/replay/jobs/{job_id}")
        assert resp.status_code == 200
        payload = resp.json()
        if payload["status"] in ("completed", "failed"):
            return payload
        time.sleep(0.15)
    raise AssertionError(f"Replay job {job_id} did not finish within {timeout_sec}s")


# ---------------------------------------------------------------------------
# 1. Unit Economics (Backward Compatibility + Editable CFO P&L)
# ---------------------------------------------------------------------------
def test_unit_economics_backward_compatibility() -> None:
    """Existing compute_unit_economics and cost_per_order_inr preserve Section 4.4 math."""
    breakdown = compute_unit_economics(
        eff_rider_hrs=10.0,
        total_km=100.0,
        batch_extra_stops=5,
        completed_orders=50,
        accepted_nudges=4,
        cancelled_orders=2,
    )
    expected_total = (
        10.0 * 100.0 + 100.0 * 4.5 + 5 * 12.0 + 50 * 9.5 + 4 * 10.0 + 2 * 45.0
    )
    assert breakdown.total_op_cost_inr == pytest.approx(expected_total)
    assert breakdown.cost_per_order_inr == pytest.approx(expected_total / 50.0)
    assert cost_per_order_inr(10.0, 100.0, 5, 50, 4, 2) == pytest.approx(
        expected_total / 50.0
    )


def test_cfo_pnl_haircut_and_provenance() -> None:
    """Editable CFO P&L scales cleanly with capture %, fleet size, and provenance."""
    cfg_zero = CfoAssumptions(realized_capture_pct=0.0, stores_count=5)
    report_zero = compute_cfo_pnl(
        cfg_zero,
        baseline_cost_per_order_inr=55.0,
        rapid_flow_cost_per_order_inr=50.0,
        baseline_km_per_order=2.4,
        rapid_flow_km_per_order=2.0,
        baseline_sla_pct=60.0,
        rapid_flow_sla_pct=80.0,
        baseline_cancel_rate_pct=2.0,
        rapid_flow_cancel_rate_pct=0.5,
        baseline_rider_hrs_per_order=0.25,
        rapid_flow_rider_hrs_per_order=0.20,
        provenance="live",
    )
    assert report_zero.provenance == "live"
    assert report_zero.monthly_lift_per_store_inr == 0.0
    assert report_zero.dead_km_saved_network_month == 0.0
    assert report_zero.co2_kg_saved_network_year == 0.0

    cfg_full = CfoAssumptions(
        realized_capture_pct=100.0,
        aov_inr=400.0,
        sla_penalty_inr=20.0,
        rider_hourly_cost_inr=120.0,
        fuel_cost_per_km_inr=5.5,
        co2_kg_per_km=0.08,
        orders_per_store_per_day=1000,
        stores_count=4,
    )
    report_full = compute_cfo_pnl(
        cfg_full,
        baseline_cost_per_order_inr=55.0,
        rapid_flow_cost_per_order_inr=50.0,
        baseline_km_per_order=2.4,
        rapid_flow_km_per_order=2.0,
        baseline_sla_pct=60.0,
        rapid_flow_sla_pct=80.0,
        baseline_cancel_rate_pct=2.0,
        rapid_flow_cancel_rate_pct=0.5,
        baseline_rider_hrs_per_order=0.25,
        rapid_flow_rider_hrs_per_order=0.20,
        provenance="synthetic_benchmark",
    )
    assert report_full.provenance == "synthetic_benchmark"
    assert report_full.raw_op_cost_savings_per_order_inr == pytest.approx(
        5.0 + 0.4 * (5.5 - 4.5) + 0.05 * (120.0 - 100.0)
    )
    assert report_full.monthly_lift_network_inr == pytest.approx(
        report_full.monthly_lift_per_store_inr * 4, abs=0.05
    )
    assert report_full.annual_lift_network_inr == pytest.approx(
        report_full.monthly_lift_network_inr * 12, abs=0.2
    )
    assert report_full.dead_km_saved_per_store_month == pytest.approx(0.4 * 30_000)
    assert report_full.co2_kg_saved_per_store_month == pytest.approx(
        0.4 * 30_000 * 0.08
    )


def test_cfo_pnl_from_breakdowns() -> None:
    """compute_cfo_pnl_from_breakdowns computes exact delta with uploaded_replay tag."""
    base = compute_unit_economics(20.0, 220.0, 0, 100, 0, 3)
    rf = compute_unit_economics(18.0, 195.0, 25, 103, 10, 0)
    report = compute_cfo_pnl_from_breakdowns(
        base,
        rf,
        baseline_sla_pct=55.0,
        rapid_flow_sla_pct=78.0,
        baseline_total_placed=103,
        rapid_flow_total_placed=103,
    )
    assert report.provenance == "uploaded_replay"
    assert report.dead_km_saved_per_order > 0.0
    assert report.monthly_lift_per_store_inr > 0.0


# ---------------------------------------------------------------------------
# 2. Replay Auditor & Sample CSV Presets
# ---------------------------------------------------------------------------
def test_replay_presets_exist_and_validate() -> None:
    """Both bundled 24h CSV presets load with realistic row counts and valid schema."""
    presets = list_replay_presets()
    ids = {p.preset_id for p in presets}
    assert {"monsoon_peak_bengaluru", "normal_weekday_bengaluru"} <= ids
    for preset in presets:
        assert preset.row_count >= 150
        raw, fname = load_preset_bytes(preset.preset_id)
        df = pd.read_csv(io.BytesIO(raw))
        orders, _, _, _ = parse_replay_orders(df)
        assert len(orders) == preset.row_count
        assert fname.endswith(".csv")


def test_parse_replay_orders_validation_errors_and_local_coords() -> None:
    """parse_replay_orders rejects malformed schemas clearly and supports x_km/z_km + timestamp."""
    with pytest.raises(ReplayValidationError, match="zero rows"):
        parse_replay_orders(pd.DataFrame())
    with pytest.raises(ReplayValidationError, match="coordinate columns"):
        parse_replay_orders(pd.DataFrame([{"placed_min": 1.0}]))
    with pytest.raises(ReplayValidationError, match="time column"):
        parse_replay_orders(pd.DataFrame([{"lat": 12.93, "lon": 77.62}]))
    with pytest.raises(ReplayValidationError, match="invalid lat/lon"):
        parse_replay_orders(
            pd.DataFrame([{"placed_min": 1.0, "lat": 999.0, "lon": 77.62}])
        )

    valid_local = pd.DataFrame(
        [
            {
                "order_id": "ORD-A",
                "timestamp": "2026-07-10T10:00:00Z",
                "x_km": 0.2,
                "z_km": -0.3,
                "is_rain": True,
            },
            {
                "order_id": "ORD-B",
                "timestamp": "2026-07-10T10:04:00Z",
                "x_km": -0.5,
                "z_km": 0.4,
                "is_rain": True,
            },
        ]
    )
    orders, obstacles, rain_windows, warnings = parse_replay_orders(valid_local)
    assert len(orders) == 2
    assert len(rain_windows) == 1
    assert any(o.obstacle_type.value == "WEATHER_STORM" for o in obstacles)
    assert any("Derived placed_min" in w for w in warnings)


def test_monsoon_preset_runs_all_orders_including_rain_window() -> None:
    """Full 24h monsoon preset completes evening rain orders with identical-clock SLAs."""
    raw, _ = load_preset_bytes("monsoon_peak_bengaluru")
    df = pd.read_csv(io.BytesIO(raw))
    orders, obstacles, rain_windows, _ = parse_replay_orders(df)
    out = run_counterfactual_replay_sync(orders, obstacles, rain_windows)
    assert out["orders_loaded"] == 204
    assert out["rapid_flow_kpis"]["completed_orders"] == 204
    assert out["baseline_kpis"]["completed_orders"] >= 195
    sla = out["sla_comparison"]
    assert sla.rain_order_count > 0
    assert sla.rapid_flow_strict_10min_pct > sla.baseline_strict_10min_pct
    assert sla.rapid_flow_rain_14min_pct > sla.baseline_rain_14min_pct
    assert out["unit_economics"].provenance == "uploaded_replay"


# ---------------------------------------------------------------------------
# 3. FastAPI Replay, Unit Economics, Benchmarks & Telemetry Routes
# ---------------------------------------------------------------------------
def test_replay_and_unit_economics_rest_endpoints() -> None:
    """End-to-end TestClient coverage for /api/v1/replay/* plus OpenAPI checks."""
    from fastapi.testclient import TestClient

    app = create_app()
    client = TestClient(app)

    # OpenAPI route presence verification (replay + existing benchmark & telemetry)
    paths = set(app.openapi()["paths"].keys())
    for required in (
        "/api/v1/replay/unit-economics",
        "/api/v1/replay/presets",
        "/api/v1/replay/presets/{preset_id}/run",
        "/api/v1/replay/upload",
        "/api/v1/replay/jobs",
        "/api/v1/replay/jobs/{job_id}",
        "/api/v1/benchmarks/run",
        "/api/v1/benchmarks/{job_id}/scorecard",
        "/api/v1/live/riders/{rider_id}/telemetry",
    ):
        assert required in paths

    # Nested assumptions payload
    nested_resp = client.post(
        "/api/v1/replay/unit-economics",
        json={
            "assumptions": {
                "realized_capture_pct": 60.0,
                "aov_inr": 400.0,
                "sla_penalty_inr": 25.0,
                "orders_per_store_per_day": 800,
                "stores_count": 3,
            },
            "baseline_cost_per_order_inr": 56.0,
            "rapid_flow_cost_per_order_inr": 53.0,
            "baseline_km_per_order": 2.3,
            "rapid_flow_km_per_order": 2.0,
            "baseline_sla_pct": 55.0,
            "rapid_flow_sla_pct": 75.0,
            "baseline_cancel_rate_pct": 1.5,
            "rapid_flow_cancel_rate_pct": 0.2,
            "provenance": "synthetic_benchmark",
        },
    )
    assert nested_resp.status_code == 200
    nested_body = nested_resp.json()
    assert nested_body["provenance"] == "synthetic_benchmark"
    assert nested_body["monthly_lift_per_store_inr"] > 0
    assert nested_body["annual_lift_network_inr"] == pytest.approx(
        nested_body["monthly_lift_per_store_inr"] * 3 * 12, abs=1.0
    )

    # Flat assumption payload works identically
    flat_resp = client.post(
        "/api/v1/replay/unit-economics",
        json={
            "realized_capture_pct": 60.0,
            "aov_inr": 400.0,
            "sla_penalty_inr": 25.0,
            "orders_per_store_per_day": 800,
            "stores_count": 3,
            "baseline_cost_per_order_inr": 56.0,
            "rapid_flow_cost_per_order_inr": 53.0,
            "baseline_km_per_order": 2.3,
            "rapid_flow_km_per_order": 2.0,
            "baseline_sla_pct": 55.0,
            "rapid_flow_sla_pct": 75.0,
            "baseline_cancel_rate_pct": 1.5,
            "rapid_flow_cancel_rate_pct": 0.2,
            "provenance": "synthetic_benchmark",
        },
    )
    assert flat_resp.status_code == 200
    assert flat_resp.json()["monthly_lift_per_store_inr"] == pytest.approx(
        nested_body["monthly_lift_per_store_inr"]
    )

    # Presets list & 404 check
    presets_resp = client.get("/api/v1/replay/presets")
    assert presets_resp.status_code == 200
    preset_ids = {p["preset_id"] for p in presets_resp.json()}
    assert {"monsoon_peak_bengaluru", "normal_weekday_bengaluru"} <= preset_ids
    assert client.post("/api/v1/replay/presets/nonexistent/run").status_code == 404
    assert client.get("/api/v1/replay/jobs/missing-job").status_code == 404

    # Launch and poll preset replay job
    run_resp = client.post("/api/v1/replay/presets/monsoon_peak_bengaluru/run")
    assert run_resp.status_code == 200
    job_id = run_resp.json()["job_id"]
    assert run_resp.json()["preset_id"] == "monsoon_peak_bengaluru"
    final_job = _wait_for_replay_completion(client, job_id)
    assert final_job["status"] == "completed"
    assert final_job["progress_pct"] == 100.0
    assert final_job["errors"] == []
    assert final_job["orders_count"] == 204
    assert final_job["sla_comparison"]["rain_order_count"] > 0
    assert final_job["unit_economics"]["provenance"] == "uploaded_replay"

    # Job appears in list
    jobs_resp = client.get("/api/v1/replay/jobs")
    assert jobs_resp.status_code == 200
    assert any(j["job_id"] == job_id for j in jobs_resp.json())

    # Upload invalid file -> 400
    bad_upload = client.post(
        "/api/v1/replay/upload",
        files={"file": ("bad.csv", b"foo,bar\n1,2\n", "text/csv")},
    )
    assert bad_upload.status_code == 400
    bad_ext = client.post(
        "/api/v1/replay/upload",
        files={"file": ("notes.json", b"{}", "application/json")},
    )
    assert bad_ext.status_code == 400

    # Upload valid Parquet replay
    parquet_df = pd.DataFrame(
        [
            {
                "order_id": f"PQ-{i}",
                "placed_min": float(i * 2.0),
                "lat": 12.928 + (i % 5) * 0.002,
                "lon": 77.627 + (i % 4) * 0.002,
                "item_count": 3,
                "basket_value_inr": 360.0,
                "is_rain": i in (3, 4, 5),
            }
            for i in range(10)
        ]
    )
    buf = io.BytesIO()
    parquet_df.to_parquet(buf, index=False)
    pq_resp = client.post(
        "/api/v1/replay/upload",
        files={
            "file": ("tiny_replay.parquet", buf.getvalue(), "application/octet-stream")
        },
        data={"preset_seed": "42"},
    )
    assert pq_resp.status_code == 200
    pq_done = _wait_for_replay_completion(client, pq_resp.json()["job_id"])
    assert pq_done["status"] == "completed"
    assert pq_done["orders_loaded"] == 10
    # pad_min=3.0 extends the rain window around flagged orders (i=3,4,5 -> t=[3.0, 13.0]), covering i=2..6
    assert pq_done["sla_comparison"]["rain_order_count"] == 5
