"use client";

import { JourneyRoute, ResumeJourney } from "@/components/order/ConnectedOrder";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { journeyLink, journeyQuote, placeJourney } from "@/services/api/journeys";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AnimatePresence,
  motion,
  MotionConfig,
  useReducedMotion,
} from "framer-motion";
import {
  ArrowLeft,
  Bike,
  Check,
  ChevronDown,
  CloudRain,
  Coffee,
  Cookie,
  Croissant,
  Home,
  KeyRound,
  Leaf,
  Lock,
  MapPin,
  Milk,
  Minus,
  Package,
  PackageCheck,
  Plus,
  RefreshCw,
  Repeat2,
  ShieldCheck,
  ShoppingBag,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { EtaBreakdownCard } from "@/components/order/EtaBreakdownCard";
import { OrderConfirmationCard } from "@/components/order/OrderConfirmationCard";
import { SkuSwapModal } from "@/components/order/SkuSwapModal";
import {
  buildOfflineFallbackOrder,
  buildOfflineFallbackQuote,
  buildSubstituteMetaFromSwap,
  DEFAULT_PROMISED_SLA_MIN,
  formatInr,
  getEligibleFlexNudge,
  getInitialPin,
  getSkuDisplayMeta,
  MAX_ITEM_QTY,
  ORDER_CATEGORIES,
  type AcceptedSwapRecord,
  type CatalogSubstituteMeta,
  type QuoteProvenanceSource,
} from "@/components/order/catalog";
import { resolveApiBaseUrl } from "@/config/env";
import { cn } from "@/lib";
import { ApiError, localKmToLatlon, pulseApi } from "@/services/api";
import {
  CUSTOMER_PRESET_PINS,
  SKU_CATALOG,
} from "@/services/simulation/scenarios";
import type {
  CheckoutQuoteResult,
  PlaceOrderResult,
  StockoutSwapItem,
} from "@/types";

function renderCategoryIcon(category: string) {
  switch (category) {
    case "Dairy & Breakfast":
      return Milk;
    case "Bakery":
      return Croissant;
    case "Fruits & Veg":
      return Leaf;
    case "Beverages":
      return Coffee;
    case "Snacks":
      return Cookie;
    default:
      return Package;
  }
}

function getCategoryTheme(category: string): {
  headerBg: string;
  badgeClass: string;
  iconClass: string;
} {
  switch (category) {
    case "Dairy & Breakfast":
      return {
        headerBg: "bg-gradient-to-r from-[#d5e5e6]/75 to-[#eaede7]/50",
        badgeClass: "border-rain/30 bg-panel-dark/90 text-teal-text",
        iconClass: "bg-rain-wash text-teal-text border-rain/30",
      };
    case "Bakery":
      return {
        headerBg: "bg-gradient-to-r from-[#f7e8ca]/80 to-[#f4f5f0]/60",
        badgeClass: "border-pulse/35 bg-panel-dark/90 text-amber-text",
        iconClass: "bg-pulse-wash text-amber-text border-pulse/40",
      };
    case "Fruits & Veg":
      return {
        headerBg: "bg-gradient-to-r from-[#dde8dc]/85 to-[#eaede7]/50",
        badgeClass: "border-ok/30 bg-panel-dark/90 text-ok-text",
        iconClass: "bg-ok-wash text-ok-text border-ok/30",
      };
    case "Beverages":
      return {
        headerBg: "bg-gradient-to-r from-[#c9ddd2]/75 to-[#e2e8e4]/60",
        badgeClass: "border-forest/20 bg-panel-dark/90 text-forest",
        iconClass: "bg-base-wash text-surface border-rule-dark",
      };
    case "Snacks":
      return {
        headerBg: "bg-gradient-to-r from-[#f7e8ca]/60 to-[#f2ded9]/45",
        badgeClass: "border-pulse/30 bg-panel-dark/90 text-amber-text",
        iconClass: "bg-pulse-wash/80 text-amber-text border-pulse/35",
      };
    default:
      return {
        headerBg: "bg-gradient-to-r from-[#e2e8e4]/80 to-[#f4f5f0]/60",
        badgeClass: "border-rule-dark bg-panel-dark/90 text-soft-dark",
        iconClass: "bg-base-wash text-soft-dark border-rule-dark",
      };
  }
}

function CustomerOrderContent() {
  const prefersReduced = useReducedMotion();
  const searchParams = useSearchParams();
  const initialSession = searchParams.get("session_id") ?? "";
  const router = useRouter();
  const [connected, setConnected] = useState(searchParams.get("journey") === "1" || !initialSession);
  const initialPin = useMemo(
    () => getInitialPin(searchParams.get("pin")),
    [searchParams],
  );

  const [sessionId, setSessionId] = useState<string>(initialSession);
  const [sessionOpen, setSessionOpen] = useState<boolean>(Boolean(initialSession));
  const [selectedPinId, setSelectedPinId] = useState<string>(initialPin.id);
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [cart, setCart] = useState<Record<string, number>>({
    "sku-milk": 1,
    "sku-bread": 1,
  });
  const [subMetaMap, setSubMetaMap] = useState<Record<string, CatalogSubstituteMeta>>(
    {},
  );
  const [acceptedSwaps, setAcceptedSwaps] = useState<AcceptedSwapRecord[]>([]);
  const [swapModalOpen, setSwapModalOpen] = useState<boolean>(false);

  const [acceptFlexNudge, setAcceptFlexNudge] = useState<boolean>(false);
  const [gatewayOnline, setGatewayOnline] = useState<boolean | null>(null);
  const [gatewayNote, setGatewayNote] = useState<string>("Checking backend...");

  const [quote, setQuote] = useState<CheckoutQuoteResult | null>(null);
  const [quoteSource, setQuoteSource] = useState<QuoteProvenanceSource>("offline");
  const [quoteLoading, setQuoteLoading] = useState<boolean>(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [placingOrder, setPlacingOrder] = useState<boolean>(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<{
    result: PlaceOrderResult;
    source: QuoteProvenanceSource;
    flexExtraMin: number;
    subtotalInr: number;
    customerLabel: string;
    swaps: AcceptedSwapRecord[];
  } | null>(null);

  const [popToasts, setPopToasts] = useState<Array<{ id: number; skuId: string }>>([]);
  const quoteReqGenRef = useRef(0);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const autoDismissedSwapsRef = useRef<Set<string>>(new Set());
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef<number[]>([]);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
      timers.length = 0;
    };
  }, []);

  const selectedPin = useMemo(
    () =>
      CUSTOMER_PRESET_PINS.find((pin) => pin.id === selectedPinId) ??
      CUSTOMER_PRESET_PINS[0],
    [selectedPinId],
  );

  const cartSummary = useMemo(() => {
    const entries = Object.entries(cart).filter(([, qty]) => qty > 0);
    const items = entries.map(([skuId, qty]) => ({
      ...getSkuDisplayMeta(skuId, subMetaMap),
      qty,
    }));
    const skuIds: string[] = [];
    let itemCount = 0;
    let subtotalInr = 0;
    let weightKg = 0;

    for (const item of items) {
      itemCount += item.qty;
      subtotalInr += item.priceInr * item.qty;
      weightKg += item.weightKg * item.qty;
      for (let i = 0; i < item.qty; i++) {
        skuIds.push(item.skuId);
      }
    }

    return {
      items,
      skuIds,
      itemCount,
      subtotalInr: Number(subtotalInr.toFixed(2)),
      weightKg: Number(Math.max(0.2, weightKg).toFixed(3)),
    };
  }, [cart, subMetaMap]);

  const journeyBasket = useMemo(() => ({
    session_id: sessionId.trim() || undefined,
    sku_ids: cartSummary.skuIds,
    x_km: selectedPin.pos.x,
    z_km: selectedPin.pos.z,
    destination: selectedPin.label,
    is_gated_society: selectedPin.isGatedSociety,
  }), [cartSummary, selectedPin, sessionId]);
  const [quotedBasket, setQuotedBasket] = useState<typeof journeyBasket | null>(null);

  const activeSubstituteLines = useMemo(
    () => cartSummary.items.filter((item) => item.isSubstitute),
    [cartSummary.items],
  );

  const filteredCatalog = useMemo(() => {
    if (selectedCategory === "All") return SKU_CATALOG;
    return SKU_CATALOG.filter((sku) => sku.category === selectedCategory);
  }, [selectedCategory]);

  const pendingSwaps = useMemo(() => {
    if (!quote || quote.stockout_swaps.length === 0) return [];
    return quote.stockout_swaps.filter(
      (swap) => (cart[swap.original_sku_id] ?? 0) > 0,
    );
  }, [quote, cart]);

  const eligibleFlexNudge = useMemo(
    () => getEligibleFlexNudge(quote, DEFAULT_PROMISED_SLA_MIN),
    [quote],
  );

  const appliedFlexCredit =
    acceptFlexNudge && eligibleFlexNudge ? eligibleFlexNudge.credit_inr : 0;
  const estimatedPayableInr = Math.max(0, cartSummary.subtotalInr - appliedFlexCredit);

  const checkHealth = useCallback(async () => {
    try {
      const health = await pulseApi.getGatewayHealth();
      setGatewayOnline(true);
      setGatewayNote(
        `Connected · ${health.active_sessions} active session${health.active_sessions === 1 ? "" : "s"}`,
      );
    } catch {
      setGatewayOnline(false);
      setGatewayNote("Gateway unavailable");
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  const runQuote = useCallback(
    async (opts?: { forceOfflineNotice?: boolean }) => {
      if (cartSummary.itemCount === 0) {
        setQuote(null);
        setQuoteError(null);
        setQuoteLoading(false);
        return;
      }

      quoteAbortRef.current?.abort();
      const controller = new AbortController();
      quoteAbortRef.current = controller;
      const gen = ++quoteReqGenRef.current;

      setQuoteLoading(true);
      setQuoteError(null);

      const { lat, lon } = localKmToLatlon(selectedPin.pos.x, selectedPin.pos.z);

      try {
        const res = connected
          ? await journeyQuote(journeyBasket, controller.signal)
          : await pulseApi.quoteCheckout(
          {
            session_id: sessionId.trim() || undefined,
            lat,
            lon,
            x_km: selectedPin.pos.x,
            z_km: selectedPin.pos.z,
            sku_ids: cartSummary.skuIds,
            item_count: cartSummary.itemCount,
            basket_value_inr: cartSummary.subtotalInr,
            basket_weight_kg: cartSummary.weightKg,
            is_gated_society: selectedPin.isGatedSociety,
            accepts_substitution: true,
            promised_sla_min: DEFAULT_PROMISED_SLA_MIN,
          },
          controller.signal,
        );

        if (gen !== quoteReqGenRef.current) return;

        setQuote(res);
        setQuotedBasket(connected ? journeyBasket : null);
        setQuoteSource("live");
        setGatewayOnline(true);
        setGatewayNote(
          connected ? "Connected demo · inventory checked" : res.session_id
            ? `Connected · session ${res.session_id.slice(0, 8)}`
            : "Connected · stateless checkout quote",
        );

        // Reset flex opt-in if the new quote does not genuinely offer one
        if (!getEligibleFlexNudge(res, DEFAULT_PROMISED_SLA_MIN)) {
          setAcceptFlexNudge(false);
        }

        // Open O(1) SKU swap modal when quote surfaces unresolved stock-out swaps
        const hasNewSwap = res.stockout_swaps.some((swap) => {
          const pairKey = `${swap.original_sku_id}:${swap.substitute_sku_id}`;
          return (
            (cart[swap.original_sku_id] ?? 0) > 0 &&
            !autoDismissedSwapsRef.current.has(pairKey)
          );
        });
        if (hasNewSwap) {
          setSwapModalOpen(true);
        }
      } catch (err) {
        if (controller.signal.aborted || gen !== quoteReqGenRef.current) return;

        if (connected) {
          setQuotedBasket(null);
          setQuote(null);
          setQuoteError(err instanceof ApiError && err.status === 404 && !sessionId
            ? "This gateway does not have connected orders. Restart the gateway with the updated code."
            : err instanceof Error ? err.message : "Unable to check stock.");
          setGatewayNote("Connected checkout unavailable");
          return;
        }
        if (err instanceof ApiError && !err.isNetworkError) {
          setQuoteError(err.message);
          setQuoteLoading(false);
          return;
        }

        const offlineQuote = buildOfflineFallbackQuote({
          pin: selectedPin,
          itemCount: cartSummary.itemCount,
        });
        setQuote(offlineQuote);
        setQuoteSource("offline");
        setAcceptFlexNudge(false);
        setGatewayOnline(false);
        if (opts?.forceOfflineNotice !== false) {
          setGatewayNote("Gateway unavailable");
        }
      } finally {
        if (gen === quoteReqGenRef.current) {
          setQuoteLoading(false);
        }
      }
    },
    [cart, cartSummary, selectedPin, sessionId, connected, journeyBasket],
  );

  // Debounced auto-quote whenever cart, pin, or session changes
  useEffect(() => {
    if (confirmedOrder) return;
    if (cartSummary.itemCount === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      void runQuote();
    }, 200);
    return () => {
      window.clearTimeout(timer);
      quoteAbortRef.current?.abort();
    };
  }, [cartSummary.itemCount, confirmedOrder, runQuote]);

  const adjustQty = (skuId: string, delta: number) => {
    setOrderError(null);
    setCart((prev) => {
      const nextQty = Math.max(0, Math.min(MAX_ITEM_QTY, (prev[skuId] ?? 0) + delta));
      const updated = { ...prev };
      if (nextQty === 0) {
        delete updated[skuId];
      } else {
        updated[skuId] = nextQty;
      }
      return updated;
    });
    if (delta > 0) {
      if (!prefersReduced) {
        const id = ++toastSeqRef.current;
        setPopToasts((prev) => [...prev.slice(-8), { id, skuId }]);
        const timer = window.setTimeout(() => {
          setPopToasts((prev) => prev.filter((t) => t.id !== id));
          toastTimersRef.current = toastTimersRef.current.filter((t) => t !== timer);
        }, 720);
        toastTimersRef.current.push(timer);
      }
      for (const key of Array.from(autoDismissedSwapsRef.current)) {
        if (key.startsWith(`${skuId}:`)) {
          autoDismissedSwapsRef.current.delete(key);
        }
      }
    }
  };

  const applySwapToCart = (swapsToApply: StockoutSwapItem[]) => {
    if (swapsToApply.length === 0) return;

    setSubMetaMap((prev) => {
      const next = { ...prev };
      for (const swap of swapsToApply) {
        next[swap.substitute_sku_id] = buildSubstituteMetaFromSwap(swap);
      }
      return next;
    });

    setCart((prev) => {
      const next = { ...prev };
      for (const swap of swapsToApply) {
        const originalQty = next[swap.original_sku_id] ?? 0;
        if (originalQty <= 0) continue;
        delete next[swap.original_sku_id];
        next[swap.substitute_sku_id] = Math.min(
          MAX_ITEM_QTY,
          (next[swap.substitute_sku_id] ?? 0) + originalQty,
        );
      }
      return next;
    });

    setAcceptedSwaps((prev) => {
      const next = [...prev];
      for (const swap of swapsToApply) {
        const origSku = SKU_CATALOG.find((s) => s.id === swap.original_sku_id);
        const already = next.some(
          (item) =>
            item.originalSkuId === swap.original_sku_id &&
            item.substituteSkuId === swap.substitute_sku_id,
        );
        if (!already) {
          next.push({
            originalSkuId: swap.original_sku_id,
            originalName:
              swap.original_name?.trim() || origSku?.name || swap.original_sku_id,
            substituteSkuId: swap.substitute_sku_id,
            substituteName:
              swap.substitute_name?.trim() ||
              origSku?.substituteName ||
              swap.substitute_sku_id,
            similarity: swap.similarity ?? null,
          });
        }
      }
      return next;
    });

    const remainingPending = pendingSwaps.filter(
      (item) =>
        !swapsToApply.some(
          (applied) => applied.original_sku_id === item.original_sku_id,
        ),
    );
    if (remainingPending.length === 0) {
      setSwapModalOpen(false);
    }
  };

  const removeSwappedOriginal = (originalSkuId: string) => {
    setCart((prev) => {
      const next = { ...prev };
      delete next[originalSkuId];
      return next;
    });
    const remainingPending = pendingSwaps.filter(
      (item) => item.original_sku_id !== originalSkuId,
    );
    if (remainingPending.length === 0) {
      setSwapModalOpen(false);
    }
  };

  const handleCloseSwapModal = () => {
    for (const swap of pendingSwaps) {
      autoDismissedSwapsRef.current.add(
        `${swap.original_sku_id}:${swap.substitute_sku_id}`,
      );
    }
    setSwapModalOpen(false);
  };

  const handlePlaceOrder = async () => {
    if (cartSummary.itemCount === 0 || placingOrder) return;
    setPlacingOrder(true);
    setOrderError(null);

    if (connected) {
      if (!quote || quotedBasket !== journeyBasket) {
        setPlacingOrder(false);
        return;
      }
      try {
        const order = await placeJourney(journeyBasket, quote, cartSummary.subtotalInr);
        router.push(journeyLink("customer", order));
      } catch (err) {
        setOrderError(err instanceof ApiError && !err.isNetworkError
          ? err.message
          : "Placement not confirmed. Retry the same basket to recover your order.");
        setPlacingOrder(false);
        if (err instanceof ApiError && err.status === 409) void runQuote();
      }
      return;
    }
    const { lat, lon } = localKmToLatlon(selectedPin.pos.x, selectedPin.pos.z);
    const shouldFlexNudge = Boolean(acceptFlexNudge && eligibleFlexNudge);
    const capturedFlexExtra =
      shouldFlexNudge && eligibleFlexNudge ? eligibleFlexNudge.extra_min : 0;
    const capturedSubtotal = cartSummary.subtotalInr;
    const capturedSwaps = [...acceptedSwaps];

    try {
      const result = await pulseApi.placeOrder({
        session_id: sessionId.trim() || quote?.session_id || undefined,
        lat,
        lon,
        x_km: selectedPin.pos.x,
        z_km: selectedPin.pos.z,
        sku_ids: cartSummary.skuIds,
        item_count: cartSummary.itemCount,
        basket_value_inr: capturedSubtotal,
        basket_weight_kg: cartSummary.weightKg,
        is_gated_society: selectedPin.isGatedSociety,
        accepts_substitution: true,
        accepts_flex_nudge: shouldFlexNudge,
        promised_sla_min: DEFAULT_PROMISED_SLA_MIN,
        customer_label: selectedPin.label,
      });

      setGatewayOnline(true);
      setSessionId(result.session_id);
      setConfirmedOrder({
        result,
        source: "live",
        flexExtraMin: capturedFlexExtra,
        subtotalInr: capturedSubtotal,
        customerLabel: selectedPin.label,
        swaps: capturedSwaps,
      });
    } catch (err) {
      if (err instanceof ApiError && !err.isNetworkError) {
        setOrderError(err.message);
        setPlacingOrder(false);
        return;
      }

      const fallbackQuote =
        quote ??
        buildOfflineFallbackQuote({
          pin: selectedPin,
          itemCount: cartSummary.itemCount,
        });
      const fallbackOrder = buildOfflineFallbackOrder({
        quote: fallbackQuote,
        acceptedSwaps: capturedSwaps,
        promisedSlaMin: DEFAULT_PROMISED_SLA_MIN,
      });
      setGatewayOnline(false);
      setGatewayNote("Offline — simulated order preview");
      setConfirmedOrder({
        result: fallbackOrder,
        source: "offline",
        flexExtraMin: 0,
        subtotalInr: capturedSubtotal,
        customerLabel: selectedPin.label,
        swaps: capturedSwaps,
      });
    } finally {
      setPlacingOrder(false);
    }
  };

  const handlePlaceAnotherOrder = () => {
    setConfirmedOrder(null);
    setOrderError(null);
    setAcceptFlexNudge(false);
    setAcceptedSwaps([]);
    autoDismissedSwapsRef.current.clear();
    setSubMetaMap({});
    setCart({ "sku-milk": 1, "sku-bread": 1 });
  };

  const navSessionQuery = !connected && sessionId.trim()
    ? `?session_id=${encodeURIComponent(sessionId.trim())}`
    : "";

  const apiBase =
    typeof window !== "undefined" ? resolveApiBaseUrl() : "http://localhost:8000";

  return (
    <MotionConfig reducedMotion="user">
      <main className="min-h-screen bg-graphite px-4 py-5 text-surface sm:px-6 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* Rapid Flow Forest Header */}
          <header className="rounded-[18px] bg-forest p-4 text-sidebar-ink shadow-[0_8px_24px_rgba(25,44,38,0.12)] sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <nav aria-label="Quick navigation" className="flex flex-wrap items-center gap-1.5">
                <Link
                  href="/ops"
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  /ops
                </Link>
                <Link
                  href={`/picker${navSessionQuery}`}
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <PackageCheck className="h-3.5 w-3.5 text-pulse" />
                  /picker
                </Link>
                <Link
                  href={`/rider${navSessionQuery}`}
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <Bike className="h-3.5 w-3.5 text-pulse" />
                  /rider
                </Link>
              </nav>

              <button
                type="button"
                onClick={() => {
                  void checkHealth();
                  if (!confirmedOrder && cartSummary.itemCount > 0) {
                    void runQuote();
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                aria-label="Refresh backend connection and checkout quote"
              >
                {quoteLoading ? (
                  <RefreshCw className="h-3 w-3 animate-spin text-pulse" />
                ) : gatewayOnline === true ? (
                  <Wifi className="h-3 w-3 text-[#9bd49a]" />
                ) : gatewayOnline === false ? (
                  <WifiOff className="h-3 w-3 text-[#f0a591]" />
                ) : (
                  <RefreshCw className="h-3 w-3 animate-spin text-pulse" />
                )}
                <span>
                  {gatewayOnline === true
                    ? "Live"
                    : gatewayOnline === false
                      ? "Offline"
                      : "Checking"}
                </span>
              </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[13px] bg-pulse text-ink shadow-[0_4px_14px_rgba(229,173,72,0.3)]">
                  <ShoppingBag className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h1 className="font-display text-[22px] font-semibold leading-tight text-sidebar-ink sm:text-[26px]">
                    Rapid Flow Order
                  </h1>
                  <p className="text-[12px] text-sidebar-ink/75 sm:text-[13px]">
                    {connected ? "Reserve your basket and follow it from shelf to doorstep" : "Queue-aware checkout with 80% conformal ETA & O(1) SKU swap"}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-2 rounded-[10px] bg-white/10 px-3 py-1.5 text-[11px] text-sidebar-ink/90">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-pulse" />
                  <span className="font-medium whitespace-nowrap">{selectedPin.zone}</span>
                </div>
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-[11px] bg-white/8 px-3.5 py-2 text-[11px] text-sidebar-ink/85">
              <span className="inline-flex items-center gap-2 truncate">
                <span
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    gatewayOnline === true
                      ? "bg-[#9bd49a]"
                      : gatewayOnline === false
                        ? "bg-[#f0a591]"
                        : "bg-pulse",
                  )}
                />
                <span className="truncate">{gatewayNote}</span>
              </span>
              {!connected && quoteSource === "offline" && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-pulse/25 px-2.5 py-0.5 font-medium text-[#f7e8ca]">
                  Offline estimate
                </span>
              )}
            </div>
          </header>
          <ResumeJourney role="customer" />

          {/* Offline Fallback Notice */}
          <AnimatePresence>
            {!connected && gatewayOnline === false && !confirmedOrder && (
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={prefersReduced ? undefined : { opacity: 0, y: -6 }}
                className="flex flex-wrap items-start justify-between gap-3 rounded-[14px] border border-pulse/50 bg-pulse-wash p-3.5 text-[12px] text-amber-text"
              >
                <div className="flex items-start gap-2.5">
                  <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">Simulated offline quote active</p>
                    <p className="mt-0.5">
                      Could not reach <code className="font-mono">{apiBase}</code>. Showing a
                      dry-normal haversine 1.32x estimate with zero simulated discounts.
                    </p>
                  </div>
                </div>
                <ProvenanceBadge provenance="synthetic_twin" compact />
              </motion.div>
            )}
          </AnimatePresence>

          {confirmedOrder ? (
            <div className="mx-auto max-w-2xl">
              <OrderConfirmationCard
                order={confirmedOrder.result}
                orderSource={confirmedOrder.source}
                acceptedSwaps={confirmedOrder.swaps}
                flexExtraMin={confirmedOrder.flexExtraMin}
                customerLabel={confirmedOrder.customerLabel}
                basketSubtotalInr={confirmedOrder.subtotalInr}
                onPlaceAnother={handlePlaceAnotherOrder}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 min-[880px]:grid-cols-[minmax(0,1fr)_330px] min-[880px]:items-start lg:grid-cols-[minmax(0,1fr)_390px] lg:gap-6">
              {/* Left Column: Delivery Pin + Catalog */}
              <div className="min-w-0 space-y-5">
                {/* Delivery Pin & Collapsible Session Card */}
                <section className="space-y-3.5 rounded-[16px] border border-rule-dark bg-panel-dark p-4 shadow-[0_2px_8px_rgba(25,44,38,0.04)] sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-[16px] font-semibold text-surface">
                      1. Delivery zone &amp; pin
                    </h2>
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-medium text-surface">
                      {selectedPin.isGatedSociety ? (
                        <>
                          <Lock className="h-3 w-3 text-forest" />
                          Gated society
                        </>
                      ) : (
                        <>
                          <Home className="h-3 w-3 text-forest" />
                          Open street
                        </>
                      )}
                    </span>
                  </div>

                  {/* Wrapping Tactile Pill Grid (zero horizontal clipping) */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {CUSTOMER_PRESET_PINS.map((pin) => {
                      const active = pin.id === selectedPinId;
                      const landmark = pin.label.split("·")[1]?.trim() || pin.label;
                      return (
                        <motion.button
                          key={pin.id}
                          type="button"
                          whileTap={prefersReduced ? undefined : { scale: 0.98 }}
                          onClick={() => {
                            setSelectedPinId(pin.id);
                            autoDismissedSwapsRef.current.clear();
                          }}
                          aria-pressed={active}
                          className={cn(
                            "group flex flex-col items-start rounded-[12px] border px-3.5 py-2.5 text-left transition-colors",
                            active
                              ? "border-forest bg-forest text-sidebar-ink shadow-[0_4px_14px_rgba(32,45,41,0.16)]"
                              : "border-rule-dark bg-track-dark text-surface hover:border-forest/65 hover:bg-mint/30",
                          )}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-semibold">
                              <MapPin
                                className={cn(
                                  "h-3.5 w-3.5 shrink-0",
                                  active ? "text-pulse" : "text-teal-text",
                                )}
                              />
                              <span className="truncate">{pin.zone}</span>
                            </span>
                            {pin.isGatedSociety && (
                              <Lock
                                className={cn(
                                  "h-3 w-3 shrink-0",
                                  active ? "text-sidebar-ink/60" : "text-muted-dark",
                                )}
                                aria-label="Gated society"
                              />
                            )}
                          </div>
                          <span
                            className={cn(
                              "mt-0.5 w-full truncate text-[11px]",
                              active ? "text-sidebar-ink/75" : "text-soft-dark",
                            )}
                          >
                            {landmark}
                          </span>
                        </motion.button>
                      );
                    })}
                  </div>

                  <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-mint px-4 py-3">
                    <input type="checkbox" checked={connected} disabled={placingOrder}
                      className="mt-1 size-4 shrink-0 accent-forest"
                      onChange={event => {
                        setConnected(event.target.checked);
                        setSessionId("");
                        setSessionOpen(false);
                        setQuote(null);
                        setQuoteError(null);
                        setQuotedBasket(null);
                        setOrderError(null);
                        setAcceptFlexNudge(false);
                        setCart(current => {
                          const restored = { ...current };
                          for (const swap of acceptedSwaps) {
                            const qty = restored[swap.substituteSkuId] ?? 0;
                            delete restored[swap.substituteSkuId];
                            if (qty) restored[swap.originalSkuId] = Math.min(MAX_ITEM_QTY, (restored[swap.originalSkuId] ?? 0) + qty);
                          }
                          return restored;
                        });
                        setAcceptedSwaps([]);
                        setSubMetaMap({});
                      }}
                    />
                    <span>
                      <span className="block text-sm font-semibold">Connected order demo</span>
                      <span className="block text-xs">Reserve stock, approve replacements and complete delivery across four roles. Turn off for automatic simulation.</span>
                    </span>
                  </label>
                  {connected && sessionId && <p className="text-xs">Reusing connected inventory · {sessionId.slice(0, 8)}</p>}
                  {/* Clean Collapsible Session ID Field */}
                  {!connected && (
                  <div className="border-t border-rule-dark/80 pt-3">
                    <button
                      type="button"
                      onClick={() => setSessionOpen((prev) => !prev)}
                      aria-expanded={sessionOpen}
                      className="flex w-full items-center justify-between gap-2 rounded-[9px] px-1 py-1 text-left text-[12px] font-medium text-soft-dark transition-colors hover:text-surface"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound className="h-3.5 w-3.5 text-teal-text" />
                        <span>Session binding</span>
                        <span className="rounded-full bg-track-dark px-2 py-0.5 font-mono text-[10px] text-surface">
                          {sessionId.trim() ? sessionId.trim().slice(0, 10) : "Auto"}
                        </span>
                      </span>
                      <ChevronDown
                        className={cn(
                          "h-4 w-4 transition-transform duration-200",
                          sessionOpen && "rotate-180",
                        )}
                      />
                    </button>

                    <AnimatePresence initial={false}>
                      {sessionOpen && (
                        <motion.div
                          initial={prefersReduced ? false : { opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={prefersReduced ? undefined : { opacity: 0, height: 0 }}
                          transition={
                            prefersReduced
                              ? { duration: 0 }
                              : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                          }
                          className="overflow-hidden"
                        >
                          <div className="pt-2">
                            <label htmlFor="order-session-id" className="sr-only">
                              Session ID (optional)
                            </label>
                            <input
                              id="order-session-id"
                              type="text"
                              value={sessionId}
                              onChange={(e) => setSessionId(e.target.value)}
                              placeholder="Optional — auto-uses active /ops session or stateless quote"
                              className="h-9 w-full rounded-[9px] border border-rule-dark bg-track-dark px-3 font-mono text-[11px] text-surface placeholder:font-sans placeholder:text-soft-dark focus:border-forest focus:outline-none"
                            />
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                  )}
                </section>

                {/* Active Substitute Banner inside Catalog */}
                <AnimatePresence>
                  {activeSubstituteLines.length > 0 && (
                    <motion.section
                      initial={prefersReduced ? false : { opacity: 0, y: -8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={prefersReduced ? undefined : { opacity: 0, y: -6 }}
                      className="space-y-2.5 rounded-[15px] border border-ok/40 bg-ok-wash/65 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ok-text">
                          <Repeat2 className="h-4 w-4" />
                          Swapped items in cart
                        </p>
                        <span className="rounded-full bg-panel-dark/80 px-2.5 py-0.5 text-[11px] font-medium text-ok-text whitespace-nowrap">
                          O(1) substitute active
                        </span>
                      </div>
                      <ul className="space-y-2">
                        {activeSubstituteLines.map((sub) => {
                          const subToasts = popToasts.filter((t) => t.skuId === sub.skuId);
                          return (
                          <li
                            key={sub.skuId}
                            className="relative flex items-center justify-between gap-3 rounded-[10px] border border-ok/30 bg-panel-dark px-3.5 py-2.5"
                          >
                            <AnimatePresence>
                              {subToasts.map((toast) => (
                                <motion.span
                                  key={toast.id}
                                  aria-hidden="true"
                                  initial={{ opacity: 0, y: 6, scale: 0.65 }}
                                  animate={{ opacity: 1, y: -22, scale: 1.08 }}
                                  exit={{ opacity: 0, y: -36, scale: 0.85 }}
                                  transition={{
                                    type: "spring",
                                    stiffness: 420,
                                    damping: 20,
                                  }}
                                  className="pointer-events-none absolute -top-1 right-4 z-30 rounded-full border border-pulse/70 bg-forest px-2 py-0.5 font-mono text-[11px] font-bold text-pulse shadow-[0_6px_14px_rgba(32,45,41,0.28)]"
                                >
                                  +1
                                </motion.span>
                              ))}
                            </AnimatePresence>
                            <div className="min-w-0">
                              <p className="truncate text-[13px] font-semibold text-surface">
                                {sub.name}
                              </p>
                              <p className="font-mono text-[10px] text-soft-dark">
                                {sub.skuId} · ₹{formatInr(sub.priceInr)}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <motion.button
                                type="button"
                                whileTap={prefersReduced ? undefined : { scale: 0.88 }}
                                onClick={() => adjustQty(sub.skuId, -1)}
                                aria-label={`Remove one ${sub.name}`}
                                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-rule-dark bg-track-dark text-surface transition-colors hover:border-forest"
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </motion.button>
                              <span className="w-5 text-center text-[13px] font-semibold tabular-nums text-surface">
                                {sub.qty}
                              </span>
                              <motion.button
                                type="button"
                                whileTap={prefersReduced ? undefined : { scale: 0.88 }}
                                onClick={() => adjustQty(sub.skuId, 1)}
                                aria-label={`Add one ${sub.name}`}
                                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-rule-dark bg-track-dark text-surface transition-colors hover:border-forest"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </motion.button>
                            </div>
                          </li>
                          );
                        })}
                      </ul>
                    </motion.section>
                  )}
                </AnimatePresence>

                {/* Product Catalog */}
                <section className="space-y-4 rounded-[16px] border border-rule-dark bg-panel-dark p-4 shadow-[0_2px_8px_rgba(25,44,38,0.04)] sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-[16px] font-semibold text-surface">
                        2. Pick essentials
                      </h2>
                      <p className="text-[12px] text-soft-dark">
                        Real-time store assortment calibrated to {selectedPin.zone}
                      </p>
                    </div>
                    <motion.span
                      key={`${cartSummary.itemCount}-${Math.round(estimatedPayableInr)}`}
                      initial={
                        prefersReduced
                          ? false
                          : { scale: 1.24, y: -2, backgroundColor: "#f7e8ca" }
                      }
                      animate={{ scale: 1, y: 0, backgroundColor: "#eaede7" }}
                      transition={
                        prefersReduced
                          ? { duration: 0 }
                          : { type: "spring", stiffness: 520, damping: 18 }
                      }
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-pulse/50 bg-track-dark px-3 py-1 text-[11px] font-semibold tabular-nums text-surface shadow-[0_2px_8px_-3px_rgba(229,173,72,0.45)]"
                    >
                      <span>
                        {cartSummary.itemCount} item{cartSummary.itemCount === 1 ? "" : "s"}
                      </span>
                      <span className="text-rule-dark" aria-hidden="true">·</span>
                      <span className="font-mono text-forest">
                        ₹{formatInr(estimatedPayableInr)}
                      </span>
                    </motion.span>
                  </div>

                  {/* Wrapping Category Filter Pills with Sliding Pill */}
                  <div
                    className="flex flex-wrap gap-1.5"
                    role="group"
                    aria-label="Filter essentials by category"
                  >
                    {ORDER_CATEGORIES.map((category) => {
                      const active = category === selectedCategory;
                      return (
                        <button
                          key={category}
                          type="button"
                          onClick={() => setSelectedCategory(category)}
                          aria-pressed={active}
                          className={cn(
                            "relative whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-medium transition-colors",
                            active
                              ? "border-forest text-sidebar-ink"
                              : "border-rule-dark bg-track-dark text-soft-dark hover:border-forest/60 hover:text-surface",
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId="order-category-pill"
                              transition={
                                prefersReduced
                                  ? { duration: 0 }
                                  : { type: "spring", stiffness: 380, damping: 30 }
                              }
                              className="absolute inset-0 rounded-full bg-forest"
                              aria-hidden="true"
                            />
                          )}
                          <span className="relative z-10">{category}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Rich SKU Grid: 2-col on sm/880px+, 3-col on xl */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 min-[880px]:grid-cols-2 xl:grid-cols-3">
                    {filteredCatalog.map((sku) => {
                      const qty = cart[sku.id] ?? 0;
                      const CategoryIcon = renderCategoryIcon(sku.category);
                      const theme = getCategoryTheme(sku.category);
                      const skuToasts = popToasts.filter((t) => t.skuId === sku.id);
                      return (
                        <div key={sku.id} className="relative h-full">
                          {/* Playful floating +1 spring micro-toast outside overflow-hidden */}
                          <AnimatePresence>
                            {skuToasts.map((toast, tIdx) => (
                              <motion.span
                                key={toast.id}
                                aria-hidden="true"
                                initial={{ opacity: 0, y: 12, scale: 0.55 }}
                                animate={{
                                  opacity: 1,
                                  y: -18 - (tIdx % 2) * 8,
                                  scale: 1.12,
                                }}
                                exit={{ opacity: 0, y: -36, scale: 0.85 }}
                                transition={{
                                  type: "spring",
                                  stiffness: 430,
                                  damping: 19,
                                }}
                                className="pointer-events-none absolute -top-1 right-3 z-30 inline-flex items-center gap-0.5 rounded-full border border-pulse/75 bg-forest px-2 py-0.5 font-mono text-[11px] font-bold text-pulse shadow-[0_6px_16px_rgba(32,45,41,0.3)]"
                              >
                                +1
                              </motion.span>
                            ))}
                          </AnimatePresence>
                          <motion.article
                            layout={!prefersReduced}
                            className={cn(
                              "flex h-full flex-col overflow-hidden rounded-[14px] border bg-track-dark transition-all",
                              qty > 0
                                ? "border-forest/60 bg-ok-wash/25 shadow-[0_4px_14px_rgba(32,45,41,0.08)] ring-1 ring-forest/15"
                                : "border-rule-dark hover:border-forest/45",
                            )}
                          >
                          {/* Pastel Category Header Strip */}
                          <div
                            className={cn(
                              "flex items-center justify-between gap-2 border-b border-rule-dark/60 px-3 py-2",
                              theme.headerBg,
                            )}
                          >
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5 rounded-[8px] border px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap",
                                theme.badgeClass,
                              )}
                            >
                              <CategoryIcon className="h-3 w-3 shrink-0" />
                              {sku.category.split("&")[0].trim()}
                            </span>

                            {sku.isHighVelocity && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border border-pulse/45 bg-pulse-wash px-2 py-0.5 text-[10px] font-semibold text-amber-text">
                                <Zap className="h-2.5 w-2.5 shrink-0" />
                                Fast-moving
                              </span>
                            )}
                          </div>

                          {/* Card Body */}
                          <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                            <div className="flex items-start gap-2.5">
                              <div
                                className={cn(
                                  "flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border",
                                  theme.iconClass,
                                )}
                                aria-hidden="true"
                              >
                                <CategoryIcon className="h-4 w-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-[13px] font-semibold leading-snug text-surface">
                                  {sku.name}
                                </p>
                                <p className="mt-0.5 text-[11px] text-soft-dark">
                                  {sku.weightLabel}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1">
                              <span className="font-display text-[18px] font-semibold tabular-nums text-surface">
                                ₹{sku.priceInr}
                              </span>

                              <AnimatePresence mode="wait" initial={false}>
                                {qty === 0 ? (
                                  <motion.button
                                    key="add-btn"
                                    type="button"
                                    initial={prefersReduced ? false : { opacity: 0, scale: 0.9 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={prefersReduced ? undefined : { opacity: 0, scale: 0.9 }}
                                    whileTap={prefersReduced ? undefined : { scale: 0.92 }}
                                    transition={
                                      prefersReduced
                                        ? { duration: 0 }
                                        : { type: "spring", stiffness: 450, damping: 24 }
                                    }
                                    onClick={() => adjustQty(sku.id, 1)}
                                    aria-label={`Add ${sku.name} to cart`}
                                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-[10px] border border-forest bg-panel-dark px-3 text-[12px] font-semibold text-forest transition-colors hover:bg-forest hover:text-sidebar-ink"
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                    Add
                                  </motion.button>
                                ) : (
                                  <motion.div
                                    key="stepper"
                                    initial={prefersReduced ? false : { opacity: 0, scale: 0.88 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={prefersReduced ? undefined : { opacity: 0, scale: 0.88 }}
                                    transition={
                                      prefersReduced
                                        ? { duration: 0 }
                                        : { type: "spring", stiffness: 420, damping: 24 }
                                    }
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded-[10px] border border-forest bg-forest p-0.5 text-sidebar-ink shadow-xs"
                                  >
                                    <motion.button
                                      type="button"
                                      whileTap={prefersReduced ? undefined : { scale: 0.84 }}
                                      onClick={() => adjustQty(sku.id, -1)}
                                      aria-label={`Remove one ${sku.name}`}
                                      className="flex h-8 w-8 items-center justify-center rounded-[7px] transition-colors hover:bg-white/15"
                                    >
                                      <Minus className="h-3.5 w-3.5" />
                                    </motion.button>
                                    <motion.span
                                      key={qty}
                                      initial={prefersReduced ? false : { scale: 1.32 }}
                                      animate={{ scale: 1 }}
                                      transition={{ type: "spring", stiffness: 500, damping: 22 }}
                                      className="w-6 text-center text-[13px] font-semibold tabular-nums"
                                    >
                                      {qty}
                                    </motion.span>
                                    <motion.button
                                      type="button"
                                      whileTap={prefersReduced ? undefined : { scale: 0.84 }}
                                      onClick={() => adjustQty(sku.id, 1)}
                                      disabled={qty >= MAX_ITEM_QTY}
                                      aria-label={`Add one more ${sku.name}`}
                                      className="flex h-8 w-8 items-center justify-center rounded-[7px] transition-colors hover:bg-white/15 disabled:opacity-40"
                                    >
                                      <Plus className="h-3.5 w-3.5" />
                                    </motion.button>
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          </div>
                          </motion.article>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>

              {/* Right Column: Sticky Live Conformal ETA & Cart Summary */}
              <aside className="space-y-4 min-[880px]:sticky min-[880px]:top-6">
                {/* Pending Stock-Out Swap Banner */}
                <AnimatePresence>
                  {pendingSwaps.length > 0 && (
                    <motion.div
                      initial={prefersReduced ? false : { opacity: 0, y: -8, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={prefersReduced ? undefined : { opacity: 0, y: -6 }}
                      className="flex items-start justify-between gap-2.5 rounded-[14px] border border-pulse/60 bg-pulse-wash p-3.5 text-[12px] text-amber-text shadow-xs"
                    >
                      <div className="flex items-start gap-2">
                        <Repeat2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                          <p className="font-semibold">
                            {pendingSwaps.length} item{pendingSwaps.length === 1 ? "" : "s"} out of stock
                          </p>
                          <p className="mt-0.5">
                            Review O(1) brand substitute{pendingSwaps.length === 1 ? "" : "s"} before checkout.
                          </p>
                        </div>
                      </div>
                      <motion.button
                        type="button"
                        whileTap={prefersReduced ? undefined : { scale: 0.95 }}
                        onClick={() => setSwapModalOpen(true)}
                        className="shrink-0 whitespace-nowrap rounded-[9px] bg-pulse px-3 py-1.5 text-[11px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
                      >
                        Review
                      </motion.button>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Quote Error (reachable backend HTTP error) */}
                {quoteError && (
                  <div className="rounded-[12px] border border-alarm/40 bg-alarm-wash p-3 text-[12px] text-alarm-text">
                    <p className="font-semibold">Live quote error</p>
                    <p className="mt-0.5">{quoteError}</p>
                    <button type="button" className="mt-2 font-semibold underline" onClick={() => void runQuote()}>Retry quote</button>
                  </div>
                )}

                {/* Decomposed Live Conformal ETA Card */}
                {cartSummary.itemCount > 0 && quote ? (
                  <EtaBreakdownCard
                    quote={quote}
                    quoteSource={quoteSource}
                    connected={connected}
                    loading={quoteLoading}
                    promisedSlaMin={DEFAULT_PROMISED_SLA_MIN}
                    acceptedFlexExtraMin={
                      acceptFlexNudge && eligibleFlexNudge
                        ? eligibleFlexNudge.extra_min
                        : 0
                    }
                  />
                ) : (
                  <section className="rounded-[16px] border border-dashed border-rule-dark bg-panel-dark p-6 text-center text-[13px] text-soft-dark">
                    {cartSummary.itemCount === 0
                      ? "Add at least one item to fetch a live decomposed ETA quote."
                      : "Fetching live decomposed ETA quote..."}
                  </section>
                )}

                {/* Overload-Only Flex Slot Nudge (NEVER shown in normal dry conditions) */}
                <AnimatePresence>
                  {eligibleFlexNudge && (
                    <motion.section
                      initial={prefersReduced ? false : { opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={prefersReduced ? undefined : { opacity: 0, y: -6 }}
                      className="space-y-3 rounded-[16px] border border-rain/55 bg-rain-wash p-4 shadow-[0_2px_10px_rgba(71,125,133,0.12)]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5">
                          <CloudRain className="mt-0.5 h-4 w-4 shrink-0 text-teal-text" />
                          <div>
                            <h3 className="font-display text-[15px] font-semibold leading-snug text-surface">
                              Flexible slot: +{eligibleFlexNudge.extra_min} min window
                            </h3>
                            <p className="mt-0.5 text-[12px] text-teal-text">
                              High rain / overload active. Take a{" "}
                              <strong>{DEFAULT_PROMISED_SLA_MIN + eligibleFlexNudge.extra_min} min</strong>{" "}
                              window and receive an exact{" "}
                              <strong>₹{formatInr(eligibleFlexNudge.credit_inr)}</strong> credit.
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-panel-dark px-2.5 py-1 font-mono text-[12px] font-bold tabular-nums text-teal-text">
                          ₹{formatInr(eligibleFlexNudge.credit_inr)}
                        </span>
                      </div>

                      <motion.button
                        type="button"
                        whileTap={prefersReduced ? undefined : { scale: 0.98 }}
                        onClick={() => setAcceptFlexNudge((prev) => !prev)}
                        aria-pressed={acceptFlexNudge}
                        className={cn(
                          "inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[10px] border px-3 text-[12px] font-semibold transition-colors",
                          acceptFlexNudge
                            ? "border-forest bg-forest text-sidebar-ink"
                            : "border-rain bg-panel-dark text-teal-text hover:bg-forest hover:text-sidebar-ink",
                        )}
                      >
                        {acceptFlexNudge ? (
                          <>
                            <Check className="h-4 w-4 text-pulse" />
                            Flex slot selected (-₹{formatInr(eligibleFlexNudge.credit_inr)})
                          </>
                        ) : (
                          `Choose +${eligibleFlexNudge.extra_min}m slot & get ₹${formatInr(eligibleFlexNudge.credit_inr)} credit`
                        )}
                      </motion.button>
                    </motion.section>
                  )}
                </AnimatePresence>

                {/* Cart Summary & Glowing Marigold Place Order CTA */}
                <section className="space-y-3.5 rounded-[16px] border border-rule-dark bg-panel-dark p-4 shadow-[0_2px_10px_rgba(25,44,38,0.05)] sm:p-5">
                  <div className="space-y-2 text-[13px]">
                    <div className="flex items-center justify-between text-soft-dark">
                      <span>
                        Subtotal ({cartSummary.itemCount} item{cartSummary.itemCount === 1 ? "" : "s"})
                      </span>
                      <span className="font-mono font-medium tabular-nums text-surface">
                        ₹{formatInr(cartSummary.subtotalInr)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[12px] text-soft-dark">
                      <span>Basket weight</span>
                      <span className="font-mono tabular-nums">
                        {cartSummary.weightKg.toFixed(2)} kg
                      </span>
                    </div>
                    <AnimatePresence initial={false}>
                      {appliedFlexCredit > 0 && (
                        <motion.div
                          initial={prefersReduced ? false : { opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={prefersReduced ? undefined : { opacity: 0, height: 0 }}
                          className="flex items-center justify-between overflow-hidden font-medium text-teal-text"
                        >
                          <span>Flex-slot credit</span>
                          <span className="font-mono tabular-nums">
                            -₹{formatInr(appliedFlexCredit)}
                          </span>
                        </motion.div>
                      )}
                    </AnimatePresence>
                    <div className="flex items-center justify-between border-t border-rule-dark pt-2.5">
                      <span className="font-semibold text-surface">Estimated total</span>
                      <motion.span
                        key={`${cartSummary.itemCount}-${estimatedPayableInr}`}
                        initial={prefersReduced ? false : { scale: 1.18, color: "#8c5c08" }}
                        animate={{ scale: 1, color: "#192c26" }}
                        transition={{ type: "spring", stiffness: 460, damping: 18 }}
                        className="font-display text-[24px] font-semibold tabular-nums text-surface"
                      >
                        ₹{formatInr(estimatedPayableInr)}
                      </motion.span>
                    </div>
                  </div>

                  {orderError && (
                    <p className="rounded-[10px] border border-alarm/40 bg-alarm-wash px-3 py-2 text-[12px] text-alarm-text">
                      {orderError}
                    </p>
                  )}

                  <motion.button
                    type="button"
                    whileHover={
                      prefersReduced || cartSummary.itemCount === 0 || placingOrder
                        ? undefined
                        : { y: -1.5, scale: 1.01 }
                    }
                    whileTap={
                      prefersReduced || cartSummary.itemCount === 0 || placingOrder
                        ? undefined
                        : { scale: 0.98 }
                    }
                    disabled={cartSummary.itemCount === 0 || placingOrder || (connected && (quoteLoading || !quote || quotedBasket !== journeyBasket))}
                    onClick={() => void handlePlaceOrder()}
                    className="rf-cta-sheen group relative flex min-h-[52px] w-full items-center justify-center gap-2 overflow-hidden rounded-[12px] bg-pulse px-4 py-3 text-[15px] font-semibold text-ink shadow-[0_8px_22px_rgba(229,173,72,0.38)] transition-all hover:bg-pulse-deep hover:text-[#F7F9F8] hover:shadow-[0_10px_28px_rgba(229,173,72,0.5)] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
                  >
                    {placingOrder ? (
                      <>
                        <RefreshCw className="relative z-10 h-4 w-4 animate-spin" />
                        <span className="relative z-10">Placing order...</span>
                      </>
                    ) : (
                      <>
                        <PackageCheck className="relative z-10 h-4 w-4" />
                        <span className="relative z-10">
                          Place order
                          {quote ? ` · ~${quote.eta_point_min.toFixed(1)} min` : ""}
                        </span>
                      </>
                    )}
                  </motion.button>

                  {/* Quiet Status Chip */}
                  <div className="flex items-center justify-center">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-rule-dark/80 bg-track-dark px-3 py-1 text-[11px] font-medium text-soft-dark">
                      <ShieldCheck className="h-3.5 w-3.5 text-ok-text" />
                      {connected ? "Connected demo · reserves the full basket" : quoteSource === "live"
                        ? "Live inventory & conformal 80% SLA"
                        : "Dry-normal offline estimate"}
                    </span>
                  </div>
                </section>
              </aside>
            </div>
          )}

          <p className="pb-2 text-center text-[11px] text-soft-dark">
            {connected ? "Connected demo · Simulated stock and riders · Manual handoffs" : "Rapid Flow customer checkout · honest overload-only flex credits · real-time conformal ETA."}
          </p>
        </div>

        <SkuSwapModal
          open={swapModalOpen}
          swaps={pendingSwaps}
          storeName={quote?.store_name || "assigned dark store"}
          onAcceptSwap={(swap) => applySwapToCart([swap])}
          onAcceptAll={(swaps) => applySwapToCart(swaps)}
          onRemoveItem={removeSwappedOriginal}
          onClose={handleCloseSwapModal}
        />
      </main>
    </MotionConfig>
  );
}

export default function CustomerOrderPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-graphite text-[13px] text-soft-dark">
          Loading Rapid Flow Order...
        </div>
      }
    >
      <JourneyRoute role="customer"><CustomerOrderContent /></JourneyRoute>
    </Suspense>
  );
}
