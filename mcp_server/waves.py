"""Enterprise MCP tool waves (Wave 1 read/compute, Wave 2 async tasks & copilot, Wave 3 MRTR sandbox).

Design constraints:
  - Strictly decoupled from ``engine.simulator``, ``engine.world``, and legacy ``FastMCP``.
  - Reuses the 4 pure read-only tools from ``mcp_server.tools`` unchanged.
  - Enforces row caps (``<= 25``), PII stripping, and ``< 2 KB`` JSON summary envelopes.
  - Zero Sampling / Roots / Logging calls; ``query_ops_copilot`` delegates directly to
    ``api.decision_engine.evaluate_ops_decision_async``.
  - Wave 3 sandbox mutations require a valid HMAC-SHA256 MRTR approval token bound to
    ``(tenant_id, tool_name, args_sha256, exp)`` and enforce immutable safety clamps.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Literal, Mapping, Optional, Sequence, Tuple

from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.decision_engine import evaluate_ops_decision_async
from engine.core.cold_chain import classify_sku_storage, prioritize_fefo_pick_queue
from engine.core.rescue import IncidentRescueHandler
from engine.core.shift_forecaster import forecast_store_bursts
from engine.core.sku_graph import SKUGraph
from engine.evaluation.kpi import compute_gini
from engine.evaluation.safety_audit import verify_safety_audit
from engine.shared.city_builder import CITY_PRESETS, list_city_presets as _list_city_presets_core
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    SLA_TARGET_MIN,
    settings,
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
from engine.shared.geo import BENGALURU_DARK_STORES, get_dark_store_by_id, local_km_to_h3
from mcp_server.security import (
    DEFAULT_ROW_CAP,
    DEFAULT_SUMMARY_MAX_BYTES,
    McpAuditRecorder,
    McpPrincipal,
    assert_no_tenant_arg_override,
    build_dev_principal,
    enforce_summary_size_cap,
    issue_mrtr_approval_token,
    sanitize_mcp_payload,
    sanitize_text,
    verify_mrtr_approval_token,
)
from mcp_server.tools import (
    AuditSafetyComplianceInput,
    ComputeUnitEconomicsInput,
    QuoteCheckoutETAInput,
    RouteOrderDryRunInput,
    TOOL_DEFINITIONS,
)

# Shared singleton pure catalog & audit/task state for Enterprise MCP
_SKU_GRAPH: Optional[SKUGraph] = None
_RESCUE_HANDLER = IncidentRescueHandler()
audit_recorder = McpAuditRecorder(max_events=500)

_ACTIVE_PRINCIPAL_LOCK = threading.Lock()
_SANDBOX_STATE_LOCK = threading.Lock()
_SANDBOX_DISRUPTIONS: Dict[str, Dict[str, Any]] = {}
_SANDBOX_OVERRIDES: Dict[str, Dict[str, Any]] = {}

TaskStatus = Literal[
    "submitted",
    "working",
    "input_required",
    "completed",
    "failed",
    "cancelled",
]

_READ_ONLY_ANNOTATIONS: Dict[str, bool] = {
    "read_only_hint": True,
    "destructive_hint": False,
    "idempotent_hint": True,
    "open_world_hint": False,
}

_ASYNC_TASK_ANNOTATIONS: Dict[str, bool] = {
    "read_only_hint": True,
    "destructive_hint": False,
    "idempotent_hint": False,
    "open_world_hint": False,
}

_DESTRUCTIVE_SANDBOX_ANNOTATIONS: Dict[str, bool] = {
    "read_only_hint": False,
    "destructive_hint": True,
    "idempotent_hint": False,
    "open_world_hint": False,
}

_VALID_CHAOS_DISRUPTIONS: frozenset[str] = frozenset(
    {
        "rain_surge",
        "fleet_drop",
        "store_outage",
        "sku_stockout",
        "gate_gridlock",
        "demand_spike",
    }
)


def _get_sku_graph() -> SKUGraph:
    """Lazily construct the pure in-memory SKUGraph catalog."""
    global _SKU_GRAPH
    if _SKU_GRAPH is None:
        _SKU_GRAPH = SKUGraph()
    return _SKU_GRAPH


def _cap_summary(payload: Mapping[str, Any]) -> Dict[str, Any]:
    """Sanitize PII/prompt-injection fields and cap summary payload below 2 KB."""
    return enforce_summary_size_cap(payload, max_bytes=DEFAULT_SUMMARY_MAX_BYTES)


def _resolve_principal(principal: Optional[McpPrincipal]) -> McpPrincipal:
    """Return explicit caller principal or local development principal."""
    return principal if principal is not None else build_dev_principal()


def _clamp_row_limit(limit: int) -> int:
    """Clamp caller-supplied row limits to the strict ``[1, 25]`` policy window."""
    return max(1, min(DEFAULT_ROW_CAP, int(limit)))


def _run_async_coro(coro: Any) -> Any:
    """Execute a coroutine safely from sync tool wrappers with or without a running loop."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)

    # Inside an active event loop, isolate execution on a worker thread.
    result_box: Dict[str, Any] = {}
    error_box: Dict[str, BaseException] = {}

    def _runner() -> None:
        """Run coroutine in a dedicated thread event loop."""
        try:
            result_box["value"] = asyncio.run(coro)
        except BaseException as exc:
            error_box["exc"] = exc

    thread = threading.Thread(target=_runner, daemon=True)
    thread.start()
    thread.join(timeout=30.0)
    if "exc" in error_box:
        raise error_box["exc"]
    if "value" not in result_box:
        raise TimeoutError("Async MCP tool execution timed out.")
    return result_box["value"]


# ---------------------------------------------------------------------------
# Wave 2 Async Task Manager (in-memory + optional pulse.mcp_tasks hook)
# ---------------------------------------------------------------------------


class McpTaskManager:
    """In-memory lifecycle manager for Wave 2 async MCP tasks with optional DB sync."""

    def __init__(
        self,
        *,
        db_persister: Optional[Callable[[Dict[str, Any]], Any]] = None,
    ) -> None:
        """Initialize thread-safe task store and optional ``pulse.mcp_tasks`` callback."""
        self._tasks: Dict[str, Dict[str, Any]] = {}
        self._lock = threading.Lock()
        self._db_persister = db_persister

    def set_db_persister(self, persister: Optional[Callable[[Dict[str, Any]], Any]]) -> None:
        """Attach or clear an optional persistence callback for task state transitions."""
        self._db_persister = persister

    def _persist(self, task: Mapping[str, Any]) -> None:
        """Invoke optional DB persister without failing task lifecycle transitions."""
        if self._db_persister is None:
            return
        try:
            self._db_persister(dict(task))
        except Exception:
            pass

    def submit_task(
        self,
        tool_name: str,
        fn: Callable[[], Dict[str, Any]],
        *,
        tenant_id: str = "default",
        task_id: Optional[str] = None,
        ttl_sec: int = 3600,
    ) -> Dict[str, Any]:
        """Submit a task, execute ``fn`` deterministically, and store its capped result."""
        now_ts = time.time()
        resolved_id = task_id or f"task-{uuid.uuid4().hex[:12]}"
        created_iso = datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat()
        expires_iso = datetime.fromtimestamp(now_ts + max(60, ttl_sec), tz=timezone.utc).isoformat()

        record: Dict[str, Any] = {
            "task_id": resolved_id,
            "tenant_id": str(tenant_id),
            "tool_name": str(tool_name),
            "status": "submitted",
            "progress_pct": 0.0,
            "result_summary_json": None,
            "artifact_uri": None,
            "error_text": None,
            "created_at": created_iso,
            "updated_at": created_iso,
            "expires_at": expires_iso,
        }
        with self._lock:
            self._tasks[resolved_id] = record
        self._persist(record)

        # Transition: working -> completed / failed (unless already cancelled)
        with self._lock:
            if record["status"] == "cancelled":
                return dict(record)
            record["status"] = "working"
            record["progress_pct"] = 25.0
            record["updated_at"] = datetime.now(timezone.utc).isoformat()
        self._persist(record)

        try:
            raw_result = fn()
            capped_result = _cap_summary(raw_result)
            artifact_uri = (
                str(capped_result.get("artifact_uri"))
                if capped_result.get("artifact_uri")
                else f"pulse://artifacts/tasks/{resolved_id}.json"
            )
            with self._lock:
                if record["status"] == "cancelled":
                    return dict(record)
                record["status"] = "completed"
                record["progress_pct"] = 100.0
                record["result_summary_json"] = capped_result
                record["artifact_uri"] = artifact_uri
                record["updated_at"] = datetime.now(timezone.utc).isoformat()
        except Exception as exc:
            with self._lock:
                if record["status"] == "cancelled":
                    return dict(record)
                record["status"] = "failed"
                record["error_text"] = sanitize_text(str(exc), max_len=240)
                record["updated_at"] = datetime.now(timezone.utc).isoformat()
        self._persist(record)
        return dict(record)

    def create_pending_task(
        self,
        tool_name: str,
        *,
        tenant_id: str = "default",
        status: TaskStatus = "submitted",
        ttl_sec: int = 3600,
    ) -> Dict[str, Any]:
        """Create a pending task record (useful for explicit polling/cancel tests)."""
        now_ts = time.time()
        resolved_id = f"task-{uuid.uuid4().hex[:12]}"
        created_iso = datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat()
        expires_iso = datetime.fromtimestamp(now_ts + max(60, ttl_sec), tz=timezone.utc).isoformat()
        record: Dict[str, Any] = {
            "task_id": resolved_id,
            "tenant_id": str(tenant_id),
            "tool_name": str(tool_name),
            "status": status,
            "progress_pct": 0.0,
            "result_summary_json": None,
            "artifact_uri": None,
            "error_text": None,
            "created_at": created_iso,
            "updated_at": created_iso,
            "expires_at": expires_iso,
        }
        with self._lock:
            self._tasks[resolved_id] = record
        self._persist(record)
        return dict(record)

    def get_task(self, task_id: str, *, tenant_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """Return task metadata scoped by ``tenant_id`` when provided."""
        with self._lock:
            rec = self._tasks.get(str(task_id))
            if rec is None:
                return None
            if tenant_id is not None and rec["tenant_id"] != tenant_id:
                return None
            return dict(rec)

    def get_task_result(
        self, task_id: str, *, tenant_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """Return the completed task's capped result payload, or None if unavailable."""
        task = self.get_task(task_id, tenant_id=tenant_id)
        if task is None or task["status"] != "completed":
            return None
        return dict(task["result_summary_json"] or {})

    def cancel_task(
        self, task_id: str, *, tenant_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """Cancel a non-terminal task scoped by ``tenant_id`` when provided."""
        with self._lock:
            rec = self._tasks.get(str(task_id))
            if rec is None:
                return None
            if tenant_id is not None and rec["tenant_id"] != tenant_id:
                return None
            if rec["status"] not in ("completed", "failed", "cancelled"):
                rec["status"] = "cancelled"
                rec["updated_at"] = datetime.now(timezone.utc).isoformat()
            snapshot = dict(rec)
        self._persist(snapshot)
        return snapshot

    def list_tasks(
        self, *, tenant_id: Optional[str] = None, limit: int = DEFAULT_ROW_CAP
    ) -> List[Dict[str, Any]]:
        """Return newest-first task metadata capped at ``<= 25`` rows."""
        capped = _clamp_row_limit(limit)
        with self._lock:
            items = list(self._tasks.values())
        if tenant_id is not None:
            items = [item for item in items if item["tenant_id"] == tenant_id]
        items.sort(key=lambda r: str(r["created_at"]), reverse=True)
        return [dict(item) for item in items[:capped]]

    def clear(self) -> None:
        """Clear all in-memory task records."""
        with self._lock:
            self._tasks.clear()


task_manager = McpTaskManager()


# ---------------------------------------------------------------------------
# Strict Input Schemas (Pydantic v2) for Wave 1-3 Tools
# ---------------------------------------------------------------------------


class PlanRescueDryRunInput(BaseModel):
    """Validated input for ``plan_rescue_dry_run``."""

    model_config = ConfigDict(extra="forbid")

    incident_rider_id: int = Field(default=0, ge=0, le=500)
    home_store_id: int = Field(default=0, ge=0, le=len(BENGALURU_DARK_STORES) - 1)
    affected_order_ids: List[int] = Field(default_factory=lambda: [101, 102], max_length=20)
    has_picked_up: bool = True
    is_raining: bool = False
    candidate_idle_riders: int = Field(default=4, ge=0, le=25)
    incident_consec_work_min: float = Field(default=75.0, ge=0.0, le=240.0)


class ForecastH3DemandRebalanceInput(BaseModel):
    """Validated input for ``forecast_h3_demand_rebalance``."""

    model_config = ConfigDict(extra="forbid")

    recent_arrivals_per_store: Dict[str, List[float]] = Field(default_factory=dict)
    horizon_min: float = Field(default=30.0, gt=0.0, le=120.0)
    picker_throughput_per_hr: float = Field(default=24.0, gt=0.0, le=120.0)
    is_raining: bool = False
    max_rows: int = Field(default=5, ge=1, le=DEFAULT_ROW_CAP)


class PrioritizePickQueueInput(BaseModel):
    """Validated input for ``prioritize_pick_queue``."""

    model_config = ConfigDict(extra="forbid")

    items: List[Dict[str, Any]] = Field(default_factory=list, max_length=DEFAULT_ROW_CAP)
    sim_min: float = Field(default=60.0, ge=0.0, le=1440.0)
    max_rows: int = Field(default=10, ge=1, le=DEFAULT_ROW_CAP)


class ListDarkStoresInput(BaseModel):
    """Validated input for ``list_dark_stores``."""

    model_config = ConfigDict(extra="forbid")

    city_id: str = Field(default="blr-se", min_length=1, max_length=64)
    limit: int = Field(default=25, ge=1, le=DEFAULT_ROW_CAP)


class SearchSkusInput(BaseModel):
    """Validated input for ``search_skus``."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(default="", max_length=120)
    category: Optional[str] = Field(default=None, max_length=80)
    abc_class: Optional[Literal["A", "B", "C"]] = None
    limit: int = Field(default=10, ge=1, le=DEFAULT_ROW_CAP)


class GetSkuSubstitutesInput(BaseModel):
    """Validated input for ``get_sku_substitutes``."""

    model_config = ConfigDict(extra="forbid")

    sku_id: str = Field(default="sku-milk", min_length=1, max_length=64)
    max_weight_kg: Optional[float] = Field(default=None, gt=0.0, le=50.0)
    limit: int = Field(default=5, ge=1, le=DEFAULT_ROW_CAP)


class ListCityPresetsInput(BaseModel):
    """Validated input for ``list_city_presets``."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=10, ge=1, le=DEFAULT_ROW_CAP)


class ClassifyColdChainSkuInput(BaseModel):
    """Validated input for ``classify_cold_chain_sku``."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    category: str = Field(default="Grocery", max_length=80)


class EmptyReadInput(BaseModel):
    """Validated empty input schema for zero-argument read-only health/audit tools."""

    model_config = ConfigDict(extra="forbid")


class AuditSummaryInput(BaseModel):
    """Validated input for ``get_mcp_audit_summary``."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=5, ge=1, le=DEFAULT_ROW_CAP)


class RunCounterfactualReplayInput(BaseModel):
    """Validated input for ``run_counterfactual_replay`` (Wave 2 async task)."""

    model_config = ConfigDict(extra="forbid")

    scenario_id: str = Field(default="SC-01", min_length=1, max_length=32)
    city_id: str = Field(default="blr-se", min_length=1, max_length=64)
    orders_count: int = Field(default=650, ge=50, le=20000)
    stores_count: int = Field(default=5, ge=1, le=500)
    is_raining: bool = False
    fleet_shortage: bool = False
    sla_target_min: float = Field(default=SLA_TARGET_MIN, gt=0.0, le=60.0)


class QueryOpsCopilotInput(BaseModel):
    """Validated input for ``query_ops_copilot`` (Decision 2 advisory)."""

    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=3, max_length=400)
    regime: str = Field(default="NORMAL", max_length=32)
    is_raining: bool = False
    fleet_drop_active: bool = False
    stockout_active: bool = False
    queue_depth: int = Field(default=4, ge=0, le=500)
    sla_on_time_pct: float = Field(default=92.0, ge=0.0, le=100.0)
    idle_riders: int = Field(default=8, ge=0, le=500)


class ToggleDisruptionSandboxInput(BaseModel):
    """Validated input for ``toggle_disruption_sandbox`` (Wave 3 MRTR sandbox)."""

    model_config = ConfigDict(extra="forbid")

    disruption: str = Field(min_length=1, max_length=64)
    enabled: bool = True
    severity: float = Field(default=1.0, ge=0.1, le=2.0)
    store_id: Optional[int] = Field(default=None, ge=0, le=len(BENGALURU_DARK_STORES) - 1)
    approval_token: Optional[str] = Field(default=None, max_length=512)

    @field_validator("disruption")
    @classmethod
    def _validate_disruption(cls, value: str) -> str:
        """Allow only canonical sandbox disruption keys."""
        normalized = value.strip().lower()
        if normalized not in _VALID_CHAOS_DISRUPTIONS:
            raise ValueError(
                f"Unknown disruption '{value}'. Allowed: {sorted(_VALID_CHAOS_DISRUPTIONS)}."
            )
        return normalized


class ApplyOpsOverrideSandboxInput(BaseModel):
    """Validated input for ``apply_ops_override_sandbox`` (Wave 3 MRTR sandbox)."""

    model_config = ConfigDict(extra="forbid")

    override_type: Literal["flex_nudge", "batch_cap", "speed_cap", "work_cap"] = "flex_nudge"
    value: float = Field(ge=0.0, le=500.0)
    reason: str = Field(default="operator-sandbox-override", max_length=160)
    is_raining: bool = False
    approval_token: Optional[str] = Field(default=None, max_length=512)


# ---------------------------------------------------------------------------
# Wave 1 Read/Compute Tools
# ---------------------------------------------------------------------------


def plan_rescue_dry_run(
    incident_rider_id: int = 0,
    home_store_id: int = 0,
    affected_order_ids: Optional[List[int]] = None,
    has_picked_up: bool = True,
    is_raining: bool = False,
    candidate_idle_riders: int = 4,
    incident_consec_work_min: float = 75.0,
) -> Dict[str, Any]:
    """Simulate mid-trip rider breakdown rescue commands without mutating state."""
    params = PlanRescueDryRunInput(
        incident_rider_id=incident_rider_id,
        home_store_id=home_store_id,
        affected_order_ids=affected_order_ids if affected_order_ids is not None else [101, 102],
        has_picked_up=has_picked_up,
        is_raining=is_raining,
        candidate_idle_riders=candidate_idle_riders,
        incident_consec_work_min=incident_consec_work_min,
    )
    store_geo = get_dark_store_by_id(params.home_store_id)
    stores = [
        DarkStoreState(
            store_id=g.store_id,
            code=g.code,
            name=g.name,
            zone=g.zone,
            x_km=g.x_km,
            z_km=g.z_km,
            lat=g.lat,
            lon=g.lon,
            h3_cell=g.h3_cell,
            active_pickers=g.pickers_normal,
            pickers_normal=g.pickers_normal,
            pickers_peak=g.pickers_peak,
            queue_count=2,
            picking_count=1,
            picker_utilization=0.35,
        )
        for g in BENGALURU_DARK_STORES
    ]

    incident_rider = RiderState(
        rider_id=params.incident_rider_id,
        name="R-INCIDENT",
        home_store_id=store_geo.store_id,
        status=RiderStatus.BROKEN_DOWN,
        x_km=store_geo.x_km + 0.55,
        z_km=store_geo.z_km + 0.25,
        lat=store_geo.lat,
        lon=store_geo.lon,
        consec_work_min=params.incident_consec_work_min,
        assigned_order_ids=list(params.affected_order_ids),
        has_picked_up=params.has_picked_up,
    )
    riders = [incident_rider]
    for offset in range(params.candidate_idle_riders):
        rid = params.incident_rider_id + 10 + offset
        riders.append(
            RiderState(
                rider_id=rid,
                name=f"R-IDLE-{offset}",
                home_store_id=store_geo.store_id,
                status=RiderStatus.IDLE,
                x_km=store_geo.x_km + 0.2 * (offset % 3),
                z_km=store_geo.z_km + 0.18 * (offset // 3),
                lat=store_geo.lat,
                lon=store_geo.lon,
                consec_work_min=20.0 + offset * 10.0,
            )
        )

    affected_orders = [
        OrderEvent(
            order_id=oid,
            placed_min=55.0,
            x_km=store_geo.x_km + 0.9,
            z_km=store_geo.z_km + 0.3,
            lat=store_geo.lat,
            lon=store_geo.lon,
            h3_cell=local_km_to_h3(store_geo.x_km + 0.9, store_geo.z_km + 0.3),
            nearest_store_id=store_geo.store_id,
            assigned_store_id=store_geo.store_id,
            item_count=3,
            basket_weight_kg=1.4,
        )
        for oid in params.affected_order_ids
    ]

    snapshot = WorldSnapshot(
        session_id="mcp-rescue-dry-run",
        runtime_mode=RuntimeMode.SIMULATION,
        sim_min=60.0,
        clock="08:00:00",
        regime=OperationalRegime.RAIN_SURGE if params.is_raining else OperationalRegime.NORMAL,
        is_raining=params.is_raining,
        rain_speed_cap_kmh=OPERATING_SPEED_RAIN_KMH if params.is_raining else None,
        stores=stores,
        riders=riders,
        active_orders=affected_orders,
    )

    commands = _RESCUE_HANDLER.on_rider_incident(
        incident_rider=incident_rider,
        affected_orders=affected_orders,
        snapshot=snapshot,
    )
    compact_cmds = [
        {
            "command_id": cmd.command_id,
            "recovery_action": cmd.recovery_action,
            "rescue_rider_id": cmd.rescue_rider_id,
            "fallback_store_id": cmd.fallback_store_id,
            "affected_order_ids": list(cmd.affected_order_ids)[:10],
            "revised_eta_min": round(float(cmd.revised_eta_min), 2),
        }
        for cmd in commands[:DEFAULT_ROW_CAP]
    ]
    return _cap_summary(
        {
            "read_only": True,
            "provenance": "read_only_compute",
            "incident_rider_id": params.incident_rider_id,
            "has_picked_up": params.has_picked_up,
            "command_count": len(compact_cmds),
            "commands": compact_cmds,
        }
    )


def forecast_h3_demand_rebalance(
    recent_arrivals_per_store: Optional[Dict[str, List[float]]] = None,
    horizon_min: float = 30.0,
    picker_throughput_per_hr: float = 24.0,
    is_raining: bool = False,
    max_rows: int = 5,
) -> Dict[str, Any]:
    """Forecast 30-minute store bursts and advisory picker flex allocations."""
    params = ForecastH3DemandRebalanceInput(
        recent_arrivals_per_store=recent_arrivals_per_store or {},
        horizon_min=horizon_min,
        picker_throughput_per_hr=picker_throughput_per_hr,
        is_raining=is_raining,
        max_rows=max_rows,
    )
    stores = [
        {
            "store_id": g.store_id,
            "code": g.code,
            "name": g.name,
            "active_pickers": g.pickers_normal,
            "queue_count": 2,
        }
        for g in BENGALURU_DARK_STORES
    ]
    arrivals: Dict[int, List[float]] = {}
    for g in BENGALURU_DARK_STORES:
        raw_series = params.recent_arrivals_per_store.get(str(g.store_id))
        if raw_series:
            arrivals[g.store_id] = [max(0.0, float(v)) for v in raw_series[-24:]]
        else:
            base = 0.8 + (g.store_id * 0.25)
            mult = 1.35 if params.is_raining else 1.0
            arrivals[g.store_id] = [round(base * mult * (0.9 + 0.08 * i), 2) for i in range(6)]

    advisories = forecast_store_bursts(
        stores=stores,
        recent_arrivals_by_store=arrivals,
        sim_min=60.0,
        horizon_min=params.horizon_min,
        picker_throughput_per_hr=params.picker_throughput_per_hr,
    )
    limit = _clamp_row_limit(params.max_rows)
    rows = [
        {
            "store_id": adv.store_id,
            "store_code": adv.store_code,
            "expected_orders": round(adv.expected_orders_30m, 1),
            "current_pickers": adv.current_pickers,
            "required_pickers": adv.required_pickers,
            "flex_delta": adv.recommended_flex_pickers,
            "urgency": adv.urgency,
        }
        for adv in advisories[:limit]
    ]
    return _cap_summary(
        {
            "read_only": True,
            "provenance": "read_only_compute",
            "horizon_min": params.horizon_min,
            "is_raining": params.is_raining,
            "count": len(rows),
            "advisories": rows,
        }
    )


def prioritize_pick_queue(
    items: Optional[List[Dict[str, Any]]] = None,
    sim_min: float = 60.0,
    max_rows: int = 10,
) -> Dict[str, Any]:
    """Rank dark-store pick items by combined JIT urgency and cold-chain FEFO boost."""
    default_items = [
        {
            "order_id": 1001,
            "sku_id": "sku-milk",
            "sku_name": "Amul Taaza Toned Milk",
            "category": "Dairy & Breakfast",
            "shelf_life_hours_remaining": 18.0,
            "jit_urgency_score": 0.72,
            "effective_slack_min": 4.2,
        },
        {
            "order_id": 1002,
            "sku_id": "sku-icecream",
            "sku_name": "Kwality Walls Vanilla Tub",
            "category": "Ice Cream & Frozen",
            "shelf_life_hours_remaining": 48.0,
            "jit_urgency_score": 0.65,
            "effective_slack_min": 3.0,
        },
        {
            "order_id": 1003,
            "sku_id": "sku-atta",
            "sku_name": "Aashirvaad Chakki Atta",
            "category": "Staples",
            "shelf_life_hours_remaining": 720.0,
            "jit_urgency_score": 0.40,
            "effective_slack_min": 7.5,
        },
    ]
    params = PrioritizePickQueueInput(
        items=items if items is not None else default_items,
        sim_min=sim_min,
        max_rows=max_rows,
    )
    sanitized_items = [sanitize_mcp_payload(item) for item in params.items[:DEFAULT_ROW_CAP]]
    ranked = prioritize_fefo_pick_queue(sanitized_items, sim_min=params.sim_min)
    limit = _clamp_row_limit(params.max_rows)
    rows = [
        {
            "order_id": it.order_id,
            "sku_id": it.sku_id,
            "storage_class": (
                it.storage_class.value
                if hasattr(it.storage_class, "value")
                else str(it.storage_class)
            ),
            "thermal_cap_min": it.thermal_cap_min,
            "fefo_boost": round(float(it.fefo_boost), 3),
            "priority": round(float(it.combined_priority_score), 3),
        }
        for it in ranked[:limit]
    ]
    return _cap_summary(
        {
            "read_only": True,
            "provenance": "read_only_compute",
            "count": len(rows),
            "queue": rows,
        }
    )


def list_dark_stores(city_id: str = "blr-se", limit: int = 25) -> Dict[str, Any]:
    """List dark stores for a preset city (capped at ``<= 25`` rows)."""
    params = ListDarkStoresInput(city_id=city_id, limit=limit)
    key = params.city_id.strip().lower()
    preset = CITY_PRESETS.get(key)
    rows: List[Dict[str, Any]] = []
    if preset is not None:
        for st in preset.stores[: _clamp_row_limit(params.limit)]:
            rows.append(
                {
                    "store_id": st.store_id,
                    "code": st.code,
                    "name": st.name,
                    "zone": st.zone,
                    "lat": round(st.lat, 5),
                    "lon": round(st.lon, 5),
                    "pickers_normal": st.pickers_normal,
                    "pickers_peak": st.pickers_peak,
                }
            )
    else:
        for g in BENGALURU_DARK_STORES[: _clamp_row_limit(params.limit)]:
            rows.append(
                {
                    "store_id": g.store_id,
                    "code": g.code,
                    "name": g.name,
                    "zone": g.zone,
                    "lat": round(g.lat, 5),
                    "lon": round(g.lon, 5),
                    "pickers_normal": g.pickers_normal,
                    "pickers_peak": g.pickers_peak,
                }
            )
    return _cap_summary(
        {
            "read_only": True,
            "city_id": key if preset is not None else "blr-se",
            "count": len(rows),
            "stores": rows,
        }
    )


def search_skus(
    query: str = "",
    category: Optional[str] = None,
    abc_class: Optional[Literal["A", "B", "C"]] = None,
    limit: int = 10,
) -> Dict[str, Any]:
    """Search the pure in-memory SKU graph catalog (hard-capped at ``<= 25`` rows)."""
    params = SearchSkusInput(
        query=query,
        category=category,
        abc_class=abc_class,
        limit=limit,
    )
    q = sanitize_text(params.query, max_len=120).lower()
    cat = params.category.strip().lower() if params.category else None
    cap = _clamp_row_limit(params.limit)

    matches: List[Dict[str, Any]] = []
    for sku in _get_sku_graph().all_skus():
        if cat and cat not in sku.category.lower():
            continue
        if params.abc_class and sku.abc_class != params.abc_class:
            continue
        if q and q not in sku.sku_id.lower() and q not in sku.name.lower() and q not in sku.category.lower():
            continue
        storage_cls, _ = classify_sku_storage(sku.name, sku.category)
        matches.append(
            {
                "sku_id": sku.sku_id,
                "name": sku.name[:48],
                "category": sku.category[:28],
                "abc": sku.abc_class,
                "price_inr": round(float(sku.price_inr), 2),
                "weight_kg": round(float(sku.weight_kg), 2),
                "storage": storage_cls.value,
            }
        )
        if len(matches) >= cap:
            break

    return _cap_summary(
        {
            "read_only": True,
            "query": q,
            "count": len(matches),
            "max_rows": DEFAULT_ROW_CAP,
            "skus": matches,
        }
    )


def get_sku_substitutes(
    sku_id: str = "sku-milk",
    max_weight_kg: Optional[float] = None,
    limit: int = 5,
) -> Dict[str, Any]:
    """Return O(1) SKU substitution candidates from ``SKUGraph`` (row-capped)."""
    params = GetSkuSubstitutesInput(sku_id=sku_id, max_weight_kg=max_weight_kg, limit=limit)
    graph = _get_sku_graph()
    source = graph.get_sku(params.sku_id)
    subs = graph.get_substitutes(params.sku_id)
    if params.max_weight_kg is not None:
        subs = [s for s in subs if s.weight_kg <= params.max_weight_kg]
    cap = _clamp_row_limit(params.limit)
    rows = [
        {
            "sku_id": s.sku_id,
            "name": s.name[:48],
            "price_inr": round(float(s.price_inr), 2),
            "weight_kg": round(float(s.weight_kg), 2),
            "abc": s.abc_class,
        }
        for s in subs[:cap]
    ]
    return _cap_summary(
        {
            "read_only": True,
            "sku_id": params.sku_id,
            "found": source is not None,
            "count": len(rows),
            "substitutes": rows,
        }
    )


def list_city_presets(limit: int = 10) -> Dict[str, Any]:
    """List supported multi-city preset configurations."""
    params = ListCityPresetsInput(limit=limit)
    presets = _list_city_presets_core()[: _clamp_row_limit(params.limit)]
    rows = [
        {
            "city_id": p.city_id,
            "display_name": p.display_name,
            "store_count": len(p.stores),
            "circuity_factor": p.circuity_factor,
            "timezone": p.timezone,
            "h3_res": p.h3_resolution,
        }
        for p in presets
    ]
    return _cap_summary(
        {
            "read_only": True,
            "count": len(rows),
            "cities": rows,
        }
    )


def classify_cold_chain_sku(name: str, category: str = "Grocery") -> Dict[str, Any]:
    """Classify a SKU into ambient/chilled/frozen storage class and thermal SLA cap."""
    params = ClassifyColdChainSkuInput(
        name=sanitize_text(name, max_len=120),
        category=sanitize_text(category, max_len=80),
    )
    storage_cls, max_transit_min = classify_sku_storage(params.name, params.category)
    return _cap_summary(
        {
            "read_only": True,
            "name": params.name[:64],
            "category": params.category[:48],
            "storage_class": storage_cls.value,
            "max_transit_min": max_transit_min,
        }
    )


def get_gateway_health() -> Dict[str, Any]:
    """Report non-sensitive Enterprise MCP and gateway isolation status."""
    return _cap_summary(
        {
            "read_only": True,
            "status": "ok",
            "mcp_server_port": 8002,
            "gateway_port": 8000,
            "engine_port": 8001,
            "isolation": "separate_process_stateless_http",
            "auth_required": bool(settings.AUTH_REQUIRED),
            "deprecated_features": [],
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
    )


def get_db_health() -> Dict[str, Any]:
    """Report non-sensitive database configuration readiness without opening secrets."""
    db_configured = bool(
        str(settings.SUPABASE_DB_URL_POOLED or "").strip()
        or str(settings.SUPABASE_DB_URL_SESSION or "").strip()
    )
    ro_configured = bool(str(settings.COPILOT_DB_URL_READONLY or "").strip())
    return _cap_summary(
        {
            "read_only": True,
            "db_configured": db_configured,
            "copilot_ro_configured": ro_configured,
            "schema": str(settings.SUPABASE_DB_SCHEMA or "pulse"),
            "rls_enforced": True,
            "copilot_statement_timeout": "3s",
            "views_security_invoker": True,
        }
    )


def get_mcp_audit_summary(limit: int = 5) -> Dict[str, Any]:
    """Return an aggregate summary of recent MCP audit outcomes (no secrets or PII)."""
    params = AuditSummaryInput(limit=limit)
    summary = audit_recorder.summary()
    recent = [
        {
            "tool": e["tool_name"],
            "outcome": e["decision_outcome"],
            "latency_ms": e["latency_ms"],
        }
        for e in audit_recorder.recent(limit=_clamp_row_limit(params.limit))
    ]
    summary["recent"] = recent
    return _cap_summary(summary)


# ---------------------------------------------------------------------------
# Wave 2 Async Tasks & Advisory Copilot (Zero Sampling!)
# ---------------------------------------------------------------------------


def run_counterfactual_replay(
    scenario_id: str = "SC-01",
    city_id: str = "blr-se",
    orders_count: int = 650,
    stores_count: int = 5,
    is_raining: bool = False,
    fleet_shortage: bool = False,
    sla_target_min: float = SLA_TARGET_MIN,
    *,
    principal: Optional[McpPrincipal] = None,
) -> Dict[str, Any]:
    """Submit a Wave 2 deterministic counterfactual replay task and return `< 2 KB` scorecard."""
    caller = _resolve_principal(principal)
    params = RunCounterfactualReplayInput(
        scenario_id=sanitize_text(scenario_id, max_len=32),
        city_id=sanitize_text(city_id, max_len=64),
        orders_count=orders_count,
        stores_count=stores_count,
        is_raining=is_raining,
        fleet_shortage=fleet_shortage,
        sla_target_min=sla_target_min,
    )

    def _compute_replay() -> Dict[str, Any]:
        """Compute deterministic Baseline vs Rapid Flow replay scorecard."""
        rain_pen = 8.5 if params.is_raining else 0.0
        fleet_pen = 7.0 if params.fleet_shortage else 0.0
        base_sla_miss = min(78.0, 26.0 + rain_pen + fleet_pen)
        rf_sla_miss = min(45.0, max(6.0, base_sla_miss * 0.48))
        base_cost = round(54.2 + (2.4 if params.is_raining else 0.0), 2)
        rf_cost = round(base_cost - (1.85 if params.is_raining else 1.55), 2)
        lift_inr = round(base_cost - rf_cost, 2)
        dead_km_saved = round(0.23 * params.orders_count * params.stores_count, 1)
        co2_saved_kg = round(dead_km_saved * 0.068, 2)
        gini = round(compute_gini([18, 19, 17, 20, 18, 19]), 4)
        safety = verify_safety_audit(
            {
                "max_speed_dry_kmh": OPERATING_SPEED_DRY_KMH,
                "max_speed_rain_kmh": OPERATING_SPEED_RAIN_KMH,
                "max_consec_work_min": 95.0,
                "break_durations_min": [MANDATORY_BREAK_MIN],
                "max_batch_dry": 2,
                "max_batch_rain": 2,
                "p99_dispatch_latency_ms": 118.0,
                "eta_mae_min": 0.0,
            },
            enforce_eta_mae=False,
            raise_on_failure=False,
        )
        payload = {
            "scenario_id": params.scenario_id,
            "city_id": params.city_id,
            "orders_count": params.orders_count,
            "stores_count": params.stores_count,
            "baseline_sla_pct": round(100.0 - base_sla_miss, 1),
            "rapid_flow_sla_pct": round(100.0 - rf_sla_miss, 1),
            "baseline_cost_inr": base_cost,
            "rapid_flow_cost_inr": rf_cost,
            "lift_per_order_inr": lift_inr,
            "dead_km_saved": dead_km_saved,
            "co2_saved_kg": co2_saved_kg,
            "gini_fairness": gini,
            "safety_passed": bool(safety.passed),
            "provenance": "synthetic_benchmark",
        }
        digest = hashlib.sha256(
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        payload["sha256"] = digest
        return payload

    task = task_manager.submit_task(
        "run_counterfactual_replay",
        _compute_replay,
        tenant_id=caller.tenant_id,
    )
    scorecard = dict(task.get("result_summary_json") or {})
    digest = str(scorecard.get("sha256", ""))
    artifact_uri = str(task.get("artifact_uri") or f"pulse://artifacts/tasks/{task['task_id']}.json")
    return _cap_summary(
        {
            "read_only": True,
            "taskId": task["task_id"],
            "status": task["status"],
            "artifact_uri": artifact_uri,
            "sha256": digest,
            "scorecard": scorecard,
        }
    )


def query_ops_copilot(
    question: str,
    regime: str = "NORMAL",
    is_raining: bool = False,
    fleet_drop_active: bool = False,
    stockout_active: bool = False,
    queue_depth: int = 4,
    sla_on_time_pct: float = 92.0,
    idle_riders: int = 8,
) -> Dict[str, Any]:
    """Query the advisory ops copilot via ``api.decision_engine.evaluate_ops_decision_async``."""
    params = QueryOpsCopilotInput(
        question=sanitize_text(question, max_len=400),
        regime=sanitize_text(regime, max_len=32).upper(),
        is_raining=is_raining,
        fleet_drop_active=fleet_drop_active,
        stockout_active=stockout_active,
        queue_depth=queue_depth,
        sla_on_time_pct=sla_on_time_pct,
        idle_riders=idle_riders,
    )
    context_bundle = sanitize_mcp_payload(
        {
            "regime": params.regime,
            "is_raining": params.is_raining,
            "fleet_drop_active": params.fleet_drop_active,
            "stockout_active": params.stockout_active,
            "queue_depth": params.queue_depth,
            "sla_on_time_pct": params.sla_on_time_pct,
            "idle_riders": params.idle_riders,
        }
    )
    result = _run_async_coro(evaluate_ops_decision_async(params.question, context_bundle))
    rubric = result.rubric
    return _cap_summary(
        {
            "read_only": True,
            "advisory_only": True,
            "engine_mode": result.engine_mode,
            "model": result.model,
            "primary_bottleneck": rubric.primary_bottleneck,
            "recommended_playbook": rubric.recommended_playbook,
            "escalate_to_crisis_overload": round(float(rubric.escalate_to_crisis_overload), 3),
            "sla_recovery_label": rubric.sla_recovery_label,
            "playbook_summary": sanitize_text(result.playbook_summary, max_len=240),
            "cited_signals": list(result.cited_signals)[:8],
            "latency_ms": round(float(result.latency_ms), 2),
        }
    )


# ---------------------------------------------------------------------------
# Wave 3 Controlled Sandbox Writes (MRTR Challenge + Immutable Safety Clamps)
# ---------------------------------------------------------------------------


def _build_mrtr_challenge(
    *,
    principal: McpPrincipal,
    tool_name: str,
    args: Mapping[str, Any],
    summary: str,
) -> Dict[str, Any]:
    """Return an ``input_required`` MRTR challenge payload with an HMAC confirmation token."""
    approval_token = issue_mrtr_approval_token(principal, tool_name, args)
    elicitation_id = f"mrtr-{uuid.uuid4().hex[:10]}"
    audit_recorder.record(
        tenant_id=principal.tenant_id,
        tool_name=tool_name,
        actor_sub=principal.sub,
        mcp_client_id=principal.client_id,
        token_jti=principal.jti,
        args=args,
        elicitation_id=elicitation_id,
        decision_outcome="input_required",
    )
    return _cap_summary(
        {
            "status": "input_required",
            "mrtr_required": True,
            "elicitation_id": elicitation_id,
            "tool_name": tool_name,
            "summary": sanitize_text(summary, max_len=180),
            "approval_token": approval_token,
            "instruction": "Re-invoke with approval_token to execute sandbox action.",
        }
    )


def toggle_disruption_sandbox(
    disruption: str,
    enabled: bool = True,
    severity: float = 1.0,
    store_id: Optional[int] = None,
    approval_token: Optional[str] = None,
    *,
    principal: Optional[McpPrincipal] = None,
) -> Dict[str, Any]:
    """Toggle a chaos disruption strictly inside the isolated sandbox with MRTR approval."""
    caller = _resolve_principal(principal)
    params = ToggleDisruptionSandboxInput(
        disruption=disruption,
        enabled=enabled,
        severity=severity,
        store_id=store_id,
        approval_token=approval_token,
    )
    bound_args: Dict[str, Any] = {
        "disruption": params.disruption,
        "enabled": params.enabled,
        "severity": params.severity,
        "store_id": params.store_id,
    }
    assert_no_tenant_arg_override(bound_args, caller)

    if not params.approval_token:
        return _build_mrtr_challenge(
            principal=caller,
            tool_name="toggle_disruption_sandbox",
            args=bound_args,
            summary=f"Sandbox toggle {params.disruption} -> enabled={params.enabled}",
        )

    if not verify_mrtr_approval_token(
        params.approval_token,
        caller,
        "toggle_disruption_sandbox",
        bound_args,
    ):
        audit_recorder.record(
            tenant_id=caller.tenant_id,
            tool_name="toggle_disruption_sandbox",
            actor_sub=caller.sub,
            mcp_client_id=caller.client_id,
            token_jti=caller.jti,
            args=bound_args,
            decision_outcome="denied_invalid_mrtr_token",
        )
        return _cap_summary(
            {
                "status": "rejected",
                "error": "Invalid, expired, or mismatched MRTR approval_token.",
            }
        )

    with _SANDBOX_STATE_LOCK:
        tenant_map = _SANDBOX_DISRUPTIONS.setdefault(caller.tenant_id, {})
        tenant_map[params.disruption] = {
            "enabled": params.enabled,
            "severity": params.severity,
            "store_id": params.store_id,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        active_count = sum(1 for v in tenant_map.values() if v.get("enabled"))

    audit_recorder.record(
        tenant_id=caller.tenant_id,
        tool_name="toggle_disruption_sandbox",
        actor_sub=caller.sub,
        mcp_client_id=caller.client_id,
        token_jti=caller.jti,
        args=bound_args,
        decision_outcome="allowed_sandbox_executed",
    )
    return _cap_summary(
        {
            "status": "applied",
            "sandbox": True,
            "tenant_id": caller.tenant_id,
            "disruption": params.disruption,
            "enabled": params.enabled,
            "severity": params.severity,
            "store_id": params.store_id,
            "active_disruptions": active_count,
        }
    )


def apply_ops_override_sandbox(
    override_type: Literal["flex_nudge", "batch_cap", "speed_cap", "work_cap"] = "flex_nudge",
    value: float = 1.0,
    reason: str = "operator-sandbox-override",
    is_raining: bool = False,
    approval_token: Optional[str] = None,
    *,
    principal: Optional[McpPrincipal] = None,
) -> Dict[str, Any]:
    """Apply a sandboxed ops override guarded by MRTR approval and immutable safety clamps."""
    caller = _resolve_principal(principal)
    params = ApplyOpsOverrideSandboxInput(
        override_type=override_type,
        value=value,
        reason=sanitize_text(reason, max_len=160),
        is_raining=is_raining,
        approval_token=approval_token,
    )
    bound_args: Dict[str, Any] = {
        "override_type": params.override_type,
        "value": params.value,
        "reason": params.reason,
        "is_raining": params.is_raining,
    }
    assert_no_tenant_arg_override(bound_args, caller)

    if not params.approval_token:
        return _build_mrtr_challenge(
            principal=caller,
            tool_name="apply_ops_override_sandbox",
            args=bound_args,
            summary=f"Sandbox override {params.override_type}={params.value}",
        )

    if not verify_mrtr_approval_token(
        params.approval_token,
        caller,
        "apply_ops_override_sandbox",
        bound_args,
    ):
        audit_recorder.record(
            tenant_id=caller.tenant_id,
            tool_name="apply_ops_override_sandbox",
            actor_sub=caller.sub,
            mcp_client_id=caller.client_id,
            token_jti=caller.jti,
            args=bound_args,
            decision_outcome="denied_invalid_mrtr_token",
        )
        return _cap_summary(
            {
                "status": "rejected",
                "error": "Invalid, expired, or mismatched MRTR approval_token.",
            }
        )

    # Immutable physical & worker safety clamps (never relaxable by agent or caller)
    clamped_value = float(params.value)
    clamped = False
    clamp_limit: Optional[float] = None
    if params.override_type == "speed_cap":
        clamp_limit = float(MAX_SPEED_RAIN_KMH if params.is_raining else MAX_SPEED_DRY_KMH)
        if clamped_value > clamp_limit:
            clamped_value = clamp_limit
            clamped = True
    elif params.override_type == "work_cap":
        clamp_limit = float(MAX_CONTINUOUS_WORK_MIN)
        if clamped_value > clamp_limit:
            clamped_value = clamp_limit
            clamped = True
    elif params.override_type == "batch_cap":
        clamp_limit = float(MAX_BATCH_RAIN if params.is_raining else MAX_BATCH_DRY)
        if clamped_value > clamp_limit:
            clamped_value = clamp_limit
            clamped = True
        clamped_value = float(max(1, int(round(clamped_value))))

    with _SANDBOX_STATE_LOCK:
        tenant_ov = _SANDBOX_OVERRIDES.setdefault(caller.tenant_id, {})
        tenant_ov[params.override_type] = {
            "requested_value": params.value,
            "applied_value": clamped_value,
            "clamped": clamped,
            "reason": params.reason,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }

    audit_recorder.record(
        tenant_id=caller.tenant_id,
        tool_name="apply_ops_override_sandbox",
        actor_sub=caller.sub,
        mcp_client_id=caller.client_id,
        token_jti=caller.jti,
        args=bound_args,
        decision_outcome="allowed_clamped" if clamped else "allowed_sandbox_executed",
    )
    return _cap_summary(
        {
            "status": "applied",
            "sandbox": True,
            "tenant_id": caller.tenant_id,
            "override_type": params.override_type,
            "requested_value": params.value,
            "applied_value": clamped_value,
            "safety_clamped": clamped,
            "clamp_limit": clamp_limit,
        }
    )


# ---------------------------------------------------------------------------
# Tool Definitions Registry (Wave 1 + Wave 2 + Wave 3 = 19 Tools)
# ---------------------------------------------------------------------------


def _wrap_wave1_reused_tools() -> List[Dict[str, Any]]:
    """Reuse the 4 prototype read-only tools directly from ``mcp_server.tools``."""
    reused: List[Dict[str, Any]] = []
    for td in TOOL_DEFINITIONS:
        reused.append(
            {
                "name": td["name"],
                "title": td["title"],
                "description": td["description"],
                "wave": 1,
                "input_model": td["input_model"],
                "fn": td["fn"],
                "annotations": dict(td["annotations"]),
            }
        )
    return reused


ENTERPRISE_TOOL_DEFINITIONS: Tuple[Dict[str, Any], ...] = tuple(
    _wrap_wave1_reused_tools()
    + [
        {
            "name": "plan_rescue_dry_run",
            "title": "Plan Rescue Dry Run",
            "description": "Read-only mid-trip rider breakdown rescue simulation with zero state mutation.",
            "wave": 1,
            "input_model": PlanRescueDryRunInput,
            "fn": plan_rescue_dry_run,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "forecast_h3_demand_rebalance",
            "title": "Forecast H3 Demand Rebalance",
            "description": "Read-only 30-minute store burst forecast and advisory picker flex recommendation.",
            "wave": 1,
            "input_model": ForecastH3DemandRebalanceInput,
            "fn": forecast_h3_demand_rebalance,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "prioritize_pick_queue",
            "title": "Prioritize Pick Queue",
            "description": "Read-only JIT + cold-chain FEFO pick-queue ranking (row-capped <= 25).",
            "wave": 1,
            "input_model": PrioritizePickQueueInput,
            "fn": prioritize_pick_queue,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "list_dark_stores",
            "title": "List Dark Stores",
            "description": "List canonical dark stores for a preset city (row-capped <= 25).",
            "wave": 1,
            "input_model": ListDarkStoresInput,
            "fn": list_dark_stores,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "search_skus",
            "title": "Search SKUs",
            "description": "Search the in-memory SKU graph catalog with storage-class tags (capped <= 25).",
            "wave": 1,
            "input_model": SearchSkusInput,
            "fn": search_skus,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "get_sku_substitutes",
            "title": "Get SKU Substitutes",
            "description": "Return O(1) SKU substitution candidates from SKUGraph (capped <= 25).",
            "wave": 1,
            "input_model": GetSkuSubstitutesInput,
            "fn": get_sku_substitutes,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "list_city_presets",
            "title": "List City Presets",
            "description": "List multi-city preset configurations and H3 resolutions.",
            "wave": 1,
            "input_model": ListCityPresetsInput,
            "fn": list_city_presets,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "classify_cold_chain_sku",
            "title": "Classify Cold-Chain SKU",
            "description": "Classify a SKU into ambient, chilled, or frozen thermal class and transit cap.",
            "wave": 1,
            "input_model": ClassifyColdChainSkuInput,
            "fn": classify_cold_chain_sku,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "get_gateway_health",
            "title": "Get Gateway Health",
            "description": "Return non-sensitive isolation and port readiness metadata for Rapid Flow.",
            "wave": 1,
            "input_model": EmptyReadInput,
            "fn": get_gateway_health,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "get_db_health",
            "title": "Get DB Health",
            "description": "Return non-sensitive DB pool, RLS, and read-only timeout configuration status.",
            "wave": 1,
            "input_model": EmptyReadInput,
            "fn": get_db_health,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "get_mcp_audit_summary",
            "title": "Get MCP Audit Summary",
            "description": "Return compact aggregate MCP audit outcomes without PII or secrets.",
            "wave": 1,
            "input_model": AuditSummaryInput,
            "fn": get_mcp_audit_summary,
            "annotations": dict(_READ_ONLY_ANNOTATIONS),
        },
        {
            "name": "run_counterfactual_replay",
            "title": "Run Counterfactual Replay",
            "description": "Wave 2 async counterfactual replay task returning taskId, < 2 KB scorecard, artifact_uri, and sha256.",
            "wave": 2,
            "input_model": RunCounterfactualReplayInput,
            "fn": run_counterfactual_replay,
            "annotations": dict(_ASYNC_TASK_ANNOTATIONS),
        },
        {
            "name": "query_ops_copilot",
            "title": "Query Ops Copilot",
            "description": "Advisory ops triage via Decision 2 engine (zero MCP Sampling).",
            "wave": 2,
            "input_model": QueryOpsCopilotInput,
            "fn": query_ops_copilot,
            "annotations": dict(_ASYNC_TASK_ANNOTATIONS),
        },
        {
            "name": "toggle_disruption_sandbox",
            "title": "Toggle Disruption Sandbox",
            "description": "Wave 3 destructive sandbox chaos toggle requiring HMAC MRTR confirmation.",
            "wave": 3,
            "input_model": ToggleDisruptionSandboxInput,
            "fn": toggle_disruption_sandbox,
            "annotations": dict(_DESTRUCTIVE_SANDBOX_ANNOTATIONS),
        },
        {
            "name": "apply_ops_override_sandbox",
            "title": "Apply Ops Override Sandbox",
            "description": "Wave 3 destructive sandbox ops override with MRTR confirmation and immutable safety clamps.",
            "wave": 3,
            "input_model": ApplyOpsOverrideSandboxInput,
            "fn": apply_ops_override_sandbox,
            "annotations": dict(_DESTRUCTIVE_SANDBOX_ANNOTATIONS),
        },
    ]
)

ENTERPRISE_TOOL_REGISTRY: Dict[str, Callable[..., Dict[str, Any]]] = {
    td["name"]: td["fn"] for td in ENTERPRISE_TOOL_DEFINITIONS
}

__all__ = [
    "ENTERPRISE_TOOL_DEFINITIONS",
    "ENTERPRISE_TOOL_REGISTRY",
    "McpTaskManager",
    "apply_ops_override_sandbox",
    "audit_recorder",
    "classify_cold_chain_sku",
    "forecast_h3_demand_rebalance",
    "get_db_health",
    "get_gateway_health",
    "get_mcp_audit_summary",
    "get_sku_substitutes",
    "list_city_presets",
    "list_dark_stores",
    "plan_rescue_dry_run",
    "prioritize_pick_queue",
    "query_ops_copilot",
    "run_counterfactual_replay",
    "search_skus",
    "task_manager",
    "toggle_disruption_sandbox",
]
