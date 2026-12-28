"use client";

import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowRight,
  Bike,
  CheckCircle2,
  Clock,
  Compass,
  Cpu,
  Layers,
  Navigation,
  Package,
  Radar,
} from "lucide-react";
import { cn } from "@/lib";
import { RF_EASE, RF_SPRING_SNAPPY } from "@/components/ui/motion-primitives";
import type { EngineTraceBatchItem } from "@/types";

export interface MilpBatchMatrixProps {
  batches: EngineTraceBatchItem[];
  deferredOrderIds: number[];
  solverBackend: string;
  solverLatencyMs: number;
  candidateBatchCount: number;
  batchedOrderCount: number;
  singletonCount: number;
  maxBatchCap: number;
  isRaining: boolean;
  onInspectEntity?: (entity: { type: "store" | "rider" | "order"; id: number }) => void;
}

type BatchFilter = "all" | "multi" | "singleton" | "lookahead";

function safeNum(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

export function MilpBatchMatrix({
  batches,
  deferredOrderIds,
  solverBackend,
  solverLatencyMs,
  candidateBatchCount,
  batchedOrderCount,
  singletonCount,
  maxBatchCap,
  isRaining,
  onInspectEntity,
}: MilpBatchMatrixProps) {
  const reduced = Boolean(useReducedMotion());
  const [filter, setFilter] = React.useState<BatchFilter>("all");

  const multiCount = batches.filter((b) => b.is_batched || b.batch_size >= 2).length;
  const lookaheadCount = batches.filter((b) => b.is_enroute_lookahead).length;
  const singleCardCount = batches.filter((b) => !b.is_batched && b.batch_size < 2).length;

  const filteredBatches = React.useMemo(() => {
    const sorted = [...batches].sort((a, b) => {
      if (b.batch_size !== a.batch_size) return b.batch_size - a.batch_size;
      return safeNum(b.distance_saved_km) - safeNum(a.distance_saved_km);
    });
    if (filter === "multi") return sorted.filter((b) => b.is_batched || b.batch_size >= 2);
    if (filter === "singleton") return sorted.filter((b) => !b.is_batched && b.batch_size < 2);
    if (filter === "lookahead") return sorted.filter((b) => b.is_enroute_lookahead);
    return sorted;
  }, [batches, filter]);

  const totalKmSaved = React.useMemo(
    () => batches.reduce((sum, b) => sum + Math.max(0, safeNum(b.distance_saved_km)), 0),
    [batches],
  );

  const filterTabs: Array<{ id: BatchFilter; label: string; count: number }> = [
    { id: "all", label: "All plans", count: batches.length },
    { id: "multi", label: "Multi-order", count: multiCount },
    { id: "singleton", label: "Singletons", count: singleCardCount },
    { id: "lookahead", label: "Lookahead", count: lookaheadCount },
  ];

  return (
    <section
      aria-label="MILP batch assignment matrix"
      className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      {/* Header + solver metadata bar */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
              MILP Micro-Batch Matrix
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-forest px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-sidebar-ink">
              <Cpu className="h-3 w-3 text-pulse" aria-hidden="true" />
              {solverBackend}
            </span>
            <span className="inline-flex items-center rounded-full border border-rule-dark bg-[#faf9f4] px-2 py-0.5 text-[11px] font-medium text-soft-dark tabular-nums">
              Cap {maxBatchCap}×{isRaining ? " · rain clamped" : ""}
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-soft-dark">
            Orders grouped into directional micro-batches and matched to riders to minimize cost and dead km.
          </p>
        </div>

        {/* Filter pills */}
        <div
          role="tablist"
          aria-label="Filter batch assignments"
          className="flex flex-wrap items-center gap-1 rounded-[10px] border border-rule-dark bg-graphite p-1"
        >
          {filterTabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "relative inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                  active ? "text-surface" : "text-soft-dark hover:text-surface",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="xray-milp-filter-pill"
                    aria-hidden="true"
                    transition={reduced ? { duration: 0 } : RF_SPRING_SNAPPY}
                    className="absolute inset-0 rounded-[7px] bg-[#faf9f4] shadow-[0_1px_2px_rgba(25,44,38,0.08)]"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                <span className="relative z-10 rounded-full bg-rule-dark/45 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-surface tabular-nums">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Crisp KPI Summary Bar */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {[
          { label: "Solver Latency", value: `${safeNum(solverLatencyMs).toFixed(1)} ms`, tone: "text-surface" },
          { label: "Candidate Batches", value: String(safeNum(candidateBatchCount)), tone: "text-surface" },
          { label: "Batched Orders", value: String(safeNum(batchedOrderCount)), tone: "text-amber-text" },
          { label: "Singletons", value: String(safeNum(singletonCount)), tone: "text-soft-dark" },
          {
            label: "Deferred",
            value: String(deferredOrderIds.length),
            tone: deferredOrderIds.length > 0 ? "text-alarm-text" : "text-ok-text",
          },
          { label: "Distance Saved", value: `${totalKmSaved.toFixed(2)} km`, tone: "text-teal-text" },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-[10px] border border-rule-dark/80 bg-[#faf9f4] px-3 py-2"
          >
            <div className="text-[10.5px] font-medium uppercase tracking-[0.04em] text-muted-dark">
              {stat.label}
            </div>
            <div className={cn("mt-0.5 font-display text-[17px] font-semibold tabular-nums", stat.tone)}>
              {stat.value}
            </div>
          </div>
        ))}
      </div>

      {/* Orders -> Micro-Batches -> Riders Flow Grid */}
      {filteredBatches.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-rule-dark bg-track-dark/60 px-4 py-10 text-center">
          <Package className="h-6 w-6 text-muted-dark" aria-hidden="true" />
          <p className="mt-2 font-display text-[14px] font-semibold text-surface">
            No {filter === "all" ? "active" : filter} batch assignments on this tick
          </p>
          <p className="mt-0.5 text-[12px] text-soft-dark">
            Try switching filters or advancing the live engine clock.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <AnimatePresence mode="popLayout" initial={false}>
            {filteredBatches.map((batch) => {
              const isMulti = batch.is_batched || batch.batch_size >= 2;
              const stopSeq =
                batch.route_stop_order_ids.length > 0
                  ? batch.route_stop_order_ids
                  : batch.order_ids;

              return (
                <motion.article
                  key={`${batch.rider_id}-${batch.order_ids.join("-")}`}
                  layout
                  initial={reduced ? { opacity: 1 } : { opacity: 0, y: 10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
                  transition={{ duration: reduced ? 0 : 0.22, ease: RF_EASE }}
                  className={cn(
                    "rf-card-elevate flex flex-col justify-between rounded-[12px] border p-3.5",
                    isMulti
                      ? "border-pulse/65 bg-[#faf9f4] shadow-[0_8px_20px_-14px_rgba(140,92,8,0.3)]"
                      : "border-rule-dark bg-track-dark/65",
                  )}
                >
                  {/* Top badge strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-bold tracking-[0.03em] tabular-nums",
                          isMulti
                            ? "border-pulse/55 bg-pulse-wash text-amber-text"
                            : "border-rule-dark bg-panel-dark text-soft-dark",
                        )}
                      >
                        {batch.batch_size}× {isMulti ? "BATCH" : "SINGLE"}
                      </span>
                      {batch.is_enroute_lookahead && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rain/40 bg-rain-wash px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.03em] text-teal-text">
                          <Radar className="h-2.5 w-2.5" aria-hidden="true" />
                          En-route
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onInspectEntity?.({ type: "store", id: batch.store_id })}
                      className="rounded-[6px] border border-rule-dark bg-panel-dark px-1.5 py-0.5 text-[10.5px] font-semibold text-forest transition-colors hover:border-forest"
                    >
                      {batch.store_code}
                    </button>
                  </div>

                  {/* Flow Diagram: Orders -> Route Sequence -> Rider */}
                  <div className="mt-3 grid grid-cols-[1fr_auto_auto] items-center gap-2 rounded-[10px] border border-rule-dark/65 bg-panel-dark/80 p-2.5">
                    {/* Orders column */}
                    <div className="min-w-0">
                      <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-[0.06em] text-muted-dark">
                        Stop Order
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {stopSeq.map((oid, idx) => (
                          <React.Fragment key={oid}>
                            <button
                              type="button"
                              onClick={() => onInspectEntity?.({ type: "order", id: oid })}
                              className={cn(
                                "inline-flex items-center gap-0.5 rounded-[6px] border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums transition-colors",
                                isMulti
                                  ? "border-pulse/45 bg-pulse-wash/70 text-amber-text hover:bg-pulse-wash"
                                  : "border-rule-dark bg-[#faf9f4] text-surface hover:border-forest",
                              )}
                            >
                              #{oid}
                            </button>
                            {idx < stopSeq.length - 1 && (
                              <ArrowRight
                                className="h-2.5 w-2.5 shrink-0 text-pulse-deep"
                                aria-hidden="true"
                              />
                            )}
                          </React.Fragment>
                        ))}
                      </div>
                    </div>

                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-dark" aria-hidden="true" />

                    {/* Rider column */}
                    <button
                      type="button"
                      onClick={() => onInspectEntity?.({ type: "rider", id: batch.rider_id })}
                      className="flex shrink-0 flex-col items-end rounded-[8px] border border-forest/20 bg-forest px-2.5 py-1.5 text-right text-sidebar-ink transition-colors hover:bg-surface"
                    >
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
                        <Bike className="h-3 w-3 text-pulse" aria-hidden="true" />
                        {batch.rider_name}
                      </span>
                      <span className="text-[10px] text-sidebar-ink/70 tabular-nums">
                        {safeNum(batch.estimated_trip_min).toFixed(1)} min trip
                      </span>
                    </button>
                  </div>

                  {/* Route-saving telemetry pills */}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                    {safeNum(batch.distance_saved_km) > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-ok/40 bg-ok-wash px-2 py-0.5 font-semibold text-ok-text">
                        <Navigation className="h-2.5 w-2.5" aria-hidden="true" />
                        -{safeNum(batch.distance_saved_km).toFixed(2)} km
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-full border border-rule-dark/80 bg-panel-dark px-2 py-0.5 font-medium text-soft-dark">
                      <Compass className="h-2.5 w-2.5" aria-hidden="true" />
                      {safeNum(batch.bearing_spread_deg).toFixed(0)}° cone
                    </span>
                    <span className="ml-auto inline-flex items-center gap-1 font-semibold text-surface">
                      cost {safeNum(batch.dispatch_cost).toFixed(1)}
                    </span>
                  </div>
                </motion.article>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      {/* Deferred orders tray */}
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-[10px] border border-rule-dark/80 bg-[#faf9f4] px-3 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-surface">
          {deferredOrderIds.length > 0 ? (
            <>
              <Clock className="h-3.5 w-3.5 text-alarm-text" aria-hidden="true" />
              Deferred to next tick ({deferredOrderIds.length}):
            </>
          ) : (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 text-ok-text" aria-hidden="true" />
              Deferred queue clear — all eligible orders assigned this tick
            </>
          )}
        </span>
        {deferredOrderIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {deferredOrderIds.map((oid) => (
              <button
                key={oid}
                type="button"
                onClick={() => onInspectEntity?.({ type: "order", id: oid })}
                className="rounded-full border border-alarm/40 bg-alarm-wash px-2 py-0.5 text-[11px] font-semibold text-alarm-text tabular-nums transition-colors hover:bg-alarm/20"
              >
                #{oid}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
