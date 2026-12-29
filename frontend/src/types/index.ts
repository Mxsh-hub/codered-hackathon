import type { OpsSettingsState } from "@/hooks/useOpsSettings";
import type { EnrichedIncident } from "@/services/simulation/operationalAdapter";
import type {
  ActiveOrderState,
  DecomposedETA,
  OperationalRegime,
  OrderStatus,
  PolicySnapshot,
  RiderStatus,
  ScenarioId,
  SimulationKPIs,
  Vec2Km,
} from "@/services/simulation/types";

// Shared domain and UI contract types for PULSE frontend.
export type EntityId = string;

export type OpsNavSection =
  | "overview"
  | "city-map"
  | "street-map"
  | "orders"
  | "riders"
  | "dark-stores"
  | "engine-xray"
  | "simulation-lab"
  | "settings";

export type OpsNavGroup = "OPERATIONS" | "INTELLIGENCE" | "PREFERENCES";

export type HealthTone = "healthy" | "warning" | "critical" | "neutral";

export interface NavItem {
  id: OpsNavSection;
  label: string;
  description: string;
  group?: OpsNavGroup;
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
  x: number;
  y: number;
  status: HealthTone;
  statusLabel: string;
  activeOrders: number;
  capacityPercent: number;
  stockHealthPercent: number;
  dispatchersOnline: number;
  simCoordsLabel?: string;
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
  deliveryProgress: number;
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

// ---------------------------------------------------------------------------
// Backend Gateway, WebSocket, DB, Chaos, Checkout, Benchmark & Copilot Types
// ---------------------------------------------------------------------------
export interface SelectedMapEntity {
  type: "store" | "rider" | "order";
  id: number;
}

export type RuntimeMode =
  | "LIVE"
  | "HYBRID"
  | "SIMULATION"
  | "DUAL_LOCKSTEP_AB";

export type BackendOperationalRegime = OperationalRegime | "CRISIS_OVERLOAD";

export type BackendRiderStatus = RiderStatus | "BROKEN_DOWN";

export type ConnectionMode = "backend" | "local-fallback" | "connecting";

export type WsConnectionStatus =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "disconnected";

export type ObstacleType =
  | "SKU_STOCKOUT"
  | "FLEET_SHORTAGE"
  | "WEATHER_STORM"
  | "ROAD_WATERLOGGING"
  | "FLASH_DEMAND_SURGE"
  | "STORE_PICKER_OUTAGE"
  | "RIDER_BREAKDOWN"
  | "RESTOCK_VAN_DELAY"
  | "GATE_GRIDLOCK"
  | "FLEET_FATIGUE_WAVE";

export interface GatewayHealth {
  status: string;
  service: string;
  state_backend: string;
  event_bus_backend: string;
  db_connected: boolean;
  active_sessions: number;
  core_engine_url: string;
  core_engine: Record<string, unknown>;
}

export interface DbHealthStatus {
  status: string;
  database_configured: boolean;
  database_reachable: boolean;
  database_error: string | null;
  db_schema: string;
  supabase_url_configured: boolean;
  supabase_key_configured: boolean;
  supabase_rest_reachable: boolean;
  supabase_rest_status: number | null;
  supabase_rest_error: string | null;
  state_backend: string;
  event_bus_backend: string;
  parquet_dir: string;
  persisted_runs_count: number;
  active_sessions_count: number;
}

export interface BackendPlaybackState {
  playing: boolean;
  speed: number;
  ticks_executed: number;
  mode: RuntimeMode;
}

export interface BackendWsHourlyBucket {
  hour: number;
  label: string;
  orders: number;
  avg_delivery_min?: number;
  avg_deliv_min?: number;
  sla_pct: number;
  max_backlog?: number;
  is_rain_hour?: boolean;
}

export interface BackendWsKpiSummary {
  sla_pct: number;
  avg_deliv_min: number;
  eta_mae_min: number;
  cost_inr: number;
  backlog: number;
  completed: number;
  cancelled: number;
  p90_deliv_min: number;
  safety_compliant: boolean;
  // Additive fields exposed by backend-wiring
  total_placed?: number;
  max_backlog?: number;
  within_sla_pct?: number;
  avg_delivery_min?: number;
  strict_10min_pct?: number;
  peak_avg_delivery_min?: number;
  rain_avg_delivery_min?: number;
  rain_sla_pct?: number;
  cost_per_order_inr?: number;
  km_per_order?: number;
  orders_per_rider_hour?: number;
  avg_batch_size?: number;
  rain_avg_batch_size?: number;
  substituted_count?: number;
  failover_count?: number;
  flex_nudged_count?: number;
  gini_fairness?: number;
  max_consec_work_min?: number;
  mandatory_breaks_enforced?: number;
  max_speed_dry_kmh?: number;
  max_speed_rain_kmh?: number;
  p50_decision_ms?: number;
  p99_decision_ms?: number;
  cost_breakdown?: {
    rider_shift_inr?: number;
    fuel_km_inr?: number;
    batch_bonus_inr?: number;
    picking_labor_inr?: number;
    nudge_credit_inr?: number;
    cancellation_loss_inr?: number;
  };
  hourly?: BackendWsHourlyBucket[];
}

export interface BackendWsStoreSummary {
  id: number;
  name: string;
  code?: string;
  zone?: string;
  lat: number;
  lon: number;
  x_km?: number;
  z_km?: number;
  active_pickers?: number;
  picker_util: number;
  pending: number;
  picking: number;
  packed_wait: number;
  stockout_active: boolean;
  shutdown_active: boolean;
  orders_served?: number;
  orders_substituted: number;
  orders_diverted_out: number;
  orders_cancelled: number;
  ewma_residual_min?: number;
}

export interface BackendWsRiderSummary {
  leg?: {
    origin: [number, number];
    destination: [number, number];
    progress: number;
    remaining_drop_ids: number[];
  } | null;
  id: number;
  name: string;
  lat: number;
  lon: number;
  x_km?: number;
  z_km?: number;
  status: string;
  batch_size: number;
  speed_kmh: number;
  consec_work_min: number;
  max_consec_work_min?: number;
  on_break: boolean;
  breaks_taken?: number;
  home_store_id: number;
  assigned_store_id: number | null;
  assigned_order_ids?: number[];
  orders_delivered?: number;
  total_km?: number;
  empty_km?: number;
  dropped_for_rain?: boolean;
  route_waypoints?: Array<{ x_km?: number; z_km?: number; x?: number; z?: number }>;
}

export interface BackendWsOrderSummary {
  id?: number;
  order_id?: number;
  placed_min: number;
  lat?: number;
  lon?: number;
  x_km?: number;
  z_km?: number;
  assigned_store_id: number | null;
  nearest_store_id?: number;
  item_count?: number;
  basket_value_inr?: number;
  promised_sla_min?: number;
  deadline_min?: number;
  predicted_eta_min?: number;
  status: OrderStatus | string;
  pick_start_min?: number;
  packed_min?: number;
  assigned_min?: number;
  pickup_min?: number;
  delivered_min?: number;
  rider_id?: number | null;
  batch_id?: number | null;
  batch_size?: number;
  was_substituted?: boolean;
  was_failover_store?: boolean;
  was_flex_nudged?: boolean;
  nudge_credit_inr?: number;
  is_customer_injected?: boolean;
  customer_label?: string | null;
  sku_ids?: string[];
  sku_names?: string[];
  route_points?: Array<{ x_km?: number; z_km?: number; x?: number; z?: number }>;
}

export interface BackendWsAlertItem {
  ts: string;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  code: string;
  msg: string;
}

export interface ActiveObstacleItem {
  session_id: string;
  obstacle_id: string;
  obstacle_type: ObstacleType;
  severity: number;
  start_min: number;
  end_min: number | null;
  params: Record<string, unknown>;
  active: boolean;
  created_by: string;
}

export interface ActiveOverridesState {
  killSwitchToBaseline: boolean;
  maxBatchOverride: number | null;
  nudgeCreditInr: number | null;
}

export interface BackendOpsWsSnapshot {
  session_id: string;
  sim_time_min: number;
  clock: string;
  regime: BackendOperationalRegime | string;
  solver_latency_ms: number;
  is_raining?: boolean;
  stockout_store_id?: number | null;
  fleet_drop_active?: boolean;
  overrides?: Record<string, unknown>;
  kpis: Record<string, BackendWsKpiSummary>;
  stores: BackendWsStoreSummary[];
  riders: BackendWsRiderSummary[];
  active_orders?: BackendWsOrderSummary[];
  recent_delivered?: BackendWsOrderSummary[];
  alerts: BackendWsAlertItem[];
  active_obstacles: ActiveObstacleItem[];
  playback: BackendPlaybackState;
}

export interface CreateSessionInput {
  mode?: RuntimeMode;
  scenario_id?: ScenarioId | string;
  seed?: number;
  fluctuation_config?: Record<string, unknown>;
  initial_sim_min?: number;
  session_id?: string;
}

export interface SessionSummary {
  session_id: string;
  mode: RuntimeMode;
  scenario_id: string;
  seed: number;
  sim_time_min: number;
  clock: string;
  regime: BackendOperationalRegime;
  status: string;
  store_count: number;
  rider_count: number;
  active_orders_count: number;
  active_obstacles_count: number;
  playback: BackendPlaybackState;
  kpis: Record<string, BackendWsKpiSummary>;
  overrides: Record<string, unknown>;
}

export interface DisruptionToggleInput {
  type: "RAIN" | "STOCKOUT" | "FLEET_DROP";
  storeId?: number;
  active: boolean;
  params?: Record<string, unknown>;
}

export interface DisruptionToggleResult {
  session_id: string;
  type: "RAIN" | "STOCKOUT" | "FLEET_DROP";
  active: boolean;
  obstacle_ids: string[];
  regime: BackendOperationalRegime;
}

export interface OperatorOverrideInput {
  killSwitchToBaseline?: boolean;
  maxBatchOverride?: number | null;
  nudgeCreditInr?: number | null;
  forceRebalance?: boolean;
}

export interface OperatorOverrideResult {
  session_id: string;
  overrides: Record<string, unknown>;
  regime: BackendOperationalRegime;
  rebalance_commands_count: number;
}

export interface ObstacleCreateInput {
  obstacle_id?: string;
  obstacle_type: ObstacleType;
  severity?: number;
  start_min?: number;
  duration_min?: number;
  end_min?: number;
  params?: Record<string, unknown>;
  active?: boolean;
  created_by?: string;
}

export interface ObstaclePatchInput {
  severity?: number;
  active?: boolean;
  start_min?: number;
  end_min?: number;
  duration_min?: number;
  params?: Record<string, unknown>;
}

export interface ObstacleListResult {
  session_id: string;
  sim_time_min: number;
  obstacles: ActiveObstacleItem[];
  active_count: number;
  yaml_export?: string | null;
}

export interface ChaosPresetResult {
  session_id: string;
  preset_name: string;
  description: string;
  applied_obstacles: ActiveObstacleItem[];
  regime: BackendOperationalRegime;
}

export interface DecomposedStages {
  pick_queue_min: number;
  pick_pack_min: number;
  rider_sync_min: number;
  transit_min: number;
  handover_min: number;
  residual_adjust_min: number;
}

export interface StockoutSwapItem {
  substitute_price_inr?: number;
  original_sku_id: string;
  substitute_sku_id: string;
  original_name?: string | null;
  substitute_name?: string | null;
  similarity?: number | null;
}

export interface FlexSlotNudge {
  available: boolean;
  extra_min: number;
  credit_inr: number;
  label: string;
}

export interface CheckoutQuoteInput {
  session_id?: string;
  pos?: Vec2Km;
  lat?: number;
  lon?: number;
  x_km?: number;
  z_km?: number;
  sku_ids?: string[];
  item_count?: number;
  basket_value_inr?: number;
  basket_weight_kg?: number;
  is_gated_society?: boolean;
  accepts_substitution?: boolean;
  accepts_flex_nudge?: boolean;
  hasHighVelSku?: boolean;
  promised_sla_min?: number;
  use_routing_provider?: boolean;
}

export interface CheckoutQuoteResult {
  promised_sla_min?: number;
  session_id: string | null;
  store_id: number;
  store_name: string;
  eta_point_min: number;
  eta_low_min: number;
  eta_high_min: number;
  decomposed_stages: DecomposedStages;
  stockout_swaps: StockoutSwapItem[];
  flex_slot_nudge: FlexSlotNudge | null;
  bulky_throttled: boolean;
  was_failover: boolean;
  regime: BackendOperationalRegime;
  reason: string;
  quote_latency_ms: number;
}

export interface PlaceOrderInput {
  session_id?: string;
  pos?: Vec2Km;
  lat?: number;
  lon?: number;
  x_km?: number;
  z_km?: number;
  sku_ids?: string[];
  skuNames?: string[];
  item_count?: number;
  itemCount?: number;
  basket_value_inr?: number;
  basketValueInr?: number;
  basket_weight_kg?: number;
  is_gated_society?: boolean;
  isGatedSociety?: boolean;
  accepts_substitution?: boolean;
  acceptSubstitution?: boolean;
  accepts_flex_nudge?: boolean;
  acceptFlexSlot?: boolean;
  hasHighVelSku?: boolean;
  promised_sla_min?: number;
  customer_label?: string;
  label?: string;
  order_id?: number;
}

export interface PlaceOrderResult {
  order_id: number;
  session_id: string;
  store_id: number;
  store_name: string;
  status: OrderStatus;
  placed_min: number;
  eta_point_min: number;
  eta_low_min: number;
  eta_high_min: number;
  promised_sla_min: number;
  was_substituted: boolean;
  stockout_swaps: StockoutSwapItem[];
  was_failover: boolean;
  was_flex_nudged: boolean;
  nudge_credit_inr: number;
  sku_decrements: Record<string, number>;
}

export interface OrderTrackStatus {
  order_id: number;
  session_id: string;
  status: OrderStatus;
  assigned_store_id: number | null;
  assigned_store_name: string;
  rider_id: number | null;
  rider_lat: number | null;
  rider_lon: number | null;
  rider_speed_kmh: number | null;
  customer_lat: number | null;
  customer_lon: number | null;
  batch_size: number;
  promised_sla_min: number;
  predicted_eta_min: number | null;
  remaining_eta_min: number | null;
  stage_timestamps: Record<string, number | null>;
  was_substituted: boolean;
  was_failover_store: boolean;
  was_flex_nudged: boolean;
  decomposed_stages: DecomposedStages | null;
}

export interface RiderTelemetryInput {
  session_id?: string;
  lat?: number;
  lon?: number;
  x_km?: number;
  z_km?: number;
  speed_kmh: number;
  status?: BackendRiderStatus;
  consec_work_min?: number;
  incident?: boolean;
  has_picked_up?: boolean;
  assigned_order_ids?: number[];
  actual_deliv_min?: number;
  predicted_eta_min?: number;
  store_id?: number;
}

export interface RiderTelemetryResult {
  status: string;
  session_id: string;
  rider_id: number;
  regime: BackendOperationalRegime;
  rescue_commands: Array<Record<string, unknown>>;
}

export interface StoreInventoryInput {
  session_id?: string;
  stock_map?: Record<string, number>;
  sku_id?: string;
  qty?: number;
  delta?: number;
  stockout_active?: boolean;
}

export interface StoreInventoryResult {
  status: string;
  session_id: string;
  store_id: number;
  updated_skus: Record<string, number>;
  stockout_active: boolean;
  regime: BackendOperationalRegime;
}

export interface BenchmarkRunInput {
  scenarios?: ScenarioId[] | string[];
  seed?: number;
  mode?: "AB" | "ABLATION" | "WINDOW";
  window_min?: number;
  start_min?: number;
  drain_min?: number;
  verify_safety?: boolean;
  preset_name?: string;
}

export interface ScenarioBenchmarkResult {
  scenario_id: string;
  seed: number;
  duration_min: number;
  pulse_kpis: Record<string, unknown>;
  baseline_kpis: Record<string, unknown> | null;
  pulse_safety: Record<string, unknown>;
  baseline_safety: Record<string, unknown> | null;
  ablation_deltas: Record<string, unknown> | null;
  artifact_manifest: Record<string, unknown>;
}

export interface BenchmarkScorecard {
  job_id: string;
  status: "pending" | "running" | "completed" | "failed";
  mode: string;
  created_at_utc: string;
  completed_at_utc: string | null;
  scenarios: string[];
  results: ScenarioBenchmarkResult[];
  aggregate_summary: Record<string, unknown>;
  sha256_digest: string | null;
  error: string | null;
}

export interface DarkStoreDbItem {
  store_id: number;
  code: string;
  name: string;
  zone: string;
  lat: number;
  lon: number;
  x_km: number;
  z_km: number;
  h3_cell: string;
  picker_capacity: number;
  pickers_normal: number;
  pickers_peak: number;
  demand_weight: number;
  gated_society_share: number;
}

export interface SkuDbItem {
  sku_id: string;
  name: string;
  category: string;
  abc_class: string;
  price_inr: number;
  weight_kg: number;
  zone: string;
  copurchase_group: string;
  bulky: boolean;
}

export interface SkuListResult {
  total: number;
  limit: number;
  offset: number;
  items: SkuDbItem[];
}

export interface SkuSubstituteDbItem {
  sku_id: string;
  sub_sku_id: string;
  sub_name: string;
  category: string;
  abc_class: string;
  price_inr: number;
  weight_kg: number;
  similarity: number;
}

export interface SimulationRunItem {
  run_id: string;
  scenario_id: string;
  policy_mode: string;
  rng_seed: number;
  config_sha256: string;
  sim_min: number;
  safety_passed: boolean;
  summary_kpis: Record<string, unknown>;
  manifest_path: string | null;
  source: string;
}

export interface OrderDbItem {
  order_id: number;
  run_id: string;
  placed_at_min: number;
  customer_lat: number;
  customer_lon: number;
  x_km: number;
  z_km: number;
  is_gated: boolean;
  assigned_store: number;
  sla_target_min: number;
  eta_pred_min: number;
  actual_deliv_min: number | null;
  batch_size: number;
  substituted: boolean;
  nudge_credit_inr: number;
  status: string;
}

export interface TickTelemetryPoint {
  run_id: string;
  sim_min: number;
  regime: string;
  active_orders: number;
  backlog_count: number;
  solver_ms: number;
  rolling_sla_pct: number;
  rolling_eta_mae: number;
}

export interface RiderTelemetryDbItem {
  run_id: string;
  sim_min: number;
  rider_id: number;
  status: string;
  speed_kmh: number;
  consec_work_min: number;
  on_break: boolean;
  lat: number;
  lon: number;
}

export interface RiderIncidentDbItem {
  incident_id: string;
  run_id: string;
  rider_id: number;
  sim_min: number;
  incident_type: string;
  affected_orders: number[];
  recovery_action: string | null;
  recovery_ms: number | null;
}

export interface PersistRunResult {
  run_id: string;
  scenario_id: string;
  config_sha256: string;
  safety_passed: boolean;
  manifest_path: string;
  orders_persisted: number;
  tick_records_persisted: number;
  rider_safety_ticks_persisted: number;
  database_synced: boolean;
}

export type CopilotEngineMode = "gemini-decision-2" | "offline-rubric-fallback";

export interface DecisionRubricProbability {
  label: string;
  probability: number;
  kind?: "choice" | "noul" | "score";
}

export interface DecisionRubricPayload {
  choice?: string;
  choice_probabilities?: Record<string, number>;
  noul_probability?: number;
  noul?: number;
  escalation_noul?: number;
  score?: number;
  score_raw?: number;
  score_label?: string;
  score_probabilities?: Record<string, number>;
  playbook_choice?: string;
  playbook_probabilities?: Record<string, number>;
  probabilities?: DecisionRubricProbability[];
  usage_output_tokens?: number | null;
  fallback_reason?: string | null;
  raw?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface IncidentEvaluateInput {
  session_id?: string;
  incident_photo_base64: string;
  incident_photo_mime_type: string;
  note?: string;
  rider_id?: number;
  order_id?: number;
}

export interface IncidentEvaluateResult {
  session_id: string | null;
  engine_mode: CopilotEngineMode | string;
  model: string;
  incident_category: string;
  category_probabilities: Record<string, number>;
  waterlogging_verified: boolean;
  waterlogging_probability: number;
  damage_severity: number;
  damage_severity_label: string;
  damage_severity_probabilities: Record<string, number>;
  auto_approve_refund: boolean;
  auto_approve_refund_probability: number;
  trigger_rescue_dispatch: boolean;
  trigger_rescue_dispatch_probability: number;
  requires_rescue: boolean;
  severity_score: number;
  payload_bytes: number;
  mime_type: string;
  summary: string;
  latency_ms: number | null;
  usage_output_tokens: number | null;
  fallback_reason: string | null;
  advisory_only: boolean;
}

export interface CopilotQueryInput {
  session_id?: string;
  question: string;
  include_baseline_comparison?: boolean;
  mode?: "decision-2" | "deep-explain";
  deep_explain?: boolean;
  incident_photo_base64?: string | null;
  incident_photo_mime_type?: string;
}

export interface CopilotCitedMetricItem {
  value: string;
  unit?: string;
  source?: string;
}

export interface CopilotRawInsight {
  root_cause_summary?: string;
  regime_analysis?: string;
  active_obstacle_impacts?: string[];
  pulse_mitigations_active?: string[];
  recommended_operator_actions?: string[];
  cited_metrics?: Array<{
    metric: string;
    value: string;
    unit?: string;
    source?: string;
  }>;
  safety_status?: string;
  confidence_note?: string;
}

export interface CopilotQueryResult {
  session_id: string;
  question: string;
  mode: "gemini" | "offline_fallback" | "decision-2" | "deep-explain";
  model: string;
  summary: string;
  root_causes: string[];
  recommended_actions: string[];
  cited_metrics: Record<string, unknown>;
  advisory_only: boolean;
  raw_insight: CopilotRawInsight | null;
  // Gemini Decision 2 additions (optional for backward compatibility)
  engine_mode?: CopilotEngineMode | string;
  decision_rubric?: DecisionRubricPayload | null;
  playbook_summary?: string | null;
  latency_ms?: number | null;
  multimodal_incident?: Record<string, unknown> | null;
}

export interface CopilotExchange {
  id: string;
  question: string;
  timestampIso: string;
  hasPhoto?: boolean;
  deepExplain?: boolean;
  result: CopilotQueryResult | null;
  incidentResult?: IncidentEvaluateResult | null;
  error?: string | null;
}

// ---------------------------------------------------------------------------
// CFO Unit Economics & BYO-CSV Replay Contracts
// ---------------------------------------------------------------------------
export type EconomicsProvenanceKey =
  | "synthetic_benchmark"
  | "uploaded_replay"
  | "live";

export interface CfoAssumptionsPayload {
  realized_capture_pct: number;
  aov_inr: number;
  sla_penalty_inr: number;
  rider_hourly_cost_inr: number;
  fuel_cost_per_km_inr: number;
  co2_kg_per_km: number;
  orders_per_store_per_day: number;
  stores_count: number;
  currency_code?: string;
}

export interface UnitEconomicsRequestPayload {
  assumptions?: Partial<CfoAssumptionsPayload>;
  baseline_cost_per_order_inr: number;
  rapid_flow_cost_per_order_inr: number;
  baseline_km_per_order: number;
  rapid_flow_km_per_order: number;
  baseline_sla_pct: number;
  rapid_flow_sla_pct: number;
  baseline_cancel_rate_pct: number;
  rapid_flow_cancel_rate_pct: number;
  provenance: EconomicsProvenanceKey;
}

export interface CfoPnlApiResponse {
  provenance: EconomicsProvenanceKey;
  currency_code?: string;
  assumptions: CfoAssumptionsPayload;
  baseline_cost_per_order_inr?: number;
  rapid_flow_cost_per_order_inr?: number;
  baseline_km_per_order?: number;
  rapid_flow_km_per_order?: number;
  baseline_sla_pct?: number;
  rapid_flow_sla_pct?: number;
  baseline_cancel_rate_pct?: number;
  rapid_flow_cancel_rate_pct?: number;
  raw_op_cost_savings_per_order_inr?: number;
  captured_op_cost_savings_per_order_inr?: number;
  captured_sla_penalty_saved_per_order_inr?: number;
  captured_recovered_margin_per_order_inr?: number;
  total_lift_per_order_inr?: number;
  dead_km_saved_per_order?: number;
  co2_kg_saved_per_order?: number;
  orders_per_store_month?: number;
  monthly_lift_per_store_inr?: number;
  annual_lift_per_store_inr?: number;
  monthly_cost_savings_per_store_inr?: number;
  monthly_sla_penalty_saved_per_store_inr?: number;
  monthly_recovered_margin_per_store_inr?: number;
  dead_km_saved_per_store_month?: number;
  co2_kg_saved_per_store_month?: number;
  monthly_lift_network_inr?: number;
  annual_lift_network_inr?: number;
  dead_km_saved_network_month?: number;
  dead_km_saved_network_year?: number;
  co2_kg_saved_network_month?: number;
  co2_kg_saved_network_year?: number;
  repricing_note?: string;
  [key: string]: unknown;
}

export interface ReplayPresetItem {
  preset_id: string;
  title?: string;
  name?: string;
  description?: string;
  row_count?: number;
  orders_count?: number;
  rain_window_label?: string;
  duration_hours?: number;
  filename?: string;
  [key: string]: unknown;
}

export interface ReplaySlaComparison {
  baseline_strict_10min_pct?: number;
  rapid_flow_strict_10min_pct?: number;
  strict_10min_delta_pp?: number;
  baseline_rain_14min_pct?: number;
  rapid_flow_rain_14min_pct?: number;
  rain_14min_delta_pp?: number;
  baseline_all_14min_pct?: number;
  rapid_flow_all_14min_pct?: number;
  rain_order_count?: number;
  baseline_within_sla_pct?: number;
  rapid_flow_within_sla_pct?: number;
  rapid_flow_flex_nudged_count?: number;
  baseline_flex_nudged_count?: number;
  flex_nudged_count?: number;
  flex_uptake_pct?: number;
  fairness_note?: string;
  [key: string]: unknown;
}

export interface ReplayPilotCta {
  label: string;
  target: string;
}

export interface ReplayJobResponse {
  job_id: string;
  tenant_id?: string;
  status: "pending" | "running" | "completed" | "failed";
  progress_pct?: number;
  source_name?: string;
  preset_id?: string | null;
  orders_count?: number;
  elapsed_sec?: number;
  input_sha256?: string | null;
  stream_sha256?: string | null;
  artifact_uri?: string | null;
  actuals_summary?: Record<string, unknown> | null;
  baseline_kpis?: Record<string, unknown> | null;
  rapid_flow_kpis?: Record<string, unknown> | null;
  sla_comparison?: ReplaySlaComparison | null;
  unit_economics?: CfoPnlApiResponse | null;
  warnings?: string[];
  errors?: string[];
  error?: string | null;
  pilot_cta?: ReplayPilotCta;
  created_at_utc?: string;
  completed_at_utc?: string | null;
  [key: string]: unknown;
}

export interface ReplayCompactReport {
  job_id: string;
  tenant_id?: string;
  status: "pending" | "running" | "completed" | "failed";
  provenance?: EconomicsProvenanceKey | string;
  source_name?: string;
  preset_id?: string | null;
  orders_count?: number;
  duration_min?: number;
  input_sha256?: string | null;
  stream_sha256?: string | null;
  artifact_uri?: string | null;
  sla_comparison?: ReplaySlaComparison | null;
  pnl_summary?: Record<string, unknown> | null;
  warnings?: string[];
  pilot_cta?: ReplayPilotCta;
  [key: string]: unknown;
}

export interface TenantCostConfig {
  tenant_id?: string;
  currency_code: string;
  rider_shift_base_per_hr: number;
  fuel_running_per_km: number;
  batch_extra_stop_bonus: number;
  picker_labor_per_order: number;
  flex_nudge_credit: number;
  cancelled_order_loss: number;
  co2_kg_per_km: number;
  gross_margin_pct: number;
  max_speed_dry_kmh?: number;
  max_speed_rain_kmh?: number;
  operating_speed_dry_kmh?: number;
  operating_speed_rain_kmh?: number;
  max_continuous_work_min?: number;
  mandatory_break_trigger_min?: number;
  trip_safety_lookahead_cap_min?: number;
  mandatory_break_min?: number;
  max_batch_dry?: number;
  max_batch_rain?: number;
  road_detour_factor?: number;
  updated_at?: string | null;
  [key: string]: unknown;
}

export interface EconomicsPnlSummaryQuery {
  replay_job_id?: string;
  session_id?: string;
  realized_capture_pct?: number;
  stores_count?: number;
  orders_per_store_per_day?: number;
  currency_code?: string;
}

export interface EconomicsPnlSummary {
  tenant_id?: string;
  provenance: EconomicsProvenanceKey | string;
  currency_code: string;
  source_id?: string | null;
  source_label?: string | null;
  replay_job_id?: string | null;
  session_id?: string | null;
  cost_config?: Partial<TenantCostConfig> | null;
  pnl_report?: CfoPnlApiResponse | null;
  monthly_lift_per_store_inr?: number;
  annual_lift_per_store_inr?: number;
  monthly_lift_network_inr?: number;
  annual_lift_network_inr?: number;
  co2_kg_saved_network_month?: number;
  co2_kg_saved_network_year?: number;
  dead_km_saved_network_month?: number;
  dead_km_saved_network_year?: number;
  warnings?: string[];
  pilot_cta?: ReplayPilotCta;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Phase 4: Multi-City Onboarding, Pitch Storyboard, Shift Forecast & Picker
// ---------------------------------------------------------------------------
export type StorageClass = "AMBIENT" | "CHILLED_4C" | "FROZEN_MINUS18C";

export interface CityStoreItem {
  store_id: number;
  code: string;
  name: string;
  zone?: string;
  lat: number;
  lon: number;
  x_km?: number;
  z_km?: number;
  h3_cell?: string;
  pickers_normal?: number;
  pickers_peak?: number;
  demand_weight?: number;
  gated_society_share?: number;
}

export interface CityConfigItem {
  city_id: string;
  tenant_id?: string;
  display_name: string;
  center_lat: number;
  center_lon: number;
  circuity_factor: number;
  timezone: string;
  h3_resolution: number;
  is_preset: boolean;
  stores: CityStoreItem[];
  peak_windows?: Array<[number, number]>;
  default_start_hour?: number;
  created_at?: string | null;
}

export interface CreateCityInput {
  city_id: string;
  display_name: string;
  center_lat?: number;
  center_lon?: number;
  circuity_factor?: number;
  timezone?: string;
  h3_resolution?: number;
  stores: CityStoreItem[];
}

export interface UploadCityStoresInput {
  file: File;
  city_id: string;
  display_name: string;
  circuity_factor?: number;
  timezone?: string;
}

export interface PitchStoryboardAct {
  act_number: number;
  title: string;
  duration_sec: number;
  narrative: string;
  key_metric_label: string;
  key_metric_value: string;
  action_hint: string;
}

export interface PitchStoryboardResponse {
  session_id: string;
  provenance: string;
  total_duration_sec: number;
  acts: PitchStoryboardAct[];
}

export interface ShiftForecastAdvisoryItem {
  store_id: number;
  store_code: string;
  store_name: string;
  horizon_min: number;
  expected_orders_30m: number;
  peak_arrival_rate_per_min: number;
  current_pickers: number;
  required_pickers: number;
  recommended_flex_pickers: number;
  lead_time_min: number;
  urgency: string;
  advisory: string;
}

export interface ShiftForecastResponse {
  session_id: string;
  sim_time_min: number;
  advisories: ShiftForecastAdvisoryItem[];
}

export interface PickerQueueItem {
  order_id: number | string;
  sku_id: string;
  sku_name: string;
  storage_class: StorageClass | string;
  shelf_life_hours_remaining: number;
  thermal_cap_min: number | null;
  fefo_boost: number;
  effective_slack_min: number;
  swap_suggestion: string | null;
}

export interface NearExpiryBundleItem {
  bundle_id: string;
  primary_sku_id: string;
  primary_sku_name: string;
  pair_with_name: string;
  markdown_pct: number;
  shelf_life_hours_remaining: number;
  reason: string;
}

export interface PickerQueueResponse {
  session_id: string;
  store_id: number | null;
  sim_time_min: number;
  items: PickerQueueItem[];
  near_expiry_bundles: NearExpiryBundleItem[];
}

// ---------------------------------------------------------------------------
// PulseOpsContext Public Contract
// ---------------------------------------------------------------------------
export interface PulseOpsContextValue {
  // Core operational snapshot & navigation (existing contract)
  snapshot: PolicySnapshot;
  snapshotRef: React.MutableRefObject<PolicySnapshot>;
  activeSection: OpsNavSection;
  setActiveSection: (section: OpsNavSection) => void;
  isLiveTicking: boolean;
  setIsLiveTicking: (running: boolean) => void;
  resetOperationalSnapshot: () => void;
  selectedMapEntity: SelectedMapEntity | null;
  setSelectedMapEntity: (entity: SelectedMapEntity | null) => void;
  selectedOrderId: number | null;
  setSelectedOrderId: (id: number | null) => void;
  selectedRiderId: number | null;
  setSelectedRiderId: (id: number | null) => void;
  selectedStoreId: number;
  setSelectedStoreId: (id: number) => void;
  selectedLocality: string;
  setSelectedLocality: (locality: string) => void;
  acknowledgedIncidentIds: string[];
  toggleAcknowledgeIncident: (id: string) => void;
  incidents: EnrichedIncident[];
  activeIncidentCount: number;
  viewEntityOnMap: (entity: SelectedMapEntity) => void;
  estimateCustomerQuote: (params: {
    pos: Vec2Km;
    itemCount: number;
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
  }) => DecomposedETA;
  placeDemoCustomerOrder: (params: {
    pos: Vec2Km;
    label: string;
    itemCount: number;
    basketValueInr: number;
    skuNames: string[];
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
  }) => ActiveOrderState;
  lastCustomerOrderId: number | null;
  settings: OpsSettingsState;
  updateSetting: <K extends keyof OpsSettingsState>(
    key: K,
    value: OpsSettingsState[K],
  ) => void;
  resetSettings: () => void;

  // Backend/WS Connection & Session
  connectionMode: ConnectionMode;
  wsStatus: WsConnectionStatus;
  sessionId: string | null;
  runtimeMode: RuntimeMode;
  scenarioId: ScenarioId;
  rawRegime: BackendOperationalRegime;
  brokenDownRiderIds: number[];
  playbackSpeed: number;
  setPlaybackSpeed: (speed: number) => void;
  stepSimulation: (ticks?: number) => void;
  jumpToMinute: (targetMin: number, preserveObstacles?: boolean) => Promise<void>;
  switchSessionConfig: (opts: {
    scenarioId?: ScenarioId;
    mode?: RuntimeMode;
    seed?: number;
    initialSimMin?: number;
  }) => Promise<void>;
  gatewayHealth: GatewayHealth | null;
  dbHealth: DbHealthStatus | null;
  backendError: string | null;
  refreshHealth: () => Promise<void>;

  // Baseline, Disruptions, Overrides & Chaos
  baselineKpis: SimulationKPIs | null;
  activeObstacles: ActiveObstacleItem[];
  activeOverrides: ActiveOverridesState;
  toggleDisruption: (params: {
    type: "RAIN" | "STOCKOUT" | "FLEET_DROP";
    storeId?: number;
    active: boolean;
  }) => Promise<void>;
  applyOverride: (params: OperatorOverrideInput) => Promise<void>;
  applyChaosPreset: (
    presetName: string,
    opts?: { startMin?: number; durationMin?: number },
  ) => Promise<void>;
  createObstacle: (req: ObstacleCreateInput) => Promise<void>;
  removeObstacle: (obstacleId: string) => Promise<void>;
  refreshObstacles: () => Promise<void>;

  // Async Checkout & Live Tracking
  lastQuoteResult: CheckoutQuoteResult | null;
  quoteCheckout: (params: CheckoutQuoteInput) => Promise<CheckoutQuoteResult>;
  placeOrder: (params: PlaceOrderInput) => Promise<ActiveOrderState>;
  trackedOrder: OrderTrackStatus | null;
  refreshOrderTrack: (orderId: number) => Promise<OrderTrackStatus | null>;

  // Benchmarks & DB Persistence
  benchmarkJob: BenchmarkScorecard | null;
  runBackendBenchmark: (
    req: BenchmarkRunInput,
  ) => Promise<BenchmarkScorecard>;
  persistedRuns: SimulationRunItem[];
  refreshRuns: () => Promise<void>;
  persistCurrentRun: () => Promise<PersistRunResult | null>;
  loadRunTelemetry: (
    runId: string,
  ) => Promise<{ ticks: TickTelemetryPoint[]; orders: OrderDbItem[] }>;

  // Operations Copilot
  copilotMessages: CopilotExchange[];
  copilotLoading: boolean;
  copilotError: string | null;
  askCopilot: (
    question: string,
    includeBaselineComparison?: boolean,
    opts?: {
      deepExplain?: boolean;
      incidentPhotoBase64?: string | null;
      incidentPhotoMimeType?: string;
    },
  ) => Promise<CopilotQueryResult | null>;
  evaluateIncidentPhoto: (
    req: IncidentEvaluateInput,
  ) => Promise<IncidentEvaluateResult | null>;
  clearCopilotHistory: () => void;
}

// ---------------------------------------------------------------------------
// Engine X-Ray Trace Contracts
// ---------------------------------------------------------------------------
export type EngineTraceStageStatus = "ok" | "clamped" | "alert";

export interface EngineTraceStage {
  id: string;
  label: string;
  latency_ms: number;
  items_in: number;
  items_out: number;
  status: EngineTraceStageStatus;
  detail: string;
}

export interface EngineTraceBatchItem {
  rider_id: number;
  rider_name: string;
  store_id: number;
  store_code: string;
  order_ids: number[];
  route_stop_order_ids: number[];
  batch_size: number;
  estimated_trip_min: number;
  dispatch_cost: number;
  bearing_spread_deg: number;
  distance_saved_km: number;
  is_enroute_lookahead: boolean;
  is_batched: boolean;
}

export interface EngineTraceStoreCandidate {
  store_id: number;
  store_code: string;
  store_name: string;
  distance_km: number;
  travel_min: number;
  queue_wait_min: number;
  hysteresis_bonus_min: number;
  scarcity_penalty_min: number;
  total_score: number;
  rejected: boolean;
  reject_reason: string | null;
  selected: boolean;
}

export interface EngineTraceSubstitution {
  missing_sku: string;
  substitute_sku: string;
}

export interface EngineTraceOrderRouting {
  order_id: number;
  customer_label: string;
  home_store_id: number;
  selected_store_id: number;
  selected_store_code: string;
  was_failover: boolean;
  stockout_detected: boolean;
  bulky_throttled: boolean;
  substitutions: EngineTraceSubstitution[];
  reason: string;
  candidates: EngineTraceStoreCandidate[];
}

export interface EngineTraceSafetyGauge {
  id:
    | "speed_cap"
    | "batch_cap"
    | "max_consec_work"
    | "frozen_thermal_cap"
    | string;
  label: string;
  current: number;
  ceiling: number;
  unit: string;
  clamped_mode: "DRY" | "RAIN" | "NORMAL" | "ALERT";
  compliant: boolean;
  note: string;
}

export interface EngineTraceFeatureDriver {
  name: string;
  label: string;
  importance_pct: number;
  direction?: "up" | "down";
}

export interface EngineTraceHawkesPoint {
  t_min: number;
  lambda: number;
  ml_p50?: number;
  ml_p90?: number;
}

export type EngineTraceIntensityPoint = EngineTraceHawkesPoint;

export interface EngineTraceHawkesStore {
  store_id: number;
  store_code: string;
  store_name: string;
  expected_orders_30m: number;
  peak_rate_per_min: number;
  current_pickers: number;
  required_pickers: number;
  recommended_flex_pickers: number;
  urgency: "CALM" | "WATCH" | "SURGE" | "CRITICAL";
  advisory: string;
  intensity_curve: EngineTraceHawkesPoint[];
  ml_p50_orders_30m?: number;
  ml_p90_orders_30m?: number;
  surge_probability?: number;
  ml_model_loaded?: boolean;
  weather_rain_prob_30m?: number;
  hawkes_mle_alpha?: number;
  hawkes_mle_beta?: number;
  top_features?: EngineTraceFeatureDriver[];
}

export interface EngineTraceMlDemandMetrics {
  loaded: boolean;
  model_name: string;
  wape_pct: number | null;
  p90_coverage_pct: number | null;
  mae: number | null;
  inference_ms: number | null;
  weather_source: string;
  cost_per_order_inr: string;
}

export interface DemandBaselineMetrics {
  mae: number;
  wape_pct: number;
  tweedie_deviance: number;
  p90_coverage_pct: number | null;
}

export interface DemandFeatureDriver {
  name: string;
  label: string;
  importance_pct: number;
}

export interface DemandTrainResponse {
  status: string;
  tenant_id: string;
  source_name: string;
  rows_used: number;
  buckets_built: number;
  train_ms: number;
  onnx_size_kb: number;
  model_name: string;
  metrics: {
    lightgbm_tweedie: DemandBaselineMetrics;
    naive_seasonal: DemandBaselineMetrics;
    ewma: DemandBaselineMetrics;
    fixed_hawkes: DemandBaselineMetrics;
  };
  top_features: DemandFeatureDriver[];
  hawkes_mle_summary: {
    avg_mu: number;
    avg_alpha: number;
    avg_beta: number;
    stores_fitted: number;
  };
  notes: string[];
}

export interface EngineTraceH3Cell {
  h3_cell: string;
  x_km: number;
  z_km: number;
  intensity: number;
  speed_mult: number;
  kind: "demand" | "waterlog" | "gridlock";
}

export type EngineTraceEventType =
  | "BATCH_FORMED"
  | "ORDER_DEFERRED"
  | "FAILOVER_TRIGGERED"
  | "SKU_SUBSTITUTED"
  | "RESCUE_DISPATCHED"
  | "RAIN_CAP_ENGAGED"
  | "REPOSITION_CMD"
  | "THERMAL_CLAMP";

export interface EngineTraceEvent {
  id: string;
  sim_min: number;
  clock: string;
  type: EngineTraceEventType;
  severity: "info" | "warning" | "critical" | "success";
  title: string;
  detail: string;
  target_type: "store" | "rider" | "order" | null;
  target_id: number | null;
}

export interface EngineTraceResponse {
  session_id: string;
  tenant_id: string;
  city_id: string;
  sim_min: number;
  clock: string;
  source: "backend_engine" | "local_twin_trace";
  regime: string;
  is_raining: boolean;
  solver_backend: string;
  solver_latency_ms: number;
  max_batch_cap: number;
  active_order_count: number;
  deferred_order_ids: number[];
  stages: EngineTraceStage[];
  batches: EngineTraceBatchItem[];
  candidate_batch_count: number;
  singleton_count: number;
  batched_order_count: number;
  routing_decisions: EngineTraceOrderRouting[];
  safety_gauges: EngineTraceSafetyGauge[];
  hawkes_stores: EngineTraceHawkesStore[];
  h3_cells: EngineTraceH3Cell[];
  h3_forecast_cells?: EngineTraceH3Cell[];
  ml_demand_metrics?: EngineTraceMlDemandMetrics;
  events: EngineTraceEvent[];
}
