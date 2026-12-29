"use client";

import { ResumeJourney } from "@/components/order/ConnectedOrder";

import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Bike,
  ClipboardList,
  Package,
  CircleCheck,
  ArrowRight,
  ChevronRight,
  Clock,
  CloudRain,
  Compass,
  PackageCheck,
  Search,
  ShoppingBag,
  Shuffle,
  X,
} from "lucide-react";
import Link from "next/link";
import { DirectoryTable } from "@/components/ui/DirectoryTable";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  deriveOrderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import type { ActiveOrderState, PolicySnapshot } from "@/services/simulation/types";
import { usePulseOps } from "@/stores/PulseOpsContext";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

type OrderFilterMode =
  | "ALL"
  | "QUEUED_PICK"
  | "PICKING"
  | "READY"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "DELAYED"
  | "DISRUPTED";

const STATUS_LABEL: Record<string, string> = {
  QUEUED_PICK: "In queue",
  PICKING: "Picking",
  PACKED_WAIT: "Ready for pickup",
  ASSIGNED_JIT: "Rider assigned",
  OUT_FOR_DELIVERY: "On the way",
  DELIVERED: "Delivered",
  CANCELLED_STOCKOUT: "Stock-out cancelled",
};

// A completed delivery should not turn late as the live simulation clock advances.
function orderDelay(order: ActiveOrderState, snapshot: PolicySnapshot) {
  const completed = order.status === "DELIVERED" && order.deliveredMin > 0;
  return deriveOrderDelayInfo(order, completed ? { ...snapshot, simMin: order.deliveredMin } : snapshot);
}

function exceptionLabel(order: ActiveOrderState, delay: ReturnType<typeof deriveOrderDelayInfo>) {
  if (delay.isDelayed) return delay.reason;
  if (order.wasFailoverStore) return "Failover routed";
  if (order.wasSubstituted) return "SKU swapped";
  if (order.wasFlexNudged) return "Flex nudge";
  return "On schedule";
}

const PIPELINE_STEPS: Array<{
  filterKey: OrderFilterMode;
  label: string;
  barColor: string;
  icon: typeof Package;
  color: string;
  description: string;
}> = [
  {
    filterKey: "QUEUED_PICK",
    label: "In queue",
    barColor: "bg-orange-500",
    icon: ClipboardList,
    color: "bg-orange-50 border-orange-100 text-orange-800 hover:border-orange-400",
    description: "Awaiting picker",
  },
  {
    filterKey: "PICKING",
    label: "Picking",
    barColor: "bg-pulse",
    icon: ShoppingBag,
    color: "bg-amber-50 border-amber-100 text-amber-800 hover:border-amber-400",
    description: "In dark-store aisles",
  },
  {
    filterKey: "READY",
    label: "Ready for pickup",
    barColor: "bg-rain",
    icon: Package,
    color: "bg-teal-50 border-teal-100 text-teal-800 hover:border-teal-400",
    description: "Awaiting pickup",
  },
  {
    filterKey: "OUT_FOR_DELIVERY",
    label: "On the way",
    barColor: "bg-[#a4406b]",
    icon: Bike,
    color: "bg-[#f8edf1] border-[#f4e1e8] text-[#772748] hover:border-[#bb658b]",
    description: "Last-mile transit",
  },
  {
    filterKey: "DELIVERED",
    label: "Delivered",
    barColor: "bg-ok",
    icon: CircleCheck,
    color: "bg-emerald-50 border-emerald-100 text-emerald-800 hover:border-emerald-400",
    description: "Completed today",
  },
];

export function OrdersModule() {
  const {
    snapshot,
    selectedOrderId,
    setSelectedOrderId,
    selectedLocality,
    setSelectedLocality,
    setSelectedRiderId,
    setSelectedStoreId,
    setActiveSection,
    viewEntityOnMap,
    sessionId,
    runtimeMode,
  } = usePulseOps();

  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<OrderFilterMode>("ALL");
  const [exceptionFilter, setExceptionFilter] = useState("ALL");
  const [storeFilter, setStoreFilter] = useState<string>("ALL");

  function clearFilters() {
    setQuery("");
    setFilterMode("ALL");
    setExceptionFilter("ALL");
    setStoreFilter("ALL");
    setSelectedLocality("All locations");
  }

  const allOrders = useMemo<ActiveOrderState[]>(() => {
    const merged = [...snapshot.activeOrders, ...snapshot.recentDelivered];
    return merged.sort((a, b) => b.placedMin - a.placedMin);
  }, [snapshot.activeOrders, snapshot.recentDelivered]);

  const pipelineMetrics = useMemo(() => {
    const stageOrders: Record<
      "QUEUED_PICK" | "PICKING" | "READY" | "OUT_FOR_DELIVERY" | "DELIVERED",
      ActiveOrderState[]
    > = {
      QUEUED_PICK: [],
      PICKING: [],
      READY: [],
      OUT_FOR_DELIVERY: [],
      DELIVERED: snapshot.recentDelivered,
    };

    let delayedCount = 0;
    let recoveryAdaptedCount = 0;
    let rainTransitCount = 0;

    for (const o of snapshot.activeOrders) {
      if (o.status === "QUEUED_PICK") stageOrders.QUEUED_PICK.push(o);
      else if (o.status === "PICKING") stageOrders.PICKING.push(o);
      else if (o.status === "PACKED_WAIT" || o.status === "ASSIGNED_JIT")
        stageOrders.READY.push(o);
      else if (o.status === "OUT_FOR_DELIVERY") {
        stageOrders.OUT_FOR_DELIVERY.push(o);
        if (snapshot.isRaining) rainTransitCount++;
      }

      if (deriveOrderDelayInfo(o, snapshot).isDelayed) delayedCount++;
      if (o.wasFailoverStore || o.wasSubstituted || o.wasFlexNudged) {
        recoveryAdaptedCount++;
      }
    }

    const counts: Record<OrderFilterMode, number> = {
      ALL: snapshot.activeOrders.length + snapshot.kpis.completedOrders,
      QUEUED_PICK: stageOrders.QUEUED_PICK.length,
      PICKING: stageOrders.PICKING.length,
      READY: stageOrders.READY.length,
      OUT_FOR_DELIVERY: stageOrders.OUT_FOR_DELIVERY.length,
      DELIVERED: snapshot.kpis.completedOrders,
      DELAYED: delayedCount,
      DISRUPTED: recoveryAdaptedCount,
    };

    const inFlightTotal = Math.max(1, snapshot.activeOrders.length);
    return {
      counts,
      stageOrders,
      inFlightTotal,
      delayedCount,
      recoveryAdaptedCount,
      rainTransitCount,
    };
  }, [snapshot]);

  const filteredOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allOrders
      .filter((ord) => {
        const loc = resolveLocalityForPos(ord.pos, ord.assignedStoreId);
        if (selectedLocality !== "All locations" && loc !== selectedLocality)
          return false;
        if (
          storeFilter !== "ALL" &&
          ord.assignedStoreId !== Number(storeFilter)
        ) {
          return false;
        }

        const delay = orderDelay(ord, snapshot);
        const exception = exceptionLabel(ord, delay);
        if (exceptionFilter !== "ALL" && exception !== exceptionFilter) return false;

        if (filterMode === "QUEUED_PICK" && ord.status !== "QUEUED_PICK")
          return false;
        if (filterMode === "PICKING" && ord.status !== "PICKING") return false;
        if (
          filterMode === "READY" &&
          ord.status !== "PACKED_WAIT" &&
          ord.status !== "ASSIGNED_JIT"
        ) {
          return false;
        }
        if (
          filterMode === "OUT_FOR_DELIVERY" &&
          ord.status !== "OUT_FOR_DELIVERY"
        ) {
          return false;
        }
        if (filterMode === "DELIVERED" && ord.status !== "DELIVERED")
          return false;
        if (filterMode === "DELAYED" && !delay.isDelayed) return false;
        if (
          filterMode === "DISRUPTED" &&
          !delay.isDelayed &&
          !ord.wasFailoverStore &&
          !ord.wasSubstituted &&
          !ord.wasFlexNudged
        ) {
          return false;
        }

        if (!q) return true;
        const storeCode = `ds-${ord.assignedStoreId + 1}`;
        return (
          String(ord.id).includes(q) ||
          `#${ord.id}`.includes(q) ||
          loc.toLowerCase().includes(q) ||
          storeCode.includes(q) ||
          ord.status.toLowerCase().includes(q) ||
          exception.toLowerCase().includes(q) ||
          STATUS_LABEL[ord.status]?.toLowerCase().includes(q) ||
          (ord.customerLabel?.toLowerCase().includes(q) ?? false)
        );
      });
  }, [allOrders, query, selectedLocality, storeFilter, filterMode, exceptionFilter, snapshot]);

  const inspectedOrder = useMemo(() => {
    if (selectedOrderId === null) return null;
    const ord = allOrders.find((o) => o.id === selectedOrderId);
    if (!ord) return null;
    const delay = orderDelay(ord, snapshot);
    const store = snapshot.stores.find((s) => s.id === ord.assignedStoreId);
    const rider = ord.riderId !== null
      ? snapshot.riders.find((r) => r.id === ord.riderId)
      : undefined;

    const stageIdx =
      ord.status === "QUEUED_PICK"
        ? 0
        : ord.status === "PICKING"
          ? 1
          : ord.status === "PACKED_WAIT" || ord.status === "ASSIGNED_JIT"
            ? 2
            : ord.status === "OUT_FOR_DELIVERY"
              ? 3
              : 4;

    return {
      ord,
      delay,
      store,
      rider,
      stageIdx,
      locality: resolveLocalityForPos(ord.pos, ord.assignedStoreId),
    };
  }, [selectedOrderId, allOrders, snapshot]);

  return (
    <div className="space-y-4">
      {/* 1. Order-Centric Page Header + Customer Demo CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[13px] text-soft-dark">
            Track picking, dispatch and delivery across the store network.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href={runtimeMode === "HYBRID" && sessionId
              ? `/order?journey=1&session_id=${encodeURIComponent(sessionId)}` : "/order"}
            target="_blank"
            className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-pulse px-4 text-[14px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
          >
            <ShoppingBag className="h-4 w-4" />
            {runtimeMode === "HYBRID" ? "Place order in this simulation" : "Open checkout"}
          </Link>
        </div>
      </div>

      <ResumeJourney role="ops" sessionId={sessionId} />

      {/* 2. Visual Fulfilment Pipeline (Primary Top Process Centrepiece) */}
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: RF_EASE }}
        aria-label="Order fulfilment stages pipeline"
        className="rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-[16px] font-semibold text-surface">
              Fulfilment pipeline
            </h3>
            <p className="text-[13px] text-soft-dark">
              {snapshot.activeOrders.length} active orders in pipeline ·{" "}
              {snapshot.kpis.withinSlaPct.toFixed(1)}% within promised SLA · Click any stage to filter
            </p>
          </div>

          {filterMode !== "ALL" && (
            <button
              type="button"
              onClick={clearFilters}
              className="rounded-[9px] border border-rule-dark bg-track-dark px-3 py-1 text-[12px] font-medium text-surface hover:border-forest"
            >
              Show all orders
            </button>
          )}
        </div>

        {/* Continuous Stage Proportion Bar across Active Pipeline */}
        <div
          className="mb-4 flex h-1.5 overflow-hidden rounded-full bg-track-dark"
          aria-hidden="true"
        >
          {PIPELINE_STEPS.slice(0, 4).map((step) => {
            const c = pipelineMetrics.counts[step.filterKey];
            const pct = (c / pipelineMetrics.inFlightTotal) * 100;
            return (
              <div
                key={step.filterKey}
                className={cn(
                  "h-full transition-[width] duration-500",
                  step.barColor,
                )}
                style={{ width: `${pct}%` }}
                title={`${step.label}: ${c}`}
              />
            );
          })}
        </div>

        {/* Connected 5-Stage Horizontal Process Cards */}
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-5">
          {PIPELINE_STEPS.map((step, idx) => {
            const count = pipelineMetrics.counts[step.filterKey];
            const isSelected = filterMode === step.filterKey;
            const previewList =
              pipelineMetrics.stageOrders[
                step.filterKey as keyof typeof pipelineMetrics.stageOrders
              ]?.slice(0, 2) ?? [];

            return (
              <div key={step.filterKey} className="relative flex items-stretch last:col-span-2 md:last:col-span-1">
                <motion.button
                  type="button"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.22, delay: idx * 0.04, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.985 }}
                  aria-pressed={isSelected}
                  onClick={() =>
                    setFilterMode(isSelected ? "ALL" : step.filterKey)
                  }
                  className={cn(
                    "flex w-full flex-col justify-between rounded-[12px] border p-3.5 text-left transition-all duration-200",
                    isSelected
                      ? "border-forest bg-pulse-wash ring-1 ring-forest"
                      : step.color,
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold md:max-xl:min-h-10">
                        <step.icon size={16} className="shrink-0" aria-hidden="true" />
                        {step.label}
                      </span>
                      <span className="hidden font-mono text-[11px] opacity-70 xl:block">
                        0{idx + 1}
                      </span>
                    </div>

                    <p className="mt-2 font-display text-[31px] font-bold leading-none tabular-nums text-surface">
                      {count.toLocaleString("en-IN")}
                    </p>
                    <p className="mt-1 text-[12px] text-soft-dark">
                      {step.description}
                    </p>
                  </div>

                  {previewList.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1 border-t border-rule-dark/60 pt-2">
                      {previewList.map((ord) => (
                        <span
                          key={ord.id}
                          className="rounded-full bg-panel-dark px-2 py-0.5 text-[11px] font-medium tabular-nums text-surface"
                        >
                          #{ord.id} · DS-{ord.assignedStoreId + 1}
                        </span>
                      ))}
                    </div>
                  )}
                </motion.button>

                {idx < PIPELINE_STEPS.length - 1 && (
                  <ArrowRight
                    className="pointer-events-none absolute top-1/2 -right-2 z-10 hidden h-3.5 w-3.5 -translate-y-1/2 text-soft-dark md:block"
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      </motion.section>

      {/* 3. Exceptions & Disruption Strip (Muted Mint / Terracotta highlight) */}
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.08, ease: RF_EASE }}
        aria-label="Order exceptions and disruption summary"
        className="rounded-[14px]"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <button
            type="button"
            onClick={() =>
              setFilterMode(filterMode === "DELAYED" ? "ALL" : "DELAYED")
            }
            className={cn(
              "flex items-center justify-between gap-3 rounded-[10px] border p-3.5 text-left transition-colors",
              filterMode === "DELAYED"
                ? "border-alarm bg-alarm-wash"
                : "border-rule-dark/80 bg-panel-dark/90 hover:bg-panel-dark",
            )}
          >
            <div>
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-alarm-text">
                <AlertTriangle className="h-3.5 w-3.5" />
                Delayed / SLA risk
              </span>
              <p className="mt-1 text-[13px] text-soft-dark">
                Orders exceeding promised arrival window
              </p>
            </div>
            <span className="font-display text-[26px] font-semibold leading-none tabular-nums text-alarm-text">
              {pipelineMetrics.delayedCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              setFilterMode(filterMode === "DISRUPTED" ? "ALL" : "DISRUPTED")
            }
            className={cn(
              "flex items-center justify-between gap-3 rounded-[10px] border p-3.5 text-left transition-colors",
              filterMode === "DISRUPTED"
                ? "border-forest bg-pulse-wash"
                : "border-rule-dark/80 bg-panel-dark/90 hover:bg-panel-dark",
            )}
          >
            <div>
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-amber-text">
                <Shuffle className="h-3.5 w-3.5" />
                Stock-out / failover recovered
              </span>
              <p className="mt-1 text-[13px] text-soft-dark">
                Auto item swaps, hub failovers, or flex nudges
              </p>
            </div>
            <span className="font-display text-[26px] font-semibold leading-none tabular-nums text-surface">
              {pipelineMetrics.recoveryAdaptedCount}
            </span>
          </button>

          <div className="flex items-center justify-between gap-3 rounded-[10px] border border-rule-dark/80 bg-panel-dark/90 p-3.5">
            <div>
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-teal-text">
                <CloudRain className="h-3.5 w-3.5" />
                Weather corridor status
              </span>
              <p className="mt-1 text-[13px] text-soft-dark">
                {snapshot.isRaining
                  ? `${pipelineMetrics.rainTransitCount} in-transit under 16 km/h monsoon cap`
                  : `Dry corridors active · ${snapshot.kpis.avgDeliveryMin.toFixed(1)}m avg`}
              </p>
            </div>
            <span
              className={cn(
                "rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                snapshot.isRaining
                  ? "bg-rain-wash text-teal-text"
                  : "bg-ok-wash text-ok-text",
              )}
            >
              {snapshot.isRaining ? "Monsoon" : "Clear"}
            </span>
          </div>
        </div>
      </motion.section>

      {/* 4. Order Directory Table & 5. Order Detail Drawer */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.12, ease: RF_EASE }}
        className="grid grid-cols-1 gap-4 xl:grid-cols-12"
      >
        <div
          className={cn(
            "overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
            inspectedOrder ? "xl:col-span-8" : "xl:col-span-12",
          )}
        >
          {/* Compact Inline Search & Catchment Controls inside Directory Header */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-rule-dark px-4 py-3">
            <div className="flex items-center gap-2">
              <h3 className="font-display text-[15px] font-semibold text-surface">
                Order directory
              </h3>
              <span className="rounded-full bg-track-dark px-2.5 py-0.5 text-[12px] font-medium tabular-nums text-soft-dark">
                {filteredOrders.length} {filteredOrders.length === 1 ? "match" : "matches"}
              </span>
            </div>

            <div className="flex w-full flex-wrap items-center gap-2 [&>select]:max-w-full [&>select]:grow">
              <div className="relative min-w-[180px] flex-1 basis-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-soft-dark" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Order #, store, exception..."
                  aria-label="Filter orders directory"
                  className="h-8 w-full rounded-[8px] border border-rule-dark bg-track-dark pr-2.5 pl-8 text-[13px] text-surface placeholder:text-soft-dark focus:border-surface focus:outline-none"
                />
              </div>

              <select
                aria-label="Filter orders by exception status"
                value={exceptionFilter}
                onChange={(e) => setExceptionFilter(e.target.value)}
                className="h-8 max-w-full rounded-lg border border-rule-dark bg-track-dark px-2.5 text-xs"
              >
                <option value="ALL">All exception statuses</option>
                {["On schedule", "Traffic congestion", "Weather slowdown", "Weather slowdown + store failover",
                  "Store pickup delay", "Store pickup / stock-out failover", "Batching-related delay",
                  "Rider unavailable", "Failover routed", "SKU swapped", "Flex nudge"].map(reason =>
                  <option key={reason}>{reason}</option>
                )}
              </select>
              <select
                aria-label="Filter orders by stage"
                value={filterMode}
                onChange={(e) => setFilterMode(e.target.value as OrderFilterMode)}
                className="h-8 rounded-lg border border-rule-dark bg-track-dark px-2.5 text-xs"
              >
                <option value="ALL">All stages</option>
                {PIPELINE_STEPS.map(step => (
                  <option key={step.filterKey} value={step.filterKey}>
                    {step.filterKey === "READY" ? "Ready / assigned" : step.label}
                  </option>
                ))}
                <option value="DELAYED">Delayed / SLA risk</option>
                <option value="DISRUPTED">Disruptions</option>
              </select>
              <select
                aria-label="Filter orders by locality"
                value={selectedLocality}
                onChange={(e) => setSelectedLocality(e.target.value)}
                className="h-8 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] text-surface focus:outline-none"
              >
                {LOCALITY_FILTERS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter orders by dark store"
                value={storeFilter}
                onChange={(e) => setStoreFilter(e.target.value)}
                className="h-8 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] text-surface focus:outline-none"
              >
                <option value="ALL">All dark stores</option>
                {snapshot.stores.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
              <button type="button" onClick={clearFilters} className="h-8 px-2 text-xs font-semibold text-teal-text hover:underline">
                Clear filters
              </button>
            </div>
          </div>

          <DirectoryTable
            key={JSON.stringify([sessionId, query, selectedLocality, storeFilter, filterMode, exceptionFilter])}
            label="Orders"
            columns={["Order", "Stage", "Dark store", "Basket", "Rider", "Time / SLA", "Exception status", "Details"]}
            rows={filteredOrders}
          >
            {(ord) => {
              const delay = orderDelay(ord, snapshot);
              const store = snapshot.stores.find(
                (s) => s.id === ord.assignedStoreId,
              );
              const rider = ord.riderId !== null
                ? snapshot.riders.find((r) => r.id === ord.riderId)
                : undefined;
              const loc = resolveLocalityForPos(
                ord.pos,
                ord.assignedStoreId,
              );
              const selected = selectedOrderId === ord.id;

              return (
                <tr
                  key={ord.id}
                  onClick={() => setSelectedOrderId(ord.id)}
                  className={cn(
                    "cursor-pointer transition-colors hover:bg-mint/40",
                    selected ? "bg-mint/60 shadow-[inset_3px_0_0_#E5AD48]" : "even:bg-track-dark/50",
                  )}
                >
                  <td className="px-4 py-2.5 font-semibold tabular-nums text-surface">
                    #{ord.id}
                    {ord.isCustomerInjected && (
                      <span className="ml-1.5 rounded-full bg-pulse-wash px-2 py-0.5 text-[11px] font-medium text-amber-text">
                        Demo
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                        ord.status === "DELIVERED" ? TELEMETRY_TONE_BADGE.healthy
                          : ord.status === "OUT_FOR_DELIVERY" ? "bg-[#f8edf1] text-[#772748]"
                          : ord.status === "PICKING" ? "bg-amber-50 text-amber-800"
                          : ord.status === "QUEUED_PICK" ? "bg-orange-50 text-orange-800"
                          : ord.status === "CANCELLED_STOCKOUT" ? TELEMETRY_TONE_BADGE.critical
                          : "bg-teal-50 text-teal-800",
                      )}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-current" />
                      {STATUS_LABEL[ord.status] ?? ord.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="font-medium text-surface">
                      {store?.code ?? `DS-${ord.assignedStoreId + 1}`}
                    </span>
                    <span className="block text-[12px] text-soft-dark">
                      {loc}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 tabular-nums text-soft-dark">
                    <span className="font-medium text-surface">₹{ord.basketValueInr.toFixed(2)}</span>
                    <span className="block text-xs">{ord.itemCount} {ord.itemCount === 1 ? "item" : "items"}</span>
                  </td>
                  <td className="px-4 py-2.5 tabular-nums text-surface">
                    {rider?.name ?? "Queued"}
                  </td>
                  <td className="px-4 py-2.5 tabular-nums text-surface">
                    {ord.status === "DELIVERED"
                      ? `${(ord.deliveredMin - ord.placedMin).toFixed(1)} min actual`
                      : `${ord.predictedEtaMin.toFixed(1)} min ETA`}
                    <span className="block text-xs text-soft-dark">SLA {ord.promisedSlaMin} min</span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={cn("font-medium", delay.isDelayed ? "text-alarm-text" :
                      ord.wasFailoverStore || ord.wasSubstituted || ord.wasFlexNudged ? "text-teal-text" : "text-ok-text")}>
                      {exceptionLabel(ord, delay)}
                      {delay.isDelayed && <span className="block text-xs">+{delay.delayMinutes} min</span>}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedOrderId(ord.id);
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-surface hover:border-forest"
                    >
                      Inspect
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              );
            }}
          </DirectoryTable>
        </div>

        {/* 5. Order Detail Drawer */}
        <AnimatePresence mode="wait">
          {inspectedOrder && (
            <motion.aside
              key={`order-drawer-${inspectedOrder.ord.id}`}
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 10 }}
              transition={{ duration: 0.22, ease: RF_EASE }}
              className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_8px_24px_rgba(25,44,38,0.06)] xl:col-span-4"
            >
            <div className="flex items-start justify-between border-b border-rule-dark pb-3">
              <div>
                <span className="text-[12px] font-medium text-amber-text">
                  Order timeline &amp; exception detail
                </span>
                <h3 className="font-display text-[20px] font-semibold tabular-nums text-surface">
                  Order #{inspectedOrder.ord.id}
                </h3>
                <p className="text-[13px] text-soft-dark">
                  {inspectedOrder.locality} · ₹
                  {inspectedOrder.ord.basketValueInr} (
                  {inspectedOrder.ord.itemCount} items)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrderId(null)}
                aria-label="Close order drawer"
                className="flex h-8 w-8 items-center justify-center rounded-[8px] text-soft-dark hover:bg-track-dark hover:text-surface"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Stage Progress Stepper */}
            <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5">
              <p className="mb-2.5 flex items-center gap-1.5 text-[12px] font-medium text-soft-dark">
                <PackageCheck className="h-3.5 w-3.5 text-teal-text" />
                Order stage progression
              </p>
              <div className="grid grid-cols-5 gap-1">
                {PIPELINE_STEPS.map((st, i) => {
                  const done = i <= inspectedOrder.stageIdx;
                  return (
                    <div key={st.filterKey} className="space-y-1">
                      <div
                        className={cn(
                          "h-1.5 rounded-full",
                          done ? "bg-forest" : "bg-void",
                        )}
                      />
                      <span
                        className={cn(
                          "block truncate text-[10px]",
                          i === inspectedOrder.stageIdx
                            ? "font-semibold text-surface"
                            : "text-soft-dark",
                        )}
                      >
                        {st.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <dl className="space-y-2 rounded-[10px] border border-rule-dark bg-track-dark p-3.5 text-[13px]">
              <div className="flex justify-between">
                <dt className="text-soft-dark">Current stage</dt>
                <dd className="font-semibold text-surface">
                  {STATUS_LABEL[inspectedOrder.ord.status] ??
                    inspectedOrder.ord.status}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-soft-dark">Assigned dark store</dt>
                <dd>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedStoreId(inspectedOrder.ord.assignedStoreId);
                      setActiveSection("dark-stores");
                    }}
                    className="font-medium text-amber-text hover:underline"
                  >
                    {inspectedOrder.store
                      ? `${inspectedOrder.store.code} · ${inspectedOrder.store.name}`
                      : `DS-${inspectedOrder.ord.assignedStoreId + 1}`}
                  </button>
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-soft-dark">Assigned rider</dt>
                <dd>
                  {inspectedOrder.rider ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRiderId(inspectedOrder.rider!.id);
                        setActiveSection("riders");
                      }}
                      className="font-medium text-teal-text hover:underline"
                    >
                      {inspectedOrder.rider.name} (
                      {inspectedOrder.rider.status
                        .replaceAll("_", " ")
                        .toLowerCase()}
                      )
                    </button>
                  ) : (
                    <span className="text-soft-dark">Awaiting assignment</span>
                  )}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-soft-dark">Original SLA target</dt>
                <dd className="tabular-nums text-surface">
                  {inspectedOrder.ord.promisedSlaMin} min
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-soft-dark">Projected delivery</dt>
                <dd
                  className={cn(
                    "font-semibold tabular-nums",
                    inspectedOrder.delay.isDelayed
                      ? "text-alarm-text"
                      : "text-ok-text",
                  )}
                >
                  {(
                    inspectedOrder.ord.predictedEtaMin +
                    inspectedOrder.delay.delayMinutes
                  ).toFixed(1)}{" "}
                  min
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5 rounded-[10px] border border-rule-dark bg-mint/70 p-3.5 text-[13px]">
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-surface">
                <Clock className="h-3.5 w-3.5 text-teal-text" />
                Delay &amp; recovery note
              </p>
              <p className="font-semibold text-surface">
                {inspectedOrder.delay.reason}
              </p>
              <p className="leading-relaxed text-soft-dark">
                {inspectedOrder.delay.explanation}
              </p>
              <p className="pt-1 text-teal-text">
                Action: {inspectedOrder.delay.recoveryAction}
              </p>
            </div>

            {/* Secondary Map Context Link inside Drawer */}
            <button
              type="button"
              onClick={() =>
                viewEntityOnMap({ type: "order", id: inspectedOrder.ord.id })
              }
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-[9px] border border-rule-dark bg-track-dark text-[13px] font-medium text-surface transition-colors hover:border-forest active:scale-[0.99]"
            >
              <Compass className="h-3.5 w-3.5 text-teal-text" />
              View route on Street Map
            </button>
          </motion.aside>
          )}
        </AnimatePresence>
      </motion.div>

    </div>
  );
}
