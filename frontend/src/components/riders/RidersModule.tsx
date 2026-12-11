"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Compass, Search, X } from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { usePulseOps } from "@/stores/PulseOpsContext";

const RIDER_STATUS_LABEL: Record<string, string> = {
  IDLE: "Idle",
  APPROACHING_STORE: "Approaching hub",
  DELIVERING_SINGLE: "Delivering",
  DELIVERING_BATCH: "Batched trip",
  REPOSITIONING: "Repositioning",
  ON_BREAK: "On break",
};

function WorkTimeGuardrailGauge({ consecMin }: { consecMin: number }) {
  const pct = Math.min(100, (consecMin / 120) * 100);
  const overBreakThreshold = consecMin >= 90;

  return (
    <div className="space-y-1.5 rounded-[6px] border border-rule-dark bg-track-dark p-3">
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-soft-dark">Continuous work</span>
        <span className="font-medium tabular-nums text-surface">
          {consecMin.toFixed(1)} min
        </span>
      </div>
      <div
        className="relative h-2.5 rounded-full bg-void"
        role="meter"
        aria-label="Continuous work minutes"
        aria-valuemin={0}
        aria-valuemax={120}
        aria-valuenow={Math.round(consecMin)}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500",
            overBreakThreshold ? "bg-alarm" : "bg-surface",
          )}
          style={{ width: `${pct}%` }}
        />
        {/* Guardrail tick marks: break at 90 (75%), trip cap 118 (98.3%) */}
        <span
          className="absolute -top-1 h-4 w-px bg-soft-dark"
          style={{ left: "75%" }}
          title="Mandatory break trigger: 90 min"
        />
        <span
          className="absolute -top-1 h-4 w-px bg-amber-text"
          style={{ left: "98.3%" }}
          title="Hard trip cap: 118 min"
        />
      </div>
      <div className="flex justify-between text-[12px] text-soft-dark">
        <span>0</span>
        <span>Break at 90</span>
        <span>Limit 120</span>
      </div>
    </div>
  );
}

export function RidersModule() {
  const {
    snapshot,
    selectedRiderId,
    setSelectedRiderId,
    selectedLocality,
    setSelectedLocality,
    setSelectedOrderId,
    setActiveSection,
    viewEntityOnMap,
  } = usePulseOps();

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [delayedOnly, setDelayedOnly] = useState(false);

  const fleetSummary = useMemo(() => {
    const onShift = snapshot.riders.filter((r) => r.status !== "OFF_SHIFT");
    const available = onShift.filter((r) => r.status === "IDLE").length;
    const delivering = onShift.filter(
      (r) =>
        r.status === "DELIVERING_SINGLE" || r.status === "DELIVERING_BATCH",
    ).length;
    const pickingUp = onShift.filter(
      (r) => r.status === "APPROACHING_STORE",
    ).length;
    const delayed = onShift.filter(
      (r) => deriveRiderDelayInfo(r, snapshot).isDelayed,
    ).length;
    const utilizationPct =
      onShift.length > 0
        ? Math.round(((delivering + pickingUp) / onShift.length) * 100)
        : 0;

    return { available, delivering, pickingUp, delayed, utilizationPct };
  }, [snapshot]);

  const filteredRiders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.riders.filter((r) => {
      if (r.status === "OFF_SHIFT") return false;
      const storeId = r.assignedStoreId ?? r.homeStoreId;
      const loc = resolveLocalityForPos(r.pos, storeId);
      if (selectedLocality !== "All locations" && loc !== selectedLocality)
        return false;
      if (statusFilter !== "ALL" && r.status !== statusFilter) return false;

      const delay = deriveRiderDelayInfo(r, snapshot);
      if (delayedOnly && !delay.isDelayed) return false;

      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        loc.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q) ||
        delay.reason.toLowerCase().includes(q) ||
        r.assignedOrderIds.some((id) => String(id).includes(q))
      );
    });
  }, [snapshot, query, selectedLocality, statusFilter, delayedOnly]);

  const inspectedRider = useMemo(() => {
    if (selectedRiderId === null) return null;
    const rider = snapshot.riders.find((r) => r.id === selectedRiderId);
    if (!rider) return null;
    const delay = deriveRiderDelayInfo(rider, snapshot);
    const storeId = rider.assignedStoreId ?? rider.homeStoreId;
    const store = snapshot.stores.find((s) => s.id === storeId);
    const assignedOrders = snapshot.activeOrders.filter((o) =>
      rider.assignedOrderIds.includes(o.id),
    );
    const alternatives = snapshot.riders
      .filter(
        (other) =>
          other.id !== rider.id &&
          other.status === "IDLE" &&
          other.homeStoreId === storeId &&
          other.consecWorkMin < 105,
      )
      .slice(0, 3);

    return {
      rider,
      delay,
      store,
      locality: resolveLocalityForPos(rider.pos, storeId),
      assignedOrders,
      alternatives,
    };
  }, [selectedRiderId, snapshot]);

  return (
    <div className="space-y-4">
      {/* Muted Mint Fleet Summary Panel */}
      <div className="rounded-[14px] border border-rule-dark bg-mint p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-3.5">
            <p className="text-[12px] text-soft-dark">Available riders</p>
            <p className="mt-1 font-display text-[26px] font-semibold leading-none tabular-nums text-ok-text">
              {fleetSummary.available}
            </p>
          </div>
          <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-3.5">
            <p className="text-[12px] text-soft-dark">Delivering</p>
            <p className="mt-1 font-display text-[26px] font-semibold leading-none tabular-nums text-surface">
              {fleetSummary.delivering}
            </p>
          </div>
          <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-3.5">
            <p className="text-[12px] text-soft-dark">Approaching hub</p>
            <p className="mt-1 font-display text-[26px] font-semibold leading-none tabular-nums text-teal-text">
              {fleetSummary.pickingUp}
            </p>
          </div>
          <div className="rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-3.5">
            <p className="text-[12px] text-soft-dark">Delayed riders</p>
            <p
              className={cn(
                "mt-1 font-display text-[26px] font-semibold leading-none tabular-nums",
                fleetSummary.delayed > 0 ? "text-alarm-text" : "text-ok-text",
              )}
            >
              {fleetSummary.delayed}
            </p>
          </div>
          <div className="col-span-2 rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-3.5 sm:col-span-1">
            <p className="text-[12px] text-soft-dark">Fleet use</p>
            <p className="mt-1 font-display text-[26px] font-semibold leading-none tabular-nums text-amber-text">
              {fleetSummary.utilizationPct}%
            </p>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-[14px] border border-rule-dark bg-panel-dark p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-soft-dark" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search rider ID (e.g. R-04), order #, or delay reason..."
            aria-label="Filter riders table"
            className="h-9 w-full rounded-[9px] border border-rule-dark bg-track-dark pr-3 pl-8 text-[13px] text-surface placeholder:text-soft-dark focus:border-surface focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter riders by locality"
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
          aria-label="Filter riders by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-9 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] text-surface focus:outline-none"
        >
          <option value="ALL">All statuses</option>
          <option value="IDLE">Idle</option>
          <option value="APPROACHING_STORE">Approaching hub</option>
          <option value="DELIVERING_SINGLE">Delivering</option>
          <option value="DELIVERING_BATCH">Batched trip</option>
          <option value="REPOSITIONING">Repositioning</option>
          <option value="ON_BREAK">On break</option>
        </select>

        <button
          type="button"
          onClick={() => setDelayedOnly((d) => !d)}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-[9px] border px-3 text-[12px] font-medium transition-colors",
            delayedOnly
              ? "border-forest bg-forest text-sidebar-ink"
              : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
          )}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          Delayed only ({fleetSummary.delayed})
        </button>
      </div>

      {/* Table + Rider Inspector Drawer */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div
          className={cn(
            "overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
            inspectedRider ? "xl:col-span-8" : "xl:col-span-12",
          )}
        >
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-rule-dark bg-track-dark text-[12px] font-medium text-soft-dark">
                  <th className="px-4 py-3">Rider ID</th>
                  <th className="px-4 py-3">Locality</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Assigned orders</th>
                  <th className="px-4 py-3">Continuous work</th>
                  <th className="px-4 py-3">Delay reason</th>
                  <th className="px-4 py-3 text-right">Map</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule-dark/80">
                {filteredRiders.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-[13px] text-soft-dark"
                    >
                      No riders match the current filters.
                    </td>
                  </tr>
                ) : (
                  filteredRiders.map((rider) => {
                    const delay = deriveRiderDelayInfo(rider, snapshot);
                    const loc = resolveLocalityForPos(
                      rider.pos,
                      rider.assignedStoreId ?? rider.homeStoreId,
                    );
                    const fatiguePct = Math.min(
                      100,
                      Math.round((rider.consecWorkMin / 120) * 100),
                    );
                    const over90 = rider.consecWorkMin >= 90;
                    const selected = selectedRiderId === rider.id;

                    return (
                      <tr
                        key={rider.id}
                        onClick={() => setSelectedRiderId(rider.id)}
                        className={cn(
                          "cursor-pointer transition-colors hover:bg-track-dark/70",
                          selected && "bg-mint/45",
                        )}
                      >
                        <td className="px-4 py-3.5 font-semibold tabular-nums text-surface">
                          {rider.name}
                          <span className="ml-1.5 text-[12px] font-normal text-soft-dark">
                            ({rider.currentSpeedKmh.toFixed(0)} km/h)
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-soft-dark">{loc}</td>
                        <td className="px-4 py-3.5">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                              rider.status === "IDLE"
                                ? TELEMETRY_TONE_BADGE.healthy
                                : rider.status === "DELIVERING_BATCH"
                                  ? "bg-rain-wash text-teal-text"
                                  : rider.status === "ON_BREAK"
                                    ? TELEMETRY_TONE_BADGE.warning
                                    : TELEMETRY_TONE_BADGE.neutral,
                            )}
                          >
                            <span
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                rider.status === "IDLE"
                                  ? "bg-ok"
                                  : rider.status === "DELIVERING_BATCH"
                                    ? "bg-rain"
                                    : rider.status === "ON_BREAK"
                                      ? "bg-pulse"
                                      : "bg-base",
                              )}
                            />
                            {RIDER_STATUS_LABEL[rider.status] ?? rider.status}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 tabular-nums text-surface">
                          {rider.assignedOrderIds.length > 0
                            ? rider.assignedOrderIds
                                .map((id) => `#${id}`)
                                .join(", ")
                            : "None"}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2">
                            <div className="relative h-2 w-16 overflow-hidden rounded-full bg-track-dark">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-[width] duration-500",
                                  over90 ? "bg-alarm" : "bg-surface",
                                )}
                                style={{ width: `${fatiguePct}%` }}
                              />
                            </div>
                            <span className="text-[12px] tabular-nums text-soft-dark">
                              {Math.round(rider.consecWorkMin)}/120m
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          {delay.isDelayed ? (
                            <span className="font-medium text-alarm-text">
                              {delay.reason} (+{delay.delayMinutes}m)
                            </span>
                          ) : (
                            <span className="text-ok-text">{delay.reason}</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              viewEntityOnMap({ type: "rider", id: rider.id });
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

        {/* Rider Detail Panel with Style Guide Work-Time Guardrail Gauge */}
        {inspectedRider && (
          <aside className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-4">
            <div className="flex items-start justify-between border-b border-rule-dark pb-3">
              <div>
                <span className="text-[12px] font-medium text-teal-text">
                  Rider inspector
                </span>
                <h3 className="font-display text-[20px] font-semibold tabular-nums text-surface">
                  {inspectedRider.rider.name}
                </h3>
                <p className="text-[13px] text-soft-dark">
                  {inspectedRider.locality} · Home hub{" "}
                  {inspectedRider.store?.code ??
                    `DS-${inspectedRider.rider.homeStoreId + 1}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRiderId(null)}
                aria-label="Close rider detail panel"
                className="flex h-8 w-8 items-center justify-center rounded-[6px] text-soft-dark hover:bg-track-dark hover:text-surface"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <WorkTimeGuardrailGauge
              consecMin={inspectedRider.rider.consecWorkMin}
            />

            <dl className="space-y-2 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
              <div className="flex justify-between">
                <dt className="text-soft-dark">Current speed</dt>
                <dd className="font-medium tabular-nums text-surface">
                  {inspectedRider.rider.currentSpeedKmh.toFixed(1)} km/h
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-soft-dark">Completed today</dt>
                <dd className="font-medium tabular-nums text-surface">
                  {inspectedRider.rider.ordersDelivered} orders
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-soft-dark">Delay status</dt>
                <dd
                  className={cn(
                    "font-semibold",
                    inspectedRider.delay.isDelayed
                      ? "text-alarm-text"
                      : "text-ok-text",
                  )}
                >
                  {inspectedRider.delay.isDelayed
                    ? `${inspectedRider.delay.reason} (+${inspectedRider.delay.delayMinutes}m)`
                    : "On schedule"}
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
              <p className="text-[12px] font-medium text-soft-dark">
                Operational explanation & recovery
              </p>
              <p className="leading-relaxed text-surface">
                {inspectedRider.delay.explanation}
              </p>
              <p className="pt-1 text-teal-text">
                Action: {inspectedRider.delay.recoveryAction}
              </p>
            </div>

            {inspectedRider.assignedOrders.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[12px] font-medium text-soft-dark">
                  Assigned orders
                </p>
                {inspectedRider.assignedOrders.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      setSelectedOrderId(o.id);
                      setActiveSection("orders");
                    }}
                    className="flex w-full items-center justify-between rounded-[6px] border border-rule-dark bg-track-dark px-3 py-2 text-[13px] hover:border-surface"
                  >
                    <span className="font-semibold tabular-nums text-surface">
                      Order #{o.id}
                    </span>
                    <span className="text-soft-dark">
                      SLA {o.promisedSlaMin}m → ETA{" "}
                      {(
                        o.predictedEtaMin + inspectedRider.delay.delayMinutes
                      ).toFixed(1)}
                      m
                    </span>
                  </button>
                ))}
              </div>
            )}

            {inspectedRider.alternatives.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[12px] font-medium text-soft-dark">
                  Standby hub relief riders
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {inspectedRider.alternatives.map((alt) => (
                    <span
                      key={alt.id}
                      className="rounded-full bg-ok-wash px-2.5 py-0.5 text-[12px] font-medium text-ok-text"
                    >
                      {alt.name} (idle · {Math.round(alt.consecWorkMin)}m)
                    </span>
                  ))}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                viewEntityOnMap({
                  type: "rider",
                  id: inspectedRider.rider.id,
                })
              }
              className="flex h-10 w-full items-center justify-center gap-2 rounded-[6px] bg-pulse text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
            >
              <Compass className="h-4 w-4" />
              Locate rider on map
            </button>
          </aside>
        )}
      </div>
    </div>
  );
}
