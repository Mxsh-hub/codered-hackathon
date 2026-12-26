import type { CheckoutQuoteResult } from "@/types";
import { requestJson } from "./client";

export type Role = "customer" | "picker" | "rider" | "ops";
export type Stage = "queued" | "picking" | "approval" | "ready" | "assigned" | "transit" | "delivered" | "cancelled";
export type Command = "start" | "shortage" | "approve" | "decline" | "pack" | "retry" | "pickup" | "deliver";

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
  sku_id: string;
  quantity: number;
  price: number;
}

interface Summary {
  order_id: number;
  store_name: string;
  stage: Stage;
  on_time: boolean | null;
}

export interface Journey extends Identity, Summary {
  version: number;
  store_id: number;
  destination: string;
  placed_at: string;
  promised_at: string;
  checkout_eta_min: number;
  eta_at: string;
  items: Item[];
  subtotal: number;
  shortage: { missing: Item; offer: Item | null } | null;
  rider_id: number | null;
  solver: string | null;
  delivered_at: string | null;
  elapsed_seconds: number | null;
  events: { at: string; actor: string; message: string }[];
}

export interface JourneyView {
  order: Journey;
  available: Record<string, number>;
  orders: Summary[];
}

const base = "/api/v1/journeys";
export const lastJourneyKey = "rapidflow.lastJourney";
const pendingKey = "rapidflow.pendingPlacement";

export function journeyLink(role: Role, id: Identity) {
  const query = new URLSearchParams({
    journey: "1",
    session_id: id.session_id,
    order_id: String(id.order_id),
  });
  return `/${role === "customer" ? "order" : role}?${query}`;
}

export function rememberJourney({ session_id, order_id }: Identity) {
  try {
    localStorage.setItem(lastJourneyKey, JSON.stringify({ session_id, order_id }));
  } catch {
    // The URL remains sufficient when browser storage is disabled.
  }
}

export function journeyQuote(body: Basket, signal: AbortSignal) {
  return requestJson<CheckoutQuoteResult>(base + "/quote", { method: "POST", body, signal });
}

export async function placeJourney(basket: Basket, quote: CheckoutQuoteResult, subtotal: number) {
  const body = { ...basket, store_id: quote.store_id, eta_min: quote.eta_point_min, subtotal };
  const key = JSON.stringify(body);
  let request_id = crypto.randomUUID();
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) || "null");
    if (pending?.key === key) request_id = pending.request_id;
    sessionStorage.setItem(pendingKey, JSON.stringify({ key, request_id }));
  } catch {
    // Restricted storage prevents retry recovery across refreshes.
  }
  const result = await requestJson<JourneyView>(base + "/orders", {
    method: "POST", body: { ...body, request_id },
  });
  rememberJourney(result.order);
  try { sessionStorage.removeItem(pendingKey); } catch { /* optional storage */ }
  return result.order;
}

function path(id: Identity) {
  return `${base}/${encodeURIComponent(id.session_id)}/orders/${id.order_id}`;
}

export function getJourney(id: Identity, signal: AbortSignal) {
  return requestJson<JourneyView>(path(id), { signal, timeoutMs: 8000 });
}

export function act(order: Journey, role: Role, action: Command, sku_id?: string) {
  return requestJson<JourneyView>(path(order) + "/actions", {
    method: "POST",
    body: { action, role, sku_id, version: order.version, rider_id: role === "rider" ? order.rider_id : undefined },
  });
}
