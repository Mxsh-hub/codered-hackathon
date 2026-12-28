"use client";

import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowLeftRight,
  ArrowRight,
  Ban,
  Box,
  CheckCircle2,
  GitBranch,
  MapPin,
  Sparkles,
  Store,
  Trophy,
} from "lucide-react";
import { cn } from "@/lib";
import { RF_EASE, RF_SPRING_SNAPPY } from "@/components/ui/motion-primitives";
import type { EngineTraceOrderRouting } from "@/types";

export interface StoreRouterInspectorProps {
  decisions: EngineTraceOrderRouting[];
  onInspectEntity?: (entity: { type: "store" | "rider" | "order"; id: number }) => void;
}

function safeNum(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function formatReasonLabel(raw: string): string {
  const cleaned = raw.replaceAll("_", " ").trim();
  if (!cleaned) return "Selected";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function StoreRouterInspector({
  decisions,
  onInspectEntity,
}: StoreRouterInspectorProps) {
  const reduced = Boolean(useReducedMotion());
  const [selectedOrderId, setSelectedOrderId] = React.useState<number | null>(null);

  const activeOrder = React.useMemo(() => {
    if (selectedOrderId !== null) {
      const hit = decisions.find((d) => d.order_id === selectedOrderId);
      if (hit) return hit;
    }
    return (
      decisions.find((d) => d.was_failover) ??
      decisions.find((d) => d.substitutions.length > 0) ??
      decisions.find((d) => d.bulky_throttled) ??
      decisions[0] ??
      null
    );
  }, [decisions, selectedOrderId]);

  const maxTotalScore = React.useMemo(() => {
    if (!activeOrder || activeOrder.candidates.length === 0) return 1;
    const totals = activeOrder.candidates.map((c) => {
      const stacked =
        Math.max(0, safeNum(c.travel_min)) +
        Math.max(0, safeNum(c.queue_wait_min)) +
        Math.max(0, safeNum(c.scarcity_penalty_min));
      return Math.max(stacked, safeNum(c.total_score), 1);
    });
    return Math.max(1, ...totals);
  }, [activeOrder]);

  return (
    <section
      aria-label="Dynamic 5-store router inspector"
      className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-3.5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <GitBranch className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
              Dynamic Store Router Inspector
            </h2>
            <span className="inline-flex items-center rounded-full border border-rule-dark bg-[#faf9f4] px-2 py-0.5 text-[11px] font-medium text-soft-dark tabular-nums">
              {decisions.length} routed orders
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-soft-dark">
            Compare all 5 dark stores side-by-side by travel time, pick queue wait, scarcity penalty, and hysteresis credit.
          </p>
        </div>

        {/* Stacked Cost Legend */}
        <div className="flex flex-wrap items-center gap-2.5 rounded-[9px] border border-rule-dark/80 bg-[#faf9f4] px-2.5 py-1.5 text-[11px] font-medium text-soft-dark">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-forest" aria-hidden="true" />
            Travel
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-pulse" aria-hidden="true" />
            Queue
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-alarm" aria-hidden="true" />
            Scarcity
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-ok" aria-hidden="true" />
            Hysteresis credit
          </span>
        </div>
      </div>

      {decisions.length === 0 || !activeOrder ? (
        <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-rule-dark bg-track-dark/60 px-4 py-10 text-center">
          <Store className="h-6 w-6 text-muted-dark" aria-hidden="true" />
          <p className="mt-2 font-display text-[14px] font-semibold text-surface">
            No store routing traces on this tick
          </p>
          <p className="mt-0.5 text-[12px] text-soft-dark">
            Trigger a stock-out or wait for the next order batch to inspect live scoring.
          </p>
        </div>
      ) : (
        <>
          {/* Order selector strip */}
          <div
            role="tablist"
            aria-label="Select routed order to inspect"
            className="mb-4 flex gap-2 overflow-x-auto pb-1.5"
          >
            {decisions.map((decision) => {
              const active = decision.order_id === activeOrder.order_id;
              return (
                <button
                  key={decision.order_id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => setSelectedOrderId(decision.order_id)}
                  className={cn(
                    "relative flex shrink-0 flex-col items-start rounded-[10px] border px-3 py-2 text-left transition-colors",
                    active
                      ? "border-forest bg-[#faf9f4] text-surface shadow-[0_6px_14px_-10px_rgba(25,44,38,0.28)]"
                      : "border-rule-dark bg-track-dark/65 text-soft-dark hover:border-forest/50 hover:text-surface",
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="xray-router-active-order"
                      aria-hidden="true"
                      transition={reduced ? { duration: 0 } : RF_SPRING_SNAPPY}
                      className="absolute inset-x-2 top-0 h-[2.5px] rounded-b-full bg-pulse"
                    />
                  )}
                  <div className="flex items-center gap-1.5">
                    <span className="font-display text-[12.5px] font-semibold text-surface tabular-nums">
                      #{decision.order_id}
                    </span>
                    <span className="rounded-[5px] border border-rule-dark bg-panel-dark px-1.5 py-0.5 text-[10px] font-semibold leading-none text-forest">
                      {decision.selected_store_code}
                    </span>
                  </div>
                  <span className="mt-0.5 max-w-[140px] truncate text-[11px] text-soft-dark">
                    {decision.customer_label}
                  </span>
                  {(decision.was_failover ||
                    decision.bulky_throttled ||
                    decision.substitutions.length > 0 ||
                    decision.stockout_detected) && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {decision.was_failover && (
                        <span className="rounded-full border border-pulse/55 bg-pulse-wash px-1.5 py-0.5 text-[9.5px] font-bold leading-none uppercase tracking-[0.03em] text-amber-text">
                          Failover
                        </span>
                      )}
                      {decision.substitutions.length > 0 && (
                        <span className="rounded-full border border-rain/45 bg-rain-wash px-1.5 py-0.5 text-[9.5px] font-bold leading-none uppercase tracking-[0.03em] text-teal-text">
                          Swap
                        </span>
                      )}
                      {decision.bulky_throttled && (
                        <span className="rounded-full border border-alarm/45 bg-alarm-wash px-1.5 py-0.5 text-[9.5px] font-bold leading-none uppercase tracking-[0.03em] text-alarm-text">
                          Bulky
                        </span>
                      )}
                      {decision.stockout_detected && decision.substitutions.length === 0 && (
                        <span className="rounded-full border border-alarm/45 bg-alarm-wash px-1.5 py-0.5 text-[9.5px] font-bold leading-none uppercase tracking-[0.03em] text-alarm-text">
                          Stock-out
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeOrder.order_id}
              initial={reduced ? { opacity: 1 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: RF_EASE }}
            >
              {/* Selected order summary strip */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-rule-dark/80 bg-[#faf9f4] px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-[13.5px] font-semibold text-surface tabular-nums">
                    Order #{activeOrder.order_id}
                  </span>
                  <span className="text-rule-dark">·</span>
                  <span className="text-[12.5px] text-soft-dark">{activeOrder.customer_label}</span>
                  <span className="rounded-full border border-rule-dark bg-track-dark px-2 py-0.5 text-[11px] font-medium text-surface">
                    {formatReasonLabel(activeOrder.reason)}
                  </span>
                  {activeOrder.bulky_throttled && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-alarm/40 bg-alarm-wash px-2 py-0.5 text-[10.5px] font-semibold text-alarm-text">
                      <Box className="h-3 w-3" aria-hidden="true" />
                      Bulky throttled
                    </span>
                  )}
                </div>

                {onInspectEntity && (
                  <button
                    type="button"
                    onClick={() => onInspectEntity({ type: "order", id: activeOrder.order_id })}
                    className="inline-flex items-center gap-1 rounded-[8px] border border-forest/25 bg-forest px-2.5 py-1 text-[11.5px] font-medium text-sidebar-ink transition-colors hover:bg-surface"
                  >
                    <MapPin className="h-3 w-3 text-pulse" aria-hidden="true" />
                    Inspect on Street Map
                  </button>
                )}
              </div>

              {/* O(1) SKU Substitution Hop Diagram */}
              {activeOrder.substitutions.length > 0 && (
                <div className="mb-3.5 rounded-[11px] border border-rain/40 bg-rain-wash/35 px-3.5 py-2.5">
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-teal-text">
                    <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                    O(1) SKU Substitution Hop
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {activeOrder.substitutions.map((sub, idx) => (
                      <div
                        key={`${sub.missing_sku}-${sub.substitute_sku}-${idx}`}
                        className="flex flex-wrap items-center gap-2 rounded-[9px] border border-rain/30 bg-[#faf9f4] px-2.5 py-1.5 text-[12px]"
                      >
                        <span className="rounded-[6px] border border-alarm/40 bg-alarm-wash px-2 py-0.5 font-medium text-alarm-text line-through decoration-alarm/70">
                          {sub.missing_sku}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-teal-text">
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          O(1) map
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-[6px] border border-ok/40 bg-ok-wash px-2 py-0.5 font-semibold text-ok-text">
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          {sub.substitute_sku}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* All 5 Dark Stores Scored Side-by-Side */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                {activeOrder.candidates.map((cand) => {
                  const travel = Math.max(0, safeNum(cand.travel_min));
                  const queue = Math.max(0, safeNum(cand.queue_wait_min));
                  const scarcity = Math.max(0, safeNum(cand.scarcity_penalty_min));
                  const hysteresis = safeNum(cand.hysteresis_bonus_min);
                  const total = safeNum(cand.total_score);

                  const travelPct = (travel / maxTotalScore) * 100;
                  const queuePct = (queue / maxTotalScore) * 100;
                  const scarcityPct = (scarcity / maxTotalScore) * 100;

                  return (
                    <button
                      key={cand.store_id}
                      type="button"
                      onClick={() => onInspectEntity?.({ type: "store", id: cand.store_id })}
                      className={cn(
                        "flex flex-col justify-between rounded-[12px] border p-3 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest",
                        cand.selected
                          ? "border-pulse bg-[#faf9f4] ring-2 ring-pulse/40 shadow-[0_10px_24px_-14px_rgba(229,173,72,0.55)]"
                          : cand.rejected
                            ? "border-alarm/35 bg-track-dark/65 opacity-75 hover:opacity-95"
                            : "border-rule-dark bg-[#faf9f4] hover:border-forest/50",
                      )}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-display text-[13px] font-bold text-surface">
                                {cand.store_code}
                              </span>
                              {cand.store_id === activeOrder.home_store_id && (
                                <span className="rounded-[4px] bg-mint/70 px-1 py-0.5 text-[9px] font-bold leading-none uppercase text-forest">
                                  Home
                                </span>
                              )}
                            </div>
                            <p className="truncate text-[11px] text-soft-dark">
                              {cand.store_name}
                            </p>
                          </div>

                          {cand.selected ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-pulse/60 bg-pulse-wash px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.03em] text-amber-text">
                              <Trophy className="h-2.5 w-2.5" aria-hidden="true" />
                              Winner
                            </span>
                          ) : cand.rejected ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-alarm/40 bg-alarm-wash px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.03em] text-alarm-text">
                              <Ban className="h-2.5 w-2.5" aria-hidden="true" />
                              Rejected
                            </span>
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-muted-dark/55" aria-hidden="true" />
                          )}
                        </div>

                        {/* Stacked Cost Breakdown Bar */}
                        <div className="mt-3">
                          <div className="flex items-baseline justify-between text-[11px] tabular-nums">
                            <span className="text-muted-dark">Score</span>
                            <span
                              className={cn(
                                "font-display text-[16px] font-semibold",
                                cand.selected
                                  ? "text-amber-text"
                                  : cand.rejected
                                    ? "text-alarm-text line-through decoration-alarm/55"
                                    : "text-surface",
                              )}
                            >
                              {cand.rejected ? "INF" : total.toFixed(1)}
                              {!cand.rejected && (
                                <span className="ml-0.5 text-[10px] font-normal text-soft-dark">min</span>
                              )}
                            </span>
                          </div>

                          <div
                            aria-label={`${cand.store_code} stacked cost breakdown`}
                            className="mt-1.5 flex h-3 w-full overflow-hidden rounded-full bg-rule-dark/45"
                          >
                            {travelPct > 0 && (
                              <motion.div
                                initial={false}
                                animate={{ width: `${Math.min(100, travelPct)}%` }}
                                transition={reduced ? { duration: 0 } : { duration: 0.45, ease: RF_EASE }}
                                className="h-full bg-forest"
                                title={`Travel ${travel.toFixed(1)} min`}
                              />
                            )}
                            {queuePct > 0 && (
                              <motion.div
                                initial={false}
                                animate={{ width: `${Math.min(100, queuePct)}%` }}
                                transition={reduced ? { duration: 0 } : { duration: 0.45, ease: RF_EASE }}
                                className="h-full bg-pulse"
                                title={`Queue ${queue.toFixed(1)} min`}
                              />
                            )}
                            {scarcityPct > 0 && (
                              <motion.div
                                initial={false}
                                animate={{ width: `${Math.min(100, scarcityPct)}%` }}
                                transition={reduced ? { duration: 0 } : { duration: 0.45, ease: RF_EASE }}
                                className="h-full bg-alarm"
                                title={`Scarcity penalty ${scarcity.toFixed(1)} min`}
                              />
                            )}
                          </div>
                        </div>

                        {/* Granular rows */}
                        <dl className="mt-2.5 space-y-1 text-[11px] tabular-nums">
                          <div className="flex items-center justify-between">
                            <dt className="flex items-center gap-1 text-soft-dark">
                              <span className="h-1.5 w-1.5 rounded-full bg-forest" />
                              Travel ({safeNum(cand.distance_km).toFixed(2)} km)
                            </dt>
                            <dd className="font-medium text-surface">{travel.toFixed(1)}m</dd>
                          </div>
                          <div className="flex items-center justify-between">
                            <dt className="flex items-center gap-1 text-soft-dark">
                              <span className="h-1.5 w-1.5 rounded-full bg-pulse" />
                              Queue wait
                            </dt>
                            <dd className="font-medium text-surface">{queue.toFixed(1)}m</dd>
                          </div>
                          <div className="flex items-center justify-between">
                            <dt className="flex items-center gap-1 text-soft-dark">
                              <span className="h-1.5 w-1.5 rounded-full bg-alarm" />
                              Scarcity
                            </dt>
                            <dd className="font-medium text-surface">{scarcity.toFixed(1)}m</dd>
                          </div>
                          <div className="flex items-center justify-between">
                            <dt className="flex items-center gap-1 text-soft-dark">
                              <span className="h-1.5 w-1.5 rounded-full bg-ok" />
                              Hysteresis
                            </dt>
                            <dd className="font-medium text-ok-text">
                              {hysteresis > 0 ? `-${hysteresis.toFixed(1)}m` : `${hysteresis.toFixed(1)}m`}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      {cand.rejected && cand.reject_reason && (
                        <div className="mt-2.5 rounded-[7px] border border-alarm/35 bg-alarm-wash/75 px-2 py-1 text-[10.5px] font-medium text-alarm-text">
                          {formatReasonLabel(cand.reject_reason)}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          </AnimatePresence>
        </>
      )}
    </section>
  );
}
