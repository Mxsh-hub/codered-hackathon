"use client";

import { useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { ArrowRight, Repeat2, Sparkles, Trash2, X } from "lucide-react";
import type { StockoutSwapItem } from "@/types";

interface SkuSwapModalProps {
  open: boolean;
  swaps: StockoutSwapItem[];
  storeName: string;
  onAcceptSwap: (swap: StockoutSwapItem) => void;
  onAcceptAll: (swaps: StockoutSwapItem[]) => void;
  onRemoveItem: (originalSkuId: string) => void;
  onClose: () => void;
}

export function SkuSwapModal({
  open,
  swaps,
  storeName,
  onAcceptSwap,
  onAcceptAll,
  onRemoveItem,
  onClose,
}: SkuSwapModalProps) {
  const prefersReduced = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const visible = open && swaps.length > 0;

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="sku-swap-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={prefersReduced ? { duration: 0 } : { duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-forest/55 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sku-swap-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            key="sku-swap-panel"
            initial={
              prefersReduced
                ? { opacity: 1 }
                : { opacity: 0, scale: 0.93, y: 20 }
            }
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={
              prefersReduced
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.95, y: 14 }
            }
            transition={
              prefersReduced
                ? { duration: 0 }
                : { type: "spring", stiffness: 320, damping: 26 }
            }
            className="w-full max-w-lg overflow-hidden rounded-t-[20px] border border-rule-dark bg-panel-dark shadow-[0_24px_56px_rgba(25,44,38,0.28)] sm:rounded-[18px]"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-rule-dark bg-gradient-to-r from-pulse-wash/80 via-pulse-wash/55 to-panel-dark px-5 py-4">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-pulse text-ink shadow-[0_4px_12px_rgba(229,173,72,0.35)]">
                  <Repeat2 className="h-5 w-5" />
                </div>
                <div>
                  <h2
                    id="sku-swap-modal-title"
                    className="font-display text-[18px] font-semibold leading-tight text-surface"
                  >
                    O(1) SKU Swap Suggested
                  </h2>
                  <p className="mt-0.5 text-[12px] text-amber-text">
                    {swaps.length} item{swaps.length === 1 ? " is" : "s are"} out of stock at{" "}
                    <strong className="font-semibold">{storeName}</strong>. Swap or remove to re-quote instantly.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close substitution modal"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-panel-dark text-soft-dark transition-colors hover:border-surface hover:text-surface"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Swap Rows */}
            <ul className="max-h-[56vh] space-y-3 overflow-y-auto p-4 sm:p-5">
              {swaps.map((swap, idx) => {
                const matchPct =
                  typeof swap.similarity === "number" && Number.isFinite(swap.similarity)
                    ? Math.round(swap.similarity <= 1 ? swap.similarity * 100 : swap.similarity)
                    : null;
                return (
                  <motion.li
                    key={`${swap.original_sku_id}:${swap.substitute_sku_id}`}
                    initial={prefersReduced ? false : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={
                      prefersReduced
                        ? { duration: 0 }
                        : { delay: Math.min(idx * 0.06, 0.24), duration: 0.25 }
                    }
                    className="space-y-3 rounded-[14px] border border-rule-dark bg-track-dark p-3.5 transition-colors hover:border-pulse/65"
                  >
                    <div className="flex items-stretch gap-2">
                      <div className="min-w-0 flex-1 rounded-[10px] border border-alarm/35 bg-alarm-wash/65 px-3 py-2.5">
                        <span className="block text-[10px] font-semibold uppercase tracking-[0.05em] text-alarm-text">
                          Out of stock
                        </span>
                        <p className="mt-0.5 truncate text-[12px] font-semibold text-surface">
                          {swap.original_name || swap.original_sku_id}
                        </p>
                        <p className="truncate font-mono text-[10px] text-soft-dark">
                          {swap.original_sku_id}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center justify-center">
                        <span className="flex h-7 w-7 items-center justify-center rounded-full border border-pulse/55 bg-pulse-wash text-amber-text shadow-xs">
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      </div>

                      <div className="min-w-0 flex-1 rounded-[10px] border border-ok/45 bg-ok-wash/80 px-3 py-2.5 ring-1 ring-ok/20">
                        <span className="flex items-center justify-between gap-1 text-[10px] font-semibold uppercase tracking-[0.05em] text-ok-text">
                          <span className="inline-flex items-center gap-1">
                            <Sparkles className="h-2.5 w-2.5" />
                            Substitute
                          </span>
                          {matchPct !== null && (
                            <span className="rounded-full bg-panel-dark px-1.5 py-px text-[10px] font-bold tabular-nums text-ok-text">
                              {matchPct}%
                            </span>
                          )}
                        </span>
                        <p className="mt-0.5 truncate text-[12px] font-semibold text-surface">
                          {swap.substitute_name || swap.substitute_sku_id}
                        </p>
                        <p className="truncate font-mono text-[10px] text-soft-dark">
                          {swap.substitute_price_inr != null ? `₹${swap.substitute_price_inr} each` : swap.substitute_sku_id}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <motion.button
                        type="button"
                        whileTap={prefersReduced ? undefined : { scale: 0.97 }}
                        onClick={() => onAcceptSwap(swap)}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] bg-forest px-3 text-[12px] font-semibold text-sidebar-ink shadow-xs transition-opacity hover:opacity-95"
                      >
                        <Repeat2 className="h-3.5 w-3.5 text-pulse" />
                        Accept swap
                      </motion.button>
                      <motion.button
                        type="button"
                        whileTap={prefersReduced ? undefined : { scale: 0.97 }}
                        onClick={() => onRemoveItem(swap.original_sku_id)}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[10px] border border-rule-dark bg-panel-dark px-3 text-[12px] font-medium text-alarm-text transition-colors hover:border-alarm hover:bg-alarm-wash"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove item
                      </motion.button>
                    </div>
                  </motion.li>
                );
              })}
            </ul>

            {/* Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-rule-dark bg-track-dark px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-[9px] px-3 text-[12px] font-medium text-soft-dark transition-colors hover:bg-panel-dark hover:text-surface"
              >
                Decide later
              </button>
              {swaps.length > 1 && (
                <motion.button
                  type="button"
                  whileTap={prefersReduced ? undefined : { scale: 0.97 }}
                  onClick={() => onAcceptAll(swaps)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-pulse px-4 text-[12px] font-semibold text-ink shadow-[0_4px_14px_rgba(229,173,72,0.35)] transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
                >
                  <Repeat2 className="h-3.5 w-3.5" />
                  Accept all ({swaps.length})
                </motion.button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
