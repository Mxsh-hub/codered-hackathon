"""Riders reference repository."""

from __future__ import annotations

from typing import Optional

import asyncpg

from db.pulse_db.models import RiderRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table


async def list_riders(
    *,
    home_store: Optional[int] = None,
    active_only: bool = True,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[RiderRow]:
    t_riders = qualify_table("riders", schema or get_active_schema())
    sql = f"""
        SELECT rider_id, name, shift_id, shift_start_min, shift_end_min,
               home_store, vehicle, active
        FROM {t_riders}
        WHERE ($1::smallint IS NULL OR home_store = $1)
          AND ($2::bool = FALSE OR active = TRUE)
        ORDER BY rider_id ASC
    """
    if conn is not None:
        rows = await conn.fetch(sql, home_store, active_only)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, home_store, active_only)
    return [RiderRow(**dict(r)) for r in rows]
