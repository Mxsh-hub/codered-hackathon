"use client";

/**
 * Reusable analytical SVG chart & treemap primitives styled to Rapid Flow's Mixed-Tone palette.
 * Squarified treemap layout and Catmull-Rom smooth SVG curve geometry adapted from
 * analytics-bento (vasnev.art), tuned for editorial clarity with Framer Motion choreography.
 */

import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { RF_EASE, RF_SPRING_SNAPPY } from "./motion-primitives";

export interface TrendPoint {
  label: string;
  value: number;
  secondaryLabel?: string;
}

export interface TreemapItem {
  id: string;
  name: string;
  value: number;
  subtitle?: string;
  color: string;
  ink: "dark" | "light";
}

function useContainerSize() {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function smoothPath(points: [number, number][]): string {
  const n = points.length;
  if (n < 2) return "";
  const at = (i: number) => points[Math.max(0, Math.min(n - 1, i))];
  let d = `M${points[0][0].toFixed(2)},${points[0][1].toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const k = 0.18;
    const c1x = p1[0] + (p2[0] - p0[0]) * k;
    const c1y = p1[1] + (p2[1] - p0[1]) * k;
    const c2x = p2[0] - (p3[0] - p1[0]) * k;
    const c2y = p2[1] - (p3[1] - p1[1]) * k;
    d += `C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return d;
}

function formatTickValue(v: number): string {
  if (!Number.isFinite(v)) return "--";
  const abs = Math.abs(v);
  if (abs >= 100) return v.toFixed(0);
  if (abs >= 10) return v.toFixed(1);
  return v.toFixed(abs < 1 && abs > 0 ? 2 : 1);
}

/* ---------------- Segmented Pill Switcher ---------------- */

export function PulseSegmented({
  items,
  value,
  onChange,
  label,
  layoutId,
}: {
  items: string[];
  value: number;
  onChange: (index: number) => void;
  label: string;
  layoutId?: string;
}) {
  const autoId = React.useId();
  const reduce = Boolean(useReducedMotion());
  const resolvedLayoutId = layoutId ?? `rf-seg-${autoId.replace(/:/g, "")}`;

  return (
    <div
      role="tablist"
      aria-label={label}
      className="relative inline-grid h-8 auto-cols-fr grid-flow-col items-stretch rounded-[10px] border border-rule-dark bg-graphite p-[2px]"
    >
      {items.map((item, idx) => {
        const active = idx === value;
        return (
          <button
            key={item}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(idx)}
            className={`relative z-10 inline-flex items-center justify-center rounded-[8px] px-3 text-[12px] font-medium transition-colors duration-200 ${
              active ? "text-surface" : "text-soft-dark hover:text-surface"
            }`}
          >
            {active && (
              <motion.span
                layoutId={resolvedLayoutId}
                aria-hidden="true"
                transition={reduce ? { duration: 0 } : RF_SPRING_SNAPPY}
                className="absolute inset-0 -z-10 rounded-[8px] bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.08),0_0_0_1px_rgba(25,44,38,0.04)]"
              />
            )}
            <span className="relative z-10 whitespace-nowrap">{item}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- Smooth Line Chart (Actual Simulation Data) ---------------- */

export function PulseTrendLineChart({
  series,
  unit = "",
  strokeColor = "#477D85",
  heightClass = "h-48",
  ariaLabel,
}: {
  series: TrendPoint[];
  unit?: string;
  strokeColor?: string;
  heightClass?: string;
  ariaLabel: string;
}) {
  const [ref, { w: W, h: H }] = useContainerSize();
  const reduce = Boolean(useReducedMotion());
  const [hoverIdx, setHoverIdx] = React.useState<number | null>(null);
  const gradId = React.useId().replace(/:/g, "");

  const topPad = 18;
  const botPad = 24;
  const leftPad = 14;
  const rightPad = 48;

  /* Elegant live-axis state when collecting initial telemetry (< 2 points) */
  if (series.length < 2) {
    const single = series.length === 1 ? series[0] : null;
    const axisLeft = leftPad;
    const axisRight = Math.max(axisLeft + 20, W - rightPad);
    const axisTop = topPad;
    const axisBottom = Math.max(axisTop + 24, H - botPad);
    const midY = (axisTop + axisBottom) / 2;
    const plotW = axisRight - axisLeft;
    const plotH = axisBottom - axisTop;

    const baselinePts: [number, number][] =
      W > 0 && H > 0
        ? [
            [axisLeft, midY + plotH * 0.08],
            [axisLeft + plotW * 0.24, midY - plotH * 0.14],
            [axisLeft + plotW * 0.48, midY + plotH * 0.16],
            [axisLeft + plotW * 0.72, midY - plotH * 0.08],
            [axisRight, midY],
          ]
        : [];
    const baselinePath = baselinePts.length >= 2 ? smoothPath(baselinePts) : "";
    const baselineAreaPath =
      baselinePath
        ? `${baselinePath} L${axisRight.toFixed(2)},${axisBottom.toFixed(2)} L${axisLeft.toFixed(2)},${axisBottom.toFixed(2)} Z`
        : "";

    const singleX = axisLeft + plotW * 0.28;
    const singleY = midY;
    const liveDotX = single ? singleX : axisLeft + plotW * 0.56;
    const liveDotY = single ? singleY : midY;

    const placeholderTicks = single
      ? [
          { y: axisTop + plotH * 0.18, v: single.value + Math.max(1, Math.abs(single.value) * 0.12) },
          { y: midY, v: single.value },
          { y: axisBottom - plotH * 0.14, v: Math.max(0, single.value - Math.max(1, Math.abs(single.value) * 0.12)) },
        ]
      : [
          { y: axisTop + plotH * 0.2, v: null },
          { y: midY, v: null },
          { y: axisBottom - plotH * 0.15, v: null },
        ];

    return (
      <div
        ref={ref}
        className={`relative w-full overflow-hidden rounded-[10px] border border-rule-dark bg-track-dark ${heightClass}`}
      >
        {W > 0 && H > 0 && (
          <svg
            key="rf-trend-idle-svg"
            width={W}
            height={H}
            className="block select-none"
            role="img"
            aria-label={ariaLabel}
          >
            <defs>
              <linearGradient id={`${gradId}-idle`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={strokeColor} stopOpacity={0.14} />
                <stop offset="1" stopColor={strokeColor} stopOpacity={0.01} />
              </linearGradient>
              <linearGradient id={`${gradId}-sweep`} x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor={strokeColor} stopOpacity={0.08} />
                <stop offset="0.55" stopColor={strokeColor} stopOpacity={0.55} />
                <stop offset="1" stopColor={strokeColor} stopOpacity={0.14} />
              </linearGradient>
            </defs>

            {placeholderTicks.map((tick, idx) => (
              <g key={idx}>
                <motion.line
                  x1={axisLeft}
                  x2={axisRight}
                  y1={tick.y}
                  y2={tick.y}
                  stroke="#BECBC3"
                  strokeDasharray="3 4"
                  strokeWidth={1}
                  animate={
                    reduce
                      ? { opacity: 0.7 }
                      : { opacity: [0.45, 0.9, 0.45] }
                  }
                  transition={
                    reduce
                      ? { duration: 0 }
                      : {
                          duration: 3.2,
                          delay: idx * 0.45,
                          repeat: Infinity,
                          ease: "easeInOut",
                        }
                  }
                />
                {tick.v !== null ? (
                  <text
                    x={W - 6}
                    y={tick.y + 3}
                    textAnchor="end"
                    fontSize={10}
                    fill="#65756B"
                  >
                    {formatTickValue(tick.v)}
                    {unit}
                  </text>
                ) : (
                  <rect
                    x={W - 38}
                    y={tick.y - 3}
                    width={28}
                    height={5}
                    rx={2.5}
                    fill="#BECBC3"
                    opacity={0.45}
                  />
                )}
              </g>
            ))}

            {/* Gentle baseline wave wash */}
            {baselineAreaPath && (
              <path
                d={baselineAreaPath}
                fill={`url(#${gradId}-idle)`}
              />
            )}
            {baselinePath && (
              <motion.path
                d={baselinePath}
                fill="none"
                stroke={`url(#${gradId}-sweep)`}
                strokeWidth={1.75}
                strokeDasharray="5 5"
                strokeLinecap="round"
                animate={
                  reduce ? undefined : { strokeDashoffset: [20, 0] }
                }
                transition={
                  reduce
                    ? { duration: 0 }
                    : { duration: 2.6, repeat: Infinity, ease: "linear" }
                }
              />
            )}

            {single && (
              <g>
                <line
                  x1={singleX}
                  x2={singleX}
                  y1={axisTop}
                  y2={axisBottom}
                  stroke={strokeColor}
                  strokeOpacity={0.22}
                  strokeDasharray="2 3"
                  strokeWidth={1}
                />
                <text
                  x={singleX}
                  y={H - 7}
                  textAnchor="middle"
                  fontSize={10}
                  fill="#65756B"
                >
                  {single.label}
                </text>
              </g>
            )}

            {/* Live pulsing radar beacon */}
            {!reduce && (
              <motion.circle
                cx={liveDotX}
                cy={liveDotY}
                fill={strokeColor}
                initial={{ r: 5, opacity: 0.45 }}
                animate={{ r: 15, opacity: 0 }}
                transition={{
                  duration: 2.1,
                  repeat: Infinity,
                  ease: RF_EASE,
                }}
              />
            )}
            <circle
              cx={liveDotX}
              cy={liveDotY}
              r={4.5}
              fill={strokeColor}
              stroke="#F4F5F0"
              strokeWidth={2}
            />
          </svg>
        )}

        {/* Micro-status pill anchored cleanly over the live axis */}
        <div className="pointer-events-none absolute top-2.5 left-3 flex items-center gap-2 rounded-full border border-rule-dark/80 bg-panel-dark/90 px-2.5 py-1 text-[11px] font-medium text-soft-dark shadow-[0_2px_10px_-4px_rgba(25,44,38,0.14)] backdrop-blur-sm">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: strokeColor }}
          />
          {single ? (
            <span className="flex items-center gap-1.5">
              <span className="font-semibold text-surface tabular-nums">
                {formatTickValue(single.value)}
                {unit}
              </span>
              <span className="text-rule-dark">·</span>
              <span>Live tick captured · collecting curve</span>
            </span>
          ) : (
            <span>Awaiting live ticks · streaming axis</span>
          )}
        </div>
      </div>
    );
  }

  const values = series.map((s) => (Number.isFinite(s.value) ? s.value : 0));
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal || Math.max(1, Math.abs(maxVal) * 0.1);
  const padMin = minVal >= 0 ? Math.max(0, minVal - span * 0.25) : minVal - span * 0.2;
  const padMax = maxVal + span * 0.14;

  const plotW = Math.max(10, W - leftPad - rightPad);
  const toX = (i: number) =>
    leftPad + (i / (series.length - 1)) * plotW;
  const toY = (v: number) =>
    topPad +
    (1 - (v - padMin) / Math.max(0.001, padMax - padMin)) *
      Math.max(20, H - topPad - botPad);

  const pts = values.map((v, i) => [toX(i), toY(v)] as [number, number]);
  const allFinite = pts.every(
    ([x, y]) => Number.isFinite(x) && Number.isFinite(y),
  );
  const pathD = W > 0 && H > 0 && allFinite ? smoothPath(pts) : "";
  const last = pts[pts.length - 1];
  const areaD =
    pathD && last && pts[0]
      ? `${pathD} L${last[0].toFixed(2)},${(H - botPad).toFixed(2)} L${pts[0][0].toFixed(2)},${(H - botPad).toFixed(2)} Z`
      : "";

  const yTicks = [
    padMin + (padMax - padMin) * 0.18,
    (padMin + padMax) / 2,
    padMax - (padMax - padMin) * 0.1,
  ];

  const handleMove = (e: React.PointerEvent<SVGRectElement>) => {
    if (!W) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left - leftPad;
    const frac = relX / Math.max(1, plotW);
    const idx = Math.max(
      0,
      Math.min(series.length - 1, Math.round(frac * (series.length - 1))),
    );
    setHoverIdx(idx);
  };

  const activePoint = hoverIdx !== null ? series[hoverIdx] : null;
  const activeCoord = hoverIdx !== null ? pts[hoverIdx] : null;
  const tooltipOnLeft = activeCoord ? activeCoord[0] > W * 0.62 : false;

  return (
    <div
      ref={ref}
      className={`relative w-full overflow-hidden rounded-[10px] border border-rule-dark bg-track-dark ${heightClass}`}
    >
      {W > 0 && H > 0 && (
        <svg
          key="rf-trend-live-svg"
          width={W}
          height={H}
          className="block select-none"
          role="img"
          aria-label={ariaLabel}
        >
          <defs>
            <linearGradient id={`${gradId}-fill`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={strokeColor} stopOpacity={0.22} />
              <stop offset="0.6" stopColor={strokeColor} stopOpacity={0.07} />
              <stop offset="1" stopColor={strokeColor} stopOpacity={0.01} />
            </linearGradient>
          </defs>

          {yTicks.map((tv, i) => (
            <g key={i}>
              <line
                x1={leftPad}
                x2={W - rightPad}
                y1={toY(tv)}
                y2={toY(tv)}
                stroke="#BECBC3"
                strokeDasharray="3 3"
                strokeWidth={1}
              />
              <text
                x={W - 6}
                y={toY(tv) + 3}
                textAnchor="end"
                fontSize={10}
                fill="#65756B"
              >
                {formatTickValue(tv)}
                {unit}
              </text>
            </g>
          ))}

          {/* Sparse X-axis labels */}
          {series.map((pt, idx) => {
            if (
              idx !== 0 &&
              idx !== series.length - 1 &&
              idx % Math.max(1, Math.floor(series.length / 5)) !== 0
            ) {
              return null;
            }
            return (
              <text
                key={`${pt.label}-${idx}`}
                x={toX(idx)}
                y={H - 7}
                textAnchor={
                  idx === 0
                    ? "start"
                    : idx === series.length - 1
                      ? "end"
                      : "middle"
                }
                fontSize={10}
                fill="#65756B"
              >
                {pt.label}
              </text>
            );
          })}

          {/* Subtle gradient area reveal */}
          {areaD && (
            <motion.path
              key="curve-area"
              d={areaD}
              fill={`url(#${gradId}-fill)`}
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: reduce ? 0 : 0.75, delay: 0.12, ease: RF_EASE }}
            />
          )}

          {/* Silky stroke-draw curve */}
          {pathD && (
            <motion.path
              key="curve-line"
              d={pathD}
              fill="none"
              stroke={strokeColor}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={reduce ? false : { pathLength: 0, opacity: 0.6 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={{ duration: reduce ? 0 : 0.85, ease: RF_EASE }}
            />
          )}

          {/* Pulsing live beacon on the latest point */}
          {last && (
            <g>
              {!reduce && (
                <motion.circle
                  cx={last[0]}
                  cy={last[1]}
                  fill={strokeColor}
                  initial={{ r: 4.5, opacity: 0.5 }}
                  animate={{ r: 13.5, opacity: 0 }}
                  transition={{
                    duration: 2,
                    repeat: Infinity,
                    ease: RF_EASE,
                  }}
                />
              )}
              <circle
                cx={last[0]}
                cy={last[1]}
                r={7}
                fill={strokeColor}
                opacity={0.14}
              />
              <circle
                cx={last[0]}
                cy={last[1]}
                r={4}
                fill={strokeColor}
                stroke="#F4F5F0"
                strokeWidth={2}
              />
            </g>
          )}

          {/* Hover crosshair & active point marker */}
          {activeCoord && (
            <g>
              <line
                x1={activeCoord[0]}
                x2={activeCoord[0]}
                y1={topPad - 4}
                y2={H - botPad}
                stroke="#65756B"
                strokeDasharray="3 3"
                strokeWidth={1}
                strokeOpacity={0.75}
              />
              <line
                x1={leftPad}
                x2={W - rightPad}
                y1={activeCoord[1]}
                y2={activeCoord[1]}
                stroke="#65756B"
                strokeDasharray="2 4"
                strokeWidth={1}
                strokeOpacity={0.3}
              />
              <circle
                cx={activeCoord[0]}
                cy={activeCoord[1]}
                r={8.5}
                fill="#E5AD48"
                opacity={0.24}
              />
              <circle
                cx={activeCoord[0]}
                cy={activeCoord[1]}
                r={4.75}
                fill="#E5AD48"
                stroke="#192C26"
                strokeWidth={2}
              />
            </g>
          )}

          <rect
            width={W}
            height={H}
            fill="transparent"
            onPointerMove={handleMove}
            onPointerLeave={() => setHoverIdx(null)}
          />
        </svg>
      )}

      {/* Smooth floating crosshair tooltip */}
      <AnimatePresence>
        {activePoint && activeCoord && (
          <motion.div
            key="rf-trend-tooltip"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 2, scale: 0.97 }}
            transition={{ duration: reduce ? 0 : 0.16, ease: RF_EASE }}
            style={{
              left: tooltipOnLeft ? undefined : Math.min(Math.max(10, activeCoord[0] + 12), Math.max(10, W - 180)),
              right: tooltipOnLeft ? Math.max(rightPad + 8, W - activeCoord[0] + 12) : undefined,
              top: Math.max(8, Math.min(activeCoord[1] - 36, H - 56)),
            }}
            className="rf-glass-light pointer-events-none absolute z-20 flex items-center gap-2 rounded-[9px] px-2.5 py-1.5 text-[12px] text-surface"
          >
            <span
              className="h-2 w-2 shrink-0 rounded-full ring-2 ring-panel-dark"
              style={{ backgroundColor: "#E5AD48" }}
            />
            <span className="font-medium text-soft-dark">
              {activePoint.label}
            </span>
            <span className="font-semibold text-surface tabular-nums">
              {activePoint.value.toFixed(
                Math.abs(activePoint.value) >= 50 ? 0 : 1,
              )}
              {unit}
            </span>
            {activePoint.secondaryLabel && (
              <span className="text-[11px] text-soft-dark">
                ({activePoint.secondaryLabel})
              </span>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ---------------- Squarified Store Workload Treemap ---------------- */

type TreemapRect = TreemapItem & {
  x: number;
  y: number;
  w: number;
  h: number;
};

function squarifyLayout(
  items: TreemapItem[],
  x: number,
  y: number,
  w: number,
  h: number,
): TreemapRect[] {
  const total = items.reduce((sum, it) => sum + Math.max(0, it.value), 0) || 1;
  const scale = (w * h) / total;
  const out: TreemapRect[] = [];
  let rest = items.map((it) => ({
    ...it,
    area: Math.max(0.5, it.value) * scale,
  }));

  const worst = (row: typeof rest, sideLen: number) => {
    const sum = row.reduce((a, b) => a + b.area, 0);
    const maxA = Math.max(...row.map((r) => r.area));
    const minA = Math.min(...row.map((r) => r.area));
    return Math.max(
      (sideLen * sideLen * maxA) / (sum * sum),
      (sum * sum) / (sideLen * sideLen * minA),
    );
  };

  while (rest.length > 0) {
    const sideLen = Math.min(w, h);
    const row = [rest[0]];
    let i = 1;
    while (i < rest.length && worst([...row, rest[i]], sideLen) <= worst(row, sideLen)) {
      row.push(rest[i++]);
    }
    rest = rest.slice(i);
    const sum = row.reduce((a, b) => a + b.area, 0);
    if (w >= h) {
      const colW = sum / Math.max(1, h);
      let cy = y;
      for (const r of row) {
        const rh = r.area / Math.max(1, colW);
        out.push({ ...r, x, y: cy, w: colW, h: rh });
        cy += rh;
      }
      x += colW;
      w -= colW;
    } else {
      const rowH = sum / Math.max(1, w);
      let cx = x;
      for (const r of row) {
        const rw = r.area / Math.max(1, rowH);
        out.push({ ...r, x: cx, y, w: rw, h: rowH });
        cx += rw;
      }
      y += rowH;
      h -= rowH;
    }
  }
  return out;
}

export function PulseWorkloadTreemap({
  items,
  heightClass = "h-[240px]",
  unitLabel = "orders",
  onSelectItem,
  ariaLabel,
}: {
  items: TreemapItem[];
  heightClass?: string;
  unitLabel?: string;
  onSelectItem?: (id: string) => void;
  ariaLabel: string;
}) {
  const [ref, { w: W, h: H }] = useContainerSize();
  const reduce = Boolean(useReducedMotion());
  const [hovered, setHovered] = React.useState<TreemapRect | null>(null);
  const gap = 6;

  const sorted = React.useMemo(
    () => [...items].sort((a, b) => b.value - a.value),
    [items],
  );
  const total = sorted.reduce((sum, i) => sum + i.value, 0) || 1;
  const rects = React.useMemo(
    () =>
      W > 0 && H > 0 ? squarifyLayout(sorted, 0, 0, W + gap, H + gap) : [],
    [sorted, W, H],
  );

  return (
    <div
      ref={ref}
      className={`relative w-full ${heightClass}`}
      role="img"
      aria-label={ariaLabel}
    >
      {rects.map((r, idx) => {
        const w = Math.max(12, r.w - gap);
        const h = Math.max(12, r.h - gap);
        const sharePct = ((r.value / total) * 100).toFixed(1);
        const isCompact = w < 90 || h < 64;
        const isHovered = hovered?.id === r.id;
        const isDimmed = hovered !== null && !isHovered;
        const textCls =
          r.ink === "light" ? "text-[#F4F5F0]" : "text-[#192C26]";
        const pillCls =
          r.ink === "light"
            ? "bg-white/15 text-[#F4F5F0]"
            : "bg-[#192C26]/12 text-[#192C26]";

        return (
          <motion.button
            key={r.id}
            type="button"
            onClick={() => onSelectItem?.(r.id)}
            onMouseEnter={() => setHovered(r)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(r)}
            onBlur={() => setHovered(null)}
            initial={reduce ? false : { opacity: 0, scale: 0.94 }}
            animate={{
              opacity: isDimmed ? 0.85 : 1,
              scale: isHovered && !reduce ? 1.012 : 1,
            }}
            transition={
              reduce
                ? { duration: 0 }
                : {
                    opacity: { duration: 0.35, delay: Math.min(idx * 0.045, 0.35), ease: RF_EASE },
                    scale: RF_SPRING_SNAPPY,
                  }
            }
            style={{
              left: r.x,
              top: r.y,
              width: w,
              height: h,
              background: r.color,
              zIndex: isHovered ? 12 : 1,
            }}
            className={`absolute flex flex-col justify-between overflow-hidden rounded-[10px] p-3 text-left transition-[left,top,width,height,filter,box-shadow] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isHovered
                ? "brightness-[1.06] ring-2 ring-inset ring-white/40 shadow-[0_10px_24px_-10px_rgba(25,44,38,0.36)]"
                : "hover:brightness-105"
            } ${textCls}`}
          >
            <div className="min-w-0">
              <p className="truncate text-[12px] font-semibold leading-tight">
                {r.name}
              </p>
              {r.subtitle && !isCompact && (
                <p className="truncate text-[11px] opacity-80">{r.subtitle}</p>
              )}
            </div>

            {!isCompact && (
              <div className="flex items-end justify-between gap-2">
                <span className="font-display text-[22px] font-semibold leading-none tabular-nums">
                  {Math.round(r.value).toLocaleString("en-IN")}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${pillCls}`}
                >
                  {sharePct}%
                </span>
              </div>
            )}
          </motion.button>
        );
      })}

      <AnimatePresence>
        {hovered && (
          <motion.div
            key="rf-treemap-tooltip"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 4, scale: 0.97 }}
            transition={{ duration: reduce ? 0 : 0.16, ease: RF_EASE }}
            className="rf-glass-light pointer-events-none absolute right-2.5 bottom-2.5 z-20 flex items-center gap-2 rounded-[9px] px-3 py-1.5 text-[12px] text-surface"
          >
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-[3px] ring-1 ring-inset ring-black/10"
              style={{ backgroundColor: hovered.color }}
            />
            <span className="font-semibold">{hovered.name}</span>
            <span className="text-rule-dark">·</span>
            <span className="tabular-nums">
              {hovered.value.toLocaleString("en-IN")} {unitLabel} (
              {((hovered.value / total) * 100).toFixed(1)}%)
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
