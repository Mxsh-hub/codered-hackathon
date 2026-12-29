"use client";

import { formatReasonLabel } from "./storeReasons";

import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowLeftRight,
  Clock,
  CloudRain,
  GitBranch,
  History,
  Layers,
  LifeBuoy,
  MapPin,
  Navigation,
  ThermometerSnowflake,
} from "lucide-react";
import { cn } from "@/lib";
import { RF_EASE, RF_SPRING_SNAPPY } from "@/components/ui/motion-primitives";
import type { EngineTraceEvent, EngineTraceEventType } from "@/types";

export interface DecisionEventTapeProps {
  events: EngineTraceEvent[];
  onSelectEntity?: (entity: { type: "store" | "rider" | "order"; id: number }) => void;
}

type EventFilter = "all" | "batches" | "failovers" | "safety" | "rescue";

const EVENT_GROUPS: Record<Exclude<EventFilter, "all">, EngineTraceEventType[]> = {
  batches: ["BATCH_FORMED", "ORDER_DEFERRED"],
  failovers: ["FAILOVER_TRIGGERED", "SKU_SUBSTITUTED"],
  safety: ["RAIN_CAP_ENGAGED", "THERMAL_CLAMP"],
  rescue: ["RESCUE_DISPATCHED", "REPOSITION_CMD"],
};

const EVENT_META: Record<
  EngineTraceEventType,
  {
    label: string;
    Icon: typeof Layers;
  }
> = {
  BATCH_FORMED: { label: "Trip", Icon: Layers },
  ORDER_DEFERRED: { label: "Waiting", Icon: Clock },
  FAILOVER_TRIGGERED: { label: "Store change", Icon: GitBranch },
  SKU_SUBSTITUTED: { label: "Item replaced", Icon: ArrowLeftRight },
  RESCUE_DISPATCHED: { label: "Rescue", Icon: LifeBuoy },
  RAIN_CAP_ENGAGED: { label: "Rain limits", Icon: CloudRain },
  REPOSITION_CMD: { label: "Rider moved", Icon: Navigation },
  THERMAL_CLAMP: { label: "Frozen food", Icon: ThermometerSnowflake },
};

const SEVERITY_STYLE: Record<
  EngineTraceEvent["severity"],
  {
    iconWrap: string;
    cardAccent: string;
    chipClass: string;
  }
> = {
  info: {
    iconWrap: "bg-rain-wash text-teal-text border-rain/35",
    cardAccent: "border-l-rain",
    chipClass: "border-rain/35 bg-rain-wash/65 text-teal-text",
  },
  warning: {
    iconWrap: "bg-pulse-wash text-amber-text border-pulse/45",
    cardAccent: "border-l-pulse",
    chipClass: "border-pulse/45 bg-pulse-wash/75 text-amber-text",
  },
  critical: {
    iconWrap: "bg-alarm-wash text-alarm-text border-alarm/40",
    cardAccent: "border-l-alarm",
    chipClass: "border-alarm/40 bg-alarm-wash/75 text-alarm-text",
  },
  success: {
    iconWrap: "bg-ok-wash text-ok-text border-ok/35",
    cardAccent: "border-l-ok",
    chipClass: "border-ok/35 bg-ok-wash/75 text-ok-text",
  },
};

export function DecisionEventTape({
  events,
  onSelectEntity,
}: DecisionEventTapeProps) {
  const reduced = Boolean(useReducedMotion());
  const [filter, setFilter] = React.useState<EventFilter>("all");

  const counts = React.useMemo(() => {
    const out: Record<EventFilter, number> = {
      all: events.length,
      batches: 0,
      failovers: 0,
      safety: 0,
      rescue: 0,
    };
    for (const ev of events) {
      if (EVENT_GROUPS.batches.includes(ev.type)) out.batches++;
      if (EVENT_GROUPS.failovers.includes(ev.type)) out.failovers++;
      if (EVENT_GROUPS.safety.includes(ev.type)) out.safety++;
      if (EVENT_GROUPS.rescue.includes(ev.type)) out.rescue++;
    }
    return out;
  }, [events]);

  const visibleEvents = React.useMemo(() => {
    if (filter === "all") return events;
    const allowed = EVENT_GROUPS[filter];
    return events.filter((ev) => allowed.includes(ev.type));
  }, [events, filter]);

  const tabs: Array<{ id: EventFilter; label: string }> = [
    { id: "all", label: "All" },
    { id: "batches", label: "Trips" },
    { id: "failovers", label: "Store changes" },
    { id: "safety", label: "Safety" },
    { id: "rescue", label: "Rescue" },
  ];

  return (
    <section
      aria-label="Recent decisions"
      className="flex h-full flex-col rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
              Recent decisions
            </h2>
          </div>
          <p className="mt-0.5 text-[12px] text-soft-dark">
            Select a decision to see the rider, order or store on Street Map.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Filter decision events"
          className="flex flex-wrap items-center gap-1 rounded-[10px] border border-rule-dark bg-graphite p-1"
        >
          {tabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "relative inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                  active ? "text-surface" : "text-soft-dark hover:text-surface",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="xray-event-filter-pill"
                    aria-hidden="true"
                    transition={reduced ? { duration: 0 } : RF_SPRING_SNAPPY}
                    className="absolute inset-0 rounded-[7px] bg-[#faf9f4] shadow-[0_1px_2px_rgba(25,44,38,0.08)]"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                <span className="relative z-10 rounded-full bg-rule-dark/45 px-1.5 text-[10px] font-semibold text-surface tabular-nums">
                  {counts[tab.id]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {visibleEvents.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-[12px] border border-dashed border-rule-dark bg-track-dark/60 px-4 py-10 text-center">
          <History className="h-5 w-5 text-muted-dark" aria-hidden="true" />
          <p className="mt-2 font-display text-[13.5px] font-semibold text-surface">
            No matching decisions in this update
          </p>
          <p className="mt-0.5 text-[12px] text-soft-dark">
            Simulate rain or an empty store to see how deliveries change.
          </p>
        </div>
      ) : (
        <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
          <AnimatePresence initial={false} mode="popLayout">
            {visibleEvents.map((ev) => {
              const meta = EVENT_META[ev.type] ?? {
                label: ev.type.replace(/_/g, " "),
                Icon: Layers,
              };
              const sev = SEVERITY_STYLE[ev.severity] ?? SEVERITY_STYLE.info;
              const Icon = meta.Icon;
              const targetType = ev.target_type;
              const targetId = ev.target_id;
              const hasTarget = targetType !== null && targetId !== null;

              const inner = (
                <>
                  <span
                    className={cn(
                      "mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border",
                      sev.iconWrap,
                    )}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "rounded-full border px-1.5 py-0.5 text-[9.5px] font-bold leading-none uppercase tracking-[0.04em]",
                            sev.chipClass,
                          )}
                        >
                          {meta.label}
                        </span>
                        <span className="font-display text-[13px] font-semibold text-surface">
                          {ev.title}
                        </span>
                      </div>
                      <span className="text-[11px] font-medium text-muted-dark tabular-nums">
                        {ev.clock} · Minute {Number.isFinite(ev.sim_min) ? ev.sim_min.toFixed(1) : "0.0"}
                      </span>
                    </div>

                    <p className="mt-1 text-[12px] leading-snug text-soft-dark">
                      {ev.type === "FAILOVER_TRIGGERED"
                        ? ev.detail.replace(/\(([a-z0-9_]+)\)/, (_, reason) => "(" + formatReasonLabel(reason) + ")")
                        : ev.detail}
                    </p>

                    {hasTarget && ev.target_type && ev.target_id !== null && (
                      <div className="mt-1.5 inline-flex items-center gap-1 rounded-[6px] border border-rule-dark bg-panel-dark px-2 py-0.5 text-[10.5px] font-semibold text-forest transition-colors group-hover:border-forest group-hover:bg-forest group-hover:text-sidebar-ink">
                        <MapPin className="h-2.5 w-2.5" aria-hidden="true" />
                        View {ev.target_type} #{ev.target_id} on Street Map
                      </div>
                    )}
                  </div>
                </>
              );

              return (
                <motion.div
                  key={ev.id}
                  layout
                  initial={reduced ? { opacity: 1 } : { opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, x: 10 }}
                  transition={{ duration: reduced ? 0 : 0.22, ease: RF_EASE }}
                >
                    {targetType && targetId !== null ? (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectEntity?.({
                          type: targetType,
                          id: targetId,
                        })
                      }
                      className={cn(
                        "group flex w-full items-start gap-3 rounded-[11px] border border-l-[3.5px] border-rule-dark bg-[#faf9f4] p-3 text-left transition-all hover:border-forest/45 hover:shadow-[0_6px_16px_-12px_rgba(25,44,38,0.28)]",
                        sev.cardAccent,
                      )}
                    >
                      {inner}
                    </button>
                  ) : (
                    <article
                      className={cn(
                        "flex items-start gap-3 rounded-[11px] border border-l-[3.5px] border-rule-dark bg-[#faf9f4] p-3",
                        sev.cardAccent,
                      )}
                    >
                      {inner}
                    </article>
                  )}
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </section>
  );
}
