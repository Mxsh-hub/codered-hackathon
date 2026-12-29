"""Replay audit jobs and tenant cost config repository (Phase 3)."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Dict, List, Optional

import asyncpg
from pydantic import BaseModel, ConfigDict, Field

from db.pulse_db.pool import (
    get_active_schema,
    get_pool,
    qualify_table,
    set_tenant_context,
    validate_tenant_id,
)


class ReplayJobRow(BaseModel):
    """Pydantic v2 representation of a row in `pulse.replay_jobs`."""

    model_config = ConfigDict(from_attributes=True)

    job_id: str
    tenant_id: str = "default"
    source_type: str = "upload"
    source_name: str = ""
    preset_id: Optional[str] = None
    provenance: str = "uploaded_replay"
    input_sha256: Optional[str] = None
    stream_sha256: Optional[str] = None
    status: str = "pending"
    progress_pct: float = 0.0
    orders_loaded: int = 0
    duration_min: Optional[float] = None
    summary_json: Optional[dict[str, Any]] = None
    artifact_uri: Optional[str] = None
    error_text: Optional[str] = None
    warnings_json: list[str] = Field(default_factory=list)
    elapsed_sec: Optional[float] = None
    created_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None


class TenantCostConfigRow(BaseModel):
    """Pydantic v2 representation of a row in `pulse.tenant_cost_configs`."""

    model_config = ConfigDict(from_attributes=True)

    tenant_id: str = "default"
    currency_code: str = "INR"
    realized_capture_pct: float = 65.0
    aov_inr: float = 380.0
    sla_penalty_inr: float = 15.0
    rider_hourly_cost_inr: float = 100.0
    fuel_cost_per_km_inr: float = 4.5
    batch_extra_stop_bonus_inr: float = 12.0
    picker_labor_per_order_inr: float = 9.5
    flex_nudge_credit_inr: float = 10.0
    cancelled_order_loss_inr: float = 45.0
    co2_kg_per_km: float = 0.082
    gross_margin_pct: float = 22.0
    orders_per_store_per_day: int = 1200
    stores_count: int = 5
    days_per_month: float = 30.0
    updated_at: Optional[datetime] = None


def _parse_optional_ts(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        if cleaned.endswith("Z"):
            cleaned = f"{cleaned[:-1]}+00:00"
        return datetime.fromisoformat(cleaned)
    raise ValueError(f"Invalid timestamp value: {value!r}")


def _serialize_json(value: Any, *, default: Optional[str] = None) -> Optional[str]:
    if value is None:
        return default
    if isinstance(value, str):
        # Validate JSON string eagerly so malformed payloads fail before DB round-trip.
        json.loads(value)
        return value
    return json.dumps(value)


def _row_to_replay_job(row: asyncpg.Record) -> ReplayJobRow:
    data = dict(row)
    if isinstance(data.get("summary_json"), str):
        data["summary_json"] = json.loads(data["summary_json"])
    if isinstance(data.get("warnings_json"), str):
        data["warnings_json"] = json.loads(data["warnings_json"])
    elif data.get("warnings_json") is None:
        data["warnings_json"] = []
    return ReplayJobRow(**data)


def _row_to_cost_config(row: asyncpg.Record) -> TenantCostConfigRow:
    return TenantCostConfigRow(**dict(row))


def _resolve_job_id(job_id: str) -> str:
    if not isinstance(job_id, str) or not job_id.strip():
        raise ValueError(f"Invalid job_id: {job_id!r}")
    return job_id.strip()


async def upsert_replay_job(
    job: Dict[str, Any],
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> ReplayJobRow:
    """Insert or update a tenant-scoped replay job row in `pulse.replay_jobs`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    job_id = _resolve_job_id(job.get("job_id", ""))
    t_jobs = qualify_table("replay_jobs", schema or get_active_schema())

    source_type = str(job.get("source_type") or "upload")
    source_name = str(job.get("source_name") or "")
    preset_id = job.get("preset_id")
    provenance = str(job.get("provenance") or "uploaded_replay")
    input_sha256 = job.get("input_sha256")
    stream_sha256 = job.get("stream_sha256")
    status = str(job.get("status") or "pending")
    progress_pct = float(job.get("progress_pct") or 0.0)
    orders_loaded = int(job.get("orders_loaded") or 0)
    duration_min = float(job["duration_min"]) if job.get("duration_min") is not None else None
    summary_json = _serialize_json(job.get("summary_json"), default=None)
    artifact_uri = job.get("artifact_uri")
    error_text = job.get("error_text") if "error_text" in job else job.get("error")
    raw_warnings = job.get("warnings_json") if "warnings_json" in job else job.get("warnings", [])
    warnings_json = _serialize_json(raw_warnings, default="[]")
    elapsed_sec = float(job["elapsed_sec"]) if job.get("elapsed_sec") is not None else None
    created_at = _parse_optional_ts(
        job.get("created_at") if "created_at" in job else job.get("created_at_utc")
    )
    completed_at = _parse_optional_ts(
        job.get("completed_at") if "completed_at" in job else job.get("completed_at_utc")
    )

    sql = f"""
        INSERT INTO {t_jobs} (
            job_id,
            tenant_id,
            source_type,
            source_name,
            preset_id,
            provenance,
            input_sha256,
            stream_sha256,
            status,
            progress_pct,
            orders_loaded,
            duration_min,
            summary_json,
            artifact_uri,
            error_text,
            warnings_json,
            elapsed_sec,
            created_at,
            completed_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
            $11, $12, $13::jsonb, $14, $15, $16::jsonb, $17,
            COALESCE($18::timestamptz, now()), $19::timestamptz
        )
        ON CONFLICT (job_id) DO UPDATE SET
            source_type = EXCLUDED.source_type,
            source_name = EXCLUDED.source_name,
            preset_id = COALESCE(EXCLUDED.preset_id, {t_jobs}.preset_id),
            provenance = EXCLUDED.provenance,
            input_sha256 = COALESCE(EXCLUDED.input_sha256, {t_jobs}.input_sha256),
            stream_sha256 = COALESCE(EXCLUDED.stream_sha256, {t_jobs}.stream_sha256),
            status = EXCLUDED.status,
            progress_pct = EXCLUDED.progress_pct,
            orders_loaded = EXCLUDED.orders_loaded,
            duration_min = COALESCE(EXCLUDED.duration_min, {t_jobs}.duration_min),
            summary_json = COALESCE(EXCLUDED.summary_json, {t_jobs}.summary_json),
            artifact_uri = COALESCE(EXCLUDED.artifact_uri, {t_jobs}.artifact_uri),
            error_text = EXCLUDED.error_text,
            warnings_json = EXCLUDED.warnings_json,
            elapsed_sec = COALESCE(EXCLUDED.elapsed_sec, {t_jobs}.elapsed_sec),
            completed_at = COALESCE(EXCLUDED.completed_at, {t_jobs}.completed_at)
        WHERE {t_jobs}.tenant_id = $2
        RETURNING *
    """

    async def _run(c: asyncpg.Connection) -> ReplayJobRow:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(
                sql,
                job_id,
                active_tenant,
                source_type,
                source_name,
                preset_id,
                provenance,
                input_sha256,
                stream_sha256,
                status,
                progress_pct,
                orders_loaded,
                duration_min,
                summary_json,
                artifact_uri,
                error_text,
                warnings_json,
                elapsed_sec,
                created_at,
                completed_at,
            )
            if row is None:
                raise ValueError(
                    f"Replay job {job_id!r} could not be upserted for tenant {active_tenant!r}"
                )
            return _row_to_replay_job(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_replay_job(
    job_id: str,
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[ReplayJobRow]:
    """Fetch a single replay job scoped explicitly to `tenant_id`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    cleaned_job_id = _resolve_job_id(job_id)
    t_jobs = qualify_table("replay_jobs", schema or get_active_schema())
    sql = f"SELECT * FROM {t_jobs} WHERE tenant_id = $1 AND job_id = $2"

    async def _run(c: asyncpg.Connection) -> Optional[ReplayJobRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(sql, active_tenant, cleaned_job_id)
            return _row_to_replay_job(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def list_replay_jobs(
    *,
    tenant_id: str = "default",
    limit: int = 50,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> List[ReplayJobRow]:
    """List recent replay jobs for `tenant_id`, newest first."""
    resolved_tenant = validate_tenant_id(tenant_id)
    clamped_limit = max(1, min(int(limit), 500))
    t_jobs = qualify_table("replay_jobs", schema or get_active_schema())
    sql = (
        f"SELECT * FROM {t_jobs} "
        f"WHERE tenant_id = $1 "
        f"ORDER BY created_at DESC "
        f"LIMIT $2"
    )

    async def _run(c: asyncpg.Connection) -> List[ReplayJobRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            rows = await c.fetch(sql, active_tenant, clamped_limit)
            return [_row_to_replay_job(row) for row in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_tenant_cost_config(
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[TenantCostConfigRow]:
    """Fetch persisted unit-economics cost config for `tenant_id`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    t_cfgs = qualify_table("tenant_cost_configs", schema or get_active_schema())
    sql = f"SELECT * FROM {t_cfgs} WHERE tenant_id = $1"

    async def _run(c: asyncpg.Connection) -> Optional[TenantCostConfigRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(sql, active_tenant)
            return _row_to_cost_config(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def upsert_tenant_cost_config(
    cfg: Dict[str, Any],
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> TenantCostConfigRow:
    """Insert or update persisted unit-economics cost config for `tenant_id`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    payload = {k: v for k, v in cfg.items() if k not in ("tenant_id", "updated_at")}
    model = TenantCostConfigRow(tenant_id=resolved_tenant, **payload)
    t_cfgs = qualify_table("tenant_cost_configs", schema or get_active_schema())

    sql = f"""
        INSERT INTO {t_cfgs} (
            tenant_id,
            currency_code,
            realized_capture_pct,
            aov_inr,
            sla_penalty_inr,
            rider_hourly_cost_inr,
            fuel_cost_per_km_inr,
            batch_extra_stop_bonus_inr,
            picker_labor_per_order_inr,
            flex_nudge_credit_inr,
            cancelled_order_loss_inr,
            co2_kg_per_km,
            gross_margin_pct,
            orders_per_store_per_day,
            stores_count,
            days_per_month,
            updated_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9,
            $10, $11, $12, $13, $14, $15, $16, now()
        )
        ON CONFLICT (tenant_id) DO UPDATE SET
            currency_code = EXCLUDED.currency_code,
            realized_capture_pct = EXCLUDED.realized_capture_pct,
            aov_inr = EXCLUDED.aov_inr,
            sla_penalty_inr = EXCLUDED.sla_penalty_inr,
            rider_hourly_cost_inr = EXCLUDED.rider_hourly_cost_inr,
            fuel_cost_per_km_inr = EXCLUDED.fuel_cost_per_km_inr,
            batch_extra_stop_bonus_inr = EXCLUDED.batch_extra_stop_bonus_inr,
            picker_labor_per_order_inr = EXCLUDED.picker_labor_per_order_inr,
            flex_nudge_credit_inr = EXCLUDED.flex_nudge_credit_inr,
            cancelled_order_loss_inr = EXCLUDED.cancelled_order_loss_inr,
            co2_kg_per_km = EXCLUDED.co2_kg_per_km,
            gross_margin_pct = EXCLUDED.gross_margin_pct,
            orders_per_store_per_day = EXCLUDED.orders_per_store_per_day,
            stores_count = EXCLUDED.stores_count,
            days_per_month = EXCLUDED.days_per_month,
            updated_at = now()
        WHERE {t_cfgs}.tenant_id = $1
        RETURNING *
    """

    async def _run(c: asyncpg.Connection) -> TenantCostConfigRow:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(
                sql,
                active_tenant,
                model.currency_code,
                model.realized_capture_pct,
                model.aov_inr,
                model.sla_penalty_inr,
                model.rider_hourly_cost_inr,
                model.fuel_cost_per_km_inr,
                model.batch_extra_stop_bonus_inr,
                model.picker_labor_per_order_inr,
                model.flex_nudge_credit_inr,
                model.cancelled_order_loss_inr,
                model.co2_kg_per_km,
                model.gross_margin_pct,
                model.orders_per_store_per_day,
                model.stores_count,
                model.days_per_month,
            )
            if row is None:
                raise ValueError(
                    f"Tenant cost config could not be upserted for tenant {active_tenant!r}"
                )
            return _row_to_cost_config(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
