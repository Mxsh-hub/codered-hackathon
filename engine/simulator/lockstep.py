"""Keep-alive HTTP client for Port 8001 PulseCoreEngine and DualLockstepController."""

from __future__ import annotations

import math
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple, Union

import httpx
from pydantic import BaseModel, ConfigDict, Field

from engine.evaluation.kpi import SimulationKPIs, compute_kpis
from engine.evaluation.safety_audit import SafetyAuditResult, verify_safety_audit
from engine.shared.config import settings
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    DispatchPlan,
    DomainEvent,
    DomainEventType,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.simulator.baseline import BaselinePolicy
from engine.simulator.twin import (
    ScenarioConfig,
    ScenarioLoader,
    SimPyWorldTwin,
    format_sim_clock,
)
from engine.world.obstacles import build_chaos_preset


class CoreEngineHttpClient:
    """Persistent keep-alive HTTP client for standalone Port 8001 PulseCoreEngine."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout_sec: float = 10.0,
        client: Optional[httpx.Client] = None,
    ) -> None:
        """Initialize persistent keep-alive httpx.Client targeting CORE_ENGINE_URL."""
        self.base_url = (base_url or settings.CORE_ENGINE_URL).rstrip("/")
        self._owns_client = client is None
        self._client: httpx.Client = client or httpx.Client(
            base_url=self.base_url,
            timeout=timeout_sec,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )

    def __enter__(self) -> "CoreEngineHttpClient":
        """Enter context manager returning self."""
        return self

    def __exit__(self, *_exc: Any) -> None:
        """Close owned HTTP connection pool on context exit."""
        self.close()

    def close(self) -> None:
        """Close the underlying httpx.Client if owned by this instance."""
        if self._owns_client:
            self._client.close()

    def health(self) -> Dict[str, Any]:
        """Call GET /health on the standalone Core Engine service."""
        resp = self._client.get("/health")
        resp.raise_for_status()
        return dict(resp.json())

    def wait_until_ready(
        self, timeout_sec: float = 15.0, poll_interval_sec: float = 0.15
    ) -> Dict[str, Any]:
        """Poll GET /health until Port 8001 responds 200 OK or raise TimeoutError."""
        deadline = time.perf_counter() + max(0.1, float(timeout_sec))
        last_err: Optional[Exception] = None
        while time.perf_counter() < deadline:
            try:
                body = self.health()
                if body.get("status") == "ok":
                    return body
            except httpx.HTTPError as exc:
                last_err = exc
            time.sleep(poll_interval_sec)
        raise TimeoutError(
            f"CoreEngineHttpClient timed out waiting for {self.base_url}/health: {last_err}"
        )

    def create_session(
        self,
        session_id: Optional[str] = None,
        runtime_mode: Union[RuntimeMode, str] = RuntimeMode.SIMULATION,
        sim_min: float = 0.0,
        clock: str = "07:00:00",
        stores: Optional[Sequence[DarkStoreState]] = None,
        riders: Optional[Sequence[RiderState]] = None,
        active_orders: Optional[Sequence[OrderEvent]] = None,
        active_obstacles: Optional[Sequence[ActiveObstacle]] = None,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Create and initialize a session on Port 8001."""
        mode_val = (
            runtime_mode.value
            if isinstance(runtime_mode, RuntimeMode)
            else str(runtime_mode)
        )
        payload: Dict[str, Any] = {
            "runtime_mode": mode_val,
            "sim_min": float(sim_min),
            "clock": str(clock),
            "riders": [
                r.model_dump(mode="json") if isinstance(r, RiderState) else dict(r)
                for r in (riders or [])
            ],
            "active_orders": [
                o.model_dump(mode="json") if isinstance(o, OrderEvent) else dict(o)
                for o in (active_orders or [])
            ],
            "active_obstacles": [
                obs.model_dump(mode="json")
                if isinstance(obs, ActiveObstacle)
                else dict(obs)
                for obs in (active_obstacles or [])
            ],
            "metadata": dict(metadata or {}),
        }
        if session_id is not None:
            payload["session_id"] = session_id
        if stores is not None:
            payload["stores"] = [
                s.model_dump(mode="json") if isinstance(s, DarkStoreState) else dict(s)
                for s in stores
            ]
        if sku_stocks is not None:
            payload["sku_stocks"] = {
                int(sid): {str(k): int(v) for k, v in smap.items()}
                for sid, smap in sku_stocks.items()
            }

        resp = self._client.post("/v1/engine/sessions", json=payload)
        resp.raise_for_status()
        return dict(resp.json())

    def get_state(self, session_id: str) -> WorldSnapshot:
        """Fetch current WorldSnapshot for an active session."""
        resp = self._client.get(f"/v1/engine/sessions/{session_id}/state")
        resp.raise_for_status()
        return WorldSnapshot.model_validate(resp.json())

    def ingest_event(
        self,
        session_id: str,
        event_type: Union[DomainEvent, DomainEventType, str],
        payload: Optional[Dict[str, Any]] = None,
        sim_min: Optional[float] = None,
        event_id: Optional[str] = None,
        source: str = "lockstep",
    ) -> Dict[str, Any]:
        """Ingest a normalized DomainEvent into Port 8001."""
        if isinstance(event_type, DomainEvent):
            body: Dict[str, Any] = {
                "event_id": event_type.event_id,
                "event_type": event_type.event_type.value,
                "session_id": session_id,
                "sim_min": event_type.sim_min if sim_min is None else float(sim_min),
                "source": event_type.source,
                "payload": dict(event_type.payload),
            }
        else:
            ev_val = (
                event_type.value
                if isinstance(event_type, DomainEventType)
                else str(event_type)
            )
            body = {
                "event_type": ev_val,
                "session_id": session_id,
                "source": source,
                "payload": dict(payload or {}),
            }
            if sim_min is not None:
                body["sim_min"] = float(sim_min)
            if event_id is not None:
                body["event_id"] = event_id

        resp = self._client.post(
            f"/v1/engine/sessions/{session_id}/events", json=body
        )
        resp.raise_for_status()
        return dict(resp.json())

    def solve_tick(
        self,
        session_id: str,
        sim_min: Optional[float] = None,
        clock: Optional[str] = None,
        overrides: Optional[Dict[str, Any]] = None,
        snapshot: Optional[WorldSnapshot] = None,
    ) -> DispatchPlan:
        """Synchronize optional WorldSnapshot and solve one 15s optimization tick."""
        body: Dict[str, Any] = {}
        if snapshot is not None:
            body["snapshot"] = snapshot.model_dump(mode="json")
        if sim_min is not None:
            body["sim_min"] = float(sim_min)
        if clock is not None:
            body["clock"] = str(clock)
        if overrides is not None:
            body["overrides"] = dict(overrides)

        resp = self._client.post(
            f"/v1/engine/sessions/{session_id}/tick",
            json=body if body else None,
        )
        resp.raise_for_status()
        return DispatchPlan.model_validate(resp.json())

    def quote(
        self,
        session_id: str,
        order: Optional[OrderEvent] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        """Request a sub-50ms decomposed checkout ETA quote from Port 8001."""
        if order is not None:
            payload: Dict[str, Any] = {
                "order_id": order.order_id,
                "x_km": order.x_km,
                "z_km": order.z_km,
                "lat": order.lat,
                "lon": order.lon,
                "sku_ids": list(order.sku_ids),
                "item_count": order.item_count,
                "basket_value_inr": order.basket_value_inr,
                "basket_weight_kg": order.basket_weight_kg,
                "is_gated_society": order.is_gated_society,
                "accepts_substitution": order.accepts_substitution,
                "promised_sla_min": order.promised_sla_min,
            }
            payload.update(kwargs)
        else:
            payload = dict(kwargs)

        resp = self._client.post(
            f"/v1/engine/sessions/{session_id}/quote", json=payload
        )
        resp.raise_for_status()
        return dict(resp.json())

    def override(
        self,
        session_id: str,
        max_batch_override: Optional[int] = None,
        nudge_credit_inr: Optional[float] = None,
        force_rebalance: Optional[bool] = None,
        kill_switch: Optional[bool] = None,
        kill_switch_to_baseline: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """Update live operator overrides on Port 8001."""
        payload: Dict[str, Any] = {}
        if max_batch_override is not None:
            payload["max_batch_override"] = int(max_batch_override)
        if nudge_credit_inr is not None:
            payload["nudge_credit_inr"] = float(nudge_credit_inr)
        if force_rebalance is not None:
            payload["force_rebalance"] = bool(force_rebalance)
        if kill_switch is not None:
            payload["kill_switch"] = bool(kill_switch)
        if kill_switch_to_baseline is not None:
            payload["kill_switch_to_baseline"] = bool(kill_switch_to_baseline)

        resp = self._client.post(
            f"/v1/engine/sessions/{session_id}/override", json=payload
        )
        resp.raise_for_status()
        return dict(resp.json())

    def delete_session(self, session_id: str) -> Dict[str, Any]:
        """Delete an active engine session on Port 8001."""
        resp = self._client.delete(f"/v1/engine/sessions/{session_id}")
        resp.raise_for_status()
        return dict(resp.json())


class LockstepRunResult(BaseModel):
    """Structured summary returned by DualLockstepController.run_full_day()."""

    model_config = ConfigDict(from_attributes=True)

    mode: RuntimeMode
    scenario_id: str
    seed: int
    session_id: str
    sim_min: float
    ticks_executed: int
    pulse_kpis: Optional[SimulationKPIs] = None
    baseline_kpis: Optional[SimulationKPIs] = None
    pulse_safety: Optional[SafetyAuditResult] = None
    baseline_safety: Optional[SafetyAuditResult] = None
    live_snapshot: Optional[WorldSnapshot] = None

    @property
    def pulse(self) -> Optional[SimulationKPIs]:
        """Alias for pulse_kpis."""
        return self.pulse_kpis

    @property
    def baseline(self) -> Optional[SimulationKPIs]:
        """Alias for baseline_kpis."""
        return self.baseline_kpis

    def __getitem__(self, key: str) -> Any:
        """Allow dict-style indexing for downstream ergonomics."""
        if key == "pulse":
            return self.pulse_kpis
        if key == "baseline":
            return self.baseline_kpis
        return getattr(self, key)

    def get(self, key: str, default: Any = None) -> Any:
        """Dict-style safe attribute lookup."""
        try:
            return self[key]
        except AttributeError:
            return default


class DualLockstepController:
    """
    Lockstep orchestrator driving BaselinePolicy and Port 8001 PulseCoreEngine.

    Supports ``DUAL_LOCKSTEP_AB``, ``SIMULATION``, ``HYBRID``, and ``LIVE`` modes,
    guaranteeing identical scenarios, CRN stochastic fluctuations, and stackable
    obstacles across both policies while keeping simulator/world decoupled from Port 8001.
    """

    def __init__(
        self,
        scenario: Union[str, Path, ScenarioConfig] = "SC-01",
        mode: Union[RuntimeMode, str] = RuntimeMode.DUAL_LOCKSTEP_AB,
        seed: Optional[int] = None,
        session_id: Optional[str] = None,
        core_engine_url: Optional[str] = None,
        http_client: Optional[CoreEngineHttpClient] = None,
        timeout_sec: float = 15.0,
        record_safety_ticks: bool = True,
    ) -> None:
        """Initialize Twins (when simulated), HTTP client, and Port 8001 session."""
        self.mode: RuntimeMode = (
            mode if isinstance(mode, RuntimeMode) else RuntimeMode(str(mode))
        )
        self.scenario_cfg: ScenarioConfig = (
            scenario
            if isinstance(scenario, ScenarioConfig)
            else ScenarioLoader.load(scenario)
        )
        self.seed: int = int(self.scenario_cfg.seed if seed is None else seed)
        self.session_id: str = session_id or (
            f"lockstep-{self.scenario_cfg.scenario_id.lower()}-{uuid.uuid4().hex[:8]}"
        )
        self.record_safety_ticks: bool = bool(record_safety_ticks)
        self._owns_client: bool = http_client is None
        self.client: CoreEngineHttpClient = http_client or CoreEngineHttpClient(
            base_url=core_engine_url,
            timeout_sec=timeout_sec,
        )

        self._custom_obstacles: Dict[str, ActiveObstacle] = {}
        self._removed_obstacle_ids: Set[str] = set()
        self._active_overrides: Dict[str, Any] = {}
        self._last_synced_stocks: Dict[int, Dict[str, int]] = {}
        self._last_synced_obs_sig: Tuple[Tuple[str, bool, float], ...] = ()
        self._seen_live_order_ids: Set[int] = set()
        self._live_sim_min: float = 0.0
        self._ticks_executed: int = 0
        self._session_initialized: bool = False

        self.pulse_twin: Optional[SimPyWorldTwin] = None
        self.baseline_twin: Optional[SimPyWorldTwin] = None
        self.baseline_policy: Optional[BaselinePolicy] = None
        self._build_twins()
        self._init_remote_session()

    def __enter__(self) -> "DualLockstepController":
        """Enter context manager returning self."""
        return self

    def __exit__(self, *_exc: Any) -> None:
        """Clean up remote session and HTTP client on exit."""
        self.close()

    def close(self) -> None:
        """Delete Port 8001 session and close owned HTTP connections."""
        if self._session_initialized:
            try:
                self.client.delete_session(self.session_id)
            except httpx.HTTPError:
                pass
            self._session_initialized = False
        if self._owns_client:
            self.client.close()

    @property
    def dt_min(self) -> float:
        """Tick duration in simulation minutes (default 0.25 min = 15s)."""
        return max(0.05, float(self.scenario_cfg.tick_sec) / 60.0)

    def _build_twins(self) -> None:
        """Instantiate SimPyWorldTwin instances according to RuntimeMode."""
        if self.mode == RuntimeMode.LIVE:
            self.pulse_twin = None
            self.baseline_twin = None
            self.baseline_policy = None
            return

        self.pulse_twin = SimPyWorldTwin(
            scenario=self.scenario_cfg,
            seed=self.seed,
            session_id=self.session_id,
            runtime_mode=self.mode,
            intake_callback=self._intake_via_http,
            record_safety_ticks=self.record_safety_ticks,
        )
        if self.mode == RuntimeMode.DUAL_LOCKSTEP_AB:
            self.baseline_policy = BaselinePolicy(
                detour_factor=self.scenario_cfg.road_detour_factor
            )
            self.baseline_twin = SimPyWorldTwin(
                scenario=self.scenario_cfg,
                seed=self.seed,
                session_id=f"{self.session_id}-baseline",
                runtime_mode=self.mode,
                policy=self.baseline_policy,
                record_safety_ticks=self.record_safety_ticks,
            )
        else:
            self.baseline_policy = None
            self.baseline_twin = None

    def _reapply_user_obstacles_to_twins(self) -> None:
        """Apply custom injected obstacles and deletions identically to active twins."""
        for twin in (self.pulse_twin, self.baseline_twin):
            if twin is None:
                continue
            for oid in self._removed_obstacle_ids:
                twin.remove_obstacle(oid)
            for obs in self._custom_obstacles.values():
                twin.inject_obstacle(obs.model_copy(deep=True))

    def _init_remote_session(self) -> None:
        """Ensure Port 8001 is ready and initialize the remote engine session."""
        self.client.wait_until_ready(timeout_sec=10.0)
        if self._session_initialized:
            try:
                self.client.delete_session(self.session_id)
            except httpx.HTTPError:
                pass
            self._session_initialized = False

        if self.pulse_twin is not None:
            snap = self.pulse_twin.export_public_snapshot()
            self.client.create_session(
                session_id=self.session_id,
                runtime_mode=self.mode,
                sim_min=snap.sim_min,
                clock=snap.clock,
                stores=snap.stores,
                riders=snap.riders,
                active_orders=snap.active_orders,
                active_obstacles=snap.active_obstacles,
                sku_stocks=self.pulse_twin.store_stocks,
                metadata=snap.metadata,
            )
            self._last_synced_stocks = {
                sid: dict(smap) for sid, smap in self.pulse_twin.store_stocks.items()
            }
            self.pulse_twin.pop_dirty_stock_stores()
            self._last_synced_obs_sig = tuple(
                (o.obstacle_id, o.active, float(o.severity))
                for o in snap.active_obstacles
            )
        else:
            self.client.create_session(
                session_id=self.session_id,
                runtime_mode=self.mode,
                sim_min=self._live_sim_min,
                clock=format_sim_clock(
                    self._live_sim_min, self.scenario_cfg.start_hour
                ),
            )
            self._last_synced_stocks = {}
            self._last_synced_obs_sig = ()

        if self._active_overrides:
            self.client.override(self.session_id, **self._active_overrides)
        self._session_initialized = True

    def _sync_dirty_stocks_to_remote(
        self, snap: WorldSnapshot, order: Optional[OrderEvent] = None
    ) -> None:
        """Push stockout/restock SKU deltas from pulse_twin to Port 8001 StateStore."""
        if self.pulse_twin is None:
            return
        dirty = self.pulse_twin.pop_dirty_stock_stores()
        if not dirty:
            return

        order_skus = set(order.sku_ids) if order is not None else set()
        store_by_id = {s.store_id: s for s in snap.stores}

        for sid, cur_map in dirty.items():
            prev_map = self._last_synced_stocks.setdefault(sid, {})
            delta_map: Dict[str, int] = {}
            for sku_id, cur_qty in cur_map.items():
                prev_qty = prev_map.get(sku_id, cur_qty)
                if cur_qty == prev_qty:
                    continue
                crossed_zero = (prev_qty > 0) != (cur_qty > 0)
                low_stock_change = cur_qty <= 5 or prev_qty <= 5
                large_jump = abs(cur_qty - prev_qty) >= 10
                if (
                    crossed_zero
                    or low_stock_change
                    or large_jump
                    or sku_id in order_skus
                ):
                    delta_map[sku_id] = cur_qty

            if delta_map:
                store_state = store_by_id.get(sid)
                payload: Dict[str, Any] = {
                    "store_id": sid,
                    "stock_map": delta_map,
                }
                if store_state is not None:
                    payload["stockout_active"] = store_state.stockout_active
                    payload["low_stock_skus"] = list(store_state.low_stock_skus)
                self.client.ingest_event(
                    session_id=self.session_id,
                    event_type=DomainEventType.INVENTORY_UPDATED,
                    sim_min=snap.sim_min,
                    payload=payload,
                )
                prev_map.update(delta_map)

    def _sync_obstacle_transitions_to_remote(self, snap: WorldSnapshot) -> None:
        """Notify Port 8001 immediately when active obstacles start, change, or expire."""
        cur_sig = tuple(
            (o.obstacle_id, o.active, float(o.severity))
            for o in snap.active_obstacles
        )
        if cur_sig == self._last_synced_obs_sig:
            return

        cur_by_id = {o.obstacle_id: o for o in snap.active_obstacles}
        prev_ids = {item[0] for item in self._last_synced_obs_sig}

        for obs_id in prev_ids - set(cur_by_id.keys()):
            self.client.ingest_event(
                session_id=self.session_id,
                event_type=DomainEventType.OBSTACLE_INJECTED,
                sim_min=snap.sim_min,
                payload={"action": "remove", "obstacle_id": obs_id},
            )
        for obs in snap.active_obstacles:
            self.client.ingest_event(
                session_id=self.session_id,
                event_type=DomainEventType.OBSTACLE_INJECTED,
                sim_min=snap.sim_min,
                payload={"action": "upsert", "obstacle": obs.model_dump(mode="json")},
            )
        self._last_synced_obs_sig = cur_sig

    def _intake_via_http(
        self,
        order: OrderEvent,
        snap: WorldSnapshot,
        _store_stocks: Dict[int, Dict[str, int]],
    ) -> Dict[str, Any]:
        """SimPyWorldTwin intake_callback querying Port 8001 /quote over HTTP."""
        self._sync_dirty_stocks_to_remote(snap, order=order)
        self._sync_obstacle_transitions_to_remote(snap)
        return self.client.quote(
            session_id=self.session_id,
            order=order,
            sim_min=snap.sim_min,
        )

    def _pull_hybrid_live_orders(self) -> None:
        """In HYBRID mode, merge any externally placed live Port 8001 orders into pulse_twin."""
        if self.mode != RuntimeMode.HYBRID or self.pulse_twin is None:
            return
        remote_snap = self.client.get_state(self.session_id)
        local_ids = {o.order_id for o in self.pulse_twin.active_orders} | {
            o.order_id for o in self.pulse_twin.completed_orders
        } | {
            o.order_id for o in self.pulse_twin.cancelled_orders
        }
        for order in remote_snap.active_orders:
            if (
                order.order_id in local_ids
                or order.order_id in self._seen_live_order_ids
                or order.status in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
            ):
                continue
            self._seen_live_order_ids.add(order.order_id)
            self.pulse_twin.inject_customer_order(
                order_id=order.order_id,
                x_km=order.x_km,
                z_km=order.z_km,
                lat=order.lat,
                lon=order.lon,
                sku_ids=list(order.sku_ids),
                item_count=order.item_count,
                basket_value_inr=order.basket_value_inr,
                basket_weight_kg=order.basket_weight_kg,
                is_gated_society=order.is_gated_society,
                accepts_substitution=order.accepts_substitution,
                accepts_flex_nudge=order.accepts_flex_nudge,
                customer_label=order.customer_label,
            )

    def inject_obstacle(
        self, obstacle: Union[ActiveObstacle, Dict[str, Any]]
    ) -> ActiveObstacle:
        """Inject or update an ActiveObstacle identically across Twins and Port 8001."""
        obs = (
            obstacle.model_copy(deep=True)
            if isinstance(obstacle, ActiveObstacle)
            else ActiveObstacle.model_validate(obstacle)
        )
        self._removed_obstacle_ids.discard(obs.obstacle_id)
        self._custom_obstacles[obs.obstacle_id] = obs

        if self.pulse_twin is not None:
            self.pulse_twin.inject_obstacle(obs.model_copy(deep=True))
        if self.baseline_twin is not None:
            self.baseline_twin.inject_obstacle(obs.model_copy(deep=True))

        sim_min = self.pulse_twin.sim_min if self.pulse_twin is not None else self._live_sim_min
        if obs.active and obs.start_min <= sim_min and (obs.end_min is None or sim_min < obs.end_min):
            self.client.ingest_event(
                session_id=self.session_id,
                event_type=DomainEventType.OBSTACLE_INJECTED,
                sim_min=sim_min,
                payload={"action": "upsert", "obstacle": obs.model_dump(mode="json")},
            )
            if self.pulse_twin is not None:
                snap = self.pulse_twin.export_public_snapshot()
                self._last_synced_obs_sig = tuple(
                    (o.obstacle_id, o.active, float(o.severity))
                    for o in snap.active_obstacles
                )
        return obs

    def remove_obstacle(self, obstacle_id: str) -> None:
        """Remove an obstacle identically from Twins and Port 8001."""
        self._custom_obstacles.pop(obstacle_id, None)
        self._removed_obstacle_ids.add(obstacle_id)
        if self.pulse_twin is not None:
            self.pulse_twin.remove_obstacle(obstacle_id)
        if self.baseline_twin is not None:
            self.baseline_twin.remove_obstacle(obstacle_id)
        sim_min = self.pulse_twin.sim_min if self.pulse_twin is not None else self._live_sim_min
        self.client.ingest_event(
            session_id=self.session_id,
            event_type=DomainEventType.OBSTACLE_INJECTED,
            sim_min=sim_min,
            payload={"action": "remove", "obstacle_id": obstacle_id},
        )

    def apply_preset(
        self,
        preset_name: str,
        start_min: Optional[float] = None,
        duration_min: Optional[float] = None,
    ) -> List[ActiveObstacle]:
        """Apply one of the 4 extreme chaos presets identically to Twins and Port 8001."""
        cur_min = self.pulse_twin.sim_min if self.pulse_twin is not None else self._live_sim_min
        eff_start = cur_min if start_min is None else float(start_min)
        obstacles = build_chaos_preset(
            preset_name=preset_name,
            start_min=eff_start,
            duration_min=duration_min,
        )
        applied: List[ActiveObstacle] = []
        for obs in obstacles:
            applied.append(self.inject_obstacle(obs))
        return applied

    def inject_customer_order(self, **kwargs: Any) -> Dict[str, Any]:
        """Inject a customer order into simulated twins or Port 8001 LIVE session."""
        if self.pulse_twin is None:
            resp = self.client.ingest_event(
                session_id=self.session_id,
                event_type=DomainEventType.ORDER_PLACED,
                sim_min=self._live_sim_min,
                payload=dict(kwargs),
            )
            return resp

        p_order = self.pulse_twin.inject_customer_order(**kwargs)
        self._seen_live_order_ids.add(p_order.order_id)
        b_order = None
        if self.baseline_twin is not None:
            b_kwargs = dict(kwargs)
            b_kwargs.setdefault("order_id", p_order.order_id)
            b_order = self.baseline_twin.inject_customer_order(**b_kwargs)
        return {
            "pulse_order": p_order,
            "baseline_order": b_order,
        }

    def set_override(self, **kwargs: Any) -> Dict[str, Any]:
        """Apply operator override settings to Port 8001 and active session state."""
        for k, v in kwargs.items():
            if v is None:
                self._active_overrides.pop(k, None)
            else:
                self._active_overrides[k] = v
        return self.client.override(self.session_id, **kwargs)

    def step_ticks(
        self,
        count: int = 1,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Advance the session by `count` 15-second ticks across active engine(s)."""
        n_ticks = max(0, int(count))
        eff_overrides = dict(self._active_overrides)
        if overrides:
            eff_overrides.update(overrides)

        last_plan: Optional[DispatchPlan] = None
        for _ in range(n_ticks):
            if self.mode == RuntimeMode.LIVE:
                self._live_sim_min = round(self._live_sim_min + self.dt_min, 6)
                last_plan = self.client.solve_tick(
                    session_id=self.session_id,
                    sim_min=self._live_sim_min,
                    clock=format_sim_clock(
                        self._live_sim_min, self.scenario_cfg.start_hour
                    ),
                    overrides=eff_overrides or None,
                    snapshot=None,
                )
                self._ticks_executed += 1
                continue

            assert self.pulse_twin is not None
            if self.mode == RuntimeMode.HYBRID:
                self._pull_hybrid_live_orders()

            pulse_snap = self.pulse_twin.export_public_snapshot()
            self._sync_dirty_stocks_to_remote(pulse_snap)
            self._last_synced_obs_sig = tuple(
                (o.obstacle_id, o.active, float(o.severity))
                for o in pulse_snap.active_obstacles
            )
            wire_snap = pulse_snap.model_copy(
                update={
                    "riders": [
                        r for r in pulse_snap.riders if r.status != RiderStatus.OFF_SHIFT
                    ]
                }
            )

            last_plan = self.client.solve_tick(
                session_id=self.session_id,
                overrides=eff_overrides or None,
                snapshot=wire_snap,
            )
            self.pulse_twin.step_tick(last_plan)

            if self.baseline_twin is not None and self.baseline_policy is not None:
                self.baseline_twin.step_tick(
                    self.baseline_policy, overrides=eff_overrides or None
                )

            self._ticks_executed += 1

        return {
            "mode": self.mode,
            "ticks_executed": self._ticks_executed,
            "sim_min": (
                self.pulse_twin.sim_min
                if self.pulse_twin is not None
                else self._live_sim_min
            ),
            "last_plan": last_plan,
        }

    def jump_to_minute(
        self,
        target_min: float,
        preserve_obstacles: bool = True,
    ) -> Dict[str, Any]:
        """Reset deterministically and advance to `target_min` in 15s steps."""
        clamped = max(0.0, min(self.scenario_cfg.duration_min, float(target_min)))
        if not preserve_obstacles:
            self._custom_obstacles.clear()
            self._removed_obstacle_ids.clear()

        self._ticks_executed = 0
        self._live_sim_min = 0.0
        self._seen_live_order_ids.clear()
        self._build_twins()
        self._reapply_user_obstacles_to_twins()
        self._init_remote_session()

        total_ticks = int(math.floor(clamped / self.dt_min + 1e-9))
        return self.step_ticks(total_ticks)

    def run_full_day(self, drain_min: float = 25.0) -> LockstepRunResult:
        """Run full scenario duration plus optional tail drain and compute KPIs/audits."""
        if self.mode == RuntimeMode.LIVE:
            snap = self.client.get_state(self.session_id)
            return LockstepRunResult(
                mode=self.mode,
                scenario_id=self.scenario_cfg.scenario_id,
                seed=self.seed,
                session_id=self.session_id,
                sim_min=snap.sim_min,
                ticks_executed=self._ticks_executed,
                live_snapshot=snap,
            )

        assert self.pulse_twin is not None
        remaining_min = max(0.0, self.scenario_cfg.duration_min - self.pulse_twin.sim_min)
        main_ticks = int(math.ceil(remaining_min / self.dt_min - 1e-9))
        if main_ticks > 0:
            self.step_ticks(main_ticks)

        max_drain_ticks = max(0, int(round(max(0.0, drain_min) / self.dt_min)))
        for _ in range(max_drain_ticks):
            pulse_active = bool(self.pulse_twin.active_orders)
            base_active = (
                bool(self.baseline_twin.active_orders)
                if self.baseline_twin is not None
                else False
            )
            if not pulse_active and not base_active:
                break
            self.step_ticks(1)

        pulse_kpis = compute_kpis(self.pulse_twin)
        pulse_safety = verify_safety_audit(pulse_kpis, enforce_eta_mae=True)

        baseline_kpis: Optional[SimulationKPIs] = None
        baseline_safety: Optional[SafetyAuditResult] = None
        if self.baseline_twin is not None:
            baseline_kpis = compute_kpis(self.baseline_twin)
            baseline_safety = verify_safety_audit(
                baseline_kpis, enforce_eta_mae=False
            )

        return LockstepRunResult(
            mode=self.mode,
            scenario_id=self.scenario_cfg.scenario_id,
            seed=self.seed,
            session_id=self.session_id,
            sim_min=self.pulse_twin.sim_min,
            ticks_executed=self._ticks_executed,
            pulse_kpis=pulse_kpis,
            baseline_kpis=baseline_kpis,
            pulse_safety=pulse_safety,
            baseline_safety=baseline_safety,
        )

    def get_snapshot(self) -> Dict[str, Any]:
        """Return synchronized state snapshot(s) and rolling KPIs."""
        if self.mode == RuntimeMode.LIVE or self.pulse_twin is None:
            snap = self.client.get_state(self.session_id)
            return {
                "mode": self.mode.value,
                "session_id": self.session_id,
                "sim_min": snap.sim_min,
                "clock": snap.clock,
                "pulse": snap,
                "baseline": None,
                "pulse_kpis": None,
                "baseline_kpis": None,
            }

        pulse_snap = self.pulse_twin.export_public_snapshot()
        baseline_snap = (
            self.baseline_twin.export_public_snapshot()
            if self.baseline_twin is not None
            else None
        )
        return {
            "mode": self.mode.value,
            "session_id": self.session_id,
            "sim_min": pulse_snap.sim_min,
            "clock": pulse_snap.clock,
            "pulse": pulse_snap,
            "baseline": baseline_snap,
            "pulse_kpis": compute_kpis(self.pulse_twin),
            "baseline_kpis": (
                compute_kpis(self.baseline_twin)
                if self.baseline_twin is not None
                else None
            ),
        }
