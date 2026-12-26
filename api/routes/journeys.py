"""Role handoffs for connected checkout, separate from autonomous benchmark ticks."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from api.auth import TenantContext, require_scopes
from api.journeys import Action, Basket, Placement, View, advance, find_order, place, quote, session_record, view
from api.schemas import CheckoutQuoteResponse

router = APIRouter(prefix="/api/v1/journeys", tags=["connected orders"])


@router.post("/quote")
def connected_quote(req: Basket, ctx: TenantContext = Depends(require_scopes("read"))) -> CheckoutQuoteResponse:
    """Return the current store and delivery estimate without reserving units."""
    with session_record(ctx.tenant_id, req.session_id) as session:
        return quote(session, req)[0]


@router.post("/orders")
def connected_order(req: Placement, ctx: TenantContext = Depends(require_scopes("write"))) -> View:
    """Create a controlled session on first placement or reuse its stock and fleet."""
    if ctx.role in ("picker", "rider"):
        raise HTTPException(403, "Only customers and operators can place orders.")
    sid = req.session_id or req.request_id
    with session_record(ctx.tenant_id, sid, write=True, create=req.session_id is None) as session:
        order = place(session, req)
        return view(session, order.order_id)


@router.get("/{session_id}/orders/{order_id}")
def connected_status(session_id: UUID, order_id: int,
                     ctx: TenantContext = Depends(require_scopes("read"))) -> View:
    """Resume a specific order without creating or ticking a simulation."""
    with session_record(ctx.tenant_id, session_id) as session:
        return view(session, order_id)


@router.post("/{session_id}/orders/{order_id}/actions")
def connected_action(session_id: UUID, order_id: int, cmd: Action,
                     ctx: TenantContext = Depends(require_scopes("write"))) -> View:
    """Commit one versioned role action and return its outcome."""
    if ctx.role in ("picker", "rider", "customer") and cmd.role != ctx.role:
        raise HTTPException(403, "This action belongs to another role.")
    with session_record(ctx.tenant_id, session_id, write=True) as session:
        order = find_order(session, order_id)
        advance(session, order, cmd)
        return view(session, order_id)
