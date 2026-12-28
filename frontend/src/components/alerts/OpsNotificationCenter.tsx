"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, Bell, ChevronDown, Info, X } from "lucide-react";
import { cn } from "@/lib";
import type { EnrichedIncident } from "@/services/simulation/operationalAdapter";
import { usePulseOps } from "@/stores/PulseOpsContext";

interface OpsNotificationCenterProps {
  selection: string | null | undefined;
  onSelect: (id: string | null) => void;
  onClose: () => void;
}

export function OpsNotificationCenter({
  selection,
  onSelect,
  onClose,
}: OpsNotificationCenterProps) {
  const {
    incidents,
    activeIncidentCount,
    toggleAcknowledgeIncident,
    setActiveSection,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedOrderId,
    viewEntityOnMap,
  } = usePulseOps();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const selectedRef = useRef<HTMLElement>(null);
  const open = selection !== undefined;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (selection) selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [selection]);

  function investigate(incident: EnrichedIncident) {
    const { targetView, targetId } = incident;
    if (targetView === "dark-stores" && targetId !== undefined) {
      setSelectedStoreId(targetId);
      setActiveSection("dark-stores");
    } else if (targetView === "riders" && targetId !== undefined) {
      setSelectedRiderId(targetId);
      setActiveSection("riders");
    } else if (targetView === "orders" && targetId !== undefined) {
      setSelectedOrderId(targetId);
      setActiveSection("orders");
    } else if (targetId !== undefined) {
      viewEntityOnMap({ type: "store", id: targetId });
    } else {
      setActiveSection("live-operations");
    }
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="ops-notification-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-md overflow-hidden border-l border-rule-dark bg-panel-dark p-0 text-surface shadow-2xl backdrop:bg-forest/35 sm:inset-y-3 sm:right-3 sm:h-auto sm:rounded-[18px] sm:border"
    >
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-rule-dark px-5 py-4">
            <div>
              <h2 id="ops-notification-title" className="font-display text-xl font-semibold">
                Notifications
              </h2>
              <p className="mt-0.5 text-sm text-soft-dark" aria-live="polite">
                {activeIncidentCount} active {activeIncidentCount === 1 ? "incident" : "incidents"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="grid h-8 w-8 place-items-center rounded-[8px] text-soft-dark hover:bg-track-dark hover:text-surface"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
            {incidents.length === 0 ? (
              <div className="grid justify-items-center gap-2 px-4 py-16 text-center text-sm text-soft-dark">
                <Bell className="h-6 w-6" aria-hidden="true" />
                No notifications yet
              </div>
            ) : (
              <ul className="space-y-2.5">
                {incidents.map((incident) => {
                  const expanded = selection === incident.id;
                  const Icon = incident.severity === "Info" ? Info : AlertTriangle;
                  const tone = incident.status !== "Active"
                    ? "bg-base-wash text-soft-dark"
                    : incident.severity === "Critical"
                      ? "bg-alarm-wash text-alarm-text"
                      : incident.severity === "Warning"
                        ? "bg-pulse-wash text-amber-text"
                        : "bg-mint text-teal-text";

                  return (
                    <li key={incident.id}>
                      <article ref={expanded ? selectedRef : undefined} className="rounded-[12px] border border-rule-dark bg-track-dark">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-controls={`notification-${incident.id}`}
                          onClick={() => onSelect(expanded ? null : incident.id)}
                          className="flex w-full items-start gap-3 rounded-[12px] p-3 text-left transition-colors hover:bg-panel-dark"
                        >
                          <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-[8px]", tone)}>
                            <Icon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap gap-x-2 text-xs text-soft-dark">
                              <span>{incident.severity} · {incident.status}</span>
                              <span className="ml-auto tabular-nums">{incident.timestamp}</span>
                            </span>
                            <span className="mt-1 block text-sm font-semibold">{incident.title}</span>
                            <span className="mt-1 block text-xs leading-relaxed text-soft-dark">
                              {incident.shortExplanation}
                            </span>
                          </span>
                          <ChevronDown className={cn("mt-0.5 h-4 w-4 shrink-0 text-soft-dark", expanded && "rotate-180")} aria-hidden="true" />
                        </button>
                        <div id={`notification-${incident.id}`} hidden={!expanded} className="space-y-3 border-t border-rule-dark px-3 py-3 text-sm">
                          <div>
                            <p>{incident.whatHappened}</p>
                            <p className="mt-1 text-soft-dark">{incident.recoveryStatus} · {incident.measurableImpact}</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {incident.status !== "Recovered" && (
                              <button
                                type="button"
                                onClick={() => toggleAcknowledgeIncident(incident.id)}
                                className="rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 py-1.5 text-xs font-medium hover:border-forest/40"
                              >
                                {incident.status === "Acknowledged" ? "Reopen" : "Acknowledge"}
                              </button>
                            )}
                            {incident.targetView && (
                              <button
                                type="button"
                                onClick={() => investigate(incident)}
                                className="rounded-[8px] px-2.5 py-1.5 text-xs font-medium text-teal-text hover:bg-panel-dark"
                              >
                                Investigate
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
