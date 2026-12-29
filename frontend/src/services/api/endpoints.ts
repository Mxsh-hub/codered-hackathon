import { env, resolveApiBaseUrl } from "@/config/env";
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
  DemandTrainResponse,
  DisruptionToggleInput,
  DisruptionToggleResult,
  EconomicsPnlSummary,
  EconomicsPnlSummaryQuery,
  EngineTraceResponse,
  GatewayHealth,
  IncidentEvaluateInput,
  IncidentEvaluateResult,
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
  ReplayCompactReport,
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
  TenantCostConfig,
  TickTelemetryPoint,
} from "@/types";
import { requestJson, requestMultipartJson, requestText } from "./client";
import type {
  CfoPnlApiResponse,
  CityConfigItem,
  CreateCityInput,
  PickerQueueResponse,
  PitchStoryboardResponse,
  ReplayJobResponse,
  ReplayPresetItem,
  ShiftForecastResponse,
  UnitEconomicsRequestPayload,
  UploadCityStoresInput,
} from "@/types";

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
  // BYO-CSV Replay & Editable CFO Unit Economics
  // -------------------------------------------------------------------------
  calculateUnitEconomics(
    req: UnitEconomicsRequestPayload,
    signal?: AbortSignal,
  ): Promise<CfoPnlApiResponse> {
    return requestJson<CfoPnlApiResponse>("/api/v1/replay/unit-economics", {
      method: "POST",
      body: req,
      signal,
    });
  },

  listReplayPresets(signal?: AbortSignal): Promise<ReplayPresetItem[]> {
    return requestJson<ReplayPresetItem[]>("/api/v1/replay/presets", {
      signal,
      timeoutMs: 8_000,
    });
  },

  runReplayPreset(
    presetId: string,
    opts: { presetSeed?: number; maxDurationMin?: number } = {},
    signal?: AbortSignal,
  ): Promise<ReplayJobResponse> {
    return requestJson<ReplayJobResponse>(
      `/api/v1/replay/presets/${encodeURIComponent(presetId)}/run`,
      {
        method: "POST",
        query: {
          preset_seed: opts.presetSeed,
          max_duration_min: opts.maxDurationMin,
        },
        signal,
      },
    );
  },

  uploadReplayFile(
    file: File,
    opts: { presetSeed?: number; maxDurationMin?: number } = {},
    signal?: AbortSignal,
  ): Promise<ReplayJobResponse> {
    const fd = new FormData();
    fd.append("file", file);
    if (opts.presetSeed !== undefined) {
      fd.append("preset_seed", String(opts.presetSeed));
    }
    if (opts.maxDurationMin !== undefined) {
      fd.append("max_duration_min", String(opts.maxDurationMin));
    }
    return requestMultipartJson<ReplayJobResponse>("/api/v1/replay/upload", fd, {
      timeoutMs: env.benchmarkTimeoutMs,
      signal,
    });
  },

  trainDemandModel(
    input: { file?: File; preset_id?: string },
    signal?: AbortSignal,
  ): Promise<DemandTrainResponse> {
    const fd = new FormData();
    if (input.file) {
      fd.append("file", input.file);
    }
    if (input.preset_id) {
      fd.append("preset_id", input.preset_id);
    }
    return requestMultipartJson<DemandTrainResponse>(
      "/api/v1/replay/train-demand",
      fd,
      {
        timeoutMs: env.benchmarkTimeoutMs,
        signal,
      },
    );
  },

  listReplayJobs(signal?: AbortSignal): Promise<ReplayJobResponse[]> {
    return requestJson<ReplayJobResponse[]>("/api/v1/replay/jobs", { signal });
  },

  getReplayJob(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<ReplayJobResponse> {
    return requestJson<ReplayJobResponse>(
      `/api/v1/replay/jobs/${encodeURIComponent(jobId)}`,
      { signal },
    );
  },

  getReplayReport(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<ReplayCompactReport> {
    return requestJson<ReplayCompactReport>(
      `/api/v1/replay/${encodeURIComponent(jobId)}/report`,
      { signal },
    );
  },

  getReplayDownloadUrl(
    jobId: string,
    format: "json" | "csv" = "json",
  ): string {
    const base = resolveApiBaseUrl();
    return `${base}/api/v1/replay/${encodeURIComponent(jobId)}/download?format=${encodeURIComponent(format)}`;
  },

  downloadReplay(
    jobId: string,
    format: "json" | "csv" = "json",
    signal?: AbortSignal,
  ): Promise<string> {
    return requestText(
      `/api/v1/replay/${encodeURIComponent(jobId)}/download`,
      {
        query: { format },
        signal,
      },
    );
  },

  getEconomicsPnlSummary(
    query: EconomicsPnlSummaryQuery = {},
    signal?: AbortSignal,
  ): Promise<EconomicsPnlSummary> {
    return requestJson<EconomicsPnlSummary>("/api/v1/economics/pnl-summary", {
      query: {
        replay_job_id: query.replay_job_id,
        session_id: query.session_id,
        realized_capture_pct: query.realized_capture_pct,
        stores_count: query.stores_count,
        orders_per_store_per_day: query.orders_per_store_per_day,
        currency_code: query.currency_code,
      },
      signal,
    });
  },

  getTenantCostConfig(signal?: AbortSignal): Promise<TenantCostConfig> {
    return requestJson<TenantCostConfig>("/api/v1/economics/cost-config", {
      signal,
    });
  },

  updateTenantCostConfig(
    cfg: Partial<TenantCostConfig>,
    signal?: AbortSignal,
  ): Promise<TenantCostConfig> {
    return requestJson<TenantCostConfig>("/api/v1/economics/cost-config", {
      method: "PUT",
      body: cfg,
      signal,
    });
  },

  // -------------------------------------------------------------------------
  // Operations Copilot (Gemini Decision 2 + Optional Deep Explain Narrative)
  // -------------------------------------------------------------------------
  queryCopilot(
    req: CopilotQueryInput,
    signal?: AbortSignal,
  ): Promise<CopilotQueryResult> {
    const deepExplain = Boolean(req.deep_explain || req.mode === "deep-explain");
    return requestJson<CopilotQueryResult>("/api/v1/ops/copilot/query", {
      method: "POST",
      body: {
        session_id: req.session_id,
        question: req.question,
        include_baseline_comparison: req.include_baseline_comparison ?? true,
        mode: deepExplain ? "deep-explain" : "decision-2",
        deep_explain: deepExplain,
        incident_photo_base64: req.incident_photo_base64 ?? undefined,
        incident_photo_mime_type: req.incident_photo_mime_type ?? "image/jpeg",
      },
      timeoutMs: deepExplain ? env.copilotTimeoutMs : env.decisionTimeoutMs,
      signal,
    });
  },

  evaluateIncident(
    req: IncidentEvaluateInput,
    signal?: AbortSignal,
  ): Promise<IncidentEvaluateResult> {
    return requestJson<IncidentEvaluateResult>(
      "/api/v1/ops/copilot/evaluate-incident",
      {
        method: "POST",
        body: {
          session_id: req.session_id,
          incident_photo_base64: req.incident_photo_base64,
          incident_photo_mime_type: req.incident_photo_mime_type,
          note: req.note ?? "",
          rider_id: req.rider_id,
          order_id: req.order_id,
        },
        timeoutMs: env.decisionTimeoutMs,
        signal,
      },
    );
  },

  // -------------------------------------------------------------------------
  // Phase 4: Multi-City Tenants, Pitch Storyboard, Shift Forecast & Picker
  // -------------------------------------------------------------------------
  listCities(signal?: AbortSignal): Promise<CityConfigItem[]> {
    return requestJson<CityConfigItem[]>("/api/v1/tenants/cities", {
      signal,
      timeoutMs: 6_000,
    });
  },

  createCity(
    req: CreateCityInput,
    signal?: AbortSignal,
  ): Promise<CityConfigItem> {
    return requestJson<CityConfigItem>("/api/v1/tenants/cities", {
      method: "POST",
      body: req,
      signal,
    });
  },

  uploadCityStores(
    req: UploadCityStoresInput,
    signal?: AbortSignal,
  ): Promise<CityConfigItem> {
    const fd = new FormData();
    fd.append("file", req.file);
    fd.append("city_id", req.city_id);
    fd.append("display_name", req.display_name);
    if (req.circuity_factor !== undefined) {
      fd.append("circuity_factor", String(req.circuity_factor));
    }
    if (req.timezone !== undefined) {
      fd.append("timezone", req.timezone);
    }
    return requestMultipartJson<CityConfigItem>(
      "/api/v1/tenants/cities/upload",
      fd,
      {
        timeoutMs: env.benchmarkTimeoutMs,
        signal,
      },
    );
  },

  getPitchStoryboard(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<PitchStoryboardResponse> {
    return requestJson<PitchStoryboardResponse>(
      `/api/v1/ops/${encodeURIComponent(sessionId)}/pitch-storyboard`,
      {
        signal,
        timeoutMs: 6_000,
      },
    );
  },

  getShiftForecast(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ShiftForecastResponse> {
    return requestJson<ShiftForecastResponse>(
      `/api/v1/ops/${encodeURIComponent(sessionId)}/shift-forecast`,
      {
        signal,
        timeoutMs: 6_000,
      },
    );
  },

  getPickerQueue(
    sessionId: string,
    storeId?: number,
    signal?: AbortSignal,
  ): Promise<PickerQueueResponse> {
    return requestJson<PickerQueueResponse>(
      `/api/v1/ops/${encodeURIComponent(sessionId)}/picker-queue`,
      {
        query: storeId !== undefined ? { store_id: storeId } : undefined,
        signal,
        timeoutMs: 6_000,
      },
    );
  },

  getEngineTrace(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<EngineTraceResponse> {
    return requestJson<EngineTraceResponse>(
      `/api/v1/ops/${encodeURIComponent(sessionId)}/engine-trace`,
      {
        signal,
        timeoutMs: 6_000,
      },
    );
  },
};
