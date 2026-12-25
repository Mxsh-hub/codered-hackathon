"""Database-aligned REST endpoints for PostgreSQL/TimescaleDB, Redis, and Parquet replay."""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from uuid import UUID

import asyncpg
import httpx
import pyarrow.parquet as pq
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from api.auth import TenantContext, get_tenant_context
from api.routes import get_session_manager, handle_gateway_exception
from api.session_manager import GatewaySessionManager, ManagedSession
from db.pulse_db.config import get_settings as get_db_settings
from db.pulse_db.models import (
    RiderTelemetryRecord as DbRiderTelemetryRecord,
    SimulationRunCreate,
    TickTelemetryRecord as DbTickTelemetryRecord,
)
from db.pulse_db.pool import (
    acquire_connection,
    get_active_schema,
    get_pool,
    qualify_table,
)
from db.pulse_db.repositories import (
    chaos as chaos_repo,
    incidents as incidents_repo,
    runs as runs_repo,
    skus as skus_repo,
    stores as stores_repo,
    telemetry as telemetry_repo,
)
from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.safety_audit import export_run_artifacts, verify_safety_audit
from engine.shared.config import settings
from engine.shared.contracts import OrderStatus, RiderStatus
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    latlon_to_local_km,
    local_km_to_latlon,
)

logger = logging.getLogger(__name__)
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
    db_schema: str = "pulse"
    supabase_url_configured: bool = False
    supabase_key_configured: bool = False
    supabase_rest_reachable: bool = False
    supabase_rest_status: Optional[int] = None
    supabase_rest_error: Optional[str] = None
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
    sku_code: Optional[str] = None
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
def _is_db_pool_active() -> bool:
    """Return True if the global asyncpg pool is initialized."""
    try:
        get_pool()
        return True
    except RuntimeError:
        return False


async def _set_conn_tenant_context(conn: Any, tenant_id: str) -> None:
    """Set Postgres RLS tenant GUC on an asyncpg connection when supported."""
    execute = getattr(conn, "execute", None)
    if callable(execute):
        await execute("SELECT set_config('app.tenant_id', $1, true)", tenant_id)


def _try_parse_uuid(value: str) -> Optional[UUID]:
    """Parse a UUID string or return None if non-UUID."""
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        return None


async def _probe_postgres_pool() -> tuple[bool, bool, Optional[str], str]:
    """Probe Supabase/Postgres pool or DSN connectivity using db.pulse_db."""
    cfg = get_db_settings()
    schema = cfg.db_schema or get_active_schema()
    if not cfg.db_url_pooled:
        return (False, False, None, schema)

    try:
        async with acquire_connection() as conn:
            await conn.fetchval("SELECT 1")
        return (True, True, None, schema)
    except RuntimeError:
        # Pool not initialized yet; attempt a short direct asyncpg probe.
        try:
            conn = await asyncpg.connect(
                dsn=cfg.db_url_pooled,
                timeout=1.0,
                statement_cache_size=0,
            )
            try:
                await conn.fetchval("SELECT 1")
            finally:
                await conn.close()
            return (True, True, None, schema)
        except Exception as exc:
            return (True, False, str(exc), schema)
    except Exception as exc:
        return (True, False, str(exc), schema)


async def _probe_supabase_rest() -> tuple[bool, bool, bool, Optional[int], Optional[str]]:
    """Probe Supabase REST API readiness using configured URL and service-role key."""
    db_cfg = get_db_settings()
    supabase_url = (
        getattr(db_cfg, "supabase_url", None) or settings.SUPABASE_URL or ""
    ).strip().rstrip("/")
    service_key = (
        getattr(db_cfg, "supabase_service_role_key", None)
        or settings.SUPABASE_SERVICE_ROLE_KEY
        or ""
    ).strip()

    url_configured = bool(supabase_url)
    key_configured = bool(service_key)
    if not url_configured or not key_configured:
        return (url_configured, key_configured, False, None, None)

    probe_url = f"{supabase_url}/rest/v1/"
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
    }
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(probe_url, headers=headers)
        reachable = 200 <= resp.status_code < 400
        err = None if reachable else f"HTTP {resp.status_code}"
        return (True, True, reachable, int(resp.status_code), err)
    except Exception as exc:
        err_msg = str(exc) or type(exc).__name__
        if service_key:
            err_msg = err_msg.replace(service_key, "[REDACTED]")
        return (True, True, False, None, err_msg)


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


def _manifest_to_run_record(manifest: Dict[str, Any]) -> Optional[SimulationRunRecord]:
    """Convert a Parquet manifest.json payload into a normalized SimulationRunRecord."""
    run_id = str(manifest.get("run_id") or manifest.get("session_id") or "").strip()
    if not run_id:
        return None
    kpis = dict(manifest.get("summary_kpis") or manifest.get("kpis") or {})
    safety_audit = manifest.get("safety_audit") or {}
    safety_passed = bool(
        manifest.get("safety_passed", safety_audit.get("passed", False))
    )
    cfg_sha = str(manifest.get("config_sha256") or manifest.get("sha256") or "")
    if not cfg_sha:
        cfg_sha = hashlib.sha256(
            json.dumps(manifest.get("files", {}), sort_keys=True).encode("utf-8")
        ).hexdigest()
    return SimulationRunRecord(
        run_id=run_id,
        scenario_id=str(manifest.get("scenario_id", "SC-01")),
        policy_mode=str(manifest.get("runtime_mode", "SIMULATION")),
        rng_seed=int(manifest.get("seed", settings.DEFAULT_SCENARIO_SEED)),
        config_sha256=cfg_sha,
        sim_min=float(manifest.get("sim_min", 0.0)),
        safety_passed=safety_passed,
        summary_kpis=kpis,
        manifest_path=str(manifest.get("_manifest_path", "")),
        source="parquet_manifest",
    )


def _load_parquet_rows(run_id: str, filename: str) -> List[Dict[str, Any]]:
    """Load rows from a persisted Parquet file matching run_id if present on disk."""
    parquet_dir = Path(settings.PARQUET_OUTPUT_DIR)
    for manifest in _scan_persisted_manifests(parquet_dir):
        mid = str(manifest.get("run_id") or manifest.get("session_id") or "")
        if mid != run_id:
            continue
        mpath_str = manifest.get("_manifest_path")
        if not mpath_str:
            continue
        target = Path(mpath_str).parent / filename
        if target.is_file():
            try:
                return pq.read_table(target).to_pylist()
            except Exception as exc:
                logger.warning("Failed reading Parquet %s: %s", target, exc)
                return []
    return []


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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> DbHealthResponse:
    """Check Supabase/PostgreSQL pool, Supabase REST, Redis, and Parquet storage readiness."""
    _ = tenant_ctx
    configured, reachable, err, schema = await _probe_postgres_pool()
    (
        supabase_url_configured,
        supabase_key_configured,
        supabase_rest_reachable,
        supabase_rest_status,
        supabase_rest_error,
    ) = await _probe_supabase_rest()
    parquet_dir = Path(settings.PARQUET_OUTPUT_DIR)
    manifests = _scan_persisted_manifests(parquet_dir)
    return DbHealthResponse(
        status="ok",
        database_configured=configured,
        database_reachable=reachable,
        database_error=err,
        db_schema=schema,
        supabase_url_configured=supabase_url_configured,
        supabase_key_configured=supabase_key_configured,
        supabase_rest_reachable=supabase_rest_reachable,
        supabase_rest_status=supabase_rest_status,
        supabase_rest_error=supabase_rest_error,
        state_backend=type(manager.state_store).__name__,
        event_bus_backend=type(manager.event_bus).__name__,
        parquet_dir=str(parquet_dir),
        persisted_runs_count=len(manifests),
        active_sessions_count=manager.active_session_count(),
    )


@router.get("/dark-stores", response_model=List[DarkStoreRecord])
async def list_dark_stores(
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[DarkStoreRecord]:
    """Return canonical Bengaluru dark store master records."""
    if _is_db_pool_active():
        try:
            db_rows = await stores_repo.list_dark_stores(tenant_id=tenant_ctx.tenant_id)
            if db_rows:
                fallback_by_id = {cfg.store_id: cfg for cfg in BENGALURU_DARK_STORES}
                results: List[DarkStoreRecord] = []
                for row in db_rows:
                    fb = fallback_by_id.get(row.store_id)
                    results.append(
                        DarkStoreRecord(
                            store_id=row.store_id,
                            code=row.code or (fb.code if fb else f"ST-{row.store_id:02d}"),
                            name=row.name,
                            zone=row.zone or (fb.zone if fb else "SE-BLR"),
                            lat=float(row.lat),
                            lon=float(row.lon),
                            x_km=float(row.sim_x_km if row.sim_x_km is not None else (fb.x_km if fb else 0.0)),
                            z_km=float(row.sim_z_km if row.sim_z_km is not None else (fb.z_km if fb else 0.0)),
                            h3_cell=fb.h3_cell if fb else "",
                            picker_capacity=int(row.picker_capacity),
                            pickers_normal=int(row.pickers_normal if row.pickers_normal is not None else row.picker_capacity),
                            pickers_peak=int(row.pickers_peak if row.pickers_peak is not None else row.picker_capacity),
                            demand_weight=float(row.demand_weight if row.demand_weight is not None else (fb.demand_weight if fb else 0.2)),
                            gated_society_share=float(row.gated_society_share if row.gated_society_share is not None else (fb.gated_society_share if fb else 0.3)),
                        )
                    )
                return results
        except Exception as exc:
            logger.warning("DB list_dark_stores failed; falling back to in-memory: %s", exc)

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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> SkuListResponse:
    """Query the 1,500-SKU catalog with ABC, category, bulky, and text filters."""
    if _is_db_pool_active():
        try:
            fetch_limit = max(2000, offset + limit)
            db_rows = await skus_repo.list_skus(
                category=category,
                abc_class=abc_class,
                tenant_id=tenant_ctx.tenant_id,
                limit=fetch_limit,
                offset=0,
            )
            if db_rows:
                q = search.lower().strip() if search else None
                mapped: List[SkuRecord] = []
                for r in db_rows:
                    sku_key = r.sku_code or str(r.sku_id)
                    is_bulky = float(r.weight_kg) > BULKY_WEIGHT_THRESHOLD_KG
                    if bulky_only and not is_bulky:
                        continue
                    if q and q not in r.name.lower() and q not in sku_key.lower():
                        continue
                    mapped.append(
                        SkuRecord(
                            sku_id=sku_key,
                            sku_code=r.sku_code or sku_key,
                            name=r.name,
                            category=r.category,
                            abc_class=r.abc_class,
                            price_inr=float(r.price_inr),
                            weight_kg=float(r.weight_kg),
                            zone=r.zone,
                            bulky=is_bulky,
                        )
                    )
                page = mapped[offset : offset + limit]
                return SkuListResponse(
                    total=len(mapped),
                    limit=limit,
                    offset=offset,
                    items=page,
                )
        except Exception as exc:
            logger.warning("DB list_skus failed; falling back to in-memory SKUGraph: %s", exc)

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
                sku_code=s.sku_id,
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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[SkuSubstituteRecord]:
    """Return precomputed O(1) substitution edges for a SKU."""
    if _is_db_pool_active() and sku_id.isdigit():
        try:
            subs = await skus_repo.get_substitutes(
                int(sku_id), tenant_id=tenant_ctx.tenant_id
            )
            if subs:
                return [
                    SkuSubstituteRecord(
                        sku_id=str(s.sku_id),
                        sub_sku_id=str(s.sub_sku_id),
                        sub_name=s.sub_name or f"SKU-{s.sub_sku_id}",
                        category="",
                        abc_class="A",
                        price_inr=float(s.sub_price_inr or 0.0),
                        weight_kg=0.5,
                        similarity=float(s.similarity),
                    )
                    for s in subs
                ]
        except Exception as exc:
            logger.warning("DB get_substitutes failed; falling back to SKUGraph: %s", exc)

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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[SimulationRunRecord]:
    """List active session runs, Supabase Postgres runs, and Parquet/benchmark runs."""
    records: List[SimulationRunRecord] = [
        _build_run_record(session)
        for session in list(manager._sessions.values())  # noqa: SLF001
        if session.tenant_id == tenant_ctx.tenant_id
    ]
    seen_ids = {r.run_id for r in records}

    if _is_db_pool_active():
        try:
            t_runs = qualify_table("simulation_runs")
            async with acquire_connection() as conn:
                await _set_conn_tenant_context(conn, tenant_ctx.tenant_id)
                db_rows = await conn.fetch(
                    f"""
                    SELECT run_id, scenario_id, policy_mode, rng_seed, config_sha256,
                           safety_passed, summary_kpis, parquet_uri
                    FROM {t_runs}
                    ORDER BY started_at DESC
                    LIMIT 100
                    """
                )
            for row in db_rows:
                rid = str(row["run_id"])
                if rid in seen_ids:
                    continue
                seen_ids.add(rid)
                kpis_raw = row["summary_kpis"]
                if isinstance(kpis_raw, str):
                    kpis_raw = json.loads(kpis_raw)
                records.append(
                    SimulationRunRecord(
                        run_id=rid,
                        scenario_id=str(row["scenario_id"]),
                        policy_mode=str(row["policy_mode"]),
                        rng_seed=int(row["rng_seed"]),
                        config_sha256=str(row["config_sha256"]),
                        sim_min=float((kpis_raw or {}).get("sim_min", 0.0)),
                        safety_passed=bool(row["safety_passed"]),
                        summary_kpis=dict(kpis_raw or {}),
                        manifest_path=row["parquet_uri"],
                        source="postgres",
                    )
                )
        except Exception as exc:
            logger.warning("DB list_simulation_runs failed; falling back to local: %s", exc)

    for manifest in _scan_persisted_manifests(Path(settings.PARQUET_OUTPUT_DIR)):
        rec = _manifest_to_run_record(manifest)
        if rec is None or rec.run_id in seen_ids:
            continue
        seen_ids.add(rec.run_id)
        records.append(rec)
    return records


@router.get("/runs/{run_id}", response_model=SimulationRunRecord)
async def get_simulation_run(
    run_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> SimulationRunRecord:
    """Fetch a single simulation run record by run_id/session_id."""
    try:
        session = manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
        return _build_run_record(session)
    except Exception as exc:
        run_uuid = _try_parse_uuid(run_id)
        if _is_db_pool_active() and run_uuid is not None:
            try:
                sc = await runs_repo.get_run_scorecard(run_uuid)
                if sc:
                    kpis_raw = sc.get("summary_kpis") or {}
                    return SimulationRunRecord(
                        run_id=str(sc.get("run_id", run_id)),
                        scenario_id=str(sc.get("scenario_id", "SC-01")),
                        policy_mode=str(sc.get("policy_mode", "SIMULATION")),
                        rng_seed=int(sc.get("rng_seed", settings.DEFAULT_SCENARIO_SEED)),
                        config_sha256=str(sc.get("config_sha256", "")),
                        sim_min=float(kpis_raw.get("sim_min", 0.0)),
                        safety_passed=bool(sc.get("safety_passed", False)),
                        summary_kpis=dict(kpis_raw),
                        manifest_path=sc.get("parquet_uri"),
                        source="postgres",
                    )
            except Exception as db_exc:
                logger.warning("DB get_run_scorecard failed; checking Parquet: %s", db_exc)

        for manifest in _scan_persisted_manifests(Path(settings.PARQUET_OUTPUT_DIR)):
            rec = _manifest_to_run_record(manifest)
            if rec is not None and rec.run_id == run_id:
                return rec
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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[OrderDbRecord]:
    """Query orders for a session/run matching the `orders` PostgreSQL schema."""
    run_uuid = _try_parse_uuid(run_id)
    if _is_db_pool_active() and run_uuid is not None:
        try:
            t_orders = qualify_table("orders")
            sql = f"""
                SELECT order_id, run_id, placed_at_min,
                       ST_Y(customer_loc::geometry) AS customer_lat,
                       ST_X(customer_loc::geometry) AS customer_lon,
                       is_gated, COALESCE(assigned_store, 1) AS assigned_store,
                       sla_target_min, eta_pred_min, actual_deliv_min,
                       batch_size, substituted, nudge_credit_inr, status
                FROM {t_orders}
                WHERE run_id = $1
                  AND ($2::text IS NULL OR status = $2)
                  AND ($3::int IS NULL OR assigned_store = $3)
                  AND ($4::bool IS NULL OR substituted = $4)
                ORDER BY order_id ASC
                LIMIT $5 OFFSET $6
            """
            async with acquire_connection() as conn:
                await _set_conn_tenant_context(conn, tenant_ctx.tenant_id)
                db_rows = await conn.fetch(
                    sql, run_uuid, status, assigned_store, substituted, limit, offset
                )
            if db_rows or run_id not in manager._sessions:  # noqa: SLF001
                out: List[OrderDbRecord] = []
                for r in db_rows:
                    lat = float(r["customer_lat"])
                    lon = float(r["customer_lon"])
                    xk, zk = latlon_to_local_km(lat, lon)
                    out.append(
                        OrderDbRecord(
                            order_id=int(r["order_id"]),
                            run_id=str(r["run_id"]),
                            placed_at_min=round(float(r["placed_at_min"]), 3),
                            customer_lat=round(lat, 6),
                            customer_lon=round(lon, 6),
                            x_km=round(xk, 4),
                            z_km=round(zk, 4),
                            is_gated=bool(r["is_gated"]),
                            assigned_store=int(r["assigned_store"]),
                            sla_target_min=float(r["sla_target_min"]),
                            eta_pred_min=round(float(r["eta_pred_min"]), 3),
                            actual_deliv_min=(
                                round(float(r["actual_deliv_min"]), 3)
                                if r["actual_deliv_min"] is not None
                                else None
                            ),
                            batch_size=int(r["batch_size"]),
                            substituted=bool(r["substituted"]),
                            nudge_credit_inr=float(r["nudge_credit_inr"]),
                            status=str(r["status"]),
                        )
                    )
                return out
        except Exception as exc:
            logger.warning("DB list_run_orders failed; falling back to in-memory: %s", exc)

    try:
        session = manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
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
        pq_rows = _load_parquet_rows(run_id, "orders.parquet")
        if pq_rows:
            out_pq: List[OrderDbRecord] = []
            for r in sorted(pq_rows, key=lambda x: int(x.get("order_id", 0))):
                r_status = str(r.get("status", "QUEUED_PICK"))
                if status and r_status != status:
                    continue
                s_id = int(
                    r.get("assigned_store_id")
                    if r.get("assigned_store_id") is not None
                    else r.get("nearest_store_id", 0)
                )
                if assigned_store is not None and s_id != assigned_store:
                    continue
                was_sub = bool(r.get("was_substituted", False))
                if substituted is not None and was_sub != substituted:
                    continue
                xk = float(r.get("x_km", 0.0))
                zk = float(r.get("z_km", 0.0))
                lat_v, lon_v = (
                    (float(r["lat"]), float(r["lon"]))
                    if r.get("lat") is not None and r.get("lon") is not None
                    else local_km_to_latlon(xk, zk)
                )
                placed_m = float(r.get("placed_min", 0.0))
                deliv_m = r.get("delivered_min")
                actual_d = (
                    round(float(deliv_m) - placed_m, 3)
                    if deliv_m is not None and r_status == OrderStatus.DELIVERED.value
                    else None
                )
                out_pq.append(
                    OrderDbRecord(
                        order_id=int(r.get("order_id", 0)),
                        run_id=run_id,
                        placed_at_min=round(placed_m, 3),
                        customer_lat=round(lat_v, 6),
                        customer_lon=round(lon_v, 6),
                        x_km=round(xk, 4),
                        z_km=round(zk, 4),
                        is_gated=bool(r.get("is_gated_society", False)),
                        assigned_store=s_id,
                        sla_target_min=float(r.get("promised_sla_min", 10.0)),
                        eta_pred_min=round(float(r.get("predicted_eta_min") or 10.0), 3),
                        actual_deliv_min=actual_d,
                        batch_size=int(r.get("batch_size", 1)),
                        substituted=was_sub,
                        nudge_credit_inr=float(r.get("nudge_credit_inr", 0.0)),
                        status=r_status,
                    )
                )
            return out_pq[offset : offset + limit]
        handle_gateway_exception(exc)


@router.get(
    "/runs/{run_id}/telemetry/ticks", response_model=List[TickTelemetryRecord]
)
async def list_tick_telemetry(
    run_id: str,
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[TickTelemetryRecord]:
    """Query tick telemetry rows matching the `tick_telemetry` schema."""
    run_uuid = _try_parse_uuid(run_id)
    if _is_db_pool_active() and run_uuid is not None:
        try:
            t_ticks = qualify_table("tick_telemetry")
            sql = f"""
                SELECT run_id, sim_min, regime, active_orders, backlog_count,
                       solver_ms, rolling_sla_pct, rolling_eta_mae
                FROM {t_ticks}
                WHERE run_id = $1
                ORDER BY sim_min ASC, ts ASC
                LIMIT $2 OFFSET $3
            """
            async with acquire_connection() as conn:
                await _set_conn_tenant_context(conn, tenant_ctx.tenant_id)
                db_rows = await conn.fetch(sql, run_uuid, limit, offset)
            if db_rows or run_id not in manager._sessions:  # noqa: SLF001
                return [
                    TickTelemetryRecord(
                        run_id=str(r["run_id"]),
                        sim_min=float(r["sim_min"]),
                        regime=str(r["regime"]),
                        active_orders=int(r["active_orders"]),
                        backlog_count=int(r["backlog_count"]),
                        solver_ms=float(r["solver_ms"]),
                        rolling_sla_pct=float(r["rolling_sla_pct"]),
                        rolling_eta_mae=float(r["rolling_eta_mae"]),
                    )
                    for r in db_rows
                ]
        except Exception as exc:
            logger.warning("DB list_tick_telemetry failed; falling back to in-memory: %s", exc)

    try:
        session = manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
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
        pq_ticks = _load_parquet_rows(run_id, "ticks.parquet")
        if pq_ticks:
            return [
                TickTelemetryRecord(
                    run_id=run_id,
                    sim_min=float(rec.get("sim_min", 0.0)),
                    regime=str(rec.get("regime", "NORMAL")),
                    active_orders=int(rec.get("active_orders", 0)),
                    backlog_count=int(rec.get("backlog_count", 0)),
                    solver_ms=float(rec.get("solver_ms", 0.0)),
                    rolling_sla_pct=float(rec.get("rolling_sla_pct", 100.0)),
                    rolling_eta_mae=float(rec.get("rolling_eta_mae", 0.0)),
                )
                for rec in pq_ticks[offset : offset + limit]
            ]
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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[RiderTelemetryDbRecord]:
    """Query rider telemetry rows matching the `rider_telemetry` PostGIS schema."""
    run_uuid = _try_parse_uuid(run_id)
    if _is_db_pool_active() and run_uuid is not None:
        try:
            t_riders = qualify_table("rider_telemetry")
            sql = f"""
                SELECT run_id, sim_min, rider_id, status, speed_kmh,
                       consec_work_min, on_break,
                       ST_Y(location::geometry) AS lat,
                       ST_X(location::geometry) AS lon
                FROM {t_riders}
                WHERE run_id = $1
                  AND ($2::int IS NULL OR rider_id = $2)
                ORDER BY sim_min ASC, rider_id ASC
                LIMIT $3 OFFSET $4
            """
            async with acquire_connection() as conn:
                await _set_conn_tenant_context(conn, tenant_ctx.tenant_id)
                db_rows = await conn.fetch(sql, run_uuid, rider_id, limit, offset)
            if db_rows or run_id not in manager._sessions:  # noqa: SLF001
                return [
                    RiderTelemetryDbRecord(
                        run_id=str(r["run_id"]),
                        sim_min=float(r["sim_min"]),
                        rider_id=int(r["rider_id"]),
                        status=str(r["status"]),
                        speed_kmh=float(r["speed_kmh"]),
                        consec_work_min=float(r["consec_work_min"]),
                        on_break=bool(r["on_break"]),
                        lat=float(r["lat"]),
                        lon=float(r["lon"]),
                    )
                    for r in db_rows
                ]
        except Exception as exc:
            logger.warning("DB list_rider_telemetry failed; falling back to in-memory: %s", exc)

    try:
        session = manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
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
                lat=float(rec.get("lat", CLUSTER_CENTER_LAT)),
                lon=float(rec.get("lon", CLUSTER_CENTER_LON)),
            )
            for rec in page
        ]
    except Exception as exc:
        pq_riders = [
            rec
            for rec in _load_parquet_rows(run_id, "rider_safety_ticks.parquet")
            if rider_id is None or int(rec.get("rider_id", -1)) == rider_id
        ]
        if pq_riders:
            return [
                RiderTelemetryDbRecord(
                    run_id=run_id,
                    sim_min=float(rec.get("sim_min", 0.0)),
                    rider_id=int(rec.get("rider_id", 0)),
                    status=str(rec.get("status", "IDLE")),
                    speed_kmh=float(rec.get("speed_kmh", rec.get("current_speed_kmh", 0.0))),
                    consec_work_min=float(rec.get("consec_work_min", 0.0)),
                    on_break=bool(rec.get("on_break", str(rec.get("status", "")) == "ON_BREAK")),
                    lat=float(rec.get("lat", CLUSTER_CENTER_LAT)),
                    lon=float(rec.get("lon", CLUSTER_CENTER_LON)),
                )
                for rec in pq_riders[offset : offset + limit]
            ]
        handle_gateway_exception(exc)


@router.get("/runs/{run_id}/obstacles", response_model=List[ActiveObstacleDbRecord])
async def list_run_obstacles(
    run_id: str,
    active_only: bool = Query(default=False),
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[ActiveObstacleDbRecord]:
    """Query obstacle rows matching the `active_obstacles` table (Part 2 §10.1)."""
    run_uuid = _try_parse_uuid(run_id)
    if _is_db_pool_active() and run_uuid is not None:
        try:
            db_obs = await chaos_repo.list_obstacles(
                run_uuid, active_only=active_only, tenant_id=tenant_ctx.tenant_id
            )
            if db_obs or run_id not in manager._sessions:  # noqa: SLF001
                return [
                    ActiveObstacleDbRecord(
                        obstacle_id=str(obs.obstacle_id),
                        session_id=str(obs.session_id),
                        obstacle_type=str(obs.obstacle_type),
                        severity=float(obs.severity),
                        params=dict(obs.params),
                        start_sim_min=float(obs.start_sim_min),
                        end_sim_min=float(obs.end_sim_min) if obs.end_sim_min is not None else None,
                        active=bool(obs.active),
                        created_by=str(obs.created_by),
                    )
                    for obs in db_obs
                ]
        except Exception as exc:
            logger.warning("DB list_obstacles failed; falling back to in-memory: %s", exc)

    try:
        manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[RiderIncidentDbRecord]:
    """Query rider incident & rescue rows matching `rider_incidents` (Part 2 §10.1)."""
    run_uuid = _try_parse_uuid(run_id)
    if _is_db_pool_active() and run_uuid is not None:
        try:
            db_inc = await incidents_repo.list_incidents(
                run_uuid, tenant_id=tenant_ctx.tenant_id
            )
            if db_inc or run_id not in manager._sessions:  # noqa: SLF001
                return [
                    RiderIncidentDbRecord(
                        incident_id=str(r["incident_id"]),
                        run_id=str(r["run_id"]),
                        rider_id=int(r["rider_id"]),
                        sim_min=float(r["sim_min"]),
                        incident_type=str(r["incident_type"]),
                        affected_orders=[int(x) for x in (r.get("affected_orders") or [])],
                        recovery_action=r.get("recovery_action"),
                        recovery_ms=float(r["recovery_ms"]) if r.get("recovery_ms") is not None else None,
                    )
                    for r in db_inc
                ]
        except Exception as exc:
            logger.warning("DB list_incidents failed; falling back to in-memory: %s", exc)

    try:
        session = manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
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
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> PersistRunResponse:
    """Persist run telemetry to Parquet + SHA-256 manifest.json and optional Supabase Postgres."""
    try:
        session = manager._get_session(run_id, tenant_id=tenant_ctx.tenant_id)  # noqa: SLF001
        twin = session.controller.pulse_twin
        if twin is None:
            raise HTTPException(
                status_code=400,
                detail="Run persistence to Parquet requires a simulated/hybrid twin session.",
            )

        kpis = compute_kpis(twin)
        safety = verify_safety_audit(kpis, enforce_eta_mae=False)
        out_dir = Path(settings.PARQUET_OUTPUT_DIR) / session.scenario_id.lower() / run_id
        exported = export_run_artifacts(twin, kpis, out_dir, run_id=run_id)
        manifest_path = (
            str(exported.get("manifest.json", ""))
            if isinstance(exported, dict)
            else str(exported)
        )
        cfg_sha = _session_sha256(session)
        if manifest_path and Path(manifest_path).is_file():
            mdata = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
            mdata.setdefault("session_id", session.session_id)
            mdata.setdefault("scenario_id", session.scenario_id)
            mdata.setdefault("runtime_mode", session.mode.value)
            mdata.setdefault("seed", int(session.seed))
            mdata.setdefault("sim_min", round(float(twin.sim_min), 3))
            mdata.setdefault("config_sha256", cfg_sha)
            mdata.setdefault("safety_passed", bool(safety.passed))
            Path(manifest_path).write_text(json.dumps(mdata, indent=2), encoding="utf-8")
        database_synced = False

        if _is_db_pool_active():
            try:
                run_uuid = _try_parse_uuid(run_id) or uuid.uuid5(uuid.NAMESPACE_DNS, run_id)
                await runs_repo.create_run(
                    SimulationRunCreate(
                        run_id=run_uuid,
                        session_id=run_uuid,
                        scenario_id=session.scenario_id,
                        policy_mode=session.mode.value,
                        rng_seed=int(session.seed),
                        config_sha256=cfg_sha,
                    )
                )
                now_ts = datetime.now(timezone.utc)
                tick_rows = [
                    DbTickTelemetryRecord(
                        ts=now_ts,
                        run_id=run_uuid,
                        sim_min=float(rec.get("sim_min", 0.0)),
                        regime=str(rec.get("regime", "NORMAL")),
                        active_orders=int(rec.get("active_orders", 0)),
                        backlog_count=int(rec.get("backlog_count", 0)),
                        solver_ms=float(rec.get("solver_ms", 0.0)),
                        rolling_sla_pct=round(kpis.within_sla_pct, 2),
                        rolling_eta_mae=round(kpis.eta_mae_min, 3),
                        policy_mode=session.mode.value,
                    )
                    for rec in twin.tick_records
                ]
                if tick_rows:
                    await telemetry_repo.bulk_insert_tick_telemetry(tick_rows)

                rider_rows = [
                    DbRiderTelemetryRecord(
                        ts=now_ts,
                        run_id=run_uuid,
                        rider_id=int(rec.get("rider_id", 0)),
                        status=str(rec.get("status", "IDLE")),
                        speed_kmh=float(rec.get("speed_kmh", 0.0)),
                        consec_work_min=float(rec.get("consec_work_min", 0.0)),
                        on_break=bool(rec.get("on_break", False)),
                        lat=float(rec.get("lat", CLUSTER_CENTER_LAT)),
                        lon=float(rec.get("lon", CLUSTER_CENTER_LON)),
                    )
                    for rec in twin.rider_safety_ticks
                ]
                if rider_rows:
                    await telemetry_repo.bulk_insert_rider_telemetry(rider_rows)

                await runs_repo.finish_run(
                    run_uuid,
                    summary_kpis=kpis.model_dump(mode="json"),
                    safety_passed=bool(safety.passed),
                    manifest_sha256=cfg_sha,
                    parquet_uri=str(manifest_path),
                )
                database_synced = True
            except Exception as exc:
                logger.warning("DB persist sync failed; Parquet artifacts still saved: %s", exc)
                database_synced = False

        return PersistRunResponse(
            run_id=run_id,
            scenario_id=session.scenario_id,
            config_sha256=cfg_sha,
            safety_passed=bool(safety.passed),
            manifest_path=str(manifest_path),
            orders_persisted=len(twin.completed_orders) + len(twin.cancelled_orders),
            tick_records_persisted=len(twin.tick_records),
            rider_safety_ticks_persisted=len(twin.rider_safety_ticks),
            database_synced=database_synced,
        )
    except Exception as exc:
        handle_gateway_exception(exc)
