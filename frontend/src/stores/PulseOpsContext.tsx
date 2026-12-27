"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { env } from "@/config/env";
import { useOpsSettings } from "@/hooks/useOpsSettings";
import {
  localKmToLatlon,
  mapBackendSnapshotToPolicySnapshot,
  mapPlaceOrderToActiveOrder,
  pulseApi,
} from "@/services/api";
import {
  FULL_PULSE_FLAGS,
  generateOrderStream,
  SinglePolicySimulator,
} from "@/services/simulation/engine";
import { buildOperationalIncidents } from "@/services/simulation/operationalAdapter";
import {
  BENGALURU_DARK_STORES,
  SCENARIOS,
  SKU_CATALOG,
} from "@/services/simulation/scenarios";
import type {
  ActiveOrderState,
  DecomposedETA,
  LiveOverrides,
  PolicySnapshot,
  ScenarioId,
  SimulationKPIs,
  Vec2Km,
} from "@/services/simulation/types";
import { OpsWebSocketClient } from "@/services/websocket";
import type {
  ActiveObstacleItem,
  ActiveOverridesState,
  BackendOperationalRegime,
  BackendOpsWsSnapshot,
  BenchmarkRunInput,
  BenchmarkScorecard,
  CheckoutQuoteInput,
  CheckoutQuoteResult,
  ConnectionMode,
  CopilotExchange,
  CopilotQueryResult,
  DbHealthStatus,
  GatewayHealth,
  IncidentEvaluateInput,
  IncidentEvaluateResult,
  ObstacleCreateInput,
  OperatorOverrideInput,
  OpsNavSection,
  OrderDbItem,
  OrderTrackStatus,
  PersistRunResult,
  PlaceOrderInput,
  PulseOpsContextValue,
  RuntimeMode,
  SelectedMapEntity,
  SimulationRunItem,
  TickTelemetryPoint,
  WsConnectionStatus,
} from "@/types";

export type { PulseOpsContextValue, SelectedMapEntity };

const PulseOpsContext = createContext<PulseOpsContextValue | null>(null);

const DEFAULT_OVERRIDES: ActiveOverridesState = {
  killSwitchToBaseline: false,
  maxBatchOverride: null,
  nudgeCreditInr: null,
};

function createSeededOperationalSim(
  scenarioId: ScenarioId = "SC-01",
  targetMin?: number,
  seed?: number,
): SinglePolicySimulator {
  const baseScenario = SCENARIOS[scenarioId] ?? SCENARIOS["SC-01"];
  const scenario =
    seed !== undefined ? { ...baseScenario, seed } : baseScenario;
  const { orders } = generateOrderStream(scenario);
  const sim = new SinglePolicySimulator(
    "pulse",
    scenario,
    orders,
    FULL_PULSE_FLAGS,
  );
  const minute =
    targetMin ??
    (scenarioId === "SC-01" ? env.localFallbackDemoMinute : 0);
  const ticks = Math.floor(minute / (scenario.tickSec / 60));
  for (let i = 0; i < ticks; i++) {
    sim.stepTick();
  }
  return sim;
}

function resolveSkuIdsFromInput(params: {
  sku_ids?: string[];
  skuNames?: string[];
  hasHighVelSku?: boolean;
}): string[] {
  if (Array.isArray(params.sku_ids) && params.sku_ids.length > 0) {
    return params.sku_ids;
  }
  if (Array.isArray(params.skuNames) && params.skuNames.length > 0) {
    const matched = params.skuNames
      .map((name) => {
        const q = name.trim().toLowerCase();
        return SKU_CATALOG.find(
          (sku) =>
            sku.id.toLowerCase() === q || sku.name.toLowerCase() === q,
        )?.id;
      })
      .filter((id): id is string => Boolean(id));
    if (matched.length > 0) return matched;
  }
  if (params.hasHighVelSku) {
    return ["sku-milk", "sku-bread"];
  }
  return ["sku-chips"];
}

function buildLocalQuoteResult(
  sim: SinglePolicySimulator,
  snap: PolicySnapshot,
  params: CheckoutQuoteInput,
): CheckoutQuoteResult {
  const pos = params.pos ?? {
    x: params.x_km ?? 0,
    z: params.z_km ?? 0,
  };
  const itemCount =
    params.item_count ?? Math.max(1, params.sku_ids?.length ?? 2);
  const hasHighVel =
    params.hasHighVelSku ??
    Boolean(
      params.sku_ids?.some((id) =>
        SKU_CATALOG.find((s) => s.id === id)?.isHighVelocity,
      ),
    );
  const eta = sim.estimateCustomerETA(
    pos,
    itemCount,
    hasHighVel,
    params.accepts_substitution ?? true,
    params.accepts_flex_nudge ?? false,
    undefined,
    params.is_gated_society ?? false,
  );
  const nearestStoreId = BENGALURU_DARK_STORES.reduce(
    (best, st) => {
      const d = Math.hypot(st.pos.x - pos.x, st.pos.z - pos.z);
      return d < best.dist ? { id: st.id, dist: d } : best;
    },
    { id: 0, dist: Infinity },
  ).id;

  return {
    session_id: null,
    store_id: eta.assignedStoreId,
    store_name: eta.assignedStoreName,
    eta_point_min: eta.totalMin,
    eta_low_min: eta.lowMin,
    eta_high_min: eta.highMin,
    decomposed_stages: {
      pick_queue_min: eta.pickQueueMin,
      pick_pack_min: eta.pickPackMin,
      rider_sync_min: eta.riderSyncMin,
      transit_min: eta.transitMin,
      handover_min: eta.handoverMin,
      residual_adjust_min: eta.residualAdjustMin,
    },
    stockout_swaps: eta.stockoutDetected
      ? [
          {
            original_sku_id: "sku-milk",
            substitute_sku_id: "sku-paneer",
            original_name: "Nandini GoodLife Milk 1L",
            substitute_name: "Milky Mist Paneer 200g",
            similarity: 0.91,
          },
        ]
      : [],
    flex_slot_nudge: eta.flexNudgeAvailable
      ? {
          available: true,
          extra_min: 5,
          credit_inr: 10,
          label: "+5 min flex slot for ₹10 instant credit",
        }
      : null,
    bulky_throttled: false,
    was_failover: eta.assignedStoreId !== nearestStoreId,
    regime: snap.regime,
    reason:
      eta.assignedStoreId !== nearestStoreId
        ? "cross_store_failover"
        : "nearest_home_store",
    quote_latency_ms: 1.2,
  };
}

function buildLocalTrackStatus(
  order: ActiveOrderState,
  snap: PolicySnapshot,
): OrderTrackStatus {
  const rider =
    order.riderId !== null
      ? snap.riders.find((r) => r.id === order.riderId)
      : undefined;
  const store = snap.stores.find((s) => s.id === order.assignedStoreId);
  const custLatLon = localKmToLatlon(order.pos.x, order.pos.z);
  const riderLatLon = rider
    ? localKmToLatlon(rider.pos.x, rider.pos.z)
    : null;
  const elapsed = Math.max(0, snap.simMin - order.placedMin);
  const remaining =
    order.status === "DELIVERED"
      ? 0
      : Math.max(0.5, Number((order.predictedEtaMin - elapsed).toFixed(1)));

  return {
    order_id: order.id,
    session_id: "local-fallback",
    status: order.status,
    assigned_store_id: order.assignedStoreId,
    assigned_store_name: store?.name ?? `Store ${order.assignedStoreId + 1}`,
    rider_id: order.riderId,
    rider_lat: riderLatLon?.lat ?? null,
    rider_lon: riderLatLon?.lon ?? null,
    rider_speed_kmh: rider?.currentSpeedKmh ?? null,
    customer_lat: custLatLon.lat,
    customer_lon: custLatLon.lon,
    batch_size: order.batchSize,
    promised_sla_min: order.promisedSlaMin,
    predicted_eta_min: order.predictedEtaMin,
    remaining_eta_min: remaining,
    stage_timestamps: {
      placed_min: order.placedMin,
      pick_start_min: order.pickStartMin || null,
      packed_min: order.packedMin || null,
      assigned_min: order.assignedMin || null,
      pickup_min: order.pickupMin || null,
      delivered_min: order.deliveredMin || null,
    },
    was_substituted: order.wasSubstituted,
    was_failover_store: order.wasFailoverStore,
    was_flex_nudged: order.wasFlexNudged,
    decomposed_stages: order.etaBreakdown
      ? {
          pick_queue_min: order.etaBreakdown.pickQueueMin,
          pick_pack_min: order.etaBreakdown.pickPackMin,
          rider_sync_min: order.etaBreakdown.riderSyncMin,
          transit_min: order.etaBreakdown.transitMin,
          handover_min: order.etaBreakdown.handoverMin,
          residual_adjust_min: order.etaBreakdown.residualAdjustMin,
        }
      : null,
  };
}

export function PulseOpsProvider({
  children,
  initialSection = "overview",
  initialSession,
}: {
  children: React.ReactNode;
  initialSection?: OpsNavSection;
  initialSession?: string;
}) {
  const simRef = useRef<SinglePolicySimulator | null>(null);
  if (simRef.current === null) {
    simRef.current = createSeededOperationalSim("SC-01");
  }

  const localOverridesRef = useRef<LiveOverrides>({
    forceRain: null,
    forceStockoutDS1: null,
    forceFleetDrop: null,
  });

  const [snapshot, setSnapshot] = useState<PolicySnapshot>(() =>
    simRef.current!.getSnapshot(),
  );
  const snapshotRef = useRef<PolicySnapshot>(snapshot);
  snapshotRef.current = snapshot;

  const { settings, hydrated, updateSetting, resetSettings } = useOpsSettings();

  const [activeSection, setActiveSection] =
    useState<OpsNavSection>(initialSection);
  const [isLiveTicking, setIsLiveTicking] = useState(true);
  const [selectedMapEntity, setSelectedMapEntity] =
    useState<SelectedMapEntity | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [selectedRiderId, setSelectedRiderId] = useState<number | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<number>(0);
  const [selectedLocality, setSelectedLocality] =
    useState<string>("All locations");
  const [acknowledgedIncidentIds, setAcknowledgedIncidentIds] = useState<
    string[]
  >([]);
  const [lastCustomerOrderId, setLastCustomerOrderId] = useState<number | null>(
    null,
  );

  // Backend & WS state
  const [connectionMode, setConnectionMode] =
    useState<ConnectionMode>("connecting");
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>("disconnected");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    env.defaultRuntimeMode,
  );
  const [scenarioId, setScenarioId] = useState<ScenarioId>(
    env.defaultScenarioId,
  );
  const [rawRegime, setRawRegime] =
    useState<BackendOperationalRegime>("NORMAL");
  const [brokenDownRiderIds, setBrokenDownRiderIds] = useState<number[]>([]);
  const [playbackSpeed, setPlaybackSpeedState] = useState<number>(1);
  const [gatewayHealth, setGatewayHealth] = useState<GatewayHealth | null>(
    null,
  );
  const [dbHealth, setDbHealth] = useState<DbHealthStatus | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);

  // Baseline, overrides & chaos
  const [baselineKpis, setBaselineKpis] = useState<SimulationKPIs | null>(null);
  const [activeObstacles, setActiveObstacles] = useState<ActiveObstacleItem[]>(
    [],
  );
  const [activeOverrides, setActiveOverrides] =
    useState<ActiveOverridesState>(DEFAULT_OVERRIDES);

  // Checkout & order tracking
  const [lastQuoteResult, setLastQuoteResult] =
    useState<CheckoutQuoteResult | null>(null);
  const [trackedOrder, setTrackedOrder] = useState<OrderTrackStatus | null>(
    null,
  );

  // Benchmarks & DB runs
  const [benchmarkJob, setBenchmarkJob] = useState<BenchmarkScorecard | null>(
    null,
  );
  const [persistedRuns, setPersistedRuns] = useState<SimulationRunItem[]>([]);

  // Operations Copilot
  const [copilotMessages, setCopilotMessages] = useState<CopilotExchange[]>([]);
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotError, setCopilotError] = useState<string | null>(null);

  const wsClientRef = useRef<OpsWebSocketClient | null>(null);
  const sessionGenRef = useRef(0);
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;
  const connectionModeRef = useRef<ConnectionMode>(connectionMode);
  connectionModeRef.current = connectionMode;
  const scenarioIdRef = useRef<ScenarioId>(scenarioId);
  scenarioIdRef.current = scenarioId;
  const runtimeModeRef = useRef<RuntimeMode>(runtimeMode);
  runtimeModeRef.current = runtimeMode;
  const playbackSpeedRef = useRef<number>(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;

  const shouldWsPlay =
    isLiveTicking &&
    (runtimeMode === "HYBRID" || (!settings.reducedMotion && activeSection !== "simulation-lab"));
  const shouldWsPlayRef = useRef(shouldWsPlay);
  shouldWsPlayRef.current = shouldWsPlay;

  // Sync default locality once settings hydrate
  useEffect(() => {
    if (hydrated && settings.defaultLocality) {
      setSelectedLocality(settings.defaultLocality);
    }
  }, [hydrated, settings.defaultLocality]);

  const applyWsSnapshot = useCallback((wsSnap: BackendOpsWsSnapshot) => {
    const mapped = mapBackendSnapshotToPolicySnapshot(
      wsSnap,
      snapshotRef.current,
    );
    snapshotRef.current = mapped.snapshot;
    setSnapshot(mapped.snapshot);
    setBaselineKpis(mapped.baselineKpis);
    setRawRegime(mapped.rawRegime);
    setBrokenDownRiderIds(mapped.brokenDownRiderIds);
    setActiveOverrides(mapped.activeOverrides);
    setActiveObstacles(wsSnap.active_obstacles ?? []);
  }, []);

  const closeActiveWs = useCallback(() => {
    if (wsClientRef.current) {
      wsClientRef.current.close();
      wsClientRef.current = null;
    }
    setWsStatus("disconnected");
  }, []);

  const refreshRuns = useCallback(async () => {
    try {
      const runs = await pulseApi.listRuns();
      setPersistedRuns(runs);
    } catch {
      // Non-fatal if DB or runs endpoint unavailable
    }
  }, []);

  const bootstrapBackendSession = useCallback(
    async (opts?: {
      attach?: string;
      scenarioId?: ScenarioId;
      mode?: RuntimeMode;
      seed?: number;
      initialSimMin?: number;
    }) => {
      const gen = ++sessionGenRef.current;
      bootstrapAbortRef.current?.abort();
      const controller = new AbortController();
      bootstrapAbortRef.current = controller;

      const targetScenario = opts?.scenarioId ?? scenarioIdRef.current;
      const targetMode = opts?.mode ?? runtimeModeRef.current;
      const targetInitialMin = opts?.initialSimMin ?? env.initialDemoMinute;

      setScenarioId(targetScenario);
      setRuntimeMode(targetMode);
      setConnectionMode("connecting");
      setBackendError(null);
      closeActiveWs();

      try {
        let gwHealth: GatewayHealth;
        let dbStat: DbHealthStatus | null;
        try {
          [gwHealth, dbStat] = await Promise.all([
            pulseApi.getGatewayHealth(controller.signal),
            pulseApi.getDbHealth(controller.signal).catch(() => null),
          ]);
        } catch (firstErr) {
          if (controller.signal.aborted || gen !== sessionGenRef.current) {
            return;
          }
          // Retry once after 4s to absorb Render free-tier cold-start / rolling restart 502s
          await new Promise<void>((resolve) => {
            const t = window.setTimeout(resolve, 4000);
            controller.signal.addEventListener(
              "abort",
              () => {
                window.clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          if (controller.signal.aborted || gen !== sessionGenRef.current) {
            return;
          }
          try {
            [gwHealth, dbStat] = await Promise.all([
              pulseApi.getGatewayHealth(controller.signal),
              pulseApi.getDbHealth(controller.signal).catch(() => null),
            ]);
          } catch {
            throw firstErr;
          }
        }
        if (gen !== sessionGenRef.current) return;
        setGatewayHealth(gwHealth);
        if (dbStat) setDbHealth(dbStat);

        const created = opts?.attach ? await pulseApi.getSession(opts.attach, controller.signal) : await pulseApi.createSession(
          {
            mode: targetMode,
            scenario_id: targetScenario,
            seed: opts?.seed,
            initial_sim_min: targetInitialMin,
          },
          controller.signal,
        );
        if (gen !== sessionGenRef.current) return;

        setRuntimeMode(created.mode);
        setScenarioId(created.scenario_id as ScenarioId);
        setSessionId(created.session_id);
        setConnectionMode("backend");
        setRawRegime(created.regime);
        setBackendError(null);

        const client = new OpsWebSocketClient(created.session_id, {
          onSnapshot: (wsSnap) => {
            if (gen !== sessionGenRef.current) return;
            applyWsSnapshot(wsSnap);
          },
          onStatusChange: (status) => {
            if (gen !== sessionGenRef.current) return;
            setWsStatus(status);
          },
          onSessionNotFound: () => {
            if (gen !== sessionGenRef.current) return;
            // A shared order link must never reconnect to an unrelated world.
            void bootstrapBackendSession({
              attach: opts?.attach,
              scenarioId: scenarioIdRef.current,
              mode: runtimeModeRef.current,
            });
          },
          onError: (msg) => {
            if (gen !== sessionGenRef.current) return;
            setBackendError(msg);
          },
        });

        wsClientRef.current = client;
        client.connect();
        client.setSpeed(playbackSpeedRef.current);
        if (!opts?.attach && targetInitialMin === 0) {
          client.step(4);
        }
        if (shouldWsPlayRef.current) {
          client.play();
        } else {
          client.pause();
        }

        void refreshRuns();
      } catch (err) {
        if (controller.signal.aborted || gen !== sessionGenRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to reach Rapid Flow FastAPI backend";
        setBackendError(msg);
        setSessionId(null);
        setConnectionMode("local-fallback");
        setWsStatus("disconnected");

        if (opts?.attach) return;

        // Sync local fallback simulator to requested scenario/minute
        const localSim = createSeededOperationalSim(
          targetScenario,
          opts?.initialSimMin ??
            (targetScenario === "SC-01" ? env.localFallbackDemoMinute : 0),
          opts?.seed,
        );
        simRef.current = localSim;
        const nextSnap = localSim.getSnapshot(localOverridesRef.current);
        snapshotRef.current = nextSnap;
        setSnapshot(nextSnap);
        setRawRegime(nextSnap.regime);
      }
    },
    [applyWsSnapshot, closeActiveWs, refreshRuns],
  );

  // Initial backend connection on mount
  useEffect(() => {
    void bootstrapBackendSession({
      attach: initialSession,
      scenarioId: env.defaultScenarioId,
      mode: initialSession ? "HYBRID" : env.defaultRuntimeMode,
      initialSimMin: env.initialDemoMinute,
    });

    return () => {
      sessionGenRef.current += 1;
      bootstrapAbortRef.current?.abort();
      if (wsClientRef.current) {
        wsClientRef.current.close();
        wsClientRef.current = null;
      }
    };
  }, [bootstrapBackendSession, initialSession]);

  // Sync play/pause & playback speed over WebSocket when backend is active
  useEffect(() => {
    if (connectionMode !== "backend" || !wsClientRef.current) return;
    if (shouldWsPlay) {
      wsClientRef.current.play();
    } else {
      wsClientRef.current.pause();
    }
  }, [connectionMode, shouldWsPlay]);

  // Local fallback tick loop ONLY when backend is unreachable
  useEffect(() => {
    if (connectionMode !== "local-fallback") return;
    if (!isLiveTicking || settings.reducedMotion) return;
    if (activeSection === "simulation-lab") return;

    const timer = window.setInterval(() => {
      const sim = simRef.current;
      if (!sim) return;
      if (sim.simMin >= 775) {
        const refreshed = createSeededOperationalSim(scenarioIdRef.current);
        simRef.current = refreshed;
        const next = refreshed.getSnapshot(localOverridesRef.current);
        snapshotRef.current = next;
        setSnapshot(next);
        setRawRegime(next.regime);
      } else {
        sim.stepTick(localOverridesRef.current);
        const next = sim.getSnapshot(localOverridesRef.current);
        snapshotRef.current = next;
        setSnapshot(next);
        setRawRegime(next.regime);
      }
    }, 1800);

    return () => window.clearInterval(timer);
  }, [connectionMode, isLiveTicking, settings.reducedMotion, activeSection]);

  const setPlaybackSpeed = useCallback((speed: number) => {
    const clamped = Math.max(0.25, Math.min(50, speed));
    setPlaybackSpeedState(clamped);
    playbackSpeedRef.current = clamped;
    if (connectionModeRef.current === "backend" && wsClientRef.current) {
      wsClientRef.current.setSpeed(clamped);
    }
  }, []);

  const stepSimulation = useCallback((ticks = 1) => {
    if (connectionModeRef.current === "backend" && wsClientRef.current) {
      wsClientRef.current.step(ticks);
      return;
    }
    const sim = simRef.current;
    if (!sim) return;
    for (let i = 0; i < Math.max(1, ticks); i++) {
      sim.stepTick(localOverridesRef.current);
    }
    const next = sim.getSnapshot(localOverridesRef.current);
    snapshotRef.current = next;
    setSnapshot(next);
    setRawRegime(next.regime);
  }, []);

  const jumpToMinute = useCallback(
    async (targetMin: number, preserveObstacles = true) => {
      if (connectionModeRef.current === "backend" && wsClientRef.current) {
        wsClientRef.current.jump(targetMin, preserveObstacles);
        return;
      }
      const nextSim = createSeededOperationalSim(
        scenarioIdRef.current,
        targetMin,
      );
      simRef.current = nextSim;
      const next = nextSim.getSnapshot(localOverridesRef.current);
      snapshotRef.current = next;
      setSnapshot(next);
      setRawRegime(next.regime);
    },
    [],
  );

  const switchSessionConfig = useCallback(
    async (opts: {
      scenarioId?: ScenarioId;
      mode?: RuntimeMode;
      seed?: number;
      initialSimMin?: number;
    }) => {
      await bootstrapBackendSession(opts);
    },
    [bootstrapBackendSession],
  );

  const resetOperationalSnapshot = useCallback(() => {
    localOverridesRef.current = {
      forceRain: null,
      forceStockoutDS1: null,
      forceFleetDrop: null,
    };
    const nextLocal = createSeededOperationalSim(scenarioIdRef.current);
    simRef.current = nextLocal;
    setLastCustomerOrderId(null);
    setTrackedOrder(null);

    if (connectionModeRef.current === "backend") {
      void bootstrapBackendSession({
        scenarioId: scenarioIdRef.current,
        mode: runtimeModeRef.current,
      });
      return;
    }

    const next = nextLocal.getSnapshot();
    snapshotRef.current = next;
    setSnapshot(next);
    setRawRegime(next.regime);
  }, [bootstrapBackendSession]);

  const refreshHealth = useCallback(async () => {
    try {
      const [gw, db] = await Promise.all([
        pulseApi.getGatewayHealth(),
        pulseApi.getDbHealth().catch(() => null),
      ]);
      setGatewayHealth(gw);
      if (db) setDbHealth(db);
      setBackendError(null);

      // Auto-upgrade from local-fallback if backend comes back online
      if (connectionModeRef.current === "local-fallback") {
        await bootstrapBackendSession({
          attach: initialSession,
          scenarioId: scenarioIdRef.current,
          mode: runtimeModeRef.current,
        });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Backend health check failed";
      setBackendError(msg);
      setGatewayHealth(null);
    }
  }, [bootstrapBackendSession, initialSession]);

  // Gently auto-reconnect from local-fallback if Render free tier finishes waking up
  useEffect(() => {
    if (connectionMode !== "local-fallback") return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      if (attempts >= 3 || connectionModeRef.current !== "local-fallback") {
        window.clearInterval(timer);
        return;
      }
      attempts += 1;
      void refreshHealth();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [connectionMode, refreshHealth]);

  const refreshObstacles = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (connectionModeRef.current !== "backend" || !sid) return;
    try {
      const res = await pulseApi.listObstacles(sid);
      setActiveObstacles(res.obstacles);
    } catch {
      // Non-fatal
    }
  }, []);

  const toggleDisruption = useCallback(
    async (params: {
      type: "RAIN" | "STOCKOUT" | "FLEET_DROP";
      storeId?: number;
      active: boolean;
    }) => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current === "backend" && sid) {
        const res = await pulseApi.toggleDisruption(sid, params);
        setRawRegime(res.regime);
        await refreshObstacles();
        // Nudge WS if paused so state reflects immediately
        if (!shouldWsPlayRef.current) {
          wsClientRef.current?.step(1);
        }
        return;
      }

      // Local fallback override
      const nextOverrides = { ...localOverridesRef.current };
      if (params.type === "RAIN") {
        nextOverrides.forceRain = params.active;
      } else if (params.type === "STOCKOUT") {
        nextOverrides.forceStockoutDS1 = params.active;
      } else if (params.type === "FLEET_DROP") {
        nextOverrides.forceFleetDrop = params.active;
      }
      localOverridesRef.current = nextOverrides;
      if (simRef.current) {
        const nextSnap = simRef.current.getSnapshot(nextOverrides);
        snapshotRef.current = nextSnap;
        setSnapshot(nextSnap);
        setRawRegime(nextSnap.regime);
      }
    },
    [refreshObstacles],
  );

  const applyOverride = useCallback(async (params: OperatorOverrideInput) => {
    const sid = sessionIdRef.current;
    if (connectionModeRef.current === "backend" && sid) {
      const res = await pulseApi.applyOverride(sid, params);
      setRawRegime(res.regime);
      setActiveOverrides({
        killSwitchToBaseline: Boolean(res.overrides.kill_switch_to_baseline),
        maxBatchOverride:
          typeof res.overrides.max_batch_override === "number"
            ? res.overrides.max_batch_override
            : null,
        nudgeCreditInr:
          typeof res.overrides.nudge_credit_inr === "number"
            ? res.overrides.nudge_credit_inr
            : null,
      });
      if (!shouldWsPlayRef.current) {
        wsClientRef.current?.step(1);
      }
      return;
    }

    setActiveOverrides((prev) => ({
      killSwitchToBaseline:
        params.killSwitchToBaseline ?? prev.killSwitchToBaseline,
      maxBatchOverride:
        params.maxBatchOverride !== undefined
          ? params.maxBatchOverride
          : prev.maxBatchOverride,
      nudgeCreditInr:
        params.nudgeCreditInr !== undefined
          ? params.nudgeCreditInr
          : prev.nudgeCreditInr,
    }));
  }, []);

  const applyChaosPreset = useCallback(
    async (
      presetName: string,
      opts?: { startMin?: number; durationMin?: number },
    ) => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current !== "backend" || !sid) return;
      const res = await pulseApi.applyChaosPreset(sid, presetName, opts);
      setRawRegime(res.regime);
      await refreshObstacles();
      if (!shouldWsPlayRef.current) {
        wsClientRef.current?.step(1);
      }
    },
    [refreshObstacles],
  );

  const createObstacle = useCallback(
    async (req: ObstacleCreateInput) => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current !== "backend" || !sid) return;
      await pulseApi.createObstacle(sid, req);
      await refreshObstacles();
      if (!shouldWsPlayRef.current) {
        wsClientRef.current?.step(1);
      }
    },
    [refreshObstacles],
  );

  const removeObstacle = useCallback(
    async (obstacleId: string) => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current !== "backend" || !sid) return;
      await pulseApi.deleteObstacle(sid, obstacleId);
      await refreshObstacles();
      if (!shouldWsPlayRef.current) {
        wsClientRef.current?.step(1);
      }
    },
    [refreshObstacles],
  );

  const toggleAcknowledgeIncident = useCallback((id: string) => {
    setAcknowledgedIncidentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const viewEntityOnMap = useCallback((entity: SelectedMapEntity) => {
    setSelectedMapEntity(entity);
    setActiveSection("live-operations");
  }, []);

  const estimateCustomerQuote = useCallback(
    (params: {
      pos: Vec2Km;
      itemCount: number;
      hasHighVelSku: boolean;
      acceptSubstitution: boolean;
      acceptFlexSlot: boolean;
      isGatedSociety: boolean;
    }): DecomposedETA => {
      return simRef.current!.estimateCustomerETA(
        params.pos,
        params.itemCount,
        params.hasHighVelSku,
        params.acceptSubstitution,
        params.acceptFlexSlot,
        undefined,
        params.isGatedSociety,
      );
    },
    [],
  );

  const placeDemoCustomerOrder = useCallback(
    (params: {
      pos: Vec2Km;
      label: string;
      itemCount: number;
      basketValueInr: number;
      skuNames: string[];
      hasHighVelSku: boolean;
      acceptSubstitution: boolean;
      acceptFlexSlot: boolean;
      isGatedSociety: boolean;
    }): ActiveOrderState => {
      const created = simRef.current!.injectCustomerOrder(params);
      simRef.current!.stepTick(localOverridesRef.current);
      const next = simRef.current!.getSnapshot(localOverridesRef.current);
      if (connectionModeRef.current !== "backend") {
        snapshotRef.current = next;
        setSnapshot(next);
      }
      setLastCustomerOrderId(created.id);
      return next.activeOrders.find((o) => o.id === created.id) ?? created;
    },
    [],
  );

  const quoteCheckout = useCallback(
    async (params: CheckoutQuoteInput): Promise<CheckoutQuoteResult> => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current === "backend" && sid) {
        try {
          const skuIds = resolveSkuIdsFromInput(params);
          const result = await pulseApi.quoteCheckout({
            ...params,
            session_id: params.session_id ?? sid,
            sku_ids: skuIds,
          });
          setLastQuoteResult(result);
          return result;
        } catch (err) {
          // Graceful fallback only on network/transport failure
          if (!(err instanceof Error && "isNetworkError" in err)) {
            // Still surface local estimate if backend unavailable
            const localFallback = buildLocalQuoteResult(
              simRef.current!,
              snapshotRef.current,
              params,
            );
            setLastQuoteResult(localFallback);
            return localFallback;
          }
        }
      }
      const localResult = buildLocalQuoteResult(
        simRef.current!,
        snapshotRef.current,
        params,
      );
      setLastQuoteResult(localResult);
      return localResult;
    },
    [],
  );

  const refreshOrderTrack = useCallback(
    async (orderId: number): Promise<OrderTrackStatus | null> => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current === "backend" && sid) {
        try {
          const track = await pulseApi.trackOrder(orderId, sid);
          setTrackedOrder(track);
          return track;
        } catch {
          // Fall through to snapshot-derived tracking if order isn't found yet
        }
      }
      const found =
        snapshotRef.current.activeOrders.find((o) => o.id === orderId) ??
        snapshotRef.current.recentDelivered.find((o) => o.id === orderId);
      if (!found) return null;
      const localTrack = buildLocalTrackStatus(found, snapshotRef.current);
      setTrackedOrder(localTrack);
      return localTrack;
    },
    [],
  );

  const placeOrder = useCallback(
    async (params: PlaceOrderInput): Promise<ActiveOrderState> => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current === "backend" && sid) {
        const skuIds = resolveSkuIdsFromInput(params);
        const placed = await pulseApi.placeOrder({
          ...params,
          session_id: params.session_id ?? sid,
          sku_ids: skuIds,
        });
        const activeOrder = mapPlaceOrderToActiveOrder(placed, params);
        setLastCustomerOrderId(activeOrder.id);

        // Optimistically insert into snapshot so UI updates before next WS frame
        const prev = snapshotRef.current;
        const alreadyPresent = prev.activeOrders.some(
          (o) => o.id === activeOrder.id,
        );
        if (!alreadyPresent) {
          const updatedSnap: PolicySnapshot = {
            ...prev,
            activeOrders: [activeOrder, ...prev.activeOrders],
          };
          snapshotRef.current = updatedSnap;
          setSnapshot(updatedSnap);
        }

        if (!shouldWsPlayRef.current) {
          wsClientRef.current?.step(1);
        }
        void refreshOrderTrack(activeOrder.id);
        return activeOrder;
      }

      // Local simulator fallback
      const localOrder = placeDemoCustomerOrder({
        pos: params.pos ?? {
          x: params.x_km ?? 0,
          z: params.z_km ?? 0,
        },
        label: params.customer_label ?? params.label ?? "Customer Order",
        itemCount: params.item_count ?? params.itemCount ?? 2,
        basketValueInr: params.basket_value_inr ?? params.basketValueInr ?? 350,
        skuNames: params.skuNames ?? ["Milk 1L", "Bread"],
        hasHighVelSku: params.hasHighVelSku ?? true,
        acceptSubstitution:
          params.accepts_substitution ?? params.acceptSubstitution ?? true,
        acceptFlexSlot:
          params.accepts_flex_nudge ?? params.acceptFlexSlot ?? false,
        isGatedSociety: params.is_gated_society ?? params.isGatedSociety ?? false,
      });
      setTrackedOrder(buildLocalTrackStatus(localOrder, snapshotRef.current));
      return localOrder;
    },
    [placeDemoCustomerOrder, refreshOrderTrack],
  );

  // Keep trackedOrder synced from live WS snapshot updates when an order is tracked
  useEffect(() => {
    if (lastCustomerOrderId === null) return;
    const match =
      snapshot.activeOrders.find((o) => o.id === lastCustomerOrderId) ??
      snapshot.recentDelivered.find((o) => o.id === lastCustomerOrderId);
    if (match) {
      setTrackedOrder((prev) => {
        const nextLocal = buildLocalTrackStatus(match, snapshot);
        return prev && prev.order_id === match.id
          ? {
              ...prev,
              ...nextLocal,
              session_id: sessionId ?? prev.session_id,
              decomposed_stages:
                prev.decomposed_stages ?? nextLocal.decomposed_stages,
            }
          : {
              ...nextLocal,
              session_id: sessionId ?? nextLocal.session_id,
            };
      });
    }
  }, [lastCustomerOrderId, snapshot, sessionId]);

  const runBackendBenchmark = useCallback(
    async (req: BenchmarkRunInput): Promise<BenchmarkScorecard> => {
      let current = await pulseApi.runBenchmark(req);
      setBenchmarkJob(current);

      let attempts = 0;
      while (
        (current.status === "pending" || current.status === "running") &&
        attempts < 90
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 600));
        current = await pulseApi.getBenchmarkScorecard(current.job_id);
        setBenchmarkJob(current);
        attempts += 1;
      }

      if (current.status === "completed") {
        void refreshRuns();
      }
      return current;
    },
    [refreshRuns],
  );

  const persistCurrentRun =
    useCallback(async (): Promise<PersistRunResult | null> => {
      const sid = sessionIdRef.current;
      if (connectionModeRef.current !== "backend" || !sid) return null;
      const result = await pulseApi.persistRun(sid);
      await refreshRuns();
      return result;
    }, [refreshRuns]);

  const loadRunTelemetry = useCallback(
    async (
      runId: string,
    ): Promise<{ ticks: TickTelemetryPoint[]; orders: OrderDbItem[] }> => {
      const [ticks, orders] = await Promise.all([
        pulseApi.listRunTickTelemetry(runId),
        pulseApi.listRunOrders(runId),
      ]);
      return { ticks, orders };
    },
    [],
  );

  const askCopilot = useCallback(
    async (
      question: string,
      includeBaselineComparison = true,
      opts?: {
        deepExplain?: boolean;
        incidentPhotoBase64?: string | null;
        incidentPhotoMimeType?: string;
      },
    ): Promise<CopilotQueryResult | null> => {
      const trimmed = question.trim();
      if (!trimmed) return null;

      const deepExplain = Boolean(opts?.deepExplain);
      const hasPhoto = Boolean(opts?.incidentPhotoBase64);
      const exchangeId = `copilot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const timestampIso = new Date().toISOString();

      setCopilotLoading(true);
      setCopilotError(null);
      try {
        const result = await pulseApi.queryCopilot({
          session_id: sessionIdRef.current ?? undefined,
          question: trimmed,
          include_baseline_comparison: includeBaselineComparison,
          mode: deepExplain ? "deep-explain" : "decision-2",
          deep_explain: deepExplain,
          incident_photo_base64: opts?.incidentPhotoBase64 ?? undefined,
          incident_photo_mime_type: opts?.incidentPhotoMimeType ?? "image/jpeg",
        });
        setCopilotMessages((prev) => [
          ...prev,
          {
            id: exchangeId,
            question: trimmed,
            timestampIso,
            hasPhoto,
            deepExplain,
            result,
            error: null,
          },
        ]);
        return result;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Operations Copilot query failed";
        setCopilotError(msg);
        setCopilotMessages((prev) => [
          ...prev,
          {
            id: exchangeId,
            question: trimmed,
            timestampIso,
            hasPhoto,
            deepExplain,
            result: null,
            error: msg,
          },
        ]);
        return null;
      } finally {
        setCopilotLoading(false);
      }
    },
    [],
  );

  const evaluateIncidentPhoto = useCallback(
    async (
      req: IncidentEvaluateInput,
    ): Promise<IncidentEvaluateResult | null> => {
      if (!req.incident_photo_base64.trim()) return null;

      const trimmedNote = req.note?.trim();
      const label = trimmedNote
        ? `Inspect incident photo: ${trimmedNote}`
        : "Inspect attached incident photo";
      const exchangeId = `incident-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const timestampIso = new Date().toISOString();

      setCopilotLoading(true);
      setCopilotError(null);
      try {
        const incidentResult = await pulseApi.evaluateIncident({
          ...req,
          session_id: req.session_id ?? sessionIdRef.current ?? undefined,
        });
        setCopilotMessages((prev) => [
          ...prev,
          {
            id: exchangeId,
            question: label,
            timestampIso,
            hasPhoto: true,
            deepExplain: false,
            result: null,
            incidentResult,
            error: null,
          },
        ]);
        return incidentResult;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Incident photo inspection failed";
        setCopilotError(msg);
        setCopilotMessages((prev) => [
          ...prev,
          {
            id: exchangeId,
            question: label,
            timestampIso,
            hasPhoto: true,
            deepExplain: false,
            result: null,
            incidentResult: null,
            error: msg,
          },
        ]);
        return null;
      } finally {
        setCopilotLoading(false);
      }
    },
    [],
  );

  const clearCopilotHistory = useCallback(() => {
    setCopilotMessages([]);
    setCopilotError(null);
  }, []);

  const incidents = useMemo(
    () => buildOperationalIncidents(snapshot, acknowledgedIncidentIds),
    [snapshot, acknowledgedIncidentIds],
  );

  const activeIncidentCount = useMemo(
    () => incidents.filter((inc) => inc.status === "Active").length,
    [incidents],
  );

  const value: PulseOpsContextValue = {
    snapshot,
    snapshotRef,
    activeSection,
    setActiveSection,
    isLiveTicking,
    setIsLiveTicking,
    resetOperationalSnapshot,
    selectedMapEntity,
    setSelectedMapEntity,
    selectedOrderId,
    setSelectedOrderId,
    selectedRiderId,
    setSelectedRiderId,
    selectedStoreId,
    setSelectedStoreId,
    selectedLocality,
    setSelectedLocality,
    acknowledgedIncidentIds,
    toggleAcknowledgeIncident,
    incidents,
    activeIncidentCount,
    viewEntityOnMap,
    estimateCustomerQuote,
    placeDemoCustomerOrder,
    lastCustomerOrderId,
    settings,
    updateSetting,
    resetSettings,

    // Backend/WS Connection & Session
    connectionMode,
    wsStatus,
    sessionId,
    runtimeMode,
    scenarioId,
    rawRegime,
    brokenDownRiderIds,
    playbackSpeed,
    setPlaybackSpeed,
    stepSimulation,
    jumpToMinute,
    switchSessionConfig,
    gatewayHealth,
    dbHealth,
    backendError,
    refreshHealth,

    // Baseline, Disruptions, Overrides & Chaos
    baselineKpis,
    activeObstacles,
    activeOverrides,
    toggleDisruption,
    applyOverride,
    applyChaosPreset,
    createObstacle,
    removeObstacle,
    refreshObstacles,

    // Async Checkout & Live Tracking
    lastQuoteResult,
    quoteCheckout,
    placeOrder,
    trackedOrder,
    refreshOrderTrack,

    // Benchmarks & DB Persistence
    benchmarkJob,
    runBackendBenchmark,
    persistedRuns,
    refreshRuns,
    persistCurrentRun,
    loadRunTelemetry,

    // Operations Copilot
    copilotMessages,
    copilotLoading,
    copilotError,
    askCopilot,
    evaluateIncidentPhoto,
    clearCopilotHistory,
  };

  return (
    <PulseOpsContext.Provider value={value}>
      {children}
    </PulseOpsContext.Provider>
  );
}

export function usePulseOps(): PulseOpsContextValue {
  const ctx = useContext(PulseOpsContext);
  if (!ctx) {
    throw new Error("usePulseOps must be used inside PulseOpsProvider");
  }
  return ctx;
}
