"""Unit economics cost model for Indian quick-commerce operations (INR)."""

from __future__ import annotations

from typing import Any, Dict, Final, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from engine.shared.ports import TenantSafetyAndCostConfig

# ---------------------------------------------------------------------------
# Indian Q-Commerce INR Unit Cost Benchmarks (codered_context.md Section 4.4)
# Canonical single source of truth matching TenantSafetyAndCostConfig defaults.
# ---------------------------------------------------------------------------
RIDER_SHIFT_BASE_INR_PER_HR: Final[float] = 100.0
FUEL_RUNNING_INR_PER_KM: Final[float] = 4.5
BATCH_EXTRA_STOP_BONUS_INR: Final[float] = 12.0
PICKER_LABOR_INR_PER_ORDER: Final[float] = 9.5
FLEX_NUDGE_CREDIT_INR: Final[float] = 10.0
CANCELLED_ORDER_LOSS_INR: Final[float] = 45.0
DEFAULT_CO2_KG_PER_KM: Final[float] = 0.082
DEFAULT_GROSS_MARGIN_PCT: Final[float] = 22.0

ProvenanceBadge = Literal["synthetic_benchmark", "uploaded_replay", "live"]


class UnitEconomicsBreakdown(BaseModel):
    """Detailed total and per-completed-order INR unit economics breakdown."""

    model_config = ConfigDict(from_attributes=True)

    eff_rider_hrs: float = Field(ge=0.0)
    total_km: float = Field(ge=0.0)
    batch_extra_stops: int = Field(ge=0)
    completed_orders: int = Field(ge=0)
    accepted_nudges: int = Field(ge=0)
    cancelled_orders: int = Field(ge=0)

    rider_shift_total_inr: float = Field(ge=0.0)
    fuel_km_total_inr: float = Field(ge=0.0)
    batch_bonus_total_inr: float = Field(ge=0.0)
    picking_labor_total_inr: float = Field(ge=0.0)
    nudge_credit_total_inr: float = Field(ge=0.0)
    cancellation_loss_total_inr: float = Field(ge=0.0)
    total_op_cost_inr: float = Field(ge=0.0)

    rider_shift_inr: float = Field(ge=0.0)
    fuel_km_inr: float = Field(ge=0.0)
    batch_bonus_inr: float = Field(ge=0.0)
    picking_labor_inr: float = Field(ge=0.0)
    nudge_credit_inr: float = Field(ge=0.0)
    avg_nudge_credit_inr: float = Field(default=0.0, ge=0.0)
    cancellation_loss_inr: float = Field(ge=0.0)
    cost_per_order_inr: float = Field(ge=0.0)


def compute_unit_economics(
    eff_rider_hrs: float,
    total_km: float,
    batch_extra_stops: int,
    completed_orders: int,
    accepted_nudges: int = 0,
    cancelled_orders: int = 0,
    *,
    cost_config: Optional[TenantSafetyAndCostConfig] = None,
    nudge_credit_total_inr: Optional[float] = None,
) -> UnitEconomicsBreakdown:
    """
    Compute exact operating cost and cost per completed order.

    Implements codered_context.md Section 4.4 by default when ``cost_config``
    is ``None``:
        total_op_cost = (
            eff_rider_hrs * 100.0
            + total_km * 4.5
            + batch_extra_stops * 12.0
            + completed_orders * 9.5
            + nudge_credit_total_inr  (defaults to accepted_nudges * 10.0)
            + cancelled_orders * 45.0
        )
        cost_per_order_inr = total_op_cost / max(1, completed_orders)

    When ``cost_config`` is provided, unit rates from that tenant configuration
    override the Section 4.4 defaults. When ``nudge_credit_total_inr`` is
    provided, the exact sum of offered flex-nudge credits is billed instead
    of flat-multiplying ``accepted_nudges`` by the default rate.
    """
    safe_hrs = max(0.0, float(eff_rider_hrs))
    safe_km = max(0.0, float(total_km))
    safe_extra = max(0, int(batch_extra_stops))
    safe_completed = max(0, int(completed_orders))
    safe_nudges = max(0, int(accepted_nudges))
    safe_cancelled = max(0, int(cancelled_orders))

    rider_rate = (
        cost_config.rider_shift_base_per_hr
        if cost_config is not None
        else RIDER_SHIFT_BASE_INR_PER_HR
    )
    fuel_rate = (
        cost_config.fuel_running_per_km
        if cost_config is not None
        else FUEL_RUNNING_INR_PER_KM
    )
    batch_bonus_rate = (
        cost_config.batch_extra_stop_bonus
        if cost_config is not None
        else BATCH_EXTRA_STOP_BONUS_INR
    )
    picker_rate = (
        cost_config.picker_labor_per_order
        if cost_config is not None
        else PICKER_LABOR_INR_PER_ORDER
    )
    nudge_rate = (
        cost_config.flex_nudge_credit
        if cost_config is not None
        else FLEX_NUDGE_CREDIT_INR
    )
    cancel_rate = (
        cost_config.cancelled_order_loss
        if cost_config is not None
        else CANCELLED_ORDER_LOSS_INR
    )

    rider_shift_total = safe_hrs * rider_rate
    fuel_km_total = safe_km * fuel_rate
    batch_bonus_total = safe_extra * batch_bonus_rate
    picking_labor_total = safe_completed * picker_rate
    if nudge_credit_total_inr is not None:
        nudge_credit_total = max(0.0, float(nudge_credit_total_inr))
    else:
        nudge_credit_total = safe_nudges * nudge_rate
    avg_nudge_credit = (
        nudge_credit_total / safe_nudges if safe_nudges > 0 else 0.0
    )
    cancellation_loss_total = safe_cancelled * cancel_rate

    total_op_cost = (
        rider_shift_total
        + fuel_km_total
        + batch_bonus_total
        + picking_labor_total
        + nudge_credit_total
        + cancellation_loss_total
    )
    denom = max(1, safe_completed)

    return UnitEconomicsBreakdown(
        eff_rider_hrs=safe_hrs,
        total_km=safe_km,
        batch_extra_stops=safe_extra,
        completed_orders=safe_completed,
        accepted_nudges=safe_nudges,
        cancelled_orders=safe_cancelled,
        rider_shift_total_inr=rider_shift_total,
        fuel_km_total_inr=fuel_km_total,
        batch_bonus_total_inr=batch_bonus_total,
        picking_labor_total_inr=picking_labor_total,
        nudge_credit_total_inr=nudge_credit_total,
        cancellation_loss_total_inr=cancellation_loss_total,
        total_op_cost_inr=total_op_cost,
        rider_shift_inr=rider_shift_total / denom,
        fuel_km_inr=fuel_km_total / denom,
        batch_bonus_inr=batch_bonus_total / denom,
        picking_labor_inr=picking_labor_total / denom,
        nudge_credit_inr=nudge_credit_total / denom,
        avg_nudge_credit_inr=avg_nudge_credit,
        cancellation_loss_inr=cancellation_loss_total / denom,
        cost_per_order_inr=total_op_cost / denom,
    )


def cost_per_order_inr(
    eff_rider_hrs: float,
    total_km: float,
    batch_extra_stops: int,
    completed_orders: int,
    accepted_nudges: int = 0,
    cancelled_orders: int = 0,
    *,
    nudge_credit_total_inr: Optional[float] = None,
) -> float:
    """Return cost per completed order in INR using the Section 4.4 formula."""
    return compute_unit_economics(
        eff_rider_hrs=eff_rider_hrs,
        total_km=total_km,
        batch_extra_stops=batch_extra_stops,
        completed_orders=completed_orders,
        accepted_nudges=accepted_nudges,
        cancelled_orders=cancelled_orders,
        nudge_credit_total_inr=nudge_credit_total_inr,
    ).cost_per_order_inr


class CfoAssumptions(BaseModel):
    """Editable CFO unit-economics assumptions for investor-facing P&L projections."""

    model_config = ConfigDict(from_attributes=True, extra="ignore")

    realized_capture_pct: float = Field(
        default=65.0,
        ge=0.0,
        le=100.0,
        description="Production realization haircut applied to simulated lift (0-100%).",
    )
    aov_inr: float = Field(default=380.0, gt=0.0, description="Average order value in INR.")
    sla_penalty_inr: float = Field(
        default=15.0,
        ge=0.0,
        description="Goodwill voucher or churn cost per late order beyond SLA in INR.",
    )
    rider_hourly_cost_inr: float = Field(
        default=RIDER_SHIFT_BASE_INR_PER_HR,
        ge=0.0,
        description="Fully loaded rider shift cost per hour in INR.",
    )
    fuel_cost_per_km_inr: float = Field(
        default=FUEL_RUNNING_INR_PER_KM,
        ge=0.0,
        description="Fuel / EV running cost per kilometer in INR.",
    )
    co2_kg_per_km: float = Field(
        default=DEFAULT_CO2_KG_PER_KM,
        ge=0.0,
        description="Tailpipe or grid-equivalent CO2 emissions per kilometer (kg).",
    )
    orders_per_store_per_day: int = Field(
        default=1200,
        ge=1,
        description="Daily order volume per dark store.",
    )
    stores_count: int = Field(
        default=5,
        ge=1,
        description="Number of dark stores in the operating network.",
    )
    gross_margin_pct: float = Field(
        default=DEFAULT_GROSS_MARGIN_PCT,
        ge=0.0,
        le=100.0,
        description="Gross margin % used to value recovered stockout orders.",
    )
    days_per_month: float = Field(
        default=30.0,
        gt=0.0,
        description="Operating days per month used for monthly/annual rollups.",
    )
    currency_code: str = Field(
        default="INR",
        min_length=3,
        max_length=8,
        description="ISO-4217 currency code for unit-economics reporting.",
    )

    @field_validator("currency_code", mode="before")
    @classmethod
    def _normalize_currency_code(cls, value: Any) -> str:
        """Normalize currency codes to trimmed uppercase ISO-4217 format."""
        if value is None:
            return "INR"
        normalized = str(value).strip().upper()
        return normalized or "INR"

    @classmethod
    def from_tenant_config(
        cls,
        cfg: TenantSafetyAndCostConfig,
        **overrides: Any,
    ) -> "CfoAssumptions":
        """Build CfoAssumptions from a TenantSafetyAndCostConfig with optional overrides."""
        payload: Dict[str, Any] = {
            "currency_code": cfg.currency_code,
            "rider_hourly_cost_inr": cfg.rider_shift_base_per_hr,
            "fuel_cost_per_km_inr": cfg.fuel_running_per_km,
            "co2_kg_per_km": cfg.co2_kg_per_km,
            "gross_margin_pct": cfg.gross_margin_pct,
        }
        payload.update(overrides)
        return cls(**payload)


class CfoPnlReport(BaseModel):
    """Honest CFO P&L delta comparing Baseline vs. Rapid Flow with provenance."""

    model_config = ConfigDict(from_attributes=True)

    provenance: ProvenanceBadge = "synthetic_benchmark"
    currency_code: str = "INR"
    assumptions: CfoAssumptions

    # Raw input metrics used
    baseline_cost_per_order_inr: float = 0.0
    rapid_flow_cost_per_order_inr: float = 0.0
    baseline_km_per_order: float = 0.0
    rapid_flow_km_per_order: float = 0.0
    baseline_sla_pct: float = 0.0
    rapid_flow_sla_pct: float = 0.0
    baseline_cancel_rate_pct: float = 0.0
    rapid_flow_cancel_rate_pct: float = 0.0

    # Per-order lift (after realized_capture_pct haircut)
    raw_op_cost_savings_per_order_inr: float = 0.0
    captured_op_cost_savings_per_order_inr: float = 0.0
    captured_sla_penalty_saved_per_order_inr: float = 0.0
    captured_recovered_margin_per_order_inr: float = 0.0
    total_lift_per_order_inr: float = 0.0
    dead_km_saved_per_order: float = 0.0
    co2_kg_saved_per_order: float = 0.0

    # Per-store rollups
    orders_per_store_month: int = 0
    monthly_lift_per_store_inr: float = 0.0
    annual_lift_per_store_inr: float = 0.0
    monthly_cost_savings_per_store_inr: float = 0.0
    monthly_sla_penalty_saved_per_store_inr: float = 0.0
    monthly_recovered_margin_per_store_inr: float = 0.0
    dead_km_saved_per_store_month: float = 0.0
    co2_kg_saved_per_store_month: float = 0.0

    # Network rollups
    monthly_lift_network_inr: float = 0.0
    annual_lift_network_inr: float = 0.0
    dead_km_saved_network_month: float = 0.0
    dead_km_saved_network_year: float = 0.0
    co2_kg_saved_network_month: float = 0.0
    co2_kg_saved_network_year: float = 0.0

    # Accounting note for transparency
    repricing_note: str = ""


def compute_cfo_pnl(
    assumptions: Optional[CfoAssumptions] = None,
    *,
    cost_config: Optional[TenantSafetyAndCostConfig] = None,
    baseline_cost_per_order_inr: float = 0.0,
    rapid_flow_cost_per_order_inr: float = 0.0,
    baseline_km_per_order: float = 0.0,
    rapid_flow_km_per_order: float = 0.0,
    baseline_sla_pct: float = 0.0,
    rapid_flow_sla_pct: float = 0.0,
    baseline_cancel_rate_pct: float = 0.0,
    rapid_flow_cancel_rate_pct: float = 0.0,
    baseline_rider_hrs_per_order: Optional[float] = None,
    rapid_flow_rider_hrs_per_order: Optional[float] = None,
    baseline_embedded_fuel_rate_per_km: Optional[float] = None,
    rapid_flow_embedded_fuel_rate_per_km: Optional[float] = None,
    baseline_embedded_rider_hourly_rate: Optional[float] = None,
    rapid_flow_embedded_rider_hourly_rate: Optional[float] = None,
    provenance: ProvenanceBadge = "synthetic_benchmark",
) -> CfoPnlReport:
    """Compute editable CFO P&L lift, dead-km saved, and CO2 savings.

    Applies ``assumptions.realized_capture_pct`` as a conservative haircut to
    operational cost, SLA penalty, and recovered-order margin deltas. When
    ``assumptions`` is omitted and ``cost_config`` is provided, assumptions are
    derived via ``CfoAssumptions.from_tenant_config(cost_config)``.

    Fuel and rider hourly wage deltas are repriced relative to the rates
    embedded in the input costs (defaulting to Section 4.4 benchmarks),
    preventing double-counting when inputs were already computed with a tenant
    ``cost_config``.
    """
    if assumptions is not None:
        cfg = assumptions
    elif cost_config is not None:
        cfg = CfoAssumptions.from_tenant_config(cost_config)
    else:
        cfg = CfoAssumptions()
    capture = cfg.realized_capture_pct / 100.0

    base_cost = float(baseline_cost_per_order_inr)
    rf_cost = float(rapid_flow_cost_per_order_inr)
    base_km = float(baseline_km_per_order)
    rf_km = float(rapid_flow_km_per_order)

    km_delta = base_km - rf_km
    base_fuel_rate = (
        FUEL_RUNNING_INR_PER_KM
        if baseline_embedded_fuel_rate_per_km is None
        else float(baseline_embedded_fuel_rate_per_km)
    )
    rf_fuel_rate = (
        FUEL_RUNNING_INR_PER_KM
        if rapid_flow_embedded_fuel_rate_per_km is None
        else float(rapid_flow_embedded_fuel_rate_per_km)
    )
    fuel_reprice_delta = base_km * (cfg.fuel_cost_per_km_inr - base_fuel_rate) - rf_km * (
        cfg.fuel_cost_per_km_inr - rf_fuel_rate
    )

    rider_reprice_delta = 0.0
    if (
        baseline_rider_hrs_per_order is not None
        and rapid_flow_rider_hrs_per_order is not None
    ):
        base_hrs = float(baseline_rider_hrs_per_order)
        rf_hrs = float(rapid_flow_rider_hrs_per_order)
        base_rider_rate = (
            RIDER_SHIFT_BASE_INR_PER_HR
            if baseline_embedded_rider_hourly_rate is None
            else float(baseline_embedded_rider_hourly_rate)
        )
        rf_rider_rate = (
            RIDER_SHIFT_BASE_INR_PER_HR
            if rapid_flow_embedded_rider_hourly_rate is None
            else float(rapid_flow_embedded_rider_hourly_rate)
        )
        rider_reprice_delta = base_hrs * (
            cfg.rider_hourly_cost_inr - base_rider_rate
        ) - rf_hrs * (cfg.rider_hourly_cost_inr - rf_rider_rate)
        repricing_note = (
            "Fuel and rider hourly wage deltas repriced from exact per-order km and rider hours "
            "relative to embedded input rates (zero double-counting)."
        )
    else:
        repricing_note = (
            "Fuel delta repriced from per-order km; rider hourly rate applies to base cost "
            "when explicit rider_hrs_per_order inputs are supplied."
        )

    raw_op_cost_savings = (base_cost - rf_cost) + fuel_reprice_delta + rider_reprice_delta
    captured_op_cost_savings = raw_op_cost_savings * capture

    sla_pp_gain = float(rapid_flow_sla_pct) - float(baseline_sla_pct)
    raw_sla_penalty_saved = (sla_pp_gain / 100.0) * cfg.sla_penalty_inr
    captured_sla_penalty_saved = raw_sla_penalty_saved * capture

    cancel_pp_reduction = float(baseline_cancel_rate_pct) - float(rapid_flow_cancel_rate_pct)
    recovered_order_frac = cancel_pp_reduction / 100.0
    margin_per_order = cfg.aov_inr * (cfg.gross_margin_pct / 100.0)
    raw_recovered_margin = recovered_order_frac * margin_per_order
    captured_recovered_margin = raw_recovered_margin * capture

    total_lift_per_order = (
        captured_op_cost_savings + captured_sla_penalty_saved + captured_recovered_margin
    )

    dead_km_saved_per_order = km_delta * capture
    co2_saved_per_order = dead_km_saved_per_order * cfg.co2_kg_per_km

    orders_store_month = int(round(cfg.orders_per_store_per_day * cfg.days_per_month))
    monthly_cost_store = captured_op_cost_savings * orders_store_month
    monthly_sla_store = captured_sla_penalty_saved * orders_store_month
    monthly_margin_store = captured_recovered_margin * orders_store_month
    monthly_lift_store = total_lift_per_order * orders_store_month
    annual_lift_store = monthly_lift_store * 12.0

    dead_km_store_month = dead_km_saved_per_order * orders_store_month
    co2_store_month = co2_saved_per_order * orders_store_month

    monthly_lift_net = monthly_lift_store * cfg.stores_count
    annual_lift_net = annual_lift_store * cfg.stores_count
    dead_km_net_month = dead_km_store_month * cfg.stores_count
    dead_km_net_year = dead_km_net_month * 12.0
    co2_net_month = co2_store_month * cfg.stores_count
    co2_net_year = co2_net_month * 12.0

    return CfoPnlReport(
        provenance=provenance,
        currency_code=cfg.currency_code,
        assumptions=cfg,
        baseline_cost_per_order_inr=round(base_cost, 2),
        rapid_flow_cost_per_order_inr=round(rf_cost, 2),
        baseline_km_per_order=round(base_km, 3),
        rapid_flow_km_per_order=round(rf_km, 3),
        baseline_sla_pct=round(float(baseline_sla_pct), 2),
        rapid_flow_sla_pct=round(float(rapid_flow_sla_pct), 2),
        baseline_cancel_rate_pct=round(float(baseline_cancel_rate_pct), 2),
        rapid_flow_cancel_rate_pct=round(float(rapid_flow_cancel_rate_pct), 2),
        raw_op_cost_savings_per_order_inr=round(raw_op_cost_savings, 2),
        captured_op_cost_savings_per_order_inr=round(captured_op_cost_savings, 2),
        captured_sla_penalty_saved_per_order_inr=round(captured_sla_penalty_saved, 2),
        captured_recovered_margin_per_order_inr=round(captured_recovered_margin, 2),
        total_lift_per_order_inr=round(total_lift_per_order, 2),
        dead_km_saved_per_order=round(dead_km_saved_per_order, 3),
        co2_kg_saved_per_order=round(co2_saved_per_order, 4),
        orders_per_store_month=orders_store_month,
        monthly_lift_per_store_inr=round(monthly_lift_store, 2),
        annual_lift_per_store_inr=round(annual_lift_store, 2),
        monthly_cost_savings_per_store_inr=round(monthly_cost_store, 2),
        monthly_sla_penalty_saved_per_store_inr=round(monthly_sla_store, 2),
        monthly_recovered_margin_per_store_inr=round(monthly_margin_store, 2),
        dead_km_saved_per_store_month=round(dead_km_store_month, 1),
        co2_kg_saved_per_store_month=round(co2_store_month, 1),
        monthly_lift_network_inr=round(monthly_lift_net, 2),
        annual_lift_network_inr=round(annual_lift_net, 2),
        dead_km_saved_network_month=round(dead_km_net_month, 1),
        dead_km_saved_network_year=round(dead_km_net_year, 1),
        co2_kg_saved_network_month=round(co2_net_month, 1),
        co2_kg_saved_network_year=round(co2_net_year, 1),
        repricing_note=repricing_note,
    )


def compute_cfo_pnl_from_breakdowns(
    baseline_breakdown: UnitEconomicsBreakdown,
    rapid_flow_breakdown: UnitEconomicsBreakdown,
    *,
    baseline_sla_pct: float,
    rapid_flow_sla_pct: float,
    baseline_total_placed: int,
    rapid_flow_total_placed: int,
    assumptions: Optional[CfoAssumptions] = None,
    cost_config: Optional[TenantSafetyAndCostConfig] = None,
    provenance: ProvenanceBadge = "uploaded_replay",
) -> CfoPnlReport:
    """Build an exact CfoPnlReport directly from two UnitEconomicsBreakdown objects.

    Infers the fuel and rider rates already embedded in each breakdown so
    custom tenant ``cost_config`` / ``assumptions`` reprice cleanly without
    double-counting.
    """
    b_denom = max(1, baseline_breakdown.completed_orders)
    r_denom = max(1, rapid_flow_breakdown.completed_orders)
    b_placed = max(1, int(baseline_total_placed))
    r_placed = max(1, int(rapid_flow_total_placed))
    b_fuel_rate = (
        baseline_breakdown.fuel_km_total_inr / baseline_breakdown.total_km
        if baseline_breakdown.total_km > 0.0
        else FUEL_RUNNING_INR_PER_KM
    )
    r_fuel_rate = (
        rapid_flow_breakdown.fuel_km_total_inr / rapid_flow_breakdown.total_km
        if rapid_flow_breakdown.total_km > 0.0
        else FUEL_RUNNING_INR_PER_KM
    )
    b_rider_rate = (
        baseline_breakdown.rider_shift_total_inr / baseline_breakdown.eff_rider_hrs
        if baseline_breakdown.eff_rider_hrs > 0.0
        else RIDER_SHIFT_BASE_INR_PER_HR
    )
    r_rider_rate = (
        rapid_flow_breakdown.rider_shift_total_inr / rapid_flow_breakdown.eff_rider_hrs
        if rapid_flow_breakdown.eff_rider_hrs > 0.0
        else RIDER_SHIFT_BASE_INR_PER_HR
    )
    return compute_cfo_pnl(
        assumptions=assumptions,
        cost_config=cost_config,
        baseline_cost_per_order_inr=baseline_breakdown.cost_per_order_inr,
        rapid_flow_cost_per_order_inr=rapid_flow_breakdown.cost_per_order_inr,
        baseline_km_per_order=baseline_breakdown.total_km / b_denom,
        rapid_flow_km_per_order=rapid_flow_breakdown.total_km / r_denom,
        baseline_sla_pct=baseline_sla_pct,
        rapid_flow_sla_pct=rapid_flow_sla_pct,
        baseline_cancel_rate_pct=(baseline_breakdown.cancelled_orders / b_placed) * 100.0,
        rapid_flow_cancel_rate_pct=(rapid_flow_breakdown.cancelled_orders / r_placed) * 100.0,
        baseline_rider_hrs_per_order=baseline_breakdown.eff_rider_hrs / b_denom,
        rapid_flow_rider_hrs_per_order=rapid_flow_breakdown.eff_rider_hrs / r_denom,
        baseline_embedded_fuel_rate_per_km=b_fuel_rate,
        rapid_flow_embedded_fuel_rate_per_km=r_fuel_rate,
        baseline_embedded_rider_hourly_rate=b_rider_rate,
        rapid_flow_embedded_rider_hourly_rate=r_rider_rate,
        provenance=provenance,
    )
