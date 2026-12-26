"""Human-driven fulfilment sessions, isolated from automatically advancing twins."""

from __future__ import annotations

from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import math
import os
from pathlib import Path
import sqlite3
import time
from typing import Iterator, Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from api.schemas import CheckoutQuoteResponse, DecomposedStagesSchema
from engine.core.pulse_engine import PulseCoreEngine
from engine.core.sku_graph import SKUGraph
from engine.shared.contracts import OrderEvent, OrderStatus, RiderState, WorldSnapshot
from engine.shared.geo import BENGALURU_DARK_STORES, local_km_to_h3

Role = Literal["customer", "picker", "rider", "ops"]
Stage = Literal["queued", "picking", "approval", "ready", "assigned", "transit", "delivered", "cancelled"]


class Basket(BaseModel):
    """Checkout inputs. Price, quantity and weight come from the server catalog."""

    model_config = ConfigDict(extra="forbid")
    session_id: UUID | None = None
    sku_ids: list[str] = Field(min_length=1, max_length=100)
    x_km: float = Field(ge=-3, le=3)
    z_km: float = Field(ge=-3, le=3)
    destination: str = Field(min_length=1, max_length=160)
    is_gated_society: bool = False


class Placement(Basket):
    """A retryable checkout tied to the displayed quote."""

    request_id: UUID
    store_id: int
    subtotal: float
    eta_min: float = Field(gt=0)


class Action(BaseModel):
    """Optimistic concurrency guard for a single human handoff."""

    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=1)
    role: Role
    action: Literal["start", "shortage", "approve", "decline", "pack", "retry", "pickup", "deliver"]
    sku_id: str | None = None
    rider_id: int | None = None


class Item(BaseModel):
    """A priced, aggregated basket line."""

    sku_id: str
    name: str
    quantity: int
    price: float


class Shortage(BaseModel):
    """A missing line and an optional replacement held for the customer."""

    missing: Item
    offer: Item | None


class Event(BaseModel):
    """Timestamped milestone in the shared order history."""

    at: datetime
    actor: str
    message: str


class Journey(BaseModel):
    """One controlled order and its immutable original promise."""

    session_id: UUID
    order_id: int
    version: int = 1
    stage: Stage = "queued"
    store_id: int
    store_name: str
    destination: str
    placed_at: datetime
    promised_at: datetime
    checkout_eta_min: float
    eta_at: datetime
    items: list[Item]
    subtotal: float
    shortage: Shortage | None = None
    rider_id: int | None = None
    solver: str | None = None
    delivered_at: datetime | None = None
    elapsed_seconds: float | None = None
    on_time: bool | None = None
    events: list[Event] = Field(default_factory=list)

    def log(self, actor: str, message: str) -> None:
        """Append an event with the gateway clock."""
        self.events.append(Event(at=datetime.now(timezone.utc), actor=actor, message=message))


class Session(BaseModel):
    """Session inventory records available units after holds and pickups."""

    stock: dict[int, dict[str, int]]
    orders: dict[int, Journey] = Field(default_factory=dict)
    requests: dict[int, Placement] = Field(default_factory=dict)


class Summary(BaseModel):
    """Small session index for the operations dashboard."""

    order_id: int
    stage: Stage
    store_name: str
    on_time: bool | None


class View(BaseModel):
    """One consistent revision for all four role views."""

    order: Journey
    available: dict[str, int]
    orders: list[Summary]


@lru_cache(maxsize=1)
def catalog() -> SKUGraph:
    """Reuse immutable catalog metadata across sessions."""
    return SKUGraph()


@lru_cache(maxsize=1)
def initial_stock() -> dict[int, dict[str, int]]:
    """Seed only the storefront assortment and its curated replacements."""
    graph = catalog()
    replacements = graph.storefront_replacements()
    assortment = set(replacements).union(*replacements.values())
    return {
        store.store_id: {sku: qty for sku, qty in graph.default_store_stock(store.store_id).items()
                         if sku in assortment}
        for store in BENGALURU_DARK_STORES
    }


@contextmanager
def session_record(tenant: str, sid: UUID | None, *, write: bool = False,
                   create: bool = False) -> Iterator[Session]:
    """Serialize stock, order, rider and event changes in one SQLite transaction."""
    path = Path(os.getenv("PULSE_JOURNEY_DB", "db/local/journeys.sqlite3"))
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=10)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS journeys (tenant TEXT, sid TEXT, state TEXT, "
                   "PRIMARY KEY (tenant, sid))")
        if write:
            db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT state FROM journeys WHERE tenant=? AND sid=?",
                         (tenant, str(sid))).fetchone()
        if not row and sid and not create:
            raise HTTPException(404, "Connected session not found. Check your order link.")
        session = Session.model_validate_json(row[0]) if row else Session(stock=initial_stock())
        yield session
        if write:
            db.execute("INSERT OR REPLACE INTO journeys VALUES (?, ?, ?)",
                       (tenant, str(sid), session.model_dump_json()))


def item_for(sku: str, qty: int) -> Item:
    """Resolve server-side SKU identity and unit price."""
    info = catalog().get_sku(sku)
    if not info:
        raise HTTPException(422, "Unknown product.")
    return Item(sku_id=sku, quantity=qty, name=info.name, price=info.price_inr)


def subtotal(items: list[Item]) -> float:
    """Calculate the currently approved basket value."""
    return round(sum(i.quantity * i.price for i in items), 2)


def plan_inputs(session: Session, basket: Basket, items: list[Item], oid: int,
                elapsed: float = 0) -> tuple[OrderEvent, WorldSnapshot]:
    """Construct a real PULSE input with one demo rider stationed at each hub."""
    stores = BENGALURU_DARK_STORES
    nearest = min(stores, key=lambda s: math.hypot(s.x_km - basket.x_km, s.z_km - basket.z_km))
    busy = {o.rider_id for o in session.orders.values() if o.stage in ("assigned", "transit")}
    riders = [
        RiderState(rider_id=s.store_id + 1, home_store_id=s.store_id, x_km=s.x_km,
                   z_km=s.z_km, lat=s.lat, lon=s.lon, h3_cell=s.h3_cell)
        for s in stores if s.store_id + 1 not in busy
    ]
    ids = [i.sku_id for i in items for _ in range(i.quantity)]
    event = OrderEvent(
        order_id=oid, placed_min=0, nearest_store_id=nearest.store_id,
        x_km=basket.x_km, z_km=basket.z_km, is_gated_society=basket.is_gated_society,
        h3_cell=local_km_to_h3(basket.x_km, basket.z_km), accepts_substitution=False,
        item_count=len(ids), sku_ids=ids, basket_value_inr=subtotal(items),
        basket_weight_kg=sum(catalog().get_sku(s).weight_kg for s in ids),
    )
    return event, WorldSnapshot(session_id=str(basket.session_id or "quote"),
                                sim_min=elapsed, riders=riders)


def quote(session: Session, basket: Basket) -> tuple[CheckoutQuoteResponse, list[Item]]:
    """Route only to stores that can fulfil every requested quantity."""
    started = time.perf_counter()
    counts = Counter(basket.sku_ids)
    if not counts.keys() <= catalog().storefront_replacements().keys():
        raise HTTPException(422, "Select a product from the storefront.")
    items = [item_for(sku, qty) for sku, qty in counts.items()]
    event, world = plan_inputs(session, basket, items, 0)
    stock = {
        sid: {sku: qty if qty >= counts[sku] else 0 for sku, qty in units.items()}
        for sid, units in session.stock.items()
    }
    engine = PulseCoreEngine(sku_graph=catalog())
    result = engine.quote_checkout_with_details(event, world, sku_stocks=stock)
    sid = result.routing.store_id
    if sid not in stock or any(stock[sid].get(s, 0) < q for s, q in counts.items()):
        raise HTTPException(409, "No nearby store can reserve the entire basket. Adjust quantities.")
    eta = result.eta
    return CheckoutQuoteResponse(
        session_id=str(basket.session_id) if basket.session_id else None,
        store_id=sid, store_name=next(s.name for s in BENGALURU_DARK_STORES if s.store_id == sid),
        eta_point_min=eta.total_min, eta_low_min=eta.low_min, eta_high_min=eta.high_min,
        decomposed_stages=DecomposedStagesSchema.model_validate(eta.model_dump()),
        regime=result.regime, was_failover=result.routing.was_failover,
        reason=result.routing.reason, quote_latency_ms=(time.perf_counter() - started) * 1000,
    ), items


def place(session: Session, req: Placement) -> Journey:
    """Reserve all lines and enqueue once, even if the placement response was lost."""
    for oid, previous in session.requests.items():
        if previous.request_id != req.request_id:
            continue
        if req != previous:
            raise HTTPException(409, "Checkout changed. Review the updated basket.")
        return session.orders[oid]
    result, items = quote(session, req)
    if (result.store_id != req.store_id or req.subtotal != subtotal(items)
            or abs(result.eta_point_min - req.eta_min) > 0.01):
        raise HTTPException(409, "The quote changed. Refresh your estimate and try again.")
    for line in items:
        session.stock[result.store_id][line.sku_id] -= line.quantity
    now = datetime.now(timezone.utc)
    order = Journey(
        session_id=req.session_id or req.request_id, order_id=len(session.orders) + 1,
        store_id=result.store_id, store_name=result.store_name, destination=req.destination,
        placed_at=now, promised_at=now + timedelta(minutes=10), checkout_eta_min=req.eta_min,
        eta_at=now + timedelta(minutes=req.eta_min), items=items, subtotal=req.subtotal,
    )
    order.log("Customer", f"Placed order for ₹{order.subtotal:g}")
    unit = "unit" if len(req.sku_ids) == 1 else "units"
    order.log("Store", f"Reserved {len(req.sku_ids)} {unit} at {order.store_name} · queued for picking")
    session.orders[order.order_id] = order
    session.requests[order.order_id] = req
    return order


def dispatch(session: Session, order: Journey, *, preview: bool = False) -> None:
    """Replan after consent and commit the assignment only after the packing scan."""
    req = session.requests[order.order_id]
    now = datetime.now(timezone.utc)
    elapsed = (now - order.placed_at).total_seconds() / 60
    event, world = plan_inputs(session, req, order.items, order.order_id, elapsed)
    world.session_id = str(order.session_id)
    event.assigned_store_id = order.store_id
    event.status = OrderStatus.PICKING if preview else OrderStatus.PACKED_WAIT
    event.packed_min = elapsed + (1 if preview else 0)
    world.active_orders = [event]
    plan = PulseCoreEngine(sku_graph=catalog()).solve_tick(world)
    order.solver = plan.solver_backend
    match = next((a for a in plan.assignments if order.order_id in a.order_ids), None)
    if not preview:
        order.stage = "assigned" if match else "ready"
        order.rider_id = match.rider_id if match else None
    if match:
        order.eta_at = now + timedelta(minutes=match.estimated_trip_min)
        verb = "Replanned with" if preview else "Assigned"
        order.log("PULSE", f"{verb} rider {match.rider_id} · {plan.solver_backend}" +
                  (" · provisional until packed" if preview else ""))
    else:
        order.log("PULSE", "No feasible rider yet. Dispatch deferred.")


def report_shortage(session: Session, order: Journey, sku: str | None) -> None:
    """Record a shelf discrepancy and reserve a suitable replacement pending approval."""
    missing = next((i for i in order.items if i.sku_id == sku), None)
    if not missing:
        raise HTTPException(422, "Select a product in this order.")
    stock = session.stock[order.store_id]
    sku = missing.sku_id
    stock[sku] = 0  # Shelf confirmed empty. Do not return the missing hold to availability.
    offer = next((
        item_for(alt, missing.quantity) for alt in catalog().storefront_replacements().get(sku, ())
        if stock.get(alt, 0) >= missing.quantity
    ), None)
    if offer:
        stock[offer.sku_id] -= offer.quantity
    order.shortage = Shortage(missing=missing, offer=offer)
    order.stage = "approval"
    order.log("Picker", f"Missing {missing.quantity} × {missing.name} · " +
              (f"held {offer.name} for approval" if offer else "no equivalent available"))


def resolve_shortage(session: Session, order: Journey, approve: bool) -> None:
    """Apply explicit consent, or release remaining holds on cancellation."""
    shortage = order.shortage
    if shortage is None:
        raise HTTPException(409, "No pending replacement.")
    offer = shortage.offer
    if approve:
        if not offer:
            raise HTTPException(409, "No replacement is available.")
        order.items[order.items.index(shortage.missing)] = offer
        order.stage = "picking"
        order.subtotal = subtotal(order.items)
        order.log("Customer", f"Approved {offer.quantity} × {offer.name} · total ₹{order.subtotal:g}")
        dispatch(session, order, preview=True)
    else:
        stock = session.stock[order.store_id]
        for item in order.items:
            if item != shortage.missing:
                stock[item.sku_id] += item.quantity
        if offer:
            stock[offer.sku_id] += offer.quantity
        order.stage = "cancelled"
        order.log("Customer", "Cancelled order · remaining holds released")
    order.shortage = None


TRANSITIONS = {
    "start": ("picker", "queued"),
    "shortage": ("picker", "picking"),
    "approve": ("customer", "approval"),
    "decline": ("customer", "approval"),
    "pack": ("picker", "picking"),
    "retry": ("ops", "ready"),
    "pickup": ("rider", "assigned"),
    "deliver": ("rider", "transit"),
}


def advance(session: Session, order: Journey, cmd: Action) -> None:
    """Reject stale, out-of-order, wrong-role and wrong-rider handoffs."""
    if cmd.version != order.version or TRANSITIONS[cmd.action] != (cmd.role, order.stage):
        raise HTTPException(409, "Order changed or action unavailable. Review the latest status.")
    if cmd.role == "rider" and cmd.rider_id != order.rider_id:
        raise HTTPException(409, "This task belongs to another rider.")
    if cmd.action == "start":
        order.stage = "picking"
        order.log("Picker", "Started picking")
    elif cmd.action == "shortage":
        report_shortage(session, order, cmd.sku_id)
    elif cmd.action in ("approve", "decline"):
        resolve_shortage(session, order, cmd.action == "approve")
    elif cmd.action in ("pack", "retry"):
        if cmd.action == "pack":
            order.log("Picker", "Packed approved basket · ready for collection")
        dispatch(session, order)
    elif cmd.action == "pickup":
        order.stage = "transit"
        order.log("Rider", f"Rider {order.rider_id} collected the order")
    elif cmd.action == "deliver":
        order.stage = "delivered"
        order.delivered_at = datetime.now(timezone.utc)
        order.elapsed_seconds = (order.delivered_at - order.placed_at).total_seconds()
        order.on_time = order.delivered_at <= order.promised_at
        order.log("Rider", f"Rider {order.rider_id} confirmed delivery")
    order.version += 1


def find_order(session: Session, oid: int) -> Journey:
    """Look up one order inside the authorized session."""
    order = session.orders.get(oid)
    if order is None:
        raise HTTPException(404, "Order not found in this session.")
    return order


def view(session: Session, oid: int) -> View:
    """Read committed counts and the session index alongside the requested order."""
    order = find_order(session, oid)
    lines = list(order.items)
    if order.shortage and order.shortage.offer:
        lines.append(order.shortage.offer)
    return View(
        order=order,
        available={i.sku_id: session.stock[order.store_id][i.sku_id] for i in lines},
        orders=[Summary.model_validate(o, from_attributes=True) for o in session.orders.values()],
    )
