"use client";

import { useState } from "react";
import { cn } from "@/lib";
import type { OperationalAlert } from "@/types";

interface AlertsPanelProps {
  alerts: OperationalAlert[];
  searchQuery?: string;
  acknowledgedIds?: string[];
  onToggleAcknowledge?: (id: string) => void;
}

export function AlertsPanel({
  alerts,
  searchQuery = "",
  acknowledgedIds: controlledAcknowledgedIds,
  onToggleAcknowledge,
}: AlertsPanelProps) {
  const [internalAcknowledgedIds, setInternalAcknowledgedIds] = useState<
    string[]
  >([]);
  const acknowledgedIds = controlledAcknowledgedIds ?? internalAcknowledgedIds;
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const visibleAlerts = alerts.filter((alert) => {
    if (!normalizedQuery) return true;
    return (
      alert.title.toLowerCase().includes(normalizedQuery) ||
      alert.description.toLowerCase().includes(normalizedQuery) ||
      alert.targetRef.toLowerCase().includes(normalizedQuery)
    );
  });

  const toggleAcknowledge = (id: string) => {
    if (onToggleAcknowledge) {
      onToggleAcknowledge(id);
      return;
    }
    setInternalAcknowledgedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const activeCount = alerts.length - acknowledgedIds.length;

  return (
    <section
      aria-label="Operational alerts"
      className="flex h-full flex-col rounded-[6px] border border-rule-dark bg-panel-dark p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Alerts feed
            </h2>
            <span className="rounded-full bg-alarm-wash px-2.5 py-0.5 text-xs font-medium text-alarm">
              {activeCount} active
            </span>
          </div>
          <p className="mt-1 text-xs text-soft-dark">
            Illustrative store volume, SLA delay, and stock-buffer warnings.
          </p>
        </div>
      </div>

      {/* Flat daylight surface list matching PULSE Style Guide alert feed */}
      <div className="mt-4 flex-1 divide-y divide-rule-dark rounded-[6px] border border-rule-dark bg-panel-dark text-surface">
        {visibleAlerts.length === 0 ? (
          <div className="p-6 text-center text-xs text-soft-dark">
            No alerts match your current search filter.
          </div>
        ) : (
          visibleAlerts.map((alert) => {
            const isCritical = alert.severity === "critical";
            const isAck = acknowledgedIds.includes(alert.id);

            return (
              <article
                key={alert.id}
                className={cn(
                  "flex gap-3 p-4 transition-opacity",
                  isAck ? "opacity-55" : "opacity-100",
                )}
              >
                <span
                  className={cn(
                    "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                    isAck
                      ? "bg-base"
                      : isCritical
                        ? "bg-alarm"
                        : "bg-pulse",
                  )}
                  aria-hidden="true"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] text-soft-dark">
                      {alert.timestampLabel} · {alert.targetRef}
                    </span>

                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[11px] font-medium",
                        isCritical
                          ? "bg-alarm-wash text-alarm-text"
                          : "bg-pulse-wash text-amber-text",
                      )}
                    >
                      {isCritical ? "Critical" : "Warning"}
                    </span>
                  </div>

                  <h3 className="mt-1 font-display text-sm font-semibold text-surface">
                    {alert.title}
                  </h3>
                  <p className="mt-1 text-[13px] leading-snug text-soft-dark">
                    {alert.description}
                  </p>

                  <div className="mt-3 flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => toggleAcknowledge(alert.id)}
                      className={cn(
                        "h-8 rounded-[6px] border px-3 text-xs font-medium transition-colors",
                        isAck
                          ? "border-rule-dark bg-track-dark text-surface hover:border-surface"
                          : isCritical
                            ? "border-alarm bg-alarm text-sidebar-ink hover:bg-surface hover:border-surface"
                            : "border-rule-dark bg-panel-dark text-surface hover:bg-track-dark",
                      )}
                    >
                      {isAck ? "Reopen" : alert.actionLabel}
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
