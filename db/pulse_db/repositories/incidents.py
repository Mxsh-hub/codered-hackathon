"""Rider breakdown & incident recovery repository."""

from __future__ import annotations

from typing import Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import RiderIncidentCreate
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table


async def record_incident(
    payload: RiderIncidentCreate,
    *,
    incident_id: UUID | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> UUID:
    t_inc = qualify_table("rider_incidents", schema or get_active_schema())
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
        args = (
            incident_id,
            payload.run_id,
            payload.rider_id,
            payload.sim_min,
            payload.incident_type,
            payload.affected_orders,
            payload.recovery_action,
            payload.recovery_ms,
        )
    else:
        sql = f"""
            INSERT INTO {t_inc} (
                run_id, rider_id, sim_min, incident_type,
                affected_orders, recovery_action, recovery_ms
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING incident_id
        """
        args = (
            payload.run_id,
            payload.rider_id,
            payload.sim_min,
            payload.incident_type,
            payload.affected_orders,
            payload.recovery_action,
            payload.recovery_ms,
        )

    if conn is not None:
        return await conn.fetchval(sql, *args)
    async with get_pool().acquire() as c:
        return await c.fetchval(sql, *args)


async def list_incidents(
    run_id: UUID,
    *,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[dict]:
    t_inc = qualify_table("rider_incidents", schema or get_active_schema())
    sql = f"SELECT * FROM {t_inc} WHERE run_id = $1 ORDER BY sim_min ASC"
    if conn is not None:
        rows = await conn.fetch(sql, run_id)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, run_id)
    return [dict(r) for r in rows]
