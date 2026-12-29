"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowLeft,
  Bike,
  Check,
  CheckCircle2,
  Clock,
  CloudRain,
  MapPin,
  PackageCheck,
  Repeat2,
  ShoppingBag,
} from "lucide-react";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { cn } from "@/lib";
import type { PlaceOrderResult } from "@/types";
import {
  findStoreForId,
  formatInr,
  type AcceptedSwapRecord,
  type QuoteProvenanceSource,
} from "./catalog";

interface OrderConfirmationCardProps {
  order: PlaceOrderResult;
  orderSource: QuoteProvenanceSource;
  acceptedSwaps: AcceptedSwapRecord[];
  flexExtraMin: number;
  customerLabel: string;
  basketSubtotalInr: number;
  onPlaceAnother: () => void;
}

const TIMELINE_STEPS = [
  { key: "confirmed", label: "Confirmed" },
  { key: "picking", label: "Picking" },
  { key: "dispatched", label: "Dispatched" },
  { key: "delivered", label: "Delivered" },
] as const;

function resolveActiveStepIndex(status: string): number {
  const upper = status.toUpperCase();
  if (upper.includes("DELIVER")) return 3;
  if (upper.includes("DISPATCH") || upper.includes("TRANSIT") || upper.includes("ROUTE")) {
    return 2;
  }
  if (upper.includes("PICK") || upper.includes("PACK")) return 1;
  return 0;
}

export function OrderConfirmationCard({
  order,
  orderSource,
  acceptedSwaps,
  flexExtraMin,
  customerLabel,
  basketSubtotalInr,
  onPlaceAnother,
}: OrderConfirmationCardProps) {
  const prefersReduced = useReducedMotion();
  const store = findStoreForId(order.store_id);
  const sessionSuffix =
    orderSource === "live" && order.session_id && order.session_id !== "offline-preview"
      ? `?session_id=${encodeURIComponent(order.session_id)}`
      : "";

  const mergedSwaps: AcceptedSwapRecord[] = [...acceptedSwaps];
  for (const sw of order.stockout_swaps) {
    const exists = mergedSwaps.some(
      (item) =>
        item.originalSkuId === sw.original_sku_id &&
        item.substituteSkuId === sw.substitute_sku_id,
    );
    if (!exists) {
      mergedSwaps.push({
        originalSkuId: sw.original_sku_id,
        originalName: sw.original_name || sw.original_sku_id,
        substituteSkuId: sw.substitute_sku_id,
        substituteName: sw.substitute_name || sw.substitute_sku_id,
        similarity: sw.similarity ?? null,
      });
    }
  }

  const decrementedCount = Object.keys(order.sku_decrements ?? {}).length;
  const creditApplied = order.was_flex_nudged ? order.nudge_credit_inr : 0;
  const netPayable = Math.max(0, basketSubtotalInr - creditApplied);
  const activeStepIdx = resolveActiveStepIndex(order.status);
  const progressPct = (activeStepIdx / (TIMELINE_STEPS.length - 1)) * 100;

  return (
    <motion.section
      initial={prefersReduced ? { opacity: 1 } : { opacity: 0, y: 20, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={
        prefersReduced
          ? { duration: 0 }
          : { type: "spring", stiffness: 280, damping: 24 }
      }
      className="space-y-5 rounded-[18px] border border-rule-dark bg-panel-dark p-5 shadow-[0_8px_28px_rgba(25,44,38,0.08)] sm:p-6"
    >
      {/* Celebratory Status Banner */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3.5">
          <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
            {!prefersReduced && (
              <>
                <motion.span
                  aria-hidden="true"
                  initial={{ scale: 0.7, opacity: 0.75 }}
                  animate={{ scale: 1.9, opacity: 0 }}
                  transition={{ duration: 0.95, ease: [0.22, 1, 0.36, 1] }}
                  className="pointer-events-none absolute inset-0 rounded-[14px] border-2 border-ok/60"
                />
                <motion.span
                  aria-hidden="true"
                  initial={{ scale: 0.8, opacity: 0.6 }}
                  animate={{ scale: 2.35, opacity: 0 }}
                  transition={{ duration: 1.15, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
                  className="pointer-events-none absolute inset-0 rounded-[16px] border border-pulse/70"
                />
              </>
            )}
            <motion.div
              initial={prefersReduced ? false : { scale: 0, rotate: -18 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={
                prefersReduced
                  ? { duration: 0 }
                  : { type: "spring", stiffness: 360, damping: 18, delay: 0.08 }
              }
              className="relative flex h-12 w-12 items-center justify-center rounded-[14px] bg-ok text-[#F4F5F0] shadow-[0_6px_16px_rgba(113,143,112,0.35)]"
            >
              <CheckCircle2 className="h-6 w-6" />
            </motion.div>
          </div>

          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ok-text">
              {orderSource === "live" ? "Order confirmed" : "Offline order preview"}
            </p>
            <h2 className="font-display text-[26px] font-semibold leading-tight tabular-nums text-surface">
              Order #{order.order_id}
            </h2>
            <p className="mt-0.5 text-[12px] text-soft-dark">{customerLabel}</p>
          </div>
        </div>

        <div className="flex flex-col items-end gap-1.5">
          <ProvenanceBadge
            provenance={orderSource === "live" ? "live_production" : "synthetic_twin"}
            compact
          />
          {orderSource === "offline" && (
            <span className="inline-flex items-center rounded-full border border-pulse/45 bg-pulse-wash px-2 py-0.5 text-[11px] font-medium text-amber-text">
              Simulated offline order
            </span>
          )}
        </div>
      </div>

      {/* Live Order Timeline Bar */}
      <div className="rounded-[13px] border border-rule-dark bg-track-dark p-3.5">
        <div className="mb-3 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-surface">Fulfillment progress</span>
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-teal-text">
            {order.status.replaceAll("_", " ")}
          </span>
        </div>

        <div className="relative flex items-center justify-between">
          {/* Track line */}
          <div className="absolute right-4 left-4 top-3 h-1 -translate-y-1/2 rounded-full bg-mint/70" />
          <motion.div
            initial={prefersReduced ? { width: `${progressPct}%` } : { width: "0%" }}
            animate={{ width: `calc(${progressPct}% - ${progressPct > 0 ? 4 : 0}px)` }}
            transition={
              prefersReduced
                ? { duration: 0 }
                : { duration: 0.7, delay: 0.2, ease: [0.22, 1, 0.36, 1] }
            }
            className="absolute left-4 top-3 h-1 max-w-[calc(100%-2rem)] -translate-y-1/2 rounded-full bg-forest"
          />

          {TIMELINE_STEPS.map((step, idx) => {
            const done = idx < activeStepIdx;
            const active = idx === activeStepIdx;
            return (
              <div
                key={step.key}
                className="relative z-10 flex flex-col items-center gap-1.5"
              >
                <motion.div
                  initial={prefersReduced ? false : { scale: 0.6 }}
                  animate={{ scale: 1 }}
                  transition={
                    prefersReduced
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 320, damping: 20, delay: 0.14 + idx * 0.08 }
                  }
                  className={cn(
                    "relative flex h-6 w-6 items-center justify-center rounded-full border-2 transition-colors",
                    done
                      ? "border-forest bg-forest text-sidebar-ink"
                      : active
                        ? "border-forest bg-pulse text-ink shadow-[0_0_0_4px_rgba(229,173,72,0.28)]"
                        : "border-rule-dark bg-panel-dark text-muted-dark",
                  )}
                >
                  {done ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : active ? (
                    <span className="h-2 w-2 rounded-full bg-forest" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-rule-dark" />
                  )}
                </motion.div>
                <span
                  className={cn(
                    "text-[10px] font-medium whitespace-nowrap",
                    active
                      ? "font-semibold text-surface"
                      : done
                        ? "text-forest"
                        : "text-soft-dark",
                  )}
                >
                  {step.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {orderSource === "offline" && (
        <p className="rounded-[10px] border border-pulse/45 bg-pulse-wash px-3.5 py-2.5 text-[12px] text-amber-text">
          Backend gateway was unreachable when placing this order, so this is a local
          preview only — no dark-store inventory was decremented and nothing was sent to{" "}
          <code className="font-mono">/ops</code>.
        </p>
      )}

      {/* Key Delivery Metrics */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <div className="rounded-[11px] border border-rule-dark bg-track-dark p-3">
          <span className="inline-flex items-center gap-1 text-[11px] text-soft-dark">
            <MapPin className="h-3 w-3 text-teal-text" />
            Assigned store
          </span>
          <p className="mt-1 font-display text-[16px] font-semibold leading-snug text-surface">
            {store.code}
          </p>
          <p className="truncate text-[11px] text-soft-dark">
            {order.store_name || store.name}
          </p>
        </div>

        <div className="rounded-[11px] border border-rule-dark bg-track-dark p-3">
          <span className="inline-flex items-center gap-1 text-[11px] text-soft-dark">
            <Clock className="h-3 w-3 text-forest" />
            Promised SLA
          </span>
          <p className="mt-1 font-display text-[19px] font-semibold tabular-nums text-surface">
            {Math.round(order.promised_sla_min)} min
          </p>
          <p className="text-[11px] text-soft-dark">
            {order.status.replaceAll("_", " ").toLowerCase()}
          </p>
        </div>

        <div className="col-span-2 rounded-[11px] border border-rule-dark bg-track-dark p-3 sm:col-span-1">
          <span className="text-[11px] text-soft-dark">ETA &amp; 80% CI</span>
          <p className="mt-1 font-display text-[19px] font-semibold tabular-nums text-surface">
            {order.eta_point_min.toFixed(1)} min
          </p>
          <p className="font-mono text-[11px] tabular-nums text-soft-dark">
            [{order.eta_low_min.toFixed(1)}, {order.eta_high_min.toFixed(1)}] min
          </p>
        </div>
      </div>

      {/* Accepted Swap Summary */}
      {mergedSwaps.length > 0 && (
        <div className="space-y-1.5 rounded-[11px] border border-pulse/45 bg-pulse-wash/55 p-3">
          <p className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-text">
            <Repeat2 className="h-3.5 w-3.5" />
            O(1) SKU swap{mergedSwaps.length === 1 ? "" : "s"} applied ({mergedSwaps.length})
          </p>
          <ul className="space-y-1 text-[12px] text-surface">
            {mergedSwaps.map((swap) => (
              <li
                key={`${swap.originalSkuId}:${swap.substituteSkuId}`}
                className="flex flex-wrap items-center gap-1"
              >
                <span className="line-through opacity-65">{swap.originalName}</span>
                <span className="text-amber-text">→</span>
                <span className="font-semibold">{swap.substituteName}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Flex Nudge Summary */}
      {order.was_flex_nudged && order.nudge_credit_inr > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-rain/45 bg-rain-wash p-3 text-[12px]">
          <div className="flex items-start gap-2">
            <CloudRain className="mt-0.5 h-4 w-4 shrink-0 text-teal-text" />
            <div>
              <p className="font-semibold text-surface">
                Flexible slot selected
                {flexExtraMin > 0 ? ` (+${flexExtraMin} min window)` : ""}
              </p>
              <p className="text-[11px] text-teal-text">
                Helps smooth overload dispatch during rain / surge.
              </p>
            </div>
          </div>
          <span className="rounded-full bg-panel-dark px-2.5 py-1 font-mono text-[12px] font-semibold tabular-nums text-teal-text">
            -₹{formatInr(order.nudge_credit_inr)} credit
          </span>
        </div>
      )}

      {/* Failover / Inventory / Total Summary */}
      <div className="space-y-1.5 rounded-[11px] border border-rule-dark bg-track-dark px-3.5 py-3 text-[12px]">
        <div className="flex items-center justify-between">
          <span className="text-soft-dark">Basket subtotal</span>
          <span className="font-mono tabular-nums text-surface">
            ₹{formatInr(basketSubtotalInr)}
          </span>
        </div>
        {creditApplied > 0 && (
          <div className="flex items-center justify-between text-teal-text">
            <span>Flex-slot credit applied</span>
            <span className="font-mono font-semibold tabular-nums">
              -₹{formatInr(creditApplied)}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between border-t border-rule-dark pt-1.5 font-semibold text-surface">
          <span>Order total</span>
          <span className="font-display text-[18px] tabular-nums">
            ₹{formatInr(netPayable)}
          </span>
        </div>
        {(orderSource === "live" || order.was_failover) && (
          <p className="pt-1 font-mono text-[11px] text-soft-dark">
            {orderSource === "live"
              ? `Session ${order.session_id.slice(0, 10)}${decrementedCount > 0 ? ` · ${decrementedCount} SKU${decrementedCount === 1 ? "" : "s"} decremented` : ""}`
              : ""}
            {order.was_failover ? " · Failover store routing" : ""}
          </p>
        )}
      </div>

      {/* Actions */}
      <div className="space-y-2.5 pt-1">
        <motion.button
          type="button"
          whileHover={prefersReduced ? undefined : { y: -1 }}
          whileTap={prefersReduced ? undefined : { scale: 0.985 }}
          onClick={onPlaceAnother}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-[11px] bg-forest px-4 text-[14px] font-semibold text-sidebar-ink shadow-[0_4px_12px_rgba(32,45,41,0.18)] transition-opacity hover:opacity-95"
        >
          <ShoppingBag className="h-4 w-4 text-pulse" />
          Place another order
        </motion.button>

        <div className="grid grid-cols-3 gap-2">
          <Link
            href="/ops"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] border border-rule-dark bg-track-dark px-2 text-[12px] font-medium text-surface transition-colors hover:border-forest hover:bg-mint/35"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-soft-dark" />
            /ops
          </Link>
          <Link
            href={`/picker${sessionSuffix}`}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] border border-rule-dark bg-track-dark px-2 text-[12px] font-medium text-surface transition-colors hover:border-forest hover:bg-mint/35"
          >
            <PackageCheck className="h-3.5 w-3.5 text-amber-text" />
            /picker
          </Link>
          <Link
            href={`/rider${sessionSuffix}`}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] border border-rule-dark bg-track-dark px-2 text-[12px] font-medium text-surface transition-colors hover:border-forest hover:bg-mint/35"
          >
            <Bike className="h-3.5 w-3.5 text-teal-text" />
            /rider
          </Link>
        </div>
      </div>
    </motion.section>
  );
}
