"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Calculator, Leaf, RotateCcw, Server } from "lucide-react";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { cn } from "@/lib";
import type { DataProvenance } from "@/lib/provenance";
import { pulseApi } from "@/services/api";
import type { EconomicsProvenanceKey } from "@/types";

export type EconomicsProvenance =
  | "Synthetic Benchmark"
  | "Uploaded Replay"
  | "Live";

export interface CfoEconomicsAssumptions {
  realized_capture_pct: number;
  aov_inr: number;
  sla_penalty_inr: number;
  rider_hourly_cost_inr: number;
  fuel_cost_per_km_inr: number;
  co2_kg_per_km: number;
  orders_per_store_per_day: number;
  stores_count: number;
  currency_code?: string;
}

export interface CfoObservedDeltas {
  /** Baseline vs Rapid Flow per-order costs. */
  baselineCostPerOrderInr?: number;
  rapidFlowCostPerOrderInr?: number;
  /** Baseline vs Rapid Flow km per order. */
  baselineKmPerOrder?: number;
  rapidFlowKmPerOrder?: number;
  /** Baseline vs Rapid Flow SLA %. */
  baselineSlaPct?: number;
  rapidFlowSlaPct?: number;
  /** Baseline vs Rapid Flow cancel rate %. */
  baselineCancelRatePct?: number;
  rapidFlowCancelRatePct?: number;
  /** Optional description of the source dataset. */
  sourceLabel?: string;
}

export interface CfoEconomicsResult {
  monthly_per_store_lift_inr: number;
  annual_per_store_lift_inr: number;
  monthly_network_lift_inr: number;
  annual_network_lift_inr: number;
  dead_km_saved_per_store_month: number;
  dead_km_saved_network_month: number;
  co2_saved_kg_per_store_month: number;
  co2_saved_kg_network_month: number;
  co2_saved_kg_network_year: number;
  cost_savings_per_store_month_inr: number;
  sla_penalty_saved_per_store_month_inr: number;
  cancel_recovery_per_store_month_inr: number;
  repricing_note?: string;
  engine_source: "backend" | "local-mirror";
}

export const DEFAULT_CFO_ASSUMPTIONS: CfoEconomicsAssumptions = {
  realized_capture_pct: 65,
  aov_inr: 380,
  sla_penalty_inr: 15,
  rider_hourly_cost_inr: 100,
  fuel_cost_per_km_inr: 4.5,
  co2_kg_per_km: 0.082,
  orders_per_store_per_day: 1200,
  stores_count: 5,
  currency_code: "INR",
};

const RF_EASE = [0.22, 1, 0.36, 1] as const;

const STORE_COUNT_PRESETS = [5, 10, 50, 200, 1000] as const;

const PROVENANCE_API_KEY: Record<EconomicsProvenance, EconomicsProvenanceKey> = {
  "Synthetic Benchmark": "synthetic_benchmark",
  "Uploaded Replay": "uploaded_replay",
  Live: "live",
};

const PROVENANCE_BADGE_MAP: Record<EconomicsProvenance, DataProvenance> = {
  "Synthetic Benchmark": "synthetic_twin",
  "Uploaded Replay": "byo_replay",
  Live: "live_production",
};

const BASE_FUEL_COST_PER_KM_INR = 4.5;

function readRespNum(
  rec: Record<string, unknown>,
  keys: string[],
  fallback = 0,
): number {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return fallback;
}

function computeLocalCfoEconomics(
  a: CfoEconomicsAssumptions,
  d: CfoObservedDeltas,
): CfoEconomicsResult {
  const capture = Math.max(0, Math.min(1, a.realized_capture_pct / 100));
  const monthlyOrdersPerStore = Math.round(
    Math.max(0, a.orders_per_store_per_day) * 30,
  );
  const stores = Math.max(1, Math.round(a.stores_count));

  const baseCost = d.baselineCostPerOrderInr ?? 54.5;
  const rfCost = d.rapidFlowCostPerOrderInr ?? 52.0;
  const kmDelta = (d.baselineKmPerOrder ?? 2.3) - (d.rapidFlowKmPerOrder ?? 1.95);
  const fuelRepriceDelta = kmDelta * (a.fuel_cost_per_km_inr - BASE_FUEL_COST_PER_KM_INR);
  const rawOpCostSavings = baseCost - rfCost + fuelRepriceDelta;

  const slaSavedFraction =
    ((d.rapidFlowSlaPct ?? 72) - (d.baselineSlaPct ?? 54)) / 100;
  const cancelSavedFraction =
    ((d.baselineCancelRatePct ?? 1.2) - (d.rapidFlowCancelRatePct ?? 0)) / 100;

  const grossMarginRate = 0.22;
  const costSavingsPerStore =
    monthlyOrdersPerStore * rawOpCostSavings * capture;
  const slaPenaltySavedPerStore =
    monthlyOrdersPerStore * slaSavedFraction * a.sla_penalty_inr * capture;
  const cancelRecoveryPerStore =
    monthlyOrdersPerStore *
    cancelSavedFraction *
    a.aov_inr *
    grossMarginRate *
    capture;

  const monthlyPerStore =
    costSavingsPerStore + slaPenaltySavedPerStore + cancelRecoveryPerStore;
  const deadKmPerStore = monthlyOrdersPerStore * kmDelta * capture;
  const co2PerStore = deadKmPerStore * a.co2_kg_per_km;
  const co2NetworkMonth = co2PerStore * stores;

  return {
    monthly_per_store_lift_inr: monthlyPerStore,
    annual_per_store_lift_inr: monthlyPerStore * 12,
    monthly_network_lift_inr: monthlyPerStore * stores,
    annual_network_lift_inr: monthlyPerStore * stores * 12,
    dead_km_saved_per_store_month: deadKmPerStore,
    dead_km_saved_network_month: deadKmPerStore * stores,
    co2_saved_kg_per_store_month: co2PerStore,
    co2_saved_kg_network_month: co2NetworkMonth,
    co2_saved_kg_network_year: co2NetworkMonth * 12,
    cost_savings_per_store_month_inr: costSavingsPerStore,
    sla_penalty_saved_per_store_month_inr: slaPenaltySavedPerStore,
    cancel_recovery_per_store_month_inr: cancelRecoveryPerStore,
    engine_source: "local-mirror",
  };
}

function formatInr(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1_00_00_000) {
    return `${sign}₹${(abs / 1_00_00_000).toFixed(2)} Cr`;
  }
  if (abs >= 1_00_000) {
    return `${sign}₹${(abs / 1_00_000).toFixed(2)} L`;
  }
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

function formatCo2Annual(kgPerYear: number): string {
  const abs = Math.abs(kgPerYear);
  const sign = kgPerYear < 0 ? "-" : "";
  if (abs >= 1_000) {
    const tonnes = abs / 1_000;
    const digits = tonnes >= 100 ? 1 : 2;
    return `${sign}${tonnes.toLocaleString("en-IN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })} t/yr`;
  }
  return `${sign}${Math.round(abs).toLocaleString("en-IN")} kg/yr`;
}

interface CfoUnitEconomicsCardProps {
  provenance: EconomicsProvenance;
  deltas: CfoObservedDeltas;
  backendConnected?: boolean;
  compact?: boolean;
}

export function CfoUnitEconomicsCard({
  provenance,
  deltas,
  backendConnected = false,
  compact = false,
}: CfoUnitEconomicsCardProps) {
  const [assumptions, setAssumptions] = useState<CfoEconomicsAssumptions>(
    DEFAULT_CFO_ASSUMPTIONS,
  );
  const [remoteResult, setRemoteResult] = useState<CfoEconomicsResult | null>(
    null,
  );
  const [remoteBusy, setRemoteBusy] = useState(false);

  const localResult = useMemo(
    () => computeLocalCfoEconomics(assumptions, deltas),
    [assumptions, deltas],
  );

  useEffect(() => {
    if (!backendConnected) {
      setRemoteResult(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setRemoteBusy(true);
      void pulseApi
        .calculateUnitEconomics({
          assumptions,
          baseline_cost_per_order_inr: deltas.baselineCostPerOrderInr ?? 54.5,
          rapid_flow_cost_per_order_inr: deltas.rapidFlowCostPerOrderInr ?? 52.0,
          baseline_km_per_order: deltas.baselineKmPerOrder ?? 2.3,
          rapid_flow_km_per_order: deltas.rapidFlowKmPerOrder ?? 1.95,
          baseline_sla_pct: deltas.baselineSlaPct ?? 54.0,
          rapid_flow_sla_pct: deltas.rapidFlowSlaPct ?? 72.0,
          baseline_cancel_rate_pct: deltas.baselineCancelRatePct ?? 1.2,
          rapid_flow_cancel_rate_pct: deltas.rapidFlowCancelRatePct ?? 0.0,
          provenance: PROVENANCE_API_KEY[provenance],
        })
        .then((res) => {
          if (cancelled) return;
          const rec = res as Record<string, unknown>;
          const stores = Math.max(1, Math.round(assumptions.stores_count));
          const deadKmPerStore = readRespNum(
            rec,
            ["dead_km_saved_per_store_month"],
            localResult.dead_km_saved_per_store_month,
          );
          const deadKmNetwork = readRespNum(
            rec,
            ["dead_km_saved_network_month"],
            deadKmPerStore * stores,
          );
          const co2PerStore = readRespNum(
            rec,
            ["co2_kg_saved_per_store_month"],
            localResult.co2_saved_kg_per_store_month,
          );
          const co2Network = readRespNum(
            rec,
            ["co2_kg_saved_network_month"],
            co2PerStore * stores,
          );
          const co2NetworkYear = readRespNum(
            rec,
            ["co2_kg_saved_network_year"],
            co2Network * 12,
          );
          const monthlyPerStore = readRespNum(
            rec,
            [
              "monthly_lift_per_store_inr",
              "monthly_per_store_total_lift_inr",
              "per_store_monthly_lift_inr",
              "monthly_per_store_lift_inr",
            ],
            localResult.monthly_per_store_lift_inr,
          );
          const annualPerStore = readRespNum(
            rec,
            [
              "annual_lift_per_store_inr",
              "annual_per_store_total_lift_inr",
              "per_store_annual_lift_inr",
              "annual_per_store_lift_inr",
            ],
            monthlyPerStore * 12,
          );
          setRemoteResult({
            monthly_per_store_lift_inr: monthlyPerStore,
            annual_per_store_lift_inr: annualPerStore,
            monthly_network_lift_inr: readRespNum(
              rec,
              [
                "monthly_lift_network_inr",
                "monthly_network_total_lift_inr",
                "network_monthly_lift_inr",
                "monthly_network_lift_inr",
              ],
              monthlyPerStore * stores,
            ),
            annual_network_lift_inr: readRespNum(
              rec,
              [
                "annual_lift_network_inr",
                "annual_network_total_lift_inr",
                "network_annual_lift_inr",
                "annual_network_lift_inr",
              ],
              annualPerStore * stores,
            ),
            dead_km_saved_per_store_month: deadKmPerStore,
            dead_km_saved_network_month: deadKmNetwork,
            co2_saved_kg_per_store_month: co2PerStore,
            co2_saved_kg_network_month: co2Network,
            co2_saved_kg_network_year: co2NetworkYear,
            cost_savings_per_store_month_inr: readRespNum(
              rec,
              [
                "monthly_cost_savings_per_store_inr",
                "monthly_per_store_cost_savings_inr",
                "per_store_monthly_cost_savings_inr",
              ],
              localResult.cost_savings_per_store_month_inr,
            ),
            sla_penalty_saved_per_store_month_inr: readRespNum(
              rec,
              [
                "monthly_sla_penalty_saved_per_store_inr",
                "monthly_per_store_sla_penalty_avoided_inr",
                "per_store_monthly_sla_penalty_avoided_inr",
              ],
              localResult.sla_penalty_saved_per_store_month_inr,
            ),
            cancel_recovery_per_store_month_inr: readRespNum(
              rec,
              [
                "monthly_recovered_margin_per_store_inr",
                "monthly_per_store_recovered_margin_inr",
                "per_store_monthly_recovered_margin_inr",
              ],
              localResult.cancel_recovery_per_store_month_inr,
            ),
            repricing_note:
              typeof rec.repricing_note === "string" && rec.repricing_note
                ? rec.repricing_note
                : undefined,
            engine_source: "backend",
          });
        })
        .catch(() => {
          if (!cancelled) setRemoteResult(null);
        })
        .finally(() => {
          if (!cancelled) setRemoteBusy(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    assumptions,
    backendConnected,
    deltas.baselineCancelRatePct,
    deltas.baselineCostPerOrderInr,
    deltas.baselineKmPerOrder,
    deltas.baselineSlaPct,
    deltas.rapidFlowCancelRatePct,
    deltas.rapidFlowCostPerOrderInr,
    deltas.rapidFlowKmPerOrder,
    deltas.rapidFlowSlaPct,
    localResult.cancel_recovery_per_store_month_inr,
    localResult.co2_saved_kg_per_store_month,
    localResult.cost_savings_per_store_month_inr,
    localResult.dead_km_saved_per_store_month,
    localResult.monthly_per_store_lift_inr,
    localResult.sla_penalty_saved_per_store_month_inr,
    provenance,
  ]);

  const result = remoteResult ?? localResult;

  const updateField = <K extends keyof CfoEconomicsAssumptions>(
    key: K,
    value: number,
  ) => {
    setAssumptions((prev) => ({
      ...prev,
      [key]: Number.isFinite(value) ? value : prev[key],
    }));
  };

  return (
    <section
      aria-label="Editable CFO Unit Economics P&L Card"
      className={cn(
        "space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
        compact ? "p-4" : "p-5",
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-3">
        <div className="flex items-start gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-forest text-pulse">
            <Calculator className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-[16px] font-semibold text-surface">
                CFO P&amp;L &amp; sustainability model
              </h3>
              <ProvenanceBadge
                provenance={PROVENANCE_BADGE_MAP[provenance]}
                compact={compact}
              />
              <span className="inline-flex items-center gap-1 rounded-full border border-rule-dark bg-track-dark px-2 py-0.5 text-[10px] font-medium text-soft-dark">
                <Server className="h-2.5 w-2.5" />
                {result.engine_source === "backend"
                  ? "Python unit_economics"
                  : remoteBusy
                    ? "Syncing..."
                    : "Local mirror"}
              </span>
            </div>
            <p className="mt-0.5 text-[12px] text-soft-dark">
              {deltas.sourceLabel ??
                "Haircut simulation savings with your own CFO capture %, AOV, SLA penalty, and fleet assumptions."}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setAssumptions(DEFAULT_CFO_ASSUMPTIONS)}
          className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-soft-dark hover:border-forest hover:text-surface"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset defaults
        </button>
      </div>

      {/* Headline Impact Tiles */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: 0, ease: RF_EASE }}
          whileHover={{ y: -2 }}
          className="relative overflow-hidden rounded-[12px] border border-[#2c4038] bg-surface p-3.5 text-sidebar-ink shadow-[0_4px_14px_rgba(25,44,38,0.14)]"
        >
          <span
            className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-pulse via-pulse/70 to-transparent"
            aria-hidden="true"
          />
          <p className="text-[11px] font-medium text-[#a8bab1]">
            Net lift / store / month
          </p>
          <p className="mt-1.5 font-display text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-pulse">
            {formatInr(result.monthly_per_store_lift_inr)}
          </p>
          <p className="mt-1.5 text-[11px] tabular-nums text-[#a8bab1]">
            {formatInr(result.annual_per_store_lift_inr)} / store / year
          </p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: 0.04, ease: RF_EASE }}
          whileHover={{ y: -2 }}
          className="relative overflow-hidden rounded-[12px] border border-rule-dark bg-mint/70 p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_18px_rgba(25,44,38,0.07)]"
        >
          <span
            className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-forest via-forest/50 to-transparent"
            aria-hidden="true"
          />
          <p className="text-[11px] font-medium text-soft-dark">
            Annualized network ({assumptions.stores_count} stores)
          </p>
          <p className="mt-1.5 font-display text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-surface">
            {formatInr(result.annual_network_lift_inr)}
          </p>
          <p className="mt-1.5 text-[11px] tabular-nums text-soft-dark">
            {formatInr(result.monthly_network_lift_inr)} / month ·{" "}
            {assumptions.realized_capture_pct}% capture haircut
          </p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: 0.08, ease: RF_EASE }}
          whileHover={{ y: -2 }}
          className="relative overflow-hidden rounded-[12px] border border-rain/30 bg-track-dark p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_18px_rgba(71,125,133,0.1)]"
        >
          <span
            className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-rain via-rain/60 to-transparent"
            aria-hidden="true"
          />
          <p className="text-[11px] font-medium text-soft-dark">
            Dead-km saved / month
          </p>
          <p className="mt-1.5 font-display text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-teal-text">
            {Math.round(result.dead_km_saved_network_month).toLocaleString("en-IN")} km
          </p>
          <p className="mt-1.5 text-[11px] tabular-nums text-soft-dark">
            {Math.round(result.dead_km_saved_per_store_month).toLocaleString("en-IN")} km / store / mo
          </p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: 0.12, ease: RF_EASE }}
          whileHover={{ y: -2 }}
          className="relative overflow-hidden rounded-[12px] border border-ok/35 bg-ok-wash/65 p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_8px_18px_rgba(25,44,38,0.07)]"
        >
          <span
            className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-ok via-ok/60 to-transparent"
            aria-hidden="true"
          />
          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-ok-text">
            <Leaf className="h-3 w-3" />
            CO₂ avoided / month
          </p>
          <p className="mt-1.5 font-display text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-ok-text">
            {Math.round(result.co2_saved_kg_network_month).toLocaleString("en-IN")} kg
          </p>
          <p className="mt-1.5 text-[11px] tabular-nums text-ok-text/80">
            {formatCo2Annual(result.co2_saved_kg_network_year)} ·{" "}
            {Math.round(result.co2_saved_kg_per_store_month).toLocaleString("en-IN")} kg / store / mo
          </p>
        </motion.div>
      </div>

      {/* Editable Inputs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="col-span-2 rounded-[10px] border border-rule-dark bg-track-dark p-3 sm:col-span-2">
          <div className="flex items-center justify-between text-[12px]">
            <label
              htmlFor="cfo-capture-pct"
              className="font-medium text-surface"
            >
              Realized capture % (honesty haircut)
            </label>
            <span className="font-mono font-semibold tabular-nums text-amber-text">
              {assumptions.realized_capture_pct}%
            </span>
          </div>
          <input
            id="cfo-capture-pct"
            type="range"
            min={10}
            max={100}
            step={5}
            value={assumptions.realized_capture_pct}
            onChange={(e) =>
              updateField("realized_capture_pct", Number(e.target.value))
            }
            className="mt-2 w-full accent-pulse"
          />
          <p className="mt-1 text-[10px] text-soft-dark">
            Conservatively discounts modeled savings for real-world ops friction.
          </p>
        </div>

        <label className="block rounded-[10px] border border-rule-dark bg-track-dark p-2.5">
          <span className="block text-[11px] font-medium text-soft-dark">
            AOV (₹)
          </span>
          <input
            type="number"
            min={50}
            max={5000}
            step={10}
            value={assumptions.aov_inr}
            onChange={(e) => updateField("aov_inr", Number(e.target.value))}
            className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[13px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
          />
        </label>

        <label className="block rounded-[10px] border border-rule-dark bg-track-dark p-2.5">
          <span className="block text-[11px] font-medium text-soft-dark">
            SLA penalty (₹/late)
          </span>
          <input
            type="number"
            min={0}
            max={250}
            step={5}
            value={assumptions.sla_penalty_inr}
            onChange={(e) =>
              updateField("sla_penalty_inr", Number(e.target.value))
            }
            className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[13px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
          />
        </label>

        <label className="block rounded-[10px] border border-rule-dark bg-track-dark p-2.5">
          <span className="block text-[11px] font-medium text-soft-dark">
            Rider cost (₹/hr)
          </span>
          <input
            type="number"
            min={30}
            max={500}
            step={5}
            value={assumptions.rider_hourly_cost_inr}
            onChange={(e) =>
              updateField("rider_hourly_cost_inr", Number(e.target.value))
            }
            className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[13px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
          />
        </label>

        <label className="block rounded-[10px] border border-rule-dark bg-track-dark p-2.5">
          <span className="block text-[11px] font-medium text-soft-dark">
            Fuel cost (₹/km)
          </span>
          <input
            type="number"
            min={0}
            max={30}
            step={0.5}
            value={assumptions.fuel_cost_per_km_inr}
            onChange={(e) =>
              updateField("fuel_cost_per_km_inr", Number(e.target.value))
            }
            className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[13px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
          />
        </label>

        <label className="block rounded-[10px] border border-rule-dark bg-track-dark p-2.5">
          <span className="block text-[11px] font-medium text-soft-dark">
            CO₂ (kg/km)
          </span>
          <input
            type="number"
            min={0}
            max={0.5}
            step={0.005}
            value={assumptions.co2_kg_per_km}
            onChange={(e) =>
              updateField("co2_kg_per_km", Number(e.target.value))
            }
            className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[13px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
          />
        </label>

        <label className="block rounded-[10px] border border-rule-dark bg-track-dark p-2.5">
          <span className="block text-[11px] font-medium text-soft-dark">
            Orders / store / day
          </span>
          <input
            type="number"
            min={50}
            max={10000}
            step={50}
            value={assumptions.orders_per_store_per_day}
            onChange={(e) =>
              updateField("orders_per_store_per_day", Number(e.target.value))
            }
            className="mt-1 h-8 w-full rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-[13px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
          />
        </label>

        <div className="col-span-2 rounded-[10px] border border-rule-dark bg-track-dark p-3 sm:col-span-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <label
              htmlFor="cfo-stores-slider"
              className="font-medium text-surface"
            >
              Dark-store fleet ROI scale
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {STORE_COUNT_PRESETS.map((preset) => {
                const isActive = Math.round(assumptions.stores_count) === preset;
                return (
                  <motion.button
                    key={preset}
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => updateField("stores_count", preset)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums transition-colors",
                      isActive
                        ? "border-forest bg-forest text-sidebar-ink shadow-[0_2px_6px_rgba(32,45,41,0.18)]"
                        : "border-rule-dark bg-panel-dark text-soft-dark hover:border-forest hover:text-surface",
                    )}
                  >
                    {preset.toLocaleString("en-IN")}
                  </motion.button>
                );
              })}
              <input
                aria-label="Dark stores count"
                type="number"
                min={1}
                max={2000}
                step={1}
                value={assumptions.stores_count}
                onChange={(e) =>
                  updateField(
                    "stores_count",
                    Math.max(1, Math.min(2000, Number(e.target.value))),
                  )
                }
                className="ml-1 h-7 w-20 rounded-[6px] border border-rule-dark bg-panel-dark px-2 text-right font-mono text-[12px] font-semibold tabular-nums text-surface focus:border-forest focus:outline-none"
              />
            </div>
          </div>
          <input
            id="cfo-stores-slider"
            type="range"
            min={10}
            max={1000}
            step={10}
            value={Math.min(1000, Math.max(10, assumptions.stores_count))}
            onChange={(e) =>
              updateField("stores_count", Number(e.target.value))
            }
            className="mt-2.5 w-full accent-forest"
          />
          <div className="mt-1 flex items-center justify-between text-[10px] text-soft-dark">
            <span>10 stores</span>
            <span>
              Modeling{" "}
              <strong className="font-mono tabular-nums text-surface">
                {Math.round(assumptions.stores_count).toLocaleString("en-IN")}
              </strong>{" "}
              dark {Math.round(assumptions.stores_count) === 1 ? "store" : "stores"}
            </span>
            <span>1,000 stores</span>
          </div>
        </div>
      </div>

      {/* Per-Store Monthly Breakdown Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-rule-dark bg-track-dark/70 px-3.5 py-2 text-[12px]">
        <span className="text-soft-dark">
          Per-store/mo breakdown:{" "}
          <strong className="text-surface">
            {formatInr(result.cost_savings_per_store_month_inr)}
          </strong>{" "}
          op-cost delta ·{" "}
          <strong className="text-surface">
            {formatInr(result.sla_penalty_saved_per_store_month_inr)}
          </strong>{" "}
          SLA penalties avoided ·{" "}
          <strong className="text-surface">
            {formatInr(result.cancel_recovery_per_store_month_inr)}
          </strong>{" "}
          recovered margin
        </span>
        {result.repricing_note && (
          <span className="text-[11px] text-soft-dark">
            {result.repricing_note}
          </span>
        )}
      </div>
    </section>
  );
}
