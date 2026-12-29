"use client";

import { useId, useState } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Bike,
  Boxes,
  CircleAlert,
  ClipboardList,
  MapPin,
  PackageCheck,
  Store,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  buildStoreInventoryRows,
  type StoreSkuHealthRow,
} from "@/services/simulation/operationalAdapter";
import type { DarkStoreState } from "@/services/simulation/types";
import { usePulseOps } from "@/stores/PulseOpsContext";

const ALL_LOCATIONS = "All locations";
const panelClass = "min-w-0 rounded-panel border border-rule-dark bg-panel-dark";
const badgeClass = "inline-flex rounded-full px-2 py-0.5 text-xs font-medium";

type InventoryFilter = "All SKUs" | "Low stock" | "Out of stock";

const inventoryTones = {
  Healthy: "healthy",
  "Low stock": "warning",
  "Out of stock": "critical",
} as const;

const inventoryPriority = { "Out of stock": 0, "Low stock": 1, Healthy: 2 };

function storeHealth(store: DarkStoreState) {
  if (store.stockoutActive) return { label: "Stockout", tone: "critical" } as const;
  if (store.queueCount >= 8 || store.pickerUtilization >= 0.85) {
    return { label: "Under pressure", tone: "warning" } as const;
  }
  return { label: "Normal", tone: "healthy" } as const;
}

function InventoryPanel({ rows }: { rows: StoreSkuHealthRow[] }) {
  const titleId = useId();
  const [filter, setFilter] = useState<InventoryFilter>("All SKUs");
  const filters = [
    { label: "All SKUs", count: rows.length },
    { label: "Low stock", count: rows.filter((row) => row.status === "Low stock").length },
    { label: "Out of stock", count: rows.filter((row) => row.status === "Out of stock").length },
  ] as const;
  const filteredRows = rows
    .filter((row) => filter === "All SKUs" || row.status === filter)
    .sort((a, b) => inventoryPriority[a.status] - inventoryPriority[b.status]);

  return (
    <section aria-labelledby={titleId} className={panelClass}>
      <div className="border-b border-rule-dark px-4 pb-3 pt-4 lg:px-5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 id={titleId} className="flex items-center gap-2 text-[16px] font-semibold text-surface">
            <Boxes className="size-4 text-teal-text" aria-hidden="true" />
            Inventory
          </h3>
          <span className="text-xs text-soft-dark">Modeled stock levels</span>
        </div>
        <div role="group" aria-label="Filter by stock status" className="mt-3 flex flex-wrap gap-1.5">
          {filters.map(({ label, count }) => (
            <button
              key={label}
              type="button"
              aria-pressed={filter === label}
              onClick={() => setFilter(label)}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-control border px-2.5 text-xs font-semibold",
                filter === label
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-track-dark text-surface hover:border-soft-dark",
              )}
            >
              {label}
              <span className="tabular-nums opacity-80">{count}</span>
            </button>
          ))}
        </div>
      </div>

      {filteredRows.length ? (
        <table aria-labelledby={titleId} className="w-full table-fixed text-left text-sm">
          <thead className="border-b border-rule-dark bg-track-dark/65 text-xs text-soft-dark">
            <tr>
              <th scope="col" className="py-2.5 pl-4 pr-2 font-medium lg:pl-5">SKU</th>
              <th scope="col" className="w-[58px] px-1 py-2.5 text-right font-medium sm:w-[72px]">Units</th>
              <th scope="col" className="w-[102px] px-2 py-2.5 font-medium sm:w-[112px]">Status</th>
              <th scope="col" className="hidden w-[24%] py-2.5 pl-1 pr-4 font-medium xl:table-cell">Substitute</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule-dark/70">
            {filteredRows.map((row) => (
              <tr key={row.skuId} className="hover:bg-track-dark/55">
                <td className="py-2.5 pl-4 pr-1 align-top lg:pl-5">
                  <p className="break-words font-semibold leading-snug">{row.name}</p>
                  <p className="mt-0.5 text-xs text-soft-dark">{row.category}</p>
                  {row.substituteName && (
                    <p className="mt-0.5 text-xs text-teal-text xl:hidden">Swap for {row.substituteName}</p>
                  )}
                </td>
                <td className="px-1 py-2.5 text-right align-top tabular-nums">
                  <p className="font-semibold">{row.stockUnits}</p>
                  <p className="text-xs text-soft-dark">min {row.reorderThreshold}</p>
                </td>
                <td className="px-2 py-2.5 align-top">
                  <span className={cn(badgeClass, TELEMETRY_TONE_BADGE[inventoryTones[row.status]])}>
                    {row.status}
                  </span>
                </td>
                <td className="hidden break-words py-2.5 pl-1 pr-4 align-top text-xs text-soft-dark xl:table-cell">
                  {row.substituteName ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="min-h-28 px-4 py-8 text-center text-sm text-soft-dark">
          {filter === "All SKUs" ? "No inventory available." : `No SKUs currently marked ${filter.toLowerCase()}.`}
        </p>
      )}
    </section>
  );
}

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
  const [attentionOnly, setAttentionOnly] = useState(false);
  const stores = snapshot.stores;
  const zones = [...new Set(stores.map((store) => store.zone))].sort();
  const locality = zones.includes(selectedLocality) ? selectedLocality : ALL_LOCATIONS;
  const localityStores = locality === ALL_LOCATIONS
    ? stores
    : stores.filter((store) => store.zone === locality);
  const visibleStores = attentionOnly
    ? localityStores.filter((store) => storeHealth(store).tone !== "healthy")
    : localityStores;
  const activeStore = stores.find((store) => store.id === selectedStoreId) ?? localityStores[0];
  const health = activeStore && storeHealth(activeStore);
  const storeOrders = snapshot.activeOrders.filter((order) => order.assignedStoreId === activeStore?.id);
  const storeRiders = snapshot.riders.filter(
    (rider) => rider.status !== "OFF_SHIFT" && (rider.assignedStoreId ?? rider.homeStoreId) === activeStore?.id,
  );
  const activeAlerts = activeStore ? incidents.filter((incident) => (
    incident.status === "Active" && (
      incident.targetView === "dark-stores"
        ? incident.targetId === activeStore.id
        : incident.affectedEntity.split(/\s+/).includes(activeStore.code)
          || incident.affectedEntity.includes(activeStore.name)
    )
  )) : [];
  const nearbyStores = activeStore ? stores
    .filter((store) => store.id !== activeStore.id)
    .map((store) => ({
      store,
      roadKm: Math.hypot(store.pos.x - activeStore.pos.x, store.pos.z - activeStore.pos.z) * 1.24,
    }))
    .sort((a, b) => a.roadKm - b.roadKm) : [];
  const standby = storeRiders.filter((rider) => rider.status === "IDLE");
  const metrics = [
    { label: "Dark stores", value: stores.length, icon: Store, tone: "text-teal-text" },
    { label: "Orders queued", value: stores.reduce((sum, store) => sum + store.queueCount, 0), icon: ClipboardList, tone: "text-amber-text" },
    { label: "Stores with stockouts", value: stores.filter((store) => store.stockoutActive).length, icon: CircleAlert, tone: "text-alarm-text" },
    { label: "Orders served", value: stores.reduce((sum, store) => sum + store.ordersServed, 0), icon: PackageCheck, tone: "text-ok-text" },
  ];

  function openStore(store: DarkStoreState) {
    setSelectedStoreId(store.id);
    if (locality !== ALL_LOCATIONS && locality !== store.zone) setSelectedLocality(ALL_LOCATIONS);
    if (attentionOnly && storeHealth(store).tone === "healthy") setAttentionOnly(false);
  }

  return (
    <div className="mx-auto max-w-[1520px] space-y-4">
      <dl aria-label="Store network totals" className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-rule-dark bg-rule-dark sm:grid-cols-4">
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className="bg-panel-dark px-3 py-3 sm:px-4">
            <dt className="flex items-center gap-2 text-[13px] font-semibold text-soft-dark">
              <Icon className={cn("size-4 shrink-0", tone)} aria-hidden="true" />
              {label}
            </dt>
            <dd className="mt-1 font-display text-2xl font-semibold leading-none tabular-nums sm:text-[28px]">
              {value.toLocaleString("en-IN")}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid items-start gap-4 lg:grid-cols-[248px_minmax(0,1fr)] xl:grid-cols-[272px_minmax(0,1fr)]">
        <section aria-labelledby="store-directory-title" className={panelClass}>
          <div className="space-y-3 border-b border-rule-dark p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="store-directory-title" className="text-[16px] font-semibold text-surface">Store directory</h2>
              <span className="text-xs tabular-nums text-soft-dark">{visibleStores.length} of {stores.length}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 lg:grid">
              <select
                aria-label="Store locality"
                value={locality}
                onChange={(event) => {
                  const zone = event.target.value;
                  setSelectedLocality(zone);
                  if (zone !== ALL_LOCATIONS && activeStore?.zone !== zone) {
                    const match = stores.find((store) => store.zone === zone);
                    if (match) setSelectedStoreId(match.id);
                  }
                }}
                className="min-h-9 min-w-0 flex-1 rounded-control border border-rule-dark bg-track-dark px-2 text-sm text-surface"
              >
                <option>{ALL_LOCATIONS}</option>
                {zones.map((zone) => <option key={zone}>{zone}</option>)}
              </select>
              <label className="inline-flex min-h-8 shrink-0 items-center gap-2 text-xs font-medium text-surface">
                <input
                  type="checkbox"
                  checked={attentionOnly}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setAttentionOnly(checked);
                    if (checked && health?.tone === "healthy") {
                      const match = localityStores.find((store) => storeHealth(store).tone !== "healthy");
                      if (match) setSelectedStoreId(match.id);
                    }
                  }}
                  className="size-4 accent-forest"
                />
                Needs attention
              </label>
            </div>
          </div>

          {visibleStores.length ? (
            <ul className="flex snap-x gap-2 overflow-x-auto p-2.5 lg:grid lg:gap-1.5">
              {visibleStores.map((store) => {
                const selected = activeStore?.id === store.id;
                const status = storeHealth(store);
                const load = Math.round(store.pickerUtilization * 100);
                return (
                  <li key={store.id} className="w-[216px] shrink-0 snap-start lg:w-auto">
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => openStore(store)}
                      className={cn(
                        "w-full rounded-control border p-2.5 text-left transition-colors",
                        selected
                          ? "border-pulse-deep/50 bg-mint shadow-[inset_3px_0_var(--pulse-deep)]"
                          : "border-rule-dark/80 bg-track-dark/65 hover:border-soft-dark",
                      )}
                    >
                      <span className="flex items-center justify-between gap-1.5">
                        <span className="font-mono text-xs font-semibold text-teal-text">{store.code}</span>
                        <span className={cn(badgeClass, TELEMETRY_TONE_BADGE[status.tone])}>{status.label}</span>
                      </span>
                      <span className="mt-1 block truncate text-sm font-semibold">{store.name}</span>
                      <span className="mt-2 flex items-center gap-2 text-xs tabular-nums text-soft-dark">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-dark" aria-hidden="true">
                          <span className={cn("block h-full rounded-full", status.tone === "critical" ? "bg-alarm" : status.tone === "warning" ? "bg-pulse-deep" : "bg-ok")} style={{ width: `${Math.min(100, Math.max(0, load))}%` }} />
                        </span>
                        <span>{load}% picker load</span>
                      </span>
                      <span className="mt-1 block text-xs tabular-nums text-soft-dark">
                        {store.queueCount} queued · {store.ordersServed} served
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="p-4 text-sm text-soft-dark">
              {attentionOnly ? "No stores need attention in this view." : "No stores available in this view."}
            </p>
          )}
        </section>

        {activeStore && health && (
          <div className="min-w-0 space-y-4">
            <section
              aria-labelledby="store-detail-title"
              className="overflow-hidden rounded-panel border border-forest bg-forest text-sidebar-ink"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 rf-network-hero px-4 py-4 sm:px-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold tracking-wider text-mint">{activeStore.code}</span>
                    <span className={cn(badgeClass, TELEMETRY_TONE_BADGE[health.tone])}>{health.label}</span>
                  </div>
                  <h2 id="store-detail-title" className="mt-1 break-words text-2xl font-semibold leading-tight sm:text-[28px]">
                    {activeStore.name}
                  </h2>
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-sidebar-ink/80">
                    <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                    {activeStore.zone} catchment
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => viewEntityOnMap({ type: "store", id: activeStore.id })}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-control border border-sidebar-ink/35 px-3 text-xs font-semibold hover:bg-white/10 focus-visible:outline-pulse"
                >
                  View on Street Map <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              <dl className="grid grid-cols-2 divide-y divide-white/10 border-t border-white/10 bg-black/10 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                {[
                  { label: "Queued", value: activeStore.queueCount },
                  { label: "Picking", value: activeStore.pickingCount },
                  { label: "Ready for pickup", value: activeStore.packedWaitCount },
                  { label: "Picker load", value: `${Math.round(activeStore.pickerUtilization * 100)}%`, note: `${activeStore.activePickers} pickers` },
                ].map(({ label, value, note }) => (
                  <div key={label} className="px-4 py-2.5 sm:px-5">
                    <dt className="text-xs text-sidebar-ink/80">{label}</dt>
                    <dd className="flex flex-wrap items-baseline gap-x-2 font-display text-xl font-semibold tabular-nums">
                      {value}
                      {note && <span className="font-body text-xs font-normal text-sidebar-ink/80">{note}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            {activeAlerts.length > 0 && (
              <section aria-label="Active store alerts" className="overflow-hidden rounded-panel border border-alarm/35 bg-alarm-wash">
                <ul className="divide-y divide-alarm/25">
                  {activeAlerts.map((incident) => (
                    <li key={incident.id}>
                      <button
                        type="button"
                        onClick={() => onOpenNotifications(incident.id)}
                        className="flex w-full items-center gap-3 p-3 text-left text-alarm-text hover:bg-alarm/10 sm:px-4"
                      >
                        <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold">{incident.title}</span>
                          <span className="block text-xs">{incident.shortExplanation}</span>
                        </span>
                        <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <div className="grid items-start gap-4 min-[1280px]:grid-cols-[minmax(0,1.65fr)_minmax(240px,1fr)]">
              <InventoryPanel rows={buildStoreInventoryRows(activeStore)} />

              <div className="space-y-4">
                <section aria-labelledby="store-failover-title" className={panelClass}>
                  <div className="flex items-center justify-between gap-2 px-4 pt-4">
                    <h3 id="store-failover-title" className="flex items-center gap-2 text-[16px] font-semibold text-surface">
                      <ArrowDownRight className="size-4 text-teal-text" aria-hidden="true" />
                      Nearby failover
                    </h3>
                    <span className="text-xs tabular-nums text-soft-dark">{activeStore.ordersDivertedOut} diverted</span>
                  </div>
                  {nearbyStores.length > 0 ? (
                    <ul className="mt-2 divide-y divide-rule-dark/70">
                      {nearbyStores.map(({ store, roadKm }) => {
                        const tone = store.stockoutActive ? "critical" : store.pickerUtilization >= 0.88 ? "warning" : "healthy";
                        const status = { critical: "Stockout", warning: "Busy", healthy: "Available" }[tone];
                        return (
                          <li key={store.id} className="last:overflow-hidden last:rounded-b-panel">
                            <button
                              type="button"
                              onClick={() => openStore(store)}
                              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-track-dark"
                            >
                              <span className="min-w-0">
                                <span className="block text-sm font-semibold leading-tight">{store.name}</span>
                                <span className="mt-0.5 block text-xs tabular-nums text-soft-dark">
                                  ~{roadKm.toFixed(1)} km · {Math.round(store.pickerUtilization * 100)}% load
                                </span>
                              </span>
                              <span className={cn(badgeClass, TELEMETRY_TONE_BADGE[tone])}>{status}</span>
                              <ArrowRight className="size-3.5 shrink-0 text-teal-text" aria-hidden="true" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="p-4 text-sm text-soft-dark">No nearby stores available.</p>
                  )}
                </section>

                <section aria-labelledby="store-dispatch-title" className={cn(panelClass, "space-y-3 p-4")}>
                  <h3 id="store-dispatch-title" className="flex items-center gap-2 text-[16px] font-semibold text-surface">
                    <Bike className="size-4 text-teal-text" aria-hidden="true" />
                    Dispatch
                  </h3>
                  <div className="space-y-1.5">
                    <p className="text-xs text-soft-dark">{storeOrders.length} active orders</p>
                    <div className="flex flex-wrap gap-1.5">
                      {storeOrders.slice(0, 4).map((order) => (
                        <button key={order.id} type="button" onClick={() => {
                          setSelectedOrderId(order.id);
                          setActiveSection("orders");
                        }} className="rounded-control border border-rule-dark bg-track-dark px-2 py-1 text-xs font-semibold hover:border-soft-dark">
                          #{order.id}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5 border-t border-rule-dark pt-2.5">
                    <p className="text-xs text-soft-dark">{standby.length} on standby · {storeRiders.length} on shift</p>
                    <div className="flex flex-wrap gap-1.5">
                      {[...standby, ...storeRiders.filter((rider) => rider.status !== "IDLE")].slice(0, 3).map((rider) => (
                        <button key={rider.id} type="button" onClick={() => {
                          setSelectedRiderId(rider.id);
                          setActiveSection("riders");
                        }} className="rounded-control border border-rule-dark bg-track-dark px-2 py-1 text-xs font-semibold text-teal-text hover:border-soft-dark">
                          {rider.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
