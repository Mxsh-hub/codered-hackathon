"""Checkout quote, atomic order placement, and live order tracking routes."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query

from api.auth import TenantContext, get_tenant_context
from api.routes import get_session_manager, run_gateway_call
from api.schemas import (
    CheckoutQuoteRequest,
    CheckoutQuoteResponse,
    OrderTrackResponse,
    PlaceOrderRequest,
    PlaceOrderResponse,
)
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1", tags=["checkout"])


@router.post("/checkout/quote", response_model=CheckoutQuoteResponse)
async def quote_checkout(
    req: CheckoutQuoteRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> CheckoutQuoteResponse:
    """Compute a sub-60ms checkout ETA quote via Port 8001 PulseCoreEngine."""
    return await run_gateway_call(
        manager.quote_checkout(req, tenant_id=tenant_ctx.tenant_id)
    )


@router.post("/orders", response_model=PlaceOrderResponse)
async def place_order(
    req: PlaceOrderRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> PlaceOrderResponse:
    """Atomically decrement SKUs in StateStore and inject an order into the session."""
    return await run_gateway_call(
        manager.place_order(req, tenant_id=tenant_ctx.tenant_id)
    )


@router.get("/orders/{order_id}/track", response_model=OrderTrackResponse)
async def track_order(
    order_id: int,
    session_id: Optional[str] = Query(default=None),
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> OrderTrackResponse:
    """Return live stage timestamps, rider GPS position, and remaining ETA."""
    return await run_gateway_call(
        manager.track_order(
            order_id=order_id,
            session_id=session_id,
            tenant_id=tenant_ctx.tenant_id,
        )
    )
