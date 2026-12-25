"""Pydantic v2 domain contracts shared across PULSE engine, world twin, and API."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class RuntimeMode(str, Enum):
    """Execution clock and telemetry source mode."""

    LIVE = "LIVE"
    HYBRID = "HYBRID"
    SIMULATION = "SIMULATION"
    DUAL_LOCKSTEP_AB = "DUAL_LOCKSTEP_AB"


class OperationalRegime(str, Enum):
    """Macro operational regime tracked by the 15s state machine."""

    NORMAL = "NORMAL"
    PEAK_SURGE = "PEAK_SURGE"
    RAIN_SURGE = "RAIN_SURGE"
    STOCKOUT_ALERT = "STOCKOUT_ALERT"
    RAIN_AND_STOCKOUT = "RAIN_AND_STOCKOUT"
    CRISIS_OVERLOAD = "CRISIS_OVERLOAD"


class RiderStatus(str, Enum):
    """Lifecycle states of a delivery rider."""

    OFF_SHIFT = "OFF_SHIFT"
    IDLE = "IDLE"
    APPROACHING_STORE = "APPROACHING_STORE"
    DELIVERING_SINGLE = "DELIVERING_SINGLE"
    DELIVERING_BATCH = "DELIVERING_BATCH"
    REPOSITIONING = "REPOSITIONING"
    ON_BREAK = "ON_BREAK"
    BROKEN_DOWN = "BROKEN_DOWN"


class OrderStatus(str, Enum):
    """Lifecycle states of a customer order."""

    QUEUED_PICK = "QUEUED_PICK"
    PICKING = "PICKING"
    PACKED_WAIT = "PACKED_WAIT"
    ASSIGNED_JIT = "ASSIGNED_JIT"
    OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY"
    DELIVERED = "DELIVERED"
    CANCELLED_STOCKOUT = "CANCELLED_STOCKOUT"


class ObstacleType(str, Enum):
    """All 10 stackable chaos and real-world disruption obstacle types."""

    SKU_STOCKOUT = "SKU_STOCKOUT"
    FLEET_SHORTAGE = "FLEET_SHORTAGE"
    WEATHER_STORM = "WEATHER_STORM"
    ROAD_WATERLOGGING = "ROAD_WATERLOGGING"
    FLASH_DEMAND_SURGE = "FLASH_DEMAND_SURGE"
    STORE_PICKER_OUTAGE = "STORE_PICKER_OUTAGE"
    RIDER_BREAKDOWN = "RIDER_BREAKDOWN"
    RESTOCK_VAN_DELAY = "RESTOCK_VAN_DELAY"
    GATE_GRIDLOCK = "GATE_GRIDLOCK"
    FLEET_FATIGUE_WAVE = "FLEET_FATIGUE_WAVE"


class DomainEventType(str, Enum):
    """Standardized domain event topics emitted across adapters and engine."""

    ORDER_PLACED = "order.placed"
    INVENTORY_UPDATED = "inventory.updated"
    RIDER_TELEMETRY = "rider.telemetry"
    RIDER_INCIDENT = "rider.incident"
    OBSTACLE_INJECTED = "obstacle.injected"


class DarkStoreState(BaseModel):
    """Real-time operational state of a Bengaluru dark store."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    tenant_id: str = "default"
    city_id: str = "blr-se"
    code: str
    name: str
    zone: str
    x_km: float
    z_km: float
    lat: float
    lon: float
    h3_cell: Optional[str] = None
    active_pickers: int = Field(default=6, ge=0)
    pickers_normal: int = Field(default=6, ge=0)
    pickers_peak: int = Field(default=9, ge=0)
    queue_count: int = Field(default=0, ge=0)
    picking_count: int = Field(default=0, ge=0)
    packed_wait_count: int = Field(default=0, ge=0)
    picker_utilization: float = Field(default=0.0, ge=0.0, le=1.0)
    stockout_active: bool = False
    shutdown_active: bool = False
    orders_served: int = Field(default=0, ge=0)
    orders_diverted_out: int = Field(default=0, ge=0)
    orders_substituted: int = Field(default=0, ge=0)
    orders_cancelled: int = Field(default=0, ge=0)
    ewma_residual_min: float = 0.0
    ewma_dispatch_wait_min: float = 0.0
    low_stock_skus: List[str] = Field(default_factory=list)


class RiderState(BaseModel):
    """Real-time GPS, fatigue, and assignment state of a rider."""

    model_config = ConfigDict(from_attributes=True)

    rider_id: int = Field(ge=0)
    tenant_id: str = "default"
    city_id: str = "blr-se"
    name: str = ""
    home_store_id: int = Field(default=0, ge=0)
    shift_start_min: float = 0.0
    shift_end_min: float = 480.0
    status: RiderStatus = RiderStatus.IDLE
    x_km: float = 0.0
    z_km: float = 0.0
    lat: float = 12.9279
    lon: float = 77.6271
    h3_cell: Optional[str] = None
    current_speed_kmh: float = Field(default=0.0, ge=0.0)
    max_recorded_speed_dry: float = Field(default=0.0, ge=0.0)
    max_recorded_speed_rain: float = Field(default=0.0, ge=0.0)
    busy_until_min: float = 0.0
    next_free_x_km: float = 0.0
    next_free_z_km: float = 0.0
    assigned_store_id: Optional[int] = None
    assigned_order_ids: List[int] = Field(default_factory=list)
    batch_size: int = Field(default=0, ge=0)
    consec_work_min: float = Field(default=0.0, ge=0.0)
    max_consec_work_min: float = Field(default=0.0, ge=0.0)
    total_active_min: float = Field(default=0.0, ge=0.0)
    breaks_taken: int = Field(default=0, ge=0)
    break_until_min: float = 0.0
    orders_delivered: int = Field(default=0, ge=0)
    total_km: float = Field(default=0.0, ge=0.0)
    empty_km: float = Field(default=0.0, ge=0.0)
    dropped_for_rain: bool = False
    has_picked_up: bool = False


class DecomposedETA(BaseModel):
    """Queue-aware decomposed ETA with conformal confidence interval."""

    model_config = ConfigDict(from_attributes=True)

    pick_queue_min: float = Field(ge=0.0)
    pick_pack_min: float = Field(ge=0.0)
    rider_sync_min: float = Field(ge=0.0)
    transit_min: float = Field(ge=0.0)
    handover_min: float = Field(ge=0.0)
    residual_adjust_min: float = 0.0
    total_min: float = Field(ge=0.0)
    low_min: float = Field(ge=0.0)
    high_min: float = Field(ge=0.0)
    assigned_store_id: int = Field(ge=0)
    assigned_store_name: str
    stockout_detected: bool = False
    substitution_available: bool = False
    flex_nudge_available: bool = False


class OrderEvent(BaseModel):
    """Order representation across intake, picking, batching, and delivery."""

    model_config = ConfigDict(from_attributes=True)

    order_id: int = Field(ge=0)
    tenant_id: str = "default"
    city_id: str = "blr-se"
    placed_min: float = Field(ge=0.0)
    x_km: float
    z_km: float
    lat: Optional[float] = None
    lon: Optional[float] = None
    h3_cell: Optional[str] = None
    nearest_store_id: int = Field(default=0, ge=0)
    assigned_store_id: Optional[int] = None
    item_count: int = Field(default=3, ge=1)
    basket_value_inr: float = Field(default=350.0, ge=0.0)
    basket_weight_kg: float = Field(default=1.5, ge=0.0)
    base_pick_min: float = Field(default=1.8, ge=0.0)
    is_gated_society: bool = False
    handover_min: float = Field(default=1.2, ge=0.0)
    sku_ids: List[str] = Field(default_factory=list)
    is_stockout_sku: bool = False
    accepts_substitution: bool = True
    accepts_flex_nudge: bool = False
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    predicted_eta_min: Optional[float] = None
    status: OrderStatus = OrderStatus.QUEUED_PICK
    priority_boost: float = 0.0
    is_customer_injected: bool = False
    customer_label: Optional[str] = None
    was_substituted: bool = False
    was_failover_store: bool = False
    was_flex_nudged: bool = False
    nudge_credit_inr: float = Field(default=0.0, ge=0.0)
    pick_start_min: Optional[float] = None
    packed_min: Optional[float] = None
    assigned_min: Optional[float] = None
    pickup_min: Optional[float] = None
    delivered_min: Optional[float] = None
    rider_id: Optional[int] = None
    batch_size: int = Field(default=1, ge=1)
    eta_breakdown: Optional[DecomposedETA] = None


class ActiveObstacle(BaseModel):
    """Stackable obstacle specification active in a session."""

    model_config = ConfigDict(from_attributes=True)

    obstacle_id: str
    tenant_id: str = "default"
    obstacle_type: ObstacleType
    severity: float = Field(default=1.0, ge=0.0)
    start_min: float
    end_min: Optional[float] = None
    params: Dict[str, Any] = Field(default_factory=dict)
    active: bool = True
    created_by: str = "operator"


class DomainEvent(BaseModel):
    """Normalized domain event published to Redis Streams or in-memory bus."""

    model_config = ConfigDict(from_attributes=True)

    event_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    event_type: DomainEventType
    session_id: str
    tenant_id: str = "default"
    city_id: str = "blr-se"
    sim_min: float = Field(ge=0.0)
    timestamp_utc: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    source: str = "world"
    payload: Dict[str, Any] = Field(default_factory=dict)


class WorldSnapshot(BaseModel):
    """Normalized state snapshot consumed by PulseCoreEngine."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    tenant_id: str = "default"
    city_id: str = "blr-se"
    runtime_mode: RuntimeMode = RuntimeMode.SIMULATION
    sim_min: float = Field(ge=0.0)
    clock: str = "07:00:00"
    regime: OperationalRegime = OperationalRegime.NORMAL
    is_raining: bool = False
    rain_speed_cap_kmh: Optional[float] = None
    fleet_drop_active: bool = False
    stores: List[DarkStoreState] = Field(default_factory=list)
    riders: List[RiderState] = Field(default_factory=list)
    active_orders: List[OrderEvent] = Field(default_factory=list)
    active_obstacles: List[ActiveObstacle] = Field(default_factory=list)
    h3_observed_speed_mult: Dict[str, float] = Field(default_factory=dict)
    h3_handover_residual_min: Dict[str, float] = Field(default_factory=dict)
    metadata: Dict[str, Any] = Field(default_factory=dict)


class BatchAssignment(BaseModel):
    """Single rider-to-micro-batch dispatch decision."""

    model_config = ConfigDict(from_attributes=True)

    rider_id: int = Field(ge=0)
    store_id: int = Field(ge=0)
    order_ids: List[int] = Field(min_length=1)
    route_stop_order_ids: List[int] = Field(default_factory=list)
    estimated_trip_min: float = Field(ge=0.0)
    dispatch_cost: float = 0.0
    is_enroute_lookahead: bool = False


class RescueCommand(BaseModel):
    """Mid-trip incident recovery command emitted on rider breakdown/drop."""

    model_config = ConfigDict(from_attributes=True)

    command_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    incident_rider_id: int = Field(ge=0)
    affected_order_ids: List[int] = Field(default_factory=list)
    recovery_action: Literal[
        "RESCUE_RIDER_DISPATCHED",
        "EXPRESS_REPICK",
        "REQUEUED",
    ]
    rescue_rider_id: Optional[int] = None
    fallback_store_id: Optional[int] = None
    priority_boost: float = 15.0
    revised_eta_min: Dict[int, float] = Field(default_factory=dict)
    reason: str = ""


class RepositionCommand(BaseModel):
    """Proactive H3 rider rebalancing directive."""

    model_config = ConfigDict(from_attributes=True)

    command_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    rider_id: int = Field(ge=0)
    target_store_id: Optional[int] = None
    target_h3_cell: Optional[str] = None
    target_x_km: float
    target_z_km: float
    target_lat: Optional[float] = None
    target_lon: Optional[float] = None
    predicted_demand_score: float = 0.0


class DispatchPlan(BaseModel):
    """Full output of a single 15s PulseCoreEngine optimization tick."""

    model_config = ConfigDict(from_attributes=True)

    session_id: str
    tenant_id: str = "default"
    city_id: str = "blr-se"
    sim_min: float = Field(ge=0.0)
    regime: OperationalRegime = OperationalRegime.NORMAL
    assignments: List[BatchAssignment] = Field(default_factory=list)
    deferred_order_ids: List[int] = Field(default_factory=list)
    pick_priorities: Dict[int, List[int]] = Field(default_factory=dict)
    rescue_commands: List[RescueCommand] = Field(default_factory=list)
    reposition_commands: List[RepositionCommand] = Field(default_factory=list)
    solver_backend: str = "HIGHS"
    solver_latency_ms: float = Field(default=0.0, ge=0.0)
    max_batch_cap: int = Field(default=3, ge=1)
    warnings: List[str] = Field(default_factory=list)
