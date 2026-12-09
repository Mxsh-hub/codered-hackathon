"""Unit economics cost model for Indian quick-commerce operations (INR)."""

from __future__ import annotations

from typing import Final

from pydantic import BaseModel, ConfigDict, Field

# ---------------------------------------------------------------------------
# Indian Q-Commerce INR Unit Cost Benchmarks (codered_context.md Section 4.4)
# ---------------------------------------------------------------------------
RIDER_SHIFT_BASE_INR_PER_HR: Final[float] = 100.0
FUEL_RUNNING_INR_PER_KM: Final[float] = 4.5
BATCH_EXTRA_STOP_BONUS_INR: Final[float] = 12.0
PICKER_LABOR_INR_PER_ORDER: Final[float] = 9.5
FLEX_NUDGE_CREDIT_INR: Final[float] = 10.0
CANCELLED_ORDER_LOSS_INR: Final[float] = 45.0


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
    cancellation_loss_inr: float = Field(ge=0.0)
    cost_per_order_inr: float = Field(ge=0.0)


def compute_unit_economics(
    eff_rider_hrs: float,
    total_km: float,
    batch_extra_stops: int,
    completed_orders: int,
    accepted_nudges: int = 0,
    cancelled_orders: int = 0,
) -> UnitEconomicsBreakdown:
    """
    Compute exact INR operating cost and cost per completed order.

    Implements codered_context.md Section 4.4:
        total_op_cost = (
            eff_rider_hrs * 100.0
            + total_km * 4.5
            + batch_extra_stops * 12.0
            + completed_orders * 9.5
            + accepted_nudges * 10.0
            + cancelled_orders * 45.0
        )
        cost_per_order_inr = total_op_cost / max(1, completed_orders)
    """
    safe_hrs = max(0.0, float(eff_rider_hrs))
    safe_km = max(0.0, float(total_km))
    safe_extra = max(0, int(batch_extra_stops))
    safe_completed = max(0, int(completed_orders))
    safe_nudges = max(0, int(accepted_nudges))
    safe_cancelled = max(0, int(cancelled_orders))

    rider_shift_total = safe_hrs * RIDER_SHIFT_BASE_INR_PER_HR
    fuel_km_total = safe_km * FUEL_RUNNING_INR_PER_KM
    batch_bonus_total = safe_extra * BATCH_EXTRA_STOP_BONUS_INR
    picking_labor_total = safe_completed * PICKER_LABOR_INR_PER_ORDER
    nudge_credit_total = safe_nudges * FLEX_NUDGE_CREDIT_INR
    cancellation_loss_total = safe_cancelled * CANCELLED_ORDER_LOSS_INR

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
) -> float:
    """Return cost per completed order in INR using the Section 4.4 formula."""
    return compute_unit_economics(
        eff_rider_hrs=eff_rider_hrs,
        total_km=total_km,
        batch_extra_stops=batch_extra_stops,
        completed_orders=completed_orders,
        accepted_nudges=accepted_nudges,
        cancelled_orders=cancelled_orders,
    ).cost_per_order_inr
