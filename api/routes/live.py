"""Live rider GPS/incident telemetry and WMS store inventory webhook routes."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from api.auth import TenantContext, get_tenant_context
from api.routes import get_session_manager, run_gateway_call
from api.schemas import (
    RiderTelemetryRequest,
    RiderTelemetryResponse,
    StoreInventoryUpdateRequest,
    StoreInventoryUpdateResponse,
)
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1/live", tags=["live"])


def _assert_session_tenant(
    manager: GatewaySessionManager,
    session_id: Optional[str],
    tenant_id: str,
) -> None:
    """Reject cross-tenant access to an existing session without auto-creating one."""
    if session_id is None:
        return
    registry_lock = getattr(manager, "_registry_lock", None)
    sessions = getattr(manager, "_sessions", None)
    if registry_lock is None or not isinstance(sessions, dict):
        return
    with registry_lock:
        existing = sessions.get(session_id)
    if existing is not None and getattr(existing, "tenant_id", tenant_id) != tenant_id:
        raise HTTPException(
            status_code=404,
            detail=f"Session '{session_id}' not found for tenant '{tenant_id}'.",
        )


@router.post("/riders/{rider_id}/telemetry", response_model=RiderTelemetryResponse)
async def ingest_rider_telemetry(
    rider_id: int,
    req: RiderTelemetryRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> RiderTelemetryResponse:
    """Ingest live rider GPS/status or breakdown incident in LIVE/HYBRID mode."""
    _assert_session_tenant(manager, req.session_id, tenant_ctx.tenant_id)
    return await run_gateway_call(
        manager.ingest_rider_telemetry(rider_id, req, tenant_id=tenant_ctx.tenant_id)
    )


@router.post("/stores/{store_id}/inventory", response_model=StoreInventoryUpdateResponse)
async def update_store_inventory(
    store_id: int,
    req: StoreInventoryUpdateRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> StoreInventoryUpdateResponse:
    """Apply a live WMS SKU stock delta or overwrite for a dark store."""
    _assert_session_tenant(manager, req.session_id, tenant_ctx.tenant_id)
    return await run_gateway_call(
        manager.update_store_inventory(store_id, req, tenant_id=tenant_ctx.tenant_id)
    )
