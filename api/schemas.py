"""Pydantic v2 request, response, and WebSocket contracts for the PULSE API Gateway."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from engine.shared.contracts import (
    ObstacleType,
    OperationalRegime,
    OrderStatus,
    RiderStatus,
    RuntimeMode,
)


# ---------------------------------------------------------------------------
# Playback & WebSocket Telemetry Contracts (Section 4.2)
# ---------------------------------------------------------------------------
class PlaybackState(BaseModel):
    """Live playback state for a session's background WebSocket ticker."""

    model_config = ConfigDict(from_attributes=True)

    playing: bool = False
    speed: float = Field(default=1.0, ge=0.25, le=50.0)
    ticks_executed: int = Field(default=0, ge=0)
    mode: RuntimeMode = RuntimeMode.DUAL_LOCKSTEP_AB


class WsHourlyBucket(BaseModel):
    """Hourly delivery, SLA, and backlog bucket emitted inside WsKpiSummary."""

    model_config = ConfigDict(from_attributes=True)

    hour: int
    label: str
    orders: int = 0
    avg_delivery_min: float = 0.0
    sla_pct: float = 100.0
    max_backlog: int = 0
    is_rain_hour: bool = False


class WsKpiSummary(BaseModel):
    """Rolling KPI summary block emitted per policy inside OpsWsSnapshot."""

    model_config = ConfigDict(from_attributes=True)

    sla_pct: float = 100.0
    avg_deliv_min: float = 0.0
    eta_mae_min: float = 0.0
    cost_inr: float = 0.0
    backlog: int = 0
    completed: int = 0
    cancelled: int = 0
    p90_deliv_min: float = 0.0
    safety_compliant: bool = True
    total_placed: int = 0
    max_backlog: int = 0
    strict_10min_pct: float = 100.0
    peak_avg_delivery_min: float = 0.0
    rain_avg_delivery_min: float = 0.0
    rain_sla_pct: float = 0.0
    km_per_order: float = 0.0
    orders_per_rider_hour: float = 0.0
    avg_batch_size: float = 1.0
    rain_avg_batch_size: float = 1.0
    substituted_count: int = 0
    failover_count: int = 0
    flex_nudged_count: int = 0
    gini_fairness: float = 0.0
    max_consec_work_min: float = 0.0
    mandatory_breaks_enforced: int = 0
    max_speed_dry_kmh: float = 0.0
    max_speed_rain_kmh: float = 0.0
    p50_decision_ms: float = 0.0
    p99_decision_ms: float = 0.0
    cost_breakdown: Dict[str, float] = Field(default_factory=dict)
    hourly: List[WsHourlyBucket] = Field(default_factory=list)


class WsStoreSummary(BaseModel):
    """Per-dark-store summary block inside OpsWsSnapshot."""

    model_config = ConfigDict(from_attributes=True)

    id: int = Field(ge=0)
    code: str = ""
    name: str
    zone: str = ""
    lat: float = 12.9279
    lon: float = 77.6271
    x_km: float = 0.0
    z_km: float = 0.0
    active_pickers: int = Field(default=6, ge=0)
    picker_util: float = Field(default=0.0, ge=0.0)
    pending: int = Field(default=0, ge=0)
    picking: int = Field(default=0, ge=0)
    packed_wait: int = Field(default=0, ge=0)
    stockout_active: bool = False
    shutdown_active: bool = False
    orders_served: int = Field(default=0, ge=0)
    orders_substituted: int = Field(default=0, ge=0)
    orders_diverted_out: int = Field(default=0, ge=0)
    orders_cancelled: int = Field(default=0, ge=0)
    ewma_residual_min: float = 0.0


class WsRiderSummary(BaseModel):
    """Per-rider kinematic & safety summary block inside OpsWsSnapshot."""

    model_config = ConfigDict(from_attributes=True)

    id: int = Field(ge=0)
    name: str = ""
    lat: float
    lon: float
    x_km: float = 0.0
    z_km: float = 0.0
    status: str
    batch_size: int = Field(default=0, ge=0)
    speed_kmh: float = Field(default=0.0, ge=0.0)
    consec_work_min: float = Field(default=0.0, ge=0.0)
    max_consec_work_min: float = Field(default=0.0, ge=0.0)
    on_break: bool = False
    breaks_taken: int = Field(default=0, ge=0)
    home_store_id: int = Field(default=0, ge=0)
    assigned_store_id: Optional[int] = None
    assigned_order_ids: List[int] = Field(default_factory=list)
    orders_delivered: int = Field(default=0, ge=0)
    total_km: float = Field(default=0.0, ge=0.0)
    empty_km: float = Field(default=0.0, ge=0.0)
    dropped_for_rain: bool = False


class WsOrderSummary(BaseModel):
    """Compact order telemetry record emitted inside OpsWsSnapshot for 3D & table views."""

    model_config = ConfigDict(from_attributes=True)

    id: int = Field(ge=0)
    order_id: int = Field(ge=0)
    placed_min: float = Field(ge=0.0)
    x_km: float = 0.0
    z_km: float = 0.0
    lat: float = 12.9279
    lon: float = 77.6271
    assigned_store_id: Optional[int] = None
    nearest_store_id: int = Field(default=0, ge=0)
    item_count: int = Field(default=1, ge=1)
    basket_value_inr: float = Field(default=350.0, ge=0.0)
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    predicted_eta_min: float = Field(default=8.0, ge=0.0)
    status: str
    pick_start_min: Optional[float] = None
    packed_min: Optional[float] = None
    assigned_min: Optional[float] = None
    pickup_min: Optional[float] = None
    delivered_min: Optional[float] = None
    rider_id: Optional[int] = None
    batch_size: int = Field(default=1, ge=1)
    was_substituted: bool = False
    was_failover_store: bool = False
    was_flex_nudged: bool = False
    nudge_credit_inr: float = Field(default=0.0, ge=0.0)
    is_customer_injected: bool = False
    customer_label: Optional[str] = None
    sku_ids: List[str] = Field(default_factory=list)


class WsAlertItem(BaseModel):
    """Structured operational alert item emitted inside OpsWsSnapshot."""

    model_config = ConfigDict(from_attributes=True)

    ts: str
    severity: Literal["LOW", "MEDIUM", "HIGH", "CRITICAL"] = "MEDIUM"
    code: str
    msg: str


class ObstacleResponse(BaseModel):
    """Normalized representation of a stackable chaos/disruption obstacle."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    obstacle_id: str
    obstacle_type: ObstacleType
    severity: float = Field(default=1.0, ge=0.0)
    start_min: float
    end_min: Optional[float] = None
    params: Dict[str, Any] = Field(default_factory=dict)
    active: bool = True
    created_by: str = "operator"


class OpsWsSnapshot(BaseModel):
    """Exact Section 4.2 WebSocket snapshot streamed on WS /ws/v1/ops/{session_id}."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    sim_time_min: float = Field(ge=0.0)
    clock: str
    regime: str
    solver_latency_ms: float = Field(default=0.0, ge=0.0)
    is_raining: bool = False
    fleet_drop_active: bool = False
    stockout_store_id: Optional[int] = None
    overrides: Dict[str, Any] = Field(default_factory=dict)
    kpis: Dict[str, WsKpiSummary] = Field(default_factory=dict)
    stores: List[WsStoreSummary] = Field(default_factory=list)
    riders: List[WsRiderSummary] = Field(default_factory=list)
    active_orders: List[WsOrderSummary] = Field(default_factory=list)
    recent_delivered: List[WsOrderSummary] = Field(default_factory=list)
    alerts: List[WsAlertItem] = Field(default_factory=list)
    active_obstacles: List[ObstacleResponse] = Field(default_factory=list)
    playback: PlaybackState


# ---------------------------------------------------------------------------
# Session & Operations Control Contracts
# ---------------------------------------------------------------------------
class CreateEngineSessionRequest(BaseModel):
    """Request body for POST /api/v1/engine/sessions."""

    model_config = ConfigDict(extra="ignore")

    mode: RuntimeMode = RuntimeMode.DUAL_LOCKSTEP_AB
    scenario_id: str = "SC-01"
    seed: Optional[int] = None
    fluctuation_config: Optional[Dict[str, Any]] = None
    initial_sim_min: float = Field(default=0.0, ge=0.0)
    session_id: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def _accept_runtime_mode_alias(cls, data: Any) -> Any:
        """Accept 'runtime_mode' as an alias for 'mode' if provided."""
        if isinstance(data, dict) and "runtime_mode" in data and "mode" not in data:
            copied = dict(data)
            copied["mode"] = copied.pop("runtime_mode")
            return copied
        return data


class SessionSummaryResponse(BaseModel):
    """Summary metadata and current state for an active gateway session."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    mode: RuntimeMode
    scenario_id: str
    seed: int
    sim_time_min: float = Field(ge=0.0)
    clock: str
    regime: OperationalRegime
    status: str = "active"
    store_count: int = Field(default=0, ge=0)
    rider_count: int = Field(default=0, ge=0)
    active_orders_count: int = Field(default=0, ge=0)
    active_obstacles_count: int = Field(default=0, ge=0)
    playback: PlaybackState
    kpis: Dict[str, WsKpiSummary] = Field(default_factory=dict)
    overrides: Dict[str, Any] = Field(default_factory=dict)


class DisruptionToggleRequest(BaseModel):
    """Request body for POST /api/v1/ops/{session_id}/disruption."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["RAIN", "STOCKOUT", "FLEET_DROP"]
    store_id: Optional[int] = Field(default=None, ge=0)
    active: bool = True
    params: Dict[str, Any] = Field(default_factory=dict)


class DisruptionToggleResponse(BaseModel):
    """Result of toggling a quick-disruption switch in an active session."""

    session_id: str
    type: Literal["RAIN", "STOCKOUT", "FLEET_DROP"]
    active: bool
    obstacle_ids: List[str] = Field(default_factory=list)
    regime: OperationalRegime = OperationalRegime.NORMAL


class OperatorOverrideRequest(BaseModel):
    """Request body for POST /api/v1/ops/{session_id}/override."""

    model_config = ConfigDict(extra="ignore")

    kill_switch_to_baseline: Optional[bool] = None
    max_batch_override: Optional[int] = Field(default=None, ge=1, le=5)
    nudge_credit_inr: Optional[float] = Field(default=None, ge=0.0)
    force_rebalance: Optional[bool] = None


class OperatorOverrideResponse(BaseModel):
    """Response confirming live operator overrides applied to Port 8001."""

    session_id: str
    overrides: Dict[str, Any] = Field(default_factory=dict)
    regime: OperationalRegime = OperationalRegime.NORMAL
    rebalance_commands_count: int = Field(default=0, ge=0)


# ---------------------------------------------------------------------------
# Checkout & Customer Order Tracking Contracts
# ---------------------------------------------------------------------------
class DecomposedStagesSchema(BaseModel):
    """Queue-aware decomposed ETA stage breakdown in minutes."""

    model_config = ConfigDict(from_attributes=True)

    pick_queue_min: float = Field(ge=0.0)
    pick_pack_min: float = Field(ge=0.0)
    rider_sync_min: float = Field(ge=0.0)
    transit_min: float = Field(ge=0.0)
    handover_min: float = Field(ge=0.0)
    residual_adjust_min: float = 0.0


class StockoutSwapItem(BaseModel):
    """Suggested or applied SKU substitution item during stock-out recovery."""

    model_config = ConfigDict(from_attributes=True)

    original_sku_id: str
    substitute_sku_id: str
    original_name: Optional[str] = None
    substitute_name: Optional[str] = None
    similarity: Optional[float] = None


class FlexSlotNudgeSchema(BaseModel):
    """Opt-in flexible slot nudge details offered under peak/rain surge."""

    model_config = ConfigDict(from_attributes=True)

    available: bool = False
    extra_min: int = Field(default=0, ge=0)
    credit_inr: float = Field(default=0.0, ge=0.0)
    label: str = ""


class CheckoutQuoteRequest(BaseModel):
    """Request body for POST /api/v1/checkout/quote."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    x_km: Optional[float] = None
    z_km: Optional[float] = None
    sku_ids: List[str] = Field(default_factory=list)
    item_count: Optional[int] = Field(default=None, ge=1)
    basket_value_inr: float = Field(default=350.0, ge=0.0)
    basket_weight_kg: Optional[float] = Field(default=None, ge=0.0)
    is_gated_society: bool = False
    accepts_substitution: bool = True
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    use_routing_provider: bool = False


class CheckoutQuoteResponse(BaseModel):
    """Response body for POST /api/v1/checkout/quote."""

    model_config = ConfigDict(from_attributes=True)

    session_id: Optional[str] = None
    store_id: int
    store_name: str = ""
    eta_point_min: float = Field(ge=0.0)
    eta_low_min: float = Field(ge=0.0)
    eta_high_min: float = Field(ge=0.0)
    decomposed_stages: DecomposedStagesSchema
    stockout_swaps: List[StockoutSwapItem] = Field(default_factory=list)
    flex_slot_nudge: Optional[FlexSlotNudgeSchema] = None
    bulky_throttled: bool = False
    was_failover: bool = False
    regime: OperationalRegime = OperationalRegime.NORMAL
    reason: str = "nearest_home_store"
    quote_latency_ms: float = Field(default=0.0, ge=0.0)


class PlaceOrderRequest(BaseModel):
    """Request body for POST /api/v1/orders."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    x_km: Optional[float] = None
    z_km: Optional[float] = None
    sku_ids: List[str] = Field(default_factory=list)
    item_count: Optional[int] = Field(default=None, ge=1)
    basket_value_inr: Optional[float] = Field(default=None, ge=0.0)
    basket_weight_kg: Optional[float] = Field(default=None, ge=0.0)
    is_gated_society: bool = False
    accepts_substitution: bool = True
    accepts_flex_nudge: bool = False
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    customer_label: Optional[str] = None
    order_id: Optional[int] = Field(default=None, ge=1)


class PlaceOrderResponse(BaseModel):
    """Response body for POST /api/v1/orders."""

    model_config = ConfigDict(from_attributes=True)

    order_id: int
    session_id: str
    store_id: int
    store_name: str = ""
    status: OrderStatus
    placed_min: float = Field(ge=0.0)
    eta_point_min: float = Field(ge=0.0)
    eta_low_min: float = Field(ge=0.0)
    eta_high_min: float = Field(ge=0.0)
    promised_sla_min: float = Field(gt=0.0)
    was_substituted: bool = False
    stockout_swaps: List[StockoutSwapItem] = Field(default_factory=list)
    was_failover: bool = False
    was_flex_nudged: bool = False
    nudge_credit_inr: float = Field(default=0.0, ge=0.0)
    sku_decrements: Dict[str, int] = Field(default_factory=dict)


class OrderTrackResponse(BaseModel):
    """Live order tracking response for GET /api/v1/orders/{order_id}/track."""

    model_config = ConfigDict(from_attributes=True)

    order_id: int
    session_id: str
    status: OrderStatus
    assigned_store_id: Optional[int] = None
    assigned_store_name: str = ""
    rider_id: Optional[int] = None
    rider_lat: Optional[float] = None
    rider_lon: Optional[float] = None
    rider_speed_kmh: Optional[float] = None
    customer_lat: Optional[float] = None
    customer_lon: Optional[float] = None
    batch_size: int = Field(default=1, ge=1)
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    predicted_eta_min: Optional[float] = None
    remaining_eta_min: Optional[float] = None
    stage_timestamps: Dict[str, Optional[float]] = Field(default_factory=dict)
    was_substituted: bool = False
    was_failover_store: bool = False
    was_flex_nudged: bool = False
    decomposed_stages: Optional[DecomposedStagesSchema] = None


# ---------------------------------------------------------------------------
# Chaos & Obstacle Studio Contracts (Section 10.2)
# ---------------------------------------------------------------------------
class ObstacleCreateRequest(BaseModel):
    """Request body for POST /api/v1/chaos/{session_id}/obstacles."""

    model_config = ConfigDict(extra="ignore")

    obstacle_id: Optional[str] = None
    obstacle_type: ObstacleType
    severity: float = Field(default=1.0, ge=0.0, le=5.0)
    start_min: Optional[float] = Field(default=None, ge=0.0)
    duration_min: Optional[float] = Field(default=None, gt=0.0)
    end_min: Optional[float] = Field(default=None, ge=0.0)
    params: Dict[str, Any] = Field(default_factory=dict)
    active: bool = True
    created_by: str = "operator"


class ObstaclePatchRequest(BaseModel):
    """Request body for PATCH /api/v1/chaos/{session_id}/obstacles/{obstacle_id}."""

    model_config = ConfigDict(extra="ignore")

    severity: Optional[float] = Field(default=None, ge=0.0, le=5.0)
    active: Optional[bool] = None
    start_min: Optional[float] = Field(default=None, ge=0.0)
    end_min: Optional[float] = Field(default=None, ge=0.0)
    duration_min: Optional[float] = Field(default=None, gt=0.0)
    params: Optional[Dict[str, Any]] = None


class ObstacleListResponse(BaseModel):
    """Response body for GET /api/v1/chaos/{session_id}/obstacles."""

    session_id: str
    sim_time_min: float = Field(ge=0.0)
    obstacles: List[ObstacleResponse] = Field(default_factory=list)
    active_count: int = Field(default=0, ge=0)
    yaml_export: Optional[str] = None


class ChaosPresetResponse(BaseModel):
    """Response body for POST /api/v1/chaos/{session_id}/presets/{preset_name}."""

    session_id: str
    preset_name: str
    description: str = ""
    applied_obstacles: List[ObstacleResponse] = Field(default_factory=list)
    regime: OperationalRegime = OperationalRegime.NORMAL


# ---------------------------------------------------------------------------
# Live Telemetry & WMS Inventory Webhook Contracts
# ---------------------------------------------------------------------------
class RiderTelemetryRequest(BaseModel):
    """Request body for POST /api/v1/live/riders/{rider_id}/telemetry."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    x_km: Optional[float] = None
    z_km: Optional[float] = None
    speed_kmh: float = Field(default=0.0, ge=0.0)
    status: Optional[RiderStatus] = None
    consec_work_min: Optional[float] = Field(default=None, ge=0.0)
    incident: bool = False
    has_picked_up: Optional[bool] = None
    assigned_order_ids: Optional[List[int]] = None
    actual_deliv_min: Optional[float] = Field(default=None, ge=0.0)
    predicted_eta_min: Optional[float] = Field(default=None, ge=0.0)
    store_id: Optional[int] = Field(default=None, ge=0)


class RiderTelemetryResponse(BaseModel):
    """Response body for POST /api/v1/live/riders/{rider_id}/telemetry."""

    status: str = "accepted"
    session_id: str
    rider_id: int
    regime: OperationalRegime
    rescue_commands: List[Dict[str, Any]] = Field(default_factory=list)


class StoreInventoryUpdateRequest(BaseModel):
    """Request body for POST /api/v1/live/stores/{store_id}/inventory."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    stock_map: Optional[Dict[str, int]] = None
    sku_id: Optional[str] = None
    qty: Optional[int] = Field(default=None, ge=0)
    delta: Optional[int] = None
    stockout_active: Optional[bool] = None


class StoreInventoryUpdateResponse(BaseModel):
    """Response body for POST /api/v1/live/stores/{store_id}/inventory."""

    status: str = "updated"
    session_id: str
    store_id: int
    updated_skus: Dict[str, int] = Field(default_factory=dict)
    stockout_active: bool = False
    regime: OperationalRegime = OperationalRegime.NORMAL


# ---------------------------------------------------------------------------
# Reproducible Benchmark & Audit Scorecard Contracts
# ---------------------------------------------------------------------------
class BenchmarkRunRequest(BaseModel):
    """Request body for POST /api/v1/benchmarks/run."""

    model_config = ConfigDict(extra="ignore")

    scenarios: List[str] = Field(default_factory=lambda: ["SC-01"])
    seed: Optional[int] = None
    mode: Literal["AB", "ABLATION", "WINDOW"] = "AB"
    window_min: Optional[float] = Field(default=None, gt=0.0)
    start_min: float = Field(default=0.0, ge=0.0)
    drain_min: float = Field(default=5.0, ge=0.0)
    verify_safety: bool = True
    preset_name: Optional[str] = None


class ScenarioBenchmarkResult(BaseModel):
    """Single-scenario KPI, safety audit, and manifest summary."""

    model_config = ConfigDict(from_attributes=True)

    scenario_id: str
    seed: int
    duration_min: float
    pulse_kpis: Dict[str, Any] = Field(default_factory=dict)
    baseline_kpis: Optional[Dict[str, Any]] = None
    pulse_safety: Dict[str, Any] = Field(default_factory=dict)
    baseline_safety: Optional[Dict[str, Any]] = None
    ablation_deltas: Optional[Dict[str, Any]] = None
    artifact_manifest: Dict[str, Any] = Field(default_factory=dict)


class BenchmarkScorecardResponse(BaseModel):
    """Response body for POST /api/v1/benchmarks/run & GET .../scorecard."""

    model_config = ConfigDict(from_attributes=True)

    job_id: str
    status: Literal["pending", "running", "completed", "failed"]
    mode: str
    created_at_utc: str
    completed_at_utc: Optional[str] = None
    scenarios: List[str] = Field(default_factory=list)
    results: List[ScenarioBenchmarkResult] = Field(default_factory=list)
    aggregate_summary: Dict[str, Any] = Field(default_factory=dict)
    sha256_digest: Optional[str] = None
    error: Optional[str] = None


# ---------------------------------------------------------------------------
# Read-Only Operations Copilot Contracts
# ---------------------------------------------------------------------------
class CopilotQueryRequest(BaseModel):
    """Request body for POST /api/v1/ops/copilot/query."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    question: str = Field(min_length=1, max_length=2000)
    include_baseline_comparison: bool = True


class CopilotQueryResponse(BaseModel):
    """Advisory-only root-cause explanation returned by the Operations Copilot."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    question: str
    mode: Literal["gemini", "offline_fallback"]
    model: str
    summary: str
    root_causes: List[str] = Field(default_factory=list)
    recommended_actions: List[str] = Field(default_factory=list)
    cited_metrics: Dict[str, Any] = Field(default_factory=dict)
    advisory_only: bool = True
    raw_insight: Optional[Dict[str, Any]] = None
