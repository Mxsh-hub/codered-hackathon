import { VERIFIED_BENCHMARK_RESULTS } from "@/services/simulation/verifiedBenchmarks";
import type {
  CustomerOrderNode,
  DarkStoreNode,
  DeliveryPerformanceBand,
  DeliveryRouteLine,
  KpiMetric,
  OperationalAlert,
  OrderSampleRecord,
  OrderStageSummary,
  RiderMapNode,
  RiderRecord,
  RiderUtilizationBand,
  TimeSeriesPoint,
  VerifiedBenchmarkMetric,
} from "@/types";

/**
 * Operations Control Tower data module.
 *
 * Data provenance:
 * 1. VERIFIED_SC01_BENCHMARKS: Derived directly from VERIFIED_BENCHMARK_RESULTS["SC-01"]
 *    (5-seed Python evaluation, seeds 2026–2030, mean ± sample std ddof=1, 3,596±52 orders,
 *    routing_mode="haversine_1.32x", H3 repositioning defaulted OFF) from results/scorecard.json.
 * 2. MOCK_* datasets: Illustrative mid-shift operational snapshot and relative
 *    schematic topology for UI layout and interaction testing — NOT live telemetry,
 *    actual GPS coordinates, or backend API responses.
 */

export const MOCK_KPI_METRICS: KpiMetric[] = [
  {
    id: "total-orders",
    label: "Total orders",
    value: "3,596",
    sublabel: "SC-01 daily order scale",
    deltaLabel: "Mock snapshot",
    tone: "healthy",
  },
  {
    id: "active-riders",
    label: "Active riders",
    value: "66",
    sublabel: "4 overlapping shifts",
    deltaLabel: "Simulated fleet",
    tone: "healthy",
  },
  {
    id: "completed-deliveries",
    label: "Completed deliveries",
    value: "2,840",
    sublabel: "Mid-shift delivered count",
    deltaLabel: "Illustrative",
    tone: "healthy",
  },
  {
    id: "pending-orders",
    label: "Pending orders",
    value: "120",
    sublabel: "New + picking + ready queue",
    deltaLabel: "42 / 48 / 30 split",
    tone: "warning",
  },
];

/**
 * Five South-East Bengaluru dark stores aligned with sc01_monsoon_stockout.yaml.
 * Schematic (x, y) percentages are projected from relative simulator km coordinates
 * (y inverted so North = smaller y%). Not actual GPS coordinates.
 */
export const MOCK_DARK_STORES: DarkStoreNode[] = [
  {
    id: "ds-1",
    code: "DS-1",
    name: "Koramangala",
    zone: "Central-West Cluster",
    x: 34,
    y: 53,
    status: "critical",
    statusLabel: "Stock-out watch",
    activeOrders: 38,
    capacityPercent: 91,
    stockHealthPercent: 65,
    dispatchersOnline: 8,
    simCoordsLabel: "Sim (2.2, 3.0) km",
  },
  {
    id: "ds-2",
    code: "DS-2",
    name: "HSR Layout",
    zone: "South-East Cluster",
    x: 60,
    y: 69,
    status: "healthy",
    statusLabel: "Nominal",
    activeOrders: 24,
    capacityPercent: 68,
    stockHealthPercent: 93,
    dispatchersOnline: 7,
    simCoordsLabel: "Sim (3.7, 2.1) km",
  },
  {
    id: "ds-3",
    code: "DS-3",
    name: "Indiranagar",
    zone: "North Cluster",
    x: 40,
    y: 23,
    status: "warning",
    statusLabel: "High volume",
    activeOrders: 27,
    capacityPercent: 82,
    stockHealthPercent: 90,
    dispatchersOnline: 7,
    simCoordsLabel: "Sim (2.5, 4.6) km",
  },
  {
    id: "ds-4",
    code: "DS-4",
    name: "BTM Layout",
    zone: "South-West Cluster",
    x: 20,
    y: 77,
    status: "healthy",
    statusLabel: "Nominal",
    activeOrders: 16,
    capacityPercent: 57,
    stockHealthPercent: 91,
    dispatchersOnline: 7,
    simCoordsLabel: "Sim (1.4, 1.7) km",
  },
  {
    id: "ds-5",
    code: "DS-5",
    name: "Bellandur",
    zone: "East ORR Cluster",
    x: 80,
    y: 44,
    status: "healthy",
    statusLabel: "Nominal",
    activeOrders: 15,
    capacityPercent: 54,
    stockHealthPercent: 95,
    dispatchersOnline: 7,
    simCoordsLabel: "Sim (4.8, 3.5) km",
  },
];

export const MOCK_MAP_RIDERS: RiderMapNode[] = [
  {
    id: "mr-1",
    riderId: "RDR-104",
    storeId: "ds-1",
    x: 43,
    y: 47,
    headingDeg: 45,
    status: "healthy",
    statusLabel: "Batched route",
    activeOrderId: "ORD-8841",
    isBatched: true,
  },
  {
    id: "mr-2",
    riderId: "RDR-118",
    storeId: "ds-1",
    x: 48,
    y: 35,
    headingDeg: 25,
    status: "critical",
    statusLabel: "Delayed",
    activeOrderId: "ORD-8829",
  },
  {
    id: "mr-3",
    riderId: "RDR-207",
    storeId: "ds-2",
    x: 68,
    y: 79,
    headingDeg: 135,
    status: "healthy",
    statusLabel: "En route",
    activeOrderId: "ORD-8846",
    isBatched: true,
  },
  {
    id: "mr-4",
    riderId: "RDR-312",
    storeId: "ds-3",
    x: 29,
    y: 17,
    headingDeg: 290,
    status: "healthy",
    statusLabel: "En route",
    activeOrderId: "ORD-8852",
  },
  {
    id: "mr-5",
    riderId: "RDR-405",
    storeId: "ds-4",
    x: 15,
    y: 66,
    headingDeg: 330,
    status: "warning",
    statusLabel: "Picking up",
    activeOrderId: "ORD-8859",
  },
  {
    id: "mr-6",
    riderId: "RDR-509",
    storeId: "ds-5",
    x: 86,
    y: 35,
    headingDeg: 45,
    status: "healthy",
    statusLabel: "En route",
    activeOrderId: "ORD-8863",
  },
];

export const MOCK_CUSTOMER_NODES: CustomerOrderNode[] = [
  {
    id: "cu-1",
    orderId: "ORD-8841",
    label: "Ejipura",
    x: 49,
    y: 43,
    status: "active",
  },
  {
    id: "cu-2",
    orderId: "ORD-8829",
    label: "Domlur",
    x: 54,
    y: 20,
    status: "delayed",
  },
  {
    id: "cu-3",
    orderId: "ORD-8846",
    label: "HSR Sec 2",
    x: 73,
    y: 86,
    status: "active",
  },
  {
    id: "cu-4",
    orderId: "ORD-8852",
    label: "100ft Rd",
    x: 24,
    y: 14,
    status: "active",
  },
  {
    id: "cu-5",
    orderId: "ORD-8859",
    label: "BTM 2nd Stg",
    x: 11,
    y: 59,
    status: "queued",
  },
  {
    id: "cu-6",
    orderId: "ORD-8863",
    label: "Ecospace ORR",
    x: 91,
    y: 30,
    status: "active",
  },
  {
    id: "cu-7",
    orderId: "ORD-8868",
    label: "Silk Board",
    x: 40,
    y: 83,
    status: "queued",
  },
];

export const MOCK_DELIVERY_ROUTES: DeliveryRouteLine[] = [
  {
    id: "rt-1",
    storeId: "ds-1",
    riderId: "mr-1",
    customerId: "cu-1",
    status: "batched",
    etaLabel: "4m",
  },
  {
    id: "rt-2",
    storeId: "ds-3",
    riderId: "mr-2",
    customerId: "cu-2",
    status: "delayed",
    etaLabel: "+6m",
  },
  {
    id: "rt-3",
    storeId: "ds-2",
    riderId: "mr-3",
    customerId: "cu-3",
    status: "batched",
    etaLabel: "6m",
  },
  {
    id: "rt-4",
    storeId: "ds-3",
    riderId: "mr-4",
    customerId: "cu-4",
    status: "active",
    etaLabel: "3m",
  },
  {
    id: "rt-5",
    storeId: "ds-4",
    riderId: "mr-5",
    customerId: "cu-5",
    status: "queued",
    etaLabel: "8m",
  },
  {
    id: "rt-6",
    storeId: "ds-5",
    riderId: "mr-6",
    customerId: "cu-6",
    status: "active",
    etaLabel: "5m",
  },
  {
    id: "rt-7",
    storeId: "ds-2",
    customerId: "cu-7",
    status: "queued",
    etaLabel: "Dispatching",
  },
];

export const MOCK_ORDER_STAGES: OrderStageSummary[] = [
  {
    stage: "new",
    label: "New Orders",
    count: 42,
    sharePercent: 11,
    avgTimeLabel: "0.8m",
    tone: "neutral",
  },
  {
    stage: "preparing",
    label: "Preparing",
    count: 48,
    sharePercent: 12,
    avgTimeLabel: "2.1m",
    tone: "warning",
  },
  {
    stage: "ready",
    label: "Ready for Dispatch",
    count: 30,
    sharePercent: 8,
    avgTimeLabel: "0.7m",
    tone: "healthy",
  },
  {
    stage: "out-for-delivery",
    label: "Out for Delivery",
    count: 269,
    sharePercent: 69,
    avgTimeLabel: "7.4m",
    tone: "healthy",
  },
  {
    stage: "delivered",
    label: "Delivered",
    count: 2840,
    sharePercent: 100,
    avgTimeLabel: "10.10m SC-01 avg",
    tone: "healthy",
  },
];

export const MOCK_SAMPLE_ORDERS: OrderSampleRecord[] = [
  {
    id: "ORD-8829",
    storeCode: "DS-3",
    stage: "out-for-delivery",
    stageLabel: "Out for Delivery",
    itemsCount: 7,
    riderId: "RDR-118",
    etaLabel: "Delayed +6m",
    zone: "Domlur",
    tone: "critical",
  },
  {
    id: "ORD-8841",
    storeCode: "DS-1",
    stage: "out-for-delivery",
    stageLabel: "Out for Delivery",
    itemsCount: 4,
    riderId: "RDR-104",
    etaLabel: "4 min",
    zone: "Ejipura",
    tone: "healthy",
  },
  {
    id: "ORD-8868",
    storeCode: "DS-2",
    stage: "ready",
    stageLabel: "Ready for Dispatch",
    itemsCount: 6,
    riderId: null,
    etaLabel: "Awaiting handoff",
    zone: "Silk Board",
    tone: "healthy",
  },
  {
    id: "ORD-8874",
    storeCode: "DS-1",
    stage: "preparing",
    stageLabel: "Preparing",
    itemsCount: 11,
    riderId: null,
    etaLabel: "Packing 65%",
    zone: "Koramangala 4th Blk",
    tone: "warning",
  },
  {
    id: "ORD-8881",
    storeCode: "DS-4",
    stage: "new",
    stageLabel: "New Orders",
    itemsCount: 3,
    riderId: null,
    etaLabel: "Queued",
    zone: "BTM 2nd Stage",
    tone: "neutral",
  },
  {
    id: "ORD-8802",
    storeCode: "DS-5",
    stage: "delivered",
    stageLabel: "Delivered",
    itemsCount: 5,
    riderId: "RDR-509",
    etaLabel: "8.8m total",
    zone: "Bellandur ORR",
    tone: "healthy",
  },
];

export const MOCK_RIDER_RECORDS: RiderRecord[] = [
  {
    riderId: "RDR-104",
    zone: "DS-1 · Koramangala",
    assignedOrders: ["ORD-8841", "ORD-8844"],
    status: "On Route",
    tone: "healthy",
    deliveryProgress: 78,
    etaLabel: "4m remaining",
    vehicleType: "EV Scooter",
    continuousWorkMin: 74,
  },
  {
    riderId: "RDR-118",
    zone: "DS-3 · Indiranagar",
    assignedOrders: ["ORD-8829"],
    status: "Delayed",
    tone: "critical",
    deliveryProgress: 44,
    etaLabel: "+6m behind SLA",
    vehicleType: "EV Scooter",
    continuousWorkMin: 88,
  },
  {
    riderId: "RDR-207",
    zone: "DS-2 · HSR Layout",
    assignedOrders: ["ORD-8846", "ORD-8849"],
    status: "On Route",
    tone: "healthy",
    deliveryProgress: 65,
    etaLabel: "6m remaining",
    vehicleType: "EV Scooter",
    continuousWorkMin: 61,
  },
  {
    riderId: "RDR-312",
    zone: "DS-3 · Indiranagar",
    assignedOrders: ["ORD-8852"],
    status: "On Route",
    tone: "healthy",
    deliveryProgress: 88,
    etaLabel: "2m remaining",
    vehicleType: "E-Cycle",
    continuousWorkMin: 52,
  },
  {
    riderId: "RDR-405",
    zone: "DS-4 · BTM Layout",
    assignedOrders: ["ORD-8859", "ORD-8860"],
    status: "Picking Up",
    tone: "warning",
    deliveryProgress: 22,
    etaLabel: "Loading bay",
    vehicleType: "EV Scooter",
    continuousWorkMin: 84,
  },
  {
    riderId: "RDR-509",
    zone: "DS-5 · Bellandur",
    assignedOrders: ["ORD-8863"],
    status: "On Route",
    tone: "healthy",
    deliveryProgress: 71,
    etaLabel: "5m remaining",
    vehicleType: "E-Cycle",
    continuousWorkMin: 47,
  },
  {
    riderId: "RDR-224",
    zone: "DS-2 · HSR Layout",
    assignedOrders: [],
    status: "Standby",
    tone: "neutral",
    deliveryProgress: 0,
    etaLabel: "Mandatory 15m rest complete",
    vehicleType: "EV Scooter",
    continuousWorkMin: 0,
  },
];

export const MOCK_OPERATIONAL_ALERTS: OperationalAlert[] = [
  {
    id: "alt-1",
    category: "delayed-delivery",
    severity: "critical",
    title: "Delayed delivery · ORD-8829 (+6m SLA)",
    description:
      "Rider RDR-118 slowed near Domlur junction; wet-road corridor variance flagged for route rebalance.",
    targetRef: "RDR-118 / DS-3 Indiranagar",
    timestampLabel: "Mock · 2m ago",
    actionLabel: "Rebalance route",
  },
  {
    id: "alt-2",
    category: "high-volume",
    severity: "warning",
    title: "High order volume · DS-3 Indiranagar",
    description:
      "Pack queue at 82% bay utilization (27 concurrent orders). Overflow routing active with DS-1 Koramangala.",
    targetRef: "DS-3 · North Cluster",
    timestampLabel: "Mock · 5m ago",
    actionLabel: "Inspect store load",
  },
  {
    id: "alt-3",
    category: "low-stock",
    severity: "warning",
    title: "Low-stock watch · DS-1 Koramangala",
    description:
      "High-velocity A-SKUs dropped to 65% stock buffer; instant checkout swap and DS-3 failover standby enabled.",
    targetRef: "DS-1 · A-SKU buffer",
    timestampLabel: "Mock · 11m ago",
    actionLabel: "Flag replenishment",
  },
];

export const MOCK_ORDERS_OVER_TIME: TimeSeriesPoint[] = [
  { timeLabel: "10:00", orders: 210, completed: 198 },
  { timeLabel: "11:00", orders: 295, completed: 274 },
  { timeLabel: "12:00", orders: 440, completed: 405 },
  { timeLabel: "13:00", orders: 490, completed: 448 },
  { timeLabel: "14:00", orders: 380, completed: 356 },
  { timeLabel: "15:00", orders: 465, completed: 422 },
  { timeLabel: "16:00", orders: 560, completed: 486 },
];

export const MOCK_DELIVERY_PERFORMANCE: DeliveryPerformanceBand[] = [
  {
    label: "Under 8 min (Optimal)",
    percentage: 64,
    countLabel: "1,818 orders",
    tone: "healthy",
  },
  {
    label: "8–10 min (Within SLA)",
    percentage: 28,
    countLabel: "795 orders",
    tone: "healthy",
  },
  {
    label: "10–13 min (Watch)",
    percentage: 6,
    countLabel: "170 orders",
    tone: "warning",
  },
  {
    label: "13+ min (Delayed)",
    percentage: 2,
    countLabel: "57 orders",
    tone: "critical",
  },
];

export const MOCK_RIDER_UTILIZATION: RiderUtilizationBand[] = [
  {
    segment: "DS-1 Koramangala (16 riders)",
    utilizationPercent: 91,
    ridersCount: 16,
    tone: "warning",
  },
  {
    segment: "DS-3 Indiranagar (14 riders)",
    utilizationPercent: 82,
    ridersCount: 14,
    tone: "healthy",
  },
  {
    segment: "DS-2 HSR Layout (14 riders)",
    utilizationPercent: 74,
    ridersCount: 14,
    tone: "healthy",
  },
  {
    segment: "DS-4 BTM Layout (11 riders)",
    utilizationPercent: 68,
    ridersCount: 11,
    tone: "healthy",
  },
  {
    segment: "DS-5 Bellandur (11 riders)",
    utilizationPercent: 63,
    ridersCount: 11,
    tone: "neutral",
  },
];

/**
 * Verified 5-seed Python SC-01 Benchmark Results (seeds 2026–2030, 3,596±52 orders, haversine_1.32x),
 * derived directly from VERIFIED_BENCHMARK_RESULTS["SC-01"] with zero duplicated literals.
 * Identical-clock SLAs (strict <= 10.0m, rain <= 14.0m) are reported for both arms.
 */
const SC01_METRIC_SPEC: Array<{ metricId: string; id: string; label: string }> = [
  { metricId: "avg-deliv", id: "sc01-avg", label: "Average delivery time (5-seed)" },
  { metricId: "strict-sla", id: "sc01-sla", label: "Strict ≤ 10.0m SLA (both)" },
  { metricId: "rain-14", id: "sc01-rain", label: "Rain ≤ 14.0m SLA (both)" },
  { metricId: "mae", id: "sc01-mae", label: "Checkout ETA MAE" },
];

export const VERIFIED_SC01_BENCHMARKS: VerifiedBenchmarkMetric[] = SC01_METRIC_SPEC.flatMap(
  ({ metricId, id, label }) => {
    const m = VERIFIED_BENCHMARK_RESULTS["SC-01"].metrics.find((item) => item.id === metricId);
    if (!m) return [];
    return [
      {
        id,
        label,
        baselineValue: m.baseline,
        pulseValue: m.pulse,
        deltaLabel: m.delta,
        baselineBarPercent: m.baselinePct,
        pulseBarPercent: m.pulsePct,
      },
    ];
  },
);
