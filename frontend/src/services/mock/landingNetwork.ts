import type { VerifiedBenchmarkMetric } from "@/types";

/**
 * South-East Bengaluru schematic topology, 3-stage narrative scenarios, and
 * verified SC-01 (Seed 2026, 3,596 orders) Python benchmark comparison data.
 *
 * Coordinate provenance:
 * - Store (x, y) positions are derived from relative simulation coordinates in
 *   data/scenarios/sc01_monsoon_stockout.yaml (DS-1..DS-5) projected onto a
 *   980x470 schematic canvas (y inverted so North = top). They are NOT GPS coordinates.
 * - Benchmark numbers under VERIFIED_SC01_BENCHMARKS trace strictly to SC-01 (Seed 2026).
 */

export type LandingScenarioId = "baseline" | "pulse" | "disruption";

export interface SimulatedDarkStore {
  id: string;
  code: string;
  label: string;
  simCoords: string;
  x: number;
  y: number;
  loadLabel: string;
  accent: "emerald" | "amber";
}

export interface SimulatedDestination {
  id: string;
  code: string;
  label: string;
  x: number;
  y: number;
}

export interface SimulatedRoute {
  id: string;
  storeId: string;
  destinationId: string;
  controlX: number;
  controlY: number;
  variant: "primary" | "express" | "secondary";
  riderCode: string;
  durationMs: number;
  initialPhase: number;
}

export interface ScenarioRouteOverride {
  routeId: string;
  active: boolean;
  storeId?: string;
  variant?: "primary" | "express" | "secondary";
  batched?: boolean;
  speedMultiplier?: number;
}

export interface LandingScenarioConfig {
  id: LandingScenarioId;
  stepNumber: string;
  tabLabel: string;
  title: string;
  summary: string;
  badgeText: string;
  avgDeliveryLabel: string;
  slaRateLabel: string;
  cancellationsLabel: string;
  rainMode: boolean;
  stockoutStoreId: string | null;
  routeOverrides: ScenarioRouteOverride[];
}

export interface DisruptionRecoveryNarrative {
  scenarioRef: string;
  problemTitle: string;
  problemDetail: string;
  affectedImpact: string;
  recoveryAction: string;
  verifiedBenefit: string;
}

export interface CapabilityItem {
  id:
    | "route-optimization"
    | "rider-allocation"
    | "store-sync"
    | "exception-recovery";
  title: string;
  description: string;
  statusTag: string;
}

export const SIMULATED_DARK_STORES: SimulatedDarkStore[] = [
  {
    id: "ds-1",
    code: "DS-1",
    label: "Koramangala",
    simCoords: "(2.2, 3.0) km",
    x: 335,
    y: 248,
    loadLabel: "8 pickers",
    accent: "amber",
  },
  {
    id: "ds-2",
    code: "DS-2",
    label: "HSR Layout",
    simCoords: "(3.7, 2.1) km",
    x: 590,
    y: 326,
    loadLabel: "7 pickers",
    accent: "emerald",
  },
  {
    id: "ds-3",
    code: "DS-3",
    label: "Indiranagar",
    simCoords: "(2.5, 4.6) km",
    x: 392,
    y: 108,
    loadLabel: "7 pickers",
    accent: "emerald",
  },
  {
    id: "ds-4",
    code: "DS-4",
    label: "BTM Layout",
    simCoords: "(1.4, 1.7) km",
    x: 200,
    y: 362,
    loadLabel: "7 pickers",
    accent: "emerald",
  },
  {
    id: "ds-5",
    code: "DS-5",
    label: "Bellandur",
    simCoords: "(4.8, 3.5) km",
    x: 780,
    y: 205,
    loadLabel: "7 pickers",
    accent: "emerald",
  },
];

export const SIMULATED_DESTINATIONS: SimulatedDestination[] = [
  { id: "dest-1", code: "Domlur", label: "Domlur", x: 525, y: 92 },
  { id: "dest-2", code: "100ft Rd", label: "Indiranagar 100ft Rd", x: 255, y: 78 },
  { id: "dest-3", code: "Ejipura", label: "Ejipura", x: 465, y: 208 },
  { id: "dest-4", code: "Ecospace", label: "Bellandur ORR", x: 875, y: 145 },
  { id: "dest-5", code: "Sarjapur Jn", label: "Sarjapur Rd", x: 790, y: 320 },
  { id: "dest-6", code: "HSR Sec 2", label: "HSR Sector 2", x: 675, y: 408 },
  { id: "dest-7", code: "Silk Board", label: "Silk Board Jn", x: 375, y: 395 },
  { id: "dest-8", code: "BTM 2nd Stg", label: "BTM 2nd Stage", x: 115, y: 285 },
];

export const SIMULATED_ROUTES: SimulatedRoute[] = [
  {
    id: "route-1",
    storeId: "ds-3",
    destinationId: "dest-1",
    controlX: 462,
    controlY: 74,
    variant: "primary",
    riderCode: "R-304",
    durationMs: 6600,
    initialPhase: 0.14,
  },
  {
    id: "route-2",
    storeId: "ds-3",
    destinationId: "dest-2",
    controlX: 320,
    controlY: 66,
    variant: "secondary",
    riderCode: "R-312",
    durationMs: 7200,
    initialPhase: 0.56,
  },
  {
    id: "route-3",
    storeId: "ds-1",
    destinationId: "dest-3",
    controlX: 405,
    controlY: 202,
    variant: "primary",
    riderCode: "R-104",
    durationMs: 6100,
    initialPhase: 0.25,
  },
  {
    id: "route-4",
    storeId: "ds-5",
    destinationId: "dest-4",
    controlX: 838,
    controlY: 152,
    variant: "primary",
    riderCode: "R-509",
    durationMs: 6400,
    initialPhase: 0.7,
  },
  {
    id: "route-5",
    storeId: "ds-5",
    destinationId: "dest-5",
    controlX: 822,
    controlY: 266,
    variant: "express",
    riderCode: "R-518",
    durationMs: 7500,
    initialPhase: 0.42,
  },
  {
    id: "route-6",
    storeId: "ds-2",
    destinationId: "dest-6",
    controlX: 650,
    controlY: 365,
    variant: "primary",
    riderCode: "R-207",
    durationMs: 6800,
    initialPhase: 0.82,
  },
  {
    id: "route-7",
    storeId: "ds-2",
    destinationId: "dest-7",
    controlX: 482,
    controlY: 392,
    variant: "express",
    riderCode: "R-219",
    durationMs: 7300,
    initialPhase: 0.19,
  },
  {
    id: "route-8",
    storeId: "ds-4",
    destinationId: "dest-8",
    controlX: 138,
    controlY: 332,
    variant: "secondary",
    riderCode: "R-405",
    durationMs: 6900,
    initialPhase: 0.48,
  },
];

export const LANDING_SCENARIOS: LandingScenarioConfig[] = [
  {
    id: "baseline",
    stepNumber: "01",
    tabLabel: "Baseline dispatch",
    title: "Nearest store + 1:1 FIFO rider dispatch",
    summary:
      "Orders lock to the nearest dark store and wait for an idle rider in strict 1:1 trips. Under evening surges, queues back up at DS-1 Koramangala while nearby hubs sit underused.",
    badgeText: "SC-01 Baseline (Seed 2026)",
    avgDeliveryLabel: "23.54 min avg",
    slaRateLabel: "45.95% strict ≤10m SLA",
    cancellationsLabel: "69 stock-out cancels",
    rainMode: false,
    stockoutStoreId: null,
    routeOverrides: [
      { routeId: "route-1", active: true, variant: "secondary", speedMultiplier: 0.8 },
      { routeId: "route-2", active: false },
      { routeId: "route-3", active: true, variant: "secondary", speedMultiplier: 0.72 },
      { routeId: "route-4", active: true, variant: "secondary", speedMultiplier: 0.85 },
      { routeId: "route-5", active: false },
      { routeId: "route-6", active: true, variant: "secondary", speedMultiplier: 0.8 },
      { routeId: "route-7", active: false },
      { routeId: "route-8", active: true, variant: "secondary", speedMultiplier: 0.78 },
    ],
  },
  {
    id: "pulse",
    stepNumber: "02",
    tabLabel: "Rapid Flow optimization",
    title: "Synchronized picking, micro-batching & dynamic store routing",
    summary:
      "Every 15 seconds, Rapid Flow pairs congestion-aware store assignment with JIT pick priority and en-route rider lookahead, cutting SC-01 average delivery time from 23.54 min to 10.10 min.",
    badgeText: "SC-01 Rapid Flow (Seed 2026)",
    avgDeliveryLabel: "10.10 min avg (-57.1%)",
    slaRateLabel: "64.04% strict ≤10m SLA",
    cancellationsLabel: "0 cancellations",
    rainMode: false,
    stockoutStoreId: null,
    routeOverrides: [
      { routeId: "route-1", active: true, variant: "primary", batched: true, speedMultiplier: 1.05 },
      { routeId: "route-2", active: true, variant: "primary", speedMultiplier: 1.0 },
      { routeId: "route-3", active: true, variant: "primary", batched: true, speedMultiplier: 1.05 },
      { routeId: "route-4", active: true, variant: "primary", speedMultiplier: 1.0 },
      { routeId: "route-5", active: true, variant: "primary", batched: true, speedMultiplier: 1.0 },
      { routeId: "route-6", active: true, variant: "primary", speedMultiplier: 1.05 },
      { routeId: "route-7", active: true, variant: "primary", batched: true, speedMultiplier: 1.0 },
      { routeId: "route-8", active: true, variant: "primary", speedMultiplier: 1.0 },
    ],
  },
  {
    id: "disruption",
    stepNumber: "03",
    tabLabel: "Monsoon & stock-out recovery",
    title: "Rain speed cap + DS-1 stock-out failover without cancellations",
    summary:
      "During SC-01 monsoon rain (16.0 km/h cap, -14.3% fleet) and DS-1 Koramangala SKU stock-out (35% of store orders), Rapid Flow executes instant SKU swaps, fails over Ejipura orders to DS-3 Indiranagar, and caps rain batches at k <= 2.",
    badgeText: "SC-01 Disruption replay (Not live incident)",
    avgDeliveryLabel: "16.48 min rain avg (vs 41.30 min)",
    slaRateLabel: "39.15% rain ≤14m SLA (vs 6.45%)",
    cancellationsLabel: "0 cancels (49 swaps + 20 failovers)",
    rainMode: true,
    stockoutStoreId: "ds-1",
    routeOverrides: [
      { routeId: "route-1", active: true, variant: "express", batched: true, speedMultiplier: 0.72 },
      { routeId: "route-2", active: true, variant: "express", speedMultiplier: 0.72 },
      {
        routeId: "route-3",
        active: true,
        storeId: "ds-3", // Illustrative failover from stocked-out DS-1 Koramangala to DS-3 Indiranagar
        variant: "express",
        batched: true,
        speedMultiplier: 0.75,
      },
      { routeId: "route-4", active: true, variant: "express", speedMultiplier: 0.72 },
      { routeId: "route-5", active: true, variant: "express", batched: true, speedMultiplier: 0.72 },
      { routeId: "route-6", active: true, variant: "express", speedMultiplier: 0.72 },
      { routeId: "route-7", active: true, variant: "express", batched: true, speedMultiplier: 0.72 },
      { routeId: "route-8", active: true, variant: "express", speedMultiplier: 0.72 },
    ],
  },
];

export const VERIFIED_SC01_BENCHMARKS: VerifiedBenchmarkMetric[] = [
  {
    id: "avg-delivery",
    label: "Average delivery time",
    baselineValue: "23.54 min",
    pulseValue: "10.10 min",
    deltaLabel: "-57.1%",
    baselineBarPercent: 100,
    pulseBarPercent: 43,
  },
  {
    id: "p90-tail",
    label: "P90 tail delivery time",
    baselineValue: "57.44 min",
    pulseValue: "15.50 min",
    deltaLabel: "-73.0%",
    baselineBarPercent: 100,
    pulseBarPercent: 27,
  },
  {
    id: "sla-rate",
    label: "Strict ≤ 10.0m SLA (both)",
    baselineValue: "45.95%",
    pulseValue: "64.04%",
    deltaLabel: "+18.1 pp",
    baselineBarPercent: 46,
    pulseBarPercent: 64,
  },
  {
    id: "rain-avg",
    label: "Rain ≤ 14.0m SLA (both)",
    baselineValue: "41.30m (6.45%)",
    pulseValue: "16.48m (39.15%)",
    deltaLabel: "+32.7 pp",
    baselineBarPercent: 100,
    pulseBarPercent: 40,
  },
  {
    id: "eta-mae",
    label: "Checkout ETA error (MAE)",
    baselineValue: "18.21 min",
    pulseValue: "1.85 min",
    deltaLabel: "-89.9%",
    baselineBarPercent: 100,
    pulseBarPercent: 10,
  },
  {
    id: "unit-cost",
    label: "Cost per completed order",
    baselineValue: "₹52.41",
    pulseValue: "₹50.22",
    deltaLabel: "-4.2%",
    baselineBarPercent: 100,
    pulseBarPercent: 96,
  },
];

export const DISRUPTION_RECOVERY_NARRATIVE: DisruptionRecoveryNarrative = {
  scenarioRef: "Verified Python replay · SC-01 (Seed 2026, 3,596 orders)",
  problemTitle: "Monsoon storm + DS-1 Koramangala SKU stock-out",
  problemDetail:
    "Rain caps rider speeds at 16.0 km/h, lifts demand by +32%, drops 14.3% of active riders, and depletes 35% of DS-1 Koramangala orders.",
  affectedImpact:
    "Baseline suffers 69 stock-out cancellations, 82 unserved backlog orders, and 41.30 min rain deliveries (6.45% at ≤14.0m).",
  recoveryAction:
    "Rapid Flow applies instant SKU swaps (49), fails over boundary orders to DS-3 Indiranagar (20), caps rain batches at k <= 2, and reports 534 flex nudges (14.85%) separately.",
  verifiedBenefit:
    "3,596/3,596 orders completed (0 cancellations), 16.48 min rain average, and 39.15% rain ≤14.0m SLA (vs 6.45% Baseline) while enforcing <= 120 min rider work caps.",
};

export const PULSE_CAPABILITIES: CapabilityItem[] = [
  {
    id: "route-optimization",
    title: "Dynamic route optimization",
    description:
      "Couples store congestion, inventory health, and weather speed caps to route orders across the 5 South-East Bengaluru hubs.",
    statusTag: "15s rolling horizon",
  },
  {
    id: "rider-allocation",
    title: "Intelligent rider allocation",
    description:
      "Pairs idle and en-route riders with k <= 3 dry (k <= 2 rain) micro-batches while enforcing mandatory 15-minute rest breaks.",
    statusTag: "Fairness & safety guard",
  },
  {
    id: "store-sync",
    title: "Dark store synchronization",
    description:
      "Aligns dark-store picker queues with approaching riders so packed baskets leave the bay with minimal dwell time.",
    statusTag: "JIT pick dispatch",
  },
  {
    id: "exception-recovery",
    title: "Predictive exception recovery",
    description:
      "Detects SKU depletion and corridor slowdowns early, executing instant swaps and cross-store failovers with zero cancellations.",
    statusTag: "0 stock-out cancels",
  },
];
