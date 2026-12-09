"""PULSE evaluation suite: KPIs, INR unit economics, safety audit, and Parquet export."""

from engine.evaluation.kpi import HourlyBucket, SimulationKPIs, compute_gini, compute_kpis
from engine.evaluation.safety_audit import (
    MAX_ETA_MAE_MIN,
    MAX_P99_DISPATCH_LATENCY_MS,
    SafetyAuditResult,
    assert_safety_audit,
    export_run_artifacts,
    verify_safety_audit,
)
from engine.evaluation.unit_economics import (
    BATCH_EXTRA_STOP_BONUS_INR,
    CANCELLED_ORDER_LOSS_INR,
    FLEX_NUDGE_CREDIT_INR,
    FUEL_RUNNING_INR_PER_KM,
    PICKER_LABOR_INR_PER_ORDER,
    RIDER_SHIFT_BASE_INR_PER_HR,
    UnitEconomicsBreakdown,
    compute_unit_economics,
    cost_per_order_inr,
)

__all__ = [
    "BATCH_EXTRA_STOP_BONUS_INR",
    "CANCELLED_ORDER_LOSS_INR",
    "FLEX_NUDGE_CREDIT_INR",
    "FUEL_RUNNING_INR_PER_KM",
    "HourlyBucket",
    "MAX_ETA_MAE_MIN",
    "MAX_P99_DISPATCH_LATENCY_MS",
    "PICKER_LABOR_INR_PER_ORDER",
    "RIDER_SHIFT_BASE_INR_PER_HR",
    "SafetyAuditResult",
    "SimulationKPIs",
    "UnitEconomicsBreakdown",
    "assert_safety_audit",
    "compute_gini",
    "compute_kpis",
    "compute_unit_economics",
    "cost_per_order_inr",
    "export_run_artifacts",
    "verify_safety_audit",
]
