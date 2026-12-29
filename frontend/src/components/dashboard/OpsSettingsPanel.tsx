"use client";

import { useState, useSyncExternalStore } from "react";
import { motion } from "framer-motion";
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { McpAdminCard } from "@/components/dashboard/McpAdminCard";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { DATA_PROVENANCE_LIST } from "@/lib/provenance";
import {
  getApiKey,
  getAuthToken,
  setApiKey,
  setAuthToken,
} from "@/services/api/client";
import { LOCALITY_FILTERS, SCENARIOS } from "@/services/simulation/scenarios";
import type { ScenarioId } from "@/services/simulation/types";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { RuntimeMode } from "@/types";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

const authListeners = new Set<() => void>();

function notifyAuthListeners(): void {
  for (const listener of authListeners) {
    listener();
  }
}

function subscribeAuthStore(callback: () => void): () => void {
  authListeners.add(callback);
  if (typeof window === "undefined") {
    return () => {
      authListeners.delete(callback);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === "rapidflow_auth_token" ||
      event.key === "rapidflow_api_key"
    ) {
      callback();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    authListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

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
  const [authTokenDraft, setAuthTokenDraft] = useState("");
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [showAuthToken, setShowAuthToken] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [authMessage, setAuthMessage] = useState<string | null>(null);

  const hasStoredToken = useSyncExternalStore(
    subscribeAuthStore,
    () => Boolean(getAuthToken()),
    () => false,
  );
  const hasStoredApiKey = useSyncExternalStore(
    subscribeAuthStore,
    () => Boolean(getApiKey()),
    () => false,
  );

  const handleSaveCredentials = () => {
    const tokenInput = authTokenDraft.trim();
    const keyInput = apiKeyDraft.trim();
    if (!tokenInput && !keyInput) {
      setAuthMessage("Enter a Bearer JWT or API key before saving.");
      return;
    }
    if (tokenInput) {
      setAuthToken(tokenInput);
    }
    if (keyInput) {
      setApiKey(keyInput);
    }
    setAuthTokenDraft("");
    setApiKeyDraft("");
    setShowAuthToken(false);
    setShowApiKey(false);
    notifyAuthListeners();
    setAuthMessage(
      "Credentials saved to browser sessionStorage for outgoing API requests.",
    );
  };

  const handleClearCredentials = () => {
    setAuthToken(null);
    setApiKey(null);
    setAuthTokenDraft("");
    setApiKeyDraft("");
    setShowAuthToken(false);
    setShowApiKey(false);
    notifyAuthListeners();
    setAuthMessage("Cleared stored Bearer JWT and API key from this browser.");
  };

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
    <div className="mx-auto max-w-[1100px] space-y-4">
      {/* Backend, WebSocket & Database Telemetry Connectivity */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: RF_EASE }}
        className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
          <div className="flex items-start gap-2.5">
            <Server className="size-9 shrink-0 rounded-lg bg-mint p-2 text-pulse-deep" />
            <div>
              <h2 className="font-display text-[18px] font-semibold text-surface">
                Backend, WebSocket &amp; database connectivity
              </h2>
              <p className="text-[13px] text-soft-dark">
                Live FastAPI Gateway, Core Optimization Engine, and Supabase/PostgreSQL connectivity.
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
            <dl className="mt-3 space-y-2 text-[13px] text-soft-dark">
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
            <dl className="mt-3 space-y-2 text-[13px] text-soft-dark">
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

        <div className="grid grid-cols-1 gap-3 rounded-[8px] border border-rule-dark bg-track-dark p-3.5 md:grid-cols-[1.5fr_1fr_0.65fr]">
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
              className="mt-1 h-10 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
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
              className="mt-1 h-10 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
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
              className="mt-1 h-10 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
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
      </motion.div>

      {/* Workspace Auth & Tenant Token */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.05, ease: RF_EASE }}
        className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
          <div className="flex items-start gap-2.5">
            <KeyRound className="size-9 shrink-0 rounded-lg bg-mint p-2 text-pulse-deep" />
            <div>
              <h2 className="font-display text-[18px] font-semibold text-surface">
                Workspace Auth &amp; Tenant Token
              </h2>
              <p className="text-[13px] text-soft-dark">
                Optional credentials attached as{" "}
                <code className="rounded bg-track-dark px-1 py-0.5 font-mono text-[11px] text-surface">
                  Authorization: Bearer
                </code>{" "}
                or{" "}
                <code className="rounded bg-track-dark px-1 py-0.5 font-mono text-[11px] text-surface">
                  X-API-Key
                </code>
                . Stored only in browser sessionStorage (zero secrets in env or bundle).
              </p>
            </div>
          </div>

          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
              hasStoredToken || hasStoredApiKey
                ? TELEMETRY_TONE_BADGE.healthy
                : TELEMETRY_TONE_BADGE.neutral,
            )}
          >
            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            {hasStoredToken
              ? "Bearer token active"
              : hasStoredApiKey
                ? "API key active"
                : "Anonymous session"}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="settings-auth-token"
              className="flex items-center justify-between text-[12px] font-medium text-soft-dark"
            >
              <span>Bearer JWT (optional)</span>
              {hasStoredToken && (
                <span className="text-[11px] text-ok-text">Stored</span>
              )}
            </label>
            <div className="relative mt-1">
              <input
                id="settings-auth-token"
                type={showAuthToken ? "text" : "password"}
                value={authTokenDraft}
                onChange={(e) => setAuthTokenDraft(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  hasStoredToken
                    ? "Enter new JWT to replace"
                    : "Paste tenant Bearer JWT"
                }
                className="h-9 w-full rounded-[6px] border border-rule-dark bg-track-dark pr-9 pl-2.5 font-mono text-[12px] text-surface placeholder:font-sans placeholder:text-soft-dark/80 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowAuthToken((prev) => !prev)}
                aria-label={showAuthToken ? "Hide Bearer JWT" : "Show Bearer JWT"}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-soft-dark hover:text-surface"
              >
                {showAuthToken ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="settings-api-key"
              className="flex items-center justify-between text-[12px] font-medium text-soft-dark"
            >
              <span>API key (optional)</span>
              {hasStoredApiKey && (
                <span className="text-[11px] text-ok-text">Stored</span>
              )}
            </label>
            <div className="relative mt-1">
              <input
                id="settings-api-key"
                type={showApiKey ? "text" : "password"}
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  hasStoredApiKey
                    ? "Enter new API key to replace"
                    : "Paste workspace X-API-Key"
                }
                className="h-9 w-full rounded-[6px] border border-rule-dark bg-track-dark pr-9 pl-2.5 font-mono text-[12px] text-surface placeholder:font-sans placeholder:text-soft-dark/80 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((prev) => !prev)}
                aria-label={showApiKey ? "Hide API key" : "Show API key"}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-soft-dark hover:text-surface"
              >
                {showApiKey ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12px] text-soft-dark">
            Keys:{" "}
            <code className="font-mono text-[11px] text-surface">
              rapidflow_auth_token
            </code>{" "}
            /{" "}
            <code className="font-mono text-[11px] text-surface">
              rapidflow_api_key
            </code>
            . Bearer JWT takes precedence when both are set.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClearCredentials}
              disabled={
                !hasStoredToken &&
                !hasStoredApiKey &&
                !authTokenDraft &&
                !apiKeyDraft
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-soft-dark hover:border-surface hover:text-surface disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
            <button
              type="button"
              onClick={handleSaveCredentials}
              disabled={!authTokenDraft.trim() && !apiKeyDraft.trim()}
              className="h-8 rounded-[6px] bg-forest px-3.5 text-[13px] font-medium text-sidebar-ink hover:bg-surface disabled:opacity-45"
            >
              Save credentials
            </button>
          </div>
        </div>

        {authMessage && (
          <p className="text-[12px] text-teal-text" role="status">
            {authMessage}
          </p>
        )}

        <div className="border-t border-rule-dark pt-3.5">
          <p className="mb-2 text-[12px] font-medium text-soft-dark">
            Data provenance legend
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {DATA_PROVENANCE_LIST.map((item) => (
              <div
                key={item.id}
                className="flex flex-col items-start gap-1.5 rounded-[8px] border border-rule-dark bg-track-dark p-2.5"
              >
                <ProvenanceBadge provenance={item.id} compact />
                <p className="text-[11px] leading-snug text-soft-dark">
                  {item.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </motion.div>

      <McpAdminCard />

      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.1, ease: RF_EASE }}
        className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
          <div className="flex items-start gap-2.5">
            <Settings className="size-9 shrink-0 rounded-lg bg-mint p-2 text-pulse-deep" />
            <div>
              <h2 className="font-display text-[18px] font-semibold text-surface">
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
            <div className="inline-flex h-8 rounded-[8px] border border-rule-dark bg-panel-dark p-0.5">
              {(["3d", "2d"] as const).map((mode) => {
                const active = settings.mapViewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateSetting("mapViewMode", mode)}
                    className={cn(
                      "relative rounded-[6px] px-3 text-[12px] uppercase transition-colors",
                      active
                        ? "font-semibold text-surface"
                        : "text-soft-dark hover:text-surface",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-map-mode"
                        transition={{ type: "spring", stiffness: 420, damping: 32 }}
                        className="absolute inset-0 rounded-[6px] bg-track-dark ring-1 ring-rule-dark"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{mode}</span>
                  </button>
                );
              })}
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
                    "relative flex h-6 w-11 shrink-0 items-center rounded-full border border-rule-dark px-[3px] transition-colors",
                    on ? cn(item.tone, "justify-end") : "justify-start bg-[#BFCAC9]",
                  )}
                >
                  <motion.span
                    layout
                    transition={{ type: "spring", stiffness: 520, damping: 34 }}
                    className="h-4 w-4 rounded-full bg-[#F7F9F8] shadow-[0_0_0_1px_#B6C4C3]"
                  />
                </span>
              </button>
            );
          })}
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, delay: 0.14, ease: RF_EASE }}
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-mint p-4 text-[13px] shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
      >
        <div>
          <p className="font-medium text-surface">
            Reset local operational twin state
          </p>
          <p className="text-[13px] text-soft-dark">
            Restores the shared digital twin to 18:48 evening surge baseline and clears injected demo orders.
          </p>
        </div>
        <motion.button
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={resetOperationalSnapshot}
          className="h-8 rounded-[8px] bg-alarm px-3 text-[13px] font-medium text-[#F7F9F8] transition-colors hover:bg-ink"
        >
          Reset twin snapshot
        </motion.button>
      </motion.div>
    </div>
  );
}
