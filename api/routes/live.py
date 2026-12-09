"""Live rider GPS/incident telemetry and WMS store inventory webhook routes."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from api.routes import get_session_manager, run_gateway_call
from api.schemas import (
    RiderTelemetryRequest,
    RiderTelemetryResponse,
    StoreInventoryUpdateRequest,
    StoreInventoryUpdateResponse,
)
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1/live", tags=["live"])


@router.post("/riders/{rider_id}/telemetry", response_model=RiderTelemetryResponse)
async def ingest_rider_telemetry(
    rider_id: int,
    req: RiderTelemetryRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> RiderTelemetryResponse:
    """Ingest live rider GPS/status or breakdown incident in LIVE/HYBRID mode."""
    return await run_gateway_call(manager.ingest_rider_telemetry(rider_id, req))


@router.post("/stores/{store_id}/inventory", response_model=StoreInventoryUpdateResponse)
async def update_store_inventory(
    store_id: int,
    req: StoreInventoryUpdateRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> StoreInventoryUpdateResponse:
    """Apply a live WMS SKU stock delta or overwrite for a dark store."""
    return await run_gateway_call(manager.update_store_inventory(store_id, req))
