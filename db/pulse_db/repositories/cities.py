"""Multi-city preset and custom city configuration repository (Phase 4)."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Dict, List, Optional

import asyncpg
from pydantic import BaseModel, ConfigDict, Field

from db.pulse_db.pool import (
    get_active_schema,
    get_pool,
    qualify_table,
    set_tenant_context,
    validate_tenant_id,
)


class CityRow(BaseModel):
    """Pydantic v2 representation of a row in `pulse.cities`."""

    model_config = ConfigDict(from_attributes=True)

    city_id: str
    tenant_id: str = "default"
    display_name: str
    center_lat: float
    center_lon: float
    circuity_factor: float = 1.32
    timezone: str = "Asia/Kolkata"
    h3_resolution: int = 8
    is_preset: bool = False
    stores_json: list[dict[str, Any]] = Field(default_factory=list)
    created_at: Optional[datetime] = None


def _resolve_city_id(city_id: Any) -> str:
    if not isinstance(city_id, str) or not city_id.strip():
        raise ValueError(f"Invalid city_id: {city_id!r}")
    return city_id.strip()


def _serialize_stores_json(value: Any) -> str:
    if value is None:
        return "[]"
    if isinstance(value, str):
        parsed = json.loads(value)
        if not isinstance(parsed, list):
            raise ValueError("stores_json must be a JSON array")
        return value
    if isinstance(value, (list, tuple)):
        normalized = [
            item.model_dump() if hasattr(item, "model_dump") else item for item in value
        ]
        return json.dumps(normalized)
    raise ValueError(f"Invalid stores_json value: {type(value).__name__}")


def _row_to_city(row: asyncpg.Record) -> CityRow:
    data = dict(row)
    raw_stores = data.get("stores_json")
    if isinstance(raw_stores, str):
        data["stores_json"] = json.loads(raw_stores)
    elif raw_stores is None:
        data["stores_json"] = []
    return CityRow(**data)


async def list_cities(
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> List[CityRow]:
    """List tenant-scoped custom cities plus shared `'default'` presets, presets first."""
    resolved_tenant = validate_tenant_id(tenant_id)
    t_cities = qualify_table("cities", schema or get_active_schema())
    sql = (
        f"SELECT * FROM {t_cities} "
        f"WHERE tenant_id = $1 OR (is_preset = TRUE AND tenant_id = 'default') "
        f"ORDER BY is_preset DESC, city_id ASC"
    )

    async def _run(c: asyncpg.Connection) -> List[CityRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            rows = await c.fetch(sql, active_tenant)
            return [_row_to_city(row) for row in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_city(
    city_id: str,
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[CityRow]:
    """Fetch a city visible to `tenant_id`, preferring a tenant row over a `'default'` preset."""
    resolved_tenant = validate_tenant_id(tenant_id)
    cleaned_city_id = _resolve_city_id(city_id)
    t_cities = qualify_table("cities", schema or get_active_schema())
    sql = (
        f"SELECT * FROM {t_cities} "
        f"WHERE city_id = $2 "
        f"  AND (tenant_id = $1 OR (is_preset = TRUE AND tenant_id = 'default')) "
        f"ORDER BY CASE WHEN tenant_id = $1 THEN 0 ELSE 1 END, is_preset DESC "
        f"LIMIT 1"
    )

    async def _run(c: asyncpg.Connection) -> Optional[CityRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(sql, active_tenant, cleaned_city_id)
            return _row_to_city(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def upsert_city(
    city: Dict[str, Any],
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> CityRow:
    """Insert or update a tenant-scoped city configuration in `pulse.cities`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    city_id = _resolve_city_id(city.get("city_id", ""))
    display_name = str(city.get("display_name") or "").strip()
    if not display_name:
        raise ValueError(f"Invalid display_name for city {city_id!r}")

    center_lat = float(city["center_lat"])
    center_lon = float(city["center_lon"])
    if not (-90.0 <= center_lat <= 90.0):
        raise ValueError(f"center_lat out of range: {center_lat!r}")
    if not (-180.0 <= center_lon <= 180.0):
        raise ValueError(f"center_lon out of range: {center_lon!r}")

    circuity_factor = (
        float(city["circuity_factor"])
        if city.get("circuity_factor") is not None
        else 1.32
    )
    tz_name = str(city.get("timezone") or "Asia/Kolkata").strip() or "Asia/Kolkata"
    h3_resolution = (
        int(city["h3_resolution"]) if city.get("h3_resolution") is not None else 8
    )
    is_preset = (
        bool(city.get("is_preset", False)) if resolved_tenant == "default" else False
    )
    raw_stores = city["stores_json"] if "stores_json" in city else city.get("stores", [])
    stores_json = _serialize_stores_json(raw_stores)

    t_cities = qualify_table("cities", schema or get_active_schema())
    sql = f"""
        INSERT INTO {t_cities} (
            tenant_id,
            city_id,
            display_name,
            center_lat,
            center_lon,
            circuity_factor,
            timezone,
            h3_resolution,
            is_preset,
            stores_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
        ON CONFLICT (tenant_id, city_id) DO UPDATE SET
            display_name = EXCLUDED.display_name,
            center_lat = EXCLUDED.center_lat,
            center_lon = EXCLUDED.center_lon,
            circuity_factor = EXCLUDED.circuity_factor,
            timezone = EXCLUDED.timezone,
            h3_resolution = EXCLUDED.h3_resolution,
            is_preset = EXCLUDED.is_preset,
            stores_json = EXCLUDED.stores_json
        WHERE {t_cities}.tenant_id = $1
        RETURNING *
    """

    async def _run(c: asyncpg.Connection) -> CityRow:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(
                sql,
                active_tenant,
                city_id,
                display_name,
                center_lat,
                center_lon,
                circuity_factor,
                tz_name,
                h3_resolution,
                is_preset,
                stores_json,
            )
            if row is None:
                raise ValueError(
                    f"City {city_id!r} could not be upserted for tenant {active_tenant!r}"
                )
            return _row_to_city(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
