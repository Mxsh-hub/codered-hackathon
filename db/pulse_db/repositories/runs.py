"""Simulation runs & cold artifact manifest repository."""

from __future__ import annotations

import json
from typing import Any, Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import SimulationRunCreate, SimulationRunRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


def _row_to_run(row: asyncpg.Record) -> SimulationRunRow:
    data = dict(row)
    if isinstance(data.get("summary_kpis"), str):
        data["summary_kpis"] = json.loads(data["summary_kpis"])
    return SimulationRunRow(**data)


async def create_run(
    payload: SimulationRunCreate,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> SimulationRunRow:
    t_runs = qualify_table("simulation_runs", schema or get_active_schema())
    effective_tenant = tenant_id if tenant_id is not None else payload.tenant_id

    async def _run(c: asyncpg.Connection) -> SimulationRunRow:
        if effective_tenant is not None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, effective_tenant)
                if payload.run_id is not None:
                    sql = f"""
                        INSERT INTO {t_runs} (
                            run_id, session_id, scenario_id, policy_mode, rng_seed, config_sha256, tenant_id
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7)
                        ON CONFLICT (run_id) DO UPDATE SET scenario_id = EXCLUDED.scenario_id
                        RETURNING *
                    """
                    row = await c.fetchrow(
                        sql,
                        payload.run_id,
                        payload.session_id,
                        payload.scenario_id,
                        payload.policy_mode,
                        payload.rng_seed,
                        payload.config_sha256,
                        active_tenant,
                    )
                else:
                    sql = f"""
                        INSERT INTO {t_runs} (
                            session_id, scenario_id, policy_mode, rng_seed, config_sha256, tenant_id
                        )
                        VALUES ($1, $2, $3, $4, $5, $6)
                        RETURNING *
                    """
                    row = await c.fetchrow(
                        sql,
                        payload.session_id,
                        payload.scenario_id,
                        payload.policy_mode,
                        payload.rng_seed,
                        payload.config_sha256,
                        active_tenant,
                    )
                return _row_to_run(row)

        if payload.run_id is not None:
            sql = f"""
                INSERT INTO {t_runs} (run_id, session_id, scenario_id, policy_mode, rng_seed, config_sha256)
                VALUES ($1, $2, $3, $4, $5, $6)
                ON CONFLICT (run_id) DO UPDATE SET scenario_id = EXCLUDED.scenario_id
                RETURNING *
            """
            row = await c.fetchrow(
                sql,
                payload.run_id,
                payload.session_id,
                payload.scenario_id,
                payload.policy_mode,
                payload.rng_seed,
                payload.config_sha256,
            )
        else:
            sql = f"""
                INSERT INTO {t_runs} (session_id, scenario_id, policy_mode, rng_seed, config_sha256)
                VALUES ($1, $2, $3, $4, $5)
                RETURNING *
            """
            row = await c.fetchrow(
                sql,
                payload.session_id,
                payload.scenario_id,
                payload.policy_mode,
                payload.rng_seed,
                payload.config_sha256,
            )
        return _row_to_run(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def finish_run(
    run_id: UUID,
    *,
    summary_kpis: dict[str, Any],
    safety_passed: bool,
    manifest_sha256: Optional[str] = None,
    parquet_uri: Optional[str] = None,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[SimulationRunRow]:
    t_runs = qualify_table("simulation_runs", schema or get_active_schema())
    kpis_json = json.dumps(summary_kpis)
    if tenant_id is not None:
        sql = f"""
            UPDATE {t_runs}
            SET ended_at = now(),
                summary_kpis = $2::jsonb,
                safety_passed = $3,
                manifest_sha256 = COALESCE($4, manifest_sha256),
                parquet_uri = COALESCE($5, parquet_uri)
            WHERE run_id = $1 AND tenant_id = $6
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> Optional[SimulationRunRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                row = await c.fetchrow(
                    sql, run_id, kpis_json, safety_passed, manifest_sha256, parquet_uri, active_tenant
                )
                return _row_to_run(row) if row else None
    else:
        sql = f"""
            UPDATE {t_runs}
            SET ended_at = now(),
                summary_kpis = $2::jsonb,
                safety_passed = $3,
                manifest_sha256 = COALESCE($4, manifest_sha256),
                parquet_uri = COALESCE($5, parquet_uri)
            WHERE run_id = $1
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> Optional[SimulationRunRow]:
            row = await c.fetchrow(
                sql, run_id, kpis_json, safety_passed, manifest_sha256, parquet_uri
            )
            return _row_to_run(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def register_artifact(
    *,
    run_id: UUID,
    artifact_name: str,
    uri: str,
    sha256: str,
    bytes_size: int,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    t_art = qualify_table("run_artifacts", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"""
            INSERT INTO {t_art} (run_id, artifact_name, uri, sha256, bytes, tenant_id)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (run_id, artifact_name) DO UPDATE
                SET uri = EXCLUDED.uri,
                    sha256 = EXCLUDED.sha256,
                    bytes = EXCLUDED.bytes
        """
        async def _run(c: asyncpg.Connection) -> None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                await c.execute(sql, run_id, artifact_name, uri, sha256, bytes_size, active_tenant)
    else:
        sql = f"""
            INSERT INTO {t_art} (run_id, artifact_name, uri, sha256, bytes)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (run_id, artifact_name) DO UPDATE
                SET uri = EXCLUDED.uri,
                    sha256 = EXCLUDED.sha256,
                    bytes = EXCLUDED.bytes
        """
        async def _run(c: asyncpg.Connection) -> None:
            await c.execute(sql, run_id, artifact_name, uri, sha256, bytes_size)

    if conn is not None:
        await _run(conn)
    else:
        async with get_pool().acquire() as c:
            await _run(c)


async def get_run_scorecard(
    run_id: UUID,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> Optional[dict[str, Any]]:
    t_view = qualify_table("v_run_scorecard", schema or get_active_schema())
    sql = f"SELECT * FROM {t_view} WHERE run_id = $1"
    async def _run(c: asyncpg.Connection) -> Optional[asyncpg.Record]:
        if tenant_id is not None:
            async with c.transaction():
                await set_tenant_context(c, tenant_id)
                return await c.fetchrow(sql, run_id)
        return await c.fetchrow(sql, run_id)

    if conn is not None:
        row = await _run(conn)
    else:
        async with get_pool().acquire() as c:
            row = await _run(c)
    if not row:
        return None
    data = dict(row)
    if isinstance(data.get("summary_kpis"), str):
        data["summary_kpis"] = json.loads(data["summary_kpis"])
    return data
