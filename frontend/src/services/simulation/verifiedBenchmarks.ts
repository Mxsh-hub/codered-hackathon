import type { ScenarioId } from "./types";

export interface VerifiedScenarioComparison {
  scenarioId: ScenarioId;
  seed: number;
  totalOrders: number;
  title: string;
  dataSourceLabel: string;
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

/**
 * Verified benchmark datasets preserved verbatim from codered_context.md.
 * Displayed exclusively inside Simulation Lab -> Benchmark Results.
 */
export const VERIFIED_BENCHMARK_RESULTS: Record<
  ScenarioId,
  VerifiedScenarioComparison
> = {
  "SC-01": {
    scenarioId: "SC-01",
    seed: 2026,
    totalOrders: 3229,
    title: "Evening Surge + Monsoon Rain + DS-1 Stock-Out",
    dataSourceLabel: "Verified benchmark (SC-01 · Seed 2026 · 3,229 orders)",
    metrics: [
      {
        id: "avg-deliv",
        label: "Average delivery time",
        baseline: "20.00 min",
        pulse: "9.57 min",
        delta: "-52.2%",
        pulsePct: 48,
        baselinePct: 100,
      },
      {
        id: "p90-deliv",
        label: "P90 tail delivery time",
        baseline: "53.04 min",
        pulse: "15.59 min",
        delta: "-70.6%",
        pulsePct: 29,
        baselinePct: 100,
      },
      {
        id: "sla",
        label: "On-time within-SLA rate",
        baseline: "54.56%",
        pulse: "78.48%",
        delta: "+43.8% rel",
        pulsePct: 78,
        baselinePct: 55,
      },
      {
        id: "rain",
        label: "Monsoon rain avg / SLA",
        baseline: "39.06m / 2.44%",
        pulse: "16.59m / 46.42%",
        delta: "-57.5% time",
        pulsePct: 42,
        baselinePct: 100,
      },
      {
        id: "cancels",
        label: "Stock-out cancellations",
        baseline: "41 cancels (3,182 done)",
        pulse: "0 cancels (3,229 done)",
        delta: "0 loss",
        pulsePct: 100,
        baselinePct: 98,
      },
      {
        id: "cost",
        label: "Cost per completed order",
        baseline: "₹54.94",
        pulse: "₹53.39",
        delta: "-2.8%",
        pulsePct: 97,
        baselinePct: 100,
      },
      {
        id: "mae",
        label: "Checkout ETA error (MAE)",
        baseline: "14.37 min",
        pulse: "1.88 min",
        delta: "-86.9%",
        pulsePct: 13,
        baselinePct: 100,
      },
      {
        id: "safety",
        label: "Max continuous rider work",
        baseline: "117.62 min",
        pulse: "107.14 min (75 breaks)",
        delta: "100% <= 120m",
        pulsePct: 89,
        baselinePct: 98,
      },
    ],
  },
  "SC-02": {
    scenarioId: "SC-02",
    seed: 2027,
    totalOrders: 3260,
    title: "Dry Peak + DS-1 Koramangala Stock-Out",
    dataSourceLabel: "Verified benchmark (SC-02 · Seed 2027 · 3,260 orders)",
    metrics: [
      {
        id: "avg-deliv",
        label: "Average delivery time",
        baseline: "8.60 min",
        pulse: "7.78 min",
        delta: "-9.5%",
        pulsePct: 90,
        baselinePct: 100,
      },
      {
        id: "sla",
        label: "On-time within-SLA rate",
        baseline: "74.7%",
        pulse: "86.2%",
        delta: "+11.5 pp",
        pulsePct: 86,
        baselinePct: 75,
      },
      {
        id: "cancels",
        label: "Stock-out cancellations",
        baseline: "26 cancels",
        pulse: "0 cancels",
        delta: "0 loss",
        pulsePct: 100,
        baselinePct: 99,
      },
      {
        id: "cost",
        label: "Cost per completed order",
        baseline: "₹52.86",
        pulse: "₹52.15",
        delta: "-1.3%",
        pulsePct: 99,
        baselinePct: 100,
      },
      {
        id: "mae",
        label: "Checkout ETA error (MAE)",
        baseline: "2.98 min",
        pulse: "1.02 min",
        delta: "-65.8%",
        pulsePct: 34,
        baselinePct: 100,
      },
    ],
  },
  "SC-03": {
    scenarioId: "SC-03",
    seed: 2028,
    totalOrders: 3508,
    title: "Extreme Surge + 110m Rain + 70m Stock-Out",
    dataSourceLabel: "Verified benchmark (SC-03 · Seed 2028 · 3,508 orders)",
    metrics: [
      {
        id: "avg-deliv",
        label: "Average delivery time",
        baseline: "30.79 min",
        pulse: "11.11 min",
        delta: "-63.9%",
        pulsePct: 36,
        baselinePct: 100,
      },
      {
        id: "sla",
        label: "On-time within-SLA rate",
        baseline: "46.9%",
        pulse: "73.2%",
        delta: "+26.3 pp",
        pulsePct: 73,
        baselinePct: 47,
      },
      {
        id: "rain",
        label: "Monsoon rain SLA rate",
        baseline: "1.27%",
        pulse: "39.36%",
        delta: "+38.1 pp",
        pulsePct: 39,
        baselinePct: 2,
      },
      {
        id: "cancels",
        label: "Stock-out cancellations",
        baseline: "33 cancels",
        pulse: "0 cancels",
        delta: "0 loss",
        pulsePct: 100,
        baselinePct: 99,
      },
      {
        id: "cost",
        label: "Cost per completed order",
        baseline: "₹53.92",
        pulse: "₹51.23",
        delta: "-5.0%",
        pulsePct: 95,
        baselinePct: 100,
      },
      {
        id: "mae",
        label: "Checkout ETA error (MAE)",
        baseline: "25.12 min",
        pulse: "3.22 min",
        delta: "-87.2%",
        pulsePct: 13,
        baselinePct: 100,
      },
    ],
  },
};
