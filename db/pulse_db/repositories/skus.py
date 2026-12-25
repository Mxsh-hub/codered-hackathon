"""SKUs and substitution graph repository."""

from __future__ import annotations

from typing import Optional

import asyncpg

from db.pulse_db.models import SkuRow, SkuSubstituteRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


async def list_skus(
    *,
    category: Optional[str] = None,
    abc_class: Optional[str] = None,
    sku_code: Optional[str] = None,
    tenant_id: str | None = None,
    limit: int = 1500,
    offset: int = 0,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[SkuRow]:
    t_skus = qualify_table("skus", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"""
            SELECT sku_id, name, category, abc_class, price_inr, weight_kg, zone,
                   sku_code, weight_label, is_high_velocity, tenant_id
            FROM {t_skus}
            WHERE tenant_id = $5
              AND ($1::text IS NULL OR category = $1)
              AND ($2::text IS NULL OR abc_class = $2)
              AND ($6::text IS NULL OR sku_code = $6)
            ORDER BY sku_id ASC
            LIMIT $3 OFFSET $4
        """
        async def _run(c: asyncpg.Connection) -> list[SkuRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                rows = await c.fetch(sql, category, abc_class, limit, offset, active_tenant, sku_code)
                return [SkuRow(**dict(r)) for r in rows]
    elif sku_code is not None:
        sql = f"""
            SELECT sku_id, name, category, abc_class, price_inr, weight_kg, zone,
                   sku_code, weight_label, is_high_velocity
            FROM {t_skus}
            WHERE ($1::text IS NULL OR category = $1)
              AND ($2::text IS NULL OR abc_class = $2)
              AND sku_code = $5
            ORDER BY sku_id ASC
            LIMIT $3 OFFSET $4
        """
        async def _run(c: asyncpg.Connection) -> list[SkuRow]:
            rows = await c.fetch(sql, category, abc_class, limit, offset, sku_code)
            return [SkuRow(**dict(r)) for r in rows]
    else:
        sql = f"""
            SELECT sku_id, name, category, abc_class, price_inr, weight_kg, zone,
                   sku_code, weight_label, is_high_velocity
            FROM {t_skus}
            WHERE ($1::text IS NULL OR category = $1)
              AND ($2::text IS NULL OR abc_class = $2)
            ORDER BY sku_id ASC
            LIMIT $3 OFFSET $4
        """
        async def _run(c: asyncpg.Connection) -> list[SkuRow]:
            rows = await c.fetch(sql, category, abc_class, limit, offset)
            return [SkuRow(**dict(r)) for r in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_sku_by_code(
    sku_code: str,
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[SkuRow]:
    """Look up a SKU by its engine string identifier (e.g. 'sku-milk')."""
    rows = await list_skus(
        sku_code=sku_code,
        tenant_id=tenant_id,
        limit=1,
        offset=0,
        conn=conn,
        schema=schema,
    )
    return rows[0] if rows else None


async def get_substitutes(
    sku_id: int,
    *,
    limit: int = 5,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[SkuSubstituteRow]:
    target_schema = schema or get_active_schema()
    t_subs = qualify_table("sku_substitutes", target_schema)
    t_skus = qualify_table("skus", target_schema)
    if tenant_id is not None:
        sql = f"""
            SELECT s.sku_id, s.sub_sku_id, s.similarity,
                   k.name AS sub_name, k.price_inr AS sub_price_inr, s.tenant_id
            FROM {t_subs} s
            JOIN {t_skus} k ON k.sku_id = s.sub_sku_id AND k.tenant_id = s.tenant_id
            WHERE s.sku_id = $1 AND s.tenant_id = $3
            ORDER BY s.similarity DESC
            LIMIT $2
        """
        async def _run(c: asyncpg.Connection) -> list[SkuSubstituteRow]:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                rows = await c.fetch(sql, sku_id, limit, active_tenant)
                return [SkuSubstituteRow(**dict(r)) for r in rows]
    else:
        sql = f"""
            SELECT s.sku_id, s.sub_sku_id, s.similarity,
                   k.name AS sub_name, k.price_inr AS sub_price_inr
            FROM {t_subs} s
            JOIN {t_skus} k ON k.sku_id = s.sub_sku_id
            WHERE s.sku_id = $1
            ORDER BY s.similarity DESC
            LIMIT $2
        """
        async def _run(c: asyncpg.Connection) -> list[SkuSubstituteRow]:
            rows = await c.fetch(sql, sku_id, limit)
            return [SkuSubstituteRow(**dict(r)) for r in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
