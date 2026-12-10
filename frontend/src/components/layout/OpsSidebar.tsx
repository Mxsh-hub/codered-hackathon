"use client";

import Link from "next/link";
import { APP_FULL_NAME, APP_NAME, OPS_NAV_ITEMS } from "@/constants";
import { cn } from "@/lib";
import type { OpsNavSection } from "@/types";
import { CloseIcon, NavSectionIcon } from "./OpsIcons";

interface OpsSidebarProps {
  activeSection: OpsNavSection;
  onSelectSection: (section: OpsNavSection) => void;
  alertCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function OpsSidebar({
  activeSection,
  onSelectSection,
  alertCount,
  mobileOpen,
  onCloseMobile,
}: OpsSidebarProps) {
  const handleSelect = (id: OpsNavSection) => {
    onSelectSection(id);
    onCloseMobile();
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-graphite/75 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-rule-dark bg-panel-dark transition-transform duration-200 ease-out lg:static lg:translate-x-0",
          mobileOpen ? "translate-x-0" : "-translate-x-full",
        )}
        aria-label="Primary navigation"
      >
        <div className="flex items-start justify-between border-b border-rule-dark px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span
                className="h-3 w-3 shrink-0 rounded-full bg-pulse"
                aria-hidden="true"
              />
              <span className="font-display text-lg font-bold tracking-tight text-surface">
                {APP_NAME}
              </span>
              <span className="rounded-full bg-pulse-wash px-2 py-0.5 text-[11px] font-medium text-pulse-deep">
                Control tower
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-soft-dark">
              {APP_FULL_NAME}
            </p>
            <Link
              href="/"
              className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-soft-dark transition-colors hover:text-surface"
            >
              <span aria-hidden="true">←</span>
              <span>Network overview</span>
            </Link>
          </div>

          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-[6px] p-1.5 text-soft-dark hover:bg-track-dark hover:text-surface lg:hidden"
            aria-label="Close navigation menu"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          <p className="px-3 pb-2 text-[11px] font-medium text-soft-dark">
            Command modules
          </p>

          {OPS_NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            const dynamicBadge =
              item.id === "alerts" && alertCount > 0
                ? String(alertCount)
                : item.badge;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                className={cn(
                  "group flex w-full items-center justify-between rounded-[6px] border px-3 py-2 text-left transition-colors",
                  isActive
                    ? "border-rule-dark border-l-2 border-l-pulse bg-track-dark text-surface"
                    : "border-transparent text-soft-dark hover:border-rule-dark hover:bg-graphite/60 hover:text-surface",
                )}
                aria-current={isActive ? "page" : undefined}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <NavSectionIcon
                    section={item.id}
                    className={cn(
                      "h-4 w-4 shrink-0 transition-colors",
                      isActive
                        ? "text-pulse"
                        : "text-soft-dark group-hover:text-surface",
                    )}
                  />
                  <span className="truncate text-sm font-medium">
                    {item.label}
                  </span>
                </span>

                {dynamicBadge && (
                  <span
                    className={cn(
                      "ml-2 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      item.id === "alerts"
                        ? "bg-alarm-wash text-alarm"
                        : "bg-track-dark text-soft-dark",
                    )}
                  >
                    {dynamicBadge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-rule-dark p-4">
          <div className="rounded-[6px] border border-rule-dark bg-graphite p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-soft-dark">
                Telemetry status
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-base-wash px-2 py-0.5 text-[11px] font-medium text-ink">
                <span className="h-1.5 w-1.5 rounded-full bg-base" />
                Mock preview
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-soft-dark">
              South-East Bengaluru schematic and shift figures are simulated.
              Backend API &amp; WebSocket streams are not connected.
            </p>
          </div>
        </div>
      </aside>
    </>
  );
}
