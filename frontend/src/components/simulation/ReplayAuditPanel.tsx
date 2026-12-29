"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  Download,
  FileSpreadsheet,
  RefreshCw,
  TrendingUp,
  Upload,
  WifiOff,
} from "lucide-react";
import {
  CfoUnitEconomicsCard,
  type CfoObservedDeltas,
} from "@/components/dashboard/CfoUnitEconomicsCard";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { cn } from "@/lib";
import { pulseApi } from "@/services/api";
import type {
  DemandBaselineMetrics,
  DemandTrainResponse,
  ReplayJobResponse,
  ReplayPresetItem,
} from "@/types";

const FALLBACK_PRESETS: ReplayPresetItem[] = [
  {
    preset_id: "monsoon_peak_bengaluru",
    title: "Monsoon Peak Bengaluru (24h)",
    description:
      "Anonymized peak evening storm order log across 5 SE-Bengaluru hubs with rain slowdown and SKU shock.",
  },
  {
    preset_id: "normal_weekday_bengaluru",
    title: "Normal Weekday Bengaluru (24h)",
    description:
      "Anonymized dry-weather baseline order stream across 5 SE-Bengaluru dark stores.",
  },
];

function readNum(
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

function fmtPct(v: number | null | undefined): string {
  return typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(2)}%` : "—";
}

function fmtNum(
  v: number | null | undefined,
  digits = 2,
  suffix = "",
  prefix = "",
): string {
  return typeof v === "number" && Number.isFinite(v)
    ? `${prefix}${v.toFixed(digits)}${suffix}`
    : "—";
}

function truncateHash(hash: string | null | undefined): string | null {
  if (!hash || typeof hash !== "string") return null;
  const trimmed = hash.trim();
  if (!trimmed) return null;
  return trimmed.length > 16
    ? `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`
    : trimmed;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

function triggerBlobDownload(
  content: string,
  mimeType: string,
  filename: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const RF_EASE = [0.22, 1, 0.36, 1] as const;

interface ReplayAuditPanelProps {
  backendConnected: boolean;
  defaultSeed: number;
  onReplayCompleted?: (job: ReplayJobResponse) => void;
  onUpgradeToPilot?: () => void;
}

export function ReplayAuditPanel({
  backendConnected,
  defaultSeed,
  onReplayCompleted,
  onUpgradeToPilot,
}: ReplayAuditPanelProps) {
  const [presets, setPresets] = useState<ReplayPresetItem[]>(FALLBACK_PRESETS);
  const [maxDurationMin, setMaxDurationMin] = useState<number>(1440);
  const [activeJob, setActiveJob] = useState<ReplayJobResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<
    "json" | "csv" | null
  >(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    FALLBACK_PRESETS[0].preset_id,
  );
  const [pendingUploadedFile, setPendingUploadedFile] = useState<File | null>(
    null,
  );
  const [mlTraining, setMlTraining] = useState(false);
  const [mlElapsedSec, setMlElapsedSec] = useState(0);
  const [mlResult, setMlResult] = useState<DemandTrainResponse | null>(null);
  const [mlError, setMlError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const prefersReducedMotion = useReducedMotion();
  const shouldReduceMotion = Boolean(prefersReducedMotion);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!backendConnected) {
      setPresets(FALLBACK_PRESETS);
      return;
    }
    let cancelled = false;
    pulseApi
      .listReplayPresets()
      .then((list) => {
        if (!cancelled && Array.isArray(list) && list.length > 0) {
          setPresets(list);
        }
      })
      .catch(() => {
        if (!cancelled) setPresets(FALLBACK_PRESETS);
      });
    return () => {
      cancelled = true;
    };
  }, [backendConnected]);

  // Honest wall-clock stopwatch while a real backend replay job runs
  useEffect(() => {
    if (!busy) return;
    const startedAt = Date.now();
    setElapsedSec(0);
    const id = window.setInterval(() => {
      setElapsedSec((Date.now() - startedAt) / 1000);
    }, 200);
    return () => window.clearInterval(id);
  }, [busy]);

  // Honest wall-clock stopwatch while LightGBM Tweedie + P90 ONNX trains on CPU
  useEffect(() => {
    if (!mlTraining) return;
    const startedAt = Date.now();
    setMlElapsedSec(0);
    const id = window.setInterval(() => {
      setMlElapsedSec((Date.now() - startedAt) / 1000);
    }, 150);
    return () => window.clearInterval(id);
  }, [mlTraining]);

  const pollUntilDone = useCallback(
    async (initial: ReplayJobResponse) => {
      let current = initial;
      if (mountedRef.current) setActiveJob(current);

      let attempts = 0;
      let transientErrors = 0;
      while (
        (current.status === "pending" || current.status === "running") &&
        attempts < 240 &&
        mountedRef.current
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        if (!mountedRef.current) break;
        try {
          current = await pulseApi.getReplayJob(current.job_id);
          transientErrors = 0;
          if (mountedRef.current) setActiveJob(current);
        } catch (pollErr) {
          transientErrors += 1;
          if (transientErrors >= 4) throw pollErr;
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
        attempts += 1;
      }

      if (mountedRef.current && current.status === "completed") {
        onReplayCompleted?.(current);
      }
      if (mountedRef.current && current.status === "failed") {
        const details =
          current.errors && current.errors.length > 0
            ? current.errors.join(" · ")
            : (current.error ?? "Replay job failed on backend.");
        setErrorMsg(details);
      }
      return current;
    },
    [onReplayCompleted],
  );

  const handleRunPreset = async (presetId: string) => {
    setSelectedPresetId(presetId);
    setPendingUploadedFile(null);
    if (busy || !backendConnected) return;
    setBusy(true);
    setErrorMsg(null);
    setSelectedFileName(null);
    try {
      const initial = await pulseApi.runReplayPreset(presetId, {
        presetSeed: defaultSeed,
        maxDurationMin,
      });
      await pollUntilDone(initial);
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Failed to start preset replay job.",
        );
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleUploadFile = async (file: File | null) => {
    if (!file || busy || !backendConnected) return;
    setPendingUploadedFile(file);
    setBusy(true);
    setErrorMsg(null);
    setSelectedFileName(file.name);
    try {
      const initial = await pulseApi.uploadReplayFile(file, {
        presetSeed: defaultSeed,
        maxDurationMin,
      });
      await pollUntilDone(initial);
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Failed to upload or validate replay file.",
        );
      }
    } finally {
      if (mountedRef.current) setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleTrainDemand = async () => {
    if (mlTraining || !backendConnected) return;
    setMlTraining(true);
    setMlError(null);
    try {
      const res = await pulseApi.trainDemandModel(
        pendingUploadedFile
          ? { file: pendingUploadedFile }
          : { preset_id: selectedPresetId },
      );
      if (mountedRef.current) {
        setMlResult(res);
      }
    } catch (err) {
      if (mountedRef.current) {
        setMlError(
          err instanceof Error
            ? err.message
            : "Failed to train LightGBM Tweedie + P90 ONNX forecast model.",
        );
      }
    } finally {
      if (mountedRef.current) setMlTraining(false);
    }
  };

  const mlModelRows = useMemo<
    Array<{
      id: string;
      name: string;
      sublabel: string;
      highlight?: boolean;
      metrics: DemandBaselineMetrics;
    }>
  >(() => {
    if (!mlResult) return [];
    return [
      {
        id: "lightgbm_tweedie",
        name: "LightGBM Tweedie + P90",
        sublabel: "ONNX Runtime CPU · quantile head",
        highlight: true,
        metrics: mlResult.metrics.lightgbm_tweedie,
      },
      {
        id: "naive_seasonal",
        name: "Naive Seasonal",
        sublabel: "Same-hour lag baseline",
        metrics: mlResult.metrics.naive_seasonal,
      },
      {
        id: "ewma",
        name: "EWMA",
        sublabel: "Exponential moving average",
        metrics: mlResult.metrics.ewma,
      },
      {
        id: "fixed_hawkes",
        name: "Fixed Hawkes",
        sublabel: "Unfitted parametric baseline",
        metrics: mlResult.metrics.fixed_hawkes,
      },
    ];
  }, [mlResult]);

  const mlBestBaselineWape = useMemo(() => {
    if (!mlResult) return null;
    const vals = [
      mlResult.metrics.naive_seasonal.wape_pct,
      mlResult.metrics.ewma.wape_pct,
      mlResult.metrics.fixed_hawkes.wape_pct,
    ].filter((v) => typeof v === "number" && Number.isFinite(v));
    return vals.length > 0 ? Math.min(...vals) : null;
  }, [mlResult]);

  const maxFeaturePct = useMemo(() => {
    if (!mlResult || mlResult.top_features.length === 0) return 1;
    return Math.max(
      1,
      ...mlResult.top_features.map((f) => f.importance_pct || 0),
    );
  }, [mlResult]);

  const metrics = useMemo(() => {
    if (!activeJob || activeJob.status !== "completed") return null;
    const b = activeJob.baseline_kpis ?? null;
    const p = activeJob.rapid_flow_kpis ?? null;
    const sla = activeJob.sla_comparison ?? null;

    const bTotal = readNum(b, ["total_placed", "total_orders"]) ?? activeJob.orders_count ?? 0;
    const pTotal = readNum(p, ["total_placed", "total_orders"]) ?? activeJob.orders_count ?? 0;
    const bCancel = readNum(b, ["cancelled_stockout", "cancelled"]) ?? 0;
    const pCancel = readNum(p, ["cancelled_stockout", "cancelled"]) ?? 0;

    return {
      bStrict10:
        readNum(sla, ["baseline_strict_10min_pct"]) ??
        readNum(b, ["strict_10min_pct"]),
      pStrict10:
        readNum(sla, ["rapid_flow_strict_10min_pct"]) ??
        readNum(p, ["strict_10min_pct"]),
      bRain14:
        readNum(sla, ["baseline_rain_14min_pct"]) ??
        readNum(b, ["rain_14min_pct"]),
      pRain14:
        readNum(sla, ["rapid_flow_rain_14min_pct"]) ??
        readNum(p, ["rain_14min_pct"]),
      bPromised:
        readNum(sla, ["baseline_within_sla_pct"]) ??
        readNum(b, ["within_sla_pct", "sla_pct"]),
      pPromised:
        readNum(sla, ["rapid_flow_within_sla_pct"]) ??
        readNum(p, ["within_sla_pct", "sla_pct"]),
      flexNudgedCount:
        readNum(sla, ["rapid_flow_flex_nudged_count", "flex_nudged_count"]) ??
        readNum(p, ["flex_nudged_count"]) ??
        0,
      flexUptakePct:
        readNum(sla, ["flex_uptake_pct"]) ??
        readNum(p, ["flex_uptake_pct"]),
      rainOrderCount: readNum(sla, ["rain_order_count"]),
      strictDeltaPp: readNum(sla, ["strict_10min_delta_pp"]),
      rainDeltaPp: readNum(sla, ["rain_14min_delta_pp"]),
      fairnessNote:
        typeof sla?.fairness_note === "string" ? sla.fairness_note : null,
      bAvg: readNum(b, ["avg_delivery_min", "avg_deliv_min"]),
      pAvg: readNum(p, ["avg_delivery_min", "avg_deliv_min"]),
      bP90: readNum(b, ["p90_delivery_min", "p90_deliv_min"]),
      pP90: readNum(p, ["p90_delivery_min", "p90_deliv_min"]),
      bMae: readNum(b, ["eta_mae_min"]),
      pMae: readNum(p, ["eta_mae_min"]),
      bCost: readNum(b, ["cost_per_order_inr", "cost_inr"]),
      pCost: readNum(p, ["cost_per_order_inr", "cost_inr"]),
      bKm: readNum(b, ["km_per_order"]),
      pKm: readNum(p, ["km_per_order"]),
      bCancel,
      pCancel,
      bCancelPct: bTotal > 0 ? (bCancel / bTotal) * 100 : 0,
      pCancelPct: pTotal > 0 ? (pCancel / pTotal) * 100 : 0,
    };
  }, [activeJob]);

  const cfoDeltas = useMemo<CfoObservedDeltas | null>(() => {
    if (!metrics || !activeJob) return null;
    return {
      baselineCostPerOrderInr: metrics.bCost ?? undefined,
      rapidFlowCostPerOrderInr: metrics.pCost ?? undefined,
      baselineKmPerOrder: metrics.bKm ?? undefined,
      rapidFlowKmPerOrder: metrics.pKm ?? undefined,
      baselineSlaPct: metrics.bStrict10 ?? metrics.bPromised ?? undefined,
      rapidFlowSlaPct: metrics.pStrict10 ?? metrics.pPromised ?? undefined,
      baselineCancelRatePct: metrics.bCancelPct,
      rapidFlowCancelRatePct: metrics.pCancelPct,
      sourceLabel: `Uploaded replay: ${activeJob.source_name ?? activeJob.preset_id ?? activeJob.job_id.slice(0, 8)} (${activeJob.orders_count ?? 0} orders)`,
    };
  }, [metrics, activeJob]);

  const handleDownload = useCallback(
    async (format: "json" | "csv") => {
      if (!activeJob || downloadingFormat) return;
      setDownloadingFormat(format);
      const shortId = activeJob.job_id.slice(0, 8);
      const filename = `rapid-flow-replay-${shortId}.${format}`;
      const mimeType =
        format === "json"
          ? "application/json;charset=utf-8"
          : "text/csv;charset=utf-8";

      try {
        if (backendConnected) {
          try {
            const payload = await pulseApi.downloadReplay(
              activeJob.job_id,
              format,
            );
            if (payload && payload.trim().length > 0) {
              triggerBlobDownload(payload, mimeType, filename);
              return;
            }
          } catch {
            // Fall back to client-side Blob built from the loaded replay record.
          }
        }

        if (format === "json") {
          const fallbackPayload = JSON.stringify(
            {
              job_id: activeJob.job_id,
              tenant_id: activeJob.tenant_id ?? "default",
              status: activeJob.status,
              provenance: "byo_replay",
              source_name: activeJob.source_name,
              preset_id: activeJob.preset_id ?? null,
              orders_count: activeJob.orders_count ?? 0,
              input_sha256: activeJob.input_sha256 ?? null,
              stream_sha256: activeJob.stream_sha256 ?? null,
              artifact_uri: activeJob.artifact_uri ?? null,
              sla_comparison: activeJob.sla_comparison ?? null,
              baseline_kpis: activeJob.baseline_kpis ?? null,
              rapid_flow_kpis: activeJob.rapid_flow_kpis ?? null,
              unit_economics: activeJob.unit_economics ?? null,
              warnings: activeJob.warnings ?? [],
              pilot_cta: activeJob.pilot_cta ?? {
                label: "Upgrade to Live Pilot",
                target: "/ops",
              },
            },
            null,
            2,
          );
          triggerBlobDownload(fallbackPayload, mimeType, filename);
        } else {
          const rows: unknown[][] = [
            [
              "metric",
              "baseline",
              "rapid_flow",
              "notes",
              "job_id",
              "input_sha256",
              "stream_sha256",
            ],
            [
              "strict_10min_sla_pct",
              metrics?.bStrict10 ?? "",
              metrics?.pStrict10 ?? "",
              "identical clock",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "rain_14min_sla_pct",
              metrics?.bRain14 ?? "",
              metrics?.pRain14 ?? "",
              "identical rain clock",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "avg_delivery_min",
              metrics?.bAvg ?? "",
              metrics?.pAvg ?? "",
              "mean delivery latency",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "p90_delivery_min",
              metrics?.bP90 ?? "",
              metrics?.pP90 ?? "",
              "p90 tail latency",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "eta_mae_min",
              metrics?.bMae ?? "",
              metrics?.pMae ?? "",
              "prediction error",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "cost_per_order_inr",
              metrics?.bCost ?? "",
              metrics?.pCost ?? "",
              "unit economics input",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "km_per_order",
              metrics?.bKm ?? "",
              metrics?.pKm ?? "",
              "distance per completed order",
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
            [
              "stockout_cancellations",
              metrics?.bCancel ?? "",
              metrics?.pCancel ?? "",
              `flex_nudged=${metrics?.flexNudgedCount ?? 0}`,
              activeJob.job_id,
              activeJob.input_sha256 ?? "",
              activeJob.stream_sha256 ?? "",
            ],
          ];
          const csvText = rows.map((r) => r.map(csvCell).join(",")).join("\n");
          triggerBlobDownload(csvText, mimeType, filename);
        }
      } finally {
        if (mountedRef.current) setDownloadingFormat(null);
      }
    },
    [activeJob, backendConnected, downloadingFormat, metrics],
  );

  const handleUpgradeToPilot = useCallback(() => {
    if (onUpgradeToPilot) {
      onUpgradeToPilot();
      return;
    }
    const rawTarget = activeJob?.pilot_cta?.target;
    const safeTarget =
      rawTarget && rawTarget.startsWith("/") && !rawTarget.startsWith("//")
        ? rawTarget
        : "/ops";
    if (typeof window !== "undefined") {
      window.location.assign(safeTarget);
    }
  }, [activeJob?.pilot_cta?.target, onUpgradeToPilot]);

  const inputHashShort = truncateHash(activeJob?.input_sha256);
  const streamHashShort = truncateHash(activeJob?.stream_sha256);

  return (
    <section
      aria-label="BYO-CSV and preset counterfactual replay auditor"
      className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-3">
        <div className="flex items-start gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-rain text-sidebar-ink">
            <FileSpreadsheet className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-[16px] font-semibold text-surface">
                BYO-CSV / Parquet counterfactual replay
              </h3>
              <ProvenanceBadge provenance="byo_replay" compact />
              <span className="rounded-full bg-rain-wash px-2.5 py-0.5 text-[11px] font-semibold text-teal-text">
                Identical-stream Python audit
              </span>
            </div>
            <p className="mt-0.5 text-[12px] text-soft-dark">
              Upload your own 24h order log (CSV or Parquet) or run either anonymized Bengaluru preset through Baseline and Rapid Flow on the exact same stream.
            </p>
          </div>
        </div>

        <label className="flex items-center gap-2 text-[12px] text-soft-dark">
          <span>Max window</span>
          <select
            value={maxDurationMin}
            onChange={(e) => setMaxDurationMin(Number(e.target.value))}
            disabled={busy}
            className="h-8 rounded-[6px] border border-rule-dark bg-track-dark px-2 text-[12px] text-surface focus:outline-none"
          >
            <option value={240}>4 hours (fast)</option>
            <option value={480}>8 hours</option>
            <option value={960}>16 hours</option>
            <option value={1440}>24 hours (full)</option>
          </select>
        </label>
      </div>

      {!backendConnected && (
        <div className="flex items-center gap-2 rounded-[10px] border border-pulse/40 bg-pulse-wash/50 px-3.5 py-2.5 text-[12px] text-amber-text">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span>
            Python backend is unreachable — connect the FastAPI gateway to run real BYO-CSV or preset counterfactual replays.
          </span>
        </div>
      )}

      {/* Preset buttons + Upload dropzone */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:col-span-7">
          {presets.map((preset) => {
            const label =
              preset.title ?? preset.name ?? preset.preset_id.replaceAll("_", " ");
            const isSelected =
              !pendingUploadedFile && selectedPresetId === preset.preset_id;
            return (
              <motion.button
                key={preset.preset_id}
                type="button"
                disabled={busy || !backendConnected}
                whileHover={
                  busy || !backendConnected || shouldReduceMotion
                    ? undefined
                    : { y: -2 }
                }
                whileTap={
                  busy || !backendConnected || shouldReduceMotion
                    ? undefined
                    : { scale: 0.985 }
                }
                transition={{ duration: shouldReduceMotion ? 0 : 0.18, ease: RF_EASE }}
                onClick={() => void handleRunPreset(preset.preset_id)}
                className={cn(
                  "group flex flex-col justify-between rounded-[12px] border p-3.5 text-left transition-all duration-200 hover:shadow-[0_6px_16px_rgba(25,44,38,0.07)] disabled:cursor-not-allowed disabled:opacity-55",
                  isSelected
                    ? "border-forest bg-panel-dark shadow-[0_0_0_1px_rgba(32,45,41,0.16)]"
                    : "border-rule-dark bg-track-dark hover:border-forest hover:bg-panel-dark",
                )}
              >
                <div>
                  <span className="inline-block rounded-full bg-mint px-2 py-0.5 font-mono text-[10px] font-medium text-teal-text">
                    {preset.preset_id}
                  </span>
                  <p className="mt-1.5 font-display text-[13.5px] font-semibold text-surface">
                    {label}
                  </p>
                  {preset.description && (
                    <p className="mt-0.5 text-[11px] leading-snug text-soft-dark">
                      {preset.description}
                    </p>
                  )}
                </div>
                <div className="mt-2.5 flex items-center justify-between text-[11px] font-medium text-teal-text">
                  <span>
                    {typeof (preset.row_count ?? preset.orders_count) === "number"
                      ? `${Number(preset.row_count ?? preset.orders_count).toLocaleString("en-IN")} orders`
                      : "Anonymized sample"}
                    {preset.rain_window_label ? ` · ${preset.rain_window_label}` : ""}
                  </span>
                  <span className="transition-transform duration-200 group-hover:translate-x-0.5">
                    Run replay →
                  </span>
                </div>
              </motion.button>
            );
          })}
        </div>

        <motion.div
          animate={{ scale: isDragOver ? 1.015 : 1 }}
          transition={{ duration: 0.16, ease: RF_EASE }}
          onDragOver={(e) => {
            if (busy || !backendConnected) return;
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (busy || !backendConnected) return;
            const dropped = e.dataTransfer.files?.[0] ?? null;
            void handleUploadFile(dropped);
          }}
          className={cn(
            "flex flex-col items-center justify-center rounded-[12px] border border-dashed p-4 text-center transition-all duration-200 lg:col-span-5",
            isDragOver
              ? "border-pulse bg-pulse-wash/55 shadow-[0_0_0_3px_rgba(229,173,72,0.18)]"
              : "border-rule-dark bg-track-dark/60 hover:border-teal-text/70 hover:bg-track-dark",
          )}
        >
          <motion.div
            animate={isDragOver ? { y: -3 } : { y: 0 }}
            transition={{ type: "spring", stiffness: 360, damping: 22 }}
            className={cn(
              "flex h-10 w-10 items-center justify-center rounded-[11px] transition-colors",
              isDragOver ? "bg-pulse text-ink" : "bg-mint text-teal-text",
            )}
          >
            <Upload className="h-5 w-5" />
          </motion.div>
          <p className="mt-2 font-display text-[13.5px] font-semibold text-surface">
            {isDragOver ? "Drop order log to replay" : "Upload your 24h order log"}
          </p>
          <p className="mt-0.5 text-[11px] text-soft-dark">
            Drag &amp; drop or browse <code>.csv</code> / <code>.parquet</code> · schema validated
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.parquet"
            disabled={busy || !backendConnected}
            onChange={(e) => void handleUploadFile(e.target.files?.[0] ?? null)}
            className="hidden"
            id="byo-replay-file-input"
          />
          <label
            htmlFor="byo-replay-file-input"
            className={cn(
              "mt-3 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[12px] font-semibold transition-all active:scale-[0.98]",
              busy || !backendConnected
                ? "cursor-not-allowed border-rule-dark bg-panel-dark text-soft-dark opacity-55"
                : "border-forest bg-forest text-sidebar-ink hover:opacity-90 hover:shadow-[0_4px_12px_rgba(32,45,41,0.2)]",
            )}
          >
            <Upload className="h-3.5 w-3.5" />
            {selectedFileName && busy
              ? `Uploading ${selectedFileName}...`
              : "Choose CSV / Parquet"}
          </label>
        </motion.div>
      </div>

      {/* Unified Run Replay & Train ML Forecast Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border border-rule-dark bg-track-dark/75 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px]">
          <span className="font-medium text-soft-dark">Active dataset:</span>
          {pendingUploadedFile ? (
            <span className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-rain/40 bg-rain-wash px-2.5 py-0.5 font-mono text-[11px] font-medium text-teal-text">
              <FileSpreadsheet className="h-3 w-3 shrink-0" />
              <span className="truncate">{pendingUploadedFile.name}</span>
              <button
                type="button"
                onClick={() => setPendingUploadedFile(null)}
                className="ml-0.5 text-[10px] font-semibold underline hover:text-surface"
              >
                use preset
              </button>
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              {presets.map((preset) => {
                const active = selectedPresetId === preset.preset_id;
                return (
                  <button
                    key={preset.preset_id}
                    type="button"
                    onClick={() => setSelectedPresetId(preset.preset_id)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-medium transition-colors",
                      active
                        ? "border-forest bg-mint text-surface"
                        : "border-rule-dark bg-panel-dark text-soft-dark hover:border-forest/50 hover:text-surface",
                    )}
                  >
                    {preset.preset_id}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || !backendConnected}
            onClick={() =>
              void (pendingUploadedFile
                ? handleUploadFile(pendingUploadedFile)
                : handleRunPreset(selectedPresetId))
            }
            className="inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-rule-dark bg-panel-dark px-3.5 text-[12.5px] font-semibold text-surface transition-colors hover:border-forest disabled:cursor-not-allowed disabled:opacity-55"
          >
            {busy ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-teal-text" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-teal-text" />
            )}
            Run Replay
          </button>

          <button
            type="button"
            disabled={mlTraining || !backendConnected}
            onClick={() => void handleTrainDemand()}
            className="rf-cta-sheen inline-flex h-9 items-center gap-2 rounded-[9px] border border-pulse/75 bg-forest px-4 text-[12.5px] font-semibold text-sidebar-ink shadow-[0_4px_14px_rgba(25,44,38,0.18)] transition-all hover:border-pulse hover:bg-[#192c26] disabled:cursor-not-allowed disabled:opacity-55"
          >
            {mlTraining ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-pulse" />
            ) : (
              <TrendingUp className="h-3.5 w-3.5 text-pulse" />
            )}
            <span>
              {mlTraining
                ? `Training ONNX · ${mlElapsedSec.toFixed(1)}s`
                : "Train ML Forecast on This CSV"}
            </span>
          </button>
        </div>
      </div>

      {/* ML Demand Training Error Banner */}
      {mlError && (
        <div className="flex items-start gap-2 rounded-[10px] border border-alarm/40 bg-alarm-wash px-3.5 py-2.5 text-[12px] text-alarm-text">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">ML forecast training error</p>
            <p>{mlError}</p>
          </div>
        </div>
      )}

      {/* Animated LightGBM Tweedie + P90 vs 3 Baselines Results Card */}
      <AnimatePresence initial={false}>
        {(mlTraining || mlResult) && (
          <motion.div
            key="ml-demand-results-card"
            initial={
              shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 12 }
            }
            animate={{ opacity: 1, y: 0 }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: shouldReduceMotion ? 0 : 0.28,
              ease: RF_EASE,
            }}
            className="space-y-4 overflow-hidden rounded-[14px] border border-pulse/45 bg-[#faf9f4] p-4 shadow-[0_8px_24px_rgba(25,44,38,0.06)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-rule-dark pb-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-[7px] bg-forest text-pulse">
                    <Cpu className="h-3.5 w-3.5" />
                  </span>
                  <h4 className="font-display text-[15px] font-semibold text-surface">
                    {mlResult?.model_name ?? "LightGBM Tweedie + P90 ONNX"}
                  </h4>
                  <span className="rounded-full border border-forest/25 bg-mint px-2.5 py-0.5 text-[11px] font-semibold text-surface">
                    CPU-only ONNX · zero GPU
                  </span>
                </div>
                <p className="text-[11.5px] text-soft-dark">
                  {mlTraining
                    ? "Fitting per-store Hawkes MLE kernels, building lag/weather buckets, and exporting LightGBM Tweedie + P90 quantile heads to ONNX on CPU…"
                    : mlResult
                      ? `Source: ${mlResult.source_name} · ${mlResult.rows_used.toLocaleString("en-IN")} rows → ${mlResult.buckets_built.toLocaleString("en-IN")} training buckets`
                      : ""}
                </p>
              </div>

              {mlResult && !mlTraining && (
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                  <span className="rounded-full border border-rule-dark bg-track-dark px-2.5 py-0.5 font-semibold text-surface">
                    {mlResult.train_ms >= 10
                      ? `${Math.round(mlResult.train_ms)} ms`
                      : `${mlResult.train_ms.toFixed(1)} ms`}
                  </span>
                  <span className="rounded-full border border-rain/35 bg-rain-wash px-2.5 py-0.5 font-semibold text-teal-text">
                    {mlResult.onnx_size_kb.toFixed(1)} KB ONNX
                  </span>
                  <span className="rounded-full border border-pulse/50 bg-pulse-wash px-2.5 py-0.5 font-semibold text-amber-text">
                    {mlResult.hawkes_mle_summary.stores_fitted} Hawkes MLE hubs
                  </span>
                </div>
              )}
            </div>

            {mlTraining && !mlResult && (
              <div className="space-y-2 py-2">
                <div className="h-2 w-full overflow-hidden rounded-full bg-track-dark">
                  <motion.div
                    initial={{ x: "-55%" }}
                    animate={shouldReduceMotion ? { x: "0%" } : { x: "155%" }}
                    transition={
                      shouldReduceMotion
                        ? { duration: 0 }
                        : { duration: 1.25, repeat: Infinity, ease: "easeInOut" }
                    }
                    className="h-full w-2/5 rounded-full bg-gradient-to-r from-rain via-pulse to-forest"
                  />
                </div>
                <p className="font-mono text-[11px] tabular-nums text-soft-dark">
                  Elapsed: {mlElapsedSec.toFixed(1)}s on CPU (no GPU required)
                </p>
              </div>
            )}

            {mlResult && (
              <>
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  {/* 4-row Comparison Table */}
                  <div className="space-y-2 lg:col-span-7">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-semibold text-surface">
                        Holdout accuracy vs 3 classical baselines
                      </p>
                      {mlBestBaselineWape !== null && (
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-ok-text">
                          {mlBestBaselineWape -
                            mlResult.metrics.lightgbm_tweedie.wape_pct >=
                          0
                            ? `-${(
                                mlBestBaselineWape -
                                mlResult.metrics.lightgbm_tweedie.wape_pct
                              ).toFixed(1)} pp WAPE vs best baseline`
                            : `+${(
                                mlResult.metrics.lightgbm_tweedie.wape_pct -
                                mlBestBaselineWape
                              ).toFixed(1)} pp WAPE vs best baseline`}
                        </span>
                      )}
                    </div>

                    <div className="overflow-x-auto rounded-[10px] border border-rule-dark bg-panel-dark">
                      <table className="w-full border-collapse text-left text-[12.5px]">
                        <thead>
                          <tr className="border-b border-rule-dark bg-track-dark/70 text-[11px] font-semibold text-soft-dark">
                            <th className="py-2 pl-3 pr-3">Model</th>
                            <th className="py-2 pr-3 text-right">MAE</th>
                            <th className="py-2 pr-3 text-right">WAPE %</th>
                            <th className="py-2 pr-3 text-right">
                              Tweedie dev.
                            </th>
                            <th className="py-2 pr-3 text-right">P90 cov.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-rule-dark">
                          {mlModelRows.map((row) => (
                            <tr
                              key={row.id}
                              className={cn(
                                "transition-colors",
                                row.highlight
                                  ? "border-l-2 border-l-pulse bg-pulse-wash/60"
                                  : "bg-panel-dark/50",
                              )}
                            >
                              <td className="py-2 pl-3 pr-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={cn(
                                      "font-semibold",
                                      row.highlight
                                        ? "text-surface"
                                        : "text-surface/90",
                                    )}
                                  >
                                    {row.name}
                                  </span>
                                  {row.highlight && (
                                    <span className="rounded-full bg-forest px-1.5 py-[1px] text-[9.5px] font-semibold text-pulse">
                                      ONNX
                                    </span>
                                  )}
                                </div>
                                <p className="text-[10.5px] text-soft-dark">
                                  {row.sublabel}
                                </p>
                              </td>
                              <td
                                className={cn(
                                  "py-2 pr-3 text-right font-mono tabular-nums",
                                  row.highlight
                                    ? "font-bold text-surface"
                                    : "text-soft-dark",
                                )}
                              >
                                {row.metrics.mae.toFixed(2)}
                              </td>
                              <td
                                className={cn(
                                  "py-2 pr-3 text-right font-mono tabular-nums",
                                  row.highlight
                                    ? "font-bold text-amber-text"
                                    : "text-soft-dark",
                                )}
                              >
                                {row.metrics.wape_pct.toFixed(1)}%
                              </td>
                              <td
                                className={cn(
                                  "py-2 pr-3 text-right font-mono tabular-nums",
                                  row.highlight
                                    ? "font-bold text-surface"
                                    : "text-soft-dark",
                                )}
                              >
                                {row.metrics.tweedie_deviance.toFixed(3)}
                              </td>
                              <td
                                className={cn(
                                  "py-2 pr-3 text-right font-mono tabular-nums",
                                  row.highlight
                                    ? "font-bold text-ok-text"
                                    : "text-soft-dark",
                                )}
                              >
                                {row.metrics.p90_coverage_pct !== null
                                  ? `${row.metrics.p90_coverage_pct.toFixed(1)}%`
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10.5px] tabular-nums text-soft-dark">
                      <span>
                        Hawkes MLE avg: μ=
                        <strong className="text-surface">
                          {mlResult.hawkes_mle_summary.avg_mu.toFixed(3)}
                        </strong>{" "}
                        · α=
                        <strong className="text-surface">
                          {mlResult.hawkes_mle_summary.avg_alpha.toFixed(3)}
                        </strong>{" "}
                        · β=
                        <strong className="text-surface">
                          {mlResult.hawkes_mle_summary.avg_beta.toFixed(3)}
                        </strong>
                      </span>
                      <span>
                        Status:{" "}
                        <strong className="text-ok-text">
                          {mlResult.status}
                        </strong>
                      </span>
                    </div>
                  </div>

                  {/* Animated Top Feature Drivers Horizontal Bars */}
                  <div className="space-y-2.5 lg:col-span-5">
                    <p className="text-[12px] font-semibold text-surface">
                      Top feature drivers (gain share)
                    </p>
                    <div className="space-y-2.5 rounded-[10px] border border-rule-dark bg-panel-dark p-3">
                      {mlResult.top_features.map((driver, idx) => {
                        const relPct = Math.max(
                          6,
                          Math.min(
                            100,
                            (driver.importance_pct / maxFeaturePct) * 100,
                          ),
                        );
                        return (
                          <div key={driver.name} className="space-y-1">
                            <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                              <span
                                className="truncate font-medium text-surface"
                                title={driver.name}
                              >
                                {driver.label}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-teal-text">
                                {driver.importance_pct.toFixed(1)}%
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-track-dark">
                              <motion.div
                                initial={
                                  shouldReduceMotion
                                    ? { width: `${relPct}%` }
                                    : { width: "0%" }
                                }
                                animate={{ width: `${relPct}%` }}
                                transition={{
                                  duration: shouldReduceMotion ? 0 : 0.48,
                                  delay: shouldReduceMotion ? 0 : idx * 0.055,
                                  ease: RF_EASE,
                                }}
                                className={cn(
                                  "h-full rounded-full",
                                  idx === 0
                                    ? "bg-gradient-to-r from-rain to-pulse"
                                    : idx === 1
                                      ? "bg-forest"
                                      : "bg-rain/80",
                                )}
                              />
                            </div>
                          </div>
                        );
                      })}
                      {mlResult.top_features.length === 0 && (
                        <p className="text-[11.5px] text-soft-dark">
                          No feature importance records returned.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {Array.isArray(mlResult.notes) && mlResult.notes.length > 0 && (
                  <div className="rounded-[10px] border border-rule-dark bg-track-dark/70 px-3 py-2 text-[11px] leading-snug text-soft-dark">
                    <ul className="list-disc space-y-0.5 pl-4">
                      {mlResult.notes.map((note, idx) => (
                        <li key={`${idx}-${note.slice(0, 24)}`}>{note}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Honest job polling banner (no fake timer!) */}
      <AnimatePresence>
      {(busy || activeJob) && (
        <motion.div
          key="replay-status-banner"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.2, ease: RF_EASE }}
          className={cn(
            "overflow-hidden rounded-[12px] border px-3.5 py-2.5 text-[12px]",
            activeJob?.status === "completed"
              ? "border-ok/40 bg-ok-wash/50 text-ok-text"
              : activeJob?.status === "failed"
                ? "border-alarm/40 bg-alarm-wash text-alarm-text"
                : "border-forest/40 bg-mint text-surface",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {busy ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-teal-text" />
              ) : activeJob?.status === "completed" ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-ok-text" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 text-alarm-text" />
              )}
              <span className="font-medium">
                {busy
                  ? `Backend replay ${activeJob?.status ?? "submitting"}`
                  : activeJob?.status === "completed"
                    ? "Replay completed"
                    : "Replay failed"}
                {activeJob?.job_id ? ` · job ${activeJob.job_id.slice(0, 8)}` : ""}
                {activeJob?.source_name ? ` · ${activeJob.source_name}` : ""}
              </span>
            </div>
            <span className="font-mono text-[11px] tabular-nums">
              {busy
                ? `${elapsedSec.toFixed(1)}s elapsed${typeof activeJob?.progress_pct === "number" ? ` · ${Math.round(activeJob.progress_pct)}%` : ""}`
                : activeJob?.orders_count
                  ? `${activeJob.orders_count.toLocaleString("en-IN")} orders${typeof activeJob.elapsed_sec === "number" ? ` · ${activeJob.elapsed_sec.toFixed(1)}s` : ""}`
                  : ""}
            </span>
          </div>
          {busy && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-panel-dark/80">
              {typeof activeJob?.progress_pct === "number" ? (
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.max(4, Math.min(100, activeJob.progress_pct))}%` }}
                  transition={{ duration: 0.4, ease: RF_EASE }}
                  className="h-full rounded-full bg-gradient-to-r from-rain to-pulse"
                />
              ) : (
                <motion.div
                  initial={{ x: "-60%" }}
                  animate={{ x: "160%" }}
                  transition={{ duration: 1.3, repeat: Infinity, ease: "easeInOut" }}
                  className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-rain to-pulse"
                />
              )}
            </div>
          )}
        </motion.div>
      )}
      </AnimatePresence>

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-[10px] border border-alarm/40 bg-alarm-wash px-3.5 py-2.5 text-[12px] text-alarm-text">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">Replay validation / execution error</p>
            <p>{errorMsg}</p>
          </div>
        </div>
      )}

      {Array.isArray(activeJob?.warnings) && activeJob.warnings.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[10px] border border-pulse/45 bg-pulse-wash/70 px-3.5 py-2.5 text-[12px] text-amber-text"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p className="font-semibold">
              Data-quality &amp; inventory warnings ({activeJob.warnings.length})
            </p>
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-snug">
              {activeJob.warnings.map((warning, idx) => (
                <li key={`${idx}-${warning.slice(0, 24)}`}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Results Table: Identical-Clock SLAs + Flex Reported Separately */}
      <AnimatePresence>
      {activeJob?.status === "completed" && metrics && (
        <motion.div
          key={`replay-results-${activeJob.job_id}`}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.28, ease: RF_EASE }}
          className="space-y-4 border-t border-rule-dark pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-soft-dark">
              Completed counterfactual scorecard · identical arrival stream
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={downloadingFormat !== null}
                onClick={() => void handleDownload("json")}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-surface transition-colors hover:border-forest disabled:cursor-not-allowed disabled:opacity-55"
              >
                <Download className="h-3.5 w-3.5 text-teal-text" />
                {downloadingFormat === "json" ? "Exporting..." : "Download JSON"}
              </button>
              <button
                type="button"
                disabled={downloadingFormat !== null}
                onClick={() => void handleDownload("csv")}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-surface transition-colors hover:border-forest disabled:cursor-not-allowed disabled:opacity-55"
              >
                <Download className="h-3.5 w-3.5 text-teal-text" />
                {downloadingFormat === "csv" ? "Exporting..." : "Download CSV"}
              </button>
              <button
                type="button"
                onClick={handleUpgradeToPilot}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-forest bg-forest px-3 text-[12px] font-semibold text-sidebar-ink transition-opacity hover:opacity-90"
              >
                <span>{activeJob.pilot_cta?.label || "Upgrade to Live Pilot"}</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-rule-dark text-[12px] font-medium text-soft-dark">
                  <th className="py-2 pr-4">Metric (identical stream)</th>
                  <th className="py-2 pr-4">Baseline</th>
                  <th className="py-2 pr-4">Rapid Flow</th>
                  <th className="py-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule-dark">
                <tr>
                  <td className="py-2 pr-4 font-semibold text-surface">
                    Strict ≤ 10.0 min SLA
                  </td>
                  <td className="py-2 pr-4 tabular-nums text-soft-dark">
                    {fmtPct(metrics.bStrict10)}
                  </td>
                  <td className="py-2 pr-4 font-semibold tabular-nums text-ok-text">
                    {fmtPct(metrics.pStrict10)}
                  </td>
                  <td className="py-2 text-[11px] text-soft-dark">
                    Identical clock · all orders
                    {metrics.strictDeltaPp !== null
                      ? ` (${metrics.strictDeltaPp >= 0 ? "+" : ""}${metrics.strictDeltaPp.toFixed(2)} pp)`
                      : ""}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-semibold text-surface">
                    Rain ≤ 14.0 min SLA
                  </td>
                  <td className="py-2 pr-4 tabular-nums text-soft-dark">
                    {fmtPct(metrics.bRain14)}
                  </td>
                  <td className="py-2 pr-4 font-semibold tabular-nums text-teal-text">
                    {fmtPct(metrics.pRain14)}
                  </td>
                  <td className="py-2 text-[11px] text-soft-dark">
                    Identical rain clock
                    {metrics.rainOrderCount !== null
                      ? ` (n=${metrics.rainOrderCount})`
                      : ""}
                    {metrics.rainDeltaPp !== null
                      ? ` · ${metrics.rainDeltaPp >= 0 ? "+" : ""}${metrics.rainDeltaPp.toFixed(2)} pp`
                      : ""}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 text-surface">Avg delivery / P90</td>
                  <td className="py-2 pr-4 tabular-nums text-soft-dark">
                    {fmtNum(metrics.bAvg, 2, "m")} / {fmtNum(metrics.bP90, 2, "m")}
                  </td>
                  <td className="py-2 pr-4 font-semibold tabular-nums text-surface">
                    {fmtNum(metrics.pAvg, 2, "m")} / {fmtNum(metrics.pP90, 2, "m")}
                  </td>
                  <td className="py-2 text-[11px] text-soft-dark">
                    Mean &amp; tail latency
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 text-surface">Checkout ETA MAE</td>
                  <td className="py-2 pr-4 tabular-nums text-soft-dark">
                    {fmtNum(metrics.bMae, 2, "m")}
                  </td>
                  <td className="py-2 pr-4 font-semibold tabular-nums text-surface">
                    {fmtNum(metrics.pMae, 2, "m")}
                  </td>
                  <td className="py-2 text-[11px] text-soft-dark">
                    Prediction error
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 text-surface">Cost / order &amp; km/order</td>
                  <td className="py-2 pr-4 tabular-nums text-soft-dark">
                    {fmtNum(metrics.bCost, 2, "", "₹")} · {fmtNum(metrics.bKm, 2, " km")}
                  </td>
                  <td className="py-2 pr-4 font-semibold tabular-nums text-surface">
                    {fmtNum(metrics.pCost, 2, "", "₹")} · {fmtNum(metrics.pKm, 2, " km")}
                  </td>
                  <td className="py-2 text-[11px] text-soft-dark">
                    Unit economics input
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 text-surface">Stock-out cancellations</td>
                  <td className="py-2 pr-4 tabular-nums text-alarm-text">
                    {metrics.bCancel}
                  </td>
                  <td className="py-2 pr-4 font-semibold tabular-nums text-ok-text">
                    {metrics.pCancel}
                  </td>
                  <td className="py-2 text-[11px] text-soft-dark">
                    Flex nudged: {metrics.flexNudgedCount}
                    {typeof metrics.flexUptakePct === "number"
                      ? ` (${metrics.flexUptakePct.toFixed(1)}%)`
                      : ""}{" "}
                    (reported separately)
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {metrics.fairnessNote && (
            <p className="text-[11px] text-soft-dark">{metrics.fairnessNote}</p>
          )}

          {cfoDeltas && (
            <CfoUnitEconomicsCard
              provenance="Uploaded Replay"
              deltas={cfoDeltas}
              backendConnected={backendConnected}
              compact
            />
          )}

          {(inputHashShort || streamHashShort || activeJob.artifact_uri) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-rule-dark bg-track-dark/60 px-3 py-2 font-mono text-[11px] text-soft-dark">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {inputHashShort && (
                  <span title={activeJob.input_sha256 ?? undefined}>
                    input_sha256:{" "}
                    <strong className="text-surface">{inputHashShort}</strong>
                  </span>
                )}
                {streamHashShort && (
                  <span title={activeJob.stream_sha256 ?? undefined}>
                    stream_sha256:{" "}
                    <strong className="text-surface">{streamHashShort}</strong>
                  </span>
                )}
              </div>
              {activeJob.artifact_uri && (
                <span
                  className="max-w-[320px] truncate text-[10px] text-soft-dark"
                  title={activeJob.artifact_uri}
                >
                  artifact: {activeJob.artifact_uri}
                </span>
              )}
            </div>
          )}
        </motion.div>
      )}
      </AnimatePresence>
    </section>
  );
}
