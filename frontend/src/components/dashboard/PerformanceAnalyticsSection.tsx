"use client";

import { useState } from "react";
import { cn } from "@/lib";
import { VERIFIED_SC01_BENCHMARKS } from "@/services/mock/opsControlTower";
import type {
  DeliveryPerformanceBand,
  RiderUtilizationBand,
  TimeSeriesPoint,
  VerifiedBenchmarkMetric,
} from "@/types";

interface PerformanceAnalyticsSectionProps {
  ordersSeries: TimeSeriesPoint[];
  deliveryBands: DeliveryPerformanceBand[];
  utilizationBands: RiderUtilizationBand[];
  verifiedBenchmarks?: VerifiedBenchmarkMetric[];
}

const BAND_BAR_COLORS: Record<DeliveryPerformanceBand["tone"], string> = {
  healthy: "bg-ok",
  warning: "bg-pulse",
  critical: "bg-alarm",
  neutral: "bg-base",
};

export function PerformanceAnalyticsSection({
  ordersSeries,
  deliveryBands,
  utilizationBands,
  verifiedBenchmarks = VERIFIED_SC01_BENCHMARKS,
}: PerformanceAnalyticsSectionProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(
    ordersSeries.length - 1,
  );

  const chartWidth = 420;
  const chartHeight = 165;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 26;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const maxVal = 600;

  const getX = (index: number) =>
    padLeft +
    (ordersSeries.length > 1
      ? (index / (ordersSeries.length - 1)) * plotW
      : plotW / 2);

  const getY = (value: number) =>
    padTop + plotH - Math.min(1, value / maxVal) * plotH;

  const ordersPath = ordersSeries
    .map(
      (point, idx) =>
        `${idx === 0 ? "M" : "L"} ${getX(idx).toFixed(1)} ${getY(point.orders).toFixed(1)}`,
    )
    .join(" ");

  const completedPath = ordersSeries
    .map(
      (point, idx) =>
        `${idx === 0 ? "M" : "L"} ${getX(idx).toFixed(1)} ${getY(point.completed).toFixed(1)}`,
    )
    .join(" ");

  const areaPath =
    ordersSeries.length > 0
      ? `${ordersPath} L ${getX(ordersSeries.length - 1).toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${getX(0).toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";

  const activePoint =
    hoveredIndex !== null ? ordersSeries[hoveredIndex] : undefined;

  return (
    <section
      aria-label="Performance analytics and SC-01 benchmarks"
      className="space-y-4 rounded-[6px] border border-rule-dark bg-panel-dark p-4 sm:p-5"
    >
      {/* Part A: Verified SC-01 Benchmark Comparison Strip */}
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Baseline vs. PULSE performance
            </h2>
            <span className="rounded-full bg-ok-wash px-2.5 py-0.5 text-[11px] font-medium text-ok">
              Verified benchmark · SC-01 (Seed 2026, 3,229 orders)
            </span>
          </div>
          <span className="text-xs text-soft-dark">
            Identical-seed comparison (Marigold = PULSE, Slate = Baseline)
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {verifiedBenchmarks.map((item) => (
            <article
              key={item.id}
              className="rounded-[6px] border border-rule bg-surface p-3.5 text-ink"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-soft">
                  {item.label}
                </span>
                <span className="rounded-full bg-ok-wash px-2 py-0.5 text-[11px] font-medium text-ok">
                  {item.deltaLabel}
                </span>
              </div>

              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-semibold leading-none text-ink">
                  {item.pulseValue}
                </span>
                <span className="text-[11px] text-soft">
                  Baseline {item.baselineValue}
                </span>
              </div>

              <div className="mt-3 space-y-1" aria-hidden="true">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
                  <div
                    style={{ width: `${item.pulseBarPercent}%` }}
                    className="h-full rounded-full bg-pulse transition-[width] duration-500 ease-out"
                  />
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
                  <div
                    style={{ width: `${item.baselineBarPercent}%` }}
                    className="h-full rounded-full bg-base transition-[width] duration-500 ease-out"
                  />
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>

      {/* Part B: Simulated Hourly & Fleet Charts */}
      <div className="border-t border-rule-dark pt-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="font-display text-[15px] font-semibold text-surface">
                Shift telemetry curves
              </h3>
              <span className="rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
                Simulated data · Illustrative curves
              </span>
            </div>
            <p className="mt-1 text-xs text-soft-dark">
              Simulated hourly order flow, delivery SLA distribution, and rider
              fleet load across South-East Bengaluru hubs.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* 1. Orders Over Time */}
          <div className="rounded-[6px] border border-rule-dark bg-graphite p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="font-display text-sm font-semibold text-surface">
                  Orders over time
                </h4>
                <p className="text-[11px] text-soft-dark">
                  Hourly volume vs completions (simulated)
                </p>
              </div>
              {activePoint && (
                <div className="text-right text-[11px]">
                  <p className="font-medium text-pulse">
                    {activePoint.timeLabel} · {activePoint.orders} ord
                  </p>
                  <p className="text-soft-dark">
                    {activePoint.completed} delivered
                  </p>
                </div>
              )}
            </div>

            <div className="mt-3">
              <svg
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                className="h-44 w-full overflow-visible"
                role="img"
                aria-label="Simulated orders over time chart"
              >
                <defs>
                  <linearGradient
                    id="pulse-orders-area"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#E8A317" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#E8A317" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {[0, 200, 400, 600].map((tick) => {
                  const y = getY(tick);
                  return (
                    <g key={tick}>
                      <line
                        x1={padLeft}
                        x2={chartWidth - padRight}
                        y1={y}
                        y2={y}
                        stroke="#293744"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={padLeft - 6}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-[#9AAAB6] text-[9px]"
                      >
                        {tick}
                      </text>
                    </g>
                  );
                })}

                {areaPath && (
                  <path d={areaPath} fill="url(#pulse-orders-area)" />
                )}
                <path
                  d={ordersPath}
                  fill="none"
                  stroke="#E8A317"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={completedPath}
                  fill="none"
                  stroke="#2F7F86"
                  strokeWidth="1.8"
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                />

                {ordersSeries.map((point, idx) => {
                  const cx = getX(idx);
                  const cy = getY(point.orders);
                  const isActive = hoveredIndex === idx;
                  return (
                    <g
                      key={point.timeLabel}
                      onMouseEnter={() => setHoveredIndex(idx)}
                      onClick={() => setHoveredIndex(idx)}
                      className="cursor-pointer"
                    >
                      <text
                        x={cx}
                        y={chartHeight - 6}
                        textAnchor="middle"
                        className={cn(
                          "text-[9px]",
                          isActive ? "fill-[#E8A317]" : "fill-[#9AAAB6]",
                        )}
                      >
                        {point.timeLabel}
                      </text>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isActive ? 4.5 : 3}
                        fill={isActive ? "#E8A317" : "#10171D"}
                        stroke="#E8A317"
                        strokeWidth="2"
                      />
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="mt-2 flex items-center gap-4 border-t border-rule-dark pt-2.5 text-[11px] text-soft-dark">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-pulse" />
                Total orders
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t-2 border-dashed border-rain" />
                Completed
              </span>
            </div>
          </div>

          {/* 2. Delivery Performance */}
          <div className="flex flex-col justify-between rounded-[6px] border border-rule-dark bg-graphite p-4">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className="font-display text-sm font-semibold text-surface">
                    Delivery performance
                  </h4>
                  <p className="text-[11px] text-soft-dark">
                    Simulated SLA completion bands
                  </p>
                </div>
                <span className="rounded-full bg-ok-wash px-2.5 py-0.5 text-[11px] font-medium text-ok">
                  92% ≤ 10m
                </span>
              </div>

              <div className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full bg-track-dark">
                {deliveryBands.map((band) => (
                  <div
                    key={band.label}
                    style={{ width: `${band.percentage}%` }}
                    className={cn(
                      "h-full border-r border-graphite last:border-r-0 transition-[width] duration-500 ease-out",
                      BAND_BAR_COLORS[band.tone],
                    )}
                    title={`${band.label}: ${band.percentage}%`}
                  />
                ))}
              </div>

              <ul className="mt-4 space-y-2.5">
                {deliveryBands.map((band) => (
                  <li
                    key={band.label}
                    className="flex items-center justify-between text-xs"
                  >
                    <span className="flex items-center gap-2 text-surface">
                      <span
                        className={cn(
                          "h-2 w-2 rounded-full",
                          BAND_BAR_COLORS[band.tone],
                        )}
                      />
                      {band.label}
                    </span>
                    <span className="text-surface">
                      {band.percentage}%{" "}
                      <span className="text-soft-dark">({band.countLabel})</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <p className="mt-4 border-t border-rule-dark pt-2.5 text-[11px] text-soft-dark">
              Simulated mid-shift distribution (illustrative)
            </p>
          </div>

          {/* 3. Rider Utilization */}
          <div className="flex flex-col justify-between rounded-[6px] border border-rule-dark bg-graphite p-4">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className="font-display text-sm font-semibold text-surface">
                    Rider utilization
                  </h4>
                  <p className="text-[11px] text-soft-dark">
                    Simulated active duty load by hub
                  </p>
                </div>
                <span className="font-display text-sm font-semibold text-surface">
                  76% avg
                </span>
              </div>

              <div className="mt-4 space-y-3">
                {utilizationBands.map((band) => (
                  <div key={band.segment}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="truncate text-surface">
                        {band.segment}
                      </span>
                      <span
                        className={cn(
                          "ml-2 font-medium",
                          band.tone === "warning"
                            ? "text-pulse"
                            : "text-soft-dark",
                        )}
                      >
                        {band.utilizationPercent}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                      <div
                        style={{ width: `${band.utilizationPercent}%` }}
                        className={cn(
                          "h-full rounded-full transition-[width] duration-500 ease-out",
                          band.tone === "warning"
                            ? "bg-pulse"
                            : band.tone === "neutral"
                              ? "bg-base"
                              : "bg-ok",
                        )}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <p className="mt-4 border-t border-rule-dark pt-2.5 text-[11px] text-soft-dark">
              66 mock riders across 5 South-East Bengaluru stores
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
