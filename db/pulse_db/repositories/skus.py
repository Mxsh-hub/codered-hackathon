"""SKUs and substitution graph repository."""

from __future__ import annotations

from typing import Optional

import asyncpg

from db.pulse_db.models import SkuRow, SkuSubstituteRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table


async def list_skus(
    *,
    category: Optional[str] = None,
    abc_class: Optional[str] = None,
    limit: int = 1500,
    offset: int = 0,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[SkuRow]:
    t_skus = qualify_table("skus", schema or get_active_schema())
    sql = f"""
        SELECT sku_id, name, category, abc_class, price_inr, weight_kg, zone,
               sku_code, weight_label, is_high_velocity
        FROM {t_skus}
        WHERE ($1::text IS NULL OR category = $1)
          AND ($2::text IS NULL OR abc_class = $2)
        ORDER BY sku_id ASC
        LIMIT $3 OFFSET $4
    """
    if conn is not None:
        rows = await conn.fetch(sql, category, abc_class, limit, offset)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, category, abc_class, limit, offset)
    return [SkuRow(**dict(r)) for r in rows]


async def get_substitutes(
    sku_id: int,
    *,
    limit: int = 5,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[SkuSubstituteRow]:
    target_schema = schema or get_active_schema()
    t_subs = qualify_table("sku_substitutes", target_schema)
    t_skus = qualify_table("skus", target_schema)
    sql = f"""
        SELECT s.sku_id, s.sub_sku_id, s.similarity,
               k.name AS sub_name, k.price_inr AS sub_price_inr
        FROM {t_subs} s
        JOIN {t_skus} k ON k.sku_id = s.sub_sku_id
        WHERE s.sku_id = $1
        ORDER BY s.similarity DESC
        LIMIT $2
    """
    if conn is not None:
        rows = await conn.fetch(sql, sku_id, limit)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, sku_id, limit)
    return [SkuSubstituteRow(**dict(r)) for r in rows]
