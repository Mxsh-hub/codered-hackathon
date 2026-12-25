"""Standalone FastAPI microservice for the PULSE Core Optimization Engine."""

from __future__ import annotations

import asyncio
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Tuple

import redis.asyncio as aioredis
import uvicorn
from fastapi import Body, FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.config import settings
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    DecomposedETA,
    DispatchPlan,
    DomainEvent,
    DomainEventType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RescueCommand,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    OsrmRoutingProvider,
    euclidean_km,
    latlng_to_cell,
    latlon_to_local_km,
    local_km_to_h3,
    local_km_to_latlon,
)
from engine.shared.ports import (
    CatalogProvider,
    CityProfileProvider,
    DefaultCatalogProvider,
    DefaultCityProfileProvider,
    EventBus,
    InMemoryEventBus,
    InMemoryStateStore,
    RedisEventBus,
    RedisStateStore,
    RoutingProvider,
    StateStore,
    TenantSafetyAndCostConfig,
)


# ---------------------------------------------------------------------------
# Request / Response Schemas
# ---------------------------------------------------------------------------
class CreateSessionRequest(BaseModel):
    """Payload for initializing a new PULSE engine session."""

    model_config = ConfigDict(extra="ignore")

    session_id: Optional[str] = None
    tenant_id: Optional[str] = None
    city_id: Optional[str] = None
    runtime_mode: RuntimeMode = RuntimeMode.HYBRID
    sim_min: float = Field(default=0.0, ge=0.0)
    clock: str = "07:00:00"
    stores: Optional[List[DarkStoreState]] = None
    riders: List[RiderState] = Field(default_factory=list)
    active_orders: List[OrderEvent] = Field(default_factory=list)
    active_obstacles: List[ActiveObstacle] = Field(default_factory=list)
    sku_stocks: Optional[Dict[int, Dict[str, int]]] = None
    metadata: Dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="before")
    @classmethod
    def _accept_mode_alias(cls, data: Any) -> Any:
        """Accept legacy 'mode' field as an alias for 'runtime_mode'."""
        if isinstance(data, dict) and "mode" in data and "runtime_mode" not in data:
            copied = dict(data)
            copied["runtime_mode"] = copied.pop("mode")
            return copied
        return data


class SessionInitResponse(BaseModel):
    """Response returned when a session is initialized."""

    session_id: str
    runtime_mode: RuntimeMode
    sim_min: float
    regime: OperationalRegime
    store_count: int
    rider_count: int
    sku_count_per_store: int
    status: str = "initialized"


class DomainEventRequest(BaseModel):
    """Flexible DomainEvent ingestion payload (fills session_id/sim_min if omitted)."""

    model_config = ConfigDict(extra="ignore")

    event_id: Optional[str] = None
    event_type: DomainEventType
    session_id: Optional[str] = None
    sim_min: Optional[float] = Field(default=None, ge=0.0)
    source: str = "api"
    payload: Dict[str, Any] = Field(default_factory=dict)


class EventIngestResponse(BaseModel):
    """Result of ingesting a DomainEvent into a session."""

    status: str = "accepted"
    event_id: str
    event_type: DomainEventType
    session_id: str
    sim_min: float
    regime: OperationalRegime
    rescue_commands: List[RescueCommand] = Field(default_factory=list)


class TickRequest(BaseModel):
    """Optional parameters when advancing or solving a 15s optimization tick."""

    model_config = ConfigDict(extra="ignore")

    sim_min: Optional[float] = Field(default=None, ge=0.0)
    clock: Optional[str] = None
    overrides: Optional[Dict[str, Any]] = None
    snapshot: Optional[WorldSnapshot] = None


class QuoteRequest(BaseModel):
    """Checkout ETA and routing quote request."""

    model_config = ConfigDict(extra="ignore")

    order_id: int = Field(default=0, ge=0)
    x_km: Optional[float] = None
    z_km: Optional[float] = None
    lat: Optional[float] = None
    lon: Optional[float] = None
    sku_ids: List[str] = Field(default_factory=list)
    item_count: Optional[int] = Field(default=None, ge=1)
    basket_value_inr: float = Field(default=350.0, ge=0.0)
    basket_weight_kg: Optional[float] = Field(default=None, ge=0.0)
    is_gated_society: bool = False
    accepts_substitution: bool = True
    promised_sla_min: float = Field(default=10.0, gt=0.0)
    sim_min: Optional[float] = Field(default=None, ge=0.0)
    use_routing_provider: bool = False


class QuoteResponse(DecomposedETA):
    """Checkout quote response extending DecomposedETA with routing & nudge details."""

    substitutions_applied: Dict[str, str] = Field(default_factory=dict)
    bulky_throttled: bool = False
    was_failover: bool = False
    scarcity_penalty: float = 0.0
    flex_nudge_credit_inr: float = 0.0
    flex_nudge_extra_min: int = 0
    regime: OperationalRegime = OperationalRegime.NORMAL
    reason: str = "nearest_home_store"
    quote_latency_ms: float = 0.0


class OverrideRequest(BaseModel):
    """Operator override controls for a session."""

    model_config = ConfigDict(extra="ignore")

    max_batch_override: Optional[int] = Field(default=None, ge=1, le=5)
    nudge_credit_inr: Optional[float] = Field(default=None, ge=0.0)
    force_rebalance: Optional[bool] = None
    kill_switch: Optional[bool] = None
    kill_switch_to_baseline: Optional[bool] = None


# ---------------------------------------------------------------------------
# Service Runtime Container & Helpers
# ---------------------------------------------------------------------------
class _ServiceRuntime:
    """Mutable container holding active ports, engine, and per-session locks/overrides."""

    def __init__(
        self,
        state_store: Optional[StateStore],
        event_bus: Optional[EventBus],
        routing_provider: Optional[RoutingProvider],
        catalog_provider: Optional[CatalogProvider] = None,
        city_profile_provider: Optional[CityProfileProvider] = None,
        tenant_config: Optional[TenantSafetyAndCostConfig] = None,
        tenant_id: Optional[str] = None,
    ) -> None:
        """Initialize service ports, PULSE engine, and per-session state registries."""
        self.tenant_id: str = tenant_id or settings.DEFAULT_TENANT_ID
        self.tenant_config: TenantSafetyAndCostConfig = (
            tenant_config or TenantSafetyAndCostConfig(tenant_id=self.tenant_id)
        )
        self.catalog_provider: CatalogProvider = (
            catalog_provider or DefaultCatalogProvider()
        )
        self.city_profile_provider: CityProfileProvider = (
            city_profile_provider or DefaultCityProfileProvider()
        )
        default_profile = self.city_profile_provider.get_profile()

        self.explicit_state_store = state_store is not None
        self.explicit_event_bus = event_bus is not None
        self.state_store: StateStore = state_store or InMemoryStateStore()
        self.event_bus: EventBus = event_bus or InMemoryEventBus()
        self.routing_provider: RoutingProvider = routing_provider or OsrmRoutingProvider(
            base_url=default_profile.routing_url or settings.OSRM_BASE_URL,
            detour_factor=default_profile.detour_factor,
        )
        self.engine = PulseCoreEngine(
            solver_cap_ms=settings.SOLVER_WALL_CLOCK_CAP_MS,
            routing_provider=self.routing_provider,
            catalog_provider=self.catalog_provider,
            city_profile_provider=self.city_profile_provider,
            tenant_config=self.tenant_config,
            tenant_id=self.tenant_id,
        )
        self.redis_client: Optional[aioredis.Redis] = None
        self.active_sessions: set[str] = set()
        self.deleted_sessions: set[str] = set()
        self.session_tenants: Dict[str, str] = {}
        self.session_overrides: Dict[str, Dict[str, Any]] = {}
        self._session_locks: Dict[str, asyncio.Lock] = {}

    def tenant_for(self, session_id: str) -> str:
        """Return tenant_id owning session_id, defaulting to runtime tenant_id."""
        return self.session_tenants.get(session_id, self.tenant_id)

    def lock_for(self, session_id: str) -> asyncio.Lock:
        """Return or lazily create the per-session asyncio lock."""
        lock = self._session_locks.get(session_id)
        if lock is None:
            lock = asyncio.Lock()
            self._session_locks[session_id] = lock
        return lock


def _default_stores(
    city_profile_provider: Optional[CityProfileProvider] = None,
    tenant_id: str = "default",
) -> List[DarkStoreState]:
    """Build default DarkStoreState objects from city profile provider or SE Bengaluru."""
    if city_profile_provider is not None:
        profile = city_profile_provider.get_profile()
        store_cfgs = city_profile_provider.get_dark_stores() or BENGALURU_DARK_STORES
        city_id = profile.city_id
    else:
        store_cfgs = BENGALURU_DARK_STORES
        city_id = settings.DEFAULT_CITY_ID
    return [
        DarkStoreState(
            store_id=cfg.store_id,
            tenant_id=tenant_id,
            city_id=city_id,
            code=cfg.code,
            name=cfg.name,
            zone=cfg.zone,
            x_km=cfg.x_km,
            z_km=cfg.z_km,
            lat=cfg.lat,
            lon=cfg.lon,
            h3_cell=cfg.h3_cell,
            pickers_normal=cfg.pickers_normal,
            pickers_peak=cfg.pickers_peak,
            active_pickers=cfg.pickers_normal,
        )
        for cfg in store_cfgs
    ]


def _resolve_coordinates(
    x_km: Optional[float],
    z_km: Optional[float],
    lat: Optional[float],
    lon: Optional[float],
) -> Tuple[float, float, float, float, str]:
    """Normalize local (x_km, z_km) and WGS84 (lat, lon) plus H3 Res-8 cell."""
    if x_km is not None and z_km is not None:
        if lat is None or lon is None:
            lat, lon = local_km_to_latlon(x_km, z_km)
        cell = latlng_to_cell(lat, lon)
        return (float(x_km), float(z_km), float(lat), float(lon), cell)
    if lat is not None and lon is not None:
        lx, lz = latlon_to_local_km(lat, lon)
        cell = latlng_to_cell(lat, lon)
        return (float(lx), float(lz), float(lat), float(lon), cell)
    lat, lon = local_km_to_latlon(0.0, 0.0)
    return (0.0, 0.0, lat, lon, local_km_to_h3(0.0, 0.0))


def _nearest_store_id(
    x_km: float, z_km: float, stores: List[DarkStoreState]
) -> int:
    """Return the store_id of the nearest dark store in local km."""
    if not stores:
        return 0
    return min(stores, key=lambda s: euclidean_km(x_km, z_km, s.x_km, s.z_km)).store_id


async def _load_all_sku_stocks(
    store: StateStore,
    session_id: str,
    stores: List[DarkStoreState],
    tenant_id: str = "default",
) -> Dict[int, Dict[str, int]]:
    """Load SKU stock ledgers for all dark stores in a session."""
    stocks: Dict[int, Dict[str, int]] = {}
    for dark_store in stores:
        smap = await store.get_sku_stock(
            session_id, dark_store.store_id, tenant_id=tenant_id
        )
        if smap:
            stocks[dark_store.store_id] = smap
    return stocks


async def _probe_redis_client() -> Optional[aioredis.Redis]:
    """Return connected async Redis client if REDIS_URL is reachable, else None."""
    try:
        client = aioredis.from_url(
            settings.REDIS_URL,
            decode_responses=True,
            socket_connect_timeout=0.35,
            socket_timeout=0.35,
        )
        await client.ping()
        return client
    except Exception:
        return None


async def _require_snapshot(rt: _ServiceRuntime, session_id: str) -> WorldSnapshot:
    """Fetch an active session WorldSnapshot or raise HTTP 404."""
    if session_id in rt.deleted_sessions:
        raise HTTPException(status_code=404, detail=f"Session '{session_id}' not found")
    snap = await rt.state_store.get_snapshot(session_id, tenant_id=rt.tenant_for(session_id))
    if snap is None:
        raise HTTPException(status_code=404, detail=f"Session '{session_id}' not found")
    return snap


# ---------------------------------------------------------------------------
# Event Ingestion Handlers
# ---------------------------------------------------------------------------
async def _handle_order_placed(
    rt: _ServiceRuntime,
    session_id: str,
    snapshot: WorldSnapshot,
    event: DomainEvent,
) -> None:
    """Route an incoming order, apply substitutions/stock decrements, and compute ETA."""
    payload = dict(event.payload)
    x_km, z_km, lat, lon, h3_cell = _resolve_coordinates(
        payload.get("x_km"),
        payload.get("z_km"),
        payload.get("lat"),
        payload.get("lon"),
    )
    payload.setdefault("x_km", x_km)
    payload.setdefault("z_km", z_km)
    payload.setdefault("lat", lat)
    payload.setdefault("lon", lon)
    payload.setdefault("h3_cell", h3_cell)
    payload.setdefault("placed_min", event.sim_min)
    if "nearest_store_id" not in payload or payload["nearest_store_id"] is None:
        payload["nearest_store_id"] = _nearest_store_id(x_km, z_km, snapshot.stores)
    if "order_id" not in payload or payload["order_id"] is None:
        payload["order_id"] = len(snapshot.active_orders) + 1
    if payload.get("item_count") is None:
        payload["item_count"] = max(1, len(payload.get("sku_ids") or []))
    if payload.get("basket_value_inr") is None:
        payload["basket_value_inr"] = 350.0
    if payload.get("basket_weight_kg") is None:
        sku_ids = payload.get("sku_ids") or []
        if sku_ids:
            total_wt = sum(
                (sku.weight_kg if (sku := rt.catalog_provider.get_sku(sid)) else 0.5)
                for sid in sku_ids
            )
            payload["basket_weight_kg"] = round(max(0.2, total_wt), 3)
        else:
            payload["basket_weight_kg"] = 1.5
    if payload.get("promised_sla_min") is None:
        payload["promised_sla_min"] = 10.0

    order = OrderEvent.model_validate(payload)
    tenant_id = rt.tenant_for(session_id)
    sku_stocks = await _load_all_sku_stocks(
        rt.state_store, session_id, snapshot.stores, tenant_id=tenant_id
    )
    routing = rt.engine.route_order(order, snapshot, sku_stocks=sku_stocks or None)

    if routing.store_id < 0:
        order.status = OrderStatus.CANCELLED_STOCKOUT
        order.assigned_store_id = order.nearest_store_id
    else:
        order.assigned_store_id = routing.store_id
        order.was_failover_store = routing.was_failover
        order.was_substituted = bool(routing.substitutions_applied)
        if routing.substitutions_applied:
            order.sku_ids = [
                routing.substitutions_applied.get(sid, sid) for sid in order.sku_ids
            ]
        # Atomically decrement stocked SKUs at assigned store when stock ledger exists
        if order.sku_ids and routing.store_id in sku_stocks:
            for sku_id in order.sku_ids:
                await rt.state_store.atomic_decrement_sku(
                    session_id, routing.store_id, sku_id, qty=1, tenant_id=tenant_id
                )

    eta = rt.engine.quote_checkout(order, snapshot, sku_stocks=sku_stocks or None)
    order.eta_breakdown = eta
    order.predicted_eta_min = eta.total_min

    # Upsert order in snapshot and update store counters
    existing_idx = next(
        (i for i, o in enumerate(snapshot.active_orders) if o.order_id == order.order_id),
        None,
    )
    if existing_idx is not None:
        snapshot.active_orders[existing_idx] = order
    else:
        snapshot.active_orders.append(order)

    for store in snapshot.stores:
        if store.store_id == order.assigned_store_id:
            if order.status == OrderStatus.CANCELLED_STOCKOUT:
                store.orders_cancelled += 1
            else:
                store.queue_count += 1
            if order.was_substituted:
                store.orders_substituted += 1
        if order.was_failover_store and store.store_id == order.nearest_store_id:
            store.orders_diverted_out += 1


async def _handle_inventory_updated(
    rt: _ServiceRuntime,
    session_id: str,
    snapshot: WorldSnapshot,
    event: DomainEvent,
) -> None:
    """Apply SKU stock updates and store stockout flags from an inventory event."""
    payload = event.payload
    store_id = int(payload.get("store_id", 0))
    tenant_id = rt.tenant_for(session_id)
    current = await rt.state_store.get_sku_stock(
        session_id, store_id, tenant_id=tenant_id
    )

    if isinstance(payload.get("stock_map"), dict):
        for k, v in payload["stock_map"].items():
            current[str(k)] = max(0, int(v))
        await rt.state_store.set_sku_stock(
            session_id, store_id, current, tenant_id=tenant_id
        )
    elif payload.get("sku_id"):
        sku_id = str(payload["sku_id"])
        if "qty" in payload:
            current[sku_id] = max(0, int(payload["qty"]))
        elif "delta" in payload:
            current[sku_id] = max(0, current.get(sku_id, 0) + int(payload["delta"]))
        await rt.state_store.set_sku_stock(
            session_id, store_id, current, tenant_id=tenant_id
        )

    low_skus = [sku for sku, qty in current.items() if qty <= 0]
    for store in snapshot.stores:
        if store.store_id == store_id:
            if "stockout_active" in payload:
                store.stockout_active = bool(payload["stockout_active"])
            elif low_skus:
                store.stockout_active = True
            if "low_stock_skus" in payload:
                store.low_stock_skus = list(payload["low_stock_skus"])
            else:
                store.low_stock_skus = low_skus[:50]
            break


async def _handle_rider_telemetry(
    rt: _ServiceRuntime,
    session_id: str,
    snapshot: WorldSnapshot,
    event: DomainEvent,
) -> None:
    """Update rider state, spatial index, live H3 speed EWMA, and delivery residuals."""
    payload = dict(event.payload)
    rider_id = int(payload["rider_id"])
    x_km, z_km, lat, lon, h3_cell = _resolve_coordinates(
        payload.get("x_km"),
        payload.get("z_km"),
        payload.get("lat"),
        payload.get("lon"),
    )

    existing = next((r for r in snapshot.riders if r.rider_id == rider_id), None)
    if existing is None:
        existing = RiderState(
            rider_id=rider_id,
            name=str(payload.get("name", f"R-{rider_id}")),
            home_store_id=int(payload.get("home_store_id", 0)),
        )
        snapshot.riders.append(existing)

    existing.x_km = x_km
    existing.z_km = z_km
    existing.lat = lat
    existing.lon = lon
    existing.h3_cell = h3_cell

    speed = float(
        payload.get("speed_kmh", payload.get("current_speed_kmh", existing.current_speed_kmh))
    )
    existing.current_speed_kmh = max(0.0, speed)
    if "status" in payload:
        existing.status = RiderStatus(payload["status"])
    for field_name in (
        "consec_work_min",
        "busy_until_min",
        "next_free_x_km",
        "next_free_z_km",
        "assigned_store_id",
        "orders_delivered",
        "has_picked_up",
        "dropped_for_rain",
        "batch_size",
    ):
        if field_name in payload and payload[field_name] is not None:
            setattr(existing, field_name, payload[field_name])
    if "assigned_order_ids" in payload and payload["assigned_order_ids"] is not None:
        existing.assigned_order_ids = [int(oid) for oid in payload["assigned_order_ids"]]

    tenant_id = rt.tenant_for(session_id)
    await rt.state_store.update_rider_geo(
        session_id, rider_id, lat, lon, tenant_id=tenant_id
    )
    updated_h3 = rt.engine.record_rider_telemetry(
        session_id=session_id,
        rider_id=rider_id,
        lat=lat,
        lon=lon,
        speed_kmh=speed,
        sim_min=event.sim_min,
        is_raining=snapshot.is_raining,
        h3_cell=h3_cell,
    )
    if h3_cell in updated_h3:
        await rt.state_store.update_h3_speed_mult(
            session_id, h3_cell, updated_h3[h3_cell], tenant_id=tenant_id
        )
    snapshot.h3_observed_speed_mult.update(updated_h3)

    # Update online store EWMA residual if delivery completion metrics were supplied
    if "actual_deliv_min" in payload and "predicted_eta_min" in payload:
        store_id = int(
            payload.get(
                "store_id",
                existing.assigned_store_id if existing.assigned_store_id is not None else 0,
            )
        )
        ewma_res = rt.engine.record_delivery_residual(
            session_id=session_id,
            store_id=store_id,
            predicted_eta_min=float(payload["predicted_eta_min"]),
            actual_deliv_min=float(payload["actual_deliv_min"]),
            dispatch_wait_min=payload.get("dispatch_wait_min"),
            h3_cell=h3_cell,
            actual_handover_min=payload.get("actual_handover_min"),
        )
        for store in snapshot.stores:
            if store.store_id == store_id:
                store.ewma_residual_min = ewma_res
                break
        await rt.state_store.update_store_metrics(
            session_id, store_id, {"ewma_residual_min": ewma_res}, tenant_id=tenant_id
        )
    await rt.engine.persist_runtime_telemetry(
        rt.state_store, session_id, tenant_id=tenant_id
    )


async def _handle_rider_incident(
    rt: _ServiceRuntime,
    session_id: str,
    snapshot: WorldSnapshot,
    event: DomainEvent,
) -> List[RescueCommand]:
    """Trigger immediate rescue dispatch or express repick on a rider incident."""
    payload = event.payload
    rider_id = int(payload["rider_id"])
    incident_rider = next((r for r in snapshot.riders if r.rider_id == rider_id), None)

    if incident_rider is None:
        x_km, z_km, lat, lon, h3_cell = _resolve_coordinates(
            payload.get("x_km"), payload.get("z_km"), payload.get("lat"), payload.get("lon")
        )
        incident_rider = RiderState(
            rider_id=rider_id,
            name=str(payload.get("name", f"R-{rider_id}")),
            x_km=x_km,
            z_km=z_km,
            lat=lat,
            lon=lon,
            h3_cell=h3_cell,
            status=RiderStatus.BROKEN_DOWN,
            has_picked_up=bool(payload.get("has_picked_up", False)),
            assigned_store_id=payload.get("assigned_store_id"),
            assigned_order_ids=[int(oid) for oid in payload.get("affected_order_ids", [])],
        )
        snapshot.riders.append(incident_rider)
    else:
        incident_rider.status = RiderStatus.BROKEN_DOWN
        if "has_picked_up" in payload:
            incident_rider.has_picked_up = bool(payload["has_picked_up"])
        if payload.get("x_km") is not None and payload.get("z_km") is not None:
            incident_rider.x_km = float(payload["x_km"])
            incident_rider.z_km = float(payload["z_km"])
            incident_rider.lat, incident_rider.lon = local_km_to_latlon(
                incident_rider.x_km, incident_rider.z_km
            )
            incident_rider.h3_cell = latlng_to_cell(incident_rider.lat, incident_rider.lon)

    target_ids = set(
        int(oid)
        for oid in (
            payload.get("affected_order_ids")
            or incident_rider.assigned_order_ids
            or [o.order_id for o in snapshot.active_orders if o.rider_id == rider_id]
        )
    )
    affected_orders = [
        o
        for o in snapshot.active_orders
        if o.order_id in target_ids
        and o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
    ]

    tenant_id = rt.tenant_for(session_id)
    sku_stocks = await _load_all_sku_stocks(
        rt.state_store, session_id, snapshot.stores, tenant_id=tenant_id
    )
    rescue_commands = rt.engine.handle_rider_incident(
        incident_rider=incident_rider,
        affected_orders=affected_orders,
        snapshot=snapshot,
        sku_stocks=sku_stocks or None,
    )

    orders_by_id = {o.order_id: o for o in snapshot.active_orders}
    for cmd in rescue_commands:
        for oid in cmd.affected_order_ids:
            order = orders_by_id.get(oid)
            if order is None:
                continue
            order.priority_boost += cmd.priority_boost
            if oid in cmd.revised_eta_min:
                order.predicted_eta_min = cmd.revised_eta_min[oid]
            if cmd.recovery_action == "RESCUE_RIDER_DISPATCHED":
                order.rider_id = cmd.rescue_rider_id
            elif cmd.recovery_action in ("REQUEUED", "EXPRESS_REPICK"):
                order.rider_id = None
                order.status = OrderStatus.QUEUED_PICK
                if cmd.fallback_store_id is not None:
                    order.assigned_store_id = cmd.fallback_store_id
                    if cmd.recovery_action == "EXPRESS_REPICK":
                        order.was_failover_store = True

        await rt.event_bus.publish_command(session_id, cmd)

    incident_rider.assigned_order_ids = []
    return rescue_commands


async def _handle_obstacle_injected(
    rt: _ServiceRuntime,
    session_id: str,
    snapshot: WorldSnapshot,
    event: DomainEvent,
) -> None:
    """Upsert or remove a stackable ActiveObstacle in state store and snapshot."""
    payload = dict(event.payload)
    action = str(payload.get("action", "upsert")).lower()
    raw_obs = payload.get("obstacle", payload)

    tenant_id = rt.tenant_for(session_id)
    if action == "remove":
        obs_id = str(raw_obs.get("obstacle_id", payload.get("obstacle_id", "")))
        await rt.state_store.remove_obstacle(session_id, obs_id, tenant_id=tenant_id)
        snapshot.active_obstacles = [
            o for o in snapshot.active_obstacles if o.obstacle_id != obs_id
        ]
        return

    obs_dict = dict(raw_obs)
    obs_dict.setdefault("obstacle_id", str(uuid.uuid4()))
    obs_dict.setdefault("start_min", event.sim_min)
    obstacle = ActiveObstacle.model_validate(obs_dict)
    await rt.state_store.upsert_obstacle(session_id, obstacle, tenant_id=tenant_id)

    idx = next(
        (i for i, o in enumerate(snapshot.active_obstacles) if o.obstacle_id == obstacle.obstacle_id),
        None,
    )
    if idx is not None:
        snapshot.active_obstacles[idx] = obstacle
    else:
        snapshot.active_obstacles.append(obstacle)


# ---------------------------------------------------------------------------
# FastAPI Application Factory
# ---------------------------------------------------------------------------
def create_app(
    state_store: Optional[StateStore] = None,
    event_bus: Optional[EventBus] = None,
    routing_provider: Optional[RoutingProvider] = None,
    catalog_provider: Optional[CatalogProvider] = None,
    city_profile_provider: Optional[CityProfileProvider] = None,
    tenant_config: Optional[TenantSafetyAndCostConfig] = None,
    tenant_id: Optional[str] = None,
) -> FastAPI:
    """Create the standalone PULSE Core Engine FastAPI microservice."""
    rt = _ServiceRuntime(
        state_store=state_store,
        event_bus=event_bus,
        routing_provider=routing_provider,
        catalog_provider=catalog_provider,
        city_profile_provider=city_profile_provider,
        tenant_config=tenant_config,
        tenant_id=tenant_id,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        """Manage Redis auto-detection fallback on startup and clean port shutdown."""
        if not rt.explicit_state_store or not rt.explicit_event_bus:
            client = await _probe_redis_client()
            if client is not None:
                rt.redis_client = client
                if not rt.explicit_state_store:
                    rt.state_store = RedisStateStore(client=client)
                if not rt.explicit_event_bus:
                    rt.event_bus = RedisEventBus(client=client)
        try:
            yield
        finally:
            if not rt.explicit_state_store:
                await rt.state_store.close()
            if not rt.explicit_event_bus:
                await rt.event_bus.close()
            if rt.redis_client is not None:
                if hasattr(rt.redis_client, "aclose"):
                    await rt.redis_client.aclose()
                else:
                    await rt.redis_client.close()

    api = FastAPI(
        title="PULSE Core Optimization Engine",
        version="1.0.0",
        description="Standalone production dispatch, routing, ETA, and mid-trip rescue engine.",
        lifespan=lifespan,
    )
    api.state.runtime = rt
    api.state.engine = rt.engine

    @api.get("/health")
    async def health() -> Dict[str, Any]:
        """Return service health and active StateStore / EventBus backend names."""
        return {
            "status": "ok",
            "service": "pulse-core-engine",
            "state_backend": type(rt.state_store).__name__,
            "event_bus_backend": type(rt.event_bus).__name__,
            "tenant_id": rt.tenant_id,
            "city_id": rt.city_profile_provider.get_profile().city_id,
            "active_sessions": len(rt.active_sessions),
        }

    @api.post("/v1/engine/sessions", response_model=SessionInitResponse)
    async def create_session(req: CreateSessionRequest) -> SessionInitResponse:
        """Create and initialize a new engine session with dark stores and 1,500-SKU stocks."""
        session_id = req.session_id or str(uuid.uuid4())
        tenant_id = req.tenant_id or rt.tenant_id
        city_id = req.city_id or rt.city_profile_provider.get_profile().city_id
        stores = (
            list(req.stores)
            if req.stores
            else _default_stores(rt.city_profile_provider, tenant_id=tenant_id)
        )
        snapshot = WorldSnapshot(
            session_id=session_id,
            tenant_id=tenant_id,
            city_id=city_id,
            runtime_mode=req.runtime_mode,
            sim_min=req.sim_min,
            clock=req.clock,
            stores=stores,
            riders=list(req.riders),
            active_orders=list(req.active_orders),
            active_obstacles=list(req.active_obstacles),
            metadata=dict(req.metadata),
        )
        snapshot.regime = rt.engine.evaluate_regime(snapshot)

        rt.deleted_sessions.discard(session_id)
        rt.active_sessions.add(session_id)
        rt.session_tenants[session_id] = tenant_id
        rt.session_overrides[session_id] = {}
        rt.engine.clear_session_state(session_id)

        await rt.state_store.set_snapshot(session_id, snapshot, tenant_id=tenant_id)
        sku_count = 0
        for store in stores:
            stock_map = (
                req.sku_stocks[store.store_id]
                if req.sku_stocks and store.store_id in req.sku_stocks
                else rt.catalog_provider.default_store_stock(store.store_id)
            )
            sku_count = len(stock_map)
            await rt.state_store.set_sku_stock(
                session_id, store.store_id, stock_map, tenant_id=tenant_id
            )

        for obs in req.active_obstacles:
            await rt.state_store.upsert_obstacle(session_id, obs, tenant_id=tenant_id)
        for rider in req.riders:
            await rt.state_store.update_rider_geo(
                session_id, rider.rider_id, rider.lat, rider.lon, tenant_id=tenant_id
            )

        return SessionInitResponse(
            session_id=session_id,
            runtime_mode=snapshot.runtime_mode,
            sim_min=snapshot.sim_min,
            regime=snapshot.regime,
            store_count=len(stores),
            rider_count=len(req.riders),
            sku_count_per_store=sku_count,
        )

    @api.delete("/v1/engine/sessions/{session_id}")
    async def delete_session(session_id: str) -> Dict[str, str]:
        """Delete an active engine session and clear all hot state and engine caches."""
        tenant_id = rt.tenant_for(session_id)
        snap = await rt.state_store.get_snapshot(session_id, tenant_id=tenant_id)
        if snap is None and session_id not in rt.active_sessions:
            raise HTTPException(status_code=404, detail=f"Session '{session_id}' not found")

        rt.active_sessions.discard(session_id)
        rt.deleted_sessions.add(session_id)
        rt.session_overrides.pop(session_id, None)
        rt.session_tenants.pop(session_id, None)
        rt._session_locks.pop(session_id, None)
        rt.engine.clear_session_state(session_id)
        await rt.state_store.delete_session(session_id, tenant_id=tenant_id)
        return {"session_id": session_id, "status": "deleted"}

    @api.get("/v1/engine/sessions/{session_id}/state", response_model=WorldSnapshot)
    async def get_session_state(session_id: str) -> WorldSnapshot:
        """Return the latest WorldSnapshot for an active session."""
        return await _require_snapshot(rt, session_id)

    @api.post("/v1/engine/sessions/{session_id}/events", response_model=EventIngestResponse)
    async def ingest_event(
        session_id: str, req: DomainEventRequest
    ) -> EventIngestResponse:
        """Ingest a normalized DomainEvent, update state, and trigger rescue if needed."""
        async with rt.lock_for(session_id):
            snapshot = await _require_snapshot(rt, session_id)
            sim_min = req.sim_min if req.sim_min is not None else snapshot.sim_min
            snapshot.sim_min = max(snapshot.sim_min, sim_min)

            event = DomainEvent(
                event_id=req.event_id or str(uuid.uuid4()),
                event_type=req.event_type,
                session_id=session_id,
                sim_min=sim_min,
                source=req.source,
                payload=req.payload,
            )

            rescue_commands: List[RescueCommand] = []
            if event.event_type == DomainEventType.ORDER_PLACED:
                await _handle_order_placed(rt, session_id, snapshot, event)
            elif event.event_type == DomainEventType.INVENTORY_UPDATED:
                await _handle_inventory_updated(rt, session_id, snapshot, event)
            elif event.event_type == DomainEventType.RIDER_TELEMETRY:
                await _handle_rider_telemetry(rt, session_id, snapshot, event)
            elif event.event_type == DomainEventType.RIDER_INCIDENT:
                rescue_commands = await _handle_rider_incident(
                    rt, session_id, snapshot, event
                )
            elif event.event_type == DomainEventType.OBSTACLE_INJECTED:
                await _handle_obstacle_injected(rt, session_id, snapshot, event)

            params = rt.engine.compute_adaptation_params(
                snapshot, overrides=rt.session_overrides.get(session_id)
            )
            snapshot.regime = params.regime
            snapshot.is_raining = params.is_raining
            snapshot.rain_speed_cap_kmh = params.rain_speed_cap_kmh

            await rt.state_store.set_snapshot(
                session_id, snapshot, tenant_id=rt.tenant_for(session_id)
            )
            await rt.event_bus.publish_domain_event(event)

            return EventIngestResponse(
                event_id=event.event_id,
                event_type=event.event_type,
                session_id=session_id,
                sim_min=snapshot.sim_min,
                regime=snapshot.regime,
                rescue_commands=rescue_commands,
            )

    @api.post("/v1/engine/sessions/{session_id}/tick", response_model=DispatchPlan)
    async def run_tick(
        session_id: str,
        req: Optional[TickRequest] = Body(default=None),
    ) -> DispatchPlan:
        """Run a 15s optimization tick and publish the DispatchPlan to stream:commands."""
        async with rt.lock_for(session_id):
            snapshot = await _require_snapshot(rt, session_id)
            if req is not None:
                if req.snapshot is not None:
                    snapshot = req.snapshot.model_copy(
                        update={
                            "session_id": session_id,
                            "metadata": dict(req.snapshot.metadata),
                        }
                    )
                if req.sim_min is not None:
                    snapshot.sim_min = req.sim_min
                if req.clock is not None:
                    snapshot.clock = req.clock

            merged_overrides = dict(rt.session_overrides.get(session_id, {}))
            if req is not None and req.overrides:
                merged_overrides.update(req.overrides)
            if merged_overrides:
                snapshot.metadata["overrides"] = dict(merged_overrides)

            tenant_id = rt.tenant_for(session_id)
            if (
                session_id not in rt.engine._h3_speed_mult  # noqa: SLF001
                and session_id not in rt.engine._store_ewma_residual  # noqa: SLF001
            ):
                await rt.engine.hydrate_runtime_telemetry(
                    rt.state_store, session_id, tenant_id=tenant_id
                )
            plan = rt.engine.solve_tick(snapshot, overrides=merged_overrides or None)
            snapshot.regime = plan.regime
            snapshot.metadata["last_solver_ms"] = plan.solver_latency_ms
            snapshot.metadata["last_solver_backend"] = plan.solver_backend

            await rt.state_store.set_snapshot(
                session_id, snapshot, tenant_id=tenant_id
            )
            await rt.event_bus.publish_command(session_id, plan)
            return plan

    @api.post("/v1/engine/sessions/{session_id}/quote", response_model=QuoteResponse)
    async def quote_checkout(session_id: str, req: QuoteRequest) -> QuoteResponse:
        """Compute a sub-50ms checkout ETA quote with stockout swaps and flex nudges."""
        t0 = time.perf_counter()
        snapshot = await _require_snapshot(rt, session_id)
        if req.sim_min is not None:
            snapshot = snapshot.model_copy(update={"sim_min": req.sim_min})

        x_km, z_km, lat, lon, h3_cell = _resolve_coordinates(
            req.x_km, req.z_km, req.lat, req.lon
        )
        nearest_id = _nearest_store_id(x_km, z_km, snapshot.stores)

        if req.basket_weight_kg is not None:
            weight_kg = req.basket_weight_kg
        elif req.sku_ids:
            weight_kg = sum(
                (sku.weight_kg if (sku := rt.catalog_provider.get_sku(sid)) else 0.5)
                for sid in req.sku_ids
            )
        else:
            weight_kg = 1.5

        order = OrderEvent(
            order_id=req.order_id,
            placed_min=snapshot.sim_min,
            x_km=x_km,
            z_km=z_km,
            lat=lat,
            lon=lon,
            h3_cell=h3_cell,
            nearest_store_id=nearest_id,
            item_count=req.item_count or max(1, len(req.sku_ids)),
            basket_value_inr=req.basket_value_inr,
            basket_weight_kg=round(weight_kg, 3),
            is_gated_society=req.is_gated_society,
            sku_ids=list(req.sku_ids),
            accepts_substitution=req.accepts_substitution,
            promised_sla_min=req.promised_sla_min,
        )

        sku_stocks = await _load_all_sku_stocks(
            rt.state_store,
            session_id,
            snapshot.stores,
            tenant_id=rt.tenant_for(session_id),
        )
        details = rt.engine.quote_checkout_with_details(
            order=order,
            snapshot=snapshot,
            sku_stocks=sku_stocks or None,
            overrides=rt.session_overrides.get(session_id),
            use_routing_provider=req.use_routing_provider,
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        return QuoteResponse(
            **details.eta.model_dump(),
            substitutions_applied=details.substitutions_applied,
            bulky_throttled=details.routing.bulky_throttled,
            was_failover=details.routing.was_failover,
            scarcity_penalty=details.routing.scarcity_penalty,
            flex_nudge_credit_inr=details.flex_nudge_credit_inr,
            flex_nudge_extra_min=details.flex_nudge_extra_min,
            regime=details.regime,
            reason=details.routing.reason,
            quote_latency_ms=round(elapsed_ms, 3),
        )

    @api.post("/v1/engine/sessions/{session_id}/override")
    async def update_override(
        session_id: str, req: OverrideRequest
    ) -> Dict[str, Any]:
        """Update live operator overrides (batch cap, nudge credit, rebalance, kill switch)."""
        async with rt.lock_for(session_id):
            snapshot = await _require_snapshot(rt, session_id)
            current = rt.session_overrides.setdefault(session_id, {})

            for field_name in req.model_fields_set:
                val = getattr(req, field_name)
                if field_name == "kill_switch_to_baseline":
                    if val is None:
                        current.pop("kill_switch", None)
                    else:
                        current["kill_switch"] = bool(val)
                elif val is None:
                    current.pop(field_name, None)
                else:
                    current[field_name] = val

            snapshot.metadata["overrides"] = dict(current)
            await rt.state_store.set_snapshot(
                session_id, snapshot, tenant_id=rt.tenant_for(session_id)
            )
            return {
                "session_id": session_id,
                "overrides": dict(current),
            }

    return api


app: FastAPI = create_app()


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=settings.CORE_ENGINE_HOST,
        port=settings.CORE_ENGINE_PORT,
        log_level="info",
    )
