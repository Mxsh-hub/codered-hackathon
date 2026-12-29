"""Benchmark jobs repository (/api/v1/benchmarks/*)."""

from __future__ import annotations

import json
from typing import Any, Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import BenchmarkJobCreate, BenchmarkJobRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


def _row_to_job(row: asyncpg.Record) -> BenchmarkJobRow:
    data = dict(row)
    for col in ("request", "scorecard"):
        if isinstance(data.get(col), str):
            data[col] = json.loads(data[col])
    return BenchmarkJobRow(**data)


async def create_job(
    payload: BenchmarkJobCreate,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> BenchmarkJobRow:
    t_jobs = qualify_table("benchmark_jobs", schema or get_active_schema())
    effective_tenant = tenant_id if tenant_id is not None else payload.tenant_id
    req_json = json.dumps(payload.request)
    if effective_tenant is not None:
        sql = f"""
            INSERT INTO {t_jobs} (request, status, tenant_id)
            VALUES ($1::jsonb, 'QUEUED', $2)
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> BenchmarkJobRow:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, effective_tenant)
                row = await c.fetchrow(sql, req_json, active_tenant)
                return _row_to_job(row)
    else:
        sql = f"""
            INSERT INTO {t_jobs} (request, status)
            VALUES ($1::jsonb, 'QUEUED')
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> BenchmarkJobRow:
            row = await c.fetchrow(sql, req_json)
            return _row_to_job(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def update_job(
    job_id: UUID,
    *,
    status: str,
    scorecard: Optional[dict[str, Any]] = None,
    scorecard_sha256: Optional[str] = None,
    error: Optional[str] = None,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[BenchmarkJobRow]:
    t_jobs = qualify_table("benchmark_jobs", schema or get_active_schema())
    sc_json = json.dumps(scorecard) if scorecard is not None else None
    if tenant_id is not None:
        sql = f"""
            UPDATE {t_jobs}
            SET status = $2,
                scorecard = COALESCE($3::jsonb, scorecard),
                scorecard_sha256 = COALESCE($4, scorecard_sha256),
                error = COALESCE($5, error),
                finished_at = CASE WHEN $2 IN ('DONE', 'FAILED') THEN now() ELSE finished_at END
            WHERE job_id = $1 AND tenant_id = $6
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> Optional[BenchmarkJobRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                row = await c.fetchrow(sql, job_id, status, sc_json, scorecard_sha256, error, active_tenant)
                return _row_to_job(row) if row else None
    else:
        sql = f"""
            UPDATE {t_jobs}
            SET status = $2,
                scorecard = COALESCE($3::jsonb, scorecard),
                scorecard_sha256 = COALESCE($4, scorecard_sha256),
                error = COALESCE($5, error),
                finished_at = CASE WHEN $2 IN ('DONE', 'FAILED') THEN now() ELSE finished_at END
            WHERE job_id = $1
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> Optional[BenchmarkJobRow]:
            row = await c.fetchrow(sql, job_id, status, sc_json, scorecard_sha256, error)
            return _row_to_job(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_job(
    job_id: UUID,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> Optional[BenchmarkJobRow]:
    t_jobs = qualify_table("benchmark_jobs", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"SELECT * FROM {t_jobs} WHERE job_id = $1 AND tenant_id = $2"
        async def _run(c: asyncpg.Connection) -> Optional[BenchmarkJobRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                row = await c.fetchrow(sql, job_id, active_tenant)
                return _row_to_job(row) if row else None
    else:
        sql = f"SELECT * FROM {t_jobs} WHERE job_id = $1"
        async def _run(c: asyncpg.Connection) -> Optional[BenchmarkJobRow]:
            row = await c.fetchrow(sql, job_id)
            return _row_to_job(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
