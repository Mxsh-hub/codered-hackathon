"""Focused tests for identical-clock SLA fairness, backlog-aware ETA, and baseline_with_swaps."""

from __future__ import annotations

import ast
from pathlib import Path
from types import SimpleNamespace
from typing import List

import pytest

from benchmarks.run_ablation import ABLATION_ARMS
from engine.eta.decomposed_eta import DecomposedETAEstimator
from engine.evaluation.kpi import compute_kpis
from engine.shared.config import SLA_TARGET_MIN
from engine.shared.contracts import (
    DarkStoreState,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.simulator.baseline import BaselinePolicy
from engine.simulator.twin import ScenarioLoader, SimPyWorldTwin

REPO_ROOT = Path(__file__).resolve().parent.parent


def _make_order(
    order_id: str,
    *,
    placed_min: float,
    delivered_min: float,
    promised_sla_min: float,
    is_rain_order: bool = False,
    was_flex_nudged: bool = False,
    predicted_eta_min: float = 9.0,
) -> SimpleNamespace:
    return SimpleNamespace(
        order_id=order_id,
        placed_min=placed_min,
        delivered_min=delivered_min,
        promised_sla_min=promised_sla_min,
        is_rain_order=is_rain_order,
        was_flex_nudged=was_flex_nudged,
        was_substituted=False,
        was_failover_store=False,
        predicted_eta_min=predicted_eta_min,
        batch_id=None,
        batch_size=1,
    )


def _make_fake_twin(completed: List[SimpleNamespace], *, rain_windows: List[List[float]]) -> SimpleNamespace:
    return SimpleNamespace(
        completed_orders=completed,
        cancelled_orders=[],
        active_orders=[],
        riders=[
            SimpleNamespace(
                total_km=12.0,
                shift_start_min=0.0,
                shift_end_min=60.0,
                max_consec_work_min=40.0,
                consec_work_min=20.0,
                breaks_taken=0,
                max_recorded_speed_dry=24.0,
                max_recorded_speed_rain=14.0,
                orders_delivered=len(completed),
            )
        ],
        sim_min=60.0,
        start_hour=7,
        rain_windows=rain_windows,
        tick_history=[],
        decision_latencies_ms=[1.5, 2.5],
        total_placed=len(completed),
        max_backlog_seen=2,
        break_durations_min=[],
    )


def test_identical_clock_slas_not_masked_by_flex_nudge() -> None:
    """strict_10min_pct and rain_14min_pct ignore flex-nudge goalpost extensions."""
    # Suppose 4 orders arrive during rain: delivery times 8m, 12m, 15m, 18m.
    # Rapid Flow nudges the 15m and 18m orders to promised_sla_min=20m.
    rf_orders = [
        _make_order("o1", placed_min=10.0, delivered_min=18.0, promised_sla_min=14.0, is_rain_order=True),
        _make_order("o2", placed_min=10.0, delivered_min=22.0, promised_sla_min=14.0, is_rain_order=True),
        _make_order("o3", placed_min=10.0, delivered_min=25.0, promised_sla_min=20.0, is_rain_order=True, was_flex_nudged=True),
        _make_order("o4", placed_min=10.0, delivered_min=28.0, promised_sla_min=20.0, is_rain_order=True, was_flex_nudged=True),
    ]
    # Baseline has the exact same delivery times, graded at 14m base rain SLA (no flex nudges).
    base_orders = [
        _make_order("o1", placed_min=10.0, delivered_min=18.0, promised_sla_min=14.0, is_rain_order=True),
        _make_order("o2", placed_min=10.0, delivered_min=22.0, promised_sla_min=14.0, is_rain_order=True),
        _make_order("o3", placed_min=10.0, delivered_min=25.0, promised_sla_min=14.0, is_rain_order=True),
        _make_order("o4", placed_min=10.0, delivered_min=28.0, promised_sla_min=14.0, is_rain_order=True),
    ]

    rf_kpis = compute_kpis(_make_fake_twin(rf_orders, rain_windows=[[0.0, 60.0]]))
    base_kpis = compute_kpis(_make_fake_twin(base_orders, rain_windows=[[0.0, 60.0]]))

    # Promised SLA diverges because of opt-in flex nudge...
    assert rf_kpis.within_sla_pct == 100.0
    assert base_kpis.within_sla_pct == 50.0
    assert rf_kpis.rain_sla_pct == 100.0
    assert base_kpis.rain_sla_pct == 50.0

    # ...but identical-clock SLAs are EXACTLY equal across both arms!
    assert rf_kpis.strict_10min_pct == 25.0
    assert base_kpis.strict_10min_pct == 25.0
    assert rf_kpis.rain_14min_pct == 50.0
    assert base_kpis.rain_14min_pct == 50.0
    assert rf_kpis.rain_order_count == 4
    assert base_kpis.rain_order_count == 4

    # Flex nudge uptake is tracked transparently and separately.
    assert rf_kpis.flex_nudged_count == 2
    assert rf_kpis.flex_uptake_pct == 50.0
    assert base_kpis.flex_nudged_count == 0
    assert base_kpis.flex_uptake_pct == 0.0


def test_twin_applies_identical_base_sla_clock_in_rain_and_dry() -> None:
    """SimPyWorldTwin gives Baseline and Rapid Flow the same 14m rain / 10m dry base SLA."""
    cfg = ScenarioLoader.load("SC-01")
    policy = BaselinePolicy(detour_factor=cfg.road_detour_factor, allow_swaps=False)
    twin = SimPyWorldTwin(scenario=cfg, seed=cfg.seed, policy=policy, session_id="test-sla-clock")

    # Dry window order (sim_min=0)
    dry_order = twin.inject_customer_order(x_km=0.5, z_km=0.5, has_high_vel_sku=False)
    assert dry_order.promised_sla_min == pytest.approx(SLA_TARGET_MIN)

    # Move into SC-01 rain window and confirm baseline also gets 14.0m base rain SLA
    storm_obs = [o for o in cfg.obstacles if o.obstacle_type == ObstacleType.WEATHER_STORM]
    assert storm_obs, "SC-01 must define at least one WEATHER_STORM obstacle"
    rain_start = float(storm_obs[0].start_min) + 1.0
    while twin.sim_min < rain_start:
        twin.step_tick(policy)
    rain_order = twin.inject_customer_order(x_km=0.5, z_km=0.5, has_high_vel_sku=False)
    assert rain_order.promised_sla_min == pytest.approx(14.0)


def test_baseline_with_swaps_substitutes_without_failover() -> None:
    """BaselinePolicy(allow_swaps=True) applies same-store swaps; allow_swaps=False cancels."""
    store = DarkStoreState(
        store_id=0,
        code="DS-01",
        name="Store 0",
        zone="Koramangala",
        x_km=0.0,
        z_km=0.0,
        lat=12.9352,
        lon=77.6245,
        active_pickers=4,
        stockout_active=True,
        low_stock_skus=["sku-milk"],
    )
    order = OrderEvent(
        order_id=101,
        placed_min=10.0,
        x_km=0.4,
        z_km=0.4,
        sku_ids=["sku-milk"],
        is_stockout_sku=True,
        accepts_substitution=True,
    )
    snap = WorldSnapshot(
        session_id="test-swap",
        sim_min=10.0,
        regime=OperationalRegime.STOCKOUT_ALERT,
        stores=[store],
        riders=[],
    )
    sku_stocks = {0: {"sku-milk": 0, "sku-sub-milk-nandini": 10}}

    strict_base = BaselinePolicy(allow_swaps=False)
    r_strict = strict_base.route_order(order, snap, sku_stocks=sku_stocks)
    assert r_strict.store_id == -1
    assert r_strict.reason == "baseline_cancelled_stockout"

    swap_base = BaselinePolicy(allow_swaps=True)
    r_swap = swap_base.route_order(order, snap, sku_stocks=sku_stocks)
    assert r_swap.store_id == 0
    assert r_swap.was_failover is False
    assert r_swap.stockout_detected is True
    assert r_swap.substitutions_applied
    assert r_swap.reason == "baseline_same_store_swap"


def test_ablation_arms_include_baseline_with_swaps() -> None:
    """Ablation suite defines all 6 required arms and runs pure baseline without intake leakage."""
    arm_names = [a.name for a in ABLATION_ARMS]
    assert arm_names == [
        "full_pulse",
        "no_batching",
        "no_jit_lookahead",
        "no_rebalance",
        "baseline_with_swaps",
        "baseline",
    ]
    by_name = {a.name: a for a in ABLATION_ARMS}
    assert by_name["baseline_with_swaps"].use_baseline_with_swaps is True
    assert by_name["baseline"].use_pure_baseline is True
    assert "kill_switch_to_baseline" not in by_name["baseline"].overrides


def test_eta_ast_isolation() -> None:
    """engine/eta must have zero imports from engine.simulator or engine.world."""
    forbidden = ("engine.simulator", "engine.world")
    hits: List[str] = []
    for py_file in (REPO_ROOT / "engine" / "eta").rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if any(alias.name == f or alias.name.startswith(f"{f}.") for f in forbidden):
                        hits.append(f"{py_file}: import {alias.name}")
            elif isinstance(node, ast.ImportFrom) and node.module:
                if any(node.module == f or node.module.startswith(f"{f}.") for f in forbidden):
                    hits.append(f"{py_file}: from {node.module} import ...")
    assert hits == []


def test_eta_backlog_aware_and_post_surge_decay() -> None:
    """Backlog-aware rider sync increases with packed_wait and damps stale post-surge EWMA drift."""
    estimator = DecomposedETAEstimator()
    order = OrderEvent(
        order_id=202,
        placed_min=100.0,
        x_km=0.8,
        z_km=0.6,
        item_count=4,
        basket_weight_kg=1.2,
    )
    riders = [
        RiderState(
            rider_id=i,
            x_km=0.2,
            z_km=0.2,
            status=RiderStatus.IDLE,
        )
        for i in range(4)
    ]

    calm_store = DarkStoreState(
        store_id=0,
        code="DS-01",
        name="Calm Store",
        zone="Koramangala",
        x_km=0.0,
        z_km=0.0,
        lat=12.9352,
        lon=77.6245,
        active_pickers=4,
        packed_wait_count=0,
        queue_count=0,
        picking_count=1,
        ewma_dispatch_wait_min=0.5,
        ewma_residual_min=0.0,
    )
    backlog_store = calm_store.model_copy(
        update={"packed_wait_count": 18, "queue_count": 10, "picking_count": 4, "ewma_dispatch_wait_min": 3.0}
    )
    post_surge_store = calm_store.model_copy(
        update={"packed_wait_count": 0, "queue_count": 0, "ewma_dispatch_wait_min": 8.0, "ewma_residual_min": 6.0}
    )

    calm_snap = WorldSnapshot(session_id="s", sim_min=100.0, stores=[calm_store], riders=riders)
    backlog_snap = WorldSnapshot(session_id="s", sim_min=100.0, stores=[backlog_store], riders=riders)
    post_snap = WorldSnapshot(session_id="s", sim_min=100.0, stores=[post_surge_store], riders=riders)

    eta_calm = estimator.estimate_eta(order, calm_store, calm_snap)
    eta_backlog = estimator.estimate_eta(order, backlog_store, backlog_snap)
    eta_post = estimator.estimate_eta(order, post_surge_store, post_snap)

    assert eta_backlog.rider_sync_min > eta_calm.rider_sync_min + 5.0
    assert eta_backlog.total_min > eta_calm.total_min + 10.0
    # Post-surge EWMA drift (6.0) is damped to 0.65x when queue has cleared
    assert eta_post.residual_adjust_min < 6.0
    # Post-surge dispatch wait decays toward instantaneous Little's Law (0.45m)
    assert eta_post.rider_sync_min < 3.0
