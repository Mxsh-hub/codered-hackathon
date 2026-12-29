"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { Check, Flame, Plus, TrendingUp, Users } from "lucide-react";
import { cn } from "@/lib";
import { PulseBeacon, RF_EASE } from "@/components/ui/motion-primitives";
import type { EngineTraceHawkesPoint, EngineTraceHawkesStore } from "@/types";

export interface HawkesBurstChartProps {
  stores: EngineTraceHawkesStore[];
  isRaining: boolean;
  onInspectStore?: (storeId: number) => void;
}

const SVG_W = 240;
const SVG_H = 108;
const PAD_L = 8;
const PAD_R = 8;
const PAD_T = 14;
const PAD_B = 20;

const URGENCY_META: Record<
  EngineTraceHawkesStore["urgency"],
  {
    stroke: string;
    wash: string;
    badgeClass: string;
    cardClass: string;
    beaconTone: "ok" | "rain" | "pulse" | "alarm";
    pulse: boolean;
  }
> = {
  CALM: {
    stroke: "#718f70",
    wash: "rgba(113,143,112,0.16)",
    badgeClass: "border-ok/40 bg-ok-wash text-ok-text",
    cardClass: "border-rule-dark bg-[#faf9f4]",
    beaconTone: "ok",
    pulse: false,
  },
  WATCH: {
    stroke: "#477d85",
    wash: "rgba(71,125,133,0.16)",
    badgeClass: "border-rain/40 bg-rain-wash text-teal-text",
    cardClass: "border-rain/40 bg-[#faf9f4]",
    beaconTone: "rain",
    pulse: false,
  },
  SURGE: {
    stroke: "#cc9430",
    wash: "rgba(229,173,72,0.22)",
    badgeClass: "border-pulse/60 bg-pulse-wash text-amber-text",
    cardClass: "border-pulse/55 bg-pulse-wash/15",
    beaconTone: "pulse",
    pulse: true,
  },
  CRITICAL: {
    stroke: "#bf6852",
    wash: "rgba(191,104,82,0.22)",
    badgeClass: "border-alarm/55 bg-alarm-wash text-alarm-text",
    cardClass: "border-alarm/50 bg-alarm-wash/20",
    beaconTone: "alarm",
    pulse: true,
  },
};

function sanitizeCurve(raw: EngineTraceHawkesPoint[]): EngineTraceHawkesPoint[] {
  const cleaned = raw
    .filter((p) => Number.isFinite(p.t_min) && Number.isFinite(p.lambda))
    .map((p) => ({
      t_min: Math.max(-30, Math.min(30, p.t_min)),
      lambda: Math.max(0, p.lambda),
    }))
    .sort((a, b) => a.t_min - b.t_min);

  if (cleaned.length >= 2) return cleaned;
  return [
    { t_min: -30, lambda: 0.4 },
    { t_min: 0, lambda: 0.5 },
    { t_min: 30, lambda: 0.35 },
  ];
}

function buildSmoothCurvePath(pts: Array<[number, number]>): string {
  if (pts.length < 2) return "";
  if (pts.length === 2) {
    return `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)} L ${pts[1][0].toFixed(2)} ${pts[1][1].toFixed(2)}`;
  }

  let d = `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
  const at = (i: number) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const k = 0.16;
    const c1x = p1[0] + (p2[0] - p0[0]) * k;
    const c1y = p1[1] + (p2[1] - p0[1]) * k;
    const c2x = p2[0] - (p3[0] - p1[0]) * k;
    const c2y = p2[1] - (p3[1] - p1[1]) * k;
    if (![c1x, c1y, c2x, c2y, p2[0], p2[1]].every(Number.isFinite)) {
      return `M ${pts.map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(" L ")}`;
    }
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  }
  return d;
}

function HawkesStoreCard({
  store,
  queuedFlex,
  onQueueFlex,
  onInspectStore,
}: {
  store: EngineTraceHawkesStore;
  queuedFlex: boolean;
  onQueueFlex: () => void;
  onInspectStore?: (storeId: number) => void;
}) {
  const reduced = Boolean(useReducedMotion());
  const meta = URGENCY_META[store.urgency] ?? URGENCY_META.CALM;
  const gradId = React.useId().replace(/:/g, "");
  const [hoverIdx, setHoverIdx] = React.useState<number | null>(null);

  const curve = React.useMemo(
    () => sanitizeCurve(store.intensity_curve),
    [store.intensity_curve],
  );

  const maxLambda = React.useMemo(() => {
    const m = Math.max(...curve.map((p) => p.lambda), Number.isFinite(store.peak_rate_per_min) ? store.peak_rate_per_min : 0);
    return Math.max(0.6, m * 1.18);
  }, [curve, store.peak_rate_per_min]);

  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;
  const baseY = SVG_H - PAD_B;

  const toX = (t: number) => PAD_L + ((t + 30) / 60) * plotW;
  const toY = (lam: number) => PAD_T + (1 - Math.min(1, Math.max(0, lam / maxLambda))) * plotH;

  const coords = curve.map((p) => [toX(p.t_min), toY(p.lambda)] as [number, number]);
  const linePath = buildSmoothCurvePath(coords);
  const firstX = coords[0]?.[0] ?? PAD_L;
  const lastX = coords[coords.length - 1]?.[0] ?? SVG_W - PAD_R;
  const areaPath = linePath
    ? `${linePath} L ${lastX.toFixed(2)} ${baseY.toFixed(2)} L ${firstX.toFixed(2)} ${baseY.toFixed(2)} Z`
    : "";
  const nowX = toX(0);

  const peakPoint = curve.reduce(
    (best, pt, idx) => (pt.lambda > best.pt.lambda ? { pt, idx } : best),
    { pt: curve[0], idx: 0 },
  );
  const peakCoord = coords[peakPoint.idx] ?? coords[0];
  const hoverPoint = hoverIdx !== null ? curve[hoverIdx] : null;
  const hoverCoord = hoverIdx !== null ? coords[hoverIdx] : null;

  const handlePointerMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const relX = ((e.clientX - rect.left) / rect.width) * SVG_W;
    const targetT = ((relX - PAD_L) / Math.max(1, plotW)) * 60 - 30;
    let nearest = 0;
    let bestDist = Infinity;
    curve.forEach((pt, idx) => {
      const dist = Math.abs(pt.t_min - targetT);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = idx;
      }
    });
    setHoverIdx(nearest);
  };

  const pickerRatio =
    store.required_pickers > 0
      ? Math.min(100, Math.round((store.current_pickers / store.required_pickers) * 100))
      : 100;

  return (
    <article
      className={cn(
        "rf-card-elevate flex flex-col justify-between rounded-[13px] border p-3.5 shadow-[0_6px_18px_-15px_rgba(25,44,38,0.22)]",
        meta.cardClass,
      )}
    >
      <div>
        {/* Store header */}
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onInspectStore?.(store.store_id)}
            className="min-w-0 text-left group"
          >
            <div className="flex items-center gap-1.5">
              <span className="font-display text-[13.5px] font-bold text-surface group-hover:text-forest group-hover:underline">
                {store.store_code}
              </span>
              {meta.pulse && <PulseBeacon tone={meta.beaconTone} size="xs" active />}
            </div>
            <p className="truncate text-[11px] text-soft-dark">{store.store_name}</p>
          </button>

          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.04em]",
              meta.badgeClass,
            )}
          >
            {store.urgency === "CRITICAL" && <Flame className="h-2.5 w-2.5" aria-hidden="true" />}
            {store.urgency}
          </span>
        </div>

        {/* Hawkes intensity SVG curve */}
        <div className="relative mt-2.5 rounded-[9px] border border-rule-dark/65 bg-track-dark/65 p-1">
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="block w-full select-none"
            role="img"
            aria-label={`${store.store_code} orders per minute, past and next 30 minutes`}
          >
            <defs>
              <linearGradient id={`${gradId}-fill`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={meta.stroke} stopOpacity={0.34} />
                <stop offset="1" stopColor={meta.stroke} stopOpacity={0.03} />
              </linearGradient>
            </defs>

            {/* Shaded future forecast zone (t = 0 .. +30m) */}
            <rect
              x={nowX}
              y={PAD_T}
              width={Math.max(0, SVG_W - PAD_R - nowX)}
              height={plotH}
              fill={meta.wash}
              opacity={0.5}
              rx={3}
            />

            {/* Subtle horizontal guide lines */}
            {[0, 0.5, 1].map((frac) => {
              const y = PAD_T + frac * plotH;
              return (
                <line
                  key={frac}
                  x1={PAD_L}
                  x2={SVG_W - PAD_R}
                  y1={y}
                  y2={y}
                  stroke="#becbc3"
                  strokeDasharray="2 3"
                  strokeWidth={0.8}
                />
              );
            })}

            {/* Area + curve */}
            {areaPath && <path d={areaPath} fill={`url(#${gradId}-fill)`} />}
            {linePath && (
              <motion.path
                d={linePath}
                fill="none"
                stroke={meta.stroke}
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={reduced ? false : { pathLength: 0.4, opacity: 0.7 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ duration: reduced ? 0 : 0.55, ease: RF_EASE }}
              />
            )}

            {/* Vertical dashed NOW line */}
            <line
              x1={nowX}
              x2={nowX}
              y1={PAD_T - 2}
              y2={baseY}
              stroke="#202d29"
              strokeDasharray="3 3"
              strokeWidth={1.1}
              strokeOpacity={0.75}
            />
            <text
              x={nowX}
              y={PAD_T - 4}
              textAnchor="middle"
              fontSize={8.5}
              fontWeight={700}
              fill="#202d29"
            >
              NOW
            </text>

            {/* Peak indicator dot */}
            {peakCoord && hoverCoord === null && (
              <circle
                cx={peakCoord[0]}
                cy={peakCoord[1]}
                r={3.2}
                fill={meta.stroke}
                stroke="#faf9f4"
                strokeWidth={1.5}
              />
            )}

            {/* Hover crosshair */}
            {hoverCoord && (
              <g>
                <line
                  x1={hoverCoord[0]}
                  x2={hoverCoord[0]}
                  y1={PAD_T}
                  y2={baseY}
                  stroke="#65756b"
                  strokeDasharray="2 2"
                  strokeWidth={1}
                />
                <circle
                  cx={hoverCoord[0]}
                  cy={hoverCoord[1]}
                  r={3.8}
                  fill="#e5ad48"
                  stroke="#192c26"
                  strokeWidth={1.5}
                />
              </g>
            )}

            {/* X-axis labels */}
            <text x={PAD_L} y={SVG_H - 5} fontSize={8.5} fill="#65756b">
              -30m
            </text>
            <text x={nowX} y={SVG_H - 5} textAnchor="middle" fontSize={8.5} fill="#65756b">
              0
            </text>
            <text x={SVG_W - PAD_R} y={SVG_H - 5} textAnchor="end" fontSize={8.5} fill="#65756b">
              +30m
            </text>

            <rect
              x={0}
              y={0}
              width={SVG_W}
              height={SVG_H}
              fill="transparent"
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setHoverIdx(null)}
            />
          </svg>

          {hoverPoint && (
            <div className="pointer-events-none absolute top-1.5 right-1.5 rounded-[5px] border border-rule-dark bg-[#faf9f4]/95 px-1.5 py-0.5 text-[9.5px] font-semibold text-surface tabular-nums shadow-sm">
              {hoverPoint.t_min >= 0 ? `+${Math.round(hoverPoint.t_min)}` : Math.round(hoverPoint.t_min)} min ·{" "}
              {hoverPoint.lambda.toFixed(2)}/min
            </div>
          )}
        </div>

        {/* Metrics */}
        <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
          <div className="rounded-[8px] border border-rule-dark/65 bg-panel-dark px-2 py-1.5">
            <div className="text-[9.5px] font-medium uppercase tracking-[0.04em] text-muted-dark">
              Next 30 min
            </div>
            <div className="font-display text-[15px] font-semibold text-surface">
              {Number.isFinite(store.expected_orders_30m)
                ? store.expected_orders_30m.toFixed(1)
                : "--"}
            </div>
          </div>
          <div className="rounded-[8px] border border-rule-dark/65 bg-panel-dark px-2 py-1.5">
            <div className="text-[9.5px] font-medium uppercase tracking-[0.04em] text-muted-dark">
              Peak orders/min
            </div>
            <div className="font-display text-[15px] font-semibold text-surface">
              {Number.isFinite(store.peak_rate_per_min)
                ? `${store.peak_rate_per_min.toFixed(2)}/min`
                : "--"}
            </div>
          </div>
        </div>

        {/* Picker staffing meter */}
        <div className="mt-2.5">
          <div className="flex items-center justify-between text-[11px] tabular-nums">
            <span className="inline-flex items-center gap-1 font-medium text-soft-dark">
              <Users className="h-3 w-3" aria-hidden="true" />
              Pickers now / needed
            </span>
            <span className="font-semibold text-surface">
              {store.current_pickers} / {store.required_pickers}
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-rule-dark/45">
            <motion.div
              className="h-full origin-left rounded-full"
              style={{
                backgroundColor:
                  store.current_pickers < store.required_pickers ? meta.stroke : "#718f70",
              }}
              initial={false}
              animate={{ scaleX: Math.max(0.05, pickerRatio / 100) }}
              transition={reduced ? { duration: 0 } : { duration: 0.45, ease: RF_EASE }}
            />
          </div>
        </div>
      </div>

      {/* Advisory + Flex picker trigger */}
      <div className="mt-2.5 flex flex-col gap-2 border-t border-rule-dark/60 pt-2">
        <p className="line-clamp-2 text-[11px] leading-snug text-soft-dark">
          {store.advisory.replace("Add +", "Add ").replace("Flex Picker", "extra picker")}
        </p>

        {store.recommended_flex_pickers > 0 ? (
          <button
            type="button"
            onClick={onQueueFlex}
            className={cn(
              "inline-flex w-full items-center justify-center gap-1.5 rounded-[8px] border px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors",
              queuedFlex
                ? "border-ok/45 bg-ok-wash text-ok-text"
                : "border-forest bg-forest text-sidebar-ink hover:bg-surface",
            )}
          >
            {queuedFlex ? (
              <>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Suggested +{store.recommended_flex_pickers} staff
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5 text-pulse" aria-hidden="true" />
                +{store.recommended_flex_pickers} extra picker{store.recommended_flex_pickers === 1 ? "" : "s"}
              </>
            )}
          </button>
        ) : (
          <div className="inline-flex items-center justify-center gap-1 rounded-[8px] border border-rule-dark/60 bg-track-dark/60 px-2.5 py-1.5 text-[11px] font-medium text-soft-dark">
            <Check className="h-3 w-3 text-ok-text" aria-hidden="true" />
            Enough staff
          </div>
        )}
      </div>
    </article>
  );
}

export function HawkesBurstChart({
  stores,
  isRaining,
  onInspectStore,
}: HawkesBurstChartProps) {
  const [queuedStoreIds, setQueuedStoreIds] = React.useState<Record<number, boolean>>({});
  const totalExpected = stores.reduce(
    (sum, s) => sum + (Number.isFinite(s.expected_orders_30m) ? s.expected_orders_30m : 0),
    0,
  );
  const totalFlex = stores.reduce(
    (sum, s) => sum + Math.max(0, s.recommended_flex_pickers),
    0,
  );

  return (
    <section
      aria-label="Expected orders by store"
      className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-3.5 flex flex-wrap items-start justify-between gap-2.5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <TrendingUp className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
              Orders expected in the next 30 minutes
            </h2>
            <span className="inline-flex items-center rounded-full border border-rule-dark bg-[#faf9f4] px-2 py-0.5 text-[11px] font-medium text-soft-dark tabular-nums">
              {totalExpected.toFixed(0)} orders expected
            </span>
            {isRaining && (
              <span className="inline-flex items-center rounded-full border border-rain/40 bg-rain-wash px-2 py-0.5 text-[11px] font-semibold text-teal-text">
                Rain increases expected demand
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12.5px] text-soft-dark">
            Each chart shows orders per minute. The dashed line marks now. The shaded area shows the next 30 minutes.
          </p>
        </div>

        {totalFlex > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-pulse/55 bg-pulse-wash px-2.5 py-1 text-[11.5px] font-semibold text-amber-text tabular-nums">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            +{totalFlex} extra picker{totalFlex > 1 ? "s" : ""} recommended
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        {stores.map((store) => (
          <HawkesStoreCard
            key={store.store_id}
            store={store}
            queuedFlex={Boolean(queuedStoreIds[store.store_id])}
            onQueueFlex={() =>
              setQueuedStoreIds((prev) => ({
                ...prev,
                [store.store_id]: !prev[store.store_id],
              }))
            }
            onInspectStore={onInspectStore}
          />
        ))}
      </div>
    </section>
  );
}
