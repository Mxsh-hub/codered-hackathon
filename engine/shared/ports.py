"""Hexagonal ports (ABCs) and infrastructure adapters for PULSE shared substrate."""

from __future__ import annotations

import hashlib
import json
import math
import threading
import time
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import pyarrow as pa
import pyarrow.parquet as pq
import redis.asyncio as aioredis
from pydantic import BaseModel

from engine.shared.config import settings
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
    async def set_snapshot(self, session_id: str, snapshot: WorldSnapshot) -> None:
        """Persist the latest normalized WorldSnapshot for a session."""

    @abstractmethod
    async def get_snapshot(self, session_id: str) -> Optional[WorldSnapshot]:
        """Retrieve the latest WorldSnapshot for a session, or None if absent."""

    @abstractmethod
    async def set_sku_stock(
        self, session_id: str, store_id: int, stock_map: Dict[str, int]
    ) -> None:
        """Initialize or overwrite SKU inventory counts for a dark store."""

    @abstractmethod
    async def get_sku_stock(
        self, session_id: str, store_id: int, sku_id: Optional[str] = None
    ) -> Dict[str, int]:
        """Fetch stock counts for all SKUs or a single SKU at a dark store."""

    @abstractmethod
    async def atomic_decrement_sku(
        self, session_id: str, store_id: int, sku_id: str, qty: int = 1
    ) -> Tuple[bool, int]:
        """Atomically decrement SKU stock if sufficient; return (ok, remaining_qty)."""

    @abstractmethod
    async def update_rider_geo(
        self, session_id: str, rider_id: int, lat: float, lon: float
    ) -> None:
        """Update a rider's WGS84 position in the spatial index."""

    @abstractmethod
    async def get_nearby_riders(
        self, session_id: str, lat: float, lon: float, radius_km: float
    ) -> List[Tuple[int, float]]:
        """Return [(rider_id, distance_km), ...] within radius_km sorted nearest-first."""

    @abstractmethod
    async def upsert_obstacle(self, session_id: str, obstacle: ActiveObstacle) -> None:
        """Insert or update an active obstacle specification."""

    @abstractmethod
    async def remove_obstacle(self, session_id: str, obstacle_id: str) -> bool:
        """Remove an obstacle by ID; return True if removed."""

    @abstractmethod
    async def list_obstacles(
        self, session_id: str, active_only: bool = False
    ) -> List[ActiveObstacle]:
        """List all (or only active) obstacles for a session."""

    @abstractmethod
    async def update_h3_speed_mult(
        self, session_id: str, h3_cell: str, mult: float
    ) -> None:
        """Store observed live speed multiplier for an H3 cell."""

    @abstractmethod
    async def get_h3_speed_map(self, session_id: str) -> Dict[str, float]:
        """Return all observed H3 cell speed multipliers for a session."""

    @abstractmethod
    async def update_store_metrics(
        self, session_id: str, store_id: int, metrics: Dict[str, Any]
    ) -> None:
        """Persist rolling store metrics (queue depth, EWMA residuals, etc.)."""

    @abstractmethod
    async def get_store_metrics(
        self, session_id: str, store_id: int
    ) -> Dict[str, Any]:
        """Read rolling store metrics for a dark store."""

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


# ---------------------------------------------------------------------------
# Thread-Safe In-Memory Fallbacks (for offline / unit-test / standalone runs)
# ---------------------------------------------------------------------------
class InMemoryStateStore(StateStore):
    """Thread-safe in-memory StateStore fallback implementing atomic SKU decrements."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._snapshots: Dict[str, WorldSnapshot] = {}
        self._sku_stock: Dict[Tuple[str, int], Dict[str, int]] = {}
        self._rider_geo: Dict[str, Dict[int, Tuple[float, float]]] = {}
        self._obstacles: Dict[str, Dict[str, ActiveObstacle]] = {}
        self._h3_speed: Dict[str, Dict[str, float]] = {}
        self._store_metrics: Dict[Tuple[str, int], Dict[str, Any]] = {}

    async def set_snapshot(self, session_id: str, snapshot: WorldSnapshot) -> None:
        with self._lock:
            self._snapshots[session_id] = snapshot.model_copy(deep=True)

    async def get_snapshot(self, session_id: str) -> Optional[WorldSnapshot]:
        with self._lock:
            snap = self._snapshots.get(session_id)
            return snap.model_copy(deep=True) if snap is not None else None

    async def set_sku_stock(
        self, session_id: str, store_id: int, stock_map: Dict[str, int]
    ) -> None:
        with self._lock:
            self._sku_stock[(session_id, store_id)] = {
                str(k): max(0, int(v)) for k, v in stock_map.items()
            }

    async def get_sku_stock(
        self, session_id: str, store_id: int, sku_id: Optional[str] = None
    ) -> Dict[str, int]:
        with self._lock:
            store_map = self._sku_stock.get((session_id, store_id), {})
            if sku_id is not None:
                return {sku_id: store_map[sku_id]} if sku_id in store_map else {}
            return dict(store_map)

    async def atomic_decrement_sku(
        self, session_id: str, store_id: int, sku_id: str, qty: int = 1
    ) -> Tuple[bool, int]:
        if qty <= 0:
            raise ValueError("qty must be positive")
        with self._lock:
            store_map = self._sku_stock.get((session_id, store_id))
            if store_map is None or sku_id not in store_map:
                return (False, 0)
            current = store_map[sku_id]
            if current < qty:
                return (False, current)
            remaining = current - qty
            store_map[sku_id] = remaining
            return (True, remaining)

    async def update_rider_geo(
        self, session_id: str, rider_id: int, lat: float, lon: float
    ) -> None:
        with self._lock:
            self._rider_geo.setdefault(session_id, {})[rider_id] = (
                float(lat),
                float(lon),
            )

    async def get_nearby_riders(
        self, session_id: str, lat: float, lon: float, radius_km: float
    ) -> List[Tuple[int, float]]:
        with self._lock:
            riders = dict(self._rider_geo.get(session_id, {}))
        results: List[Tuple[int, float]] = []
        for rider_id, (r_lat, r_lon) in riders.items():
            dist = _haversine_km(lat, lon, r_lat, r_lon)
            if dist <= radius_km:
                results.append((rider_id, dist))
        results.sort(key=lambda item: item[1])
        return results

    async def upsert_obstacle(self, session_id: str, obstacle: ActiveObstacle) -> None:
        with self._lock:
            self._obstacles.setdefault(session_id, {})[obstacle.obstacle_id] = (
                obstacle.model_copy(deep=True)
            )

    async def remove_obstacle(self, session_id: str, obstacle_id: str) -> bool:
        with self._lock:
            session_obs = self._obstacles.get(session_id, {})
            return session_obs.pop(obstacle_id, None) is not None

    async def list_obstacles(
        self, session_id: str, active_only: bool = False
    ) -> List[ActiveObstacle]:
        with self._lock:
            items = list(self._obstacles.get(session_id, {}).values())
        if active_only:
            items = [obs for obs in items if obs.active]
        return [obs.model_copy(deep=True) for obs in items]

    async def update_h3_speed_mult(
        self, session_id: str, h3_cell: str, mult: float
    ) -> None:
        with self._lock:
            self._h3_speed.setdefault(session_id, {})[h3_cell] = float(mult)

    async def get_h3_speed_map(self, session_id: str) -> Dict[str, float]:
        with self._lock:
            return dict(self._h3_speed.get(session_id, {}))

    async def update_store_metrics(
        self, session_id: str, store_id: int, metrics: Dict[str, Any]
    ) -> None:
        with self._lock:
            entry = self._store_metrics.setdefault((session_id, store_id), {})
            entry.update(metrics)

    async def get_store_metrics(
        self, session_id: str, store_id: int
    ) -> Dict[str, Any]:
        with self._lock:
            return dict(self._store_metrics.get((session_id, store_id), {}))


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
    def snapshot_key(session_id: str) -> str:
        return f"snapshot:{session_id}"

    @staticmethod
    def riders_geo_key(session_id: str) -> str:
        return f"riders:geo:{session_id}"

    @staticmethod
    def sku_stock_key(session_id: str, store_id: int) -> str:
        if session_id in ("", "default"):
            return f"store:{store_id}:sku_stock"
        return f"store:{session_id}:{store_id}:sku_stock"

    @staticmethod
    def store_metrics_key(session_id: str, store_id: int) -> str:
        if session_id in ("", "default"):
            return f"store:{store_id}:metrics"
        return f"store:{session_id}:{store_id}:metrics"

    @staticmethod
    def obstacles_key(session_id: str) -> str:
        return f"chaos:{session_id}:obstacles"

    @staticmethod
    def h3_speed_key(session_id: str) -> str:
        return f"h3:{session_id}:speed_mult"

    async def set_snapshot(self, session_id: str, snapshot: WorldSnapshot) -> None:
        await self._client.set(self.snapshot_key(session_id), snapshot.model_dump_json())

    async def get_snapshot(self, session_id: str) -> Optional[WorldSnapshot]:
        raw = await self._client.get(self.snapshot_key(session_id))
        if raw is None:
            return None
        return WorldSnapshot.model_validate_json(raw)

    async def set_sku_stock(
        self, session_id: str, store_id: int, stock_map: Dict[str, int]
    ) -> None:
        key = self.sku_stock_key(session_id, store_id)
        pipe = self._client.pipeline()
        pipe.delete(key)
        if stock_map:
            pipe.hset(
                key,
                mapping={str(k): str(max(0, int(v))) for k, v in stock_map.items()},
            )
        await pipe.execute()

    async def get_sku_stock(
        self, session_id: str, store_id: int, sku_id: Optional[str] = None
    ) -> Dict[str, int]:
        key = self.sku_stock_key(session_id, store_id)
        if sku_id is not None:
            val = await self._client.hget(key, sku_id)
            return {sku_id: int(val)} if val is not None else {}
        raw = await self._client.hgetall(key)
        return {str(k): int(v) for k, v in raw.items()}

    async def atomic_decrement_sku(
        self, session_id: str, store_id: int, sku_id: str, qty: int = 1
    ) -> Tuple[bool, int]:
        if qty <= 0:
            raise ValueError("qty must be positive")
        key = self.sku_stock_key(session_id, store_id)
        result = await self._sku_dec_script(keys=[key], args=[sku_id, str(qty)])
        ok = bool(int(result[0]))
        remaining = max(0, int(result[1]))
        return (ok, remaining)

    async def update_rider_geo(
        self, session_id: str, rider_id: int, lat: float, lon: float
    ) -> None:
        key = self.riders_geo_key(session_id)
        await self._client.geoadd(key, (float(lon), float(lat), str(rider_id)))

    async def get_nearby_riders(
        self, session_id: str, lat: float, lon: float, radius_km: float
    ) -> List[Tuple[int, float]]:
        key = self.riders_geo_key(session_id)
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

    async def upsert_obstacle(self, session_id: str, obstacle: ActiveObstacle) -> None:
        key = self.obstacles_key(session_id)
        await self._client.hset(key, obstacle.obstacle_id, obstacle.model_dump_json())

    async def remove_obstacle(self, session_id: str, obstacle_id: str) -> bool:
        key = self.obstacles_key(session_id)
        removed = await self._client.hdel(key, obstacle_id)
        return bool(removed)

    async def list_obstacles(
        self, session_id: str, active_only: bool = False
    ) -> List[ActiveObstacle]:
        key = self.obstacles_key(session_id)
        raw = await self._client.hgetall(key)
        items = [ActiveObstacle.model_validate_json(v) for v in raw.values()]
        if active_only:
            items = [obs for obs in items if obs.active]
        return items

    async def update_h3_speed_mult(
        self, session_id: str, h3_cell: str, mult: float
    ) -> None:
        await self._client.hset(self.h3_speed_key(session_id), h3_cell, str(float(mult)))

    async def get_h3_speed_map(self, session_id: str) -> Dict[str, float]:
        raw = await self._client.hgetall(self.h3_speed_key(session_id))
        return {str(k): float(v) for k, v in raw.items()}

    async def update_store_metrics(
        self, session_id: str, store_id: int, metrics: Dict[str, Any]
    ) -> None:
        key = self.store_metrics_key(session_id, store_id)
        if not metrics:
            return
        await self._client.hset(
            key,
            mapping={str(k): json.dumps(v) for k, v in metrics.items()},
        )

    async def get_store_metrics(
        self, session_id: str, store_id: int
    ) -> Dict[str, Any]:
        raw = await self._client.hgetall(self.store_metrics_key(session_id, store_id))
        parsed: Dict[str, Any] = {}
        for k, v in raw.items():
            try:
                parsed[str(k)] = json.loads(v)
            except (TypeError, json.JSONDecodeError):
                parsed[str(k)] = v
        return parsed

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
