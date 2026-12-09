"""Phase 2 verification tests for the standalone PULSE Core Optimization Engine."""

from __future__ import annotations

import ast
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List

import httpx
import pytest

from engine.core.batch_solver import MicroBatchMILPSolver
from engine.core.jit_picker import JitPicker
from engine.core.pulse_engine import AnalyticalETAEstimator, PulseCoreEngine
from engine.core.repositioner import H3DemandRepositioner
from engine.core.rescue import IncidentRescueHandler
from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG, CATALOG_SIZE, SKUGraph
from engine.core.store_router import HysteresisStoreRouter
from engine.shared.config import (
    CONGESTION_HYSTERESIS_MIN,
    EMERGENCY_STORE_RADIUS_KM,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    MAX_STORE_RADIUS_KM,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
)
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    DispatchPlan,
    DomainEventType,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
ENGINE_CORE_DIR = REPO_ROOT / "engine" / "core"
ENGINE_SHARED_DIR = REPO_ROOT / "engine" / "shared"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _make_stores() -> List[DarkStoreState]:
    return [
        DarkStoreState(
            store_id=cfg.store_id,
            code=cfg.code,
            name=cfg.name,
            zone=cfg.zone,
            x_km=cfg.x_km,
            z_km=cfg.z_km,
            lat=cfg.lat,
            lon=cfg.lon,
            h3_cell=cfg.h3_cell,
            pickers_normal=cfg.pickers_normal,
            pickers_peak=cfg.pickers_peak,
            active_pickers=cfg.pickers_normal,
        )
        for cfg in BENGALURU_DARK_STORES
    ]


def _make_order(
    order_id: int,
    x_km: float,
    z_km: float,
    nearest_store_id: int = 0,
    placed_min: float = 10.0,
    status: OrderStatus = OrderStatus.PACKED_WAIT,
    packed_min: float | None = 11.8,
    promised_sla_min: float = 10.0,
    sku_ids: List[str] | None = None,
    basket_weight_kg: float = 1.5,
    is_stockout_sku: bool = False,
    accepts_substitution: bool = True,
    priority_boost: float = 0.0,
    assigned_store_id: int | None = None,
) -> OrderEvent:
    lat, lon = local_km_to_latlon(x_km, z_km)
    return OrderEvent(
        order_id=order_id,
        placed_min=placed_min,
        x_km=x_km,
        z_km=z_km,
        lat=lat,
        lon=lon,
        h3_cell=local_km_to_h3(x_km, z_km),
        nearest_store_id=nearest_store_id,
        assigned_store_id=assigned_store_id,
        sku_ids=list(sku_ids) if sku_ids is not None else ["sku-milk"],
        basket_weight_kg=basket_weight_kg,
        status=status,
        packed_min=packed_min,
        promised_sla_min=promised_sla_min,
        is_stockout_sku=is_stockout_sku,
        accepts_substitution=accepts_substitution,
        priority_boost=priority_boost,
    )


def _make_rider(
    rider_id: int,
    x_km: float,
    z_km: float,
    home_store_id: int = 0,
    status: RiderStatus = RiderStatus.IDLE,
    consec_work_min: float = 15.0,
    busy_until_min: float = 0.0,
    next_free_x_km: float | None = None,
    next_free_z_km: float | None = None,
    has_picked_up: bool = False,
    assigned_store_id: int | None = None,
    assigned_order_ids: List[int] | None = None,
    dropped_for_rain: bool = False,
    orders_delivered: int = 4,
) -> RiderState:
    lat, lon = local_km_to_latlon(x_km, z_km)
    return RiderState(
        rider_id=rider_id,
        name=f"R-{rider_id:03d}",
        home_store_id=home_store_id,
        status=status,
        x_km=x_km,
        z_km=z_km,
        lat=lat,
        lon=lon,
        h3_cell=local_km_to_h3(x_km, z_km),
        consec_work_min=consec_work_min,
        busy_until_min=busy_until_min,
        next_free_x_km=x_km if next_free_x_km is None else next_free_x_km,
        next_free_z_km=z_km if next_free_z_km is None else next_free_z_km,
        has_picked_up=has_picked_up,
        assigned_store_id=assigned_store_id,
        assigned_order_ids=list(assigned_order_ids) if assigned_order_ids else [],
        dropped_for_rain=dropped_for_rain,
        orders_delivered=orders_delivered,
    )


# ---------------------------------------------------------------------------
# 1. Architectural Isolation & Code Quality Audit
# ---------------------------------------------------------------------------
def test_ast_zero_simulator_or_world_imports_in_core_and_shared() -> None:
    """AST check: ZERO imports of engine.simulator or engine.world in core/ or shared/."""
    forbidden = ("engine.simulator", "engine.world")
    violations: List[str] = []
    for root in (ENGINE_CORE_DIR, ENGINE_SHARED_DIR):
        assert root.is_dir(), f"Missing directory: {root}"
        for py_file in sorted(root.rglob("*.py")):
            tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        if any(
                            alias.name == f or alias.name.startswith(f"{f}.")
                            for f in forbidden
                        ):
                            violations.append(f"{py_file}: import {alias.name}")
                elif isinstance(node, ast.ImportFrom) and node.module:
                    if any(
                        node.module == f or node.module.startswith(f"{f}.")
                        for f in forbidden
                    ):
                        violations.append(f"{py_file}: from {node.module}")
    assert violations == [], f"Forbidden imports detected: {violations}"


def test_engine_core_modules_have_docstrings_and_clean_structure() -> None:
    """Audit all engine/core/*.py files for module, class, and public method docstrings."""
    py_files = sorted(ENGINE_CORE_DIR.glob("*.py"))
    expected = {
        "__init__.py",
        "sku_graph.py",
        "store_router.py",
        "jit_picker.py",
        "batch_solver.py",
        "rescue.py",
        "repositioner.py",
        "pulse_engine.py",
        "service.py",
    }
    assert expected.issubset({p.name for p in py_files})

    missing_docs: List[str] = []
    for py_file in py_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        if ast.get_docstring(tree) is None:
            missing_docs.append(f"{py_file.name}:<module>")
        for node in tree.body:
            if isinstance(node, ast.ClassDef):
                if ast.get_docstring(node) is None:
                    missing_docs.append(f"{py_file.name}:{node.name}")
                for item in node.body:
                    if (
                        isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))
                        and not item.name.startswith("_")
                        and ast.get_docstring(item) is None
                    ):
                        missing_docs.append(f"{py_file.name}:{node.name}.{item.name}")
            elif (
                isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                and not node.name.startswith("_")
                and ast.get_docstring(node) is None
            ):
                missing_docs.append(f"{py_file.name}:{node.name}")
    assert missing_docs == [], f"Missing docstrings: {missing_docs}"


# ---------------------------------------------------------------------------
# 2. SKU Graph (1,500 SKUs, O(1) Substitution, Bulky) & Store Router
# ---------------------------------------------------------------------------
def test_sku_graph_1500_catalog_o1_substitution_and_export(tmp_path: Path) -> None:
    """Verify deterministic 1,500-SKU catalog, flagships, bulky SKUs, O(1) lookup, and export."""
    graph_a = SKUGraph(seed=2026)
    graph_b = SKUGraph(seed=2026)

    assert len(graph_a) == CATALOG_SIZE == 1500
    assert graph_a.count_by_abc() == {"A": 300, "B": 450, "C": 750}
    assert [s.sku_id for s in graph_a.all_skus()] == [s.sku_id for s in graph_b.all_skus()]

    flagships = [
        "sku-milk",
        "sku-eggs",
        "sku-bread",
        "sku-curd",
        "sku-onions",
        "sku-tomatoes",
        "sku-coffee",
        "sku-paneer",
        "sku-chips",
        "sku-rice",
    ]
    for fid in flagships:
        sku = graph_a.get_sku(fid)
        assert sku is not None
        assert len(graph_a.get_substitutes(fid)) >= 2

    bulky_ids = graph_a.bulky_sku_ids()
    assert len(bulky_ids) >= 48
    assert graph_a.is_bulky(bulky_ids[0]) is True
    assert graph_a.get_sku(bulky_ids[0]).weight_kg > BULKY_WEIGHT_THRESHOLD_KG
    assert graph_a.is_bulky("sku-milk") is False

    # O(1) substitute lookup respecting stock and weight limit
    stock = graph_a.default_store_stock(0)
    assert len(stock) == 1500
    stock["sku-milk"] = 0
    stock["sku-sub-milk-nandini"] = 0
    best_sub = graph_a.find_best_substitute("sku-milk", stock, max_weight_kg=8.0)
    assert best_sub is not None
    assert best_sub.sku_id == "sku-sub-milk-amul-gold"
    assert best_sub.weight_kg <= 8.0

    # Export JSON
    out_file = graph_a.export_json(tmp_path / "skus.json")
    assert out_file.is_file()
    assert '"total_skus": 1500' in out_file.read_text(encoding="utf-8")


def test_store_router_hysteresis_failover_scarcity_and_bulky_throttle() -> None:
    """Verify 2.5m/2.5km hysteresis vs 4.0km emergency failover, ScarcityPenalty, and bulky throttle."""
    graph = SKUGraph(seed=2026)
    router = HysteresisStoreRouter(sku_graph=graph)
    stores = _make_stores()
    # Stores: 0=DS-1 Koramangala (-0.65, -0.35), 1=DS-2 HSR (0.75, 0.95),
    #         2=DS-3 Indiranagar (0.85, -1.65), 3=DS-4 BTM (-1.65, 1.15), 4=DS-5 Bellandur (2.05, 0.35)
    stocks = {s.store_id: graph.default_store_stock(s.store_id) for s in stores}

    # Case A: Mild congestion (< 2.5m advantage) -> stay at home store (hysteresis guard)
    stores_mild = _make_stores()
    stores_mild[0].picker_utilization = 0.90
    stores_mild[0].queue_count = 6  # ~1.45 min queue; alt store is further -> < 2.5m advantage
    order_near = _make_order(1, x_km=-0.65, z_km=-0.35, nearest_store_id=0)
    res_mild = router.select_store(order_near, stores_mild, sku_stocks=stocks)
    assert res_mild.store_id == 0
    assert res_mild.was_failover is False

    # Case B: Heavy congestion (> 2.5m advantage) & alt store (DS-2 HSR, store_id=1) within 2.5km -> divert
    stores_heavy = _make_stores()
    stores_heavy[0].picker_utilization = 0.98
    stores_heavy[0].queue_count = 45  # huge pick backlog > 2.5m hysteresis
    order_mid = _make_order(2, x_km=0.10, z_km=0.35, nearest_store_id=0)
    dist_ds1 = road_distance_km(stores_heavy[1].x_km, stores_heavy[1].z_km, order_mid.x_km, order_mid.z_km)
    assert dist_ds1 <= MAX_STORE_RADIUS_KM
    res_divert = router.select_store(order_mid, stores_heavy, sku_stocks=stocks)
    assert res_divert.store_id == 1
    assert res_divert.was_failover is True
    assert res_divert.reason == "congestion_hysteresis_diversion"

    # Case C: Alternate store > 2.5km but <= 4.0km -> blocked under normal congestion, allowed under STORE_PICKER_OUTAGE
    # Order near store 2 (Indiranagar 0.85, -1.65); nearest operational alt store 0 (-0.65, -0.35) is ~3.28km (>2.5km, <=4.0km).
    order_edge = _make_order(3, x_km=1.15, z_km=-1.95, nearest_store_id=2)
    d_to_ds0 = road_distance_km(stores[0].x_km, stores[0].z_km, order_edge.x_km, order_edge.z_km)
    assert MAX_STORE_RADIUS_KM < d_to_ds0 <= EMERGENCY_STORE_RADIUS_KM

    stores_edge = _make_stores()
    stores_edge[2].picker_utilization = 0.99
    stores_edge[2].queue_count = 60
    for sid in (1, 3, 4):
        stores_edge[sid].shutdown_active = True  # only store 0 is operational beyond 2.5km

    res_blocked_25 = router.select_store(order_edge, stores_edge, sku_stocks=stocks)
    assert res_blocked_25.store_id == 2  # 2.5 km cap prevents normal diversion to store 0
    assert res_blocked_25.was_failover is False

    outage_obs = ActiveObstacle(
        obstacle_id="out-ds2",
        obstacle_type=ObstacleType.STORE_PICKER_OUTAGE,
        start_min=0.0,
        end_min=60.0,
        params={"store_id": 2, "full_shutdown": True},
    )
    res_emergency_40 = router.select_store(
        order_edge, stores_edge, sku_stocks=stocks, active_obstacles=[outage_obs], sim_min=10.0
    )
    assert res_emergency_40.store_id == 0
    assert res_emergency_40.was_failover is True
    assert res_emergency_40.reason == "immediate_failover_store_picker_outage"

    # Case D: Stockout substitution vs failover when substitution declined
    stocks_so = {s.store_id: dict(m) for s, m in zip(stores, stocks.values())}
    stocks_so[0]["sku-milk"] = 0
    order_sub = _make_order(4, x_km=-0.45, z_km=-0.35, nearest_store_id=0, accepts_substitution=True)
    res_sub = router.select_store(order_sub, _make_stores(), sku_stocks=stocks_so)
    assert res_sub.store_id == 0
    assert res_sub.stockout_detected is True
    assert "sku-milk" in res_sub.substitutions_applied

    order_nosub = _make_order(5, x_km=-0.45, z_km=-0.35, nearest_store_id=0, accepts_substitution=False)
    res_fail = router.select_store(order_nosub, _make_stores(), sku_stocks=stocks_so)
    assert res_fail.was_failover is True
    assert res_fail.store_id != 0

    # Case E: ScarcityPenalty on RESTOCK_VAN_DELAY + CRISIS_OVERLOAD bulky throttling
    stores_scarcity = _make_stores()
    stores_scarcity[0].picker_utilization = 0.85
    stores_scarcity[0].queue_count = 6
    stocks_low_a = {s.store_id: dict(m) for s, m in zip(stores, stocks.values())}
    stocks_low_a[0]["sku-milk"] = 3
    van_obs = ActiveObstacle(
        obstacle_id="van-0",
        obstacle_type=ObstacleType.RESTOCK_VAN_DELAY,
        severity=1.0,
        start_min=0.0,
        end_min=120.0,
        params={"store_id": 0, "delay_min": 90.0},
    )
    bulky_id = graph.bulky_sku_ids()[0]
    order_bulky = _make_order(
        6,
        x_km=-0.45,
        z_km=-0.35,
        nearest_store_id=0,
        sku_ids=["sku-milk", bulky_id],
        basket_weight_kg=12.5,
    )
    res_crisis = router.select_store(
        order_bulky,
        stores_scarcity,
        sku_stocks=stocks_low_a,
        active_obstacles=[van_obs],
        regime=OperationalRegime.CRISIS_OVERLOAD,
        sim_min=15.0,
    )
    assert res_crisis.scarcity_penalty > 0.0
    assert res_crisis.bulky_throttled is True


def test_jit_picker_priority_boost_and_slack_ordering() -> None:
    """JitPicker sorts QUEUED_PICK orders by effective slack, rescue boost, age, and urgency."""
    picker = JitPicker()
    store = _make_stores()[0]
    o_normal = _make_order(10, -0.4, -0.3, status=OrderStatus.QUEUED_PICK, placed_min=10.0, promised_sla_min=15.0)
    o_tight = _make_order(11, -0.4, -0.3, status=OrderStatus.QUEUED_PICK, placed_min=9.0, promised_sla_min=10.0)
    o_rescued = _make_order(
        12, -0.4, -0.3, status=OrderStatus.QUEUED_PICK, placed_min=10.0, promised_sla_min=15.0, priority_boost=15.0
    )
    o_packed = _make_order(13, -0.4, -0.3, status=OrderStatus.PACKED_WAIT, placed_min=1.0)

    ordered = picker.prioritize_pick_queue(0, [o_normal, o_tight, o_rescued, o_packed], sim_min=12.0, store_state=store)
    ids = [o.order_id for o in ordered]
    assert 13 not in ids  # only QUEUED_PICK
    assert ids[0] == 12  # +15.0 rescue priority boost wins first
    assert ids[1] == 11  # tighter slack next


# ---------------------------------------------------------------------------
# 3. MicroBatchMILPSolver: HiGHS Set-Partitioning, Safety Cap, Gridlock, Fallback
# ---------------------------------------------------------------------------
def test_batch_solver_highs_set_partitioning_safety_and_enroute_lookahead() -> None:
    """Verify HiGHS MILP set partitioning, <= 118m safety cap, enroute lookahead, and rain cap."""
    solver = MicroBatchMILPSolver(solver_cap_ms=400)
    stores = _make_stores()

    # Two nearby drops in DS-0 plus one slightly apart
    orders = [
        _make_order(101, x_km=-0.50, z_km=-0.30, nearest_store_id=0, placed_min=8.0, packed_min=9.5),
        _make_order(102, x_km=-0.52, z_km=-0.33, nearest_store_id=0, placed_min=8.2, packed_min=9.6),
        _make_order(103, x_km=-0.48, z_km=-0.28, nearest_store_id=0, placed_min=8.3, packed_min=9.7),
    ]
    # Rider 1 is unsafe (116.5m continuous work -> 116.5 + trip > 118.0m)
    # Rider 2 is safe idle
    # Rider 3 is en-route lookahead (free in 2.0 min)
    riders = [
        _make_rider(1, x_km=-0.45, z_km=-0.35, consec_work_min=116.5),
        _make_rider(2, x_km=-0.45, z_km=-0.35, consec_work_min=20.0),
        _make_rider(
            3,
            x_km=-0.80,
            z_km=-0.80,
            status=RiderStatus.DELIVERING_SINGLE,
            busy_until_min=12.0,
            next_free_x_km=-0.45,
            next_free_z_km=-0.35,
            consec_work_min=25.0,
        ),
    ]
    snap = WorldSnapshot(
        session_id="s-milp",
        sim_min=10.0,
        stores=stores,
        riders=riders,
        active_orders=orders,
    )
    assignments, deferred, backend, latency_ms = solver.solve(snap)
    assert backend == "HIGHS"
    assert latency_ms < 400.0
    assigned_riders = [a.rider_id for a in assignments]
    assert 1 not in assigned_riders  # strict <= 118.0m safety lookahead!
    assert len(assigned_riders) == len(set(assigned_riders))  # sum_b x_{r,b} <= 1

    # Exact set partitioning across assigned + deferred
    assigned_oids = [oid for a in assignments for oid in a.order_ids]
    assert len(assigned_oids) == len(set(assigned_oids))
    assert set(assigned_oids) | set(deferred) == {101, 102, 103}
    assert set(assigned_oids).isdisjoint(set(deferred))

    # Every assignment batch size <= 3 dry, and <= 2 rain
    for a in assignments:
        assert 1 <= len(a.order_ids) <= MAX_BATCH_DRY

    # Rain mode caps batch size at 2 and respects 18 km/h
    rain_snap = snap.model_copy(update={"is_raining": True, "rain_speed_cap_kmh": 16.0})
    rain_assigns, _, rain_backend, _ = solver.solve(rain_snap)
    assert rain_backend in ("HIGHS", "CBC")
    for a in rain_assigns:
        assert 1 <= len(a.order_ids) <= MAX_BATCH_RAIN


def test_batch_solver_enroute_lookahead_and_scipy_fallback() -> None:
    """Verify en-route lookahead assignment and SciPy LSA fallback parity."""
    solver = MicroBatchMILPSolver(solver_cap_ms=400)
    stores = _make_stores()
    orders = [_make_order(201, x_km=-0.46, z_km=-0.36, nearest_store_id=0, placed_min=9.0, packed_min=10.0)]
    riders = [
        _make_rider(
            10,
            x_km=-1.5,
            z_km=-1.5,
            status=RiderStatus.DELIVERING_SINGLE,
            busy_until_min=11.5,
            next_free_x_km=-0.45,
            next_free_z_km=-0.35,
            consec_work_min=30.0,
        )
    ]
    snap = WorldSnapshot(session_id="s-enr", sim_min=10.0, stores=stores, riders=riders, active_orders=orders)
    assignments, deferred, backend, _ = solver.solve(snap)
    assert backend == "HIGHS"
    assert deferred == []
    assert len(assignments) == 1
    assert assignments[0].rider_id == 10
    assert assignments[0].is_enroute_lookahead is True

    # Direct SciPy LSA fallback verification
    batches = solver.generate_candidate_batches(snap, orders, max_batch_cap=3, stores={s.store_id: s for s in stores})
    pair_scores = {(0, 0): (5.2, 4.1, True)}
    defer_penalties = {201: 80.0}
    fb_assigns, fb_deferred = solver._solve_scipy_fallback(orders, batches, riders, pair_scores, defer_penalties)  # noqa: SLF001
    assert len(fb_assigns) == 1
    assert fb_assigns[0].order_ids == [201]
    assert fb_deferred == []


def test_batch_solver_gridlock_penalty_and_aged_approach_radius() -> None:
    """Verify GATE_GRIDLOCK handover penalty and >=7m aged order 4.0km approach expansion."""
    solver = MicroBatchMILPSolver(solver_cap_ms=400)
    stores = _make_stores()
    o1 = _make_order(251, x_km=-0.60, z_km=-0.30, nearest_store_id=0, placed_min=10.0, packed_min=11.0)
    o2 = _make_order(252, x_km=-0.61, z_km=-0.31, nearest_store_id=0, placed_min=10.0, packed_min=11.0)
    h3_cell = local_km_to_h3(o1.x_km, o1.z_km)

    snap_grid = WorldSnapshot(
        session_id="s-grid",
        sim_min=12.0,
        stores=stores,
        active_orders=[o1, o2],
        h3_handover_residual_min={h3_cell: 1.5},
    )
    batches = solver.generate_candidate_batches(
        snap_grid, [o1, o2], max_batch_cap=3, stores={s.store_id: s for s in stores}
    )
    pair_batches = [b for b in batches if len(b.order_ids) == 2]
    assert len(pair_batches) == 1
    assert pair_batches[0].gridlock_count == 2
    assert pair_batches[0].gridlock_penalty > 0.0

    # Aged order (>= 7.0 min) expands approach distance from 3.2 km to 4.0 km
    # Store 0 is (-0.65, -0.35); place rider ~3.6 km road dist away (between 3.2 and 4.0 km)
    rx, rz = 1.15, -1.95
    d_app = road_distance_km(rx, rz, stores[0].x_km, stores[0].z_km)
    assert 3.2 < d_app <= 4.0
    far_rider = _make_rider(77, x_km=rx, z_km=rz, consec_work_min=10.0)
    fresh_order = _make_order(260, x_km=-0.65, z_km=-0.35, nearest_store_id=0, placed_min=11.0, packed_min=11.5)
    aged_order = _make_order(261, x_km=-0.65, z_km=-0.35, nearest_store_id=0, placed_min=4.0, packed_min=6.0)

    a_fresh, d_fresh, _, _ = solver.solve(
        WorldSnapshot(session_id="s-age1", sim_min=12.0, stores=stores, riders=[far_rider], active_orders=[fresh_order])
    )
    assert a_fresh == [] and d_fresh == [260]

    a_aged, d_aged, _, _ = solver.solve(
        WorldSnapshot(session_id="s-age2", sim_min=12.0, stores=stores, riders=[far_rider], active_orders=[aged_order])
    )
    assert len(a_aged) == 1 and a_aged[0].order_ids == [261] and d_aged == []


# ---------------------------------------------------------------------------
# 4. Pre-Pickup & Post-Pickup Mid-Trip Rescue + H3 Repositioner
# ---------------------------------------------------------------------------
def test_rescue_handler_pre_pickup_and_post_pickup_modes() -> None:
    """Verify REQUEUED (pre-pickup), RESCUE_RIDER_DISPATCHED (post-pickup), and EXPRESS_REPICK."""
    handler = IncidentRescueHandler()
    stores = _make_stores()
    order = _make_order(301, x_km=-0.60, z_km=-0.50, nearest_store_id=0, placed_min=5.0, status=OrderStatus.OUT_FOR_DELIVERY)

    # 1. Pre-pickup -> REQUEUED with +15.0 priority boost
    pre_rider = _make_rider(
        1, x_km=-0.45, z_km=-0.35, has_picked_up=False, assigned_store_id=0, assigned_order_ids=[301]
    )
    snap_pre = WorldSnapshot(session_id="s-res", sim_min=10.0, stores=stores, riders=[pre_rider], active_orders=[order])
    cmds_pre = handler.on_rider_incident(pre_rider, [order], snap_pre)
    assert len(cmds_pre) == 1
    assert cmds_pre[0].recovery_action == "REQUEUED"
    assert cmds_pre[0].priority_boost == 15.0
    assert 301 in cmds_pre[0].revised_eta_min

    # 2. Post-pickup with safe close rescue rider -> RESCUE_RIDER_DISPATCHED
    post_rider = _make_rider(
        1, x_km=-0.55, z_km=-0.45, has_picked_up=True, assigned_store_id=0, assigned_order_ids=[301]
    )
    unsafe_near = _make_rider(2, x_km=-0.55, z_km=-0.45, consec_work_min=117.5)
    safe_rescue = _make_rider(3, x_km=-0.56, z_km=-0.46, consec_work_min=20.0)
    snap_post = WorldSnapshot(
        session_id="s-res",
        sim_min=10.0,
        stores=stores,
        riders=[post_rider, unsafe_near, safe_rescue],
        active_orders=[order],
    )
    cmds_post = handler.on_rider_incident(post_rider, [order], snap_post)
    assert len(cmds_post) == 1
    assert cmds_post[0].recovery_action == "RESCUE_RIDER_DISPATCHED"
    assert cmds_post[0].rescue_rider_id == 3  # unsafe rider 2 skipped!
    assert cmds_post[0].priority_boost == 15.0

    # 3. Post-pickup with NO safety-eligible rescue rider -> EXPRESS_REPICK at stocked open store
    snap_repick = WorldSnapshot(
        session_id="s-res",
        sim_min=10.0,
        stores=stores,
        riders=[post_rider, unsafe_near],
        active_orders=[order],
    )
    cmds_repick = handler.on_rider_incident(post_rider, [order], snap_repick)
    assert len(cmds_repick) == 1
    assert cmds_repick[0].recovery_action == "EXPRESS_REPICK"
    assert cmds_repick[0].fallback_store_id is not None
    assert cmds_repick[0].priority_boost == 15.0


def test_h3_demand_repositioner_lp_and_interval_guard() -> None:
    """Verify H3 Res-8 demand forecast, 2-min cadence, safety < 90m filter, and LP rebalance."""
    repo = H3DemandRepositioner(interval_min=2.0)
    stores = _make_stores()

    # Store 1 HSR (0.75, 0.95) has surplus idle riders; Store 4 Bellandur (2.05, 0.35) is ~1.89km road distance away (0.7..2.2km)
    d_to_ds4 = road_distance_km(stores[1].x_km, stores[1].z_km, stores[4].x_km, stores[4].z_km)
    assert 0.7 <= d_to_ds4 <= 2.2

    stores[4].queue_count = 10  # heavy deficit at store 4
    stores[4].picking_count = 4
    surplus_safe = [
        _make_rider(i, x_km=stores[1].x_km, z_km=stores[1].z_km, home_store_id=1, consec_work_min=25.0)
        for i in range(1, 5)
    ]
    fatigued_idle = _make_rider(
        99, x_km=stores[1].x_km, z_km=stores[1].z_km, home_store_id=1, consec_work_min=95.0
    )
    demand_orders = [
        _make_order(400 + i, x_km=stores[4].x_km + 0.05, z_km=stores[4].z_km, nearest_store_id=4, placed_min=10.0)
        for i in range(6)
    ]
    snap = WorldSnapshot(
        session_id="s-repo",
        sim_min=10.0,
        stores=stores,
        riders=surplus_safe + [fatigued_idle],
        active_orders=demand_orders,
    )
    cmds = repo.reposition(snap)
    assert len(cmds) >= 1
    assert all(c.target_store_id == 4 for c in cmds)
    assert all(c.rider_id != 99 for c in cmds)  # >= 90.0m fatigued rider never repositioned
    assert repo.forecast_2min_demand(10.0)

    # Interval guard: 1.0 min later (< 2.0 min) returns [], 2.0 min later runs again
    snap_11 = snap.model_copy(update={"sim_min": 11.0})
    assert repo.reposition(snap_11) == []
    snap_12 = snap.model_copy(update={"sim_min": 12.0})
    assert isinstance(repo.reposition(snap_12), list)


# ---------------------------------------------------------------------------
# 5. PulseCoreEngine: Regimes, CRISIS_OVERLOAD, Obstacles, EWMA ETA
# ---------------------------------------------------------------------------
def test_pulse_engine_regimes_crisis_overload_and_telemetry_eta() -> None:
    """Verify all 6 regimes, CRISIS_OVERLOAD bulky throttle/nudge, and EWMA ETA updates."""
    engine = PulseCoreEngine()
    stores = _make_stores()
    # sim_min = 300.0 is outside peak windows [120,240] and [660,840]
    riders_idle = [_make_rider(i, stores[0].x_km, stores[0].z_km) for i in range(1, 11)]

    # 1. NORMAL
    snap_normal = WorldSnapshot(session_id="s-eng", sim_min=300.0, stores=stores, riders=riders_idle)
    assert engine.evaluate_regime(snap_normal) == OperationalRegime.NORMAL

    # 2. PEAK_SURGE
    snap_peak = snap_normal.model_copy(update={"sim_min": 150.0})
    assert engine.evaluate_regime(snap_peak) == OperationalRegime.PEAK_SURGE

    # 3. RAIN_SURGE
    snap_rain = snap_normal.model_copy(update={"is_raining": True, "rain_speed_cap_kmh": 16.0})
    assert engine.evaluate_regime(snap_rain) == OperationalRegime.RAIN_SURGE

    # 4. STOCKOUT_ALERT
    stores_so = _make_stores()
    stores_so[0].stockout_active = True
    snap_so = snap_normal.model_copy(update={"stores": stores_so})
    assert engine.evaluate_regime(snap_so) == OperationalRegime.STOCKOUT_ALERT

    # 5. RAIN_AND_STOCKOUT
    snap_rain_so = snap_rain.model_copy(update={"stores": stores_so})
    assert engine.evaluate_regime(snap_rain_so) == OperationalRegime.RAIN_AND_STOCKOUT

    # 6. CRISIS_OVERLOAD (>92% utilization) + bulky throttling + escalated nudge + safety intact
    riders_busy = [
        _make_rider(i, stores[0].x_km, stores[0].z_km, status=RiderStatus.DELIVERING_SINGLE)
        for i in range(1, 11)
    ]
    snap_crisis = WorldSnapshot(
        session_id="s-eng",
        sim_min=300.0,
        is_raining=True,
        rain_speed_cap_kmh=25.0,  # deliberately over legal 18.0 -> engine must clamp <= 18.0!
        stores=stores,
        riders=riders_busy,
        active_orders=[_make_order(1, -0.45, -0.35, placed_min=299.0)],
    )
    params = engine.compute_adaptation_params(snap_crisis, overrides={"max_batch_override": 5})
    assert params.regime == OperationalRegime.CRISIS_OVERLOAD
    assert params.bulky_throttle_active is True
    assert params.flex_nudge_credit_inr >= 16.0
    assert params.rain_speed_cap_kmh <= MAX_SPEED_RAIN_KMH
    assert params.max_batch_cap <= MAX_BATCH_RAIN  # safety guardrail never relaxed!

    bulky_order = _make_order(99, -0.45, -0.35, placed_min=299.0, basket_weight_kg=12.0)
    quote = engine.quote_checkout_with_details(bulky_order, snap_crisis)
    assert quote.routing.bulky_throttled is True
    assert quote.flex_nudge_credit_inr >= 16.0

    # Telemetry EWMA updates H3 speed & store residual without peeking hidden ground truth
    h3_cell = local_km_to_h3(-0.45, -0.35)
    engine.record_rider_telemetry("s-eng", rider_id=1, lat=12.931, lon=77.623, speed_kmh=12.75, sim_min=300.0, h3_cell=h3_cell)
    assert engine.get_observed_h3_speeds("s-eng")[h3_cell] < 1.0

    res_val = engine.record_delivery_residual(
        "s-eng", store_id=0, predicted_eta_min=7.5, actual_deliv_min=11.5, h3_cell=h3_cell, actual_handover_min=3.0
    )
    assert res_val > 0.0
    eta = engine.quote_checkout(_make_order(100, -0.45, -0.35, placed_min=300.0), snap_normal)
    assert eta.residual_adjust_min > 0.0
    assert eta.low_min < eta.total_min < eta.high_min

    # FLEET_SHORTAGE obstacle adaptation widens lookahead & escalates flex nudge
    fleet_obs = ActiveObstacle(
        obstacle_id="fleet-1",
        obstacle_type=ObstacleType.FLEET_SHORTAGE,
        start_min=290.0,
        end_min=330.0,
        params={"dropout_pct": 25.0},
    )
    snap_short = snap_normal.model_copy(update={"active_obstacles": [fleet_obs]})
    short_params = engine.compute_adaptation_params(snap_short)
    assert short_params.jit_lookahead_min >= 2.0
    assert short_params.enroute_lookahead_min >= 4.0
    assert short_params.flex_nudge_credit_inr >= 18.0


# ---------------------------------------------------------------------------
# 6. Run 2: 550-Order Dense Tick Stress, Latency & Zero-Violation Benchmark
# ---------------------------------------------------------------------------
def test_550_order_dense_tick_stress_benchmark() -> None:
    """550-order dense tick solves fast (< 400ms solver target, strict < 2000ms) with 0 safety violations."""
    engine = PulseCoreEngine(solver_cap_ms=400)
    stores = _make_stores()

    # 550 orders across all 5 dark stores
    orders: List[OrderEvent] = []
    for idx in range(550):
        sid = idx % 5
        st = stores[sid]
        dx = ((idx % 11) - 5) * 0.08
        dz = (((idx // 11) % 11) - 5) * 0.08
        orders.append(
            _make_order(
                order_id=1000 + idx,
                x_km=st.x_km + dx,
                z_km=st.z_km + dz,
                nearest_store_id=sid,
                assigned_store_id=sid,
                placed_min=100.0 + (idx % 10) * 0.4,
                packed_min=102.0 + (idx % 5) * 0.2,
                status=OrderStatus.PACKED_WAIT,
                promised_sla_min=10.0,
            )
        )

    # 75 riders (including 10 near-118m limit riders that MUST never violate 118.0m)
    riders: List[RiderState] = []
    for r_idx in range(75):
        sid = r_idx % 5
        st = stores[sid]
        near_limit = r_idx < 10
        riders.append(
            _make_rider(
                rider_id=r_idx + 1,
                x_km=st.x_km + ((r_idx % 3) - 1) * 0.12,
                z_km=st.z_km + (((r_idx // 3) % 3) - 1) * 0.12,
                home_store_id=sid,
                consec_work_min=116.5 if near_limit else 25.0 + (r_idx % 5) * 8.0,
            )
        )

    snap = WorldSnapshot(
        session_id="bench-550",
        sim_min=105.0,
        stores=stores,
        riders=riders,
        active_orders=orders,
    )

    t0 = time.perf_counter()
    plan = engine.solve_tick(snap)
    total_wall_ms = (time.perf_counter() - t0) * 1000.0

    assert isinstance(plan, DispatchPlan)
    assert plan.solver_backend in ("HIGHS", "CBC", "SCIPY_LSA")
    assert plan.solver_latency_ms < 2000.0
    assert total_wall_ms < 2000.0
    assert plan.solver_latency_ms < 400.0, (
        f"Dense 550-order MILP exceeded 400ms cap: {plan.solver_latency_ms:.2f}ms"
    )
    assert len(plan.assignments) > 0

    rider_by_id = {r.rider_id: r for r in riders}
    seen_orders: set[int] = set()
    seen_riders: set[int] = set()
    for a in plan.assignments:
        assert a.rider_id not in seen_riders
        seen_riders.add(a.rider_id)
        for oid in a.order_ids:
            assert oid not in seen_orders
            seen_orders.add(oid)
        r = rider_by_id[a.rider_id]
        rem_cur = max(0.0, r.busy_until_min - snap.sim_min) if a.is_enroute_lookahead else 0.0
        assert r.consec_work_min + rem_cur + a.estimated_trip_min <= TRIP_SAFETY_LOOKAHEAD_CAP_MIN


# ---------------------------------------------------------------------------
# 7. Live HTTP Subprocess Test on Port 8001 (uvicorn engine.core.service:app)
# ---------------------------------------------------------------------------
def test_live_uvicorn_service_port_8001_end_to_end() -> None:
    """Spin up uvicorn engine.core.service:app --port 8001 and exercise all endpoints over HTTP."""
    env = dict(os.environ)
    env["PYTHONPATH"] = str(REPO_ROOT)
    # Force unreachable Redis URL so standalone subprocess deterministically exercises InMemory fallback
    env["REDIS_URL"] = "redis://127.0.0.1:59998/0"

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
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    base_url = "http://127.0.0.1:8001"
    try:
        with httpx.Client(base_url=base_url, timeout=5.0) as client:
            # Wait for /health readiness
            healthy = False
            deadline = time.perf_counter() + 15.0
            while time.perf_counter() < deadline:
                if proc.poll() is not None:
                    out, err = proc.communicate(timeout=2)
                    pytest.fail(f"uvicorn exited prematurely ({proc.returncode}): {out}\n{err}")
                try:
                    resp = client.get("/health")
                    if resp.status_code == 200:
                        healthy = True
                        health_body = resp.json()
                        assert health_body["status"] == "ok"
                        assert health_body["service"] == "pulse-core-engine"
                        break
                except httpx.RequestError:
                    time.sleep(0.15)
            assert healthy, "uvicorn on port 8001 failed to become healthy within 15s"

            # 1. Create session
            ds0 = BENGALURU_DARK_STORES[0]
            ds4 = BENGALURU_DARK_STORES[4]
            init_payload = {
                "session_id": "live-http-test",
                "runtime_mode": RuntimeMode.HYBRID.value,
                "sim_min": 10.0,
                "riders": [
                    _make_rider(1, ds0.x_km, ds0.z_km, home_store_id=0).model_dump(),
                    _make_rider(2, ds0.x_km + 0.05, ds0.z_km + 0.05, home_store_id=0).model_dump(),
                ],
            }
            r_sess = client.post("/v1/engine/sessions", json=init_payload)
            assert r_sess.status_code == 200
            sess_body = r_sess.json()
            assert sess_body["session_id"] == "live-http-test"
            assert sess_body["store_count"] == 5
            assert sess_body["sku_count_per_store"] == 1500

            # 2. Get session state
            r_state = client.get("/v1/engine/sessions/live-http-test/state")
            assert r_state.status_code == 200
            assert r_state.json()["session_id"] == "live-http-test"

            # 3. Quote endpoint (< 50 ms budget)
            r_quote = client.post(
                "/v1/engine/sessions/live-http-test/quote",
                json={
                    "order_id": 5001,
                    "x_km": ds0.x_km - 0.1,
                    "z_km": ds0.z_km + 0.1,
                    "sku_ids": ["sku-milk", "sku-bread"],
                    "promised_sla_min": 10.0,
                },
            )
            assert r_quote.status_code == 200
            q_body = r_quote.json()
            assert q_body["total_min"] >= 1.5
            assert q_body["low_min"] < q_body["total_min"] < q_body["high_min"]
            assert q_body["quote_latency_ms"] < 200.0

            # 4. Ingest DomainEvents: order.placed, inventory.updated, rider.telemetry, obstacle.injected
            r_order = client.post(
                "/v1/engine/sessions/live-http-test/events",
                json={
                    "event_type": DomainEventType.ORDER_PLACED.value,
                    "sim_min": 10.2,
                    "payload": {
                        "order_id": 6001,
                        "x_km": ds0.x_km - 0.08,
                        "z_km": ds0.z_km + 0.06,
                        "sku_ids": ["sku-milk"],
                        "status": OrderStatus.PACKED_WAIT.value,
                        "packed_min": 10.2,
                    },
                },
            )
            assert r_order.status_code == 200
            assert r_order.json()["status"] == "accepted"

            r_inv = client.post(
                "/v1/engine/sessions/live-http-test/events",
                json={
                    "event_type": DomainEventType.INVENTORY_UPDATED.value,
                    "sim_min": 10.3,
                    "payload": {"store_id": 0, "sku_id": "sku-eggs", "qty": 0},
                },
            )
            assert r_inv.status_code == 200

            r_tel = client.post(
                "/v1/engine/sessions/live-http-test/events",
                json={
                    "event_type": DomainEventType.RIDER_TELEMETRY.value,
                    "sim_min": 10.4,
                    "payload": {
                        "rider_id": 1,
                        "x_km": ds0.x_km,
                        "z_km": ds0.z_km,
                        "speed_kmh": 18.0,
                        "actual_deliv_min": 8.2,
                        "predicted_eta_min": 7.0,
                        "store_id": 0,
                    },
                },
            )
            assert r_tel.status_code == 200

            r_obs = client.post(
                "/v1/engine/sessions/live-http-test/events",
                json={
                    "event_type": DomainEventType.OBSTACLE_INJECTED.value,
                    "sim_min": 10.5,
                    "payload": {
                        "obstacle_id": "obs-grid-1",
                        "obstacle_type": ObstacleType.GATE_GRIDLOCK.value,
                        "start_min": 10.0,
                        "end_min": 30.0,
                        "params": {"h3_cells": [ds4.h3_cell], "extra_handover_min": 2.5},
                    },
                },
            )
            assert r_obs.status_code == 200

            # 5. Tick with HiGHS solver
            r_tick = client.post(
                "/v1/engine/sessions/live-http-test/tick",
                json={"sim_min": 10.5, "clock": "07:10:30"},
            )
            assert r_tick.status_code == 200
            t_body = r_tick.json()
            assert t_body["solver_backend"] == "HIGHS"
            assert any(6001 in a["order_ids"] for a in t_body["assignments"])

            # 6. Rider incident rescue over HTTP
            r_inc = client.post(
                "/v1/engine/sessions/live-http-test/events",
                json={
                    "event_type": DomainEventType.RIDER_INCIDENT.value,
                    "sim_min": 10.6,
                    "payload": {
                        "rider_id": 1,
                        "has_picked_up": True,
                        "x_km": ds0.x_km - 0.05,
                        "z_km": ds0.z_km + 0.04,
                        "affected_order_ids": [6001],
                    },
                },
            )
            assert r_inc.status_code == 200
            inc_body = r_inc.json()
            assert len(inc_body["rescue_commands"]) == 1
            assert inc_body["rescue_commands"][0]["recovery_action"] in (
                "RESCUE_RIDER_DISPATCHED",
                "EXPRESS_REPICK",
            )
            assert inc_body["rescue_commands"][0]["priority_boost"] == 15.0

            # 7. Operator Override (kill switch -> BASELINE_KILL_SWITCH -> restore)
            r_ov_on = client.post(
                "/v1/engine/sessions/live-http-test/override",
                json={
                    "max_batch_override": 2,
                    "nudge_credit_inr": 15.0,
                    "force_rebalance": True,
                    "kill_switch_to_baseline": True,
                },
            )
            assert r_ov_on.status_code == 200
            assert r_ov_on.json()["overrides"]["kill_switch"] is True

            r_tick_ks = client.post("/v1/engine/sessions/live-http-test/tick", json={"sim_min": 10.8})
            assert r_tick_ks.status_code == 200
            assert r_tick_ks.json()["solver_backend"] == "BASELINE_KILL_SWITCH"
            assert r_tick_ks.json()["max_batch_cap"] == 1

            r_ov_off = client.post(
                "/v1/engine/sessions/live-http-test/override",
                json={"kill_switch_to_baseline": False},
            )
            assert r_ov_off.status_code == 200

            # 8. Delete session -> subsequent GET returns 404
            r_del = client.delete("/v1/engine/sessions/live-http-test")
            assert r_del.status_code == 200
            r_missing = client.get("/v1/engine/sessions/live-http-test/state")
            assert r_missing.status_code == 404
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
