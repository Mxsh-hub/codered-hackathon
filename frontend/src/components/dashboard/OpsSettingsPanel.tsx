"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Database,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { LOCALITY_FILTERS, SCENARIOS } from "@/services/simulation/scenarios";
import type { ScenarioId } from "@/services/simulation/types";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { RuntimeMode } from "@/types";

export function OpsSettingsPanel() {
  const {
    settings,
    updateSetting,
    resetSettings,
    resetOperationalSnapshot,
    connectionMode,
    wsStatus,
    sessionId,
    runtimeMode,
    scenarioId,
    playbackSpeed,
    setPlaybackSpeed,
    switchSessionConfig,
    gatewayHealth,
    dbHealth,
    backendError,
    refreshHealth,
    persistCurrentRun,
  } = usePulseOps();

  const [selectedScenario, setSelectedScenario] =
    useState<ScenarioId>(scenarioId);
  const [selectedMode, setSelectedMode] = useState<RuntimeMode>(runtimeMode);
  const [switching, setSwitching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [persisting, setPersisting] = useState(false);
  const [persistMessage, setPersistMessage] = useState<string | null>(null);

  const handleRefreshHealth = async () => {
    setRefreshing(true);
    try {
      await refreshHealth();
    } finally {
      setRefreshing(false);
    }
  };

  const handleApplySession = async () => {
    setSwitching(true);
    try {
      await switchSessionConfig({
        scenarioId: selectedScenario,
        mode: selectedMode,
      });
    } finally {
      setSwitching(false);
    }
  };

  const handlePersistRun = async () => {
    setPersisting(true);
    setPersistMessage(null);
    try {
      const res = await persistCurrentRun();
      if (res) {
        setPersistMessage(
          `Saved run ${res.run_id.slice(0, 8)} (${res.orders_persisted} orders, DB synced: ${res.database_synced ? "yes" : "local/parquet"})`,
        );
      } else {
        setPersistMessage("Connect to live backend session to persist runs.");
      }
    } catch (err) {
      setPersistMessage(
        err instanceof Error ? err.message : "Failed to persist run",
      );
    } finally {
      setPersisting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      {/* Backend, WebSocket & Database Telemetry Connectivity */}
      <div className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
          <div className="flex items-start gap-2.5">
            <Server className="mt-0.5 h-4 w-4 text-teal-text" />
            <div>
              <h2 className="font-display text-[15px] font-semibold text-surface">
                Backend, WebSocket &amp; database connectivity
              </h2>
              <p className="text-[13px] text-soft-dark">
                Live FastAPI Gateway (Port 8000), Core Engine (Port 8001), and Supabase/PostgreSQL status.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleRefreshHealth()}
            disabled={refreshing}
            className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-surface hover:border-surface disabled:opacity-50"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", refreshing && "animate-spin")}
            />
            {refreshing ? "Checking..." : "Refresh health"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-[8px] border border-rule-dark bg-track-dark p-3.5 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="font-medium text-surface">Gateway &amp; WS</span>
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-medium",
                  connectionMode === "backend" && wsStatus === "connected"
                    ? TELEMETRY_TONE_BADGE.healthy
                    : connectionMode === "connecting"
                      ? TELEMETRY_TONE_BADGE.warning
                      : TELEMETRY_TONE_BADGE.neutral,
                )}
              >
                {connectionMode} · {wsStatus}
              </span>
            </div>
            <dl className="mt-2 space-y-1 text-[12px] text-soft-dark">
              <div className="flex justify-between gap-2">
                <dt>Session ID</dt>
                <dd className="font-mono text-surface">
                  {sessionId ? sessionId.slice(0, 12) : "local-sim"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>State / Bus</dt>
                <dd className="text-surface">
                  {gatewayHealth
                    ? `${gatewayHealth.state_backend} / ${gatewayHealth.event_bus_backend}`
                    : "In-browser twin"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>Core engine</dt>
                <dd className="truncate text-surface">
                  {gatewayHealth?.core_engine_url ?? "Offline"}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-[8px] border border-rule-dark bg-track-dark p-3.5 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-medium text-surface">
                <Database className="h-3.5 w-3.5 text-teal-text" />
                Database &amp; Supabase
              </span>
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-medium",
                  dbHealth?.database_reachable ||
                    dbHealth?.supabase_rest_reachable
                    ? TELEMETRY_TONE_BADGE.healthy
                    : TELEMETRY_TONE_BADGE.warning,
                )}
              >
                {dbHealth?.database_reachable
                  ? "Postgres live"
                  : dbHealth?.supabase_rest_reachable
                    ? "Supabase REST"
                    : "Parquet fallback"}
              </span>
            </div>
            <dl className="mt-2 space-y-1 text-[12px] text-soft-dark">
              <div className="flex justify-between gap-2">
                <dt>Schema</dt>
                <dd className="font-mono text-surface">
                  {dbHealth?.db_schema ?? "pulse"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>Supabase REST</dt>
                <dd className="text-surface">
                  {dbHealth?.supabase_rest_reachable
                    ? `Reachable (${dbHealth.supabase_rest_status ?? 200})`
                    : dbHealth?.supabase_url_configured
                      ? "Configured (unreachable)"
                      : "URL not configured"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>Persisted runs</dt>
                <dd className="tabular-nums text-surface">
                  {dbHealth?.persisted_runs_count ?? 0}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {backendError && (
          <p className="rounded-[8px] border border-alarm/30 bg-alarm-wash px-3 py-2 text-[12px] text-alarm-text">
            Backend notice: {backendError}
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 rounded-[8px] border border-rule-dark bg-track-dark p-3.5 sm:grid-cols-3">
          <div>
            <label
              htmlFor="settings-scenario"
              className="block text-[12px] font-medium text-soft-dark"
            >
              Session scenario
            </label>
            <select
              id="settings-scenario"
              value={selectedScenario}
              onChange={(e) =>
                setSelectedScenario(e.target.value as ScenarioId)
              }
              className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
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
              htmlFor="settings-runtime-mode"
              className="block text-[12px] font-medium text-soft-dark"
            >
              Runtime mode
            </label>
            <select
              id="settings-runtime-mode"
              value={selectedMode}
              onChange={(e) => setSelectedMode(e.target.value as RuntimeMode)}
              className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
            >
              <option value="DUAL_LOCKSTEP_AB">DUAL_LOCKSTEP_AB (A/B)</option>
              <option value="SIMULATION">SIMULATION</option>
              <option value="HYBRID">HYBRID</option>
              <option value="LIVE">LIVE</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="settings-ws-speed"
              className="block text-[12px] font-medium text-soft-dark"
            >
              Live WS speed
            </label>
            <select
              id="settings-ws-speed"
              value={playbackSpeed}
              onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
              className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
            >
              <option value={1}>1x</option>
              <option value={2}>2x</option>
              <option value={5}>5x</option>
              <option value={10}>10x</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void handlePersistRun()}
            disabled={persisting || connectionMode !== "backend"}
            className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-surface hover:border-surface disabled:opacity-45"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-ok-text" />
            {persisting ? "Persisting..." : "Persist current run to DB"}
          </button>

          <button
            type="button"
            onClick={() => void handleApplySession()}
            disabled={switching}
            className="h-8 rounded-[6px] bg-pulse px-3.5 text-[13px] font-semibold text-ink hover:bg-pulse-deep hover:text-[#F4F5F0] disabled:opacity-50"
          >
            {switching ? "Starting session..." : "Apply & restart session"}
          </button>
        </div>

        {persistMessage && (
          <p className="text-[12px] text-teal-text">{persistMessage}</p>
        )}
      </div>

      <div className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex items-start justify-between gap-3 border-b border-rule-dark pb-4">
          <div className="flex items-start gap-2.5">
            <Settings className="mt-0.5 h-4 w-4 text-pulse" />
            <div>
              <h2 className="font-display text-[15px] font-semibold text-surface">
                Workspace preferences
              </h2>
              <p className="text-[13px] text-soft-dark">
                Persisted locally in your browser via localStorage.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={resetSettings}
            className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-soft-dark hover:border-surface hover:text-surface"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset defaults
          </button>
        </div>

        <div className="space-y-3 text-[14px]">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
            <div>
              <p className="font-medium text-surface">
                Default operational locality
              </p>
              <p className="text-[13px] text-soft-dark">
                Initial corridor filter applied across map, orders, and dark stores.
              </p>
            </div>
            <select
              aria-label="Default operational locality"
              value={settings.defaultLocality}
              onChange={(e) => updateSetting("defaultLocality", e.target.value)}
              className="h-8 rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
            >
              {LOCALITY_FILTERS.map((loc) => (
                <option key={loc} value={loc}>
                  {loc === "All locations" ? "All South-East Bengaluru" : loc}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
            <div>
              <p className="font-medium text-surface">Live map view mode</p>
              <p className="text-[13px] text-soft-dark">
                Open Live map in elevated 3D perspective or top-down 2D plan view.
              </p>
            </div>
            <div className="inline-flex h-8 rounded-[6px] border border-rule-dark bg-panel-dark p-0.5">
              {(["3d", "2d"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => updateSetting("mapViewMode", mode)}
                  className={
                    settings.mapViewMode === mode
                      ? "rounded-[4px] bg-track-dark px-3 text-[12px] font-semibold uppercase text-surface"
                      : "rounded-[4px] px-3 text-[12px] uppercase text-soft-dark hover:text-surface"
                  }
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
            <div>
              <p className="font-medium text-surface">
                Default simulation playback speed
              </p>
              <p className="text-[13px] text-soft-dark">
                Initial speed multiplier inside Simulation lab replay.
              </p>
            </div>
            <select
              aria-label="Default playback speed"
              value={settings.defaultPlaybackSpeed}
              onChange={(e) =>
                updateSetting(
                  "defaultPlaybackSpeed",
                  Number(e.target.value) as 1 | 5 | 15 | 40,
                )
              }
              className="h-8 rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
            >
              <option value={1}>1x (real-time step)</option>
              <option value={5}>5x (recommended)</option>
              <option value={15}>15x (fast scan)</option>
            </select>
          </div>

          {/* Style Guide Pill Switch Rows */}
          {[
            {
              key: "showMapLabels" as const,
              title: "Show map store labels",
              desc: "Display dark store catchment labels over the 3D city viewport.",
              tone: "bg-pulse",
            },
            {
              key: "showRoutesByDefault" as const,
              title: "Show active delivery routes",
              desc: "Render corridor routes for active riders and selected orders.",
              tone: "bg-rain",
            },
            {
              key: "reducedMotion" as const,
              title: "Reduced motion mode",
              desc: "Pause automatic clock ticking and minimize viewport transitions.",
              tone: "bg-pulse",
            },
            {
              key: "enableIncidentAlerts" as const,
              title: "Alert notifications indicator",
              desc: "Show active unacknowledged exception counts on sidebar and top header.",
              tone: "bg-alarm",
            },
          ].map((item) => {
            const on = settings[item.key];
            return (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={on}
                onClick={() => updateSetting(item.key, !on)}
                className="flex w-full items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5 text-left transition-colors hover:border-surface"
              >
                <div>
                  <p className="font-medium text-surface">{item.title}</p>
                  <p className="text-[13px] text-soft-dark">{item.desc}</p>
                </div>
                <span
                  className={cn(
                    "relative h-6 w-11 shrink-0 rounded-full border border-rule-dark transition-colors",
                    on ? item.tone : "bg-[#BFCAC9]",
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-[3px] h-4 w-4 rounded-full bg-[#F7F9F8] shadow-[0_0_0_1px_#B6C4C3] transition-all",
                      on ? "left-[25px]" : "left-[3px]",
                    )}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-mint p-4 text-[13px]">
        <div>
          <p className="font-medium text-surface">
            Reset local operational twin state
          </p>
          <p className="text-[13px] text-soft-dark">
            Restores the shared digital twin to 18:48 evening surge baseline and clears injected demo orders.
          </p>
        </div>
        <button
          type="button"
          onClick={resetOperationalSnapshot}
          className="h-8 rounded-[6px] bg-alarm px-3 text-[13px] font-medium text-[#F7F9F8] transition-colors hover:bg-ink"
        >
          Reset twin snapshot
        </button>
      </div>
    </div>
  );
}
