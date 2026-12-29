import type { ScenarioId } from "./types";

export interface VerifiedSlaFairnessBreakdown {
  /** Identical-clock strict <= 10.0 min SLA mean for ALL orders on both arms. */
  baselineStrict10MinPct: number;
  pulseStrict10MinPct: number;
  /** Sample std (ddof=1) of strict <= 10.0 min SLA across 5 seeds. */
  baselineStrict10MinStd?: number;
  pulseStrict10MinStd?: number;
  /** Identical-clock <= 14.0 min SLA for rain orders on both arms (null if dry scenario). */
  baselineRain14MinPct: number | null;
  pulseRain14MinPct: number | null;
  baselineRainOrders: number;
  pulseRainOrders: number;
  /** Promised-SLA rates (reported transparently alongside identical-clock rates). */
  baselinePromisedSlaPct: number;
  pulsePromisedSlaPct: number;
  /** Flex-slot nudges and ACTUAL offered credit totals reported separately. */
  flexNudgedCount: number;
  flexUptakePct: number;
  flexNudgeCostInr?: number;
  flexAvgCreditInr?: number;
}

export interface VerifiedCfoDefaults {
  baselineCostPerOrderInr: number;
  rapidFlowCostPerOrderInr: number;
  baselineKmPerOrder: number;
  rapidFlowKmPerOrder: number;
  baselineSlaPct: number;
  rapidFlowSlaPct: number;
  baselineCancelRatePct: number;
  rapidFlowCancelRatePct: number;
  sourceLabel: string;
}

export interface VerifiedScenarioComparison {
  scenarioId: ScenarioId;
  seed: number;
  seeds?: number[];
  nSeeds?: number;
  stdKind?: "sample_ddof1";
  routingMode?: string;
  enableRepositioningDefault?: boolean;
  totalOrders: number;
  totalOrdersStd?: number;
  fillRatePct?: number;
  baselineFillRatePct?: number;
  riderUtilizationPct?: number;
  baselineRiderUtilizationPct?: number;
  safetyPassedCount?: number;
  safetyTotalSeeds?: number;
  title: string;
  dataSourceLabel: string;
  manifestPath: string;
  safetyPassed: boolean;
  safetyNote: string;
  slaFairness: VerifiedSlaFairnessBreakdown;
  cfoDefaults: VerifiedCfoDefaults;
  metrics: Array<{
    id: string;
    label: string;
    baseline: string;
    pulse: string;
    delta: string;
    pulsePct: number;
    baselinePct: number;
  }>;
}

export interface VerifiedAblationArm {
  arm: string;
  label: string;
  description: string;
  nSeeds?: number;
  routingMode?: string;
  completedOrders: number;
  cancelledOrders: number;
  fillRatePct?: number;
  substitutedCount: number;
  failoverCount: number;
  flexNudgedCount: number;
  flexUptakePct: number;
  flexNudgeCostInr?: number;
  flexAvgCreditInr?: number;
  avgDeliveryMin: number;
  avgDeliveryStd?: number;
  p90DeliveryMin: number;
  p90DeliveryStd?: number;
  strict10MinPct: number;
  strict10MinStd?: number;
  rain14MinPct: number;
  rain14MinStd?: number;
  withinSlaPct: number;
  costPerOrderInr: number;
  costPerOrderStd?: number;
  kmPerOrder: number;
  avgBatchSize: number;
  riderUtilizationPct?: number;
  etaMaeMin: number;
  etaMaeStd?: number;
  giniFairness: number;
  p99DispatchLatencyMs: number;
  safetyPassedCount?: number;
  safetyTotalSeeds?: number;
}

const BENCHMARK_SEEDS = [2026, 2027, 2028, 2029, 2030];

/**
 * Verified 5-seed Python benchmark datasets (seeds 2026..2030, mean +/- sample std ddof=1)
 * from results/scorecard.csv, results/scorecard.json, and results/parquet/sc-0{1,2,3}/*\/manifest.json.
 * Routing mode: haversine_1.32x (reproducible zero-setup benchmark mode; never spoofed as OSRM).
 * H3 demand repositioning: defaulted OFF (enable_repositioning=False) based on 5-seed ablation.
 * Every headline SLA is audited under identical clocks (strict <= 10.0 min all orders,
 * <= 14.0 min rain orders), with flex-extended promised SLA and actual billed credits separate.
 */
export const VERIFIED_BENCHMARK_RESULTS: Record<
  ScenarioId,
  VerifiedScenarioComparison
> = {
  "SC-01": {
    scenarioId: "SC-01",
    seed: 2026,
    seeds: BENCHMARK_SEEDS,
    nSeeds: 5,
    stdKind: "sample_ddof1",
    routingMode: "haversine_1.32x",
    enableRepositioningDefault: false,
    totalOrders: 3596,
    totalOrdersStd: 52.08,
    fillRatePct: 100.0,
    baselineFillRatePct: 97.73,
    riderUtilizationPct: 37.87,
    baselineRiderUtilizationPct: 47.75,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
    title: "Evening Surge + Monsoon Rain + DS-1 Stock-Out",
    dataSourceLabel:
      "Python 5-seed · SC-01 (2026–2030 · 3,596±52 orders · haversine_1.32x)",
    manifestPath: "results/parquet/sc-01/lockstep-sc-01-1c7a95d6/manifest.json",
    safetyPassed: true,
    safetyNote:
      "Safety 5/5 PASS (max consec mean 107.85m <= 120m, P99 263.61ms, ETA MAE 1.713±0.082m < 2.0m, haversine_1.32x, H3 repo OFF)",
    slaFairness: {
      baselineStrict10MinPct: 46.61,
      pulseStrict10MinPct: 63.52,
      baselineStrict10MinStd: 0.84,
      pulseStrict10MinStd: 1.18,
      baselineRain14MinPct: 5.34,
      pulseRain14MinPct: 37.48,
      baselineRainOrders: 645.8,
      pulseRainOrders: 727.2,
      baselinePromisedSlaPct: 47.45,
      pulsePromisedSlaPct: 74.27,
      flexNudgedCount: 281.6,
      flexUptakePct: 7.83,
      flexNudgeCostInr: 5377.2,
      flexAvgCreditInr: 19.1,
    },
    cfoDefaults: {
      baselineCostPerOrderInr: 52.73,
      rapidFlowCostPerOrderInr: 50.2,
      baselineKmPerOrder: 2.463,
      rapidFlowKmPerOrder: 1.758,
      baselineSlaPct: 46.61,
      rapidFlowSlaPct: 63.52,
      baselineCancelRatePct: 2.26,
      rapidFlowCancelRatePct: 0.0,
      sourceLabel:
        "Verified 5-seed SC-01 (2026–2030 · strict <=10m SLA · haversine_1.32x)",
    },
    metrics: [
      {
        id: "avg-deliv",
        label: "Average delivery time (5-seed)",
        baseline: "24.28 ± 0.99 min",
        pulse: "10.10 ± 0.20 min",
        delta: "-58.4%",
        pulsePct: 42,
        baselinePct: 100,
      },
      {
        id: "p90-deliv",
        label: "P90 tail delivery time (5-seed)",
        baseline: "60.26 ± 3.74 min",
        pulse: "15.70 ± 0.78 min",
        delta: "-74.0%",
        pulsePct: 26,
        baselinePct: 100,
      },
      {
        id: "strict-sla",
        label: "Strict ≤ 10.0m SLA (both arms)",
        baseline: "46.61 ± 0.84%",
        pulse: "63.52 ± 1.18%",
        delta: "+16.9 pp",
        pulsePct: 64,
        baselinePct: 47,
      },
      {
        id: "rain-14",
        label: "Rain ≤ 14.0m SLA (both arms)",
        baseline: "5.34 ± 1.42% (n=645.8)",
        pulse: "37.48 ± 5.99% (n=727.2)",
        delta: "+32.1 pp",
        pulsePct: 37,
        baselinePct: 5,
      },
      {
        id: "fill-rate",
        label: "Fill rate / stock-out cancels",
        baseline: "97.73% (81.4 canc)",
        pulse: "100.00% (0.0 canc)",
        delta: "0 cancels",
        pulsePct: 100,
        baselinePct: 98,
      },
      {
        id: "cost",
        label: "Cost/order (incl. actual flex)",
        baseline: "₹52.73 ± 0.41",
        pulse: "₹50.20 ± 0.39",
        delta: "-4.8% (5/5 win)",
        pulsePct: 95,
        baselinePct: 100,
      },
      {
        id: "flex-credits",
        label: "Actual flex nudge spend",
        baseline: "₹0.00 (0 nudges)",
        pulse: "₹5,377.20 (avg ₹19.10)",
        delta: "281.6 nudges",
        pulsePct: 8,
        baselinePct: 0,
      },
      {
        id: "mae",
        label: "Checkout ETA error (MAE)",
        baseline: "19.00 ± 1.01 min",
        pulse: "1.71 ± 0.08 min",
        delta: "-91.0% (5/5 PASS)",
        pulsePct: 9,
        baselinePct: 100,
      },
    ],
  },
  "SC-02": {
    scenarioId: "SC-02",
    seed: 2026,
    seeds: BENCHMARK_SEEDS,
    nSeeds: 5,
    stdKind: "sample_ddof1",
    routingMode: "haversine_1.32x",
    enableRepositioningDefault: false,
    totalOrders: 3455.8,
    totalOrdersStd: 87.33,
    fillRatePct: 100.0,
    baselineFillRatePct: 98.43,
    riderUtilizationPct: 35.53,
    baselineRiderUtilizationPct: 38.3,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
    title: "Dry Peak + DS-1 Koramangala Stock-Out",
    dataSourceLabel:
      "Python 5-seed · SC-02 (2026–2030 · 3,456±87 orders · haversine_1.32x)",
    manifestPath: "results/parquet/sc-02/lockstep-sc-02-149fb274/manifest.json",
    safetyPassed: true,
    safetyNote:
      "Safety 5/5 PASS (max consec mean 99.85m <= 120m, P99 55.65ms, ETA MAE 1.227±0.034m < 2.0m, haversine_1.32x, H3 repo OFF)",
    slaFairness: {
      baselineStrict10MinPct: 69.56,
      pulseStrict10MinPct: 75.24,
      baselineStrict10MinStd: 1.25,
      pulseStrict10MinStd: 1.36,
      baselineRain14MinPct: null,
      pulseRain14MinPct: null,
      baselineRainOrders: 0,
      pulseRainOrders: 0,
      baselinePromisedSlaPct: 69.56,
      pulsePromisedSlaPct: 75.85,
      flexNudgedCount: 35.8,
      flexUptakePct: 1.03,
      flexNudgeCostInr: 397.6,
      flexAvgCreditInr: 11.11,
    },
    cfoDefaults: {
      baselineCostPerOrderInr: 50.15,
      rapidFlowCostPerOrderInr: 49.53,
      baselineKmPerOrder: 1.925,
      rapidFlowKmPerOrder: 1.798,
      baselineSlaPct: 69.56,
      rapidFlowSlaPct: 75.24,
      baselineCancelRatePct: 1.57,
      rapidFlowCancelRatePct: 0.0,
      sourceLabel:
        "Verified 5-seed SC-02 (2026–2030 · dry peak · strict <=10m SLA · haversine_1.32x)",
    },
    metrics: [
      {
        id: "avg-deliv",
        label: "Average delivery time (5-seed)",
        baseline: "9.12 ± 0.10 min",
        pulse: "8.62 ± 0.09 min",
        delta: "-5.5%",
        pulsePct: 95,
        baselinePct: 100,
      },
      {
        id: "p90-deliv",
        label: "P90 tail delivery time (5-seed)",
        baseline: "11.65 ± 0.20 min",
        pulse: "11.34 ± 0.10 min",
        delta: "-2.7%",
        pulsePct: 97,
        baselinePct: 100,
      },
      {
        id: "strict-sla",
        label: "Strict ≤ 10.0m SLA (both arms)",
        baseline: "69.56 ± 1.25%",
        pulse: "75.24 ± 1.36%",
        delta: "+5.7 pp",
        pulsePct: 75,
        baselinePct: 70,
      },
      {
        id: "fill-rate",
        label: "Fill rate / stock-out cancels",
        baseline: "98.43% (54.4 canc)",
        pulse: "100.00% (0.0 canc)",
        delta: "0 cancels",
        pulsePct: 100,
        baselinePct: 98,
      },
      {
        id: "cost",
        label: "Cost/order (incl. actual flex)",
        baseline: "₹50.15 ± 0.73",
        pulse: "₹49.53 ± 0.69",
        delta: "-1.25% (5/5 win)",
        pulsePct: 99,
        baselinePct: 100,
      },
      {
        id: "flex-credits",
        label: "Actual flex nudge spend",
        baseline: "₹0.00 (0 nudges)",
        pulse: "₹397.60 (avg ₹11.11)",
        delta: "35.8 nudges (1.03%)",
        pulsePct: 1,
        baselinePct: 0,
      },
      {
        id: "mae",
        label: "Checkout ETA error (MAE)",
        baseline: "3.84 ± 0.10 min",
        pulse: "1.23 ± 0.03 min",
        delta: "-68.1% (5/5 PASS)",
        pulsePct: 32,
        baselinePct: 100,
      },
    ],
  },
  "SC-03": {
    scenarioId: "SC-03",
    seed: 2026,
    seeds: BENCHMARK_SEEDS,
    nSeeds: 5,
    stdKind: "sample_ddof1",
    routingMode: "haversine_1.32x",
    enableRepositioningDefault: false,
    totalOrders: 4024.8,
    totalOrdersStd: 100.0,
    fillRatePct: 100.0,
    baselineFillRatePct: 97.12,
    riderUtilizationPct: 41.52,
    baselineRiderUtilizationPct: 49.44,
    safetyPassedCount: 0,
    safetyTotalSeeds: 5,
    title: "Extreme Surge + 110m Rain + 70m Stock-Out",
    dataSourceLabel:
      "Python 5-seed · SC-03 (2026–2030 · 4,025±100 orders · haversine_1.32x)",
    manifestPath: "results/parquet/sc-03/lockstep-sc-03-857025c1/manifest.json",
    safetyPassed: false,
    safetyNote:
      "Speed/work/batch/latency PASS (max consec 109.65m <= 120m, P99 280.52ms uncontended); ETA audit 0/5 FAIL vs 2.0m target (2.720±0.121m vs 2.283m oracle floor; zero target leakage)",
    slaFairness: {
      baselineStrict10MinPct: 48.47,
      pulseStrict10MinPct: 57.06,
      baselineStrict10MinStd: 1.42,
      pulseStrict10MinStd: 0.81,
      baselineRain14MinPct: 2.65,
      pulseRain14MinPct: 14.96,
      baselineRainOrders: 900.0,
      pulseRainOrders: 1015.8,
      baselinePromisedSlaPct: 49.02,
      pulsePromisedSlaPct: 65.21,
      flexNudgedCount: 410.0,
      flexUptakePct: 10.19,
      flexNudgeCostInr: 7993.2,
      flexAvgCreditInr: 19.5,
    },
    cfoDefaults: {
      baselineCostPerOrderInr: 51.94,
      rapidFlowCostPerOrderInr: 47.98,
      baselineKmPerOrder: 2.437,
      rapidFlowKmPerOrder: 1.7,
      baselineSlaPct: 48.47,
      rapidFlowSlaPct: 57.06,
      baselineCancelRatePct: 2.88,
      rapidFlowCancelRatePct: 0.0,
      sourceLabel:
        "Verified 5-seed SC-03 (2026–2030 · extreme storm · strict <=10m SLA · haversine_1.32x)",
    },
    metrics: [
      {
        id: "avg-deliv",
        label: "Average delivery time (5-seed)",
        baseline: "32.10 ± 0.48 min",
        pulse: "12.51 ± 0.29 min",
        delta: "-61.0%",
        pulsePct: 39,
        baselinePct: 100,
      },
      {
        id: "p90-deliv",
        label: "P90 tail delivery time (5-seed)",
        baseline: "92.31 ± 2.05 min",
        pulse: "25.17 ± 1.53 min",
        delta: "-72.7%",
        pulsePct: 27,
        baselinePct: 100,
      },
      {
        id: "strict-sla",
        label: "Strict ≤ 10.0m SLA (both arms)",
        baseline: "48.47 ± 1.42%",
        pulse: "57.06 ± 0.81%",
        delta: "+8.6 pp",
        pulsePct: 57,
        baselinePct: 48,
      },
      {
        id: "rain-14",
        label: "Rain ≤ 14.0m SLA (both arms)",
        baseline: "2.65 ± 0.98% (n=900.0)",
        pulse: "14.96 ± 1.65% (n=1,015.8)",
        delta: "+12.3 pp",
        pulsePct: 15,
        baselinePct: 3,
      },
      {
        id: "fill-rate",
        label: "Fill rate / stock-out cancels",
        baseline: "97.12% (115.8 canc)",
        pulse: "100.00% (0.0 canc)",
        delta: "0 cancels",
        pulsePct: 100,
        baselinePct: 97,
      },
      {
        id: "cost",
        label: "Cost/order (incl. actual flex)",
        baseline: "₹51.94 ± 0.50",
        pulse: "₹47.98 ± 0.67",
        delta: "-7.6% (5/5 win)",
        pulsePct: 92,
        baselinePct: 100,
      },
      {
        id: "flex-credits",
        label: "Actual flex nudge spend",
        baseline: "₹0.00 (0 nudges)",
        pulse: "₹7,993.20 (avg ₹19.50)",
        delta: "410.0 nudges",
        pulsePct: 10,
        baselinePct: 0,
      },
      {
        id: "mae",
        label: "Checkout ETA error (MAE)",
        baseline: "26.83 ± 0.47 min",
        pulse: "2.72 ± 0.12 min",
        delta: "-89.9% (floor 2.28m)",
        pulsePct: 10,
        baselinePct: 100,
      },
    ],
  },
};

/**
 * Verified 5-seed 6-arm SC-01 Python ablation means (seeds 2026..2030, ddof=1)
 * from results/ablation.json, including baseline_with_swaps.
 * H3 honesty gate: full_pulse vs no_rebalance yielded 0.000 delta on SC-01
 * and <0.15 sigma mixed noise on SC-03 (rain14 -0.22pp, MAE +0.016m, Gini +0.0012),
 * so H3 repositioning defaults OFF (enable_repositioning=False).
 */
export const VERIFIED_SC01_ABLATION: VerifiedAblationArm[] = [
  {
    arm: "full_pulse",
    label: "Full Rapid Flow",
    description:
      "Routing + JIT pick-dispatch + micro-batching (H3 repo defaulted OFF after 5-seed gate)",
    nSeeds: 5,
    routingMode: "haversine_1.32x",
    completedOrders: 3596.0,
    cancelledOrders: 0.0,
    fillRatePct: 100.0,
    substitutedCount: 54.8,
    failoverCount: 26.6,
    flexNudgedCount: 281.6,
    flexUptakePct: 7.83,
    flexNudgeCostInr: 5377.2,
    flexAvgCreditInr: 19.1,
    avgDeliveryMin: 10.096,
    avgDeliveryStd: 0.203,
    p90DeliveryMin: 15.696,
    p90DeliveryStd: 0.779,
    strict10MinPct: 63.52,
    strict10MinStd: 1.18,
    rain14MinPct: 37.48,
    rain14MinStd: 5.99,
    withinSlaPct: 74.27,
    costPerOrderInr: 50.2,
    costPerOrderStd: 0.39,
    kmPerOrder: 1.758,
    avgBatchSize: 1.162,
    riderUtilizationPct: 37.87,
    etaMaeMin: 1.713,
    etaMaeStd: 0.082,
    giniFairness: 0.1286,
    p99DispatchLatencyMs: 163.362,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
  },
  {
    arm: "no_batching",
    label: "No batching",
    description: "Disable micro-batching (max_batch_override=1)",
    nSeeds: 5,
    routingMode: "haversine_1.32x",
    completedOrders: 3596.0,
    cancelledOrders: 0.0,
    fillRatePct: 100.0,
    substitutedCount: 54.8,
    failoverCount: 26.6,
    flexNudgedCount: 342.8,
    flexUptakePct: 9.53,
    flexNudgeCostInr: 6744.8,
    flexAvgCreditInr: 19.68,
    avgDeliveryMin: 12.618,
    avgDeliveryStd: 0.473,
    p90DeliveryMin: 27.966,
    p90DeliveryStd: 2.148,
    strict10MinPct: 60.31,
    strict10MinStd: 1.03,
    rain14MinPct: 22.54,
    rain14MinStd: 4.76,
    withinSlaPct: 67.66,
    costPerOrderInr: 49.69,
    costPerOrderStd: 0.42,
    kmPerOrder: 1.944,
    avgBatchSize: 1.0,
    riderUtilizationPct: 41.32,
    etaMaeMin: 2.195,
    etaMaeStd: 0.124,
    giniFairness: 0.1116,
    p99DispatchLatencyMs: 207.532,
    safetyPassedCount: 0,
    safetyTotalSeeds: 5,
  },
  {
    arm: "no_jit_lookahead",
    label: "No JIT lookahead",
    description: "Disable JIT pick-dispatch sync & pre-packed lookahead",
    nSeeds: 5,
    routingMode: "haversine_1.32x",
    completedOrders: 3595.0,
    cancelledOrders: 0.0,
    fillRatePct: 100.0,
    substitutedCount: 54.8,
    failoverCount: 26.6,
    flexNudgedCount: 294.8,
    flexUptakePct: 8.2,
    flexNudgeCostInr: 5660.4,
    flexAvgCreditInr: 19.2,
    avgDeliveryMin: 11.342,
    avgDeliveryStd: 0.166,
    p90DeliveryMin: 17.68,
    p90DeliveryStd: 0.6,
    strict10MinPct: 51.23,
    strict10MinStd: 1.09,
    rain14MinPct: 24.49,
    rain14MinStd: 2.78,
    withinSlaPct: 60.95,
    costPerOrderInr: 50.04,
    costPerOrderStd: 0.35,
    kmPerOrder: 1.805,
    avgBatchSize: 1.112,
    riderUtilizationPct: 38.64,
    etaMaeMin: 1.847,
    etaMaeStd: 0.071,
    giniFairness: 0.1302,
    p99DispatchLatencyMs: 378.772,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
  },
  {
    arm: "no_rebalance",
    label: "No H3 rebalance",
    description: "Disable proactive H3 rider rebalancing (identical to SC-01 full_pulse)",
    nSeeds: 5,
    routingMode: "haversine_1.32x",
    completedOrders: 3596.0,
    cancelledOrders: 0.0,
    fillRatePct: 100.0,
    substitutedCount: 54.8,
    failoverCount: 26.6,
    flexNudgedCount: 281.6,
    flexUptakePct: 7.83,
    flexNudgeCostInr: 5377.2,
    flexAvgCreditInr: 19.1,
    avgDeliveryMin: 10.096,
    avgDeliveryStd: 0.203,
    p90DeliveryMin: 15.696,
    p90DeliveryStd: 0.779,
    strict10MinPct: 63.52,
    strict10MinStd: 1.18,
    rain14MinPct: 37.48,
    rain14MinStd: 5.99,
    withinSlaPct: 74.27,
    costPerOrderInr: 50.2,
    costPerOrderStd: 0.39,
    kmPerOrder: 1.758,
    avgBatchSize: 1.162,
    riderUtilizationPct: 37.87,
    etaMaeMin: 1.713,
    etaMaeStd: 0.082,
    giniFairness: 0.1286,
    p99DispatchLatencyMs: 163.779,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
  },
  {
    arm: "baseline_with_swaps",
    label: "Baseline + swaps",
    description: "1:1 FIFO nearest-rider baseline + same-store SKU swaps only",
    nSeeds: 5,
    routingMode: "haversine_1.32x",
    completedOrders: 3428.4,
    cancelledOrders: 26.6,
    fillRatePct: 99.26,
    substitutedCount: 54.8,
    failoverCount: 0.0,
    flexNudgedCount: 0.0,
    flexUptakePct: 0.0,
    flexNudgeCostInr: 0.0,
    flexAvgCreditInr: 0.0,
    avgDeliveryMin: 26.644,
    avgDeliveryStd: 1.071,
    p90DeliveryMin: 69.298,
    p90DeliveryStd: 4.275,
    strict10MinPct: 46.51,
    strict10MinStd: 0.84,
    rain14MinPct: 4.92,
    rain14MinStd: 1.23,
    withinSlaPct: 47.35,
    costPerOrderInr: 51.9,
    costPerOrderStd: 0.39,
    kmPerOrder: 2.452,
    avgBatchSize: 1.0,
    riderUtilizationPct: 47.75,
    etaMaeMin: 21.36,
    etaMaeStd: 1.094,
    giniFairness: 0.1592,
    p99DispatchLatencyMs: 1.74,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
  },
  {
    arm: "baseline",
    label: "Pure baseline",
    description: "1:1 FIFO nearest-rider (no swaps, no failover, no batching)",
    nSeeds: 5,
    routingMode: "haversine_1.32x",
    completedOrders: 3421.4,
    cancelledOrders: 81.4,
    fillRatePct: 97.73,
    substitutedCount: 0.0,
    failoverCount: 0.0,
    flexNudgedCount: 0.0,
    flexUptakePct: 0.0,
    flexNudgeCostInr: 0.0,
    flexAvgCreditInr: 0.0,
    avgDeliveryMin: 24.284,
    avgDeliveryStd: 0.986,
    p90DeliveryMin: 60.26,
    p90DeliveryStd: 3.74,
    strict10MinPct: 46.61,
    strict10MinStd: 0.84,
    rain14MinPct: 5.34,
    rain14MinStd: 1.42,
    withinSlaPct: 47.45,
    costPerOrderInr: 52.73,
    costPerOrderStd: 0.41,
    kmPerOrder: 2.463,
    avgBatchSize: 1.0,
    riderUtilizationPct: 47.75,
    etaMaeMin: 18.995,
    etaMaeStd: 1.006,
    giniFairness: 0.1582,
    p99DispatchLatencyMs: 1.711,
    safetyPassedCount: 5,
    safetyTotalSeeds: 5,
  },
];
