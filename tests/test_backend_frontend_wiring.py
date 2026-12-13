"""Regression tests for frontend-backend wiring, CORS, WS snapshot parity, DB manifests, and Copilot parsing."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Iterator, Tuple
from uuid import uuid4

import httpx
import pytest
import websockets
from fastapi.testclient import TestClient

from api.copilot_instructions import CopilotInsight, parse_copilot_insight_json
from api.main import create_app
from api.schemas import OpsWsSnapshot
from api.session_manager import GatewaySessionManager
from db.pulse_db.models import EngineSessionCreate
from engine.shared.ports import STREAM_TICKS, InMemoryEventBus, InMemoryStateStore

REPO_ROOT = Path(__file__).resolve().parent.parent


def _free_port() -> int:
    """Allocate an available ephemeral localhost TCP port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_health(url: str, timeout_sec: float = 20.0) -> None:
    """Poll /health until 200 OK."""
    deadline = time.perf_counter() + timeout_sec
    while time.perf_counter() < deadline:
        try:
            resp = httpx.get(f"{url}/health", timeout=2.0)
            if resp.status_code == 200 and resp.json().get("status") == "ok":
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.15)
    raise TimeoutError(f"Timed out waiting for {url}/health")


@pytest.fixture(scope="module")
def core_engine_url() -> Iterator[str]:
    """Launch an ephemeral Port 8001 Core Engine process for wiring tests."""
    port_core = _free_port()
    url = f"http://127.0.0.1:{port_core}"
    env_core = os.environ.copy()
    env_core["PYTHONUNBUFFERED"] = "1"
    proc_core = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "engine.core.service:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port_core),
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=env_core,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        _wait_health(url)
        yield url
    finally:
        proc_core.terminate()
        try:
            proc_core.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc_core.kill()


def test_cors_allows_nextjs_origins() -> None:
    """Verify CORS headers allow localhost:3000, 127.0.0.1:3000, and localhost:3001."""
    app = create_app()
    with TestClient(app) as client:
        for origin in (
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:3001",
            "http://127.0.0.1:3001",
        ):
            resp = client.options(
                "/health",
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "GET",
                },
            )
            assert resp.status_code == 200
            assert resp.headers.get("access-control-allow-origin") == origin


def test_parse_copilot_insight_strips_think_tags_and_coerces_numbers() -> None:
    """Verify Nemotron <think> reasoning tags and numeric cited values parse cleanly."""
    raw = (
        "<think>\nLet me inspect the telemetry...\n</think>\n"
        "Here is the diagnosis:\n```json\n"
        + json.dumps(
            {
                "root_cause_summary": "Monsoon storm slowed riders to 16.0 km/h.",
                "regime_analysis": "RAIN_SURGE active; PULSE SLA=97.5%.",
                "active_obstacle_impacts": ["WEATHER_STORM clamping speed<=18.0 km/h"],
                "pulse_mitigations_active": ["HIGHS MILP k<=2 rain batching"],
                "recommended_operator_actions": ["P1 (Advisory): Monitor DS-1 backlog."],
                "cited_metrics": [
                    {"metric": "pulse.sla_pct", "value": 97.5, "unit": "%", "source": "pulse"}
                ],
                "safety_status": "Compliant: max_speed_rain<=18.0 km/h",
                "confidence_note": "Grounded at sim_time_min=15.0.",
            }
        )
        + "\n```\nLet me know if you need more details."
    )
    insight = parse_copilot_insight_json(raw)
    assert isinstance(insight, CopilotInsight)
    assert insight.cited_metrics[0].value == "97.5"
    assert "Monsoon storm" in insight.root_cause_summary


def test_engine_session_create_accepts_explicit_session_id() -> None:
    """Verify EngineSessionCreate preserves an explicit session_id UUID."""
    sid = uuid4()
    payload = EngineSessionCreate(
        session_id=sid,
        mode="HYBRID",
        scenario_id="SC-01",
        seed=2026,
    )
    assert payload.session_id == sid


def test_ws_snapshot_extended_fields_and_broadcast_ticks(core_engine_url: str) -> None:
    """Verify OpsWsSnapshot emits extended FE fields and broadcast_snapshot publishes STREAM_TICKS."""
    bus = InMemoryEventBus()
    store = InMemoryStateStore()
    manager = GatewaySessionManager(
        state_store=store,
        event_bus=bus,
        core_engine_url=core_engine_url,
    )
    app = create_app(
        session_manager=manager,
        state_store=store,
        event_bus=bus,
        core_engine_url=core_engine_url,
    )

    async def _exercise() -> None:
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                r = await client.post(
                    "/api/v1/engine/sessions",
                    json={
                        "mode": "DUAL_LOCKSTEP_AB",
                        "scenario_id": "SC-01",
                        "seed": 2026,
                        "initial_sim_min": 5.0,
                    },
                )
                assert r.status_code == 200
                sid = r.json()["session_id"]

                placed = await client.post(
                    "/api/v1/orders",
                    json={
                        "session_id": sid,
                        "x_km": -0.5,
                        "z_km": 0.2,
                        "sku_ids": ["sku-milk"],
                        "customer_label": "Wire Test",
                    },
                )
                assert placed.status_code == 200

                ws_snap: OpsWsSnapshot = await manager.build_ws_snapshot(sid)
                assert len(ws_snap.stores) == 5
                assert ws_snap.stores[0].code.startswith("DS-")
                assert ws_snap.stores[0].zone != ""
                assert len(ws_snap.riders) > 0
                assert hasattr(ws_snap.riders[0], "assigned_order_ids")
                assert len(ws_snap.active_orders) >= 1
                assert ws_snap.active_orders[0].order_id >= 1
                assert "pulse" in ws_snap.kpis
                assert isinstance(ws_snap.kpis["pulse"].hourly, list)
                assert ws_snap.kpis["pulse"].total_placed >= 1

                # Fake WS subscriber so broadcast_snapshot publishes STREAM_TICKS cleanly
                sent: list[dict] = []

                class _DummyWs:
                    async def send_json(self, data: dict) -> None:
                        sent.append(data)

                session = manager._get_session(sid)  # noqa: SLF001
                session.subscribers.add(_DummyWs())  # type: ignore[arg-type]
                await manager.broadcast_snapshot(sid)
                session.subscribers.clear()

                assert len(sent) == 1
                ticks = await bus.consume(STREAM_TICKS, last_id="0-0", count=5)
                assert len(ticks) >= 1
                assert ticks[-1][1]["regime"] == ws_snap.regime

                b_resp = await client.get("/api/v1/benchmarks")
                assert b_resp.status_code == 200
                assert isinstance(b_resp.json(), list)

                await client.delete(f"/api/v1/engine/sessions/{sid}")

    asyncio.run(_exercise())


def test_live_mode_place_order_with_x_z_km_only(core_engine_url: str) -> None:
    """Verify LIVE mode place_order falls back to local_km_to_latlon when lat/lon omitted."""
    manager = GatewaySessionManager(core_engine_url=core_engine_url)
    app = create_app(session_manager=manager, core_engine_url=core_engine_url)

    with TestClient(app) as client:
        s_resp = client.post(
            "/api/v1/engine/sessions",
            json={"mode": "LIVE", "scenario_id": "SC-01", "seed": 2026},
        )
        assert s_resp.status_code == 200, s_resp.text
        sid = s_resp.json()["session_id"]

        resp = client.post(
            "/api/v1/orders",
            json={
                "session_id": sid,
                "x_km": -0.6,
                "z_km": 0.3,
                "sku_ids": ["sku-milk"],
            },
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["order_id"] >= 1

        client.delete(f"/api/v1/engine/sessions/{sid}")


def test_parquet_persisted_run_readable_after_session_delete(
    core_engine_url: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify /api/v1/db/runs* reads persisted Parquet manifests & tables after session close."""
    import api.routes.db as db_routes

    monkeypatch.setattr(db_routes.settings, "PARQUET_OUTPUT_DIR", str(tmp_path))
    monkeypatch.setattr(db_routes, "_is_db_pool_active", lambda: False)

    manager = GatewaySessionManager(
        core_engine_url=core_engine_url,
        parquet_dir=tmp_path,
    )
    app = create_app(session_manager=manager, core_engine_url=core_engine_url)

    with TestClient(app) as client:
        s_resp = client.post(
            "/api/v1/engine/sessions",
            json={
                "mode": "SIMULATION",
                "scenario_id": "SC-01",
                "seed": 2026,
                "initial_sim_min": 2.0,
            },
        )
        assert s_resp.status_code == 200, s_resp.text
        run_id = s_resp.json()["session_id"]

        p_resp = client.post(f"/api/v1/db/runs/{run_id}/persist")
        assert p_resp.status_code == 200, p_resp.text

        # Delete active session from memory; Parquet fallback must still serve all run views
        d_resp = client.delete(f"/api/v1/engine/sessions/{run_id}")
        assert d_resp.status_code == 200

        runs = client.get("/api/v1/db/runs")
        assert runs.status_code == 200
        matched = [r for r in runs.json() if r["run_id"] == run_id]
        assert len(matched) == 1
        assert matched[0]["source"] == "parquet_manifest"
        assert matched[0]["safety_passed"] is True

        detail = client.get(f"/api/v1/db/runs/{run_id}")
        assert detail.status_code == 200
        assert detail.json()["run_id"] == run_id

        ticks = client.get(f"/api/v1/db/runs/{run_id}/telemetry/ticks")
        assert ticks.status_code == 200
        assert len(ticks.json()) >= 1


def test_copilot_falls_back_offline_within_timeout_budget(
    core_engine_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify slow Copilot LLM attempts fall back deterministically within bounded timeout."""
    import api.routes.copilot as copilot_routes
    from api.routes.copilot import get_genai_client

    monkeypatch.setattr(copilot_routes, "_COPILOT_TOTAL_LLM_BUDGET_SEC", 0.2)

    class _SlowModels:
        async def generate_content(self, **kwargs: object) -> object:
            await asyncio.sleep(2.0)
            return SimpleNamespace(text="{}")

    slow_client = SimpleNamespace(aio=SimpleNamespace(models=_SlowModels()))
    manager = GatewaySessionManager(core_engine_url=core_engine_url)
    app = create_app(session_manager=manager, core_engine_url=core_engine_url)
    app.dependency_overrides[get_genai_client] = lambda: slow_client

    with TestClient(app) as client:
        s_resp = client.post(
            "/api/v1/engine/sessions",
            json={"mode": "SIMULATION", "scenario_id": "SC-01", "seed": 2026},
        )
        assert s_resp.status_code == 200
        sid = s_resp.json()["session_id"]

        t0 = time.perf_counter()
        q_resp = client.post(
            "/api/v1/ops/copilot/query",
            json={
                "session_id": sid,
                "question": "Why is SLA changing?",
                "include_baseline_comparison": True,
            },
        )
        elapsed = time.perf_counter() - t0
        assert q_resp.status_code == 200, q_resp.text
        body = q_resp.json()
        assert body["mode"] == "offline_fallback"
        assert elapsed < 5.0

        client.delete(f"/api/v1/engine/sessions/{sid}")

