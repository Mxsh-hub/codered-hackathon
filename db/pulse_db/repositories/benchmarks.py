"""Benchmark jobs repository (/api/v1/benchmarks/*)."""

from __future__ import annotations

import json
from typing import Any, Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import BenchmarkJobCreate, BenchmarkJobRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table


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
    schema: str | None = None,
) -> BenchmarkJobRow:
    t_jobs = qualify_table("benchmark_jobs", schema or get_active_schema())
    sql = f"""
        INSERT INTO {t_jobs} (request, status)
        VALUES ($1::jsonb, 'QUEUED')
        RETURNING *
    """
    req_json = json.dumps(payload.request)
    if conn is not None:
        row = await conn.fetchrow(sql, req_json)
    else:
        async with get_pool().acquire() as c:
            row = await c.fetchrow(sql, req_json)
    return _row_to_job(row)


async def update_job(
    job_id: UUID,
    *,
    status: str,
    scorecard: Optional[dict[str, Any]] = None,
    scorecard_sha256: Optional[str] = None,
    error: Optional[str] = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[BenchmarkJobRow]:
    t_jobs = qualify_table("benchmark_jobs", schema or get_active_schema())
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
    sc_json = json.dumps(scorecard) if scorecard is not None else None
    if conn is not None:
        row = await conn.fetchrow(sql, job_id, status, sc_json, scorecard_sha256, error)
    else:
        async with get_pool().acquire() as c:
            row = await c.fetchrow(sql, job_id, status, sc_json, scorecard_sha256, error)
    return _row_to_job(row) if row else None


async def get_job(
    job_id: UUID,
    conn: asyncpg.Connection | None = None,
    *,
    schema: str | None = None,
) -> Optional[BenchmarkJobRow]:
    t_jobs = qualify_table("benchmark_jobs", schema or get_active_schema())
    sql = f"SELECT * FROM {t_jobs} WHERE job_id = $1"
    if conn is not None:
        row = await conn.fetchrow(sql, job_id)
    else:
        async with get_pool().acquire() as c:
            row = await c.fetchrow(sql, job_id)
    return _row_to_job(row) if row else None
