"""Pydantic v2 request, response, and WebSocket contracts for the PULSE API Gateway."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from engine.evaluation.replay_auditor import ReplaySlaComparison
from engine.evaluation.unit_economics import CfoAssumptions, CfoPnlReport, ProvenanceBadge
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


class WsRiderLeg(BaseModel):
    """Current simulation leg, including the actual stop order for batched trips."""

    origin: tuple[float, float]
    destination: tuple[float, float]
    progress: float = Field(ge=0, le=1)
    remaining_drop_ids: List[int]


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
    leg: Optional[WsRiderLeg] = None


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
    substitute_price_inr: Optional[float] = None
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
    mode: Optional[Literal["decision-2", "deep-explain"]] = None
    deep_explain: Optional[bool] = None
    incident_photo_base64: Optional[str] = Field(default=None, max_length=7_000_000)
    incident_photo_mime_type: str = "image/jpeg"


class CopilotQueryResponse(BaseModel):
    """Advisory-only root-cause explanation returned by the Operations Copilot."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    question: str
    mode: Literal["gemini", "offline_fallback", "decision-2", "deep-explain"]
    model: str
    summary: str
    root_causes: List[str] = Field(default_factory=list)
    recommended_actions: List[str] = Field(default_factory=list)
    cited_metrics: Dict[str, Any] = Field(default_factory=dict)
    advisory_only: bool = True
    raw_insight: Optional[Dict[str, Any]] = None
    engine_mode: Optional[Literal["gemini-decision-2", "offline-rubric-fallback"]] = None
    decision_rubric: Optional[Dict[str, Any]] = None
    playbook_summary: Optional[str] = None
    latency_ms: Optional[float] = None
    multimodal_incident: Optional[Dict[str, Any]] = None


class IncidentEvaluateRequest(BaseModel):
    """Request body for POST /api/v1/ops/copilot/evaluate-incident."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    incident_photo_base64: str = Field(min_length=1, max_length=7_000_000)
    incident_photo_mime_type: str = "image/jpeg"
    note: str = Field(default="", max_length=500)
    rider_id: Optional[int] = None
    order_id: Optional[int] = None


class IncidentEvaluateResponse(BaseModel):
    """Advisory-only multimodal incident assessment returned by Decision 2 triage."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    engine_mode: Literal["gemini-decision-2", "offline-rubric-fallback"]
    model: str
    incident_category: str
    category_probabilities: Dict[str, float] = Field(default_factory=dict)
    waterlogging_verified: bool
    waterlogging_probability: float = Field(ge=0.0, le=1.0)
    damage_severity: float = Field(ge=0.0, le=3.0)
    damage_severity_label: str
    damage_severity_probabilities: Dict[str, float] = Field(default_factory=dict)
    auto_approve_refund: bool
    auto_approve_refund_probability: float = Field(ge=0.0, le=1.0)
    trigger_rescue_dispatch: bool
    trigger_rescue_dispatch_probability: float = Field(ge=0.0, le=1.0)
    requires_rescue: bool
    severity_score: float = Field(ge=0.0, le=1.0)
    payload_bytes: int = Field(ge=0)
    mime_type: str
    summary: str
    latency_ms: float = Field(ge=0.0)
    usage_output_tokens: Optional[int] = None
    fallback_reason: Optional[str] = None
    advisory_only: bool = True


# ---------------------------------------------------------------------------
# CFO Unit Economics & BYO-CSV/Parquet Counterfactual Replay Contracts
# ---------------------------------------------------------------------------
_CFO_ASSUMPTION_KEYS = frozenset(CfoAssumptions.model_fields.keys())


class UnitEconomicsRequest(BaseModel):
    """Request body for POST /api/v1/replay/unit-economics."""

    model_config = ConfigDict(extra="ignore")

    assumptions: Optional[CfoAssumptions] = None
    baseline_cost_per_order_inr: float = Field(default=0.0, ge=0.0)
    rapid_flow_cost_per_order_inr: float = Field(default=0.0, ge=0.0)
    baseline_km_per_order: float = Field(default=0.0, ge=0.0)
    rapid_flow_km_per_order: float = Field(default=0.0, ge=0.0)
    baseline_sla_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    rapid_flow_sla_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    baseline_cancel_rate_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    rapid_flow_cancel_rate_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    baseline_rider_hrs_per_order: Optional[float] = Field(default=None, ge=0.0)
    rapid_flow_rider_hrs_per_order: Optional[float] = Field(default=None, ge=0.0)
    provenance: ProvenanceBadge = "synthetic_benchmark"

    @model_validator(mode="before")
    @classmethod
    def _fold_flat_assumptions(cls, data: Any) -> Any:
        """Allow assumption keys either nested under 'assumptions' or flat at top level."""
        if not isinstance(data, dict):
            return data
        flat = {k: v for k, v in data.items() if k in _CFO_ASSUMPTION_KEYS}
        if not flat:
            return data
        copied = {k: v for k, v in data.items() if k not in _CFO_ASSUMPTION_KEYS}
        existing = copied.get("assumptions")
        merged: Dict[str, Any] = dict(existing) if isinstance(existing, dict) else {}
        for k, v in flat.items():
            merged.setdefault(k, v)
        copied["assumptions"] = merged
        return copied


class ReplayPresetResponse(BaseModel):
    """Metadata descriptor returned by GET /api/v1/replay/presets."""

    model_config = ConfigDict(from_attributes=True)

    preset_id: str
    title: str
    description: str
    filename: str
    row_count: int = 0
    rain_window_label: str = "None"
    duration_hours: float = 24.0


class ReplayJobResponse(BaseModel):
    """Status and counterfactual audit payload for a BYO-CSV/Parquet replay job."""

    model_config = ConfigDict(from_attributes=True)

    job_id: str
    tenant_id: str = "default"
    source_type: Literal["preset", "upload"] = "upload"
    source_name: str
    preset_id: Optional[str] = None
    provenance: ProvenanceBadge = "uploaded_replay"
    status: Literal["pending", "running", "completed", "failed"] = "pending"
    progress_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    created_at_utc: str
    completed_at_utc: Optional[str] = None
    orders_loaded: int = 0
    orders_count: int = 0
    duration_min: float = 0.0
    rain_windows: List[List[float]] = Field(default_factory=list)
    input_sha256: Optional[str] = None
    stream_sha256: Optional[str] = None
    artifact_uri: Optional[str] = None
    actuals_summary: Optional[Dict[str, Any]] = None
    baseline_kpis: Optional[Dict[str, Any]] = None
    rapid_flow_kpis: Optional[Dict[str, Any]] = None
    sla_comparison: Optional[ReplaySlaComparison] = None
    unit_economics: Optional[CfoPnlReport] = None
    elapsed_sec: float = 0.0
    error: Optional[str] = None
    errors: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    pilot_cta: Dict[str, str] = Field(
        default_factory=lambda: {"label": "Upgrade to Live Pilot", "target": "/ops"}
    )


class ReplayCompactReportResponse(BaseModel):
    """Compact (< 2 KiB) executive replay scorecard returned by GET /replay/{job_id}/report."""

    model_config = ConfigDict(from_attributes=True)

    job_id: str
    tenant_id: str = "default"
    status: Literal["pending", "running", "completed", "failed"] = "pending"
    provenance: ProvenanceBadge = "uploaded_replay"
    source_name: str
    preset_id: Optional[str] = None
    orders_count: int = 0
    duration_min: float = 0.0
    input_sha256: Optional[str] = None
    stream_sha256: Optional[str] = None
    artifact_uri: Optional[str] = None
    sla_comparison: Optional[Dict[str, Any]] = None
    pnl_summary: Optional[Dict[str, Any]] = None
    warnings: List[str] = Field(default_factory=list)
    pilot_cta: Dict[str, str] = Field(
        default_factory=lambda: {"label": "Upgrade to Live Pilot", "target": "/ops"}
    )


# ---------------------------------------------------------------------------
# Tenant Cost Config & Economics P&L Summary Contracts
# ---------------------------------------------------------------------------
class TenantCostConfigRequest(BaseModel):
    """Editable tenant-scoped unit cost and CFO P&L assumptions payload."""

    model_config = ConfigDict(extra="ignore")

    currency_code: str = Field(default="INR", min_length=3, max_length=8)
    realized_capture_pct: float = Field(default=65.0, ge=0.0, le=100.0)
    aov_inr: float = Field(default=380.0, gt=0.0)
    sla_penalty_inr: float = Field(default=15.0, ge=0.0)
    rider_hourly_cost_inr: float = Field(default=100.0, ge=0.0)
    fuel_cost_per_km_inr: float = Field(default=4.5, ge=0.0)
    batch_extra_stop_bonus_inr: float = Field(default=12.0, ge=0.0)
    picker_labor_per_order_inr: float = Field(default=9.5, ge=0.0)
    flex_nudge_credit_inr: float = Field(default=10.0, ge=0.0)
    cancelled_order_loss_inr: float = Field(default=45.0, ge=0.0)
    co2_kg_per_km: float = Field(default=0.082, ge=0.0)
    gross_margin_pct: float = Field(default=22.0, ge=0.0, le=100.0)
    orders_per_store_per_day: int = Field(default=1200, ge=1)
    stores_count: int = Field(default=5, ge=1)
    days_per_month: float = Field(default=30.0, gt=0.0)


class TenantCostConfigResponse(BaseModel):
    """Persisted or default tenant-scoped unit cost and CFO P&L configuration."""

    model_config = ConfigDict(from_attributes=True)

    tenant_id: str = "default"
    currency_code: str = "INR"
    realized_capture_pct: float = 65.0
    aov_inr: float = 380.0
    sla_penalty_inr: float = 15.0
    rider_hourly_cost_inr: float = 100.0
    fuel_cost_per_km_inr: float = 4.5
    batch_extra_stop_bonus_inr: float = 12.0
    picker_labor_per_order_inr: float = 9.5
    flex_nudge_credit_inr: float = 10.0
    cancelled_order_loss_inr: float = 45.0
    co2_kg_per_km: float = 0.082
    gross_margin_pct: float = 22.0
    orders_per_store_per_day: int = 1200
    stores_count: int = 5
    days_per_month: float = 30.0
    source: Literal["database", "in_memory", "default"] = "default"
    updated_at: Optional[str] = None


class EconomicsPnlSummaryResponse(BaseModel):
    """Response body for GET /api/v1/economics/pnl-summary with explicit provenance."""

    model_config = ConfigDict(from_attributes=True)

    tenant_id: str = "default"
    provenance: ProvenanceBadge = "synthetic_benchmark"
    source_kind: Literal["replay_job", "session", "synthetic_benchmark"] = "synthetic_benchmark"
    replay_job_id: Optional[str] = None
    session_id: Optional[str] = None
    currency_code: str = "INR"
    cost_config: TenantCostConfigResponse
    pnl_report: CfoPnlReport
    note: str = ""


# ---------------------------------------------------------------------------
# Stateless Dry-Run Engine Contracts (/api/v1/dry-run/*)
# ---------------------------------------------------------------------------
class RouteOrderDryRunRequest(BaseModel):
    """Request body for POST /api/v1/dry-run/route-order (strictly read-only)."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    order_id: int = Field(default=990001, ge=0)
    lat: Optional[float] = None
    lon: Optional[float] = None
    x_km: Optional[float] = None
    z_km: Optional[float] = None
    sku_ids: List[str] = Field(default_factory=lambda: ["sku-milk", "sku-bread"])
    item_count: Optional[int] = Field(default=None, ge=1)
    basket_value_inr: float = Field(default=380.0, ge=0.0)
    basket_weight_kg: float = Field(default=1.5, ge=0.0)
    is_gated_society: bool = False
    accepts_substitution: bool = True
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    sim_min: Optional[float] = Field(default=None, ge=0.0)
    is_raining: Optional[bool] = None
    sku_stocks: Optional[Dict[int, Dict[str, int]]] = None


class RouteOrderDryRunResponse(BaseModel):
    """Stateless dark-store routing decision returned by POST /api/v1/dry-run/route-order."""

    model_config = ConfigDict(from_attributes=True)

    stateless: bool = True
    source: Literal["session_snapshot", "canonical_default"] = "canonical_default"
    session_id: Optional[str] = None
    store_id: int
    store_code: str = ""
    store_name: str = ""
    was_failover: bool = False
    stockout_detected: bool = False
    substitutions_applied: Dict[str, str] = Field(default_factory=dict)
    bulky_throttled: bool = False
    scarcity_penalty: float = 0.0
    reason: str = "nearest_home_store"


class PlanRescueDryRunRequest(BaseModel):
    """Request body for POST /api/v1/dry-run/plan-rescue (strictly read-only)."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    incident_rider_id: Optional[int] = Field(default=None, ge=0)
    affected_order_ids: Optional[List[int]] = None
    has_picked_up: bool = True
    incident_lat: Optional[float] = None
    incident_lon: Optional[float] = None
    incident_x_km: Optional[float] = None
    incident_z_km: Optional[float] = None
    is_raining: Optional[bool] = None
    sim_min: Optional[float] = Field(default=None, ge=0.0)
    riders: Optional[List[Dict[str, Any]]] = None
    orders: Optional[List[Dict[str, Any]]] = None
    sku_stocks: Optional[Dict[int, Dict[str, int]]] = None


class PlanRescueDryRunResponse(BaseModel):
    """Stateless incident rescue plan returned by POST /api/v1/dry-run/plan-rescue."""

    model_config = ConfigDict(from_attributes=True)

    stateless: bool = True
    source: Literal["session_snapshot", "canonical_default"] = "canonical_default"
    session_id: Optional[str] = None
    incident_rider_id: int
    affected_order_ids: List[int] = Field(default_factory=list)
    rescue_commands: List[Dict[str, Any]] = Field(default_factory=list)


class ForecastH3RebalanceRequest(BaseModel):
    """Request body for POST /api/v1/dry-run/forecast-h3-rebalance (strictly read-only)."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    sim_min: Optional[float] = Field(default=None, ge=0.0)
    force: bool = True
    horizon_min: float = Field(default=2.0, gt=0.0)
    lookback_window_min: float = Field(default=10.0, gt=0.0)
    recent_orders: Optional[List[Dict[str, Any]]] = None
    riders: Optional[List[Dict[str, Any]]] = None
    stores: Optional[List[Dict[str, Any]]] = None


class ForecastH3RebalanceResponse(BaseModel):
    """Stateless H3 demand forecast and repositioning directives."""

    model_config = ConfigDict(from_attributes=True)

    stateless: bool = True
    source: Literal["session_snapshot", "canonical_default"] = "canonical_default"
    session_id: Optional[str] = None
    sim_min: float
    h3_demand_forecast: Dict[str, float] = Field(default_factory=dict)
    reposition_commands: List[Dict[str, Any]] = Field(default_factory=list)


class PrioritizePickQueueRequest(BaseModel):
    """Request body for POST /api/v1/dry-run/prioritize-pick-queue (strictly read-only)."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    store_id: int = Field(default=0, ge=0)
    sim_min: Optional[float] = Field(default=None, ge=0.0)
    orders: Optional[List[Dict[str, Any]]] = None


class PrioritizePickQueueResponse(BaseModel):
    """Stateless JIT pick queue ordering returned by POST /api/v1/dry-run/prioritize-pick-queue."""

    model_config = ConfigDict(from_attributes=True)

    stateless: bool = True
    source: Literal["session_snapshot", "canonical_default"] = "canonical_default"
    session_id: Optional[str] = None
    store_id: int
    sim_min: float
    prioritized_order_ids: List[int] = Field(default_factory=list)
    prioritized_orders: List[Dict[str, Any]] = Field(default_factory=list)


class AuditSafetyComplianceRequest(BaseModel):
    """Request body for POST /api/v1/dry-run/audit-safety-compliance (strictly read-only)."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    kpis: Optional[Dict[str, Any]] = None
    enforce_eta_mae: bool = True


class AuditSafetyComplianceResponse(BaseModel):
    """Safety guardrail compliance report returned by POST /api/v1/dry-run/audit-safety-compliance."""

    model_config = ConfigDict(from_attributes=True)

    stateless: bool = True
    source: Literal["session_snapshot", "explicit_kpis", "canonical_default"] = "explicit_kpis"
    session_id: Optional[str] = None
    passed: bool
    enforce_eta_mae: bool = True
    checks: Dict[str, bool] = Field(default_factory=dict)
    violations: List[str] = Field(default_factory=list)
    metrics: Dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Phase 4 Multi-City Onboarding, Pitch Storyboard, Shift Forecast & Picker Contracts
# ---------------------------------------------------------------------------
class CityStoreItem(BaseModel):
    """Dark-store node specification inside a tenant city configuration."""

    model_config = ConfigDict(from_attributes=True, extra="ignore")

    store_id: int = Field(ge=0)
    code: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=120)
    zone: str = ""
    lat: float = Field(ge=-90.0, le=90.0)
    lon: float = Field(ge=-180.0, le=180.0)
    x_km: float = 0.0
    z_km: float = 0.0
    h3_cell: str = ""
    pickers_normal: int = Field(default=6, ge=1)
    pickers_peak: int = Field(default=10, ge=1)


class CityConfigResponse(BaseModel):
    """Serialized built-in preset or tenant-custom city profile."""

    model_config = ConfigDict(from_attributes=True)

    city_id: str
    tenant_id: str = "default"
    display_name: str
    center_lat: float
    center_lon: float
    circuity_factor: float = Field(default=1.32, ge=1.0, le=3.0)
    timezone: str = "Asia/Kolkata"
    h3_resolution: int = Field(default=8, ge=4, le=12)
    is_preset: bool = False
    peak_windows: List[List[float]] = Field(default_factory=list)
    default_start_hour: float = 7.0
    stores: List[CityStoreItem] = Field(default_factory=list)
    source: Literal["preset", "database", "in_memory"] = "preset"
    created_at: Optional[str] = None


class CreateCityRequest(BaseModel):
    """Request body for POST /api/v1/tenants/cities."""

    model_config = ConfigDict(extra="ignore")

    city_id: str = Field(min_length=2, max_length=64)
    display_name: str = Field(min_length=2, max_length=120)
    center_lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    center_lon: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    circuity_factor: float = Field(default=1.32, ge=1.0, le=3.0)
    timezone: str = Field(default="Asia/Kolkata", min_length=1, max_length=64)
    h3_resolution: int = Field(default=8, ge=4, le=12)
    peak_windows: Optional[List[List[float]]] = None
    default_start_hour: float = Field(default=7.0, ge=0.0, lt=24.0)
    stores: List[CityStoreItem] = Field(min_length=1)


class PitchStoryboardAct(BaseModel):
    """Single narrative beat inside the 90-second Investor Pitch Storyboard."""

    model_config = ConfigDict(from_attributes=True)

    act_number: int = Field(ge=1, le=4)
    title: str
    duration_sec: int = Field(ge=1)
    narrative: str
    key_metric_label: str
    key_metric_value: str
    action_hint: str
    target_sim_min: Optional[float] = None
    preset_name: Optional[str] = None


class PitchStoryboardResponse(BaseModel):
    """Four-act 90-second Investor Pitch Storyboard grounded in telemetry or SC-01."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    provenance: Literal["live_session", "simulation_session", "synthetic_reference"] = (
        "synthetic_reference"
    )
    total_duration_sec: int = 90
    sim_time_min: float = 0.0
    regime: str = "NORMAL"
    acts: List[PitchStoryboardAct] = Field(default_factory=list)


class ShiftForecastAdvisoryItem(BaseModel):
    """Per-store Hawkes burst staffing advisory returned by shift-forecast."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    store_code: str
    store_name: str
    horizon_min: float = Field(default=30.0, gt=0.0)
    expected_orders_30m: float = Field(default=0.0, ge=0.0)
    peak_arrival_rate_per_min: float = Field(default=0.0, ge=0.0)
    current_pickers: int = Field(default=6, ge=0)
    required_pickers: int = Field(default=6, ge=0)
    recommended_flex_pickers: int = Field(default=0, ge=0)
    lead_time_min: float = Field(default=25.0, ge=0.0)
    urgency: str = "CALM"
    advisory: str
    ml_p50_orders_30m: Optional[float] = None
    ml_p90_orders_30m: Optional[float] = None
    surge_probability: Optional[float] = None
    ml_model_loaded: bool = False
    weather_rain_prob_30m: Optional[float] = None
    hawkes_mle_alpha: Optional[float] = None
    hawkes_mle_beta: Optional[float] = None
    top_features: List[Dict[str, Any]] = Field(default_factory=list)


class ShiftForecastResponse(BaseModel):
    """Response body for GET /api/v1/ops/{session_id}/shift-forecast."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    provenance: Literal["live_session", "simulation_session", "synthetic_reference"] = (
        "synthetic_reference"
    )
    sim_time_min: float = 0.0
    horizon_min: float = 30.0
    advisories: List[ShiftForecastAdvisoryItem] = Field(default_factory=list)
    ml_demand_metrics: Optional[Dict[str, Any]] = None


class PickerQueueItemResponse(BaseModel):
    """Single FEFO- and JIT-prioritized dark-store picker queue task."""

    model_config = ConfigDict(from_attributes=True)

    order_id: int = Field(ge=0)
    store_id: int = Field(default=0, ge=0)
    sku_id: str
    sku_name: str
    category: str = ""
    storage_class: str = "AMBIENT"
    shelf_life_hours_remaining: float = Field(default=720.0, ge=0.0)
    thermal_cap_min: Optional[float] = None
    fefo_boost: float = 0.0
    jit_slack_min: float = 0.0
    effective_slack_min: float = 0.0
    promised_sla_min: float = 10.0
    status: str = "QUEUED_PICK"
    swap_suggestion: Optional[str] = None
    swap_sku_id: Optional[str] = None


class ExpiryBundleResponse(BaseModel):
    """Near-expiry markdown bundle nudge surfaced to handheld pickers."""

    model_config = ConfigDict(from_attributes=True)

    bundle_id: str
    primary_sku_id: str
    primary_sku_name: str
    pair_with_sku_id: Optional[str] = None
    pair_with_name: str
    markdown_pct: float = Field(ge=0.0, le=90.0)
    shelf_life_hours_remaining: float = Field(ge=0.0)
    reason: str


class PickerQueueResponse(BaseModel):
    """Response body for GET /api/v1/ops/{session_id}/picker-queue."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    store_id: int = 0
    store_name: str = ""
    provenance: Literal["live_session", "simulation_session", "synthetic_reference"] = (
        "synthetic_reference"
    )
    sim_time_min: float = 0.0
    frozen_max_transit_min: float = 8.0
    items: List[PickerQueueItemResponse] = Field(default_factory=list)
    near_expiry_bundles: List[ExpiryBundleResponse] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Backend Engine X-Ray Trace Contracts (/api/v1/ops/{session_id}/engine-trace)
# ---------------------------------------------------------------------------
class EngineTraceStage(BaseModel):
    """Single stage telemetry node in the 7-stage Rapid Flow engine pipeline."""

    model_config = ConfigDict(from_attributes=True)

    id: Literal[
        "snapshot",
        "regime_clamp",
        "store_router",
        "jit_fefo",
        "milp_solver",
        "rescue_reposition",
        "dispatch_plan",
    ]
    label: str
    latency_ms: float = Field(default=0.0, ge=0.0)
    items_in: int = Field(default=0, ge=0)
    items_out: int = Field(default=0, ge=0)
    status: Literal["ok", "clamped", "alert"] = "ok"
    detail: str = ""


class EngineTraceBatch(BaseModel):
    """Rider dispatch batch or solo assignment surfaced in the Engine X-Ray."""

    model_config = ConfigDict(from_attributes=True)

    rider_id: int = Field(ge=0)
    rider_name: str = ""
    store_id: int = Field(ge=0)
    store_code: str = ""
    order_ids: List[int] = Field(default_factory=list)
    route_stop_order_ids: List[int] = Field(default_factory=list)
    batch_size: int = Field(default=1, ge=1)
    estimated_trip_min: float = Field(default=0.0, ge=0.0)
    dispatch_cost: float = 0.0
    bearing_spread_deg: float = Field(default=0.0, ge=0.0)
    distance_saved_km: float = Field(default=0.0, ge=0.0)
    is_enroute_lookahead: bool = False
    is_batched: bool = False


class EngineTraceSubstitution(BaseModel):
    """Applied O(1) SKU substitution pair for a routed order."""

    model_config = ConfigDict(from_attributes=True)

    missing_sku: str
    substitute_sku: str


class EngineTraceStoreCandidate(BaseModel):
    """Single dark-store scoring candidate evaluated for an order routing decision."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    store_code: str
    store_name: str
    distance_km: float = Field(default=0.0, ge=0.0)
    travel_min: float = Field(default=0.0, ge=0.0)
    queue_wait_min: float = Field(default=0.0, ge=0.0)
    hysteresis_bonus_min: float = Field(default=0.0, ge=0.0)
    scarcity_penalty_min: float = Field(default=0.0, ge=0.0)
    total_score: float = Field(default=0.0, ge=0.0)
    rejected: bool = False
    reject_reason: Optional[str] = None
    selected: bool = False


class EngineTraceRoutingDecision(BaseModel):
    """Per-order dark-store routing trace scoring all candidate dark stores."""

    model_config = ConfigDict(from_attributes=True)

    order_id: int = Field(ge=0)
    customer_label: Optional[str] = None
    home_store_id: int = Field(ge=0)
    selected_store_id: int
    selected_store_code: str = ""
    was_failover: bool = False
    stockout_detected: bool = False
    bulky_throttled: bool = False
    substitutions: List[EngineTraceSubstitution] = Field(default_factory=list)
    reason: str = "nearest_home_store"
    candidates: List[EngineTraceStoreCandidate] = Field(default_factory=list)


class EngineTraceSafetyGauge(BaseModel):
    """Hard physics or cold-chain safety guardrail gauge surfaced in Engine X-Ray."""

    model_config = ConfigDict(from_attributes=True)

    id: Literal["speed_cap", "batch_cap", "max_consec_work", "frozen_thermal_cap"]
    label: str
    current: float = Field(default=0.0, ge=0.0)
    ceiling: float = Field(gt=0.0)
    unit: str
    clamped_mode: Literal["DRY", "RAIN", "NORMAL", "ALERT"] = "NORMAL"
    compliant: bool = True
    note: str = ""


class EngineTraceIntensityPoint(BaseModel):
    """Single point on a store's Hawkes conditional intensity curve."""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    t_min: float
    lambda_: float = Field(alias="lambda", ge=0.0)
    ml_p50: Optional[float] = None
    ml_p90: Optional[float] = None


class EngineTraceHawkesStore(BaseModel):
    """Per-store Hawkes burst forecast paired with a 12-point intensity curve."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    store_code: str
    store_name: str
    expected_orders_30m: float = Field(default=0.0, ge=0.0)
    peak_rate_per_min: float = Field(default=0.0, ge=0.0)
    current_pickers: int = Field(default=0, ge=0)
    required_pickers: int = Field(default=0, ge=0)
    recommended_flex_pickers: int = Field(default=0, ge=0)
    urgency: str = "CALM"
    advisory: str = ""
    intensity_curve: List[EngineTraceIntensityPoint] = Field(default_factory=list)
    ml_p50_orders_30m: Optional[float] = None
    ml_p90_orders_30m: Optional[float] = None
    surge_probability: Optional[float] = None
    ml_model_loaded: bool = False
    weather_rain_prob_30m: Optional[float] = None
    hawkes_mle_alpha: Optional[float] = None
    hawkes_mle_beta: Optional[float] = None
    top_features: List[Dict[str, Any]] = Field(default_factory=list)


class EngineTraceH3Cell(BaseModel):
    """H3 Resolution-8 cell demand/disruption telemetry point for map overlays."""

    model_config = ConfigDict(from_attributes=True)

    h3_cell: str
    x_km: float = 0.0
    z_km: float = 0.0
    intensity: float = Field(default=0.0, ge=0.0, le=1.0)
    speed_mult: float = Field(default=1.0, ge=0.0)
    kind: Literal["demand", "waterlog", "gridlock"] = "demand"
    p50_30m: Optional[float] = None
    p90_30m: Optional[float] = None


class EngineTraceEvent(BaseModel):
    """Chronological read-only decision event emitted in the Engine X-Ray trace."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    sim_min: float = Field(ge=0.0)
    clock: str
    type: Literal[
        "BATCH_FORMED",
        "ORDER_DEFERRED",
        "FAILOVER_TRIGGERED",
        "SKU_SUBSTITUTED",
        "RESCUE_DISPATCHED",
        "RAIN_CAP_ENGAGED",
        "REPOSITION_CMD",
        "THERMAL_CLAMP",
    ]
    severity: Literal["info", "warning", "critical", "success"] = "info"
    title: str
    detail: str
    target_type: Optional[Literal["store", "rider", "order"]] = None
    target_id: Optional[int] = None


class EngineTraceResponse(BaseModel):
    """Full read-only Backend Engine X-Ray trace payload."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    tenant_id: str
    city_id: str
    sim_min: float = Field(ge=0.0)
    clock: str
    source: Literal["backend_engine"] = "backend_engine"
    regime: str
    is_raining: bool = False
    solver_backend: str = "HIGHS"
    solver_latency_ms: float = Field(default=0.0, ge=0.0)
    max_batch_cap: int = Field(default=3, ge=1)
    active_order_count: int = Field(default=0, ge=0)
    deferred_order_ids: List[int] = Field(default_factory=list)
    stages: List[EngineTraceStage] = Field(default_factory=list)
    batches: List[EngineTraceBatch] = Field(default_factory=list)
    candidate_batch_count: int = Field(default=0, ge=0)
    singleton_count: int = Field(default=0, ge=0)
    batched_order_count: int = Field(default=0, ge=0)
    routing_decisions: List[EngineTraceRoutingDecision] = Field(default_factory=list)
    safety_gauges: List[EngineTraceSafetyGauge] = Field(default_factory=list)
    hawkes_stores: List[EngineTraceHawkesStore] = Field(default_factory=list)
    h3_cells: List[EngineTraceH3Cell] = Field(default_factory=list)
    h3_forecast_cells: List[EngineTraceH3Cell] = Field(default_factory=list)
    ml_demand_metrics: Optional[Dict[str, Any]] = None
    events: List[EngineTraceEvent] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# LightGBM + ONNX Demand ML Training & Evaluation Contracts
# ---------------------------------------------------------------------------
class DemandBaselineMetrics(BaseModel):
    """Accuracy and uncertainty calibration metrics for a demand forecasting model."""

    model_config = ConfigDict(from_attributes=True, extra="ignore")

    model_name: str
    mae: float = Field(default=0.0, ge=0.0)
    wape_pct: float = Field(default=0.0, ge=0.0)
    tweedie_deviance: Optional[float] = None
    p90_coverage_pct: Optional[float] = None
    rmse: Optional[float] = None


class DemandFeatureDriver(BaseModel):
    """Feature importance driver explaining LightGBM demand predictions."""

    model_config = ConfigDict(from_attributes=True, extra="ignore")

    name: str
    label: str = ""
    importance_pct: float = Field(default=0.0, ge=0.0)


class DemandTrainResponse(BaseModel):
    """Response payload returned by POST /api/v1/replay/train-demand."""

    model_config = ConfigDict(from_attributes=True, extra="ignore")

    status: str = "trained"
    tenant_id: str = "default"
    source_name: str = ""
    preset_id: Optional[str] = None
    rows_used: int = Field(default=0, ge=0)
    buckets_built: int = Field(default=0, ge=0)
    train_ms: float = Field(default=0.0, ge=0.0)
    onnx_size_kb: float = Field(default=0.0, ge=0.0)
    model_name: str = "lightgbm-tweedie-p90-onnx"
    metrics: Dict[str, DemandBaselineMetrics] = Field(default_factory=dict)
    baselines: List[DemandBaselineMetrics] = Field(default_factory=list)
    top_features: List[DemandFeatureDriver] = Field(default_factory=list)
    hawkes_mle_summary: Dict[str, Any] = Field(default_factory=dict)
    notes: List[str] = Field(default_factory=list)
    cost_per_order_inr: str = "₹0.006–₹0.033/order (ML + server)"
