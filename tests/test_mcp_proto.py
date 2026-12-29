"""Tests for the minimal read-only Rapid Flow MCPServer prototype (mcp v2.3.0+)."""

from __future__ import annotations

import ast
import asyncio
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

import httpx
import pytest
from pydantic import ValidationError

from mcp_server import (
    TOOL_DEFINITIONS,
    TOOL_REGISTRY,
    audit_safety_compliance,
    compute_unit_economics,
    quote_checkout_eta,
    route_order_dry_run,
)
from mcp_server.server import (
    DEFAULT_MCP_PATH,
    SERVER_NAME,
    create_mcp_server,
    create_streamable_http_app,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
MCP_DIR = REPO_ROOT / "mcp_server"
EXPECTED_TOOLS = {
    "quote_checkout_eta",
    "compute_unit_economics",
    "audit_safety_compliance",
    "route_order_dry_run",
}


# ---------------------------------------------------------------------------
# 1. Pure Tool Behavior & Determinism (Read-Only)
# ---------------------------------------------------------------------------


def test_quote_checkout_eta_dry_vs_rain_and_backlog() -> None:
    """Verify ETA increases under rain/backlog and emits valid conformal bands."""
    dry = quote_checkout_eta(
        store_id=0,
        distance_km=1.2,
        is_raining=False,
        queue_backlog=2,
        available_riders=8,
    )
    rain_busy = quote_checkout_eta(
        store_id=0,
        distance_km=1.2,
        is_raining=True,
        queue_backlog=12,
        available_riders=4,
        gate_gridlock_min=2.0,
    )

    assert dry["read_only"] is True
    assert dry["store_code"] == "DS-1"
    assert dry["eta_low_min"] <= dry["eta_point_min"] <= dry["eta_high_min"]
    assert dry["conformal_band_width_min"] > 0.0
    assert set(dry["stages"].keys()) == {
        "pick_queue_min",
        "pick_pack_min",
        "rider_sync_min",
        "transit_min",
        "handover_min",
        "residual_adjust_min",
    }

    assert rain_busy["eta_point_min"] > dry["eta_point_min"]
    assert rain_busy["stages"]["transit_min"] > dry["stages"]["transit_min"]
    assert rain_busy["stages"]["pick_queue_min"] > dry["stages"]["pick_queue_min"]
    assert rain_busy["stages"]["handover_min"] > dry["stages"]["handover_min"]
    assert rain_busy["flex_nudge_available"] is True

    # Idempotence / zero state mutation check
    dry_repeat = quote_checkout_eta(
        store_id=0,
        distance_km=1.2,
        is_raining=False,
        queue_backlog=2,
        available_riders=8,
    )
    assert dry_repeat == dry


def test_compute_unit_economics_cfo_pnl() -> None:
    """Verify CFO unit economics produces honest positive delta, dead-km, and CO2."""
    res_full = compute_unit_economics(
        orders_per_store_per_day=650.0,
        stores_count=5,
        realized_capture_pct=100.0,
        aov_inr=380.0,
        sla_penalty_inr=25.0,
        provenance="synthetic_benchmark",
    )
    res_half = compute_unit_economics(
        orders_per_store_per_day=650.0,
        stores_count=5,
        realized_capture_pct=50.0,
        aov_inr=380.0,
        sla_penalty_inr=25.0,
        provenance="uploaded_replay",
    )

    assert res_full["read_only"] is True
    assert res_full["provenance"] == "synthetic_benchmark"
    assert res_half["provenance"] == "uploaded_replay"
    assert res_full["calculator_source"] == "engine.evaluation.unit_economics.compute_cfo_pnl"

    assert res_full["monthly_lift_network_inr"] > 0.0
    assert res_full["annual_lift_network_inr"] == pytest.approx(
        res_full["monthly_lift_network_inr"] * 12.0, rel=1e-3
    )
    assert res_full["dead_km_saved_per_store_month"] > 0.0
    assert res_full["co2_kg_saved_network_year"] > 0.0
    assert res_half["monthly_lift_network_inr"] == pytest.approx(
        res_full["monthly_lift_network_inr"] * 0.5, rel=1e-2
    )


def test_audit_safety_compliance_pass_and_violations() -> None:
    """Verify safety invariant audit passes compliant metrics and flags violations."""
    ok = audit_safety_compliance(
        max_consec_work_min=112.0,
        break_durations_min=[15.0, 20.0],
        max_batch_dry=3,
        max_batch_rain=2,
        max_basket_weight_kg=6.5,
        max_speed_dry_kmh=26.5,
        max_speed_rain_kmh=16.5,
        rider_delivery_counts=[20, 21, 19, 22, 20],
        p99_dispatch_latency_ms=145.0,
        eta_mae_min=1.6,
    )
    assert ok["read_only"] is True
    assert ok["passed"] is True
    assert ok["violations"] == []
    assert ok["gini_fairness"] < 0.1
    assert ok["gini_source"] == "computed_from_rider_delivery_counts"

    bad = audit_safety_compliance(
        max_consec_work_min=135.0,
        break_durations_min=[10.0],
        max_batch_dry=4,
        max_batch_rain=3,
        max_basket_weight_kg=10.5,
        bulky_items_in_crisis=2,
        max_speed_dry_kmh=31.0,
        max_speed_rain_kmh=21.0,
        rider_delivery_counts=[1, 1, 1, 50],
        eta_mae_min=2.8,
    )
    assert bad["passed"] is False
    assert not bad["checks"]["consec_work"]
    assert not bad["checks"]["mandatory_breaks"]
    assert not bad["checks"]["batch_dry"]
    assert not bad["checks"]["batch_rain"]
    assert not bad["checks"]["weight_limit"]
    assert not bad["checks"]["bulky_crisis_limit"]
    assert not bad["checks"]["speed_dry"]
    assert not bad["checks"]["speed_rain"]
    assert not bad["checks"]["gini_fairness"]
    assert not bad["checks"]["eta_mae"]
    assert len(bad["violations"]) >= 9


def test_route_order_dry_run_normal_and_outage_failover() -> None:
    """Verify dry-run router scores all 5 stores and fails over cleanly on outage."""
    normal = route_order_dry_run(lat=12.9352, lon=77.6245, is_raining=False)
    assert normal["read_only"] is True
    assert len(normal["candidates"]) == 5
    assert normal["selected_store_id"] == 0  # DS-1 Koramangala nearest
    assert normal["was_failover"] is False
    assert sum(1 for c in normal["candidates"] if c["selected"]) == 1

    outage = route_order_dry_run(
        lat=12.9352,
        lon=77.6245,
        is_raining=True,
        regime="CRISIS_OVERLOAD",
        outage_store_ids=[0],
        basket_weight_kg=9.5,
    )
    assert outage["selected_store_id"] != 0
    assert outage["selected_store_id"] >= 0
    assert outage["was_failover"] is True
    assert outage["bulky_throttled"] is True
    assert outage["reason"] == "immediate_failover_store_picker_outage"

    # Original normal call remains completely unaffected (zero mutation)
    repeat = route_order_dry_run(lat=12.9352, lon=77.6245, is_raining=False)
    assert repeat["selected_store_id"] == 0
    assert repeat["was_failover"] is False


# ---------------------------------------------------------------------------
# 2. Input Validation & Isolation Guardrails
# ---------------------------------------------------------------------------


def test_tool_input_validation_errors() -> None:
    """Verify Pydantic validation rejects out-of-range and unknown inputs."""
    with pytest.raises(ValidationError):
        quote_checkout_eta(store_id=99)
    with pytest.raises(ValidationError):
        quote_checkout_eta(distance_km=0.0)
    with pytest.raises(ValidationError):
        compute_unit_economics(realized_capture_pct=120.0)
    with pytest.raises(ValidationError):
        audit_safety_compliance(max_consec_work_min=-5.0)
    with pytest.raises(ValidationError):
        audit_safety_compliance(break_durations_min=[-1.0])
    with pytest.raises(ValidationError):
        route_order_dry_run(regime="NOT_A_REAL_REGIME")


def test_mcp_server_isolation_and_no_deprecated_features() -> None:
    """Verify AST isolation: no simulator/world imports, no FastMCP, no Sampling/Roots/Logging."""
    assert set(TOOL_REGISTRY.keys()) == EXPECTED_TOOLS
    assert {t["name"] for t in TOOL_DEFINITIONS} == EXPECTED_TOOLS

    forbidden_imports = (
        "engine.simulator",
        "engine.world",
        "mcp.server.fastmcp",
    )
    for py_file in sorted(MCP_DIR.rglob("*.py")):
        source = py_file.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    for bad in forbidden_imports:
                        assert not (
                            alias.name == bad or alias.name.startswith(f"{bad}.")
                        ), f"Forbidden import {alias.name} in {py_file}"
            elif isinstance(node, ast.ImportFrom) and node.module:
                for bad in forbidden_imports:
                    assert not (
                        node.module == bad or node.module.startswith(f"{bad}.")
                    ), f"Forbidden import from {node.module} in {py_file}"

        # No deprecated or deferred MCP primitive calls in executable AST nodes
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                call_name = ""
                if isinstance(node.func, ast.Name):
                    call_name = node.func.id
                elif isinstance(node.func, ast.Attribute):
                    call_name = node.func.attr
                assert call_name not in {
                    "FastMCP",
                    "create_message",
                    "list_roots",
                    "send_log_message",
                    "create_task",
                }, f"Forbidden deprecated/deferred call {call_name} in {py_file}"
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                assert "io.modelcontextprotocol/tasks" not in node.value or (
                    py_file.name == "server.py" and node is tree.body[0].value
                )


# ---------------------------------------------------------------------------
# 3. Live MCPServer Registration & Stateless Streamable HTTP Transport
# ---------------------------------------------------------------------------


def test_mcp_server_registration_and_annotations() -> None:
    """Verify live MCPServer registers all 4 read-only tools with ToolAnnotations."""
    server = create_mcp_server()
    assert server.name == SERVER_NAME

    tools = asyncio.run(server.list_tools())
    names = {tool.name for tool in tools}
    assert names == EXPECTED_TOOLS

    for tool in tools:
        assert tool.annotations is not None
        dumped = tool.annotations.model_dump(by_alias=True)
        assert dumped["readOnlyHint"] is True
        assert dumped["destructiveHint"] is False
        assert dumped["idempotentHint"] is True
        assert dumped["openWorldHint"] is False

    # Call a tool directly via MCPServer.call_tool
    result = asyncio.run(
        server.call_tool(
            "quote_checkout_eta",
            {"store_id": 0, "distance_km": 1.1, "is_raining": False, "queue_backlog": 3},
        )
    )
    assert result is not None


def test_stateless_streamable_http_app_jsonrpc_roundtrip() -> None:
    """Verify stateless Streamable HTTP ASGI app handles initialize, tools/list, and tools/call."""
    app = create_streamable_http_app(streamable_http_path=DEFAULT_MCP_PATH)
    route_paths = {getattr(route, "path", None) for route in app.routes}
    assert DEFAULT_MCP_PATH in route_paths

    async def _run_roundtrip() -> List[Dict[str, Any]]:
        headers = {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
        }
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://127.0.0.1:8080"
            ) as client:
                init_resp = await client.post(
                    DEFAULT_MCP_PATH,
                    headers=headers,
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {
                            "protocolVersion": "2025-03-26",
                            "capabilities": {},
                            "clientInfo": {"name": "pytest-mcp-client", "version": "1.0.0"},
                        },
                    },
                )
                assert init_resp.status_code == 200, init_resp.text
                # Stateless mode must NOT require a session header
                list_resp = await client.post(
                    DEFAULT_MCP_PATH,
                    headers=headers,
                    json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                )
                assert list_resp.status_code == 200, list_resp.text
                list_body = list_resp.json()
                call_resp = await client.post(
                    DEFAULT_MCP_PATH,
                    headers=headers,
                    json={
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "audit_safety_compliance",
                            "arguments": {
                                "max_consec_work_min": 100.0,
                                "max_batch_rain": 2,
                                "rider_delivery_counts": [10, 10, 10, 10],
                            },
                        },
                    },
                )
                assert call_resp.status_code == 200, call_resp.text
                call_body = call_resp.json()
                return [init_resp.json(), list_body, call_body]

    init_body, list_body, call_body = asyncio.run(_run_roundtrip())
    assert init_body["result"]["serverInfo"]["name"] == SERVER_NAME
    tool_names = {t["name"] for t in list_body["result"]["tools"]}
    assert tool_names == EXPECTED_TOOLS
    assert call_body["result"]["isError"] is False


def test_cli_help_supports_stdio_and_http() -> None:
    """Verify CLI exposes --transport stdio | http cleanly."""
    proc = subprocess.run(
        [sys.executable, "-m", "mcp_server.server", "--help"],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    assert "--transport" in proc.stdout
    assert "stdio" in proc.stdout
    assert "http" in proc.stdout
