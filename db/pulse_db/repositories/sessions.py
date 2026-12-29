"""Engine sessions repository."""

from __future__ import annotations

import json
from typing import Any, Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import EngineSessionCreate, EngineSessionRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


def _row_to_session(row: asyncpg.Record) -> EngineSessionRow:
    data = dict(row)
    if isinstance(data.get("fluctuation_config"), str):
        data["fluctuation_config"] = json.loads(data["fluctuation_config"])
    return EngineSessionRow(**data)


async def create_session(
    payload: EngineSessionCreate,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> EngineSessionRow:
    t_sess = qualify_table("engine_sessions", schema or get_active_schema())
    cfg_json = json.dumps(payload.fluctuation_config)
    effective_tenant = tenant_id if tenant_id is not None else payload.tenant_id

    async def _run(c: asyncpg.Connection) -> EngineSessionRow:
        if effective_tenant is not None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, effective_tenant)
                if payload.session_id is not None:
                    sql = f"""
                        INSERT INTO {t_sess} (
                            session_id, mode, scenario_id, seed, fluctuation_config,
                            run_id_baseline, run_id_pulse, tenant_id
                        )
                        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
                        ON CONFLICT (session_id) DO UPDATE SET
                            mode = EXCLUDED.mode,
                            scenario_id = EXCLUDED.scenario_id
                        RETURNING *
                    """
                    row = await c.fetchrow(
                        sql,
                        payload.session_id,
                        payload.mode,
                        payload.scenario_id,
                        payload.seed,
                        cfg_json,
                        payload.run_id_baseline,
                        payload.run_id_pulse,
                        active_tenant,
                    )
                else:
                    sql = f"""
                        INSERT INTO {t_sess} (
                            mode, scenario_id, seed, fluctuation_config,
                            run_id_baseline, run_id_pulse, tenant_id
                        )
                        VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
                        RETURNING *
                    """
                    row = await c.fetchrow(
                        sql,
                        payload.mode,
                        payload.scenario_id,
                        payload.seed,
                        cfg_json,
                        payload.run_id_baseline,
                        payload.run_id_pulse,
                        active_tenant,
                    )
                return _row_to_session(row)

        if payload.session_id is not None:
            sql = f"""
                INSERT INTO {t_sess} (
                    session_id, mode, scenario_id, seed, fluctuation_config, run_id_baseline, run_id_pulse
                )
                VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
                ON CONFLICT (session_id) DO UPDATE SET
                    mode = EXCLUDED.mode,
                    scenario_id = EXCLUDED.scenario_id
                RETURNING *
            """
            row = await c.fetchrow(
                sql,
                payload.session_id,
                payload.mode,
                payload.scenario_id,
                payload.seed,
                cfg_json,
                payload.run_id_baseline,
                payload.run_id_pulse,
            )
        else:
            sql = f"""
                INSERT INTO {t_sess} (
                    mode, scenario_id, seed, fluctuation_config, run_id_baseline, run_id_pulse
                )
                VALUES ($1, $2, $3, $4::jsonb, $5, $6)
                RETURNING *
            """
            row = await c.fetchrow(
                sql,
                payload.mode,
                payload.scenario_id,
                payload.seed,
                cfg_json,
                payload.run_id_baseline,
                payload.run_id_pulse,
            )
        return _row_to_session(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_session(
    session_id: UUID,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> Optional[EngineSessionRow]:
    t_sess = qualify_table("engine_sessions", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"SELECT * FROM {t_sess} WHERE session_id = $1 AND tenant_id = $2"
        async def _run(c: asyncpg.Connection) -> Optional[EngineSessionRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                row = await c.fetchrow(sql, session_id, active_tenant)
                return _row_to_session(row) if row else None
    else:
        sql = f"SELECT * FROM {t_sess} WHERE session_id = $1"
        async def _run(c: asyncpg.Connection) -> Optional[EngineSessionRow]:
            row = await c.fetchrow(sql, session_id)
            return _row_to_session(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def set_kill_switch(
    session_id: UUID,
    active: bool,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> Optional[EngineSessionRow]:
    t_sess = qualify_table("engine_sessions", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"""
            UPDATE {t_sess}
            SET kill_switch_active = $2
            WHERE session_id = $1 AND tenant_id = $3
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> Optional[EngineSessionRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                row = await c.fetchrow(sql, session_id, active, active_tenant)
                return _row_to_session(row) if row else None
    else:
        sql = f"""
            UPDATE {t_sess}
            SET kill_switch_active = $2
            WHERE session_id = $1
            RETURNING *
        """
        async def _run(c: asyncpg.Connection) -> Optional[EngineSessionRow]:
            row = await c.fetchrow(sql, session_id, active)
            return _row_to_session(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_ab_comparison(
    session_id: UUID,
    conn: asyncpg.Connection | None = None,
    *,
    tenant_id: str | None = None,
    schema: str | None = None,
) -> Optional[dict[str, Any]]:
    t_view = qualify_table("v_ab_comparison", schema or get_active_schema())
    sql = f"SELECT * FROM {t_view} WHERE session_id = $1"
    async def _run(c: asyncpg.Connection) -> Optional[dict[str, Any]]:
        if tenant_id is not None:
            async with c.transaction():
                await set_tenant_context(c, tenant_id)
                row = await c.fetchrow(sql, session_id)
                return dict(row) if row else None
        row = await c.fetchrow(sql, session_id)
        return dict(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
