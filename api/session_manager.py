"""Session manager, WebSocket fan-out, chaos studio, and benchmark orchestrator."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Coroutine, Dict, List, Optional, Set, Tuple, Union
from uuid import UUID

import httpx
import redis.asyncio as aioredis
from fastapi import WebSocket

from api.schemas import (
    BenchmarkRunRequest,
    BenchmarkScorecardResponse,
    ChaosPresetResponse,
    CheckoutQuoteRequest,
    CheckoutQuoteResponse,
    CreateEngineSessionRequest,
    DecomposedStagesSchema,
    DisruptionToggleRequest,
    DisruptionToggleResponse,
    FlexSlotNudgeSchema,
    ObstacleCreateRequest,
    ObstacleListResponse,
    ObstaclePatchRequest,
    ObstacleResponse,
    OperatorOverrideRequest,
    OperatorOverrideResponse,
    OpsWsSnapshot,
    OrderTrackResponse,
    PlaceOrderRequest,
    PlaceOrderResponse,
    PlaybackState,
    RiderTelemetryRequest,
    RiderTelemetryResponse,
    ScenarioBenchmarkResult,
    SessionSummaryResponse,
    StockoutSwapItem,
    StoreInventoryUpdateRequest,
    StoreInventoryUpdateResponse,
    WsAlertItem,
    WsHourlyBucket,
    WsKpiSummary,
    WsOrderSummary,
    WsRiderLeg,
    WsRiderSummary,
    WsStoreSummary,
)
from db.pulse_db.models import (
    BenchmarkJobCreate,
    EngineSessionCreate,
    ObstacleCreate,
    OrderCreate,
    SimulationRunCreate,
)
from db.pulse_db.pool import get_pool
from db.pulse_db.repositories import (
    benchmarks as benchmarks_repo,
    chaos as chaos_repo,
    orders as orders_repo,
    runs as runs_repo,
    sessions as sessions_repo,
)
from engine.core.pulse_engine import PulseCoreEngine
from engine.core.sku_graph import SKUGraph
from engine.evaluation.kpi import SimulationKPIs, compute_kpis
from engine.evaluation.safety_audit import export_run_artifacts, verify_safety_audit
from engine.shared.config import settings
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    DispatchPlan,
    DomainEvent,
    DomainEventType,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    latlon_to_local_km,
    local_km_to_h3,
    local_km_to_latlon,
)
from engine.shared.ports import (
    STREAM_DISRUPTIONS,
    STREAM_ORDERS,
    STREAM_TICKS,
    EventBus,
    InMemoryEventBus,
    InMemoryStateStore,
    RedisEventBus,
    RedisStateStore,
    StateStore,
)
from engine.simulator.lockstep import DualLockstepController
from engine.simulator.twin import ScenarioLoader
from engine.world.obstacles import CHAOS_PRESETS, ObstacleOrchestrator

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Domain Exceptions (mapped to clean HTTP status codes by routes)
# ---------------------------------------------------------------------------
class GatewayNotFoundError(KeyError):
    """Base error raised when a requested session, order, obstacle, or job is missing."""


class SessionNotFoundError(GatewayNotFoundError):
    """Raised when an engine session ID is unknown or already deleted."""


class OrderNotFoundError(GatewayNotFoundError):
    """Raised when an order ID cannot be found in active or completed ledgers."""


class ObstacleNotFoundError(GatewayNotFoundError):
    """Raised when an obstacle ID does not exist in the target session."""


class JobNotFoundError(GatewayNotFoundError):
    """Raised when a benchmark job ID does not exist."""


@dataclass
class ManagedSession:
    """In-memory gateway record wrapping a DualLockstepController and WS state."""

    session_id: str
    controller: DualLockstepController
    mode: RuntimeMode
    scenario_id: str
    seed: int
    tenant_id: str = "default"
    async_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    playback: PlaybackState = field(default_factory=PlaybackState)
    subscribers: Set[WebSocket] = field(default_factory=set)
    ticker_task: Optional[asyncio.Task[None]] = None
    manually_paused: bool = False
    disruption_obstacle_ids: Dict[str, List[str]] = field(default_factory=dict)
    alerts: List[WsAlertItem] = field(default_factory=list)
    last_solver_latency_ms: float = 0.0
    last_plan: Optional[DispatchPlan] = None
    live_orders: Dict[int, OrderEvent] = field(default_factory=dict)
    order_swaps: Dict[int, List[StockoutSwapItem]] = field(default_factory=dict)
    checkouts: Dict[str, Tuple[str, int]] = field(default_factory=dict)
    checkout_eta: Dict[int, float] = field(default_factory=dict)
    playback_error: Optional[str] = None
    business_id: Optional[str] = None

    def pending_checkout(self) -> bool:
        """Keep time advancing while a shopper is waiting, even without an Ops socket."""
        twin = self.controller.pulse_twin
        return bool(twin and self.checkout_eta and any(
            order.order_id in self.checkout_eta for order in twin.active_orders
        ))


# ---------------------------------------------------------------------------
# Internal Helpers
# ---------------------------------------------------------------------------
def _utc_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat()


async def _probe_redis(redis_url: str) -> Optional[aioredis.Redis]:
    """Probe Redis connectivity with short timeout; return client or None."""
    try:
        client = aioredis.from_url(
            redis_url,
            decode_responses=True,
            socket_connect_timeout=0.35,
            socket_timeout=0.35,
        )
        await client.ping()
        return client
    except Exception:
        return None


def _kpi_summary_from_twin(twin: Any) -> WsKpiSummary:
    """Compute a full WsKpiSummary from a SimPyWorldTwin."""
    kpis: SimulationKPIs = compute_kpis(twin)
    breakdown = (
        {k: float(v) for k, v in kpis.cost_breakdown.model_dump(mode="json").items()}
        if kpis.cost_breakdown is not None
        else {}
    )
    hourly = [
        WsHourlyBucket(
            hour=int(h.hour),
            label=str(h.label),
            orders=int(h.orders),
            avg_delivery_min=float(h.avg_delivery_min),
            sla_pct=float(h.sla_pct),
            max_backlog=int(h.max_backlog),
            is_rain_hour=bool(h.is_rain_hour),
        )
        for h in (kpis.hourly or [])
    ]
    return WsKpiSummary(
        sla_pct=kpis.within_sla_pct,
        avg_deliv_min=kpis.avg_delivery_min,
        eta_mae_min=kpis.eta_mae_min,
        cost_inr=kpis.cost_per_order_inr,
        backlog=kpis.active_backlog,
        completed=kpis.completed_orders,
        cancelled=kpis.cancelled_orders,
        p90_deliv_min=kpis.p90_delivery_min,
        safety_compliant=kpis.safety_compliant,
        total_placed=kpis.total_placed,
        max_backlog=kpis.max_backlog,
        strict_10min_pct=kpis.strict_10min_pct,
        peak_avg_delivery_min=kpis.peak_avg_delivery_min,
        rain_avg_delivery_min=kpis.rain_avg_delivery_min,
        rain_sla_pct=kpis.rain_sla_pct,
        km_per_order=kpis.km_per_order,
        orders_per_rider_hour=kpis.orders_per_rider_hour,
        avg_batch_size=kpis.avg_batch_size,
        rain_avg_batch_size=kpis.rain_avg_batch_size,
        substituted_count=kpis.substituted_count,
        failover_count=kpis.failover_count,
        flex_nudged_count=kpis.flex_nudged_count,
        gini_fairness=kpis.gini_fairness,
        max_consec_work_min=kpis.max_consec_work_min,
        mandatory_breaks_enforced=kpis.mandatory_breaks_enforced,
        max_speed_dry_kmh=kpis.max_speed_dry_kmh,
        max_speed_rain_kmh=kpis.max_speed_rain_kmh,
        p50_decision_ms=kpis.p50_decision_ms,
        p99_decision_ms=kpis.p99_decision_ms,
        cost_breakdown=breakdown,
        hourly=hourly,
    )


def _kpi_summary_from_snapshot(snap: WorldSnapshot) -> WsKpiSummary:
    """Build a fallback WsKpiSummary from a LIVE WorldSnapshot without twin history."""
    active_orders = [
        o
        for o in snap.active_orders
        if o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
    ]
    completed = [o for o in snap.active_orders if o.status == OrderStatus.DELIVERED]
    cancelled = [
        o for o in snap.active_orders if o.status == OrderStatus.CANCELLED_STOCKOUT
    ]
    max_consec = max((float(r.consec_work_min) for r in snap.riders), default=0.0)
    return WsKpiSummary(
        sla_pct=100.0,
        avg_deliv_min=0.0,
        eta_mae_min=0.0,
        cost_inr=0.0,
        backlog=len(active_orders),
        completed=len(completed),
        cancelled=len(cancelled),
        p90_deliv_min=0.0,
        safety_compliant=max_consec <= 120.0,
        total_placed=len(snap.active_orders),
        max_backlog=len(active_orders),
        max_consec_work_min=round(max_consec, 2),
    )


def _order_to_ws_summary(order: OrderEvent) -> WsOrderSummary:
    """Convert an engine OrderEvent into a compact WsOrderSummary for WebSocket streaming."""
    if order.lat is not None and order.lon is not None:
        lat_val, lon_val = float(order.lat), float(order.lon)
    else:
        lat_val, lon_val = local_km_to_latlon(order.x_km, order.z_km)
    return WsOrderSummary(
        id=int(order.order_id),
        order_id=int(order.order_id),
        placed_min=round(float(order.placed_min), 3),
        x_km=round(float(order.x_km), 4),
        z_km=round(float(order.z_km), 4),
        lat=round(lat_val, 6),
        lon=round(lon_val, 6),
        assigned_store_id=order.assigned_store_id,
        nearest_store_id=int(order.nearest_store_id),
        item_count=int(order.item_count),
        basket_value_inr=round(float(order.basket_value_inr), 2),
        promised_sla_min=float(order.promised_sla_min),
        predicted_eta_min=round(float(order.predicted_eta_min or order.promised_sla_min), 2),
        status=order.status.value,
        pick_start_min=order.pick_start_min,
        packed_min=order.packed_min,
        assigned_min=order.assigned_min,
        pickup_min=order.pickup_min,
        delivered_min=order.delivered_min,
        rider_id=order.rider_id,
        batch_size=int(order.batch_size),
        was_substituted=bool(order.was_substituted),
        was_failover_store=bool(order.was_failover_store),
        was_flex_nudged=bool(order.was_flex_nudged),
        nudge_credit_inr=float(order.nudge_credit_inr),
        is_customer_injected=bool(order.is_customer_injected),
        customer_label=order.customer_label,
        sku_ids=list(order.sku_ids),
    )


def _obstacle_to_response(session_id: str, obs: ActiveObstacle) -> ObstacleResponse:
    """Convert engine ActiveObstacle into API ObstacleResponse."""
    return ObstacleResponse(
        session_id=session_id,
        obstacle_id=obs.obstacle_id,
        obstacle_type=obs.obstacle_type,
        severity=float(obs.severity),
        start_min=float(obs.start_min),
        end_min=float(obs.end_min) if obs.end_min is not None else None,
        params=dict(obs.params),
        active=bool(obs.active),
        created_by=str(obs.created_by),
    )


def _build_alerts_from_snapshot(
    snap: WorldSnapshot,
    session: ManagedSession,
) -> List[WsAlertItem]:
    """Synthesize structured operational alerts from snapshot state and obstacles."""
    alerts: List[WsAlertItem] = []
    clock = snap.clock
    if snap.regime == OperationalRegime.CRISIS_OVERLOAD:
        alerts.append(
            WsAlertItem(
                ts=clock,
                severity="CRITICAL",
                code="CRISIS_OVERLOAD",
                msg="Graceful crisis degradation active: expanded failover radius and bulky SKU throttling",
            )
        )
    elif snap.is_raining:
        alerts.append(
            WsAlertItem(
                ts=clock,
                severity="HIGH",
                code="WEATHER_STORM",
                msg=(
                    f"Rain cap enforced at {snap.rain_speed_cap_kmh or 16.0:.1f} km/h "
                    "with micro-batch cap k<=2"
                ),
            )
        )

    for store in snap.stores:
        if store.shutdown_active:
            alerts.append(
                WsAlertItem(
                    ts=clock,
                    severity="CRITICAL",
                    code="STORE_SHUTDOWN",
                    msg=f"{store.name} shutdown active: {store.orders_diverted_out} orders failed over",
                )
            )
        elif store.stockout_active:
            alerts.append(
                WsAlertItem(
                    ts=clock,
                    severity="HIGH",
                    code="STORE_STOCKOUT",
                    msg=(
                        f"{store.name} stockout: {store.orders_substituted} swaps + "
                        f"{store.orders_diverted_out} failovers active "
                        f"({store.orders_cancelled} cancels)"
                    ),
                )
            )

    if snap.fleet_drop_active:
        alerts.append(
            WsAlertItem(
                ts=clock,
                severity="HIGH",
                code="FLEET_SHORTAGE",
                msg="Fleet shortage active: lookahead widening and flex-slot nudges enabled",
            )
        )

    for recent in session.alerts[-5:]:
        alerts.append(recent)
    return alerts[:15]


def _parse_playback_frame(raw_text: str) -> Dict[str, Any]:
    """Parse an incoming WebSocket playback control frame into normalized dict."""
    stripped = raw_text.strip()
    if not stripped:
        return {"action": "noop"}
    if not stripped.startswith("{"):
        token = stripped.lower()
        if token in ("pause", "play", "step", "ping"):
            return {"action": token}
        if token.endswith("x") and token[:-1].replace(".", "", 1).isdigit():
            return {"action": "set_speed", "speed": float(token[:-1])}
        return {"action": "noop"}

    data = json.loads(stripped)
    if not isinstance(data, dict):
        return {"action": "noop"}

    action = str(data.get("action") or data.get("type") or data.get("command") or "").lower()
    if not action and "speed" in data:
        action = "set_speed"

    speed_val = data.get("speed")
    if isinstance(speed_val, str) and speed_val.lower().endswith("x"):
        speed_val = float(speed_val[:-1])
    elif speed_val is not None:
        speed_val = float(speed_val)

    return {
        "action": action,
        "speed": speed_val,
        "ticks": int(data.get("ticks", 1)),
        "target_min": data.get("target_min"),
        "preserve_obstacles": bool(data.get("preserve_obstacles", True)),
    }


# ---------------------------------------------------------------------------
# Gateway Session Manager
# ---------------------------------------------------------------------------
class GatewaySessionManager:
    """Thread/async-safe orchestrator for gateway sessions, WS fan-out, and jobs."""

    def __init__(
        self,
        state_store: Optional[StateStore] = None,
        event_bus: Optional[EventBus] = None,
        core_engine_url: Optional[str] = None,
        parquet_dir: Optional[Union[str, Path]] = None,
        core_http_client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        """Initialize session registry, storage ports, and async Port 8001 client."""
        self.core_engine_url: str = (core_engine_url or settings.CORE_ENGINE_URL).rstrip("/")
        self._explicit_state_store: bool = state_store is not None
        self._explicit_event_bus: bool = event_bus is not None
        self.state_store: StateStore = state_store or InMemoryStateStore()
        self.event_bus: EventBus = event_bus or InMemoryEventBus()
        self._redis_client: Optional[aioredis.Redis] = None
        self._owns_async_http: bool = core_http_client is None
        self._async_http: Optional[httpx.AsyncClient] = core_http_client
        self._parquet_dir: Path = Path(parquet_dir or settings.PARQUET_OUTPUT_DIR)

        self._sku_graph: SKUGraph = SKUGraph(seed=settings.DEFAULT_SCENARIO_SEED)
        self._readonly_engine: Optional[PulseCoreEngine] = None
        self._registry_lock = threading.RLock()
        self._sessions: Dict[str, ManagedSession] = {}
        self.checkout_lock = asyncio.Lock()
        self._default_session_id: Optional[str] = None
        self._order_session_map: Dict[int, str] = {}
        self._next_live_order_id: int = 95001

        self._benchmark_jobs: Dict[str, BenchmarkScorecardResponse] = {}
        self._benchmark_tasks: Dict[str, asyncio.Task[None]] = {}
        self._db_bg_tasks: Set[asyncio.Task[Any]] = set()

    def _db_pool_active(self) -> bool:
        """Return True if the global asyncpg pool is initialized."""
        try:
            get_pool()
            return True
        except RuntimeError:
            return False

    @staticmethod
    def _to_uuid(value: str) -> UUID:
        """Parse a UUID string or derive a deterministic UUIDv5."""
        try:
            return UUID(str(value))
        except (ValueError, TypeError):
            return uuid.uuid5(uuid.NAMESPACE_DNS, str(value))

    def _spawn_db_task(self, coro: Coroutine[Any, Any, Any], label: str) -> None:
        """Schedule non-blocking background DB persistence; never blocks hot path."""
        if not self._db_pool_active():
            coro.close()
            return

        async def _runner() -> None:
            """Execute coroutine in background and suppress non-fatal DB errors."""
            try:
                await coro
            except Exception as exc:
                logger.debug("Background DB persistence (%s) failed: %s", label, exc)

        try:
            task = asyncio.create_task(_runner())
            self._db_bg_tasks.add(task)
            task.add_done_callback(self._db_bg_tasks.discard)
        except RuntimeError:
            coro.close()

    async def startup(self) -> None:
        """Probe Redis fallback and initialize keep-alive AsyncClient to Port 8001."""
        if not self._explicit_state_store or not self._explicit_event_bus:
            client = await _probe_redis(settings.REDIS_URL)
            if client is not None:
                self._redis_client = client
                if not self._explicit_state_store:
                    self.state_store = RedisStateStore(client=client)
                if not self._explicit_event_bus:
                    self.event_bus = RedisEventBus(client=client)

        if self._async_http is None:
            self._async_http = httpx.AsyncClient(
                base_url=self.core_engine_url,
                timeout=10.0,
                limits=httpx.Limits(max_connections=40, max_keepalive_connections=20),
            )

    async def shutdown(self) -> None:
        """Cancel playback/benchmark tasks and release sessions, HTTP, and Redis ports."""
        with self._registry_lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
            self._default_session_id = None
            bench_tasks = list(self._benchmark_tasks.values())
            self._benchmark_tasks.clear()

        for session in sessions:
            if session.ticker_task is not None and not session.ticker_task.done():
                session.ticker_task.cancel()
                try:
                    await session.ticker_task
                except asyncio.CancelledError:
                    pass
            for ws in list(session.subscribers):
                try:
                    await ws.close()
                except Exception:
                    pass
            session.subscribers.clear()
            await asyncio.to_thread(session.controller.close)

        for task in bench_tasks:
            if not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

        for task in list(self._db_bg_tasks):
            if not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        self._db_bg_tasks.clear()

        if self._owns_async_http and self._async_http is not None:
            await self._async_http.aclose()
            self._async_http = None

        if not self._explicit_state_store:
            await self.state_store.close()
        if not self._explicit_event_bus:
            await self.event_bus.close()
        if self._redis_client is not None:
            if hasattr(self._redis_client, "aclose"):
                await self._redis_client.aclose()
            else:
                await self._redis_client.close()
            self._redis_client = None

    def _ensure_http_client(self) -> httpx.AsyncClient:
        """Lazily create persistent httpx.AsyncClient if called before lifespan startup."""
        if self._async_http is None:
            self._async_http = httpx.AsyncClient(
                base_url=self.core_engine_url,
                timeout=10.0,
                limits=httpx.Limits(max_connections=40, max_keepalive_connections=20),
            )
            self._owns_async_http = True
        return self._async_http

    def _get_session(
        self,
        session_id: str,
        tenant_id: Optional[str] = None,
    ) -> ManagedSession:
        """Lookup active ManagedSession by ID and optional tenant ownership."""
        with self._registry_lock:
            session = self._sessions.get(session_id)
        if session is None or (tenant_id is not None and session.tenant_id != tenant_id):
            raise SessionNotFoundError(f"Session '{session_id}' not found")
        return session

    def _resolve_existing_session(
        self,
        session_id: Optional[str] = None,
        tenant_id: Optional[str] = None,
    ) -> Optional[ManagedSession]:
        """Return matching active session without ever creating a new session."""
        with self._registry_lock:
            if session_id is not None:
                session = self._sessions.get(session_id)
                if session is None:
                    return None
                if tenant_id is not None and session.tenant_id != tenant_id:
                    return None
                return session

            if self._default_session_id and self._default_session_id in self._sessions:
                default_sess = self._sessions[self._default_session_id]
                if tenant_id is None or default_sess.tenant_id == tenant_id:
                    return default_sess

            for cand in self._sessions.values():
                if tenant_id is None or cand.tenant_id == tenant_id:
                    return cand
        return None

    def _get_readonly_engine(self) -> PulseCoreEngine:
        """Lazily create a stateless PulseCoreEngine for read-only checkout quotes."""
        if self._readonly_engine is None:
            self._readonly_engine = PulseCoreEngine(sku_graph=self._sku_graph)
        return self._readonly_engine

    def _stateless_quote_checkout(
        self,
        req: CheckoutQuoteRequest,
        t0: float,
    ) -> CheckoutQuoteResponse:
        """Compute a stateless read-only quote against canonical stores with no session mutation."""
        if req.x_km is not None and req.z_km is not None:
            x_km, z_km = float(req.x_km), float(req.z_km)
            lat, lon = local_km_to_latlon(x_km, z_km)
        elif req.lat is not None and req.lon is not None:
            lat, lon = float(req.lat), float(req.lon)
            x_km, z_km = latlon_to_local_km(lat, lon)
        else:
            x_km, z_km = 0.0, 0.0
            lat, lon = local_km_to_latlon(0.0, 0.0)

        stores = [
            DarkStoreState(
                store_id=cfg.store_id,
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
            for cfg in BENGALURU_DARK_STORES
        ]
        nearest_store_id = min(
            stores, key=lambda s: math.hypot(x_km - s.x_km, z_km - s.z_km)
        ).store_id
        sku_ids = list(req.sku_ids)
        weight_kg = (
            float(req.basket_weight_kg)
            if req.basket_weight_kg is not None
            else round(
                max(
                    0.2,
                    sum(
                        (s.weight_kg if (s := self._sku_graph.get_sku(sid)) else 0.5)
                        for sid in sku_ids
                    ),
                ),
                3,
            )
        )
        order = OrderEvent(
            order_id=0,
            placed_min=0.0,
            x_km=x_km,
            z_km=z_km,
            lat=lat,
            lon=lon,
            h3_cell=local_km_to_h3(x_km, z_km),
            nearest_store_id=nearest_store_id,
            sku_ids=sku_ids,
            item_count=req.item_count or max(1, len(sku_ids)),
            basket_value_inr=req.basket_value_inr,
            basket_weight_kg=weight_kg,
            is_gated_society=req.is_gated_society,
            accepts_substitution=req.accepts_substitution,
            promised_sla_min=req.promised_sla_min,
        )
        snapshot = WorldSnapshot(
            session_id="stateless",
            runtime_mode=RuntimeMode.LIVE,
            sim_min=0.0,
            clock="07:00:00",
            stores=stores,
        )
        details = self._get_readonly_engine().quote_checkout_with_details(
            order=order,
            snapshot=snapshot,
            use_routing_provider=req.use_routing_provider,
        )
        store_id = details.routing.store_id if details.routing.store_id >= 0 else nearest_store_id
        store_name = next((s.name for s in stores if s.store_id == store_id), "")
        swaps = self._build_swap_items(details.substitutions_applied)
        nudge: Optional[FlexSlotNudgeSchema] = None
        if details.eta.flex_nudge_available:
            extra_min = int(details.flex_nudge_extra_min or 6)
            credit_inr = float(details.flex_nudge_credit_inr or 10.0)
            nudge = FlexSlotNudgeSchema(
                available=True,
                extra_min=extra_min,
                credit_inr=credit_inr,
                label=f"+{extra_min} min flexible delivery (+Rs {credit_inr:.0f} credit)",
            )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return CheckoutQuoteResponse(
            session_id=None,
            store_id=store_id,
            store_name=store_name,
            eta_point_min=float(details.eta.total_min),
            eta_low_min=float(details.eta.low_min),
            eta_high_min=float(details.eta.high_min),
            decomposed_stages=DecomposedStagesSchema(
                pick_queue_min=float(details.eta.pick_queue_min),
                pick_pack_min=float(details.eta.pick_pack_min),
                rider_sync_min=float(details.eta.rider_sync_min),
                transit_min=float(details.eta.transit_min),
                handover_min=float(details.eta.handover_min),
                residual_adjust_min=float(details.eta.residual_adjust_min),
            ),
            stockout_swaps=swaps,
            flex_slot_nudge=nudge,
            bulky_throttled=bool(details.routing.bulky_throttled),
            was_failover=bool(details.routing.was_failover),
            regime=details.regime,
            reason=str(details.routing.reason or "stateless_readonly_quote"),
            quote_latency_ms=round(elapsed_ms, 3),
        )

    def _empty_copilot_context(self, session_id: Optional[str] = None) -> Dict[str, Any]:
        """Build a safe empty read-only telemetry context without creating a session."""
        return {
            "session_id": session_id or "none",
            "mode": None,
            "scenario_id": None,
            "seed": None,
            "telemetry_available": False,
            "sim_time_min": "insufficient telemetry",
            "clock": "insufficient telemetry",
            "regime": "UNKNOWN",
            "is_raining": False,
            "rain_speed_cap_kmh": None,
            "fleet_drop_active": False,
            "overrides": {},
            "kpis": {
                "pulse": None,
                "baseline": None,
            },
            "stores": [],
            "rider_summary": {
                "active_count": 0,
                "status_counts": {},
                "max_consec_work_min": None,
                "avg_moving_speed_kmh": 0.0,
            },
            "active_obstacles": [],
            "alerts": [],
        }

    async def _resolve_or_create_session(
        self,
        session_id: Optional[str] = None,
        tenant_id: str = "default",
    ) -> ManagedSession:
        """Return explicit session, tenant default session, or auto-create HYBRID session."""
        if session_id is not None:
            return self._get_session(session_id, tenant_id=tenant_id)
        existing = self._resolve_existing_session(session_id=None, tenant_id=tenant_id)
        if existing is not None:
            with self._registry_lock:
                self._default_session_id = existing.session_id
            return existing

        summary = await self.create_session(
            CreateEngineSessionRequest(mode=RuntimeMode.HYBRID, scenario_id="SC-01"),
            tenant_id=tenant_id,
        )
        return self._get_session(summary.session_id, tenant_id=tenant_id)

    async def business_session(self, tenant: str, business_id: str) -> ManagedSession:
        """Reconnect the storefront to its own active checkout simulation."""
        async with self.checkout_lock:
            with self._registry_lock:
                for session in reversed(self._sessions.values()):
                    if (session.tenant_id == tenant and session.business_id == business_id
                            and session.controller.pulse_twin.sim_min < session.controller.scenario_cfg.duration_min):
                        return session
            summary = await self.create_session(
                CreateEngineSessionRequest(mode=RuntimeMode.HYBRID, scenario_id="SC-01"),
                tenant_id=tenant, business_id=business_id,
            )
            return self._get_session(summary.session_id, tenant)

    async def shopping_session(self, tenant: str, sid: Optional[str]) -> ManagedSession:
        """Use the requested HYBRID world or share the newest active one per tenant."""
        async with self.checkout_lock:
            if sid:
                found = self._resolve_existing_session(sid, tenant)
                if not found or found.mode != RuntimeMode.HYBRID:
                    raise SessionNotFoundError(sid)
                return found
            with self._registry_lock:
                for session in reversed(self._sessions.values()):
                    if (session.tenant_id == tenant and session.mode == RuntimeMode.HYBRID
                            and session.business_id is None
                            and session.controller.pulse_twin.sim_min < session.controller.scenario_cfg.duration_min):
                        return session
            summary = await self.create_session(
                CreateEngineSessionRequest(mode=RuntimeMode.HYBRID, scenario_id="SC-01"),
                tenant_id=tenant,
            )
            return self._get_session(summary.session_id, tenant)

    def active_session_count(self) -> int:
        """Return count of currently active gateway sessions."""
        with self._registry_lock:
            return len(self._sessions)

    async def core_engine_health(self) -> Dict[str, Any]:
        """Probe Port 8001 /health asynchronously without raising on transient failures."""
        client = self._ensure_http_client()
        try:
            resp = await client.get("/health", timeout=1.5)
            resp.raise_for_status()
            return dict(resp.json())
        except Exception as exc:
            return {"status": "unreachable", "error": str(exc)}

    # ------------------------------------------------------------------
    # Session Lifecycle
    # ------------------------------------------------------------------
    async def create_session(
        self,
        req: CreateEngineSessionRequest,
        tenant_id: str = "default",
        business_id: Optional[str] = None,
    ) -> SessionSummaryResponse:
        """Create a new gateway session backed by DualLockstepController on Port 8001."""
        scenario_cfg = ScenarioLoader.load(req.scenario_id)
        if req.fluctuation_config:
            merged_fluct = dict(scenario_cfg.stochastic_fluctuations or {})
            merged_fluct.update(req.fluctuation_config)
            scenario_cfg = scenario_cfg.model_copy(
                update={"stochastic_fluctuations": merged_fluct}
            )

        def _init_controller() -> Tuple[DualLockstepController, Optional[DispatchPlan]]:
            """Instantiate DualLockstepController and jump to initial_sim_min if set."""
            ctrl = DualLockstepController(
                scenario=scenario_cfg,
                mode=req.mode,
                seed=req.seed,
                session_id=req.session_id,
                core_engine_url=self.core_engine_url,
            )
            init_plan: Optional[DispatchPlan] = None
            if req.initial_sim_min > 0.0 and ctrl.mode != RuntimeMode.LIVE:
                jump_res = ctrl.jump_to_minute(req.initial_sim_min)
                raw_plan = jump_res.get("last_plan") if isinstance(jump_res, dict) else None
                if isinstance(raw_plan, DispatchPlan):
                    init_plan = raw_plan
            return ctrl, init_plan

        controller, initial_plan = await asyncio.to_thread(_init_controller)
        session = ManagedSession(
            session_id=controller.session_id,
            controller=controller,
            mode=controller.mode,
            scenario_id=controller.scenario_cfg.scenario_id,
            seed=controller.seed,
            tenant_id=tenant_id,
            business_id=business_id,
            playback=PlaybackState(
                playing=False,
                speed=1.0,
                ticks_executed=controller._ticks_executed,
                mode=controller.mode,
            ),
            last_solver_latency_ms=(
                float(initial_plan.solver_latency_ms) if initial_plan is not None else 0.0
            ),
            last_plan=initial_plan,
        )

        # Mirror initial snapshot, SKU stock ledgers, and obstacles into gateway StateStore
        await self._sync_gateway_state_store(session, seed_stocks=True)

        with self._registry_lock:
            self._sessions[session.session_id] = session
            self._default_session_id = session.session_id

        session_uuid = self._to_uuid(session.session_id)
        cfg_sha = hashlib.sha256(
            f"{session.session_id}:{session.scenario_id}:{session.mode.value}:{session.seed}".encode(
                "utf-8"
            )
        ).hexdigest()
        fluct_cfg = dict(req.fluctuation_config or {})

        async def _persist_session_and_run() -> None:
            """Persist newly created session and simulation run metadata to Postgres."""
            await sessions_repo.create_session(
                EngineSessionCreate(
                    session_id=session_uuid,
                    mode=session.mode.value,  # type: ignore[arg-type]
                    scenario_id=session.scenario_id,
                    seed=int(session.seed),
                    fluctuation_config=fluct_cfg,
                    run_id_pulse=session_uuid,
                )
            )
            await runs_repo.create_run(
                SimulationRunCreate(
                    run_id=session_uuid,
                    session_id=session_uuid,
                    scenario_id=session.scenario_id,
                    policy_mode=session.mode.value,
                    rng_seed=int(session.seed),
                    config_sha256=cfg_sha,
                )
            )

        self._spawn_db_task(_persist_session_and_run(), "create_session")

        return await self.get_session_summary(session.session_id, tenant_id=tenant_id)

    async def _sync_gateway_state_store(
        self, session: ManagedSession, seed_stocks: bool = False
    ) -> WorldSnapshot:
        """Persist latest session snapshot (and optionally SKU stocks) to gateway StateStore."""
        ctrl = session.controller
        if ctrl.pulse_twin is not None:
            snap = ctrl.pulse_twin.export_public_snapshot()
            await self.state_store.set_snapshot(session.session_id, snap)
            if seed_stocks:
                for store_id, stock_map in ctrl.pulse_twin.store_stocks.items():
                    await self.state_store.set_sku_stock(
                        session.session_id, store_id, stock_map
                    )
            for obs in ctrl.pulse_twin.obstacles.list_all():
                await self.state_store.upsert_obstacle(session.session_id, obs)
            return snap

        snap = await asyncio.to_thread(ctrl.client.get_state, session.session_id)
        await self.state_store.set_snapshot(session.session_id, snap)
        if seed_stocks:
            for store in snap.stores:
                await self.state_store.set_sku_stock(
                    session.session_id,
                    store.store_id,
                    self._sku_graph.default_store_stock(store.store_id),
                )
        for obs in snap.active_obstacles:
            await self.state_store.upsert_obstacle(session.session_id, obs)
        return snap

    async def get_session_summary(
        self,
        session_id: str,
        tenant_id: Optional[str] = None,
    ) -> SessionSummaryResponse:
        """Build SessionSummaryResponse for an active session."""
        session = self._get_session(session_id, tenant_id=tenant_id)
        ctrl = session.controller
        async with session.async_lock:
            if ctrl.pulse_twin is not None:
                snap = ctrl.pulse_twin.export_public_snapshot()
                kpis: Dict[str, WsKpiSummary] = {
                    "pulse": _kpi_summary_from_twin(ctrl.pulse_twin)
                }
                if ctrl.baseline_twin is not None:
                    kpis["baseline"] = _kpi_summary_from_twin(ctrl.baseline_twin)
            else:
                snap = await asyncio.to_thread(ctrl.client.get_state, session_id)
                kpis = {"pulse": _kpi_summary_from_snapshot(snap)}

            return SessionSummaryResponse(
                session_id=session.session_id,
                mode=session.mode,
                scenario_id=session.scenario_id,
                seed=session.seed,
                sim_time_min=round(snap.sim_min, 4),
                clock=snap.clock,
                regime=snap.regime,
                status="active",
                store_count=len(snap.stores),
                rider_count=len(snap.riders),
                active_orders_count=len(snap.active_orders),
                active_obstacles_count=len(snap.active_obstacles),
                playback=session.playback.model_copy(),
                kpis=kpis,
                overrides=dict(ctrl._active_overrides),
            )

    async def delete_session(
        self,
        session_id: str,
        tenant_id: Optional[str] = None,
    ) -> Dict[str, str]:
        """Stop playback ticker, close Port 8001 session, and delete from registry."""
        session = self._get_session(session_id, tenant_id=tenant_id)
        if session.ticker_task is not None and not session.ticker_task.done():
            session.ticker_task.cancel()
            try:
                await session.ticker_task
            except asyncio.CancelledError:
                pass

        for ws in list(session.subscribers):
            try:
                await ws.close()
            except Exception:
                pass
        session.subscribers.clear()

        with self._registry_lock:
            self._sessions.pop(session_id, None)
            if self._default_session_id == session_id:
                self._default_session_id = next(iter(self._sessions), None)

        await asyncio.to_thread(session.controller.close)
        return {"session_id": session_id, "status": "deleted"}

    # ------------------------------------------------------------------
    # Checkout Quote, Order Placement & Live Tracking
    # ------------------------------------------------------------------
    def _build_swap_items(
        self, subs_applied: Dict[str, str]
    ) -> List[StockoutSwapItem]:
        """Enrich Port 8001 substitutions_applied mapping with SKU display metadata."""
        swaps: List[StockoutSwapItem] = []
        for orig_id, sub_id in subs_applied.items():
            orig_info = self._sku_graph.get_sku(orig_id)
            sub_info = self._sku_graph.get_sku(sub_id)
            swaps.append(
                StockoutSwapItem(
                    original_sku_id=orig_id,
                    substitute_sku_id=sub_id,
                    original_name=orig_info.name if orig_info else orig_id,
                    substitute_name=sub_info.name if sub_info else sub_id,
                    similarity=0.92 if (orig_info and sub_info) else 0.85,
                )
            )
        return swaps

    async def _post_quote_port8001(
        self,
        session: ManagedSession,
        payload: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Proxy quote payload to Port 8001 over persistent keep-alive AsyncClient."""
        client = self._ensure_http_client()
        resp = await client.post(
            f"/v1/engine/sessions/{session.session_id}/quote",
            json=payload,
        )
        resp.raise_for_status()
        return dict(resp.json())

    async def quote_checkout(
        self,
        req: CheckoutQuoteRequest,
        tenant_id: Optional[str] = None,
    ) -> CheckoutQuoteResponse:
        """Compute sub-60ms decomposed checkout quote via Port 8001 or stateless fallback."""
        t0 = time.perf_counter()
        session = self._resolve_existing_session(req.session_id, tenant_id=tenant_id)
        if session is None:
            return self._stateless_quote_checkout(req, t0)
        ctrl = session.controller

        payload: Dict[str, Any] = {
            "lat": req.lat,
            "lon": req.lon,
            "x_km": req.x_km,
            "z_km": req.z_km,
            "sku_ids": list(req.sku_ids),
            "item_count": req.item_count or max(1, len(req.sku_ids)),
            "basket_value_inr": req.basket_value_inr,
            "is_gated_society": req.is_gated_society,
            "accepts_substitution": req.accepts_substitution,
            "promised_sla_min": req.promised_sla_min,
            "use_routing_provider": req.use_routing_provider,
        }
        if req.basket_weight_kg is not None:
            payload["basket_weight_kg"] = req.basket_weight_kg
        if ctrl.pulse_twin is not None:
            payload["sim_min"] = ctrl.pulse_twin.sim_min

        raw = await self._post_quote_port8001(session, payload)
        swaps = self._build_swap_items(raw.get("substitutions_applied") or {})

        nudge: Optional[FlexSlotNudgeSchema] = None
        if raw.get("flex_nudge_available"):
            extra_min = int(raw.get("flex_nudge_extra_min") or 6)
            credit_inr = float(raw.get("flex_nudge_credit_inr") or 10.0)
            nudge = FlexSlotNudgeSchema(
                available=True,
                extra_min=extra_min,
                credit_inr=credit_inr,
                label=f"+{extra_min} min flexible delivery (+Rs {credit_inr:.0f} credit)",
            )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return CheckoutQuoteResponse(
            session_id=session.session_id,
            store_id=int(raw.get("assigned_store_id", 0)),
            store_name=str(raw.get("assigned_store_name", "")),
            eta_point_min=float(raw.get("total_min", 0.0)),
            eta_low_min=float(raw.get("low_min", 0.0)),
            eta_high_min=float(raw.get("high_min", 0.0)),
            decomposed_stages=DecomposedStagesSchema(
                pick_queue_min=float(raw.get("pick_queue_min", 0.0)),
                pick_pack_min=float(raw.get("pick_pack_min", 0.0)),
                rider_sync_min=float(raw.get("rider_sync_min", 0.0)),
                transit_min=float(raw.get("transit_min", 0.0)),
                handover_min=float(raw.get("handover_min", 0.0)),
                residual_adjust_min=float(raw.get("residual_adjust_min", 0.0)),
            ),
            stockout_swaps=swaps,
            flex_slot_nudge=nudge,
            bulky_throttled=bool(raw.get("bulky_throttled", False)),
            was_failover=bool(raw.get("was_failover", False)),
            regime=OperationalRegime(raw.get("regime", OperationalRegime.NORMAL.value)),
            reason=str(raw.get("reason", "nearest_home_store")),
            quote_latency_ms=round(elapsed_ms, 3),
        )

    async def place_order(
        self,
        req: PlaceOrderRequest,
        tenant_id: str = "default",
    ) -> PlaceOrderResponse:
        """Atomically decrement SKUs in StateStore and inject order into active session."""
        session = await self._resolve_or_create_session(req.session_id, tenant_id=tenant_id)
        ctrl = session.controller

        async with session.async_lock:
            quote_req = CheckoutQuoteRequest(
                session_id=session.session_id,
                lat=req.lat,
                lon=req.lon,
                x_km=req.x_km,
                z_km=req.z_km,
                sku_ids=list(req.sku_ids),
                item_count=req.item_count,
                basket_value_inr=req.basket_value_inr if req.basket_value_inr is not None else 350.0,
                basket_weight_kg=req.basket_weight_kg,
                is_gated_society=req.is_gated_society,
                accepts_substitution=req.accepts_substitution,
                promised_sla_min=req.promised_sla_min,
            )
            quote = await self.quote_checkout(quote_req, tenant_id=tenant_id)
            target_store = max(0, quote.store_id)
            swap_map = {s.original_sku_id: s.substitute_sku_id for s in quote.stockout_swaps}

            # Atomic SKU decrement in StateStore (Redis Lua or InMemory RLock)
            sku_decrements: Dict[str, int] = {}
            effective_skus: List[str] = []
            for raw_sku in req.sku_ids:
                candidate = swap_map.get(raw_sku, raw_sku)
                ok, rem = await self.state_store.atomic_decrement_sku(
                    session.session_id, target_store, candidate, qty=1
                )
                if not ok and req.accepts_substitution:
                    for alt_info in self._sku_graph.get_substitutes(raw_sku):
                        alt_id = alt_info.sku_id
                        alt_ok, alt_rem = await self.state_store.atomic_decrement_sku(
                            session.session_id, target_store, alt_id, qty=1
                        )
                        if alt_ok:
                            candidate = alt_id
                            rem = alt_rem
                            ok = True
                            break
                sku_decrements[candidate] = rem
                effective_skus.append(candidate)

            final_skus = effective_skus or list(req.sku_ids) or ["sku-milk", "sku-bread"]
            resolved_item_count = (
                int(req.item_count)
                if req.item_count is not None
                else max(1, len(final_skus))
            )
            resolved_basket_val = (
                float(req.basket_value_inr)
                if req.basket_value_inr is not None
                else float(quote_req.basket_value_inr)
            )
            resolved_weight = (
                float(req.basket_weight_kg)
                if req.basket_weight_kg is not None
                else round(
                    max(
                        0.2,
                        sum(
                            (s.weight_kg if (s := self._sku_graph.get_sku(sid)) else 0.5)
                            for sid in final_skus
                        ),
                    ),
                    3,
                )
            )
            inject_kwargs: Dict[str, Any] = {
                "lat": req.lat,
                "lon": req.lon,
                "x_km": req.x_km,
                "z_km": req.z_km,
                "sku_ids": final_skus,
                "item_count": resolved_item_count,
                "basket_value_inr": resolved_basket_val,
                "basket_weight_kg": resolved_weight,
                "is_gated_society": req.is_gated_society,
                "accepts_substitution": req.accepts_substitution,
                "accepts_flex_nudge": req.accepts_flex_nudge,
                "customer_label": req.customer_label,
            }

            if ctrl.pulse_twin is not None:
                if req.order_id is not None:
                    inject_kwargs["order_id"] = req.order_id
                res = await asyncio.to_thread(ctrl.inject_customer_order, **inject_kwargs)
                order: OrderEvent = res["pulse_order"]
                sim_min = ctrl.pulse_twin.sim_min
            else:
                oid = req.order_id
                if oid is None:
                    oid = self._next_live_order_id
                    self._next_live_order_id += 1
                inject_kwargs["order_id"] = oid
                inject_kwargs["promised_sla_min"] = req.promised_sla_min
                await asyncio.to_thread(ctrl.inject_customer_order, **inject_kwargs)
                remote_snap = await asyncio.to_thread(ctrl.client.get_state, session.session_id)
                await self.state_store.set_snapshot(session.session_id, remote_snap)
                found = next(
                    (o for o in remote_snap.active_orders if o.order_id == oid), None
                )
                if found is None:
                    fx, fz = (
                        (float(req.x_km), float(req.z_km))
                        if (req.x_km is not None and req.z_km is not None)
                        else (
                            latlon_to_local_km(req.lat, req.lon)
                            if (req.lat is not None and req.lon is not None)
                            else (0.0, 0.0)
                        )
                    )
                    found = OrderEvent(
                        order_id=oid,
                        placed_min=remote_snap.sim_min,
                        x_km=fx,
                        z_km=fz,
                        lat=req.lat,
                        lon=req.lon,
                        assigned_store_id=target_store,
                        sku_ids=effective_skus,
                        predicted_eta_min=quote.eta_point_min,
                        promised_sla_min=req.promised_sla_min,
                    )
                order = found
                sim_min = remote_snap.sim_min

            if quote.stockout_swaps and not order.was_substituted:
                order.was_substituted = True
            if req.accepts_flex_nudge and quote.flex_slot_nudge and quote.flex_slot_nudge.available:
                order.was_flex_nudged = True
                order.nudge_credit_inr = quote.flex_slot_nudge.credit_inr

            self._order_session_map[order.order_id] = session.session_id
            session.live_orders[order.order_id] = order
            if quote.stockout_swaps:
                session.order_swaps[order.order_id] = quote.stockout_swaps

            await self.event_bus.publish_domain_event(
                DomainEvent(
                    event_type=DomainEventType.ORDER_PLACED,
                    session_id=session.session_id,
                    sim_min=sim_min,
                    source="api-gateway",
                    payload=order.model_dump(mode="json"),
                )
            )
            session_uuid = self._to_uuid(session.session_id)
            if order.lat is not None and order.lon is not None:
                lat_val, lon_val = float(order.lat), float(order.lon)
            elif req.lat is not None and req.lon is not None:
                lat_val, lon_val = float(req.lat), float(req.lon)
            else:
                lat_val, lon_val = local_km_to_latlon(order.x_km, order.z_km)
            assigned_store_val = (
                int(order.assigned_store_id)
                if order.assigned_store_id is not None
                else int(target_store)
            )
            eta_pred_val = float(order.predicted_eta_min or quote.eta_point_min)
            await self.event_bus.publish(
                STREAM_ORDERS,
                {
                    "event_type": "order.placed",
                    "run_id": str(session_uuid),
                    "session_id": str(session_uuid),
                    "order_id": int(order.order_id),
                    "placed_at_min": float(order.placed_min),
                    "lat": lat_val,
                    "lon": lon_val,
                    "is_gated": bool(order.is_gated_society),
                    "assigned_store": assigned_store_val,
                    "sla_target_min": float(order.promised_sla_min),
                    "eta_pred_min": eta_pred_val,
                    "eta_low_min": float(quote.eta_low_min),
                    "eta_high_min": float(quote.eta_high_min),
                    "batch_size": int(order.batch_size),
                    "substituted": bool(order.was_substituted),
                    "nudge_credit_inr": float(order.nudge_credit_inr),
                    "status": order.status.value,
                    "source": "LIVE",
                },
            )
            self._spawn_db_task(
                orders_repo.create_order(
                    OrderCreate(
                        order_id=int(order.order_id),
                        run_id=session_uuid,
                        placed_at_min=float(order.placed_min),
                        lat=lat_val,
                        lon=lon_val,
                        is_gated=bool(order.is_gated_society),
                        assigned_store=assigned_store_val,
                        sla_target_min=float(order.promised_sla_min),
                        eta_pred_min=eta_pred_val,
                        eta_low_min=float(quote.eta_low_min),
                        eta_high_min=float(quote.eta_high_min),
                        batch_size=int(order.batch_size),
                        substituted=bool(order.was_substituted),
                        nudge_credit_inr=Decimal(str(order.nudge_credit_inr)),
                        status=order.status.value,  # type: ignore[arg-type]
                        session_id=session_uuid,
                        source="LIVE",
                    )
                ),
                "place_order",
            )

            eta_pt = (
                float(order.predicted_eta_min)
                if order.predicted_eta_min is not None
                else quote.eta_point_min
            )
            eta_low = (
                float(order.eta_breakdown.low_min)
                if order.eta_breakdown is not None
                else quote.eta_low_min
            )
            eta_high = (
                float(order.eta_breakdown.high_min)
                if order.eta_breakdown is not None
                else quote.eta_high_min
            )

            return PlaceOrderResponse(
                order_id=order.order_id,
                session_id=session.session_id,
                store_id=(
                    order.assigned_store_id
                    if order.assigned_store_id is not None
                    else target_store
                ),
                store_name=quote.store_name,
                status=order.status,
                placed_min=order.placed_min,
                eta_point_min=eta_pt,
                eta_low_min=eta_low,
                eta_high_min=eta_high,
                promised_sla_min=order.promised_sla_min,
                was_substituted=order.was_substituted,
                stockout_swaps=quote.stockout_swaps,
                was_failover=order.was_failover_store,
                was_flex_nudged=order.was_flex_nudged,
                nudge_credit_inr=order.nudge_credit_inr,
                sku_decrements=sku_decrements,
            )

    def _find_order_in_session(
        self, session: ManagedSession, order_id: int
    ) -> Tuple[Optional[OrderEvent], Optional[RiderState], Optional[DarkStoreState], float]:
        """Lookup OrderEvent, assigned RiderState, DarkStoreState, and current sim_min."""
        twin = session.controller.pulse_twin
        if twin is not None:
            order = twin._orders_by_id.get(order_id) or session.live_orders.get(order_id)
            if order is None:
                return (None, None, None, twin.sim_min)
            rider = (
                twin._rider_by_id.get(order.rider_id)
                if order.rider_id is not None
                else None
            )
            store_id = (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            store = twin._store_by_id.get(store_id)
            return (order, rider, store, twin.sim_min)

        return (session.live_orders.get(order_id), None, None, session.controller._live_sim_min)

    async def track_order(
        self,
        order_id: int,
        session_id: Optional[str] = None,
        tenant_id: Optional[str] = None,
    ) -> OrderTrackResponse:
        """Return live order stage timestamps, rider GPS, and remaining ETA."""
        target_sid = session_id or self._order_session_map.get(order_id)
        session: Optional[ManagedSession] = None

        if target_sid is not None:
            session = self._get_session(target_sid, tenant_id=tenant_id)
        else:
            with self._registry_lock:
                candidates = [
                    cand
                    for cand in self._sessions.values()
                    if tenant_id is None or cand.tenant_id == tenant_id
                ]
            for cand in candidates:
                ord_obj, _, _, _ = self._find_order_in_session(cand, order_id)
                if ord_obj is not None:
                    session = cand
                    break

        if session is None:
            raise OrderNotFoundError(f"Order {order_id} not found")

        ctrl = session.controller
        if ctrl.pulse_twin is not None:
            order, rider, store, sim_min = self._find_order_in_session(session, order_id)
        else:
            snap = await asyncio.to_thread(ctrl.client.get_state, session.session_id)
            sim_min = snap.sim_min
            order = next(
                (o for o in snap.active_orders if o.order_id == order_id),
                session.live_orders.get(order_id),
            )
            rider = (
                next((r for r in snap.riders if r.rider_id == order.rider_id), None)
                if (order is not None and order.rider_id is not None)
                else None
            )
            store_id = (
                order.assigned_store_id
                if (order is not None and order.assigned_store_id is not None)
                else (order.nearest_store_id if order is not None else 0)
            )
            store = next((s for s in snap.stores if s.store_id == store_id), None)

        if order is None:
            raise OrderNotFoundError(f"Order {order_id} not found")

        c_lat, c_lon = (
            (order.lat, order.lon)
            if (order.lat is not None and order.lon is not None)
            else local_km_to_latlon(order.x_km, order.z_km)
        )

        remaining_eta: Optional[float]
        if order.status == OrderStatus.DELIVERED:
            remaining_eta = 0.0
        elif order.status == OrderStatus.CANCELLED_STOCKOUT:
            remaining_eta = None
        elif order.predicted_eta_min is not None:
            remaining_eta = round(
                max(0.25, (order.placed_min + order.predicted_eta_min) - sim_min),
                2,
            )
        else:
            remaining_eta = None

        stages = None
        if order.eta_breakdown is not None:
            stages = DecomposedStagesSchema(
                pick_queue_min=order.eta_breakdown.pick_queue_min,
                pick_pack_min=order.eta_breakdown.pick_pack_min,
                rider_sync_min=order.eta_breakdown.rider_sync_min,
                transit_min=order.eta_breakdown.transit_min,
                handover_min=order.eta_breakdown.handover_min,
                residual_adjust_min=order.eta_breakdown.residual_adjust_min,
            )

        return OrderTrackResponse(
            order_id=order.order_id,
            session_id=session.session_id,
            status=order.status,
            assigned_store_id=order.assigned_store_id,
            assigned_store_name=store.name if store is not None else "",
            rider_id=order.rider_id,
            rider_lat=rider.lat if rider is not None else None,
            rider_lon=rider.lon if rider is not None else None,
            rider_speed_kmh=rider.current_speed_kmh if rider is not None else None,
            customer_lat=c_lat,
            customer_lon=c_lon,
            batch_size=order.batch_size,
            promised_sla_min=order.promised_sla_min,
            predicted_eta_min=order.predicted_eta_min,
            remaining_eta_min=remaining_eta,
            stage_timestamps={
                "placed_min": order.placed_min,
                "pick_start_min": order.pick_start_min,
                "packed_min": order.packed_min,
                "assigned_min": order.assigned_min,
                "pickup_min": order.pickup_min,
                "delivered_min": order.delivered_min,
            },
            was_substituted=order.was_substituted,
            was_failover_store=order.was_failover_store,
            was_flex_nudged=order.was_flex_nudged,
            decomposed_stages=stages,
        )

    # ------------------------------------------------------------------
    # Disruptions, Overrides & Chaos Studio Obstacles
    # ------------------------------------------------------------------
    def _current_sim_min(self, session: ManagedSession) -> float:
        """Return current session sim_min."""
        if session.controller.pulse_twin is not None:
            return float(session.controller.pulse_twin.sim_min)
        return float(session.controller._live_sim_min)

    async def _current_regime(self, session: ManagedSession) -> OperationalRegime:
        """Evaluate current OperationalRegime from twin or Port 8001."""
        if session.controller.pulse_twin is not None:
            return session.controller.pulse_twin.export_public_snapshot().regime
        snap = await asyncio.to_thread(
            session.controller.client.get_state, session.session_id
        )
        return snap.regime

    async def toggle_disruption(
        self,
        session_id: str,
        req: DisruptionToggleRequest,
        tenant_id: Optional[str] = None,
    ) -> DisruptionToggleResponse:
        """Toggle quick ops disruption (RAIN, STOCKOUT, FLEET_DROP) on or off."""
        session = self._get_session(session_id, tenant_id=tenant_id)
        async with session.async_lock:
            sim_min = self._current_sim_min(session)
            store_id = 0 if req.store_id is None else int(req.store_id)
            slug = f"{req.type.lower()}-{store_id if req.type == 'STOCKOUT' else 'city'}"
            obs_id = f"ops-toggle-{slug}-{session_id[:8]}"

            if req.active:
                params = dict(req.params)
                if req.type == "RAIN":
                    obs_type = ObstacleType.WEATHER_STORM
                    params.setdefault("intensity_mm_hr", 30.0)
                    params.setdefault("speed_cap_kmh", 16.0)
                    params.setdefault("demand_multiplier", 1.32)
                    params.setdefault("radius_km", 8.0)
                elif req.type == "STOCKOUT":
                    obs_type = ObstacleType.SKU_STOCKOUT
                    params.setdefault("store_ids", [store_id])
                    params.setdefault("scope", "top_a_skus")
                    params.setdefault("depletion_pct", 50.0)
                    params.setdefault("affected_order_share", 0.5)
                else:
                    obs_type = ObstacleType.FLEET_SHORTAGE
                    params.setdefault("dropout_pct", 25.0)
                    if req.store_id is not None:
                        params.setdefault("scope", "store_ids")
                        params.setdefault("store_ids", [store_id])
                    else:
                        params.setdefault("scope", "city")

                obs = ActiveObstacle(
                    obstacle_id=obs_id,
                    obstacle_type=obs_type,
                    severity=float(params.pop("severity", 1.0)),
                    start_min=sim_min,
                    end_min=None,
                    params=params,
                    active=True,
                    created_by="ops-toggle",
                )
                await asyncio.to_thread(session.controller.inject_obstacle, obs)
                await self.state_store.upsert_obstacle(session_id, obs)
                session.disruption_obstacle_ids[req.type] = [obs_id]
                await self.event_bus.publish_domain_event(
                    DomainEvent(
                        event_type=DomainEventType.OBSTACLE_INJECTED,
                        session_id=session_id,
                        sim_min=sim_min,
                        source="ops-toggle",
                        payload={"action": "upsert", "obstacle": obs.model_dump(mode="json")},
                    )
                )
            else:
                known_ids = session.disruption_obstacle_ids.pop(req.type, [obs_id])
                for oid in known_ids:
                    await asyncio.to_thread(session.controller.remove_obstacle, oid)
                    await self.state_store.remove_obstacle(session_id, oid)
                await self.event_bus.publish_domain_event(
                    DomainEvent(
                        event_type=DomainEventType.OBSTACLE_INJECTED,
                        session_id=session_id,
                        sim_min=sim_min,
                        source="ops-toggle",
                        payload={"action": "remove", "obstacle_id": known_ids[0]},
                    )
                )

            regime = await self._current_regime(session)

        await self.broadcast_snapshot(session_id)
        return DisruptionToggleResponse(
            session_id=session_id,
            type=req.type,
            active=req.active,
            obstacle_ids=session.disruption_obstacle_ids.get(req.type, []),
            regime=regime,
        )

    async def apply_override(
        self,
        session_id: str,
        req: OperatorOverrideRequest,
        tenant_id: Optional[str] = None,
    ) -> OperatorOverrideResponse:
        """Apply operator kill-switch, batch cap, nudge credit, or forced rebalance."""
        session = self._get_session(session_id, tenant_id=tenant_id)
        async with session.async_lock:
            kwargs: Dict[str, Any] = {}
            for field_name in req.model_fields_set:
                kwargs[field_name] = getattr(req, field_name)
            resp = await asyncio.to_thread(session.controller.set_override, **kwargs)
            rebalance_count = 0
            if req.force_rebalance:
                tick_res = await asyncio.to_thread(
                    session.controller.step_ticks,
                    1,
                    {"force_rebalance": True},
                )
                plan = tick_res.get("last_plan")
                if plan is not None:
                    session.last_plan = plan
                    session.last_solver_latency_ms = float(plan.solver_latency_ms)
                    rebalance_count = len(plan.reposition_commands)
                session.playback.ticks_executed = session.controller._ticks_executed
            regime = await self._current_regime(session)
            sim_min_ovr = self._current_sim_min(session)
            overrides_snapshot = dict(
                resp.get("overrides", session.controller._active_overrides)
            )

        self._spawn_db_task(
            chaos_repo.record_override(
                session_id=self._to_uuid(session_id),
                sim_min=sim_min_ovr,
                payload={"request": kwargs, "overrides": overrides_snapshot},
            ),
            "apply_override",
        )
        await self.broadcast_snapshot(session_id)
        return OperatorOverrideResponse(
            session_id=session_id,
            overrides=overrides_snapshot,
            regime=regime,
            rebalance_commands_count=rebalance_count,
        )

    async def create_obstacle(
        self, session_id: str, req: ObstacleCreateRequest
    ) -> ObstacleResponse:
        """Inject a stackable obstacle live into Twins and Port 8001."""
        session = self._get_session(session_id)
        async with session.async_lock:
            sim_min = self._current_sim_min(session)
            start_min = sim_min if req.start_min is None else float(req.start_min)
            end_min = req.end_min
            if end_min is None and req.duration_min is not None:
                end_min = start_min + float(req.duration_min)

            obs = ActiveObstacle(
                obstacle_id=req.obstacle_id or f"obs-{uuid.uuid4().hex[:10]}",
                obstacle_type=req.obstacle_type,
                severity=req.severity,
                start_min=start_min,
                end_min=end_min,
                params=dict(req.params),
                active=req.active,
                created_by=req.created_by,
            )
            applied = await asyncio.to_thread(session.controller.inject_obstacle, obs)
            await self.state_store.upsert_obstacle(session_id, applied)
            await self.event_bus.publish_domain_event(
                DomainEvent(
                    event_type=DomainEventType.OBSTACLE_INJECTED,
                    session_id=session_id,
                    sim_min=sim_min,
                    source=req.created_by,
                    payload={"action": "upsert", "obstacle": applied.model_dump(mode="json")},
                )
            )
            session_uuid = self._to_uuid(session_id)
            obs_uuid = self._to_uuid(applied.obstacle_id)
            await self.event_bus.publish(
                STREAM_DISRUPTIONS,
                {
                    "event_type": "obstacle.injected",
                    "session_id": str(session_uuid),
                    "obstacle_id": str(obs_uuid),
                    "obstacle_type": applied.obstacle_type.value,
                    "severity": float(applied.severity),
                    "params": dict(applied.params),
                    "start_sim_min": float(applied.start_min),
                    "end_sim_min": float(applied.end_min) if applied.end_min is not None else None,
                    "sim_min": float(sim_min),
                    "created_by": str(applied.created_by),
                },
            )
            self._spawn_db_task(
                chaos_repo.inject_obstacle(
                    ObstacleCreate(
                        session_id=session_uuid,
                        obstacle_type=applied.obstacle_type.value,  # type: ignore[arg-type]
                        severity=float(applied.severity),
                        params=dict(applied.params),
                        start_sim_min=float(applied.start_min),
                        end_sim_min=float(applied.end_min) if applied.end_min is not None else None,
                        created_by=str(applied.created_by),
                    ),
                    obstacle_id=obs_uuid,
                ),
                "create_obstacle",
            )
            result = _obstacle_to_response(session_id, applied)

        await self.broadcast_snapshot(session_id)
        return result

    def _collect_session_obstacles(
        self, session: ManagedSession, store_obs: List[ActiveObstacle]
    ) -> List[ActiveObstacle]:
        """Collect deduplicated obstacles across twin orchestrator and state store."""
        by_id: Dict[str, ActiveObstacle] = {o.obstacle_id: o for o in store_obs}
        if session.controller.pulse_twin is not None:
            for obs in session.controller.pulse_twin.obstacles.list_all():
                by_id[obs.obstacle_id] = obs
        for obs in session.controller._custom_obstacles.values():
            by_id[obs.obstacle_id] = obs
        return list(by_id.values())

    async def list_obstacles(
        self,
        session_id: str,
        export_yaml: bool = False,
        active_only: bool = False,
    ) -> ObstacleListResponse:
        """List stacked obstacles for a session, with optional YAML replay export."""
        session = self._get_session(session_id)
        async with session.async_lock:
            sim_min = self._current_sim_min(session)
            store_obs = await self.state_store.list_obstacles(session_id)
            all_obs = self._collect_session_obstacles(session, store_obs)
            if active_only:
                all_obs = [
                    o
                    for o in all_obs
                    if o.active and o.start_min <= sim_min and (o.end_min is None or sim_min <= o.end_min)
                ]
            yaml_str = (
                self._export_yaml_from_obstacles(session, all_obs)
                if export_yaml
                else None
            )
            active_cnt = sum(
                1
                for o in all_obs
                if o.active and o.start_min <= sim_min and (o.end_min is None or sim_min <= o.end_min)
            )
            return ObstacleListResponse(
                session_id=session_id,
                sim_time_min=round(sim_min, 4),
                obstacles=[_obstacle_to_response(session_id, o) for o in all_obs],
                active_count=active_cnt,
                yaml_export=yaml_str,
            )

    def _export_yaml_from_obstacles(
        self, session: ManagedSession, obstacles: List[ActiveObstacle]
    ) -> str:
        """Serialize obstacles into deterministic YAML scenario replay format."""
        if session.controller.pulse_twin is not None:
            return session.controller.pulse_twin.obstacles.export_obstacles_yaml(
                scenario_id=f"{session.scenario_id}-CHAOS-REPLAY",
                seed=session.seed,
                duration_min=session.controller.scenario_cfg.duration_min,
            )
        orch = ObstacleOrchestrator(obstacles=obstacles, sku_graph=self._sku_graph)
        return orch.export_obstacles_yaml(
            scenario_id=f"{session.scenario_id}-CHAOS-REPLAY",
            seed=session.seed,
            duration_min=session.controller.scenario_cfg.duration_min,
        )

    async def export_chaos_yaml(self, session_id: str) -> str:
        """Export all obstacles in the session as deterministic YAML replay text."""
        listing = await self.list_obstacles(session_id, export_yaml=True)
        return listing.yaml_export or ""

    async def patch_obstacle(
        self, session_id: str, obstacle_id: str, req: ObstaclePatchRequest
    ) -> ObstacleResponse:
        """Live-tune severity, params, active state, or window of an obstacle."""
        session = self._get_session(session_id)
        async with session.async_lock:
            store_obs = await self.state_store.list_obstacles(session_id)
            all_obs = {
                o.obstacle_id: o for o in self._collect_session_obstacles(session, store_obs)
            }
            existing = all_obs.get(obstacle_id)
            if existing is None:
                raise ObstacleNotFoundError(
                    f"Obstacle '{obstacle_id}' not found in session '{session_id}'"
                )

            updates: Dict[str, Any] = {}
            if req.severity is not None:
                updates["severity"] = float(req.severity)
            if req.active is not None:
                updates["active"] = bool(req.active)
            if req.start_min is not None:
                updates["start_min"] = float(req.start_min)
            start_ref = updates.get("start_min", existing.start_min)
            if req.end_min is not None:
                updates["end_min"] = float(req.end_min)
            elif req.duration_min is not None:
                updates["end_min"] = float(start_ref) + float(req.duration_min)
            if req.params is not None:
                merged_params = dict(existing.params)
                merged_params.update(req.params)
                updates["params"] = merged_params

            updated = existing.model_copy(update=updates)
            applied = await asyncio.to_thread(session.controller.inject_obstacle, updated)
            await self.state_store.upsert_obstacle(session_id, applied)
            sim_min = self._current_sim_min(session)
            await self.event_bus.publish_domain_event(
                DomainEvent(
                    event_type=DomainEventType.OBSTACLE_INJECTED,
                    session_id=session_id,
                    sim_min=sim_min,
                    source="operator",
                    payload={"action": "upsert", "obstacle": applied.model_dump(mode="json")},
                )
            )
            obs_uuid = self._to_uuid(applied.obstacle_id)
            await self.event_bus.publish(
                STREAM_DISRUPTIONS,
                {
                    "event_type": "obstacle.tuned",
                    "session_id": str(self._to_uuid(session_id)),
                    "obstacle_id": str(obs_uuid),
                    "sim_min": float(sim_min),
                    "severity": float(applied.severity),
                    "params_diff": dict(req.params or {}),
                },
            )
            self._spawn_db_task(
                chaos_repo.tune_obstacle(
                    obstacle_id=obs_uuid,
                    sim_min=float(sim_min),
                    severity=float(applied.severity),
                    params_patch=dict(req.params or {}),
                ),
                "patch_obstacle",
            )
            result = _obstacle_to_response(session_id, applied)

        await self.broadcast_snapshot(session_id)
        return result

    async def delete_obstacle(
        self, session_id: str, obstacle_id: str
    ) -> Dict[str, str]:
        """Remove an obstacle immediately from Twins, Port 8001, and StateStore."""
        session = self._get_session(session_id)
        async with session.async_lock:
            store_obs = await self.state_store.list_obstacles(session_id)
            all_ids = {o.obstacle_id for o in self._collect_session_obstacles(session, store_obs)}
            if obstacle_id not in all_ids:
                raise ObstacleNotFoundError(
                    f"Obstacle '{obstacle_id}' not found in session '{session_id}'"
                )

            await asyncio.to_thread(session.controller.remove_obstacle, obstacle_id)
            await self.state_store.remove_obstacle(session_id, obstacle_id)
            sim_min = self._current_sim_min(session)
            await self.event_bus.publish_domain_event(
                DomainEvent(
                    event_type=DomainEventType.OBSTACLE_INJECTED,
                    session_id=session_id,
                    sim_min=sim_min,
                    source="operator",
                    payload={"action": "remove", "obstacle_id": obstacle_id},
                )
            )
            obs_uuid = self._to_uuid(obstacle_id)
            await self.event_bus.publish(
                STREAM_DISRUPTIONS,
                {
                    "event_type": "obstacle.resolved",
                    "session_id": str(self._to_uuid(session_id)),
                    "obstacle_id": str(obs_uuid),
                    "sim_min": float(sim_min),
                },
            )
            self._spawn_db_task(
                chaos_repo.resolve_obstacle(
                    obstacle_id=obs_uuid,
                    sim_min=float(sim_min),
                ),
                "delete_obstacle",
            )

        await self.broadcast_snapshot(session_id)
        return {"session_id": session_id, "obstacle_id": obstacle_id, "status": "deleted"}

    async def apply_chaos_preset(
        self,
        session_id: str,
        preset_name: str,
        start_min: Optional[float] = None,
        duration_min: Optional[float] = None,
    ) -> ChaosPresetResponse:
        """Apply one of the 4 extreme chaos presets identically across Twins and Port 8001."""
        session = self._get_session(session_id)
        async with session.async_lock:
            applied = await asyncio.to_thread(
                session.controller.apply_preset,
                preset_name,
                start_min,
                duration_min,
            )
            sim_min = self._current_sim_min(session)
            for obs in applied:
                await self.state_store.upsert_obstacle(session_id, obs)
                await self.event_bus.publish_domain_event(
                    DomainEvent(
                        event_type=DomainEventType.OBSTACLE_INJECTED,
                        session_id=session_id,
                        sim_min=sim_min,
                        source="preset",
                        payload={"action": "upsert", "obstacle": obs.model_dump(mode="json")},
                    )
                )
            regime = await self._current_regime(session)

        await self.broadcast_snapshot(session_id)
        spec = CHAOS_PRESETS.get(preset_name, {})
        return ChaosPresetResponse(
            session_id=session_id,
            preset_name=preset_name,
            description=str(spec.get("description", "")),
            applied_obstacles=[_obstacle_to_response(session_id, o) for o in applied],
            regime=regime,
        )

    # ------------------------------------------------------------------
    # Live Telemetry & WMS Inventory Webhooks
    # ------------------------------------------------------------------
    async def ingest_rider_telemetry(
        self,
        rider_id: int,
        req: RiderTelemetryRequest,
        tenant_id: Optional[str] = None,
    ) -> RiderTelemetryResponse:
        """Ingest live rider GPS/status or breakdown incident into Port 8001 and Twin."""
        session = await self._resolve_or_create_session(
            req.session_id, tenant_id=tenant_id or "default"
        )
        async with session.async_lock:
            sim_min = self._current_sim_min(session)
            is_incident = bool(req.incident or req.status == RiderStatus.BROKEN_DOWN)
            event_type = (
                DomainEventType.RIDER_INCIDENT
                if is_incident
                else DomainEventType.RIDER_TELEMETRY
            )
            payload: Dict[str, Any] = {
                "rider_id": rider_id,
                "speed_kmh": req.speed_kmh,
            }
            for k in (
                "lat",
                "lon",
                "x_km",
                "z_km",
                "consec_work_min",
                "has_picked_up",
                "assigned_order_ids",
                "actual_deliv_min",
                "predicted_eta_min",
                "store_id",
            ):
                val = getattr(req, k)
                if val is not None:
                    payload[k] = val
            if req.status is not None:
                payload["status"] = req.status.value

            resp = await asyncio.to_thread(
                session.controller.client.ingest_event,
                session.session_id,
                event_type,
                payload,
                sim_min,
                None,
                "live-webhook",
            )
            if req.lat is not None and req.lon is not None:
                await self.state_store.update_rider_geo(
                    session.session_id, rider_id, req.lat, req.lon
                )

            # Mirror update into pulse_twin in HYBRID mode if rider exists
            twin = session.controller.pulse_twin
            if twin is not None and rider_id in twin._rider_by_id:
                rider_obj = twin._rider_by_id[rider_id]
                if req.lat is not None and req.lon is not None:
                    rider_obj.lat = req.lat
                    rider_obj.lon = req.lon
                if req.x_km is not None:
                    rider_obj.x_km = req.x_km
                if req.z_km is not None:
                    rider_obj.z_km = req.z_km
                rider_obj.current_speed_kmh = req.speed_kmh
                if req.status is not None:
                    rider_obj.status = req.status

            await self.event_bus.publish_domain_event(
                DomainEvent(
                    event_type=event_type,
                    session_id=session.session_id,
                    sim_min=sim_min,
                    source="live-webhook",
                    payload=payload,
                )
            )
            regime = OperationalRegime(resp.get("regime", OperationalRegime.NORMAL.value))
            rescue_cmds = list(resp.get("rescue_commands", []))

        await self.broadcast_snapshot(session.session_id)
        return RiderTelemetryResponse(
            status="accepted",
            session_id=session.session_id,
            rider_id=rider_id,
            regime=regime,
            rescue_commands=rescue_cmds,
        )

    async def update_store_inventory(
        self,
        store_id: int,
        req: StoreInventoryUpdateRequest,
        tenant_id: Optional[str] = None,
    ) -> StoreInventoryUpdateResponse:
        """Apply live WMS SKU stock delta/overwrite to StateStore, Port 8001, and Twin."""
        session = await self._resolve_or_create_session(
            req.session_id, tenant_id=tenant_id or "default"
        )
        async with session.async_lock:
            sim_min = self._current_sim_min(session)
            current = await self.state_store.get_sku_stock(session.session_id, store_id)
            updated_skus: Dict[str, int] = {}

            if req.stock_map is not None:
                for sku_id, qty in req.stock_map.items():
                    clamped = max(0, int(qty))
                    current[str(sku_id)] = clamped
                    updated_skus[str(sku_id)] = clamped
                await self.state_store.set_sku_stock(
                    session.session_id, store_id, current
                )
            elif req.sku_id is not None:
                sku_key = str(req.sku_id)
                if req.qty is not None:
                    new_qty = max(0, int(req.qty))
                elif req.delta is not None:
                    new_qty = max(0, current.get(sku_key, 0) + int(req.delta))
                else:
                    new_qty = current.get(sku_key, 0)
                current[sku_key] = new_qty
                updated_skus[sku_key] = new_qty
                await self.state_store.set_sku_stock(
                    session.session_id, store_id, current
                )

            # Sync twin store_stocks if present
            twin = session.controller.pulse_twin
            if twin is not None and store_id in twin.store_stocks:
                twin.store_stocks[store_id].update(updated_skus)
                twin._dirty_stock_stores.add(store_id)

            payload: Dict[str, Any] = {
                "store_id": store_id,
                "stock_map": updated_skus,
            }
            if req.stockout_active is not None:
                payload["stockout_active"] = req.stockout_active

            resp = await asyncio.to_thread(
                session.controller.client.ingest_event,
                session.session_id,
                DomainEventType.INVENTORY_UPDATED,
                payload,
                sim_min,
                None,
                "wms-webhook",
            )
            await self.event_bus.publish_domain_event(
                DomainEvent(
                    event_type=DomainEventType.INVENTORY_UPDATED,
                    session_id=session.session_id,
                    sim_min=sim_min,
                    source="wms-webhook",
                    payload=payload,
                )
            )
            low_exists = any(q <= 0 for q in current.values())
            stockout_flag = (
                bool(req.stockout_active) if req.stockout_active is not None else low_exists
            )
            regime = OperationalRegime(resp.get("regime", OperationalRegime.NORMAL.value))

        await self.broadcast_snapshot(session.session_id)
        return StoreInventoryUpdateResponse(
            status="updated",
            session_id=session.session_id,
            store_id=store_id,
            updated_skus=updated_skus,
            stockout_active=stockout_flag,
            regime=regime,
        )

    # ------------------------------------------------------------------
    # WebSocket Snapshot Builder & Background Playback Ticker
    # ------------------------------------------------------------------
    async def build_ws_snapshot(self, session_id: str) -> OpsWsSnapshot:
        """Build exact Section 4.2 OpsWsSnapshot for WebSocket streaming."""
        session = self._get_session(session_id)
        ctrl = session.controller

        async with session.async_lock:
            if ctrl.pulse_twin is not None:
                snap = ctrl.pulse_twin.export_public_snapshot()
                kpis: Dict[str, WsKpiSummary] = {
                    "pulse": _kpi_summary_from_twin(ctrl.pulse_twin)
                }
                if ctrl.baseline_twin is not None:
                    kpis["baseline"] = _kpi_summary_from_twin(ctrl.baseline_twin)
                latencies = ctrl.pulse_twin.decision_latencies_ms
                solver_ms = (
                    float(latencies[-1])
                    if latencies
                    else session.last_solver_latency_ms
                )
                all_obs = ctrl.pulse_twin.obstacles.list_all()
            else:
                snap = await asyncio.to_thread(ctrl.client.get_state, session_id)
                kpis = {"pulse": _kpi_summary_from_snapshot(snap)}
                solver_ms = float(
                    snap.metadata.get("last_solver_ms", session.last_solver_latency_ms)
                )
                all_obs = list(snap.active_obstacles)

            stores = [
                WsStoreSummary(
                    id=s.store_id,
                    code=s.code,
                    name=s.name,
                    zone=s.zone,
                    lat=s.lat,
                    lon=s.lon,
                    x_km=round(s.x_km, 4),
                    z_km=round(s.z_km, 4),
                    active_pickers=s.active_pickers,
                    picker_util=round(s.picker_utilization, 3),
                    pending=s.queue_count,
                    picking=s.picking_count,
                    packed_wait=s.packed_wait_count,
                    stockout_active=s.stockout_active,
                    shutdown_active=s.shutdown_active,
                    orders_served=s.orders_served,
                    orders_substituted=s.orders_substituted,
                    orders_diverted_out=s.orders_diverted_out,
                    orders_cancelled=s.orders_cancelled,
                    ewma_residual_min=round(s.ewma_residual_min, 3),
                )
                for s in snap.stores
            ]

            def current_leg(rider_id: int) -> Optional[WsRiderLeg]:
                """Report progress along the current trip segment for street map playback."""
                if ctrl.pulse_twin is None:
                    return None
                runtime = ctrl.pulse_twin._rider_rt.get(rider_id)
                if runtime is None or runtime.leg_kind == "NONE":
                    return None
                trip = runtime.active_trip
                remaining = trip.stop_order_ids[runtime.active_drop_idx:] if trip else []
                fraction = runtime.leg_remaining_km / runtime.leg_total_km if runtime.leg_total_km else 0
                return WsRiderLeg(
                    origin=(runtime.leg_from_x, runtime.leg_from_z),
                    destination=(runtime.leg_to_x, runtime.leg_to_z),
                    progress=round(max(0.0, min(1.0, 1.0 - fraction)), 6),
                    remaining_drop_ids=remaining,
                )

            riders = [
                WsRiderSummary(
                    id=r.rider_id,
                    leg=current_leg(r.rider_id),
                    name=r.name,
                    lat=r.lat,
                    lon=r.lon,
                    x_km=round(r.x_km, 4),
                    z_km=round(r.z_km, 4),
                    status=r.status.value,
                    batch_size=r.batch_size,
                    speed_kmh=round(r.current_speed_kmh, 2),
                    consec_work_min=round(r.consec_work_min, 2),
                    max_consec_work_min=round(r.max_consec_work_min, 2),
                    on_break=(r.status == RiderStatus.ON_BREAK),
                    breaks_taken=r.breaks_taken,
                    home_store_id=r.home_store_id,
                    assigned_store_id=r.assigned_store_id,
                    assigned_order_ids=list(r.assigned_order_ids),
                    orders_delivered=r.orders_delivered,
                    total_km=round(r.total_km, 3),
                    empty_km=round(r.empty_km, 3),
                    dropped_for_rain=bool(r.dropped_for_rain),
                )
                for r in snap.riders
                if r.status != RiderStatus.OFF_SHIFT
            ]
            active_orders = [
                _order_to_ws_summary(o)
                for o in sorted(snap.active_orders, key=lambda o: not o.is_customer_injected)
                if o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
            ][:150]
            if ctrl.pulse_twin is not None:
                recent_deliv_src = list(ctrl.pulse_twin.completed_orders[-24:])
            else:
                recent_deliv_src = [
                    o for o in snap.active_orders if o.status == OrderStatus.DELIVERED
                ][-24:]
            recent_delivered = [
                _order_to_ws_summary(o) for o in reversed(recent_deliv_src)
            ]
            stockout_store_id = next(
                (s.store_id for s in snap.stores if s.stockout_active), None
            )
            alerts = _build_alerts_from_snapshot(snap, session)
            obs_responses = [_obstacle_to_response(session_id, o) for o in all_obs]

            return OpsWsSnapshot(
                session_id=session.session_id,
                sim_time_min=round(snap.sim_min, 4),
                clock=snap.clock,
                regime=snap.regime.value,
                solver_latency_ms=round(solver_ms, 3),
                is_raining=bool(snap.is_raining),
                fleet_drop_active=bool(snap.fleet_drop_active),
                stockout_store_id=stockout_store_id,
                overrides=dict(ctrl._active_overrides),
                kpis=kpis,
                stores=stores,
                riders=riders,
                active_orders=active_orders,
                recent_delivered=recent_delivered,
                alerts=alerts,
                active_obstacles=obs_responses,
                playback=session.playback.model_copy(),
            )

    async def broadcast_snapshot(self, session_id: str) -> None:
        """Broadcast latest OpsWsSnapshot to all subscribed WebSockets of session_id."""
        with self._registry_lock:
            session = self._sessions.get(session_id)
        if session is None or not session.subscribers:
            return

        snapshot = await self.build_ws_snapshot(session_id)
        pulse_kpi = snapshot.kpis.get("pulse")
        try:
            await self.event_bus.publish(
                STREAM_TICKS,
                {
                    "run_id": str(self._to_uuid(session_id)),
                    "ts": _utc_iso(),
                    "sim_min": float(snapshot.sim_time_min),
                    "regime": str(snapshot.regime),
                    "active_orders": int(
                        len(snapshot.active_orders)
                        if snapshot.active_orders
                        else (pulse_kpi.backlog if pulse_kpi else 0)
                    ),
                    "backlog_count": int(pulse_kpi.backlog if pulse_kpi else 0),
                    "solver_ms": float(session.last_solver_latency_ms),
                    "rolling_sla_pct": float(pulse_kpi.sla_pct if pulse_kpi else 100.0),
                    "rolling_eta_mae": float(pulse_kpi.eta_mae_min if pulse_kpi else 0.0),
                    "policy_mode": session.mode.value,
                    "riders": [
                        {
                            "rider_id": r.id,
                            "status": str(r.status),
                            "speed_kmh": r.speed_kmh,
                            "consec_work_min": r.consec_work_min,
                            "on_break": r.on_break,
                            "lat": r.lat,
                            "lon": r.lon,
                        }
                        for r in snapshot.riders
                    ],
                    "alerts": [
                        {
                            "sim_min": float(snapshot.sim_time_min),
                            "severity": a.severity,
                            "code": a.code,
                            "msg": a.msg,
                        }
                        for a in snapshot.alerts
                    ],
                },
            )
        except Exception as exc:
            logger.debug("STREAM_TICKS publish failed: %s", exc)
        payload = snapshot.model_dump(mode="json")
        dead: List[WebSocket] = []
        for ws in list(session.subscribers):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            session.subscribers.discard(ws)

    def _ensure_ticker_running(self, session: ManagedSession) -> None:
        """Ensure background playback asyncio.Task is running for session."""
        if session.ticker_task is not None and not session.ticker_task.done():
            return
        session.playback_error = None
        session.ticker_task = asyncio.create_task(
            self._playback_loop(session.session_id)
        )

    async def _playback_loop(self, session_id: str) -> None:
        """Background loop advancing 15s ticks at 1x/5x/20x and pushing WS snapshots."""
        try:
            while True:
                with self._registry_lock:
                    session = self._sessions.get(session_id)
                if session is None:
                    return

                if not session.subscribers and not session.pending_checkout():
                    if session.checkout_eta:
                        session.playback.playing = False
                        return
                    await asyncio.sleep(0.1)
                    continue
                if not session.playback.playing:
                    await asyncio.sleep(0.1)
                    continue

                speed = float(session.playback.speed)
                if speed >= 20.0:
                    ticks_per_step = 4
                    sleep_sec = 0.2
                elif speed >= 5.0:
                    ticks_per_step = 1
                    sleep_sec = 0.25
                else:
                    ticks_per_step = 1
                    sleep_sec = 0.75

                async with session.async_lock:
                    ctrl = session.controller
                    if (
                        ctrl.pulse_twin is not None
                        and ctrl.pulse_twin.sim_min >= ctrl.scenario_cfg.duration_min
                        and not session.pending_checkout()
                    ):
                        session.playback.playing = False
                    else:
                        step_res = await asyncio.to_thread(
                            ctrl.step_ticks, ticks_per_step
                        )
                        plan = step_res.get("last_plan")
                        if plan is not None:
                            session.last_plan = plan
                            session.last_solver_latency_ms = float(
                                plan.solver_latency_ms
                            )
                        session.playback.ticks_executed = ctrl._ticks_executed

                await self.broadcast_snapshot(session_id)
                await asyncio.sleep(sleep_sec)
        except asyncio.CancelledError:
            return

        except Exception:
            logger.exception("Playback failed in session %s", session_id)
            session.playback.playing = False
            session.playback_error = "Simulation stopped. Check the core engine and resume in Ops."

    async def register_ws(self, session_id: str, websocket: WebSocket) -> OpsWsSnapshot:
        """Register a WebSocket subscriber and auto-start ticker unless paused."""
        session = self._get_session(session_id)
        session.subscribers.add(websocket)
        if not session.manually_paused:
            session.playback.playing = True
        self._ensure_ticker_running(session)
        return await self.build_ws_snapshot(session_id)

    def unregister_ws(self, session_id: str, websocket: WebSocket) -> None:
        """Remove a WebSocket subscriber on disconnect."""
        with self._registry_lock:
            session = self._sessions.get(session_id)
        if session is not None:
            session.subscribers.discard(websocket)
            if not session.subscribers and session.pending_checkout() and session.manually_paused:
                session.manually_paused = False
                session.playback.playing = True
                self._ensure_ticker_running(session)

    async def handle_ws_control_frame(
        self, session_id: str, raw_text: str
    ) -> Optional[OpsWsSnapshot]:
        """Handle playback control frame (`play`/`pause`/`set_speed`/`step`/`jump`)."""
        session = self._get_session(session_id)
        frame = _parse_playback_frame(raw_text)
        action = frame.get("action")

        if action == "noop":
            return None
        if action == "ping":
            return await self.build_ws_snapshot(session_id)

        async with session.async_lock:
            if action == "pause":
                session.playback.playing = False
                session.manually_paused = True
            elif action == "play":
                session.playback.playing = True
                session.manually_paused = False
                if frame.get("speed") is not None:
                    session.playback.speed = max(0.25, min(50.0, float(frame["speed"])))
                self._ensure_ticker_running(session)
            elif action == "set_speed":
                if frame.get("speed") is not None:
                    session.playback.speed = max(0.25, min(50.0, float(frame["speed"])))
                session.playback.playing = True
                session.manually_paused = False
                self._ensure_ticker_running(session)
            elif action == "step":
                ticks = max(1, min(200, int(frame.get("ticks", 1))))
                step_res = await asyncio.to_thread(session.controller.step_ticks, ticks)
                plan = step_res.get("last_plan")
                if plan is not None:
                    session.last_plan = plan
                    session.last_solver_latency_ms = float(plan.solver_latency_ms)
                session.playback.ticks_executed = session.controller._ticks_executed
            elif action == "jump" and session.checkout_eta:
                # Rebuilding the world would erase customer orders and recycle IDs.
                pass
            elif action == "jump" and frame.get("target_min") is not None:
                target_min = float(frame["target_min"])
                preserve = bool(frame.get("preserve_obstacles", True))
                step_res = await asyncio.to_thread(
                    session.controller.jump_to_minute, target_min, preserve
                )
                plan = step_res.get("last_plan")
                if plan is not None:
                    session.last_plan = plan
                    session.last_solver_latency_ms = float(plan.solver_latency_ms)
                session.playback.ticks_executed = session.controller._ticks_executed

        return await self.build_ws_snapshot(session_id)

    # ------------------------------------------------------------------
    # Async Benchmark Execution & SHA-256 Scorecard
    # ------------------------------------------------------------------
    async def start_benchmark(
        self, req: BenchmarkRunRequest
    ) -> BenchmarkScorecardResponse:
        """Launch an asynchronous A/B or ablation benchmark job and return initial status."""
        job_id = f"bench-{uuid.uuid4().hex[:10]}"
        scorecard = BenchmarkScorecardResponse(
            job_id=job_id,
            status="pending",
            mode=req.mode,
            created_at_utc=_utc_iso(),
            scenarios=list(req.scenarios),
        )
        with self._registry_lock:
            self._benchmark_jobs[job_id] = scorecard
            task = asyncio.create_task(self._run_benchmark_job(job_id, req))
            self._benchmark_tasks[job_id] = task
        return scorecard.model_copy(deep=True)

    async def get_benchmark_scorecard(
        self, job_id: str
    ) -> BenchmarkScorecardResponse:
        """Retrieve current status and SHA-256 scorecard for a benchmark job."""
        with self._registry_lock:
            job = self._benchmark_jobs.get(job_id)
        if job is None:
            raise JobNotFoundError(f"Benchmark job '{job_id}' not found")
        return job.model_copy(deep=True)

    async def list_benchmarks(self) -> List[BenchmarkScorecardResponse]:
        """List all tracked benchmark jobs in reverse chronological order."""
        with self._registry_lock:
            jobs = list(self._benchmark_jobs.values())
        jobs.sort(key=lambda j: j.created_at_utc, reverse=True)
        return [j.model_copy(deep=True) for j in jobs]

    def _execute_single_scenario_benchmark(
        self,
        job_id: str,
        scenario_id: str,
        req: BenchmarkRunRequest,
    ) -> ScenarioBenchmarkResult:
        """Run one deterministic A/B (and optional ablation) benchmark synchronously."""
        ctrl = DualLockstepController(
            scenario=scenario_id,
            mode=RuntimeMode.DUAL_LOCKSTEP_AB,
            seed=req.seed,
            core_engine_url=self.core_engine_url,
            record_safety_ticks=True,
        )
        try:
            if req.preset_name:
                ctrl.apply_preset(
                    req.preset_name,
                    start_min=req.start_min if req.start_min > 0.0 else None,
                )
            if req.start_min > 0.0:
                ctrl.jump_to_minute(req.start_min, preserve_obstacles=True)

            if req.window_min is not None:
                ticks = max(1, int(math.ceil(req.window_min / ctrl.dt_min)))
                ctrl.step_ticks(ticks)
                drain_ticks = max(0, int(round(req.drain_min / ctrl.dt_min)))
                if drain_ticks > 0:
                    ctrl.step_ticks(drain_ticks)
                assert ctrl.pulse_twin is not None and ctrl.baseline_twin is not None
                pulse_kpis = compute_kpis(ctrl.pulse_twin)
                baseline_kpis = compute_kpis(ctrl.baseline_twin)
                enforce_mae = False
                pulse_safety = verify_safety_audit(
                    pulse_kpis, enforce_eta_mae=enforce_mae
                )
                baseline_safety = verify_safety_audit(
                    baseline_kpis, enforce_eta_mae=False
                )
                duration_ran = float(ctrl.pulse_twin.sim_min - req.start_min)
            else:
                run_res = ctrl.run_full_day(drain_min=req.drain_min)
                assert run_res.pulse_kpis is not None and run_res.pulse_safety is not None
                pulse_kpis = run_res.pulse_kpis
                baseline_kpis = run_res.baseline_kpis
                pulse_safety = run_res.pulse_safety
                baseline_safety = run_res.baseline_safety
                enforce_mae = req.verify_safety
                duration_ran = float(run_res.sim_min)

            written = export_run_artifacts(
                ctrl.pulse_twin,
                pulse_kpis,
                self._parquet_dir / job_id,
                run_id=f"{job_id}-{scenario_id.lower()}",
                enforce_eta_mae=enforce_mae,
            )
            manifest_path = Path(written["manifest.json"])
            manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
            cfg_sha = hashlib.sha256(
                f"{job_id}:{ctrl.scenario_cfg.scenario_id}:{ctrl.mode.value}:{ctrl.seed}".encode(
                    "utf-8"
                )
            ).hexdigest()
            manifest_data.setdefault("scenario_id", ctrl.scenario_cfg.scenario_id)
            manifest_data.setdefault("runtime_mode", ctrl.mode.value)
            manifest_data.setdefault("seed", int(ctrl.seed))
            manifest_data.setdefault("sim_min", round(float(ctrl.pulse_twin.sim_min), 3))
            manifest_data.setdefault("config_sha256", cfg_sha)
            manifest_data.setdefault("safety_passed", bool(pulse_safety.passed))
            manifest_path.write_text(
                json.dumps(manifest_data, indent=2), encoding="utf-8"
            )

            ablation_deltas: Optional[Dict[str, Any]] = None
            if req.mode == "ABLATION":
                ab_ctrl = DualLockstepController(
                    scenario=scenario_id,
                    mode=RuntimeMode.SIMULATION,
                    seed=req.seed,
                    core_engine_url=self.core_engine_url,
                    record_safety_ticks=False,
                )
                try:
                    if req.preset_name:
                        ab_ctrl.apply_preset(
                            req.preset_name,
                            start_min=req.start_min if req.start_min > 0.0 else None,
                        )
                    if req.start_min > 0.0:
                        ab_ctrl.jump_to_minute(req.start_min, preserve_obstacles=True)
                    ab_ctrl.set_override(max_batch_override=1)
                    win = req.window_min if req.window_min is not None else 30.0
                    ab_ticks = max(1, int(math.ceil(win / ab_ctrl.dt_min)))
                    ab_ctrl.step_ticks(ab_ticks)
                    no_batch_kpis = compute_kpis(ab_ctrl.pulse_twin)
                    ablation_deltas = {
                        "variant": "no_micro_batching_k1",
                        "avg_delivery_min_delta": round(
                            no_batch_kpis.avg_delivery_min - pulse_kpis.avg_delivery_min,
                            2,
                        ),
                        "within_sla_pct_delta": round(
                            no_batch_kpis.within_sla_pct - pulse_kpis.within_sla_pct,
                            2,
                        ),
                    }
                finally:
                    ab_ctrl.close()

            return ScenarioBenchmarkResult(
                scenario_id=ctrl.scenario_cfg.scenario_id,
                seed=ctrl.seed,
                duration_min=round(max(0.0, duration_ran), 2),
                pulse_kpis=pulse_kpis.model_dump(mode="json"),
                baseline_kpis=(
                    baseline_kpis.model_dump(mode="json")
                    if baseline_kpis is not None
                    else None
                ),
                pulse_safety=pulse_safety.model_dump(mode="json"),
                baseline_safety=(
                    baseline_safety.model_dump(mode="json")
                    if baseline_safety is not None
                    else None
                ),
                ablation_deltas=ablation_deltas,
                artifact_manifest=manifest_data,
            )
        finally:
            ctrl.close()

    async def _run_benchmark_job(
        self, job_id: str, req: BenchmarkRunRequest
    ) -> None:
        """Background task executing benchmark scenarios and recording SHA-256 digest."""
        with self._registry_lock:
            job = self._benchmark_jobs[job_id]
            job.status = "running"

        db_job_id: Optional[UUID] = None
        if self._db_pool_active():
            try:
                db_row = await benchmarks_repo.create_job(
                    BenchmarkJobCreate(request=req.model_dump(mode="json"))
                )
                db_job_id = db_row.job_id
                await benchmarks_repo.update_job(db_job_id, status="RUNNING")
            except Exception as exc:
                logger.debug("Benchmark DB create_job failed: %s", exc)

        try:
            results: List[ScenarioBenchmarkResult] = []
            for scenario_id in req.scenarios:
                res = await asyncio.to_thread(
                    self._execute_single_scenario_benchmark, job_id, scenario_id, req
                )
                results.append(res)

            avg_pulse_sla = (
                sum(r.pulse_kpis.get("within_sla_pct", 0.0) for r in results)
                / max(1, len(results))
            )
            avg_pulse_deliv = (
                sum(r.pulse_kpis.get("avg_delivery_min", 0.0) for r in results)
                / max(1, len(results))
            )
            all_safe = all(r.pulse_safety.get("passed", False) for r in results)

            summary = {
                "scenario_count": len(results),
                "mean_pulse_sla_pct": round(avg_pulse_sla, 2),
                "mean_pulse_avg_delivery_min": round(avg_pulse_deliv, 2),
                "all_safety_audits_passed": all_safe,
            }
            canonical = json.dumps(
                {
                    "job_id": job_id,
                    "mode": req.mode,
                    "results": [r.model_dump(mode="json") for r in results],
                    "aggregate_summary": summary,
                },
                sort_keys=True,
            )
            digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()

            with self._registry_lock:
                job = self._benchmark_jobs[job_id]
                job.results = results
                job.aggregate_summary = summary
                job.sha256_digest = digest
                job.completed_at_utc = _utc_iso()
                job.status = "completed"

            if db_job_id is not None:
                self._spawn_db_task(
                    benchmarks_repo.update_job(
                        db_job_id,
                        status="DONE",
                        scorecard={
                            "aggregate_summary": summary,
                            "results": [r.model_dump(mode="json") for r in results],
                        },
                        scorecard_sha256=digest,
                    ),
                    "benchmark_done",
                )
        except Exception as exc:
            with self._registry_lock:
                job = self._benchmark_jobs[job_id]
                job.status = "failed"
                job.error = str(exc)
                job.completed_at_utc = _utc_iso()

            if db_job_id is not None:
                self._spawn_db_task(
                    benchmarks_repo.update_job(
                        db_job_id,
                        status="FAILED",
                        error=str(exc),
                    ),
                    "benchmark_failed",
                )

    # ------------------------------------------------------------------
    # Read-Only Copilot Context Snapshot Extractor
    # ------------------------------------------------------------------
    async def build_copilot_context(
        self,
        session_id: Optional[str] = None,
        include_baseline_comparison: bool = True,
        tenant_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Extract a strictly read-only operational snapshot for the Advisory Copilot."""
        session = self._resolve_existing_session(session_id, tenant_id=tenant_id)
        if session is None:
            return self._empty_copilot_context(session_id)
        ctrl = session.controller

        async with session.async_lock:
            if ctrl.pulse_twin is not None:
                snap = ctrl.pulse_twin.export_public_snapshot()
                pulse_kpis = compute_kpis(ctrl.pulse_twin).model_dump(mode="json")
                baseline_kpis = (
                    compute_kpis(ctrl.baseline_twin).model_dump(mode="json")
                    if (include_baseline_comparison and ctrl.baseline_twin is not None)
                    else None
                )
            else:
                snap = await asyncio.to_thread(
                    ctrl.client.get_state, session.session_id
                )
                pulse_kpis = _kpi_summary_from_snapshot(snap).model_dump(mode="json")
                baseline_kpis = None

            riders_active = [r for r in snap.riders if r.status != RiderStatus.OFF_SHIFT]
            status_counts: Dict[str, int] = {}
            max_consec = 0.0
            speeds: List[float] = []
            for r in riders_active:
                status_counts[r.status.value] = status_counts.get(r.status.value, 0) + 1
                max_consec = max(max_consec, r.consec_work_min)
                if r.current_speed_kmh > 0.0:
                    speeds.append(r.current_speed_kmh)

            return {
                "session_id": session.session_id,
                "mode": session.mode.value,
                "scenario_id": session.scenario_id,
                "seed": session.seed,
                "sim_time_min": round(snap.sim_min, 3),
                "clock": snap.clock,
                "regime": snap.regime.value,
                "is_raining": snap.is_raining,
                "rain_speed_cap_kmh": snap.rain_speed_cap_kmh,
                "fleet_drop_active": snap.fleet_drop_active,
                "overrides": dict(ctrl._active_overrides),
                "kpis": {
                    "pulse": pulse_kpis,
                    "baseline": baseline_kpis,
                },
                "stores": [
                    {
                        "store_id": s.store_id,
                        "name": s.name,
                        "zone": s.zone,
                        "picker_utilization": round(s.picker_utilization, 3),
                        "queue_count": s.queue_count,
                        "picking_count": s.picking_count,
                        "packed_wait_count": s.packed_wait_count,
                        "stockout_active": s.stockout_active,
                        "shutdown_active": s.shutdown_active,
                        "orders_substituted": s.orders_substituted,
                        "orders_diverted_out": s.orders_diverted_out,
                        "orders_cancelled": s.orders_cancelled,
                        "ewma_residual_min": round(s.ewma_residual_min, 3),
                    }
                    for s in snap.stores
                ],
                "rider_summary": {
                    "active_count": len(riders_active),
                    "status_counts": status_counts,
                    "max_consec_work_min": round(max_consec, 2),
                    "avg_moving_speed_kmh": round(sum(speeds) / len(speeds), 2)
                    if speeds
                    else 0.0,
                },
                "active_obstacles": [
                    _obstacle_to_response(session.session_id, o).model_dump(mode="json")
                    for o in snap.active_obstacles
                ],
                "alerts": [
                    a.model_dump(mode="json")
                    for a in _build_alerts_from_snapshot(snap, session)
                ],
            }
