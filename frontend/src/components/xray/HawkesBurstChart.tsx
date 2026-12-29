"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CloudRain,
  Cpu,
  Flame,
  Plus,
  TrendingUp,
  Users,
} from "lucide-react";
import { cn } from "@/lib";
import { PulseBeacon, RF_EASE } from "@/components/ui/motion-primitives";
import type { EngineTraceHawkesPoint, EngineTraceHawkesStore } from "@/types";

export interface HawkesMlDemandMetrics {
  loaded: boolean;
  model_name: string;
  wape_pct: number | null;
  p90_coverage_pct: number | null;
  mae: number | null;
  inference_ms: number | null;
  weather_source: string;
  cost_per_order_inr: string;
}

export interface HawkesFeatureDriver {
  name: string;
  label: string;
  importance_pct: number;
  direction?: "up" | "down";
}

type HawkesPointWithMl = EngineTraceHawkesPoint & {
  ml_p50?: number;
  ml_p90?: number;
};

type HawkesStoreWithMl = EngineTraceHawkesStore & {
  intensity_curve: HawkesPointWithMl[];
  ml_p50_orders_30m?: number;
  ml_p90_orders_30m?: number;
  surge_probability?: number;
  ml_model_loaded?: boolean;
  weather_rain_prob_30m?: number;
  hawkes_mle_alpha?: number;
  hawkes_mle_beta?: number;
  top_features?: HawkesFeatureDriver[];
};

export interface HawkesBurstChartProps {
  stores: EngineTraceHawkesStore[];
  isRaining: boolean;
  mlMetrics?: HawkesMlDemandMetrics;
  onInspectStore?: (storeId: number) => void;
}

interface SanitizedHawkesPoint {
  t_min: number;
  lambda: number;
  ml_p50: number | null;
  ml_p90: number | null;
}

const SVG_W = 240;
const SVG_H = 114;
const PAD_L = 8;
const PAD_R = 8;
const PAD_T = 15;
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

function isFinitePathSafe(d: string): boolean {
  return d.length > 0 && !/NaN|Infinity/.test(d);
}

function normalizePct(val: number | null | undefined): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  const pct = val >= 0 && val <= 1 ? val * 100 : val;
  return Math.max(0, Math.min(100, pct));
}

function formatInferenceMs(ms: number): string {
  if (ms < 0.01) return `${ms.toFixed(3)} ms`;
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  return `${ms.toFixed(1)} ms`;
}

function formatWeatherSource(src: string): string {
  const lower = src.trim().toLowerCase();
  if (!lower) return "offline";
  if (lower.includes("open") && lower.includes("meteo")) return "Open-Meteo";
  if (
    lower.includes("offline") ||
    lower.includes("fallback") ||
    lower.includes("synthetic")
  ) {
    return "offline";
  }
  return src.trim();
}

function formatCostBadge(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "₹0.006–₹0.033/order ML+server";
  const withRupee = trimmed.includes("₹") ? trimmed : `₹${trimmed}`;
  const withUnit = /\/\s*order/i.test(withRupee) ? withRupee : `${withRupee}/order`;
  return /ml\s*\+\s*server/i.test(withUnit) ? withUnit : `${withUnit} ML+server`;
}

function formatModelLabel(metrics: HawkesMlDemandMetrics): string {
  if (!metrics.loaded) return "Hawkes MLE fallback";
  const name = metrics.model_name.trim();
  if (name && !name.includes("_")) return name;
  return "LightGBM Tweedie + P90 ONNX";
}

function sanitizeCurve(raw: HawkesPointWithMl[]): SanitizedHawkesPoint[] {
  const cleaned = raw
    .filter((p) => Number.isFinite(p.t_min) && Number.isFinite(p.lambda))
    .map((p) => {
      const mlP50 =
        typeof p.ml_p50 === "number" && Number.isFinite(p.ml_p50)
          ? Math.max(0, p.ml_p50)
          : null;
      const rawP90 =
        typeof p.ml_p90 === "number" && Number.isFinite(p.ml_p90)
          ? Math.max(0, p.ml_p90)
          : null;
      const mlP90 =
        rawP90 !== null
          ? mlP50 !== null
            ? Math.max(mlP50, rawP90)
            : rawP90
          : null;

      return {
        t_min: Math.max(-30, Math.min(30, p.t_min)),
        lambda: Math.max(0, p.lambda),
        ml_p50: mlP50,
        ml_p90: mlP90,
      };
    })
    .sort((a, b) => a.t_min - b.t_min);

  if (cleaned.length >= 2) return cleaned;
  return [
    { t_min: -30, lambda: 0.4, ml_p50: null, ml_p90: null },
    { t_min: 0, lambda: 0.5, ml_p50: null, ml_p90: null },
    { t_min: 30, lambda: 0.35, ml_p50: null, ml_p90: null },
  ];
}

function buildFinitePolylinePath(rawPts: Array<[number, number]>): string {
  const pts = rawPts.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return "";
  const d = `M ${pts
    .map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`)
    .join(" L ")}`;
  return isFinitePathSafe(d) ? d : "";
}

function buildSmoothCurvePath(rawPts: Array<[number, number]>): string {
  const pts = rawPts.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return "";
  if (pts.length === 2) return buildFinitePolylinePath(pts);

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
      return buildFinitePolylinePath(pts);
    }
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  }
  return isFinitePathSafe(d) ? d : "";
}

function buildConformalBandPath(
  rawUpper: Array<[number, number]>,
  rawLower: Array<[number, number]>,
): string {
  const upper = rawUpper.filter(
    (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]),
  );
  const lower = rawLower.filter(
    (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]),
  );
  if (upper.length < 2 || lower.length < 2) return "";

  const reversedLower = [...lower].reverse();
  const topSeg = upper
    .map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`)
    .join(" L ");
  const bottomSeg = reversedLower
    .map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`)
    .join(" L ");
  const d = `M ${topSeg} L ${bottomSeg} Z`;
  return isFinitePathSafe(d) ? d : "";
}

function HawkesStoreCard({
  store,
  queuedFlex,
  onQueueFlex,
  onInspectStore,
}: {
  store: HawkesStoreWithMl;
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
    const curveMax = curve.reduce((acc, p) => {
      const m = Math.max(p.lambda, p.ml_p50 ?? 0, p.ml_p90 ?? 0);
      return Number.isFinite(m) ? Math.max(acc, m) : acc;
    }, 0);
    const peak = Number.isFinite(store.peak_rate_per_min)
      ? store.peak_rate_per_min
      : 0;
    return Math.max(0.6, Math.max(curveMax, peak) * 1.18);
  }, [curve, store.peak_rate_per_min]);

  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;
  const baseY = SVG_H - PAD_B;

  const toX = React.useCallback(
    (t: number) => {
      const safeT = Number.isFinite(t) ? t : 0;
      const x = PAD_L + ((safeT + 30) / 60) * plotW;
      return Math.max(PAD_L, Math.min(SVG_W - PAD_R, x));
    },
    [plotW],
  );

  const toY = React.useCallback(
    (lam: number) => {
      const safeLam = Number.isFinite(lam) ? lam : 0;
      const norm = Math.min(1, Math.max(0, safeLam / maxLambda));
      const y = PAD_T + (1 - norm) * plotH;
      return Math.max(PAD_T, Math.min(baseY, y));
    },
    [baseY, maxLambda, plotH],
  );

  const coords = React.useMemo(
    () => curve.map((p) => [toX(p.t_min), toY(p.lambda)] as [number, number]),
    [curve, toX, toY],
  );

  const linePath = React.useMemo(() => buildSmoothCurvePath(coords), [coords]);
  const firstX = coords[0]?.[0] ?? PAD_L;
  const lastX = coords[coords.length - 1]?.[0] ?? SVG_W - PAD_R;
  const rawAreaPath = linePath
    ? `${linePath} L ${lastX.toFixed(2)} ${baseY.toFixed(2)} L ${firstX.toFixed(2)} ${baseY.toFixed(2)} Z`
    : "";
  const areaPath = isFinitePathSafe(rawAreaPath) ? rawAreaPath : "";
  const nowX = toX(0);

  // Future ML P50 curve & P90 conformal band (t >= 0)
  const { p50Path, p90UpperPath, conformalBandPath } = React.useMemo(() => {
    const futureP50Pts = curve
      .filter((p) => p.t_min >= 0 && p.ml_p50 !== null)
      .map((p) => [toX(p.t_min), toY(p.ml_p50 as number)] as [number, number]);

    const futureBandPts = curve.filter(
      (p) => p.t_min >= 0 && p.ml_p50 !== null && p.ml_p90 !== null,
    );
    const upper = futureBandPts.map(
      (p) => [toX(p.t_min), toY(p.ml_p90 as number)] as [number, number],
    );
    const lower = futureBandPts.map(
      (p) => [toX(p.t_min), toY(p.ml_p50 as number)] as [number, number],
    );

    return {
      p50Path: buildSmoothCurvePath(futureP50Pts),
      p90UpperPath: buildFinitePolylinePath(upper),
      conformalBandPath: buildConformalBandPath(upper, lower),
    };
  }, [curve, toX, toY]);

  const peakPoint = curve.reduce(
    (best, pt, idx) => (pt.lambda > best.pt.lambda ? { pt, idx } : best),
    { pt: curve[0], idx: 0 },
  );
  const peakCoord = coords[peakPoint.idx] ?? coords[0];
  const hoverPoint = hoverIdx !== null ? curve[hoverIdx] : null;
  const hoverCoord = hoverIdx !== null ? coords[hoverIdx] : null;
  const hoverP50Y =
    hoverPoint && hoverPoint.ml_p50 !== null ? toY(hoverPoint.ml_p50) : null;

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

  // ML metric trio & fallback logic
  const mlP50Orders =
    typeof store.ml_p50_orders_30m === "number" &&
    Number.isFinite(store.ml_p50_orders_30m)
      ? store.ml_p50_orders_30m
      : null;
  const mlP90Orders =
    typeof store.ml_p90_orders_30m === "number" &&
    Number.isFinite(store.ml_p90_orders_30m)
      ? store.ml_p90_orders_30m
      : null;
  const surgePct = normalizePct(store.surge_probability);
  const hasMlTrio =
    mlP50Orders !== null || mlP90Orders !== null || surgePct !== null;
  const p50Display =
    mlP50Orders !== null
      ? mlP50Orders.toFixed(1)
      : Number.isFinite(store.expected_orders_30m)
        ? store.expected_orders_30m.toFixed(1)
        : "--";

  const surgeToneClass =
    surgePct === null
      ? "text-soft-dark"
      : surgePct >= 70
        ? "text-alarm-text"
        : surgePct >= 40
          ? "text-amber-text"
          : "text-ok-text";

  // Micro-tags: Hawkes MLE alpha/beta & rain probability
  const hasAlpha =
    typeof store.hawkes_mle_alpha === "number" &&
    Number.isFinite(store.hawkes_mle_alpha);
  const hasBeta =
    typeof store.hawkes_mle_beta === "number" &&
    Number.isFinite(store.hawkes_mle_beta);
  const hasMleTag = hasAlpha || hasBeta;
  const rainProbPct = normalizePct(store.weather_rain_prob_30m);
  const showRainProb = rainProbPct !== null && rainProbPct > 0;

  // Top 3 feature drivers
  const topDrivers = React.useMemo(() => {
    if (!Array.isArray(store.top_features)) return [];
    return store.top_features
      .filter(
        (f) =>
          Boolean(f) &&
          typeof f.label === "string" &&
          f.label.trim().length > 0 &&
          typeof f.importance_pct === "number" &&
          Number.isFinite(f.importance_pct),
      )
      .slice(0, 3)
      .map((f) => ({
        name: f.name,
        label: f.label.trim(),
        importance: Math.max(0, Math.min(100, f.importance_pct)),
        direction: f.direction,
      }));
  }, [store.top_features]);

  const pickerRatio =
    store.required_pickers > 0
      ? Math.min(100, Math.round((store.current_pickers / store.required_pickers) * 100))
      : 100;

  const showMicroRow = hasMleTag || showRainProb || hasMlTrio;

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
            className="group min-w-0 text-left"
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

        {/* Micro-tags: α/β Hawkes MLE + rain probability + Peak λ */}
        {showMicroRow && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {hasMleTag && (
              <span
                title="Hawkes MLE self-excitation (α) and exponential decay rate (β)"
                className="inline-flex items-center rounded-full border border-rule-dark/80 bg-panel-dark px-1.5 py-0.5 text-[9.5px] font-medium text-soft-dark tabular-nums"
              >
                α {hasAlpha ? store.hawkes_mle_alpha!.toFixed(2) : "--"} · β{" "}
                {hasBeta ? store.hawkes_mle_beta!.toFixed(2) : "--"}
              </span>
            )}
            {showRainProb && (
              <span
                title="30-minute rain probability at this dark-store cell"
                className="inline-flex items-center gap-0.5 rounded-full border border-rain/40 bg-rain-wash/80 px-1.5 py-0.5 text-[9.5px] font-semibold text-teal-text tabular-nums"
              >
                <CloudRain className="h-2.5 w-2.5" aria-hidden="true" />
                {Math.round(rainProbPct!)}% rain
              </span>
            )}
            {hasMlTrio && Number.isFinite(store.peak_rate_per_min) && (
              <span className="ml-auto text-[9.5px] font-medium text-muted-dark tabular-nums">
                pk {store.peak_rate_per_min.toFixed(2)}/m
              </span>
            )}
          </div>
        )}

        {/* Hawkes intensity + ML P50/P90 conformal band SVG curve */}
        <div className="relative mt-2 rounded-[9px] border border-rule-dark/65 bg-track-dark/65 p-1">
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="block w-full select-none"
            role="img"
            aria-label={`${store.store_code} Hawkes intensity and ML P50/P90 conformal forecast from minus 30 to plus 30 minutes`}
          >
            <defs>
              <linearGradient id={`${gradId}-fill`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={meta.stroke} stopOpacity={0.32} />
                <stop offset="1" stopColor={meta.stroke} stopOpacity={0.03} />
              </linearGradient>
              <linearGradient id={`${gradId}-p90`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="#e5ad48" stopOpacity={0.34} />
                <stop offset="1" stopColor="#477d85" stopOpacity={0.14} />
              </linearGradient>
            </defs>

            {/* Shaded future forecast zone (t = 0 .. +30m) */}
            <rect
              x={nowX}
              y={PAD_T}
              width={Math.max(0, SVG_W - PAD_R - nowX)}
              height={plotH}
              fill={meta.wash}
              opacity={0.42}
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

            {/* Hawkes area + curve */}
            {areaPath && <path d={areaPath} fill={`url(#${gradId}-fill)`} />}
            {linePath && (
              <motion.path
                d={linePath}
                fill="none"
                stroke={meta.stroke}
                strokeWidth={2.1}
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={reduced ? false : { pathLength: 0.4, opacity: 0.7 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ duration: reduced ? 0 : 0.55, ease: RF_EASE }}
              />
            )}

            {/* Shaded P90 conformal band (ml_p50 .. ml_p90 for t >= 0) */}
            {conformalBandPath && (
              <motion.path
                d={conformalBandPath}
                fill={`url(#${gradId}-p90)`}
                initial={reduced ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: reduced ? 0 : 0.45, ease: RF_EASE }}
              />
            )}
            {p90UpperPath && (
              <path
                d={p90UpperPath}
                fill="none"
                stroke="#cc9430"
                strokeWidth={0.95}
                strokeOpacity={0.68}
                strokeDasharray="1.5 2.5"
                strokeLinecap="round"
              />
            )}

            {/* Dashed ML P50 curve overlay (t >= 0) */}
            {p50Path && (
              <motion.path
                d={p50Path}
                fill="none"
                stroke="#477d85"
                strokeWidth={1.8}
                strokeDasharray="4 2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={reduced ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: reduced ? 0 : 0.5, ease: RF_EASE }}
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
                {hoverP50Y !== null && Number.isFinite(hoverP50Y) && (
                  <circle
                    cx={hoverCoord[0]}
                    cy={hoverP50Y}
                    r={3.1}
                    fill="#477d85"
                    stroke="#faf9f4"
                    strokeWidth={1.3}
                  />
                )}
                <circle
                  cx={hoverCoord[0]}
                  cy={hoverCoord[1]}
                  r={3.6}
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
            <div className="pointer-events-none absolute top-1.5 right-1.5 max-w-[92%] truncate rounded-[5px] border border-rule-dark bg-[#faf9f4]/95 px-1.5 py-0.5 text-[9px] font-semibold text-surface tabular-nums shadow-sm">
              t={hoverPoint.t_min >= 0 ? `+${Math.round(hoverPoint.t_min)}` : Math.round(hoverPoint.t_min)}m · λ{" "}
              {hoverPoint.lambda.toFixed(2)}
              {hoverPoint.ml_p50 !== null && ` · P50 ${hoverPoint.ml_p50.toFixed(2)}`}
              {hoverPoint.ml_p90 !== null && ` · P90 ${hoverPoint.ml_p90.toFixed(2)}`}
            </div>
          )}
        </div>

        {/* Metrics: ML P50 / ML P90 / Surge Prob trio (with smooth fallback to 30m Exp / Peak λ) */}
        {hasMlTrio ? (
          <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-[10.5px] tabular-nums">
            <div
              title={
                mlP50Orders !== null
                  ? "LightGBM Tweedie P50 expected orders over next 30m"
                  : "Hawkes expected orders over next 30m"
              }
              className="rounded-[8px] border border-rain/35 bg-rain-wash/35 px-1.5 py-1.5"
            >
              <div className="text-[8.5px] font-semibold uppercase tracking-[0.03em] text-teal-text">
                {mlP50Orders !== null ? "ML P50" : "30m Exp"}
              </div>
              <div className="font-display text-[14px] leading-tight font-semibold text-surface">
                {p50Display}
              </div>
            </div>

            <div
              title="Conformal P90 upper-bound orders over next 30m"
              className="rounded-[8px] border border-pulse/45 bg-pulse-wash/35 px-1.5 py-1.5"
            >
              <div className="text-[8.5px] font-semibold uppercase tracking-[0.03em] text-amber-text">
                ML P90
              </div>
              <div className="font-display text-[14px] leading-tight font-semibold text-surface">
                {mlP90Orders !== null ? mlP90Orders.toFixed(1) : "--"}
              </div>
            </div>

            <div
              title="Predicted probability of entering demand surge over next 30m"
              className="rounded-[8px] border border-rule-dark/65 bg-panel-dark px-1.5 py-1.5"
            >
              <div className="text-[8.5px] font-semibold uppercase tracking-[0.03em] text-muted-dark">
                Surge
              </div>
              <div
                className={cn(
                  "font-display text-[14px] leading-tight font-semibold",
                  surgeToneClass,
                )}
              >
                {surgePct !== null ? `${Math.round(surgePct)}%` : "--"}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
            <div className="rounded-[8px] border border-rule-dark/65 bg-panel-dark px-2 py-1.5">
              <div className="text-[9.5px] font-medium uppercase tracking-[0.04em] text-muted-dark">
                30m Exp
              </div>
              <div className="font-display text-[15px] font-semibold text-surface">
                {Number.isFinite(store.expected_orders_30m)
                  ? store.expected_orders_30m.toFixed(1)
                  : "--"}
              </div>
            </div>
            <div className="rounded-[8px] border border-rule-dark/65 bg-panel-dark px-2 py-1.5">
              <div className="text-[9.5px] font-medium uppercase tracking-[0.04em] text-muted-dark">
                Peak λ
              </div>
              <div className="font-display text-[15px] font-semibold text-surface">
                {Number.isFinite(store.peak_rate_per_min)
                  ? `${store.peak_rate_per_min.toFixed(2)}/m`
                  : "--"}
              </div>
            </div>
          </div>
        )}

        {/* Top 3 Feature Drivers animated mini-bars */}
        {topDrivers.length > 0 && (
          <div className="mt-2.5 rounded-[8px] border border-rule-dark/60 bg-panel-dark/85 p-2">
            <div className="mb-1.5 flex items-center justify-between gap-1">
              <span className="text-[9px] font-bold uppercase tracking-[0.05em] text-muted-dark">
                Why this store spikes
              </span>
              <span className="text-[8.5px] font-medium text-soft-dark tabular-nums">
                Top {topDrivers.length}
              </span>
            </div>
            <div className="space-y-1.5">
              {topDrivers.map((feat, idx) => {
                const isDown = feat.direction === "down";
                const barColor = isDown
                  ? "#477d85"
                  : idx === 0 &&
                      (store.urgency === "CRITICAL" || store.urgency === "SURGE")
                    ? "#bf6852"
                    : "#cc9430";
                return (
                  <div key={`${feat.name}-${idx}`} className="text-[9.5px] tabular-nums">
                    <div className="flex items-center justify-between gap-1">
                      <span
                        title={feat.label}
                        className="inline-flex min-w-0 items-center gap-0.5 truncate font-medium text-surface"
                      >
                        {feat.direction === "up" && (
                          <ArrowUpRight
                            className="h-2.5 w-2.5 shrink-0 text-alarm-text"
                            aria-hidden="true"
                          />
                        )}
                        {feat.direction === "down" && (
                          <ArrowDownRight
                            className="h-2.5 w-2.5 shrink-0 text-teal-text"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">{feat.label}</span>
                      </span>
                      <span className="shrink-0 font-semibold text-soft-dark">
                        {Math.round(feat.importance)}%
                      </span>
                    </div>
                    <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-rule-dark/45">
                      <motion.div
                        className="h-full origin-left rounded-full"
                        style={{ backgroundColor: barColor }}
                        initial={reduced ? false : { scaleX: 0 }}
                        animate={{ scaleX: Math.max(0.04, feat.importance / 100) }}
                        transition={
                          reduced
                            ? { duration: 0 }
                            : { duration: 0.45, delay: idx * 0.05, ease: RF_EASE }
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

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
  mlMetrics,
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

  const hasWape =
    mlMetrics !== undefined &&
    typeof mlMetrics.wape_pct === "number" &&
    Number.isFinite(mlMetrics.wape_pct);
  const hasCoverage =
    mlMetrics !== undefined &&
    typeof mlMetrics.p90_coverage_pct === "number" &&
    Number.isFinite(mlMetrics.p90_coverage_pct);
  const hasMae =
    mlMetrics !== undefined &&
    typeof mlMetrics.mae === "number" &&
    Number.isFinite(mlMetrics.mae);
  const hasInferenceMs =
    mlMetrics !== undefined &&
    typeof mlMetrics.inference_ms === "number" &&
    Number.isFinite(mlMetrics.inference_ms);

  return (
    <section
      aria-label="Hawkes self-exciting burst intensity and LightGBM P50/P90 conformal forecast"
      className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2.5">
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
            Exponential self-exciting arrival intensity layered with LightGBM P50 &amp; P90 conformal demand bands across DS-1 through DS-5.
          </p>
        </div>

        {totalFlex > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-pulse/55 bg-pulse-wash px-2.5 py-1 text-[11.5px] font-semibold text-amber-text tabular-nums">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            +{totalFlex} extra picker{totalFlex > 1 ? "s" : ""} recommended
          </span>
        )}
      </div>

      {/* Section header ribbon: Legend + Live ML Metrics Pills */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-rule-dark/85 bg-[#faf9f4] px-3 py-2">
        <div
          aria-label="Forecast chart legend"
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] font-medium text-soft-dark"
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-[2.5px] w-4 rounded-full bg-forest"
            />
            Hawkes λ(t)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block w-4 border-t-2 border-dashed border-rain"
            />
            ML P50
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-4 rounded-[3px] border border-pulse-deep/55 bg-gradient-to-b from-pulse/40 to-rain/20"
            />
            P90 conformal band
          </span>
        </div>

        {mlMetrics && (
          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] tabular-nums">
            <span
              title={mlMetrics.model_name || "LightGBM Tweedie + P90 ONNX"}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-semibold",
                mlMetrics.loaded
                  ? "border-forest/30 bg-mint/65 text-forest"
                  : "border-pulse/50 bg-pulse-wash text-amber-text",
              )}
            >
              {mlMetrics.loaded && (
                <PulseBeacon tone="rain" size="xs" active />
              )}
              {formatModelLabel(mlMetrics)}
            </span>

            {hasWape && (
              <span
                title={
                  hasMae
                    ? `Weighted Absolute Percentage Error (MAE ${mlMetrics.mae!.toFixed(2)} orders/30m)`
                    : "Weighted Absolute Percentage Error"
                }
                className="inline-flex items-center rounded-full border border-rule-dark bg-panel-dark px-2 py-0.5 font-semibold text-surface"
              >
                WAPE {mlMetrics.wape_pct!.toFixed(1)}%
              </span>
            )}

            {hasCoverage && (
              <span
                title="Empirical conformal coverage of P90 upper bound"
                className="inline-flex items-center rounded-full border border-pulse/45 bg-pulse-wash/55 px-2 py-0.5 font-semibold text-amber-text"
              >
                P90 cov {mlMetrics.p90_coverage_pct!.toFixed(1)}%
              </span>
            )}

            {hasInferenceMs && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rule-dark bg-panel-dark px-2 py-0.5 font-medium text-soft-dark">
                <Cpu className="h-2.5 w-2.5 text-forest" aria-hidden="true" />
                {formatInferenceMs(mlMetrics.inference_ms!)} CPU
              </span>
            )}

            <span className="inline-flex items-center gap-1 rounded-full border border-rain/40 bg-rain-wash/60 px-2 py-0.5 font-medium text-teal-text">
              <CloudRain className="h-2.5 w-2.5" aria-hidden="true" />
              Weather: {formatWeatherSource(mlMetrics.weather_source)}
            </span>

            <span className="inline-flex items-center rounded-full border border-ok/40 bg-ok-wash/65 px-2 py-0.5 font-medium text-ok-text">
              {formatCostBadge(mlMetrics.cost_per_order_inr)}
            </span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        {stores.map((store) => (
          <HawkesStoreCard
            key={store.store_id}
            store={store as HawkesStoreWithMl}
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
