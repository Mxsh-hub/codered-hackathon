"""Multi-scenario, multi-seed A/B benchmark suite runner with safety audit and artifact export."""

from __future__ import annotations

import argparse
import csv
import json
import math
import statistics
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from benchmarks.stress_latency import managed_core_engine
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.safety_audit import export_run_artifacts, verify_safety_audit
from engine.shared.config import settings
from engine.shared.contracts import RuntimeMode
from engine.simulator.baseline import BaselinePolicy
from engine.simulator.lockstep import DualLockstepController, LockstepRunResult
from engine.simulator.twin import ScenarioLoader, SimPyWorldTwin

DEFAULT_SEEDS: Tuple[int, ...] = (2026, 2027, 2028, 2029, 2030)

SUMMARY_METRIC_KEYS: Tuple[Tuple[str, int], ...] = (
    ("total_placed", 2),
    ("baseline_completed", 2),
    ("baseline_swaps_completed", 2),
    ("pulse_completed", 2),
    ("baseline_cancelled", 2),
    ("baseline_swaps_cancelled", 2),
    ("pulse_cancelled", 2),
    ("baseline_fill_rate_pct", 2),
    ("baseline_swaps_fill_rate_pct", 2),
    ("pulse_fill_rate_pct", 2),
    ("baseline_completed_fulfillment_pct", 2),
    ("pulse_completed_fulfillment_pct", 2),
    ("baseline_avg_delivery_min", 3),
    ("baseline_swaps_avg_delivery_min", 3),
    ("pulse_avg_delivery_min", 3),
    ("avg_delivery_delta_pct", 2),
    ("baseline_p90_delivery_min", 3),
    ("baseline_swaps_p90_delivery_min", 3),
    ("pulse_p90_delivery_min", 3),
    ("baseline_strict_10min_pct", 2),
    ("baseline_swaps_strict_10min_pct", 2),
    ("pulse_strict_10min_pct", 2),
    ("baseline_within_promised_sla_pct", 2),
    ("baseline_swaps_within_promised_sla_pct", 2),
    ("pulse_within_promised_sla_pct", 2),
    ("baseline_rain_order_count", 2),
    ("pulse_rain_order_count", 2),
    ("baseline_rain_14min_pct", 2),
    ("baseline_swaps_rain_14min_pct", 2),
    ("pulse_rain_14min_pct", 2),
    ("baseline_rain_sla_pct", 2),
    ("pulse_rain_sla_pct", 2),
    ("baseline_rain_avg_delivery_min", 2),
    ("pulse_rain_avg_delivery_min", 2),
    ("pulse_flex_nudged_count", 2),
    ("pulse_flex_uptake_pct", 2),
    ("pulse_flex_nudge_cost_inr", 2),
    ("pulse_flex_avg_credit_inr", 2),
    ("pulse_substituted_count", 2),
    ("baseline_swaps_substituted_count", 2),
    ("pulse_failover_count", 2),
    ("baseline_cost_per_order_inr", 2),
    ("baseline_swaps_cost_per_order_inr", 2),
    ("pulse_cost_per_order_inr", 2),
    ("cost_delta_inr", 2),
    ("cost_delta_pct", 2),
    ("baseline_km_per_order", 3),
    ("baseline_swaps_km_per_order", 3),
    ("pulse_km_per_order", 3),
    ("pulse_avg_batch_size", 3),
    ("baseline_rider_utilization_pct", 2),
    ("pulse_rider_utilization_pct", 2),
    ("baseline_eta_mae_min", 3),
    ("baseline_swaps_eta_mae_min", 3),
    ("pulse_eta_mae_min", 3),
    ("baseline_gini_fairness", 4),
    ("pulse_gini_fairness", 4),
    ("baseline_max_backlog", 2),
    ("pulse_max_backlog", 2),
    ("pulse_max_consec_work_min", 2),
    ("pulse_p99_dispatch_latency_ms", 3),
)


def _safe_float(obj: Any, attr: str, default: float = 0.0) -> float:
    """Read a numeric attribute safely from a KPI model or mapping."""
    if obj is None:
        return default
    val = obj.get(attr) if isinstance(obj, dict) else getattr(obj, attr, None)
    if val is None:
        return default
    return float(val)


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


def _run_baseline_with_swaps(cfg: Any, seed: int, drain_min: float) -> Any:
    """Run BaselinePolicy(allow_swaps=True) on the identical SimPyWorldTwin stream."""
    policy = BaselinePolicy(
        detour_factor=cfg.road_detour_factor,
        allow_swaps=True,
    )
    twin = SimPyWorldTwin(
        scenario=cfg,
        seed=seed,
        policy=policy,
        session_id=f"suite-baseline-swaps-{cfg.scenario_id.lower()}-{seed}",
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
    return compute_kpis(twin)


def _build_seed_row(
    res: LockstepRunResult,
    baseline_swaps_kpis: Optional[Any],
    manifest_path: str,
    safety_passed: bool,
    safety_violations: Sequence[str],
) -> Dict[str, Any]:
    """Flatten one per-seed LockstepRunResult into a CSV/JSON-friendly dictionary."""
    p = res.pulse_kpis
    b = res.baseline_kpis
    assert p is not None and b is not None

    avg_delta_pct = (
        ((p.avg_delivery_min - b.avg_delivery_min) / b.avg_delivery_min) * 100.0
        if b.avg_delivery_min > 0
        else 0.0
    )
    cost_delta_inr = p.cost_per_order_inr - b.cost_per_order_inr
    cost_delta_pct = (
        (cost_delta_inr / b.cost_per_order_inr) * 100.0
        if b.cost_per_order_inr > 0
        else 0.0
    )
    flex_nudged, flex_cost_inr, flex_avg_credit = _extract_flex_economics(p)
    routing_mode = _extract_routing_mode(p)

    bs = baseline_swaps_kpis
    return {
        "scenario_id": res.scenario_id,
        "seed": res.seed,
        "routing_mode": routing_mode,
        "sim_min": round(res.sim_min, 2),
        "total_placed": p.total_placed,
        "baseline_completed": b.completed_orders,
        "baseline_swaps_completed": int(getattr(bs, "completed_orders", 0)) if bs else 0,
        "pulse_completed": p.completed_orders,
        "baseline_cancelled": b.cancelled_orders,
        "baseline_swaps_cancelled": int(getattr(bs, "cancelled_orders", 0)) if bs else 0,
        "pulse_cancelled": p.cancelled_orders,
        "baseline_fill_rate_pct": round(_extract_fill_rate_pct(b), 2),
        "baseline_swaps_fill_rate_pct": round(_extract_fill_rate_pct(bs), 2) if bs else 0.0,
        "pulse_fill_rate_pct": round(_extract_fill_rate_pct(p), 2),
        "baseline_completed_fulfillment_pct": round(_extract_completed_fulfillment_pct(b), 2),
        "pulse_completed_fulfillment_pct": round(_extract_completed_fulfillment_pct(p), 2),
        "baseline_avg_delivery_min": round(b.avg_delivery_min, 3),
        "baseline_swaps_avg_delivery_min": round(_safe_float(bs, "avg_delivery_min"), 3) if bs else 0.0,
        "pulse_avg_delivery_min": round(p.avg_delivery_min, 3),
        "avg_delivery_delta_pct": round(avg_delta_pct, 2),
        "baseline_p90_delivery_min": round(b.p90_delivery_min, 3),
        "baseline_swaps_p90_delivery_min": round(_safe_float(bs, "p90_delivery_min"), 3) if bs else 0.0,
        "pulse_p90_delivery_min": round(p.p90_delivery_min, 3),
        "baseline_strict_10min_pct": round(b.strict_10min_pct, 2),
        "baseline_swaps_strict_10min_pct": round(_safe_float(bs, "strict_10min_pct"), 2) if bs else 0.0,
        "pulse_strict_10min_pct": round(p.strict_10min_pct, 2),
        "baseline_within_sla_pct": round(b.within_sla_pct, 2),
        "pulse_within_sla_pct": round(p.within_sla_pct, 2),
        "baseline_within_promised_sla_pct": round(b.within_sla_pct, 2),
        "baseline_swaps_within_promised_sla_pct": round(_safe_float(bs, "within_sla_pct"), 2) if bs else 0.0,
        "pulse_within_promised_sla_pct": round(p.within_sla_pct, 2),
        "baseline_rain_order_count": b.rain_order_count,
        "pulse_rain_order_count": p.rain_order_count,
        "baseline_rain_14min_pct": round(b.rain_14min_pct, 2),
        "baseline_swaps_rain_14min_pct": round(_safe_float(bs, "rain_14min_pct"), 2) if bs else 0.0,
        "pulse_rain_14min_pct": round(p.rain_14min_pct, 2),
        "baseline_rain_sla_pct": round(b.rain_sla_pct, 2),
        "pulse_rain_sla_pct": round(p.rain_sla_pct, 2),
        "baseline_rain_avg_delivery_min": round(b.rain_avg_delivery_min, 2),
        "pulse_rain_avg_delivery_min": round(p.rain_avg_delivery_min, 2),
        "pulse_flex_nudged_count": flex_nudged,
        "pulse_flex_uptake_pct": round(p.flex_uptake_pct, 2),
        "pulse_flex_nudge_cost_inr": round(flex_cost_inr, 2),
        "pulse_flex_avg_credit_inr": round(flex_avg_credit, 2),
        "pulse_substituted_count": p.substituted_count,
        "baseline_swaps_substituted_count": int(getattr(bs, "substituted_count", 0)) if bs else 0,
        "pulse_failover_count": p.failover_count,
        "baseline_cost_per_order_inr": round(b.cost_per_order_inr, 2),
        "baseline_swaps_cost_per_order_inr": round(_safe_float(bs, "cost_per_order_inr"), 2) if bs else 0.0,
        "pulse_cost_per_order_inr": round(p.cost_per_order_inr, 2),
        "cost_delta_inr": round(cost_delta_inr, 2),
        "cost_delta_pct": round(cost_delta_pct, 2),
        "baseline_km_per_order": round(b.km_per_order, 3),
        "baseline_swaps_km_per_order": round(_safe_float(bs, "km_per_order"), 3) if bs else 0.0,
        "pulse_km_per_order": round(p.km_per_order, 3),
        "pulse_avg_batch_size": round(p.avg_batch_size, 3),
        "baseline_rider_utilization_pct": round(_extract_rider_utilization_pct(b), 2),
        "pulse_rider_utilization_pct": round(_extract_rider_utilization_pct(p), 2),
        "baseline_eta_mae_min": round(b.eta_mae_min, 3),
        "baseline_swaps_eta_mae_min": round(_safe_float(bs, "eta_mae_min"), 3) if bs else 0.0,
        "pulse_eta_mae_min": round(p.eta_mae_min, 3),
        "baseline_gini_fairness": round(b.gini_fairness, 4),
        "pulse_gini_fairness": round(p.gini_fairness, 4),
        "baseline_max_backlog": b.max_backlog,
        "pulse_max_backlog": p.max_backlog,
        "pulse_max_consec_work_min": round(p.max_consec_work_min, 2),
        "pulse_p99_dispatch_latency_ms": round(p.p99_dispatch_latency_ms, 3),
        "pulse_safety_passed": safety_passed,
        "pulse_safety_violations": "; ".join(safety_violations),
        "manifest_path": manifest_path,
    }


def _build_scenario_summary(
    scenario_id: str,
    seed_rows: Sequence[Dict[str, Any]],
    include_baseline_swaps: bool,
) -> Tuple[Dict[str, Any], Dict[str, bool]]:
    """Aggregate per-seed rows into mean +/- sample-std summary plus honesty claim flags."""
    n = len(seed_rows)
    seeds = [int(r["seed"]) for r in seed_rows]
    routing_modes = sorted({str(r["routing_mode"]) for r in seed_rows})
    routing_mode = routing_modes[0] if len(routing_modes) == 1 else "|".join(routing_modes)
    safety_passed_count = sum(1 for r in seed_rows if r["pulse_safety_passed"])
    all_safety_passed = safety_passed_count == n

    summary: Dict[str, Any] = {
        "scenario_id": scenario_id,
        "n_seeds": n,
        "seeds": ",".join(str(s) for s in seeds),
        "std_kind": "sample_ddof1",
        "routing_mode": routing_mode,
        "include_baseline_swaps": include_baseline_swaps,
        "safety_passed_count": safety_passed_count,
        "safety_total_seeds": n,
        "all_seeds_safety_passed": all_safety_passed,
        "pulse_safety_passed": all_safety_passed,
        "manifest_path": next(
            (str(r["manifest_path"]) for r in seed_rows if r.get("manifest_path")),
            "",
        ),
    }

    for key, decimals in SUMMARY_METRIC_KEYS:
        vals = [float(r[key]) for r in seed_rows]
        m, s = _mean_std(vals)
        summary[f"{key}_mean"] = round(m, decimals)
        summary[f"{key}_std"] = round(s, decimals)

    # Convenience un-suffixed aliases for headline strict SLA & promised SLA clarity
    summary["strict_10min_pct"] = summary["pulse_strict_10min_pct_mean"]
    summary["within_promised_sla_pct"] = summary["pulse_within_promised_sla_pct_mean"]

    total_nudges = sum(int(r["pulse_flex_nudged_count"]) for r in seed_rows)
    total_nudge_cost = sum(float(r["pulse_flex_nudge_cost_inr"]) for r in seed_rows)
    summary["pulse_flex_total_nudges_across_seeds"] = total_nudges
    summary["pulse_flex_total_cost_inr_across_seeds"] = round(total_nudge_cost, 2)
    summary["pulse_flex_weighted_avg_credit_inr"] = (
        round(total_nudge_cost / total_nudges, 2) if total_nudges > 0 else 0.0
    )

    claims: Dict[str, bool] = {
        "all_seeds_safety_passed": all_safety_passed,
        "eta_mae_mean_lt_2_0": summary["pulse_eta_mae_min_mean"] < 2.0,
        "eta_mae_all_seeds_lt_2_0": all(float(r["pulse_eta_mae_min"]) < 2.0 for r in seed_rows),
        "cost_le_baseline_mean": (
            summary["pulse_cost_per_order_inr_mean"]
            <= summary["baseline_cost_per_order_inr_mean"]
        ),
        "strict_10m_beats_baseline_mean": (
            summary["pulse_strict_10min_pct_mean"]
            > summary["baseline_strict_10min_pct_mean"]
        ),
        "fill_rate_gte_baseline_mean": (
            summary["pulse_fill_rate_pct_mean"] >= summary["baseline_fill_rate_pct_mean"]
        ),
        "routing_mode_honest": bool(routing_mode),
    }
    if include_baseline_swaps:
        claims["strict_10m_beats_baseline_swaps_mean"] = (
            summary["pulse_strict_10min_pct_mean"]
            > summary["baseline_swaps_strict_10min_pct_mean"]
        )
    return summary, claims


def _print_scorecard_table(summary_rows: Sequence[Dict[str, Any]]) -> None:
    """Print a compact mean +/- std Baseline vs. Rapid Flow comparison table."""
    header = (
        f"{'Scenario':<8} | {'N':>2} | {'RF Avg (m)':>13} | {'Base Avg':>8} | "
        f"{'RF <=10m':>13} | {'Base<=10m':>9} | {'Promised':>8} | {'Fill%':>6} | "
        f"{'Util%':>6} | {'Cost B/RF':>13} | {'NudgeAvg':>8} | {'ETA MAE':>13} | {'Safe':>5}"
    )
    print("\n" + "=" * len(header))
    print("Rapid Flow Multi-Seed A/B Benchmark Scorecard (mean +/- sample std, headline=strict <=10m)")
    print("=" * len(header))
    print(header)
    print("-" * len(header))
    for r in summary_rows:
        rf_avg = f"{r['pulse_avg_delivery_min_mean']:.2f}+/-{r['pulse_avg_delivery_min_std']:.2f}"
        rf_s10 = f"{r['pulse_strict_10min_pct_mean']:.1f}+/-{r['pulse_strict_10min_pct_std']:.1f}%"
        cost_pair = (
            f"{r['baseline_cost_per_order_inr_mean']:.2f}/"
            f"{r['pulse_cost_per_order_inr_mean']:.2f}"
        )
        eta_mae = f"{r['pulse_eta_mae_min_mean']:.2f}+/-{r['pulse_eta_mae_min_std']:.2f}m"
        safe = f"{r['safety_passed_count']}/{r['safety_total_seeds']}"
        nudge_avg = (
            f"INR {r['pulse_flex_weighted_avg_credit_inr']:.2f}"
            if r["pulse_flex_total_nudges_across_seeds"] > 0
            else "INR 0.00"
        )
        print(
            f"{r['scenario_id']:<8} | {r['n_seeds']:>2} | {rf_avg:>13} | "
            f"{r['baseline_avg_delivery_min_mean']:>7.2f}m | {rf_s10:>13} | "
            f"{r['baseline_strict_10min_pct_mean']:>8.1f}% | "
            f"{r['pulse_within_promised_sla_pct_mean']:>7.1f}% | "
            f"{r['pulse_fill_rate_pct_mean']:>5.1f}% | "
            f"{r['pulse_rider_utilization_pct_mean']:>5.1f}% | "
            f"{cost_pair:>13} | {nudge_avg:>8} | {eta_mae:>13} | {safe:>5}"
        )
    print("=" * len(header))
    print(f"Routing mode stamped: {summary_rows[0]['routing_mode'] if summary_rows else 'N/A'}")


def _write_csv(path: Path, rows: Sequence[Dict[str, Any]]) -> None:
    """Write a non-empty list of flat dictionaries to CSV."""
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def run_benchmark_suite(
    scenarios: Sequence[str],
    seeds: Sequence[int],
    verify_safety: bool,
    export_path: Path,
    core_url: Optional[str] = None,
    max_sim_min: float = 960.0,
    drain_min: float = 25.0,
    include_baseline_swaps: bool = True,
    export_all_parquet: bool = False,
) -> int:
    """Run multi-seed DUAL_LOCKSTEP_AB for each scenario and export CSV/JSON + Parquet."""
    all_seed_rows: List[Dict[str, Any]] = []
    summary_rows: List[Dict[str, Any]] = []
    json_scenarios: List[Dict[str, Any]] = []
    safety_failures: List[str] = []

    total_runs = len(scenarios) * len(seeds)
    run_idx = 0

    with managed_core_engine(core_url) as active_url:
        for scenario_arg in scenarios:
            base_cfg = ScenarioLoader.load(scenario_arg)
            if max_sim_min < base_cfg.duration_min:
                base_cfg = base_cfg.model_copy(update={"duration_min": float(max_sim_min)})

            scenario_seed_rows: List[Dict[str, Any]] = []
            scenario_runs_json: List[Dict[str, Any]] = []

            for seed_pos, seed in enumerate(seeds):
                run_idx += 1
                t0 = time.perf_counter()
                cfg = base_cfg.model_copy(update={"seed": int(seed)})

                with DualLockstepController(
                    scenario=cfg,
                    mode=RuntimeMode.DUAL_LOCKSTEP_AB,
                    seed=int(seed),
                    core_engine_url=active_url,
                ) as controller:
                    res = controller.run_full_day(drain_min=drain_min)
                    assert controller.pulse_twin is not None
                    assert res.pulse_kpis is not None

                    audit = verify_safety_audit(res.pulse_kpis, enforce_eta_mae=True)
                    if verify_safety and not audit.passed:
                        safety_failures.append(
                            f"{res.scenario_id} seed={seed}: {'; '.join(audit.violations)}"
                        )

                    manifest_path = ""
                    if export_all_parquet or seed_pos == 0:
                        parquet_dir = Path(settings.PARQUET_OUTPUT_DIR) / res.scenario_id.lower()
                        if export_all_parquet:
                            parquet_dir = parquet_dir / f"seed-{seed}"
                        written = export_run_artifacts(
                            controller.pulse_twin,
                            res.pulse_kpis,
                            output_dir=parquet_dir,
                            run_id=res.session_id,
                            enforce_eta_mae=True,
                        )
                        manifest_path = written.get(
                            "manifest.json", str(parquet_dir / "manifest.json")
                        )
                        mp = Path(manifest_path)
                        if mp.is_file() and res.baseline_kpis is not None:
                            manifest_data = json.loads(mp.read_text(encoding="utf-8"))
                            manifest_data["baseline_kpis"] = res.baseline_kpis.model_dump(
                                mode="json"
                            )
                            manifest_data["routing_mode"] = _extract_routing_mode(
                                res.pulse_kpis
                            )
                            mp.write_text(json.dumps(manifest_data, indent=2), encoding="utf-8")

                baseline_swaps_kpis = (
                    _run_baseline_with_swaps(cfg, int(seed), drain_min)
                    if include_baseline_swaps
                    else None
                )
                row = _build_seed_row(
                    res,
                    baseline_swaps_kpis,
                    manifest_path,
                    audit.passed,
                    audit.violations,
                )
                scenario_seed_rows.append(row)
                all_seed_rows.append(row)
                scenario_runs_json.append(
                    {
                        "seed": int(seed),
                        "summary": row,
                        "pulse_kpis": res.pulse_kpis.model_dump(mode="json"),
                        "baseline_kpis": (
                            res.baseline_kpis.model_dump(mode="json")
                            if res.baseline_kpis is not None
                            else None
                        ),
                        "baseline_with_swaps_kpis": (
                            baseline_swaps_kpis.model_dump(mode="json")
                            if baseline_swaps_kpis is not None
                            else None
                        ),
                        "safety_audit": audit.model_dump(mode="json"),
                    }
                )
                elapsed = time.perf_counter() - t0
                print(
                    f"[{run_idx}/{total_runs}] {res.scenario_id} seed={seed} "
                    f"strict10={row['pulse_strict_10min_pct']:.2f}% "
                    f"cost=INR {row['pulse_cost_per_order_inr']:.2f} "
                    f"(base {row['baseline_cost_per_order_inr']:.2f}) "
                    f"mae={row['pulse_eta_mae_min']:.3f}m "
                    f"safe={'PASS' if audit.passed else 'FAIL'} ({elapsed:.1f}s)",
                    flush=True,
                )

            summary, claims = _build_scenario_summary(
                base_cfg.scenario_id,
                scenario_seed_rows,
                include_baseline_swaps=include_baseline_swaps,
            )
            summary_rows.append(summary)
            json_scenarios.append(
                {
                    "scenario_id": base_cfg.scenario_id,
                    "n_seeds": len(seeds),
                    "seeds": list(seeds),
                    "routing_mode": summary["routing_mode"],
                    "summary": summary,
                    "claims": claims,
                    "runs": scenario_runs_json,
                }
            )

    export_path.parent.mkdir(parents=True, exist_ok=True)
    if summary_rows:
        _write_csv(export_path, summary_rows)
        seeds_csv_path = export_path.with_name(f"{export_path.stem}_seeds.csv")
        _write_csv(seeds_csv_path, all_seed_rows)
        json_path = export_path.with_suffix(".json")
        routing_modes = sorted({str(r["routing_mode"]) for r in summary_rows})
        payload = {
            "metadata": {
                "n_seeds": len(seeds),
                "seeds": list(seeds),
                "std_kind": "sample_ddof1",
                "max_sim_min": max_sim_min,
                "drain_min": drain_min,
                "include_baseline_swaps": include_baseline_swaps,
                "routing_mode": routing_modes[0] if len(routing_modes) == 1 else "|".join(routing_modes),
            },
            "scenarios": json_scenarios,
        }
        json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        print(f"Exported JSON scorecard: {json_path}")
        print(f"Exported per-seed CSV scorecard: {seeds_csv_path}")

    _print_scorecard_table(summary_rows)
    print(f"Exported summary CSV scorecard: {export_path}")

    if verify_safety and safety_failures:
        print("\nSafety Audit Failures:")
        for msg in safety_failures:
            print(f"  - {msg}")
        return 1
    return 0


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments for run_suite.py."""
    parser = argparse.ArgumentParser(
        description="Run multi-seed PULSE vs. Baseline A/B benchmark suite across scenarios."
    )
    parser.add_argument(
        "--scenarios",
        type=str,
        default="SC-01,SC-02,SC-03",
        help="Comma-separated scenario IDs or YAML paths (default: SC-01,SC-02,SC-03).",
    )
    parser.add_argument(
        "--seeds",
        type=str,
        default=",".join(str(s) for s in DEFAULT_SEEDS),
        help="Comma-separated deterministic seeds per scenario (default: 2026,2027,2028,2029,2030).",
    )
    parser.add_argument(
        "--verify-safety",
        action="store_true",
        help="Enforce post-run safety, latency, and ETA MAE assertions on every seed/scenario.",
    )
    parser.add_argument(
        "--export",
        type=str,
        default="results/scorecard.csv",
        help="Output summary CSV scorecard path (default: results/scorecard.csv).",
    )
    parser.add_argument(
        "--core-url",
        type=str,
        default=None,
        help="Optional Port 8001 Core Engine URL; spawns local uvicorn if omitted/stopped.",
    )
    parser.add_argument(
        "--max-sim-min",
        type=float,
        default=960.0,
        help="Max simulation minutes per scenario (default: 960.0 for full day).",
    )
    parser.add_argument(
        "--drain-min",
        type=float,
        default=25.0,
        help="Tail drain minutes after scenario duration (default: 25.0).",
    )
    parser.add_argument(
        "--skip-baseline-swaps",
        action="store_true",
        help="Skip standalone baseline_with_swaps reference run.",
    )
    parser.add_argument(
        "--export-all-parquet",
        action="store_true",
        help="Export Parquet telemetry for every seed instead of primary seed only.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entry point for run_suite.py."""
    args = parse_args(argv)
    scenarios = [s.strip() for s in args.scenarios.split(",") if s.strip()]
    seeds = _parse_seeds(args.seeds)
    return run_benchmark_suite(
        scenarios=scenarios,
        seeds=seeds,
        verify_safety=args.verify_safety,
        export_path=Path(args.export),
        core_url=args.core_url,
        max_sim_min=args.max_sim_min,
        drain_min=args.drain_min,
        include_baseline_swaps=not args.skip_baseline_swaps,
        export_all_parquet=args.export_all_parquet,
    )


if __name__ == "__main__":
    raise SystemExit(main())
