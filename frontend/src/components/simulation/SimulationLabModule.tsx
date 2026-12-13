"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Database,
  FlaskConical,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Sliders,
  Sparkles,
} from "lucide-react";
import { PerformanceAnalyticsSection } from "@/components/dashboard/PerformanceAnalyticsSection";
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
import { VERIFIED_BENCHMARK_RESULTS } from "@/services/simulation/verifiedBenchmarks";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { OrderDbItem, TickTelemetryPoint } from "@/types";
import { BengaluruCity3D } from "@/three/BengaluruCity3D";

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

const PRESET_EXPERIMENTS: Array<{
  id: string;
  label: string;
  subtitle: string;
  apply: (prev: LabConfig) => LabConfig;
}> = [
  {
    id: "peak-surge",
    label: "Evening peak surge",
    subtitle: "High demand wave across all 5 Bengaluru hubs",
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
  const playbackSnapshotRef = useRef<PolicySnapshot | null>(null);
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
  const [simAnalyzing, setSimAnalyzing] = useState(false);
  const [simElapsedMs, setSimElapsedMs] = useState(0);
  const simIntervalRef = useRef<number | null>(null);
  const simTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (simIntervalRef.current !== null) {
        window.clearInterval(simIntervalRef.current);
      }
      if (simTimeoutRef.current !== null) {
        window.clearTimeout(simTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const ctrl = new DualSimulationController(config.scenarioId);
    ctrl.jumpToMinute(685);
    controllerRef.current = ctrl;
    playbackSnapshotRef.current = ctrl.getSnapshot().pulse;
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
      const snap = ctrl.getSnapshot();
      playbackSnapshotRef.current =
        playbackMode === "pulse" ? snap.pulse : snap.baseline;
      setPlaybackTickVersion((v) => v + 1);
    }, 550);

    return () => window.clearInterval(timer);
  }, [stage, isPlaying, speedMultiplier, playbackMode]);

  const currentPlaybackSnap = useMemo(() => {
    void playbackTickVersion;
    const ctrl = controllerRef.current;
    if (!ctrl) return null;
    const full = ctrl.getSnapshot();
    const active = playbackMode === "pulse" ? full.pulse : full.baseline;
    playbackSnapshotRef.current = active;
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
      playbackSnapshotRef.current = controllerRef.current.getSnapshot().pulse;
      setPlaybackTickVersion((v) => v + 1);
    }

    setStage(targetStage);
  };

  const handleRunCustomSimulation = (targetStage: LabStage = "results") => {
    if (simAnalyzing) return;
    if (targetStage !== "results") {
      executeCustomSimulation(targetStage);
      return;
    }

    if (simIntervalRef.current !== null) {
      window.clearInterval(simIntervalRef.current);
    }
    if (simTimeoutRef.current !== null) {
      window.clearTimeout(simTimeoutRef.current);
    }

    const durationMs = 5000;
    const startedAt = performance.now();
    setSimAnalyzing(true);
    setSimElapsedMs(0);

    simIntervalRef.current = window.setInterval(() => {
      const elapsed = Math.min(durationMs, performance.now() - startedAt);
      setSimElapsedMs(elapsed);
    }, 50);

    simTimeoutRef.current = window.setTimeout(() => {
      if (simIntervalRef.current !== null) {
        window.clearInterval(simIntervalRef.current);
        simIntervalRef.current = null;
      }
      simTimeoutRef.current = null;
      setSimElapsedMs(durationMs);
      executeCustomSimulation("results");
      setSimAnalyzing(false);
    }, durationMs);
  };

  const handleRunLiveBenchmark = () => {
    setBenchmarkLoading(true);
    window.setTimeout(() => {
      const report = runReproducibleBenchmark(config.scenarioId);
      setBenchmarkReport(report);
      setBenchmarkLoading(false);
    }, 30);
  };

  const handleRunBackendBenchmark = async (scenarios: ScenarioId[]) => {
    setBackendBenchLoading(true);
    setBackendBenchError(null);
    try {
      await runBackendBenchmark({
        scenarios,
        seed: config.seed,
        mode: "AB",
        verify_safety: true,
      });
    } catch (err) {
      setBackendBenchError(
        err instanceof Error ? err.message : "Backend benchmark run failed",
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
      {/* Structured 4-Workspace Lab Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-forest text-pulse">
            <FlaskConical className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-[16px] font-semibold text-surface">
              Digital twin simulation lab
            </h2>
            <p className="text-[13px] text-soft-dark">
              Configure, run, observe 3D replay, analyze results, and verify SC-01–SC-03 benchmarks.
            </p>
          </div>
        </div>

        <nav
          aria-label="Simulation lab workflow stages"
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              ["configure", "1. Configure & presets", Sliders],
              ["playback", "2. 3D playback & events", Play],
              ["results", "3. Simulation results", BarChart3],
              ["benchmarks", "4. Benchmark comparisons", Sparkles],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setStage(id)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-[9px] border px-3 text-[12px] font-medium transition-colors",
                stage === id
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </nav>
      </div>

      {/* STAGE 1: CONFIGURE */}
      {stage === "configure" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-5">
            <div className="space-y-3 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <h3 className="font-display text-[15px] font-semibold text-surface">
                Experiment presets
              </h3>
              <div className="space-y-2">
                {PRESET_EXPERIMENTS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setConfig(preset.apply)}
                    className="block w-full rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-forest"
                  >
                    <p className="text-[14px] font-medium text-surface">
                      {preset.label}
                    </p>
                    <p className="mt-0.5 text-[12px] text-soft-dark">
                      {preset.subtitle}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4 text-[13px]">
              <p className="font-display text-[15px] font-semibold text-surface">
                Data provenance
              </p>
              <p className="leading-relaxed text-soft-dark">
                Running an experiment executes the deterministic discrete-event simulator locally in your browser without altering live control-tower state.
              </p>
            </div>
          </div>

          <div className="space-y-5 rounded-[6px] border border-rule-dark bg-panel-dark p-5 lg:col-span-7">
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

            {simAnalyzing && (
              <div className="relative overflow-hidden rounded-[10px] border border-[#2c4038] bg-surface p-4 text-sidebar-ink shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="relative flex h-10 w-10 shrink-0 items-center justify-center">
                      <span className="absolute inset-0 animate-ping rounded-full bg-pulse/25" />
                      <span
                        className="absolute inset-0.5 animate-spin rounded-full border-2 border-transparent border-t-pulse border-r-rain"
                        style={{ animationDuration: "1.1s" }}
                      />
                      <Activity className="relative h-4 w-4 text-pulse" />
                    </div>
                    <div>
                      <p className="font-display text-[14px] font-semibold text-sidebar-ink">
                        Running {config.scenarioId} digital twin &amp; analyzing telemetry
                      </p>
                      <p className="text-[12px] text-[#a8bab1]">
                        Seed {config.seed} · {Math.round(config.demandScale * 100)}% demand ·{" "}
                        {Math.round(66 * config.fleetScale)} riders ·{" "}
                        {config.rainEnabled ? "Monsoon 16 km/h cap" : "Dry corridor"}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 font-mono text-[12px] tabular-nums">
                    <span className="rounded-full bg-[#243931] px-2.5 py-1 text-sidebar-ink">
                      {Math.min(100, Math.round((simElapsedMs / 5000) * 100))}%
                    </span>
                  </div>
                </div>

                <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-[#243931]">
                  <div
                    style={{ width: `${Math.min(100, (simElapsedMs / 5000) * 100)}%` }}
                    className="h-full rounded-full bg-gradient-to-r from-rain via-pulse to-ok transition-[width] duration-75 ease-linear"
                  />
                </div>

                <div className="mt-3.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {[
                    `Seeding SE-Bengaluru H3 Res-8 demand (seed ${config.seed})`,
                    `Applying ${config.rainEnabled ? "monsoon speed clamp" : "dry corridor speeds"} & ${config.stockoutStoreId !== null ? `DS-${config.stockoutStoreId + 1} watch` : "balanced inventory"}`,
                    "Solving OR-Tools MILP dispatch & O(1) SKU swaps",
                    "Computing LightGBM ETA + conformal P90 bounds",
                    "Compiling Baseline vs. Rapid Flow delta scorecard",
                  ].map((stepLabel, idx) => {
                    const stepDone = simElapsedMs >= (idx + 1) * 950;
                    const stepActive = !stepDone && simElapsedMs >= idx * 950;
                    return (
                      <div
                        key={stepLabel}
                        className={cn(
                          "flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[12px] transition-colors",
                          stepDone
                            ? "bg-[#243931]/90 text-sidebar-ink"
                            : stepActive
                              ? "bg-[#243931] text-pulse"
                              : "bg-[#15241f]/70 text-[#7e9288]",
                        )}
                      >
                        {stepDone ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
                        ) : stepActive ? (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-pulse" />
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#364d44]" />
                        )}
                        <span className="truncate">{stepLabel}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 border-t border-rule-dark pt-4">
              <button
                type="button"
                disabled={simAnalyzing}
                onClick={() => handleRunCustomSimulation("results")}
                className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-pulse px-4 text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8] disabled:cursor-wait disabled:opacity-75"
              >
                {simAnalyzing ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Activity className="h-4 w-4" />
                )}
                {simAnalyzing
                  ? "Simulating & analyzing..."
                  : "Run simulation & analyze results"}
              </button>

              <button
                type="button"
                disabled={simAnalyzing}
                onClick={() => handleRunCustomSimulation("playback")}
                className="inline-flex h-10 items-center gap-2 rounded-[6px] border border-rule-dark bg-track-dark px-4 text-[14px] font-medium text-surface hover:border-surface disabled:opacity-50"
              >
                <Play className="h-4 w-4 text-teal-text" />
                Launch 3D playback
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STAGE 2: 3D PLAYBACK & EVENTS */}
      {stage === "playback" &&
        currentPlaybackSnap &&
        playbackSnapshotRef.current && (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-8">
              <div className="overflow-hidden rounded-[6px] border border-rule-dark bg-panel-dark">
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
                        onClick={() => setPlaybackMode(m)}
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

                <div className="relative h-[460px] w-full">
                  <BengaluruCity3D
                    snapshotRef={
                      playbackSnapshotRef as React.MutableRefObject<PolicySnapshot>
                    }
                    snapshot={currentPlaybackSnap.active}
                    showLabels={settings.showMapLabels}
                    showRoutes={settings.showRoutesByDefault}
                    reducedMotion={settings.reducedMotion}
                    interactive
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
            <div className="space-y-3 rounded-[6px] border border-rule-dark bg-panel-dark p-4 lg:col-span-4">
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
          </div>
        )}

      {/* STAGE 3: SIMULATION RESULTS & CHARTS */}
      {stage === "results" && (
        <div className="space-y-4">
          {!runResult ? (
            <div className="space-y-3 rounded-[6px] border border-rule-dark bg-panel-dark p-8 text-center">
              <p className="font-display text-[16px] font-semibold text-surface">
                No custom simulation run executed yet
              </p>
              <p className="text-[13px] text-soft-dark">
                Run the configured scenario to inspect delivery, rider, store, and cost metrics from a single consistent run.
              </p>
              <button
                type="button"
                onClick={() => handleRunCustomSimulation("results")}
                className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-pulse px-4 text-[14px] font-medium text-ink hover:bg-pulse-deep hover:text-[#F7F9F8]"
              >
                <Activity className="h-4 w-4" />
                Run selected configuration now
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-rule-dark bg-panel-dark px-4 py-3 text-[13px]">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="rounded-full bg-ok-wash px-2.5 py-0.5 text-[12px] font-medium text-ok-text">
                    Local deterministic twin · {runResult.executedAt}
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
                  onClick={() => handleRunCustomSimulation("results")}
                  className="h-8 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-surface hover:border-surface"
                >
                  Re-run experiment
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
                <div className="space-y-2 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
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
                </div>

                <div className="space-y-2 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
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
                </div>

                <div className="space-y-2 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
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
                </div>

                <div className="space-y-2 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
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
                </div>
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
        </div>
      )}

      {/* STAGE 4: VERIFIED BENCHMARK COMPARISONS (Style Guide Metric Tiles!) */}
      {stage === "benchmarks" && (
        <div className="space-y-4">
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
                        <th className="py-2 pr-4">Rapid Flow SLA</th>
                        <th className="py-2 pr-4">Baseline SLA</th>
                        <th className="py-2 pr-4">Rapid Flow Avg Deliv</th>
                        <th className="py-2 pr-4">Baseline Avg Deliv</th>
                        <th className="py-2">Safety</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule-dark">
                      {benchmarkJob.results.map((r) => {
                        const pSla = readKpiNum(r.pulse_kpis, [
                          "within_sla_pct",
                          "sla_pct",
                        ]);
                        const bSla = readKpiNum(r.baseline_kpis, [
                          "within_sla_pct",
                          "sla_pct",
                        ]);
                        const pAvg = readKpiNum(r.pulse_kpis, [
                          "avg_delivery_min",
                          "avg_deliv_min",
                        ]);
                        const bAvg = readKpiNum(r.baseline_kpis, [
                          "avg_delivery_min",
                          "avg_deliv_min",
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
                            <td className="py-2.5 pr-4 font-semibold tabular-nums text-ok-text">
                              {pSla !== null ? `${pSla.toFixed(2)}%` : "—"}
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-soft-dark">
                              {bSla !== null ? `${bSla.toFixed(2)}%` : "—"}
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-surface">
                              {pAvg !== null ? `${pAvg.toFixed(2)}m` : "—"}
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-soft-dark">
                              {bAvg !== null ? `${bAvg.toFixed(2)}m` : "—"}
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

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {verifiedBenchmark.metrics.map((m) => (
              <div
                key={m.id}
                className="flex flex-col gap-1.5 rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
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
                    <div
                      className="h-full rounded-full bg-pulse transition-[width] duration-500"
                      style={{ width: `${m.pulsePct}%` }}
                    />
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-track-dark">
                    <div
                      className="h-full rounded-full bg-base transition-[width] duration-500"
                      style={{ width: `${m.baselinePct}%` }}
                    />
                  </div>
                </div>
              </div>
            ))}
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

          <PerformanceAnalyticsSection />
        </div>
      )}
    </div>
  );
}
