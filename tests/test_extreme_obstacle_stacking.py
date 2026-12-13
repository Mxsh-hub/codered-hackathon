"""Extreme chaos obstacle-stacking verification tests over standalone Port 8001 engine."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
from pathlib import Path
from typing import Iterator

import pytest

from engine.evaluation import compute_kpis, verify_safety_audit
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
)
from engine.shared.contracts import RuntimeMode
from engine.simulator.lockstep import CoreEngineHttpClient, DualLockstepController
from engine.simulator.twin import ScenarioConfig, ScenarioLoader

REPO_ROOT = Path(__file__).resolve().parent.parent


def _find_free_port() -> int:
    """Bind an ephemeral TCP port on localhost and return its port number."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture(scope="module")
def core_service_url() -> Iterator[str]:
    """Start standalone engine.core.service:app uvicorn process on a free local port."""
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
        with CoreEngineHttpClient(base_url=base_url, timeout_sec=15.0) as client:
            health = client.wait_until_ready(timeout_sec=20.0, poll_interval_sec=0.2)
            assert health.get("status") == "ok"
        yield base_url
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def _build_peak_window_scenario(
    scenario_id: str,
    seed: int,
    demand_scale: float = 1.05,
) -> ScenarioConfig:
    """Create a peak-hour Bengaluru scenario starting at 18:00 (evening rush)."""
    base = ScenarioLoader.load("SC-02")
    return base.model_copy(
        update={
            "scenario_id": scenario_id,
            "seed": seed,
            "start_hour": 18,
            "duration_min": 120.0,
            "demand_scale": demand_scale,
            "disruptions": [],
            "obstacles": [],
        }
    )


def _assert_extreme_chaos_superiority_and_safety(
    ctrl: DualLockstepController,
    preset_name: str,
) -> None:
    """Assert <2000ms latency, zero deadlocks, zero safety violations, and PULSE superiority."""
    assert ctrl.pulse_twin is not None
    assert ctrl.baseline_twin is not None

    pk = compute_kpis(ctrl.pulse_twin)
    bk = compute_kpis(ctrl.baseline_twin)
    ps = verify_safety_audit(pk, enforce_eta_mae=False)
    bs = verify_safety_audit(bk, enforce_eta_mae=False)

    # 1. Solve latency & deadlock checks
    assert pk.p99_dispatch_latency_ms < 2000.0, (
        f"{preset_name}: p99_dispatch_latency_ms={pk.p99_dispatch_latency_ms:.2f} >= 2000ms"
    )
    assert pk.completed_orders > 0, f"{preset_name}: zero orders completed (deadlock)"
    assert pk.cancelled_orders == 0, (
        f"{preset_name}: unexpected cancelled orders in PULSE: {pk.cancelled_orders}"
    )

    # 2. Zero safety or mandatory break violations
    assert ps.passed, f"{preset_name} PULSE safety violations: {ps.violations}"
    assert bs.passed, f"{preset_name} Baseline safety violations: {bs.violations}"
    assert pk.max_speed_dry_kmh <= MAX_SPEED_DRY_KMH + 1e-6
    assert pk.max_speed_rain_kmh <= MAX_SPEED_RAIN_KMH + 1e-6
    assert pk.max_consec_work_min <= MAX_CONTINUOUS_WORK_MIN + 1e-6
    assert all(b >= MANDATORY_BREAK_MIN - 1e-6 for b in pk.break_durations_min)
    assert pk.max_batch_dry <= MAX_BATCH_DRY
    assert pk.max_batch_rain <= MAX_BATCH_RAIN

    # 3. Strict SLA and average delivery superiority over BaselinePolicy
    assert pk.within_sla_pct > bk.within_sla_pct, (
        f"{preset_name}: expected PULSE SLA ({pk.within_sla_pct:.2f}%) > "
        f"Baseline ({bk.within_sla_pct:.2f}%)"
    )
    assert pk.avg_delivery_min < bk.avg_delivery_min, (
        f"{preset_name}: expected PULSE avg_delivery ({pk.avg_delivery_min:.2f}m) < "
        f"Baseline ({bk.avg_delivery_min:.2f}m)"
    )
    assert pk.cost_per_order_inr <= bk.cost_per_order_inr, (
        f"{preset_name}: expected PULSE cost ({pk.cost_per_order_inr:.2f}) <= "
        f"Baseline ({bk.cost_per_order_inr:.2f})"
    )


def test_black_swan_monsoon_peak_stacking(core_service_url: str) -> None:
    """Run PRESET_BLACK_SWAN_MONSOON over evening peak via DUAL_LOCKSTEP_AB."""
    scenario = _build_peak_window_scenario("PEAK-BLACK-SWAN", seed=2028, demand_scale=1.05)
    with DualLockstepController(
        scenario=scenario,
        mode=RuntimeMode.DUAL_LOCKSTEP_AB,
        seed=2028,
        core_engine_url=core_service_url,
        timeout_sec=15.0,
    ) as ctrl:
        # Warm up 10 sim minutes into evening peak, then trigger Black Swan Monsoon
        ctrl.step_ticks(40)
        applied = ctrl.apply_preset(
            "PRESET_BLACK_SWAN_MONSOON",
            start_min=ctrl.pulse_twin.sim_min,
            duration_min=45.0,
        )
        assert len(applied) == 4
        # Step through the 45-min storm + 25-min recovery drain
        ctrl.step_ticks(280)
        _assert_extreme_chaos_superiority_and_safety(ctrl, "PRESET_BLACK_SWAN_MONSOON")


def test_fleet_strike_40_peak_stacking(core_service_url: str) -> None:
    """Run PRESET_FLEET_STRIKE_40 over evening peak via DUAL_LOCKSTEP_AB."""
    scenario = _build_peak_window_scenario("PEAK-FLEET-STRIKE-40", seed=2029, demand_scale=1.08)
    with DualLockstepController(
        scenario=scenario,
        mode=RuntimeMode.DUAL_LOCKSTEP_AB,
        seed=2029,
        core_engine_url=core_service_url,
        timeout_sec=15.0,
    ) as ctrl:
        # Warm up 10 sim minutes into evening peak, then trigger 40% city-wide fleet strike
        ctrl.step_ticks(40)
        applied = ctrl.apply_preset(
            "PRESET_FLEET_STRIKE_40",
            start_min=ctrl.pulse_twin.sim_min,
            duration_min=45.0,
        )
        assert len(applied) == 1
        # Step through the 45-min strike + 25-min recovery drain
        ctrl.step_ticks(280)
        _assert_extreme_chaos_superiority_and_safety(ctrl, "PRESET_FLEET_STRIKE_40")
