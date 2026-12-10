"""Database-aligned REST endpoints for PostgreSQL/TimescaleDB, Redis, and Parquet replay."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from api.routes import get_session_manager, handle_gateway_exception
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.safety_audit import export_run_artifacts, verify_safety_audit
from engine.shared.config import settings
from engine.shared.contracts import OrderStatus, RiderStatus
from engine.shared.geo import BENGALURU_DARK_STORES, local_km_to_latlon

router = APIRouter(prefix="/api/v1/db", tags=["database"])


# ---------------------------------------------------------------------------
# Response Schemas (aligned with codered_context.md §4.1 & Part 2 §10.1)
# ---------------------------------------------------------------------------
class DbHealthResponse(BaseModel):
    """Database, Redis, and Parquet persistence readiness status."""

    status: str = "ok"
    database_configured: bool
    database_reachable: bool
    database_error: Optional[str] = None
    state_backend: str
    event_bus_backend: str
    parquet_dir: str
    persisted_runs_count: int
    active_sessions_count: int


class DarkStoreRecord(BaseModel):
    """Master record matching the `dark_stores` PostGIS table schema."""

    store_id: int
    code: str
    name: str
    zone: str
    lat: float
    lon: float
    x_km: float
    z_km: float
    h3_cell: str
    picker_capacity: int
    pickers_normal: int
    pickers_peak: int
    demand_weight: float
    gated_society_share: float


class SkuRecord(BaseModel):
    """Catalog record matching the `skus` table schema."""

    sku_id: str
    name: str
    category: str
    abc_class: str
    price_inr: float
    weight_kg: float
    zone: str = "SE-BLR"
    copurchase_group: str = ""
    bulky: bool = False


class SkuListResponse(BaseModel):
    """Paginated SKU catalog response."""

    total: int
    limit: int
    offset: int
    items: List[SkuRecord]


class SkuSubstituteRecord(BaseModel):
    """Substitution edge matching the `sku_substitutes` table schema."""

    sku_id: str
    sub_sku_id: str
    sub_name: str
    category: str
    abc_class: str
    price_inr: float
    weight_kg: float
    similarity: float


class SimulationRunRecord(BaseModel):
    """Run metadata matching the `simulation_runs` table schema."""

    model_config = ConfigDict(extra="ignore")

    run_id: str
    scenario_id: str
    policy_mode: str
    rng_seed: int
    config_sha256: str
    sim_min: float = 0.0
    safety_passed: bool = False
    summary_kpis: Dict[str, Any] = Field(default_factory=dict)
    manifest_path: Optional[str] = None
    source: str = "active_session"


class OrderDbRecord(BaseModel):
    """Order row matching the `orders` table schema."""

    order_id: int
    run_id: str
    placed_at_min: float
    customer_lat: float
    customer_lon: float
    x_km: float
    z_km: float
    is_gated: bool
    assigned_store: int
    sla_target_min: float
    eta_pred_min: float
    actual_deliv_min: Optional[float] = None
    batch_size: int = 1
    substituted: bool = False
    nudge_credit_inr: float = 0.0
    status: str


class TickTelemetryRecord(BaseModel):
    """Hypertable row matching the `tick_telemetry` TimescaleDB schema."""

    run_id: str
    sim_min: float
    regime: str
    active_orders: int
    backlog_count: int
    solver_ms: float
    rolling_sla_pct: float
    rolling_eta_mae: float


class RiderTelemetryDbRecord(BaseModel):
    """Hypertable row matching the `rider_telemetry` TimescaleDB/PostGIS schema."""

    run_id: str
    sim_min: float
    rider_id: int
    status: str
    speed_kmh: float
    consec_work_min: float
    on_break: bool
    lat: float
    lon: float


class ActiveObstacleDbRecord(BaseModel):
    """Row matching the `active_obstacles` table schema (Part 2 §10.1)."""

    obstacle_id: str
    session_id: str
    obstacle_type: str
    severity: float
    params: Dict[str, Any]
    start_sim_min: float
    end_sim_min: Optional[float] = None
    active: bool
    created_by: str


class RiderIncidentDbRecord(BaseModel):
    """Row matching the `rider_incidents` table schema (Part 2 §10.1)."""

    incident_id: str
    run_id: str
    rider_id: int
    sim_min: float
    incident_type: str
    affected_orders: List[int]
    recovery_action: Optional[str] = None
    recovery_ms: Optional[float] = None


class PersistRunResponse(BaseModel):
    """Result of flushing a run's telemetry to Parquet and optional PostgreSQL."""

    run_id: str
    scenario_id: str
    config_sha256: str
    safety_passed: bool
    manifest_path: str
    orders_persisted: int
    tick_records_persisted: int
    rider_safety_ticks_persisted: int
    database_synced: bool = False


# ---------------------------------------------------------------------------
# Internal Helpers
# ---------------------------------------------------------------------------
def _probe_postgres() -> tuple[bool, bool, Optional[str]]:
    """Probe DATABASE_URL connectivity if configured in environment."""
    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        return (False, False, None)
    try:
        from sqlalchemy import create_engine, text

        engine = create_engine(db_url, connect_args={"connect_timeout": 1})
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        engine.dispose()
        return (True, True, None)
    except Exception as exc:
        return (True, False, str(exc))


def _scan_persisted_manifests(parquet_dir: Path) -> List[Dict[str, Any]]:
    """Scan PARQUET_OUTPUT_DIR for existing SHA-256 run manifest.json files."""
    if not parquet_dir.exists():
        return []
    manifests: List[Dict[str, Any]] = []
    for mpath in sorted(parquet_dir.rglob("manifest.json")):
        try:
            data = json.loads(mpath.read_text(encoding="utf-8"))
            data["_manifest_path"] = str(mpath)
            manifests.append(data)
        except Exception:
            continue
    return manifests


def _session_sha256(session: ManagedSession) -> str:
    """Return deterministic SHA-256 digest for a session run configuration."""
    twin = session.controller.pulse_twin
    if twin is not None and twin.stream_hash:
        raw = f"{session.scenario_id}:{session.mode.value}:{session.seed}:{twin.stream_hash}"
    else:
        raw = f"{session.session_id}:{session.scenario_id}:{session.mode.value}:{session.seed}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _build_run_record(session: ManagedSession) -> SimulationRunRecord:
    """Build a SimulationRunRecord from an active ManagedSession."""
    twin = session.controller.pulse_twin
    if twin is not None:
        kpis = compute_kpis(twin)
        safety = verify_safety_audit(kpis, enforce_eta_mae=False)
        summary = kpis.model_dump(mode="json")
        sim_min = float(twin.sim_min)
        safety_passed = bool(safety.passed)
    else:
        summary = {}
        sim_min = float(session.controller._live_sim_min)  # noqa: SLF001
        safety_passed = True

    return SimulationRunRecord(
        run_id=session.session_id,
        scenario_id=session.scenario_id,
        policy_mode=session.mode.value,
        rng_seed=int(session.seed),
        config_sha256=_session_sha256(session),
        sim_min=round(sim_min, 3),
        safety_passed=safety_passed,
        summary_kpis=summary,
        source="active_session",
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@router.get("/health", response_model=DbHealthResponse)
async def db_health(
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> DbHealthResponse:
    """Check PostgreSQL/TimescaleDB, Redis, and Parquet storage readiness."""
    configured, reachable, err = _probe_postgres()
    parquet_dir = Path(settings.PARQUET_OUTPUT_DIR)
    manifests = _scan_persisted_manifests(parquet_dir)
    return DbHealthResponse(
        status="ok",
        database_configured=configured,
        database_reachable=reachable,
        database_error=err,
        state_backend=type(manager.state_store).__name__,
        event_bus_backend=type(manager.event_bus).__name__,
        parquet_dir=str(parquet_dir),
        persisted_runs_count=len(manifests),
        active_sessions_count=manager.active_session_count(),
    )


@router.get("/dark-stores", response_model=List[DarkStoreRecord])
async def list_dark_stores() -> List[DarkStoreRecord]:
    """Return canonical Bengaluru dark store master records."""
    return [
        DarkStoreRecord(
            store_id=cfg.store_id,
            code=cfg.code,
            name=cfg.name,
            zone=cfg.zone,
            lat=cfg.lat,
            lon=cfg.lon,
            x_km=cfg.x_km,
            z_km=cfg.z_km,
            h3_cell=cfg.h3_cell,
            picker_capacity=cfg.pickers_peak,
            pickers_normal=cfg.pickers_normal,
            pickers_peak=cfg.pickers_peak,
            demand_weight=cfg.demand_weight,
            gated_society_share=cfg.gated_society_share,
        )
        for cfg in BENGALURU_DARK_STORES
    ]


@router.get("/skus", response_model=SkuListResponse)
async def list_skus(
    abc_class: Optional[str] = Query(default=None, pattern="^[ABC]$"),
    category: Optional[str] = Query(default=None),
    bulky_only: bool = Query(default=False),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> SkuListResponse:
    """Query the 1,500-SKU catalog with ABC, category, bulky, and text filters."""
    sku_graph = manager._sku_graph  # noqa: SLF001
    all_items = sku_graph.all_skus()
    filtered = []
    q = search.lower().strip() if search else None
    cat_q = category.lower().strip() if category else None

    for sku in all_items:
        if abc_class and sku.abc_class != abc_class:
            continue
        if cat_q and sku.category.lower() != cat_q:
            continue
        if bulky_only and not sku_graph.is_bulky(sku.sku_id):
            continue
        if q and q not in sku.name.lower() and q not in sku.sku_id.lower():
            continue
        filtered.append(sku)

    page = filtered[offset : offset + limit]
    return SkuListResponse(
        total=len(filtered),
        limit=limit,
        offset=offset,
        items=[
            SkuRecord(
                sku_id=s.sku_id,
                name=s.name,
                category=s.category,
                abc_class=s.abc_class,
                price_inr=s.price_inr,
                weight_kg=s.weight_kg,
                copurchase_group=s.copurchase_group,
                bulky=sku_graph.is_bulky(s.sku_id),
            )
            for s in page
        ],
    )


@router.get("/skus/{sku_id}/substitutes", response_model=List[SkuSubstituteRecord])
async def get_sku_substitutes(
    sku_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[SkuSubstituteRecord]:
    """Return precomputed O(1) substitution edges for a SKU."""
    sku_graph = manager._sku_graph  # noqa: SLF001
    primary = sku_graph.get_sku(sku_id)
    if primary is None:
        raise HTTPException(status_code=404, detail=f"SKU '{sku_id}' not found")

    subs = sku_graph.get_substitutes(sku_id)
    results: List[SkuSubstituteRecord] = []
    for idx, sub in enumerate(subs):
        similarity = round(max(0.5, 0.96 - idx * 0.06), 3)
        results.append(
            SkuSubstituteRecord(
                sku_id=sku_id,
                sub_sku_id=sub.sku_id,
                sub_name=sub.name,
                category=sub.category,
                abc_class=sub.abc_class,
                price_inr=sub.price_inr,
                weight_kg=sub.weight_kg,
                similarity=similarity,
            )
        )
    return results


@router.get("/runs", response_model=List[SimulationRunRecord])
async def list_simulation_runs(
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[SimulationRunRecord]:
    """List active session runs and persisted Parquet/benchmark runs."""
    records: List[SimulationRunRecord] = [
        _build_run_record(session)
        for session in list(manager._sessions.values())  # noqa: SLF001
    ]
    seen_ids = {r.run_id for r in records}

    for manifest in _scan_persisted_manifests(Path(settings.PARQUET_OUTPUT_DIR)):
        run_id = str(manifest.get("session_id", ""))
        if not run_id or run_id in seen_ids:
            continue
        seen_ids.add(run_id)
        records.append(
            SimulationRunRecord(
                run_id=run_id,
                scenario_id=str(manifest.get("scenario_id", "SC-01")),
                policy_mode=str(manifest.get("runtime_mode", "SIMULATION")),
                rng_seed=int(manifest.get("seed", settings.DEFAULT_SCENARIO_SEED)),
                config_sha256=str(manifest.get("config_sha256", "")),
                sim_min=float(manifest.get("sim_min", 0.0)),
                safety_passed=bool(manifest.get("safety_passed", False)),
                summary_kpis=dict(manifest.get("summary_kpis", {})),
                manifest_path=str(manifest.get("_manifest_path", "")),
                source="parquet_manifest",
            )
        )
    return records


@router.get("/runs/{run_id}", response_model=SimulationRunRecord)
async def get_simulation_run(
    run_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> SimulationRunRecord:
    """Fetch a single simulation run record by run_id/session_id."""
    try:
        session = manager._get_session(run_id)  # noqa: SLF001
        return _build_run_record(session)
    except Exception as exc:
        for manifest in _scan_persisted_manifests(Path(settings.PARQUET_OUTPUT_DIR)):
            if str(manifest.get("session_id", "")) == run_id:
                return SimulationRunRecord(
                    run_id=run_id,
                    scenario_id=str(manifest.get("scenario_id", "SC-01")),
                    policy_mode=str(manifest.get("runtime_mode", "SIMULATION")),
                    rng_seed=int(manifest.get("seed", settings.DEFAULT_SCENARIO_SEED)),
                    config_sha256=str(manifest.get("config_sha256", "")),
                    sim_min=float(manifest.get("sim_min", 0.0)),
                    safety_passed=bool(manifest.get("safety_passed", False)),
                    summary_kpis=dict(manifest.get("summary_kpis", {})),
                    manifest_path=str(manifest.get("_manifest_path", "")),
                    source="parquet_manifest",
                )
        handle_gateway_exception(exc)


@router.get("/runs/{run_id}/orders", response_model=List[OrderDbRecord])
async def list_run_orders(
    run_id: str,
    status: Optional[str] = Query(default=None),
    assigned_store: Optional[int] = Query(default=None, ge=0),
    substituted: Optional[bool] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[OrderDbRecord]:
    """Query orders for a session/run matching the `orders` PostgreSQL schema."""
    try:
        session = manager._get_session(run_id)  # noqa: SLF001
        twin = session.controller.pulse_twin
        if twin is not None:
            raw_orders = (
                list(twin.active_orders)
                + list(twin.completed_orders)
                + list(twin.cancelled_orders)
            )
        else:
            snap = await manager.state_store.get_snapshot(run_id)
            raw_orders = list(snap.active_orders) if snap is not None else []
            known_ids = {o.order_id for o in raw_orders}
            for oid, ord_obj in session.live_orders.items():
                if oid not in known_ids:
                    raw_orders.append(ord_obj)

        rows: List[OrderDbRecord] = []
        for o in sorted(raw_orders, key=lambda x: x.order_id):
            if status and o.status.value != status:
                continue
            store_id = (
                o.assigned_store_id
                if o.assigned_store_id is not None
                else o.nearest_store_id
            )
            if assigned_store is not None and store_id != assigned_store:
                continue
            if substituted is not None and o.was_substituted != substituted:
                continue
            lat, lon = (
                (o.lat, o.lon)
                if o.lat is not None and o.lon is not None
                else local_km_to_latlon(o.x_km, o.z_km)
            )
            actual_deliv = (
                round(o.delivered_min - o.placed_min, 3)
                if o.delivered_min is not None and o.status == OrderStatus.DELIVERED
                else None
            )
            rows.append(
                OrderDbRecord(
                    order_id=o.order_id,
                    run_id=run_id,
                    placed_at_min=round(o.placed_min, 3),
                    customer_lat=round(float(lat), 6),
                    customer_lon=round(float(lon), 6),
                    x_km=round(o.x_km, 4),
                    z_km=round(o.z_km, 4),
                    is_gated=o.is_gated_society,
                    assigned_store=store_id,
                    sla_target_min=o.promised_sla_min,
                    eta_pred_min=round(float(o.predicted_eta_min or 10.0), 3),
                    actual_deliv_min=actual_deliv,
                    batch_size=o.batch_size,
                    substituted=o.was_substituted,
                    nudge_credit_inr=o.nudge_credit_inr,
                    status=o.status.value,
                )
            )
        return rows[offset : offset + limit]
    except Exception as exc:
        handle_gateway_exception(exc)


@router.get(
    "/runs/{run_id}/telemetry/ticks", response_model=List[TickTelemetryRecord]
)
async def list_tick_telemetry(
    run_id: str,
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[TickTelemetryRecord]:
    """Query tick telemetry rows matching the `tick_telemetry` TimescaleDB schema."""
    try:
        session = manager._get_session(run_id)  # noqa: SLF001
        twin = session.controller.pulse_twin
        if twin is None:
            snap = await manager.state_store.get_snapshot(run_id)
            if snap is None:
                return []
            return [
                TickTelemetryRecord(
                    run_id=run_id,
                    sim_min=round(snap.sim_min, 3),
                    regime=snap.regime.value,
                    active_orders=len(snap.active_orders),
                    backlog_count=sum(
                        1
                        for o in snap.active_orders
                        if o.status
                        in (
                            OrderStatus.QUEUED_PICK,
                            OrderStatus.PICKING,
                            OrderStatus.PACKED_WAIT,
                        )
                    ),
                    solver_ms=round(session.last_solver_latency_ms, 3),
                    rolling_sla_pct=100.0,
                    rolling_eta_mae=0.0,
                )
            ]

        kpis = compute_kpis(twin)
        page = twin.tick_records[offset : offset + limit]
        return [
            TickTelemetryRecord(
                run_id=run_id,
                sim_min=float(rec.get("sim_min", 0.0)),
                regime=str(rec.get("regime", "NORMAL")),
                active_orders=int(rec.get("active_orders", 0)),
                backlog_count=int(rec.get("backlog_count", 0)),
                solver_ms=float(rec.get("solver_ms", 0.0)),
                rolling_sla_pct=round(kpis.within_sla_pct, 2),
                rolling_eta_mae=round(kpis.eta_mae_min, 3),
            )
            for rec in page
        ]
    except Exception as exc:
        handle_gateway_exception(exc)


@router.get(
    "/runs/{run_id}/telemetry/riders", response_model=List[RiderTelemetryDbRecord]
)
async def list_rider_telemetry(
    run_id: str,
    rider_id: Optional[int] = Query(default=None, ge=0),
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[RiderTelemetryDbRecord]:
    """Query rider telemetry rows matching the `rider_telemetry` TimescaleDB schema."""
    try:
        session = manager._get_session(run_id)  # noqa: SLF001
        twin = session.controller.pulse_twin
        if twin is None:
            snap = await manager.state_store.get_snapshot(run_id)
            if snap is None:
                return []
            riders = [
                r
                for r in snap.riders
                if rider_id is None or r.rider_id == rider_id
            ]
            return [
                RiderTelemetryDbRecord(
                    run_id=run_id,
                    sim_min=round(snap.sim_min, 3),
                    rider_id=r.rider_id,
                    status=r.status.value,
                    speed_kmh=round(r.current_speed_kmh, 2),
                    consec_work_min=round(r.consec_work_min, 3),
                    on_break=(r.status == RiderStatus.ON_BREAK),
                    lat=round(r.lat, 6),
                    lon=round(r.lon, 6),
                )
                for r in riders[offset : offset + limit]
            ]

        ticks = [
            rec
            for rec in twin.rider_safety_ticks
            if rider_id is None or int(rec.get("rider_id", -1)) == rider_id
        ]
        page = ticks[offset : offset + limit]
        return [
            RiderTelemetryDbRecord(
                run_id=run_id,
                sim_min=float(rec.get("sim_min", 0.0)),
                rider_id=int(rec.get("rider_id", 0)),
                status=str(rec.get("status", "IDLE")),
                speed_kmh=float(rec.get("speed_kmh", 0.0)),
                consec_work_min=float(rec.get("consec_work_min", 0.0)),
                on_break=bool(rec.get("on_break", False)),
                lat=float(rec.get("lat", 12.9279)),
                lon=float(rec.get("lon", 77.6271)),
            )
            for rec in page
        ]
    except Exception as exc:
        handle_gateway_exception(exc)


@router.get("/runs/{run_id}/obstacles", response_model=List[ActiveObstacleDbRecord])
async def list_run_obstacles(
    run_id: str,
    active_only: bool = Query(default=False),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[ActiveObstacleDbRecord]:
    """Query obstacle rows matching the `active_obstacles` table (Part 2 §10.1)."""
    try:
        obs_list = await manager.list_obstacles(
            run_id, export_yaml=False, active_only=active_only
        )
        return [
            ActiveObstacleDbRecord(
                obstacle_id=obs.obstacle_id,
                session_id=run_id,
                obstacle_type=obs.obstacle_type.value,
                severity=obs.severity,
                params=obs.params,
                start_sim_min=obs.start_min,
                end_sim_min=obs.end_min,
                active=obs.active,
                created_by=obs.created_by,
            )
            for obs in obs_list.obstacles
        ]
    except Exception as exc:
        handle_gateway_exception(exc)


@router.get("/runs/{run_id}/incidents", response_model=List[RiderIncidentDbRecord])
async def list_run_incidents(
    run_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> List[RiderIncidentDbRecord]:
    """Query rider incident & rescue rows matching `rider_incidents` (Part 2 §10.1)."""
    try:
        session = manager._get_session(run_id)  # noqa: SLF001
        incidents: List[RiderIncidentDbRecord] = []
        plan = session.last_plan
        if plan is not None:
            for cmd in plan.rescue_commands:
                incidents.append(
                    RiderIncidentDbRecord(
                        incident_id=cmd.command_id,
                        run_id=run_id,
                        rider_id=cmd.incident_rider_id,
                        sim_min=round(plan.sim_min, 3),
                        incident_type="BREAKDOWN_MIDTRIP",
                        affected_orders=list(cmd.affected_order_ids),
                        recovery_action=cmd.recovery_action,
                        recovery_ms=round(plan.solver_latency_ms, 3),
                    )
                )
        twin = session.controller.pulse_twin
        if twin is not None:
            for rec in twin.rider_safety_ticks:
                if rec.get("status") == RiderStatus.BROKEN_DOWN.value:
                    rid = int(rec.get("rider_id", 0))
                    incidents.append(
                        RiderIncidentDbRecord(
                            incident_id=f"inc-{run_id[:8]}-{rid}-{int(float(rec.get('sim_min', 0.0)) * 4)}",
                            run_id=run_id,
                            rider_id=rid,
                            sim_min=float(rec.get("sim_min", 0.0)),
                            incident_type="BREAKDOWN_MIDTRIP",
                            affected_orders=[],
                            recovery_action="REQUEUED",
                            recovery_ms=None,
                        )
                    )
        return incidents
    except Exception as exc:
        handle_gateway_exception(exc)


@router.post("/runs/{run_id}/persist", response_model=PersistRunResponse)
async def persist_run_artifacts(
    run_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> PersistRunResponse:
    """Persist run telemetry to Parquet + SHA-256 manifest.json."""
    try:
        session = manager._get_session(run_id)  # noqa: SLF001
        twin = session.controller.pulse_twin
        if twin is None:
            raise HTTPException(
                status_code=400,
                detail="Run persistence to Parquet requires a simulated/hybrid twin session.",
            )

        kpis = compute_kpis(twin)
        safety = verify_safety_audit(kpis, enforce_eta_mae=False)
        out_dir = Path(settings.PARQUET_OUTPUT_DIR) / session.scenario_id.lower() / run_id
        exported = export_run_artifacts(twin, kpis, out_dir)
        manifest_path = (
            str(exported.get("manifest.json", ""))
            if isinstance(exported, dict)
            else str(exported)
        )
        cfg_sha = _session_sha256(session)

        return PersistRunResponse(
            run_id=run_id,
            scenario_id=session.scenario_id,
            config_sha256=cfg_sha,
            safety_passed=bool(safety.passed),
            manifest_path=str(manifest_path),
            orders_persisted=len(twin.completed_orders) + len(twin.cancelled_orders),
            tick_records_persisted=len(twin.tick_records),
            rider_safety_ticks_persisted=len(twin.rider_safety_ticks),
            database_synced=False,
        )
    except Exception as exc:
        handle_gateway_exception(exc)
