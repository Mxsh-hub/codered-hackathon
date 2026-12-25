"""Rider breakdown & incident recovery repository."""

from __future__ import annotations

from typing import Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import RiderIncidentCreate
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


async def record_incident(
    payload: RiderIncidentCreate,
    *,
    incident_id: UUID | None = None,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> UUID:
    t_inc = qualify_table("rider_incidents", schema or get_active_schema())
    effective_tenant = tenant_id if tenant_id is not None else payload.tenant_id

    async def _run(c: asyncpg.Connection) -> UUID:
        if effective_tenant is not None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, effective_tenant)
                if incident_id is not None:
                    sql = f"""
                        INSERT INTO {t_inc} (
                            incident_id, run_id, rider_id, sim_min, incident_type,
                            affected_orders, recovery_action, recovery_ms, tenant_id
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                        ON CONFLICT (incident_id) DO UPDATE SET
                            recovery_action = COALESCE(EXCLUDED.recovery_action, {t_inc}.recovery_action),
                            recovery_ms     = COALESCE(EXCLUDED.recovery_ms, {t_inc}.recovery_ms)
                        RETURNING incident_id
                    """
                    return await c.fetchval(
                        sql,
                        incident_id,
                        payload.run_id,
                        payload.rider_id,
                        payload.sim_min,
                        payload.incident_type,
                        payload.affected_orders,
                        payload.recovery_action,
                        payload.recovery_ms,
                        active_tenant,
                    )
                sql = f"""
                    INSERT INTO {t_inc} (
                        run_id, rider_id, sim_min, incident_type,
                        affected_orders, recovery_action, recovery_ms, tenant_id
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                    RETURNING incident_id
                """
                return await c.fetchval(
                    sql,
                    payload.run_id,
                    payload.rider_id,
                    payload.sim_min,
                    payload.incident_type,
                    payload.affected_orders,
                    payload.recovery_action,
                    payload.recovery_ms,
                    active_tenant,
                )

        if incident_id is not None:
            sql = f"""
                INSERT INTO {t_inc} (
                    incident_id, run_id, rider_id, sim_min, incident_type,
                    affected_orders, recovery_action, recovery_ms
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (incident_id) DO UPDATE SET
                    recovery_action = COALESCE(EXCLUDED.recovery_action, {t_inc}.recovery_action),
                    recovery_ms     = COALESCE(EXCLUDED.recovery_ms, {t_inc}.recovery_ms)
                RETURNING incident_id
            """
            return await c.fetchval(
                sql,
                incident_id,
                payload.run_id,
                payload.rider_id,
                payload.sim_min,
                payload.incident_type,
                payload.affected_orders,
                payload.recovery_action,
                payload.recovery_ms,
            )
        sql = f"""
            INSERT INTO {t_inc} (
                run_id, rider_id, sim_min, incident_type,
                affected_orders, recovery_action, recovery_ms
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING incident_id
        """
        return await c.fetchval(
            sql,
            payload.run_id,
            payload.rider_id,
            payload.sim_min,
            payload.incident_type,
            payload.affected_orders,
            payload.recovery_action,
            payload.recovery_ms,
        )

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def list_incidents(
    run_id: UUID,
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[dict]:
    t_inc = qualify_table("rider_incidents", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"SELECT * FROM {t_inc} WHERE run_id = $1 AND tenant_id = $2 ORDER BY sim_min ASC"
        async def _run(c: asyncpg.Connection) -> list[dict]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                rows = await c.fetch(sql, run_id, active_tenant)
                return [dict(r) for r in rows]
    else:
        sql = f"SELECT * FROM {t_inc} WHERE run_id = $1 ORDER BY sim_min ASC"
        async def _run(c: asyncpg.Connection) -> list[dict]:
            rows = await c.fetch(sql, run_id)
            return [dict(r) for r in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
