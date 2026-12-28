"use client";

import { useMemo } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Bike,
  Box,
  CheckCircle2,
  Compass,
  MapPin,
  Package,
  Store,
} from "lucide-react";
import { PulseWorkloadTreemap } from "@/components/ui/analytics-primitives";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { buildStoreInventoryRows } from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { usePulseOps } from "@/stores/PulseOpsContext";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

export function DarkStoresModule({
  onOpenNotifications,
}: {
  onOpenNotifications: (incidentId: string) => void;
}) {
  const {
    snapshot,
    selectedStoreId,
    setSelectedStoreId,
    selectedLocality,
    setSelectedLocality,
    setSelectedOrderId,
    setSelectedRiderId,
    setActiveSection,
    incidents,
    viewEntityOnMap,
  } = usePulseOps();

  const visibleStores = useMemo(() => {
    if (selectedLocality === "All locations") return snapshot.stores;
    return snapshot.stores.filter((st) => st.zone === selectedLocality);
  }, [snapshot.stores, selectedLocality]);

  const activeStore = useMemo(
    () =>
      snapshot.stores.find((s) => s.id === selectedStoreId) ??
      visibleStores[0] ??
      snapshot.stores[0],
    [snapshot.stores, selectedStoreId, visibleStores],
  );

  const storeDetails = useMemo(() => {
    if (!activeStore) return null;
    const skuRows = buildStoreInventoryRows(activeStore);
    const outOfStockCount = skuRows.filter(
      (r) => r.status === "Out of stock",
    ).length;
    const lowStockCount = skuRows.filter(
      (r) => r.status === "Low stock",
    ).length;

    const storeOrders = snapshot.activeOrders.filter(
      (o) => o.assignedStoreId === activeStore.id,
    );
    const storeRiders = snapshot.riders.filter(
      (r) =>
        r.status !== "OFF_SHIFT" &&
        (r.assignedStoreId === activeStore.id ||
          r.homeStoreId === activeStore.id),
    );
    const standbyRiders = storeRiders.filter((r) => r.status === "IDLE").length;

    const nearbyStores = snapshot.stores
      .filter((other) => other.id !== activeStore.id)
      .map((other) => {
        const dx = other.pos.x - activeStore.pos.x;
        const dz = other.pos.z - activeStore.pos.z;
        const roadKm = Math.hypot(dx, dz) * 1.24;
        return {
          store: other,
          roadKm,
          canAcceptFailover:
            !other.stockoutActive && other.pickerUtilization < 0.88,
        };
      })
      .sort((a, b) => a.roadKm - b.roadKm);

    const storeIncidents = incidents.filter(
      (inc) =>
        inc.affectedEntity.includes(activeStore.code) ||
        inc.affectedEntity.includes(activeStore.name),
    );

    return {
      skuRows,
      outOfStockCount,
      lowStockCount,
      storeOrders,
      storeRiders,
      standbyRiders,
      nearbyStores,
      storeIncidents,
    };
  }, [activeStore, snapshot, incidents]);

  const catchmentTreemapItems = useMemo(() => {
    const palette: { color: string; ink: "light" | "dark" }[] = [
      { color: "#202D29", ink: "light" },
      { color: "#477D85", ink: "light" },
      { color: "#718F70", ink: "light" },
      { color: "#E5AD48", ink: "dark" },
      { color: "#9DB2A6", ink: "dark" },
    ];
    return snapshot.stores.map((st, idx) => ({
      id: String(st.id),
      name: `${st.code} · ${st.name}`,
      subtitle: `${Math.round(st.pickerUtilization * 100)}% load · ${st.queueCount} queued`,
      value: Math.max(1, st.ordersServed),
      color: palette[idx % palette.length].color,
      ink: palette[idx % palette.length].ink,
    }));
  }, [snapshot.stores]);

  return (
    <div className="space-y-4">
      {/* Locality Selector Strip */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: RF_EASE }}
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-panel-dark px-4 py-3 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <MapPin className="h-4 w-4 text-pulse" />
          <span className="text-[13px] font-medium text-surface">Locality:</span>
          {LOCALITY_FILTERS.map((loc) => (
            <button
              key={loc}
              type="button"
              onClick={() => {
                setSelectedLocality(loc);
                if (loc !== "All locations") {
                  const match = snapshot.stores.find((s) => s.zone === loc);
                  if (match) setSelectedStoreId(match.id);
                }
              }}
              className={cn(
                "rounded-[9px] border px-3 py-1 text-[12px] font-medium transition-colors",
                selectedLocality === loc
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
              )}
            >
              {loc}
            </button>
          ))}
        </div>
        <span className="text-[12px] text-soft-dark">
          Dedicated store fulfillment &amp; inventory workspace
        </span>
      </motion.div>

      {/* Store Directory Grid */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
        {visibleStores.map((st, idx) => {
          const isSelected = activeStore?.id === st.id;
          const loadPct = Math.round(st.pickerUtilization * 100);
          const isOverloaded = st.queueCount >= 8 || loadPct >= 85;
          const statusLabel = st.stockoutActive
            ? "Stock-out"
            : isOverloaded
              ? "Overloaded"
              : "Normal";
          const statusTone = st.stockoutActive
            ? TELEMETRY_TONE_BADGE.critical
            : isOverloaded
              ? TELEMETRY_TONE_BADGE.warning
              : TELEMETRY_TONE_BADGE.healthy;

          const activeOrdersCount = snapshot.activeOrders.filter(
            (o) => o.assignedStoreId === st.id,
          ).length;

          return (
            <motion.button
              key={st.id}
              type="button"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: idx * 0.04, ease: RF_EASE }}
              whileHover={{ y: -2 }}
              whileTap={{ scale: 0.985 }}
              onClick={() => setSelectedStoreId(st.id)}
              className={cn(
                "rounded-[14px] border p-4 text-left shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-all duration-200",
                isSelected
                  ? "border-pulse bg-mint/65 shadow-[0_8px_20px_rgba(229,173,72,0.16)] ring-2 ring-pulse/55"
                  : "border-rule-dark bg-panel-dark hover:border-forest/60 hover:shadow-[0_6px_16px_rgba(25,44,38,0.06)]",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[12px] font-medium text-soft-dark">
                    {st.code}
                  </span>
                  <h3 className="font-display text-[15px] font-semibold text-surface">
                    {st.name}
                  </h3>
                </div>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                    statusTone,
                  )}
                >
                  {statusLabel}
                </span>
              </div>

              <dl className="mt-3 grid grid-cols-2 gap-y-2 text-[12px]">
                <div>
                  <dt className="text-soft-dark">Active</dt>
                  <dd className="font-semibold tabular-nums text-surface">
                    {activeOrdersCount} orders
                  </dd>
                </div>
                <div>
                  <dt className="text-soft-dark">Queue</dt>
                  <dd className="font-semibold tabular-nums text-surface">
                    {st.queueCount} waiting
                  </dd>
                </div>
                <div>
                  <dt className="text-soft-dark">Picker use</dt>
                  <dd className="font-semibold tabular-nums text-surface">
                    {loadPct}% ({st.activePickers} staff)
                  </dd>
                </div>
                <div>
                  <dt className="text-soft-dark">Failovers</dt>
                  <dd className="font-semibold tabular-nums text-teal-text">
                    {st.ordersDivertedOut}
                  </dd>
                </div>
              </dl>
            </motion.button>
          );
        })}
      </div>

      {/* Individual Dark Store Workspace */}
      <AnimatePresence mode="wait">
      {activeStore && storeDetails && (
        <motion.div
          key={`store-detail-${activeStore.id}`}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: RF_EASE }}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-rule-dark bg-track-dark text-pulse">
                <Store className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-[20px] font-semibold text-surface">
                    {activeStore.code} · {activeStore.name} hub
                  </h2>
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                      activeStore.stockoutActive
                        ? TELEMETRY_TONE_BADGE.critical
                        : activeStore.pickerUtilization >= 0.85
                          ? TELEMETRY_TONE_BADGE.warning
                          : TELEMETRY_TONE_BADGE.healthy,
                    )}
                  >
                    {activeStore.stockoutActive
                      ? "SKU stock-out active"
                      : activeStore.pickerUtilization >= 0.85
                        ? "Peak picker pressure"
                        : "Normal"}
                  </span>
                </div>
                <p className="mt-0.5 text-[13px] text-soft-dark">
                  Catchment: {activeStore.zone} · {activeStore.ordersServed}{" "}
                  served today · {storeDetails.standbyRiders} standby riders
                  nearby
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                viewEntityOnMap({ type: "store", id: activeStore.id })
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-teal-text hover:border-surface"
            >
              <Compass className="h-3.5 w-3.5" />
              Focus store on live map
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Inventory & SKU Health Table */}
            <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] lg:col-span-7">
              <div className="flex items-center justify-between border-b border-rule-dark pb-2.5">
                <div className="flex items-center gap-2">
                  <Box className="h-4 w-4 text-pulse" />
                  <h3 className="font-display text-[15px] font-semibold text-surface">
                    Inventory & SKU health
                  </h3>
                </div>
                <span className="text-[12px] text-soft-dark">
                  {storeDetails.outOfStockCount} out of stock ·{" "}
                  {storeDetails.lowStockCount} low stock
                </span>
              </div>

              <div className="mt-3 overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-rule-dark text-[12px] font-medium text-soft-dark">
                      <th className="py-2 pr-3">SKU name</th>
                      <th className="py-2 pr-3">Category</th>
                      <th className="py-2 pr-3">Units left</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2">Substitution rule</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule-dark">
                    {storeDetails.skuRows.map((row) => (
                      <tr key={row.skuId}>
                        <td className="py-2.5 pr-3 font-medium text-surface">
                          {row.name}
                        </td>
                        <td className="py-2.5 pr-3 text-soft-dark">
                          {row.category}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums text-surface">
                          {row.stockUnits}{" "}
                          <span className="text-[12px] text-soft-dark">
                            (min {row.reorderThreshold})
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={cn(
                              "inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                              row.status === "Out of stock"
                                ? TELEMETRY_TONE_BADGE.critical
                                : row.status === "Low stock"
                                  ? TELEMETRY_TONE_BADGE.warning
                                  : TELEMETRY_TONE_BADGE.healthy,
                            )}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="py-2.5 text-[12px] text-soft-dark">
                          {row.substituteName ?? "No swap needed"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Picking, Dispatch & Alternatives */}
            <div className="space-y-3 lg:col-span-5">
              <div className="space-y-3 rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
                <div className="flex items-center gap-2 border-b border-forest/15 pb-2.5">
                  <Package className="h-4 w-4 text-teal-text" />
                  <h3 className="font-display text-[15px] font-semibold text-surface">
                    Picking &amp; fulfillment workload share
                  </h3>
                </div>

                <div>
                  <div className="flex justify-between text-[13px]">
                    <span className="text-soft-dark">Picker use</span>
                    <span className="font-semibold tabular-nums text-surface">
                      {Math.round(activeStore.pickerUtilization * 100)}% (
                      {activeStore.activePickers} pickers)
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-panel-dark">
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width] duration-500",
                        activeStore.pickerUtilization >= 0.85
                          ? "bg-alarm"
                          : activeStore.pickerUtilization >= 0.65
                            ? "bg-pulse"
                            : "bg-ok",
                      )}
                      style={{
                        width: `${Math.min(100, Math.round(activeStore.pickerUtilization * 100))}%`,
                      }}
                    />
                  </div>
                </div>

                <dl className="grid grid-cols-3 gap-2 pt-1 text-center text-[13px]">
                  <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-2.5">
                    <dt className="text-[12px] text-soft-dark">Queue</dt>
                    <dd className="mt-0.5 font-display text-[20px] font-semibold tabular-nums text-surface">
                      {activeStore.queueCount}
                    </dd>
                  </div>
                  <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-2.5">
                    <dt className="text-[12px] text-soft-dark">Picking</dt>
                    <dd className="mt-0.5 font-display text-[20px] font-semibold tabular-nums text-amber-text">
                      {activeStore.pickingCount}
                    </dd>
                  </div>
                  <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-2.5">
                    <dt className="text-[12px] text-soft-dark">Ready</dt>
                    <dd className="mt-0.5 font-display text-[20px] font-semibold tabular-nums text-ok-text">
                      {activeStore.packedWaitCount}
                    </dd>
                  </div>
                </dl>

                <div className="pt-1">
                  <p className="mb-2 text-[12px] text-soft-dark">
                    Click any hub tile to switch store workload view
                  </p>
                  <PulseWorkloadTreemap
                    items={catchmentTreemapItems}
                    heightClass="h-[180px]"
                    unitLabel="served"
                    onSelectItem={(id) => setSelectedStoreId(Number(id))}
                    ariaLabel="Dark store served workload treemap"
                  />
                </div>
              </div>

              <div className="space-y-2.5 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
                <div className="flex items-center justify-between border-b border-rule-dark pb-2">
                  <h3 className="font-display text-[15px] font-semibold text-surface">
                    Nearby hub alternatives
                  </h3>
                  <span className="text-[12px] text-soft-dark">
                    Failover matrix
                  </span>
                </div>
                {storeDetails.nearbyStores.map(
                  ({ store, roadKm, canAcceptFailover }) => (
                    <div
                      key={store.id}
                      className="flex items-center justify-between rounded-[10px] border border-rule-dark bg-track-dark px-3 py-2 text-[13px] transition-colors hover:border-forest/40"
                    >
                      <div>
                        <p className="font-medium text-surface">
                          {store.code} · {store.name}
                        </p>
                        <p className="text-[12px] text-soft-dark">
                          {roadKm.toFixed(1)} km road dist ·{" "}
                          {Math.round(store.pickerUtilization * 100)}% load
                        </p>
                      </div>
                      {canAcceptFailover ? (
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-ok-text">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Available
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-amber-text">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Busy
                        </span>
                      )}
                    </div>
                  ),
                )}
              </div>

              <div className="space-y-2.5 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
                <div className="flex items-center justify-between border-b border-rule-dark pb-2">
                  <span className="inline-flex items-center gap-1.5 font-display text-[15px] font-semibold text-surface">
                    <Bike className="h-4 w-4 text-teal-text" />
                    Hub orders & store alerts
                  </span>
                  <span className="text-[12px] tabular-nums text-soft-dark">
                    {storeDetails.storeRiders.length} riders
                  </span>
                </div>

                {storeDetails.storeIncidents.length > 0 ? (
                  storeDetails.storeIncidents.map((inc) => (
                    <button
                      key={inc.id}
                      type="button"
                      onClick={() => onOpenNotifications(inc.id)}
                      className="block w-full rounded-[6px] bg-alarm-wash px-3 py-2 text-left text-[13px]"
                    >
                      <p className="font-semibold text-alarm-text">
                        {inc.title}
                      </p>
                      <p className="mt-0.5 text-[12px] text-soft-dark">
                        {inc.shortExplanation}
                      </p>
                    </button>
                  ))
                ) : (
                  <p className="text-[13px] text-soft-dark">
                    No active incidents scoped to {activeStore.code}.
                  </p>
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {storeDetails.storeOrders.slice(0, 4).map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => {
                        setSelectedOrderId(o.id);
                        setActiveSection("orders");
                      }}
                      className="rounded-full border border-rule-dark bg-track-dark px-2.5 py-0.5 text-[12px] tabular-nums text-surface hover:border-surface"
                    >
                      #{o.id}
                    </button>
                  ))}
                  {storeDetails.storeRiders.slice(0, 3).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setSelectedRiderId(r.id);
                        setActiveSection("riders");
                      }}
                      className="rounded-full border border-rule-dark bg-track-dark px-2.5 py-0.5 text-[12px] tabular-nums text-teal-text hover:border-surface"
                    >
                      {r.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}
