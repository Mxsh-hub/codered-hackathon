import type { CheckoutQuoteResult } from "@/types";
import { requestJson } from "./client";

interface Basket {
  session_id?: string;
  sku_ids: string[];
  x_km: number;
  z_km: number;
  destination: string;
  is_gated_society: boolean;
}

export interface Identity {
  session_id: string;
  order_id: number;
}

interface Item {
  name: string;
  quantity: number;
  price: number;
}

type Point = [number, number];

export interface Journey extends Identity {
  status: string;
  clock: string;
  sim_min: number;
  placed: number;
  elapsed: number;
  promise: number;
  checkout_eta: number;
  remaining: number | null;
  picked: number | null;
  packed: number | null;
  assigned: number | null;
  collected: number | null;
  delivered: number | null;
  on_time: boolean | null;
  store: string;
  store_id: number;
  origin: Point;
  target: Point;
  position: Point | null;
  destination: string;
  rider_id: number | null;
  rider_name: string | null;
  speed: number;
  batch: number;
  stops: Point[];
  rain: boolean;
  diverted: boolean;
  replaced: boolean;
  playing: boolean;
  error: string | null;
  queue: number;
  active: number;
  items: Item[];
  subtotal: number;
}

const base = "/api/v1/journeys";
export const lastJourneyKey = "rapidflow.hybridOrder";
const pendingKey = "rapidflow.pendingPlacement";

export function journeyLink(id: Identity) {
  const query = new URLSearchParams({
    journey: "1",
    session_id: id.session_id,
    order_id: String(id.order_id),
  });
  return `/order?${query}`;
}

export function rememberJourney({ session_id, order_id }: Identity) {
  try {
    localStorage.setItem(lastJourneyKey, JSON.stringify({ session_id, order_id }));
  } catch {
    // The URL remains sufficient when browser storage is disabled.
  }
}

export async function journeyQuote(body: Basket, signal: AbortSignal) {
  const quote = await requestJson<CheckoutQuoteResult>(base + "/quote", { method: "POST", body, signal });
  if (!quote.session_id || !quote.promised_sla_min) {
    throw new Error("This gateway is still running manual checkout. Restart the updated gateway to use automatic delivery.");
  }
  return quote;
}

export async function placeJourney(basket: Basket, quote: CheckoutQuoteResult, subtotal: number, replacements: Record<string, string>) {
  const body = { ...basket, session_id: quote.session_id, replacements, promised_sla_min: quote.promised_sla_min, store_id: quote.store_id, eta_min: quote.eta_point_min, subtotal };
  const key = JSON.stringify(body);
  let request_id = crypto.randomUUID();
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) || "null");
    if (pending?.key === key) request_id = pending.request_id;
    sessionStorage.setItem(pendingKey, JSON.stringify({ key, request_id }));
  } catch {
    // Restricted storage prevents retry recovery across refreshes.
  }
  const result = await requestJson<Journey>(base + "/orders", {
    method: "POST", body: { ...body, request_id },
  });
  rememberJourney(result);
  try { sessionStorage.removeItem(pendingKey); } catch { /* optional storage */ }
  return result;
}

function path(id: Identity) {
  return `${base}/${encodeURIComponent(id.session_id)}/orders/${id.order_id}`;
}

export function getJourney(id: Identity, signal: AbortSignal) {
  return requestJson<Journey>(path(id), { signal, timeoutMs: 8000 });
}
