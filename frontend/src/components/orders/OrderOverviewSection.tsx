"use client";

import { useMemo, useState } from "react";
import { TONE_BADGE_CLASSES, TONE_DOT_CLASSES } from "@/constants";
import { cn } from "@/lib";
import type {
  OrderPipelineStage,
  OrderSampleRecord,
  OrderStageSummary,
} from "@/types";

interface OrderOverviewSectionProps {
  stages: OrderStageSummary[];
  sampleOrders: OrderSampleRecord[];
  searchQuery?: string;
}

const STAGE_SEGMENT_COLORS: Record<OrderPipelineStage, string> = {
  new: "bg-base",
  preparing: "bg-ink",
  ready: "bg-rain",
  "out-for-delivery": "bg-pulse",
  delivered: "bg-ok",
};

export function OrderOverviewSection({
  stages,
  sampleOrders,
  searchQuery = "",
}: OrderOverviewSectionProps) {
  const [selectedStage, setSelectedStage] = useState<
    OrderPipelineStage | "all"
  >("all");

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredOrders = useMemo(() => {
    return sampleOrders.filter((order) => {
      const stageMatch =
        selectedStage === "all" || order.stage === selectedStage;
      if (!stageMatch) return false;

      if (!normalizedQuery) return true;
      return (
        order.id.toLowerCase().includes(normalizedQuery) ||
        order.storeCode.toLowerCase().includes(normalizedQuery) ||
        order.zone.toLowerCase().includes(normalizedQuery) ||
        (order.riderId ?? "").toLowerCase().includes(normalizedQuery)
      );
    });
  }, [sampleOrders, selectedStage, normalizedQuery]);

  const totalOrdersCount = useMemo(
    () => stages.reduce((sum, item) => sum + item.count, 0),
    [stages],
  );

  return (
    <section
      aria-label="Order overview pipeline"
      className="rounded-[6px] border border-rule-dark bg-panel-dark p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Order overview
            </h2>
            <span className="rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
              Simulated mid-shift queue
            </span>
          </div>
          <p className="mt-1 text-xs text-soft-dark">
            Fulfillment breakdown across intake, store picking, ready-for-handoff,
            active delivery, and shift completions.
          </p>
        </div>

        {selectedStage !== "all" && (
          <button
            type="button"
            onClick={() => setSelectedStage("all")}
            className="h-8 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-xs font-medium text-surface transition-colors hover:border-soft-dark"
          >
            Show all stages
          </button>
        )}
      </div>

      {/* 5-Stage Distribution Bar (PULSE Style Guide stacked bar grammar) */}
      <div className="mt-4">
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-track-dark"
          aria-hidden="true"
        >
          {stages.map((item) => {
            const pct =
              totalOrdersCount > 0 ? (item.count / totalOrdersCount) * 100 : 0;
            return (
              <div
                key={`seg-${item.stage}`}
                style={{ width: `${Math.max(pct, 1.5)}%` }}
                className={cn(
                  "h-full border-r border-panel-dark last:border-r-0 transition-[width] duration-500 ease-out",
                  STAGE_SEGMENT_COLORS[item.stage],
                )}
              />
            );
          })}
        </div>
      </div>

      {/* 5 Pipeline Stage Cards */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {stages.map((item) => {
          const isSelected = selectedStage === item.stage;
          return (
            <button
              key={item.stage}
              type="button"
              onClick={() =>
                setSelectedStage((prev) =>
                  prev === item.stage ? "all" : item.stage,
                )
              }
              className={cn(
                "rounded-[6px] border p-3.5 text-left transition-colors",
                isSelected
                  ? "border-pulse bg-track-dark"
                  : "border-rule-dark bg-graphite hover:border-soft-dark/60",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-soft-dark">
                  {item.label}
                </span>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    TONE_DOT_CLASSES[item.tone],
                  )}
                />
              </div>

              <p className="mt-2 font-display text-2xl font-semibold leading-none text-surface">
                {item.count.toLocaleString()}
              </p>

              <div className="mt-2.5 flex items-center justify-between text-[11px] text-soft-dark">
                <span>Avg {item.avgTimeLabel}</span>
                <span>
                  {item.stage === "delivered"
                    ? "Shift total"
                    : `${item.sharePercent}% active`}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Sample Orders Feed */}
      <div className="mt-4 overflow-x-auto rounded-[6px] border border-rule-dark bg-graphite">
        <table className="w-full min-w-[600px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-rule-dark bg-track-dark/60 text-[12px] text-soft-dark">
              <th className="px-4 py-2.5 font-medium">Order ID</th>
              <th className="px-4 py-2.5 font-medium">Store</th>
              <th className="px-4 py-2.5 font-medium">Stage</th>
              <th className="px-4 py-2.5 font-medium">Items</th>
              <th className="px-4 py-2.5 font-medium">Rider</th>
              <th className="px-4 py-2.5 font-medium">Zone</th>
              <th className="px-4 py-2.5 text-right font-medium">Status / ETA</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule-dark">
            {filteredOrders.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="px-4 py-6 text-center text-xs text-soft-dark"
                >
                  No sample orders match the current filter.
                </td>
              </tr>
            ) : (
              filteredOrders.map((order) => (
                <tr
                  key={order.id}
                  className="transition-colors hover:bg-panel-dark/70"
                >
                  <td className="px-4 py-2.5 font-mono font-medium text-surface">
                    {order.id}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-soft-dark">
                    {order.storeCode}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                        TONE_BADGE_CLASSES[order.tone],
                      )}
                    >
                      {order.stageLabel}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-soft-dark">
                    {order.itemsCount} SKUs
                  </td>
                  <td className="px-4 py-2.5 font-mono text-soft-dark">
                    {order.riderId ?? "Unassigned"}
                  </td>
                  <td className="px-4 py-2.5 text-soft-dark">{order.zone}</td>
                  <td className="px-4 py-2.5 text-right font-medium text-surface">
                    {order.etaLabel}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
