"""Pure read-only compute tools exposed by the Rapid Flow MCP prototype.

Design constraints:
  - Strictly read-only: zero DB writes, zero session mutation, zero network I/O.
  - Zero coupling to ``engine.simulator`` or ``engine.world`` (pure engine imports only).
  - Deterministic Pydantic v2 input validation with clear ValueError messages.
  - Reuses ``engine.evaluation.unit_economics`` (including editable CFO calculator
    when present), ``engine.eta.decomposed_eta``, ``engine.evaluation.safety_audit``,
    ``engine.evaluation.kpi.compute_gini``, and ``engine.core.store_router``.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List, Literal, Mapping, Optional, Sequence, Tuple

from pydantic import BaseModel, ConfigDict, Field, field_validator

from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG
from engine.core.store_router import HysteresisStoreRouter
from engine.eta.decomposed_eta import DecomposedETAEstimator
from engine.evaluation import unit_economics as _ue_mod
from engine.evaluation.kpi import compute_gini
from engine.evaluation.safety_audit import (
    MAX_ETA_MAE_MIN,
    MAX_P99_DISPATCH_LATENCY_MS,
    verify_safety_audit,
)
from engine.shared.config import (
    CONGESTION_HYSTERESIS_MIN,
    MANDATORY_BREAK_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    SLA_TARGET_MIN,
)
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    get_dark_store_by_id,
    latlon_to_local_km,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)

# Reuse shared singleton pure estimators (stateless read-only compute)
_ETA_ESTIMATOR: Optional[DecomposedETAEstimator] = None
_STORE_ROUTER: Optional[HysteresisStoreRouter] = None

ProvenanceKind = Literal["synthetic_benchmark", "uploaded_replay", "live"]


def _get_eta_estimator() -> DecomposedETAEstimator:
    """Lazily construct the pure DecomposedETAEstimator."""
    global _ETA_ESTIMATOR
    if _ETA_ESTIMATOR is None:
        _ETA_ESTIMATOR = DecomposedETAEstimator()
    return _ETA_ESTIMATOR


def _get_store_router() -> HysteresisStoreRouter:
    """Lazily construct the pure HysteresisStoreRouter."""
    global _STORE_ROUTER
    if _STORE_ROUTER is None:
        _STORE_ROUTER = HysteresisStoreRouter()
    return _STORE_ROUTER


# ---------------------------------------------------------------------------
# Strict Input Schemas (Pydantic v2)
# ---------------------------------------------------------------------------


class QuoteCheckoutETAInput(BaseModel):
    """Validated input for ``quote_checkout_eta``."""

    model_config = ConfigDict(extra="forbid")

    store_id: int = Field(default=0, ge=0, le=len(BENGALURU_DARK_STORES) - 1)
    distance_km: float = Field(default=1.2, gt=0.0, le=15.0)
    is_raining: bool = False
    queue_backlog: int = Field(default=2, ge=0, le=500)
    item_count: int = Field(default=4, ge=1, le=100)
    basket_weight_kg: float = Field(default=1.5, ge=0.0, le=50.0)
    is_gated_society: bool = False
    active_pickers: Optional[int] = Field(default=None, ge=1, le=100)
    available_riders: int = Field(default=8, ge=0, le=200)
    fleet_shortage: bool = False
    gate_gridlock_min: float = Field(default=0.0, ge=0.0, le=20.0)
    promised_sla_min: float = Field(default=SLA_TARGET_MIN, gt=0.0, le=60.0)


class ComputeUnitEconomicsInput(BaseModel):
    """Validated input for ``compute_unit_economics`` (CFO P&L delta)."""

    model_config = ConfigDict(extra="forbid")

    orders_per_store_per_day: float = Field(default=650.0, gt=0.0, le=20000.0)
    stores_count: int = Field(default=5, ge=1, le=5000)
    realized_capture_pct: float = Field(default=100.0, ge=0.0, le=100.0)
    aov_inr: float = Field(default=380.0, gt=0.0, le=50000.0)
    sla_penalty_inr: float = Field(default=25.0, ge=0.0, le=5000.0)
    rider_hourly_cost_inr: float = Field(
        default=_ue_mod.RIDER_SHIFT_BASE_INR_PER_HR, ge=0.0, le=2000.0
    )
    fuel_cost_per_km_inr: float = Field(
        default=_ue_mod.FUEL_RUNNING_INR_PER_KM, ge=0.0, le=200.0
    )
    co2_kg_per_km: float = Field(default=0.068, ge=0.0, le=5.0)
    baseline_cost_per_order_inr: float = Field(default=54.94, ge=0.0, le=1000.0)
    rapid_flow_cost_per_order_inr: float = Field(default=53.39, ge=0.0, le=1000.0)
    baseline_km_per_order: float = Field(default=1.65, ge=0.0, le=30.0)
    rapid_flow_km_per_order: float = Field(default=1.42, ge=0.0, le=30.0)
    baseline_sla_miss_pct: float = Field(default=45.4, ge=0.0, le=100.0)
    rapid_flow_sla_miss_pct: float = Field(default=21.5, ge=0.0, le=100.0)
    baseline_cancel_pct: float = Field(default=1.8, ge=0.0, le=100.0)
    rapid_flow_cancel_pct: float = Field(default=0.4, ge=0.0, le=100.0)
    provenance: ProvenanceKind = "synthetic_benchmark"


class AuditSafetyComplianceInput(BaseModel):
    """Validated input for ``audit_safety_compliance``."""

    model_config = ConfigDict(extra="forbid")

    max_consec_work_min: float = Field(ge=0.0, le=1440.0)
    break_durations_min: List[float] = Field(default_factory=lambda: [MANDATORY_BREAK_MIN])
    max_batch_dry: int = Field(default=2, ge=1, le=20)
    max_batch_rain: int = Field(default=2, ge=0, le=20)
    max_basket_weight_kg: float = Field(default=6.5, ge=0.0, le=100.0)
    max_allowed_weight_kg: float = Field(
        default=BULKY_WEIGHT_THRESHOLD_KG, gt=0.0, le=100.0
    )
    bulky_items_in_crisis: int = Field(default=0, ge=0, le=500)
    max_speed_dry_kmh: float = Field(default=OPERATING_SPEED_DRY_KMH, ge=0.0, le=120.0)
    max_speed_rain_kmh: float = Field(default=OPERATING_SPEED_RAIN_KMH, ge=0.0, le=120.0)
    rider_delivery_counts: Optional[List[int]] = None
    gini_fairness: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    max_gini_threshold: float = Field(default=0.25, ge=0.0, le=1.0)
    p99_dispatch_latency_ms: float = Field(default=120.0, ge=0.0, le=60000.0)
    eta_mae_min: Optional[float] = Field(default=None, ge=0.0, le=60.0)

    @field_validator("break_durations_min")
    @classmethod
    def _validate_non_negative_breaks(cls, values: List[float]) -> List[float]:
        """Reject negative break durations."""
        for val in values:
            if val < 0.0:
                raise ValueError(f"break duration must be >= 0, got {val}")
        return values

    @field_validator("rider_delivery_counts")
    @classmethod
    def _validate_delivery_counts(cls, values: Optional[List[int]]) -> Optional[List[int]]:
        """Reject negative rider delivery counts."""
        if values is not None:
            for val in values:
                if val < 0:
                    raise ValueError(f"rider delivery count must be >= 0, got {val}")
        return values


class RouteOrderDryRunInput(BaseModel):
    """Validated input for ``route_order_dry_run``."""

    model_config = ConfigDict(extra="forbid")

    lat: float = Field(default=12.9352, ge=12.7, le=13.2)
    lon: float = Field(default=77.6245, ge=77.4, le=77.9)
    sku_ids: List[str] = Field(default_factory=lambda: ["sku-milk", "sku-bread"])
    basket_weight_kg: float = Field(default=1.8, ge=0.0, le=50.0)
    accepts_substitution: bool = True
    is_raining: bool = False
    regime: str = OperationalRegime.NORMAL.value
    store_queues: Dict[str, int] = Field(default_factory=dict)
    store_utilizations: Dict[str, float] = Field(default_factory=dict)
    outage_store_ids: List[int] = Field(default_factory=list)
    stockout_store_ids: List[int] = Field(default_factory=list)

    @field_validator("regime")
    @classmethod
    def _validate_regime(cls, value: str) -> str:
        """Validate regime matches OperationalRegime enum values."""
        upper = value.strip().upper()
        valid = {r.value for r in OperationalRegime}
        if upper not in valid:
            raise ValueError(f"Unknown regime '{value}'. Expected one of {sorted(valid)}.")
        return upper


# ---------------------------------------------------------------------------
# Tool 1: quote_checkout_eta
# ---------------------------------------------------------------------------


def quote_checkout_eta(
    store_id: int = 0,
    distance_km: float = 1.2,
    is_raining: bool = False,
    queue_backlog: int = 2,
    item_count: int = 4,
    basket_weight_kg: float = 1.5,
    is_gated_society: bool = False,
    active_pickers: Optional[int] = None,
    available_riders: int = 8,
    fleet_shortage: bool = False,
    gate_gridlock_min: float = 0.0,
    promised_sla_min: float = SLA_TARGET_MIN,
) -> Dict[str, Any]:
    """Compute a read-only checkout ETA with split-conformal confidence band.

    Uses ``DecomposedETAEstimator`` over an ephemeral in-memory snapshot for one
    of the five canonical SE Bengaluru dark stores (IDs 0..4). Never mutates
    simulator, database, or live session state.
    """
    params = QuoteCheckoutETAInput(
        store_id=store_id,
        distance_km=distance_km,
        is_raining=is_raining,
        queue_backlog=queue_backlog,
        item_count=item_count,
        basket_weight_kg=basket_weight_kg,
        is_gated_society=is_gated_society,
        active_pickers=active_pickers,
        available_riders=available_riders,
        fleet_shortage=fleet_shortage,
        gate_gridlock_min=gate_gridlock_min,
        promised_sla_min=promised_sla_min,
    )
    store_geo = get_dark_store_by_id(params.store_id)
    pickers = (
        params.active_pickers
        if params.active_pickers is not None
        else (store_geo.pickers_peak if params.queue_backlog >= 8 else store_geo.pickers_normal)
    )
    picking_count = min(pickers, params.queue_backlog)
    queued_count = max(0, params.queue_backlog - picking_count)
    picker_util = min(1.0, params.queue_backlog / max(1.0, float(pickers)))

    store_state = DarkStoreState(
        store_id=store_geo.store_id,
        code=store_geo.code,
        name=store_geo.name,
        zone=store_geo.zone,
        x_km=store_geo.x_km,
        z_km=store_geo.z_km,
        lat=store_geo.lat,
        lon=store_geo.lon,
        h3_cell=store_geo.h3_cell,
        active_pickers=pickers,
        pickers_normal=store_geo.pickers_normal,
        pickers_peak=store_geo.pickers_peak,
        queue_count=queued_count,
        picking_count=picking_count,
        packed_wait_count=max(0, params.queue_backlog // 4),
        picker_utilization=picker_util,
    )

    # Place synthetic customer east of store at Euclidean offset matching distance_km / detour
    est_euclid_km = params.distance_km / ROAD_DETOUR_FACTOR
    order_x = store_geo.x_km + est_euclid_km
    order_z = store_geo.z_km
    order_lat, order_lon = local_km_to_latlon(order_x, order_z)
    order_h3 = local_km_to_h3(order_x, order_z)

    order = OrderEvent(
        order_id=900001,
        placed_min=60.0,
        x_km=order_x,
        z_km=order_z,
        lat=order_lat,
        lon=order_lon,
        h3_cell=order_h3,
        nearest_store_id=store_geo.store_id,
        item_count=params.item_count,
        basket_weight_kg=params.basket_weight_kg,
        base_pick_min=round(1.1 + 0.14 * params.item_count, 2),
        is_gated_society=params.is_gated_society,
        handover_min=1.9 if params.is_gated_society else 1.1,
        promised_sla_min=params.promised_sla_min,
    )

    riders = [
        RiderState(
            rider_id=idx,
            name=f"MCP-R{idx}",
            home_store_id=store_geo.store_id,
            status=RiderStatus.IDLE,
            x_km=store_geo.x_km + (0.1 * (idx % 3)),
            z_km=store_geo.z_km + (0.1 * ((idx // 3) % 3)),
            lat=store_geo.lat,
            lon=store_geo.lon,
            consec_work_min=30.0,
        )
        for idx in range(params.available_riders)
    ]

    obstacles: List[ActiveObstacle] = []
    if params.is_raining:
        obstacles.append(
            ActiveObstacle(
                obstacle_id="mcp-rain",
                obstacle_type=ObstacleType.WEATHER_STORM,
                severity=1.0,
                start_min=0.0,
                params={"speed_cap_kmh": OPERATING_SPEED_RAIN_KMH},
            )
        )
    if params.fleet_shortage:
        obstacles.append(
            ActiveObstacle(
                obstacle_id="mcp-fleet-drop",
                obstacle_type=ObstacleType.FLEET_SHORTAGE,
                severity=1.0,
                start_min=0.0,
            )
        )
    if params.gate_gridlock_min > 0.0:
        obstacles.append(
            ActiveObstacle(
                obstacle_id="mcp-gate-gridlock",
                obstacle_type=ObstacleType.GATE_GRIDLOCK,
                severity=1.0,
                start_min=0.0,
                params={"h3_cells": [order_h3], "extra_handover_min": params.gate_gridlock_min},
            )
        )

    if params.is_raining and params.fleet_shortage:
        regime = OperationalRegime.CRISIS_OVERLOAD
    elif params.is_raining:
        regime = OperationalRegime.RAIN_SURGE
    elif params.queue_backlog >= 12:
        regime = OperationalRegime.PEAK_SURGE
    else:
        regime = OperationalRegime.NORMAL

    snapshot = WorldSnapshot(
        session_id="mcp-readonly-dry-run",
        runtime_mode=RuntimeMode.SIMULATION,
        sim_min=60.0,
        clock="08:00:00",
        regime=regime,
        is_raining=params.is_raining,
        rain_speed_cap_kmh=OPERATING_SPEED_RAIN_KMH if params.is_raining else None,
        fleet_drop_active=params.fleet_shortage,
        stores=[store_state],
        riders=riders,
        active_obstacles=obstacles,
    )

    estimator = _get_eta_estimator()
    eta = estimator.estimate_eta(
        order=order,
        store=store_state,
        snapshot=snapshot,
        road_distance_km_override=params.distance_km,
    )

    return {
        "read_only": True,
        "provenance": "read_only_compute",
        "store_id": store_geo.store_id,
        "store_code": store_geo.code,
        "store_name": store_geo.name,
        "zone": store_geo.zone,
        "regime": regime.value,
        "distance_km": params.distance_km,
        "is_raining": params.is_raining,
        "queue_backlog": params.queue_backlog,
        "eta_point_min": eta.total_min,
        "eta_low_min": eta.low_min,
        "eta_high_min": eta.high_min,
        "conformal_band_width_min": round(eta.high_min - eta.low_min, 2),
        "promised_sla_min": params.promised_sla_min,
        "sla_headroom_min": round(params.promised_sla_min - eta.total_min, 2),
        "flex_nudge_available": eta.flex_nudge_available,
        "onnx_residual_loaded": estimator.is_onnx_loaded,
        "stages": {
            "pick_queue_min": eta.pick_queue_min,
            "pick_pack_min": eta.pick_pack_min,
            "rider_sync_min": eta.rider_sync_min,
            "transit_min": eta.transit_min,
            "handover_min": eta.handover_min,
            "residual_adjust_min": eta.residual_adjust_min,
        },
    }


# ---------------------------------------------------------------------------
# Tool 2: compute_unit_economics
# ---------------------------------------------------------------------------


def _try_reuse_cfo_calculator(params: ComputeUnitEconomicsInput) -> Optional[Dict[str, Any]]:
    """Delegate to ``engine.evaluation.unit_economics.compute_cfo_pnl`` when available."""
    cfo_fn = getattr(_ue_mod, "compute_cfo_pnl", None)
    cfo_assumptions_cls = getattr(_ue_mod, "CfoAssumptions", None)
    if callable(cfo_fn) and cfo_assumptions_cls is not None:
        try:
            assumptions = cfo_assumptions_cls(
                realized_capture_pct=params.realized_capture_pct,
                aov_inr=params.aov_inr,
                sla_penalty_inr=params.sla_penalty_inr,
                rider_hourly_cost_inr=params.rider_hourly_cost_inr,
                fuel_cost_per_km_inr=params.fuel_cost_per_km_inr,
                co2_kg_per_km=params.co2_kg_per_km,
                orders_per_store_per_day=max(1, int(round(params.orders_per_store_per_day))),
                stores_count=params.stores_count,
            )
            res = cfo_fn(
                assumptions=assumptions,
                baseline_cost_per_order_inr=params.baseline_cost_per_order_inr,
                rapid_flow_cost_per_order_inr=params.rapid_flow_cost_per_order_inr,
                baseline_km_per_order=params.baseline_km_per_order,
                rapid_flow_km_per_order=params.rapid_flow_km_per_order,
                baseline_sla_pct=max(0.0, 100.0 - params.baseline_sla_miss_pct),
                rapid_flow_sla_pct=max(0.0, 100.0 - params.rapid_flow_sla_miss_pct),
                baseline_cancel_rate_pct=params.baseline_cancel_pct,
                rapid_flow_cancel_rate_pct=params.rapid_flow_cancel_pct,
                provenance=params.provenance,
            )
            data = res.model_dump(mode="json") if hasattr(res, "model_dump") else dict(res)
            data["read_only"] = True
            data["calculator_source"] = "engine.evaluation.unit_economics.compute_cfo_pnl"
            return data
        except TypeError:
            return None
    return None


def compute_unit_economics(
    orders_per_store_per_day: float = 650.0,
    stores_count: int = 5,
    realized_capture_pct: float = 100.0,
    aov_inr: float = 380.0,
    sla_penalty_inr: float = 25.0,
    rider_hourly_cost_inr: float = _ue_mod.RIDER_SHIFT_BASE_INR_PER_HR,
    fuel_cost_per_km_inr: float = _ue_mod.FUEL_RUNNING_INR_PER_KM,
    co2_kg_per_km: float = 0.068,
    baseline_cost_per_order_inr: float = 54.94,
    rapid_flow_cost_per_order_inr: float = 53.39,
    baseline_km_per_order: float = 1.65,
    rapid_flow_km_per_order: float = 1.42,
    baseline_sla_miss_pct: float = 45.4,
    rapid_flow_sla_miss_pct: float = 21.5,
    baseline_cancel_pct: float = 1.8,
    rapid_flow_cancel_pct: float = 0.4,
    provenance: ProvenanceKind = "synthetic_benchmark",
) -> Dict[str, Any]:
    """Compute read-only CFO P&L delta comparing Baseline vs. Rapid Flow (INR).

    Reuses ``engine.evaluation.unit_economics`` cost constants and the Section 4.4
    formula (``compute_unit_economics``). Automatically delegates to the expanded
    CFO calculator in ``engine.evaluation.unit_economics`` when installed.
    """
    params = ComputeUnitEconomicsInput(
        orders_per_store_per_day=orders_per_store_per_day,
        stores_count=stores_count,
        realized_capture_pct=realized_capture_pct,
        aov_inr=aov_inr,
        sla_penalty_inr=sla_penalty_inr,
        rider_hourly_cost_inr=rider_hourly_cost_inr,
        fuel_cost_per_km_inr=fuel_cost_per_km_inr,
        co2_kg_per_km=co2_kg_per_km,
        baseline_cost_per_order_inr=baseline_cost_per_order_inr,
        rapid_flow_cost_per_order_inr=rapid_flow_cost_per_order_inr,
        baseline_km_per_order=baseline_km_per_order,
        rapid_flow_km_per_order=rapid_flow_km_per_order,
        baseline_sla_miss_pct=baseline_sla_miss_pct,
        rapid_flow_sla_miss_pct=rapid_flow_sla_miss_pct,
        baseline_cancel_pct=baseline_cancel_pct,
        rapid_flow_cancel_pct=rapid_flow_cancel_pct,
        provenance=provenance,
    )

    # Reuse expanded CFO calculator if @backend-pitch-apis has exposed it with matching signature
    reused = _try_reuse_cfo_calculator(params)
    if reused is not None:
        return reused

    capture = params.realized_capture_pct / 100.0
    monthly_orders_per_store = params.orders_per_store_per_day * 30.0
    monthly_network_orders = monthly_orders_per_store * params.stores_count

    # Adjust baseline/Rapid Flow per-order cost delta for user-edited rider & fuel rates
    fuel_delta_per_order = (
        params.baseline_km_per_order - params.rapid_flow_km_per_order
    ) * (params.fuel_cost_per_km_inr - _ue_mod.FUEL_RUNNING_INR_PER_KM)
    rider_rate_ratio = (
        params.rider_hourly_cost_inr / _ue_mod.RIDER_SHIFT_BASE_INR_PER_HR
        if _ue_mod.RIDER_SHIFT_BASE_INR_PER_HR > 0
        else 1.0
    )
    base_op_delta_per_order = (
        params.baseline_cost_per_order_inr - params.rapid_flow_cost_per_order_inr
    )
    op_cost_savings_per_order_inr = (
        base_op_delta_per_order * (0.65 + 0.35 * rider_rate_ratio) + fuel_delta_per_order
    )
    sla_penalty_savings_per_order_inr = (
        max(0.0, params.baseline_sla_miss_pct - params.rapid_flow_sla_miss_pct) / 100.0
    ) * params.sla_penalty_inr
    gross_margin_fraction = 0.22
    cancel_recovery_per_order_inr = (
        max(0.0, params.baseline_cancel_pct - params.rapid_flow_cancel_pct) / 100.0
    ) * (params.aov_inr * gross_margin_fraction)

    gross_lift_per_order_inr = (
        op_cost_savings_per_order_inr
        + sla_penalty_savings_per_order_inr
        + cancel_recovery_per_order_inr
    )
    realized_lift_per_order_inr = gross_lift_per_order_inr * capture

    dead_km_saved_per_order = max(
        0.0, params.baseline_km_per_order - params.rapid_flow_km_per_order
    )
    monthly_dead_km_saved_per_store = dead_km_saved_per_order * monthly_orders_per_store * capture
    monthly_dead_km_saved_network = monthly_dead_km_saved_per_store * params.stores_count
    monthly_co2_saved_kg_network = monthly_dead_km_saved_network * params.co2_kg_per_km

    monthly_lift_per_store_inr = realized_lift_per_order_inr * monthly_orders_per_store
    monthly_lift_network_inr = realized_lift_per_order_inr * monthly_network_orders
    annual_lift_network_inr = monthly_lift_network_inr * 12.0

    # Cross-check Section 4.4 raw unit cost formula via repo's compute_unit_economics()
    sample_completed = max(1, int(round(params.orders_per_store_per_day)))
    section_44_baseline = _ue_mod.compute_unit_economics(
        eff_rider_hrs=sample_completed / 4.2,
        total_km=sample_completed * params.baseline_km_per_order,
        batch_extra_stops=0,
        completed_orders=sample_completed,
        accepted_nudges=0,
        cancelled_orders=int(round(sample_completed * (params.baseline_cancel_pct / 100.0))),
    )
    section_44_rapid = _ue_mod.compute_unit_economics(
        eff_rider_hrs=sample_completed / 5.1,
        total_km=sample_completed * params.rapid_flow_km_per_order,
        batch_extra_stops=int(round(sample_completed * 0.32)),
        completed_orders=sample_completed,
        accepted_nudges=int(round(sample_completed * 0.08)),
        cancelled_orders=int(round(sample_completed * (params.rapid_flow_cancel_pct / 100.0))),
    )

    return {
        "read_only": True,
        "provenance": params.provenance,
        "calculator_source": "engine.evaluation.unit_economics.compute_unit_economics",
        "assumptions": params.model_dump(),
        "per_order_inr": {
            "op_cost_savings": round(op_cost_savings_per_order_inr, 2),
            "sla_penalty_savings": round(sla_penalty_savings_per_order_inr, 2),
            "cancel_recovery_margin": round(cancel_recovery_per_order_inr, 2),
            "gross_lift": round(gross_lift_per_order_inr, 2),
            "realized_lift": round(realized_lift_per_order_inr, 2),
        },
        "monthly_per_store_inr": round(monthly_lift_per_store_inr, 2),
        "monthly_network_inr": round(monthly_lift_network_inr, 2),
        "annual_network_inr": round(annual_lift_network_inr, 2),
        "dead_km_saved_monthly_per_store": round(monthly_dead_km_saved_per_store, 2),
        "dead_km_saved_monthly_network": round(monthly_dead_km_saved_network, 2),
        "co2_saved_kg_monthly_network": round(monthly_co2_saved_kg_network, 2),
        "section_4_4_reference": {
            "baseline_cost_per_order_inr": round(section_44_baseline.cost_per_order_inr, 2),
            "rapid_flow_cost_per_order_inr": round(section_44_rapid.cost_per_order_inr, 2),
            "delta_inr_per_order": round(
                section_44_baseline.cost_per_order_inr - section_44_rapid.cost_per_order_inr, 2
            ),
        },
    }


# ---------------------------------------------------------------------------
# Tool 3: audit_safety_compliance
# ---------------------------------------------------------------------------


def audit_safety_compliance(
    max_consec_work_min: float = 95.0,
    break_durations_min: Optional[List[float]] = None,
    max_batch_dry: int = 2,
    max_batch_rain: int = 2,
    max_basket_weight_kg: float = 6.5,
    max_allowed_weight_kg: float = BULKY_WEIGHT_THRESHOLD_KG,
    bulky_items_in_crisis: int = 0,
    max_speed_dry_kmh: float = OPERATING_SPEED_DRY_KMH,
    max_speed_rain_kmh: float = OPERATING_SPEED_RAIN_KMH,
    rider_delivery_counts: Optional[List[int]] = None,
    gini_fairness: Optional[float] = None,
    max_gini_threshold: float = 0.25,
    p99_dispatch_latency_ms: float = 120.0,
    eta_mae_min: Optional[float] = None,
) -> Dict[str, Any]:
    """Audit rider fatigue, batch sizes, weight/bulky limits, speed caps, and Gini fairness.

    Delegates core physical safety assertions to ``engine.evaluation.safety_audit.verify_safety_audit``
    and Gini computation to ``engine.evaluation.kpi.compute_gini``.
    """
    params = AuditSafetyComplianceInput(
        max_consec_work_min=max_consec_work_min,
        break_durations_min=(
            break_durations_min if break_durations_min is not None else [MANDATORY_BREAK_MIN]
        ),
        max_batch_dry=max_batch_dry,
        max_batch_rain=max_batch_rain,
        max_basket_weight_kg=max_basket_weight_kg,
        max_allowed_weight_kg=max_allowed_weight_kg,
        bulky_items_in_crisis=bulky_items_in_crisis,
        max_speed_dry_kmh=max_speed_dry_kmh,
        max_speed_rain_kmh=max_speed_rain_kmh,
        rider_delivery_counts=rider_delivery_counts,
        gini_fairness=gini_fairness,
        max_gini_threshold=max_gini_threshold,
        p99_dispatch_latency_ms=p99_dispatch_latency_ms,
        eta_mae_min=eta_mae_min,
    )

    enforce_eta = params.eta_mae_min is not None
    core_audit = verify_safety_audit(
        {
            "max_speed_dry_kmh": params.max_speed_dry_kmh,
            "max_speed_rain_kmh": params.max_speed_rain_kmh,
            "max_consec_work_min": params.max_consec_work_min,
            "break_durations_min": params.break_durations_min,
            "max_batch_dry": params.max_batch_dry,
            "max_batch_rain": params.max_batch_rain,
            "p99_dispatch_latency_ms": params.p99_dispatch_latency_ms,
            "eta_mae_min": params.eta_mae_min if enforce_eta else 0.0,
        },
        enforce_eta_mae=enforce_eta,
        raise_on_failure=False,
    )

    checks: Dict[str, bool] = dict(core_audit.checks)
    violations: List[str] = list(core_audit.violations)

    # Weight & bulky crisis checks
    weight_ok = params.max_basket_weight_kg <= params.max_allowed_weight_kg + 1e-6
    bulky_ok = params.bulky_items_in_crisis == 0
    checks["weight_limit"] = weight_ok
    checks["bulky_crisis_limit"] = bulky_ok
    if not weight_ok:
        violations.append(
            f"max_basket_weight_kg={params.max_basket_weight_kg:.2f} exceeds {params.max_allowed_weight_kg:.2f} kg"
        )
    if not bulky_ok:
        violations.append(
            f"bulky_items_in_crisis={params.bulky_items_in_crisis} exceeds 0 (crisis bulky throttle violated)"
        )

    # Gini fairness check
    if params.rider_delivery_counts is not None:
        resolved_gini = round(compute_gini(params.rider_delivery_counts), 4)
        gini_source = "computed_from_rider_delivery_counts"
    elif params.gini_fairness is not None:
        resolved_gini = round(params.gini_fairness, 4)
        gini_source = "caller_provided"
    else:
        resolved_gini = 0.0
        gini_source = "default_not_provided"

    gini_ok = resolved_gini <= params.max_gini_threshold + 1e-6
    checks["gini_fairness"] = gini_ok
    if not gini_ok:
        violations.append(
            f"gini_fairness={resolved_gini:.4f} exceeds threshold {params.max_gini_threshold:.2f}"
        )

    return {
        "read_only": True,
        "provenance": "read_only_compute",
        "passed": all(checks.values()),
        "checks": checks,
        "violations": violations,
        "gini_fairness": resolved_gini,
        "gini_source": gini_source,
        "invariants": {
            "max_speed_dry_kmh": MAX_SPEED_DRY_KMH,
            "max_speed_rain_kmh": MAX_SPEED_RAIN_KMH,
            "max_consec_work_min": MAX_CONTINUOUS_WORK_MIN,
            "mandatory_break_min": MANDATORY_BREAK_MIN,
            "max_batch_dry": MAX_BATCH_DRY,
            "max_batch_rain": MAX_BATCH_RAIN,
            "max_allowed_weight_kg": params.max_allowed_weight_kg,
            "max_gini_threshold": params.max_gini_threshold,
            "max_p99_dispatch_latency_ms": MAX_P99_DISPATCH_LATENCY_MS,
            "max_eta_mae_min": MAX_ETA_MAE_MIN if enforce_eta else None,
        },
    }


# ---------------------------------------------------------------------------
# Tool 4: route_order_dry_run
# ---------------------------------------------------------------------------


def route_order_dry_run(
    lat: float = 12.9352,
    lon: float = 77.6245,
    sku_ids: Optional[List[str]] = None,
    basket_weight_kg: float = 1.8,
    accepts_substitution: bool = True,
    is_raining: bool = False,
    regime: str = OperationalRegime.NORMAL.value,
    store_queues: Optional[Dict[str, int]] = None,
    store_utilizations: Optional[Dict[str, float]] = None,
    outage_store_ids: Optional[List[int]] = None,
    stockout_store_ids: Optional[List[int]] = None,
) -> Dict[str, Any]:
    """Perform a pure read-only dark-store scoring & routing dry-run.

    Constructs ephemeral ``DarkStoreState`` snapshots for all five canonical
    SE Bengaluru dark stores and evaluates ``HysteresisStoreRouter.select_store``.
    Zero state, inventory, or session mutation occurs.
    """
    params = RouteOrderDryRunInput(
        lat=lat,
        lon=lon,
        sku_ids=sku_ids if sku_ids is not None else ["sku-milk", "sku-bread"],
        basket_weight_kg=basket_weight_kg,
        accepts_substitution=accepts_substitution,
        is_raining=is_raining,
        regime=regime,
        store_queues=store_queues or {},
        store_utilizations=store_utilizations or {},
        outage_store_ids=outage_store_ids or [],
        stockout_store_ids=stockout_store_ids or [],
    )

    order_x, order_z = latlon_to_local_km(params.lat, params.lon)
    order_h3 = local_km_to_h3(order_x, order_z)
    resolved_regime = OperationalRegime(params.regime)
    road_speed = OPERATING_SPEED_RAIN_KMH if params.is_raining else OPERATING_SPEED_DRY_KMH

    outage_set = set(params.outage_store_ids)
    stockout_set = set(params.stockout_store_ids)
    primary_sku = params.sku_ids[0] if params.sku_ids else "sku-milk"

    stores: List[DarkStoreState] = []
    obstacles: List[ActiveObstacle] = []
    for geo in BENGALURU_DARK_STORES:
        sid_str = str(geo.store_id)
        queue_count = max(0, int(params.store_queues.get(sid_str, 2)))
        util = float(params.store_utilizations.get(sid_str, min(1.0, queue_count / max(1, geo.pickers_normal))))
        util = max(0.0, min(1.0, util))
        is_outage = geo.store_id in outage_set
        is_stockout = geo.store_id in stockout_set
        stores.append(
            DarkStoreState(
                store_id=geo.store_id,
                code=geo.code,
                name=geo.name,
                zone=geo.zone,
                x_km=geo.x_km,
                z_km=geo.z_km,
                lat=geo.lat,
                lon=geo.lon,
                h3_cell=geo.h3_cell,
                active_pickers=0 if is_outage else geo.pickers_normal,
                pickers_normal=geo.pickers_normal,
                pickers_peak=geo.pickers_peak,
                queue_count=queue_count,
                picking_count=0 if is_outage else min(geo.pickers_normal, max(1, queue_count // 2)),
                picker_utilization=util,
                stockout_active=is_stockout,
                shutdown_active=is_outage,
                low_stock_skus=[primary_sku] if is_stockout else [],
            )
        )
        if is_outage:
            obstacles.append(
                ActiveObstacle(
                    obstacle_id=f"dryrun-outage-{geo.store_id}",
                    obstacle_type=ObstacleType.STORE_PICKER_OUTAGE,
                    severity=1.0,
                    start_min=0.0,
                    params={"store_id": geo.store_id, "full_shutdown": True},
                )
            )
        if is_stockout:
            obstacles.append(
                ActiveObstacle(
                    obstacle_id=f"dryrun-stockout-{geo.store_id}",
                    obstacle_type=ObstacleType.SKU_STOCKOUT,
                    severity=1.0,
                    start_min=0.0,
                    params={"store_id": geo.store_id, "sku_ids": [primary_sku]},
                )
            )

    nearest_geo = min(
        BENGALURU_DARK_STORES,
        key=lambda s: road_distance_km(s.x_km, s.z_km, order_x, order_z, ROAD_DETOUR_FACTOR),
    )

    order = OrderEvent(
        order_id=900002,
        placed_min=60.0,
        x_km=order_x,
        z_km=order_z,
        lat=params.lat,
        lon=params.lon,
        h3_cell=order_h3,
        nearest_store_id=nearest_geo.store_id,
        item_count=max(1, len(params.sku_ids)),
        basket_weight_kg=params.basket_weight_kg,
        sku_ids=params.sku_ids,
        is_stockout_sku=nearest_geo.store_id in stockout_set,
        accepts_substitution=params.accepts_substitution,
    )

    router = _get_store_router()
    decision = router.select_store(
        order=order,
        stores=stores,
        sku_stocks=None,
        active_obstacles=obstacles,
        regime=resolved_regime,
        road_speed_kmh=road_speed,
        sim_min=60.0,
    )

    candidates: List[Dict[str, Any]] = []
    for st in stores:
        score_min, dist_km = router._store_score(order, st, road_speed, scarcity_penalty=0.0)
        drive_min = (dist_km / max(1.0, road_speed)) * 60.0
        queue_min = ((st.queue_count + st.picking_count) * 1.45) / max(1, st.active_pickers)
        candidates.append(
            {
                "store_id": st.store_id,
                "store_code": st.code,
                "store_name": st.name,
                "zone": st.zone,
                "road_dist_km": round(dist_km, 3),
                "drive_min": round(drive_min, 2),
                "queue_min": round(queue_min, 2),
                "total_score_min": round(score_min, 2),
                "eligible": not st.shutdown_active and st.active_pickers > 0,
                "stockout_active": st.stockout_active,
                "selected": st.store_id == decision.store_id,
                "is_nearest_home": st.store_id == nearest_geo.store_id,
            }
        )
    candidates.sort(key=lambda c: (not c["eligible"], c["total_score_min"]))

    selected_geo = get_dark_store_by_id(decision.store_id) if decision.store_id >= 0 else None

    return {
        "read_only": True,
        "provenance": "read_only_compute",
        "selected_store_id": decision.store_id,
        "selected_store_code": selected_geo.code if selected_geo else None,
        "selected_store_name": selected_geo.name if selected_geo else None,
        "nearest_home_store_id": nearest_geo.store_id,
        "was_failover": decision.was_failover,
        "stockout_detected": decision.stockout_detected,
        "substitutions_applied": decision.substitutions_applied,
        "bulky_throttled": decision.bulky_throttled,
        "scarcity_penalty": decision.scarcity_penalty,
        "reason": decision.reason,
        "hysteresis_min": CONGESTION_HYSTERESIS_MIN,
        "road_speed_kmh": road_speed,
        "regime": resolved_regime.value,
        "candidates": candidates,
    }


# ---------------------------------------------------------------------------
# Tool Metadata Registry (for MCPServer registration & offline schema tests)
# ---------------------------------------------------------------------------


TOOL_REGISTRY: Dict[str, Callable[..., Dict[str, Any]]] = {
    "quote_checkout_eta": quote_checkout_eta,
    "compute_unit_economics": compute_unit_economics,
    "audit_safety_compliance": audit_safety_compliance,
    "route_order_dry_run": route_order_dry_run,
}

TOOL_DEFINITIONS: Tuple[Dict[str, Any], ...] = (
    {
        "name": "quote_checkout_eta",
        "title": "Quote Checkout ETA",
        "description": (
            "Read-only checkout ETA and split-conformal confidence band estimator "
            "for a Bengaluru dark store, distance, rain state, and picker backlog."
        ),
        "input_model": QuoteCheckoutETAInput,
        "fn": quote_checkout_eta,
        "annotations": {
            "read_only_hint": True,
            "destructive_hint": False,
            "idempotent_hint": True,
            "open_world_hint": False,
        },
    },
    {
        "name": "compute_unit_economics",
        "title": "Compute Unit Economics",
        "description": (
            "Read-only CFO P&L delta calculator (INR per-order, monthly/annual per-store "
            "and network lift, dead-km and CO2 saved) comparing Baseline vs. Rapid Flow."
        ),
        "input_model": ComputeUnitEconomicsInput,
        "fn": compute_unit_economics,
        "annotations": {
            "read_only_hint": True,
            "destructive_hint": False,
            "idempotent_hint": True,
            "open_world_hint": False,
        },
    },
    {
        "name": "audit_safety_compliance",
        "title": "Audit Safety Compliance",
        "description": (
            "Read-only safety invariant audit checking rider consecutive work minutes, "
            "mandatory breaks, batch caps, weight/bulky limits, speed caps, and Gini fairness."
        ),
        "input_model": AuditSafetyComplianceInput,
        "fn": audit_safety_compliance,
        "annotations": {
            "read_only_hint": True,
            "destructive_hint": False,
            "idempotent_hint": True,
            "open_world_hint": False,
        },
    },
    {
        "name": "route_order_dry_run",
        "title": "Route Order Dry Run",
        "description": (
            "Read-only candidate dark-store scoring and hysteresis routing dry-run "
            "over SE Bengaluru dark stores with zero state mutation."
        ),
        "input_model": RouteOrderDryRunInput,
        "fn": route_order_dry_run,
        "annotations": {
            "read_only_hint": True,
            "destructive_hint": False,
            "idempotent_hint": True,
            "open_world_hint": False,
        },
    },
)
