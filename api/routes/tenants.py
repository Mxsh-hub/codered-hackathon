"""Multi-tenant city presets, custom city creation, and CSV/JSON store onboarding routes."""

from __future__ import annotations

import json
import logging
import re
import threading
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from api.auth import TenantContext, get_tenant_context
from api.schemas import CityConfigResponse, CityStoreItem, CreateCityRequest
from db.pulse_db.pool import get_pool
from db.pulse_db.repositories import cities as cities_repo
from engine.shared.city_builder import (
    CITY_PRESETS,
    CityConfig,
    list_city_presets,
    parse_custom_stores_csv_or_json,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/tenants", tags=["tenants"])

_MAX_CITY_UPLOAD_BYTES = 2 * 1024 * 1024  # 2 MiB hard upload limit
_CITY_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
_CACHE_LOCK = threading.Lock()
_TENANT_CITY_CACHE: Dict[str, Dict[str, CityConfigResponse]] = {}


def _is_db_pool_active() -> bool:
    """Return True when the global asyncpg connection pool is initialized."""
    try:
        get_pool()
        return True
    except RuntimeError:
        return False


def _normalize_city_id(raw_city_id: str) -> str:
    """Normalize and validate a URL-safe city identifier."""
    cleaned = str(raw_city_id or "").strip().lower()
    if not _CITY_ID_RE.fullmatch(cleaned):
        raise HTTPException(
            status_code=400,
            detail=(
                "Invalid city_id. Use 2-64 lowercase alphanumeric characters, "
                "hyphens, or underscores."
            ),
        )
    return cleaned


def _normalize_peak_windows(raw: Any) -> List[List[float]]:
    """Convert peak-window tuples or lists into JSON-ready float pairs."""
    result: List[List[float]] = []
    if not raw:
        return result
    for pair in raw:
        if isinstance(pair, (list, tuple)) and len(pair) == 2:
            result.append([float(pair[0]), float(pair[1])])
    return result


def _format_created_at(raw: Any) -> Optional[str]:
    """Format a datetime or string created_at field as ISO-8601 text."""
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.isoformat()
    return str(raw)


def _city_config_to_response(
    cfg: CityConfig,
    *,
    tenant_id: str,
    source: Literal["preset", "database", "in_memory"],
    created_at: Optional[str] = None,
) -> CityConfigResponse:
    """Convert an engine CityConfig model into the public CityConfigResponse DTO."""
    stores = [
        CityStoreItem(
            store_id=int(s.store_id),
            code=str(s.code),
            name=str(s.name),
            zone=str(getattr(s, "zone", "") or ""),
            lat=float(s.lat),
            lon=float(s.lon),
            x_km=float(getattr(s, "x_km", 0.0) or 0.0),
            z_km=float(getattr(s, "z_km", 0.0) or 0.0),
            h3_cell=str(getattr(s, "h3_cell", "") or ""),
            pickers_normal=int(getattr(s, "pickers_normal", 6) or 6),
            pickers_peak=int(getattr(s, "pickers_peak", 10) or 10),
        )
        for s in cfg.stores
    ]
    return CityConfigResponse(
        city_id=str(cfg.city_id),
        tenant_id="default" if cfg.is_preset else tenant_id,
        display_name=str(cfg.display_name),
        center_lat=float(cfg.center_lat),
        center_lon=float(cfg.center_lon),
        circuity_factor=float(cfg.circuity_factor),
        timezone=str(cfg.timezone),
        h3_resolution=int(cfg.h3_resolution),
        is_preset=bool(cfg.is_preset),
        peak_windows=_normalize_peak_windows(getattr(cfg, "peak_windows", None)),
        default_start_hour=float(getattr(cfg, "default_start_hour", 7.0) or 7.0),
        stores=stores,
        source=source,
        created_at=created_at,
    )


def _city_row_to_response(
    row: Any,
    *,
    tenant_id: str,
) -> CityConfigResponse:
    """Convert a database CityRow (or mapping) into CityConfigResponse."""
    data = row.model_dump() if hasattr(row, "model_dump") else dict(row)
    raw_stores = data.get("stores_json") or data.get("stores") or []
    if isinstance(raw_stores, str):
        try:
            raw_stores = json.loads(raw_stores)
        except json.JSONDecodeError:
            raw_stores = []
    stores = [CityStoreItem.model_validate(item) for item in raw_stores]
    is_preset = bool(data.get("is_preset", False))
    row_tenant = str(data.get("tenant_id") or ("default" if is_preset else tenant_id))
    city_id = str(data["city_id"])
    preset_ref = CITY_PRESETS.get(city_id)
    peak_windows = (
        _normalize_peak_windows(getattr(preset_ref, "peak_windows", None))
        if preset_ref is not None
        else _normalize_peak_windows(data.get("peak_windows"))
    )
    return CityConfigResponse(
        city_id=city_id,
        tenant_id=row_tenant,
        display_name=str(data.get("display_name") or city_id),
        center_lat=float(data.get("center_lat", 0.0)),
        center_lon=float(data.get("center_lon", 0.0)),
        circuity_factor=float(data.get("circuity_factor", 1.32)),
        timezone=str(data.get("timezone") or "Asia/Kolkata"),
        h3_resolution=int(data.get("h3_resolution", 8)),
        is_preset=is_preset,
        peak_windows=peak_windows,
        default_start_hour=float(
            getattr(preset_ref, "default_start_hour", 7.0)
            if preset_ref is not None
            else data.get("default_start_hour", 7.0)
        ),
        stores=stores,
        source="preset" if is_preset else "database",
        created_at=_format_created_at(data.get("created_at")),
    )


def _city_response_to_db_dict(resp: CityConfigResponse) -> Dict[str, Any]:
    """Serialize a CityConfigResponse into columns accepted by cities_repo.upsert_city."""
    return {
        "city_id": resp.city_id,
        "tenant_id": resp.tenant_id,
        "display_name": resp.display_name,
        "center_lat": resp.center_lat,
        "center_lon": resp.center_lon,
        "circuity_factor": resp.circuity_factor,
        "timezone": resp.timezone,
        "h3_resolution": resp.h3_resolution,
        "is_preset": False,
        "stores_json": [s.model_dump(mode="json") for s in resp.stores],
    }


async def _persist_custom_city(
    cfg: CityConfig,
    *,
    tenant_id: str,
) -> CityConfigResponse:
    """Save a validated custom CityConfig to Postgres (when active) and tenant cache."""
    in_mem_resp = _city_config_to_response(
        cfg,
        tenant_id=tenant_id,
        source="in_memory",
    )
    stored = in_mem_resp

    if _is_db_pool_active():
        try:
            row = await cities_repo.upsert_city(
                _city_response_to_db_dict(in_mem_resp),
                tenant_id=tenant_id,
            )
            stored = _city_row_to_response(row, tenant_id=tenant_id)
        except Exception as exc:
            logger.warning(
                "Database upsert failed for city_id=%s tenant=%s; using in-memory cache: %s",
                cfg.city_id,
                tenant_id,
                exc,
            )

    with _CACHE_LOCK:
        bucket = _TENANT_CITY_CACHE.setdefault(tenant_id, {})
        bucket[stored.city_id] = stored
    return stored.model_copy(deep=True)


@router.get("/cities", response_model=List[CityConfigResponse])
async def list_tenant_cities(
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[CityConfigResponse]:
    """Return built-in city presets merged with this tenant's custom cities."""
    merged: Dict[str, CityConfigResponse] = {}
    for preset in list_city_presets():
        item = _city_config_to_response(
            preset,
            tenant_id="default",
            source="preset",
        )
        merged[item.city_id] = item

    if _is_db_pool_active():
        try:
            rows = await cities_repo.list_cities(tenant_id=tenant_ctx.tenant_id)
            for row in rows:
                item = _city_row_to_response(row, tenant_id=tenant_ctx.tenant_id)
                if item.is_preset and item.tenant_id == "default":
                    merged[item.city_id] = item
                elif item.tenant_id == tenant_ctx.tenant_id:
                    merged[item.city_id] = item
        except Exception as exc:
            logger.warning(
                "Failed loading cities from DB for tenant=%s; using presets + cache: %s",
                tenant_ctx.tenant_id,
                exc,
            )

    with _CACHE_LOCK:
        cached_bucket = dict(_TENANT_CITY_CACHE.get(tenant_ctx.tenant_id, {}))
    for city_id, cached_city in cached_bucket.items():
        if cached_city.tenant_id == tenant_ctx.tenant_id:
            merged[city_id] = cached_city.model_copy(deep=True)

    return sorted(
        merged.values(),
        key=lambda c: (0 if c.is_preset else 1, c.city_id),
    )


@router.post("/cities", response_model=CityConfigResponse)
async def create_tenant_city(
    req: CreateCityRequest,
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> CityConfigResponse:
    """Validate and save a custom city profile scoped to the authenticated tenant."""
    clean_city_id = _normalize_city_id(req.city_id)
    if clean_city_id in CITY_PRESETS:
        raise HTTPException(
            status_code=400,
            detail=f"City ID '{clean_city_id}' is reserved for a built-in preset.",
        )

    store_payload = [s.model_dump(mode="json") for s in req.stores]
    try:
        cfg = parse_custom_stores_csv_or_json(
            json.dumps(store_payload).encode("utf-8"),
            f"{clean_city_id}.json",
            city_id=clean_city_id,
            display_name=req.display_name.strip(),
            circuity_factor=float(req.circuity_factor),
            timezone=req.timezone.strip() or "Asia/Kolkata",
            h3_resolution=int(req.h3_resolution),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    updates: Dict[str, Any] = {
        "is_preset": False,
        "h3_resolution": int(req.h3_resolution),
        "default_start_hour": float(req.default_start_hour),
    }
    if req.center_lat is not None:
        updates["center_lat"] = float(req.center_lat)
    if req.center_lon is not None:
        updates["center_lon"] = float(req.center_lon)
    if req.peak_windows is not None:
        updates["peak_windows"] = tuple(
            (float(pair[0]), float(pair[1]))
            for pair in req.peak_windows
            if len(pair) == 2
        )
    cfg = cfg.model_copy(update=updates)

    return await _persist_custom_city(cfg, tenant_id=tenant_ctx.tenant_id)


@router.post("/cities/upload", response_model=CityConfigResponse)
async def upload_tenant_city_stores(
    file: UploadFile = File(...),
    city_id: str = Form(...),
    display_name: str = Form(...),
    circuity_factor: float = Form(default=1.32),
    timezone: str = Form(default="Asia/Kolkata"),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> CityConfigResponse:
    """Upload a custom dark-store CSV or JSON file to onboard a tenant city."""
    clean_city_id = _normalize_city_id(city_id)
    if clean_city_id in CITY_PRESETS:
        raise HTTPException(
            status_code=400,
            detail=f"City ID '{clean_city_id}' is reserved for a built-in preset.",
        )
    if not (1.0 <= float(circuity_factor) <= 3.0):
        raise HTTPException(
            status_code=400,
            detail="circuity_factor must be between 1.0 and 3.0.",
        )
    clean_display = display_name.strip()
    if len(clean_display) < 2:
        raise HTTPException(
            status_code=400,
            detail="display_name must be at least 2 characters.",
        )

    raw_bytes = await file.read(_MAX_CITY_UPLOAD_BYTES + 1)
    if len(raw_bytes) > _MAX_CITY_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Uploaded store file exceeds maximum allowed size of 2 MB.",
        )
    if not raw_bytes.strip():
        raise HTTPException(status_code=400, detail="Uploaded store file is empty.")

    try:
        cfg = parse_custom_stores_csv_or_json(
            raw_bytes,
            file.filename or "stores.csv",
            city_id=clean_city_id,
            display_name=clean_display,
            circuity_factor=float(circuity_factor),
            timezone=timezone.strip() or "Asia/Kolkata",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cfg = cfg.model_copy(update={"is_preset": False})
    return await _persist_custom_city(cfg, tenant_id=tenant_ctx.tenant_id)
