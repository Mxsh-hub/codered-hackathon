import { env } from "@/config/env";
import type {
  ActiveObstacleItem,
  BenchmarkRunInput,
  BenchmarkScorecard,
  ChaosPresetResult,
  CheckoutQuoteInput,
  CheckoutQuoteResult,
  CopilotQueryInput,
  CopilotQueryResult,
  CreateSessionInput,
  DarkStoreDbItem,
  DbHealthStatus,
  DisruptionToggleInput,
  DisruptionToggleResult,
  GatewayHealth,
  ObstacleCreateInput,
  ObstacleListResult,
  ObstaclePatchInput,
  OperatorOverrideInput,
  OperatorOverrideResult,
  OrderDbItem,
  OrderTrackStatus,
  PersistRunResult,
  PlaceOrderInput,
  PlaceOrderResult,
  RiderIncidentDbItem,
  RiderTelemetryDbItem,
  RiderTelemetryInput,
  RiderTelemetryResult,
  SessionSummary,
  SimulationRunItem,
  SkuListResult,
  SkuSubstituteDbItem,
  StoreInventoryInput,
  StoreInventoryResult,
  TickTelemetryPoint,
} from "@/types";
import { requestJson, requestText } from "./client";

export const pulseApi = {
  // -------------------------------------------------------------------------
  // Health & Diagnostics
  // -------------------------------------------------------------------------
  getGatewayHealth(signal?: AbortSignal): Promise<GatewayHealth> {
    return requestJson<GatewayHealth>("/health", { signal, timeoutMs: 4_000 });
  },

  getDbHealth(signal?: AbortSignal): Promise<DbHealthStatus> {
    return requestJson<DbHealthStatus>("/api/v1/db/health", {
      signal,
      timeoutMs: 5_000,
    });
  },

  // -------------------------------------------------------------------------
  // Engine Sessions
  // -------------------------------------------------------------------------
  createSession(
    req: CreateSessionInput = {},
    signal?: AbortSignal,
  ): Promise<SessionSummary> {
    return requestJson<SessionSummary>("/api/v1/engine/sessions", {
      method: "POST",
      body: req,
      signal,
    });
  },

  getSession(sessionId: string, signal?: AbortSignal): Promise<SessionSummary> {
    return requestJson<SessionSummary>(
      `/api/v1/engine/sessions/${encodeURIComponent(sessionId)}`,
      { signal },
    );
  },

  deleteSession(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, string>> {
    return requestJson<Record<string, string>>(
      `/api/v1/engine/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE", signal },
    );
  },

  // -------------------------------------------------------------------------
  // Checkout & Order Tracking
  // -------------------------------------------------------------------------
  quoteCheckout(
    req: CheckoutQuoteInput,
    signal?: AbortSignal,
  ): Promise<CheckoutQuoteResult> {
    return requestJson<CheckoutQuoteResult>("/api/v1/checkout/quote", {
      method: "POST",
      body: {
        session_id: req.session_id,
        lat: req.lat,
        lon: req.lon,
        x_km: req.x_km ?? req.pos?.x,
        z_km: req.z_km ?? req.pos?.z,
        sku_ids: req.sku_ids ?? [],
        item_count: req.item_count,
        basket_value_inr: req.basket_value_inr ?? 350,
        basket_weight_kg: req.basket_weight_kg,
        is_gated_society: req.is_gated_society ?? false,
        accepts_substitution: req.accepts_substitution ?? true,
        promised_sla_min: req.promised_sla_min ?? 10,
        use_routing_provider: req.use_routing_provider ?? false,
      },
      signal,
    });
  },

  placeOrder(
    req: PlaceOrderInput,
    signal?: AbortSignal,
  ): Promise<PlaceOrderResult> {
    return requestJson<PlaceOrderResult>("/api/v1/orders", {
      method: "POST",
      body: {
        session_id: req.session_id,
        lat: req.lat,
        lon: req.lon,
        x_km: req.x_km ?? req.pos?.x,
        z_km: req.z_km ?? req.pos?.z,
        sku_ids: req.sku_ids ?? [],
        item_count: req.item_count ?? req.itemCount,
        basket_value_inr: req.basket_value_inr ?? req.basketValueInr,
        basket_weight_kg: req.basket_weight_kg,
        is_gated_society: req.is_gated_society ?? req.isGatedSociety ?? false,
        accepts_substitution:
          req.accepts_substitution ?? req.acceptSubstitution ?? true,
        accepts_flex_nudge:
          req.accepts_flex_nudge ?? req.acceptFlexSlot ?? false,
        promised_sla_min: req.promised_sla_min ?? 10,
        customer_label: req.customer_label ?? req.label,
        order_id: req.order_id,
      },
      signal,
    });
  },

  trackOrder(
    orderId: number,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<OrderTrackStatus> {
    return requestJson<OrderTrackStatus>(
      `/api/v1/orders/${encodeURIComponent(String(orderId))}/track`,
      {
        query: { session_id: sessionId },
        signal,
      },
    );
  },

  // -------------------------------------------------------------------------
  // Ops Controls (Disruptions & Overrides)
  // -------------------------------------------------------------------------
  toggleDisruption(
    sessionId: string,
    req: DisruptionToggleInput,
    signal?: AbortSignal,
  ): Promise<DisruptionToggleResult> {
    return requestJson<DisruptionToggleResult>(
      `/api/v1/ops/${encodeURIComponent(sessionId)}/disruption`,
      {
        method: "POST",
        body: {
          type: req.type,
          store_id: req.storeId,
          active: req.active,
          params: req.params ?? {},
        },
        signal,
      },
    );
  },

  applyOverride(
    sessionId: string,
    req: OperatorOverrideInput,
    signal?: AbortSignal,
  ): Promise<OperatorOverrideResult> {
    return requestJson<OperatorOverrideResult>(
      `/api/v1/ops/${encodeURIComponent(sessionId)}/override`,
      {
        method: "POST",
        body: {
          kill_switch_to_baseline: req.killSwitchToBaseline,
          max_batch_override: req.maxBatchOverride,
          nudge_credit_inr: req.nudgeCreditInr,
          force_rebalance: req.forceRebalance,
        },
        signal,
      },
    );
  },

  // -------------------------------------------------------------------------
  // Chaos & Obstacle Studio
  // -------------------------------------------------------------------------
  listObstacles(
    sessionId: string,
    opts: { exportYaml?: boolean; activeOnly?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<ObstacleListResult> {
    return requestJson<ObstacleListResult>(
      `/api/v1/chaos/${encodeURIComponent(sessionId)}/obstacles`,
      {
        query: {
          export_yaml: opts.exportYaml,
          active_only: opts.activeOnly,
        },
        signal,
      },
    );
  },

  createObstacle(
    sessionId: string,
    req: ObstacleCreateInput,
    signal?: AbortSignal,
  ): Promise<ActiveObstacleItem> {
    return requestJson<ActiveObstacleItem>(
      `/api/v1/chaos/${encodeURIComponent(sessionId)}/obstacles`,
      {
        method: "POST",
        body: req,
        signal,
      },
    );
  },

  patchObstacle(
    sessionId: string,
    obstacleId: string,
    req: ObstaclePatchInput,
    signal?: AbortSignal,
  ): Promise<ActiveObstacleItem> {
    return requestJson<ActiveObstacleItem>(
      `/api/v1/chaos/${encodeURIComponent(sessionId)}/obstacles/${encodeURIComponent(obstacleId)}`,
      {
        method: "PATCH",
        body: req,
        signal,
      },
    );
  },

  deleteObstacle(
    sessionId: string,
    obstacleId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, string>> {
    return requestJson<Record<string, string>>(
      `/api/v1/chaos/${encodeURIComponent(sessionId)}/obstacles/${encodeURIComponent(obstacleId)}`,
      {
        method: "DELETE",
        signal,
      },
    );
  },

  applyChaosPreset(
    sessionId: string,
    presetName: string,
    opts: { startMin?: number; durationMin?: number } = {},
    signal?: AbortSignal,
  ): Promise<ChaosPresetResult> {
    return requestJson<ChaosPresetResult>(
      `/api/v1/chaos/${encodeURIComponent(sessionId)}/presets/${encodeURIComponent(presetName)}`,
      {
        method: "POST",
        query: {
          start_min: opts.startMin,
          duration_min: opts.durationMin,
        },
        signal,
      },
    );
  },

  exportObstaclesYaml(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    return requestText(
      `/api/v1/chaos/${encodeURIComponent(sessionId)}/obstacles/export/yaml`,
      { signal },
    );
  },

  // -------------------------------------------------------------------------
  // Live Telemetry Webhooks
  // -------------------------------------------------------------------------
  sendRiderTelemetry(
    riderId: number,
    req: RiderTelemetryInput,
    signal?: AbortSignal,
  ): Promise<RiderTelemetryResult> {
    return requestJson<RiderTelemetryResult>(
      `/api/v1/live/riders/${encodeURIComponent(String(riderId))}/telemetry`,
      {
        method: "POST",
        body: req,
        signal,
      },
    );
  },

  updateStoreInventory(
    storeId: number,
    req: StoreInventoryInput,
    signal?: AbortSignal,
  ): Promise<StoreInventoryResult> {
    return requestJson<StoreInventoryResult>(
      `/api/v1/live/stores/${encodeURIComponent(String(storeId))}/inventory`,
      {
        method: "POST",
        body: req,
        signal,
      },
    );
  },

  // -------------------------------------------------------------------------
  // Benchmarks
  // -------------------------------------------------------------------------
  runBenchmark(
    req: BenchmarkRunInput,
    signal?: AbortSignal,
  ): Promise<BenchmarkScorecard> {
    return requestJson<BenchmarkScorecard>("/api/v1/benchmarks/run", {
      method: "POST",
      body: req,
      timeoutMs: env.benchmarkTimeoutMs,
      signal,
    });
  },

  getBenchmarkScorecard(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<BenchmarkScorecard> {
    return requestJson<BenchmarkScorecard>(
      `/api/v1/benchmarks/${encodeURIComponent(jobId)}/scorecard`,
      { signal },
    );
  },

  // -------------------------------------------------------------------------
  // Database / Telemetry History
  // -------------------------------------------------------------------------
  listDarkStores(signal?: AbortSignal): Promise<DarkStoreDbItem[]> {
    return requestJson<DarkStoreDbItem[]>("/api/v1/db/dark-stores", {
      signal,
    });
  },

  listSkus(
    params: {
      abc_class?: "A" | "B" | "C";
      category?: string;
      bulky_only?: boolean;
      search?: string;
      limit?: number;
      offset?: number;
    } = {},
    signal?: AbortSignal,
  ): Promise<SkuListResult> {
    return requestJson<SkuListResult>("/api/v1/db/skus", {
      query: params,
      signal,
    });
  },

  getSkuSubstitutes(
    skuId: string,
    signal?: AbortSignal,
  ): Promise<SkuSubstituteDbItem[]> {
    return requestJson<SkuSubstituteDbItem[]>(
      `/api/v1/db/skus/${encodeURIComponent(skuId)}/substitutes`,
      { signal },
    );
  },

  listRuns(signal?: AbortSignal): Promise<SimulationRunItem[]> {
    return requestJson<SimulationRunItem[]>("/api/v1/db/runs", { signal });
  },

  getRun(runId: string, signal?: AbortSignal): Promise<SimulationRunItem> {
    return requestJson<SimulationRunItem>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}`,
      { signal },
    );
  },

  listRunOrders(
    runId: string,
    params: {
      status?: string;
      assigned_store?: number;
      substituted?: boolean;
      limit?: number;
      offset?: number;
    } = {},
    signal?: AbortSignal,
  ): Promise<OrderDbItem[]> {
    return requestJson<OrderDbItem[]>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}/orders`,
      { query: params, signal },
    );
  },

  listRunTickTelemetry(
    runId: string,
    params: { limit?: number; offset?: number } = {},
    signal?: AbortSignal,
  ): Promise<TickTelemetryPoint[]> {
    return requestJson<TickTelemetryPoint[]>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}/telemetry/ticks`,
      { query: params, signal },
    );
  },

  listRunRiderTelemetry(
    runId: string,
    params: { rider_id?: number; limit?: number; offset?: number } = {},
    signal?: AbortSignal,
  ): Promise<RiderTelemetryDbItem[]> {
    return requestJson<RiderTelemetryDbItem[]>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}/telemetry/riders`,
      { query: params, signal },
    );
  },

  listRunObstacles(
    runId: string,
    activeOnly = false,
    signal?: AbortSignal,
  ): Promise<ActiveObstacleItem[]> {
    return requestJson<ActiveObstacleItem[]>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}/obstacles`,
      { query: { active_only: activeOnly }, signal },
    );
  },

  listRunIncidents(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RiderIncidentDbItem[]> {
    return requestJson<RiderIncidentDbItem[]>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}/incidents`,
      { signal },
    );
  },

  persistRun(runId: string, signal?: AbortSignal): Promise<PersistRunResult> {
    return requestJson<PersistRunResult>(
      `/api/v1/db/runs/${encodeURIComponent(runId)}/persist`,
      {
        method: "POST",
        timeoutMs: env.benchmarkTimeoutMs,
        signal,
      },
    );
  },

  // -------------------------------------------------------------------------
  // Operations Copilot (OpenRouter Nemotron / Gemini + Read-Only DB Views)
  // -------------------------------------------------------------------------
  queryCopilot(
    req: CopilotQueryInput,
    signal?: AbortSignal,
  ): Promise<CopilotQueryResult> {
    return requestJson<CopilotQueryResult>("/api/v1/ops/copilot/query", {
      method: "POST",
      body: {
        session_id: req.session_id,
        question: req.question,
        include_baseline_comparison: req.include_baseline_comparison ?? true,
      },
      timeoutMs: env.copilotTimeoutMs,
      signal,
    });
  },
};
