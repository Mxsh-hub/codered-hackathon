"""Mandatory safety audit assertions and Parquet/SHA-256 artifact export."""

from __future__ import annotations

import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

from pydantic import BaseModel, ConfigDict, Field

from engine.evaluation.kpi import SimulationKPIs
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
)
from engine.shared.ports import ParquetTelemetrySink

MAX_P99_DISPATCH_LATENCY_MS: float = 2000.0
MAX_ETA_MAE_MIN: float = 2.0


class SafetyAuditResult(BaseModel):
    """Outcome of post-run physical safety, latency, and ETA accuracy audit."""

    model_config = ConfigDict(from_attributes=True)

    passed: bool
    enforce_eta_mae: bool = True
    checks: Dict[str, bool] = Field(default_factory=dict)
    violations: List[str] = Field(default_factory=list)
    metrics: Dict[str, Any] = Field(default_factory=dict)


def _extract_value(
    kpis: Union[SimulationKPIs, Mapping[str, Any], Any],
    names: Sequence[str],
    default: Any = 0.0,
) -> Any:
    """Read the first available field or attribute matching names from kpis."""
    if isinstance(kpis, Mapping):
        for name in names:
            if name in kpis and kpis[name] is not None:
                return kpis[name]
        return default
    for name in names:
        if hasattr(kpis, name):
            val = getattr(kpis, name)
            if val is not None:
                return val
    return default


def verify_safety_audit(
    kpis: Union[SimulationKPIs, Mapping[str, Any], Any],
    enforce_eta_mae: bool = True,
    raise_on_failure: bool = False,
) -> SafetyAuditResult:
    """
    Verify all post-run safety, batching, dispatch latency, and ETA MAE assertions.

    Enforces codered_context.md Section 4.5:
      - max_speed_dry <= 28.0 km/h
      - max_speed_rain <= 18.0 km/h
      - max_consec_work <= 120.0 min
      - all(b >= 15.0 for b in break_durations_min)
      - max_batch_dry <= 3
      - max_batch_rain <= 2
      - p99_dispatch_latency_ms < 2000.0 ms
      - eta_mae_min < 2.0 min (when enforce_eta_mae=True)
    """
    max_speed_dry = float(
        _extract_value(kpis, ("max_speed_dry_kmh", "max_speed_dry"), 0.0)
    )
    max_speed_rain = float(
        _extract_value(kpis, ("max_speed_rain_kmh", "max_speed_rain"), 0.0)
    )
    max_consec_work = float(
        _extract_value(kpis, ("max_consec_work_min", "max_consec_work"), 0.0)
    )
    raw_breaks = _extract_value(kpis, ("break_durations_min",), [])
    break_durations = [float(b) for b in (raw_breaks or [])]
    max_batch_dry = int(_extract_value(kpis, ("max_batch_dry",), 1))
    max_batch_rain = int(_extract_value(kpis, ("max_batch_rain",), 0))
    p99_latency_ms = float(
        _extract_value(
            kpis, ("p99_dispatch_latency_ms", "p99_decision_ms"), 0.0
        )
    )
    eta_mae_min = float(_extract_value(kpis, ("eta_mae_min",), 0.0))

    eps = 1e-6
    checks: Dict[str, bool] = {
        "speed_dry": max_speed_dry <= MAX_SPEED_DRY_KMH + eps,
        "speed_rain": max_speed_rain <= MAX_SPEED_RAIN_KMH + eps,
        "consec_work": max_consec_work <= MAX_CONTINUOUS_WORK_MIN + eps,
        "mandatory_breaks": all(b >= MANDATORY_BREAK_MIN - eps for b in break_durations),
        "batch_dry": max_batch_dry <= MAX_BATCH_DRY,
        "batch_rain": max_batch_rain <= MAX_BATCH_RAIN,
        "dispatch_latency": p99_latency_ms < MAX_P99_DISPATCH_LATENCY_MS,
    }
    if enforce_eta_mae:
        checks["eta_mae"] = eta_mae_min < MAX_ETA_MAE_MIN

    violations: List[str] = []
    if not checks["speed_dry"]:
        violations.append(
            f"max_speed_dry_kmh={max_speed_dry:.2f} exceeds {MAX_SPEED_DRY_KMH:.1f} km/h"
        )
    if not checks["speed_rain"]:
        violations.append(
            f"max_speed_rain_kmh={max_speed_rain:.2f} exceeds {MAX_SPEED_RAIN_KMH:.1f} km/h"
        )
    if not checks["consec_work"]:
        violations.append(
            f"max_consec_work_min={max_consec_work:.2f} exceeds {MAX_CONTINUOUS_WORK_MIN:.1f} min"
        )
    if not checks["mandatory_breaks"]:
        short_breaks = [b for b in break_durations if b < MANDATORY_BREAK_MIN - eps]
        violations.append(
            f"break_durations_min contains breaks < {MANDATORY_BREAK_MIN:.1f} min: {short_breaks}"
        )
    if not checks["batch_dry"]:
        violations.append(
            f"max_batch_dry={max_batch_dry} exceeds {MAX_BATCH_DRY}"
        )
    if not checks["batch_rain"]:
        violations.append(
            f"max_batch_rain={max_batch_rain} exceeds {MAX_BATCH_RAIN}"
        )
    if not checks["dispatch_latency"]:
        violations.append(
            f"p99_dispatch_latency_ms={p99_latency_ms:.2f} >= {MAX_P99_DISPATCH_LATENCY_MS:.1f} ms"
        )
    if enforce_eta_mae and not checks["eta_mae"]:
        violations.append(
            f"eta_mae_min={eta_mae_min:.3f} >= {MAX_ETA_MAE_MIN:.1f} min"
        )

    result = SafetyAuditResult(
        passed=all(checks.values()),
        enforce_eta_mae=enforce_eta_mae,
        checks=checks,
        violations=violations,
        metrics={
            "max_speed_dry_kmh": max_speed_dry,
            "max_speed_rain_kmh": max_speed_rain,
            "max_consec_work_min": max_consec_work,
            "break_count": len(break_durations),
            "min_break_duration_min": min(break_durations) if break_durations else None,
            "max_batch_dry": max_batch_dry,
            "max_batch_rain": max_batch_rain,
            "p99_dispatch_latency_ms": p99_latency_ms,
            "eta_mae_min": eta_mae_min,
        },
    )
    if raise_on_failure and not result.passed:
        raise AssertionError("Safety audit failed: " + "; ".join(violations))
    return result


def assert_safety_audit(
    kpis: Union[SimulationKPIs, Mapping[str, Any], Any],
    enforce_eta_mae: bool = True,
) -> SafetyAuditResult:
    """Assert all safety checks pass and raise AssertionError with diagnostics otherwise."""
    return verify_safety_audit(
        kpis, enforce_eta_mae=enforce_eta_mae, raise_on_failure=True
    )


def _run_async_sync(coro: Any) -> Any:
    """Run an async coroutine safely from sync code even inside an active event loop."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


def _collect_order_records(twin: Any) -> List[Any]:
    """Collect deduplicated order records across completed, cancelled, and active orders."""
    by_id: Dict[int, Any] = {}
    ordered: List[Any] = []

    for source_name in ("completed_orders", "cancelled_orders", "active_orders"):
        seq = getattr(twin, source_name, None)
        if not isinstance(seq, (list, tuple)):
            continue
        for item in seq:
            oid = getattr(item, "order_id", None)
            if oid is None and isinstance(item, Mapping):
                oid = item.get("order_id")
            if oid is not None:
                int_oid = int(oid)
                if int_oid in by_id:
                    continue
                by_id[int_oid] = item
            ordered.append(item)
    return ordered


def _collect_rider_safety_records(twin: Any, kpis: SimulationKPIs) -> List[Any]:
    """Collect per-tick rider safety logs or fallback rider-level safety summaries."""
    logged = getattr(twin, "rider_safety_ticks", None)
    if isinstance(logged, (list, tuple)) and len(logged) > 0:
        return list(logged)

    sim_min = float(getattr(twin, "sim_min", 0.0))
    riders = list(getattr(twin, "riders", []) or [])
    if riders:
        records: List[Dict[str, Any]] = []
        for rider in riders:
            if hasattr(rider, "model_dump"):
                rec = rider.model_dump(mode="json")
            elif isinstance(rider, Mapping):
                rec = dict(rider)
            else:
                rec = {"rider_id": getattr(rider, "rider_id", 0)}
            rec.setdefault("sim_min", sim_min)
            records.append(rec)
        return records

    return [
        {
            "rider_id": -1,
            "sim_min": sim_min,
            "max_consec_work_min": kpis.max_consec_work_min,
            "max_recorded_speed_dry": kpis.max_speed_dry_kmh,
            "max_recorded_speed_rain": kpis.max_speed_rain_kmh,
            "breaks_taken": kpis.mandatory_breaks_enforced,
        }
    ]


def _collect_solver_latency_records(twin: Any, kpis: SimulationKPIs) -> List[Dict[str, Any]]:
    """Collect per-tick solver latency rows from twin telemetry."""
    logged = getattr(twin, "solver_latency_records", None)
    if isinstance(logged, (list, tuple)) and len(logged) > 0:
        return [dict(r) for r in logged]

    latencies = list(getattr(twin, "decision_latencies_ms", []) or [])
    if latencies:
        return [
            {
                "tick_index": idx,
                "sim_min": round(idx * 0.25, 3),
                "solver_latency_ms": float(ms),
            }
            for idx, ms in enumerate(latencies)
        ]

    return [
        {
            "tick_index": 0,
            "sim_min": float(getattr(twin, "sim_min", 0.0)),
            "solver_latency_ms": float(kpis.p99_decision_ms),
        }
    ]


def export_run_artifacts(
    twin: Any,
    kpis: SimulationKPIs,
    output_dir: Union[str, Path],
    run_id: Optional[str] = None,
    enforce_eta_mae: bool = True,
) -> Dict[str, str]:
    """
    Export immutable Parquet telemetry and SHA-256 manifest.json via ParquetTelemetrySink.

    Writes:
      - orders.parquet
      - rider_safety_ticks.parquet
      - solver_latency.parquet
      - manifest.json (with SHA-256 file digests, row counts, KPIs, and safety audit)
    """
    resolved_run_id = str(
        run_id or getattr(twin, "session_id", None) or "pulse-run"
    )
    out_path = Path(output_dir)
    sink = ParquetTelemetrySink(output_dir=out_path)

    orders = _collect_order_records(twin)
    rider_ticks = _collect_rider_safety_records(twin, kpis)
    latencies = _collect_solver_latency_records(twin, kpis)
    tick_records = list(
        getattr(twin, "tick_records", None)
        or getattr(twin, "tick_telemetry", None)
        or []
    )

    async def _flush_all() -> Dict[str, str]:
        """Buffer all telemetry records and flush Parquet artifacts with manifest."""
        if orders:
            await sink.record_orders(resolved_run_id, orders)
        if rider_ticks:
            await sink.record_rider_ticks(resolved_run_id, rider_ticks)
        for lat_row in latencies:
            await sink.record_solver_latency(resolved_run_id, lat_row)
        for tick_row in tick_records:
            await sink.record_tick(resolved_run_id, tick_row)
        return await sink.flush(resolved_run_id)

    written = _run_async_sync(_flush_all())

    manifest_path = Path(written["manifest.json"])
    manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    audit = verify_safety_audit(kpis, enforce_eta_mae=enforce_eta_mae)
    manifest_data["kpis"] = kpis.model_dump(mode="json")
    manifest_data["safety_audit"] = audit.model_dump(mode="json")
    manifest_path.write_text(json.dumps(manifest_data, indent=2), encoding="utf-8")

    return written
