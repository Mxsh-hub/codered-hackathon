"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Presentation,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { cn } from "@/lib";
import { pulseApi } from "@/services/api";
import type {
  OpsNavSection,
  PitchStoryboardAct,
  PitchStoryboardResponse,
} from "@/types";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

const FALLBACK_STORYBOARD: PitchStoryboardResponse = {
  session_id: "demo",
  provenance: "synthetic_reference_sc01",
  total_duration_sec: 90,
  acts: [
    {
      act_number: 1,
      title: "Nominal Peak",
      duration_sec: 20,
      narrative:
        "5 dark stores run evening peak demand with decomposed ETA promises, safe batching, and live picker load balancing.",
      key_metric_label: "Dry Peak SLA",
      key_metric_value: "96.4%",
      action_hint: "Inspect live overview at 18:00 peak ramp",
    },
    {
      act_number: 2,
      title: "Black Swan Monsoon",
      duration_sec: 25,
      narrative:
        "Monsoon downpour caps speed at 16 km/h, cuts fleet by 14.3%, and triggers a DS-1 Koramangala A-SKU stock-out.",
      key_metric_label: "Rain Speed Cap",
      key_metric_value: "16.0 km/h",
      action_hint: "Jump to 18:45 storm + trigger monsoon preset",
    },
    {
      act_number: 3,
      title: "A/B Collapse vs Rapid Flow",
      duration_sec: 25,
      narrative:
        "Lockstep baseline collapses into backlog while Rapid Flow holds strict safety invariants, fails over orders, and executes O(1) SKU swaps.",
      key_metric_label: "Rain SLA Edge",
      key_metric_value: "+18.6 pp",
      action_hint: "Open Simulation Lab lockstep comparison",
    },
    {
      act_number: 4,
      title: "Decision 2 + CFO ₹/yr",
      duration_sec: 20,
      narrative:
        "Operations Copilot issues structured playbook recommendations alongside conservative realized CFO unit-economics impact.",
      key_metric_label: "Conservative Lift",
      key_metric_value: "₹/yr P&L",
      action_hint: "Open Copilot & CFO Unit Economics card",
    },
  ],
};

interface PitchStorybarProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string | null;
  onJumpToMinute?: (
    targetMin: number,
    preserveObstacles?: boolean,
  ) => Promise<void>;
  onApplyChaosPreset?: (presetName: string) => Promise<void>;
  onSelectSection?: (section: OpsNavSection) => void;
  onOpenCopilot?: () => void;
  onOpenCfoCard?: () => void;
}

export function PitchStorybar({
  open,
  onClose,
  sessionId,
  onJumpToMinute,
  onApplyChaosPreset,
  onSelectSection,
  onOpenCopilot,
  onOpenCfoCard,
}: PitchStorybarProps) {
  const [storyboard, setStoryboard] =
    useState<PitchStoryboardResponse>(FALLBACK_STORYBOARD);
  const [actIndex, setActIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [elapsedInActSec, setElapsedInActSec] = useState(0);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [runningAction, setRunningAction] = useState(false);

  // Fetch live storyboard when opened
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const targetSession = sessionId?.trim() || "demo";

    pulseApi
      .getPitchStoryboard(targetSession, controller.signal)
      .then((res) => {
        if (res.acts && res.acts.length > 0) {
          setStoryboard(res);
          setActIndex((prev) => Math.min(prev, res.acts.length - 1));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setStoryboard(FALLBACK_STORYBOARD);
        }
      });

    return () => controller.abort();
  }, [open, sessionId]);

  // Reset elapsed progress when switching acts
  useEffect(() => {
    setElapsedInActSec(0);
  }, [actIndex]);

  const acts = useMemo(
    () =>
      storyboard.acts.length > 0 ? storyboard.acts : FALLBACK_STORYBOARD.acts,
    [storyboard.acts],
  );
  const currentAct: PitchStoryboardAct = acts[actIndex] ?? acts[0];
  const totalSec =
    storyboard.total_duration_sec ||
    acts.reduce((sum, a) => sum + (a.duration_sec || 20), 0);

  // Auto-advance timer when Playing (pure state updater; React 19 Strict Mode safe)
  useEffect(() => {
    if (!open || !playing) return;
    const id = window.setInterval(() => {
      setElapsedInActSec((prev) => prev + 0.25);
    }, 250);

    return () => window.clearInterval(id);
  }, [open, playing]);

  useEffect(() => {
    if (!open || !playing) return;
    const actDuration = Math.max(5, currentAct.duration_sec || 20);
    if (elapsedInActSec < actDuration) return;
    if (actIndex >= acts.length - 1) {
      setPlaying(false);
      setElapsedInActSec(actDuration);
    } else {
      setActIndex((idx) => Math.min(acts.length - 1, idx + 1));
      setElapsedInActSec(0);
    }
  }, [
    open,
    playing,
    elapsedInActSec,
    actIndex,
    currentAct.duration_sec,
    acts.length,
  ]);

  const completedPriorSec = useMemo(
    () =>
      acts
        .slice(0, actIndex)
        .reduce((sum, a) => sum + (a.duration_sec || 20), 0),
    [acts, actIndex],
  );
  const overallProgressPct = Math.min(
    100,
    Math.round(((completedPriorSec + elapsedInActSec) / totalSec) * 100),
  );

  const runActAction = useCallback(async () => {
    if (runningAction) return;
    setRunningAction(true);
    setActionStatus(null);
    try {
      if (currentAct.act_number === 1) {
        onSelectSection?.("overview");
        if (onJumpToMinute) {
          await onJumpToMinute(660, false);
        }
        setActionStatus("Jumped to 18:00 peak");
      } else if (currentAct.act_number === 2) {
        onSelectSection?.("live-operations");
        if (onJumpToMinute) {
          await onJumpToMinute(705, true);
        }
        if (onApplyChaosPreset && sessionId) {
          await onApplyChaosPreset("PRESET_BLACK_SWAN_MONSOON");
          setActionStatus("Monsoon preset active");
        } else {
          setActionStatus("Jumped to 18:45 storm");
        }
      } else if (currentAct.act_number === 3) {
        onSelectSection?.("simulation-lab");
        setActionStatus("Opened Simulation Lab");
      } else {
        onOpenCfoCard?.();
        onOpenCopilot?.();
        setActionStatus("Opened Copilot & CFO");
      }
    } catch {
      setActionStatus("Act triggered (offline safe)");
    } finally {
      setRunningAction(false);
    }
  }, [
    runningAction,
    currentAct.act_number,
    onSelectSection,
    onJumpToMinute,
    onApplyChaosPreset,
    sessionId,
    onOpenCfoCard,
    onOpenCopilot,
  ]);

  const isLiveProvenance =
    storyboard.provenance.toLowerCase().includes("live") &&
    !storyboard.provenance.toLowerCase().includes("synthetic");

  return (
    <AnimatePresence>
      {open && (
        <motion.section
          key="pitch-storybar"
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          transition={{ duration: 0.24, ease: RF_EASE }}
          aria-label="90-second guided investor pitch storybar"
          className="shrink-0 border-b border-rule-dark bg-forest text-sidebar-ink shadow-[0_8px_24px_rgba(25,44,38,0.16)]"
        >
      <div className="px-4 py-2.5 sm:px-6 lg:px-7">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Left: Title + 4-Act Stepper */}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-pulse px-2.5 py-0.5 text-[11px] font-semibold text-ink">
              <Presentation className="h-3.5 w-3.5" />
              90s Pitch
            </span>

            <span className="hidden shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-sidebar-ink/80 sm:inline-flex">
              {isLiveProvenance ? "Live session" : "SC-01 reference"}
            </span>

            <div className="flex flex-wrap items-center gap-1">
              {acts.map((act, idx) => {
                const active = idx === actIndex;
                return (
                  <button
                    key={act.act_number}
                    type="button"
                    onClick={() => {
                      setActIndex(idx);
                      setActionStatus(null);
                    }}
                    className={cn(
                      "relative rounded-[8px] px-2.5 py-1 text-[11px] font-medium transition-colors",
                      active
                        ? "text-sidebar-ink"
                        : "bg-white/6 text-sidebar-ink/70 hover:bg-white/12 hover:text-sidebar-ink",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="pitch-active-act"
                        transition={{ type: "spring", stiffness: 420, damping: 32 }}
                        className="absolute inset-0 rounded-[8px] bg-white/20 ring-1 ring-pulse"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 mr-1 font-mono text-pulse">
                      {act.act_number}.
                    </span>
                    <span className="relative z-10 hidden md:inline">{act.title}</span>
                    <span className="relative z-10 md:hidden">Act {act.act_number}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={() => {
                setActIndex((idx) => Math.max(0, idx - 1));
                setActionStatus(null);
              }}
              disabled={actIndex === 0}
              aria-label="Previous pitch act"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-white/10 text-sidebar-ink transition-colors hover:bg-white/20 disabled:opacity-35"
            >
              <ChevronLeft className="h-4 w-4" />
            </motion.button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.95 }}
              onClick={() => {
                if (!playing && actIndex === acts.length - 1 && elapsedInActSec === 0) {
                  setActIndex(0);
                }
                setPlaying((p) => !p);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-[7px] bg-pulse px-2.5 text-[11px] font-semibold text-ink transition-opacity hover:opacity-95"
            >
              {playing ? (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  Play
                </>
              )}
            </motion.button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={() => {
                setActIndex((idx) => Math.min(acts.length - 1, idx + 1));
                setActionStatus(null);
              }}
              disabled={actIndex >= acts.length - 1}
              aria-label="Next pitch act"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-white/10 text-sidebar-ink transition-colors hover:bg-white/20 disabled:opacity-35"
            >
              <ChevronRight className="h-4 w-4" />
            </motion.button>

            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                onClose();
              }}
              aria-label="Exit pitch storybar"
              className="ml-1 inline-flex h-7 items-center gap-1 rounded-[7px] bg-white/10 px-2 text-[11px] font-medium text-sidebar-ink/85 transition-colors hover:bg-white/20 hover:text-sidebar-ink"
            >
              <X className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Exit</span>
            </button>
          </div>
        </div>

        {/* Narrative + Metric + Action Trigger */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={currentAct.act_number}
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            transition={{ duration: 0.2, ease: RF_EASE }}
            className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px]"
          >
            <p className="min-w-0 flex-1 text-sidebar-ink/90">
              <span className="font-semibold text-sidebar-ink">
                Act {currentAct.act_number} · {currentAct.title}:
              </span>{" "}
              {currentAct.narrative}
            </p>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-0.5 text-[11px]">
                <span className="text-sidebar-ink/70">
                  {currentAct.key_metric_label}:
                </span>
                <span className="font-mono font-semibold text-pulse">
                  {currentAct.key_metric_value}
                </span>
              </span>

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => void runActAction()}
                disabled={runningAction}
                title={currentAct.action_hint}
                className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-pulse/60 bg-white/10 px-2.5 text-[11px] font-medium text-sidebar-ink transition-colors hover:bg-white/20 disabled:opacity-50"
              >
                {currentAct.act_number === 4 ? (
                  <Sparkles className="h-3 w-3 text-pulse" />
                ) : (
                  <Zap className="h-3 w-3 text-pulse" />
                )}
                {runningAction
                  ? "Running..."
                  : currentAct.act_number === 4
                    ? "Open Copilot + CFO"
                    : currentAct.act_number === 3
                      ? "Open Lab A/B"
                      : currentAct.act_number === 2
                        ? "Trigger Monsoon"
                        : "Jump 18:00 Peak"}
              </motion.button>

              {actionStatus && (
                <span className="text-[11px] text-[#9bd49a]">{actionStatus}</span>
              )}
            </div>
          </motion.div>
        </AnimatePresence>

        {/* 90-second Progress Bar */}
        <div className="mt-2 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-gradient-to-r from-pulse via-pulse to-[#f3cd80] transition-all duration-200"
              style={{ width: `${overallProgressPct}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-sidebar-ink/70">
            {Math.min(totalSec, Math.round(completedPriorSec + elapsedInActSec))}s /{" "}
            {totalSec}s
          </span>
        </div>
      </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
