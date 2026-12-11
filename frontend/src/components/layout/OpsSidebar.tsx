"use client";

import Link from "next/link";
import {
  Activity,
  BellRing,
  Bike,
  ChevronLeft,
  ChevronRight,
  Compass,
  FlaskConical,
  LayoutDashboard,
  Package,
  Settings,
  Store,
  X,
} from "lucide-react";
import { APP_FULL_NAME, APP_NAME, OPS_NAV_ITEMS } from "@/constants";
import { cn } from "@/lib";
import type { OpsNavGroup, OpsNavSection } from "@/types";

interface OpsSidebarProps {
  activeSection: OpsNavSection;
  onSelectSection: (section: OpsNavSection) => void;
  alertCount: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const SECTION_ICON: Record<OpsNavSection, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  "live-operations": Compass,
  orders: Package,
  riders: Bike,
  "dark-stores": Store,
  alerts: BellRing,
  "simulation-lab": FlaskConical,
  settings: Settings,
};

const GROUP_ORDER: { key: OpsNavGroup; label: string }[] = [
  { key: "OPERATIONS", label: "Operations" },
  { key: "INTELLIGENCE", label: "Intelligence" },
  { key: "PREFERENCES", label: "Preferences" },
];

export function OpsSidebar({
  activeSection,
  onSelectSection,
  alertCount,
  collapsed,
  onToggleCollapse,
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
          className="fixed inset-0 z-40 bg-[#12202B]/45 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex flex-col border-r border-rule-dark bg-void transition-all duration-200 ease-out lg:static lg:translate-x-0",
          collapsed ? "lg:w-[68px]" : "w-64",
          mobileOpen ? "w-64 translate-x-0" : "-translate-x-full",
        )}
        aria-label="Operations navigation"
      >
        {/* Brand header + desktop collapse toggle */}
        <div
          className={cn(
            "flex items-center border-b border-rule-dark py-3.5",
            collapsed ? "justify-center px-2" : "justify-between px-4",
          )}
        >
          <div className={cn("min-w-0", collapsed && "lg:hidden")}>
            <div className="flex items-center gap-2">
              <span
                className="h-3 w-3 shrink-0 rounded-full bg-pulse"
                aria-hidden="true"
              />
              <span className="font-display text-[17px] font-bold tracking-tight text-surface">
                {APP_NAME}
              </span>
              <span className="rounded-full bg-base-wash px-2 py-0.5 text-[11px] font-medium text-soft-dark">
                Twin
              </span>
            </div>
            <p
              className="mt-0.5 truncate text-[12px] text-soft-dark"
              title={APP_FULL_NAME}
            >
              Control tower · Bengaluru
            </p>
          </div>

          {collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="hidden h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark transition-colors hover:border-surface lg:flex"
            >
              <span className="h-3 w-3 rounded-full bg-pulse" />
            </button>
          )}

          {!collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="hidden h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark transition-colors hover:border-surface hover:text-surface lg:flex"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-[6px] p-1.5 text-soft-dark hover:bg-track-dark hover:text-surface lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Grouped Navigation */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {GROUP_ORDER.map((group) => {
            const items = OPS_NAV_ITEMS.filter((i) => i.group === group.key);
            return (
              <div key={group.key}>
                {!collapsed ? (
                  <p className="px-2.5 pb-1.5 text-[12px] font-medium text-muted-dark">
                    {group.label}
                  </p>
                ) : (
                  <div
                    className="mx-auto mb-2 h-px w-6 bg-rule-dark"
                    aria-hidden="true"
                  />
                )}

                <div className="space-y-1">
                  {items.map((item) => {
                    const Icon = SECTION_ICON[item.id];
                    const isActive = activeSection === item.id;
                    const badge =
                      item.id === "alerts" && alertCount > 0
                        ? String(alertCount)
                        : undefined;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelect(item.id)}
                        title={
                          collapsed
                            ? `${item.label} — ${item.description}`
                            : item.description
                        }
                        aria-current={isActive ? "page" : undefined}
                        className={cn(
                          "group relative flex w-full items-center rounded-[6px] border transition-colors",
                          collapsed
                            ? "justify-center px-2 py-2.5"
                            : "justify-between px-3 py-2 text-left",
                          isActive
                            ? "border-surface bg-panel-dark text-surface"
                            : "border-transparent text-soft-dark hover:border-rule-dark hover:bg-panel-dark/70 hover:text-surface",
                        )}
                      >
                        {isActive && (
                          <span
                            className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r bg-pulse"
                            aria-hidden="true"
                          />
                        )}

                        <span className="flex min-w-0 items-center gap-2.5">
                          <Icon
                            className={cn(
                              "h-4 w-4 shrink-0 transition-colors",
                              isActive
                                ? "text-pulse"
                                : "text-soft-dark group-hover:text-surface",
                            )}
                          />
                          {!collapsed && (
                            <span className="truncate text-[14px] font-medium">
                              {item.label}
                            </span>
                          )}
                        </span>

                        {!collapsed && badge && (
                          <span className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-alarm-wash px-2 py-0.5 text-[11px] font-medium tabular-nums text-alarm-text">
                            {badge}
                          </span>
                        )}

                        {collapsed && badge && (
                          <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-alarm" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Bottom status */}
        <div className="border-t border-rule-dark p-3">
          {collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="mb-2 hidden w-full items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark py-2 text-soft-dark transition-colors hover:border-surface hover:text-surface lg:flex"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}

          {!collapsed ? (
            <div className="space-y-2 rounded-[6px] border border-rule-dark bg-panel-dark p-3">
              <div className="flex items-center justify-between text-[12px]">
                <span className="flex items-center gap-1.5 font-medium text-surface">
                  <Activity className="h-3.5 w-3.5 text-teal-text" />
                  Twin engine
                </span>
                <span className="rounded-full bg-rain-wash px-2 py-0.5 text-[11px] font-medium text-teal-text">
                  Simulated
                </span>
              </div>
              <p className="text-[12px] leading-snug text-soft-dark">
                Deterministic local operational state across 5 SE Bengaluru dark stores.
              </p>
              <Link
                href="/"
                className="inline-flex items-center gap-1 text-[12px] font-medium text-surface underline decoration-rule-dark underline-offset-4 hover:decoration-surface"
              >
                <span aria-hidden="true">←</span>
                Back to overview
              </Link>
            </div>
          ) : (
            <Link
              href="/"
              title="Back to product overview"
              aria-label="Back to product overview"
              className="flex items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark py-2 text-soft-dark transition-colors hover:border-surface hover:text-surface"
            >
              <span className="text-[13px] font-medium">←</span>
            </Link>
          )}
        </div>
      </aside>
    </>
  );
}
