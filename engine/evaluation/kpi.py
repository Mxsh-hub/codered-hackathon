"""Simulation KPI aggregation and hourly telemetry bucket computation."""

from __future__ import annotations

import math
from collections import Counter
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Sequence, Tuple

from pydantic import BaseModel, ConfigDict, Field

from engine.evaluation.unit_economics import (
    FLEX_NUDGE_CREDIT_INR,
    UnitEconomicsBreakdown,
    compute_unit_economics,
)
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
)
from engine.shared.contracts import ObstacleType

if TYPE_CHECKING:
    from engine.simulator.twin import SimPyWorldTwin


class HourlyBucket(BaseModel):
    """Hourly delivery, SLA, backlog, and weather rollup bucket."""

    model_config = ConfigDict(from_attributes=True)

    hour: int
    label: str
    orders: int = 0
    avg_delivery_min: float = 0.0
    sla_pct: float = 100.0
    max_backlog: int = 0
    is_rain_hour: bool = False


class SimulationKPIs(BaseModel):
    """Comprehensive simulation KPIs covering delivery, cost, fairness, safety, and latency."""

    model_config = ConfigDict(from_attributes=True)

    total_placed: int = 0
    completed_orders: int = 0
    cancelled_orders: int = 0
    active_backlog: int = 0
    max_backlog: int = 0
    avg_delivery_min: float = 0.0
    p90_delivery_min: float = 0.0
    within_sla_pct: float = Field(
        default=100.0,
        description="Percentage of completed orders delivered within order.promised_sla_min (includes rain=14m and opt-in flex extensions).",
    )
    strict_10min_pct: float = Field(
        default=100.0,
        description="Percentage of completed orders delivered within strict 10.0 min wall-clock SLA (excludes flex and rain extensions).",
    )
    fill_rate_pct: float = Field(
        default=100.0,
        description="Stock-availability order fill rate: ((total_placed - cancelled_orders) / total_placed) * 100.0.",
    )
    completed_fulfillment_pct: float = Field(
        default=100.0,
        description="Completed-and-delivered share of all placed orders: (completed_orders / total_placed) * 100.0.",
    )
    peak_avg_delivery_min: float = 0.0
    peak_sla_pct: float = 100.0
    rain_order_count: int = 0
    rain_avg_delivery_min: float = 0.0
    rain_sla_pct: float = 0.0
    rain_14min_pct: float = 0.0
    eta_mae_min: float = 0.0
    cost_per_order_inr: float = 0.0
    cost_breakdown: UnitEconomicsBreakdown
    km_per_order: float = 0.0
    orders_per_rider_hour: float = 0.0
    rider_utilization_pct: float = Field(
        default=0.0,
        ge=0.0,
        le=100.0,
        description="Active rider duty time (total_active_min) divided by total available shift rider-minutes, capped at 100.0%.",
    )
    avg_batch_size: float = 1.0
    rain_avg_batch_size: float = 1.0
    substituted_count: int = 0
    failover_count: int = 0
    flex_nudged_count: int = 0
    flex_uptake_pct: float = 0.0
    flex_nudge_cost_inr: float = Field(
        default=0.0,
        ge=0.0,
        description="Exact total INR billed across all accepted flex-nudge orders using each order's actual offered nudge_credit_inr.",
    )
    avg_flex_nudge_credit_inr: float = Field(
        default=0.0,
        ge=0.0,
        description="Average INR credit billed per accepted flex-nudge order.",
    )
    routing_mode: str = Field(
        default=f"haversine_{ROAD_DETOUR_FACTOR:.2f}x",
        description="Honest distance/routing mode used during the run ('haversine_1.32x' when OSRM is not active).",
    )
    gini_fairness: float = 0.0
    max_consec_work_min: float = 0.0
    mandatory_breaks_enforced: int = 0
    break_durations_min: List[float] = Field(default_factory=list)
    max_speed_dry_kmh: float = 0.0
    max_speed_rain_kmh: float = 0.0
    max_batch_dry: int = 1
    max_batch_rain: int = 1
    p50_decision_ms: float = 0.0
    p99_decision_ms: float = 0.0
    p99_dispatch_latency_ms: float = 0.0
    safety_compliant: bool = True
    hourly: List[HourlyBucket] = Field(default_factory=list)

    @property
    def cancelled_stockout(self) -> int:
        """Alias for cancelled_orders matching frontend TypeScript KPI contract."""
        return self.cancelled_orders


def compute_gini(values: Sequence[float]) -> float:
    """Compute Gini fairness coefficient over positive rider delivery counts."""
    non_zero = sorted(float(v) for v in values if v > 0)
    n = len(non_zero)
    if n <= 1:
        return 0.0
    total = sum(non_zero)
    if total <= 0.0:
        return 0.0
    weighted_sum = sum((idx + 1) * val for idx, val in enumerate(non_zero))
    gini = (2.0 * weighted_sum) / (n * total) - (n + 1.0) / n
    return max(0.0, gini)


def _percentile(sorted_vals: Sequence[float], p: float) -> float:
    """Return the p-th percentile from an ascending sorted sequence."""
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(math.floor((p / 100.0) * len(sorted_vals)))))
    return float(sorted_vals[idx])


def _extract_rain_windows(twin: Any) -> List[Tuple[float, float]]:
    """Collect active or scheduled [start_min, end_min] rain storm intervals."""
    windows: List[Tuple[float, float]] = []

    orchestrator = getattr(twin, "obstacles", None) or getattr(
        twin, "obstacle_orchestrator", None
    )
    obstacles = []
    if orchestrator is not None and hasattr(orchestrator, "obstacles"):
        obstacles = list(orchestrator.obstacles.values())
    elif hasattr(twin, "active_obstacles"):
        obstacles = list(getattr(twin, "active_obstacles", []) or [])

    for obs in obstacles:
        obs_type = getattr(obs, "obstacle_type", None)
        if obs_type in (ObstacleType.WEATHER_STORM, ObstacleType.WEATHER_STORM.value):
            if getattr(obs, "active", True):
                start_m = float(getattr(obs, "start_min", 0.0))
                end_raw = getattr(obs, "end_min", None)
                end_m = float(end_raw) if end_raw is not None else float("inf")
                windows.append((start_m, end_m))

    scenario = getattr(twin, "scenario", None)
    if scenario is not None:
        disruptions = (
            scenario.get("disruptions", [])
            if isinstance(scenario, dict)
            else getattr(scenario, "disruptions", [])
        )
        for d in disruptions or []:
            d_type = d.get("type") if isinstance(d, dict) else getattr(d, "type", None)
            if d_type == "monsoon_rain_and_fleet_drop":
                s_min = float(d.get("start_min", 0.0) if isinstance(d, dict) else getattr(d, "start_min", 0.0))
                e_min = float(d.get("end_min", 0.0) if isinstance(d, dict) else getattr(d, "end_min", 0.0))
                windows.append((s_min, e_min))

    return windows


def _is_rain_minute(sim_min: float, rain_windows: Sequence[Tuple[float, float]]) -> bool:
    """Return True if sim_min falls inside any scheduled or injected rain window."""
    return any(start <= sim_min < end for start, end in rain_windows)


def _extract_cancelled_count(twin: Any) -> int:
    """Resolve cancelled order count whether twin stores a list or an integer counter."""
    raw = getattr(twin, "cancelled_orders", None)
    if isinstance(raw, (list, tuple, set)):
        return len(raw)
    if raw is not None:
        return int(raw)
    return int(getattr(twin, "cancelled_count", 0))


def _extract_start_hour_and_duration(twin: Any) -> Tuple[int, float]:
    """Resolve scenario start hour (default 7) and duration in minutes (default 960)."""
    scenario = getattr(twin, "scenario", None)
    start_hour = 7
    duration_min = 960.0
    if isinstance(scenario, dict):
        start_hour = int(scenario.get("start_hour", 7))
        duration_min = float(scenario.get("duration_min", 960.0))
    elif scenario is not None:
        start_hour = int(getattr(scenario, "start_hour", 7))
        duration_min = float(getattr(scenario, "duration_min", 960.0))
    return start_hour, max(60.0, duration_min)


def _compute_batch_stats(
    twin: Any,
    completed: Sequence[Any],
    rain_windows: Sequence[Tuple[float, float]],
) -> Tuple[float, float, int, int, int]:
    """Return (avg_batch, rain_avg_batch, max_batch_dry, max_batch_rain, extra_stops)."""
    all_batches = [int(b) for b in (getattr(twin, "all_batch_sizes", []) or []) if b >= 1]
    rain_batches = [int(b) for b in (getattr(twin, "rain_batch_sizes", []) or []) if b >= 1]
    explicit_dry = getattr(twin, "dry_batch_sizes", None)

    if explicit_dry is not None:
        dry_batches = [int(b) for b in explicit_dry if b >= 1]
    elif all_batches:
        rem = Counter(all_batches) - Counter(rain_batches)
        dry_batches = list(rem.elements())
    else:
        dry_batches = []

    if not all_batches and completed:
        # Fallback if synthetic twin only populated completed_orders
        for order in completed:
            b_sz = max(1, int(getattr(order, "batch_size", 1)))
            all_batches.append(b_sz)
            placed = float(getattr(order, "placed_min", 0.0))
            if _is_rain_minute(placed, rain_windows):
                rain_batches.append(b_sz)
            else:
                dry_batches.append(b_sz)

    avg_batch = sum(all_batches) / len(all_batches) if all_batches else 1.0
    rain_avg_batch = sum(rain_batches) / len(rain_batches) if rain_batches else 1.0
    max_batch_dry = max(dry_batches) if dry_batches else 1
    max_batch_rain = max(rain_batches) if rain_batches else 0
    extra_stops = sum(max(0, b - 1) for b in all_batches)
    return (avg_batch, rain_avg_batch, max_batch_dry, max_batch_rain, extra_stops)


def compute_kpis(twin: "SimPyWorldTwin | Any") -> SimulationKPIs:
    """
    Compute full SimulationKPIs and hourly buckets from a SimPyWorldTwin instance.

    Supports both live SimPyWorldTwin objects and lightweight test doubles exposing
    completed_orders, cancelled_orders/cancelled_count, riders, and telemetry lists.
    """
    completed = list(getattr(twin, "completed_orders", []) or [])
    active_orders = list(getattr(twin, "active_orders", []) or [])
    riders = list(getattr(twin, "riders", []) or [])
    sim_min = float(getattr(twin, "sim_min", 0.0))
    n_comp = len(completed)
    n_cancelled = _extract_cancelled_count(twin)
    start_hour, duration_min = _extract_start_hour_and_duration(twin)
    rain_windows = _extract_rain_windows(twin)

    num_hours = max(1, int(math.ceil(duration_min / 60.0)))
    hourly_acc: Dict[int, Dict[str, Any]] = {}
    hourly_max_backlog_src = getattr(twin, "hourly_max_backlog", {}) or {}
    hourly_rain_src = getattr(twin, "hourly_is_rain", {}) or {}

    for offset in range(num_hours):
        h = start_hour + offset
        hour_start_min = offset * 60.0
        hour_end_min = (offset + 1) * 60.0
        inferred_rain = any(
            start < hour_end_min and end > hour_start_min for start, end in rain_windows
        )
        hourly_acc[h] = {
            "orders": 0,
            "deliv_sum": 0.0,
            "sla_hits": 0,
            "max_backlog": int(hourly_max_backlog_src.get(h, 0)),
            "is_rain": bool(hourly_rain_src.get(h, inferred_rain)),
        }

    tick_records = list(getattr(twin, "tick_records", []) or [])
    tick_max_backlog = 0
    for row in tick_records:
        t_sim = float(row.get("sim_min", 0.0))
        b_cnt = int(row.get("backlog_count", 0))
        tick_max_backlog = max(tick_max_backlog, b_cnt)
        t_h = int(start_hour + math.floor(max(0.0, t_sim - 1e-6) / 60.0))
        if t_h in hourly_acc:
            hourly_acc[t_h]["max_backlog"] = max(
                hourly_acc[t_h]["max_backlog"], b_cnt
            )
            if "RAIN" in str(row.get("regime", "")):
                hourly_acc[t_h]["is_rain"] = True

    deliv_times: List[float] = []
    sum_deliv = 0.0
    sla_hits = 0
    strict_10_hits = 0
    peak_sum = 0.0
    peak_count = 0
    peak_sla_hits = 0
    rain_sum = 0.0
    rain_count = 0
    rain_sla_hits = 0
    rain_14_hits = 0
    eta_errors: List[float] = []
    substituted_count = 0
    failover_count = 0
    flex_nudged_count = 0
    flex_nudge_cost_inr = 0.0

    for order in completed:
        placed = float(getattr(order, "placed_min", 0.0))
        delivered = getattr(order, "delivered_min", None)
        deliv = max(0.0, float(delivered) - placed) if delivered is not None else 0.0
        promised_sla = float(getattr(order, "promised_sla_min", 10.0))
        pred_eta = getattr(order, "predicted_eta_min", None)

        deliv_times.append(deliv)
        sum_deliv += deliv
        is_sla_hit = deliv <= promised_sla
        if is_sla_hit:
            sla_hits += 1
        if deliv <= 10.0:
            strict_10_hits += 1
        if pred_eta is not None:
            eta_errors.append(abs(deliv - float(pred_eta)))

        if bool(getattr(order, "was_substituted", False)):
            substituted_count += 1
        if bool(getattr(order, "was_failover_store", False)):
            failover_count += 1
        if bool(getattr(order, "was_flex_nudged", False)):
            flex_nudged_count += 1
            raw_credit = getattr(order, "nudge_credit_inr", None)
            if raw_credit is not None and float(raw_credit) > 0.0:
                flex_nudge_cost_inr += float(raw_credit)
            else:
                flex_nudge_cost_inr += FLEX_NUDGE_CREDIT_INR

        clock_hour = start_hour + placed / 60.0
        if 18.0 <= clock_hour < 21.0:
            peak_sum += deliv
            peak_count += 1
            if is_sla_hit:
                peak_sla_hits += 1

        order_in_rain = bool(getattr(order, "is_rain_order", False)) or _is_rain_minute(
            placed, rain_windows
        )
        if order_in_rain:
            rain_sum += deliv
            rain_count += 1
            if is_sla_hit:
                rain_sla_hits += 1
            if deliv <= 14.0:
                rain_14_hits += 1

        bucket_h = int(start_hour + math.floor(placed / 60.0))
        if bucket_h in hourly_acc:
            b = hourly_acc[bucket_h]
            b["orders"] += 1
            b["deliv_sum"] += deliv
            if is_sla_hit:
                b["sla_hits"] += 1
            if order_in_rain:
                b["is_rain"] = True

    deliv_times.sort()

    total_km = 0.0
    total_active_rider_min = 0.0
    computed_rider_hours = 0.0
    max_consec_work_min = 0.0
    mandatory_breaks_enforced = 0
    max_speed_dry_kmh = 0.0
    max_speed_rain_kmh = 0.0
    rider_delivery_counts: List[int] = []

    for rider in riders:
        total_km += float(getattr(rider, "total_km", 0.0))
        total_active_rider_min += max(0.0, float(getattr(rider, "total_active_min", 0.0)))
        shift_start = float(getattr(rider, "shift_start_min", 0.0))
        shift_end = float(getattr(rider, "shift_end_min", sim_min))
        elapsed_shift_min = max(0.0, min(sim_min, shift_end) - shift_start)
        computed_rider_hours += elapsed_shift_min / 60.0

        max_consec_work_min = max(
            max_consec_work_min,
            float(getattr(rider, "max_consec_work_min", 0.0)),
            float(getattr(rider, "consec_work_min", 0.0)),
        )
        mandatory_breaks_enforced += int(getattr(rider, "breaks_taken", 0))
        max_speed_dry_kmh = max(
            max_speed_dry_kmh, float(getattr(rider, "max_recorded_speed_dry", 0.0))
        )
        max_speed_rain_kmh = max(
            max_speed_rain_kmh, float(getattr(rider, "max_recorded_speed_rain", 0.0))
        )
        rider_delivery_counts.append(int(getattr(rider, "orders_delivered", 0)))

    # Allow Twin to override effective rider hours or max_consec_work_min if explicitly tracked
    explicit_hrs = getattr(twin, "effective_rider_hours", None)
    eff_rider_hrs = float(explicit_hrs) if explicit_hrs is not None else computed_rider_hours

    twin_max_consec = getattr(twin, "max_consec_work_min", None)
    if twin_max_consec is not None:
        max_consec_work_min = max(max_consec_work_min, float(twin_max_consec))

    break_durations_min = [
        round(float(b), 3) for b in (getattr(twin, "break_durations_min", []) or [])
    ]
    if mandatory_breaks_enforced == 0 and break_durations_min:
        mandatory_breaks_enforced = len(break_durations_min)

    (
        avg_batch_size,
        rain_avg_batch_size,
        max_batch_dry,
        max_batch_rain,
        batch_extra_stops,
    ) = _compute_batch_stats(twin, completed, rain_windows)

    unit_econ = compute_unit_economics(
        eff_rider_hrs=eff_rider_hrs,
        total_km=total_km,
        batch_extra_stops=batch_extra_stops,
        completed_orders=n_comp,
        accepted_nudges=flex_nudged_count,
        cancelled_orders=n_cancelled,
        nudge_credit_total_inr=flex_nudge_cost_inr,
    )

    shift_rider_min = eff_rider_hrs * 60.0
    rider_utilization_pct = (
        min(100.0, max(0.0, (total_active_rider_min / shift_rider_min) * 100.0))
        if shift_rider_min > 0.0
        else 0.0
    )

    raw_routing_mode = getattr(twin, "routing_mode", None)
    osrm_active = bool(getattr(twin, "osrm_active", False))
    detour = float(getattr(twin, "detour_factor", ROAD_DETOUR_FACTOR))
    if raw_routing_mode and (str(raw_routing_mode).lower() != "osrm" or osrm_active):
        routing_mode = str(raw_routing_mode)
    else:
        routing_mode = f"haversine_{detour:.2f}x"

    latencies = sorted(
        float(ms) for ms in (getattr(twin, "decision_latencies_ms", []) or [])
    )
    p50_ms = _percentile(latencies, 50.0)
    p99_ms = _percentile(latencies, 99.0)

    eta_mae = sum(eta_errors) / len(eta_errors) if eta_errors else 0.0
    total_placed = int(
        getattr(twin, "total_placed", n_comp + n_cancelled + len(active_orders))
    )
    max_backlog = int(
        getattr(
            twin,
            "max_backlog_seen",
            getattr(twin, "max_backlog", max(tick_max_backlog, len(active_orders))),
        )
    )

    safety_compliant = (
        max_speed_dry_kmh <= MAX_SPEED_DRY_KMH + 1e-6
        and max_speed_rain_kmh <= MAX_SPEED_RAIN_KMH + 1e-6
        and max_consec_work_min <= MAX_CONTINUOUS_WORK_MIN + 1e-6
        and all(b >= MANDATORY_BREAK_MIN - 1e-6 for b in break_durations_min)
        and max_batch_dry <= MAX_BATCH_DRY
        and max_batch_rain <= MAX_BATCH_RAIN
    )

    hourly_buckets: List[HourlyBucket] = []
    for h in sorted(hourly_acc):
        b = hourly_acc[h]
        cnt = b["orders"]
        hourly_buckets.append(
            HourlyBucket(
                hour=h,
                label=f"{h % 24:02d}:00",
                orders=cnt,
                avg_delivery_min=round(b["deliv_sum"] / cnt, 2) if cnt > 0 else 0.0,
                sla_pct=round((b["sla_hits"] / cnt) * 100.0, 2) if cnt > 0 else 100.0,
                max_backlog=b["max_backlog"],
                is_rain_hour=b["is_rain"],
            )
        )

    denom = max(1, n_comp)
    fill_rate_pct = (
        min(100.0, max(0.0, ((total_placed - n_cancelled) / total_placed) * 100.0))
        if total_placed > 0
        else 100.0
    )
    completed_fulfillment_pct = (
        min(100.0, max(0.0, (n_comp / total_placed) * 100.0))
        if total_placed > 0
        else 100.0
    )
    avg_flex_credit = (
        flex_nudge_cost_inr / flex_nudged_count if flex_nudged_count > 0 else 0.0
    )
    return SimulationKPIs(
        total_placed=total_placed,
        completed_orders=n_comp,
        cancelled_orders=n_cancelled,
        active_backlog=len(active_orders),
        max_backlog=max_backlog,
        avg_delivery_min=round(sum_deliv / n_comp, 2) if n_comp > 0 else 0.0,
        p90_delivery_min=round(_percentile(deliv_times, 90.0), 2),
        within_sla_pct=round((sla_hits / n_comp) * 100.0, 2) if n_comp > 0 else 100.0,
        strict_10min_pct=round((strict_10_hits / n_comp) * 100.0, 2) if n_comp > 0 else 100.0,
        fill_rate_pct=round(fill_rate_pct, 2),
        completed_fulfillment_pct=round(completed_fulfillment_pct, 2),
        peak_avg_delivery_min=round(peak_sum / peak_count, 2) if peak_count > 0 else 0.0,
        peak_sla_pct=round((peak_sla_hits / peak_count) * 100.0, 2) if peak_count > 0 else 100.0,
        rain_order_count=rain_count,
        rain_avg_delivery_min=round(rain_sum / rain_count, 2) if rain_count > 0 else 0.0,
        rain_sla_pct=round((rain_sla_hits / rain_count) * 100.0, 2) if rain_count > 0 else 0.0,
        rain_14min_pct=round((rain_14_hits / rain_count) * 100.0, 2) if rain_count > 0 else 0.0,
        eta_mae_min=round(eta_mae, 3),
        cost_per_order_inr=round(unit_econ.cost_per_order_inr, 2),
        cost_breakdown=unit_econ,
        km_per_order=round(total_km / denom, 3),
        orders_per_rider_hour=round(n_comp / eff_rider_hrs, 2) if eff_rider_hrs > 0.0 else 0.0,
        rider_utilization_pct=round(rider_utilization_pct, 2),
        avg_batch_size=round(avg_batch_size, 2),
        rain_avg_batch_size=round(rain_avg_batch_size, 2),
        substituted_count=substituted_count,
        failover_count=failover_count,
        flex_nudged_count=flex_nudged_count,
        flex_uptake_pct=round((flex_nudged_count / n_comp) * 100.0, 2) if n_comp > 0 else 0.0,
        flex_nudge_cost_inr=round(flex_nudge_cost_inr, 2),
        avg_flex_nudge_credit_inr=round(avg_flex_credit, 2),
        routing_mode=routing_mode,
        gini_fairness=round(compute_gini(rider_delivery_counts), 3),
        max_consec_work_min=round(max_consec_work_min, 2),
        mandatory_breaks_enforced=mandatory_breaks_enforced,
        break_durations_min=break_durations_min,
        max_speed_dry_kmh=round(max_speed_dry_kmh, 2),
        max_speed_rain_kmh=round(max_speed_rain_kmh, 2),
        max_batch_dry=max_batch_dry,
        max_batch_rain=max_batch_rain,
        p50_decision_ms=round(p50_ms, 3),
        p99_decision_ms=round(p99_ms, 3),
        p99_dispatch_latency_ms=round(p99_ms, 3),
        safety_compliant=safety_compliant,
        hourly=hourly_buckets,
    )
