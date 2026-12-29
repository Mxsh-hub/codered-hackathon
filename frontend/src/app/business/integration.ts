import { CUSTOMER_PRESET_PINS, SKU_CATALOG } from "@/services/simulation/scenarios";
import type { Profile } from "./shared";

export const mcpURL = process.env.NEXT_PUBLIC_RAPIDFLOW_MCP_URL || "http://127.0.0.1:8002/mcp";
export const mcpCommand =
  "python -m mcp_server.enterprise --transport http --host 127.0.0.1 --port 8002 --path /mcp";
export const mcpTool = "quote_checkout_eta";
export const mcpInput = { store_id: 0, distance_km: 1.2, item_count: 2 };
export function mcpConfig(client: string) {
  const entry =
    client === "servers"
      ? { servers: { "rapid-flow": { type: "http", url: mcpURL } } }
      : { mcpServers: { "rapid-flow": { url: mcpURL } } };
  return JSON.stringify(entry, null, 2);
}

export interface Mapping {
  sku: string;
  external: string;
}

export function exampleBasket(destination: Profile["destination"], sku: string) {
  const pin = CUSTOMER_PRESET_PINS.find((p) => p.id === destination)!;
  return {
    sku_ids: [sku],
    destination: pin.label,
    x_km: pin.pos.x,
    z_km: pin.pos.z,
    is_gated_society: pin.isGatedSociety,
  };
}

// This is also the exact, downloadable Node client. No browser credentials are exported.
export function apiExample(base: string, id: string, destination: string, mapping: Mapping) {
  const { sku_ids, ...address } = exampleBasket(destination, mapping.sku);
  const price = SKU_CATALOG.find((p) => p.id === mapping.sku)!.priceInr;
  return `// rapid-flow.mjs · Node.js 18+
// Run "node rapid-flow.mjs" to check a quote.
// Set RAPID_FLOW_API_KEY in the server environment if required.
import { pathToFileURL } from "node:url";
const base = process.env.RAPID_FLOW_URL || ${JSON.stringify(base)};
const apiKey = process.env.RAPID_FLOW_API_KEY;
async function call(method, path, body) {
  const res = await fetch(base + path, {
    method, redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { "X-API-Key": apiKey } : {})
    },
    body: body && JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw Error(JSON.stringify(data.detail || data));
  return data;
}

// Map your product codes and fulfillment addresses to Rapid Flow.
const catalog = new Map([
  [${JSON.stringify(mapping.external)}, { id: ${JSON.stringify(sku_ids[0])}, price: ${price} }]
]);
export const testAddress = ${JSON.stringify(address, null, 2)};

export async function prepare(lines, address) {
  const store = await call("POST", "/businesses/${id}/connect");
  const sku_ids = [];
  let subtotal = 0;
  for (const { product, quantity } of lines) {
    const item = catalog.get(product);
    if (!item || !Number.isInteger(quantity) || quantity < 1 || sku_ids.length + quantity > 100)
      throw Error("Review the SKU mapping and quantities");
    sku_ids.push(...Array(quantity).fill(item.id));
    subtotal += item.price * quantity;
  }
  const basket = { ...address, session_id: store.session_id, sku_ids };
  const quote = await call("POST", "/journeys/quote", basket);
  return { basket, quote, subtotal };
}

// After confirmation, persist the reviewed payload and one UUID per order.
// Use those same values on retries.
export function submit({ basket, quote, subtotal }, request_id) {
  if (quote.stockout_swaps.length) throw Error("Review replacements first");
  return call("POST", "/journeys/orders", {
    ...basket, request_id, store_id: quote.store_id,
    eta_min: quote.eta_point_min,
    promised_sla_min: quote.promised_sla_min,
    subtotal
  });
}

export function track(receipt) {
  return call("GET", "/journeys/" + encodeURIComponent(receipt.session_id)
    + "/orders/" + receipt.order_id);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lines = [{ product: ${JSON.stringify(mapping.external)}, quantity: 1 }];
  const review = await prepare(lines, testAddress);
  console.log(JSON.stringify(review.quote, null, 2));
}
`;
}
