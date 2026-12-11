"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Compass,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { usePulseOps } from "@/stores/PulseOpsContext";

type IncidentFilter =
  | "ALL"
  | "Active"
  | "Acknowledged"
  | "Critical"
  | "Warning"
  | "Recovered";

export function AlertsRecoveryModule() {
  const {
    incidents,
    toggleAcknowledgeIncident,
    setActiveSection,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedMapEntity,
  } = usePulseOps();

  const [filter, setFilter] = useState<IncidentFilter>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(
    incidents[0]?.id ?? null,
  );

  const filteredIncidents = useMemo(() => {
    return incidents.filter((inc) => {
      if (filter === "ALL") return true;
      if (filter === "Active") return inc.status === "Active";
      if (filter === "Acknowledged") return inc.status === "Acknowledged";
      if (filter === "Recovered") return inc.status === "Recovered";
      if (filter === "Critical") return inc.severity === "Critical";
      if (filter === "Warning") return inc.severity === "Warning";
      return true;
    });
  }, [incidents, filter]);

  const activeIncident = useMemo(
    () =>
      filteredIncidents.find((i) => i.id === selectedId) ??
      filteredIncidents[0] ??
      null,
    [filteredIncidents, selectedId],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-panel-dark p-3.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
          {(
            [
              ["ALL", "All"],
              ["Active", "Active"],
              ["Acknowledged", "Acknowledged"],
              ["Critical", "Critical"],
              ["Warning", "Warning"],
              ["Recovered", "Recovered"],
            ] as const
          ).map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={cn(
                "rounded-[9px] border px-3 py-1.5 text-[12px] font-medium transition-colors",
                filter === tab
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <p className="text-[13px] text-soft-dark">
          {incidents.length} deterministic twin incidents detected · Local operator review
        </p>
      </div>

      {/* Incident List + 7-Point Recovery Timeline Console */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2.5 lg:col-span-5">
          {filteredIncidents.length === 0 ? (
            <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-8 text-center text-[13px] text-soft-dark">
              No incidents match this filter.
            </div>
          ) : (
            filteredIncidents.map((inc) => {
              const isSelected = activeIncident?.id === inc.id;
              const dotTone =
                inc.severity === "Critical"
                  ? "bg-alarm"
                  : inc.severity === "Warning"
                    ? "bg-pulse"
                    : "bg-base";
              return (
                <div
                  key={inc.id}
                  onClick={() => setSelectedId(inc.id)}
                  className={cn(
                    "cursor-pointer rounded-[14px] border p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-colors",
                    isSelected
                      ? "border-forest bg-mint/65 ring-1 ring-forest"
                      : "border-rule-dark bg-panel-dark hover:border-soft-dark",
                  )}
                >
                  <div className="flex gap-3">
                    <span
                      className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dotTone)}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[13px] text-soft-dark">
                          {inc.timestamp} ·{" "}
                          <strong className="font-medium text-surface">
                            {inc.affectedEntity}
                          </strong>
                        </span>
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                            inc.status === "Acknowledged"
                              ? TELEMETRY_TONE_BADGE.healthy
                              : inc.status === "Recovered"
                                ? TELEMETRY_TONE_BADGE.neutral
                                : TELEMETRY_TONE_BADGE.warning,
                          )}
                        >
                          {inc.status}
                        </span>
                      </div>

                      <h3 className="font-display text-[15px] font-semibold text-surface">
                        {inc.title}
                      </h3>

                      <p className="text-[13px] leading-relaxed text-soft-dark">
                        {inc.shortExplanation}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="lg:col-span-7">
          {!activeIncident ? (
            <div className="rounded-[6px] border border-rule-dark bg-panel-dark p-10 text-center text-[13px] text-soft-dark">
              Select an incident on the left to inspect why it happened, policy choice, and recovery timeline.
            </div>
          ) : (
            <div className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-alarm-text" />
                    <h2 className="font-display text-[18px] font-semibold text-surface">
                      {activeIncident.title}
                    </h2>
                  </div>
                  <p className="mt-1 text-[13px] text-soft-dark">
                    Detected at {activeIncident.timestamp} · Entity:{" "}
                    <span className="text-surface">
                      {activeIncident.affectedEntity}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      toggleAcknowledgeIncident(activeIncident.id)
                    }
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-[6px] border px-3 text-[13px] font-medium transition-colors",
                      activeIncident.status === "Acknowledged"
                        ? "border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
                        : "border-transparent bg-ok-wash text-ok-text",
                    )}
                  >
                    {activeIncident.status === "Acknowledged" ? (
                      <>
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reopen incident
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Acknowledge
                      </>
                    )}
                  </button>

                  {activeIncident.targetView && (
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          activeIncident.targetView === "dark-stores" &&
                          typeof activeIncident.targetId === "number"
                        ) {
                          setSelectedStoreId(activeIncident.targetId);
                          setActiveSection("dark-stores");
                        } else if (
                          activeIncident.targetView === "riders" &&
                          typeof activeIncident.targetId === "number"
                        ) {
                          setSelectedRiderId(activeIncident.targetId);
                          setActiveSection("riders");
                        } else {
                          setSelectedMapEntity(
                            typeof activeIncident.targetId === "number"
                              ? {
                                  type: "store",
                                  id: activeIncident.targetId,
                                }
                              : null,
                          );
                          setActiveSection("live-operations");
                        }
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-teal-text hover:border-surface"
                    >
                      <Compass className="h-3.5 w-3.5" />
                      Investigate entity
                    </button>
                  )}
                </div>
              </div>

              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    1. What happened
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-surface">
                    {activeIncident.whatHappened}
                  </dd>
                </div>

                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    2. Why it happened
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-surface">
                    {activeIncident.whyItHappened}
                  </dd>
                </div>

                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    3. Affected scope
                  </dt>
                  <dd className="mt-1 text-[13px] text-surface">
                    {activeIncident.affectedEntity} ·{" "}
                    {activeIncident.affectedOrders.length > 0
                      ? activeIncident.affectedOrders.join(", ")
                      : "Store-level SLA exposure"}
                  </dd>
                </div>

                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    4. Recovery action
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-teal-text">
                    {activeIncident.actionTaken}
                  </dd>
                </div>

                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    5. Selection rationale
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-surface">
                    {activeIncident.whyActionSelected}
                  </dd>
                </div>

                <div className="rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
                  <dt className="text-[12px] font-medium text-soft-dark">
                    6. Recovery status &amp; 7. Twin impact
                  </dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-ok-text">
                    {activeIncident.recoveryStatus} —{" "}
                    {activeIncident.measurableImpact}
                  </dd>
                </div>
              </dl>

              <div>
                <div className="mb-3 flex items-center gap-1.5 font-display text-[15px] font-semibold text-surface">
                  <Clock className="h-4 w-4 text-pulse" />
                  Decision timeline
                </div>
                <ol className="space-y-3 border-l border-rule-dark pl-4">
                  {activeIncident.timeline.map((step, i) => (
                    <li key={`${step.time}-${i}`} className="relative">
                      <span
                        className="absolute top-1.5 -left-[21px] h-2.5 w-2.5 rounded-full border border-panel-dark bg-teal-text"
                        aria-hidden="true"
                      />
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13px] font-semibold text-surface">
                          {step.step}
                        </span>
                        <span className="text-[12px] tabular-nums text-soft-dark">
                          {step.time}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[13px] text-soft-dark">
                        {step.detail}
                      </p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
