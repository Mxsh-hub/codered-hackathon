"use client";

import { useEffect, useState } from "react";
import {
  animate,
  motion,
  useMotionValue,
} from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { AlertTriangle, Clock, MapPin, RefreshCw, Zap } from "lucide-react";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { cn } from "@/lib";
import type { CheckoutQuoteResult } from "@/types";
import {
  findStoreForId,
  formatRegimeLabel,
  type QuoteProvenanceSource,
} from "./catalog";

interface EtaBreakdownCardProps {
  quote: CheckoutQuoteResult;
  quoteSource: QuoteProvenanceSource;
  connected?: boolean;
  loading: boolean;
  promisedSlaMin: number;
  acceptedFlexExtraMin?: number;
}

const STAGE_ITEMS = [
  { key: "pick_queue_min", label: "Queue", colorClass: "bg-base", dotHex: "#65756b" },
  { key: "pick_pack_min", label: "Pick", colorClass: "bg-forest", dotHex: "#202d29" },
  { key: "rider_sync_min", label: "Dispatch", colorClass: "bg-rain", dotHex: "#477d85" },
  { key: "transit_min", label: "Travel", colorClass: "bg-pulse", dotHex: "#e5ad48" },
  { key: "handover_min", label: "Handover", colorClass: "bg-ok", dotHex: "#718f70" },
] as const;

type StageKey = (typeof STAGE_ITEMS)[number]["key"] | "residual_adjust_min";

function AnimatedEtaDigit({ value }: { value: number }) {
  const prefersReduced = useReducedMotion();
  const motionVal = useMotionValue(value);
  const [display, setDisplay] = useState<string>(value.toFixed(1));

  useEffect(() => {
    if (prefersReduced) {
      motionVal.set(value);
      setDisplay(value.toFixed(1));
      return;
    }
    const controls = animate(motionVal, value, {
      duration: 0.45,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (latest) => {
        setDisplay(latest.toFixed(1));
      },
    });
    return () => controls.stop();
  }, [motionVal, prefersReduced, value]);

  return <>{display}</>;
}

export function EtaBreakdownCard({
  quote,
  quoteSource,
  connected,
  loading,
  promisedSlaMin,
  acceptedFlexExtraMin = 0,
}: EtaBreakdownCardProps) {
  const prefersReduced = useReducedMotion();
  const [hoveredStage, setHoveredStage] = useState<StageKey | null>(null);
  const [ciFocused, setCiFocused] = useState<boolean>(false);

  const stages = quote.decomposed_stages;
  const hasCalibration = Math.abs(stages.residual_adjust_min) >= 0.05;
  const calibrationAbs = hasCalibration ? Math.abs(stages.residual_adjust_min) : 0;

  const stageTotal = Math.max(
    0.1,
    stages.pick_queue_min +
      stages.pick_pack_min +
      stages.rider_sync_min +
      stages.transit_min +
      stages.handover_min +
      calibrationAbs,
  );

  const store = findStoreForId(quote.store_id);
  const regimeUpper = String(quote.regime).toUpperCase();
  const isRainOrCrisis =
    regimeUpper === "RAIN_SURGE" ||
    regimeUpper === "RAIN_AND_STOCKOUT" ||
    regimeUpper === "CRISIS_OVERLOAD";
  const effectiveWindow = promisedSlaMin + acceptedFlexExtraMin;

  // Interactive 80% Conformal CI ruler geometry
  const scaleMin = Math.max(0, Math.floor(Math.min(quote.eta_low_min, effectiveWindow) - 2));
  const scaleMax = Math.ceil(Math.max(quote.eta_high_min, effectiveWindow) + 2.5);
  const scaleSpan = Math.max(4, scaleMax - scaleMin);
  const toPct = (v: number) => Math.max(0, Math.min(100, ((v - scaleMin) / scaleSpan) * 100));

  const ciLowPct = toPct(quote.eta_low_min);
  const ciHighPct = toPct(quote.eta_high_min);
  const pointPct = toPct(quote.eta_point_min);
  const slaPct = toPct(effectiveWindow);
  const ciWidthPct = Math.max(2, ciHighPct - ciLowPct);
  const slaDelta = effectiveWindow - quote.eta_point_min;
  const ciHalfWidth = (quote.eta_high_min - quote.eta_low_min) / 2;

  return (
    <section
      aria-label="Delivery ETA breakdown"
      className="space-y-4 rounded-[16px] border border-rule-dark bg-panel-dark p-4 shadow-[0_2px_10px_rgba(25,44,38,0.05)] sm:p-5"
    >
      {/* Top Provenance & Latency Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <ProvenanceBadge
            provenance={!connected && quoteSource === "live" ? "live_production" : "synthetic_twin"}
            compact
          />
          {quoteSource === "offline" && (
            <span className="inline-flex items-center rounded-full border border-pulse/45 bg-pulse-wash px-2 py-0.5 text-[11px] font-medium text-amber-text">
              Offline est.
            </span>
          )}
        </div>

        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums",
            loading
              ? "border-forest/30 bg-mint/40 text-forest"
              : quoteSource === "live"
                ? "border-rule-dark bg-track-dark text-soft-dark"
                : "border-pulse/40 bg-pulse-wash/70 text-amber-text",
          )}
        >
          {loading ? (
            <>
              <RefreshCw className="h-3 w-3 animate-spin text-forest" />
              Quoting...
            </>
          ) : quoteSource === "live" ? (
            <>
              <Zap className="h-3 w-3 text-amber-text" />
              {quote.quote_latency_ms.toFixed(1)} ms
            </>
          ) : (
            "Dry-normal model"
          )}
        </span>
      </div>

      {/* Headline Live Animated ETA + Promised Window */}
      <div className="rounded-[13px] border border-rule-dark bg-track-dark p-3.5">
        <div className="flex items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.05em] text-soft-dark">
              {connected ? "Estimated arrival" : "Conformal ETA"}
            </p>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="font-display text-[42px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-surface">
                <AnimatedEtaDigit value={quote.eta_point_min} />
              </span>
              <span className="text-[14px] font-medium text-soft-dark">min</span>
            </div>
          </div>

          <div className="text-right">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums",
                slaDelta >= 0
                  ? "border-ok/35 bg-ok-wash text-ok-text"
                  : "border-alarm/40 bg-alarm-wash text-alarm-text",
              )}
            >
              <Clock className="h-3 w-3" />
              {slaDelta >= 0
                ? `${slaDelta.toFixed(1)}m buffer`
                : `${Math.abs(slaDelta).toFixed(1)}m over`}
            </span>
            <p className="mt-1 text-[11px] tabular-nums text-soft-dark">
              Window: <strong className="text-surface">{effectiveWindow} min</strong>
              {acceptedFlexExtraMin > 0 ? ` (+${acceptedFlexExtraMin}m)` : ""}
            </p>
          </div>
        </div>

        {/* Interactive 80% Conformal CI Confidence Band Marker */}
        <div
          className="mt-3.5 rounded-[10px] border border-rule-dark/80 bg-panel-dark px-3 py-2.5 transition-colors hover:border-rain/55"
          onMouseEnter={() => setCiFocused(true)}
          onMouseLeave={() => setCiFocused(false)}
          onFocus={() => setCiFocused(true)}
          onBlur={() => setCiFocused(false)}
          tabIndex={0}
          role="group"
          aria-label={`${connected ? "Estimated range" : "80 percent confidence interval"} ${quote.eta_low_min.toFixed(1)} to ${quote.eta_high_min.toFixed(1)} minutes, promised window ${effectiveWindow} minutes`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold tabular-nums text-surface">
              {connected ? "Estimate" : "80% CI"} [{quote.eta_low_min.toFixed(1)} – {quote.eta_high_min.toFixed(1)}] min
            </span>
            <span className="font-mono text-[10px] tabular-nums text-teal-text">
              ±{ciHalfWidth.toFixed(1)}m spread
            </span>
          </div>

          <div className="relative mt-2.5 h-6">
            {/* Base track */}
            <div className="absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 rounded-full bg-mint/60" />

            {/* Promised SLA vertical marker */}
            <motion.div
              className="absolute top-0 bottom-0 z-10 flex flex-col items-center"
              animate={{ left: `${slaPct}%` }}
              transition={prefersReduced ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 28 }}
              style={{ translateX: "-50%" }}
            >
              <span className="h-full w-[2px] border-l border-dashed border-forest/65" />
            </motion.div>

            {/* 80% CI shaded band */}
            <motion.div
              className={cn(
                "absolute top-1/2 h-3 -translate-y-1/2 rounded-full border transition-colors",
                ciFocused
                  ? "border-rain bg-rain/45 shadow-[0_0_0_3px_rgba(71,125,133,0.16)]"
                  : "border-rain/65 bg-rain/30",
              )}
              animate={{
                left: `${ciLowPct}%`,
                width: `${ciWidthPct}%`,
              }}
              transition={prefersReduced ? { duration: 0 } : { type: "spring", stiffness: 240, damping: 28 }}
            />

            {/* Point ETA marker */}
            <motion.div
              className="absolute top-1/2 z-20 -translate-x-1/2 -translate-y-1/2"
              animate={{
                left: `${pointPct}%`,
                scale: ciFocused ? 1.2 : 1,
              }}
              transition={prefersReduced ? { duration: 0 } : { type: "spring", stiffness: 360, damping: 24 }}
            >
              <span className="block h-4 w-4 rounded-full border-2 border-panel-dark bg-forest shadow-sm ring-2 ring-pulse/80" />
            </motion.div>
          </div>

          <div className="mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums text-soft-dark">
            <span>{scaleMin}m</span>
            <span className="font-sans text-[10px] text-teal-text">
              {ciFocused
                ? `Target SLA ${effectiveWindow}m · Low ${quote.eta_low_min.toFixed(1)}m · High ${quote.eta_high_min.toFixed(1)}m`
                : `Dashed mark = ${effectiveWindow}m promised SLA`}
            </span>
            <span>{scaleMax}m</span>
          </div>
        </div>
      </div>

      {/* Animated Stacked ETA Breakdown Bar */}
      <div>
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="font-medium text-soft-dark">Stage breakdown</span>
          <span className="font-mono text-[10px] tabular-nums text-muted-dark">
            {hoveredStage
              ? hoveredStage === "residual_adjust_min"
                ? `Calibration ${stages.residual_adjust_min >= 0 ? "+" : ""}${stages.residual_adjust_min.toFixed(2)}m`
                : `${STAGE_ITEMS.find((s) => s.key === hoveredStage)?.label ?? ""} ${stages[hoveredStage].toFixed(2)}m`
              : "Hover stage to inspect"}
          </span>
        </div>

        <div
          className="flex h-3 overflow-hidden rounded-full bg-mint/55 p-[1px]"
          role="img"
          aria-label="Stacked delivery ETA stage breakdown"
        >
          {STAGE_ITEMS.map((stage) => {
            const val = stages[stage.key];
            const widthPct = Math.max(0, (val / stageTotal) * 100);
            const isDimmed = hoveredStage !== null && hoveredStage !== stage.key;
            return (
              <motion.button
                key={stage.key}
                type="button"
                aria-label={`${stage.label}: ${val.toFixed(1)} minutes`}
                onMouseEnter={() => setHoveredStage(stage.key)}
                onMouseLeave={() => setHoveredStage(null)}
                onFocus={() => setHoveredStage(stage.key)}
                onBlur={() => setHoveredStage(null)}
                animate={{
                  width: `${widthPct}%`,
                  opacity: isDimmed ? 0.42 : 1,
                }}
                transition={prefersReduced ? { duration: 0 } : { type: "spring", stiffness: 220, damping: 28 }}
                className={cn(
                  stage.colorClass,
                  "h-full cursor-pointer first:rounded-l-full last:rounded-r-full focus:outline-none",
                )}
              />
            );
          })}
          {hasCalibration && (
            <motion.button
              type="button"
              aria-label={`Calibration: ${stages.residual_adjust_min.toFixed(1)} minutes`}
              onMouseEnter={() => setHoveredStage("residual_adjust_min")}
              onMouseLeave={() => setHoveredStage(null)}
              onFocus={() => setHoveredStage("residual_adjust_min")}
              onBlur={() => setHoveredStage(null)}
              animate={{
                width: `${Math.max(1.5, (calibrationAbs / stageTotal) * 100)}%`,
                opacity: hoveredStage !== null && hoveredStage !== "residual_adjust_min" ? 0.42 : 1,
              }}
              transition={prefersReduced ? { duration: 0 } : { type: "spring", stiffness: 220, damping: 28 }}
              className="h-full cursor-pointer rounded-r-full bg-muted-dark focus:outline-none"
            />
          )}
        </div>

        {/* 2-Column Decomposed Legend */}
        <ul className="mt-3 grid grid-cols-2 gap-1.5 text-[12px]">
          {STAGE_ITEMS.map((stage) => {
            const active = hoveredStage === stage.key;
            return (
              <li
                key={stage.key}
                onMouseEnter={() => setHoveredStage(stage.key)}
                onMouseLeave={() => setHoveredStage(null)}
                className={cn(
                  "flex items-center gap-2 rounded-[8px] border px-2 py-1 transition-colors",
                  active
                    ? "border-forest/35 bg-track-dark"
                    : "border-transparent bg-transparent",
                )}
              >
                <span
                  className={cn("h-2.5 w-2.5 shrink-0 rounded-full", stage.colorClass)}
                  aria-hidden="true"
                />
                <span className="text-soft-dark">{stage.label}</span>
                <span className="ml-auto font-mono text-[11px] font-semibold tabular-nums text-surface">
                  {stages[stage.key].toFixed(1)}m
                </span>
              </li>
            );
          })}
          {hasCalibration && (
            <li
              onMouseEnter={() => setHoveredStage("residual_adjust_min")}
              onMouseLeave={() => setHoveredStage(null)}
              className={cn(
                "flex items-center gap-2 rounded-[8px] border px-2 py-1 transition-colors",
                hoveredStage === "residual_adjust_min"
                  ? "border-forest/35 bg-track-dark"
                  : "border-transparent bg-transparent",
              )}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full bg-muted-dark"
                aria-hidden="true"
              />
              <span className="text-soft-dark">Calibration</span>
              <span className="ml-auto font-mono text-[11px] font-semibold tabular-nums text-surface">
                {stages.residual_adjust_min > 0 ? "+" : ""}
                {stages.residual_adjust_min.toFixed(1)}m
              </span>
            </li>
          )}
        </ul>
      </div>

      {/* Store Assignment & Regime Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule-dark pt-3 text-[11px]">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-soft-dark">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-text" />
          <strong className="truncate font-semibold text-surface">
            {store.code} · {quote.store_name || store.name}
          </strong>
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          {quote.was_failover && (
            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-pulse/50 bg-pulse-wash px-2 py-0.5 font-medium text-amber-text">
              <AlertTriangle className="h-3 w-3" />
              Failover hub
            </span>
          )}
          <span
            className={cn(
              "whitespace-nowrap rounded-full border px-2.5 py-0.5 font-medium",
              isRainOrCrisis
                ? "border-rain/40 bg-rain-wash text-teal-text"
                : regimeUpper === "PEAK_SURGE" || regimeUpper === "STOCKOUT_ALERT"
                  ? "border-pulse/45 bg-pulse-wash text-amber-text"
                  : "border-rule-dark bg-base-wash text-soft-dark",
            )}
          >
            {formatRegimeLabel(quote.regime)}
          </span>
        </div>
      </div>

      {quote.bulky_throttled && (
        <p className="rounded-[10px] border border-pulse/45 bg-pulse-wash/75 px-3 py-2 text-[11px] font-medium text-amber-text">
          Heavy basket detected: split-safe slot routing enabled to protect rider stability.
        </p>
      )}
    </section>
  );
}
