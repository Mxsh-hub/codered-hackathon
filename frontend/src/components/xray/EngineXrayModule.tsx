"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ChevronLeft,
  ChevronRight,
  CloudRain,
  Cpu,
  Hexagon,
  PackageX,
  Pause,
  Play,
  Radio,
  RotateCcw,
  ScanSearch,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib";
import { PulseBeacon, RF_EASE } from "@/components/ui/motion-primitives";
import { pulseApi } from "@/services/api";
import { buildLocalEngineTrace } from "@/services/xray/localEngineTrace";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { EngineTraceH3Cell, EngineTraceResponse } from "@/types";
import { DecisionEventTape } from "./DecisionEventTape";
import {
  HawkesBurstChart,
  type HawkesMlDemandMetrics,
} from "./HawkesBurstChart";
import { MilpBatchMatrix } from "./MilpBatchMatrix";
import { SafetyGuardrailStrip } from "./SafetyGuardrailStrip";
import { StoreRouterInspector } from "./StoreRouterInspector";
import { TickPipelineFlow } from "./TickPipelineFlow";

const MAX_HISTORY = 16;
const POLL_INTERVAL_MS = 2500;

function traceFingerprint(t: EngineTraceResponse): string {
  const firstEvent = t.events[0]?.id ?? "";
  return `${t.source}|${t.sim_min.toFixed(2)}|${t.regime}|${t.is_raining ? 1 : 0}|${t.batches.length}|${t.deferred_order_ids.length}|${firstEvent}`;
}

function H3MicroGridPanel({ cells }: { cells: EngineTraceH3Cell[] }) {
  const kindStyle: Record<
    EngineTraceH3Cell["kind"],
    { label: string; className: string }
  > = {
    demand: {
      label: "Demand",
      className: "border-pulse/45 bg-pulse-wash/55 text-amber-text",
    },
    waterlog: {
      label: "Flooding",
      className: "border-rain/45 bg-rain-wash/60 text-teal-text",
    },
    gridlock: {
      label: "Heavy traffic",
      className: "border-alarm/45 bg-alarm-wash/60 text-alarm-text",
    },
  };

  return (
    <section
      aria-label="Local traffic and demand"
      className="flex h-full flex-col rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Hexagon className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
              Traffic and demand by area
            </h2>
          </div>
          <span className="rounded-full border border-rule-dark bg-[#faf9f4] px-2 py-0.5 text-[11px] font-medium text-soft-dark tabular-nums">
            {cells.length} areas
          </span>
        </div>
        <p className="mt-0.5 text-[12px] text-soft-dark">
          Traffic and demand help decide where riders should go next. 1× means normal speed.
        </p>
      </div>

      {cells.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-[12px] border border-dashed border-rule-dark bg-track-dark/60 px-4 py-8 text-center">
          <Hexagon className="h-5 w-5 text-muted-dark" aria-hidden="true" />
          <p className="mt-1.5 text-[12.5px] font-medium text-soft-dark">
            All areas are at normal speed.
          </p>
        </div>
      ) : (
        <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
          {cells.map((cell) => {
            const meta = kindStyle[cell.kind] ?? kindStyle.demand;
            const intensityPct = Math.max(
              6,
              Math.min(100, Math.round((Number.isFinite(cell.intensity) ? cell.intensity : 0) * 100)),
            );
            return (
              <div
                key={cell.h3_cell}
                className="rounded-[10px] border border-rule-dark/80 bg-[#faf9f4] p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11.5px] font-semibold text-surface">
                    {cell.h3_cell}
                  </span>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[9.5px] font-bold leading-none uppercase tracking-[0.03em]",
                      meta.className,
                    )}
                  >
                    {meta.label}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-soft-dark tabular-nums">
                  <span>
                    ({Number.isFinite(cell.x_km) ? cell.x_km.toFixed(1) : "0.0"},{" "}
                    {Number.isFinite(cell.z_km) ? cell.z_km.toFixed(1) : "0.0"}) km
                  </span>
                  <span className="font-semibold text-surface">
                    {Number.isFinite(cell.speed_mult) ? `${cell.speed_mult.toFixed(2)}×` : "1.00×"} speed
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-rule-dark/45">
                  <div
                    className={cn(
                      "h-full rounded-full",
                      cell.kind === "gridlock"
                        ? "bg-alarm"
                        : cell.kind === "waterlog"
                          ? "bg-rain"
                          : "bg-pulse",
                    )}
                    style={{ width: `${intensityPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function EngineXrayModule() {
  const reduced = Boolean(useReducedMotion());
  const {
    snapshot,
    snapshotRef,
    connectionMode,
    sessionId,
    rawRegime,
    activeObstacles,
    viewEntityOnMap,
    toggleDisruption,
    applyChaosPreset,
    applyOverride,
  } = usePulseOps();

  const [paused, setPaused] = React.useState(false);
  const [timeline, setTimeline] = React.useState<{
    items: EngineTraceResponse[];
    index: number;
  }>({ items: [], index: 0 });
  const [refreshNonce, setRefreshNonce] = React.useState(0);
  const [chaosBusy, setChaosBusy] = React.useState<"rain" | "stockout" | "reset" | null>(null);
  const [chaosMessage, setChaosMessage] = React.useState<string | null>(null);
  const [backendOfflineNote, setBackendOfflineNote] = React.useState<string | null>(null);

  const history = timeline.items;
  const historyIndex = timeline.index;

  const rawRegimeRef = React.useRef(rawRegime);
  const obstaclesRef = React.useRef(activeObstacles);
  rawRegimeRef.current = rawRegime;
  obstaclesRef.current = activeObstacles;

  const pushTrace = React.useCallback((nextTrace: EngineTraceResponse) => {
    setTimeline((prev) => {
      if (
        prev.items.length > 0 &&
        traceFingerprint(prev.items[prev.items.length - 1]) === traceFingerprint(nextTrace)
      ) {
        const replaced = [...prev.items];
        replaced[replaced.length - 1] = nextTrace;
        return { items: replaced, index: replaced.length - 1 };
      }
      const combined = [...prev.items, nextTrace];
      const trimmed = combined.length > MAX_HISTORY ? combined.slice(-MAX_HISTORY) : combined;
      return { items: trimmed, index: trimmed.length - 1 };
    });
  }, []);

  // Poll backend engine trace every 2.5s when connected; gracefully fall back to local twin trace
  React.useEffect(() => {
    if (paused) return;

    let cancelled = false;
    let activeController: AbortController | null = null;

    const collectOnce = async () => {
      const snap = snapshotRef.current;
      if (connectionMode === "backend" && sessionId) {
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;
        try {
          const remote = await pulseApi.getEngineTrace(sessionId, controller.signal);
          if (cancelled || controller.signal.aborted) return;
          setBackendOfflineNote(null);
          pushTrace(remote);
          return;
        } catch (err) {
          if (cancelled || controller.signal.aborted) return;
          if (err instanceof Error && err.name === "AbortError") return;
          setBackendOfflineNote("Live updates unavailable. Showing the local simulation.");
        }
      } else {
        setBackendOfflineNote(null);
      }

      if (cancelled) return;
      const localTrace = buildLocalEngineTrace({
        snapshot: snap,
        sessionId,
        rawRegime: rawRegimeRef.current,
        activeObstacles: obstaclesRef.current,
        lastSolverMs: snap.kpis.p50DecisionMs,
      });
      pushTrace(localTrace);
    };

    void collectOnce();
    const timer = window.setInterval(() => {
      void collectOnce();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      activeController?.abort();
      window.clearInterval(timer);
    };
  }, [paused, connectionMode, sessionId, refreshNonce, pushTrace, snapshotRef]);

  // Instant local trace refresh when key live state flips (e.g. rain/stockout/reset in local fallback)
  const stockoutActive = snapshot.stockoutStoreId !== null;
  React.useEffect(() => {
    if (paused) return;
    if (connectionMode !== "backend") {
      const localTrace = buildLocalEngineTrace({
        snapshot: snapshotRef.current,
        sessionId,
        rawRegime,
        activeObstacles,
        lastSolverMs: snapshotRef.current.kpis.p50DecisionMs,
      });
      pushTrace(localTrace);
    }
  }, [
    snapshot.isRaining,
    snapshot.stockoutStoreId,
    snapshot.fleetDropActive,
    connectionMode,
    sessionId,
    rawRegime,
    activeObstacles,
    paused,
    pushTrace,
    snapshotRef,
  ]);

  const activeTrace = React.useMemo<EngineTraceResponse>(() => {
    if (history.length > 0) {
      const idx = Math.max(0, Math.min(history.length - 1, historyIndex));
      return history[idx];
    }
    return buildLocalEngineTrace({
      snapshot,
      sessionId,
      rawRegime,
      activeObstacles,
      lastSolverMs: snapshot.kpis.p50DecisionMs,
    });
  }, [history, historyIndex, snapshot, sessionId, rawRegime, activeObstacles]);

  const isAtLatest = history.length === 0 || historyIndex >= history.length - 1;
  const isLive = !paused && isAtLatest;
  const isBackendSource = activeTrace.source === "backend_engine";
  const mlDemandMetrics = (
    activeTrace as EngineTraceResponse & {
      ml_demand_metrics?: HawkesMlDemandMetrics;
    }
  ).ml_demand_metrics;
  const heroMlWape =
    mlDemandMetrics &&
    typeof mlDemandMetrics.wape_pct === "number" &&
    Number.isFinite(mlDemandMetrics.wape_pct)
      ? mlDemandMetrics.wape_pct
      : null;
  const heroMlInferenceMs =
    mlDemandMetrics &&
    typeof mlDemandMetrics.inference_ms === "number" &&
    Number.isFinite(mlDemandMetrics.inference_ms)
      ? mlDemandMetrics.inference_ms
      : null;
  const heroMlStat =
    heroMlWape !== null
      ? `WAPE ${heroMlWape.toFixed(1)}%`
      : heroMlInferenceMs !== null
        ? `${heroMlInferenceMs < 0.01 ? heroMlInferenceMs.toFixed(3) : heroMlInferenceMs.toFixed(2)} ms`
        : null;

  const handleStepBack = () => {
    setPaused(true);
    setTimeline((prev) =>
      prev.items.length <= 1 ? prev : { ...prev, index: Math.max(0, prev.index - 1) },
    );
  };

  const handleStepForward = () => {
    setTimeline((prev) =>
      prev.items.length <= 1
        ? prev
        : { ...prev, index: Math.min(prev.items.length - 1, prev.index + 1) },
    );
  };

  const handleGoLive = () => {
    setPaused(false);
    setTimeline((prev) => ({
      ...prev,
      index: Math.max(0, prev.items.length - 1),
    }));
    setRefreshNonce((n) => n + 1);
  };

  const handleToggleRain = async () => {
    setChaosBusy("rain");
    setChaosMessage(null);
    const nextActive = !activeTrace.is_raining;
    try {
      await toggleDisruption({ type: "RAIN", active: nextActive });
      setChaosMessage(nextActive ? "Rain is on. Riders travel slower and carry fewer orders." : "Rain cleared");
    } catch {
      try {
        if (nextActive) {
          await applyChaosPreset("monsoon_surge");
          setChaosMessage("Heavy rain and high demand simulated");
        }
      } catch {
        setChaosMessage("Could not change the weather. Try again.");
      }
    } finally {
      setChaosBusy(null);
      setPaused(false);
      setRefreshNonce((n) => n + 1);
    }
  };

  const handleToggleStockout = async () => {
    setChaosBusy("stockout");
    setChaosMessage(null);
    const nextActive = !stockoutActive;
    try {
      await toggleDisruption({ type: "STOCKOUT", storeId: 0, active: nextActive });
      setChaosMessage(
        nextActive
          ? "DS-1 is out of stock. Checking other stores and replacement items."
          : "DS-1 has stock again",
      );
    } catch {
      setChaosMessage("Could not change stock at DS-1");
    } finally {
      setChaosBusy(null);
      setPaused(false);
      setRefreshNonce((n) => n + 1);
    }
  };

  const handleResetNormal = async () => {
    setChaosBusy("reset");
    setChaosMessage(null);
    try {
      await Promise.allSettled([
        toggleDisruption({ type: "RAIN", active: false }),
        toggleDisruption({ type: "STOCKOUT", storeId: 0, active: false }),
        toggleDisruption({ type: "FLEET_DROP", active: false }),
        applyOverride({ killSwitchToBaseline: false, maxBatchOverride: null }),
      ]);
      setChaosMessage("Normal conditions restored");
    } catch {
      setChaosMessage("Partial reset completed");
    } finally {
      setChaosBusy(null);
      setPaused(false);
      setRefreshNonce((n) => n + 1);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 pb-8 sm:gap-5">
      {/* Sleek Deep Forest Hero Command Header */}
      <motion.header
        initial={reduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduced ? 0 : 0.3, ease: RF_EASE }}
        className="relative overflow-hidden rounded-panel border border-forest bg-forest p-4 text-sidebar-ink sm:p-5"
      >
        <div className="relative z-10 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          {/* Left: Brand / Title / Live Source Pill */}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-pulse">
                <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
                How Rapid Flow plans deliveries
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                  isBackendSource
                    ? "border-ok/45 bg-ok/20 text-[#dce8dc]"
                    : "border-pulse/45 bg-pulse/20 text-[#f7e8ca]",
                )}
              >
                <PulseBeacon
                  tone={isBackendSource ? "ok" : "pulse"}
                  size="xs"
                  active={isLive}
                />
                {isBackendSource
                  ? "Live data"
                  : "Local simulation"}
              </span>
              {mlDemandMetrics?.loaded && (
                <span
                  title={
                    heroMlInferenceMs !== null
                      ? `${mlDemandMetrics.model_name} · ${heroMlInferenceMs < 0.01 ? heroMlInferenceMs.toFixed(3) : heroMlInferenceMs.toFixed(2)} ms CPU`
                      : mlDemandMetrics.model_name
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-rain/55 bg-rain/25 px-2.5 py-0.5 text-[11px] font-semibold text-[#d5e5e6] tabular-nums"
                >
                  <Sparkles className="h-3 w-3 text-pulse" aria-hidden="true" />
                  ML Demand ONNX
                  {mlDemandMetrics.model_name ? ` · ${mlDemandMetrics.model_name}` : ""}
                  {heroMlStat ? ` · ${heroMlStat}` : ""}
                </span>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] text-sidebar-ink/75 tabular-nums">
                <Cpu className="h-3.5 w-3.5 text-pulse" aria-hidden="true" />
                {activeTrace.clock} · {activeTrace.regime.replace(/_/g, " ")} ·{" "}
                {activeTrace.active_order_count} active orders · Planning time{" "}
                {activeTrace.solver_latency_ms.toFixed(1)} ms
              </span>
            </div>

            {(backendOfflineNote || chaosMessage) && (
              <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-sidebar-ink/15 bg-white/10 px-2.5 py-0.5 text-[11.5px] text-sidebar-ink/85">
                <Sparkles className="h-3 w-3 text-pulse" aria-hidden="true" />
                {chaosMessage ?? backendOfflineNote}
              </p>
            )}
          </div>

          {/* Right: Quick Live Chaos Trigger Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={chaosBusy !== null}
              onClick={() => void handleToggleRain()}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[10px] border px-3 py-2 text-[12px] font-semibold transition-colors disabled:opacity-60",
                activeTrace.is_raining
                  ? "border-rain bg-rain text-sidebar-ink shadow-sm"
                  : "border-sidebar-ink/20 bg-white/10 text-sidebar-ink hover:bg-white/15",
              )}
            >
              <CloudRain className="h-3.5 w-3.5" aria-hidden="true" />
              {chaosBusy === "rain"
                ? "Applying..."
                : activeTrace.is_raining
                  ? "Stop rain"
                  : "Simulate rain"}
            </button>

            <button
              type="button"
              disabled={chaosBusy !== null}
              onClick={() => void handleToggleStockout()}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[10px] border px-3 py-2 text-[12px] font-semibold transition-colors disabled:opacity-60",
                stockoutActive
                  ? "border-alarm bg-alarm text-sidebar-ink shadow-sm"
                  : "border-sidebar-ink/20 bg-white/10 text-sidebar-ink hover:bg-white/15",
              )}
            >
              <PackageX className="h-3.5 w-3.5" aria-hidden="true" />
              {chaosBusy === "stockout"
                ? "Applying..."
                : stockoutActive
                  ? "Restock DS-1"
                  : "Simulate empty DS-1"}
            </button>

            <button
              type="button"
              disabled={chaosBusy !== null}
              onClick={() => void handleResetNormal()}
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-sidebar-ink/20 bg-white/5 px-3 py-2 text-[12px] font-medium text-sidebar-ink/90 transition-colors hover:bg-white/15 disabled:opacity-60"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {chaosBusy === "reset" ? "Resetting..." : "Reset conditions"}
            </button>
          </div>
        </div>

        {/* Live / Pause / Step Back / Step Forward Tick Scrubber */}
        <div className="relative z-10 mt-4 flex flex-wrap items-center gap-2.5 rounded-[11px] border border-sidebar-ink/15 bg-black/20 px-3 py-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => (paused ? handleGoLive() : setPaused(true))}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors",
                isLive
                  ? "bg-pulse text-surface"
                  : "border border-sidebar-ink/20 bg-white/10 text-sidebar-ink hover:bg-white/18",
              )}
            >
              {paused ? (
                <>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Resume Live
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  Pause
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleStepBack}
              disabled={history.length <= 1 || historyIndex <= 0}
              aria-label="Previous update"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-sidebar-ink/15 bg-white/8 text-sidebar-ink transition-colors hover:bg-white/16 disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleStepForward}
              disabled={history.length <= 1 || historyIndex >= history.length - 1}
              aria-label="Next update"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-sidebar-ink/15 bg-white/8 text-sidebar-ink transition-colors hover:bg-white/16 disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>

            {!isLive && (
              <button
                type="button"
                onClick={handleGoLive}
                className="ml-1 inline-flex items-center gap-1 rounded-[8px] border border-ok/45 bg-ok/25 px-2.5 py-1.5 text-[11.5px] font-semibold text-[#dce8dc] transition-colors hover:bg-ok/35"
              >
                <Radio className="h-3 w-3" aria-hidden="true" />
                Live
              </button>
            )}
          </div>

          {/* Rolling 16-tick scrubber slider */}
          <div className="flex min-w-[180px] flex-1 items-center gap-2.5">
            <input
              type="range"
              aria-label="Review recent decisions"
              min={0}
              max={Math.max(0, history.length - 1)}
              step={1}
              value={Math.min(historyIndex, Math.max(0, history.length - 1))}
              onChange={(e) => {
                const nextIndex = Number(e.target.value);
                setPaused(true);
                setTimeline((prev) => ({ ...prev, index: nextIndex }));
              }}
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-sidebar-ink/25 accent-[#e5ad48]"
            />
            <span className="shrink-0 text-[11.5px] font-medium text-sidebar-ink/80 tabular-nums">
              {isLive ? "LIVE" : "REPLAY"} · Update {history.length > 0 ? historyIndex + 1 : 1} /{" "}
              {Math.max(1, history.length)}
            </span>
          </div>

          <span className="hidden text-[11px] text-sidebar-ink/60 tabular-nums sm:inline">
            Last {MAX_HISTORY} updates · Checks every {POLL_INTERVAL_MS / 1000}s
          </span>
        </div>
      </motion.header>

      {/* 1. 7-Stage Execution Pipeline */}
      <TickPipelineFlow
        stages={activeTrace.stages}
        isRaining={activeTrace.is_raining}
        solverBackend={activeTrace.solver_backend}
        solverLatencyMs={activeTrace.solver_latency_ms}
        clock={activeTrace.clock}
        regime={activeTrace.regime}
      />

      {/* 2. 4 Hard Safety Guardrail Speedometers */}
      <SafetyGuardrailStrip
        gauges={activeTrace.safety_gauges}
        isRaining={activeTrace.is_raining}
      />

      {/* 3. MILP Batch Assignment Matrix */}
      <MilpBatchMatrix
        batches={activeTrace.batches}
        deferredOrderIds={activeTrace.deferred_order_ids}
        solverBackend={activeTrace.solver_backend}
        solverLatencyMs={activeTrace.solver_latency_ms}
        candidateBatchCount={activeTrace.candidate_batch_count}
        batchedOrderCount={activeTrace.batched_order_count}
        singletonCount={activeTrace.singleton_count}
        maxBatchCap={activeTrace.max_batch_cap}
        isRaining={activeTrace.is_raining}
        onInspectEntity={viewEntityOnMap}
      />

      {/* 4. Dynamic 5-Store Router Inspector */}
      <StoreRouterInspector
        decisions={activeTrace.routing_decisions}
        onInspectEntity={viewEntityOnMap}
      />

      {/* 5. Hawkes Self-Exciting Burst Forecast */}
      <HawkesBurstChart
        stores={activeTrace.hawkes_stores}
        isRaining={activeTrace.is_raining}
        mlMetrics={mlDemandMetrics}
        onInspectStore={(storeId) => viewEntityOnMap({ type: "store", id: storeId })}
      />

      {/* 6. Decision Event Tape + Traffic and demand by area */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 sm:gap-5">
        <div className="lg:col-span-8">
          <DecisionEventTape
            events={activeTrace.events}
            onSelectEntity={viewEntityOnMap}
          />
        </div>
        <div className="lg:col-span-4">
          <H3MicroGridPanel cells={activeTrace.h3_cells} />
        </div>
      </div>
    </div>
  );
}
