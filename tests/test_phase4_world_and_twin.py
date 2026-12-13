"""Phase 4 verification tests for Stochastic World Twin, Obstacles, Lockstep, and Evaluation."""

from __future__ import annotations

import ast
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Iterator, List

import pyarrow.parquet as pq
import pytest

from engine.evaluation import (
    compute_kpis,
    export_run_artifacts,
    verify_safety_audit,
)
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
)
from engine.shared.contracts import (
    ActiveObstacle,
    ObstacleType,
    OrderStatus,
    RiderStatus,
    RuntimeMode,
)
from engine.shared.geo import BENGALURU_DARK_STORES, cell_neighbors, cluster_h3_grid
from engine.simulator import BaselinePolicy, SimPyWorldTwin
from engine.simulator.lockstep import CoreEngineHttpClient, DualLockstepController
from engine.world import (
    CHAOS_PRESETS,
    ObstacleOrchestrator,
    StochasticFluctuationField,
    build_chaos_preset,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
PORT_8001_URL = "http://127.0.0.1:8001"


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
def core_service_proc() -> Iterator[str]:
    """Start standalone Port 8001 uvicorn microservice for two-process lockstep tests."""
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
            "8001",
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        with CoreEngineHttpClient(base_url=PORT_8001_URL, timeout_sec=10.0) as client:
            health = client.wait_until_ready(timeout_sec=20.0, poll_interval_sec=0.2)
            assert health.get("status") == "ok"
        yield PORT_8001_URL
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


# ---------------------------------------------------------------------------
# 1. Architectural AST Isolation & Code Quality Audit
# ---------------------------------------------------------------------------
def test_ast_isolation_and_phase4_docstrings() -> None:
    """Verify zero simulator/world imports in core/shared/eta and complete Phase 4 docstrings."""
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

    audit_files = (
        sorted((REPO_ROOT / "engine" / "world").glob("*.py"))
        + sorted((REPO_ROOT / "engine" / "simulator").glob("*.py"))
        + sorted((REPO_ROOT / "engine" / "evaluation").glob("*.py"))
        + [REPO_ROOT / "engine" / "core" / "service.py"]
    )
    missing_docstrings: List[str] = []
    for py_file in audit_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        if not ast.get_docstring(tree):
            missing_docstrings.append(f"{py_file}: <module>")
        for node in ast.walk(tree):
            if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                if not ast.get_docstring(node):
                    missing_docstrings.append(f"{py_file}:{node.lineno} {node.name}")
    assert not missing_docstrings, f"Missing docstrings: {missing_docstrings}"


# ---------------------------------------------------------------------------
# 2. StochasticFluctuationField & CRN Stream Isolation
# ---------------------------------------------------------------------------
def test_fluctuation_field_determinism_and_crn_isolation() -> None:
    """Fixed seed reproduces identical draws and rng_obstacles never perturbs other streams."""
    cells = cluster_h3_grid()
    f1 = StochasticFluctuationField(h3_cells=cells, seed=2026)
    f2 = StochasticFluctuationField(h3_cells=cells, seed=2026)

    # Trigger obstacle-scoped draws on f2 ONLY before baseline simulation draws
    drop_ids = f2.sample_obstacle_dropout_ids(list(range(1, 51)), dropout_pct=40.0)
    brk_ids = f2.sample_obstacle_breakdown_riders(list(range(1, 51)), count=3)
    assert len(drop_ids) == 20
    assert len(brk_ids) == 3

    for m in range(15):
        ou1 = f1.step_minute(tod_min=float(415 + m))
        ou2 = f2.step_minute(tod_min=float(415 + m))
        assert ou1 == ou2
        assert all(0.45 <= v <= 1.15 for v in ou1.values())

        cell = cells[m % len(cells)]
        assert f1.record_order_arrival(cell) == f2.record_order_arrival(cell)
        assert f1.demand_multiplier_for_cell(cell) == f2.demand_multiplier_for_cell(cell)
        assert f1.sample_minute_arrivals(2.4, h3_cell=cell) == f2.sample_minute_arrivals(
            2.4, h3_cell=cell
        )
        assert f1.sample_noisy_gps_speed(23.5) == f2.sample_noisy_gps_speed(23.5)
        assert f1.sample_basket_order_profile(m % 5, tod_min=float(415 + m)) == (
            f2.sample_basket_order_profile(m % 5, tod_min=float(415 + m))
        )
        assert f1.sample_pick_duration_min(4, tod_min=float(415 + m)) == (
            f2.sample_pick_duration_min(4, tod_min=float(415 + m))
        )
        assert f1.sample_handover_min(is_gated_society=True) == (
            f2.sample_handover_min(is_gated_society=True)
        )
        assert f1.sample_restock_arrival_min(420.0) == f2.sample_restock_arrival_min(420.0)
        assert f1.sample_rider_login_jitter_min(8.0) == f2.sample_rider_login_jitter_min(8.0)

        brk1 = f1.sample_stochastic_break_min(MANDATORY_BREAK_MIN)
        brk2 = f2.sample_stochastic_break_min(MANDATORY_BREAK_MIN)
        assert brk1 == brk2 and brk1 >= MANDATORY_BREAK_MIN

    # Verify -15% shift handover dip window (e.g. 420-430)
    assert f1.picker_throughput_multiplier(425.0) == pytest.approx(0.85)
    assert f1.picker_throughput_multiplier(300.0) == pytest.approx(1.0)


# ---------------------------------------------------------------------------
# 3. ObstacleOrchestrator: 10 Types, 4 Presets, Physics Bounds, YAML Replay
# ---------------------------------------------------------------------------
def test_obstacle_orchestrator_all_10_types_4_presets_bounds_and_yaml(
    tmp_path: Path,
) -> None:
    """Verify all 10 obstacle types, 4 chaos presets, strict bounds, and YAML round-trip."""
    ds0_cell = BENGALURU_DARK_STORES[0].h3_cell
    water_cells = list(cell_neighbors(BENGALURU_DARK_STORES[4].h3_cell, k=1))

    orch = ObstacleOrchestrator()
    # Inject all 10 obstacle types simultaneously
    ten_obstacles = [
        ActiveObstacle(
            obstacle_id="obs-stockout",
            obstacle_type=ObstacleType.SKU_STOCKOUT,
            start_min=100.0,
            end_min=200.0,
            params={"store_ids": [0], "depletion_pct": 50.0, "affected_order_share": 0.5},
        ),
        ActiveObstacle(
            obstacle_id="obs-fleet",
            obstacle_type=ObstacleType.FLEET_SHORTAGE,
            start_min=100.0,
            end_min=200.0,
            params={"dropout_pct": 80.0, "scope": "city"},
        ),
        ActiveObstacle(
            obstacle_id="obs-weather",
            obstacle_type=ObstacleType.WEATHER_STORM,
            start_min=100.0,
            end_min=200.0,
            params={"intensity_mm_hr": 50.0, "speed_cap_kmh": 15.0, "demand_multiplier": 2.4},
        ),
        ActiveObstacle(
            obstacle_id="obs-waterlog",
            obstacle_type=ObstacleType.ROAD_WATERLOGGING,
            start_min=100.0,
            end_min=200.0,
            params={"h3_cells": water_cells, "speed_cap_kmh": 2.0, "speed_mult": 0.2},
        ),
        ActiveObstacle(
            obstacle_id="obs-surge",
            obstacle_type=ObstacleType.FLASH_DEMAND_SURGE,
            start_min=100.0,
            end_min=200.0,
            params={"multiplier": 4.0},
        ),
        ActiveObstacle(
            obstacle_id="obs-picker",
            obstacle_type=ObstacleType.STORE_PICKER_OUTAGE,
            start_min=100.0,
            end_min=200.0,
            params={"store_ids": [1], "capacity_loss_pct": 50.0},
        ),
        ActiveObstacle(
            obstacle_id="obs-breakdown",
            obstacle_type=ObstacleType.RIDER_BREAKDOWN,
            start_min=100.0,
            end_min=200.0,
            params={"rider_id": 7, "mid_trip_only": True},
        ),
        ActiveObstacle(
            obstacle_id="obs-restock",
            obstacle_type=ObstacleType.RESTOCK_VAN_DELAY,
            start_min=100.0,
            end_min=200.0,
            params={"store_ids": [0], "delay_min": 300.0},
        ),
        ActiveObstacle(
            obstacle_id="obs-gridlock",
            obstacle_type=ObstacleType.GATE_GRIDLOCK,
            start_min=100.0,
            end_min=200.0,
            params={"h3_cells": [ds0_cell], "extra_handover_min": 25.0},
        ),
        ActiveObstacle(
            obstacle_id="obs-fatigue",
            obstacle_type=ObstacleType.FLEET_FATIGUE_WAVE,
            start_min=100.0,
            end_min=200.0,
            params={"preloaded_work_min": 140.0, "affected_pct": 35.0},
        ),
    ]
    for obs in ten_obstacles:
        orch.upsert(obs)
    assert len({o.obstacle_type for o in orch.active_at(120.0)}) == 10

    # Strict composition bounds
    dry_speed, dry_rain = orch.effective_speed_cap(50.0, ds0_cell, base_speed=35.0, ou_mult=1.15)
    assert not dry_rain and dry_speed <= MAX_SPEED_DRY_KMH

    rain_speed, is_rain = orch.effective_speed_cap(120.0, ds0_cell, base_speed=35.0, ou_mult=1.15)
    assert is_rain and 5.0 <= rain_speed <= MAX_SPEED_RAIN_KMH

    wl_speed, wl_rain = orch.effective_speed_cap(
        120.0, water_cells[0], base_speed=20.0, ou_mult=0.45
    )
    assert wl_rain and wl_speed >= 5.0 and wl_speed <= MAX_SPEED_RAIN_KMH

    assert orch.effective_demand_multiplier(120.0, h3_cell=ds0_cell, store_id=0) == pytest.approx(5.0)
    assert orch.effective_fleet_dropout_pct(120.0) <= 65.0
    assert orch.effective_picker_capacity(120.0, store_id=1, base_pickers=8) == (4, False)
    assert orch.effective_handover_extra_min(120.0, ds0_cell) <= 10.0
    assert orch.effective_restock_delay_min(120.0, store_id=0) <= 240.0
    assert len(orch.effective_stockout_targets(120.0, store_id=0)) == 1
    assert len(orch.pending_breakdowns(120.0, consume=True)) == 1
    assert len(orch.pending_breakdowns(120.0, consume=False)) == 0
    waves = orch.fatigue_wave_targets(120.0, consume=True)
    assert len(waves) == 1 and waves[0].preloaded_work_min <= 110.0

    # Live patch & YAML round-trip
    orch.patch_obstacle("obs-gridlock", severity=0.5)
    yaml_path = tmp_path / "chaos_replay.yaml"
    yaml_text = orch.export_obstacles_yaml(scenario_id="AUDIT-REPLAY", seed=2026, path=yaml_path)
    assert yaml_path.is_file()
    reloaded = ObstacleOrchestrator()
    reloaded.import_obstacles_yaml(yaml_path, replace=True)
    assert reloaded.export_obstacles_yaml(scenario_id="AUDIT-REPLAY", seed=2026) == yaml_text

    # All 4 chaos presets
    expected_presets = {
        "PRESET_CASCADING_STOCKOUT",
        "PRESET_FLEET_STRIKE_40",
        "PRESET_BLACK_SWAN_MONSOON",
        "PRESET_DS1_TOTAL_SHUTDOWN",
    }
    assert set(CHAOS_PRESETS.keys()) == expected_presets
    for pname in sorted(expected_presets):
        built = build_chaos_preset(pname, start_min=300.0, duration_min=45.0)
        assert built, f"Preset {pname} produced no obstacles"
        p_orch = ObstacleOrchestrator()
        p_orch.apply_preset(pname, start_min=300.0, duration_min=45.0)
        assert len(p_orch.active_at(310.0)) == len(built)


def test_twin_zero_ground_truth_leakage() -> None:
    """Twin.export_public_snapshot() never leaks h3_congestion or future obstacles."""
    twin = SimPyWorldTwin(scenario="SC-01", seed=2026, policy=BaselinePolicy())
    twin.step_tick()
    snap = twin.export_public_snapshot()
    # Future SC-01 disruptions (start_min=690/705) must not appear at sim_min=0.25
    assert snap.active_obstacles == []
    # Private ground-truth OU congestion map must remain strictly distinct from public snapshot
    assert "h3_congestion" not in snap.model_dump()
    assert snap.h3_observed_speed_mult != twin.fluctuations.h3_congestion


# ---------------------------------------------------------------------------
# 4. Live Port 8001 Two-Process Full-Day SC-01, Black Swan & Rescue E2E
# ---------------------------------------------------------------------------
def test_live_port8001_full_day_sc01_ab_and_parquet_export(
    core_service_proc: str, tmp_path: Path
) -> None:
    """Run full-day SC-01 DUAL_LOCKSTEP_AB over Port 8001 and verify KPIs, safety, and Parquet."""
    with DualLockstepController(
        scenario="SC-01",
        mode=RuntimeMode.DUAL_LOCKSTEP_AB,
        seed=2026,
        core_engine_url=core_service_proc,
        timeout_sec=15.0,
    ) as ctrl:
        result = ctrl.run_full_day(drain_min=25.0)
        assert ctrl.pulse_twin is not None
        assert result.pulse_kpis is not None
        assert result.baseline_kpis is not None
        assert result.pulse_safety is not None
        assert result.baseline_safety is not None

        pk = result.pulse_kpis
        bk = result.baseline_kpis

        # PULSE superiority assertions
        deliv_gain = (bk.avg_delivery_min - pk.avg_delivery_min) / max(0.1, bk.avg_delivery_min)
        sla_rel_gain = (pk.within_sla_pct - bk.within_sla_pct) / max(1.0, bk.within_sla_pct)
        assert deliv_gain >= 0.15 or sla_rel_gain >= 0.20, (
            f"Expected >=15% delivery drop or >=20% rel SLA gain, got deliv={deliv_gain:.3f}, sla={sla_rel_gain:.3f}"
        )
        assert pk.cost_per_order_inr <= bk.cost_per_order_inr
        assert pk.cancelled_orders == 0
        assert bk.cancelled_orders > 0
        assert pk.eta_mae_min < 2.0
        assert pk.p99_dispatch_latency_ms < 2000.0

        # 100% Safety audit pass on both systems
        assert result.pulse_safety.passed, f"PULSE safety violations: {result.pulse_safety.violations}"
        assert result.baseline_safety.passed, (
            f"Baseline safety violations: {result.baseline_safety.violations}"
        )
        assert pk.max_speed_dry_kmh <= MAX_SPEED_DRY_KMH
        assert pk.max_speed_rain_kmh <= MAX_SPEED_RAIN_KMH
        assert pk.max_consec_work_min <= MAX_CONTINUOUS_WORK_MIN
        assert all(b >= MANDATORY_BREAK_MIN - 1e-6 for b in pk.break_durations_min)
        assert pk.max_batch_dry <= MAX_BATCH_DRY
        assert pk.max_batch_rain <= MAX_BATCH_RAIN

        # Export Parquet artifacts + SHA-256 manifest.json
        artifact_dir = tmp_path / "sc01_artifacts"
        written = export_run_artifacts(ctrl.pulse_twin, pk, artifact_dir, enforce_eta_mae=True)
        for expected_name in (
            "orders.parquet",
            "rider_safety_ticks.parquet",
            "solver_latency.parquet",
            "manifest.json",
        ):
            assert expected_name in written
            assert Path(written[expected_name]).is_file()

        manifest_path = Path(written["manifest.json"])
        run_dir = manifest_path.parent
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        assert manifest["safety_audit"]["passed"] is True
        for fname, digest in manifest["files"].items():
            fpath = run_dir / fname
            assert fpath.is_file()
            assert str(fpath) == written[fname]
            actual_sha = hashlib.sha256(fpath.read_bytes()).hexdigest()
            assert actual_sha == digest
            if fname.endswith(".parquet"):
                table = pq.read_table(fpath)
                assert table.num_rows > 0


def test_live_port8001_black_swan_monsoon_and_mid_trip_rescue(
    core_service_proc: str,
) -> None:
    """Verify PRESET_BLACK_SWAN_MONSOON stress safety and mid-trip RIDER_BREAKDOWN rescue via Port 8001."""
    with DualLockstepController(
        scenario="SC-02",
        mode=RuntimeMode.DUAL_LOCKSTEP_AB,
        seed=2027,
        core_engine_url=core_service_proc,
        timeout_sec=15.0,
    ) as ctrl:
        assert ctrl.pulse_twin is not None
        assert ctrl.baseline_twin is not None

        # Warm up for 20 sim minutes so orders & active deliveries exist
        ctrl.step_ticks(80)

        # Inject mid-trip RIDER_BREAKDOWN on an active post-pickup rider
        mid_riders = [
            r
            for r in ctrl.pulse_twin.riders
            if r.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH)
            and r.has_picked_up
            and r.assigned_order_ids
        ]
        assert mid_riders, "Expected at least one post-pickup mid-trip rider at sim_min=20.0"
        target_rider = mid_riders[0]
        rescued_order_ids = list(target_rider.assigned_order_ids)

        ctrl.inject_obstacle(
            ActiveObstacle(
                obstacle_id="phase4-midtrip-breakdown",
                obstacle_type=ObstacleType.RIDER_BREAKDOWN,
                start_min=ctrl.pulse_twin.sim_min,
                end_min=ctrl.pulse_twin.sim_min + 25.0,
                params={"rider_id": target_rider.rider_id, "mid_trip_only": True},
                active=True,
            )
        )

        # Trigger rescue through the Port 8001 lockstep tick loop
        rescue_cmds = []
        for _ in range(4):
            step_res = ctrl.step_ticks(1)
            plan = step_res["last_plan"]
            if plan is not None and plan.rescue_commands:
                rescue_cmds.extend(plan.rescue_commands)
                break
        assert rescue_cmds, "Port 8001 lockstep loop did not emit RescueCommand on RIDER_BREAKDOWN"
        assert rescue_cmds[0].recovery_action in ("RESCUE_RIDER_DISPATCHED", "EXPRESS_REPICK")
        assert rescue_cmds[0].priority_boost >= 15.0
        for oid in rescued_order_ids:
            assert oid in rescue_cmds[0].revised_eta_min
            order_obj = ctrl.pulse_twin._orders_by_id[oid]
            assert order_obj.priority_boost >= 15.0
            assert order_obj.predicted_eta_min == pytest.approx(
                rescue_cmds[0].revised_eta_min[oid]
            )

        # Now stack PRESET_BLACK_SWAN_MONSOON and step through the storm + recovery
        ctrl.apply_preset(
            "PRESET_BLACK_SWAN_MONSOON",
            start_min=ctrl.pulse_twin.sim_min,
            duration_min=35.0,
        )
        ctrl.step_ticks(220)  # +55 sim minutes (storm + drain so rescued order completes)

        for oid in rescued_order_ids:
            order_obj = ctrl.pulse_twin._orders_by_id[oid]
            assert order_obj.status == OrderStatus.DELIVERED, (
                f"Rescued order {oid} did not complete: {order_obj.status}"
            )

        pk = compute_kpis(ctrl.pulse_twin)
        bk = compute_kpis(ctrl.baseline_twin)
        ps = verify_safety_audit(pk, enforce_eta_mae=False)
        bs = verify_safety_audit(bk, enforce_eta_mae=False)

        assert ps.passed, f"Black Swan PULSE safety failed: {ps.violations}"
        assert bs.passed, f"Black Swan Baseline safety failed: {bs.violations}"
        assert pk.avg_delivery_min < bk.avg_delivery_min
        assert pk.within_sla_pct > bk.within_sla_pct
        assert pk.cost_per_order_inr <= bk.cost_per_order_inr
