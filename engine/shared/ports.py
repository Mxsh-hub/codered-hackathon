"""Hexagonal ports (ABCs) and infrastructure adapters for PULSE shared substrate."""

from __future__ import annotations

import copy
import hashlib
import json
import math
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import pyarrow as pa
import pyarrow.parquet as pq
import redis.asyncio as aioredis
from pydantic import BaseModel

from engine.shared.config import (
    DEFAULT_H3_RESOLUTION,
    MANDATORY_BREAK_MIN,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
    SafetyConstants,
    settings,
)
from engine.shared.contracts import (
    ActiveObstacle,
    DispatchPlan,
    DomainEvent,
    DomainEventType,
    OrderEvent,
    RepositionCommand,
    RescueCommand,
    RiderState,
    WorldSnapshot,
)

# ---------------------------------------------------------------------------
# Redis Stream & Key Constants (Part 1 Section 3 & Part 2 Section 10.1)
# ---------------------------------------------------------------------------
STREAM_ORDERS = "stream:orders"
STREAM_TICKS = "stream:ticks"
STREAM_DISRUPTIONS = "stream:disruptions"
STREAM_COMMANDS = "stream:commands"

EVENT_STREAM_MAP: Dict[DomainEventType, str] = {
    DomainEventType.ORDER_PLACED: STREAM_ORDERS,
    DomainEventType.INVENTORY_UPDATED: STREAM_ORDERS,
    DomainEventType.RIDER_TELEMETRY: STREAM_TICKS,
    DomainEventType.RIDER_INCIDENT: STREAM_DISRUPTIONS,
    DomainEventType.OBSTACLE_INJECTED: STREAM_DISRUPTIONS,
}

# Atomic SKU decrement Lua script: never permits negative inventory.
ATOMIC_SKU_DECREMENT_LUA = """
local current = redis.call('HGET', KEYS[1], ARGV[1])
if not current then
    return {0, 0}
end
local cur_num = tonumber(current)
local qty = tonumber(ARGV[2])
if not cur_num or not qty or qty <= 0 or cur_num < qty then
    return {0, cur_num or 0}
end
local remaining = redis.call('HINCRBY', KEYS[1], ARGV[1], -qty)
return {1, remaining}
"""


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in kilometers between two WGS84 points."""
    r_km = 6371.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * (math.sin(d_lam / 2.0) ** 2)
    )
    return 2.0 * r_km * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _to_record(item: Union[BaseModel, Dict[str, Any]]) -> Dict[str, Any]:
    """Convert a Pydantic model or dict into a JSON-compatible plain dictionary."""
    if isinstance(item, BaseModel):
        return item.model_dump(mode="json")
    return dict(item)


def _parse_stream_id(stream_id: str) -> Tuple[int, int]:
    """Parse Redis-style '<ms>-<seq>' stream ID into comparable integer tuple."""
    if stream_id in ("", "$", "0"):
        return (0, 0)
    parts = stream_id.split("-", 1)
    major = int(parts[0])
    minor = int(parts[1]) if len(parts) > 1 else 0
    return (major, minor)


# ---------------------------------------------------------------------------
# Abstract Port Interfaces
# ---------------------------------------------------------------------------
class StateStore(ABC):
    """Port for hot operational state (snapshots, SKUs, rider GEO, obstacles, H3 speeds)."""

    @abstractmethod
    async def set_snapshot(
        self,
        session_id: str,
        snapshot: WorldSnapshot,
        tenant_id: str = "default",
    ) -> None:
        """Persist the latest normalized WorldSnapshot for a session."""

    @abstractmethod
    async def get_snapshot(
        self, session_id: str, tenant_id: str = "default"
    ) -> Optional[WorldSnapshot]:
        """Retrieve the latest WorldSnapshot for a session, or None if absent."""

    @abstractmethod
    async def set_sku_stock(
        self,
        session_id: str,
        store_id: int,
        stock_map: Dict[str, int],
        tenant_id: str = "default",
    ) -> None:
        """Initialize or overwrite SKU inventory counts for a dark store."""

    @abstractmethod
    async def get_sku_stock(
        self,
        session_id: str,
        store_id: int,
        sku_id: Optional[str] = None,
        tenant_id: str = "default",
    ) -> Dict[str, int]:
        """Fetch stock counts for all SKUs or a single SKU at a dark store."""

    @abstractmethod
    async def atomic_decrement_sku(
        self,
        session_id: str,
        store_id: int,
        sku_id: str,
        qty: int = 1,
        tenant_id: str = "default",
    ) -> Tuple[bool, int]:
        """Atomically decrement SKU stock if sufficient; return (ok, remaining_qty)."""

    @abstractmethod
    async def update_rider_geo(
        self,
        session_id: str,
        rider_id: int,
        lat: float,
        lon: float,
        tenant_id: str = "default",
    ) -> None:
        """Update a rider's WGS84 position in the spatial index."""

    @abstractmethod
    async def get_nearby_riders(
        self,
        session_id: str,
        lat: float,
        lon: float,
        radius_km: float,
        tenant_id: str = "default",
    ) -> List[Tuple[int, float]]:
        """Return [(rider_id, distance_km), ...] within radius_km sorted nearest-first."""

    @abstractmethod
    async def upsert_obstacle(
        self,
        session_id: str,
        obstacle: ActiveObstacle,
        tenant_id: str = "default",
    ) -> None:
        """Insert or update an active obstacle specification."""

    @abstractmethod
    async def remove_obstacle(
        self,
        session_id: str,
        obstacle_id: str,
        tenant_id: str = "default",
    ) -> bool:
        """Remove an obstacle by ID; return True if removed."""

    @abstractmethod
    async def list_obstacles(
        self,
        session_id: str,
        active_only: bool = False,
        tenant_id: str = "default",
    ) -> List[ActiveObstacle]:
        """List all (or only active) obstacles for a session."""

    @abstractmethod
    async def update_h3_speed_mult(
        self,
        session_id: str,
        h3_cell: str,
        mult: float,
        tenant_id: str = "default",
    ) -> None:
        """Store observed live speed multiplier for an H3 cell."""

    @abstractmethod
    async def get_h3_speed_map(
        self, session_id: str, tenant_id: str = "default"
    ) -> Dict[str, float]:
        """Return all observed H3 cell speed multipliers for a session."""

    @abstractmethod
    async def update_store_metrics(
        self,
        session_id: str,
        store_id: int,
        metrics: Dict[str, Any],
        tenant_id: str = "default",
    ) -> None:
        """Persist rolling store metrics (queue depth, EWMA residuals, etc.)."""

    @abstractmethod
    async def get_store_metrics(
        self,
        session_id: str,
        store_id: int,
        tenant_id: str = "default",
    ) -> Dict[str, Any]:
        """Read rolling store metrics for a dark store."""

    @abstractmethod
    async def delete_session(
        self, session_id: str, tenant_id: str = "default"
    ) -> bool:
        """Delete all session-scoped hot state for (tenant_id, session_id)."""

    async def set_engine_runtime_telemetry(
        self,
        session_id: str,
        telemetry: Dict[str, Any],
        tenant_id: str = "default",
    ) -> None:
        """Persist online engine runtime telemetry dicts keyed by {tenant_id}:{session_id}."""
        fallback = getattr(self, "_fallback_runtime_telemetry", None)
        if fallback is None:
            fallback = {}
            self._fallback_runtime_telemetry = fallback
        fallback[(tenant_id, session_id)] = copy.deepcopy(telemetry)

    async def get_engine_runtime_telemetry(
        self, session_id: str, tenant_id: str = "default"
    ) -> Dict[str, Any]:
        """Load online engine runtime telemetry dicts keyed by {tenant_id}:{session_id}."""
        fallback = getattr(self, "_fallback_runtime_telemetry", None)
        if not fallback:
            return {}
        return copy.deepcopy(fallback.get((tenant_id, session_id), {}))

    async def close(self) -> None:
        """Release underlying connections if applicable."""


class EventBus(ABC):
    """Port for streaming domain events and engine dispatch commands."""

    @staticmethod
    def commands_stream(session_id: str) -> str:
        """Return session-scoped command stream name."""
        return f"{STREAM_COMMANDS}:{session_id}"

    @abstractmethod
    async def publish(
        self, stream: str, payload: Union[BaseModel, Dict[str, Any]]
    ) -> str:
        """Append a message to a named stream and return its stream ID."""

    @abstractmethod
    async def consume(
        self,
        stream: str,
        last_id: str = "0-0",
        count: int = 100,
        block_ms: Optional[int] = None,
    ) -> List[Tuple[str, Dict[str, Any]]]:
        """Read messages strictly after last_id from a stream."""

    async def publish_domain_event(self, event: DomainEvent) -> str:
        """Route a standardized DomainEvent to its canonical stream."""
        stream = EVENT_STREAM_MAP.get(event.event_type, STREAM_ORDERS)
        return await self.publish(stream, event)

    async def publish_command(
        self,
        session_id: str,
        command: Union[DispatchPlan, RescueCommand, RepositionCommand, Dict[str, Any]],
    ) -> str:
        """Publish an optimization/rescue/reposition command to stream:commands:{session_id}."""
        return await self.publish(self.commands_stream(session_id), command)

    @abstractmethod
    async def ack(self, stream: str, group: str, msg_id: str) -> None:
        """Acknowledge a message within a consumer group."""

    async def close(self) -> None:
        """Release underlying connections if applicable."""


class RoutingProvider(ABC):
    """Port for road distance/travel-time matrix and route lookups."""

    @abstractmethod
    async def get_distance_matrix(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        speed_kmh: float = 25.5,
    ) -> Tuple[List[List[float]], List[List[float]]]:
        """Return (distance_km_matrix, duration_min_matrix) for (lat, lon) pairs."""

    @abstractmethod
    async def get_route_distance_km(
        self, origin_latlon: Tuple[float, float], dest_latlon: Tuple[float, float]
    ) -> float:
        """Return road distance in km between two (lat, lon) coordinates."""

    @abstractmethod
    def get_distance_matrix_sync(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        speed_kmh: float = 25.5,
    ) -> Tuple[List[List[float]], List[List[float]]]:
        """Synchronous variant of get_distance_matrix."""

    @abstractmethod
    def get_route_distance_km_sync(
        self, origin_latlon: Tuple[float, float], dest_latlon: Tuple[float, float]
    ) -> float:
        """Synchronous variant of get_route_distance_km."""


class TelemetrySink(ABC):
    """Port for immutable cold run telemetry persistence (Parquet / object storage)."""

    @abstractmethod
    async def record_orders(
        self, run_id: str, records: Sequence[Union[OrderEvent, Dict[str, Any]]]
    ) -> None:
        """Buffer completed or final-state order records for a run."""

    @abstractmethod
    async def record_tick(self, run_id: str, record: Dict[str, Any]) -> None:
        """Buffer a single 15s tick telemetry summary record."""

    @abstractmethod
    async def record_rider_ticks(
        self, run_id: str, records: Sequence[Union[RiderState, Dict[str, Any]]]
    ) -> None:
        """Buffer rider safety & kinematic telemetry records."""

    @abstractmethod
    async def record_solver_latency(
        self, run_id: str, record: Dict[str, Any]
    ) -> None:
        """Buffer a solver latency observation."""

    @abstractmethod
    async def flush(self, run_id: str) -> Dict[str, str]:
        """Flush all buffered telemetry for run_id and return artifact paths."""

    async def close(self) -> None:
        """Flush or release resources on shutdown."""


@dataclass(frozen=True)
class CityProfile:
    """Immutable city geometry, store topology, and routing metadata."""

    city_id: str = "blr-se"
    name: str = "SE Bengaluru"
    center_lat: float = 12.9279
    center_lon: float = 77.6271
    km_per_deg_lat: float = 111.32
    detour_factor: float = ROAD_DETOUR_FACTOR
    dark_stores: Tuple[Any, ...] = ()
    routing_url: str = ""
    timezone: str = "Asia/Kolkata"
    h3_resolution: int = DEFAULT_H3_RESOLUTION

    @property
    def km_per_deg_lon(self) -> float:
        """Longitudinal km per degree at center_lat."""
        return self.km_per_deg_lat * math.cos(math.radians(self.center_lat))


@dataclass(frozen=True)
class TenantSafetyAndCostConfig:
    """
    Tenant-scoped currency, unit-cost benchmarks, and safety overrides.

    Safety overrides may ONLY tighten guardrails relative to hard legal ceilings
    (<= 28.0 km/h dry, <= 18.0 km/h rain, <= 120.0 min continuous work,
    <= 90.0 min break trigger, <= 118.0 min lookahead cap, >= 15.0 min break,
    batch cap k <= 3 dry / k <= 2 rain).
    """

    tenant_id: str = "default"
    currency_code: str = "INR"
    rider_shift_base_per_hr: float = 100.0
    fuel_running_per_km: float = 4.5
    batch_extra_stop_bonus: float = 12.0
    picker_labor_per_order: float = 9.5
    flex_nudge_credit: float = 10.0
    cancelled_order_loss: float = 45.0
    co2_kg_per_km: float = 0.082
    gross_margin_pct: float = 22.0

    max_speed_dry_kmh: float = MAX_SPEED_DRY_KMH
    max_speed_rain_kmh: float = MAX_SPEED_RAIN_KMH
    operating_speed_dry_kmh: float = OPERATING_SPEED_DRY_KMH
    operating_speed_rain_kmh: float = OPERATING_SPEED_RAIN_KMH
    max_continuous_work_min: float = MAX_CONTINUOUS_WORK_MIN
    mandatory_break_trigger_min: float = MANDATORY_BREAK_TRIGGER_MIN
    trip_safety_lookahead_cap_min: float = TRIP_SAFETY_LOOKAHEAD_CAP_MIN
    mandatory_break_min: float = MANDATORY_BREAK_MIN
    max_batch_dry: int = MAX_BATCH_DRY
    max_batch_rain: int = MAX_BATCH_RAIN
    road_detour_factor: float = ROAD_DETOUR_FACTOR

    def __post_init__(self) -> None:
        normalized_currency = (self.currency_code or "INR").strip().upper() or "INR"
        object.__setattr__(self, "tenant_id", self.tenant_id or "default")
        object.__setattr__(self, "currency_code", normalized_currency)

        object.__setattr__(self, "rider_shift_base_per_hr", max(0.0, float(self.rider_shift_base_per_hr)))
        object.__setattr__(self, "fuel_running_per_km", max(0.0, float(self.fuel_running_per_km)))
        object.__setattr__(self, "batch_extra_stop_bonus", max(0.0, float(self.batch_extra_stop_bonus)))
        object.__setattr__(self, "picker_labor_per_order", max(0.0, float(self.picker_labor_per_order)))
        object.__setattr__(self, "flex_nudge_credit", max(0.0, float(self.flex_nudge_credit)))
        object.__setattr__(self, "cancelled_order_loss", max(0.0, float(self.cancelled_order_loss)))
        object.__setattr__(self, "co2_kg_per_km", max(0.0, float(self.co2_kg_per_km)))
        object.__setattr__(self, "gross_margin_pct", min(100.0, max(0.0, float(self.gross_margin_pct))))

        clamped_dry = min(MAX_SPEED_DRY_KMH, max(4.0, float(self.max_speed_dry_kmh)))
        clamped_rain = min(MAX_SPEED_RAIN_KMH, max(4.0, float(self.max_speed_rain_kmh)))
        clamped_op_dry = min(clamped_dry, max(4.0, float(self.operating_speed_dry_kmh)))
        clamped_op_rain = min(clamped_rain, max(4.0, float(self.operating_speed_rain_kmh)))
        clamped_work = min(MAX_CONTINUOUS_WORK_MIN, max(15.0, float(self.max_continuous_work_min)))
        clamped_trigger = min(
            MANDATORY_BREAK_TRIGGER_MIN,
            clamped_work,
            max(10.0, float(self.mandatory_break_trigger_min)),
        )
        clamped_lookahead = min(
            TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
            clamped_work,
            max(10.0, float(self.trip_safety_lookahead_cap_min)),
        )
        # Stricter rest means at least 15.0 minutes; never allow relaxing below the legal floor.
        clamped_break = max(MANDATORY_BREAK_MIN, float(self.mandatory_break_min))
        clamped_batch_dry = min(MAX_BATCH_DRY, max(1, int(self.max_batch_dry)))
        clamped_batch_rain = min(MAX_BATCH_RAIN, max(1, int(self.max_batch_rain)))
        clamped_detour = max(1.0, float(self.road_detour_factor))

        object.__setattr__(self, "max_speed_dry_kmh", clamped_dry)
        object.__setattr__(self, "max_speed_rain_kmh", clamped_rain)
        object.__setattr__(self, "operating_speed_dry_kmh", clamped_op_dry)
        object.__setattr__(self, "operating_speed_rain_kmh", clamped_op_rain)
        object.__setattr__(self, "max_continuous_work_min", clamped_work)
        object.__setattr__(self, "mandatory_break_trigger_min", clamped_trigger)
        object.__setattr__(self, "trip_safety_lookahead_cap_min", clamped_lookahead)
        object.__setattr__(self, "mandatory_break_min", clamped_break)
        object.__setattr__(self, "max_batch_dry", clamped_batch_dry)
        object.__setattr__(self, "max_batch_rain", clamped_batch_rain)
        object.__setattr__(self, "road_detour_factor", clamped_detour)

    def max_batch_cap(self, is_raining: bool) -> int:
        """Return effective batch cap bounded by legal ceilings (<=3 dry, <=2 rain)."""
        return self.max_batch_rain if is_raining else self.max_batch_dry

    def effective_safety_constants(self) -> SafetyConstants:
        """Materialize clamped SafetyConstants for runtime guardrails."""
        return SafetyConstants(
            max_speed_dry_kmh=self.max_speed_dry_kmh,
            max_speed_rain_kmh=self.max_speed_rain_kmh,
            operating_speed_dry_kmh=self.operating_speed_dry_kmh,
            operating_speed_rain_kmh=self.operating_speed_rain_kmh,
            max_continuous_work_min=self.max_continuous_work_min,
            mandatory_break_trigger_min=self.mandatory_break_trigger_min,
            trip_safety_lookahead_cap_min=self.trip_safety_lookahead_cap_min,
            mandatory_break_min=self.mandatory_break_min,
            max_batch_dry=self.max_batch_dry,
            max_batch_rain=self.max_batch_rain,
            road_detour_factor=self.road_detour_factor,
        )


class CatalogProvider(ABC):
    """Port for SKU metadata, substitution lookup, bulky thresholds, and sku_code mapping."""

    @property
    @abstractmethod
    def bulky_weight_threshold_kg(self) -> float:
        """Weight threshold (kg) above which SKUs are treated as bulky."""

    @abstractmethod
    def get_sku(self, sku_id: str) -> Optional[Any]:
        """Return SKU metadata object for sku_id, or None if unknown."""

    @abstractmethod
    def get_substitutes(self, sku_id: str) -> List[Any]:
        """Return ordered substitute SKU metadata objects."""

    @abstractmethod
    def find_best_substitute(
        self,
        sku_id: str,
        stock_map: Dict[str, int],
        max_weight_kg: Optional[float] = None,
    ) -> Optional[Any]:
        """Return highest-priority in-stock substitute honoring max_weight_kg."""

    @abstractmethod
    def is_bulky(self, sku_id: str) -> bool:
        """Return True if sku_id exceeds bulky_weight_threshold_kg."""

    @abstractmethod
    def default_store_stock(self, store_id: int) -> Dict[str, int]:
        """Return default initial SKU stock ledger for a dark store."""

    @abstractmethod
    def resolve_sku_code(self, sku_id_or_code: Union[int, str]) -> Optional[str]:
        """Map a DB integer sku_id or string sku_code to canonical engine sku_code."""


class CityProfileProvider(ABC):
    """Port supplying city projection constants, dark stores, routing URL, and timezone."""

    @abstractmethod
    def get_profile(self, city_id: Optional[str] = None) -> CityProfile:
        """Return CityProfile for city_id (or the provider's default city)."""

    @abstractmethod
    def get_dark_stores(self, city_id: Optional[str] = None) -> Tuple[Any, ...]:
        """Return canonical dark-store metadata records for city_id."""

    @abstractmethod
    def get_routing_url(self, city_id: Optional[str] = None) -> str:
        """Return routing engine base URL for city_id."""


class DefaultCatalogProvider(CatalogProvider):
    """Default CatalogProvider wrapping SKUGraph with 8.0 kg bulky threshold and sku_code mapping."""

    def __init__(
        self,
        sku_graph: Optional[Any] = None,
        bulky_weight_threshold_kg: Optional[float] = None,
        sku_code_map: Optional[Dict[int, str]] = None,
    ) -> None:
        if sku_graph is None:
            from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG, SKUGraph

            self._sku_graph = SKUGraph()
            default_bulky = BULKY_WEIGHT_THRESHOLD_KG
        else:
            from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG

            self._sku_graph = sku_graph
            default_bulky = BULKY_WEIGHT_THRESHOLD_KG
        self._bulky_weight_threshold_kg = float(
            default_bulky if bulky_weight_threshold_kg is None else bulky_weight_threshold_kg
        )
        self._sku_code_map: Dict[int, str] = {
            int(k): str(v) for k, v in (sku_code_map or {}).items()
        }

    @property
    def sku_graph(self) -> Any:
        """Expose underlying SKUGraph instance for existing engine sub-components."""
        return self._sku_graph

    @property
    def bulky_weight_threshold_kg(self) -> float:
        return self._bulky_weight_threshold_kg

    def get_sku(self, sku_id: str) -> Optional[Any]:
        return self._sku_graph.get_sku(sku_id)

    def get_substitutes(self, sku_id: str) -> List[Any]:
        return self._sku_graph.get_substitutes(sku_id)

    def find_best_substitute(
        self,
        sku_id: str,
        stock_map: Dict[str, int],
        max_weight_kg: Optional[float] = None,
    ) -> Optional[Any]:
        return self._sku_graph.find_best_substitute(
            sku_id=sku_id, stock_map=stock_map, max_weight_kg=max_weight_kg
        )

    def is_bulky(self, sku_id: str) -> bool:
        sku = self._sku_graph.get_sku(sku_id)
        if sku is not None:
            return float(sku.weight_kg) > self._bulky_weight_threshold_kg
        return bool(self._sku_graph.is_bulky(sku_id))

    def default_store_stock(self, store_id: int) -> Dict[str, int]:
        return self._sku_graph.default_store_stock(store_id)

    def resolve_sku_code(self, sku_id_or_code: Union[int, str]) -> Optional[str]:
        if isinstance(sku_id_or_code, bool):
            return None
        if isinstance(sku_id_or_code, int):
            mapped = self._sku_code_map.get(sku_id_or_code)
            if mapped is not None:
                return mapped
            if hasattr(self._sku_graph, "resolve_sku_code"):
                return self._sku_graph.resolve_sku_code(sku_id_or_code)
            return None
        if hasattr(self._sku_graph, "resolve_sku_code"):
            return self._sku_graph.resolve_sku_code(sku_id_or_code)
        code = str(sku_id_or_code).strip()
        return code if self._sku_graph.get_sku(code) is not None else None


class DefaultCityProfileProvider(CityProfileProvider):
    """Default CityProfileProvider supplying canonical SE Bengaluru ('blr-se') profile."""

    def __init__(
        self,
        profile: Optional[CityProfile] = None,
        routing_url: Optional[str] = None,
    ) -> None:
        if profile is not None:
            self._default_profile = profile
        else:
            from engine.shared.geo import (
                BENGALURU_DARK_STORES,
                CLUSTER_CENTER_LAT,
                CLUSTER_CENTER_LON,
                KM_PER_DEG_LAT,
            )

            self._default_profile = CityProfile(
                city_id="blr-se",
                name="SE Bengaluru",
                center_lat=CLUSTER_CENTER_LAT,
                center_lon=CLUSTER_CENTER_LON,
                km_per_deg_lat=KM_PER_DEG_LAT,
                detour_factor=ROAD_DETOUR_FACTOR,
                dark_stores=BENGALURU_DARK_STORES,
                routing_url=(settings.OSRM_BASE_URL if routing_url is None else routing_url).rstrip("/"),
                timezone="Asia/Kolkata",
                h3_resolution=DEFAULT_H3_RESOLUTION,
            )

    def get_profile(self, city_id: Optional[str] = None) -> CityProfile:
        if city_id is not None and city_id != self._default_profile.city_id:
            raise KeyError(f"Unknown city_id={city_id!r} for DefaultCityProfileProvider")
        return self._default_profile

    def get_dark_stores(self, city_id: Optional[str] = None) -> Tuple[Any, ...]:
        return self.get_profile(city_id).dark_stores

    def get_routing_url(self, city_id: Optional[str] = None) -> str:
        return self.get_profile(city_id).routing_url


# ---------------------------------------------------------------------------
# Thread-Safe In-Memory Fallbacks (for offline / unit-test / standalone runs)
# ---------------------------------------------------------------------------
class InMemoryStateStore(StateStore):
    """Thread-safe in-memory StateStore fallback implementing atomic SKU decrements."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._snapshots: Dict[Tuple[str, str], WorldSnapshot] = {}
        self._sku_stock: Dict[Tuple[str, str, int], Dict[str, int]] = {}
        self._rider_geo: Dict[Tuple[str, str], Dict[int, Tuple[float, float]]] = {}
        self._obstacles: Dict[Tuple[str, str], Dict[str, ActiveObstacle]] = {}
        self._h3_speed: Dict[Tuple[str, str], Dict[str, float]] = {}
        self._store_metrics: Dict[Tuple[str, str, int], Dict[str, Any]] = {}
        self._runtime_telemetry: Dict[Tuple[str, str], Dict[str, Any]] = {}

    @staticmethod
    def _scope(session_id: str, tenant_id: str = "default") -> Tuple[str, str]:
        return (tenant_id if tenant_id is not None else "default", session_id if session_id is not None else "")

    async def set_snapshot(
        self,
        session_id: str,
        snapshot: WorldSnapshot,
        tenant_id: str = "default",
    ) -> None:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            self._snapshots[scope] = snapshot.model_copy(deep=True)

    async def get_snapshot(
        self, session_id: str, tenant_id: str = "default"
    ) -> Optional[WorldSnapshot]:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            snap = self._snapshots.get(scope)
            return snap.model_copy(deep=True) if snap is not None else None

    async def set_sku_stock(
        self,
        session_id: str,
        store_id: int,
        stock_map: Dict[str, int],
        tenant_id: str = "default",
    ) -> None:
        t, s = self._scope(session_id, tenant_id)
        with self._lock:
            self._sku_stock[(t, s, store_id)] = {
                str(k): max(0, int(v)) for k, v in stock_map.items()
            }

    async def get_sku_stock(
        self,
        session_id: str,
        store_id: int,
        sku_id: Optional[str] = None,
        tenant_id: str = "default",
    ) -> Dict[str, int]:
        t, s = self._scope(session_id, tenant_id)
        with self._lock:
            store_map = self._sku_stock.get((t, s, store_id), {})
            if sku_id is not None:
                return {sku_id: store_map[sku_id]} if sku_id in store_map else {}
            return dict(store_map)

    async def atomic_decrement_sku(
        self,
        session_id: str,
        store_id: int,
        sku_id: str,
        qty: int = 1,
        tenant_id: str = "default",
    ) -> Tuple[bool, int]:
        if qty <= 0:
            raise ValueError("qty must be positive")
        t, s = self._scope(session_id, tenant_id)
        with self._lock:
            store_map = self._sku_stock.get((t, s, store_id))
            if store_map is None or sku_id not in store_map:
                return (False, 0)
            current = store_map[sku_id]
            if current < qty:
                return (False, current)
            remaining = current - qty
            store_map[sku_id] = remaining
            return (True, remaining)

    async def update_rider_geo(
        self,
        session_id: str,
        rider_id: int,
        lat: float,
        lon: float,
        tenant_id: str = "default",
    ) -> None:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            self._rider_geo.setdefault(scope, {})[rider_id] = (
                float(lat),
                float(lon),
            )

    async def get_nearby_riders(
        self,
        session_id: str,
        lat: float,
        lon: float,
        radius_km: float,
        tenant_id: str = "default",
    ) -> List[Tuple[int, float]]:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            riders = dict(self._rider_geo.get(scope, {}))
        results: List[Tuple[int, float]] = []
        for rider_id, (r_lat, r_lon) in riders.items():
            dist = _haversine_km(lat, lon, r_lat, r_lon)
            if dist <= radius_km:
                results.append((rider_id, dist))
        results.sort(key=lambda item: item[1])
        return results

    async def upsert_obstacle(
        self,
        session_id: str,
        obstacle: ActiveObstacle,
        tenant_id: str = "default",
    ) -> None:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            self._obstacles.setdefault(scope, {})[obstacle.obstacle_id] = (
                obstacle.model_copy(deep=True)
            )

    async def remove_obstacle(
        self,
        session_id: str,
        obstacle_id: str,
        tenant_id: str = "default",
    ) -> bool:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            session_obs = self._obstacles.get(scope, {})
            return session_obs.pop(obstacle_id, None) is not None

    async def list_obstacles(
        self,
        session_id: str,
        active_only: bool = False,
        tenant_id: str = "default",
    ) -> List[ActiveObstacle]:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            items = list(self._obstacles.get(scope, {}).values())
        if active_only:
            items = [obs for obs in items if obs.active]
        return [obs.model_copy(deep=True) for obs in items]

    async def update_h3_speed_mult(
        self,
        session_id: str,
        h3_cell: str,
        mult: float,
        tenant_id: str = "default",
    ) -> None:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            self._h3_speed.setdefault(scope, {})[h3_cell] = float(mult)

    async def get_h3_speed_map(
        self, session_id: str, tenant_id: str = "default"
    ) -> Dict[str, float]:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            return dict(self._h3_speed.get(scope, {}))

    async def update_store_metrics(
        self,
        session_id: str,
        store_id: int,
        metrics: Dict[str, Any],
        tenant_id: str = "default",
    ) -> None:
        t, s = self._scope(session_id, tenant_id)
        with self._lock:
            entry = self._store_metrics.setdefault((t, s, store_id), {})
            entry.update(metrics)

    async def get_store_metrics(
        self,
        session_id: str,
        store_id: int,
        tenant_id: str = "default",
    ) -> Dict[str, Any]:
        t, s = self._scope(session_id, tenant_id)
        with self._lock:
            return dict(self._store_metrics.get((t, s, store_id), {}))

    async def set_engine_runtime_telemetry(
        self,
        session_id: str,
        telemetry: Dict[str, Any],
        tenant_id: str = "default",
    ) -> None:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            self._runtime_telemetry[scope] = copy.deepcopy(telemetry)

    async def get_engine_runtime_telemetry(
        self, session_id: str, tenant_id: str = "default"
    ) -> Dict[str, Any]:
        scope = self._scope(session_id, tenant_id)
        with self._lock:
            return copy.deepcopy(self._runtime_telemetry.get(scope, {}))

    async def delete_session(
        self, session_id: str, tenant_id: str = "default"
    ) -> bool:
        t, s = self._scope(session_id, tenant_id)
        scope = (t, s)
        removed = False
        with self._lock:
            if self._snapshots.pop(scope, None) is not None:
                removed = True
            if self._rider_geo.pop(scope, None) is not None:
                removed = True
            if self._obstacles.pop(scope, None) is not None:
                removed = True
            if self._h3_speed.pop(scope, None) is not None:
                removed = True
            if self._runtime_telemetry.pop(scope, None) is not None:
                removed = True
            sku_keys = [k for k in self._sku_stock if k[0] == t and k[1] == s]
            for key in sku_keys:
                self._sku_stock.pop(key, None)
                removed = True
            metric_keys = [k for k in self._store_metrics if k[0] == t and k[1] == s]
            for key in metric_keys:
                self._store_metrics.pop(key, None)
                removed = True
        return removed


class InMemoryEventBus(EventBus):
    """Thread-safe in-memory Redis Streams-compatible EventBus fallback."""

    def __init__(self, max_len_per_stream: int = 10_000) -> None:
        self._lock = threading.RLock()
        self._max_len = max_len_per_stream
        self._streams: Dict[str, List[Tuple[str, Dict[str, Any]]]] = {}
        self._seq: Dict[str, int] = {}
        self._acked: Dict[Tuple[str, str], set[str]] = {}

    async def publish(
        self, stream: str, payload: Union[BaseModel, Dict[str, Any]]
    ) -> str:
        record = _to_record(payload)
        with self._lock:
            seq = self._seq.get(stream, 0) + 1
            self._seq[stream] = seq
            msg_id = f"{seq}-0"
            entries = self._streams.setdefault(stream, [])
            entries.append((msg_id, record))
            if len(entries) > self._max_len:
                del entries[: len(entries) - self._max_len]
            return msg_id

    async def consume(
        self,
        stream: str,
        last_id: str = "0-0",
        count: int = 100,
        block_ms: Optional[int] = None,
    ) -> List[Tuple[str, Dict[str, Any]]]:
        last_tuple = _parse_stream_id(last_id)
        deadline = (
            time.monotonic() + (block_ms / 1000.0) if block_ms and block_ms > 0 else None
        )
        while True:
            with self._lock:
                entries = self._streams.get(stream, [])
                matched = [
                    (msg_id, dict(data))
                    for msg_id, data in entries
                    if _parse_stream_id(msg_id) > last_tuple
                ]
                if matched or deadline is None or time.monotonic() >= deadline:
                    return matched[:count]
            # Yield briefly without busy-spinning
            import asyncio

            await asyncio.sleep(0.01)

    async def ack(self, stream: str, group: str, msg_id: str) -> None:
        with self._lock:
            self._acked.setdefault((stream, group), set()).add(msg_id)


# ---------------------------------------------------------------------------
# Redis 7 Production Adapters (redis.asyncio + Lua + Redis Streams)
# ---------------------------------------------------------------------------
class RedisStateStore(StateStore):
    """Redis 7 hot StateStore using GEO, HASHes, and Lua atomic SKU decrement."""

    def __init__(
        self,
        redis_url: Optional[str] = None,
        client: Optional[aioredis.Redis] = None,
    ) -> None:
        self._owns_client = client is None
        self._client: aioredis.Redis = client or aioredis.from_url(
            redis_url or settings.REDIS_URL,
            decode_responses=True,
        )
        self._sku_dec_script = self._client.register_script(ATOMIC_SKU_DECREMENT_LUA)

    @staticmethod
    def _scope_prefix(session_id: str, tenant_id: str = "default") -> str:
        """Build collision-free '{tenant_id}:{session_id}' namespace without dropping empty/default."""
        t = tenant_id if tenant_id is not None else "default"
        s = session_id if session_id is not None else ""
        return f"{t}:{s}"

    @staticmethod
    def snapshot_key(session_id: str, tenant_id: str = "default") -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:snapshot"

    @staticmethod
    def riders_geo_key(session_id: str, tenant_id: str = "default") -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:riders:geo"

    @staticmethod
    def sku_stock_key(
        session_id: str, store_id: int, tenant_id: str = "default"
    ) -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:store:{store_id}:sku_stock"

    @staticmethod
    def store_metrics_key(
        session_id: str, store_id: int, tenant_id: str = "default"
    ) -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:store:{store_id}:metrics"

    @staticmethod
    def obstacles_key(session_id: str, tenant_id: str = "default") -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:chaos:obstacles"

    @staticmethod
    def h3_speed_key(session_id: str, tenant_id: str = "default") -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:h3:speed_mult"

    @staticmethod
    def runtime_telemetry_key(session_id: str, tenant_id: str = "default") -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:engine:runtime_telemetry"

    @staticmethod
    def session_keys_index_key(session_id: str, tenant_id: str = "default") -> str:
        return f"{RedisStateStore._scope_prefix(session_id, tenant_id)}:meta:keys"

    async def set_snapshot(
        self,
        session_id: str,
        snapshot: WorldSnapshot,
        tenant_id: str = "default",
    ) -> None:
        await self._client.set(
            self.snapshot_key(session_id, tenant_id), snapshot.model_dump_json()
        )

    async def get_snapshot(
        self, session_id: str, tenant_id: str = "default"
    ) -> Optional[WorldSnapshot]:
        raw = await self._client.get(self.snapshot_key(session_id, tenant_id))
        if raw is None:
            return None
        return WorldSnapshot.model_validate_json(raw)

    async def set_sku_stock(
        self,
        session_id: str,
        store_id: int,
        stock_map: Dict[str, int],
        tenant_id: str = "default",
    ) -> None:
        key = self.sku_stock_key(session_id, store_id, tenant_id)
        idx_key = self.session_keys_index_key(session_id, tenant_id)
        pipe = self._client.pipeline()
        pipe.delete(key)
        if stock_map:
            pipe.hset(
                key,
                mapping={str(k): str(max(0, int(v))) for k, v in stock_map.items()},
            )
            pipe.sadd(idx_key, key)
        await pipe.execute()

    async def get_sku_stock(
        self,
        session_id: str,
        store_id: int,
        sku_id: Optional[str] = None,
        tenant_id: str = "default",
    ) -> Dict[str, int]:
        key = self.sku_stock_key(session_id, store_id, tenant_id)
        if sku_id is not None:
            val = await self._client.hget(key, sku_id)
            return {sku_id: int(val)} if val is not None else {}
        raw = await self._client.hgetall(key)
        return {str(k): int(v) for k, v in raw.items()}

    async def atomic_decrement_sku(
        self,
        session_id: str,
        store_id: int,
        sku_id: str,
        qty: int = 1,
        tenant_id: str = "default",
    ) -> Tuple[bool, int]:
        if qty <= 0:
            raise ValueError("qty must be positive")
        key = self.sku_stock_key(session_id, store_id, tenant_id)
        result = await self._sku_dec_script(keys=[key], args=[sku_id, str(qty)])
        ok = bool(int(result[0]))
        remaining = max(0, int(result[1]))
        return (ok, remaining)

    async def update_rider_geo(
        self,
        session_id: str,
        rider_id: int,
        lat: float,
        lon: float,
        tenant_id: str = "default",
    ) -> None:
        key = self.riders_geo_key(session_id, tenant_id)
        await self._client.geoadd(key, (float(lon), float(lat), str(rider_id)))

    async def get_nearby_riders(
        self,
        session_id: str,
        lat: float,
        lon: float,
        radius_km: float,
        tenant_id: str = "default",
    ) -> List[Tuple[int, float]]:
        key = self.riders_geo_key(session_id, tenant_id)
        matches = await self._client.geosearch(
            key,
            longitude=float(lon),
            latitude=float(lat),
            radius=float(radius_km),
            unit="km",
            withdist=True,
            sort="ASC",
        )
        return [(int(member), float(dist)) for member, dist in matches]

    async def upsert_obstacle(
        self,
        session_id: str,
        obstacle: ActiveObstacle,
        tenant_id: str = "default",
    ) -> None:
        key = self.obstacles_key(session_id, tenant_id)
        await self._client.hset(key, obstacle.obstacle_id, obstacle.model_dump_json())

    async def remove_obstacle(
        self,
        session_id: str,
        obstacle_id: str,
        tenant_id: str = "default",
    ) -> bool:
        key = self.obstacles_key(session_id, tenant_id)
        removed = await self._client.hdel(key, obstacle_id)
        return bool(removed)

    async def list_obstacles(
        self,
        session_id: str,
        active_only: bool = False,
        tenant_id: str = "default",
    ) -> List[ActiveObstacle]:
        key = self.obstacles_key(session_id, tenant_id)
        raw = await self._client.hgetall(key)
        items = [ActiveObstacle.model_validate_json(v) for v in raw.values()]
        if active_only:
            items = [obs for obs in items if obs.active]
        return items

    async def update_h3_speed_mult(
        self,
        session_id: str,
        h3_cell: str,
        mult: float,
        tenant_id: str = "default",
    ) -> None:
        await self._client.hset(
            self.h3_speed_key(session_id, tenant_id), h3_cell, str(float(mult))
        )

    async def get_h3_speed_map(
        self, session_id: str, tenant_id: str = "default"
    ) -> Dict[str, float]:
        raw = await self._client.hgetall(self.h3_speed_key(session_id, tenant_id))
        return {str(k): float(v) for k, v in raw.items()}

    async def update_store_metrics(
        self,
        session_id: str,
        store_id: int,
        metrics: Dict[str, Any],
        tenant_id: str = "default",
    ) -> None:
        key = self.store_metrics_key(session_id, store_id, tenant_id)
        if not metrics:
            return
        idx_key = self.session_keys_index_key(session_id, tenant_id)
        await self._client.hset(
            key,
            mapping={str(k): json.dumps(v) for k, v in metrics.items()},
        )
        await self._client.sadd(idx_key, key)

    async def get_store_metrics(
        self,
        session_id: str,
        store_id: int,
        tenant_id: str = "default",
    ) -> Dict[str, Any]:
        raw = await self._client.hgetall(
            self.store_metrics_key(session_id, store_id, tenant_id)
        )
        parsed: Dict[str, Any] = {}
        for k, v in raw.items():
            try:
                parsed[str(k)] = json.loads(v)
            except (TypeError, json.JSONDecodeError):
                parsed[str(k)] = v
        return parsed

    async def set_engine_runtime_telemetry(
        self,
        session_id: str,
        telemetry: Dict[str, Any],
        tenant_id: str = "default",
    ) -> None:
        key = self.runtime_telemetry_key(session_id, tenant_id)
        await self._client.set(key, json.dumps(telemetry))

    async def get_engine_runtime_telemetry(
        self, session_id: str, tenant_id: str = "default"
    ) -> Dict[str, Any]:
        raw = await self._client.get(self.runtime_telemetry_key(session_id, tenant_id))
        if raw is None:
            return {}
        try:
            parsed = json.loads(raw)
        except (TypeError, json.JSONDecodeError):
            return {}
        return parsed if isinstance(parsed, dict) else {}

    async def delete_session(
        self, session_id: str, tenant_id: str = "default"
    ) -> bool:
        idx_key = self.session_keys_index_key(session_id, tenant_id)
        keys_to_delete: set[str] = {
            self.snapshot_key(session_id, tenant_id),
            self.riders_geo_key(session_id, tenant_id),
            self.obstacles_key(session_id, tenant_id),
            self.h3_speed_key(session_id, tenant_id),
            self.runtime_telemetry_key(session_id, tenant_id),
            idx_key,
        }
        try:
            snap = await self.get_snapshot(session_id, tenant_id)
        except Exception:
            snap = None
        if snap is not None:
            for store in snap.stores:
                keys_to_delete.add(self.sku_stock_key(session_id, store.store_id, tenant_id))
                keys_to_delete.add(self.store_metrics_key(session_id, store.store_id, tenant_id))
        tracked = await self._client.smembers(idx_key)
        if tracked:
            for key in tracked:
                keys_to_delete.add(str(key))
        deleted = await self._client.delete(*sorted(keys_to_delete))
        return bool(deleted)

    async def close(self) -> None:
        if self._owns_client:
            if hasattr(self._client, "aclose"):
                await self._client.aclose()
            else:
                await self._client.close()


class RedisEventBus(EventBus):
    """Redis Streams EventBus using XADD / XREAD / XACK."""

    def __init__(
        self,
        redis_url: Optional[str] = None,
        client: Optional[aioredis.Redis] = None,
        maxlen: int = 50_000,
    ) -> None:
        self._owns_client = client is None
        self._client: aioredis.Redis = client or aioredis.from_url(
            redis_url or settings.REDIS_URL,
            decode_responses=True,
        )
        self._maxlen = maxlen

    async def publish(
        self, stream: str, payload: Union[BaseModel, Dict[str, Any]]
    ) -> str:
        record = _to_record(payload)
        msg_id = await self._client.xadd(
            stream,
            {"data": json.dumps(record)},
            maxlen=self._maxlen,
            approximate=True,
        )
        return str(msg_id)

    async def consume(
        self,
        stream: str,
        last_id: str = "0-0",
        count: int = 100,
        block_ms: Optional[int] = None,
    ) -> List[Tuple[str, Dict[str, Any]]]:
        response = await self._client.xread(
            streams={stream: last_id},
            count=count,
            block=block_ms,
        )
        messages: List[Tuple[str, Dict[str, Any]]] = []
        for _stream_name, entries in response:
            for msg_id, fields in entries:
                raw_data = fields.get("data")
                if raw_data is not None:
                    decoded = json.loads(raw_data)
                else:
                    decoded = dict(fields)
                messages.append((str(msg_id), decoded))
        return messages

    async def ack(self, stream: str, group: str, msg_id: str) -> None:
        await self._client.xack(stream, group, msg_id)

    async def close(self) -> None:
        if self._owns_client:
            if hasattr(self._client, "aclose"):
                await self._client.aclose()
            else:
                await self._client.close()


# ---------------------------------------------------------------------------
# Parquet Cold Telemetry Sink (Immutable Replay & Audit Manifest)
# ---------------------------------------------------------------------------
class ParquetTelemetrySink(TelemetrySink):
    """Thread-safe Parquet sink writing immutable run replays + SHA-256 manifest."""

    def __init__(self, output_dir: Optional[Union[str, Path]] = None) -> None:
        self.output_dir = Path(output_dir or settings.PARQUET_OUTPUT_DIR)
        self._lock = threading.RLock()
        self._orders: Dict[str, List[Dict[str, Any]]] = {}
        self._ticks: Dict[str, List[Dict[str, Any]]] = {}
        self._rider_ticks: Dict[str, List[Dict[str, Any]]] = {}
        self._solver_latencies: Dict[str, List[Dict[str, Any]]] = {}

    async def record_orders(
        self, run_id: str, records: Sequence[Union[OrderEvent, Dict[str, Any]]]
    ) -> None:
        if not records:
            return
        converted = [_to_record(r) for r in records]
        with self._lock:
            self._orders.setdefault(run_id, []).extend(converted)

    async def record_tick(self, run_id: str, record: Dict[str, Any]) -> None:
        with self._lock:
            self._ticks.setdefault(run_id, []).append(dict(record))

    async def record_rider_ticks(
        self, run_id: str, records: Sequence[Union[RiderState, Dict[str, Any]]]
    ) -> None:
        if not records:
            return
        converted = [_to_record(r) for r in records]
        with self._lock:
            self._rider_ticks.setdefault(run_id, []).extend(converted)

    async def record_solver_latency(
        self, run_id: str, record: Dict[str, Any]
    ) -> None:
        with self._lock:
            self._solver_latencies.setdefault(run_id, []).append(dict(record))

    @staticmethod
    def _write_table(path: Path, rows: List[Dict[str, Any]]) -> str:
        """Write rows to Parquet and return the file's SHA-256 hex digest."""
        # Flatten nested dicts/lists cleanly if PyArrow encounters complex objects
        normalized: List[Dict[str, Any]] = []
        for row in rows:
            flat: Dict[str, Any] = {}
            for k, v in row.items():
                if isinstance(v, dict):
                    flat[k] = json.dumps(v, sort_keys=True)
                else:
                    flat[k] = v
            normalized.append(flat)
        table = pa.Table.from_pylist(normalized)
        pq.write_table(table, path, compression="snappy")
        return hashlib.sha256(path.read_bytes()).hexdigest()

    async def flush(self, run_id: str) -> Dict[str, str]:
        with self._lock:
            orders = self._orders.pop(run_id, [])
            ticks = self._ticks.pop(run_id, [])
            rider_ticks = self._rider_ticks.pop(run_id, [])
            latencies = self._solver_latencies.pop(run_id, [])

        run_dir = self.output_dir / run_id
        run_dir.mkdir(parents=True, exist_ok=True)

        written: Dict[str, str] = {}
        checksums: Dict[str, str] = {}
        datasets = [
            ("orders.parquet", orders),
            ("ticks.parquet", ticks),
            ("rider_safety_ticks.parquet", rider_ticks),
            ("solver_latency.parquet", latencies),
        ]
        for filename, rows in datasets:
            if rows:
                target = run_dir / filename
                checksums[filename] = self._write_table(target, rows)
                written[filename] = str(target)

        manifest_path = run_dir / "manifest.json"
        manifest = {
            "run_id": run_id,
            "files": checksums,
            "row_counts": {
                "orders.parquet": len(orders),
                "ticks.parquet": len(ticks),
                "rider_safety_ticks.parquet": len(rider_ticks),
                "solver_latency.parquet": len(latencies),
            },
        }
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        written["manifest.json"] = str(manifest_path)
        return written
