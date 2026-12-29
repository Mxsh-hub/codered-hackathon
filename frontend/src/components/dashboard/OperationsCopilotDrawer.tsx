"use client";

import { useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  Bot,
  Camera,
  CheckCircle2,
  Clock,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { usePulseOps } from "@/stores/PulseOpsContext";
import type {
  CopilotQueryResult,
  DecisionRubricPayload,
  DecisionRubricProbability,
  IncidentEvaluateResult,
} from "@/types";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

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

interface RubricBarEntry {
  label: string;
  prob: number;
}

interface StructuredRubricSignals {
  choiceLabel: string | null;
  choiceBars: RubricBarEntry[];
  playbookLabel: string | null;
  playbookBars: RubricBarEntry[];
  escalationNoul: number | null;
  scoreLabel: string | null;
  scoreRaw: number | null;
  scoreBars: RubricBarEntry[];
  legacyBars: Array<{ group: "choice" | "noul" | "score"; label: string; prob: number }>;
  hasAny: boolean;
}

const SCORE_LEVEL_ORDER = ["low", "moderate", "high", "very high"];

function clampProb(value: number): number {
  const normalized = value > 1 ? value / 100 : value;
  return Math.max(0, Math.min(1, normalized));
}

function mapToSortedBars(
  record: Record<string, number> | undefined,
  mode: "desc" | "score-order",
): RubricBarEntry[] {
  if (!record || typeof record !== "object") return [];
  const entries: RubricBarEntry[] = [];
  for (const [label, raw] of Object.entries(record)) {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      entries.push({ label, prob: clampProb(raw) });
    }
  }
  if (mode === "score-order") {
    return entries.sort((a, b) => {
      const idxA = SCORE_LEVEL_ORDER.indexOf(a.label.trim().toLowerCase());
      const idxB = SCORE_LEVEL_ORDER.indexOf(b.label.trim().toLowerCase());
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return 0;
    });
  }
  return entries.sort((a, b) => b.prob - a.prob);
}

function extractRubricSignals(
  rubric: DecisionRubricPayload | null | undefined,
): StructuredRubricSignals {
  const empty: StructuredRubricSignals = {
    choiceLabel: null,
    choiceBars: [],
    playbookLabel: null,
    playbookBars: [],
    escalationNoul: null,
    scoreLabel: null,
    scoreRaw: null,
    scoreBars: [],
    legacyBars: [],
    hasAny: false,
  };
  if (!rubric || typeof rubric !== "object") return empty;

  const choiceLabel = typeof rubric.choice === "string" ? rubric.choice : null;
  const choiceBars = mapToSortedBars(rubric.choice_probabilities, "desc");
  const playbookLabel =
    typeof rubric.playbook_choice === "string" ? rubric.playbook_choice : null;
  const playbookBars = mapToSortedBars(rubric.playbook_probabilities, "desc");

  const noulCandidate =
    typeof rubric.escalation_noul === "number" &&
    Number.isFinite(rubric.escalation_noul)
      ? rubric.escalation_noul
      : typeof rubric.noul_probability === "number" &&
          Number.isFinite(rubric.noul_probability)
        ? rubric.noul_probability
        : typeof rubric.noul === "number" && Number.isFinite(rubric.noul)
          ? rubric.noul
          : null;
  const escalationNoul = noulCandidate !== null ? clampProb(noulCandidate) : null;

  const scoreLabel =
    typeof rubric.score_label === "string" ? rubric.score_label : null;
  const scoreRaw =
    typeof rubric.score_raw === "number" && Number.isFinite(rubric.score_raw)
      ? rubric.score_raw
      : null;
  const scoreBars = mapToSortedBars(rubric.score_probabilities, "score-order");
  if (
    scoreBars.length === 0 &&
    typeof rubric.score === "number" &&
    Number.isFinite(rubric.score)
  ) {
    const norm = rubric.score > 1 ? Math.min(1, rubric.score / 10) : rubric.score;
    scoreBars.push({
      label: scoreLabel ?? `Confidence (${rubric.score.toFixed(2)})`,
      prob: Math.max(0, Math.min(1, norm)),
    });
  }

  const hasStructured =
    Boolean(choiceLabel) ||
    choiceBars.length > 0 ||
    Boolean(playbookLabel) ||
    playbookBars.length > 0 ||
    escalationNoul !== null ||
    scoreBars.length > 0;

  const legacyBars: Array<{
    group: "choice" | "noul" | "score";
    label: string;
    prob: number;
  }> = [];

  if (
    !hasStructured &&
    Array.isArray(rubric.probabilities) &&
    rubric.probabilities.length > 0
  ) {
    for (const p of rubric.probabilities as DecisionRubricProbability[]) {
      if (typeof p.probability === "number" && Number.isFinite(p.probability)) {
        legacyBars.push({
          group: p.kind ?? "choice",
          label: p.label,
          prob: clampProb(p.probability),
        });
      }
    }
  }

  if (!hasStructured && legacyBars.length === 0) {
    for (const key of ["choice", "noul", "score"] as const) {
      const val = rubric[key];
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>;
        for (const [k, v] of Object.entries(rec)) {
          if (typeof v === "number" && Number.isFinite(v)) {
            legacyBars.push({
              group: key,
              label: k,
              prob: clampProb(v),
            });
          }
        }
      }
    }
  }

  return {
    choiceLabel,
    choiceBars,
    playbookLabel,
    playbookBars,
    escalationNoul,
    scoreLabel,
    scoreRaw,
    scoreBars,
    legacyBars,
    hasAny: hasStructured || legacyBars.length > 0,
  };
}

function getEngineModeLabel(
  engineMode?: string | null,
  legacyMode?: string | null,
): string {
  if (engineMode) return engineMode;
  if (legacyMode === "gemini" || legacyMode === "decision-2") {
    return "gemini-decision-2";
  }
  if (legacyMode === "deep-explain") {
    return "deep-explain";
  }
  return "offline-rubric-fallback";
}

function asBool(val: unknown): boolean | null {
  return typeof val === "boolean" ? val : null;
}

function asFiniteNumber(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function asNonEmptyString(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

type IncidentCardData = Partial<
  Record<keyof IncidentEvaluateResult | "assessment", unknown>
>;

function IncidentAssessmentCard({
  data,
  standalone = false,
}: {
  data: IncidentCardData;
  standalone?: boolean;
}) {
  const engineMode = asNonEmptyString(data.engine_mode);
  const model = asNonEmptyString(data.model);
  const latencyMs = asFiniteNumber(data.latency_ms);
  const usageOutputTokens = asFiniteNumber(data.usage_output_tokens);
  const fallbackReason = asNonEmptyString(data.fallback_reason);
  const incidentCategory = asNonEmptyString(data.incident_category);
  const waterloggingVerified = asBool(data.waterlogging_verified);
  const waterloggingProb = asFiniteNumber(data.waterlogging_probability);
  const damageSeverityLabel = asNonEmptyString(data.damage_severity_label);
  const damageSeverity = asFiniteNumber(data.damage_severity);
  const autoApproveRefund = asBool(data.auto_approve_refund);
  const autoApproveProb = asFiniteNumber(data.auto_approve_refund_probability);
  const triggerRescueDispatch = asBool(data.trigger_rescue_dispatch);
  const triggerRescueProb = asFiniteNumber(
    data.trigger_rescue_dispatch_probability,
  );
  const advisoryOnly = data.advisory_only !== false;
  const summaryText =
    asNonEmptyString(data.summary) ??
    asNonEmptyString(data.assessment) ??
    null;

  const hasStructuredFields =
    incidentCategory !== null ||
    waterloggingVerified !== null ||
    damageSeverityLabel !== null ||
    autoApproveRefund !== null ||
    triggerRescueDispatch !== null;

  const isSevereDamage =
    damageSeverityLabel?.toLowerCase() === "severe" ||
    damageSeverityLabel?.toLowerCase() === "moderate";

  return (
    <div
      className={cn(
        "space-y-2.5 rounded-[10px] border p-3 text-[12px]",
        standalone
          ? "border-rule-dark bg-track-dark"
          : "border-rain/35 bg-rain-wash/60",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-teal-text">
          {standalone
            ? "Incident photo inspection"
            : "Multimodal incident photo assessment"}
        </p>
        {advisoryOnly && (
          <span className="inline-flex items-center gap-1 rounded-full bg-panel-dark px-2 py-0.5 text-[10px] font-medium text-teal-text">
            <ShieldCheck className="h-3 w-3" />
            Advisory only
          </span>
        )}
      </div>

      {(engineMode || latencyMs !== null || model) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {engineMode && (
            <span
              className={cn(
                "rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold",
                engineMode === "gemini-decision-2"
                  ? TELEMETRY_TONE_BADGE.healthy
                  : TELEMETRY_TONE_BADGE.warning,
              )}
            >
              {engineMode}
            </span>
          )}
          {usageOutputTokens === 0 && engineMode === "gemini-decision-2" && (
            <span className="rounded-full bg-ok-wash px-2 py-0.5 font-mono text-[10px] font-semibold text-ok-text">
              0 output tokens
            </span>
          )}
          {latencyMs !== null && (
            <span className="inline-flex items-center gap-1 rounded-full bg-panel-dark px-2 py-0.5 font-mono text-[10px] tabular-nums text-soft-dark">
              <Clock className="h-2.5 w-2.5" />
              {latencyMs.toFixed(0)}ms
            </span>
          )}
          {model && (
            <span className="rounded-full bg-panel-dark px-2 py-0.5 font-mono text-[10px] text-soft-dark">
              {model}
            </span>
          )}
        </div>
      )}

      {engineMode === "offline-rubric-fallback" && fallbackReason && (
        <p className="rounded-[7px] border border-pulse/30 bg-pulse-wash/55 px-2.5 py-1.5 text-[11px] text-amber-text">
          Offline rubric fallback: {fallbackReason}
        </p>
      )}

      {hasStructuredFields && (
        <div className="flex flex-wrap gap-1.5">
          {incidentCategory && (
            <span className="inline-flex items-center gap-1 rounded-full border border-rule-dark bg-panel-dark px-2 py-0.5 font-mono text-[10px] font-semibold text-surface">
              Category: {incidentCategory.replaceAll("_", " ")}
            </span>
          )}
          {waterloggingVerified !== null && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                waterloggingVerified
                  ? TELEMETRY_TONE_BADGE.warning
                  : TELEMETRY_TONE_BADGE.healthy,
              )}
            >
              Waterlogging: {waterloggingVerified ? "Verified" : "Not detected"}
              {waterloggingProb !== null
                ? ` (${(clampProb(waterloggingProb) * 100).toFixed(0)}%)`
                : ""}
            </span>
          )}
          {damageSeverityLabel && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                isSevereDamage
                  ? TELEMETRY_TONE_BADGE.critical
                  : damageSeverityLabel.toLowerCase() === "minor"
                    ? TELEMETRY_TONE_BADGE.warning
                    : TELEMETRY_TONE_BADGE.healthy,
              )}
            >
              Damage: {damageSeverityLabel}
              {damageSeverity !== null ? ` (${damageSeverity.toFixed(1)}/3)` : ""}
            </span>
          )}
          {autoApproveRefund !== null && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                autoApproveRefund
                  ? TELEMETRY_TONE_BADGE.warning
                  : "bg-panel-dark text-soft-dark",
              )}
            >
              Auto-approve refund: {autoApproveRefund ? "Yes" : "No"}
              {autoApproveProb !== null
                ? ` (${(clampProb(autoApproveProb) * 100).toFixed(0)}%)`
                : ""}
            </span>
          )}
          {triggerRescueDispatch !== null && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                triggerRescueDispatch
                  ? TELEMETRY_TONE_BADGE.critical
                  : TELEMETRY_TONE_BADGE.healthy,
              )}
            >
              Rescue dispatch: {triggerRescueDispatch ? "Triggered" : "No"}
              {triggerRescueProb !== null
                ? ` (${(clampProb(triggerRescueProb) * 100).toFixed(0)}%)`
                : ""}
            </span>
          )}
        </div>
      )}

      <p className="text-[12px] leading-relaxed text-surface">
        {summaryText ?? JSON.stringify(data)}
      </p>
    </div>
  );
}

const RUBRIC_BAR_COLOR: Record<"choice" | "noul" | "score", string> = {
  choice: "bg-pulse",
  noul: "bg-alarm",
  score: "bg-rain",
};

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
    evaluateIncidentPhoto,
    clearCopilotHistory,
  } = usePulseOps();

  const [question, setQuestion] = useState("");
  const [includeBaselineComparison, setIncludeBaselineComparison] =
    useState(true);
  const [deepExplain, setDeepExplain] = useState(true);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [photoBase64, setPhotoBase64] = useState<string | null>(null);
  const [photoMimeType, setPhotoMimeType] = useState<string>("image/jpeg");
  const [photoName, setPhotoName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const latestExchange =
    [...copilotMessages]
      .reverse()
      .find((m) => m.result !== null || m.incidentResult != null) ?? null;

  const latestEngineMode = latestExchange?.result
    ? getEngineModeLabel(
        latestExchange.result.engine_mode,
        latestExchange.result.mode,
      )
    : latestExchange?.incidentResult
      ? getEngineModeLabel(latestExchange.incidentResult.engine_mode, null)
      : null;

  const latestLatencyMs =
    typeof latestExchange?.result?.latency_ms === "number"
      ? latestExchange.result.latency_ms
      : typeof latestExchange?.incidentResult?.latency_ms === "number"
        ? latestExchange.incidentResult.latency_ms
        : null;

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) return;
    setPhotoName(file.name);
    setPhotoMimeType(file.type || "image/jpeg");

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      setPhotoPreviewUrl(result);
      const commaIdx = result.indexOf(",");
      setPhotoBase64(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  };

  const clearPhoto = () => {
    setPhotoPreviewUrl(null);
    setPhotoBase64(null);
    setPhotoName(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const inspectAttachedPhoto = async () => {
    if (!photoBase64 || copilotLoading) return;
    await evaluateIncidentPhoto({
      incident_photo_base64: photoBase64,
      incident_photo_mime_type: photoMimeType,
      note: question.trim() || undefined,
    });
  };

  const sendQuery = async (promptText: string) => {
    const q = promptText.trim();
    if (!q || copilotLoading) return;
    await askCopilot(q, includeBaselineComparison, {
      deepExplain,
      incidentPhotoBase64: photoBase64,
      incidentPhotoMimeType: photoMimeType,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || copilotLoading) return;
    setQuestion("");
    await sendQuery(q);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="copilot-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: RF_EASE }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex justify-end bg-[#192C26]/42 backdrop-blur-[3px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ops-copilot-title"
        >
          <motion.div
            key="copilot-panel"
            initial={{ x: "100%", opacity: 0.92 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "100%", opacity: 0.9 }}
            transition={{ type: "spring", stiffness: 360, damping: 35, mass: 0.9 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-lg flex-col border-l border-rule-dark bg-panel-dark shadow-[-14px_0_40px_rgba(25,44,38,0.2)]"
          >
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

        {/* Status, Engine Mode & Deep AI Narrative Toggle Ribbon */}
        <div className="space-y-2 border-b border-rule-dark bg-mint/55 px-4 py-2.5 text-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold",
                  latestEngineMode === "gemini-decision-2"
                    ? TELEMETRY_TONE_BADGE.healthy
                    : latestEngineMode === "offline-rubric-fallback"
                      ? TELEMETRY_TONE_BADGE.warning
                      : latestEngineMode === "deep-explain"
                        ? "bg-forest text-sidebar-ink"
                        : "bg-panel-dark text-surface",
                )}
              >
                <Bot className="h-3 w-3" />
                {latestEngineMode ?? "gemini-decision-2"}
              </span>
              {latestLatencyMs !== null && (
                <span className="inline-flex items-center gap-1 rounded-full border border-rule-dark bg-panel-dark px-2 py-0.5 font-mono text-[11px] tabular-nums text-surface">
                  <Clock className="h-3 w-3 text-teal-text" />
                  {latestLatencyMs.toFixed(0)} ms
                </span>
              )}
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

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={deepExplain}
              onClick={() => setDeepExplain((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                deepExplain
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-panel-dark text-surface hover:border-forest",
              )}
            >
              <Zap
                className={cn(
                  "h-3 w-3",
                  deepExplain ? "text-pulse" : "text-soft-dark",
                )}
              />
              Deep AI Narrative {deepExplain ? "ON" : "OFF"}
            </button>
            <span className="text-[11px] text-soft-dark">
              {deepExplain
                ? "Live AI narrative (Gemini 3.5 Flash-Lite → OpenRouter :free)"
                : "Fast Decision 2 rubric + question-aware playbook"}
            </span>
          </div>
        </div>

        {/* Conversation Feed */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {copilotMessages.length === 0 ? (
            <div className="space-y-4 rounded-[12px] border border-rule-dark bg-track-dark p-4">
              <div>
                <p className="font-display text-[15px] font-semibold text-surface">
                  Calibrated Decision 2 ops triage
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-soft-dark">
                  Evaluates live session telemetry with calibrated{" "}
                  <code className="text-surface">choice</code>,{" "}
                  <code className="text-surface">noul</code>, and{" "}
                  <code className="text-surface">score</code> probabilities,
                  instant deterministic playbook chips, and optional incident
                  photo inspection.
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
                      onClick={() => void sendQuery(prompt)}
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
              const incidentRes = exchange.incidentResult ?? null;
              const cited = res ? formatCitedMetricEntries(res) : [];
              const rubricSignals = extractRubricSignals(res?.decision_rubric);
              const engineBadge = getEngineModeLabel(
                res?.engine_mode,
                res?.mode,
              );
              const fallbackReason = asNonEmptyString(
                res?.decision_rubric?.fallback_reason,
              );
              const regimeText = res?.raw_insight?.regime_analysis;
              const safetyStatus = res?.raw_insight?.safety_status;
              const obstacleImpacts =
                res?.raw_insight?.active_obstacle_impacts ?? [];
              const mitigations =
                res?.raw_insight?.pulse_mitigations_active ?? [];

              return (
                <motion.div
                  key={exchange.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, ease: RF_EASE }}
                  className="space-y-2.5"
                >
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-[14px] rounded-tr-[4px] bg-forest px-3.5 py-2.5 text-[13px] text-sidebar-ink shadow-[0_2px_8px_rgba(25,44,38,0.14)]">
                      <p>{exchange.question}</p>
                      {(exchange.hasPhoto || exchange.deepExplain) && (
                        <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-sidebar-ink/75">
                          {exchange.hasPhoto && (
                            <span className="rounded bg-white/15 px-1.5 py-0.5">
                              + incident photo
                            </span>
                          )}
                          {exchange.deepExplain && (
                            <span className="rounded bg-white/15 px-1.5 py-0.5">
                              deep_explain
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {exchange.error && (
                    <div className="flex items-start gap-2 rounded-[10px] border border-alarm/40 bg-alarm-wash p-3 text-[13px] text-alarm-text">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{exchange.error}</span>
                    </div>
                  )}

                  {incidentRes && (
                    <IncidentAssessmentCard data={incidentRes} standalone />
                  )}

                  {res && (
                    <div className="space-y-3 rounded-[12px] border border-rule-dark bg-track-dark p-4">
                      {/* Engine Mode & Latency Badges */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold",
                              engineBadge === "gemini-decision-2"
                                ? TELEMETRY_TONE_BADGE.healthy
                                : engineBadge === "deep-explain"
                                  ? "bg-forest text-sidebar-ink"
                                  : TELEMETRY_TONE_BADGE.warning,
                            )}
                          >
                            {engineBadge}
                          </span>
                          {res.decision_rubric?.usage_output_tokens === 0 &&
                            engineBadge === "gemini-decision-2" && (
                              <span className="rounded-full bg-ok-wash px-2 py-0.5 font-mono text-[10px] font-semibold text-ok-text">
                                0 output tokens
                              </span>
                            )}
                          {typeof res.latency_ms === "number" && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-panel-dark px-2 py-0.5 font-mono text-[11px] tabular-nums text-soft-dark">
                              <Clock className="h-3 w-3" />
                              {res.latency_ms.toFixed(0)}ms
                            </span>
                          )}
                          <span className="rounded-full bg-panel-dark px-2 py-0.5 font-mono text-[10px] text-soft-dark">
                            {res.model}
                          </span>
                        </div>
                        {safetyStatus && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-ok-wash px-2 py-0.5 text-[11px] font-medium text-ok-text">
                            <CheckCircle2 className="h-3 w-3" />
                            Safety checked
                          </span>
                        )}
                      </div>

                      {engineBadge === "offline-rubric-fallback" &&
                        fallbackReason && (
                          <p className="rounded-[7px] border border-pulse/30 bg-pulse-wash/55 px-2.5 py-1.5 text-[11px] text-amber-text">
                            Offline rubric fallback: {fallbackReason}
                          </p>
                        )}

                      {/* Instant Deterministic Playbook Chip */}
                      {res.playbook_summary && (
                        <div className="rounded-[9px] border border-forest/20 bg-mint/70 p-2.5">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-surface">
                            <span className="inline-flex items-center gap-1 rounded-full bg-forest px-2 py-0.5 text-[10px] text-sidebar-ink">
                              <Zap className="h-2.5 w-2.5 text-pulse" />
                              Instant Playbook
                            </span>
                            {typeof res.decision_rubric?.choice === "string" && (
                              <span className="font-mono text-teal-text">
                                {res.decision_rubric.choice}
                              </span>
                            )}
                          </div>
                          <p className="mt-1.5 text-[12px] leading-relaxed text-surface">
                            {res.playbook_summary}
                          </p>
                        </div>
                      )}

                      {/* Decision 2 Canonical Rubric Signals */}
                      {rubricSignals.hasAny && (
                        <div className="space-y-3 rounded-[9px] border border-rule-dark bg-panel-dark p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold uppercase tracking-wide text-soft-dark">
                              Decision 2 rubric probabilities
                            </span>
                            <span className="flex flex-wrap items-center gap-2 text-[10px] text-soft-dark">
                              <span className="inline-flex items-center gap-1">
                                <span className="h-2 w-2 rounded-full bg-pulse" />
                                choice
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="h-2 w-2 rounded-full bg-forest" />
                                playbook
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="h-2 w-2 rounded-full bg-alarm" />
                                noul
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="h-2 w-2 rounded-full bg-rain" />
                                score
                              </span>
                            </span>
                          </div>

                          {/* 1. Primary Bottleneck (choice) */}
                          {(rubricSignals.choiceLabel ||
                            rubricSignals.choiceBars.length > 0) && (
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                                <span className="font-semibold uppercase tracking-wide text-soft-dark">
                                  Primary bottleneck
                                </span>
                                {rubricSignals.choiceLabel && (
                                  <span className="rounded bg-pulse-wash px-1.5 py-0.5 font-mono font-semibold text-amber-text">
                                    {rubricSignals.choiceLabel}
                                  </span>
                                )}
                              </div>
                              {rubricSignals.choiceBars.map((bar, barIdx) => (
                                <div key={`choice-${bar.label}`}>
                                  <div className="mb-0.5 flex items-center justify-between text-[11px]">
                                    <span className="truncate font-medium text-surface">
                                      <span className="mr-1.5 rounded bg-track-dark px-1 py-0.5 font-mono text-[9px] uppercase text-soft-dark">
                                        choice
                                      </span>
                                      {bar.label.replaceAll("_", " ")}
                                    </span>
                                    <span className="ml-2 shrink-0 font-mono font-semibold tabular-nums text-surface">
                                      {(bar.prob * 100).toFixed(1)}%
                                    </span>
                                  </div>
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                                    <motion.div
                                      initial={{ scaleX: 0 }}
                                      animate={{ scaleX: 1 }}
                                      transition={{
                                        duration: 0.42,
                                        delay: barIdx * 0.05,
                                        ease: RF_EASE,
                                      }}
                                      style={{
                                        width: `${Math.max(2, Math.round(bar.prob * 100))}%`,
                                        transformOrigin: "left",
                                      }}
                                      className="h-full rounded-full bg-pulse"
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* 2. Recommended Playbook */}
                          {(rubricSignals.playbookLabel ||
                            rubricSignals.playbookBars.length > 0) && (
                            <div className="space-y-1.5 border-t border-rule-dark/60 pt-2">
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                                <span className="font-semibold uppercase tracking-wide text-soft-dark">
                                  Recommended playbook
                                </span>
                                {rubricSignals.playbookLabel && (
                                  <span className="rounded bg-forest px-1.5 py-0.5 font-mono font-semibold text-sidebar-ink">
                                    {rubricSignals.playbookLabel}
                                  </span>
                                )}
                              </div>
                              {rubricSignals.playbookBars.map((bar, barIdx) => (
                                <div key={`playbook-${bar.label}`}>
                                  <div className="mb-0.5 flex items-center justify-between text-[11px]">
                                    <span className="truncate font-medium text-surface">
                                      <span className="mr-1.5 rounded bg-track-dark px-1 py-0.5 font-mono text-[9px] uppercase text-soft-dark">
                                        playbook
                                      </span>
                                      {bar.label.replaceAll("_", " ")}
                                    </span>
                                    <span className="ml-2 shrink-0 font-mono font-semibold tabular-nums text-surface">
                                      {(bar.prob * 100).toFixed(1)}%
                                    </span>
                                  </div>
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                                    <motion.div
                                      initial={{ scaleX: 0 }}
                                      animate={{ scaleX: 1 }}
                                      transition={{
                                        duration: 0.42,
                                        delay: 0.08 + barIdx * 0.05,
                                        ease: RF_EASE,
                                      }}
                                      style={{
                                        width: `${Math.max(2, Math.round(bar.prob * 100))}%`,
                                        transformOrigin: "left",
                                      }}
                                      className="h-full rounded-full bg-forest"
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* 3. Escalate to crisis overload (noul) */}
                          {rubricSignals.escalationNoul !== null && (
                            <div className="space-y-1 border-t border-rule-dark/60 pt-2">
                              <div className="mb-0.5 flex items-center justify-between text-[11px]">
                                <span className="truncate font-medium text-surface">
                                  <span className="mr-1.5 rounded bg-track-dark px-1 py-0.5 font-mono text-[9px] uppercase text-soft-dark">
                                    noul
                                  </span>
                                  Escalate to crisis overload (noul)
                                </span>
                                <span
                                  className={cn(
                                    "ml-2 shrink-0 font-mono font-semibold tabular-nums",
                                    rubricSignals.escalationNoul >= 0.5
                                      ? "text-alarm-text"
                                      : "text-ok-text",
                                  )}
                                >
                                  {(rubricSignals.escalationNoul * 100).toFixed(1)}%
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                                <motion.div
                                  initial={{ scaleX: 0 }}
                                  animate={{ scaleX: 1 }}
                                  transition={{ duration: 0.45, delay: 0.14, ease: RF_EASE }}
                                  style={{
                                    width: `${Math.max(2, Math.round(rubricSignals.escalationNoul * 100))}%`,
                                    transformOrigin: "left",
                                  }}
                                  className={cn(
                                    "h-full rounded-full",
                                    rubricSignals.escalationNoul >= 0.5
                                      ? "bg-alarm"
                                      : "bg-ok",
                                  )}
                                />
                              </div>
                            </div>
                          )}

                          {/* 4. SLA recovery confidence (score) */}
                          {rubricSignals.scoreBars.length > 0 && (
                            <div className="space-y-1.5 border-t border-rule-dark/60 pt-2">
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                                <span className="font-semibold uppercase tracking-wide text-soft-dark">
                                  SLA recovery confidence
                                </span>
                                {(rubricSignals.scoreLabel ||
                                  rubricSignals.scoreRaw !== null) && (
                                  <span className="rounded bg-rain-wash px-1.5 py-0.5 font-mono font-semibold text-teal-text">
                                    {rubricSignals.scoreLabel ?? "Score"}
                                    {rubricSignals.scoreRaw !== null
                                      ? ` (${rubricSignals.scoreRaw.toFixed(2)}/3)`
                                      : ""}
                                  </span>
                                )}
                              </div>
                              {rubricSignals.scoreBars.map((bar, barIdx) => (
                                <div key={`score-${bar.label}`}>
                                  <div className="mb-0.5 flex items-center justify-between text-[11px]">
                                    <span className="truncate font-medium text-surface">
                                      <span className="mr-1.5 rounded bg-track-dark px-1 py-0.5 font-mono text-[9px] uppercase text-soft-dark">
                                        score
                                      </span>
                                      {bar.label.replaceAll("_", " ")}
                                    </span>
                                    <span className="ml-2 shrink-0 font-mono font-semibold tabular-nums text-surface">
                                      {(bar.prob * 100).toFixed(1)}%
                                    </span>
                                  </div>
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                                    <motion.div
                                      initial={{ scaleX: 0 }}
                                      animate={{ scaleX: 1 }}
                                      transition={{
                                        duration: 0.42,
                                        delay: 0.18 + barIdx * 0.04,
                                        ease: RF_EASE,
                                      }}
                                      style={{
                                        width: `${Math.max(2, Math.round(bar.prob * 100))}%`,
                                        transformOrigin: "left",
                                      }}
                                      className="h-full rounded-full bg-rain"
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Legacy flat probability fallback */}
                          {rubricSignals.legacyBars.length > 0 && (
                            <div className="space-y-1.5">
                              {rubricSignals.legacyBars.map((bar, idx) => (
                                <div key={`${bar.group}-${bar.label}-${idx}`}>
                                  <div className="mb-0.5 flex items-center justify-between text-[11px]">
                                    <span className="truncate font-medium text-surface">
                                      <span className="mr-1.5 rounded bg-track-dark px-1 py-0.5 font-mono text-[9px] uppercase text-soft-dark">
                                        {bar.group}
                                      </span>
                                      {bar.label.replaceAll("_", " ")}
                                    </span>
                                    <span className="ml-2 shrink-0 font-mono font-semibold tabular-nums text-surface">
                                      {(bar.prob * 100).toFixed(1)}%
                                    </span>
                                  </div>
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                                    <div
                                      style={{
                                        width: `${Math.max(2, Math.round(bar.prob * 100))}%`,
                                      }}
                                      className={cn(
                                        "h-full rounded-full transition-[width] duration-300",
                                        bar.group === "noul"
                                          ? bar.prob >= 0.5
                                            ? "bg-alarm"
                                            : "bg-ok"
                                          : RUBRIC_BAR_COLOR[bar.group],
                                      )}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Multimodal Incident Photo Evaluation */}
                      {res.multimodal_incident && (
                        <IncidentAssessmentCard data={res.multimodal_incident} />
                      )}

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
                </motion.div>
              );
            })
          )}

          {copilotLoading && (
            <div className="flex items-center gap-2 rounded-[10px] border border-rule-dark bg-track-dark px-3.5 py-2.5 text-[13px] text-soft-dark">
              <span className="h-2 w-2 animate-pulse rounded-full bg-pulse" />
              {deepExplain
                ? "Running Deep AI Narrative (OpenRouter Nemotron)..."
                : "Evaluating telemetry with Gemini Decision 2 rubric..."}
            </div>
          )}

          {copilotError && !copilotLoading && (
            <div className="rounded-[10px] border border-alarm/30 bg-alarm-wash px-3 py-2 text-[12px] text-alarm-text">
              {copilotError}
            </div>
          )}
        </div>

        {/* Sticky Query Bar with Multimodal Photo Upload */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-2 border-t border-rule-dark bg-panel-dark p-3.5"
        >
          {photoPreviewUrl && (
            <div className="flex items-center gap-2.5 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 py-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photoPreviewUrl}
                alt="Attached incident photo preview"
                className="h-9 w-9 rounded-[6px] object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] font-medium text-surface">
                  {photoName ?? "Incident photo"}
                </p>
                <p className="text-[10px] text-soft-dark">
                  Attached for multimodal Decision 2 evaluation
                </p>
              </div>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => void inspectAttachedPhoto()}
                disabled={!photoBase64 || copilotLoading}
                className="shrink-0 rounded-[7px] bg-forest px-2.5 py-1 text-[11px] font-semibold text-sidebar-ink transition-colors hover:bg-forest/90 disabled:opacity-45"
              >
                Inspect Photo
              </motion.button>
              <button
                type="button"
                onClick={clearPhoto}
                aria-label="Remove incident photo"
                className="rounded p-1 text-soft-dark hover:bg-panel-dark hover:text-surface"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {copilotMessages.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTED_PROMPTS.slice(0, 2).map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={copilotLoading}
                  onClick={() => void sendQuery(prompt)}
                  className="truncate rounded-full border border-rule-dark bg-track-dark px-2.5 py-1 text-[11px] text-soft-dark hover:border-forest hover:text-surface disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoChange}
              className="hidden"
              aria-label="Upload incident photo"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Attach incident photo for multimodal evaluation"
              aria-label="Attach incident photo"
              className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border transition-colors",
                photoBase64
                  ? "border-rain bg-rain-wash text-teal-text"
                  : "border-rule-dark bg-track-dark text-soft-dark hover:border-forest hover:text-surface",
              )}
            >
              <Camera className="h-4 w-4" />
            </button>
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about SLA, bottlenecks, riders, or upload photo..."
              aria-label="Ask Operations Copilot"
              className="h-10 min-w-0 flex-1 rounded-[10px] border border-rule-dark bg-track-dark px-3 text-[13px] text-surface placeholder:text-soft-dark focus:border-forest focus:outline-none"
            />
            <motion.button
              type="submit"
              whileTap={{ scale: 0.96 }}
              disabled={!question.trim() || copilotLoading}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[10px] bg-pulse px-3.5 text-[13px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0] disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
              Ask
            </motion.button>
          </div>
        </form>
      </motion.div>
    </motion.div>
      )}
    </AnimatePresence>
  );
}
