"use client";

import * as React from "react";
import { motion, useSpring, useTransform } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { AlertTriangle, CheckCircle2, CloudRain, ShieldCheck } from "lucide-react";
import { cn } from "@/lib";
import { RF_EASE } from "@/components/ui/motion-primitives";
import type { EngineTraceSafetyGauge } from "@/types";

export interface SafetyGuardrailStripProps {
  gauges: EngineTraceSafetyGauge[];
  isRaining: boolean;
}

const CX = 100;
const CY = 102;
const RADIUS = 70;
const START_DEG = 160;
const SWEEP_DEG = 220;
const END_DEG = START_DEG + SWEEP_DEG; // 380 deg (20 deg)

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function buildArcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const [sx, sy] = polarToCartesian(cx, cy, r, startDeg);
  const [ex, ey] = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  if (![sx, sy, ex, ey].every(Number.isFinite)) {
    return "";
  }
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

const FULL_ARC_PATH = buildArcPath(CX, CY, RADIUS, START_DEG, END_DEG);
const FULL_ARC_LENGTH = 2 * Math.PI * RADIUS * (SWEEP_DEG / 360);

const TICK_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];

function getGaugeTone(gauge: EngineTraceSafetyGauge) {
  if (!gauge.compliant) {
    return {
      pill: "BREACH",
      stroke: "#bf6852",
      needle: "#8c3d29",
      trackTint: "rgba(191,104,82,0.16)",
      cardClass: "border-alarm/55 bg-alarm-wash/35",
      pillClass: "border-alarm/45 bg-alarm-wash text-alarm-text",
      valueClass: "text-alarm-text",
      Icon: AlertTriangle,
    };
  }
  if (gauge.clamped_mode === "RAIN") {
    return {
      pill: "RAIN CLAMPED",
      stroke: "#477d85",
      needle: "#2c5b62",
      trackTint: "rgba(71,125,133,0.16)",
      cardClass: "border-rain/45 bg-rain-wash/25",
      pillClass: "border-rain/40 bg-rain-wash text-teal-text",
      valueClass: "text-teal-text",
      Icon: CloudRain,
    };
  }
  if (gauge.clamped_mode === "ALERT") {
    return {
      pill: "WATCH",
      stroke: "#e5ad48",
      needle: "#8c5c08",
      trackTint: "rgba(229,173,72,0.18)",
      cardClass: "border-pulse/55 bg-pulse-wash/30",
      pillClass: "border-pulse/45 bg-pulse-wash text-amber-text",
      valueClass: "text-amber-text",
      Icon: AlertTriangle,
    };
  }
  return {
    pill: "COMPLIANT",
    stroke: "#718f70",
    needle: "#192c26",
    trackTint: "rgba(113,143,112,0.16)",
    cardClass: "border-rule-dark bg-[#faf9f4]",
    pillClass: "border-ok/35 bg-ok-wash text-ok-text",
    valueClass: "text-surface",
    Icon: CheckCircle2,
  };
}

function SpeedometerGaugeCard({ gauge }: { gauge: EngineTraceSafetyGauge }) {
  const reduced = Boolean(useReducedMotion());
  const tone = getGaugeTone(gauge);
  const StatusIcon = tone.Icon;

  const current = Number.isFinite(gauge.current) ? Math.max(0, gauge.current) : 0;
  const ceiling = Number.isFinite(gauge.ceiling) && gauge.ceiling > 0 ? gauge.ceiling : 1;
  const rawPct = (current / ceiling) * 100;
  const ratio = clamp(current / ceiling, 0, 1);

  const smoothRatio = useSpring(ratio, {
    stiffness: 150,
    damping: 22,
    mass: 0.9,
  });

  React.useEffect(() => {
    if (reduced) {
      smoothRatio.jump(ratio);
    } else {
      smoothRatio.set(ratio);
    }
  }, [ratio, reduced, smoothRatio]);

  const needleX2 = useTransform(smoothRatio, (r) => {
    const angleDeg = START_DEG + clamp(r, 0, 1) * SWEEP_DEG;
    const [x] = polarToCartesian(CX, CY, RADIUS - 14, angleDeg);
    return Number.isFinite(x) ? x : CX;
  });
  const needleY2 = useTransform(smoothRatio, (r) => {
    const angleDeg = START_DEG + clamp(r, 0, 1) * SWEEP_DEG;
    const [, y] = polarToCartesian(CX, CY, RADIUS - 14, angleDeg);
    return Number.isFinite(y) ? y : CY;
  });
  const dashOffset = useTransform(
    smoothRatio,
    (r) => FULL_ARC_LENGTH * (1 - clamp(r, 0, 1)),
  );

  const currentText = current % 1 === 0 ? String(Math.round(current)) : current.toFixed(1);
  const ceilingText = ceiling % 1 === 0 ? String(Math.round(ceiling)) : ceiling.toFixed(1);

  return (
    <article
      className={cn(
        "rf-card-elevate flex flex-col justify-between rounded-[14px] border p-3.5 shadow-[0_6px_18px_-14px_rgba(25,44,38,0.2)] sm:p-4",
        tone.cardClass,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-display text-[13px] leading-snug font-semibold text-surface">
          {gauge.label}
        </h3>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.03em]",
            tone.pillClass,
          )}
        >
          <StatusIcon className="h-2.5 w-2.5" aria-hidden="true" />
          {tone.pill}
        </span>
      </div>

      {/* SVG Arc Speedometer */}
      <div className="relative mx-auto mt-1 w-full max-w-[205px]">
        <svg
          viewBox="0 0 200 142"
          className="block w-full select-none"
          role="img"
          aria-label={`${gauge.label}: ${currentText} of ${ceilingText} ${gauge.unit}`}
        >
          {/* Outer subtle dial halo */}
          {FULL_ARC_PATH && (
            <path
              d={FULL_ARC_PATH}
              fill="none"
              stroke={tone.trackTint}
              strokeWidth={18}
              strokeLinecap="round"
            />
          )}

          {/* Base track */}
          {FULL_ARC_PATH && (
            <path
              d={FULL_ARC_PATH}
              fill="none"
              stroke="#becbc3"
              strokeOpacity={0.55}
              strokeWidth={10}
              strokeLinecap="round"
            />
          )}

          {/* Animated active arc using strokeDashoffset — zero broken path geometry */}
          {FULL_ARC_PATH && (
            <motion.path
              d={FULL_ARC_PATH}
              fill="none"
              stroke={tone.stroke}
              strokeWidth={10}
              strokeLinecap="round"
              strokeDasharray={FULL_ARC_LENGTH}
              style={{ strokeDashoffset: dashOffset }}
            />
          )}

          {/* Dial scale ticks */}
          {TICK_FRACTIONS.map((frac) => {
            const deg = START_DEG + frac * SWEEP_DEG;
            const [x1, y1] = polarToCartesian(CX, CY, RADIUS + 11, deg);
            const [x2, y2] = polarToCartesian(CX, CY, RADIUS + 16, deg);
            if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
            return (
              <line
                key={frac}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={frac === 1 ? "#8c3d29" : "#74857b"}
                strokeWidth={frac === 1 ? 2 : 1.3}
                strokeLinecap="round"
                strokeOpacity={frac === 1 ? 0.85 : 0.65}
              />
            );
          })}

          {/* Animated Needle — direct SVG endpoint coordinates for cross-browser precision */}
          <motion.line
            x1={CX}
            y1={CY}
            x2={needleX2}
            y2={needleY2}
            stroke={tone.needle}
            strokeWidth={2.75}
            strokeLinecap="round"
          />
          <circle cx={CX} cy={CY} r={6.5} fill="#202d29" />
          <circle cx={CX} cy={CY} r={2.6} fill="#e5ad48" />
        </svg>

        <div className="mt-1 text-center tabular-nums">
          <div className="flex items-baseline justify-center gap-1">
            <span className={cn("font-display text-[22px] leading-none font-semibold", tone.valueClass)}>
              {currentText}
            </span>
            <span className="text-[11.5px] font-medium text-soft-dark">
              / {ceilingText} {gauge.unit}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between px-2 text-[10px] font-medium text-muted-dark">
            <span>0</span>
            <span>{Math.min(999, Math.round(rawPct))}% of ceiling</span>
            <span>max {ceilingText}</span>
          </div>
        </div>
      </div>

      <p className="mt-2.5 border-t border-rule-dark/60 pt-2 text-[11.5px] leading-snug text-soft-dark">
        {gauge.note.replaceAll("<=", "≤")}
      </p>
    </article>
  );
}

export function SafetyGuardrailStrip({
  gauges,
  isRaining,
}: SafetyGuardrailStripProps) {
  const reduced = Boolean(useReducedMotion());
  const allCompliant = gauges.every((g) => g.compliant);

  return (
    <section
      aria-label="Safety guardrail speedometer strip"
      className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-forest" aria-hidden="true" />
          <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
            Hard Safety Guardrails
          </h2>
          <motion.span
            key={allCompliant ? (isRaining ? "rain" : "ok") : "breach"}
            initial={reduced ? false : { opacity: 0.6, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: reduced ? 0 : 0.2, ease: RF_EASE }}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
              !allCompliant
                ? "border-alarm/45 bg-alarm-wash text-alarm-text"
                : isRaining
                  ? "border-rain/45 bg-rain-wash text-teal-text"
                  : "border-ok/40 bg-ok-wash text-ok-text",
            )}
          >
            {!allCompliant ? (
              <>
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                Violation detected
              </>
            ) : isRaining ? (
              <>
                <CloudRain className="h-3 w-3" aria-hidden="true" />
                Monsoon safety clamp active
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                All ceilings enforced
              </>
            )}
          </motion.span>
        </div>
        <span className="text-[12px] text-soft-dark">
          Speed, micro-batch, fatigue &amp; thermal constraints verified per tick
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 sm:gap-3.5">
        {gauges.map((gauge) => (
          <SpeedometerGaugeCard key={gauge.id} gauge={gauge} />
        ))}
      </div>
    </section>
  );
}
