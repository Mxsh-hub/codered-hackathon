"use client";

import Link from "next/link";
import {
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
import { APP_NAME, OPS_NAV_ITEMS } from "@/constants";
import { cn } from "@/lib";
import type { OpsNavSection } from "@/types";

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
          className="fixed inset-0 z-40 bg-[#192C26]/45 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          "fixed top-0 left-0 z-50 flex h-screen max-h-dvh flex-col bg-forest text-sidebar-ink transition-[width,translate,transform] duration-200 ease-out lg:w-[var(--sidebar-width)] lg:translate-x-0",
          mobileOpen ? "w-56 translate-x-0" : "-translate-x-full",
        )}
        aria-label="Operations navigation"
      >
        {/* Top PULSE wordmark & collapse control */}
        <div className="flex items-center justify-between px-3 pt-4 pb-3">
          <Link
            href="/"
            className={cn(
              "font-display text-[17px] font-bold tracking-tight text-sidebar-ink hover:opacity-90",
              collapsed && "lg:hidden",
            )}
          >
            {APP_NAME}
          </Link>

          {collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="mx-auto hidden h-8 w-8 items-center justify-center rounded-[10px] bg-white/10 text-sidebar-ink transition-colors hover:bg-white/15 lg:flex"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}

          {!collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="hidden h-6 w-6 items-center justify-center rounded-[8px] text-sidebar-ink/70 transition-colors hover:bg-white/10 hover:text-sidebar-ink lg:flex"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-[8px] p-1.5 text-sidebar-ink/80 hover:bg-white/10 hover:text-sidebar-ink lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Clean uninterrupted vertical icon-above-label modules */}
        <nav className="min-h-0 flex-1 space-y-1.5 overflow-x-hidden overflow-y-auto overscroll-contain px-2.5 py-2">
          {OPS_NAV_ITEMS.map((item) => {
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
                title={`${item.label} — ${item.description}`}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "group relative flex w-full rounded-[12px] transition-colors",
                  collapsed
                    ? "flex-col items-center justify-center px-1.5 py-2.5"
                    : "flex-row items-center gap-3 px-3 py-2.5 lg:flex-col lg:justify-center lg:gap-1.5 lg:px-2 lg:py-2.5",
                  isActive
                    ? "bg-pulse text-ink shadow-[0_1px_2px_rgba(25,44,38,0.12)]"
                    : "text-sidebar-ink/90 hover:bg-white/10 hover:text-sidebar-ink",
                )}
              >
                <span className="relative inline-flex items-center justify-center">
                  <Icon
                    className={cn(
                      "h-[18px] w-[18px] shrink-0 transition-transform",
                      isActive ? "text-ink" : "text-sidebar-ink",
                    )}
                    strokeWidth={1.85}
                  />
                  {badge && (
                    <span
                      className={cn(
                        "absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums",
                        isActive
                          ? "bg-forest text-sidebar-ink"
                          : "bg-alarm text-[#F4F5F0]",
                      )}
                    >
                      {badge}
                    </span>
                  )}
                </span>

                {!collapsed && (
                  <span
                    className={cn(
                      "text-center text-[12px] font-medium leading-[1.15]",
                      isActive ? "font-semibold text-ink" : "text-sidebar-ink",
                    )}
                  >
                    {item.label}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Quiet footer link to landing */}
        <div className="border-t border-white/10 px-2.5 py-3">
          <Link
            href="/"
            title="Back to product overview"
            className="flex items-center justify-center rounded-[10px] px-2 py-1.5 text-[11px] font-medium text-sidebar-ink/75 transition-colors hover:bg-white/10 hover:text-sidebar-ink"
          >
            {collapsed ? "←" : "← Network"}
          </Link>
        </div>
      </aside>
    </>
  );
}
