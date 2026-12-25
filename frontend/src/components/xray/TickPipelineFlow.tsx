"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Camera,
  CheckCircle2,
  CloudRain,
  Cpu,
  GitBranch,
  LifeBuoy,
  Send,
  ShieldCheck,
  Timer,
  X,
} from "lucide-react";
import { cn } from "@/lib";
import { RF_EASE, RF_SPRING_SNAPPY } from "@/components/ui/motion-primitives";
import type { EngineTraceStage, EngineTraceStageStatus } from "@/types";

export interface TickPipelineFlowProps {
  stages: EngineTraceStage[];
  isRaining: boolean;
  solverBackend: string;
  solverLatencyMs: number;
  clock: string;
  regime: string;
}

function getStageIcon(id: string, index: number, isRaining: boolean) {
  const key = id.toLowerCase();
  if (key.includes("snap") || index === 0) return Camera;
  if (key.includes("regime") || key.includes("safety") || key.includes("clamp") || index === 1) {
    return isRaining ? CloudRain : ShieldCheck;
  }
  if (key.includes("store") || key.includes("rout") || index === 2) return GitBranch;
  if (key.includes("pick") || key.includes("fefo") || key.includes("jit") || index === 3) return Timer;
  if (key.includes("milp") || key.includes("batch") || key.includes("solv") || index === 4) return Cpu;
  if (key.includes("rescue") || key.includes("reposition") || key.includes("h3") || index === 5) return LifeBuoy;
  return Send;
}

const STATUS_META: Record<
  EngineTraceStageStatus,
  {
    label: string;
    cardClass: string;
    activeRingClass: string;
    badgeClass: string;
    dotColor: string;
    barColor: string;
    Icon: typeof CheckCircle2;
  }
> = {
  ok: {
    label: "Nominal",
    cardClass: "border-rule-dark bg-[#faf9f4] hover:border-ok/60",
    activeRingClass: "border-ok ring-2 ring-ok/25 bg-[#faf9f4]",
    badgeClass: "bg-ok-wash text-ok-text border-ok/35",
    dotColor: "#718f70",
    barColor: "#718f70",
    Icon: CheckCircle2,
  },
  clamped: {
    label: "Clamped",
    cardClass: "border-rain/45 bg-rain-wash/35 hover:border-rain",
    activeRingClass: "border-rain ring-2 ring-rain/30 bg-rain-wash/45",
    badgeClass: "bg-rain-wash text-teal-text border-rain/40",
    dotColor: "#477d85",
    barColor: "#477d85",
    Icon: CloudRain,
  },
  alert: {
    label: "Alert",
    cardClass: "border-alarm/50 bg-alarm-wash/35 hover:border-alarm",
    activeRingClass: "border-alarm ring-2 ring-alarm/30 bg-alarm-wash/45",
    badgeClass: "bg-alarm-wash text-alarm-text border-alarm/40",
    dotColor: "#bf6852",
    barColor: "#bf6852",
    Icon: AlertTriangle,
  },
};

function safeNum(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

export function TickPipelineFlow({
  stages,
  isRaining,
  solverBackend,
  solverLatencyMs,
  clock,
  regime,
}: TickPipelineFlowProps) {
  const reduced = Boolean(useReducedMotion());
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [userDismissed, setUserDismissed] = React.useState(false);

  const effectiveSelectedId = React.useMemo(() => {
    if (selectedId && stages.some((s) => s.id === selectedId)) return selectedId;
    if (userDismissed) return null;
    const priority = stages.find((s) => s.status === "alert") ?? stages.find((s) => s.status === "clamped");
    return priority?.id ?? stages[4]?.id ?? stages[0]?.id ?? null;
  }, [selectedId, stages, userDismissed]);

  const activeStageIndex = stages.findIndex((s) => s.id === effectiveSelectedId);
  const activeStage = activeStageIndex >= 0 ? stages[activeStageIndex] : null;

  const totalLatencyMs = React.useMemo(() => {
    const sum = stages.reduce((acc, s) => acc + Math.max(0, safeNum(s.latency_ms)), 0);
    return sum > 0 ? sum : Math.max(0.1, safeNum(solverLatencyMs, 0.1));
  }, [stages, solverLatencyMs]);

  const clampedCount = stages.filter((s) => s.status === "clamped").length;
  const alertCount = stages.filter((s) => s.status === "alert").length;

  const handleSelectStage = (id: string) => {
    if (effectiveSelectedId === id) {
      setSelectedId(null);
      setUserDismissed(true);
    } else {
      setSelectedId(id);
      setUserDismissed(false);
    }
  };

  return (
    <section
      aria-label="7-stage engine execution pipeline"
      className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_22px_-16px_rgba(25,44,38,0.2)] sm:p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="h-4 w-4 text-forest" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold tracking-tight text-surface">
              Tick Execution Pipeline
            </h2>
            <span className="inline-flex items-center rounded-full border border-rule-dark bg-[#faf9f4] px-2 py-0.5 text-[11px] font-medium text-soft-dark tabular-nums">
              {stages.length} stages · {totalLatencyMs.toFixed(1)} ms
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-soft-dark">
            Click any stage to inspect transformation counts, latency share, and live guard notes at{" "}
            <span className="font-medium text-surface tabular-nums">{clock}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-rule-dark bg-[#faf9f4] px-2.5 py-1 text-surface">
            <span className="h-1.5 w-1.5 rounded-full bg-pulse" aria-hidden="true" />
            <span className="uppercase tracking-[0.04em]">{solverBackend}</span>
          </span>
          {clampedCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-rain/40 bg-rain-wash px-2.5 py-1 text-teal-text tabular-nums">
              <CloudRain className="h-3 w-3" aria-hidden="true" />
              {clampedCount} clamped
            </span>
          )}
          {alertCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-alarm/40 bg-alarm-wash px-2.5 py-1 text-alarm-text tabular-nums">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {alertCount} alert
            </span>
          )}
          <span className="inline-flex items-center rounded-full border border-rule-dark bg-track-dark px-2.5 py-1 text-soft-dark">
            {regime.replace(/_/g, " ")}
          </span>
        </div>
      </div>

      {/* Horizontal pipeline track with animated traveling marigold beam */}
      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[50%] right-6 left-6 hidden h-[3px] -translate-y-1/2 overflow-hidden rounded-full bg-rule-dark/55 xl:block"
        >
          <motion.div
            className="absolute top-0 h-full w-32 rounded-full"
            style={{
              background: isRaining
                ? "linear-gradient(90deg, transparent 0%, #477d85 35%, #e5ad48 75%, transparent 100%)"
                : "linear-gradient(90deg, transparent 0%, #e5ad48 50%, #cc9430 80%, transparent 100%)",
            }}
            initial={false}
            animate={reduced ? { left: "42%" } : { left: ["-16%", "104%"] }}
            transition={
              reduced
                ? { duration: 0 }
                : { duration: 3.1, repeat: Infinity, ease: "linear" }
            }
          />
        </div>

        <ol className="relative z-10 grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-4 xl:grid-cols-7">
          {stages.map((stage, idx) => {
            const meta = STATUS_META[stage.status] ?? STATUS_META.ok;
            const StageIcon = getStageIcon(stage.id, idx, isRaining);
            const StatusIcon = meta.Icon;
            const isActive = effectiveSelectedId === stage.id;
            const latency = safeNum(stage.latency_ms);
            const sharePct = Math.min(100, Math.max(4, (latency / totalLatencyMs) * 100));

            return (
              <li key={stage.id} className="relative flex min-w-0">
                <button
                  type="button"
                  onClick={() => handleSelectStage(stage.id)}
                  aria-expanded={isActive}
                  className={cn(
                    "group relative flex w-full min-w-0 flex-col justify-between rounded-[12px] border p-3 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest",
                    isActive ? meta.activeRingClass : meta.cardClass,
                    "shadow-[0_2px_10px_-6px_rgba(25,44,38,0.16)]",
                  )}
                >
                  {isActive && (
                    <motion.span
                      layoutId="xray-pipeline-active-indicator"
                      aria-hidden="true"
                      transition={reduced ? { duration: 0 } : RF_SPRING_SNAPPY}
                      className="pointer-events-none absolute inset-x-3 -top-[1px] h-[2.5px] rounded-b-full"
                      style={{ backgroundColor: meta.dotColor }}
                    />
                  )}

                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-forest/8 text-forest">
                        <StageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="font-display text-[11px] font-semibold tracking-[0.04em] text-muted-dark tabular-nums">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.03em]",
                        meta.badgeClass,
                      )}
                    >
                      <StatusIcon className="h-2.5 w-2.5" aria-hidden="true" />
                      {meta.label}
                    </span>
                  </div>

                  <p className="mt-2.5 line-clamp-2 min-h-[2.25rem] font-display text-[12.5px] leading-snug font-semibold text-surface">
                    {stage.label}
                  </p>

                  <div className="mt-2.5 flex items-center justify-between gap-1.5 text-[11px] tabular-nums">
                    <span className="inline-flex items-center gap-1 rounded-[6px] border border-rule-dark/70 bg-panel-dark px-1.5 py-0.5 font-medium text-surface">
                      <span>{safeNum(stage.items_in)}</span>
                      <ArrowRight className="h-2.5 w-2.5 text-muted-dark" aria-hidden="true" />
                      <span>{safeNum(stage.items_out)}</span>
                    </span>
                    <span className="font-semibold text-soft-dark">
                      {latency.toFixed(latency >= 10 ? 0 : 1)} ms
                    </span>
                  </div>

                  <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-rule-dark/40">
                    <motion.div
                      className="h-full origin-left rounded-full"
                      style={{ backgroundColor: meta.barColor }}
                      initial={false}
                      animate={{ scaleX: sharePct / 100 }}
                      transition={reduced ? { duration: 0 } : { duration: 0.45, ease: RF_EASE }}
                    />
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {/* Expandable selected-stage detail banner */}
      <AnimatePresence mode="wait" initial={false}>
        {activeStage && (
          <motion.div
            key={activeStage.id}
            initial={reduced ? { opacity: 1 } : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{ duration: reduced ? 0 : 0.2, ease: RF_EASE }}
            className="mt-3.5 overflow-hidden rounded-[12px] border border-forest/20 bg-forest px-4 py-3 text-sidebar-ink"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-[11px] font-semibold uppercase tracking-[0.08em] text-pulse tabular-nums">
                    Stage {String(activeStageIndex + 1).padStart(2, "0")} / {String(stages.length).padStart(2, "0")}
                  </span>
                  <span className="text-sidebar-ink/35">·</span>
                  <h3 className="font-display text-[14.5px] font-semibold text-sidebar-ink">
                    {activeStage.label}
                  </h3>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.03em]",
                      activeStage.status === "ok"
                        ? "border-ok/45 bg-ok/20 text-[#dce8dc]"
                        : activeStage.status === "clamped"
                          ? "border-rain/55 bg-rain/25 text-[#d5e5e6]"
                          : "border-alarm/55 bg-alarm/25 text-[#f2ded9]",
                    )}
                  >
                    {STATUS_META[activeStage.status]?.label ?? "Nominal"}
                  </span>
                </div>
                <p className="mt-1.5 max-w-[78ch] text-[13px] leading-relaxed text-sidebar-ink/85">
                  {activeStage.detail}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <div className="flex items-center gap-3 rounded-[9px] border border-sidebar-ink/15 bg-white/5 px-3 py-1.5 text-[12px] tabular-nums">
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.05em] text-sidebar-ink/60">
                      Flow
                    </div>
                    <div className="font-semibold text-sidebar-ink">
                      {safeNum(activeStage.items_in)} → {safeNum(activeStage.items_out)}
                    </div>
                  </div>
                  <div className="h-6 w-px bg-sidebar-ink/15" aria-hidden="true" />
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.05em] text-sidebar-ink/60">
                      Latency
                    </div>
                    <div className="font-semibold text-pulse">
                      {safeNum(activeStage.latency_ms).toFixed(1)} ms
                    </div>
                  </div>
                  <div className="h-6 w-px bg-sidebar-ink/15" aria-hidden="true" />
                  <div>
                    <div className="text-[10px] uppercase tracking-[0.05em] text-sidebar-ink/60">
                      Share
                    </div>
                    <div className="font-semibold text-sidebar-ink">
                      {Math.round(
                        Math.min(100, (safeNum(activeStage.latency_ms) / totalLatencyMs) * 100),
                      )}
                      %
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(null);
                    setUserDismissed(true);
                  }}
                  aria-label="Collapse stage details"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-sidebar-ink/15 bg-white/5 text-sidebar-ink/75 transition-colors hover:bg-white/12 hover:text-sidebar-ink"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
