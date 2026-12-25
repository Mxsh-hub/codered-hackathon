"""Self-exciting Hawkes burst forecaster and picker flex-shift advisories.

Pure core module with zero simulator/world imports. Uses the univariate
exponential Hawkes conditional intensity:
    lambda(t) = mu + sum_{t_i <= t} alpha * exp(-beta * (t - t_i))
with exact closed-form expected demand over ``[sim_min, sim_min + horizon_min]``
and graceful sparse-history fallback.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Literal, Mapping, Sequence, Union

from pydantic import BaseModel, ConfigDict, Field

_HAWKES_ALPHA: float = 0.14
_HAWKES_BETA: float = 0.18
_HAWKES_LOOKBACK_MIN: float = 60.0
_TARGET_PICKER_UTILIZATION: float = 0.75
_BACKLOG_DRAIN_WINDOW_MIN: float = 15.0
_MIN_BACKGROUND_RATE_PER_MIN: float = 0.05


class ShiftForecastAdvisory(BaseModel):
    """Per-store predictive staffing advisory produced from Hawkes arrival intensity."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    store_code: str
    store_name: str
    horizon_min: float = Field(gt=0.0)
    expected_orders_30m: float = Field(ge=0.0)
    peak_arrival_rate_per_min: float = Field(ge=0.0)
    current_pickers: int = Field(ge=0)
    required_pickers: int = Field(ge=0)
    recommended_flex_pickers: int = Field(ge=0)
    lead_time_min: int = Field(ge=0)
    urgency: Literal["CALM", "WATCH", "SURGE", "CRITICAL"]
    advisory: str


def _get_field(store: Union[BaseModel, Mapping[str, Any], Any], key: str, default: Any = None) -> Any:
    """Read a field from a store model or dictionary without mutating input."""
    if isinstance(store, Mapping):
        return store.get(key, default)
    return getattr(store, key, default)


def _hawkes_forecast(
    arrivals_min: Sequence[float],
    *,
    sim_min: float,
    horizon_min: float,
    backlog_orders: float,
    alpha: float = _HAWKES_ALPHA,
    beta: float = _HAWKES_BETA,
    lookback_min: float = _HAWKES_LOOKBACK_MIN,
) -> tuple[float, float]:
    """Compute ``(expected_orders_horizon, peak_rate_per_min)`` via exponential Hawkes."""
    valid = [
        float(ts)
        for ts in arrivals_min
        if math.isfinite(float(ts)) and (sim_min - lookback_min) <= float(ts) <= sim_min
    ]

    branching_ratio = alpha / beta  # strictly < 1.0 (sub-critical stability)
    if len(valid) < 3:
        # Sparse-history fallback: smooth nominal rate anchored by active store backlog
        mu_sparse = max(_MIN_BACKGROUND_RATE_PER_MIN, backlog_orders / 20.0)
        expected = mu_sparse * horizon_min
        return (expected, mu_sparse)

    obs_rate = len(valid) / max(1.0, lookback_min)
    mu = max(_MIN_BACKGROUND_RATE_PER_MIN, obs_rate * (1.0 - branching_ratio))

    excitation_now = sum(
        alpha * math.exp(-beta * (sim_min - ts)) for ts in valid
    )
    lambda_now = mu + excitation_now
    lambda_inf = mu / (1.0 - branching_ratio)
    decay_rate = beta - alpha

    # Closed-form integral of E[lambda(sim_min + u)] over u in [0, horizon_min]
    steady_term = lambda_inf * horizon_min
    transient_coeff = excitation_now - (mu * branching_ratio / (1.0 - branching_ratio))
    transient_term = (transient_coeff / decay_rate) * (
        1.0 - math.exp(-decay_rate * horizon_min)
    )
    expected_orders = max(0.0, steady_term + transient_term)
    peak_rate = max(lambda_now, lambda_inf)
    return (expected_orders, peak_rate)


def forecast_store_bursts(
    stores: Sequence[Union[BaseModel, Mapping[str, Any]]],
    recent_arrivals_by_store: Mapping[int, Sequence[float]],
    *,
    sim_min: float = 0.0,
    horizon_min: float = 30.0,
    picker_throughput_per_hr: float = 24.0,
) -> List[ShiftForecastAdvisory]:
    """Forecast near-term order bursts per dark store and emit flex-picker advisories.

    Uses a self-exciting exponential Hawkes process over arrivals in
    ``[sim_min - 60, sim_min]`` and falls back gracefully when fewer than 3
    historical timestamps exist for a store.
    """
    horizon = max(1.0, float(horizon_min))
    now_min = float(sim_min)
    effective_throughput_per_min = max(
        0.05, (float(picker_throughput_per_hr) / 60.0) * _TARGET_PICKER_UTILIZATION
    )
    effective_capacity_per_picker_horizon = effective_throughput_per_min * horizon

    advisories: List[ShiftForecastAdvisory] = []
    for idx, store in enumerate(stores):
        store_id = int(_get_field(store, "store_id", idx) or 0)
        store_code = str(_get_field(store, "code", f"DS-{store_id + 1}") or f"DS-{store_id + 1}")
        store_name = str(_get_field(store, "name", store_code) or store_code)
        current_pickers = max(
            0,
            int(
                _get_field(store, "active_pickers", None)
                if _get_field(store, "active_pickers", None) is not None
                else _get_field(store, "pickers_normal", 6)
            ),
        )
        queue_count = max(0, int(_get_field(store, "queue_count", 0) or 0))
        picking_count = max(0, int(_get_field(store, "picking_count", 0) or 0))
        backlog = float(queue_count) + 0.5 * float(picking_count)

        arrivals = recent_arrivals_by_store.get(store_id, ())
        expected_horizon, peak_rate = _hawkes_forecast(
            arrivals,
            sim_min=now_min,
            horizon_min=horizon,
            backlog_orders=backlog,
        )
        expected_30m = expected_horizon * (30.0 / horizon)

        req_by_volume = math.ceil(
            (expected_horizon + backlog) / max(0.5, effective_capacity_per_picker_horizon)
        )
        req_by_peak = math.ceil(
            (peak_rate + (backlog / _BACKLOG_DRAIN_WINDOW_MIN)) / effective_throughput_per_min
        )
        required_pickers = max(1, req_by_volume, req_by_peak)
        recommended_flex = max(0, required_pickers - current_pickers)

        if recommended_flex >= 3:
            urgency: Literal["CALM", "WATCH", "SURGE", "CRITICAL"] = "CRITICAL"
            lead_time_min = 10
        elif recommended_flex == 2:
            urgency = "SURGE"
            lead_time_min = 15
        elif recommended_flex == 1:
            urgency = "WATCH"
            lead_time_min = 25
        else:
            urgency = "CALM"
            lead_time_min = int(round(horizon))

        if recommended_flex > 0:
            plural = "s" if recommended_flex != 1 else ""
            advisory = (
                f"Add +{recommended_flex} Flex Picker{plural} at {store_code} "
                f"in {lead_time_min} min"
            )
        else:
            advisory = (
                f"{store_code} staffed for next {int(round(horizon))} min "
                f"({expected_30m:.1f} expected orders/30m)"
            )

        advisories.append(
            ShiftForecastAdvisory(
                store_id=store_id,
                store_code=store_code,
                store_name=store_name,
                horizon_min=round(horizon, 2),
                expected_orders_30m=round(expected_30m, 2),
                peak_arrival_rate_per_min=round(peak_rate, 4),
                current_pickers=current_pickers,
                required_pickers=required_pickers,
                recommended_flex_pickers=recommended_flex,
                lead_time_min=lead_time_min,
                urgency=urgency,
                advisory=advisory,
            )
        )

    advisories.sort(
        key=lambda item: (
            -item.recommended_flex_pickers,
            -item.peak_arrival_rate_per_min,
            item.store_id,
        )
    )
    return advisories
