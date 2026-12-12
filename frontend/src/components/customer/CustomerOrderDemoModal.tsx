"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Bike,
  CheckCircle2,
  Clock,
  Compass,
  MapPin,
  Minus,
  PackageCheck,
  Plus,
  RefreshCw,
  ShoppingBag,
  Store,
  X,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  latlonToLocalKm,
  mapCheckoutQuoteToDecomposedETA,
} from "@/services/api";
import {
  deriveOrderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import {
  CUSTOMER_PRESET_PINS,
  SKU_CATALOG,
} from "@/services/simulation/scenarios";
import type { DecomposedETA, OrderStatus } from "@/services/simulation/types";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { CheckoutQuoteResult } from "@/types";

interface CustomerOrderDemoModalProps {
  open: boolean;
  onClose: () => void;
}

const CUSTOMER_STAGES = [
  "Confirmed",
  "Preparing",
  "Ready for pickup",
  "Picked up",
  "On the way",
  "Delivered",
] as const;

function mapOrderStatusToStageIndex(status: OrderStatus): number {
  switch (status) {
    case "QUEUED_PICK":
      return 0;
    case "PICKING":
      return 1;
    case "PACKED_WAIT":
    case "ASSIGNED_JIT":
      return 2;
    case "OUT_FOR_DELIVERY":
      return 4;
    case "DELIVERED":
      return 5;
    default:
      return 0;
  }
}

function DeliveryTimeDecomposition({
  quote,
}: {
  quote: DecomposedETA;
}) {
  const sumStages = Math.max(
    0.1,
    quote.pickQueueMin +
      quote.pickPackMin +
      quote.riderSyncMin +
      quote.transitMin +
      quote.handoverMin,
  );
  const w1 = (quote.pickQueueMin / sumStages) * 100;
  const w2 = (quote.pickPackMin / sumStages) * 100;
  const w3 = (quote.riderSyncMin / sumStages) * 100;
  const w4 = (quote.transitMin / sumStages) * 100;
  const w5 = (quote.handoverMin / sumStages) * 100;

  return (
    <div className="space-y-3.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-display text-[44px] font-semibold leading-none tracking-[-0.01em] tabular-nums text-surface">
          {Math.round(quote.totalMin)}
        </span>
        <span className="text-[14px] text-soft-dark">min</span>
        <span className="ml-auto text-[13px] tabular-nums text-soft-dark">
          Usually {quote.lowMin} to {quote.highMin} min
        </span>
      </div>

      {/* Style Guide 5-stage stacked horizontal bar */}
      <div
        className="flex h-2.5 overflow-hidden rounded-full bg-track-dark"
        aria-hidden="true"
      >
        <span
          className="bg-base transition-[width] duration-500"
          style={{ width: `${w1}%` }}
        />
        <span
          className="bg-surface/85 transition-[width] duration-500"
          style={{ width: `${w2}%` }}
        />
        <span
          className="bg-rain transition-[width] duration-500"
          style={{ width: `${w3}%` }}
        />
        <span
          className="bg-pulse transition-[width] duration-500"
          style={{ width: `${w4}%` }}
        />
        <span
          className="bg-ok transition-[width] duration-500"
          style={{ width: `${w5}%` }}
        />
      </div>

      {/* 2-column Stage Breakdown List */}
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
        <li className="flex items-center gap-2">
          <i className="h-2 w-2 shrink-0 rounded-full bg-base" />
          <span className="text-soft-dark">Order queue</span>
          <b className="ml-auto font-medium tabular-nums text-surface">
            {quote.pickQueueMin.toFixed(1)}
          </b>
        </li>
        <li className="flex items-center gap-2">
          <i className="h-2 w-2 shrink-0 rounded-full bg-surface/85" />
          <span className="text-soft-dark">Picking</span>
          <b className="ml-auto font-medium tabular-nums text-surface">
            {quote.pickPackMin.toFixed(1)}
          </b>
        </li>
        <li className="flex items-center gap-2">
          <i className="h-2 w-2 shrink-0 rounded-full bg-rain" />
          <span className="text-soft-dark">Rider pickup</span>
          <b className="ml-auto font-medium tabular-nums text-surface">
            {quote.riderSyncMin.toFixed(1)}
          </b>
        </li>
        <li className="flex items-center gap-2">
          <i className="h-2 w-2 shrink-0 rounded-full bg-pulse" />
          <span className="text-soft-dark">On the way</span>
          <b className="ml-auto font-medium tabular-nums text-surface">
            {quote.transitMin.toFixed(1)}
          </b>
        </li>
        <li className="flex items-center gap-2">
          <i className="h-2 w-2 shrink-0 rounded-full bg-ok" />
          <span className="text-soft-dark">Handover</span>
          <b className="ml-auto font-medium tabular-nums text-surface">
            {quote.handoverMin.toFixed(1)}
          </b>
        </li>
      </ul>
    </div>
  );
}

export function CustomerOrderDemoModal({
  open,
  onClose,
}: CustomerOrderDemoModalProps) {
  const {
    snapshot,
    estimateCustomerQuote,
    quoteCheckout,
    placeOrder,
    trackedOrder: backendTrackedOrder,
    refreshOrderTrack,
    lastCustomerOrderId,
    connectionMode,
    sessionId,
    setSelectedOrderId,
    viewEntityOnMap,
  } = usePulseOps();

  const [cart, setCart] = useState<Record<string, number>>({
    "sku-milk": 1,
    "sku-bread": 1,
  });
  const [selectedPinId, setSelectedPinId] = useState<string>(
    CUSTOMER_PRESET_PINS[0].id,
  );
  const [acceptSubstitution, setAcceptSubstitution] = useState(true);
  const [acceptFlexSlot, setAcceptFlexSlot] = useState(false);
  const [viewTab, setViewTab] = useState<"order" | "track">(
    lastCustomerOrderId ? "track" : "order",
  );
  const [quoteResult, setQuoteResult] = useState<CheckoutQuoteResult | null>(
    null,
  );
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [placingOrder, setPlacingOrder] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  const selectedPin = useMemo(
    () =>
      CUSTOMER_PRESET_PINS.find((p) => p.id === selectedPinId) ??
      CUSTOMER_PRESET_PINS[0],
    [selectedPinId],
  );

  const cartSummary = useMemo(() => {
    const items = SKU_CATALOG.filter((s) => (cart[s.id] ?? 0) > 0);
    const totalCount = items.reduce((s, item) => s + (cart[item.id] ?? 0), 0);
    const totalInr = items.reduce(
      (s, item) => s + item.priceInr * (cart[item.id] ?? 0),
      0,
    );
    const hasHighVel = items.some((i) => i.isHighVelocity);
    const skuIds: string[] = [];
    for (const item of items) {
      const qty = cart[item.id] ?? 0;
      for (let i = 0; i < qty; i++) {
        skuIds.push(item.id);
      }
    }
    return {
      items,
      skuIds,
      totalCount,
      totalInr,
      hasHighVel,
      skuNames: items.map((i) => `${i.name} ×${cart[i.id]}`),
    };
  }, [cart]);

  useEffect(() => {
    if (!open || viewTab !== "order" || cartSummary.totalCount === 0) return;
    let cancelled = false;
    setQuoteLoading(true);
    const timer = window.setTimeout(() => {
      void quoteCheckout({
        pos: selectedPin.pos,
        x_km: selectedPin.pos.x,
        z_km: selectedPin.pos.z,
        sku_ids: cartSummary.skuIds,
        item_count: cartSummary.totalCount,
        basket_value_inr: cartSummary.totalInr,
        is_gated_society: selectedPin.isGatedSociety,
        accepts_substitution: acceptSubstitution,
        accepts_flex_nudge: acceptFlexSlot,
        hasHighVelSku: cartSummary.hasHighVel,
      })
        .then((res) => {
          if (!cancelled) {
            setQuoteResult(res);
          }
        })
        .catch(() => {
          // Local sync fallback already handles quote display
        })
        .finally(() => {
          if (!cancelled) {
            setQuoteLoading(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    open,
    viewTab,
    cartSummary.totalCount,
    cartSummary.totalInr,
    cartSummary.hasHighVel,
    cartSummary.skuIds,
    selectedPin,
    acceptSubstitution,
    acceptFlexSlot,
    quoteCheckout,
    connectionMode,
    sessionId,
  ]);

  const quote = useMemo(() => {
    if (cartSummary.totalCount === 0) return null;
    if (quoteResult) {
      return mapCheckoutQuoteToDecomposedETA(quoteResult);
    }
    return estimateCustomerQuote({
      pos: selectedPin.pos,
      itemCount: cartSummary.totalCount,
      hasHighVelSku: cartSummary.hasHighVel,
      acceptSubstitution,
      acceptFlexSlot,
      isGatedSociety: selectedPin.isGatedSociety,
    });
  }, [
    cartSummary.totalCount,
    cartSummary.hasHighVel,
    quoteResult,
    estimateCustomerQuote,
    selectedPin,
    acceptSubstitution,
    acceptFlexSlot,
  ]);

  const trackedOrder = useMemo(() => {
    if (!lastCustomerOrderId) return null;
    return (
      snapshot.activeOrders.find((o) => o.id === lastCustomerOrderId) ??
      snapshot.recentDelivered.find((o) => o.id === lastCustomerOrderId) ??
      null
    );
  }, [lastCustomerOrderId, snapshot.activeOrders, snapshot.recentDelivered]);

  const activeTrackId =
    trackedOrder?.id ?? backendTrackedOrder?.order_id ?? lastCustomerOrderId;
  const activeTrackStatus =
    backendTrackedOrder?.status ?? trackedOrder?.status ?? null;

  useEffect(() => {
    if (!open || viewTab !== "track" || !activeTrackId) return;
    void refreshOrderTrack(activeTrackId);
    if (
      activeTrackStatus === "DELIVERED" ||
      activeTrackStatus === "CANCELLED_STOCKOUT"
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshOrderTrack(activeTrackId);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, viewTab, activeTrackId, activeTrackStatus, refreshOrderTrack]);

  const trackedStore = useMemo(() => {
    const storeId =
      backendTrackedOrder?.assigned_store_id ?? trackedOrder?.assignedStoreId;
    if (storeId === null || storeId === undefined) return null;
    return snapshot.stores.find((s) => s.id === storeId) ?? null;
  }, [backendTrackedOrder, trackedOrder, snapshot.stores]);

  const trackedRider = useMemo(() => {
    const riderId = backendTrackedOrder?.rider_id ?? trackedOrder?.riderId;
    if (riderId === null || riderId === undefined) return null;
    return snapshot.riders.find((r) => r.id === riderId) ?? null;
  }, [backendTrackedOrder, trackedOrder, snapshot.riders]);

  const trackedDelay = useMemo(() => {
    if (!trackedOrder) return null;
    return deriveOrderDelayInfo(trackedOrder, snapshot);
  }, [trackedOrder, snapshot]);

  if (!open) return null;

  const adjustQty = (id: string, delta: number) => {
    setCart((prev) => {
      const next = Math.max(0, Math.min(5, (prev[id] ?? 0) + delta));
      return { ...prev, [id]: next };
    });
  };

  const flexCreditInr = quoteResult?.flex_slot_nudge?.credit_inr ?? 15;

  const handlePlaceOrder = async () => {
    if (cartSummary.totalCount === 0 || placingOrder) return;
    setPlacingOrder(true);
    setOrderError(null);
    try {
      await placeOrder({
        pos: selectedPin.pos,
        x_km: selectedPin.pos.x,
        z_km: selectedPin.pos.z,
        sku_ids: cartSummary.skuIds,
        skuNames: cartSummary.skuNames,
        item_count: cartSummary.totalCount,
        basket_value_inr: Math.max(
          0,
          cartSummary.totalInr - (acceptFlexSlot ? flexCreditInr : 0),
        ),
        is_gated_society: selectedPin.isGatedSociety,
        accepts_substitution: acceptSubstitution,
        accepts_flex_nudge: acceptFlexSlot,
        hasHighVelSku: cartSummary.hasHighVel,
        customer_label: selectedPin.label,
      });
      setViewTab("track");
    } catch (err) {
      setOrderError(
        err instanceof Error ? err.message : "Unable to place customer order",
      );
    } finally {
      setPlacingOrder(false);
    }
  };

  const toSvg = (p: { x: number; z: number }) => ({
    x: 160 + p.x * 46,
    y: 80 + p.z * 32,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#12202B]/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customer-demo-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_12px_32px_rgba(25,44,38,0.18)]">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-dark px-5 py-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-pulse" />
              <h2
                id="customer-demo-title"
                className="font-display text-[16px] font-semibold text-surface"
              >
                Customer order prototype
              </h2>
              <span className="rounded-full bg-rain-wash px-2.5 py-0.5 text-[12px] font-medium text-teal-text">
                {connectionMode === "backend" && sessionId
                  ? `Live FastAPI checkout · ${sessionId.slice(0, 8)}`
                  : "Local twin fallback · no payment"}
              </span>
            </div>
            <p className="mt-0.5 text-[13px] text-soft-dark">
              Orders placed here enter the shared control tower and live 3D fleet.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex h-8 rounded-[6px] border border-rule-dark bg-track-dark p-0.5 text-[13px]">
              <button
                type="button"
                onClick={() => setViewTab("order")}
                className={cn(
                  "rounded-[4px] px-3 font-medium transition-colors",
                  viewTab === "order"
                    ? "bg-panel-dark text-surface"
                    : "text-soft-dark hover:text-surface",
                )}
              >
                1. Build cart
              </button>
              <button
                type="button"
                onClick={() => setViewTab("track")}
                disabled={!trackedOrder && !backendTrackedOrder}
                className={cn(
                  "rounded-[4px] px-3 font-medium transition-colors disabled:opacity-40",
                  viewTab === "track"
                    ? "bg-panel-dark text-surface"
                    : "text-soft-dark hover:text-surface",
                )}
              >
                2. Live tracking
                {activeTrackId ? ` (#${activeTrackId})` : ""}
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close customer order prototype"
              className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {viewTab === "order" && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Product Catalog */}
              <div className="space-y-3 lg:col-span-7">
                <h3 className="font-display text-[15px] font-semibold text-surface">
                  Sample Bengaluru catalog
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {SKU_CATALOG.map((sku) => {
                    const qty = cart[sku.id] ?? 0;
                    return (
                      <div
                        key={sku.id}
                        className="flex flex-col justify-between rounded-[6px] border border-rule-dark bg-track-dark p-3.5"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-[14px] font-medium text-surface">
                              {sku.name}
                            </p>
                            <span className="shrink-0 text-[14px] font-semibold tabular-nums text-surface">
                              ₹{sku.priceInr}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[12px] text-soft-dark">
                            {sku.category} · {sku.weightLabel}
                          </p>
                        </div>

                        <div className="mt-3 flex items-center justify-between">
                          {sku.isHighVelocity ? (
                            <span className="rounded-full bg-pulse-wash px-2 py-0.5 text-[11px] font-medium text-amber-text">
                              High demand
                            </span>
                          ) : (
                            <span className="text-[12px] text-soft-dark">
                              Standard stock
                            </span>
                          )}

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => adjustQty(sku.id, -1)}
                              aria-label={`Remove one ${sku.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:text-surface"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-5 text-center text-[13px] font-semibold tabular-nums text-surface">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => adjustQty(sku.id, 1)}
                              aria-label={`Add one ${sku.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:text-surface"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Locality Pin + Style Guide Decomposed Delivery Time + Rain Offer */}
              <div className="space-y-3 lg:col-span-5">
                <div className="space-y-3 rounded-[6px] border border-rule-dark bg-track-dark p-4">
                  <h3 className="font-display text-[15px] font-semibold text-surface">
                    Delivery pin
                  </h3>

                  <div className="space-y-1.5">
                    {CUSTOMER_PRESET_PINS.map((pin) => (
                      <button
                        key={pin.id}
                        type="button"
                        onClick={() => setSelectedPinId(pin.id)}
                        className={cn(
                          "flex w-full items-start justify-between rounded-[6px] border px-3 py-2 text-left text-[13px] transition-colors",
                          selectedPinId === pin.id
                            ? "border-surface bg-panel-dark text-surface"
                            : "border-rule-dark bg-panel-dark/60 text-soft-dark hover:text-surface",
                        )}
                      >
                        <span>
                          <span className="block font-medium text-surface">
                            {pin.zone}
                          </span>
                          <span className="text-[12px] text-soft-dark">
                            {pin.label}
                          </span>
                        </span>
                        {pin.isGatedSociety && (
                          <span className="shrink-0 rounded-full bg-base-wash px-2 py-0.5 text-[11px] font-medium text-soft-dark">
                            Gated
                          </span>
                        )}
                      </button>
                    ))}
                  </div>

                  <label className="flex items-center gap-2 border-t border-rule-dark pt-3 text-[13px] text-soft-dark">
                    <input
                      type="checkbox"
                      checked={acceptSubstitution}
                      onChange={(e) =>
                        setAcceptSubstitution(e.target.checked)
                      }
                      className="accent-pulse"
                    />
                    Swap item automatically if a brand sells out
                  </label>
                </div>

                {/* Style Guide Rain Offer Card (teal wash reserved strictly for rain) */}
                {(snapshot.isRaining || quote?.flexNudgeAvailable) && (
                  <div className="space-y-2 rounded-[6px] border border-rain bg-rain-wash p-4">
                    <h4 className="font-display text-[15px] font-semibold text-surface">
                      {quoteResult?.flex_slot_nudge?.label ??
                        `Deliver 6 minutes later, get ₹${flexCreditInr} credit`}
                    </h4>
                    <p className="text-[13px] text-soft-dark">
                      Heavy rain: riders are slower and batching. Pick a flexible slot to smooth dispatch.
                    </p>
                    <button
                      type="button"
                      onClick={() => setAcceptFlexSlot((v) => !v)}
                      className="h-8 rounded-[6px] border border-surface bg-panel-dark px-3 text-[13px] font-medium text-surface transition-colors hover:bg-track-dark"
                    >
                      {acceptFlexSlot
                        ? `Later slot selected (-₹${flexCreditInr} applied)`
                        : "Choose later slot"}
                    </button>
                  </div>
                )}

                {quote && (
                  <div className="space-y-2">
                    <DeliveryTimeDecomposition quote={quote} />
                    {quoteResult && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-rule-dark bg-track-dark px-3 py-1.5 text-[11px] text-soft-dark">
                        <span>
                          Hub: <strong className="text-surface">{quoteResult.store_name}</strong> ({quoteResult.reason.replaceAll("_", " ")})
                        </span>
                        <span className="tabular-nums">
                          {quoteLoading
                            ? "Quoting..."
                            : `${quoteResult.quote_latency_ms.toFixed(1)} ms · ${quoteResult.regime}`}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-3 rounded-[6px] border border-rule-dark bg-track-dark p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] text-soft-dark">
                      Cart total ({cartSummary.totalCount} items)
                    </span>
                    <span className="font-display text-[22px] font-semibold tabular-nums text-surface">
                      ₹
                      {Math.max(
                        0,
                        cartSummary.totalInr -
                          (acceptFlexSlot ? flexCreditInr : 0),
                      )}
                    </span>
                  </div>

                  {quote?.stockoutDetected && (
                    <p className="text-[12px] text-teal-text">
                      {quoteResult && quoteResult.stockout_swaps.length > 0
                        ? `Stock-out swap: ${quoteResult.stockout_swaps
                            .map(
                              (sw) =>
                                `${sw.original_name ?? sw.original_sku_id} → ${sw.substitute_name ?? sw.substitute_sku_id}`,
                            )
                            .join(", ")}`
                        : `One item is low at nearest hub — routed via ${
                            quote.substitutionAvailable
                              ? "verified item swap"
                              : quote.assignedStoreName
                          }.`}
                    </p>
                  )}

                  {orderError && (
                    <p className="rounded-[6px] bg-alarm-wash px-2.5 py-1.5 text-[12px] text-alarm-text">
                      {orderError}
                    </p>
                  )}

                  <button
                    type="button"
                    disabled={cartSummary.totalCount === 0 || placingOrder}
                    onClick={() => void handlePlaceOrder()}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-[6px] bg-pulse px-4 text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8] disabled:opacity-40"
                  >
                    <PackageCheck className="h-4 w-4" />
                    {placingOrder ? "Placing order..." : "Place order"}
                    {!placingOrder && quote
                      ? `, arrives in ~${Math.round(quote.totalMin)} min`
                      : ""}
                  </button>
                </div>
              </div>
            </div>
          )}

          {viewTab === "track" && (trackedOrder || backendTrackedOrder) && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="space-y-3 lg:col-span-6">
                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[12px] font-medium text-teal-text">
                        {connectionMode === "backend"
                          ? `Live order tracking · ${backendTrackedOrder?.session_id?.slice(0, 8) ?? sessionId?.slice(0, 8) ?? "backend"}`
                          : "Order confirmation · local twin"}
                      </span>
                      <h3 className="mt-0.5 font-display text-[20px] font-semibold tabular-nums text-surface">
                        Order #{activeTrackId}
                      </h3>
                      <p className="text-[13px] text-soft-dark">
                        {trackedOrder?.customerLabel ??
                          (trackedOrder
                            ? resolveLocalityForPos(
                                trackedOrder.pos,
                                trackedOrder.assignedStoreId,
                              )
                            : backendTrackedOrder?.assigned_store_name)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                          trackedDelay?.isDelayed
                            ? TELEMETRY_TONE_BADGE.warning
                            : TELEMETRY_TONE_BADGE.healthy,
                        )}
                      >
                        {(activeTrackStatus ?? "QUEUED_PICK")
                          .replaceAll("_", " ")
                          .toLowerCase()}
                      </span>
                      {activeTrackId && (
                        <button
                          type="button"
                          onClick={() => void refreshOrderTrack(activeTrackId)}
                          title="Refresh tracking status"
                          aria-label="Refresh tracking status"
                          className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:text-surface"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <ol className="mt-4 space-y-2.5">
                    {CUSTOMER_STAGES.map((stage, idx) => {
                      const activeIdx = mapOrderStatusToStageIndex(
                        (activeTrackStatus ?? "QUEUED_PICK") as OrderStatus,
                      );
                      const completed = idx <= activeIdx;
                      const isCurrent = idx === activeIdx;
                      return (
                        <li key={stage} className="flex items-center gap-2.5">
                          <span
                            className={cn(
                              "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
                              completed
                                ? "border-ok bg-ok-wash text-ok-text"
                                : "border-rule-dark bg-panel-dark text-soft-dark",
                            )}
                          >
                            {completed ? (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            ) : (
                              idx + 1
                            )}
                          </span>
                          <span
                            className={cn(
                              "text-[14px]",
                              isCurrent
                                ? "font-semibold text-amber-text"
                                : completed
                                  ? "text-surface"
                                  : "text-soft-dark",
                            )}
                          >
                            {stage}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                </div>

                {(trackedOrder?.etaBreakdown ||
                  backendTrackedOrder?.decomposed_stages) && (
                  <DeliveryTimeDecomposition
                    quote={
                      trackedOrder?.etaBreakdown ?? {
                        pickQueueMin:
                          backendTrackedOrder!.decomposed_stages!
                            .pick_queue_min,
                        pickPackMin:
                          backendTrackedOrder!.decomposed_stages!.pick_pack_min,
                        riderSyncMin:
                          backendTrackedOrder!.decomposed_stages!
                            .rider_sync_min,
                        transitMin:
                          backendTrackedOrder!.decomposed_stages!.transit_min,
                        handoverMin:
                          backendTrackedOrder!.decomposed_stages!.handover_min,
                        residualAdjustMin:
                          backendTrackedOrder!.decomposed_stages!
                            .residual_adjust_min,
                        totalMin: backendTrackedOrder!.predicted_eta_min ?? 10,
                        lowMin: Math.max(
                          4,
                          Math.round(
                            (backendTrackedOrder!.predicted_eta_min ?? 10) - 2,
                          ),
                        ),
                        highMin: Math.round(
                          (backendTrackedOrder!.predicted_eta_min ?? 10) + 2,
                        ),
                        assignedStoreId:
                          backendTrackedOrder!.assigned_store_id ?? 0,
                        assignedStoreName:
                          backendTrackedOrder!.assigned_store_name,
                        stockoutDetected: backendTrackedOrder!.was_substituted,
                        substitutionAvailable:
                          backendTrackedOrder!.was_substituted,
                        flexNudgeAvailable: backendTrackedOrder!.was_flex_nudged,
                      }
                    }
                  />
                )}

                <div className="space-y-2.5 rounded-[6px] border border-rule-dark bg-track-dark p-4 text-[13px]">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-soft-dark">
                      <Clock className="h-3.5 w-3.5" />
                      {trackedDelay?.isDelayed
                        ? "Revised delivery"
                        : "Remaining ETA"}
                    </span>
                    <span className="font-semibold tabular-nums text-surface">
                      {activeTrackStatus === "DELIVERED" && trackedOrder
                        ? `Delivered in ${(trackedOrder.deliveredMin - trackedOrder.placedMin).toFixed(1)} min`
                        : backendTrackedOrder?.remaining_eta_min !== null &&
                            backendTrackedOrder?.remaining_eta_min !== undefined
                          ? `${backendTrackedOrder.remaining_eta_min.toFixed(1)} min remaining`
                          : trackedOrder
                            ? `${Math.max(
                                1,
                                Math.round(
                                  trackedOrder.predictedEtaMin +
                                    (trackedDelay?.delayMinutes ?? 0),
                                ),
                              )} min`
                            : "Calculating..."}
                    </span>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-soft-dark">
                      <Store className="h-3.5 w-3.5" />
                      Fulfilment hub
                    </span>
                    <span className="font-medium text-surface">
                      {trackedStore
                        ? `${trackedStore.code} · ${trackedStore.name}`
                        : backendTrackedOrder?.assigned_store_name ??
                          `DS-${(trackedOrder?.assignedStoreId ?? 0) + 1}`}
                    </span>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-soft-dark">
                      <Bike className="h-3.5 w-3.5" />
                      Assigned rider
                    </span>
                    <span className="font-medium text-surface">
                      {trackedRider
                        ? `${trackedRider.name} (${trackedRider.status.replaceAll("_", " ").toLowerCase()})`
                        : backendTrackedOrder?.rider_id !== null &&
                            backendTrackedOrder?.rider_id !== undefined
                          ? `Rider #${backendTrackedOrder.rider_id}${backendTrackedOrder.rider_speed_kmh ? ` (${backendTrackedOrder.rider_speed_kmh.toFixed(0)} km/h)` : ""}`
                          : "Allocating nearest rider..."}
                    </span>
                  </div>

                  {trackedDelay?.isDelayed && (
                    <div className="rounded-[6px] bg-alarm-wash px-3 py-2 text-[13px] text-alarm-text">
                      Delay notice: {trackedDelay.reason} (+
                      {trackedDelay.delayMinutes}m).{" "}
                      {trackedDelay.recoveryAction}
                    </div>
                  )}

                  {activeTrackId && (
                    <div className="flex flex-wrap gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedOrderId(activeTrackId);
                          onClose();
                        }}
                        className="h-9 flex-1 rounded-[6px] border border-rule-dark bg-panel-dark text-[13px] font-medium text-surface hover:border-surface"
                      >
                        Inspect in orders table
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          viewEntityOnMap({
                            type: "order",
                            id: activeTrackId,
                          });
                          onClose();
                        }}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-[6px] bg-pulse text-[13px] font-medium text-ink hover:bg-pulse-deep hover:text-[#F7F9F8]"
                      >
                        <Compass className="h-3.5 w-3.5" />
                        View on 3D city
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-col rounded-[6px] border border-rule-dark bg-track-dark p-4 lg:col-span-6">
                <div className="flex items-center justify-between pb-3">
                  <div>
                    <h3 className="font-display text-[15px] font-semibold text-surface">
                      Delivery corridor route
                    </h3>
                    <p className="text-[13px] text-soft-dark">
                      {connectionMode === "backend"
                        ? "Live backend order-track coordinates"
                        : "Simulated twin corridor · not live GPS"}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[13px] text-teal-text">
                    <MapPin className="h-3.5 w-3.5" />
                    {trackedOrder
                      ? resolveLocalityForPos(
                          trackedOrder.pos,
                          trackedOrder.assignedStoreId,
                        )
                      : selectedPin.zone}
                  </span>
                </div>

                <div className="relative flex flex-1 items-center justify-center rounded-[6px] border border-rule-dark bg-graphite p-3">
                  {(() => {
                    const storePt = trackedStore
                      ? toSvg(trackedStore.pos)
                      : { x: 80, y: 80 };
                    const custPos =
                      backendTrackedOrder?.customer_lat !== null &&
                      backendTrackedOrder?.customer_lat !== undefined &&
                      backendTrackedOrder?.customer_lon !== null &&
                      backendTrackedOrder?.customer_lon !== undefined
                        ? latlonToLocalKm(
                            backendTrackedOrder.customer_lat,
                            backendTrackedOrder.customer_lon,
                          )
                        : trackedOrder?.pos ?? selectedPin.pos;
                    const destPt = toSvg(custPos);
                    const riderPos =
                      backendTrackedOrder?.rider_lat !== null &&
                      backendTrackedOrder?.rider_lat !== undefined &&
                      backendTrackedOrder?.rider_lon !== null &&
                      backendTrackedOrder?.rider_lon !== undefined
                        ? latlonToLocalKm(
                            backendTrackedOrder.rider_lat,
                            backendTrackedOrder.rider_lon,
                          )
                        : trackedRider?.pos;
                    const riderPt = riderPos ? toSvg(riderPos) : storePt;
                    const midPt = { x: destPt.x, y: storePt.y };

                    return (
                      <svg
                        viewBox="0 0 320 170"
                        className="h-60 w-full"
                        role="img"
                        aria-label="Simplified Bengaluru delivery tracking route"
                      >
                        <rect
                          x="0"
                          y="0"
                          width="320"
                          height="170"
                          rx="6"
                          fill="#DCE3DF"
                        />
                        {[40, 85, 130].map((y) => (
                          <line
                            key={`h-${y}`}
                            x1="12"
                            y1={y}
                            x2="308"
                            y2={y}
                            stroke="#BECBC3"
                            strokeWidth="1"
                          />
                        ))}
                        {[64, 128, 192, 256].map((x) => (
                          <line
                            key={`v-${x}`}
                            x1={x}
                            y1="12"
                            x2={x}
                            y2="158"
                            stroke="#BECBC3"
                            strokeWidth="1"
                          />
                        ))}

                        <polyline
                          points={`${storePt.x},${storePt.y} ${midPt.x},${midPt.y} ${destPt.x},${destPt.y}`}
                          fill="none"
                          stroke="#2F7F86"
                          strokeWidth="2.5"
                          strokeDasharray="4 3"
                        />

                        <g transform={`translate(${storePt.x},${storePt.y})`}>
                          <rect
                            x="-7"
                            y="-7"
                            width="14"
                            height="14"
                            rx="3"
                            fill="#12202B"
                            stroke="#F7F9F8"
                            strokeWidth="1.5"
                          />
                          <text
                            x="0"
                            y="-11"
                            textAnchor="middle"
                            fill="#12202B"
                            fontSize="9"
                            fontWeight="600"
                          >
                            {trackedStore?.code ?? "Hub"}
                          </text>
                        </g>

                        <g transform={`translate(${destPt.x},${destPt.y})`}>
                          <circle
                            r="6"
                            fill="#E8A317"
                            stroke="#12202B"
                            strokeWidth="1.5"
                          />
                          <text
                            x="0"
                            y="16"
                            textAnchor="middle"
                            fill="#8C5C00"
                            fontSize="9"
                            fontWeight="600"
                          >
                            Customer pin
                          </text>
                        </g>

                        {(trackedRider || riderPos) && (
                          <g transform={`translate(${riderPt.x},${riderPt.y})`}>
                            <circle
                              r="6"
                              fill="#2F7F86"
                              stroke="#F7F9F8"
                              strokeWidth="1.5"
                            />
                            <text
                              x="0"
                              y="-10"
                              textAnchor="middle"
                              fill="#1F646B"
                              fontSize="9"
                              fontWeight="600"
                            >
                              {trackedRider?.name ??
                                `Rider #${backendTrackedOrder?.rider_id ?? ""}`}
                            </text>
                          </g>
                        )}
                      </svg>
                    );
                  })()}
                </div>

                {trackedOrder?.skuNames && trackedOrder.skuNames.length > 0 && (
                  <div className="mt-3 rounded-[6px] border border-rule-dark bg-panel-dark p-3 text-[13px]">
                    <p className="text-[12px] font-medium text-soft-dark">
                      Basket items ({trackedOrder.itemCount})
                    </p>
                    <p className="mt-1 text-surface">
                      {trackedOrder.skuNames.join(" · ")}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
