"use client";

import { useEffect, useMemo, useState } from "react";
import { Database } from "lucide-react";
import {
  CfoUnitEconomicsCard,
  type CfoObservedDeltas,
  type EconomicsProvenance,
} from "@/components/dashboard/CfoUnitEconomicsCard";
import { cn } from "@/lib";
import { VERIFIED_SC01_BENCHMARKS } from "@/services/mock/opsControlTower";
import { VERIFIED_BENCHMARK_RESULTS } from "@/services/simulation/verifiedBenchmarks";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type {
  DeliveryPerformanceBand,
  OrderDbItem,
  RiderUtilizationBand,
  TickTelemetryPoint,
  TimeSeriesPoint,
  VerifiedBenchmarkMetric,
} from "@/types";

interface PerformanceAnalyticsSectionProps {
  ordersSeries?: TimeSeriesPoint[];
  deliveryBands?: DeliveryPerformanceBand[];
  utilizationBands?: RiderUtilizationBand[];
  verifiedBenchmarks?: VerifiedBenchmarkMetric[];
  showCfoCard?: boolean;
}

function readNum(
  rec: Record<string, unknown> | null | undefined,
  keys: string[],
  fallback = 0,
): number {
  if (!rec) return fallback;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return fallback;
}

const BAND_BAR_COLORS: Record<DeliveryPerformanceBand["tone"], string> = {
  healthy: "bg-ok",
  warning: "bg-pulse",
  critical: "bg-alarm",
  neutral: "bg-base",
};

export function PerformanceAnalyticsSection({
  ordersSeries: propOrdersSeries,
  deliveryBands: propDeliveryBands,
  utilizationBands: propUtilizationBands,
  verifiedBenchmarks: propVerifiedBenchmarks,
  showCfoCard = true,
}: PerformanceAnalyticsSectionProps = {}) {
  const {
    snapshot,
    baselineKpis,
    benchmarkJob,
    persistedRuns,
    loadRunTelemetry,
    connectionMode,
  } = usePulseOps();

  const [selectedRunId, setSelectedRunId] = useState<string>("LIVE");
  const [runTelemetry, setRunTelemetry] = useState<{
    ticks: TickTelemetryPoint[];
    orders: OrderDbItem[];
  } | null>(null);
  const [loadingRun, setLoadingRun] = useState(false);

  useEffect(() => {
    if (selectedRunId === "LIVE") {
      setRunTelemetry(null);
      return;
    }
    let cancelled = false;
    setLoadingRun(true);
    void loadRunTelemetry(selectedRunId)
      .then((res) => {
        if (!cancelled) setRunTelemetry(res);
      })
      .catch(() => {
        if (!cancelled) setRunTelemetry(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingRun(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRunId, loadRunTelemetry]);

  const ordersSeries = useMemo<TimeSeriesPoint[]>(() => {
    if (selectedRunId !== "LIVE" && runTelemetry && runTelemetry.ticks.length > 0) {
      const step = Math.max(1, Math.floor(runTelemetry.ticks.length / 10));
      return runTelemetry.ticks
        .filter((_, i) => i % step === 0)
        .slice(0, 12)
        .map((t) => {
          const totalMin = Math.round(7 * 60 + t.sim_min);
          const hh = String(Math.floor(totalMin / 60) % 24).padStart(2, "0");
          const mm = String(totalMin % 60).padStart(2, "0");
          return {
            timeLabel: `${hh}:${mm}`,
            orders: t.active_orders + t.backlog_count,
            completed: Math.max(0, t.active_orders),
          };
        });
    }
    if (propOrdersSeries && propOrdersSeries.length > 0) {
      return propOrdersSeries;
    }
    const hourly = snapshot.kpis.hourly
      .filter((h) => h.orders > 0)
      .map((h) => ({
        timeLabel: h.label.slice(0, 5),
        orders: h.orders,
        completed: Math.round((h.orders * h.slaPct) / 100),
      }));
    if (hourly.length > 0) return hourly;
    return [
      { timeLabel: "18:00", orders: 210, completed: 198 },
      { timeLabel: "18:30", orders: 340, completed: 318 },
      { timeLabel: snapshot.clock, orders: Math.max(60, snapshot.activeOrders.length * 6), completed: snapshot.kpis.completedOrders },
    ];
  }, [selectedRunId, runTelemetry, propOrdersSeries, snapshot]);

  const deliveryBands = useMemo<DeliveryPerformanceBand[]>(() => {
    if (propDeliveryBands && propDeliveryBands.length > 0) {
      return propDeliveryBands;
    }
    const sla = Math.min(100, Math.max(0, Math.round(snapshot.kpis.withinSlaPct)));
    const near = Math.min(100 - sla, Math.max(3, Math.round((100 - sla) * 0.65)));
    const late = Math.max(0, 100 - sla - near);
    return [
      {
        label: "Within 10 min SLA",
        percentage: sla,
        countLabel: `${snapshot.kpis.completedOrders} orders`,
        tone: "healthy",
      },
      {
        label: "10–14 min recovery",
        percentage: near,
        countLabel: `${Math.round(snapshot.kpis.p90DeliveryMin)}m p90`,
        tone: "warning",
      },
      {
        label: "Cancelled / breached",
        percentage: late,
        countLabel: `${snapshot.kpis.cancelledStockout} cancels`,
        tone: "critical",
      },
    ];
  }, [propDeliveryBands, snapshot.kpis]);

  const utilizationBands = useMemo<RiderUtilizationBand[]>(() => {
    if (propUtilizationBands && propUtilizationBands.length > 0) {
      return propUtilizationBands;
    }
    return snapshot.stores.map((st) => {
      const pct = Math.min(100, Math.round(st.pickerUtilization * 100));
      const ridersCount = snapshot.riders.filter(
        (r) => (r.assignedStoreId ?? r.homeStoreId) === st.id,
      ).length;
      return {
        segment: `${st.code} · ${st.zone}`,
        utilizationPercent: pct,
        ridersCount,
        tone: st.stockoutActive || pct >= 85 ? "warning" : "healthy",
      };
    });
  }, [propUtilizationBands, snapshot.stores, snapshot.riders]);

  const verifiedBenchmarks = useMemo<VerifiedBenchmarkMetric[]>(() => {
    if (propVerifiedBenchmarks && propVerifiedBenchmarks.length > 0) {
      return propVerifiedBenchmarks;
    }
    const latestCompleted =
      benchmarkJob?.status === "completed" ? benchmarkJob.results[0] : null;
    if (latestCompleted && latestCompleted.baseline_kpis) {
      const pSla = readNum(latestCompleted.pulse_kpis, ["within_sla_pct", "sla_pct"]);
      const bSla = readNum(latestCompleted.baseline_kpis, ["within_sla_pct", "sla_pct"]);
      const pAvg = readNum(latestCompleted.pulse_kpis, ["avg_delivery_min", "avg_deliv_min"]);
      const bAvg = readNum(latestCompleted.baseline_kpis, ["avg_delivery_min", "avg_deliv_min"]);
      const pMae = readNum(latestCompleted.pulse_kpis, ["eta_mae_min"]);
      const bMae = readNum(latestCompleted.baseline_kpis, ["eta_mae_min"]);
      const pCost = readNum(latestCompleted.pulse_kpis, ["cost_per_order_inr", "cost_inr"]);
      const bCost = readNum(latestCompleted.baseline_kpis, ["cost_per_order_inr", "cost_inr"]);
      return [
        {
          id: "sla",
          label: `Within SLA (${latestCompleted.scenario_id})`,
          baselineValue: `${bSla.toFixed(1)}%`,
          pulseValue: `${pSla.toFixed(1)}%`,
          deltaLabel: `${pSla >= bSla ? "+" : ""}${(pSla - bSla).toFixed(1)} pp`,
          baselineBarPercent: Math.min(100, bSla),
          pulseBarPercent: Math.min(100, pSla),
        },
        {
          id: "avg-deliv",
          label: "Avg delivery time",
          baselineValue: `${bAvg.toFixed(1)}m`,
          pulseValue: `${pAvg.toFixed(1)}m`,
          deltaLabel: `${(pAvg - bAvg).toFixed(1)}m`,
          baselineBarPercent: Math.min(100, bAvg * 5),
          pulseBarPercent: Math.min(100, pAvg * 5),
        },
        {
          id: "mae",
          label: "Checkout ETA MAE",
          baselineValue: `${bMae.toFixed(2)}m`,
          pulseValue: `${pMae.toFixed(2)}m`,
          deltaLabel: `${(pMae - bMae).toFixed(2)}m`,
          baselineBarPercent: Math.min(100, bMae * 25),
          pulseBarPercent: Math.min(100, pMae * 25),
        },
        {
          id: "cost",
          label: "Cost / order",
          baselineValue: `₹${bCost.toFixed(1)}`,
          pulseValue: `₹${pCost.toFixed(1)}`,
          deltaLabel: `₹${(pCost - bCost).toFixed(1)}`,
          baselineBarPercent: Math.min(100, bCost),
          pulseBarPercent: Math.min(100, pCost),
        },
      ];
    }
    if (baselineKpis) {
      const p = snapshot.kpis;
      const b = baselineKpis;
      return [
        {
          id: "sla",
          label: "Live within SLA",
          baselineValue: `${b.withinSlaPct.toFixed(1)}%`,
          pulseValue: `${p.withinSlaPct.toFixed(1)}%`,
          deltaLabel: `${p.withinSlaPct >= b.withinSlaPct ? "+" : ""}${(p.withinSlaPct - b.withinSlaPct).toFixed(1)} pp`,
          baselineBarPercent: Math.min(100, b.withinSlaPct),
          pulseBarPercent: Math.min(100, p.withinSlaPct),
        },
        {
          id: "avg-deliv",
          label: "Live avg delivery",
          baselineValue: `${b.avgDeliveryMin.toFixed(1)}m`,
          pulseValue: `${p.avgDeliveryMin.toFixed(1)}m`,
          deltaLabel: `${(p.avgDeliveryMin - b.avgDeliveryMin).toFixed(1)}m`,
          baselineBarPercent: Math.min(100, b.avgDeliveryMin * 5),
          pulseBarPercent: Math.min(100, p.avgDeliveryMin * 5),
        },
        {
          id: "p90",
          label: "Live P90 tail",
          baselineValue: `${b.p90DeliveryMin.toFixed(1)}m`,
          pulseValue: `${p.p90DeliveryMin.toFixed(1)}m`,
          deltaLabel: `${(p.p90DeliveryMin - b.p90DeliveryMin).toFixed(1)}m`,
          baselineBarPercent: Math.min(100, b.p90DeliveryMin * 4),
          pulseBarPercent: Math.min(100, p.p90DeliveryMin * 4),
        },
        {
          id: "cancels",
          label: "Stock-out cancels",
          baselineValue: `${b.cancelledStockout}`,
          pulseValue: `${p.cancelledStockout}`,
          deltaLabel: `${p.cancelledStockout - b.cancelledStockout}`,
          baselineBarPercent: Math.min(100, Math.max(5, b.cancelledStockout * 4)),
          pulseBarPercent: Math.min(100, Math.max(5, p.cancelledStockout * 4)),
        },
      ];
    }
    return VERIFIED_SC01_BENCHMARKS;
  }, [propVerifiedBenchmarks, benchmarkJob, baselineKpis, snapshot.kpis]);

  const activeBenchmarkMeta = useMemo<{
    badge: string;
    provenance: EconomicsProvenance;
    deltas: CfoObservedDeltas;
  }>(() => {
    const latestCompleted =
      benchmarkJob?.status === "completed" ? benchmarkJob.results[0] : null;
    if (latestCompleted && latestCompleted.baseline_kpis) {
      const bTot = readNum(latestCompleted.baseline_kpis, ["total_placed"], 1);
      const pTot = readNum(latestCompleted.pulse_kpis, ["total_placed"], 1);
      const bCan = readNum(latestCompleted.baseline_kpis, ["cancelled_stockout", "cancelled"]);
      const pCan = readNum(latestCompleted.pulse_kpis, ["cancelled_stockout", "cancelled"]);
      return {
        badge: `Backend benchmark · ${latestCompleted.scenario_id} (Seed ${latestCompleted.seed})`,
        provenance: "Synthetic Benchmark",
        deltas: {
          baselineCostPerOrderInr: readNum(latestCompleted.baseline_kpis, ["cost_per_order_inr", "cost_inr"]) || undefined,
          rapidFlowCostPerOrderInr: readNum(latestCompleted.pulse_kpis, ["cost_per_order_inr", "cost_inr"]) || undefined,
          baselineKmPerOrder: readNum(latestCompleted.baseline_kpis, ["km_per_order"]) || undefined,
          rapidFlowKmPerOrder: readNum(latestCompleted.pulse_kpis, ["km_per_order"]) || undefined,
          baselineSlaPct: readNum(latestCompleted.baseline_kpis, ["strict_10min_pct", "within_sla_pct", "sla_pct"]) || undefined,
          rapidFlowSlaPct: readNum(latestCompleted.pulse_kpis, ["strict_10min_pct", "within_sla_pct", "sla_pct"]) || undefined,
          baselineCancelRatePct: (bCan / Math.max(1, bTot)) * 100,
          rapidFlowCancelRatePct: (pCan / Math.max(1, pTot)) * 100,
          sourceLabel: `Python backend benchmark ${latestCompleted.scenario_id} (seed ${latestCompleted.seed})`,
        },
      };
    }
    if (baselineKpis) {
      const p = snapshot.kpis;
      const b = baselineKpis;
      return {
        badge:
          connectionMode === "backend"
            ? "Live dual-lockstep A/B stream"
            : "Offline preview dual-stream",
        provenance: connectionMode === "backend" ? "Live" : "Synthetic Benchmark",
        deltas: {
          baselineCostPerOrderInr: b.costPerOrderInr,
          rapidFlowCostPerOrderInr: p.costPerOrderInr,
          baselineKmPerOrder: b.kmPerOrder,
          rapidFlowKmPerOrder: p.kmPerOrder,
          baselineSlaPct: b.withinSlaPct,
          rapidFlowSlaPct: p.withinSlaPct,
          baselineCancelRatePct:
            (b.cancelledStockout / Math.max(1, b.totalPlaced)) * 100,
          rapidFlowCancelRatePct:
            (p.cancelledStockout / Math.max(1, p.totalPlaced)) * 100,
          sourceLabel:
            connectionMode === "backend"
              ? "Live lockstep Baseline vs. Rapid Flow telemetry"
              : "Local browser preview comparison",
        },
      };
    }
    return {
      badge: VERIFIED_BENCHMARK_RESULTS["SC-01"].dataSourceLabel,
      provenance: "Synthetic Benchmark",
      deltas: VERIFIED_BENCHMARK_RESULTS["SC-01"].cfoDefaults,
    };
  }, [benchmarkJob, baselineKpis, connectionMode, snapshot.kpis]);

  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const chartWidth = 420;
  const chartHeight = 165;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 26;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const maxVal = Math.max(
    100,
    ...ordersSeries.map((p) => Math.max(p.orders, p.completed)),
  );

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
              Baseline vs. Rapid Flow performance
            </h2>
            <span className="rounded-full bg-ok-wash px-2.5 py-0.5 text-[11px] font-medium text-ok">
              {activeBenchmarkMeta.badge}
            </span>
          </div>
          <span className="text-xs text-soft-dark">
            Identical-seed comparison (Marigold = Rapid Flow, Slate = Baseline)
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {verifiedBenchmarks.map((item) => (
            <article
              key={item.id}
              className="rounded-[6px] border border-[#2c4038] bg-surface p-3.5 text-sidebar-ink"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-[#a8bab1]">
                  {item.label}
                </span>
                <span className="rounded-full bg-ok-wash px-2 py-0.5 text-[11px] font-medium text-ok-text">
                  {item.deltaLabel}
                </span>
              </div>

              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-display text-2xl font-semibold leading-none text-sidebar-ink">
                  {item.pulseValue}
                </span>
                <span className="text-[11px] text-[#a8bab1]">
                  Baseline {item.baselineValue}
                </span>
              </div>

              <div className="mt-3 space-y-1" aria-hidden="true">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#243931]">
                  <div
                    style={{ width: `${item.pulseBarPercent}%` }}
                    className="h-full rounded-full bg-pulse transition-[width] duration-500 ease-out"
                  />
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#243931]">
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
              <span className="inline-flex items-center gap-1 rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
                <Database className="h-3 w-3 text-teal-text" />
                {selectedRunId === "LIVE"
                  ? connectionMode === "backend"
                    ? "Live session stream"
                    : "Simulated data"
                  : loadingRun
                    ? "Loading DB run..."
                    : `DB run ${selectedRunId.slice(0, 8)}`}
              </span>
            </div>
            <p className="mt-1 text-xs text-soft-dark">
              {selectedRunId === "LIVE"
                ? "Hourly order flow, delivery SLA distribution, and hub load across South-East Bengaluru."
                : `Persisted tick telemetry (${runTelemetry?.ticks.length ?? 0} ticks, ${runTelemetry?.orders.length ?? 0} orders) from /api/v1/db/runs.`}
            </p>
          </div>

          {persistedRuns.length > 0 && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="analytics-run-select"
                className="text-[12px] text-soft-dark"
              >
                History source:
              </label>
              <select
                id="analytics-run-select"
                value={selectedRunId}
                onChange={(e) => setSelectedRunId(e.target.value)}
                className="h-8 rounded-[6px] border border-rule-dark bg-track-dark px-2.5 text-[12px] text-surface focus:outline-none"
              >
                <option value="LIVE">Live twin session</option>
                {persistedRuns.map((run) => (
                  <option key={run.run_id} value={run.run_id}>
                    {run.scenario_id} · {run.policy_mode} ({run.run_id.slice(0, 8)})
                  </option>
                ))}
              </select>
            </div>
          )}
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

                {[0, Math.round(maxVal * 0.33), Math.round(maxVal * 0.66), Math.round(maxVal)].map((tick) => {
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

      {showCfoCard && (
        <div className="border-t border-rule-dark pt-5">
          <CfoUnitEconomicsCard
            provenance={activeBenchmarkMeta.provenance}
            deltas={activeBenchmarkMeta.deltas}
            backendConnected={connectionMode === "backend"}
            compact
          />
        </div>
      )}
    </section>
  );
}
