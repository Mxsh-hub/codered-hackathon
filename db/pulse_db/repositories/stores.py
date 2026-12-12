"""Dark stores & warm inventory repository."""

from __future__ import annotations

from typing import Optional
from uuid import UUID

import asyncpg

from db.pulse_db.models import DarkStoreRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table


async def list_dark_stores(
    conn: asyncpg.Connection | None = None,
    *,
    schema: str | None = None,
) -> list[DarkStoreRow]:
    t_stores = qualify_table("dark_stores", schema or get_active_schema())
    sql = f"""
        SELECT
            store_id, name,
            ST_Y(location::geometry) AS lat,
            ST_X(location::geometry) AS lon,
            picker_capacity, code, zone,
            pickers_normal, pickers_peak,
            demand_weight, gated_society_share,
            sim_x_km, sim_z_km
        FROM {t_stores}
        ORDER BY store_id ASC
    """
    if conn is not None:
        rows = await conn.fetch(sql)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql)
    return [DarkStoreRow(**dict(r)) for r in rows]


async def get_dark_store(
    store_id: int,
    conn: asyncpg.Connection | None = None,
    *,
    schema: str | None = None,
) -> Optional[DarkStoreRow]:
    t_stores = qualify_table("dark_stores", schema or get_active_schema())
    sql = f"""
        SELECT
            store_id, name,
            ST_Y(location::geometry) AS lat,
            ST_X(location::geometry) AS lon,
            picker_capacity, code, zone,
            pickers_normal, pickers_peak,
            demand_weight, gated_society_share,
            sim_x_km, sim_z_km
        FROM {t_stores}
        WHERE store_id = $1
    """
    if conn is not None:
        row = await conn.fetchrow(sql, store_id)
    else:
        async with get_pool().acquire() as c:
            row = await c.fetchrow(sql, store_id)
    return DarkStoreRow(**dict(row)) if row else None


async def get_store_inventory(
    store_id: int,
    conn: asyncpg.Connection | None = None,
    *,
    schema: str | None = None,
) -> dict[int, int]:
    t_inv = qualify_table("store_inventory_snapshot", schema or get_active_schema())
    sql = f"SELECT sku_id, units FROM {t_inv} WHERE store_id = $1 ORDER BY sku_id"
    if conn is not None:
        rows = await conn.fetch(sql, store_id)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, store_id)
    return {int(r["sku_id"]): int(r["units"]) for r in rows}


async def apply_inventory_delta(
    *,
    store_id: int,
    sku_id: int,
    delta: int,
    reason: str = "WMS_WEBHOOK",
    session_id: UUID | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> int:
    """Apply an inventory delta to snapshot (clamped >= 0) and append audit event."""
    target_schema = schema or get_active_schema()
    t_inv = qualify_table("store_inventory_snapshot", target_schema)
    t_evt = qualify_table("inventory_events", target_schema)

    async def _run(c: asyncpg.Connection) -> int:
        async with c.transaction():
            units = await c.fetchval(
                f"""
                INSERT INTO {t_inv} (store_id, sku_id, units, updated_at)
                VALUES ($1, $2, GREATEST(0, $3), now())
                ON CONFLICT (store_id, sku_id) DO UPDATE
                    SET units = GREATEST(0, {t_inv}.units + $3),
                        updated_at = now()
                RETURNING units
                """,
                store_id,
                sku_id,
                delta,
            )
            await c.execute(
                f"""
                INSERT INTO {t_evt} (session_id, store_id, sku_id, delta, reason)
                VALUES ($1, $2, $3, $4, $5)
                """,
                session_id,
                store_id,
                sku_id,
                delta,
                reason,
            )
            return int(units)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
