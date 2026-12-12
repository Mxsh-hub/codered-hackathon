"use client";

/**
 * Reusable analytical SVG chart & treemap primitives styled to PULSE's Mixed-Tone palette.
 * Squarified treemap layout and Catmull-Rom smooth SVG curve geometry adapted from
 * analytics-bento (vasnev.art), stripped of unrelated bright hues and decorative loops.
 */

import * as React from "react";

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

function useReducedMotionPref(): boolean {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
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

/* ---------------- Segmented Pill Switcher ---------------- */

export function PulseSegmented({
  items,
  value,
  onChange,
  label,
}: {
  items: string[];
  value: number;
  onChange: (index: number) => void;
  label: string;
}) {
  const btnRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const [thumb, setThumb] = React.useState({ x: 0, w: 0 });

  React.useLayoutEffect(() => {
    const btn = btnRefs.current[value];
    if (btn) setThumb({ x: btn.offsetLeft, w: btn.offsetWidth });
  }, [value, items]);

  return (
    <div
      role="tablist"
      aria-label={label}
      className="relative inline-grid h-8 auto-cols-fr grid-flow-col rounded-[10px] border border-rule-dark bg-graphite p-[2px]"
    >
      <div
        className="absolute top-[2px] bottom-[2px] rounded-[8px] bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.06)] transition-[transform,width] duration-300"
        style={{
          width: thumb.w,
          transform: `translateX(${thumb.x - 2}px)`,
          left: 2,
        }}
      />
      {items.map((item, idx) => (
        <button
          key={item}
          ref={(el) => {
            btnRefs.current[idx] = el;
          }}
          role="tab"
          type="button"
          aria-selected={idx === value}
          onClick={() => onChange(idx)}
          className={`relative z-10 rounded-[8px] px-3 text-[12px] font-medium transition-colors ${
            idx === value
              ? "text-surface"
              : "text-soft-dark hover:text-surface"
          }`}
        >
          {item}
        </button>
      ))}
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
  const reduce = useReducedMotionPref();
  const [hoverIdx, setHoverIdx] = React.useState<number | null>(null);
  const [drawn, setDrawn] = React.useState(false);
  const gradId = React.useId().replace(/:/g, "");

  React.useEffect(() => {
    if (!W) return;
    const f = requestAnimationFrame(() =>
      requestAnimationFrame(() => setDrawn(true)),
    );
    return () => cancelAnimationFrame(f);
  }, [W, series]);

  if (series.length < 2) {
    return (
      <div className="flex h-40 items-center justify-center rounded-[10px] border border-rule-dark bg-track-dark text-[13px] text-soft-dark">
        Insufficient trend points for visualization.
      </div>
    );
  }

  const values = series.map((s) => s.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal || 1;
  const padMin = Math.max(0, minVal - span * 0.25);
  const padMax = maxVal + span * 0.12;
  const topPad = 18;
  const botPad = 24;
  const leftPad = 14;
  const rightPad = 48;

  const toX = (i: number) =>
    leftPad + (i / (series.length - 1)) * Math.max(10, W - leftPad - rightPad);
  const toY = (v: number) =>
    topPad +
    (1 - (v - padMin) / Math.max(0.001, padMax - padMin)) *
      Math.max(20, H - topPad - botPad);

  const pts = values.map((v, i) => [toX(i), toY(v)] as [number, number]);
  const pathD = W > 0 && H > 0 ? smoothPath(pts) : "";
  const last = pts[pts.length - 1];

  const yTicks = [padMin + (padMax - padMin) * 0.2, (padMin + padMax) / 2, padMax - (padMax - padMin) * 0.1];

  const handleMove = (e: React.PointerEvent<SVGRectElement>) => {
    if (!W) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left - leftPad;
    const frac = relX / Math.max(1, W - leftPad - rightPad);
    const idx = Math.max(
      0,
      Math.min(series.length - 1, Math.round(frac * (series.length - 1))),
    );
    setHoverIdx(idx);
  };

  return (
    <div
      ref={ref}
      className={`relative w-full overflow-hidden rounded-[10px] border border-rule-dark bg-track-dark ${heightClass}`}
    >
      {W > 0 && H > 0 && (
        <svg
          width={W}
          height={H}
          className="block select-none"
          role="img"
          aria-label={ariaLabel}
        >
          <defs>
            <linearGradient id={`${gradId}-fill`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={strokeColor} stopOpacity={0.2} />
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
                {tv.toFixed(tv >= 100 ? 0 : 1)}
                {unit}
              </text>
            </g>
          ))}

          {/* X-axis sparse labels */}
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
                textAnchor="middle"
                fontSize={10}
                fill="#65756B"
              >
                {pt.label}
              </text>
            );
          })}

          <path
            d={`${pathD}L${last[0]},${H - botPad}L${pts[0][0]},${H - botPad}Z`}
            fill={`url(#${gradId}-fill)`}
          />

          <path
            d={pathD}
            pathLength={1}
            fill="none"
            stroke={strokeColor}
            strokeWidth={2.5}
            strokeLinecap="round"
            style={{
              strokeDasharray: 1,
              strokeDashoffset: drawn || reduce ? 0 : 1,
              transition: reduce
                ? "none"
                : "stroke-dashoffset 0.9s cubic-bezier(0.25,0.8,0.25,1)",
            }}
          />

          <circle
            cx={last[0]}
            cy={last[1]}
            r={4}
            fill={strokeColor}
            stroke="#F4F5F0"
            strokeWidth={2}
          />

          {hoverIdx !== null && (
            <>
              <line
                x1={pts[hoverIdx][0]}
                x2={pts[hoverIdx][0]}
                y1={topPad - 4}
                y2={H - botPad}
                stroke="#65756B"
                strokeWidth={1}
              />
              <circle
                cx={pts[hoverIdx][0]}
                cy={pts[hoverIdx][1]}
                r={5}
                fill="#E5AD48"
                stroke="#192C26"
                strokeWidth={2}
              />
            </>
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

      {hoverIdx !== null && series[hoverIdx] && (
        <div className="pointer-events-none absolute top-2.5 left-3 rounded-[8px] border border-rule-dark bg-panel-dark/95 px-2.5 py-1 text-[12px] text-surface shadow-sm">
          <span className="font-medium">{series[hoverIdx].label}</span>
          <span className="mx-1.5 text-soft-dark">·</span>
          <span className="font-semibold tabular-nums">
            {series[hoverIdx].value.toFixed(
              series[hoverIdx].value >= 50 ? 0 : 1,
            )}
            {unit}
          </span>
          {series[hoverIdx].secondaryLabel && (
            <span className="ml-2 text-soft-dark">
              ({series[hoverIdx].secondaryLabel})
            </span>
          )}
        </div>
      )}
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
      {rects.map((r) => {
        const w = Math.max(12, r.w - gap);
        const h = Math.max(12, r.h - gap);
        const sharePct = ((r.value / total) * 100).toFixed(1);
        const isCompact = w < 90 || h < 64;
        const textCls =
          r.ink === "light" ? "text-[#F4F5F0]" : "text-[#192C26]";
        const pillCls =
          r.ink === "light"
            ? "bg-white/15 text-[#F4F5F0]"
            : "bg-[#192C26]/12 text-[#192C26]";

        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onSelectItem?.(r.id)}
            onMouseEnter={() => setHovered(r)}
            onMouseLeave={() => setHovered(null)}
            style={{
              left: r.x,
              top: r.y,
              width: w,
              height: h,
              background: r.color,
            }}
            className={`absolute flex flex-col justify-between overflow-hidden rounded-[10px] p-3 text-left transition-[left,top,width,height,filter] duration-500 hover:brightness-105 ${textCls}`}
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
          </button>
        );
      })}

      {hovered && (
        <div className="pointer-events-none absolute right-2 bottom-2 z-20 rounded-[8px] border border-rule-dark bg-panel-dark/95 px-3 py-1.5 text-[12px] text-surface shadow-sm">
          <span className="font-semibold">{hovered.name}</span>
          <span className="mx-1.5 text-soft-dark">·</span>
          <span className="tabular-nums">
            {hovered.value.toLocaleString("en-IN")} {unitLabel} (
            {((hovered.value / total) * 100).toFixed(1)}%)
          </span>
        </div>
      )}
    </div>
  );
}
