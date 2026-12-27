"""Checkout and read-only tracking projections for the shared HYBRID world."""

from collections import Counter
import math
import time
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from api.schemas import CheckoutQuoteResponse, DecomposedStagesSchema, StockoutSwapItem
from api.session_manager import ManagedSession
from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.contracts import OrderEvent, OrderStatus
from engine.shared.geo import local_km_to_h3, road_distance_km
from engine.simulator.twin import format_sim_clock


class Basket(BaseModel):
    """A customer basket, with prices and quantities resolved by the gateway."""

    model_config = ConfigDict(extra="forbid")
    session_id: str | None = None
    sku_ids: list[str] = Field(min_length=1, max_length=100)
    x_km: float = Field(ge=-3, le=3)
    z_km: float = Field(ge=-3, le=3)
    destination: str = Field(min_length=1, max_length=160)
    is_gated_society: bool = False


class Placement(Basket):
    """A retryable order bound to the reviewed store, basket and promise."""

    session_id: str = Field(min_length=1)
    request_id: UUID
    store_id: int
    subtotal: float
    eta_min: float = Field(gt=0)
    promised_sla_min: float
    replacements: dict[str, str] = Field(default_factory=dict)


class Quote(CheckoutQuoteResponse):
    """Expose the twin's actual rain or dry delivery window."""

    promised_sla_min: float


def quote(session: ManagedSession, basket: Basket, engine: PulseCoreEngine):
    """Route against a consistent stock snapshot, without holding or consuming units."""
    start = time.perf_counter()
    twin = session.controller.pulse_twin
    if twin.sim_min >= twin.scenario.duration_min:
        raise HTTPException(409, "This simulation has ended. Start a new checkout.")
    graph = twin.sku_graph
    pairs = graph.storefront_replacements()
    counts = Counter(basket.sku_ids)
    if not counts.keys() <= set(pairs).union(*pairs.values()):
        raise HTTPException(422, "Unknown storefront item.")
    items = [graph.get_sku(s) for s in basket.sku_ids]
    nearest = min(twin.stores, key=lambda s: math.hypot(s.x_km-basket.x_km, s.z_km-basket.z_km))
    snap = twin.export_public_snapshot()
    promise = 14 if snap.is_raining else 10
    order = OrderEvent(
        order_id=0, placed_min=twin.sim_min, nearest_store_id=nearest.store_id,
        x_km=basket.x_km, z_km=basket.z_km, is_gated_society=basket.is_gated_society,
        h3_cell=local_km_to_h3(basket.x_km, basket.z_km), accepts_substitution=True,
        item_count=len(items), sku_ids=basket.sku_ids, promised_sla_min=promise,
        basket_value_inr=sum(i.price_inr for i in items), basket_weight_kg=sum(i.weight_kg for i in items),
        handover_min=1.15 if basket.is_gated_society else 0.55,
        base_pick_min=max(1.05, 0.72 + len(items)*0.16), is_customer_injected=True,
    )
    stocks = {sid: {sku: qty if qty >= counts[sku] else 0 for sku, qty in stock.items()}
              for sid, stock in twin.store_stocks.items()}
    details = engine.quote_checkout_with_details(order, snap, sku_stocks=stocks)
    # Never suggest fuzzy, unrelated products or a partial replacement.
    sid = details.routing.store_id
    if any(sub not in pairs.get(sku, ()) or stocks.get(sid, {}).get(sub, 0) < counts[sku] + counts[sub]
           for sku, sub in details.substitutions_applied.items()):
        order.accepts_substitution = False
        details = engine.quote_checkout_with_details(order, snap, sku_stocks=stocks)
        sid = details.routing.store_id
    swaps = details.substitutions_applied
    required = Counter(swaps.get(s, s) for s in basket.sku_ids)
    if sid not in stocks or any(stocks[sid].get(s, 0) < qty for s, qty in required.items()):
        raise HTTPException(409, "No nearby store has enough stock for the entire basket.")
    eta = details.eta
    result = Quote(
        session_id=session.session_id, store_id=sid, store_name=twin._store_by_id[sid].name,
        promised_sla_min=promise, eta_point_min=eta.total_min, eta_low_min=eta.low_min,
        eta_high_min=eta.high_min, decomposed_stages=DecomposedStagesSchema.model_validate(eta),
        regime=details.regime, was_failover=details.routing.was_failover,
        reason=details.routing.reason, quote_latency_ms=(time.perf_counter()-start)*1000,
        stockout_swaps=[StockoutSwapItem(
            original_sku_id=s, substitute_sku_id=sub, original_name=graph.get_sku(s).name,
            substitute_name=graph.get_sku(sub).name, substitute_price_inr=graph.get_sku(sub).price_inr,
        ) for s, sub in swaps.items()],
    )
    return result, details, order


def place(session: ManagedSession, req: Placement, engine: PulseCoreEngine) -> int:
    """Under the tick lock, validate the basket and let the twin alone debit stock."""
    key = str(req.request_id)
    previous = session.checkouts.get(key)
    if previous:
        if previous[0] != req.model_dump_json():
            raise HTTPException(409, "This request already placed a different basket.")
        return previous[1]
    receipt, details, basket = quote(session, req, engine)
    if (receipt.stockout_swaps or receipt.store_id != req.store_id or
            receipt.promised_sla_min != req.promised_sla_min or basket.basket_value_inr != req.subtotal):
        raise HTTPException(409, "Availability or the promise changed. Review the updated quote.")
    twin = session.controller.pulse_twin
    pairs = twin.sku_graph.storefront_replacements()
    if (any(sub not in pairs.get(s, ()) or sub not in req.sku_ids for s, sub in req.replacements.items())
            or any(s not in pairs and s not in req.replacements.values() for s in req.sku_ids)):
        raise HTTPException(422, "Review the proposed replacements before placing your order.")
    order = session.controller.inject_customer_order(
        x_km=req.x_km, z_km=req.z_km, sku_ids=req.sku_ids,
        basket_weight_kg=basket.basket_weight_kg, basket_value_inr=basket.basket_value_inr,
        is_gated_society=req.is_gated_society, accepts_substitution=False,
        customer_label=req.destination, checkout_quote=details,
    )["pulse_order"]
    if req.replacements:
        order.was_substituted = True
        twin._store_by_id[receipt.store_id].orders_substituted += 1
    session.checkouts[key] = (req.model_dump_json(), order.order_id)
    session.checkout_eta[order.order_id] = receipt.eta_point_min
    return order.order_id


def track(session: ManagedSession, oid: int) -> dict:
    """Project the actual rider, trip, timestamps and outcome at this simulation tick."""
    twin = session.controller.pulse_twin
    order = twin._orders_by_id.get(oid)
    if oid not in session.checkout_eta or not order:
        raise HTTPException(404, "Order not found in this simulation.")
    store = twin._store_by_id[order.assigned_store_id]
    now = twin.sim_min
    done = order.status == OrderStatus.DELIVERED
    packed = order.packed_min if order.packed_min is not None and order.packed_min <= now else None
    rider = twin._rider_by_id.get(order.rider_id)
    rain, cap = twin._current_weather_summary()
    elapsed = (order.delivered_min if done else now) - order.placed_min
    remaining = max(0, (order.predicted_eta_min or 0) - elapsed)
    stops = []
    if rider and not done:
        rt = twin._rider_rt[rider.rider_id]
        trip = rt.active_trip
        if trip and oid in trip.stop_order_ids:
            remaining = max(0, twin.customer_arrivals.get(oid, rider.busy_until_min) - now)
            for other_id in trip.stop_order_ids[rt.active_drop_idx:]:
                if other_id == oid:
                    break
                other = twin._orders_by_id[other_id]
                stops.append([other.x_km, other.z_km])
    elif rain and not done:
        distance = road_distance_km(store.x_km, store.z_km, order.x_km, order.z_km, twin.detour_factor)
        remaining = max(remaining, distance * 60 / (cap or twin.safety.max_speed_rain_kmh) + order.handover_min)
    return dict(
        order_id=oid, session_id=session.session_id, status=order.status, clock=format_sim_clock(now, twin.scenario.start_hour),
        placed=order.placed_min, sim_min=now, elapsed=elapsed, promise=order.promised_sla_min,
        checkout_eta=session.checkout_eta[oid], remaining=0 if done else remaining or None,
        picked=order.pick_start_min, packed=packed, assigned=order.assigned_min,
        collected=order.pickup_min, delivered=order.delivered_min,
        on_time=elapsed <= order.promised_sla_min if done else None,
        store=store.name, store_id=store.store_id, origin=[store.x_km, store.z_km],
        destination=order.customer_label, target=[order.x_km, order.z_km],
        rider_id=order.rider_id, rider_name=rider.name if rider else None,
        position=([order.x_km, order.z_km] if done else [rider.x_km, rider.z_km] if rider else None),
        speed=rider.current_speed_kmh if rider and not done else 0,
        stops=stops, batch=order.batch_size, rain=rain, diverted=order.was_failover_store,
        replaced=order.was_substituted, queue=store.queue_count, active=len(twin.active_orders),
        playing=session.playback.playing, error=session.playback_error,
        subtotal=order.basket_value_inr, items=[
            dict(name=twin.sku_graph.get_sku(s).name, quantity=q, price=twin.sku_graph.get_sku(s).price_inr)
            for s, q in Counter(order.sku_ids).items()
        ],
    )
