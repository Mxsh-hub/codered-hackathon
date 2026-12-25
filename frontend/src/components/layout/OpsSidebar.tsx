"use client";

import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  BellRing,
  Bike,
  ChevronLeft,
  ChevronRight,
  Compass,
  Cpu,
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
  "engine-xray": Cpu,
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
  const prefersReducedMotion = useReducedMotion();

  const handleSelect = (id: OpsNavSection) => {
    onSelectSection(id);
    onCloseMobile();
  };

  return (
    <>
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            key="ops-sidebar-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.18 }}
            className="fixed inset-0 z-40 bg-[#192C26]/45 backdrop-blur-xs lg:hidden"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
        )}
      </AnimatePresence>

      <aside
        className={cn(
          "fixed top-0 left-0 z-50 flex h-screen max-h-dvh flex-col bg-forest text-sidebar-ink transition-[width,translate,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:w-[var(--sidebar-width)] lg:translate-x-0",
          mobileOpen ? "w-56 translate-x-0" : "-translate-x-full",
        )}
        aria-label="Operations navigation"
      >
        {/* Top Rapid Flow wordmark & collapse control */}
        <div className="flex items-center justify-between px-3 pt-4 pb-3">
          <Link
            href="/"
            className={cn(
              "font-display text-[17px] font-bold tracking-tight text-sidebar-ink transition-opacity hover:opacity-90",
              collapsed && "lg:hidden",
            )}
          >
            {APP_NAME}
          </Link>

          {collapsed && (
            <motion.button
              type="button"
              onClick={onToggleCollapse}
              whileHover={prefersReducedMotion ? undefined : { scale: 1.06 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="mx-auto hidden h-8 w-8 items-center justify-center rounded-[10px] bg-white/10 text-sidebar-ink transition-colors hover:bg-white/15 lg:flex"
            >
              <ChevronRight className="h-4 w-4" />
            </motion.button>
          )}

          {!collapsed && (
            <motion.button
              type="button"
              onClick={onToggleCollapse}
              whileHover={prefersReducedMotion ? undefined : { scale: 1.08 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="hidden h-6 w-6 items-center justify-center rounded-[8px] text-sidebar-ink/70 transition-colors hover:bg-white/10 hover:text-sidebar-ink lg:flex"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </motion.button>
          )}

          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-[8px] p-1.5 text-sidebar-ink/80 transition-colors hover:bg-white/10 hover:text-sidebar-ink lg:hidden"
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
              <motion.button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                title={`${item.label} — ${item.description}`}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "group relative flex w-full rounded-[12px] transition-colors",
                  collapsed
                    ? "flex-col items-center justify-center px-1.5 py-2.5"
                    : "flex-row items-center gap-3 px-3 py-2.5 lg:flex-col lg:justify-center lg:gap-1.5 lg:px-2 lg:py-2.5",
                  isActive
                    ? "text-ink"
                    : "text-sidebar-ink/90 hover:bg-white/10 hover:text-sidebar-ink",
                )}
              >
                {isActive && (
                  <motion.span
                    layoutId="ops-sidebar-active-pill"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { type: "spring", stiffness: 420, damping: 32 }
                    }
                    className="pointer-events-none absolute inset-0 rounded-[12px] bg-pulse shadow-[0_2px_10px_rgba(229,173,72,0.28)]"
                    aria-hidden="true"
                  />
                )}

                <span className="relative z-10 inline-flex items-center justify-center">
                  <Icon
                    className={cn(
                      "h-[18px] w-[18px] shrink-0 transition-transform duration-200 ease-out group-hover:scale-110",
                      isActive ? "text-ink" : "text-sidebar-ink",
                    )}
                    strokeWidth={1.85}
                  />
                  <AnimatePresence mode="popLayout">
                    {badge && (
                      <motion.span
                        key={badge}
                        initial={
                          prefersReducedMotion
                            ? { opacity: 1, scale: 1 }
                            : { opacity: 0, scale: 0.5 }
                        }
                        animate={{ opacity: 1, scale: 1 }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.5 }
                        }
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 520, damping: 24 }
                        }
                        className={cn(
                          "absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums shadow-sm",
                          isActive
                            ? "bg-forest text-sidebar-ink"
                            : "bg-alarm text-[#F4F5F0]",
                        )}
                      >
                        {badge}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </span>

                {!collapsed && (
                  <span
                    className={cn(
                      "relative z-10 text-center text-[12px] leading-[1.15] transition-colors",
                      isActive
                        ? "font-semibold text-ink"
                        : "font-medium text-sidebar-ink",
                    )}
                  >
                    {item.label}
                  </span>
                )}
              </motion.button>
            );
          })}
        </nav>

        {/* Quiet footer link to landing */}
        <div className="border-t border-white/10 px-2.5 py-3">
          <Link
            href="/"
            title="Back to product overview"
            className="flex items-center justify-center rounded-[10px] px-2 py-1.5 text-[11px] font-medium text-sidebar-ink/75 transition-all hover:bg-white/10 hover:text-sidebar-ink"
          >
            {collapsed ? "←" : "← Network"}
          </Link>
        </div>
      </aside>
    </>
  );
}
