"""Phase 5 end-to-end verification tests for the PULSE FastAPI API Gateway (Port 8000 -> Port 8001)."""

from __future__ import annotations

import ast
import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, Iterator, List
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
import websockets
import yaml

from api.copilot_instructions import (
    DEFAULT_COPILOT_MODEL,
    GEMINI_OPS_SYSTEM_INSTRUCTION,
    CopilotInsight,
)
from api.main import create_app
from api.routes.copilot import get_genai_client
from api.schemas import (
    BenchmarkScorecardResponse,
    ChaosPresetResponse,
    CheckoutQuoteResponse,
    CopilotQueryResponse,
    DisruptionToggleResponse,
    ObstacleListResponse,
    ObstacleResponse,
    OperatorOverrideResponse,
    OpsWsSnapshot,
    OrderTrackResponse,
    PlaceOrderResponse,
    RiderTelemetryResponse,
    SessionSummaryResponse,
    StoreInventoryUpdateResponse,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
PORT_8001_URL = "http://127.0.0.1:8001"
PORT_8000_URL = "http://127.0.0.1:8000"
WS_8000_URL = "ws://127.0.0.1:8000"


def _collect_forbidden_imports(py_file: Path, forbidden: tuple[str, ...]) -> List[str]:
    """Return any AST import statements targeting forbidden module prefixes."""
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


def _wait_for_http_ready(url: str, timeout_sec: float = 20.0) -> Dict[str, Any]:
    """Poll a service /health endpoint synchronously until it returns HTTP 200 ok."""
    deadline = time.perf_counter() + timeout_sec
    last_err: str = ""
    with httpx.Client(timeout=2.0) as client:
        while time.perf_counter() < deadline:
            try:
                resp = client.get(url)
                if resp.status_code == 200:
                    data = resp.json()
                    if data.get("status") == "ok":
                        return dict(data)
            except Exception as exc:
                last_err = str(exc)
            time.sleep(0.2)
    raise RuntimeError(f"Service at {url} did not become ready within {timeout_sec}s: {last_err}")


def _terminate_proc(proc: subprocess.Popen[bytes]) -> None:
    """Terminate a uvicorn subprocess cleanly with kill fallback."""
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


@pytest.fixture(scope="module")
def two_service_stack() -> Iterator[Dict[str, str]]:
    """Spin up two real separate uvicorn subprocesses: Port 8001 (Core) and Port 8000 (API Gateway)."""
    core_env = os.environ.copy()
    core_env["PYTHONUNBUFFERED"] = "1"
    core_proc = subprocess.Popen(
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
        env=core_env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    gw_env = os.environ.copy()
    gw_env["PYTHONUNBUFFERED"] = "1"
    gw_env["CORE_ENGINE_URL"] = PORT_8001_URL
    # Ensure deterministic offline Copilot fallback on the live gateway subprocess
    # Empty strings override .env entries in pydantic-settings BaseSettings.
    gw_env["GEMINI_API_KEY"] = ""
    gw_env["COPILOT_LLM_API_KEY"] = ""
    gw_proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "api.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            "8000",
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=gw_env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    try:
        core_health = _wait_for_http_ready(f"{PORT_8001_URL}/health", timeout_sec=25.0)
        assert core_health["status"] == "ok"
        gw_health = _wait_for_http_ready(f"{PORT_8000_URL}/health", timeout_sec=25.0)
        assert gw_health["status"] == "ok"
        assert gw_health["core_engine"]["status"] == "ok"
        yield {"core_url": PORT_8001_URL, "gateway_url": PORT_8000_URL}
    finally:
        _terminate_proc(gw_proc)
        _terminate_proc(core_proc)


# ---------------------------------------------------------------------------
# 1. Code Quality, AST Isolation, Docstrings & Repo Hygiene Audit
# ---------------------------------------------------------------------------
def test_phase5_code_quality_and_isolation() -> None:
    """Verify AST isolation, 100% api/ docstrings, prompt quality, clean src/, and 0 SQL/DB files."""
    forbidden = ("engine.simulator", "engine.world")
    isolated_dirs = (
        REPO_ROOT / "engine" / "core",
        REPO_ROOT / "engine" / "shared",
        REPO_ROOT / "engine" / "eta",
    )
    violations: List[str] = []
    for root in isolated_dirs:
        for py_file in sorted(root.rglob("*.py")):
            violations.extend(_collect_forbidden_imports(py_file, forbidden))
    assert not violations, f"Forbidden simulator/world imports found: {violations}"

    api_files = sorted((REPO_ROOT / "api").rglob("*.py"))
    assert len(api_files) >= 12
    missing_docs: List[str] = []
    for py_file in api_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        if not ast.get_docstring(tree):
            missing_docs.append(f"{py_file}: <module>")
        for node in ast.walk(tree):
            if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                if not ast.get_docstring(node):
                    missing_docs.append(f"{py_file}: {node.name}")
    assert not missing_docs, f"Missing docstrings in api/: {missing_docs}"

    prompt_md = REPO_ROOT / "api" / "prompts" / "gemini_ops_copilot.md"
    assert prompt_md.is_file()
    prompt_text = prompt_md.read_text(encoding="utf-8")
    assert len(prompt_text) > 2000
    assert "READ-ONLY" in GEMINI_OPS_SYSTEM_INSTRUCTION.upper()
    assert "insufficient telemetry" in GEMINI_OPS_SYSTEM_INSTRUCTION
    for token in ("28.0", "18.0", "120.0", "15.0"):
        assert token in GEMINI_OPS_SYSTEM_INSTRUCTION

    # Verify src/ was never modified and no DB/SQL files were introduced
    git_diff = subprocess.run(
        ["git", "diff", "--", "src/"],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    assert git_diff.stdout.strip() == ""

    db_files = [
        p
        for p in REPO_ROOT.rglob("*")
        if p.is_file()
        and p.suffix.lower() in (".sql", ".db", ".sqlite", ".sqlite3")
        and ".venv" not in p.parts
        and "node_modules" not in p.parts
        and "db" not in p.relative_to(REPO_ROOT).parts
    ]
    assert not db_files, f"Unexpected database/SQL files found: {db_files}"


# ---------------------------------------------------------------------------
# 2. Health & Multi-Mode Session Lifecycle (DUAL_LOCKSTEP_AB, HYBRID, LIVE)
# ---------------------------------------------------------------------------
def test_health_and_session_lifecycle(two_service_stack: Dict[str, str]) -> None:
    """Verify GET /health on 8000 & 8001 and create/get/delete for all session modes."""
    core_url = two_service_stack["core_url"]
    gw_url = two_service_stack["gateway_url"]

    with httpx.Client(timeout=15.0) as client:
        r_core = client.get(f"{core_url}/health")
        assert r_core.status_code == 200
        assert r_core.json()["service"] == "pulse-core-engine"

        r_gw = client.get(f"{gw_url}/health")
        assert r_gw.status_code == 200
        gw_health = r_gw.json()
        assert gw_health["service"] == "pulse-api-gateway"
        assert gw_health["core_engine_url"] == core_url
        assert gw_health["core_engine"]["status"] == "ok"

        for mode in ("DUAL_LOCKSTEP_AB", "HYBRID", "LIVE"):
            create_resp = client.post(
                f"{gw_url}/api/v1/engine/sessions",
                json={"mode": mode, "scenario_id": "SC-01", "seed": 2026},
            )
            assert create_resp.status_code == 200, create_resp.text
            summary = SessionSummaryResponse.model_validate(create_resp.json())
            assert summary.mode.value == mode
            assert summary.store_count == 5
            assert "pulse" in summary.kpis
            if mode == "DUAL_LOCKSTEP_AB":
                assert "baseline" in summary.kpis

            get_resp = client.get(f"{gw_url}/api/v1/engine/sessions/{summary.session_id}")
            assert get_resp.status_code == 200
            fetched = SessionSummaryResponse.model_validate(get_resp.json())
            assert fetched.session_id == summary.session_id

            del_resp = client.delete(f"{gw_url}/api/v1/engine/sessions/{summary.session_id}")
            assert del_resp.status_code == 200
            assert del_resp.json()["status"] == "deleted"

            missing_resp = client.get(f"{gw_url}/api/v1/engine/sessions/{summary.session_id}")
            assert missing_resp.status_code == 404


# ---------------------------------------------------------------------------
# 3. Checkout Quote (<60ms Warm P95), Atomic Order Placement & Live Tracking
# ---------------------------------------------------------------------------
def test_checkout_quote_order_and_tracking(two_service_stack: Dict[str, str]) -> None:
    """Verify warm quote P95 < 60 ms, stockout swaps, flex nudges, atomic SKU decrement, and tracking."""
    gw_url = two_service_stack["gateway_url"]

    with httpx.Client(timeout=20.0) as client:
        sess_resp = client.post(
            f"{gw_url}/api/v1/engine/sessions",
            json={"mode": "HYBRID", "scenario_id": "SC-01", "seed": 2026},
        )
        assert sess_resp.status_code == 200
        session_id = sess_resp.json()["session_id"]

        try:
            quote_payload = {
                "session_id": session_id,
                "lat": 12.9352,
                "lon": 77.6245,
                "sku_ids": ["sku-milk", "sku-bread"],
                "basket_value_inr": 169.0,
                "is_gated_society": False,
                "accepts_substitution": True,
                "promised_sla_min": 10.0,
            }

            # Warm up keep-alive connections across Port 8000 -> Port 8001
            for _ in range(3):
                warm_r = client.post(f"{gw_url}/api/v1/checkout/quote", json=quote_payload)
                assert warm_r.status_code == 200

            latencies_ms: List[float] = []
            for _ in range(15):
                t0 = time.perf_counter()
                qr = client.post(f"{gw_url}/api/v1/checkout/quote", json=quote_payload)
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                assert qr.status_code == 200
                parsed_q = CheckoutQuoteResponse.model_validate(qr.json())
                assert parsed_q.eta_low_min <= parsed_q.eta_point_min <= parsed_q.eta_high_min
                assert parsed_q.decomposed_stages.transit_min > 0.0
                latencies_ms.append(elapsed_ms)

            sorted_lat = sorted(latencies_ms)
            p95_idx = min(len(sorted_lat) - 1, int(0.95 * len(sorted_lat)))
            warm_p95_ms = sorted_lat[p95_idx]
            assert warm_p95_ms < 60.0, f"Warm quote HTTP P95={warm_p95_ms:.2f}ms >= 60ms ({sorted_lat})"

            # Zero out sku-milk at Store 0 (DS-1 Koramangala) & toggle RAIN for flex nudge
            inv_r = client.post(
                f"{gw_url}/api/v1/live/stores/0/inventory",
                json={
                    "session_id": session_id,
                    "sku_id": "sku-milk",
                    "qty": 0,
                    "stockout_active": True,
                },
            )
            assert inv_r.status_code == 200
            inv_obj = StoreInventoryUpdateResponse.model_validate(inv_r.json())
            assert inv_obj.updated_skus["sku-milk"] == 0

            rain_r = client.post(
                f"{gw_url}/api/v1/ops/{session_id}/disruption",
                json={"type": "RAIN", "active": True},
            )
            assert rain_r.status_code == 200

            sub_quote_r = client.post(f"{gw_url}/api/v1/checkout/quote", json=quote_payload)
            assert sub_quote_r.status_code == 200
            sub_quote = CheckoutQuoteResponse.model_validate(sub_quote_r.json())
            assert len(sub_quote.stockout_swaps) >= 1
            assert any(s.original_sku_id == "sku-milk" for s in sub_quote.stockout_swaps)
            assert sub_quote.flex_slot_nudge is not None
            assert sub_quote.flex_slot_nudge.available is True
            assert sub_quote.flex_slot_nudge.credit_inr >= 10.0

            # Place order -> atomic SKU decrement + twin/core order injection
            order_r = client.post(
                f"{gw_url}/api/v1/orders",
                json={
                    "session_id": session_id,
                    "lat": 12.9352,
                    "lon": 77.6245,
                    "sku_ids": ["sku-milk", "sku-bread"],
                    "accepts_substitution": True,
                    "accepts_flex_nudge": True,
                },
            )
            assert order_r.status_code == 200, order_r.text
            order_obj = PlaceOrderResponse.model_validate(order_r.json())
            assert order_obj.was_substituted is True
            assert order_obj.was_flex_nudged is True
            assert order_obj.nudge_credit_inr >= 10.0
            assert "sku-bread" in order_obj.sku_decrements

            # Place two more orders with sku-eggs to verify monotonic atomic decrement
            o2 = PlaceOrderResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/orders",
                    json={
                        "session_id": session_id,
                        "lat": 12.9352,
                        "lon": 77.6245,
                        "sku_ids": ["sku-eggs"],
                    },
                ).json()
            )
            o3 = PlaceOrderResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/orders",
                    json={
                        "session_id": session_id,
                        "lat": 12.9352,
                        "lon": 77.6245,
                        "sku_ids": ["sku-eggs"],
                    },
                ).json()
            )
            assert o3.sku_decrements["sku-eggs"] == o2.sku_decrements["sku-eggs"] - 1

            # Track order via GET /api/v1/orders/{order_id}/track
            track_r = client.get(
                f"{gw_url}/api/v1/orders/{order_obj.order_id}/track",
                params={"session_id": session_id},
            )
            assert track_r.status_code == 200
            track_obj = OrderTrackResponse.model_validate(track_r.json())
            assert track_obj.order_id == order_obj.order_id
            assert track_obj.customer_lat is not None
            assert track_obj.customer_lon is not None
            assert track_obj.stage_timestamps["placed_min"] is not None
            assert track_obj.predicted_eta_min is not None
            assert track_obj.remaining_eta_min is not None
            assert track_obj.was_substituted is True
            assert track_obj.was_flex_nudged is True
        finally:
            client.delete(f"{gw_url}/api/v1/engine/sessions/{session_id}")


# ---------------------------------------------------------------------------
# 4. Chaos Studio CRUD, Presets, YAML Export, Ops Disruptions & Overrides
# ---------------------------------------------------------------------------
def test_chaos_studio_ops_disruptions_and_overrides(
    two_service_stack: Dict[str, str],
) -> None:
    """Verify obstacle CRUD, YAML export, monsoon preset, disruptions, and overrides."""
    gw_url = two_service_stack["gateway_url"]

    with httpx.Client(timeout=15.0) as client:
        sess_resp = client.post(
            f"{gw_url}/api/v1/engine/sessions",
            json={"mode": "DUAL_LOCKSTEP_AB", "scenario_id": "SC-01", "seed": 2026},
        )
        assert sess_resp.status_code == 200
        session_id = sess_resp.json()["session_id"]

        try:
            # Obstacle Create
            obs_create = client.post(
                f"{gw_url}/api/v1/chaos/{session_id}/obstacles",
                json={
                    "obstacle_id": "test-gate-01",
                    "obstacle_type": "GATE_GRIDLOCK",
                    "severity": 1.5,
                    "duration_min": 20.0,
                    "params": {"extra_dwell_min": 3.0},
                },
            )
            assert obs_create.status_code == 200
            obs = ObstacleResponse.model_validate(obs_create.json())
            assert obs.obstacle_id == "test-gate-01"
            assert obs.severity == 1.5

            # Obstacle List + inline YAML export
            obs_list_r = client.get(
                f"{gw_url}/api/v1/chaos/{session_id}/obstacles",
                params={"export_yaml": "true"},
            )
            assert obs_list_r.status_code == 200
            obs_list = ObstacleListResponse.model_validate(obs_list_r.json())
            assert obs_list.active_count >= 1
            assert obs_list.yaml_export is not None
            parsed_yaml = yaml.safe_load(obs_list.yaml_export)
            assert isinstance(parsed_yaml, dict)
            assert "obstacles" in parsed_yaml

            # Dedicated YAML endpoint
            yaml_r = client.get(
                f"{gw_url}/api/v1/chaos/{session_id}/obstacles/export/yaml"
            )
            assert yaml_r.status_code == 200
            assert "obstacles:" in yaml_r.text
            assert isinstance(yaml.safe_load(yaml_r.text), dict)

            # Obstacle Patch
            obs_patch = client.patch(
                f"{gw_url}/api/v1/chaos/{session_id}/obstacles/test-gate-01",
                json={"severity": 2.5, "params": {"extra_dwell_min": 4.2}},
            )
            assert obs_patch.status_code == 200
            patched = ObstacleResponse.model_validate(obs_patch.json())
            assert patched.severity == 2.5
            assert patched.params["extra_dwell_min"] == 4.2

            # Obstacle Delete
            obs_del = client.delete(
                f"{gw_url}/api/v1/chaos/{session_id}/obstacles/test-gate-01"
            )
            assert obs_del.status_code == 200
            assert obs_del.json()["status"] == "deleted"
            assert (
                client.delete(
                    f"{gw_url}/api/v1/chaos/{session_id}/obstacles/test-gate-01"
                ).status_code
                == 404
            )

            # Black Swan Monsoon preset
            preset_r = client.post(
                f"{gw_url}/api/v1/chaos/{session_id}/presets/PRESET_BLACK_SWAN_MONSOON",
                json={"duration_min": 25.0},
            )
            assert preset_r.status_code == 200
            preset_obj = ChaosPresetResponse.model_validate(preset_r.json())
            assert preset_obj.preset_name == "PRESET_BLACK_SWAN_MONSOON"
            assert len(preset_obj.applied_obstacles) >= 4
            assert preset_obj.regime.value in ("RAIN_AND_STOCKOUT", "CRISIS_OVERLOAD", "RAIN_SURGE")

            # Ops Disruption toggle (FLEET_DROP on & off)
            dis_on = DisruptionToggleResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/ops/{session_id}/disruption",
                    json={"type": "FLEET_DROP", "active": True},
                ).json()
            )
            assert dis_on.active is True
            assert len(dis_on.obstacle_ids) == 1

            dis_off = DisruptionToggleResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/ops/{session_id}/disruption",
                    json={"type": "FLEET_DROP", "active": False},
                ).json()
            )
            assert dis_off.active is False

            # Operator Overrides (batch cap, nudge credit, force rebalance, kill-switch)
            ov1 = OperatorOverrideResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/ops/{session_id}/override",
                    json={
                        "max_batch_override": 2,
                        "nudge_credit_inr": 15.0,
                        "force_rebalance": True,
                    },
                ).json()
            )
            assert ov1.overrides["max_batch_override"] == 2
            assert ov1.overrides["nudge_credit_inr"] == 15.0
            assert ov1.rebalance_commands_count >= 0

            ov_kill = OperatorOverrideResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/ops/{session_id}/override",
                    json={"kill_switch_to_baseline": True},
                ).json()
            )
            assert ov_kill.overrides.get("kill_switch") is True

            ov_restore = OperatorOverrideResponse.model_validate(
                client.post(
                    f"{gw_url}/api/v1/ops/{session_id}/override",
                    json={"kill_switch_to_baseline": False},
                ).json()
            )
            assert ov_restore.overrides.get("kill_switch") is False
        finally:
            client.delete(f"{gw_url}/api/v1/engine/sessions/{session_id}")


# ---------------------------------------------------------------------------
# 5. Live Telemetry & Inventory Webhooks (LIVE + HYBRID Modes)
# ---------------------------------------------------------------------------
def test_live_webhooks_in_live_and_hybrid_modes(
    two_service_stack: Dict[str, str],
) -> None:
    """Verify rider telemetry, rider breakdown rescue, and store inventory webhooks."""
    gw_url = two_service_stack["gateway_url"]

    with httpx.Client(timeout=15.0) as client:
        for mode in ("LIVE", "HYBRID"):
            sess_r = client.post(
                f"{gw_url}/api/v1/engine/sessions",
                json={"mode": mode, "scenario_id": "SC-01", "seed": 2026},
            )
            assert sess_r.status_code == 200
            session_id = sess_r.json()["session_id"]
            try:
                inv_r = client.post(
                    f"{gw_url}/api/v1/live/stores/0/inventory",
                    json={
                        "session_id": session_id,
                        "stock_map": {"sku-milk": 12, "sku-bread": 8},
                    },
                )
                assert inv_r.status_code == 200
                inv_obj = StoreInventoryUpdateResponse.model_validate(inv_r.json())
                assert inv_obj.updated_skus["sku-milk"] == 12

                tel_r = client.post(
                    f"{gw_url}/api/v1/live/riders/0/telemetry",
                    json={
                        "session_id": session_id,
                        "lat": 12.936,
                        "lon": 77.625,
                        "speed_kmh": 21.5,
                        "status": "IDLE",
                        "consec_work_min": 35.0,
                        "store_id": 0,
                    },
                )
                assert tel_r.status_code == 200
                tel_obj = RiderTelemetryResponse.model_validate(tel_r.json())
                assert tel_obj.status == "accepted"
                assert tel_obj.rider_id == 0

                # Incident breakdown telemetry
                inc_r = client.post(
                    f"{gw_url}/api/v1/live/riders/0/telemetry",
                    json={
                        "session_id": session_id,
                        "lat": 12.936,
                        "lon": 77.625,
                        "speed_kmh": 0.0,
                        "status": "BROKEN_DOWN",
                        "incident": True,
                    },
                )
                assert inc_r.status_code == 200
                inc_obj = RiderTelemetryResponse.model_validate(inc_r.json())
                assert inc_obj.status == "accepted"
            finally:
                client.delete(f"{gw_url}/api/v1/engine/sessions/{session_id}")


# ---------------------------------------------------------------------------
# 6. WebSocket Live Stream & Playback Controls (5x, pause, step, 1x)
# ---------------------------------------------------------------------------
def test_websocket_live_stream_and_playback_controls(
    two_service_stack: Dict[str, str],
) -> None:
    """Verify WS /ws/v1/ops/{id} streams OpsWsSnapshot frames and handles 5x/pause/step/1x."""
    gw_url = two_service_stack["gateway_url"]

    with httpx.Client(timeout=15.0) as client:
        sess_r = client.post(
            f"{gw_url}/api/v1/engine/sessions",
            json={"mode": "DUAL_LOCKSTEP_AB", "scenario_id": "SC-01", "seed": 2026},
        )
        assert sess_r.status_code == 200
        session_id = sess_r.json()["session_id"]

    async def _run_ws_flow() -> None:
        """Connect over WebSocket and exercise 5x, pause, step, and 1x playback."""
        async with websockets.connect(f"{WS_8000_URL}/ws/v1/ops/{session_id}") as ws:
            first_raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
            snap0 = OpsWsSnapshot.model_validate_json(first_raw)
            assert snap0.session_id == session_id
            assert len(snap0.stores) == 5
            assert len(snap0.riders) > 0
            assert "pulse" in snap0.kpis and "baseline" in snap0.kpis

            # Switch to 5x playback and wait for live streamed tick advancement
            await ws.send(json.dumps({"action": "set_speed", "speed": 5}))
            advanced: OpsWsSnapshot | None = None
            for _ in range(8):
                msg_raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                cand = OpsWsSnapshot.model_validate_json(msg_raw)
                if cand.playback.ticks_executed > snap0.playback.ticks_executed:
                    advanced = cand
                    break
            assert advanced is not None
            assert advanced.playback.speed == 5.0
            assert advanced.sim_time_min > snap0.sim_time_min

            # Pause playback
            await ws.send("pause")
            paused: OpsWsSnapshot | None = None
            for _ in range(5):
                msg_raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                cand = OpsWsSnapshot.model_validate_json(msg_raw)
                if not cand.playback.playing:
                    paused = cand
                    break
            assert paused is not None
            assert paused.playback.playing is False

            # Step 2 explicit ticks while paused
            before_step = paused.playback.ticks_executed
            await ws.send(json.dumps({"action": "step", "ticks": 2}))
            stepped = OpsWsSnapshot.model_validate_json(
                await asyncio.wait_for(ws.recv(), timeout=5.0)
            )
            assert stepped.playback.ticks_executed == before_step + 2

            # Resume at 1x then pause cleanly
            await ws.send("1x")
            resumed = OpsWsSnapshot.model_validate_json(
                await asyncio.wait_for(ws.recv(), timeout=5.0)
            )
            assert resumed.playback.speed == 1.0
            assert resumed.playback.playing is True
            await ws.send("pause")

    try:
        asyncio.run(_run_ws_flow())
    finally:
        with httpx.Client(timeout=10.0) as client:
            client.delete(f"{gw_url}/api/v1/engine/sessions/{session_id}")


# ---------------------------------------------------------------------------
# 7. Async Benchmark Runner & SHA-256 Scorecard
# ---------------------------------------------------------------------------
def test_async_benchmark_and_scorecard(two_service_stack: Dict[str, str]) -> None:
    """Verify POST /api/v1/benchmarks/run + GET scorecard in fast ablation window mode."""
    gw_url = two_service_stack["gateway_url"]

    with httpx.Client(timeout=30.0) as client:
        start_r = client.post(
            f"{gw_url}/api/v1/benchmarks/run",
            json={
                "scenarios": ["SC-01"],
                "seed": 2026,
                "mode": "ABLATION",
                "window_min": 4.0,
                "drain_min": 1.0,
                "verify_safety": True,
            },
        )
        assert start_r.status_code == 200, start_r.text
        initial = BenchmarkScorecardResponse.model_validate(start_r.json())
        assert initial.status in ("pending", "running", "completed")

        deadline = time.perf_counter() + 60.0
        final: BenchmarkScorecardResponse = initial
        while time.perf_counter() < deadline:
            poll_r = client.get(
                f"{gw_url}/api/v1/benchmarks/{initial.job_id}/scorecard"
            )
            assert poll_r.status_code == 200
            final = BenchmarkScorecardResponse.model_validate(poll_r.json())
            if final.status in ("completed", "failed"):
                break
            time.sleep(0.3)

        assert final.status == "completed", f"Benchmark failed: {final.error}"
        assert final.sha256_digest and len(final.sha256_digest) == 64
        assert len(final.results) == 1
        res0 = final.results[0]
        assert res0.scenario_id == "SC-01"
        assert res0.pulse_safety.get("passed") is True
        assert res0.baseline_kpis is not None
        assert res0.ablation_deltas is not None
        assert res0.ablation_deltas["variant"] == "no_micro_batching_k1"
        assert "sha256" in str(res0.artifact_manifest) or len(res0.artifact_manifest) > 0


# ---------------------------------------------------------------------------
# 8. Operations Copilot: Offline Deterministic Fallback + Mocked Gemini SDK
# ---------------------------------------------------------------------------
def test_copilot_offline_fallback_and_mocked_gemini_sdk(
    two_service_stack: Dict[str, str],
) -> None:
    """Verify both offline fallback over HTTP and mocked google-genai schema/instruction invocation."""
    gw_url = two_service_stack["gateway_url"]
    core_url = two_service_stack["core_url"]

    with httpx.Client(timeout=15.0) as client:
        sess_r = client.post(
            f"{gw_url}/api/v1/engine/sessions",
            json={"mode": "DUAL_LOCKSTEP_AB", "scenario_id": "SC-01", "seed": 2026},
        )
        assert sess_r.status_code == 200
        session_id = sess_r.json()["session_id"]

        try:
            # Trigger monsoon preset so telemetry has rich obstacles & regime shift
            client.post(
                f"{gw_url}/api/v1/chaos/{session_id}/presets/PRESET_BLACK_SWAN_MONSOON"
            )

            # 8a. Offline deterministic fallback over real Port 8000 HTTP
            off_r = client.post(
                f"{gw_url}/api/v1/ops/copilot/query",
                json={
                    "session_id": session_id,
                    "question": "Why is SLA dropping and what is PULSE doing?",
                    "include_baseline_comparison": True,
                },
            )
            assert off_r.status_code == 200, off_r.text
            off_obj = CopilotQueryResponse.model_validate(off_r.json())
            assert off_obj.mode == "offline_fallback"
            assert off_obj.advisory_only is True
            assert off_obj.cited_metrics.get("regime") is not None
            assert len(off_obj.recommended_actions) >= 1
            assert off_obj.raw_insight is not None
            CopilotInsight.model_validate(off_obj.raw_insight)
        finally:
            client.delete(f"{gw_url}/api/v1/engine/sessions/{session_id}")

    # 8b. Mocked google-genai async client verifying instruction, CopilotInsight schema & read-only context
    sample_insight = CopilotInsight(
        root_cause_summary="Monsoon storm clamped speed to 16.0 km/h and DS-1 stockout triggered O(1) swaps.",
        regime_analysis="Active regime RAIN_AND_STOCKOUT; PULSE maintains higher SLA vs BaselinePolicy.",
        active_obstacle_impacts=["WEATHER_STORM clamping speed<=18.0 km/h", "SKU_STOCKOUT at DS-1"],
        pulse_mitigations_active=["O(1) SKU substitution", "HIGHS Set-Partitioning MILP (k<=2)"],
        recommended_operator_actions=["P1 (Advisory): Replenish DS-1 top A-SKUs."],
        cited_metrics=[],
        safety_status="Compliant: max_speed_rain<=18.0 km/h, max_consec_work_min<=120.0 min",
        confidence_note="Grounded strictly in read-only session telemetry.",
    )
    mock_response = MagicMock()
    mock_response.parsed = None
    mock_response.text = sample_insight.model_dump_json()

    mock_generate = AsyncMock(return_value=mock_response)
    mock_genai_client = MagicMock()
    mock_genai_client.aio.models.generate_content = mock_generate

    gw_app = create_app(core_engine_url=core_url)
    gw_app.dependency_overrides[get_genai_client] = lambda: mock_genai_client

    async def _run_mocked_gemini() -> None:
        """Exercise POST /api/v1/ops/copilot/query with mocked google-genai AsyncClient."""
        async with gw_app.router.lifespan_context(gw_app):
            transport = httpx.ASGITransport(app=gw_app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test-gateway"
            ) as async_client:
                s_resp = await async_client.post(
                    "/api/v1/engine/sessions",
                    json={"mode": "HYBRID", "scenario_id": "SC-01", "seed": 2026},
                )
                assert s_resp.status_code == 200
                sid = s_resp.json()["session_id"]

                await async_client.post(
                    f"/api/v1/ops/{sid}/disruption",
                    json={"type": "RAIN", "active": True},
                )
                q_resp = await async_client.post(
                    "/api/v1/ops/copilot/query",
                    json={
                        "session_id": sid,
                        "question": "Diagnose rain impact and rider safety compliance.",
                        "include_baseline_comparison": True,
                    },
                )
                assert q_resp.status_code == 200, q_resp.text
                body = CopilotQueryResponse.model_validate(q_resp.json())
                assert body.mode == "gemini"
                assert body.model == DEFAULT_COPILOT_MODEL
                assert body.advisory_only is True
                assert body.raw_insight is not None
                CopilotInsight.model_validate(body.raw_insight)

                mock_generate.assert_awaited_once()
                call_kwargs = mock_generate.await_args.kwargs
                assert call_kwargs["model"] == DEFAULT_COPILOT_MODEL
                gen_cfg = call_kwargs["config"]
                assert gen_cfg.system_instruction == GEMINI_OPS_SYSTEM_INSTRUCTION
                assert gen_cfg.response_schema is CopilotInsight
                assert gen_cfg.response_mime_type == "application/json"
                contents = call_kwargs["contents"]
                assert "<operator_question>" in contents
                assert "<telemetry_context_json>" in contents
                assert sid in contents
                assert "RAIN_SURGE" in contents

                await async_client.delete(f"/api/v1/engine/sessions/{sid}")

    asyncio.run(_run_mocked_gemini())
