"use client";

import { useMemo, useState } from "react";
import { Compass, Filter, Search, ShoppingBag, X } from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  deriveOrderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import type { ActiveOrderState } from "@/services/simulation/types";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { CustomerOrderDemoModal } from "@/components/customer/CustomerOrderDemoModal";

type OrderFilterMode =
  | "ALL"
  | "ACTIVE"
  | "PENDING"
  | "DELAYED"
  | "DELIVERED"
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
    lastCustomerOrderId,
  } = usePulseOps();

  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<OrderFilterMode>("ALL");
  const [storeFilter, setStoreFilter] = useState<string>("ALL");
  const [demoModalOpen, setDemoModalOpen] = useState(false);

  const allOrders = useMemo<ActiveOrderState[]>(() => {
    const merged = [...snapshot.activeOrders, ...snapshot.recentDelivered];
    return merged.sort((a, b) => b.placedMin - a.placedMin);
  }, [snapshot.activeOrders, snapshot.recentDelivered]);

  const pipelineCounts = useMemo(() => {
    let queued = 0;
    let picking = 0;
    let ready = 0;
    let outForDelivery = 0;
    const delivered = snapshot.kpis.completedOrders;
    let delayed = 0;

    for (const o of snapshot.activeOrders) {
      if (o.status === "QUEUED_PICK") queued++;
      else if (o.status === "PICKING") picking++;
      else if (o.status === "PACKED_WAIT" || o.status === "ASSIGNED_JIT")
        ready++;
      else if (o.status === "OUT_FOR_DELIVERY") outForDelivery++;
      if (deriveOrderDelayInfo(o, snapshot).isDelayed) delayed++;
    }

    return { queued, picking, ready, outForDelivery, delivered, delayed };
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

        const delay = deriveOrderDelayInfo(ord, snapshot);

        if (filterMode === "ACTIVE" && ord.status === "DELIVERED") return false;
        if (
          filterMode === "PENDING" &&
          ord.status !== "QUEUED_PICK" &&
          ord.status !== "PICKING" &&
          ord.status !== "PACKED_WAIT"
        ) {
          return false;
        }
        if (filterMode === "DELAYED" && !delay.isDelayed) return false;
        if (filterMode === "DELIVERED" && ord.status !== "DELIVERED")
          return false;
        if (
          filterMode === "DISRUPTED" &&
          !delay.isDelayed &&
          !ord.wasFailoverStore &&
          !ord.wasSubstituted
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
          (ord.customerLabel?.toLowerCase().includes(q) ?? false)
        );
      })
      .slice(0, 60);
  }, [allOrders, query, selectedLocality, storeFilter, filterMode, snapshot]);

  const inspectedOrder = useMemo(() => {
    if (selectedOrderId === null) return null;
    const ord = allOrders.find((o) => o.id === selectedOrderId);
    if (!ord) return null;
    const delay = deriveOrderDelayInfo(ord, snapshot);
    const store = snapshot.stores.find((s) => s.id === ord.assignedStoreId);
    const rider = ord.riderId
      ? snapshot.riders.find((r) => r.id === ord.riderId)
      : undefined;
    return {
      ord,
      delay,
      store,
      rider,
      locality: resolveLocalityForPos(ord.pos, ord.assignedStoreId),
    };
  }, [selectedOrderId, allOrders, snapshot]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-[20px] font-semibold text-surface">
            Fulfillment pipeline &amp; order directory
          </h2>
          <p className="text-[13px] text-soft-dark">
            Live synchronization across picking queues, dispatch batching, and corridor exceptions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setDemoModalOpen(true)}
          className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-pulse px-4 text-[14px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
        >
          <ShoppingBag className="h-4 w-4" />
          {lastCustomerOrderId
            ? `Customer demo (track #${lastCustomerOrderId})`
            : "Place customer demo order"}
        </button>
      </div>

      {/* Muted Mint Unified Pipeline Summary */}
      <div className="rounded-[14px] border border-rule-dark bg-mint p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            {
              label: "In queue",
              value: pipelineCounts.queued,
              tone: "text-surface",
              filter: "PENDING" as OrderFilterMode,
            },
            {
              label: "Picking",
              value: pipelineCounts.picking,
              tone: "text-surface",
              filter: "PENDING" as OrderFilterMode,
            },
            {
              label: "Ready for pickup",
              value: pipelineCounts.ready,
              tone: "text-teal-text",
              filter: "ACTIVE" as OrderFilterMode,
            },
            {
              label: "On the way",
              value: pipelineCounts.outForDelivery,
              tone: "text-amber-text",
              filter: "ACTIVE" as OrderFilterMode,
            },
            {
              label: "Delivered today",
              value: pipelineCounts.delivered.toLocaleString("en-IN"),
              tone: "text-ok-text",
              filter: "DELIVERED" as OrderFilterMode,
            },
            {
              label: "Delayed / at risk",
              value: pipelineCounts.delayed,
              tone:
                pipelineCounts.delayed > 0
                  ? "text-alarm-text"
                  : "text-ok-text",
              filter: "DELAYED" as OrderFilterMode,
            },
          ].map((stage) => (
            <button
              key={stage.label}
              type="button"
              onClick={() => setFilterMode(stage.filter)}
              className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-3.5 text-left transition-colors hover:bg-panel-dark"
            >
              <p className="text-[12px] text-soft-dark">{stage.label}</p>
              <p
                className={cn(
                  "mt-1 font-display text-[24px] font-semibold leading-none tabular-nums",
                  stage.tone,
                )}
              >
                {stage.value}
              </p>
            </button>
          ))}
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-[14px] border border-rule-dark bg-panel-dark p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-soft-dark" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by order ID, locality, store..."
            aria-label="Filter orders table"
            className="h-9 w-full rounded-[9px] border border-rule-dark bg-track-dark pr-3 pl-8 text-[13px] text-surface placeholder:text-soft-dark focus:border-surface focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
          <Filter className="h-3.5 w-3.5 text-soft-dark" />
          {(
            [
              ["ALL", "All"],
              ["ACTIVE", "Active"],
              ["PENDING", "Pending"],
              ["DELAYED", "Delayed"],
              ["DISRUPTED", "Disrupted"],
              ["DELIVERED", "Delivered"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilterMode(id)}
              className={cn(
                "rounded-[9px] border px-3 py-1.5 text-[12px] font-medium transition-colors",
                filterMode === id
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter orders by locality"
          value={selectedLocality}
          onChange={(e) => setSelectedLocality(e.target.value)}
          className="h-9 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] text-surface focus:outline-none"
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
          className="h-9 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] text-surface focus:outline-none"
        >
          <option value="ALL">All dark stores</option>
          {snapshot.stores.map((s) => (
            <option key={s.id} value={String(s.id)}>
              {s.code} · {s.name}
            </option>
          ))}
        </select>
      </div>

      {/* Spacious Soft Ivory Table + Detail Drawer */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div
          className={cn(
            "overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
            inspectedOrder ? "xl:col-span-8" : "xl:col-span-12",
          )}
        >
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-rule-dark bg-track-dark text-[12px] font-medium text-soft-dark">
                  <th className="px-4 py-3">Order ID</th>
                  <th className="px-4 py-3">Dark store</th>
                  <th className="px-4 py-3">Locality</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Rider</th>
                  <th className="px-4 py-3">Delivery window</th>
                  <th className="px-4 py-3">Delay &amp; reason</th>
                  <th className="px-4 py-3 text-right">Map</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule-dark/80">
                {filteredOrders.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-4 py-10 text-center text-[13px] text-soft-dark"
                    >
                      No orders match the current filters.
                    </td>
                  </tr>
                ) : (
                  filteredOrders.map((ord) => {
                    const delay = deriveOrderDelayInfo(ord, snapshot);
                    const store = snapshot.stores.find(
                      (s) => s.id === ord.assignedStoreId,
                    );
                    const rider = ord.riderId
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
                          "cursor-pointer transition-colors hover:bg-track-dark/70",
                          selected && "bg-mint/45",
                        )}
                      >
                        <td className="px-4 py-3.5 font-semibold tabular-nums text-surface">
                          #{ord.id}
                          {ord.isCustomerInjected && (
                            <span className="ml-1.5 rounded-full bg-pulse-wash px-2 py-0.5 text-[11px] font-medium text-amber-text">
                              Demo
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-surface">
                          {store?.code ?? `DS-${ord.assignedStoreId + 1}`}
                        </td>
                        <td className="px-4 py-3.5 text-soft-dark">{loc}</td>
                        <td className="px-4 py-3.5">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                              ord.status === "DELIVERED"
                                ? TELEMETRY_TONE_BADGE.healthy
                                : ord.status === "OUT_FOR_DELIVERY"
                                  ? TELEMETRY_TONE_BADGE.warning
                                  : TELEMETRY_TONE_BADGE.neutral,
                            )}
                          >
                            <span
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                ord.status === "DELIVERED"
                                  ? "bg-ok"
                                  : ord.status === "OUT_FOR_DELIVERY"
                                    ? "bg-pulse"
                                    : "bg-rain",
                              )}
                            />
                            {STATUS_LABEL[ord.status] ?? ord.status}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 tabular-nums text-surface">
                          {rider?.name ?? "Pending"}
                        </td>
                        <td className="px-4 py-3.5 tabular-nums text-surface">
                          {ord.status === "DELIVERED"
                            ? `${(ord.deliveredMin - ord.placedMin).toFixed(1)}m actual`
                            : `${ord.predictedEtaMin.toFixed(0)}m (SLA ${ord.promisedSlaMin}m)`}
                        </td>
                        <td className="px-4 py-3.5">
                          {delay.isDelayed ? (
                            <span className="font-medium text-alarm-text">
                              +{delay.delayMinutes}m · {delay.reason}
                            </span>
                          ) : (
                            <span className="text-ok-text">On schedule</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              viewEntityOnMap({ type: "order", id: ord.id });
                            }}
                            className="inline-flex h-8 items-center gap-1 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-teal-text hover:border-surface"
                          >
                            <Compass className="h-3 w-3" />
                            Map
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Order Detail Inspector */}
        {inspectedOrder && (
          <aside className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-4">
            <div className="flex items-start justify-between border-b border-rule-dark pb-3">
              <div>
                <span className="text-[12px] font-medium text-amber-text">
                  Order detail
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
                className="flex h-8 w-8 items-center justify-center rounded-[6px] text-soft-dark hover:bg-track-dark hover:text-surface"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="space-y-2 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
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
                <dt className="text-soft-dark">Promised SLA target</dt>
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

            <div className="space-y-1.5 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
              <p className="text-[12px] font-medium text-soft-dark">
                Delay & recovery context
              </p>
              <p className="font-medium text-surface">
                {inspectedOrder.delay.reason}
              </p>
              <p className="text-[13px] leading-relaxed text-soft-dark">
                {inspectedOrder.delay.explanation}
              </p>
              <p className="pt-1 text-[13px] text-teal-text">
                Action: {inspectedOrder.delay.recoveryAction}
              </p>
            </div>

            <button
              type="button"
              onClick={() =>
                viewEntityOnMap({ type: "order", id: inspectedOrder.ord.id })
              }
              className="flex h-10 w-full items-center justify-center gap-2 rounded-[6px] bg-pulse text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
            >
              <Compass className="h-4 w-4" />
              View on live map
            </button>
          </aside>
        )}
      </div>

      <CustomerOrderDemoModal
        open={demoModalOpen}
        onClose={() => setDemoModalOpen(false)}
      />
    </div>
  );
}
