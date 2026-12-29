"""Riders reference repository."""

from __future__ import annotations

from typing import Optional

import asyncpg

from db.pulse_db.models import RiderRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


async def list_riders(
    *,
    home_store: Optional[int] = None,
    active_only: bool = True,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[RiderRow]:
    t_riders = qualify_table("riders", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"""
            SELECT rider_id, name, shift_id, shift_start_min, shift_end_min,
                   home_store, vehicle, active, tenant_id, city_id
            FROM {t_riders}
            WHERE tenant_id = $3
              AND ($1::smallint IS NULL OR home_store = $1)
              AND ($2::bool = FALSE OR active = TRUE)
            ORDER BY rider_id ASC
        """
        async def _run(c: asyncpg.Connection) -> list[RiderRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                rows = await c.fetch(sql, home_store, active_only, active_tenant)
                return [RiderRow(**dict(r)) for r in rows]
    else:
        sql = f"""
            SELECT rider_id, name, shift_id, shift_start_min, shift_end_min,
                   home_store, vehicle, active
            FROM {t_riders}
            WHERE ($1::smallint IS NULL OR home_store = $1)
              AND ($2::bool = FALSE OR active = TRUE)
            ORDER BY rider_id ASC
        """
        async def _run(c: asyncpg.Connection) -> list[RiderRow]:
            rows = await c.fetch(sql, home_store, active_only)
            return [RiderRow(**dict(r)) for r in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
