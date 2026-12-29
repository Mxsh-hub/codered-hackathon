"""Customer checkout and tracking in the main simulation."""

from fastapi import APIRouter, Depends, HTTPException

from api.auth import TenantContext, require_scopes
from api.journeys import Basket, Placement, Quote, place, quote, track
from api.routes import get_session_manager, run_gateway_call
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1/journeys", tags=["customer simulation"])


@router.post("/quote")
async def customer_quote(req: Basket, ctx: TenantContext = Depends(require_scopes("read")),
                         manager: GatewaySessionManager = Depends(get_session_manager)) -> Quote:
    """Quote only against the selected tenant's HYBRID twin."""
    session = await run_gateway_call(manager.shopping_session(ctx.tenant_id, req.session_id))
    async with session.async_lock:
        return quote(session, req, manager._get_readonly_engine())[0]


@router.post("/orders")
async def customer_order(req: Placement, ctx: TenantContext = Depends(require_scopes("write")),
                         manager: GatewaySessionManager = Depends(get_session_manager)) -> dict:
    """Inject a reviewed basket once and start autonomous dispatch."""
    if ctx.role in ("picker", "rider"):
        raise HTTPException(403, "Only customers and operators can place orders.")
    session = await run_gateway_call(manager.shopping_session(ctx.tenant_id, req.session_id))
    async with session.async_lock:
        oid = place(session, req, manager._get_readonly_engine())
        if session.pending_checkout():
            session.manually_paused = False
            session.playback.playing = True
            manager._ensure_ticker_running(session)
        return track(session, oid)


@router.get("/{session_id}/orders/{order_id}")
async def customer_status(session_id: str, order_id: int,
                          ctx: TenantContext = Depends(require_scopes("read")),
                          manager: GatewaySessionManager = Depends(get_session_manager)) -> dict:
    """Read a coherent simulation tick. Polling never advances the clock."""
    session = await run_gateway_call(manager.shopping_session(ctx.tenant_id, session_id))
    async with session.async_lock:
        return track(session, order_id)
