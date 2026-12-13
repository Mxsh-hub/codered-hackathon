"""Multi-scenario A/B benchmark suite runner with safety audit and artifact export."""

from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from benchmarks.stress_latency import managed_core_engine
from engine.evaluation.safety_audit import export_run_artifacts, verify_safety_audit
from engine.shared.config import settings
from engine.shared.contracts import RuntimeMode
from engine.simulator.lockstep import DualLockstepController, LockstepRunResult
from engine.simulator.twin import ScenarioLoader


def _build_scorecard_row(
    res: LockstepRunResult,
    manifest_path: str,
    safety_passed: bool,
) -> Dict[str, Any]:
    """Flatten a LockstepRunResult into a CSV-friendly scorecard dictionary."""
    p = res.pulse_kpis
    b = res.baseline_kpis
    assert p is not None and b is not None

    avg_delta_pct = (
        ((p.avg_delivery_min - b.avg_delivery_min) / b.avg_delivery_min) * 100.0
        if b.avg_delivery_min > 0
        else 0.0
    )
    return {
        "scenario_id": res.scenario_id,
        "seed": res.seed,
        "sim_min": round(res.sim_min, 2),
        "total_placed": p.total_placed,
        "baseline_completed": b.completed_orders,
        "pulse_completed": p.completed_orders,
        "baseline_cancelled": b.cancelled_orders,
        "pulse_cancelled": p.cancelled_orders,
        "baseline_avg_delivery_min": round(b.avg_delivery_min, 3),
        "pulse_avg_delivery_min": round(p.avg_delivery_min, 3),
        "avg_delivery_delta_pct": round(avg_delta_pct, 2),
        "baseline_p90_delivery_min": round(b.p90_delivery_min, 3),
        "pulse_p90_delivery_min": round(p.p90_delivery_min, 3),
        "baseline_within_sla_pct": round(b.within_sla_pct, 2),
        "pulse_within_sla_pct": round(p.within_sla_pct, 2),
        "pulse_strict_10min_pct": round(p.strict_10min_pct, 2),
        "baseline_rain_sla_pct": round(b.rain_sla_pct, 2),
        "pulse_rain_sla_pct": round(p.rain_sla_pct, 2),
        "baseline_cost_per_order_inr": round(b.cost_per_order_inr, 2),
        "pulse_cost_per_order_inr": round(p.cost_per_order_inr, 2),
        "baseline_km_per_order": round(b.km_per_order, 3),
        "pulse_km_per_order": round(p.km_per_order, 3),
        "baseline_eta_mae_min": round(b.eta_mae_min, 3),
        "pulse_eta_mae_min": round(p.eta_mae_min, 3),
        "pulse_gini_fairness": round(p.gini_fairness, 4),
        "pulse_max_consec_work_min": round(p.max_consec_work_min, 2),
        "pulse_p99_dispatch_latency_ms": round(p.p99_dispatch_latency_ms, 3),
        "pulse_safety_passed": safety_passed,
        "manifest_path": manifest_path,
    }


def _print_scorecard_table(rows: Sequence[Dict[str, Any]]) -> None:
    """Print a compact Baseline vs. PULSE comparison table to stdout."""
    header = (
        f"{'Scenario':<8} | {'Orders':>6} | {'Base Avg':>8} | {'PULSE Avg':>9} | "
        f"{'Base SLA':>8} | {'PULSE SLA':>9} | {'Cancels(B/P)':>12} | "
        f"{'ETA MAE':>7} | {'P99 ms':>7} | {'Safety':<6}"
    )
    print("\n" + "=" * len(header))
    print("PULSE Multi-Scenario A/B Benchmark Scorecard")
    print("=" * len(header))
    print(header)
    print("-" * len(header))
    for r in rows:
        cancels = f"{r['baseline_cancelled']}/{r['pulse_cancelled']}"
        safety = "PASS" if r["pulse_safety_passed"] else "FAIL"
        print(
            f"{r['scenario_id']:<8} | {r['total_placed']:>6} | "
            f"{r['baseline_avg_delivery_min']:>7.2f}m | {r['pulse_avg_delivery_min']:>8.2f}m | "
            f"{r['baseline_within_sla_pct']:>7.2f}% | {r['pulse_within_sla_pct']:>8.2f}% | "
            f"{cancels:>12} | {r['pulse_eta_mae_min']:>6.2f}m | "
            f"{r['pulse_p99_dispatch_latency_ms']:>7.2f} | {safety:<6}"
        )
    print("=" * len(header))


def run_benchmark_suite(
    scenarios: Sequence[str],
    verify_safety: bool,
    export_path: Path,
    core_url: Optional[str] = None,
    max_sim_min: float = 960.0,
    drain_min: float = 25.0,
) -> int:
    """Run DUAL_LOCKSTEP_AB for each scenario, export CSV + Parquet manifests, and audit safety."""
    rows: List[Dict[str, Any]] = []
    safety_failures: List[str] = []

    with managed_core_engine(core_url) as active_url:
        for scenario_arg in scenarios:
            cfg = ScenarioLoader.load(scenario_arg)
            if max_sim_min < cfg.duration_min:
                cfg = cfg.model_copy(update={"duration_min": float(max_sim_min)})

            with DualLockstepController(
                scenario=cfg,
                mode=RuntimeMode.DUAL_LOCKSTEP_AB,
                core_engine_url=active_url,
            ) as controller:
                res = controller.run_full_day(drain_min=drain_min)
                assert controller.pulse_twin is not None
                assert res.pulse_kpis is not None

                audit = verify_safety_audit(res.pulse_kpis, enforce_eta_mae=True)
                if verify_safety and not audit.passed:
                    safety_failures.append(
                        f"{res.scenario_id}: {'; '.join(audit.violations)}"
                    )

                parquet_dir = Path(settings.PARQUET_OUTPUT_DIR) / res.scenario_id.lower()
                written = export_run_artifacts(
                    controller.pulse_twin,
                    res.pulse_kpis,
                    output_dir=parquet_dir,
                    run_id=res.session_id,
                    enforce_eta_mae=True,
                )
                manifest_path = written.get("manifest.json", str(parquet_dir / "manifest.json"))
                rows.append(_build_scorecard_row(res, manifest_path, audit.passed))

    export_path.parent.mkdir(parents=True, exist_ok=True)
    if rows:
        with export_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
            writer.writeheader()
            writer.writerows(rows)

    _print_scorecard_table(rows)
    print(f"Exported CSV scorecard: {export_path}")

    if verify_safety and safety_failures:
        print("\nSafety Audit Failures:")
        for msg in safety_failures:
            print(f"  - {msg}")
        return 1
    return 0


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments for run_suite.py."""
    parser = argparse.ArgumentParser(
        description="Run PULSE vs. Baseline A/B benchmark suite across scenarios."
    )
    parser.add_argument(
        "--scenarios",
        type=str,
        default="SC-01,SC-02,SC-03",
        help="Comma-separated scenario IDs or YAML paths (default: SC-01,SC-02,SC-03).",
    )
    parser.add_argument(
        "--verify-safety",
        action="store_true",
        help="Enforce post-run safety, latency, and ETA MAE assertions on every scenario.",
    )
    parser.add_argument(
        "--export",
        type=str,
        default="results/scorecard.csv",
        help="Output CSV scorecard path (default: results/scorecard.csv).",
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
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entry point for run_suite.py."""
    args = parse_args(argv)
    scenarios = [s.strip() for s in args.scenarios.split(",") if s.strip()]
    return run_benchmark_suite(
        scenarios=scenarios,
        verify_safety=args.verify_safety,
        export_path=Path(args.export),
        core_url=args.core_url,
        max_sim_min=args.max_sim_min,
        drain_min=args.drain_min,
    )


if __name__ == "__main__":
    raise SystemExit(main())
