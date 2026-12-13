"""Mid-trip RIDER_BREAKDOWN rescue verification tests over standalone Port 8001 engine."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
from pathlib import Path
from typing import Iterator, List

import pytest

from engine.shared.contracts import (
    ActiveObstacle,
    ObstacleType,
    OrderStatus,
    RescueCommand,
    RiderStatus,
    RuntimeMode,
)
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


def _clean_scenario(scenario_id: str, seed: int) -> ScenarioConfig:
    """Build a clean dry scenario without pre-scheduled disruptions."""
    base = ScenarioLoader.load("SC-02")
    return base.model_copy(
        update={
            "scenario_id": scenario_id,
            "seed": seed,
            "disruptions": [],
            "obstacles": [],
        }
    )


def _wait_for_rescue_commands(
    ctrl: DualLockstepController,
    max_ticks: int = 8,
) -> List[RescueCommand]:
    """Advance ticks until Port 8001 emits at least one RescueCommand."""
    collected: List[RescueCommand] = []
    for _ in range(max_ticks):
        res = ctrl.step_ticks(1)
        plan = res.get("last_plan")
        if plan is not None and plan.rescue_commands:
            collected.extend(plan.rescue_commands)
            break
    return collected


def _verify_priority_eta_and_delivery(
    ctrl: DualLockstepController,
    cmd: RescueCommand,
    affected_order_ids: List[int],
    drain_ticks: int = 200,
) -> None:
    """Verify +15.0 priority boost, live revised ETA, and clean delivery without stranding."""
    assert ctrl.pulse_twin is not None
    assert cmd.priority_boost >= 15.0

    for oid in affected_order_ids:
        assert oid in cmd.revised_eta_min
        order_obj = ctrl.pulse_twin._orders_by_id[oid]
        assert order_obj.priority_boost >= 15.0
        assert order_obj.predicted_eta_min == pytest.approx(cmd.revised_eta_min[oid])
        assert order_obj.eta_breakdown is not None or order_obj.predicted_eta_min > 0.0

    ctrl.step_ticks(drain_ticks)

    for oid in affected_order_ids:
        order_obj = ctrl.pulse_twin._orders_by_id[oid]
        assert order_obj.status == OrderStatus.DELIVERED, (
            f"Affected order {oid} stranded in status {order_obj.status}"
        )
        assert order_obj.delivered_min is not None


def test_pre_pickup_rider_breakdown_requeued_and_delivered(core_service_url: str) -> None:
    """Pre-pickup RIDER_BREAKDOWN emits REQUEUED with +15.0 priority, revised ETA, and delivery."""
    scenario = _clean_scenario("RESCUE-PRE-PICKUP", seed=3001)
    with DualLockstepController(
        scenario=scenario,
        mode=RuntimeMode.DUAL_LOCKSTEP_AB,
        seed=3001,
        core_engine_url=core_service_url,
        timeout_sec=15.0,
    ) as ctrl:
        assert ctrl.pulse_twin is not None

        # Step until at least one rider is approaching a store pre-pickup with assigned orders
        target_rider = None
        for _ in range(120):
            ctrl.step_ticks(1)
            approaching = [
                r
                for r in ctrl.pulse_twin.riders
                if r.status == RiderStatus.APPROACHING_STORE
                and not r.has_picked_up
                and r.assigned_order_ids
            ]
            if approaching:
                target_rider = approaching[0]
                break

        assert target_rider is not None, "Failed to observe a pre-pickup APPROACHING_STORE rider"
        affected_ids = list(target_rider.assigned_order_ids)

        ctrl.inject_obstacle(
            ActiveObstacle(
                obstacle_id="test-prepickup-breakdown",
                obstacle_type=ObstacleType.RIDER_BREAKDOWN,
                start_min=ctrl.pulse_twin.sim_min,
                end_min=ctrl.pulse_twin.sim_min + 25.0,
                params={"rider_id": target_rider.rider_id, "mid_trip_only": True},
                active=True,
            )
        )

        cmds = _wait_for_rescue_commands(ctrl)
        assert cmds, "Expected RescueCommand for pre-pickup RIDER_BREAKDOWN"
        cmd = next(
            (c for c in cmds if c.incident_rider_id == target_rider.rider_id),
            cmds[0],
        )
        assert cmd.recovery_action == "REQUEUED"
        _verify_priority_eta_and_delivery(ctrl, cmd, affected_ids)


def test_post_pickup_rider_breakdown_rescue_dispatch_and_delivery(
    core_service_url: str,
) -> None:
    """Post-pickup RIDER_BREAKDOWN dispatches rescue rider/repick, updates ETA, and delivers."""
    scenario = _clean_scenario("RESCUE-POST-PICKUP", seed=3002)
    with DualLockstepController(
        scenario=scenario,
        mode=RuntimeMode.DUAL_LOCKSTEP_AB,
        seed=3002,
        core_engine_url=core_service_url,
        timeout_sec=15.0,
    ) as ctrl:
        assert ctrl.pulse_twin is not None

        # Warm up until a rider is actively delivering post-pickup
        target_rider = None
        for _ in range(120):
            ctrl.step_ticks(1)
            delivering = [
                r
                for r in ctrl.pulse_twin.riders
                if r.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH)
                and r.has_picked_up
                and r.assigned_order_ids
            ]
            if delivering:
                target_rider = delivering[0]
                break

        assert target_rider is not None, "Failed to observe a post-pickup delivering rider"
        affected_ids = list(target_rider.assigned_order_ids)

        ctrl.inject_obstacle(
            ActiveObstacle(
                obstacle_id="test-postpickup-breakdown",
                obstacle_type=ObstacleType.RIDER_BREAKDOWN,
                start_min=ctrl.pulse_twin.sim_min,
                end_min=ctrl.pulse_twin.sim_min + 25.0,
                params={"rider_id": target_rider.rider_id, "mid_trip_only": True},
                active=True,
            )
        )

        cmds = _wait_for_rescue_commands(ctrl)
        assert cmds, "Expected RescueCommand for post-pickup RIDER_BREAKDOWN"
        cmd = next(
            (c for c in cmds if c.incident_rider_id == target_rider.rider_id),
            cmds[0],
        )
        assert cmd.recovery_action in ("RESCUE_RIDER_DISPATCHED", "EXPRESS_REPICK")
        _verify_priority_eta_and_delivery(ctrl, cmd, affected_ids)


def test_post_pickup_rider_breakdown_express_repick_when_faster(
    core_service_url: str,
) -> None:
    """Post-pickup RIDER_BREAKDOWN triggers EXPRESS_REPICK when store repick beats rendezvous."""
    scenario = _clean_scenario("RESCUE-EXPRESS-REPICK", seed=3003)
    with DualLockstepController(
        scenario=scenario,
        mode=RuntimeMode.SIMULATION,
        seed=3003,
        core_engine_url=core_service_url,
        timeout_sec=15.0,
    ) as ctrl:
        assert ctrl.pulse_twin is not None

        # Warm up until a rider is actively delivering post-pickup
        target_rider = None
        for _ in range(120):
            ctrl.step_ticks(1)
            delivering = [
                r
                for r in ctrl.pulse_twin.riders
                if r.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH)
                and r.has_picked_up
                and r.assigned_order_ids
            ]
            if delivering:
                target_rider = delivering[0]
                break

        assert target_rider is not None, "Failed to observe a post-pickup delivering rider"
        affected_ids = list(target_rider.assigned_order_ids)

        # Build a snapshot where no idle rescue rider is available, so Port 8001
        # deterministically selects EXPRESS_REPICK at the nearest stocked dark store.
        snap = ctrl.pulse_twin.export_public_snapshot()
        busy_riders = [
            r.model_copy(
                update={
                    "status": (
                        r.status
                        if r.rider_id == target_rider.rider_id
                        or r.status not in (RiderStatus.IDLE, RiderStatus.REPOSITIONING)
                        else RiderStatus.ON_BREAK
                    )
                }
            )
            for r in snap.riders
        ]
        probe_snap = snap.model_copy(update={"riders": busy_riders})
        ctrl.client.solve_tick(session_id=ctrl.session_id, snapshot=probe_snap)

        resp = ctrl.client.ingest_event(
            session_id=ctrl.session_id,
            event_type="rider.incident",
            sim_min=snap.sim_min,
            payload={"rider_id": target_rider.rider_id},
        )
        raw_cmds = resp.get("rescue_commands") or []
        assert raw_cmds, "Expected EXPRESS_REPICK RescueCommand from Port 8001"
        cmd = RescueCommand.model_validate(raw_cmds[0])
        assert cmd.recovery_action == "EXPRESS_REPICK"
        assert cmd.fallback_store_id is not None

        # Apply the breakdown + EXPRESS_REPICK command on the Twin and drain to delivery
        ctrl.pulse_twin._trigger_rider_breakdown(target_rider, until_min=snap.sim_min + 25.0)
        ctrl.pulse_twin.apply_rescue_commands([cmd])
        _verify_priority_eta_and_delivery(ctrl, cmd, affected_ids)
