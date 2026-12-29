"""Multi-seed causal module ablation runner across PULSE optimization components."""

from __future__ import annotations

import argparse
import csv
import json
import math
import statistics
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from benchmarks.stress_latency import managed_core_engine
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.safety_audit import verify_safety_audit
from engine.shared.contracts import DispatchPlan, OrderStatus, RuntimeMode, WorldSnapshot
from engine.simulator.baseline import BaselinePolicy
from engine.simulator.lockstep import DualLockstepController
from engine.simulator.twin import ScenarioLoader, SimPyWorldTwin

DEFAULT_SEEDS: Tuple[int, ...] = (2026, 2027, 2028, 2029, 2030)

ABLATION_METRIC_KEYS: Tuple[Tuple[str, int], ...] = (
    ("total_placed", 2),
    ("completed_orders", 2),
    ("cancelled_orders", 2),
    ("fill_rate_pct", 2),
    ("completed_fulfillment_pct", 2),
    ("substituted_count", 2),
    ("failover_count", 2),
    ("flex_nudged_count", 2),
    ("flex_uptake_pct", 2),
    ("flex_nudge_cost_inr", 2),
    ("flex_avg_credit_inr", 2),
    ("avg_delivery_min", 3),
    ("p90_delivery_min", 3),
    ("strict_10min_pct", 2),
    ("within_promised_sla_pct", 2),
    ("rain_order_count", 2),
    ("rain_avg_delivery_min", 3),
    ("rain_sla_pct", 2),
    ("rain_14min_pct", 2),
    ("cost_per_order_inr", 2),
    ("km_per_order", 3),
    ("avg_batch_size", 3),
    ("rider_utilization_pct", 2),
    ("eta_mae_min", 3),
    ("gini_fairness", 4),
    ("p99_dispatch_latency_ms", 3),
)


@dataclass(frozen=True)
class AblationArm:
    """Definition of a single causal ablation configuration."""

    name: str
    description: str
    overrides: Dict[str, Any]
    strip_jit_lookahead: bool = False
    strip_rebalance: bool = False
    use_baseline_with_swaps: bool = False
    use_pure_baseline: bool = False


ABLATION_ARMS: Sequence[AblationArm] = (
    AblationArm(
        name="full_pulse",
        description="Full Rapid Flow engine (routing + JIT + micro-batching + H3 rebalance)",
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
        name="baseline_with_swaps",
        description="1:1 FIFO nearest-rider baseline + same-store SKU substitutions only",
        overrides={},
        use_baseline_with_swaps=True,
    ),
    AblationArm(
        name="baseline",
        description="1:1 FIFO nearest-rider baseline (no swaps, no failover, no batching)",
        overrides={},
        use_pure_baseline=True,
    ),
)


def _mean_std(values: Sequence[float]) -> Tuple[float, float]:
    """Compute arithmetic mean and sample standard deviation (ddof=1)."""
    if not values:
        return 0.0, 0.0
    mean_v = statistics.fmean(values)
    std_v = statistics.stdev(values) if len(values) >= 2 else 0.0
    return mean_v, std_v


def _parse_seeds(raw: str) -> List[int]:
    """Parse comma-separated deterministic integer seeds."""
    seeds = [int(tok.strip()) for tok in raw.split(",") if tok.strip()]
    if not seeds:
        raise ValueError("At least one seed must be provided via --seeds.")
    return seeds


def _extract_fill_rate_pct(kpis: Any) -> float:
    """Return explicit fill_rate_pct (non-cancelled stock-availability share)."""
    explicit = getattr(kpis, "fill_rate_pct", None)
    if explicit is not None:
        return float(explicit)
    total = float(getattr(kpis, "total_placed", 0) or 0)
    cancelled = float(getattr(kpis, "cancelled_orders", 0) or 0)
    return ((total - cancelled) / total * 100.0) if total > 0.0 else 0.0


def _extract_completed_fulfillment_pct(kpis: Any) -> float:
    """Return completed_fulfillment_pct (delivered orders / total placed)."""
    explicit = getattr(kpis, "completed_fulfillment_pct", None)
    if explicit is not None:
        return float(explicit)
    total = float(getattr(kpis, "total_placed", 0) or 0)
    completed = float(getattr(kpis, "completed_orders", 0) or 0)
    return (completed / total * 100.0) if total > 0.0 else 0.0


def _extract_rider_utilization_pct(kpis: Any) -> float:
    """Return explicit rider_utilization_pct from KPIs (0.0 if absent)."""
    explicit = getattr(kpis, "rider_utilization_pct", None)
    return float(explicit) if explicit is not None else 0.0


def _extract_flex_economics(kpis: Any) -> Tuple[int, float, float]:
    """Return (flex_nudged_count, total_flex_nudge_cost_inr, avg_credit_per_nudge_inr)."""
    nudged = int(getattr(kpis, "flex_nudged_count", 0) or 0)
    cost = getattr(kpis, "flex_nudge_cost_inr", None)
    if cost is None:
        cb = getattr(kpis, "cost_breakdown", None)
        if cb is not None:
            cost = getattr(cb, "nudge_credit_total_inr", None)
    cost_f = float(cost) if cost is not None else 0.0
    explicit_avg = getattr(kpis, "avg_flex_nudge_credit_inr", None)
    if explicit_avg is not None:
        avg_credit = float(explicit_avg)
    else:
        avg_credit = (cost_f / nudged) if nudged > 0 else 0.0
    return nudged, cost_f, avg_credit


def _extract_routing_mode(kpis: Any) -> str:
    """Return explicit honest routing_mode string, defaulting to haversine_1.32x."""
    raw = getattr(kpis, "routing_mode", None)
    if raw is None or not str(raw).strip():
        return "haversine_1.32x"
    return str(raw).strip()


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
    """Print comparative mean +/- std ablation KPI table to stdout."""
    header = (
        f"{'Arm':<20} | {'N':>2} | {'Avg (m)':>13} | {'P90 (m)':>13} | "
        f"{'<=10m':>13} | {'Rain<=14m':>12} | {'Fill%':>6} | {'Cost/Ord':>11} | "
        f"{'Km/Ord':>6} | {'MAE':>11} | {'Safe':>5}"
    )
    print("\n" + "=" * len(header))
    print("Rapid Flow Multi-Seed Causal Module Ablation Study (mean +/- sample std)")
    print("=" * len(header))
    print(header)
    print("-" * len(header))
    for r in rows:
        avg_s = f"{r['avg_delivery_min_mean']:.2f}+/-{r['avg_delivery_min_std']:.2f}"
        p90_s = f"{r['p90_delivery_min_mean']:.2f}+/-{r['p90_delivery_min_std']:.2f}"
        s10_s = f"{r['strict_10min_pct_mean']:.1f}+/-{r['strict_10min_pct_std']:.1f}%"
        r14_s = (
            f"{r['rain_14min_pct_mean']:.1f}+/-{r['rain_14min_pct_std']:.1f}%"
            if r["rain_order_count_mean"] > 0
            else "N/A"
        )
        cost_s = f"INR {r['cost_per_order_inr_mean']:.2f}"
        mae_s = f"{r['eta_mae_min_mean']:.2f}+/-{r['eta_mae_min_std']:.2f}"
        safe_s = f"{r['safety_passed_count']}/{r['safety_total_seeds']}"
        print(
            f"{r['arm']:<20} | {r['n_seeds']:>2} | {avg_s:>13} | {p90_s:>13} | "
            f"{s10_s:>13} | {r14_s:>12} | {r['fill_rate_pct_mean']:>5.1f}% | "
            f"{cost_s:>11} | {r['km_per_order_mean']:>6.3f} | {mae_s:>11} | {safe_s:>5}"
        )
    print("=" * len(header))


def _run_baseline_arm(
    cfg: Any,
    seed: int,
    drain_min: float,
    *,
    allow_swaps: bool,
    session_tag: str,
) -> Tuple[str, float, Any]:
    """Run BaselinePolicy on the identical SimPyWorldTwin order stream."""
    policy = BaselinePolicy(
        detour_factor=cfg.road_detour_factor,
        allow_swaps=allow_swaps,
    )
    twin = SimPyWorldTwin(
        scenario=cfg,
        seed=seed,
        policy=policy,
        session_id=f"ablation-{session_tag}-{seed}",
    )
    dt_min = twin.dt_min
    main_ticks = int(math.ceil(max(0.0, cfg.duration_min - twin.sim_min) / dt_min - 1e-9))
    for _ in range(main_ticks):
        twin.step_tick(policy)
    max_drain_ticks = max(0, int(round(max(0.0, drain_min) / dt_min)))
    for _ in range(max_drain_ticks):
        if not twin.active_orders:
            break
        twin.step_tick(policy)
    return cfg.scenario_id, twin.sim_min, compute_kpis(twin)


def _write_csv(path: Path, rows: Sequence[Dict[str, Any]]) -> None:
    """Write a non-empty list of flat dictionaries to CSV."""
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def _build_arm_summary(
    scenario_id: str,
    arm: AblationArm,
    arm_rows: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Aggregate per-seed ablation rows for one arm into mean +/- sample-std summary."""
    n = len(arm_rows)
    seeds = [int(r["seed"]) for r in arm_rows]
    routing_modes = sorted({str(r["routing_mode"]) for r in arm_rows})
    routing_mode = routing_modes[0] if len(routing_modes) == 1 else "|".join(routing_modes)
    safety_passed_count = sum(1 for r in arm_rows if r["safety_passed"])
    summary: Dict[str, Any] = {
        "scenario_id": scenario_id,
        "arm": arm.name,
        "description": arm.description,
        "n_seeds": n,
        "seeds": ",".join(str(s) for s in seeds),
        "std_kind": "sample_ddof1",
        "routing_mode": routing_mode,
        "safety_passed_count": safety_passed_count,
        "safety_total_seeds": n,
        "all_seeds_safety_passed": safety_passed_count == n,
    }
    for key, decimals in ABLATION_METRIC_KEYS:
        vals = [float(r[key]) for r in arm_rows]
        m, s = _mean_std(vals)
        summary[f"{key}_mean"] = round(m, decimals)
        summary[f"{key}_std"] = round(s, decimals)

    summary["strict_10min_pct"] = summary["strict_10min_pct_mean"]
    summary["within_promised_sla_pct"] = summary["within_promised_sla_pct_mean"]
    total_nudges = sum(int(r["flex_nudged_count"]) for r in arm_rows)
    total_nudge_cost = sum(float(r["flex_nudge_cost_inr"]) for r in arm_rows)
    summary["flex_weighted_avg_credit_inr"] = (
        round(total_nudge_cost / total_nudges, 2) if total_nudges > 0 else 0.0
    )
    return summary


def _compute_rebalance_delta(summary_rows: Sequence[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Compare full_pulse vs no_rebalance mean metrics for the H3 honesty gate."""
    by_arm = {r["arm"]: r for r in summary_rows}
    if "full_pulse" not in by_arm or "no_rebalance" not in by_arm:
        return None
    fp = by_arm["full_pulse"]
    nr = by_arm["no_rebalance"]
    metrics = (
        ("avg_delivery_min_mean", "lower_is_better", 3),
        ("p90_delivery_min_mean", "lower_is_better", 3),
        ("strict_10min_pct_mean", "higher_is_better", 2),
        ("rain_14min_pct_mean", "higher_is_better", 2),
        ("cost_per_order_inr_mean", "lower_is_better", 2),
        ("km_per_order_mean", "lower_is_better", 3),
        ("eta_mae_min_mean", "lower_is_better", 3),
        ("gini_fairness_mean", "lower_is_better", 4),
    )
    deltas: Dict[str, Any] = {}
    wins = 0
    losses = 0
    for key, direction, decimals in metrics:
        diff = round(float(fp[key]) - float(nr[key]), decimals)
        improved = (diff < 0.0) if direction == "lower_is_better" else (diff > 0.0)
        worsened = (diff > 0.0) if direction == "lower_is_better" else (diff < 0.0)
        if improved:
            wins += 1
        elif worsened:
            losses += 1
        deltas[key] = {
            "full_pulse": fp[key],
            "no_rebalance": nr[key],
            "delta_full_minus_no_rebalance": diff,
            "direction": direction,
            "full_pulse_better": improved,
        }
    return {
        "metrics_improved": wins,
        "metrics_worsened": losses,
        "net_lift_recommended_on": wins > losses
        and fp["avg_delivery_min_mean"] <= nr["avg_delivery_min_mean"]
        and fp["cost_per_order_inr_mean"] <= nr["cost_per_order_inr_mean"],
        "comparisons": deltas,
    }


def run_ablation_study(
    scenario: str,
    seeds: Sequence[int],
    max_sim_min: float,
    export_path: Path,
    core_url: Optional[str] = None,
    drain_min: float = 25.0,
    arm_filter: Optional[Sequence[str]] = None,
) -> List[Dict[str, Any]]:
    """Run causal ablation arms across deterministic seeds and export CSV/JSON summaries."""
    base_cfg = ScenarioLoader.load(scenario)
    if max_sim_min < base_cfg.duration_min:
        base_cfg = base_cfg.model_copy(update={"duration_min": float(max_sim_min)})

    selected_arms = (
        [a for a in ABLATION_ARMS if a.name in set(arm_filter)]
        if arm_filter
        else list(ABLATION_ARMS)
    )
    if not selected_arms:
        raise ValueError(f"No matching ablation arms for filter: {arm_filter}")

    all_seed_rows: List[Dict[str, Any]] = []
    summary_rows: List[Dict[str, Any]] = []
    runs_by_arm: Dict[str, List[Dict[str, Any]]] = {}

    total_runs = len(selected_arms) * len(seeds)
    run_idx = 0

    with managed_core_engine(core_url) as active_url:
        for arm in selected_arms:
            arm_rows: List[Dict[str, Any]] = []
            for seed in seeds:
                run_idx += 1
                t0 = time.perf_counter()
                cfg = base_cfg.model_copy(update={"seed": int(seed)})

                if arm.use_baseline_with_swaps:
                    scenario_id, sim_min, k = _run_baseline_arm(
                        cfg,
                        int(seed),
                        drain_min,
                        allow_swaps=True,
                        session_tag="baseline-swaps",
                    )
                elif arm.use_pure_baseline:
                    scenario_id, sim_min, k = _run_baseline_arm(
                        cfg,
                        int(seed),
                        drain_min,
                        allow_swaps=False,
                        session_tag="baseline",
                    )
                else:
                    with DualLockstepController(
                        scenario=cfg,
                        mode=RuntimeMode.SIMULATION,
                        seed=int(seed),
                        core_engine_url=active_url,
                    ) as controller:
                        if arm.overrides:
                            controller._active_overrides.update(arm.overrides)
                            forwarded = {
                                k_name: v
                                for k_name, v in arm.overrides.items()
                                if k_name
                                in (
                                    "max_batch_override",
                                    "nudge_credit_inr",
                                    "force_rebalance",
                                    "kill_switch",
                                    "kill_switch_to_baseline",
                                    "disable_rebalance",
                                    "enable_repositioning",
                                )
                            }
                            if forwarded:
                                try:
                                    controller.client.override(controller.session_id, **forwarded)
                                except TypeError:
                                    # Backward-compat if CoreEngineHttpClient.override lacks new kwargs
                                    compat = {
                                        k_name: v
                                        for k_name, v in forwarded.items()
                                        if k_name
                                        in (
                                            "max_batch_override",
                                            "nudge_credit_inr",
                                            "force_rebalance",
                                            "kill_switch",
                                            "kill_switch_to_baseline",
                                        )
                                    }
                                    if compat:
                                        controller.client.override(controller.session_id, **compat)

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
                        scenario_id = res.scenario_id
                        sim_min = res.sim_min
                        k = res.pulse_kpis

                audit = verify_safety_audit(
                    k,
                    enforce_eta_mae=not (arm.use_pure_baseline or arm.use_baseline_with_swaps),
                )
                flex_nudged, flex_cost_inr, flex_avg_credit = _extract_flex_economics(k)
                row = {
                    "scenario_id": scenario_id,
                    "seed": int(seed),
                    "arm": arm.name,
                    "description": arm.description,
                    "routing_mode": _extract_routing_mode(k),
                    "sim_min": round(sim_min, 2),
                    "total_placed": k.total_placed,
                    "completed_orders": k.completed_orders,
                    "cancelled_orders": k.cancelled_orders,
                    "fill_rate_pct": round(_extract_fill_rate_pct(k), 2),
                    "completed_fulfillment_pct": round(_extract_completed_fulfillment_pct(k), 2),
                    "substituted_count": k.substituted_count,
                    "failover_count": k.failover_count,
                    "flex_nudged_count": flex_nudged,
                    "flex_uptake_pct": round(k.flex_uptake_pct, 2),
                    "flex_nudge_cost_inr": round(flex_cost_inr, 2),
                    "flex_avg_credit_inr": round(flex_avg_credit, 2),
                    "avg_delivery_min": round(k.avg_delivery_min, 3),
                    "p90_delivery_min": round(k.p90_delivery_min, 3),
                    "within_sla_pct": round(k.within_sla_pct, 2),
                    "within_promised_sla_pct": round(k.within_sla_pct, 2),
                    "strict_10min_pct": round(k.strict_10min_pct, 2),
                    "rain_order_count": k.rain_order_count,
                    "rain_avg_delivery_min": round(k.rain_avg_delivery_min, 3),
                    "rain_sla_pct": round(k.rain_sla_pct, 2),
                    "rain_14min_pct": round(k.rain_14min_pct, 2),
                    "cost_per_order_inr": round(k.cost_per_order_inr, 2),
                    "km_per_order": round(k.km_per_order, 3),
                    "avg_batch_size": round(k.avg_batch_size, 3),
                    "rider_utilization_pct": round(_extract_rider_utilization_pct(k), 2),
                    "eta_mae_min": round(k.eta_mae_min, 3),
                    "gini_fairness": round(k.gini_fairness, 4),
                    "p99_dispatch_latency_ms": round(k.p99_dispatch_latency_ms, 3),
                    "safety_passed": audit.passed,
                    "safety_violations": "; ".join(audit.violations),
                }
                arm_rows.append(row)
                all_seed_rows.append(row)
                elapsed = time.perf_counter() - t0
                print(
                    f"[{run_idx}/{total_runs}] {scenario_id} arm={arm.name} seed={seed} "
                    f"avg={row['avg_delivery_min']:.2f}m strict10={row['strict_10min_pct']:.2f}% "
                    f"cost=INR {row['cost_per_order_inr']:.2f} mae={row['eta_mae_min']:.3f}m "
                    f"({elapsed:.1f}s)",
                    flush=True,
                )

            runs_by_arm[arm.name] = arm_rows
            summary_rows.append(_build_arm_summary(base_cfg.scenario_id, arm, arm_rows))

    rebalance_delta = _compute_rebalance_delta(summary_rows)
    export_path.parent.mkdir(parents=True, exist_ok=True)
    if summary_rows:
        _write_csv(export_path, summary_rows)
        seeds_csv_path = export_path.with_name(f"{export_path.stem}_seeds.csv")
        _write_csv(seeds_csv_path, all_seed_rows)
        json_path = export_path.with_suffix(".json")
        routing_modes = sorted({str(r["routing_mode"]) for r in summary_rows})
        json_path.write_text(
            json.dumps(
                {
                    "scenario_id": summary_rows[0]["scenario_id"],
                    "n_seeds": len(seeds),
                    "seeds": list(seeds),
                    "std_kind": "sample_ddof1",
                    "routing_mode": (
                        routing_modes[0] if len(routing_modes) == 1 else "|".join(routing_modes)
                    ),
                    "rebalance_vs_full_pulse": rebalance_delta,
                    "arms": summary_rows,
                    "runs": runs_by_arm,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        print(f"Exported ablation JSON: {json_path}")
        print(f"Exported ablation per-seed CSV: {seeds_csv_path}")

    _print_ablation_table(summary_rows)
    if rebalance_delta is not None:
        print(
            f"H3 Honesty Gate: full_pulse vs no_rebalance -> "
            f"improved={rebalance_delta['metrics_improved']}, "
            f"worsened={rebalance_delta['metrics_worsened']}, "
            f"recommended_on={rebalance_delta['net_lift_recommended_on']}"
        )
    print(f"Exported ablation summary CSV: {export_path}")
    return summary_rows


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments for run_ablation.py."""
    parser = argparse.ArgumentParser(
        description="Run multi-seed causal module ablation study for PULSE optimization components."
    )
    parser.add_argument(
        "--scenario",
        type=str,
        default="data/scenarios/sc01_monsoon_stockout.yaml",
        help="Scenario ID or YAML path (default: data/scenarios/sc01_monsoon_stockout.yaml).",
    )
    parser.add_argument(
        "--seeds",
        type=str,
        default=",".join(str(s) for s in DEFAULT_SEEDS),
        help="Comma-separated deterministic CRN seeds (default: 2026,2027,2028,2029,2030).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Optional single-seed shorthand (overrides --seeds if supplied).",
    )
    parser.add_argument(
        "--arms",
        type=str,
        default=None,
        help="Optional comma-separated subset of ablation arm names.",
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
        help="Output summary CSV path (default: results/ablation.csv).",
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
    seeds = [args.seed] if args.seed is not None else _parse_seeds(args.seeds)
    arm_filter = (
        [a.strip() for a in args.arms.split(",") if a.strip()]
        if args.arms
        else None
    )
    run_ablation_study(
        scenario=args.scenario,
        seeds=seeds,
        max_sim_min=args.max_sim_min,
        export_path=Path(args.export),
        core_url=args.core_url,
        drain_min=args.drain_min,
        arm_filter=arm_filter,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
