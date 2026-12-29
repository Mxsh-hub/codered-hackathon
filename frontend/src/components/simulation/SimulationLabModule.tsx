"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  BarChart3,
  CheckCircle2,
  CloudRain,
  Database,
  PackageX,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Sliders,
  Sparkles,
  TrendingUp,
  Truck,
  WifiOff,
} from "lucide-react";
import { SimulationDisruptionControls } from "./SimulationDisruptionControls";
import { CfoUnitEconomicsCard } from "@/components/dashboard/CfoUnitEconomicsCard";
import { PerformanceAnalyticsSection } from "@/components/dashboard/PerformanceAnalyticsSection";
import { ReplayAuditPanel } from "@/components/simulation/ReplayAuditPanel";
import {
  PulseSegmented,
  PulseTrendLineChart,
  PulseWorkloadTreemap,
} from "@/components/ui/analytics-primitives";
import { cn } from "@/lib";
import {
  DualSimulationController,
  runCustomScenarioSimulation,
  runReproducibleBenchmark,
} from "@/services/simulation/engine";
import {
  BENGALURU_DARK_STORES,
  SCENARIOS,
} from "@/services/simulation/scenarios";
import type {
  BenchmarkReport,
  PolicyMode,
  PolicySnapshot,
  ScenarioId,
  SimulationKPIs,
} from "@/services/simulation/types";
import {
  VERIFIED_BENCHMARK_RESULTS,
  VERIFIED_SC01_ABLATION,
} from "@/services/simulation/verifiedBenchmarks";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { ActiveObstacleItem, OrderDbItem, SelectedMapEntity, TickTelemetryPoint } from "@/types";
import type { StreetMapLayers } from "@/services/simulation/streetMapOverlay";

const StreetMapCanvas = dynamic(() => import("@/components/maps/StreetMapCanvas"), {
  ssr: false,
  loading: () => <div role="status" className="absolute inset-0 grid place-content-center bg-track-dark text-sm">Loading street map…</div>,
});

// Lab replays have their own simulation state, independent of live Ops incidents.
const replayObstacles: ActiveObstacleItem[] = [];

function readKpiNum(
  rec: Record<string, unknown> | null | undefined,
  keys: string[],
): number | null {
  if (!rec) return null;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

type LabStage = "configure" | "playback" | "results" | "benchmarks";

interface LabConfig {
  scenarioId: ScenarioId;
  seed: number;
  demandScale: number;
  fleetScale: number;
  rainEnabled: boolean;
  stockoutStoreId: number | null;
  durationMin: number;
}

const RF_EASE = [0.22, 1, 0.36, 1] as const;

const PRESET_EXPERIMENTS: Array<{
  id: string;
  label: string;
  subtitle: string;
  badge: string;
  icon: typeof TrendingUp;
  iconTone: string;
  apply: (prev: LabConfig) => LabConfig;
}> = [
  {
    id: "peak-surge",
    label: "Evening peak surge",
    subtitle: "High demand wave across all 5 Bengaluru hubs",
    badge: "+20% demand",
    icon: TrendingUp,
    iconTone: "bg-pulse-wash text-amber-text",
    apply: () => ({
      scenarioId: "SC-01",
      seed: 2026,
      demandScale: 1.2,
      fleetScale: 1.0,
      rainEnabled: false,
      stockoutStoreId: null,
      durationMin: 960,
    }),
  },
  {
    id: "monsoon",
    label: "Monsoon corridor slowdown",
    subtitle: "Reduced corridor speeds + wet-road rider attrition",
    badge: "Rain 16 km/h",
    icon: CloudRain,
    iconTone: "bg-rain-wash text-teal-text",
    apply: () => ({
      scenarioId: "SC-02",
      seed: 2027,
      demandScale: 1.0,
      fleetScale: 1.0,
      rainEnabled: true,
      stockoutStoreId: null,
      durationMin: 960,
    }),
  },
  {
    id: "cold-chain",
    label: "Cold-chain stock-out",
    subtitle: "DS-1 Koramangala SKU shock with neighbour failover",
    badge: "DS-1 shock",
    icon: PackageX,
    iconTone: "bg-alarm-wash text-alarm-text",
    apply: () => ({
      scenarioId: "SC-01",
      seed: 2026,
      demandScale: 1.05,
      fleetScale: 1.0,
      rainEnabled: false,
      stockoutStoreId: 0,
      durationMin: 960,
    }),
  },
  {
    id: "constrained-fleet",
    label: "Constrained-fleet experiment",
    subtitle: "Full 5 dark stores with -30% fewer riders + +15% demand",
    badge: "70% fleet",
    icon: Truck,
    iconTone: "bg-mint text-surface",
    apply: () => ({
      scenarioId: "SC-03",
      seed: 2028,
      demandScale: 1.15,
      fleetScale: 0.7,
      rainEnabled: true,
      stockoutStoreId: 0,
      durationMin: 960,
    }),
  },
];

const JUMP_MARKERS = [
  { label: "17:30 Base", min: 630 },
  { label: "18:15 Peak", min: 675 },
  { label: "18:40 Rain", min: 700 },
  { label: "18:55 Stock-out", min: 715 },
  { label: "19:25 Recovery", min: 745 },
];

export function SimulationLabModule() {
  const {
    settings,
    connectionMode,
    benchmarkJob,
    runBackendBenchmark,
    persistedRuns,
    refreshRuns,
    persistCurrentRun,
    loadRunTelemetry,
  } = usePulseOps();

  const [stage, setStage] = useState<LabStage>("configure");
  const [config, setConfig] = useState<LabConfig>({
    scenarioId: "SC-01",
    seed: 2026,
    demandScale: 1.0,
    fleetScale: 1.0,
    rainEnabled: true,
    stockoutStoreId: 0,
    durationMin: 960,
  });

  const controllerRef = useRef<DualSimulationController | null>(null);
  const [mapSelection, setMapSelection] = useState<SelectedMapEntity | null>(null);
  const mapLayers = useMemo<StreetMapLayers>(() => ({
    showStores: true,
    showRiders: true,
    showDestinations: true,
    showRoutes: settings.showRoutesByDefault,
    showBatchedOnly: false,
    showDelayedOnly: false,
    showDisruptions: true,
    showLabels: settings.showMapLabels,
    showBatchArcs: true,
    showH3Heatmap: false,
  }), [settings.showRoutesByDefault, settings.showMapLabels]);
  const [playbackMode, setPlaybackMode] = useState<PolicyMode>("pulse");
  const [isPlaying, setIsPlaying] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(
    settings.defaultPlaybackSpeed,
  );
  const [playbackTickVersion, setPlaybackTickVersion] = useState(0);

  const [runResult, setRunResult] = useState<{
    scenarioName: string;
    scenarioId: ScenarioId;
    seed: number;
    streamHash: string;
    totalOrders: number;
    fleetScale: number;
    demandScale: number;
    kpis: SimulationKPIs;
    finalSnapshot: PolicySnapshot;
    executedAt: string;
  } | null>(null);

  const [benchmarkReport, setBenchmarkReport] =
    useState<BenchmarkReport | null>(null);
  const [benchmarkLoading, setBenchmarkLoading] = useState(false);
  const [backendBenchLoading, setBackendBenchLoading] = useState(false);
  const [backendBenchError, setBackendBenchError] = useState<string | null>(
    null,
  );
  const [persistingRun, setPersistingRun] = useState(false);
  const [persistStatus, setPersistStatus] = useState<string | null>(null);
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);
  const [inspectedTelemetry, setInspectedTelemetry] = useState<{
    ticks: TickTelemetryPoint[];
    orders: OrderDbItem[];
  } | null>(null);
  const [loadingTelemetry, setLoadingTelemetry] = useState(false);
  const [resultsChartTab, setResultsChartTab] = useState(0);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new DualSimulationController(config.scenarioId);
    ctrl.jumpToMinute(685);
    controllerRef.current = ctrl;
    setMapSelection(null);
    setPlaybackTickVersion((v) => v + 1);
  }, [config.scenarioId]);

  useEffect(() => {
    if (stage !== "playback" || !isPlaying) return;

    const timer = window.setInterval(() => {
      const ctrl = controllerRef.current;
      if (!ctrl) return;
      if (ctrl.pulseSim.simMin >= ctrl.scenario.durationMin) {
        setIsPlaying(false);
        return;
      }
      ctrl.stepTicks(speedMultiplier === 1 ? 1 : speedMultiplier === 5 ? 2 : 4);
      setPlaybackTickVersion((v) => v + 1);
    }, 550);

    return () => window.clearInterval(timer);
  }, [stage, isPlaying, speedMultiplier]);

  const currentPlaybackSnap = useMemo(() => {
    void playbackTickVersion;
    const ctrl = controllerRef.current;
    if (!ctrl) return null;
    const full = ctrl.getSnapshot();
    const active = playbackMode === "pulse" ? full.pulse : full.baseline;
    return { full, active };
  }, [playbackTickVersion, playbackMode]);

  const executeCustomSimulation = (targetStage: LabStage) => {
    const res = runCustomScenarioSimulation({
      baseScenarioId: config.scenarioId,
      seed: config.seed,
      demandScale: config.demandScale,
      fleetScale: config.fleetScale,
      rainEnabled: config.rainEnabled,
      stockoutStoreId: config.stockoutStoreId,
      durationMin: config.durationMin,
    });

    setRunResult({
      scenarioName: res.scenario.name,
      scenarioId: res.scenario.id,
      seed: res.scenario.seed,
      streamHash: res.streamHash,
      totalOrders: res.pulseKpis.totalPlaced,
      fleetScale: config.fleetScale,
      demandScale: config.demandScale,
      kpis: res.pulseKpis,
      finalSnapshot: res.finalSnapshot,
      executedAt: new Date().toLocaleTimeString("en-IN", { hour12: false }),
    });

    if (controllerRef.current) {
      controllerRef.current.overrides = {
        forceRain: config.rainEnabled ? null : false,
        forceStockoutDS1: config.stockoutStoreId === 0 ? null : false,
        forceFleetDrop: config.fleetScale < 0.9 ? true : null,
      };
      controllerRef.current.jumpToMinute(685);
      setMapSelection(null);
      setPlaybackTickVersion((v) => v + 1);
    }

    setStage(targetStage);
  };

  const handleInstantOfflinePreview = (targetStage: LabStage = "results") => {
    executeCustomSimulation(targetStage);
  };

  const handleRunLiveBenchmark = () => {
    setBenchmarkLoading(true);
    window.setTimeout(() => {
      const report = runReproducibleBenchmark(config.scenarioId);
      setBenchmarkReport(report);
      setBenchmarkLoading(false);
    }, 30);
  };

  const handleRunBackendBenchmark = async (
    scenarios: ScenarioId[],
    targetStage?: LabStage,
  ) => {
    if (backendBenchLoading) return;
    setBackendBenchLoading(true);
    setBackendBenchError(null);
    try {
      const job = await runBackendBenchmark({
        scenarios,
        seed: config.seed,
        mode: "AB",
        verify_safety: true,
      });
      if (job.status === "failed") {
        setBackendBenchError(job.error ?? "Backend benchmark run failed.");
      } else if (targetStage) {
        setStage(targetStage);
      }
    } catch (err) {
      setBackendBenchError(
        err instanceof Error
          ? `${err.message} — use "Instant Offline Preview" below for browser-only fallback.`
          : "Backend benchmark run failed — use Instant Offline Preview below.",
      );
    } finally {
      setBackendBenchLoading(false);
    }
  };

  const handlePersistSession = async () => {
    setPersistingRun(true);
    setPersistStatus(null);
    try {
      const res = await persistCurrentRun();
      if (res) {
        setPersistStatus(
          `Persisted ${res.run_id.slice(0, 8)} (${res.orders_persisted} orders, DB synced: ${res.database_synced ? "yes" : "parquet/local"})`,
        );
      } else {
        setPersistStatus("Live backend session required to persist.");
      }
    } catch (err) {
      setPersistStatus(
        err instanceof Error ? err.message : "Failed to persist session",
      );
    } finally {
      setPersistingRun(false);
    }
  };

  const handleInspectRun = async (runId: string) => {
    setInspectedRunId(runId);
    setLoadingTelemetry(true);
    try {
      const data = await loadRunTelemetry(runId);
      setInspectedTelemetry(data);
    } catch {
      setInspectedTelemetry(null);
    } finally {
      setLoadingTelemetry(false);
    }
  };

  const dbTickSeries = useMemo(() => {
    if (!inspectedTelemetry?.ticks?.length) return [];
    const step = Math.max(1, Math.floor(inspectedTelemetry.ticks.length / 24));
    return inspectedTelemetry.ticks
      .filter((_, i) => i % step === 0)
      .map((t) => ({
        label: `${Math.round(t.sim_min)}m`,
        value: t.rolling_sla_pct,
        secondaryLabel: `${t.active_orders} active · ${t.regime}`,
      }));
  }, [inspectedTelemetry]);

  const verifiedBenchmark = VERIFIED_BENCHMARK_RESULTS[config.scenarioId];

  const hourlyTrendSeries = useMemo(() => {
    if (!runResult) return [];
    return runResult.kpis.hourly
      .filter((b) => b.orders > 0)
      .map((b) => ({
        label: b.label.slice(0, 5),
        value: resultsChartTab === 0 ? b.orders : b.avgDeliveryMin,
        secondaryLabel:
          resultsChartTab === 0
            ? `${b.slaPct.toFixed(0)}% SLA${b.isRainHour ? " · Rain" : ""}`
            : `${b.orders} orders${b.isRainHour ? " · Rain" : ""}`,
      }));
  }, [runResult, resultsChartTab]);

  const storeTreemapItems = useMemo(() => {
    if (!runResult) return [];
    const palette: { color: string; ink: "light" | "dark" }[] = [
      { color: "#202D29", ink: "light" },
      { color: "#477D85", ink: "light" },
      { color: "#718F70", ink: "light" },
      { color: "#E5AD48", ink: "dark" },
      { color: "#C9DDD2", ink: "dark" },
    ];
    return runResult.finalSnapshot.stores.map((st, idx) => ({
      id: st.code,
      name: `${st.code} · ${st.name}`,
      subtitle: `${Math.round(st.pickerUtilization * 100)}% picker load`,
      value: st.ordersServed,
      color: palette[idx % palette.length].color,
      ink: palette[idx % palette.length].ink,
    }));
  }, [runResult]);

  return (
    <div className="space-y-4">
      <nav
        aria-label="Simulation lab workflow stages"
        className="grid gap-1.5 rounded-panel border border-rule-dark bg-panel-dark p-2 sm:grid-cols-2 lg:grid-cols-4"
      >
        {(
          [
            ["configure", "1. Configure & presets", Sliders],
            ["playback", "2. Street map playback & events", Play],
            ["results", "3. Simulation results", BarChart3],
            ["benchmarks", "4. Benchmark comparisons", Sparkles],
          ] as const
        ).map(([id, label, Icon]) => {
          const active = stage === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? "step" : undefined}
              onClick={() => setStage(id)}
              className={cn(
                "relative inline-flex min-h-10 items-center justify-start gap-2 rounded-lg border px-3 py-2 text-left text-[13px] font-semibold transition-colors lg:justify-center",
                active
                  ? "border-forest text-sidebar-ink"
                  : "border-transparent text-soft-dark hover:bg-pulse-wash hover:text-surface",
              )}
            >
              {active && (
                <motion.span
                  layoutId="sim-lab-stage-pill"
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-[6px] bg-forest"
                  aria-hidden="true"
                />
              )}
              <Icon
                className={cn(
                  "relative z-10 h-3.5 w-3.5 transition-colors",
                  active ? "text-pulse" : "",
                )}
              />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </nav>

      <AnimatePresence mode="wait" initial={false}>
      {/* STAGE 1: CONFIGURE */}
      {stage === "configure" && (
        <motion.div
          key="stage-configure"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: RF_EASE }}
          className="grid grid-cols-1 gap-4 lg:grid-cols-12"
        >
          <div className="lg:col-span-12">
            <SimulationDisruptionControls />
          </div>
          <div className="space-y-3 lg:col-span-5">
            <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-[15px] font-semibold text-surface">
                  Experiment presets
                </h3>
                <span className="rounded-full bg-track-dark px-2 py-0.5 text-[11px] font-medium text-soft-dark">
                  2×2 quick start
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {PRESET_EXPERIMENTS.map((preset, idx) => {
                  const Icon = preset.icon;
                  const isActive = activePresetId === preset.id;
                  return (
                    <motion.button
                      key={preset.id}
                      type="button"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.24,
                        delay: idx * 0.04,
                        ease: RF_EASE,
                      }}
                      whileHover={{ y: -2 }}
                      whileTap={{ scale: 0.98 }}
                      onClick={() => {
                        setActivePresetId(preset.id);
                        setConfig(preset.apply);
                      }}
                      className={cn(
                        "group flex h-full flex-col justify-between rounded-[12px] border p-3.5 text-left transition-all duration-200",
                        isActive
                          ? "border-pulse bg-mint/45 shadow-[0_6px_18px_rgba(229,173,72,0.18)] ring-2 ring-pulse/55"
                          : "border-rule-dark bg-track-dark hover:border-forest/70 hover:bg-panel-dark hover:shadow-[0_6px_16px_rgba(25,44,38,0.07)]",
                      )}
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={cn(
                              "flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] transition-transform duration-200 group-hover:scale-105",
                              preset.iconTone,
                            )}
                          >
                            <Icon className="h-4 w-4" />
                          </span>
                          <span
                            className={cn(
                              "whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold",
                              isActive
                                ? "bg-pulse text-ink"
                                : "bg-panel-dark text-soft-dark",
                            )}
                          >
                            {preset.badge}
                          </span>
                        </div>
                        <div>
                          <p className="font-display text-[13.5px] font-semibold leading-snug text-surface">
                            {preset.label}
                          </p>
                          <p className="mt-1 text-[11.5px] leading-snug text-soft-dark">
                            {preset.subtitle}
                          </p>
                        </div>
                      </div>
                      <div className="mt-2.5 flex items-center justify-between text-[11px] font-medium">
                        <span
                          className={cn(
                            isActive ? "text-amber-text" : "text-teal-text",
                          )}
                        >
                          {isActive ? "Active preset" : "Apply preset"}
                        </span>
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full transition-colors",
                            isActive ? "bg-pulse" : "bg-rule-dark group-hover:bg-forest",
                          )}
                        />
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5 rounded-[14px] border border-rule-dark bg-panel-dark p-4 text-[13px] shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <p className="font-display text-[15px] font-semibold text-surface">
                Data provenance
              </p>
              <p className="leading-relaxed text-soft-dark">
                Runs the deterministic twin locally or via the Python simulation engine with live status polling. The browser simulator provides an explicit offline preview when the simulation engine is unreachable.
              </p>
            </div>
          </div>

          <div className="space-y-5 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] lg:col-span-7">
            <div className="border-b border-rule-dark pb-3">
              <h3 className="font-display text-[15px] font-semibold text-surface">
                Scenario parameters
              </h3>
              <p className="text-[13px] text-soft-dark">
                Adjust store capacity, rider fleet size, monsoon toggle, and RNG seed.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="lab-scenario-select"
                  className="block text-[13px] font-medium text-soft-dark"
                >
                  Base scenario
                </label>
                <select
                  id="lab-scenario-select"
                  value={config.scenarioId}
                  onChange={(e) => {
                    const id = e.target.value as ScenarioId;
                    setConfig((c) => ({
                      ...c,
                      scenarioId: id,
                      seed: SCENARIOS[id].seed,
                    }));
                  }}
                  className="mt-1.5 h-9 w-full rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] text-surface focus:outline-none"
                >
                  {(Object.keys(SCENARIOS) as ScenarioId[]).map((id) => (
                    <option key={id} value={id}>
                      {id} — {SCENARIOS[id].shortLabel}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="lab-seed-input"
                  className="block text-[13px] font-medium text-soft-dark"
                >
                  Simulation seed
                </label>
                <input
                  id="lab-seed-input"
                  type="number"
                  value={config.seed}
                  onChange={(e) =>
                    setConfig((c) => ({
                      ...c,
                      seed: Number(e.target.value) || 2026,
                    }))
                  }
                  className="mt-1.5 h-9 w-full rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] tabular-nums text-surface focus:outline-none"
                />
              </div>

              <div>
                <div className="flex justify-between text-[13px]">
                  <span className="font-medium text-soft-dark">
                    Order demand intensity
                  </span>
                  <span className="font-medium tabular-nums text-amber-text">
                    {(config.demandScale * 100).toFixed(0)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.7}
                  max={1.4}
                  step={0.05}
                  value={config.demandScale}
                  onChange={(e) =>
                    setConfig((c) => ({
                      ...c,
                      demandScale: Number(e.target.value),
                    }))
                  }
                  className="mt-2 w-full accent-pulse"
                />
              </div>

              <div>
                <div className="flex justify-between text-[13px]">
                  <span className="font-medium text-soft-dark">
                    Rider fleet scale
                  </span>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      config.fleetScale < 0.85
                        ? "text-alarm-text"
                        : "text-teal-text",
                    )}
                  >
                    {(config.fleetScale * 100).toFixed(0)}% (
                    {Math.round(66 * config.fleetScale)} riders)
                  </span>
                </div>
                <input
                  type="range"
                  min={0.55}
                  max={1.2}
                  step={0.05}
                  value={config.fleetScale}
                  onChange={(e) =>
                    setConfig((c) => ({
                      ...c,
                      fleetScale: Number(e.target.value),
                    }))
                  }
                  className="mt-2 w-full accent-rain"
                />
              </div>

              <div>
                <label
                  htmlFor="lab-stockout-store"
                  className="block text-[13px] font-medium text-soft-dark"
                >
                  SKU stock-out hub
                </label>
                <select
                  id="lab-stockout-store"
                  value={
                    config.stockoutStoreId === null
                      ? "NONE"
                      : String(config.stockoutStoreId)
                  }
                  onChange={(e) =>
                    setConfig((c) => ({
                      ...c,
                      stockoutStoreId:
                        e.target.value === "NONE"
                          ? null
                          : Number(e.target.value),
                    }))
                  }
                  className="mt-1.5 h-9 w-full rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] text-surface focus:outline-none"
                >
                  <option value="NONE">No SKU stock-out</option>
                  {BENGALURU_DARK_STORES.map((st) => (
                    <option key={st.id} value={String(st.id)}>
                      {st.code} · {st.name} stock-out
                    </option>
                  ))}
                </select>
              </div>

              {/* Style Guide Pill Toggle Switch */}
              <div className="flex items-end">
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.rainEnabled}
                  onClick={() =>
                    setConfig((c) => ({ ...c, rainEnabled: !c.rainEnabled }))
                  }
                  className="flex h-10 w-full items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-left"
                >
                  <div>
                    <b className="block text-[13px] font-medium text-surface">
                      Monsoon rain corridor
                    </b>
                    <span className="block text-[11px] text-soft-dark">
                      Demand up, speed capped at 16 km/h
                    </span>
                  </div>
                  <span
                    className={cn(
                      "relative h-6 w-11 shrink-0 rounded-full border border-rule-dark transition-colors",
                      config.rainEnabled ? "bg-rain" : "bg-[#BFCAC9]",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-[3px] h-4 w-4 rounded-full bg-[#F7F9F8] shadow-[0_0_0_1px_#B6C4C3] transition-all",
                        config.rainEnabled ? "left-[25px]" : "left-[3px]",
                      )}
                    />
                  </span>
                </button>
              </div>
            </div>

            <AnimatePresence>
            {backendBenchLoading && (
              <motion.div
                key="backend-bench-loading"
                initial={{ opacity: 0, y: 6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.99 }}
                transition={{ duration: 0.24, ease: RF_EASE }}
                className="relative overflow-hidden rounded-[12px] border border-[#2c4038] bg-surface p-4 text-sidebar-ink shadow-[0_8px_24px_rgba(25,44,38,0.18)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#243931]">
                      <motion.span
                        animate={{ scale: [1, 1.35, 1], opacity: [0.45, 0.08, 0.45] }}
                        transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
                        className="absolute inset-0 rounded-[10px] bg-pulse/40"
                        aria-hidden="true"
                      />
                      <RefreshCw className="relative z-10 h-4 w-4 animate-spin text-pulse" />
                    </div>
                    <div>
                      <p className="font-display text-[14px] font-semibold text-sidebar-ink">
                        Running simulation &amp; analyzing results ({benchmarkJob?.status ?? "submitting"})
                      </p>
                      <p className="text-[12px] text-[#a8bab1]">
                        {config.scenarioId} · Seed {config.seed} · A/B Baseline vs. Rapid Flow execution
                        {benchmarkJob?.job_id
                          ? ` · job ${benchmarkJob.job_id.slice(0, 8)}`
                          : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#243931] px-2.5 py-1 text-[11px] font-medium text-pulse">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pulse" />
                      Engine active
                    </span>
                  </div>
                </div>
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#243931]">
                  <motion.div
                    initial={{ x: "-60%" }}
                    animate={{ x: "160%" }}
                    transition={{ duration: 1.35, repeat: Infinity, ease: "easeInOut" }}
                    className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-pulse to-rain"
                  />
                </div>
              </motion.div>
            )}
            </AnimatePresence>

            {backendBenchError && (
              <div className="rounded-[10px] border border-alarm/30 bg-alarm-wash px-3.5 py-2.5 text-[12px] text-alarm-text">
                {backendBenchError}
              </div>
            )}

            {connectionMode !== "backend" && (
              <div className="flex items-center gap-2 rounded-[10px] border border-pulse/40 bg-pulse-wash/50 px-3.5 py-2 text-[12px] text-amber-text">
                <WifiOff className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Backend offline — use <strong>Instant Offline Preview</strong> for a browser-only JS estimate, or connect FastAPI for verified Python runs.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 border-t border-rule-dark pt-4">
              <button
                type="button"
                disabled={backendBenchLoading || connectionMode !== "backend"}
                onClick={() =>
                  void handleRunBackendBenchmark([config.scenarioId], "benchmarks")
                }
                className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-pulse px-4 text-[14px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {backendBenchLoading ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Server className="h-4 w-4" />
                )}
                {backendBenchLoading
                  ? `Running Python ${config.scenarioId}...`
                  : "Run simulation & analyze results"}
              </button>

              <button
                type="button"
                disabled={backendBenchLoading}
                onClick={() => handleInstantOfflinePreview("results")}
                className="inline-flex h-10 items-center gap-2 rounded-[6px] border border-rule-dark bg-track-dark px-3.5 text-[13px] font-medium text-soft-dark transition-colors hover:border-surface hover:text-surface disabled:opacity-50"
              >
                <Activity className="h-4 w-4 text-amber-text" />
                Instant Offline Preview (JS)
              </button>

              <button
                type="button"
                disabled={backendBenchLoading}
                onClick={() => handleInstantOfflinePreview("playback")}
                className="inline-flex h-10 items-center gap-2 rounded-[6px] border border-rule-dark bg-track-dark px-3.5 text-[13px] font-medium text-surface hover:border-surface disabled:opacity-50"
              >
                <Play className="h-4 w-4 text-teal-text" />
                Launch street map playback
              </button>
            </div>
          </div>

          <div className="lg:col-span-12">
            <ReplayAuditPanel
              backendConnected={connectionMode === "backend"}
              defaultSeed={config.seed}
            />
          </div>
        </motion.div>
      )}

      {/* STAGE 2: STREET MAP PLAYBACK & EVENTS */}
      {stage === "playback" &&
        currentPlaybackSnap && (
          <motion.div
            key="stage-playback"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22, ease: RF_EASE }}
            className="grid grid-cols-1 gap-3 lg:grid-cols-12"
          >
            <div className="space-y-3 lg:col-span-8">
              <div className="overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark px-4 py-2.5 text-[13px]">
                  <div className="flex items-center gap-2">
                    <span className="font-display text-[15px] font-semibold text-surface">
                      {config.scenarioId} replay ·{" "}
                      {currentPlaybackSnap.full.clock}
                    </span>
                    <span className="rounded-full bg-rain-wash px-2.5 py-0.5 text-[12px] font-medium text-teal-text">
                      {currentPlaybackSnap.active.regime
                        .replaceAll("_", " ")
                        .toLowerCase()}
                    </span>
                  </div>

                  <div className="inline-flex h-8 rounded-[6px] border border-rule-dark bg-track-dark p-0.5">
                    {(["pulse", "baseline"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setMapSelection(null);
                          setPlaybackMode(m);
                        }}
                        className={cn(
                          "rounded-[4px] px-3 text-[12px] font-medium",
                          playbackMode === m
                            ? "bg-panel-dark text-surface"
                            : "text-soft-dark hover:text-surface",
                        )}
                      >
                        {m === "pulse" ? "Rapid Flow synchronized" : "Baseline rules"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rf-map-card relative h-[460px] w-full overflow-hidden">
                  <StreetMapCanvas
                    sessionId={`lab-${config.scenarioId}-${playbackMode}`}
                    snapshot={currentPlaybackSnap.active}
                    obstacles={replayObstacles}
                    locality="All locations"
                    layers={mapLayers}
                    selected={mapSelection}
                    onSelect={setMapSelection}
                    resetTrigger={0}
                    zoomStep={null}
                    reducedMotion={settings.reducedMotion}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5 border-t border-rule-dark bg-void px-4 py-2.5 text-[13px]">
                  <button
                    type="button"
                    onClick={() => setIsPlaying((p) => !p)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-pulse px-3 font-medium text-ink hover:bg-pulse-deep hover:text-[#F7F9F8]"
                  >
                    {isPlaying ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> Pause
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> Play
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      controllerRef.current?.jumpToMinute(630);
                      setPlaybackTickVersion((v) => v + 1);
                    }}
                    aria-label="Restart playback"
                    className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:text-surface"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>

                  <div className="inline-flex h-8 rounded-[6px] border border-rule-dark bg-panel-dark p-0.5">
                    {[1, 5, 15].map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setSpeedMultiplier(sp)}
                        className={cn(
                          "rounded-[4px] px-2 text-[12px] tabular-nums",
                          speedMultiplier === sp
                            ? "bg-track-dark font-semibold text-surface"
                            : "text-soft-dark",
                        )}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {JUMP_MARKERS.map((jm) => (
                      <button
                        key={jm.label}
                        type="button"
                        onClick={() => {
                          setIsPlaying(false);
                          controllerRef.current?.jumpToMinute(jm.min);
                          setPlaybackTickVersion((v) => v + 1);
                        }}
                        className="rounded-full border border-rule-dark bg-panel-dark px-2.5 py-0.5 text-[11px] text-soft-dark hover:border-surface hover:text-surface"
                      >
                        {jm.label}
                      </button>
                    ))}
                  </div>

                  <input
                    type="range"
                    min={0}
                    max={960}
                    value={Math.round(currentPlaybackSnap.full.simMin)}
                    onChange={(e) => {
                      setIsPlaying(false);
                      controllerRef.current?.jumpToMinute(
                        Number(e.target.value),
                      );
                      setPlaybackTickVersion((v) => v + 1);
                    }}
                    aria-label="Simulation timeline scrubber"
                    className="min-w-[140px] flex-1 accent-pulse"
                  />
                </div>
              </div>
            </div>

            {/* Alert Feed Event Timeline */}
            <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] lg:col-span-4">
              <div className="border-b border-rule-dark pb-2.5">
                <h3 className="font-display text-[15px] font-semibold text-surface">
                  Simulation alert feed
                </h3>
                <p className="text-[13px] text-soft-dark">
                  {currentPlaybackSnap.active.kpis.completedOrders} delivered ·{" "}
                  {currentPlaybackSnap.active.kpis.withinSlaPct.toFixed(1)}%
                  within SLA
                </p>
              </div>

              <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                {currentPlaybackSnap.active.alerts.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-soft-dark">
                    Advance or scrub into 18:15–19:30 to observe twin events.
                  </p>
                ) : (
                  currentPlaybackSnap.active.alerts.map((al) => (
                    <div
                      key={al.id}
                      className="flex gap-3 border-b border-rule-dark pb-2.5 last:border-b-0"
                    >
                      <span
                        className={cn(
                          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                          al.severity === "HIGH"
                            ? "bg-alarm"
                            : al.severity === "WARN"
                              ? "bg-pulse"
                              : "bg-base",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] text-soft-dark">
                          {al.clock}
                        </div>
                        <p className="text-[13px] font-medium text-surface">
                          {al.title}
                        </p>
                        <p className="mt-0.5 text-[12px] leading-snug text-soft-dark">
                          {al.detail}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </motion.div>
        )}

      {/* STAGE 3: SIMULATION RESULTS & CHARTS */}
      {stage === "results" && (
        <motion.div
          key="stage-results"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: RF_EASE }}
          className="space-y-4"
        >
          {!runResult ? (
            <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-8 text-center shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <p className="font-display text-[16px] font-semibold text-surface">
                No custom simulation run executed yet
              </p>
              <p className="text-[13px] text-soft-dark">
                Run the configured scenario to inspect delivery, rider, store, and cost metrics from a single consistent run.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  disabled={backendBenchLoading || connectionMode !== "backend"}
                  onClick={() =>
                    void handleRunBackendBenchmark([config.scenarioId], "benchmarks")
                  }
                  className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-pulse px-4 text-[14px] font-semibold text-ink hover:bg-pulse-deep hover:text-[#F7F9F8] disabled:opacity-50"
                >
                  <Server className="h-4 w-4" />
                  Run Python backend {config.scenarioId}
                </button>
                <button
                  type="button"
                  onClick={() => handleInstantOfflinePreview("results")}
                  className="inline-flex h-10 items-center gap-2 rounded-[6px] border border-rule-dark bg-track-dark px-4 text-[13px] font-medium text-surface hover:border-surface"
                >
                  <Activity className="h-4 w-4 text-amber-text" />
                  Instant Offline Preview (JS)
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-rule-dark bg-panel-dark px-4 py-3 text-[13px]">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="rounded-full bg-pulse-wash px-2.5 py-0.5 text-[12px] font-medium text-amber-text">
                    Instant Offline Preview (browser JS) · {runResult.executedAt}
                  </span>
                  <span className="font-semibold text-surface">
                    {runResult.scenarioId} · Seed {runResult.seed}
                  </span>
                  <span className="text-soft-dark">
                    Stream #{runResult.streamHash} ·{" "}
                    {runResult.totalOrders.toLocaleString("en-IN")} orders ·{" "}
                    {(runResult.fleetScale * 100).toFixed(0)}% fleet
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleInstantOfflinePreview("results")}
                  className="h-8 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-surface hover:border-surface"
                >
                  Re-run offline preview
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, delay: 0.0, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  className="space-y-2 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_20px_rgba(25,44,38,0.07)]"
                >
                  <p className="font-display text-[15px] font-semibold text-surface">
                    Delivery performance
                  </p>
                  <dl className="space-y-1.5 text-[13px]">
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Average delivery</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.avgDeliveryMin.toFixed(2)} min
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">P90 tail</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.p90DeliveryMin.toFixed(2)} min
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Within SLA</dt>
                      <dd className="font-semibold tabular-nums text-ok-text">
                        {runResult.kpis.withinSlaPct.toFixed(2)}%
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Checkout ETA MAE</dt>
                      <dd className="font-semibold tabular-nums text-teal-text">
                        {runResult.kpis.etaMaeMin.toFixed(2)} min
                      </dd>
                    </div>
                  </dl>
                </motion.div>

                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, delay: 0.05, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  className="space-y-2 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_20px_rgba(25,44,38,0.07)]"
                >
                  <p className="font-display text-[15px] font-semibold text-surface">
                    Rider performance
                  </p>
                  <dl className="space-y-1.5 text-[13px]">
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Orders / rider-hr</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.ordersPerRiderHour.toFixed(2)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Avg batch size</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.avgBatchSize.toFixed(2)} (rain{" "}
                        {runResult.kpis.rainAvgBatchSize.toFixed(2)})
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Workload Gini</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.giniFairness.toFixed(3)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Max consec work</dt>
                      <dd className="font-semibold tabular-nums text-ok-text">
                        {runResult.kpis.maxConsecWorkMin.toFixed(0)}m (limit
                        120m)
                      </dd>
                    </div>
                  </dl>
                </motion.div>

                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, delay: 0.1, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  className="space-y-2 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_20px_rgba(25,44,38,0.07)]"
                >
                  <p className="font-display text-[15px] font-semibold text-surface">
                    Store recovery
                  </p>
                  <dl className="space-y-1.5 text-[13px]">
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Completed orders</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.completedOrders.toLocaleString("en-IN")}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Failover transfers</dt>
                      <dd className="font-semibold tabular-nums text-teal-text">
                        {runResult.kpis.failoverCount}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Item swaps</dt>
                      <dd className="font-semibold tabular-nums text-amber-text">
                        {runResult.kpis.substitutedCount}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Cancellations</dt>
                      <dd className="font-semibold tabular-nums text-ok-text">
                        {runResult.kpis.cancelledStockout}
                      </dd>
                    </div>
                  </dl>
                </motion.div>

                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, delay: 0.15, ease: RF_EASE }}
                  whileHover={{ y: -2 }}
                  className="space-y-2 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_20px_rgba(25,44,38,0.07)]"
                >
                  <p className="font-display text-[15px] font-semibold text-surface">
                    Efficiency &amp; solver
                  </p>
                  <dl className="space-y-1.5 text-[13px]">
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Cost per order</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        ₹{runResult.kpis.costPerOrderInr.toFixed(2)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Distance per order</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.kmPerOrder.toFixed(2)} km
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Solver tick P99</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {runResult.kpis.p99DecisionMs.toFixed(2)} ms
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Safety invariants</dt>
                      <dd className="font-semibold text-ok-text">
                        {runResult.kpis.safetyCompliant
                          ? "All verified"
                          : "Threshold alert"}
                      </dd>
                    </div>
                  </dl>
                </motion.div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="space-y-3 rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] lg:col-span-7">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-[17px] font-semibold text-surface">
                        {resultsChartTab === 0
                          ? "Hourly order throughput"
                          : "Hourly average delivery time"}
                      </h3>
                      <p className="text-[13px] text-soft-dark">
                        Hover points for exact hourly SLA and volume from this run
                      </p>
                    </div>
                    <PulseSegmented
                      label="Result series metric"
                      items={["Orders", "Avg min"]}
                      value={resultsChartTab}
                      onChange={setResultsChartTab}
                    />
                  </div>
                  <PulseTrendLineChart
                    series={hourlyTrendSeries}
                    unit={resultsChartTab === 0 ? "" : "m"}
                    strokeColor={resultsChartTab === 0 ? "#477D85" : "#202D29"}
                    heightClass="h-56"
                    ariaLabel="Simulation hourly delivery and throughput trend"
                  />
                </div>

                <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] lg:col-span-5">
                  <div>
                    <h3 className="font-display text-[17px] font-semibold text-surface">
                      Orders fulfilled by dark store
                    </h3>
                    <p className="text-[13px] text-soft-dark">
                      Proportional store workload distribution across 5 hubs
                    </p>
                  </div>
                  <PulseWorkloadTreemap
                    items={storeTreemapItems}
                    heightClass="h-[232px]"
                    unitLabel="orders"
                    ariaLabel="Dark store workload treemap"
                  />
                </div>
              </div>
            </>
          )}
        </motion.div>
      )}

      {/* STAGE 4: VERIFIED BENCHMARK COMPARISONS (Style Guide Metric Tiles!) */}
      {stage === "benchmarks" && (
        <motion.div
          key="stage-benchmarks"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: RF_EASE }}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
            <div>
              <span className="rounded-full bg-panel-dark px-2.5 py-0.5 text-[12px] font-medium text-ok-text">
                {verifiedBenchmark.dataSourceLabel}
              </span>
              <h3 className="mt-1.5 font-display text-[20px] font-semibold text-surface">
                {verifiedBenchmark.title}
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(["SC-01", "SC-02", "SC-03"] as ScenarioId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() =>
                    setConfig((c) => ({
                      ...c,
                      scenarioId: id,
                      seed: SCENARIOS[id].seed,
                    }))
                  }
                  className={cn(
                    "h-8 rounded-[9px] border px-3 text-[12px] font-medium transition-colors",
                    config.scenarioId === id
                      ? "border-forest bg-forest text-sidebar-ink"
                      : "border-rule-dark bg-panel-dark text-soft-dark hover:text-surface",
                  )}
                >
                  {id}
                </button>
              ))}

              <button
                type="button"
                disabled={benchmarkLoading}
                onClick={handleRunLiveBenchmark}
                className="h-8 rounded-[9px] border border-rule-dark bg-panel-dark px-3 text-[12px] font-medium text-surface transition-colors hover:border-forest disabled:opacity-50"
              >
                {benchmarkLoading
                  ? "Running local ablation..."
                  : "Local ablation check"}
              </button>

              <button
                type="button"
                disabled={backendBenchLoading || connectionMode !== "backend"}
                onClick={() => void handleRunBackendBenchmark([config.scenarioId])}
                className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-pulse px-3.5 text-[13px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0] disabled:opacity-50"
              >
                <Server className="h-3.5 w-3.5" />
                {backendBenchLoading
                  ? "Running backend A/B..."
                  : `Run backend ${config.scenarioId}`}
              </button>

              <button
                type="button"
                disabled={backendBenchLoading || connectionMode !== "backend"}
                onClick={() =>
                  void handleRunBackendBenchmark(["SC-01", "SC-02", "SC-03"])
                }
                className="h-8 rounded-[9px] border border-forest bg-forest px-3 text-[12px] font-medium text-sidebar-ink transition-colors hover:opacity-90 disabled:opacity-45"
              >
                Run SC-01–03 suite
              </button>
            </div>
          </div>

          {backendBenchError && (
            <div className="rounded-[10px] border border-alarm/30 bg-alarm-wash px-4 py-2.5 text-[13px] text-alarm-text">
              {backendBenchError}
            </div>
          )}

          {benchmarkJob && (
            <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-2.5">
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-teal-text" />
                  <h4 className="font-display text-[15px] font-semibold text-surface">
                    Backend benchmark scorecard · {benchmarkJob.job_id.slice(0, 8)}
                  </h4>
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                      benchmarkJob.status === "completed"
                        ? "bg-ok-wash text-ok-text"
                        : benchmarkJob.status === "failed"
                          ? "bg-alarm-wash text-alarm-text"
                          : "bg-pulse-wash text-amber-text",
                    )}
                  >
                    {benchmarkJob.status}
                  </span>
                </div>
                {benchmarkJob.sha256_digest && (
                  <span className="font-mono text-[11px] text-soft-dark">
                    sha256: {benchmarkJob.sha256_digest.slice(0, 12)}
                  </span>
                )}
              </div>

              {benchmarkJob.results.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-rule-dark text-[12px] font-medium text-soft-dark">
                        <th className="py-2 pr-4">Scenario</th>
                        <th className="py-2 pr-4">Strict ≤10m (RF / Base)</th>
                        <th className="py-2 pr-4">Rain ≤14m (RF / Base)</th>
                        <th className="py-2 pr-4">Avg Deliv (RF / Base)</th>
                        <th className="py-2 pr-4">Flex Nudged</th>
                        <th className="py-2">Safety</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule-dark">
                      {benchmarkJob.results.map((r) => {
                        const pStrict = readKpiNum(r.pulse_kpis, [
                          "strict_10min_pct",
                          "within_sla_pct",
                          "sla_pct",
                        ]);
                        const bStrict = readKpiNum(r.baseline_kpis, [
                          "strict_10min_pct",
                          "within_sla_pct",
                          "sla_pct",
                        ]);
                        const pRain14 = readKpiNum(r.pulse_kpis, [
                          "rain_14min_pct",
                          "rain_sla_pct",
                        ]);
                        const bRain14 = readKpiNum(r.baseline_kpis, [
                          "rain_14min_pct",
                          "rain_sla_pct",
                        ]);
                        const pAvg = readKpiNum(r.pulse_kpis, [
                          "avg_delivery_min",
                          "avg_deliv_min",
                        ]);
                        const bAvg = readKpiNum(r.baseline_kpis, [
                          "avg_delivery_min",
                          "avg_deliv_min",
                        ]);
                        const flexCount = readKpiNum(r.pulse_kpis, [
                          "flex_nudged_count",
                        ]);
                        const safetyOk = Boolean(
                          r.pulse_safety?.passed ??
                            r.pulse_safety?.safety_compliant ??
                            true,
                        );
                        return (
                          <tr key={r.scenario_id}>
                            <td className="py-2.5 pr-4 font-medium text-surface">
                              {r.scenario_id} (seed {r.seed})
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums">
                              <span className="font-semibold text-ok-text">
                                {pStrict !== null ? `${pStrict.toFixed(2)}%` : "—"}
                              </span>
                              <span className="text-soft-dark">
                                {" "}/ {bStrict !== null ? `${bStrict.toFixed(2)}%` : "—"}
                              </span>
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums">
                              <span className="font-semibold text-teal-text">
                                {pRain14 !== null ? `${pRain14.toFixed(2)}%` : "—"}
                              </span>
                              <span className="text-soft-dark">
                                {" "}/ {bRain14 !== null ? `${bRain14.toFixed(2)}%` : "—"}
                              </span>
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-surface">
                              {pAvg !== null ? `${pAvg.toFixed(2)}m` : "—"}
                              <span className="text-soft-dark">
                                {" "}/ {bAvg !== null ? `${bAvg.toFixed(2)}m` : "—"}
                              </span>
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-soft-dark">
                              {flexCount !== null ? flexCount : 0}
                            </td>
                            <td className="py-2.5">
                              <span
                                className={cn(
                                  "rounded-full px-2 py-0.5 text-[11px] font-medium",
                                  safetyOk
                                    ? "bg-ok-wash text-ok-text"
                                    : "bg-alarm-wash text-alarm-text",
                                )}
                              >
                                {safetyOk ? "Passed" : "Check"}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Side-by-side Identical-Clock SLA Fairness Strip */}
          <div className="grid grid-cols-1 gap-3 rounded-[14px] border border-rule-dark bg-panel-dark p-4 md:grid-cols-3">
            <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-soft-dark">
                Strict ≤ 10.0 min SLA (both arms)
              </p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-display text-[24px] font-semibold tabular-nums text-ok-text">
                  {verifiedBenchmark.slaFairness.pulseStrict10MinPct.toFixed(2)}%
                </span>
                <span className="text-[12px] text-soft-dark">
                  vs {verifiedBenchmark.slaFairness.baselineStrict10MinPct.toFixed(2)}% base
                </span>
              </div>
              <p className="mt-1 text-[11px] text-soft-dark">
                Promised incl. flex: {verifiedBenchmark.slaFairness.pulsePromisedSlaPct.toFixed(2)}% vs{" "}
                {verifiedBenchmark.slaFairness.baselinePromisedSlaPct.toFixed(2)}%
              </p>
            </div>

            <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-soft-dark">
                Rain ≤ 14.0 min SLA (both arms)
              </p>
              <div className="mt-1.5 flex items-baseline gap-2">
                {verifiedBenchmark.slaFairness.pulseRain14MinPct !== null ? (
                  <>
                    <span className="font-display text-[24px] font-semibold tabular-nums text-teal-text">
                      {verifiedBenchmark.slaFairness.pulseRain14MinPct.toFixed(2)}%
                    </span>
                    <span className="text-[12px] text-soft-dark">
                      vs {verifiedBenchmark.slaFairness.baselineRain14MinPct?.toFixed(2)}% base
                    </span>
                  </>
                ) : (
                  <span className="font-display text-[20px] font-semibold text-soft-dark">
                    N/A (dry scenario)
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-soft-dark">
                {verifiedBenchmark.slaFairness.pulseRainOrders > 0
                  ? `Rain orders: ${verifiedBenchmark.slaFairness.pulseRainOrders} RF / ${verifiedBenchmark.slaFairness.baselineRainOrders} Base`
                  : "Zero monsoon rain windows in SC-02"}
              </p>
            </div>

            <div className="rounded-[10px] border border-rule-dark bg-track-dark p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-soft-dark">
                Flex-slot nudges &amp; safety audit
              </p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-display text-[24px] font-semibold tabular-nums text-amber-text">
                  {verifiedBenchmark.slaFairness.flexNudgedCount}
                </span>
                <span className="text-[12px] text-soft-dark">
                  nudged ({verifiedBenchmark.slaFairness.flexUptakePct.toFixed(2)}%)
                </span>
              </div>
              <p
                className={cn(
                  "mt-1 text-[11px] font-medium",
                  verifiedBenchmark.safetyPassed ? "text-ok-text" : "text-alarm-text",
                )}
              >
                {verifiedBenchmark.safetyNote}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {verifiedBenchmark.metrics.map((m, idx) => (
              <motion.div
                key={m.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.24, delay: idx * 0.045, ease: RF_EASE }}
                whileHover={{ y: -2 }}
                className="flex flex-col gap-1.5 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_20px_rgba(25,44,38,0.07)]"
              >
                <div className="text-[13px] text-soft-dark">{m.label}</div>
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-[26px] font-semibold leading-none tracking-[-0.01em] tabular-nums text-surface">
                    {m.pulse}
                  </span>
                  <span className="ml-auto text-[13px] font-medium text-ok-text">
                    {m.delta}
                  </span>
                </div>
                <div className="text-[12px] text-soft-dark">
                  vs {m.baseline} baseline
                </div>
                <div className="mt-1 flex flex-col gap-1" aria-hidden="true">
                  <div className="h-1.5 overflow-hidden rounded-full bg-track-dark">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${m.pulsePct}%` }}
                      transition={{ duration: 0.55, delay: 0.08 + idx * 0.04, ease: RF_EASE }}
                      className="h-full rounded-full bg-pulse"
                    />
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-track-dark">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${m.baselinePct}%` }}
                      transition={{ duration: 0.55, delay: 0.14 + idx * 0.04, ease: RF_EASE }}
                      className="h-full rounded-full bg-base"
                    />
                  </div>
                </div>
              </motion.div>
            ))}
          </div>

          {/* Real Executed 6-Arm SC-01 Python Ablation Table */}
          <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-2.5">
              <div>
                <h4 className="font-display text-[15px] font-semibold text-surface">
                  Real {VERIFIED_BENCHMARK_RESULTS["SC-01"].dataSourceLabel.replace("SC-01", `${VERIFIED_SC01_ABLATION.length}-arm ablation · SC-01`)}
                </h4>
                <p className="text-[12px] text-soft-dark">
                  Source: <code className="font-mono text-surface">results/ablation.json</code> · includes{" "}
                  <code className="font-mono text-surface">baseline_with_swaps</code> intermediate arm
                </p>
              </div>
              <span className="rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-medium text-teal-text">
                Identical-clock audit
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-rule-dark text-[11px] font-medium text-soft-dark">
                    <th className="py-2 pr-3">Arm</th>
                    <th className="py-2 pr-3">Avg / P90</th>
                    <th className="py-2 pr-3">Strict ≤10m</th>
                    <th className="py-2 pr-3">Rain ≤14m</th>
                    <th className="py-2 pr-3">Flex</th>
                    <th className="py-2 pr-3">Swaps / Failover</th>
                    <th className="py-2 pr-3">Cancels</th>
                    <th className="py-2 pr-3">Cost / ord</th>
                    <th className="py-2 pr-3">Km / ord</th>
                    <th className="py-2">ETA MAE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule-dark">
                  {VERIFIED_SC01_ABLATION.map((row) => (
                    <tr
                      key={row.arm}
                      className={cn(
                        row.arm === "full_pulse" && "bg-ok-wash/25",
                        row.arm === "baseline_with_swaps" && "bg-pulse-wash/20",
                      )}
                    >
                      <td className="py-2 pr-3 font-medium text-surface">
                        {row.label}
                        <span className="block font-mono text-[10px] font-normal text-soft-dark">
                          {row.arm}
                        </span>
                      </td>
                      <td className="py-2 pr-3 tabular-nums text-surface">
                        {row.avgDeliveryMin.toFixed(2)}m / {row.p90DeliveryMin.toFixed(2)}m
                      </td>
                      <td className="py-2 pr-3 font-semibold tabular-nums text-ok-text">
                        {row.strict10MinPct.toFixed(2)}%
                      </td>
                      <td className="py-2 pr-3 font-semibold tabular-nums text-teal-text">
                        {row.rain14MinPct.toFixed(2)}%
                      </td>
                      <td className="py-2 pr-3 tabular-nums text-soft-dark">
                        {row.flexNudgedCount}
                      </td>
                      <td className="py-2 pr-3 tabular-nums text-soft-dark">
                        {row.substitutedCount} / {row.failoverCount}
                      </td>
                      <td
                        className={cn(
                          "py-2 pr-3 tabular-nums font-medium",
                          row.cancelledOrders > 0 ? "text-alarm-text" : "text-ok-text",
                        )}
                      >
                        {row.cancelledOrders}
                      </td>
                      <td className="py-2 pr-3 tabular-nums text-surface">
                        ₹{row.costPerOrderInr.toFixed(2)}
                      </td>
                      <td className="py-2 pr-3 tabular-nums text-soft-dark">
                        {row.kmPerOrder.toFixed(3)}
                      </td>
                      <td
                        className={cn(
                          "py-2 tabular-nums",
                          row.etaMaeMin < 2.0 ? "text-ok-text font-medium" : "text-soft-dark",
                        )}
                      >
                        {row.etaMaeMin.toFixed(3)}m
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-soft-dark">
              {(() => {
                const full = VERIFIED_SC01_ABLATION.find((r) => r.arm === "full_pulse");
                const noReb = VERIFIED_SC01_ABLATION.find((r) => r.arm === "no_rebalance");
                const swaps = VERIFIED_SC01_ABLATION.find((r) => r.arm === "baseline_with_swaps");
                const base = VERIFIED_SC01_ABLATION.find((r) => r.arm === "baseline");
                return (
                  <>
                    Honest note: across 5 seeds on SC-01, <code className="font-mono">no_rebalance</code> matched{" "}
                    <code className="font-mono">full_pulse</code> ({noReb?.avgDeliveryMin.toFixed(2)}m vs{" "}
                    {full?.avgDeliveryMin.toFixed(2)}m avg, 0.000 delta), so H3 repositioning defaults OFF (
                    <code className="font-mono">enable_repositioning=False</code>).{" "}
                    <code className="font-mono">baseline_with_swaps</code> kept {swaps?.substitutedCount.toFixed(1)} orders
                    alive via swaps ({swaps?.cancelledOrders.toFixed(1)} vs {base?.cancelledOrders.toFixed(1)} pure-baseline
                    cancels), lengthening avg queue wait to {swaps?.avgDeliveryMin.toFixed(2)}m (vs{" "}
                    {base?.avgDeliveryMin.toFixed(2)}m pure baseline).
                  </>
                );
              })()}
            </p>
          </div>

          {benchmarkReport && (
            <div className="space-y-3 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-2.5">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-ok-text" />
                  <h4 className="font-display text-[15px] font-semibold text-surface">
                    Live reproducible ablation run ({benchmarkReport.scenario.id})
                  </h4>
                </div>
                <span className="text-[13px] tabular-nums text-soft-dark">
                  Solver {benchmarkReport.stressTest550Ms} ms on 550-order burst
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-rule-dark text-[12px] font-medium text-soft-dark">
                      <th className="py-2 pr-4">Policy variant</th>
                      <th className="py-2 pr-4">Avg delivery</th>
                      <th className="py-2 pr-4">P90 delivery</th>
                      <th className="py-2 pr-4">Within SLA</th>
                      <th className="py-2 pr-4">Cancels</th>
                      <th className="py-2">Cost / order</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule-dark">
                    {benchmarkReport.ablations.map((row) => (
                      <tr key={row.id}>
                        <td className="py-2.5 pr-4 font-medium text-surface">
                          {row.label}
                          <span className="block text-[12px] font-normal text-soft-dark">
                            {row.description}
                          </span>
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-surface">
                          {row.kpis.avgDeliveryMin.toFixed(2)}m
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-surface">
                          {row.kpis.p90DeliveryMin.toFixed(2)}m
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-ok-text">
                          {row.kpis.withinSlaPct.toFixed(2)}%
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-surface">
                          {row.kpis.cancelledStockout}
                        </td>
                        <td className="py-2.5 tabular-nums text-surface">
                          ₹{row.kpis.costPerOrderInr.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Persisted DB Simulation Runs & Telemetry History */}
          <div className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-dark pb-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-teal-text" />
                <div>
                  <h4 className="font-display text-[15px] font-semibold text-surface">
                    Persisted runs &amp; DB telemetry history
                  </h4>
                  <p className="text-[12px] text-soft-dark">
                    Powered by <code className="text-surface">/api/v1/db/runs</code> (PostgreSQL / Supabase / Parquet).
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void refreshRuns()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-rule-dark bg-track-dark px-3 text-[12px] font-medium text-surface hover:border-surface"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh runs
                </button>
                <button
                  type="button"
                  disabled={persistingRun || connectionMode !== "backend"}
                  onClick={() => void handlePersistSession()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-pulse px-3 text-[12px] font-semibold text-ink hover:bg-pulse-deep hover:text-[#F4F5F0] disabled:opacity-45"
                >
                  {persistingRun ? "Saving..." : "Save live session to DB"}
                </button>
              </div>
            </div>

            {persistStatus && (
              <p className="text-[12px] font-medium text-teal-text">
                {persistStatus}
              </p>
            )}

            {persistedRuns.length === 0 ? (
              <p className="py-4 text-center text-[13px] text-soft-dark">
                No persisted simulation runs yet. Run a backend benchmark or save the live session.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-rule-dark text-[12px] font-medium text-soft-dark">
                      <th className="py-2 pr-3">Run ID</th>
                      <th className="py-2 pr-3">Scenario</th>
                      <th className="py-2 pr-3">Policy</th>
                      <th className="py-2 pr-3">Seed</th>
                      <th className="py-2 pr-3">Safety</th>
                      <th className="py-2 pr-3">Source</th>
                      <th className="py-2 text-right">Telemetry</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule-dark">
                    {persistedRuns.map((run) => (
                      <tr key={run.run_id}>
                        <td className="py-2 pr-3 font-mono text-[12px] text-surface">
                          {run.run_id.slice(0, 10)}
                        </td>
                        <td className="py-2 pr-3 font-medium text-surface">
                          {run.scenario_id}
                        </td>
                        <td className="py-2 pr-3 text-soft-dark">
                          {run.policy_mode}
                        </td>
                        <td className="py-2 pr-3 tabular-nums text-soft-dark">
                          {run.rng_seed}
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-[11px] font-medium",
                              run.safety_passed
                                ? "bg-ok-wash text-ok-text"
                                : "bg-alarm-wash text-alarm-text",
                            )}
                          >
                            {run.safety_passed ? "Passed" : "Flagged"}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-[12px] text-soft-dark">
                          {run.source}
                        </td>
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => void handleInspectRun(run.run_id)}
                            className="rounded-[6px] border border-rule-dark bg-track-dark px-2.5 py-1 text-[12px] font-medium text-teal-text hover:border-surface"
                          >
                            {inspectedRunId === run.run_id && loadingTelemetry
                              ? "Loading..."
                              : "Inspect"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {inspectedRunId && inspectedTelemetry && (
              <div className="space-y-3 border-t border-rule-dark pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[13px] font-semibold text-surface">
                    Run {inspectedRunId.slice(0, 10)} ·{" "}
                    {inspectedTelemetry.ticks.length} tick samples ·{" "}
                    {inspectedTelemetry.orders.length} persisted orders
                  </p>
                </div>
                {dbTickSeries.length >= 2 && (
                  <PulseTrendLineChart
                    series={dbTickSeries}
                    unit="%"
                    strokeColor="#477D85"
                    heightClass="h-44"
                    ariaLabel="Persisted run rolling SLA curve"
                  />
                )}
              </div>
            )}
          </div>

          <PerformanceAnalyticsSection showCfoCard={false} />
          <CfoUnitEconomicsCard
            provenance="Synthetic Benchmark"
            backendConnected={connectionMode === "backend"}
            deltas={(() => {
              const latest =
                benchmarkJob?.status === "completed"
                  ? benchmarkJob.results.find(
                      (r) => r.scenario_id === config.scenarioId,
                    ) ?? benchmarkJob.results[0]
                  : null;
              if (latest && latest.baseline_kpis) {
                const bTot = readKpiNum(latest.baseline_kpis, ["total_placed"]) ?? 1;
                const pTot = readKpiNum(latest.pulse_kpis, ["total_placed"]) ?? 1;
                const bCan = readKpiNum(latest.baseline_kpis, ["cancelled_stockout", "cancelled"]) ?? 0;
                const pCan = readKpiNum(latest.pulse_kpis, ["cancelled_stockout", "cancelled"]) ?? 0;
                return {
                  baselineCostPerOrderInr: readKpiNum(latest.baseline_kpis, ["cost_per_order_inr", "cost_inr"]) ?? undefined,
                  rapidFlowCostPerOrderInr: readKpiNum(latest.pulse_kpis, ["cost_per_order_inr", "cost_inr"]) ?? undefined,
                  baselineKmPerOrder: readKpiNum(latest.baseline_kpis, ["km_per_order"]) ?? undefined,
                  rapidFlowKmPerOrder: readKpiNum(latest.pulse_kpis, ["km_per_order"]) ?? undefined,
                  baselineSlaPct: readKpiNum(latest.baseline_kpis, ["strict_10min_pct", "within_sla_pct", "sla_pct"]) ?? undefined,
                  rapidFlowSlaPct: readKpiNum(latest.pulse_kpis, ["strict_10min_pct", "within_sla_pct", "sla_pct"]) ?? undefined,
                  baselineCancelRatePct: (bCan / Math.max(1, bTot)) * 100,
                  rapidFlowCancelRatePct: (pCan / Math.max(1, pTot)) * 100,
                  sourceLabel: `Backend benchmark ${latest.scenario_id} (seed ${latest.seed})`,
                };
              }
              return verifiedBenchmark.cfoDefaults;
            })()}
          />
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}
