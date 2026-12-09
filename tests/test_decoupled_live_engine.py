"""Verification tests for decoupled standalone `pulse-core-engine` in LIVE mode."""

from __future__ import annotations

import ast
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Iterator, List

import httpx
import pytest

from engine.shared.config import OPERATING_SPEED_DRY_KMH
from engine.shared.contracts import (
    DomainEventType,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
)
from engine.shared.geo import BENGALURU_DARK_STORES, local_km_to_latlon

REPO_ROOT = Path(__file__).resolve().parent.parent


def _find_free_port() -> int:
    """Bind an ephemeral localhost TCP port and return its port number."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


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


@pytest.fixture(scope="module")
def live_core_service_url() -> Iterator[str]:
    """Launch standalone `uvicorn engine.core.service:app` with zero simulator twins."""
    port = _find_free_port()
    base_url = f"http://127.0.0.1:{port}"
    env = os.environ.copy()
    env.setdefault("PYTHONUNBUFFERED", "1")

    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "engine.core.service:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 20.0
        ready_payload = None
        while time.monotonic() < deadline:
            try:
                resp = httpx.get(f"{base_url}/health", timeout=2.0)
                if resp.status_code == 200:
                    ready_payload = resp.json()
                    if ready_payload.get("status") == "ok":
                        break
            except httpx.HTTPError:
                pass
            time.sleep(0.2)

        assert ready_payload is not None and ready_payload.get("status") == "ok", (
            f"Standalone pulse-core-engine failed to become ready at {base_url}/health"
        )
        assert ready_payload.get("service") == "pulse-core-engine"
        yield base_url
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def test_core_engine_ast_zero_simulator_or_world_imports() -> None:
    """Verify `engine/core`, `engine/shared`, and `engine/eta` have zero simulator/world imports."""
    forbidden = ("engine.simulator", "engine.world", "simpy")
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


def test_live_mode_http_orders_inventory_telemetry_quote_and_tick(
    live_core_service_url: str,
) -> None:
    """Verify standalone `pulse-core-engine` operates end-to-end in LIVE mode without simulator twins."""
    store0 = BENGALURU_DARK_STORES[0]
    order_x = store0.x_km + 0.65
    order_z = store0.z_km + 0.45
    order_lat, order_lon = local_km_to_latlon(order_x, order_z)

    riders = [
        RiderState(
            rider_id=101,
            name="LIVE-R101",
            home_store_id=store0.store_id,
            x_km=store0.x_km + 0.05,
            z_km=store0.z_km + 0.02,
            lat=store0.lat,
            lon=store0.lon,
            h3_cell=store0.h3_cell,
            status=RiderStatus.IDLE,
            current_speed_kmh=OPERATING_SPEED_DRY_KMH,
        ).model_dump(mode="json"),
        RiderState(
            rider_id=102,
            name="LIVE-R102",
            home_store_id=store0.store_id,
            x_km=store0.x_km - 0.04,
            z_km=store0.z_km + 0.03,
            lat=store0.lat,
            lon=store0.lon,
            h3_cell=store0.h3_cell,
            status=RiderStatus.IDLE,
            current_speed_kmh=OPERATING_SPEED_DRY_KMH,
        ).model_dump(mode="json"),
    ]

    with httpx.Client(base_url=live_core_service_url, timeout=10.0) as client:
        # 1. Initialize LIVE session
        init_resp = client.post(
            "/v1/engine/sessions",
            json={
                "runtime_mode": RuntimeMode.LIVE.value,
                "sim_min": 0.0,
                "clock": "07:00:00",
                "riders": riders,
            },
        )
        assert init_resp.status_code == 200, init_resp.text
        init_data = init_resp.json()
        session_id = init_data["session_id"]
        assert init_data["runtime_mode"] == RuntimeMode.LIVE.value
        assert init_data["store_count"] == len(BENGALURU_DARK_STORES)
        assert init_data["rider_count"] == 2
        assert init_data["sku_count_per_store"] == 1500

        try:
            # 2. Checkout quote before order placement
            quote_resp = client.post(
                f"/v1/engine/sessions/{session_id}/quote",
                json={
                    "order_id": 9001,
                    "lat": order_lat,
                    "lon": order_lon,
                    "sku_ids": ["sku-milk", "sku-bread"],
                    "basket_value_inr": 140.0,
                    "promised_sla_min": 10.0,
                    "sim_min": 0.25,
                },
            )
            assert quote_resp.status_code == 200, quote_resp.text
            quote_data = quote_resp.json()
            assert quote_data["total_min"] > 0.0
            assert quote_data["low_min"] <= quote_data["total_min"] <= quote_data["high_min"]
            assert quote_data["assigned_store_id"] >= 0
            assert quote_data["stockout_detected"] is False

            # 3. Ingest inventory.updated (deplete sku-milk at store 0)
            inv_resp = client.post(
                f"/v1/engine/sessions/{session_id}/events",
                json={
                    "event_type": DomainEventType.INVENTORY_UPDATED.value,
                    "sim_min": 0.5,
                    "source": "wms-pos",
                    "payload": {
                        "store_id": store0.store_id,
                        "sku_id": "sku-milk",
                        "qty": 0,
                    },
                },
            )
            assert inv_resp.status_code == 200, inv_resp.text
            inv_data = inv_resp.json()
            assert inv_data["status"] == "accepted"
            assert inv_data["event_type"] == DomainEventType.INVENTORY_UPDATED.value

            # Quote after stockout confirms live inventory reflection
            quote_after_inv = client.post(
                f"/v1/engine/sessions/{session_id}/quote",
                json={
                    "order_id": 9002,
                    "lat": order_lat,
                    "lon": order_lon,
                    "sku_ids": ["sku-milk"],
                    "accepts_substitution": True,
                    "sim_min": 0.6,
                },
            )
            assert quote_after_inv.status_code == 200, quote_after_inv.text
            q_inv_data = quote_after_inv.json()
            assert (
                q_inv_data["stockout_detected"]
                or q_inv_data["substitution_available"]
                or q_inv_data["was_failover"]
            )

            # 4. Ingest rider.telemetry (real GPS + speed update)
            telem_resp = client.post(
                f"/v1/engine/sessions/{session_id}/events",
                json={
                    "event_type": DomainEventType.RIDER_TELEMETRY.value,
                    "sim_min": 0.75,
                    "source": "rider-gps-app",
                    "payload": {
                        "rider_id": 101,
                        "lat": order_lat,
                        "lon": order_lon,
                        "speed_kmh": 15.2,
                        "status": RiderStatus.IDLE.value,
                    },
                },
            )
            assert telem_resp.status_code == 200, telem_resp.text
            assert telem_resp.json()["status"] == "accepted"

            state_resp = client.get(f"/v1/engine/sessions/{session_id}/state")
            assert state_resp.status_code == 200, state_resp.text
            state_data = state_resp.json()
            assert state_data["runtime_mode"] == RuntimeMode.LIVE.value
            assert len(state_data["h3_observed_speed_mult"]) >= 1

            # 5. Ingest real HTTP orders (order.placed)
            for oid, dx in ((5001, 0.55), (5002, 0.75)):
                o_lat, o_lon = local_km_to_latlon(store0.x_km + dx, store0.z_km + 0.35)
                order_resp = client.post(
                    f"/v1/engine/sessions/{session_id}/events",
                    json={
                        "event_type": DomainEventType.ORDER_PLACED.value,
                        "sim_min": 1.0,
                        "source": "checkout-api",
                        "payload": {
                            "order_id": oid,
                            "lat": o_lat,
                            "lon": o_lon,
                            "sku_ids": ["sku-eggs", "sku-coffee"],
                            "basket_value_inr": 260.0,
                            "promised_sla_min": 10.0,
                            "status": OrderStatus.PACKED_WAIT.value,
                        },
                    },
                )
                assert order_resp.status_code == 200, order_resp.text
                assert order_resp.json()["status"] == "accepted"

            # 6. Run optimization tick and verify DispatchPlan assignments
            tick_resp = client.post(
                f"/v1/engine/sessions/{session_id}/tick",
                json={"sim_min": 1.25, "clock": "07:01:15"},
            )
            assert tick_resp.status_code == 200, tick_resp.text
            plan = tick_resp.json()
            assert plan["session_id"] == session_id
            assert plan["sim_min"] == pytest.approx(1.25)
            assert plan["solver_latency_ms"] >= 0.0
            assert len(plan["assignments"]) >= 1
            assigned_orders = {
                oid for a in plan["assignments"] for oid in a["order_ids"]
            }
            assert assigned_orders.issubset({5001, 5002})
            assert len(assigned_orders) >= 1
        finally:
            del_resp = client.delete(f"/v1/engine/sessions/{session_id}")
            assert del_resp.status_code == 200
            assert del_resp.json()["status"] == "deleted"
