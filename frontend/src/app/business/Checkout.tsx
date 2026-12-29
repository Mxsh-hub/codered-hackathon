import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Clock3, RefreshCw, ShoppingBag, Store, X } from "lucide-react";
import { CUSTOMER_PRESET_PINS } from "@/services/simulation/scenarios";
import { journeyQuote, placeJourney } from "@/services/api/journeys";
import { ApiError } from "@/services/api/client";
import type { CheckoutQuoteResult, StockoutSwapItem } from "@/types";
import { products } from "./Products";
import { field, panel, primary, type Business } from "./shared";

type Props = {
  store: Business;
  cart: Record<string, number>;
  change: (id: string, delta: number) => void;
  placing: boolean;
  setPlacing: (busy: boolean) => void;
  onPlace: (id: number) => void;
};

export function Checkout({ store, cart, change, placing, setPlacing, onPlace }: Props) {
  const [destination, setDestination] = useState(store.destination);
  const [accepted, setAccepted] = useState<Record<string, StockoutSwapItem>>({});
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [retryPlacement, setRetryPlacement] = useState(false);
  const submitting = useRef(false);
  const pin = CUSTOMER_PRESET_PINS.find((p) => p.id === destination)!;
  const items = useMemo(
    () =>
      products
        .filter((p) => cart[p.id] > 0)
        .map((p) => {
          const swap = accepted[p.id];
          return {
            original: p.id,
            id: swap?.substitute_sku_id ?? p.id,
            qty: cart[p.id],
            name: swap?.substitute_name || swap?.substitute_sku_id || p.name,
            price: swap?.substitute_price_inr ?? p.priceInr,
          };
        }),
    [cart, accepted],
  );
  const total = items.reduce((n, p) => n + p.qty * p.price, 0);
  const basket = useMemo(
    () => ({
      session_id: store.session_id,
      sku_ids: items.flatMap((p) => Array<string>(p.qty).fill(p.id)),
      x_km: pin.pos.x,
      z_km: pin.pos.z,
      destination: pin.label,
      is_gated_society: pin.isGatedSociety,
    }),
    [items, pin, store.session_id],
  );
  const [review, setReview] = useState<{ basket: typeof basket; quote: CheckoutQuoteResult } | null>(null);
  const quote = review?.basket === basket ? review.quote : null;

  useEffect(() => {
    setReview(null);
    setError("");
    setRetryPlacement(false);
    if (!basket.sku_ids.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const next = await journeyQuote(basket, controller.signal);
        if (!controller.signal.aborted) setReview({ basket, quote: next });
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Could not check availability.");
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [basket, revision]);

  async function submit() {
    if (!quote || quote.stockout_swaps.length || submitting.current) return;
    submitting.current = true;
    setPlacing(true);
    setError("");
    try {
      const replacements = Object.fromEntries(
        items.filter((p) => p.id !== p.original).map((p) => [p.original, p.id]),
      );
      const result = await placeJourney(basket, quote, total, replacements);
      onPlace(result.order_id);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        setReview(null);
        setRetryPlacement(false);
        setError(e.message);
      } else {
        setRetryPlacement(true);
        setError("Confirmation interrupted. Retry this order with the same basket to recover it.");
      }
    } finally {
      submitting.current = false;
      setPlacing(false);
    }
  }

  return (
    <div className={panel}>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-xl">
          <ShoppingBag size={20} /> Your basket
        </h2>
        <span className="text-sm text-soft-dark">Demo only</span>
      </div>
      <label className="block text-sm font-semibold">
        Delivery area
        <select
          className={field}
          disabled={placing}
          value={destination}
          onChange={(e) => {
            setDestination(e.target.value);
            setAccepted({});
          }}
        >
          {CUSTOMER_PRESET_PINS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.zone}
            </option>
          ))}
        </select>
      </label>
      <p className="mt-1.5 text-xs text-soft-dark">{pin.label}</p>
      {!items.length ? (
        <p className="my-5 rounded-lg border border-dashed border-rule-dark bg-track-dark p-5 text-center text-sm text-soft-dark">
          Add a product to check store availability and delivery time.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-rule-dark">
          {items.map((p) => (
            <li key={p.original} className="flex items-center gap-2 py-2 text-sm">
              <span className="shrink-0 text-soft-dark">{p.qty} ×</span>
              <span className="flex-1">
                {p.name}
                {p.original !== p.id && (
                  <button
                    className="ml-2 text-xs font-semibold text-pulse-deep underline"
                    disabled={placing}
                    onClick={() =>
                      setAccepted((prev) => {
                        const next = { ...prev };
                        delete next[p.original];
                        return next;
                      })
                    }
                  >
                    Undo swap
                  </button>
                )}
              </span>
              <strong>₹{p.qty * p.price}</strong>
              <button
                aria-label={"Remove " + p.name}
                disabled={placing}
                className="p-1 text-soft-dark"
                onClick={() => change(p.original, -p.qty)}
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-between border-t border-rule-dark py-3 text-lg font-bold">
        <span>Total</span>
        <span>₹{total}</span>
      </div>
      <div aria-live="polite" className="mb-4 space-y-2 text-sm">
        {items.length > 0 && !quote && !error && <p>Checking inventory and routing…</p>}
        {quote && (
          <>
            <div className="space-y-2 rounded-lg bg-ok-wash p-3 text-ok-text">
              <p className="flex items-center gap-2 font-semibold">
                <Store size={16} />
                {quote.store_name}
              </p>
              <p className="flex items-center gap-2">
                <Clock3 size={16} />
                ETA {quote.eta_point_min.toFixed(1)} min · {quote.promised_sla_min} min promise
              </p>
              {quote.was_failover && <p>Rerouted to an alternate store.</p>}
              <details>
                <summary className="cursor-pointer text-xs font-bold">How the estimate works</summary>
                <dl className="mt-2 text-xs">
                  {Object.entries({
                    "Pick queue": quote.decomposed_stages.pick_queue_min,
                    "Pick and pack": quote.decomposed_stages.pick_pack_min,
                    "Rider coordination": quote.decomposed_stages.rider_sync_min,
                    "In transit": quote.decomposed_stages.transit_min,
                    Handover: quote.decomposed_stages.handover_min,
                    "Model adjustment": quote.decomposed_stages.residual_adjust_min,
                  }).map(([label, n]) => (
                    <div className="flex justify-between" key={label}>
                      <dt>{label}</dt>
                      <dd>{n.toFixed(2)} min</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </div>
            {quote.stockout_swaps.map((s) => (
              <div key={s.original_sku_id} className="rounded-lg bg-pulse-wash p-3">
                <p>{s.original_name} is out of stock.</p>
                <button
                  className="mt-1 text-left font-bold underline"
                  onClick={() => setAccepted((prev) => ({ ...prev, [s.original_sku_id]: s }))}
                >
                  Use {s.substitute_name} · ₹{s.substitute_price_inr} each
                </button>
              </div>
            ))}
          </>
        )}
        {error && (
          <div role="alert" className="rounded-lg bg-alarm-wash p-3 text-alarm-text">
            <p>{error}</p>
            {!retryPlacement && (
              <button
                className="mt-2 flex items-center gap-1 font-bold"
                onClick={() => setRevision((n) => n + 1)}
              >
                <RefreshCw size={14} /> Refresh quote
              </button>
            )}
          </div>
        )}
      </div>
      <button
        className={primary}
        onClick={submit}
        disabled={!quote || !!quote.stockout_swaps.length || placing}
      >
        {placing ? "Sending order…" : retryPlacement ? "Retry order" : "Place demo order"}{" "}
        <ArrowRight size={17} />
      </button>
      <p className="mt-3 text-center text-xs text-soft-dark">
        Simulated dispatch · No payment or real delivery
      </p>
    </div>
  );
}
