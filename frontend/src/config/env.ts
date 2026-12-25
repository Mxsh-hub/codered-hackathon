import type { RuntimeMode } from "@/types";
import type { ScenarioId } from "@/services/simulation/types";

const DEFAULT_API_BASE_URL = "http://localhost:8000";
const DEFAULT_WS_BASE_URL = "ws://localhost:8000";

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function inferBrowserLocalHost(fallbackUrl: string, ws = false): string {
  if (typeof window === "undefined") {
    return fallbackUrl;
  }
  const host = window.location.hostname;
  if (host === "127.0.0.1" || host === "localhost") {
    const proto =
      window.location.protocol === "https:"
        ? ws
          ? "wss:"
          : "https:"
        : ws
          ? "ws:"
          : "http:";
    return `${proto}//${host}:8000`;
  }
  return fallbackUrl;
}

export function resolveApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (configured) {
    return trimTrailingSlash(configured);
  }
  return trimTrailingSlash(inferBrowserLocalHost(DEFAULT_API_BASE_URL, false));
}

export function resolveWsBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_WS_BASE_URL?.trim();
  if (configured) {
    return trimTrailingSlash(configured);
  }
  const apiConfigured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (apiConfigured) {
    return trimTrailingSlash(apiConfigured.replace(/^http/i, "ws"));
  }
  return trimTrailingSlash(inferBrowserLocalHost(DEFAULT_WS_BASE_URL, true));
}

export const env = {
  apiBaseUrl: trimTrailingSlash(
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL,
  ),
  wsBaseUrl: trimTrailingSlash(
    process.env.NEXT_PUBLIC_WS_BASE_URL?.trim() || DEFAULT_WS_BASE_URL,
  ),
  defaultScenarioId: "SC-01" as ScenarioId,
  defaultRuntimeMode: "DUAL_LOCKSTEP_AB" as RuntimeMode,
  initialDemoMinute: 0,
  localFallbackDemoMinute: 708,
  apiTimeoutMs: 45_000,
  decisionTimeoutMs: 12_000,
  copilotTimeoutMs: 65_000,
  benchmarkTimeoutMs: 30_000,
  wsReconnectBaseMs: 800,
  wsReconnectMaxMs: 12_000,
  wsHeartbeatIntervalMs: 15_000,
} as const;
