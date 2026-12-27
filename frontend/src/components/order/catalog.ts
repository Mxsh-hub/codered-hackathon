import {
  BENGALURU_DARK_STORES,
  CUSTOMER_PRESET_PINS,
  SKU_CATALOG,
} from "@/services/simulation/scenarios";
import type {
  CustomerPinPreset,
  SKUItem,
  Vec2Km,
} from "@/services/simulation/types";
import type {
  CheckoutQuoteResult,
  FlexSlotNudge,
  PlaceOrderResult,
  StockoutSwapItem,
} from "@/types";

export const DEFAULT_PROMISED_SLA_MIN = 10;
export const MAX_ITEM_QTY = 5;

export type QuoteProvenanceSource = "live" | "offline";

export interface CatalogSubstituteMeta {
  skuId: string;
  name: string;
  category: string;
  weightLabel: string;
  priceInr: number;
  weightKg: number;
  replacesSkuId: string;
}

export interface AcceptedSwapRecord {
  originalSkuId: string;
  originalName: string;
  substituteSkuId: string;
  substituteName: string;
  similarity: number | null;
}

const FLAGSHIP_WEIGHTS_KG: Record<string, number> = {
  "sku-milk": 1.0,
  "sku-eggs": 0.72,
  "sku-bread": 0.4,
  "sku-curd": 0.4,
  "sku-onions": 1.0,
  "sku-tomatoes": 0.5,
  "sku-coffee": 0.55,
  "sku-paneer": 0.2,
  "sku-chips": 0.35,
  "sku-rice": 1.0,
};

const KNOWN_SKU_MAP = new Map<string, SKUItem>(
  SKU_CATALOG.map((sku) => [sku.id, sku]),
);

const SURGE_OR_OVERLOAD_REGIMES = new Set<string>([
  "RAIN_SURGE",
  "RAIN_AND_STOCKOUT",
  "CRISIS_OVERLOAD",
  "PEAK_SURGE",
  "FLEET_SHORTAGE",
]);

export function formatInr(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(2);
}

export function getSkuDisplayMeta(
  skuId: string,
  subMetaMap: Record<string, CatalogSubstituteMeta>,
): {
  skuId: string;
  name: string;
  category: string;
  weightLabel: string;
  priceInr: number;
  weightKg: number;
  isSubstitute: boolean;
  replacesSkuId?: string;
} {
  const flagship = KNOWN_SKU_MAP.get(skuId);
  if (flagship) {
    return {
      skuId: flagship.id,
      name: flagship.name,
      category: flagship.category,
      weightLabel: flagship.weightLabel,
      priceInr: flagship.priceInr,
      weightKg: FLAGSHIP_WEIGHTS_KG[flagship.id] ?? 0.5,
      isSubstitute: false,
    };
  }
  const sub = subMetaMap[skuId];
  if (sub) {
    return {
      skuId: sub.skuId,
      name: sub.name,
      category: sub.category,
      weightLabel: sub.weightLabel,
      priceInr: sub.priceInr,
      weightKg: sub.weightKg,
      isSubstitute: true,
      replacesSkuId: sub.replacesSkuId,
    };
  }
  return {
    skuId,
    name: skuId,
    category: "Substitute",
    weightLabel: "1 unit",
    priceInr: 75,
    weightKg: 0.5,
    isSubstitute: true,
  };
}

export function buildSubstituteMetaFromSwap(
  swap: StockoutSwapItem,
): CatalogSubstituteMeta {
  const original = KNOWN_SKU_MAP.get(swap.original_sku_id);
  return {
    skuId: swap.substitute_sku_id,
    name:
      swap.substitute_name?.trim() ||
      original?.substituteName ||
      swap.substitute_sku_id,
    category: original?.category ?? "Substitute",
    weightLabel: original?.weightLabel ?? "1 unit",
    priceInr: swap.substitute_price_inr ?? original?.substitutePriceInr ?? original?.priceInr ?? 75,
    weightKg: FLAGSHIP_WEIGHTS_KG[swap.original_sku_id] ?? 0.5,
    replacesSkuId: swap.original_sku_id,
  };
}

/**
 * Strictly gates flexible-slot nudges to genuine rain/overload/surge quotes
 * with a positive offered credit and extended window. Never emits fake
 * discounts during nominal dry NORMAL or STOCKOUT_ALERT conditions.
 */
export function getEligibleFlexNudge(
  quote: CheckoutQuoteResult | null,
  promisedSlaMin: number = DEFAULT_PROMISED_SLA_MIN,
): FlexSlotNudge | null {
  const nudge = quote?.flex_slot_nudge;
  if (
    !nudge ||
    !nudge.available ||
    !Number.isFinite(nudge.credit_inr) ||
    nudge.credit_inr <= 0 ||
    !Number.isFinite(nudge.extra_min) ||
    nudge.extra_min <= 0
  ) {
    return null;
  }
  const regime = String(quote?.regime ?? "").toUpperCase();
  if (!SURGE_OR_OVERLOAD_REGIMES.has(regime)) {
    return null;
  }
  if (regime === "PEAK_SURGE" && quote && quote.eta_point_min < promisedSlaMin - 0.2) {
    return null;
  }
  return nudge;
}

export function findStoreForId(storeId: number) {
  return (
    BENGALURU_DARK_STORES.find((store) => store.id === storeId) ??
    BENGALURU_DARK_STORES[0]
  );
}

export function getNearestStore(pos: Vec2Km) {
  let nearest = BENGALURU_DARK_STORES[0];
  let bestDist = Infinity;
  for (const store of BENGALURU_DARK_STORES) {
    const dist = Math.hypot(pos.x - store.pos.x, pos.z - store.pos.z);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = store;
    }
  }
  return { store: nearest, euclideanKm: bestDist };
}

export function getInitialPin(pinParam: string | null): CustomerPinPreset {
  if (pinParam) {
    const found = CUSTOMER_PRESET_PINS.find((pin) => pin.id === pinParam);
    if (found) return found;
  }
  return CUSTOMER_PRESET_PINS[0];
}

export const ORDER_CATEGORIES = [
  "All",
  ...Array.from(new Set(SKU_CATALOG.map((sku) => sku.category))),
] as const;

export function formatRegimeLabel(regime: string): string {
  switch (regime.toUpperCase()) {
    case "NORMAL":
      return "Normal dry";
    case "PEAK_SURGE":
      return "Peak surge";
    case "RAIN_SURGE":
      return "Monsoon rain";
    case "STOCKOUT_ALERT":
      return "Stock-out alert";
    case "RAIN_AND_STOCKOUT":
      return "Rain + stock-out";
    case "CRISIS_OVERLOAD":
      return "Crisis overload";
    case "FLEET_SHORTAGE":
      return "Fleet shortage";
    default:
      return regime.replaceAll("_", " ").toLowerCase();
  }
}

/**
 * Physically grounded dry-normal offline estimate used ONLY when the live
 * FastAPI backend cannot be reached. Intentionally sets regime="NORMAL",
 * flex_slot_nudge=null, and stockout_swaps=[] (never spoofs discounts or
 * backend telemetry).
 */
export function buildOfflineFallbackQuote(opts: {
  pin: CustomerPinPreset;
  itemCount: number;
}): CheckoutQuoteResult {
  const { store, euclideanKm } = getNearestStore(opts.pin.pos);
  const roadKm = Math.max(0.25, euclideanKm * 1.32);
  const avgDrySpeedKmh = 21.0;

  const pickQueueMin = Number(Math.max(0.35, 0.45 + opts.itemCount * 0.08).toFixed(2));
  const pickPackMin = Number(Math.max(1.2, 1.05 + opts.itemCount * 0.28).toFixed(2));
  const riderSyncMin = 0.85;
  const transitMin = Number(((roadKm / avgDrySpeedKmh) * 60).toFixed(2));
  const handoverMin = opts.pin.isGatedSociety ? 1.3 : 0.65;
  const totalMin = Number(
    (pickQueueMin + pickPackMin + riderSyncMin + transitMin + handoverMin).toFixed(2),
  );
  const halfWidth = Number(Math.max(1.2, 1.15 + roadKm * 0.35).toFixed(2));

  return {
    session_id: null,
    store_id: store.id,
    store_name: store.name,
    eta_point_min: totalMin,
    eta_low_min: Number(Math.max(2.0, totalMin - halfWidth).toFixed(2)),
    eta_high_min: Number((totalMin + halfWidth).toFixed(2)),
    decomposed_stages: {
      pick_queue_min: pickQueueMin,
      pick_pack_min: pickPackMin,
      rider_sync_min: riderSyncMin,
      transit_min: transitMin,
      handover_min: handoverMin,
      residual_adjust_min: 0,
    },
    stockout_swaps: [],
    flex_slot_nudge: null,
    bulky_throttled: false,
    was_failover: false,
    regime: "NORMAL",
    reason: "offline_haversine_1.32x_estimate",
    quote_latency_ms: 0,
  };
}

export function buildOfflineFallbackOrder(opts: {
  quote: CheckoutQuoteResult;
  acceptedSwaps: AcceptedSwapRecord[];
  promisedSlaMin: number;
}): PlaceOrderResult {
  const randomDigits = Math.floor(9000 + Math.random() * 999);
  return {
    order_id: randomDigits,
    session_id: "offline-preview",
    store_id: opts.quote.store_id,
    store_name: opts.quote.store_name,
    status: "QUEUED_PICK",
    placed_min: 0,
    eta_point_min: opts.quote.eta_point_min,
    eta_low_min: opts.quote.eta_low_min,
    eta_high_min: opts.quote.eta_high_min,
    promised_sla_min: opts.promisedSlaMin,
    was_substituted: opts.acceptedSwaps.length > 0,
    stockout_swaps: opts.acceptedSwaps.map((s) => ({
      original_sku_id: s.originalSkuId,
      substitute_sku_id: s.substituteSkuId,
      original_name: s.originalName,
      substitute_name: s.substituteName,
      similarity: s.similarity,
    })),
    was_failover: false,
    was_flex_nudged: false,
    nudge_credit_inr: 0,
    sku_decrements: {},
  };
}
