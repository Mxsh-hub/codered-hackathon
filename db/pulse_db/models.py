"""Pydantic v2 domain and database row models for PULSE."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

BULKY_WEIGHT_THRESHOLD_KG: float = 8.0

OrderStatus = Literal[
    "QUEUED_PICK",
    "PICKING",
    "PACKED_WAIT",
    "ASSIGNED_JIT",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED_STOCKOUT",
    "QUEUED",
    "PACKED",
    "RIDER_ASSIGNED",
    "PICKED_UP",
    "CANCELLED",
]

SessionMode = Literal["LIVE", "HYBRID", "SIMULATION", "DUAL_LOCKSTEP_AB"]

ObstacleType = Literal[
    "SKU_STOCKOUT",
    "FLEET_SHORTAGE",
    "WEATHER_STORM",
    "ROAD_WATERLOGGING",
    "FLASH_DEMAND_SURGE",
    "STORE_PICKER_OUTAGE",
    "RIDER_BREAKDOWN",
    "RESTOCK_VAN_DELAY",
    "GATE_GRIDLOCK",
    "FLEET_FATIGUE_WAVE",
]


class DarkStoreRow(BaseModel):
    store_id: int
    name: str
    lat: float
    lon: float
    picker_capacity: int
    code: Optional[str] = None
    zone: Optional[str] = None
    pickers_normal: Optional[int] = None
    pickers_peak: Optional[int] = None
    demand_weight: Optional[float] = None
    gated_society_share: Optional[float] = None
    sim_x_km: Optional[float] = None
    sim_z_km: Optional[float] = None
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None


class SkuRow(BaseModel):
    sku_id: int
    name: str
    category: str
    abc_class: Literal["A", "B", "C"]
    price_inr: Decimal
    weight_kg: Decimal
    zone: str
    sku_code: Optional[str] = None
    weight_label: Optional[str] = None
    is_high_velocity: bool = False
    is_bulky: Optional[bool] = None
    tenant_id: Optional[str] = None

    @model_validator(mode="after")
    def _populate_is_bulky(self) -> "SkuRow":
        if self.is_bulky is None:
            self.is_bulky = float(self.weight_kg) > BULKY_WEIGHT_THRESHOLD_KG
        return self


class SkuSubstituteRow(BaseModel):
    sku_id: int
    sub_sku_id: int
    similarity: float = Field(ge=0.0, le=1.0)
    sub_name: Optional[str] = None
    sub_price_inr: Optional[Decimal] = None
    tenant_id: Optional[str] = None


class RiderRow(BaseModel):
    rider_id: int
    name: Optional[str] = None
    shift_id: int
    shift_start_min: Optional[float] = None
    shift_end_min: Optional[float] = None
    home_store: Optional[int] = None
    vehicle: str = "2W"
    active: bool = True
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None


class EngineSessionCreate(BaseModel):
    session_id: Optional[UUID] = None
    mode: SessionMode
    scenario_id: Optional[str] = None
    seed: int = 2026
    fluctuation_config: dict[str, Any] = Field(default_factory=dict)
    run_id_baseline: Optional[UUID] = None
    run_id_pulse: Optional[UUID] = None
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None


class EngineSessionRow(EngineSessionCreate):
    session_id: UUID
    kill_switch_active: bool = False
    created_at: datetime
    ended_at: Optional[datetime] = None


class SimulationRunCreate(BaseModel):
    run_id: Optional[UUID] = None
    session_id: Optional[UUID] = None
    scenario_id: str
    policy_mode: str
    rng_seed: int = 2026
    config_sha256: str = Field(min_length=64, max_length=64)
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None


class SimulationRunRow(BaseModel):
    run_id: UUID
    session_id: Optional[UUID] = None
    scenario_id: str
    policy_mode: str
    rng_seed: int
    config_sha256: str
    started_at: datetime
    ended_at: Optional[datetime] = None
    summary_kpis: Optional[dict[str, Any]] = None
    safety_passed: bool = False
    manifest_sha256: Optional[str] = None
    parquet_uri: Optional[str] = None
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None


class BenchmarkJobCreate(BaseModel):
    request: dict[str, Any]
    tenant_id: Optional[str] = None


class BenchmarkJobRow(BaseModel):
    job_id: UUID
    request: dict[str, Any]
    status: Literal["QUEUED", "RUNNING", "DONE", "FAILED"]
    scorecard: Optional[dict[str, Any]] = None
    scorecard_sha256: Optional[str] = None
    error: Optional[str] = None
    created_at: datetime
    finished_at: Optional[datetime] = None
    tenant_id: Optional[str] = None


class OrderItemInput(BaseModel):
    line_no: int
    sku_id: int
    qty: int = Field(gt=0)
    unit_price_inr: Decimal = Field(ge=0)
    original_sku_id: Optional[int] = None
    tenant_id: Optional[str] = None


class OrderCreate(BaseModel):
    order_id: int
    run_id: UUID
    placed_at_min: float
    lat: float
    lon: float
    is_gated: bool = False
    assigned_store: Optional[int] = None
    sla_target_min: float = 10.0
    eta_pred_min: float
    eta_low_min: Optional[float] = None
    eta_high_min: Optional[float] = None
    batch_size: int = 1
    substituted: bool = False
    nudge_credit_inr: Decimal = Decimal("0")
    status: OrderStatus = "QUEUED_PICK"
    session_id: Optional[UUID] = None
    source: Literal["SIM", "LIVE"] = "SIM"
    rider_id: Optional[int] = None
    cancel_reason: Optional[str] = None
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None


class OrderStageEventRow(BaseModel):
    run_id: UUID
    order_id: int
    stage: OrderStatus
    ts: datetime
    sim_min: float
    store_id: Optional[int] = None
    rider_id: Optional[int] = None
    tenant_id: Optional[str] = None


class OrderTrackResponse(BaseModel):
    run_id: UUID
    order_id: int
    status: str
    assigned_store: Optional[int] = None
    rider_id: Optional[int] = None
    eta_pred_min: float
    eta_low_min: Optional[float] = None
    eta_high_min: Optional[float] = None
    actual_deliv_min: Optional[float] = None
    substituted: bool = False
    lat: float
    lon: float
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None
    stages: list[OrderStageEventRow] = Field(default_factory=list)


class TickTelemetryRecord(BaseModel):
    ts: datetime
    run_id: UUID
    sim_min: float
    regime: str
    active_orders: int
    backlog_count: int
    solver_ms: float
    rolling_sla_pct: float
    rolling_eta_mae: float
    policy_mode: Optional[str] = None
    tenant_id: Optional[str] = None


class RiderTelemetryRecord(BaseModel):
    ts: datetime
    run_id: UUID
    rider_id: int
    status: str
    speed_kmh: float
    consec_work_min: float
    on_break: bool
    lat: float
    lon: float
    tenant_id: Optional[str] = None


class ObstacleCreate(BaseModel):
    session_id: UUID
    obstacle_type: ObstacleType
    severity: float = 1.0
    params: dict[str, Any] = Field(default_factory=dict)
    start_sim_min: float
    end_sim_min: Optional[float] = None
    preset_name: Optional[str] = None
    created_by: str = "operator"
    tenant_id: Optional[str] = None


class ObstacleRow(ObstacleCreate):
    obstacle_id: UUID
    active: bool
    created_at: datetime
    resolved_at: Optional[datetime] = None


class RiderIncidentCreate(BaseModel):
    run_id: UUID
    rider_id: int
    sim_min: float
    incident_type: str
    affected_orders: list[int] = Field(default_factory=list)
    recovery_action: Optional[str] = None
    recovery_ms: Optional[float] = None
    tenant_id: Optional[str] = None
