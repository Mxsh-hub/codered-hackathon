"use client";

import { useMemo, useState } from "react";
import { TONE_BADGE_CLASSES, TONE_DOT_CLASSES } from "@/constants";
import { cn } from "@/lib";
import type { RiderRecord } from "@/types";

interface RiderOverviewTableProps {
  riders: RiderRecord[];
  searchQuery?: string;
}

type StatusFilter = "all" | RiderRecord["status"];

export function RiderOverviewTable({
  riders,
  searchQuery = "",
}: RiderOverviewTableProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredRiders = useMemo(() => {
    return riders.filter((rider) => {
      const matchesStatus =
        statusFilter === "all" || rider.status === statusFilter;
      if (!matchesStatus) return false;

      if (!normalizedQuery) return true;
      return (
        rider.riderId.toLowerCase().includes(normalizedQuery) ||
        rider.zone.toLowerCase().includes(normalizedQuery) ||
        rider.status.toLowerCase().includes(normalizedQuery) ||
        rider.assignedOrders.some((orderId) =>
          orderId.toLowerCase().includes(normalizedQuery),
        )
      );
    });
  }, [riders, statusFilter, normalizedQuery]);

  const filterOptions: StatusFilter[] = [
    "all",
    "On Route",
    "Delayed",
    "Picking Up",
    "Standby",
  ];

  return (
    <section
      aria-label="Rider overview table"
      className="rounded-[6px] border border-rule-dark bg-panel-dark p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Rider overview
            </h2>
            <span className="rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
              Simulated fleet records
            </span>
          </div>
          <p className="mt-1 text-xs text-soft-dark">
            Active courier assignments, current operational state, delivery
            progress, and continuous work-time guardrails (120m cap).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {filterOptions.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setStatusFilter(option)}
              className={cn(
                "h-8 rounded-[6px] border px-3 text-xs font-medium transition-colors",
                statusFilter === option
                  ? "border-pulse bg-pulse text-ink"
                  : "border-rule-dark bg-graphite text-soft-dark hover:border-soft-dark hover:text-surface",
              )}
            >
              {option === "all" ? "All" : option}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 overflow-x-auto rounded-[6px] border border-rule-dark bg-graphite">
        <table className="w-full min-w-[660px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-rule-dark bg-track-dark/60 text-[12px] text-soft-dark">
              <th className="px-4 py-3 font-medium">Rider ID</th>
              <th className="px-4 py-3 font-medium">Assigned orders</th>
              <th className="px-4 py-3 font-medium">Current status</th>
              <th className="px-4 py-3 font-medium">Delivery progress</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-rule-dark">
            {filteredRiders.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className="px-4 py-6 text-center text-xs text-soft-dark"
                >
                  No sample rider records match the active filter.
                </td>
              </tr>
            ) : (
              filteredRiders.map((rider) => (
                <tr
                  key={rider.riderId}
                  className="transition-colors hover:bg-panel-dark/70"
                >
                  <td className="px-4 py-3">
                    <div className="font-mono font-semibold text-surface">
                      {rider.riderId}
                    </div>
                    <div className="mt-0.5 text-[11px] text-soft-dark">
                      {rider.zone} · {rider.vehicleType}
                      {typeof rider.continuousWorkMin === "number" && (
                        <span> · {rider.continuousWorkMin}/120m work</span>
                      )}
                    </div>
                  </td>

                  <td className="px-4 py-3">
                    {rider.assignedOrders.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {rider.assignedOrders.map((orderId) => (
                          <span
                            key={orderId}
                            className="rounded-[6px] border border-rule-dark bg-panel-dark px-2 py-0.5 font-mono text-[11px] text-surface"
                          >
                            {orderId}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-soft-dark">No active batch</span>
                    )}
                  </td>

                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                        TONE_BADGE_CLASSES[rider.tone],
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          TONE_DOT_CLASSES[rider.tone],
                        )}
                      />
                      {rider.status}
                    </span>
                  </td>

                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-track-dark">
                        <div
                          style={{ width: `${rider.deliveryProgress}%` }}
                          className={cn(
                            "h-full rounded-full transition-[width] duration-500 ease-out",
                            rider.tone === "critical"
                              ? "bg-alarm"
                              : rider.tone === "warning"
                                ? "bg-pulse"
                                : rider.tone === "neutral"
                                  ? "bg-base"
                                  : "bg-ok",
                          )}
                        />
                      </div>
                      <span className="font-medium text-surface">
                        {rider.deliveryProgress}%
                      </span>
                      <span className="text-[11px] text-soft-dark">
                        ({rider.etaLabel})
                      </span>
                    </div>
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
