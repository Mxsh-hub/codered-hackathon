// Shared domain and UI contract types for PULSE frontend.
export type EntityId = string;

export type OpsNavSection =
  | "overview"
  | "live-operations"
  | "orders"
  | "riders"
  | "dark-stores"
  | "alerts"
  | "simulation-lab"
  | "settings";

export type HealthTone = "healthy" | "warning" | "critical" | "neutral";

export interface NavItem {
  id: OpsNavSection;
  label: string;
  description: string;
  badge?: string;
}

export interface KpiMetric {
  id: string;
  label: string;
  value: string;
  sublabel: string;
  deltaLabel: string;
  tone: HealthTone;
}

export interface DarkStoreNode {
  id: EntityId;
  code: string;
  name: string;
  zone: string;
  x: number; // Relative schematic percentage coordinate (0-100)
  y: number; // Relative schematic percentage coordinate (0-100)
  status: HealthTone;
  statusLabel: string;
  activeOrders: number;
  capacityPercent: number;
  stockHealthPercent: number;
  dispatchersOnline: number;
  simCoordsLabel?: string; // Relative simulator (x, y) km grid reference
}

export interface RiderMapNode {
  id: EntityId;
  riderId: string;
  storeId: EntityId;
  x: number;
  y: number;
  headingDeg: number;
  status: HealthTone;
  statusLabel: string;
  activeOrderId?: string;
  isBatched?: boolean;
}

export interface CustomerOrderNode {
  id: EntityId;
  orderId: string;
  label: string;
  x: number;
  y: number;
  status: "active" | "delayed" | "queued";
}

export interface DeliveryRouteLine {
  id: EntityId;
  storeId: EntityId;
  riderId?: EntityId;
  customerId: EntityId;
  status: "active" | "delayed" | "queued" | "batched";
  etaLabel: string;
}

export type OrderPipelineStage =
  | "new"
  | "preparing"
  | "ready"
  | "out-for-delivery"
  | "delivered";

export interface OrderStageSummary {
  stage: OrderPipelineStage;
  label: string;
  count: number;
  sharePercent: number;
  avgTimeLabel: string;
  tone: HealthTone;
}

export interface OrderSampleRecord {
  id: string;
  storeCode: string;
  stage: OrderPipelineStage;
  stageLabel: string;
  itemsCount: number;
  riderId: string | null;
  etaLabel: string;
  zone: string;
  tone: HealthTone;
}

export interface RiderRecord {
  riderId: string;
  zone: string;
  assignedOrders: string[];
  status: "On Route" | "Delayed" | "Picking Up" | "Standby";
  tone: HealthTone;
  deliveryProgress: number; // 0-100
  etaLabel: string;
  vehicleType: string;
  continuousWorkMin?: number;
}

export interface OperationalAlert {
  id: string;
  category: "high-volume" | "delayed-delivery" | "low-stock";
  severity: "critical" | "warning";
  title: string;
  description: string;
  targetRef: string;
  timestampLabel: string;
  actionLabel: string;
}

export interface TimeSeriesPoint {
  timeLabel: string;
  orders: number;
  completed: number;
}

export interface DeliveryPerformanceBand {
  label: string;
  percentage: number;
  countLabel: string;
  tone: HealthTone;
}

export interface RiderUtilizationBand {
  segment: string;
  utilizationPercent: number;
  ridersCount: number;
  tone: HealthTone;
}

export interface VerifiedBenchmarkMetric {
  id: string;
  label: string;
  baselineValue: string;
  pulseValue: string;
  deltaLabel: string;
  baselineBarPercent: number;
  pulseBarPercent: number;
  unit?: string;
}
