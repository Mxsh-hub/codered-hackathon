"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRightLeft,
  Compass,
  MapPin,
  Search,
  ShieldCheck,
  Smartphone,
  Users,
  X,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { usePulseOps } from "@/stores/PulseOpsContext";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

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
    <div className="space-y-1.5 rounded-[10px] border border-rule-dark bg-track-dark p-3.5">
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-soft-dark">Continuous work safety</span>
        <span className="font-semibold tabular-nums text-surface">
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
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.45, ease: RF_EASE }}
          className={cn(
            "h-full rounded-full",
            overBreakThreshold ? "bg-alarm" : "bg-surface",
          )}
        />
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
    sessionId,
  } = usePulseOps();

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [attentionOnly, setAttentionOnly] = useState(false);

  // Workforce status & locality balance calculations directly from live twin state
  const workforceIntel = useMemo(() => {
    const onShift = snapshot.riders.filter((r) => r.status !== "OFF_SHIFT");
    const idle = onShift.filter((r) => r.status === "IDLE").length;
    const deliveringSingle = onShift.filter(
      (r) => r.status === "DELIVERING_SINGLE",
    ).length;
    const deliveringBatch = onShift.filter(
      (r) => r.status === "DELIVERING_BATCH",
    ).length;
    const approaching = onShift.filter(
      (r) => r.status === "APPROACHING_STORE" || r.status === "REPOSITIONING",
    ).length;
    const onBreak = onShift.filter((r) => r.status === "ON_BREAK").length;

    const delayedRiders = onShift.filter(
      (r) => deriveRiderDelayInfo(r, snapshot).isDelayed,
    );
    const highFatigueRiders = onShift.filter(
      (r) => r.consecWorkMin >= 82 && r.status !== "ON_BREAK",
    );

    const activeDuty = deliveringSingle + deliveringBatch + approaching;
    const utilizationPct =
      onShift.length > 0 ? Math.round((activeDuty / onShift.length) * 100) : 0;

    // Locality balancing per hub
    const zones = snapshot.stores.map((store) => {
      const zoneRiders = onShift.filter(
        (r) => (r.assignedStoreId ?? r.homeStoreId) === store.id,
      );
      const idleZone = zoneRiders.filter(
        (r) => r.status === "IDLE" && r.consecWorkMin < 105,
      ).length;
      const workingZone = zoneRiders.filter(
        (r) =>
          r.status === "DELIVERING_SINGLE" ||
          r.status === "DELIVERING_BATCH" ||
          r.status === "APPROACHING_STORE",
      ).length;
      const queuedOrders = store.queueCount + store.packedWaitCount;

      const balanceStatus: "Needs relief" | "Surplus standby" | "Balanced" =
        queuedOrders >= 5 && idleZone <= 1
          ? "Needs relief"
          : idleZone >= 3 && queuedOrders <= 4
            ? "Surplus standby"
            : "Balanced";

      return {
        store,
        total: zoneRiders.length,
        idleZone,
        workingZone,
        queuedOrders,
        balanceStatus,
      };
    });

    const surplusHubs = zones.filter((z) => z.balanceStatus === "Surplus standby");
    const pressuredHubs = zones.filter((z) => z.balanceStatus === "Needs relief");

    // Top urgent riders for attention-needed strip
    const attentionList = onShift
      .map((r) => ({ rider: r, delay: deriveRiderDelayInfo(r, snapshot) }))
      .filter((x) => x.delay.isDelayed || x.rider.consecWorkMin >= 85)
      .slice(0, 4);

    return {
      totalOnShift: onShift.length,
      idle,
      deliveringSingle,
      deliveringBatch,
      approaching,
      onBreak,
      delayedCount: delayedRiders.length,
      highFatigueCount: highFatigueRiders.length,
      utilizationPct,
      zones,
      surplusHubs,
      pressuredHubs,
      attentionList,
    };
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
      if (attentionOnly && !delay.isDelayed && r.consecWorkMin < 85) {
        return false;
      }

      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        loc.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q) ||
        delay.reason.toLowerCase().includes(q) ||
        r.assignedOrderIds.some((id) => String(id).includes(q))
      );
    });
  }, [snapshot, query, selectedLocality, statusFilter, attentionOnly]);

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
    const reliefCandidates = snapshot.riders
      .filter(
        (other) =>
          other.id !== rider.id &&
          other.status === "IDLE" &&
          other.consecWorkMin < 95,
      )
      .sort((a, b) => {
        const aSame = a.homeStoreId === storeId ? 0 : 1;
        const bSame = b.homeStoreId === storeId ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        return a.consecWorkMin - b.consecWorkMin;
      })
      .slice(0, 4);

    return {
      rider,
      delay,
      store,
      locality: resolveLocalityForPos(rider.pos, storeId),
      assignedOrders,
      reliefCandidates,
    };
  }, [selectedRiderId, snapshot]);

  return (
    <div className="space-y-4">
      {/* 1. Fleet Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-[20px] font-semibold text-surface">
            Fleet workforce &amp; locality balancing
          </h2>
          <p className="text-[13px] text-soft-dark">
            Monitor active rider utilization, shift safety limits, corridor delays, and cross-store reassignment capacity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-mint px-3 py-1 text-[12px] font-medium text-surface">
            {workforceIntel.totalOnShift} riders on shift
          </span>
          <span className="rounded-full bg-ok-wash px-3 py-1 text-[12px] font-medium text-ok-text">
            {workforceIntel.idle} idle standby
          </span>
          <Link
            href={
              sessionId
                ? `/rider?session_id=${encodeURIComponent(sessionId)}`
                : "/rider"
            }
            className="inline-flex items-center gap-1.5 rounded-full border border-forest bg-forest px-3 py-1 text-[12px] font-medium text-sidebar-ink transition-opacity hover:opacity-90"
          >
            <Smartphone className="h-3.5 w-3.5 text-pulse" />
            Mobile rider demo
          </Link>
        </div>
      </div>

      {/* 2. Fleet Health + 3. Locality Balancing & Reassignment Split */}
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: RF_EASE }}
        aria-label="Workforce health and locality balance"
        className="grid grid-cols-1 gap-4 xl:grid-cols-12"
      >
        {/* Left: Muted Mint Fleet Health & Status Breakdown */}
        <div className="flex flex-col justify-between space-y-4 rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-5">
          <div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-surface">
                <Users className="h-4 w-4 text-teal-text" />
                Fleet utilization
              </span>
              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-ok-text">
                <ShieldCheck className="h-3.5 w-3.5" />
                Max shift {snapshot.kpis.maxConsecWorkMin.toFixed(0)} / 120m
              </span>
            </div>

            <div className="mt-2 flex items-baseline gap-2.5">
              <span className="font-display text-[36px] font-semibold leading-none tabular-nums text-surface">
                {workforceIntel.utilizationPct}%
              </span>
              <span className="text-[13px] text-soft-dark">
                active on delivery or hub approach (
                {snapshot.kpis.ordersPerRiderHour.toFixed(1)} orders/rider-hr)
              </span>
            </div>

            {/* Stacked Fleet Mix Bar */}
            <div
              className="mt-4 flex h-3 overflow-hidden rounded-full bg-panel-dark"
              aria-hidden="true"
            >
              {[
                {
                  v: workforceIntel.deliveringBatch,
                  cls: "bg-rain",
                  title: "Batched trip",
                },
                {
                  v: workforceIntel.deliveringSingle,
                  cls: "bg-forest",
                  title: "Delivering",
                },
                {
                  v: workforceIntel.approaching,
                  cls: "bg-pulse",
                  title: "Approaching hub",
                },
                {
                  v: workforceIntel.idle,
                  cls: "bg-ok",
                  title: "Idle standby",
                },
                {
                  v: workforceIntel.onBreak,
                  cls: "bg-alarm",
                  title: "On break",
                },
              ].map((seg) => (
                <div
                  key={seg.title}
                  className={cn(
                    "h-full transition-[width] duration-500",
                    seg.cls,
                  )}
                  style={{
                    width: `${(seg.v / Math.max(1, workforceIntel.totalOnShift)) * 100}%`,
                  }}
                  title={`${seg.title}: ${seg.v}`}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-[12px] sm:grid-cols-3">
            {[
              {
                label: "Delivering",
                count: workforceIntel.deliveringSingle,
                dot: "bg-forest",
              },
              {
                label: "Batched trip",
                count: workforceIntel.deliveringBatch,
                dot: "bg-rain",
              },
              {
                label: "Approaching",
                count: workforceIntel.approaching,
                dot: "bg-pulse",
              },
              {
                label: "Idle standby",
                count: workforceIntel.idle,
                dot: "bg-ok",
              },
              {
                label: "On break",
                count: workforceIntel.onBreak,
                dot: "bg-alarm",
              },
              {
                label: "Near 90m break",
                count: workforceIntel.highFatigueCount,
                dot: "bg-alarm",
              },
            ].map((item) => (
              <div
                key={item.label}
                className="flex items-center justify-between rounded-[8px] border border-rule-dark/80 bg-panel-dark/85 px-2.5 py-2"
              >
                <span className="inline-flex items-center gap-1.5 text-soft-dark">
                  <span className={cn("h-2 w-2 rounded-full", item.dot)} />
                  {item.label}
                </span>
                <b className="font-semibold tabular-nums text-surface">
                  {item.count}
                </b>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Soft Ivory 5-Locality Balancing & Reassignment Matrix */}
        <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-2.5">
            <div>
              <h3 className="font-display text-[16px] font-semibold text-surface">
                Locality balancing &amp; reassignment readiness
              </h3>
              <p className="text-[13px] text-soft-dark">
                Standby riders vs. store pick queues across all 5 Bengaluru zones
              </p>
            </div>
            {selectedLocality !== "All locations" && (
              <button
                type="button"
                onClick={() => setSelectedLocality("All locations")}
                className="text-[12px] font-medium text-teal-text hover:underline"
              >
                Reset locality filter
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {workforceIntel.zones.map((z, idx) => {
              const isZoneSelected = selectedLocality === z.store.zone;
              return (
                <motion.button
                  key={z.store.id}
                  type="button"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2, delay: idx * 0.03, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.985 }}
                  onClick={() =>
                    setSelectedLocality(
                      isZoneSelected ? "All locations" : z.store.zone,
                    )
                  }
                  className={cn(
                    "rounded-[10px] border p-3 text-left transition-all duration-200",
                    isZoneSelected
                      ? "border-forest bg-mint/65 shadow-[0_6px_14px_rgba(32,45,41,0.08)] ring-1 ring-forest"
                      : "border-rule-dark bg-track-dark/65 hover:border-soft-dark hover:bg-track-dark",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[13px] font-semibold text-surface">
                      {z.store.code} · {z.store.zone}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
                        z.balanceStatus === "Needs relief"
                          ? "bg-alarm-wash text-alarm-text"
                          : z.balanceStatus === "Surplus standby"
                            ? "bg-ok-wash text-ok-text"
                            : "bg-base-wash text-soft-dark",
                      )}
                    >
                      {z.balanceStatus}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[12px] tabular-nums text-soft-dark">
                    <span>
                      {z.idleZone} idle / {z.total} fleet
                    </span>
                    <span>{z.queuedOrders} queued</span>
                  </div>
                </motion.button>
              );
            })}

            {/* Reassignment Opportunity Card */}
            <div className="flex flex-col justify-between rounded-[10px] border border-rule-dark bg-track-dark p-3">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-teal-text">
                <ArrowRightLeft className="h-3.5 w-3.5" />
                Reassignment cue
              </div>
              <p className="mt-1 text-[12px] leading-snug text-surface">
                {workforceIntel.pressuredHubs.length > 0 &&
                workforceIntel.surplusHubs.length > 0
                  ? `${workforceIntel.surplusHubs
                      .map((h) => h.store.code)
                      .join(", ")} have standby capacity to relieve ${workforceIntel.pressuredHubs
                      .map((h) => h.store.code)
                      .join(", ")}.`
                  : workforceIntel.idle > 0
                    ? `${workforceIntel.idle} idle riders available for immediate cross-hub dispatch.`
                    : "All available riders committed; monitor fatigue approaching 90m."}
              </p>
            </div>
          </div>
        </div>
      </motion.section>

      {/* 4. Attention-Needed Strip (Delayed Riders & Near-Break Alerts) */}
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.08, ease: RF_EASE }}
        aria-label="Riders needing immediate attention"
        className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-alarm-text" />
            <h3 className="font-display text-[15px] font-semibold text-surface">
              Attention needed ({workforceIntel.delayedCount} delayed ·{" "}
              {workforceIntel.highFatigueCount} near break threshold)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setAttentionOnly((v) => !v)}
            className={cn(
              "rounded-[8px] border px-3 py-1 text-[12px] font-medium transition-colors",
              attentionOnly
                ? "border-forest bg-forest text-sidebar-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
            )}
          >
            {attentionOnly ? "Showing attention only" : "Filter roster to attention"}
          </button>
        </div>

        {workforceIntel.attentionList.length === 0 ? (
          <p className="text-[13px] text-soft-dark">
            No delayed or high-fatigue riders flagged across active routes.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {workforceIntel.attentionList.map(({ rider, delay }, idx) => (
              <motion.div
                key={rider.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: idx * 0.035, ease: RF_EASE }}
                whileHover={{ y: -2 }}
                onClick={() => setSelectedRiderId(rider.id)}
                className="cursor-pointer rounded-[10px] border border-rule-dark bg-alarm-wash/55 p-3 transition-colors hover:border-alarm hover:shadow-[0_4px_12px_rgba(191,104,82,0.12)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[14px] font-semibold tabular-nums text-surface">
                    {rider.name}
                  </span>
                  <span className="text-[11px] font-medium tabular-nums text-alarm-text">
                    {delay.isDelayed
                      ? `+${delay.delayMinutes}m delay`
                      : `${Math.round(rider.consecWorkMin)}m work`}
                  </span>
                </div>
                <p className="mt-1 truncate text-[12px] text-surface">
                  {delay.isDelayed ? delay.reason : "Approaching 90m break"}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-soft-dark">
                  {resolveLocalityForPos(
                    rider.pos,
                    rider.assignedStoreId ?? rider.homeStoreId,
                  )}{" "}
                  · {rider.assignedOrderIds.length} orders
                </p>
              </motion.div>
            ))}
          </div>
        )}
      </motion.section>

      {/* 5. Rider Roster Table + 6. Rider Detail & Reassignment Drawer */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.12, ease: RF_EASE }}
        className="grid grid-cols-1 gap-4 xl:grid-cols-12"
      >
        <div
          className={cn(
            "overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
            inspectedRider ? "xl:col-span-8" : "xl:col-span-12",
          )}
        >
          {/* Compact Filter Controls Inside Roster Header */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-rule-dark px-4 py-3">
            <div className="flex items-center gap-2">
              <h3 className="font-display text-[15px] font-semibold text-surface">
                Active rider roster
              </h3>
              <span className="rounded-full bg-track-dark px-2.5 py-0.5 text-[12px] font-medium tabular-nums text-soft-dark">
                {filteredRiders.length} riders
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[190px] sm:w-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-soft-dark" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Rider ID, order #, delay..."
                  aria-label="Filter rider roster"
                  className="h-8 w-full rounded-[8px] border border-rule-dark bg-track-dark pr-2.5 pl-8 text-[13px] text-surface placeholder:text-soft-dark focus:border-surface focus:outline-none"
                />
              </div>

              <select
                aria-label="Filter riders by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-8 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] text-surface focus:outline-none"
              >
                <option value="ALL">All work states</option>
                <option value="IDLE">Idle standby</option>
                <option value="APPROACHING_STORE">Approaching hub</option>
                <option value="DELIVERING_SINGLE">Delivering</option>
                <option value="DELIVERING_BATCH">Batched trip</option>
                <option value="REPOSITIONING">Repositioning</option>
                <option value="ON_BREAK">On break</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-rule-dark bg-track-dark text-[12px] font-medium text-soft-dark">
                  <th className="px-4 py-3">Rider</th>
                  <th className="px-4 py-3">Zone / hub</th>
                  <th className="px-4 py-3">Work state</th>
                  <th className="px-4 py-3">Load</th>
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
                    const hubId = rider.assignedStoreId ?? rider.homeStoreId;
                    const loc = resolveLocalityForPos(rider.pos, hubId);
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
                          "cursor-pointer transition-all duration-150 hover:bg-track-dark/80",
                          selected &&
                            "bg-mint/50 shadow-[inset_3px_0_0_#E5AD48]",
                        )}
                      >
                        <td className="px-4 py-3.5 font-semibold tabular-nums text-surface">
                          {rider.name}
                          <span className="ml-1.5 text-[12px] font-normal text-soft-dark">
                            ({rider.currentSpeedKmh.toFixed(0)} km/h)
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="font-medium text-surface">
                            {loc}
                          </span>
                          <span className="block text-[11px] text-soft-dark">
                            Hub DS-{hubId + 1}
                          </span>
                        </td>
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
                            : "Standby"}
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
                            className="inline-flex h-8 items-center gap-1 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-teal-text hover:border-forest"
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

        {/* 6. Rider Detail & Reassignment Drawer */}
        <AnimatePresence mode="wait">
          {inspectedRider && (
            <motion.aside
              key={`rider-drawer-${inspectedRider.rider.id}`}
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 10 }}
              transition={{ duration: 0.22, ease: RF_EASE }}
              className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_8px_24px_rgba(25,44,38,0.06)] xl:col-span-4"
            >
            <div className="flex items-start justify-between border-b border-rule-dark pb-3">
              <div>
                <span className="text-[12px] font-medium text-teal-text">
                  Rider workforce detail
                </span>
                <h3 className="font-display text-[20px] font-semibold tabular-nums text-surface">
                  {inspectedRider.rider.name}
                </h3>
                <p className="inline-flex items-center gap-1 text-[13px] text-soft-dark">
                  <MapPin className="h-3.5 w-3.5" />
                  {inspectedRider.locality} · Home hub{" "}
                  {inspectedRider.store?.code ??
                    `DS-${inspectedRider.rider.homeStoreId + 1}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRiderId(null)}
                aria-label="Close rider detail panel"
                className="flex h-8 w-8 items-center justify-center rounded-[8px] text-soft-dark hover:bg-track-dark hover:text-surface"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <WorkTimeGuardrailGauge
              consecMin={inspectedRider.rider.consecWorkMin}
            />

            <dl className="space-y-2 rounded-[10px] border border-rule-dark bg-track-dark p-3.5 text-[13px]">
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
                <dt className="text-soft-dark">Shift headroom left</dt>
                <dd className="font-medium tabular-nums text-surface">
                  {Math.max(
                    0,
                    Math.round(90 - inspectedRider.rider.consecWorkMin),
                  )}{" "}
                  min before break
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

            <div className="space-y-1.5 rounded-[10px] border border-rule-dark bg-mint/70 p-3.5 text-[13px]">
              <p className="text-[12px] font-medium text-soft-dark">
                Operational explanation &amp; recovery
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
                    className="flex w-full items-center justify-between rounded-[9px] border border-rule-dark bg-track-dark px-3 py-2 text-[13px] hover:border-forest"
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

            {inspectedRider.reliefCandidates.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[12px] font-medium text-soft-dark">
                  Reassignment &amp; relief candidates
                </p>
                <div className="space-y-1.5">
                  {inspectedRider.reliefCandidates.map((alt) => (
                    <button
                      key={alt.id}
                      type="button"
                      onClick={() => setSelectedRiderId(alt.id)}
                      className="flex w-full items-center justify-between rounded-[9px] border border-rule-dark bg-ok-wash/60 px-3 py-1.5 text-left text-[12px] hover:border-ok"
                    >
                      <span className="font-semibold text-surface">
                        {alt.name} · Hub DS-{alt.homeStoreId + 1}
                      </span>
                      <span className="tabular-nums text-ok-text">
                        Idle · {Math.round(90 - alt.consecWorkMin)}m to break
                      </span>
                    </button>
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
              className="flex h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-pulse text-[14px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0] active:scale-[0.99]"
            >
              <Compass className="h-4 w-4" />
              Locate rider on live map
            </button>
          </motion.aside>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
