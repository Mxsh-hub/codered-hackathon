"""Exercise real HYBRID physics with an in-process core instead of a network dependency."""

import asyncio
from unittest.mock import Mock
from uuid import uuid4

from fastapi import HTTPException
import pytest

from api.auth import TenantContext
from api.journeys import Basket, Placement, place, quote, track
from api.routes import businesses
from api.routes.journeys import customer_order, customer_status
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.contracts import RuntimeMode
from engine.simulator.lockstep import DualLockstepController


@pytest.fixture
def world(monkeypatch):
    manager = GatewaySessionManager()
    engine = PulseCoreEngine()
    client = Mock()
    monkeypatch.setattr(DualLockstepController, "_init_remote_session", lambda self: None)
    ctrl = DualLockstepController(mode="HYBRID", seed=2026, http_client=client)
    twin = ctrl.pulse_twin
    twin.intake_callback = engine.quote_checkout_with_details
    client.get_state.side_effect = lambda sid: twin.export_public_snapshot()
    client.solve_tick.side_effect = lambda **kw: engine.solve_tick(kw["snapshot"])
    session = ManagedSession(session_id=ctrl.session_id, controller=ctrl, mode=RuntimeMode.HYBRID,
                             seed=2026, scenario_id="SC-01")
    manager._sessions[session.session_id] = session
    return manager, session, engine


def checkout(session, engine):
    basket = Basket(session_id=session.session_id, sku_ids=["sku-milk","sku-milk","sku-bread"],
                    x_km=-.95, z_km=-.05, destination="Koramangala", is_gated_society=True)
    receipt, _, event = quote(session, basket, engine)
    return Placement(**basket.model_dump(), store_id=receipt.store_id, request_id=uuid4(),
                     subtotal=event.basket_value_inr, eta_min=receipt.eta_point_min,
                     promised_sla_min=receipt.promised_sla_min)


@pytest.mark.asyncio
async def test_business_reconnect_and_order_isolation(world, tmp_path, monkeypatch):
    manager, session, engine = world
    monkeypatch.setattr(businesses, "PROFILE_DB", tmp_path / "profiles.sqlite3")
    key = uuid4()
    session.business_id = str(key)
    ctx = TenantContext("default")
    setup = businesses.Storefront(name="Demo Grocer", category="Grocery", destination="pin-kora")
    first = await businesses.connect(key, setup, ctx, manager)
    assert first["session_id"] == session.session_id and not first["orders"]
    oid = place(session, checkout(session, engine), engine)
    resumed = await businesses.connect(key, None, ctx, manager)
    assert resumed["name"] == setup.name and resumed["orders"] == [oid]
    assert await manager.shopping_session("default", session.session_id) is session

    with pytest.raises(HTTPException) as error:
        await businesses.connect(key, None, TenantContext("other"), manager)
    assert error.value.status_code == 404
    with pytest.raises(HTTPException) as error:
        await businesses.connect(key, setup.model_copy(update={"name": "Changed"}), ctx, manager)
    assert error.value.status_code == 409
    with pytest.raises(HTTPException) as error:
        await businesses.connect(key, setup, TenantContext("default", role="rider"), manager)
    assert error.value.status_code == 403

    # Checkout without an explicit business session must use the public demo.
    public = ManagedSession(session_id="public", controller=session.controller,
                            mode=RuntimeMode.HYBRID, seed=2026, scenario_id="SC-01")
    manager._sessions = {"public": public, session.session_id: session}
    assert await manager.shopping_session("default", None) is public


@pytest.mark.asyncio
async def test_autonomous_without_viewers_and_same_ops_outcome(world):
    manager, session, engine = world
    session.playback.speed = 20
    result = await customer_order(checkout(session, engine), TenantContext("default"), manager)
    oid = result["order_id"]
    assert result["status"] == "QUEUED_PICK"
    assert not session.subscribers
    await asyncio.wait_for(session.ticker_task, timeout=30)
    final = await customer_status(session.session_id, oid, TenantContext("default"), manager)
    assert final["status"] == "DELIVERED"
    assert final["on_time"] == (final["elapsed"] <= final["promise"])
    snap = await manager.build_ws_snapshot(session.session_id)
    assert snap.kpis["pulse"].total_placed > 1
    assert any(o.order_id == oid and o.delivered_min == final["delivered"]
               for o in snap.recent_delivered)
    with pytest.raises(HTTPException) as error:
        await customer_status(session.session_id, oid, TenantContext("other"), manager)
    assert error.value.status_code == 404


def test_physics_and_timestamps(world):
    _, session, engine = world
    oid = place(session, checkout(session, engine), engine)
    positions = set()
    for _ in range(120):
        session.controller.step_ticks()
        state = track(session, oid)
        if state["packed"] is not None:
            assert state["packed"] <= state["sim_min"]
        if state["status"] == "OUT_FOR_DELIVERY":
            positions.add(tuple(state["position"]))
        if state["delivered"] is not None:
            break
    assert len(positions) >= 2
    assert state["picked"] <= state["packed"] <= state["collected"] <= state["delivered"]
    assert state["elapsed"] == state["delivered"] - state["placed"]
    assert state["position"] == state["target"]


def test_atomic_retry_and_no_partial_sale(world):
    _, session, engine = world
    req = checkout(session, engine)
    twin = session.controller.pulse_twin
    stock = twin.store_stocks[req.store_id]
    before = stock["sku-milk"]
    oid = place(session, req, engine)
    assert place(session, req, engine) == oid
    assert stock["sku-milk"] == before - 2
    assert twin.total_placed == 1
    assert not session.controller.baseline_twin
    for units in twin.store_stocks.values():
        units["sku-milk"] = 1
    with pytest.raises(HTTPException):
        place(session, req.model_copy(update={"request_id": uuid4()}), engine)
    assert stock["sku-milk"] == 1
    assert twin.total_placed == 1


def test_stockout_requires_review(world):
    _, session, engine = world
    req = checkout(session, engine)
    stock = session.controller.pulse_twin.store_stocks[req.store_id]
    stock["sku-milk"] = 0
    receipt, _, _ = quote(session, req, engine)
    assert receipt.stockout_swaps
    sub = receipt.stockout_swaps[0].substitute_sku_id
    before = stock[sub]
    with pytest.raises(HTTPException):
        place(session, req, engine)
    assert stock[sub] == before
    approved = req.model_copy(update={"sku_ids": [sub, sub, "sku-bread"],
                                      "replacements": {"sku-milk": sub},
                                      "subtotal": 95 + 2 * receipt.stockout_swaps[0].substitute_price_inr})
    oid = place(session, approved, engine)
    assert track(session, oid)["replaced"]
    assert stock[sub] == before - 2


def test_rain_does_not_reset_promise(world):
    _, session, engine = world
    req = checkout(session, engine)
    oid = place(session, req, engine)
    twin = session.controller.pulse_twin
    twin.inject_obstacle(dict(obstacle_id="rain", obstacle_type="WEATHER_STORM", start_min=0,
                              severity=1, params={"speed_cap_kmh": 16}))
    session.controller.step_ticks(2)
    status = track(session, oid)
    assert status["rain"] and status["promise"] == 10
    assert checkout(session, engine).promised_sla_min == 14
