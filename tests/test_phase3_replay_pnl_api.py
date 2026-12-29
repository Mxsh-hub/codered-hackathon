"""Phase 3 tests for hardened unit economics, replay auditor, economics, and replay APIs."""

from __future__ import annotations

import io
import json
import threading
import time
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from engine.evaluation.replay_auditor import (
    MAX_CONCURRENT_REPLAYS_PER_TENANT,
    ReplayJobStore,
    ReplayQuotaExceededError,
    build_compact_replay_summary,
    parse_replay_orders,
    replay_job_store,
    run_counterfactual_replay_sync,
)
from engine.evaluation.unit_economics import (
    CfoAssumptions,
    compute_cfo_pnl,
    compute_unit_economics,
)
from engine.shared.ports import TenantSafetyAndCostConfig


def _wait_for_job(
    client: TestClient,
    job_id: str,
    *,
    headers: dict[str, str] | None = None,
    timeout_sec: float = 40.0,
) -> dict:
    """Poll GET /api/v1/replay/jobs/{job_id} until terminal status."""
    deadline = time.perf_counter() + timeout_sec
    while time.perf_counter() < deadline:
        resp = client.get(f"/api/v1/replay/jobs/{job_id}", headers=headers or {})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        if body["status"] in ("completed", "failed"):
            return body
        time.sleep(0.1)
    raise AssertionError(f"Replay job {job_id} timed out after {timeout_sec}s")


def _sample_csv_bytes(rows: int = 8, *, stockout_ratio: float = 0.0, use_aliases: bool = False) -> bytes:
    """Build deterministic CSV replay upload bytes with optional schema aliases."""
    records = []
    stockout_count = int(round(rows * stockout_ratio))
    for i in range(rows):
        row = {
            "order_id": f"P3-{i}",
            "placed_min": float(i * 2.0),
            "basket_value_inr": 380.0,
            "is_rain": i in (2, 3),
            "is_stockout": i < stockout_count,
        }
        if use_aliases:
            row["drop_lat"] = 12.928 + (i % 4) * 0.002
            row["drop_lon"] = 77.627 + (i % 3) * 0.002
            row["sku_count"] = 4
            row["actual_delivery_min"] = 9.5 + (i % 3)
            row["actual_status"] = "delivered"
        else:
            row["lat"] = 12.928 + (i % 4) * 0.002
            row["lon"] = 77.627 + (i % 3) * 0.002
            row["item_count"] = 3
        records.append(row)
    return pd.DataFrame(records).to_csv(index=False).encode("utf-8")


def test_unit_economics_cost_config_and_currency_code() -> None:
    """compute_unit_economics accepts cost_config and CfoAssumptions supports currency_code."""
    custom_cfg = TenantSafetyAndCostConfig(
        tenant_id="tenant-usd",
        currency_code="USD",
        rider_shift_base_per_hr=15.0,
        fuel_running_per_km=0.25,
        batch_extra_stop_bonus=2.0,
        picker_labor_per_order=1.5,
        flex_nudge_credit=1.0,
        cancelled_order_loss=10.0,
        co2_kg_per_km=0.075,
        gross_margin_pct=25.0,
    )
    breakdown = compute_unit_economics(
        eff_rider_hrs=4.0,
        total_km=40.0,
        batch_extra_stops=3,
        completed_orders=20,
        accepted_nudges=2,
        cancelled_orders=1,
        cost_config=custom_cfg,
    )
    expected = 4.0 * 15.0 + 40.0 * 0.25 + 3 * 2.0 + 20 * 1.5 + 2 * 1.0 + 1 * 10.0
    assert breakdown.total_op_cost_inr == pytest.approx(expected)
    assert breakdown.cost_per_order_inr == pytest.approx(expected / 20.0)

    assumptions = CfoAssumptions.from_tenant_config(
        custom_cfg,
        realized_capture_pct=70.0,
        stores_count=10,
    )
    assert assumptions.currency_code == "USD"
    assert assumptions.rider_hourly_cost_inr == pytest.approx(15.0)
    assert assumptions.fuel_cost_per_km_inr == pytest.approx(0.25)
    assert assumptions.stores_count == 10

    pnl = compute_cfo_pnl(
        assumptions,
        baseline_cost_per_order_inr=5.0,
        rapid_flow_cost_per_order_inr=4.0,
        baseline_km_per_order=2.2,
        rapid_flow_km_per_order=1.8,
        baseline_sla_pct=60.0,
        rapid_flow_sla_pct=85.0,
        provenance="synthetic_benchmark",
    )
    assert pnl.currency_code == "USD"
    assert pnl.monthly_lift_network_inr == pytest.approx(
        pnl.monthly_lift_per_store_inr * 10, abs=0.1
    )


def test_replay_auditor_aliases_and_phantom_inventory_warning() -> None:
    """parse_replay_orders handles drop_lat/drop_lon, sku_count, actuals, and >25% stockouts."""
    raw = _sample_csv_bytes(rows=10, stockout_ratio=0.4, use_aliases=True)
    df = pd.read_csv(io.BytesIO(raw))
    orders, _, rain_windows, warnings = parse_replay_orders(df)

    assert len(orders) == 10
    assert all(o.item_count == 4 for o in orders)
    assert len(rain_windows) >= 1
    assert any("phantom" in w.lower() or "wms" in w.lower() for w in warnings)


def test_stream_sha256_determinism() -> None:
    """Identical replay streams produce identical stream_sha256 hashes."""
    raw = _sample_csv_bytes(rows=8)
    df = pd.read_csv(io.BytesIO(raw))
    orders, obstacles, rain_windows, _ = parse_replay_orders(df)
    out_a = run_counterfactual_replay_sync(orders, obstacles, rain_windows, seed=101)
    out_b = run_counterfactual_replay_sync(orders, obstacles, rain_windows, seed=101)
    assert out_a["stream_sha256"] == out_b["stream_sha256"]


def test_replay_quota_per_tenant_and_http_429(monkeypatch: pytest.MonkeyPatch) -> None:
    """Exceeding concurrent replays per tenant raises ReplayQuotaExceededError and HTTP 429."""
    store = ReplayJobStore()
    gate = threading.Event()
    started = threading.Event()

    def _blocking_sync(*args, **kwargs):
        """Hold worker thread open until test releases gate."""
        _ = (args, kwargs)
        started.set()
        gate.wait(timeout=5.0)
        raise RuntimeError("released")

    monkeypatch.setattr(
        "engine.evaluation.replay_auditor.run_counterfactual_replay_sync",
        _blocking_sync,
    )
    raw = _sample_csv_bytes(rows=4)
    try:
        for idx in range(MAX_CONCURRENT_REPLAYS_PER_TENANT):
            store.create_and_start(
                content=raw,
                filename=f"job-{idx}.csv",
                tenant_id="tenant-q",
                max_active_per_tenant=MAX_CONCURRENT_REPLAYS_PER_TENANT,
            )
        started.wait(timeout=2.0)
        with pytest.raises(ReplayQuotaExceededError):
            store.create_and_start(
                content=raw,
                filename="job-overflow.csv",
                tenant_id="tenant-q",
                max_active_per_tenant=MAX_CONCURRENT_REPLAYS_PER_TENANT,
            )
        # Different tenant is unaffected by tenant-q's quota.
        other = store.create_and_start(
            content=raw,
            filename="other.csv",
            tenant_id="tenant-other",
            max_active_per_tenant=MAX_CONCURRENT_REPLAYS_PER_TENANT,
        )
        assert other.tenant_id == "tenant-other"
    finally:
        gate.set()

    # Verify HTTP 429 mapping on /api/v1/replay/audit
    app = create_app()
    client = TestClient(app)

    def _raise_quota(*args, **kwargs):
        """Simulate tenant quota exhaustion inside global replay_job_store."""
        _ = (args, kwargs)
        raise ReplayQuotaExceededError("Max concurrent replays reached.")

    monkeypatch.setattr(replay_job_store, "create_and_start", _raise_quota)
    resp = client.post(
        "/api/v1/replay/audit",
        files={"file": ("overflow.csv", raw, "text/csv")},
    )
    assert resp.status_code == 429


def test_phase3_replay_audit_report_download_and_tenant_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """End-to-end tests for /replay/audit, /report (<2KB), /download, and cross-tenant 404."""
    api_keys = json.dumps({"key-tenant-a": "tenant-a", "key-tenant-b": "tenant-b"})
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("TENANT_API_KEYS_JSON", api_keys)

    app = create_app()
    client = TestClient(app)
    headers_a = {"X-API-Key": "key-tenant-a"}
    headers_b = {"X-API-Key": "key-tenant-b"}

    # Canonical /api/v1/replay/audit upload with CFO overrides & aliases
    csv_bytes = _sample_csv_bytes(rows=10, stockout_ratio=0.4, use_aliases=True)
    resp = client.post(
        "/api/v1/replay/audit",
        files={"file": ("audit_aliases.csv", csv_bytes, "text/csv")},
        data={
            "preset_seed": "77",
            "realized_capture_pct": "55",
            "stores_count": "20",
            "orders_per_store_per_day": "1500",
        },
        headers=headers_a,
    )
    assert resp.status_code == 200, resp.text
    created = resp.json()
    job_id = created["job_id"]
    assert created["tenant_id"] == "tenant-a"
    assert created["input_sha256"]
    assert created["pilot_cta"]["target"] == "/ops"
    assert any("phantom" in w.lower() or "wms" in w.lower() for w in created["warnings"])

    done = _wait_for_job(client, job_id, headers=headers_a)
    assert done["status"] == "completed", done
    assert done["stream_sha256"]
    assert done["unit_economics"]["assumptions"]["stores_count"] == 20
    assert done["unit_economics"]["assumptions"]["realized_capture_pct"] == pytest.approx(55.0)
    if done["artifact_uri"]:
        assert Path(done["artifact_uri"]).is_file()

    # Compact report strictly < 2048 UTF-8 bytes
    rec = replay_job_store.get(job_id, tenant_id="tenant-a")
    compact_dict = build_compact_replay_summary(rec)
    assert len(json.dumps(compact_dict, separators=(",", ":")).encode("utf-8")) < 2048

    report_resp = client.get(f"/api/v1/replay/{job_id}/report", headers=headers_a)
    assert report_resp.status_code == 200, report_resp.text
    assert len(report_resp.content) < 2048
    report_body = report_resp.json()
    assert report_body["job_id"] == job_id
    assert report_body["tenant_id"] == "tenant-a"
    assert report_body["input_sha256"] == done["input_sha256"]
    assert report_body["stream_sha256"] == done["stream_sha256"]

    # Downloads (JSON & CSV attachments)
    dl_json = client.get(f"/api/v1/replay/{job_id}/download?format=json", headers=headers_a)
    assert dl_json.status_code == 200
    assert "attachment" in dl_json.headers.get("content-disposition", "").lower()
    assert dl_json.json()["job_id"] == job_id

    dl_csv = client.get(f"/api/v1/replay/{job_id}/download?format=csv", headers=headers_a)
    assert dl_csv.status_code == 200
    assert "attachment" in dl_csv.headers.get("content-disposition", "").lower()
    assert "strict_10min_pct" in dl_csv.text

    # Cross-tenant isolation: tenant-b MUST receive 404 everywhere
    assert client.get(f"/api/v1/replay/jobs/{job_id}", headers=headers_b).status_code == 404
    assert client.get(f"/api/v1/replay/{job_id}/report", headers=headers_b).status_code == 404
    assert client.get(f"/api/v1/replay/{job_id}/download", headers=headers_b).status_code == 404
    jobs_b = client.get("/api/v1/replay/jobs", headers=headers_b)
    assert jobs_b.status_code == 200
    assert all(j["job_id"] != job_id for j in jobs_b.json())

    # Economics cost config GET/PUT with tenant isolation
    get_a_default = client.get("/api/v1/economics/cost-config", headers=headers_a)
    assert get_a_default.status_code == 200
    assert get_a_default.json()["currency_code"] == "INR"
    assert get_a_default.json()["realized_capture_pct"] == pytest.approx(65.0)

    put_a = client.put(
        "/api/v1/economics/cost-config",
        json={
            "currency_code": "USD",
            "realized_capture_pct": 50.0,
            "aov_inr": 420.0,
            "sla_penalty_inr": 20.0,
            "rider_hourly_cost_inr": 115.0,
            "fuel_cost_per_km_inr": 5.0,
            "orders_per_store_per_day": 1400,
            "stores_count": 12,
        },
        headers=headers_a,
    )
    assert put_a.status_code == 200, put_a.text
    assert put_a.json()["currency_code"] == "USD"
    assert put_a.json()["stores_count"] == 12

    get_b = client.get("/api/v1/economics/cost-config", headers=headers_b)
    assert get_b.status_code == 200
    assert get_b.json()["currency_code"] == "INR"
    assert get_b.json()["stores_count"] == 5

    # Economics P&L summary: synthetic baseline, replay job, cross-tenant 404, missing session 404
    pnl_synth = client.get("/api/v1/economics/pnl-summary", headers=headers_b)
    assert pnl_synth.status_code == 200
    assert pnl_synth.json()["provenance"] == "synthetic_benchmark"
    assert pnl_synth.json()["source_kind"] == "synthetic_benchmark"

    pnl_replay = client.get(
        f"/api/v1/economics/pnl-summary?replay_job_id={job_id}&stores_count=50",
        headers=headers_a,
    )
    assert pnl_replay.status_code == 200, pnl_replay.text
    assert pnl_replay.json()["provenance"] == "uploaded_replay"
    assert pnl_replay.json()["source_kind"] == "replay_job"
    assert pnl_replay.json()["pnl_report"]["assumptions"]["stores_count"] == 50

    assert (
        client.get(
            f"/api/v1/economics/pnl-summary?replay_job_id={job_id}",
            headers=headers_b,
        ).status_code
        == 404
    )
    assert (
        client.get(
            "/api/v1/economics/pnl-summary?session_id=does-not-exist",
            headers=headers_a,
        ).status_code
        == 404
    )
    assert app.state.session_manager.active_session_count() == 0
