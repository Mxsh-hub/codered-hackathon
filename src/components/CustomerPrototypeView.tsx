import {
  ArrowRight,
  CheckCircle2,
  Clock,
  CloudRain,
  MapPin,
  Minus,
  PackageX,
  Plus,
  ShoppingBag,
} from 'lucide-react';
import { useState } from 'react';
import { CUSTOMER_PRESET_PINS, SKU_CATALOG } from '../sim/scenarios';
import type {
  ActiveOrderState,
  DecomposedETA,
  DualWorldSnapshot,
  LiveOverrides,
} from '../sim/types';

interface CustomerPrototypeViewProps {
  snapshot: DualWorldSnapshot;
  overrides: LiveOverrides;
  onToggleOverride: (key: keyof LiveOverrides) => void;
  estimateETA: (params: {
    pos: { x: number; z: number };
    itemCount: number;
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
  }) => DecomposedETA;
  onPlaceOrder: (params: {
    pos: { x: number; z: number };
    label: string;
    itemCount: number;
    basketValueInr: number;
    skuNames: string[];
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
  }) => ActiveOrderState;
  trackedOrders: ActiveOrderState[];
  onTrackOn3DMap: (storeId: number) => void;
}

const ORDER_STEPS = [
  { key: 'QUEUED_PICK', label: 'Order Placed' },
  { key: 'PICKING', label: 'Dark-Store Picking' },
  { key: 'ASSIGNED_JIT', label: 'JIT Rider Sync' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
] as const;

function stepIndexForStatus(status: ActiveOrderState['status']): number {
  switch (status) {
    case 'QUEUED_PICK':
      return 0;
    case 'PICKING':
    case 'PACKED_WAIT':
      return 1;
    case 'ASSIGNED_JIT':
      return 2;
    case 'OUT_FOR_DELIVERY':
      return 3;
    case 'DELIVERED':
      return 4;
    default:
      return 0;
  }
}

export function CustomerPrototypeView({
  snapshot,
  overrides,
  onToggleOverride,
  estimateETA,
  onPlaceOrder,
  trackedOrders,
  onTrackOn3DMap,
}: CustomerPrototypeViewProps) {
  const [selectedPinId, setSelectedPinId] = useState(CUSTOMER_PRESET_PINS[0].id);
  const [cart, setCart] = useState<Record<string, number>>({
    'sku-milk': 1,
    'sku-eggs': 1,
    'sku-bread': 1,
    'sku-onions': 1,
  });
  const [acceptSub, setAcceptSub] = useState(true);
  const [acceptFlex, setAcceptFlex] = useState(false);

  const pin = CUSTOMER_PRESET_PINS.find((p) => p.id === selectedPinId) ?? CUSTOMER_PRESET_PINS[0];

  const cartItems = SKU_CATALOG.filter((s) => (cart[s.id] ?? 0) > 0);
  const totalItemCount = cartItems.reduce((sum, s) => sum + (cart[s.id] ?? 0), 0);
  const hasHighVelSku = cartItems.some((s) => s.isHighVelocity);
  const subtotalInr = cartItems.reduce((sum, s) => {
    const qty = cart[s.id] ?? 0;
    const price =
      acceptSub && s.isHighVelocity && s.substitutePriceInr && snapshot.pulse.stockoutStoreId === 0
        ? s.substitutePriceInr
        : s.priceInr;
    return sum + price * qty;
  }, 0);

  const eta = estimateETA({
    pos: pin.pos,
    itemCount: Math.max(1, totalItemCount),
    hasHighVelSku,
    acceptSubstitution: acceptSub,
    acceptFlexSlot: acceptFlex,
    isGatedSociety: pin.isGatedSociety,
  });

  const flexDiscount = eta.flexNudgeAvailable && acceptFlex ? 10 : 0;
  const finalTotalInr = Math.max(0, subtotalInr - flexDiscount);

  const updateQty = (id: string, delta: number) => {
    setCart((prev) => {
      const next = Math.max(0, (prev[id] ?? 0) + delta);
      return { ...prev, [id]: next };
    });
  };

  const handleCheckout = () => {
    if (totalItemCount === 0) return;
    const skuNames = cartItems.map((s) =>
      eta.stockoutDetected && acceptSub && s.substituteName ? s.substituteName : s.name,
    );
    onPlaceOrder({
      pos: pin.pos,
      label: pin.label,
      itemCount: totalItemCount,
      basketValueInr: finalTotalInr,
      skuNames,
      hasHighVelSku,
      acceptSubstitution: acceptSub,
      acceptFlexSlot: eta.flexNudgeAvailable && acceptFlex,
      isGatedSociety: pin.isGatedSociety,
    });
  };

  // Sync tracked orders against live simulation state
  const liveTracked = trackedOrders.map((orig) => {
    const activeMatch = snapshot.pulse.activeOrders.find((o) => o.id === orig.id);
    if (activeMatch) return activeMatch;
    const deliveredMatch = snapshot.pulse.recentDelivered.find((o) => o.id === orig.id);
    if (deliveredMatch) return deliveredMatch;
    return orig;
  });

  const etaParts = [
    { label: 'Store Pick Queue', min: eta.pickQueueMin, color: 'bg-indigo-400' },
    { label: 'Pick & Pack (Batch-Cohesive)', min: eta.pickPackMin, color: 'bg-sky-400' },
    { label: 'JIT Rider Sync & Detour', min: eta.riderSyncMin, color: 'bg-amber-400' },
    { label: 'Weather-Adjusted Road Transit', min: eta.transitMin, color: 'bg-emerald-400' },
    { label: 'Society Gate / Handover', min: eta.handoverMin, color: 'bg-slate-400' },
  ];

  const effectiveRain = overrides.forceRain !== null ? overrides.forceRain : snapshot.pulse.isRaining;
  const effectiveStockout =
    overrides.forceStockoutDS1 !== null
      ? overrides.forceStockoutDS1
      : snapshot.pulse.stockoutStoreId !== null;

  return (
    <div className="mx-auto max-w-[1280px] space-y-6 px-6 py-8">
      {/* Page Header & Live Environment Test Toggles */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <div className="text-xs font-medium text-sky-400">
            Live Customer Ordering Prototype · Synced to {snapshot.clock} ({snapshot.scenarioId})
          </div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-50">
            Checkout Experience, Honest ETAs &amp; Disruption Recovery
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Orders placed here inject directly into the live 3D Bengaluru PULSE simulation with real-time store routing, substitutions, and slot nudges.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleOverride('forceRain')}
            aria-pressed={effectiveRain}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              effectiveRain
                ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                : 'border-slate-700 bg-[#101827] text-slate-300 hover:border-slate-500'
            }`}
          >
            <CloudRain className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{effectiveRain ? 'Monsoon Rain: ON' : 'Simulate Rain'}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleOverride('forceStockoutDS1')}
            aria-pressed={effectiveStockout}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              effectiveStockout
                ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                : 'border-slate-700 bg-[#101827] text-slate-300 hover:border-slate-500'
            }`}
          >
            <PackageX className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{effectiveStockout ? 'DS-1 Stock-Out: ON' : 'Simulate DS-1 Stock-Out'}</span>
          </button>
        </div>
      </div>

      {/* Balanced 2-Column Split */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
        {/* Left Column: Customer Ordering Workbench */}
        <section className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#101827] p-5 lg:col-span-6">
          <div className="space-y-5">
            {/* Delivery Pin Selector */}
            <div>
              <label
                htmlFor="delivery-pin-select"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
              >
                <MapPin className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                <span>Delivery Address (SE Bengaluru)</span>
              </label>
              <select
                id="delivery-pin-select"
                value={selectedPinId}
                onChange={(e) => setSelectedPinId(e.target.value)}
                className="mt-2 w-full rounded-md border border-slate-700 bg-[#090f1a] px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                {CUSTOMER_PRESET_PINS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} {p.isGatedSociety ? '(Gated Society)' : '(Independent)'}
                  </option>
                ))}
              </select>
            </div>

            {/* Live Catalog Grid */}
            <div>
              <div className="flex items-baseline justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Live Dark-Store Essentials Catalog
                </h2>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {totalItemCount} items · ₹{subtotalInr}
                </span>
              </div>

              <div className="mt-2 divide-y divide-slate-800/70 border-t border-slate-800">
                {SKU_CATALOG.slice(0, 7).map((sku) => {
                  const qty = cart[sku.id] ?? 0;
                  const outAtHome = eta.stockoutDetected && sku.isHighVelocity;
                  return (
                    <div key={sku.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-slate-100">
                          {sku.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          <span>{sku.weightLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-300 tabular-nums">₹{sku.priceInr}</span>
                          {outAtHome && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-rose-400">
                                DS-1 Out of Stock
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          aria-label={`Remove one ${sku.name}`}
                          onClick={() => updateQty(sku.id, -1)}
                          className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#101827] text-slate-300 hover:border-slate-500 hover:text-white"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-6 text-center font-mono text-xs font-semibold text-slate-100 tabular-nums">
                          {qty}
                        </span>
                        <button
                          type="button"
                          aria-label={`Add one ${sku.name}`}
                          onClick={() => updateQty(sku.id, 1)}
                          className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#101827] text-slate-300 hover:border-slate-500 hover:text-white"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Smart Stock-Out Recovery Choice */}
            {eta.stockoutDetected && (
              <div className="rounded-md border border-rose-500/35 bg-rose-500/10 p-3.5">
                <div className="text-xs font-semibold text-rose-200">
                  Stock-Out Recovery Triggered at DS-1 Koramangala
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  High-velocity dairy/bakery items are depleted locally. Choose instant same-tier substitution or seamless failover to DS-2 HSR Layout:
                </p>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setAcceptSub(true)}
                    className={`rounded-md border px-3 py-2 text-left text-xs transition-colors ${
                      acceptSub
                        ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-100'
                        : 'border-slate-700 bg-[#0b111d] text-slate-300'
                    }`}
                  >
                    <div className="font-semibold">Accept Smart Swap</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Nandini / Eggoz equivalent · Fastest from DS-1
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAcceptSub(false)}
                    className={`rounded-md border px-3 py-2 text-left text-xs transition-colors ${
                      !acceptSub
                        ? 'border-sky-400/70 bg-sky-500/15 text-sky-100'
                        : 'border-slate-700 bg-[#0b111d] text-slate-300'
                    }`}
                  >
                    <div className="font-semibold">Keep Exact Brands</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Auto-failover to DS-2 HSR Layout
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* Flexible Slot Demand-Shaping Nudge */}
            {eta.flexNudgeAvailable && (
              <div className="rounded-md border border-amber-500/35 bg-amber-500/10 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-amber-200">
                      Peak / Rain Saver Slot Available (Save ₹10)
                    </div>
                    <p className="mt-0.5 text-xs text-slate-300">
                      Choose a +6 min flexible window so PULSE can batch your delivery with nearby neighbors and protect rider safety.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={acceptFlex}
                    onClick={() => setAcceptFlex(!acceptFlex)}
                    className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      acceptFlex
                        ? 'border-amber-400 bg-amber-400 text-slate-950'
                        : 'border-amber-400/40 bg-[#0b111d] text-amber-200 hover:border-amber-400'
                    }`}
                  >
                    {acceptFlex ? 'Saved ₹10' : 'Select Saver'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Checkout Submit Bar */}
          <div className="mt-6 flex items-center justify-between gap-4 border-t border-slate-800 pt-4">
            <div>
              <div className="text-xs text-slate-400">
                Est. Arrival ({eta.assignedStoreName})
              </div>
              <div className="font-mono text-lg font-semibold text-slate-50 tabular-nums">
                {eta.totalMin.toFixed(0)} mins{' '}
                <span className="text-xs font-normal text-slate-400">
                  ({eta.lowMin}–{eta.highMin} min window)
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={totalItemCount === 0}
              onClick={handleCheckout}
              className="flex items-center gap-2 rounded-md bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              <span>Place Order · ₹{finalTotalInr}</span>
            </button>
          </div>
        </section>

        {/* Right Column: Decomposed Physics-Informed ETA + Live Order Tracker */}
        <div className="flex flex-col gap-6 lg:col-span-6">
          {/* Decomposed ETA Breakdown */}
          <section className="rounded-lg border border-slate-800 bg-[#101827] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Physics-Informed Decomposed ETA Engine
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Routed to <span className="text-slate-200">{eta.assignedStoreName}</span> · Live queue &amp; weather calibrated
                </p>
              </div>
              <div className="text-right font-mono tabular-nums">
                <div className="text-2xl font-semibold text-sky-300">
                  {eta.totalMin.toFixed(1)}m
                </div>
                <div className="text-[11px] text-slate-400">
                  80% CI: {eta.lowMin}–{eta.highMin}m
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              {etaParts.map((part) => {
                const pct = Math.min(100, (part.min / Math.max(1, eta.totalMin)) * 100);
                return (
                  <div key={part.label}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300">{part.label}</span>
                      <span className="font-mono font-medium text-slate-200 tabular-nums">
                        {part.min.toFixed(2)} min
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full ${part.color}`}
                        style={{ width: `${Math.max(3, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}

              <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-xs">
                <span className="text-slate-400">Online EWMA Congestion Residual</span>
                <span className="font-mono text-slate-300 tabular-nums">
                  {eta.residualAdjustMin >= 0 ? '+' : ''}
                  {eta.residualAdjustMin.toFixed(2)} min
                </span>
              </div>
            </div>
          </section>

          {/* Live Order Lifecycle Tracker */}
          <section className="flex-1 rounded-lg border border-slate-800 bg-[#101827] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Live Injected Order Journey
              </h2>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {liveTracked.length} order{liveTracked.length === 1 ? '' : 's'} placed
              </span>
            </div>

            {liveTracked.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <Clock className="h-8 w-8 text-slate-600" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium text-slate-300">
                  No live test orders placed yet
                </p>
                <p className="mt-1 max-w-sm text-xs text-slate-500">
                  Configure your basket on the left and click Place Order to inject a real order into the active 3D Bengaluru simulation.
                </p>
              </div>
            ) : (
              <div className="mt-2 divide-y divide-slate-800/80">
                {liveTracked.slice(0, 4).map((ord) => {
                  const activeStep = stepIndexForStatus(ord.status);
                  const elapsed = Math.max(0, snapshot.simMin - ord.placedMin);
                  return (
                    <div
                      key={ord.id}
                      className="py-4 first:pt-2 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                            Order #{ord.id} · DS-{ord.assignedStoreId + 1}
                            {ord.batchSize > 1 ? ` · Micro-Batched (${ord.batchSize}x)` : ''}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-400">
                            {ord.customerLabel ?? 'Bengaluru Customer'} · ETA {ord.predictedEtaMin.toFixed(1)}m · Elapsed {elapsed.toFixed(1)}m
                            {ord.wasSubstituted ? ' · Smart Swap' : ''}
                            {ord.wasFailoverStore ? ' · Failover Store' : ''}
                            {ord.wasFlexNudged ? ' · Saver +6m' : ''}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => onTrackOn3DMap(ord.assignedStoreId)}
                          className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/20 whitespace-nowrap shrink-0"
                        >
                          <span>Track in 3D</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>

                      {/* 5-Stage Progress Stepper */}
                      <div className="mt-4 grid grid-cols-5 gap-1.5">
                        {ORDER_STEPS.map((st, idx) => {
                          const done = idx <= activeStep;
                          return (
                            <div key={st.key} className="space-y-1.5">
                              <div
                                className={`h-1.5 w-full rounded-full ${
                                  done
                                    ? ord.status === 'DELIVERED'
                                      ? 'bg-emerald-400'
                                      : 'bg-sky-400'
                                    : 'bg-slate-800'
                                }`}
                              />
                              <div
                                className={`text-[10px] leading-tight ${
                                  done ? 'font-medium text-slate-200' : 'text-slate-500'
                                }`}
                              >
                                {st.label}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {ord.status === 'DELIVERED' && (
                        <div className="mt-3 flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            Delivered in {(ord.deliveredMin - ord.placedMin).toFixed(1)} min (Promised SLA: {ord.promisedSlaMin.toFixed(0)} min)
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
