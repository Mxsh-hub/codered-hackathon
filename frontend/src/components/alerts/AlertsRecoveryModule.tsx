"use client";

import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  CheckCircle2,
  Clock,
  CloudRain,
  Compass,
  Flame,
  PackageX,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Trash2,
  Truck,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { ObstacleType } from "@/types";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

const CHAOS_PRESET_BUTTONS: Array<{
  id: string;
  label: string;
  desc: string;
}> = [
  {
    id: "PRESET_CASCADING_STOCKOUT",
    label: "Cascading stockout",
    desc: "DS-1/DS-2 A-SKU depletion + van delay",
  },
  {
    id: "PRESET_FLEET_STRIKE_40",
    label: "40% fleet strike",
    desc: "City-wide -40% rider dropout",
  },
  {
    id: "PRESET_BLACK_SWAN_MONSOON",
    label: "Black swan monsoon",
    desc: "Storm + waterlogging + fleet + DS-1",
  },
  {
    id: "PRESET_DS1_TOTAL_SHUTDOWN",
    label: "DS-1 shutdown",
    desc: "Koramangala 100% closed 60m",
  },
];

const OBSTACLE_TYPES: ObstacleType[] = [
  "WEATHER_STORM",
  "SKU_STOCKOUT",
  "FLEET_SHORTAGE",
  "ROAD_WATERLOGGING",
  "FLASH_DEMAND_SURGE",
  "STORE_PICKER_OUTAGE",
  "RIDER_BREAKDOWN",
  "RESTOCK_VAN_DELAY",
  "GATE_GRIDLOCK",
  "FLEET_FATIGUE_WAVE",
];

type IncidentFilter =
  | "ALL"
  | "Active"
  | "Acknowledged"
  | "Critical"
  | "Warning"
  | "Recovered";

export function AlertsRecoveryModule() {
  const {
    snapshot,
    incidents,
    toggleAcknowledgeIncident,
    setActiveSection,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedMapEntity,
    connectionMode,
    sessionId,
    rawRegime,
    activeObstacles,
    activeOverrides,
    toggleDisruption,
    applyOverride,
    applyChaosPreset,
    createObstacle,
    removeObstacle,
  } = usePulseOps();

  const [filter, setFilter] = useState<IncidentFilter>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(
    incidents[0]?.id ?? null,
  );
  const [stockoutStoreChoice, setStockoutStoreChoice] = useState<number>(
    snapshot.stockoutStoreId ?? 0,
  );
  const [customObstacleType, setCustomObstacleType] =
    useState<ObstacleType>("ROAD_WATERLOGGING");
  const [customSeverity, setCustomSeverity] = useState<number>(0.8);
  const [customDurationMin, setCustomDurationMin] = useState<number>(45);
  const [opsBusy, setOpsBusy] = useState(false);
  const [opsFeedback, setOpsFeedback] = useState<string | null>(null);

  const runOpsAction = async (label: string, fn: () => Promise<void>) => {
    setOpsBusy(true);
    setOpsFeedback(null);
    try {
      await fn();
      setOpsFeedback(label);
    } catch (err) {
      setOpsFeedback(
        err instanceof Error ? err.message : "Operator action failed",
      );
    } finally {
      setOpsBusy(false);
    }
  };

  const filteredIncidents = useMemo(() => {
    return incidents.filter((inc) => {
      if (filter === "ALL") return true;
      if (filter === "Active") return inc.status === "Active";
      if (filter === "Acknowledged") return inc.status === "Acknowledged";
      if (filter === "Recovered") return inc.status === "Recovered";
      if (filter === "Critical") return inc.severity === "Critical";
      if (filter === "Warning") return inc.severity === "Warning";
      return true;
    });
  }, [incidents, filter]);

  const activeIncident = useMemo(
    () =>
      filteredIncidents.find((i) => i.id === selectedId) ??
      filteredIncidents[0] ??
      null,
    [filteredIncidents, selectedId],
  );

  return (
    <div className="space-y-4">
      {/* Live Disruption, Override & Chaos Studio Controls */}
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: RF_EASE }}
        aria-label="Live disruption, override, and chaos controls"
        className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sliders className="h-4 w-4 text-pulse" />
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Disruption, override &amp; chaos controls
            </h2>
            <span className="rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-medium text-surface">
              {connectionMode === "backend" && sessionId
                ? `Live Gateway · ${sessionId.slice(0, 8)} · ${rawRegime}`
                : `Local twin · ${rawRegime}`}
            </span>
          </div>
          {opsFeedback && (
            <span className="text-[12px] font-medium text-teal-text">
              {opsFeedback}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 1. Live Disruptions */}
          <div className="space-y-2.5 rounded-[10px] border border-rule-dark bg-track-dark p-3.5 lg:col-span-4">
            <p className="text-[12px] font-semibold uppercase tracking-wide text-soft-dark">
              Disruption toggles
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={opsBusy}
                onClick={() =>
                  void runOpsAction(
                    `Rain ${snapshot.isRaining ? "cleared" : "activated"}`,
                    () =>
                      toggleDisruption({
                        type: "RAIN",
                        active: !snapshot.isRaining,
                      }),
                  )
                }
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-50",
                  snapshot.isRaining
                    ? "border-rain bg-rain-wash text-teal-text"
                    : "border-rule-dark bg-panel-dark text-surface hover:border-surface",
                )}
              >
                <CloudRain className="h-3.5 w-3.5" />
                Rain {snapshot.isRaining ? "ON" : "OFF"}
              </button>

              <button
                type="button"
                disabled={opsBusy}
                onClick={() =>
                  void runOpsAction(
                    `Fleet drop ${snapshot.fleetDropActive ? "cleared" : "activated"}`,
                    () =>
                      toggleDisruption({
                        type: "FLEET_DROP",
                        active: !snapshot.fleetDropActive,
                      }),
                  )
                }
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-50",
                  snapshot.fleetDropActive
                    ? "border-alarm bg-alarm-wash text-alarm-text"
                    : "border-rule-dark bg-panel-dark text-surface hover:border-surface",
                )}
              >
                <Truck className="h-3.5 w-3.5" />
                Fleet drop {snapshot.fleetDropActive ? "ON" : "OFF"}
              </button>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <select
                aria-label="Stockout store selector"
                value={stockoutStoreChoice}
                onChange={(e) => setStockoutStoreChoice(Number(e.target.value))}
                className="h-8 min-w-0 flex-1 rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[12px] text-surface focus:outline-none"
              >
                {snapshot.stores.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.code} · {st.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={opsBusy}
                onClick={() => {
                  const isCurrentlyOut =
                    snapshot.stockoutStoreId === stockoutStoreChoice;
                  void runOpsAction(
                    `DS-${stockoutStoreChoice + 1} stockout ${isCurrentlyOut ? "cleared" : "triggered"}`,
                    () =>
                      toggleDisruption({
                        type: "STOCKOUT",
                        storeId: stockoutStoreChoice,
                        active: !isCurrentlyOut,
                      }),
                  );
                }}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1 rounded-[6px] border px-2.5 text-[12px] font-medium disabled:opacity-50",
                  snapshot.stockoutStoreId === stockoutStoreChoice
                    ? "border-alarm bg-alarm-wash text-alarm-text"
                    : "border-rule-dark bg-panel-dark text-surface hover:border-surface",
                )}
              >
                <PackageX className="h-3.5 w-3.5" />
                {snapshot.stockoutStoreId === stockoutStoreChoice
                  ? "Clear stockout"
                  : "Trigger stockout"}
              </button>
            </div>
          </div>

          {/* 2. Policy Overrides */}
          <div className="space-y-2.5 rounded-[10px] border border-rule-dark bg-track-dark p-3.5 lg:col-span-4">
            <p className="text-[12px] font-semibold uppercase tracking-wide text-soft-dark">
              Policy overrides
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={opsBusy}
                onClick={() =>
                  void runOpsAction(
                    `Kill-switch ${activeOverrides.killSwitchToBaseline ? "off" : "to baseline"}`,
                    () =>
                      applyOverride({
                        killSwitchToBaseline:
                          !activeOverrides.killSwitchToBaseline,
                      }),
                  )
                }
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium disabled:opacity-50",
                  activeOverrides.killSwitchToBaseline
                    ? "border-alarm bg-alarm text-[#F4F5F0]"
                    : "border-rule-dark bg-panel-dark text-surface hover:border-surface",
                )}
              >
                Kill-switch baseline:{" "}
                {activeOverrides.killSwitchToBaseline ? "ON" : "OFF"}
              </button>

              <button
                type="button"
                disabled={opsBusy}
                onClick={() =>
                  void runOpsAction("Forced fleet rebalance dispatched", () =>
                    applyOverride({ forceRebalance: true }),
                  )
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 text-[12px] font-medium text-teal-text hover:border-surface disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Force rebalance
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 text-[12px]">
              <label className="block">
                <span className="text-soft-dark">Max batch</span>
                <select
                  aria-label="Max batch override"
                  value={
                    activeOverrides.maxBatchOverride === null
                      ? "auto"
                      : String(activeOverrides.maxBatchOverride)
                  }
                  onChange={(e) => {
                    const val =
                      e.target.value === "auto"
                        ? null
                        : Number(e.target.value);
                    void runOpsAction(
                      `Max batch override: ${val ?? "Auto"}`,
                      () => applyOverride({ maxBatchOverride: val }),
                    );
                  }}
                  className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-surface focus:outline-none"
                >
                  <option value="auto">Auto (regime)</option>
                  <option value="1">1 (single)</option>
                  <option value="2">2 (rain cap)</option>
                  <option value="3">3 (dry max)</option>
                </select>
              </label>

              <label className="block">
                <span className="text-soft-dark">Flex credit</span>
                <select
                  aria-label="Nudge credit override"
                  value={
                    activeOverrides.nudgeCreditInr === null
                      ? "auto"
                      : String(activeOverrides.nudgeCreditInr)
                  }
                  onChange={(e) => {
                    const val =
                      e.target.value === "auto"
                        ? null
                        : Number(e.target.value);
                    void runOpsAction(
                      `Nudge credit: ${val !== null ? `₹${val}` : "Auto"}`,
                      () => applyOverride({ nudgeCreditInr: val }),
                    );
                  }}
                  className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-surface focus:outline-none"
                >
                  <option value="auto">Auto</option>
                  <option value="0">₹0 (off)</option>
                  <option value="10">₹10</option>
                  <option value="15">₹15</option>
                </select>
              </label>
            </div>
          </div>

          {/* 3. Chaos Presets & Custom Obstacle */}
          <div className="space-y-2.5 rounded-[10px] border border-rule-dark bg-track-dark p-3.5 lg:col-span-4">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-soft-dark">
                Chaos engine presets
              </p>
              <span className="text-[11px] tabular-nums text-soft-dark">
                {activeObstacles.filter((o) => o.active).length} active
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {CHAOS_PRESET_BUTTONS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={opsBusy || connectionMode !== "backend"}
                  title={preset.desc}
                  onClick={() =>
                    void runOpsAction(`Applied ${preset.label}`, () =>
                      applyChaosPreset(preset.id),
                    )
                  }
                  className="inline-flex h-8 items-center gap-1 rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[11px] font-medium text-surface hover:border-forest disabled:opacity-45"
                >
                  <Flame className="h-3 w-3 shrink-0 text-pulse" />
                  <span className="truncate">{preset.label}</span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 pt-1">
              <select
                aria-label="Custom obstacle type"
                value={customObstacleType}
                onChange={(e) =>
                  setCustomObstacleType(e.target.value as ObstacleType)
                }
                className="h-8 min-w-0 flex-1 rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[11px] text-surface focus:outline-none"
              >
                {OBSTACLE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={0.1}
                max={1.0}
                step={0.1}
                value={customSeverity}
                onChange={(e) =>
                  setCustomSeverity(
                    Math.max(0.1, Math.min(1, Number(e.target.value) || 0.5)),
                  )
                }
                aria-label="Obstacle severity"
                title="Severity (0.1 - 1.0)"
                className="h-8 w-14 rounded-[6px] border border-rule-dark bg-panel-dark px-1.5 text-[11px] tabular-nums text-surface focus:outline-none"
              />
              <input
                type="number"
                min={5}
                max={240}
                step={5}
                value={customDurationMin}
                onChange={(e) =>
                  setCustomDurationMin(
                    Math.max(5, Math.min(240, Number(e.target.value) || 30)),
                  )
                }
                aria-label="Obstacle duration minutes"
                title="Duration (min)"
                className="h-8 w-14 rounded-[6px] border border-rule-dark bg-panel-dark px-1.5 text-[11px] tabular-nums text-surface focus:outline-none"
              />
              <button
                type="button"
                disabled={opsBusy || connectionMode !== "backend"}
                onClick={() =>
                  void runOpsAction(
                    `Injected ${customObstacleType.replaceAll("_", " ")}`,
                    () =>
                      createObstacle({
                        obstacle_type: customObstacleType,
                        severity: customSeverity,
                        duration_min: customDurationMin,
                      }),
                  )
                }
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[6px] bg-pulse px-2.5 text-[11px] font-semibold text-ink hover:bg-pulse-deep hover:text-[#F4F5F0] disabled:opacity-45"
              >
                <Plus className="h-3 w-3" />
                Inject
              </button>
            </div>
          </div>
        </div>

        {/* Active Stacked Obstacles Strip */}
        {activeObstacles.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-rule-dark pt-3">
            <span className="text-[12px] font-medium text-soft-dark">
              Active obstacles:
            </span>
            {activeObstacles.map((obs) => (
              <div
                key={obs.obstacle_id}
                className="inline-flex items-center gap-2 rounded-full border border-rule-dark bg-track-dark px-3 py-1 text-[12px]"
              >
                <span className="font-medium text-surface">
                  {obs.obstacle_type.replaceAll("_", " ")}
                </span>
                <span className="text-[11px] tabular-nums text-soft-dark">
                  sev {obs.severity.toFixed(1)} · {Math.round(obs.start_min)}m
                  {obs.end_min ? `–${Math.round(obs.end_min)}m` : ""}
                </span>
                <button
                  type="button"
                  disabled={opsBusy}
                  onClick={() =>
                    void runOpsAction(`Removed ${obs.obstacle_id}`, () =>
                      removeObstacle(obs.obstacle_id),
                    )
                  }
                  aria-label={`Remove obstacle ${obs.obstacle_id}`}
                  className="text-alarm-text hover:text-ink disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </motion.section>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-panel-dark p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
          {(
            [
              ["ALL", "All"],
              ["Active", "Active"],
              ["Acknowledged", "Acknowledged"],
              ["Critical", "Critical"],
              ["Warning", "Warning"],
              ["Recovered", "Recovered"],
            ] as const
          ).map(([tab, label]) => {
            const active = filter === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={cn(
                  "relative rounded-[9px] border px-3 py-1.5 text-[12px] font-medium transition-colors",
                  active
                    ? "border-forest text-sidebar-ink"
                    : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="alerts-filter-pill"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className="absolute inset-0 rounded-[8px] bg-forest shadow-[0_2px_8px_rgba(32,45,41,0.18)]"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            );
          })}
        </div>

        <p className="text-[13px] text-soft-dark">
          {incidents.length} deterministic twin incidents detected · Local operator review
        </p>
      </div>

      {/* Incident List + 7-Point Recovery Timeline Console */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2.5 lg:col-span-5">
          {filteredIncidents.length === 0 ? (
            <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-8 text-center text-[13px] text-soft-dark">
              No incidents match this filter.
            </div>
          ) : (
            filteredIncidents.map((inc, idx) => {
              const isSelected = activeIncident?.id === inc.id;
              const dotTone =
                inc.severity === "Critical"
                  ? "bg-alarm"
                  : inc.severity === "Warning"
                    ? "bg-pulse"
                    : "bg-base";
              return (
                <motion.div
                  key={inc.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.22, delay: Math.min(idx, 6) * 0.035, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.99 }}
                  onClick={() => setSelectedId(inc.id)}
                  className={cn(
                    "cursor-pointer rounded-[14px] border p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-all duration-200",
                    isSelected
                      ? "border-pulse bg-mint/65 shadow-[0_6px_16px_rgba(229,173,72,0.16)] ring-1 ring-pulse/60"
                      : "border-rule-dark bg-panel-dark hover:border-forest/55 hover:shadow-[0_4px_12px_rgba(25,44,38,0.05)]",
                  )}
                >
                  <div className="flex gap-3">
                    <span
                      className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dotTone)}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[13px] text-soft-dark">
                          {inc.timestamp} ·{" "}
                          <strong className="font-medium text-surface">
                            {inc.affectedEntity}
                          </strong>
                        </span>
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                            inc.status === "Acknowledged"
                              ? TELEMETRY_TONE_BADGE.healthy
                              : inc.status === "Recovered"
                                ? TELEMETRY_TONE_BADGE.neutral
                                : TELEMETRY_TONE_BADGE.warning,
                          )}
                        >
                          {inc.status}
                        </span>
                      </div>

                      <h3 className="font-display text-[15px] font-semibold text-surface">
                        {inc.title}
                      </h3>

                      <p className="text-[13px] leading-relaxed text-soft-dark">
                        {inc.shortExplanation}
                      </p>
                    </div>
                  </div>
                </motion.div>
              );
            })
          )}
        </div>

        <div className="lg:col-span-7">
          <AnimatePresence mode="wait">
          {!activeIncident ? (
            <motion.div
              key="incident-empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="rounded-[14px] border border-rule-dark bg-panel-dark p-10 text-center text-[13px] text-soft-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
            >
              Select an incident on the left to inspect why it happened, policy choice, and recovery timeline.
            </motion.div>
          ) : (
            <motion.div
              key={`incident-detail-${activeIncident.id}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: RF_EASE }}
              className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-alarm-text" />
                    <h2 className="font-display text-[18px] font-semibold text-surface">
                      {activeIncident.title}
                    </h2>
                  </div>
                  <p className="mt-1 text-[13px] text-soft-dark">
                    Detected at {activeIncident.timestamp} · Entity:{" "}
                    <span className="text-surface">
                      {activeIncident.affectedEntity}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      toggleAcknowledgeIncident(activeIncident.id)
                    }
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-[6px] border px-3 text-[13px] font-medium transition-colors",
                      activeIncident.status === "Acknowledged"
                        ? "border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
                        : "border-transparent bg-ok-wash text-ok-text",
                    )}
                  >
                    {activeIncident.status === "Acknowledged" ? (
                      <>
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reopen incident
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Acknowledge
                      </>
                    )}
                  </button>

                  {activeIncident.targetView && (
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          activeIncident.targetView === "dark-stores" &&
                          typeof activeIncident.targetId === "number"
                        ) {
                          setSelectedStoreId(activeIncident.targetId);
                          setActiveSection("dark-stores");
                        } else if (
                          activeIncident.targetView === "riders" &&
                          typeof activeIncident.targetId === "number"
                        ) {
                          setSelectedRiderId(activeIncident.targetId);
                          setActiveSection("riders");
                        } else {
                          setSelectedMapEntity(
                            typeof activeIncident.targetId === "number"
                              ? {
                                  type: "store",
                                  id: activeIncident.targetId,
                                }
                              : null,
                          );
                          setActiveSection("live-operations");
                        }
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-teal-text hover:border-surface"
                    >
                      <Compass className="h-3.5 w-3.5" />
                      Investigate entity
                    </button>
                  )}
                </div>
              </div>

              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-forest/35">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    1. What happened
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-surface">
                    {activeIncident.whatHappened}
                  </dd>
                </div>

                <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-forest/35">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    2. Why it happened
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-surface">
                    {activeIncident.whyItHappened}
                  </dd>
                </div>

                <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-forest/35">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    3. Affected scope
                  </dt>
                  <dd className="mt-1 text-[13px] text-surface">
                    {activeIncident.affectedEntity} ·{" "}
                    {activeIncident.affectedOrders.length > 0
                      ? activeIncident.affectedOrders.join(", ")
                      : "Store-level SLA exposure"}
                  </dd>
                </div>

                <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-forest/35">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    4. Recovery action
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-teal-text">
                    {activeIncident.actionTaken}
                  </dd>
                </div>

                <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-forest/35">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    5. Selection rationale
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-surface">
                    {activeIncident.whyActionSelected}
                  </dd>
                </div>

                <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-forest/35">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    6. Recovery status &amp; 7. Twin impact
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-ok-text">
                    {activeIncident.recoveryStatus} —{" "}
                    {activeIncident.measurableImpact}
                  </dd>
                </div>
              </dl>

              <div>
                <div className="mb-3 flex items-center gap-1.5 font-display text-[15px] font-semibold text-surface">
                  <Clock className="h-4 w-4 text-pulse" />
                  Decision timeline
                </div>
                <ol className="space-y-3 border-l border-rule-dark pl-4">
                  {activeIncident.timeline.map((step, i) => (
                    <motion.li
                      key={`${step.time}-${i}`}
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.2, delay: i * 0.04, ease: RF_EASE }}
                      className="relative"
                    >
                      <span
                        className="absolute top-1.5 -left-[21px] h-2.5 w-2.5 rounded-full border border-panel-dark bg-teal-text"
                        aria-hidden="true"
                      />
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13px] font-semibold text-surface">
                          {step.step}
                        </span>
                        <span className="text-[12px] tabular-nums text-soft-dark">
                          {step.time}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[13px] text-soft-dark">
                        {step.detail}
                      </p>
                    </motion.li>
                  ))}
                </ol>
              </div>
            </motion.div>
          )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
