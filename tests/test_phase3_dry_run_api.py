"""Phase 3 tests for stateless, read-only /api/v1/dry-run/* optimization endpoints."""

from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from api.main import create_app
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.contracts import RuntimeMode
from engine.simulator.twin import SimPyWorldTwin


def _snapshot_session_state(app, session_id: str) -> dict:
    """Capture immutable fingerprint of an active session for non-mutation checks."""
    session = app.state.session_manager._get_session(session_id)  # noqa: SLF001
    twin = session.controller.pulse_twin
    assert twin is not None
    snap = twin.export_public_snapshot()
    return {
        "sim_min": twin.sim_min,
        "stores": [(s.store_id, s.queue_count, s.packed_wait_count, s.stockout_active) for s in snap.stores],
        "riders": [(r.rider_id, r.status.value, r.x_km, r.z_km, r.has_picked_up, tuple(r.assigned_order_ids)) for r in snap.riders],
        "orders": [(o.order_id, o.status.value, o.assigned_store_id) for o in snap.active_orders],
        "stocks": {sid: dict(m) for sid, m in twin.store_stocks.items()},
    }


def test_dry_run_endpoints_stateless_no_auto_create() -> None:
    """All 5 dry-run routes return typed results and NEVER auto-create a session."""
    app = create_app()
    client = TestClient(app)
    manager = app.state.session_manager
    assert manager.active_session_count() == 0

    # 1. route-order
    r_route = client.post(
        "/api/v1/dry-run/route-order",
        json={"lat": 12.9285, "lon": 77.6285, "sku_ids": ["sku-milk", "sku-bread"]},
    )
    assert r_route.status_code == 200, r_route.text
    route_body = r_route.json()
    assert route_body["stateless"] is True
    assert route_body["source"] == "canonical_default"
    assert isinstance(route_body["store_id"], int)

    # 2. plan-rescue (mid-trip and pre-pickup)
    r_rescue_mid = client.post(
        "/api/v1/dry-run/plan-rescue",
        json={"has_picked_up": True, "sim_min": 12.0},
    )
    assert r_rescue_mid.status_code == 200, r_rescue_mid.text
    rescue_mid = r_rescue_mid.json()
    assert rescue_mid["stateless"] is True
    assert len(rescue_mid["rescue_commands"]) == 1
    assert rescue_mid["rescue_commands"][0]["recovery_action"] in (
        "RESCUE_RIDER_DISPATCHED",
        "EXPRESS_REPICK",
        "REQUEUED",
    )

    r_rescue_pre = client.post(
        "/api/v1/dry-run/plan-rescue",
        json={"has_picked_up": False, "sim_min": 12.0},
    )
    assert r_rescue_pre.status_code == 200, r_rescue_pre.text
    assert r_rescue_pre.json()["rescue_commands"][0]["recovery_action"] == "REQUEUED"

    # 3. forecast-h3-rebalance
    r_rebal = client.post(
        "/api/v1/dry-run/forecast-h3-rebalance",
        json={
            "sim_min": 15.0,
            "force": True,
            "recent_orders": [
                {"order_id": 1, "placed_min": 13.0, "x_km": 0.1, "z_km": 0.1},
                {"order_id": 2, "placed_min": 14.0, "x_km": 0.12, "z_km": 0.08},
            ],
        },
    )
    assert r_rebal.status_code == 200, r_rebal.text
    rebal_body = r_rebal.json()
    assert rebal_body["stateless"] is True
    assert len(rebal_body["h3_demand_forecast"]) >= 1
    assert isinstance(rebal_body["reposition_commands"], list)

    # 4. prioritize-pick-queue
    r_pick = client.post(
        "/api/v1/dry-run/prioritize-pick-queue",
        json={
            "store_id": 0,
            "sim_min": 10.0,
            "orders": [
                {"order_id": 11, "placed_min": 8.0, "promised_sla_min": 15.0, "base_pick_min": 1.2},
                {"order_id": 12, "placed_min": 2.0, "promised_sla_min": 10.0, "base_pick_min": 2.0},
            ],
        },
    )
    assert r_pick.status_code == 200, r_pick.text
    pick_body = r_pick.json()
    assert pick_body["stateless"] is True
    assert pick_body["prioritized_order_ids"][0] == 12

    # 5. audit-safety-compliance (compliant default + explicit violations)
    r_audit_ok = client.post("/api/v1/dry-run/audit-safety-compliance", json={})
    assert r_audit_ok.status_code == 200, r_audit_ok.text
    assert r_audit_ok.json()["passed"] is True
    assert r_audit_ok.json()["violations"] == []

    r_audit_bad = client.post(
        "/api/v1/dry-run/audit-safety-compliance",
        json={
            "kpis": {
                "max_speed_dry_kmh": 34.0,
                "max_speed_rain_kmh": 22.0,
                "max_consec_work_min": 140.0,
                "break_durations_min": [10.0],
                "max_batch_dry": 4,
                "max_batch_rain": 3,
                "p99_dispatch_latency_ms": 2500.0,
                "eta_mae_min": 3.1,
            },
            "enforce_eta_mae": True,
        },
    )
    assert r_audit_bad.status_code == 200, r_audit_bad.text
    bad_body = r_audit_bad.json()
    assert bad_body["passed"] is False
    assert bad_body["checks"]["speed_dry"] is False
    assert bad_body["checks"]["speed_rain"] is False
    assert bad_body["checks"]["consec_work"] is False
    assert bad_body["checks"]["mandatory_breaks"] is False
    assert bad_body["checks"]["batch_dry"] is False
    assert bad_body["checks"]["batch_rain"] is False
    assert bad_body["checks"]["dispatch_latency"] is False
    assert bad_body["checks"]["eta_mae"] is False
    assert len(bad_body["violations"]) == 8

    # Missing session_id returns 404 without creating anything
    assert (
        client.post(
            "/api/v1/dry-run/route-order",
            json={"session_id": "missing-session", "lat": 12.928, "lon": 77.628},
        ).status_code
        == 404
    )
    assert manager.active_session_count() == 0


def test_dry_run_endpoints_do_not_mutate_live_session() -> None:
    """Calling all 5 dry-run routes against an existing session leaves its state identical."""
    session_id = "dry-run-live-sess-1"
    policy = PulseCoreEngine()
    twin = SimPyWorldTwin(
        scenario="SC-01",
        seed=42,
        session_id=session_id,
        runtime_mode=RuntimeMode.SIMULATION,
        policy=policy,
        record_safety_ticks=False,
    )
    for _ in range(2):
        twin.step_tick(policy)

    manager = GatewaySessionManager()
    stub_controller = SimpleNamespace(
        pulse_twin=twin,
        baseline_twin=None,
        _live_sim_min=twin.sim_min,
        _active_overrides={},
        close=lambda: None,
    )
    manager._sessions[session_id] = ManagedSession(  # noqa: SLF001
        session_id=session_id,
        controller=stub_controller,  # type: ignore[arg-type]
        mode=RuntimeMode.SIMULATION,
        scenario_id="SC-01",
        seed=42,
        tenant_id="default",
    )

    app = create_app(session_manager=manager)
    client = TestClient(app)

    before = _snapshot_session_state(app, session_id)

    assert (
        client.post(
            "/api/v1/dry-run/route-order",
            json={"session_id": session_id, "lat": 12.928, "lon": 77.628, "is_raining": True},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/v1/dry-run/plan-rescue",
            json={"session_id": session_id, "has_picked_up": True},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/v1/dry-run/forecast-h3-rebalance",
            json={"session_id": session_id, "force": True},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/v1/dry-run/prioritize-pick-queue",
            json={"session_id": session_id, "store_id": 0},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/v1/dry-run/audit-safety-compliance",
            json={"session_id": session_id, "enforce_eta_mae": False},
        ).status_code
        == 200
    )

    after = _snapshot_session_state(app, session_id)
    assert after == before
