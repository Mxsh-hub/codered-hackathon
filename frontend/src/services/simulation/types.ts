export type PolicyMode = "pulse" | "baseline";

export type ScenarioId = "SC-01" | "SC-02" | "SC-03";

export type OperationalRegime =
  | "NORMAL"
  | "PEAK_SURGE"
  | "RAIN_SURGE"
  | "STOCKOUT_ALERT"
  | "RAIN_AND_STOCKOUT";

export type RiderStatus =
  | "OFF_SHIFT"
  | "IDLE"
  | "APPROACHING_STORE"
  | "DELIVERING_SINGLE"
  | "DELIVERING_BATCH"
  | "REPOSITIONING"
  | "ON_BREAK";

export type OrderStatus =
  | "QUEUED_PICK"
  | "PICKING"
  | "PACKED_WAIT"
  | "ASSIGNED_JIT"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED_STOCKOUT";

export interface Vec2Km {
  x: number; // Relative km (-3.0 to +3.0 East-West)
  z: number; // Relative km (-3.0 to +3.0 North-South)
}

export interface DarkStoreConfig {
  id: number;
  code: string;
  name: string;
  zone: string;
  pos: Vec2Km;
  pickersNormal: number;
  pickersPeak: number;
  demandWeight: number;
  gatedSocietyShare: number;
}

export interface DarkStoreState {
  id: number;
  code: string;
  name: string;
  zone: string;
  pos: Vec2Km;
  activePickers: number;
  queueCount: number;
  pickingCount: number;
  packedWaitCount: number;
  pickerUtilization: number;
  stockoutActive: boolean;
  ordersServed: number;
  ordersDivertedOut: number;
  ordersSubstituted: number;
  ordersCancelled: number;
  ewmaResidualMin: number;
}

export interface RiderState {
  leg?: {
    origin: Vec2Km;
    destination: Vec2Km;
    progress: number;
    remainingDropIds: number[];
  };
  id: number;
  name: string;
  homeStoreId: number;
  shiftStartMin: number;
  shiftEndMin: number;
  status: RiderStatus;
  pos: Vec2Km;
  routeWaypoints: Vec2Km[];
  waypointIndex: number;
  currentSpeedKmh: number;
  maxRecordedSpeedDry: number;
  maxRecordedSpeedRain: number;
  busyUntilMin: number;
  nextFreePos: Vec2Km;
  assignedStoreId: number | null;
  assignedOrderIds: number[];
  batchSize: number;
  consecWorkMin: number;
  maxConsecWorkMin: number;
  totalActiveMin: number;
  breaksTaken: number;
  breakUntilMin: number;
  ordersDelivered: number;
  totalKm: number;
  emptyKm: number;
  droppedForRain: boolean;
}

export interface GeneratedOrder {
  id: number;
  placedMin: number;
  pos: Vec2Km;
  nearestStoreId: number;
  itemCount: number;
  basketValueInr: number;
  basePickMin: number;
  isGatedSociety: boolean;
  handoverMin: number;
  isStockoutSku: boolean;
  acceptsSubstitution: boolean;
  acceptsFlexNudge: boolean;
  trafficNoise: number;
  isCustomerInjected?: boolean;
  customerLabel?: string;
  skuNames?: string[];
}

export interface DecomposedETA {
  pickQueueMin: number;
  pickPackMin: number;
  riderSyncMin: number;
  transitMin: number;
  handoverMin: number;
  residualAdjustMin: number;
  totalMin: number;
  lowMin: number;
  highMin: number;
  assignedStoreId: number;
  assignedStoreName: string;
  stockoutDetected: boolean;
  substitutionAvailable: boolean;
  flexNudgeAvailable: boolean;
}

export interface ActiveOrderState {
  id: number;
  placedMin: number;
  pos: Vec2Km;
  assignedStoreId: number;
  nearestStoreId: number;
  itemCount: number;
  basketValueInr: number;
  promisedSlaMin: number;
  deadlineMin: number;
  predictedEtaMin: number;
  status: OrderStatus;
  pickStartMin: number;
  packedMin: number;
  assignedMin: number;
  pickupMin: number;
  deliveredMin: number;
  riderId: number | null;
  batchId: number | null;
  batchSize: number;
  wasSubstituted: boolean;
  wasFailoverStore: boolean;
  wasFlexNudged: boolean;
  nudgeCreditInr: number;
  isCustomerInjected?: boolean;
  customerLabel?: string;
  skuNames?: string[];
  etaBreakdown?: DecomposedETA;
  routePoints?: Vec2Km[];
}

export interface DisruptionWindow {
  type: "monsoon_rain_and_fleet_drop" | "store_sku_stockout";
  startMin: number;
  endMin: number;
  demandMultiplier?: number;
  speedCapKmh?: number;
  fleetDropoutPct?: number;
  storeId?: number;
  affectedOrderShare?: number;
}

export interface ScenarioConfig {
  id: ScenarioId;
  name: string;
  shortLabel: string;
  description: string;
  seed: number;
  durationMin: number;
  startHour: number;
  tickSec: number;
  roadDetourFactor: number;
  demandScale: number;
  maxSpeedDryKmh: number;
  maxSpeedRainKmh: number;
  maxConsecWorkMin: number;
  mandatoryBreakMin: number;
  maxBatchDry: number;
  maxBatchRain: number;
  disruptions: DisruptionWindow[];
}

export interface PolicyFlags {
  enableBatch: boolean;
  enableJitLookahead: boolean;
  enableDynStore: boolean;
  enableNudge: boolean;
  enableReposition: boolean;
}

export interface LiveOverrides {
  forceRain: boolean | null;
  forceStockoutDS1: boolean | null;
  forceFleetDrop: boolean | null;
}

export interface OperationalAlert {
  id: string;
  simMin: number;
  clock: string;
  severity: "INFO" | "WARN" | "HIGH";
  code: string;
  title: string;
  detail: string;
}

export interface HourlyBucket {
  hour: number;
  label: string;
  orders: number;
  avgDeliveryMin: number;
  slaPct: number;
  maxBacklog: number;
  isRainHour: boolean;
}

export interface SimulationKPIs {
  totalPlaced: number;
  completedOrders: number;
  cancelledStockout: number;
  activeBacklog: number;
  maxBacklog: number;
  avgDeliveryMin: number;
  p90DeliveryMin: number;
  withinSlaPct: number;
  strict10MinPct: number;
  peakAvgDeliveryMin: number;
  rainAvgDeliveryMin: number;
  rainSlaPct: number;
  etaMaeMin: number;
  costPerOrderInr: number;
  costBreakdown: {
    riderShiftInr: number;
    fuelKmInr: number;
    batchBonusInr: number;
    pickingLaborInr: number;
    nudgeCreditInr: number;
    cancellationLossInr: number;
  };
  kmPerOrder: number;
  ordersPerRiderHour: number;
  avgBatchSize: number;
  rainAvgBatchSize: number;
  substitutedCount: number;
  failoverCount: number;
  flexNudgedCount: number;
  giniFairness: number;
  maxConsecWorkMin: number;
  mandatoryBreaksEnforced: number;
  maxSpeedDryKmh: number;
  maxSpeedRainKmh: number;
  safetyCompliant: boolean;
  p50DecisionMs: number;
  p99DecisionMs: number;
  hourly: HourlyBucket[];
}

export interface PolicySnapshot {
  mode: PolicyMode;
  simMin: number;
  clock: string;
  regime: OperationalRegime;
  isRaining: boolean;
  stockoutStoreId: number | null;
  fleetDropActive: boolean;
  stores: DarkStoreState[];
  riders: RiderState[];
  activeOrders: ActiveOrderState[];
  recentDelivered: ActiveOrderState[];
  alerts: OperationalAlert[];
  kpis: SimulationKPIs;
}

export interface DualWorldSnapshot {
  scenarioId: ScenarioId;
  seed: number;
  streamHash: string;
  simMin: number;
  clock: string;
  progressPct: number;
  pulse: PolicySnapshot;
  baseline: PolicySnapshot;
}

export interface AblationRow {
  id: string;
  label: string;
  description: string;
  kpis: SimulationKPIs;
}

export interface BenchmarkReport {
  scenario: ScenarioConfig;
  streamHash: string;
  totalOrders: number;
  baseline: SimulationKPIs;
  pulse: SimulationKPIs;
  ablations: AblationRow[];
  stressTest550Ms: number;
  computedAt: string;
}

export interface SKUItem {
  id: string;
  name: string;
  category: string;
  weightLabel: string;
  priceInr: number;
  isHighVelocity: boolean;
  substituteName?: string;
  substitutePriceInr?: number;
}

export interface CustomerPinPreset {
  id: string;
  label: string;
  zone: string;
  pos: Vec2Km;
  isGatedSociety: boolean;
}
