"""End-to-end tests for /api/v1/db/* database-aligned endpoints."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Iterator, Tuple

import httpx
import pytest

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
def two_process_urls() -> Iterator[Tuple[str, str]]:
    """Launch separate Port 8001 (core) and Port 8000 (gateway) uvicorn processes."""
    port_core = _free_port()
    port_api = _free_port()
    core_url = f"http://127.0.0.1:{port_core}"
    api_url = f"http://127.0.0.1:{port_api}"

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

    env_api = os.environ.copy()
    env_api["PYTHONUNBUFFERED"] = "1"
    env_api["CORE_ENGINE_URL"] = core_url
    proc_api = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "api.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port_api),
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=env_api,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        _wait_health(core_url)
        _wait_health(api_url)
        yield (api_url, core_url)
    finally:
        for proc in (proc_api, proc_core):
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


def test_db_master_and_run_telemetry_endpoints(
    two_process_urls: Tuple[str, str],
) -> None:
    """Verify all 12 /api/v1/db/* endpoints against live Port 8000 + 8001 services."""
    api_url, _ = two_process_urls
    with httpx.Client(base_url=api_url, timeout=15.0) as client:
        # 1. DB health & master tables
        h = client.get("/api/v1/db/health")
        assert h.status_code == 200
        assert h.json()["status"] == "ok"

        stores = client.get("/api/v1/db/dark-stores")
        assert stores.status_code == 200
        assert len(stores.json()) == 5

        skus = client.get("/api/v1/db/skus?abc_class=A&limit=10&offset=0")
        assert skus.status_code == 200
        sku_body = skus.json()
        # Live Supabase pulse.skus seeds 295 class-A SKUs; in-memory SKUGraph has 300.
        assert sku_body["total"] in (295, 300)
        assert len(sku_body["items"]) == 10
        assert all(item["abc_class"] == "A" for item in sku_body["items"])

        subs = client.get("/api/v1/db/skus/sku-milk/substitutes")
        assert subs.status_code == 200
        assert len(subs.json()) >= 1

        # 2. Create session, place order, inject obstacle, step via WS/HTTP
        sess = client.post(
            "/api/v1/engine/sessions",
            json={
                "mode": "SIMULATION",
                "scenario_id": "SC-01",
                "seed": 2026,
                "initial_sim_min": 2.0,
            },
        )
        assert sess.status_code == 200
        run_id = sess.json()["session_id"]

        obs = client.post(
            f"/api/v1/chaos/{run_id}/obstacles",
            json={
                "obstacle_type": "WEATHER_STORM",
                "duration_min": 20.0,
                "params": {"intensity_mm_hr": 25.0},
            },
        )
        assert obs.status_code == 200

        placed = client.post(
            "/api/v1/orders",
            json={
                "session_id": run_id,
                "x_km": -0.95,
                "z_km": -0.05,
                "sku_ids": ["sku-milk"],
                "basket_value_inr": 120.0,
                "accepts_substitution": True,
            },
        )
        assert placed.status_code == 200

        # 3. Query run, orders, ticks, riders, obstacles, incidents, and persist
        runs = client.get("/api/v1/db/runs")
        assert runs.status_code == 200
        assert any(r["run_id"] == run_id for r in runs.json())

        run_detail = client.get(f"/api/v1/db/runs/{run_id}")
        assert run_detail.status_code == 200
        assert len(run_detail.json()["config_sha256"]) == 64

        orders = client.get(f"/api/v1/db/runs/{run_id}/orders?limit=50")
        assert orders.status_code == 200
        assert len(orders.json()) >= 1

        ticks = client.get(f"/api/v1/db/runs/{run_id}/telemetry/ticks?limit=50")
        assert ticks.status_code == 200
        assert len(ticks.json()) >= 1

        riders = client.get(f"/api/v1/db/runs/{run_id}/telemetry/riders?limit=50")
        assert riders.status_code == 200
        assert len(riders.json()) >= 1

        db_obs = client.get(f"/api/v1/db/runs/{run_id}/obstacles")
        assert db_obs.status_code == 200
        assert len(db_obs.json()) >= 1

        incidents = client.get(f"/api/v1/db/runs/{run_id}/incidents")
        assert incidents.status_code == 200

        persisted = client.post(f"/api/v1/db/runs/{run_id}/persist")
        assert persisted.status_code == 200
        p_body = persisted.json()
        assert Path(p_body["manifest_path"]).exists()

        client.delete(f"/api/v1/engine/sessions/{run_id}")
