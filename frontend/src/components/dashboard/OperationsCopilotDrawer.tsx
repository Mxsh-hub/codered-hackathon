"use client";

import { useState } from "react";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type { CopilotQueryResult } from "@/types";

interface OperationsCopilotDrawerProps {
  open: boolean;
  onClose: () => void;
}

const SUGGESTED_PROMPTS = [
  "Why is SLA dropping or under pressure right now?",
  "Compare Rapid Flow vs Baseline during rain and stock-outs",
  "Which dark stores or riders need immediate action?",
  "Summarize active obstacles and safety invariants",
];

function formatCitedMetricEntries(result: CopilotQueryResult): Array<{
  label: string;
  value: string;
  unit?: string;
  source?: string;
}> {
  if (
    result.raw_insight?.cited_metrics &&
    result.raw_insight.cited_metrics.length > 0
  ) {
    return result.raw_insight.cited_metrics.map((m) => ({
      label: m.metric,
      value: String(m.value),
      unit: m.unit,
      source: m.source,
    }));
  }

  return Object.entries(result.cited_metrics ?? {})
    .slice(0, 8)
    .map(([key, val]) => {
      if (val && typeof val === "object" && "value" in val) {
        const obj = val as { value?: unknown; unit?: string; source?: string };
        return {
          label: key,
          value: String(obj.value ?? ""),
          unit: obj.unit,
          source: obj.source,
        };
      }
      return {
        label: key.replaceAll("_", " "),
        value:
          typeof val === "number"
            ? Number.isInteger(val)
              ? String(val)
              : val.toFixed(2)
            : String(val ?? ""),
      };
    });
}

export function OperationsCopilotDrawer({
  open,
  onClose,
}: OperationsCopilotDrawerProps) {
  const {
    connectionMode,
    sessionId,
    rawRegime,
    snapshot,
    copilotMessages,
    copilotLoading,
    copilotError,
    askCopilot,
    clearCopilotHistory,
  } = usePulseOps();

  const [question, setQuestion] = useState("");
  const [includeBaselineComparison, setIncludeBaselineComparison] =
    useState(true);

  if (!open) return null;

  const latestResult =
    [...copilotMessages].reverse().find((m) => m.result !== null)?.result ??
    null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || copilotLoading) return;
    setQuestion("");
    await askCopilot(q, includeBaselineComparison);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#192C26]/40 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ops-copilot-title"
    >
      <div className="flex h-full w-full max-w-lg flex-col border-l border-rule-dark bg-panel-dark shadow-[-10px_0_30px_rgba(25,44,38,0.16)]">
        {/* Top Forest Bar */}
        <div className="flex items-center justify-between gap-3 bg-forest px-5 py-3.5 text-sidebar-ink">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-pulse text-ink">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="ops-copilot-title"
                className="truncate font-display text-[16px] font-semibold text-sidebar-ink"
              >
                Operations Copilot
              </h2>
              <p className="truncate text-[12px] text-sidebar-ink/75">
                {connectionMode === "backend" && sessionId
                  ? `Session ${sessionId.slice(0, 8)} · ${rawRegime.replaceAll("_", " ")} · ${snapshot.clock}`
                  : `Local twin context · ${snapshot.clock}`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {copilotMessages.length > 0 && (
              <button
                type="button"
                onClick={clearCopilotHistory}
                title="Clear conversation"
                aria-label="Clear Copilot history"
                className="flex h-8 w-8 items-center justify-center rounded-[8px] text-sidebar-ink/80 transition-colors hover:bg-white/10 hover:text-sidebar-ink"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Operations Copilot"
              className="flex h-8 w-8 items-center justify-center rounded-[8px] text-sidebar-ink/80 transition-colors hover:bg-white/10 hover:text-sidebar-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Status & Mode / Model Ribbon */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark bg-mint/55 px-4 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium",
                latestResult?.mode === "gemini"
                  ? TELEMETRY_TONE_BADGE.healthy
                  : latestResult?.mode === "offline_fallback"
                    ? TELEMETRY_TONE_BADGE.warning
                    : "bg-panel-dark text-surface",
              )}
            >
              <Bot className="h-3 w-3" />
              {latestResult
                ? latestResult.mode === "gemini"
                  ? "Live LLM"
                  : "Offline fallback"
                : "Ready"}
            </span>
            <span className="rounded-full border border-rule-dark bg-panel-dark px-2.5 py-0.5 font-mono text-[11px] text-soft-dark">
              {latestResult?.model ?? "nvidia/nemotron-3.5-super-vl:free"}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-panel-dark px-2 py-0.5 text-[11px] text-teal-text">
              <ShieldCheck className="h-3 w-3" />
              Advisory only
            </span>
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-surface">
            <input
              type="checkbox"
              checked={includeBaselineComparison}
              onChange={(e) => setIncludeBaselineComparison(e.target.checked)}
              className="accent-pulse"
            />
            A/B vs Baseline
          </label>
        </div>

        {/* Conversation Feed */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {copilotMessages.length === 0 ? (
            <div className="space-y-4 rounded-[12px] border border-rule-dark bg-track-dark p-4">
              <div>
                <p className="font-display text-[15px] font-semibold text-surface">
                  Ask live telemetry &amp; regime diagnostics
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-soft-dark">
                  Queries <code className="text-surface">/api/v1/ops/copilot/query</code> against the active session snapshot, A/B baseline deltas, active chaos obstacles, and read-only DB state.
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-[12px] font-medium text-soft-dark">
                  Quick operational prompts
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {SUGGESTED_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={copilotLoading}
                      onClick={() =>
                        void askCopilot(prompt, includeBaselineComparison)
                      }
                      className="rounded-[9px] border border-rule-dark bg-panel-dark px-3 py-2 text-left text-[13px] font-medium text-surface transition-colors hover:border-forest hover:bg-mint/40 disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            copilotMessages.map((exchange) => {
              const res = exchange.result;
              const cited = res ? formatCitedMetricEntries(res) : [];
              const regimeText = res?.raw_insight?.regime_analysis;
              const safetyStatus = res?.raw_insight?.safety_status;
              const obstacleImpacts =
                res?.raw_insight?.active_obstacle_impacts ?? [];
              const mitigations =
                res?.raw_insight?.pulse_mitigations_active ?? [];

              return (
                <div key={exchange.id} className="space-y-2.5">
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-[12px] bg-forest px-3.5 py-2 text-[13px] text-sidebar-ink">
                      {exchange.question}
                    </div>
                  </div>

                  {exchange.error && (
                    <div className="flex items-start gap-2 rounded-[10px] border border-alarm/40 bg-alarm-wash p-3 text-[13px] text-alarm-text">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{exchange.error}</span>
                    </div>
                  )}

                  {res && (
                    <div className="space-y-3 rounded-[12px] border border-rule-dark bg-track-dark p-4">
                      {/* Response Badges */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-[11px] font-medium",
                              res.mode === "gemini"
                                ? TELEMETRY_TONE_BADGE.healthy
                                : TELEMETRY_TONE_BADGE.warning,
                            )}
                          >
                            {res.mode === "gemini"
                              ? "OpenRouter LLM"
                              : "Offline fallback"}
                          </span>
                          <span className="rounded-full bg-panel-dark px-2 py-0.5 font-mono text-[11px] text-soft-dark">
                            {res.model}
                          </span>
                        </div>
                        {safetyStatus && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-ok-wash px-2 py-0.5 text-[11px] font-medium text-ok-text">
                            <CheckCircle2 className="h-3 w-3" />
                            {safetyStatus}
                          </span>
                        )}
                      </div>

                      {/* Summary */}
                      <p className="text-[13px] leading-relaxed text-surface">
                        {res.summary}
                      </p>

                      {/* Regime Analysis */}
                      {regimeText && (
                        <div className="rounded-[8px] border border-rule-dark bg-panel-dark p-2.5">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-teal-text">
                            Regime analysis
                          </p>
                          <p className="mt-1 text-[12px] leading-relaxed text-surface">
                            {regimeText}
                          </p>
                        </div>
                      )}

                      {/* Cited Metrics */}
                      {cited.length > 0 && (
                        <div>
                          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-soft-dark">
                            Cited telemetry metrics
                          </p>
                          <div className="grid grid-cols-2 gap-1.5">
                            {cited.map((m, idx) => (
                              <div
                                key={`${m.label}-${idx}`}
                                className="rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 py-1.5"
                              >
                                <p className="truncate text-[11px] text-soft-dark">
                                  {m.label}
                                </p>
                                <p className="text-[13px] font-semibold tabular-nums text-surface">
                                  {m.value}
                                  {m.unit ? ` ${m.unit}` : ""}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Root Causes */}
                      {res.root_causes.length > 0 && (
                        <div>
                          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-soft-dark">
                            Root causes
                          </p>
                          <ul className="space-y-1 text-[12px] text-surface">
                            {res.root_causes.map((cause, i) => (
                              <li key={i} className="flex gap-1.5">
                                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-alarm" />
                                <span>{cause}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Active Obstacle Impacts / Mitigations */}
                      {(obstacleImpacts.length > 0 || mitigations.length > 0) && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {obstacleImpacts.length > 0 && (
                            <div className="rounded-[8px] border border-rule-dark bg-panel-dark p-2.5">
                              <p className="text-[11px] font-semibold text-amber-text">
                                Obstacle impacts
                              </p>
                              <ul className="mt-1 space-y-1 text-[12px] text-soft-dark">
                                {obstacleImpacts.map((imp, i) => (
                                  <li key={i}>• {imp}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {mitigations.length > 0 && (
                            <div className="rounded-[8px] border border-rule-dark bg-panel-dark p-2.5">
                              <p className="text-[11px] font-semibold text-ok-text">
                                Rapid Flow mitigations
                              </p>
                              <ul className="mt-1 space-y-1 text-[12px] text-soft-dark">
                                {mitigations.map((mit, i) => (
                                  <li key={i}>• {mit}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Recommended Operator Actions */}
                      {res.recommended_actions.length > 0 && (
                        <div className="rounded-[8px] border border-pulse/40 bg-pulse-wash/55 p-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-text">
                            Recommended operator actions
                          </p>
                          <ul className="mt-1.5 space-y-1 text-[12px] text-surface">
                            {res.recommended_actions.map((act, i) => (
                              <li key={i} className="flex gap-1.5">
                                <span className="font-semibold text-amber-text">
                                  {i + 1}.
                                </span>
                                <span>{act}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {res.raw_insight?.confidence_note && (
                        <p className="text-[11px] text-soft-dark">
                          {res.raw_insight.confidence_note}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {copilotLoading && (
            <div className="flex items-center gap-2 rounded-[10px] border border-rule-dark bg-track-dark px-3.5 py-2.5 text-[13px] text-soft-dark">
              <span className="h-2 w-2 animate-pulse rounded-full bg-pulse" />
              Analyzing live session telemetry with Operations Copilot...
            </div>
          )}

          {copilotError && !copilotLoading && (
            <div className="rounded-[10px] border border-alarm/30 bg-alarm-wash px-3 py-2 text-[12px] text-alarm-text">
              {copilotError}
            </div>
          )}
        </div>

        {/* Sticky Query Bar */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="border-t border-rule-dark bg-panel-dark p-3.5"
        >
          {copilotMessages.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {SUGGESTED_PROMPTS.slice(0, 2).map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={copilotLoading}
                  onClick={() =>
                    void askCopilot(prompt, includeBaselineComparison)
                  }
                  className="truncate rounded-full border border-rule-dark bg-track-dark px-2.5 py-1 text-[11px] text-soft-dark hover:border-forest hover:text-surface disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about SLA, bottlenecks, riders, or obstacles..."
              aria-label="Ask Operations Copilot"
              className="h-10 min-w-0 flex-1 rounded-[10px] border border-rule-dark bg-track-dark px-3 text-[13px] text-surface placeholder:text-soft-dark focus:border-forest focus:outline-none"
            />
            <button
              type="submit"
              disabled={!question.trim() || copilotLoading}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[10px] bg-pulse px-3.5 text-[13px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0] disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
              Ask
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
