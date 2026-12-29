"""Tests for the read-only Backend Engine X-Ray Trace API endpoint."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import time
from types import SimpleNamespace
from typing import Any, List, Optional, Tuple

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.core.cold_chain import StorageClass, classify_sku_storage
from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.config import (
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
)
from engine.shared.contracts import (
    ActiveObstacle,
    BatchAssignment,
    DispatchPlan,
    ObstacleType,
    OperationalRegime,
    OrderStatus,
    RuntimeMode,
)
from engine.shared.geo import local_km_to_h3
from engine.simulator.twin import SimPyWorldTwin

EXPECTED_STAGE_IDS = [
    "snapshot",
    "regime_clamp",
    "store_router",
    "jit_fefo",
    "milp_solver",
    "rescue_reposition",
    "dispatch_plan",
]
EXPECTED_GAUGE_IDS = [
    "speed_cap",
    "batch_cap",
    "max_consec_work",
    "frozen_thermal_cap",
]
ALLOWED_EVENT_TYPES = {
    "BATCH_FORMED",
    "ORDER_DEFERRED",
    "FAILOVER_TRIGGERED",
    "SKU_SUBSTITUTED",
    "RESCUE_DISPATCHED",
    "RAIN_CAP_ENGAGED",
    "REPOSITION_CMD",
    "THERMAL_CLAMP",
}


def _b64url(data: bytes) -> str:
    """Encode bytes as unpadded base64url text."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_jwt(tenant_id: str, secret: str) -> str:
    """Sign a short-lived HS256 JWT scoped to tenant_id."""
    header = _b64url(
        json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode()
    )
    payload = _b64url(
        json.dumps(
            {
                "sub": f"xray-user-{tenant_id}",
                "tenant_id": tenant_id,
                "role": "operator",
                "exp": int(time.time()) + 300,
            },
            separators=(",", ":"),
        ).encode()
    )
    sig_input = f"{header}.{payload}".encode("ascii")
    sig = _b64url(hmac.new(secret.encode("utf-8"), sig_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def _build_session(
    *,
    session_id: str,
    tenant_id: str = "default",
    steps: int = 8,
    obstacles: Optional[List[ActiveObstacle]] = None,
    cached_plan: Optional[DispatchPlan] = None,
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
    for obs in obstacles or []:
        twin.inject_obstacle(obs)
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
        last_plan=cached_plan,
        last_solver_latency_ms=(
            float(cached_plan.solver_latency_ms) if cached_plan is not None else 0.0
        ),
    )
    manager._sessions[session_id] = managed  # noqa: SLF001
    return (manager, managed, twin)


def test_engine_trace_unknown_session_404_and_tenant_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Unknown sessions and cross-tenant session IDs must return HTTP 404 with no auto-create."""
    secret = "xray-tenant-jwt-secret"
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)

    manager, _managed, _twin = _build_session(
        session_id="sess-alpha-xray", tenant_id="tenant-alpha", steps=4
    )
    app = create_app(session_manager=manager)
    client = TestClient(app)

    headers_alpha = {"Authorization": f"Bearer {_sign_jwt('tenant-alpha', secret)}"}
    headers_beta = {"Authorization": f"Bearer {_sign_jwt('tenant-beta', secret)}"}

    # Missing, demo, and default aliases must all return 404 (no synthetic auto-create)
    for missing_id in ("does-not-exist", "demo", "default"):
        resp = client.get(f"/api/v1/ops/{missing_id}/engine-trace", headers=headers_alpha)
        assert resp.status_code == 404, f"{missing_id}: {resp.status_code} {resp.text}"

    # Cross-tenant access must return 404
    cross = client.get("/api/v1/ops/sess-alpha-xray/engine-trace", headers=headers_beta)
    assert cross.status_code == 404

    # Owning tenant succeeds
    ok = client.get("/api/v1/ops/sess-alpha-xray/engine-trace", headers=headers_alpha)
    assert ok.status_code == 200, ok.text
    assert ok.json()["tenant_id"] == "tenant-alpha"
    assert manager.active_session_count() == 1


def test_engine_trace_normal_dry_session_contract_and_readonly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Normal dry session returns complete 7-stage trace, 5-store routing, Hawkes curve & gauges."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    manager, managed, twin = _build_session(session_id="sess-dry-xray", steps=10)
    app = create_app(session_manager=manager)
    client = TestClient(app)

    sim_min_before = twin.sim_min
    active_before = len(twin.active_orders)
    plan_before = managed.last_plan

    resp = client.get("/api/v1/ops/sess-dry-xray/engine-trace")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    # Verify read-only contract
    assert twin.sim_min == sim_min_before
    assert len(twin.active_orders) == active_before
    assert managed.last_plan is plan_before

    # Top-level contract
    assert body["session_id"] == "sess-dry-xray"
    assert body["source"] == "backend_engine"
    assert body["city_id"] == "blr-se"
    assert body["is_raining"] is False
    assert body["max_batch_cap"] == MAX_BATCH_DRY
    assert isinstance(body["solver_backend"], str) and body["solver_backend"]
    assert body["solver_latency_ms"] >= 0.0
    assert isinstance(body["deferred_order_ids"], list)
    assert body["active_order_count"] == sum(
        1
        for o in twin.active_orders
        if o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
    )

    # 7 pipeline stages
    assert [s["id"] for s in body["stages"]] == EXPECTED_STAGE_IDS
    for stage in body["stages"]:
        assert stage["status"] in ("ok", "clamped", "alert")
        assert stage["latency_ms"] >= 0.0
        assert stage["items_in"] >= 0
        assert stage["items_out"] >= 0
        assert isinstance(stage["label"], str) and stage["label"]
        assert isinstance(stage["detail"], str)

    # Batch accounting
    assert body["candidate_batch_count"] >= len(body["batches"])
    assert body["singleton_count"] == sum(1 for b in body["batches"] if not b["is_batched"])
    assert body["batched_order_count"] == sum(
        b["batch_size"] for b in body["batches"] if b["is_batched"]
    )

    # Routing decisions score all 5 dark stores per order
    assert 1 <= len(body["routing_decisions"]) <= 10
    for rd in body["routing_decisions"]:
        assert len(rd["candidates"]) == 5
        selected_cands = [c for c in rd["candidates"] if c["selected"]]
        if rd["selected_store_id"] >= 0:
            assert len(selected_cands) == 1
            assert selected_cands[0]["store_id"] == rd["selected_store_id"]
        for cand in rd["candidates"]:
            assert cand["distance_km"] >= 0.0
            assert cand["travel_min"] >= 0.0
            assert cand["queue_wait_min"] >= 0.0
            assert cand["scarcity_penalty_min"] >= 0.0
            assert cand["total_score"] >= 0.0

    # 4 safety gauges and dry invariants
    gauges = {g["id"]: g for g in body["safety_gauges"]}
    assert [g["id"] for g in body["safety_gauges"]] == EXPECTED_GAUGE_IDS
    assert gauges["speed_cap"]["ceiling"] == MAX_SPEED_DRY_KMH
    assert gauges["speed_cap"]["clamped_mode"] == "DRY"
    assert gauges["speed_cap"]["compliant"] is True
    assert gauges["batch_cap"]["ceiling"] == float(MAX_BATCH_DRY)
    assert gauges["batch_cap"]["clamped_mode"] == "DRY"
    assert gauges["batch_cap"]["compliant"] is True
    assert gauges["max_consec_work"]["ceiling"] == MAX_CONTINUOUS_WORK_MIN
    assert gauges["max_consec_work"]["compliant"] is True
    assert gauges["frozen_thermal_cap"]["ceiling"] == 8.0
    assert gauges["frozen_thermal_cap"]["compliant"] is True

    # Hawkes stores with 12-point curve (-30..+30) exposing literal "lambda" key
    assert len(body["hawkes_stores"]) == 5
    for hs in body["hawkes_stores"]:
        curve = hs["intensity_curve"]
        assert len(curve) == 12
        assert curve[0]["t_min"] == pytest.approx(-30.0)
        assert curve[-1]["t_min"] == pytest.approx(30.0)
        for pt in curve:
            assert "lambda" in pt
            assert math.isfinite(pt["lambda"]) and pt["lambda"] >= 0.0

    # H3 cells
    assert len(body["h3_cells"]) >= 1
    for cell in body["h3_cells"]:
        assert 0.0 <= cell["intensity"] <= 1.0
        assert cell["kind"] in ("demand", "waterlog", "gridlock")

    # Events sorted newest-first, capped at 24
    events = body["events"]
    assert len(events) <= 24
    for ev in events:
        assert ev["type"] in ALLOWED_EVENT_TYPES
        assert ev["severity"] in ("info", "warning", "critical", "success")
    sim_times = [ev["sim_min"] for ev in events]
    assert sim_times == sorted(sim_times, reverse=True)


def test_engine_trace_rain_stockout_waterlog_and_gauges(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Rain + stockout + waterlogging + gridlock enforces rain caps, swaps, and H3 overlays."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    waterlog_h3 = local_km_to_h3(-0.65, -0.35)
    gridlock_h3 = local_km_to_h3(0.75, 0.95)
    obstacles = [
        ActiveObstacle(
            obstacle_id="obs-rain-test",
            obstacle_type=ObstacleType.WEATHER_STORM,
            severity=1.2,
            start_min=0.0,
            end_min=120.0,
            params={"intensity_mm_hr": 22.0, "speed_cap_kmh": 15.8},
            active=True,
        ),
        ActiveObstacle(
            obstacle_id="obs-stockout-test",
            obstacle_type=ObstacleType.SKU_STOCKOUT,
            severity=1.0,
            start_min=0.0,
            end_min=120.0,
            params={"store_id": 0, "sku_ids": ["sku-milk"]},
            active=True,
        ),
        ActiveObstacle(
            obstacle_id="obs-waterlog-test",
            obstacle_type=ObstacleType.ROAD_WATERLOGGING,
            severity=1.4,
            start_min=0.0,
            end_min=120.0,
            params={"h3_cells": [waterlog_h3], "speed_cap_kmh": 7.0},
            active=True,
        ),
        ActiveObstacle(
            obstacle_id="obs-gridlock-test",
            obstacle_type=ObstacleType.GATE_GRIDLOCK,
            severity=1.1,
            start_min=0.0,
            end_min=120.0,
            params={"h3_cells": [gridlock_h3], "extra_handover_min": 3.0},
            active=True,
        ),
    ]
    manager, _managed, twin = _build_session(
        session_id="sess-rain-stockout", steps=6, obstacles=obstacles
    )
    # Force stockout on store 0 for sku-milk and inject a customer order near DS-1 requesting sku-milk
    twin.store_stocks[0]["sku-milk"] = 0
    twin.stores[0].stockout_active = True
    twin.stores[0].low_stock_skus = ["sku-milk"]
    injected = twin.inject_customer_order(
        x_km=-0.65,
        z_km=-0.35,
        sku_ids=["sku-milk"],
        accepts_substitution=True,
        customer_label="Monsoon Test Order",
    )

    # Also verify frozen SKU classification works cleanly if present in SKUGraph
    frozen_sku = next(
        (
            sku.sku_id
            for sku in manager._sku_graph.all_skus()  # noqa: SLF001
            if classify_sku_storage(sku.name, sku.category)[0]
            == StorageClass.FROZEN_MINUS18C
        ),
        None,
    )
    if frozen_sku is not None:
        twin.inject_customer_order(
            x_km=-0.60,
            z_km=-0.30,
            sku_ids=[frozen_sku],
            customer_label="Frozen Check",
        )

    app = create_app(session_manager=manager)
    client = TestClient(app)

    resp = client.get("/api/v1/ops/sess-rain-stockout/engine-trace")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert body["source"] == "backend_engine"
    assert body["is_raining"] is True
    assert body["max_batch_cap"] <= MAX_BATCH_RAIN
    assert body["regime"] in (
        OperationalRegime.RAIN_AND_STOCKOUT.value,
        OperationalRegime.CRISIS_OVERLOAD.value,
    )

    gauges = {g["id"]: g for g in body["safety_gauges"]}
    assert gauges["speed_cap"]["ceiling"] == MAX_SPEED_RAIN_KMH
    assert gauges["speed_cap"]["clamped_mode"] == "RAIN"
    assert gauges["speed_cap"]["compliant"] is True
    assert gauges["batch_cap"]["ceiling"] == float(MAX_BATCH_RAIN)
    assert gauges["batch_cap"]["clamped_mode"] == "RAIN"
    assert gauges["batch_cap"]["compliant"] is True

    # Injected stockout order should show up in routing_decisions with stockout_detected
    target_rd = next(
        (rd for rd in body["routing_decisions"] if rd["order_id"] == injected.order_id),
        None,
    )
    assert target_rd is not None
    assert target_rd["stockout_detected"] is True
    assert len(target_rd["candidates"]) == 5

    # H3 cells must include waterlog and gridlock overlays
    kinds = {c["kind"] for c in body["h3_cells"]}
    assert "waterlog" in kinds
    assert "gridlock" in kinds

    # Rain cap event must appear
    event_types = {ev["type"] for ev in body["events"]}
    assert "RAIN_CAP_ENGAGED" in event_types

    # Stage regime_clamp should reflect clamping
    stages = {s["id"]: s for s in body["stages"]}
    assert stages["regime_clamp"]["status"] == "clamped"


def test_engine_trace_uses_cached_plan_batches_and_deferred_events(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cached DispatchPlan drives batch geometry, counts, deferred IDs, and events."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    manager, _managed, twin = _build_session(session_id="sess-cached-plan", steps=8)
    assert len(twin.active_orders) >= 2
    oid_a = twin.active_orders[0].order_id
    oid_b = twin.active_orders[1].order_id
    oid_def = twin.active_orders[2].order_id if len(twin.active_orders) >= 3 else 99999
    rider = twin.riders[0]
    store = twin.stores[0]

    cached_plan = DispatchPlan(
        session_id="sess-cached-plan",
        sim_min=twin.sim_min,
        regime=OperationalRegime.NORMAL,
        assignments=[
            BatchAssignment(
                rider_id=rider.rider_id,
                store_id=store.store_id,
                order_ids=[oid_a, oid_b],
                route_stop_order_ids=[oid_a, oid_b],
                estimated_trip_min=7.4,
                dispatch_cost=12.5,
                is_enroute_lookahead=True,
            )
        ],
        deferred_order_ids=[oid_def],
        solver_backend="HIGHS",
        solver_latency_ms=14.25,
        max_batch_cap=3,
    )
    _managed.last_plan = cached_plan
    _managed.last_solver_latency_ms = 14.25

    app = create_app(session_manager=manager)
    client = TestClient(app)

    resp = client.get("/api/v1/ops/sess-cached-plan/engine-trace")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert body["solver_backend"] == "HIGHS"
    assert body["solver_latency_ms"] == pytest.approx(14.25)
    assert body["deferred_order_ids"] == [oid_def]
    assert body["batched_order_count"] == 2
    assert body["singleton_count"] == 0
    assert len(body["batches"]) == 1
    batch = body["batches"][0]
    assert batch["rider_id"] == rider.rider_id
    assert batch["is_batched"] is True
    assert batch["is_enroute_lookahead"] is True
    assert batch["batch_size"] == 2
    assert 0.0 <= batch["bearing_spread_deg"] <= 180.0
    assert batch["distance_saved_km"] >= 0.0

    event_types = {ev["type"] for ev in body["events"]}
    assert "BATCH_FORMED" in event_types
    assert "ORDER_DEFERRED" in event_types
