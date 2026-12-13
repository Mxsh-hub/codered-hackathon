"""Causal module ablation runner across PULSE optimization components."""

from __future__ import annotations

import argparse
import csv
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from benchmarks.stress_latency import managed_core_engine
from engine.shared.contracts import DispatchPlan, OrderStatus, RuntimeMode, WorldSnapshot
from engine.simulator.lockstep import DualLockstepController
from engine.simulator.twin import ScenarioLoader


@dataclass(frozen=True)
class AblationArm:
    """Definition of a single causal ablation configuration."""

    name: str
    description: str
    overrides: Dict[str, Any]
    strip_jit_lookahead: bool = False
    strip_rebalance: bool = False


ABLATION_ARMS: Sequence[AblationArm] = (
    AblationArm(
        name="full_pulse",
        description="Full PULSE engine (routing + JIT + micro-batching + H3 rebalance)",
        overrides={},
    ),
    AblationArm(
        name="no_batching",
        description="Disable micro-batching (max_batch_override=1)",
        overrides={"max_batch_override": 1},
    ),
    AblationArm(
        name="no_jit_lookahead",
        description="Disable JIT pick-dispatch sync & pre-packed lookahead",
        overrides={"disable_jit_lookahead": True, "jit_lookahead_min": 0.0},
        strip_jit_lookahead=True,
    ),
    AblationArm(
        name="no_rebalance",
        description="Disable proactive H3 rider rebalancing",
        overrides={"disable_rebalance": True, "force_rebalance": False},
        strip_rebalance=True,
    ),
    AblationArm(
        name="baseline",
        description="1:1 FIFO nearest-rider baseline (kill_switch_to_baseline=True)",
        overrides={"kill_switch_to_baseline": True},
    ),
)


def _apply_plan_ablation(
    plan: DispatchPlan,
    snapshot: Optional[WorldSnapshot],
    arm: AblationArm,
) -> DispatchPlan:
    """Apply client-side plan filtering for ablation arms not natively stripped by Port 8001."""
    if not arm.strip_jit_lookahead and not arm.strip_rebalance:
        return plan

    updates: Dict[str, Any] = {}
    if arm.strip_rebalance:
        updates["reposition_commands"] = []

    if arm.strip_jit_lookahead:
        updates["pick_priorities"] = {}
        if snapshot is not None:
            packed_ids = {
                o.order_id
                for o in snapshot.active_orders
                if o.status == OrderStatus.PACKED_WAIT
            }
            filtered_assignments = []
            for asgn in plan.assignments:
                kept_orders = [oid for oid in asgn.order_ids if oid in packed_ids]
                if kept_orders:
                    kept_route = [
                        oid for oid in asgn.route_stop_order_ids if oid in packed_ids
                    ]
                    filtered_assignments.append(
                        asgn.model_copy(
                            update={
                                "order_ids": kept_orders,
                                "route_stop_order_ids": kept_route or kept_orders,
                            }
                        )
                    )
            updates["assignments"] = filtered_assignments

    return plan.model_copy(update=updates)


def _print_ablation_table(rows: Sequence[Dict[str, Any]]) -> None:
    """Print comparative ablation KPI table to stdout."""
    header = (
        f"{'Arm':<18} | {'Avg Deliv':>9} | {'P90 Deliv':>9} | {'SLA %':>7} | "
        f"{'Rain SLA':>8} | {'Cancels':>7} | {'Cost/Ord':>8} | {'Km/Ord':>6} | {'AvgBatch':>8}"
    )
    print("\n" + "=" * len(header))
    print("PULSE Causal Module Ablation Study")
    print("=" * len(header))
    print(header)
    print("-" * len(header))
    for r in rows:
        print(
            f"{r['arm']:<18} | {r['avg_delivery_min']:>8.2f}m | {r['p90_delivery_min']:>8.2f}m | "
            f"{r['within_sla_pct']:>6.2f}% | {r['rain_sla_pct']:>7.2f}% | "
            f"{r['cancelled_orders']:>7} | INR {r['cost_per_order_inr']:>4.2f} | "
            f"{r['km_per_order']:>6.2f} | {r['avg_batch_size']:>7.2f}x"
        )
    print("=" * len(header))


def run_ablation_study(
    scenario: str,
    seed: int,
    max_sim_min: float,
    export_path: Path,
    core_url: Optional[str] = None,
    drain_min: float = 25.0,
) -> List[Dict[str, Any]]:
    """Run all causal ablation configurations and export comparative KPIs to CSV."""
    cfg = ScenarioLoader.load(scenario)
    if max_sim_min < cfg.duration_min:
        cfg = cfg.model_copy(update={"duration_min": float(max_sim_min)})

    rows: List[Dict[str, Any]] = []
    with managed_core_engine(core_url) as active_url:
        for arm in ABLATION_ARMS:
            with DualLockstepController(
                scenario=cfg,
                mode=RuntimeMode.SIMULATION,
                seed=seed,
                core_engine_url=active_url,
            ) as controller:
                if arm.overrides:
                    controller._active_overrides.update(arm.overrides)
                    controller.client.override(
                        controller.session_id,
                        **{
                            k: v
                            for k, v in arm.overrides.items()
                            if k
                            in (
                                "max_batch_override",
                                "nudge_credit_inr",
                                "force_rebalance",
                                "kill_switch",
                                "kill_switch_to_baseline",
                            )
                        },
                    )

                if arm.strip_jit_lookahead or arm.strip_rebalance:
                    orig_solve_tick = controller.client.solve_tick

                    def _wrapped_solve_tick(
                        *args: Any,
                        _orig: Any = orig_solve_tick,
                        _arm: AblationArm = arm,
                        **kwargs: Any,
                    ) -> DispatchPlan:
                        plan = _orig(*args, **kwargs)
                        return _apply_plan_ablation(plan, kwargs.get("snapshot"), _arm)

                    controller.client.solve_tick = _wrapped_solve_tick  # type: ignore[method-assign]

                res = controller.run_full_day(drain_min=drain_min)
                assert res.pulse_kpis is not None
                k = res.pulse_kpis
                rows.append(
                    {
                        "scenario_id": res.scenario_id,
                        "seed": seed,
                        "arm": arm.name,
                        "description": arm.description,
                        "sim_min": round(res.sim_min, 2),
                        "total_placed": k.total_placed,
                        "completed_orders": k.completed_orders,
                        "cancelled_orders": k.cancelled_orders,
                        "avg_delivery_min": round(k.avg_delivery_min, 3),
                        "p90_delivery_min": round(k.p90_delivery_min, 3),
                        "within_sla_pct": round(k.within_sla_pct, 2),
                        "strict_10min_pct": round(k.strict_10min_pct, 2),
                        "rain_avg_delivery_min": round(k.rain_avg_delivery_min, 3),
                        "rain_sla_pct": round(k.rain_sla_pct, 2),
                        "cost_per_order_inr": round(k.cost_per_order_inr, 2),
                        "km_per_order": round(k.km_per_order, 3),
                        "avg_batch_size": round(k.avg_batch_size, 3),
                        "eta_mae_min": round(k.eta_mae_min, 3),
                        "gini_fairness": round(k.gini_fairness, 4),
                        "p99_dispatch_latency_ms": round(k.p99_dispatch_latency_ms, 3),
                    }
                )

    export_path.parent.mkdir(parents=True, exist_ok=True)
    if rows:
        with export_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
            writer.writeheader()
            writer.writerows(rows)

    _print_ablation_table(rows)
    print(f"Exported ablation CSV: {export_path}")
    return rows


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments for run_ablation.py."""
    parser = argparse.ArgumentParser(
        description="Run causal module ablation study for PULSE optimization components."
    )
    parser.add_argument(
        "--scenario",
        type=str,
        default="data/scenarios/sc01_monsoon_stockout.yaml",
        help="Scenario ID or YAML path (default: data/scenarios/sc01_monsoon_stockout.yaml).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=2026,
        help="Deterministic CRN seed (default: 2026).",
    )
    parser.add_argument(
        "--max-sim-min",
        type=float,
        default=960.0,
        help="Max simulation minutes (default: 960.0).",
    )
    parser.add_argument(
        "--export",
        type=str,
        default="results/ablation.csv",
        help="Output CSV path (default: results/ablation.csv).",
    )
    parser.add_argument(
        "--core-url",
        type=str,
        default=None,
        help="Optional Port 8001 Core Engine URL; spawns local uvicorn if omitted/stopped.",
    )
    parser.add_argument(
        "--drain-min",
        type=float,
        default=25.0,
        help="Tail drain minutes after scenario duration (default: 25.0).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entry point for run_ablation.py."""
    args = parse_args(argv)
    run_ablation_study(
        scenario=args.scenario,
        seed=args.seed,
        max_sim_min=args.max_sim_min,
        export_path=Path(args.export),
        core_url=args.core_url,
        drain_min=args.drain_min,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
