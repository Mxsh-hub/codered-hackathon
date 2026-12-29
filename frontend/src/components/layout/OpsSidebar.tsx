"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowUpRight,
  Bike,
  BriefcaseBusiness,
  ChevronLeft,
  ChevronRight,
  Compass,
  Cpu,
  FlaskConical,
  LayoutDashboard,
  Map,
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
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const SECTION_ICON: Record<OpsNavSection, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  "city-map": Compass,
  "street-map": Map,
  orders: Package,
  riders: Bike,
  "dark-stores": Store,
  "simulation-lab": FlaskConical,
  "engine-xray": Cpu,
  settings: Settings,
};

export function OpsSidebar({
  activeSection,
  onSelectSection,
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
          "rf-nav fixed top-0 left-0 z-50 flex h-screen max-h-dvh flex-col bg-forest text-sidebar-ink transition-[width,translate,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:w-[var(--sidebar-width)] lg:translate-x-0",
          mobileOpen ? "w-56 translate-x-0" : "invisible -translate-x-full lg:visible",
        )}
        aria-label="Operations navigation"
      >
        <div className={cn("flex h-[74px] shrink-0 items-center gap-2 px-4", collapsed && "lg:justify-center")}>
          <Link href="/" aria-label={APP_NAME} className={cn("flex flex-1 items-center gap-2 text-white", collapsed && "lg:hidden")}>
            <svg width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <path d="M3 5h26L17 17H6l7-7H3z" fill="#ffbc40" />
              <path d="M4 19h18l-9 9H3l5-5H4z" fill="#ff6739" />
            </svg>
            <span className="whitespace-nowrap font-display text-[20px] font-extrabold tracking-tight">Rapid Flow</span>
          </Link>
          <button type="button" onClick={onToggleCollapse} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="hidden size-7 shrink-0 place-items-center rounded-lg text-sidebar-ink/70 hover:bg-white/10 hover:text-white lg:grid">
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
          <button type="button" onClick={onCloseMobile} aria-label="Close navigation menu"
            className="rounded-lg p-2 hover:bg-white/10 lg:hidden">
            <X size={17} />
          </button>
        </div>

        <nav className="min-h-0 flex-1 space-y-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-3">
          {OPS_NAV_ITEMS.map((item) => {
            const Icon = SECTION_ICON[item.id];
            const isActive = activeSection === item.id;
            return (
              <div key={item.id}>
                {(item.id === "overview" || item.id === "orders" || item.id === "engine-xray") && (
                  <p aria-hidden="true" className={cn("px-3 pb-2 pt-4 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#bdae9d]", collapsed && "lg:hidden")}>
                    {item.id === "overview" ? "Workspace" : item.id === "orders" ? "Operations" : "Tools"}
                  </p>
                )}
                <motion.button
                  aria-label={item.label}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                  title={`${item.label} — ${item.description}`}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "group relative flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 transition-colors",
                    collapsed && "lg:justify-center lg:px-1",
                    isActive ? "text-ink" : "text-[#e3dacf] hover:bg-white/10 hover:text-white",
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
                      className="pointer-events-none absolute inset-0 rounded-lg bg-pulse"
                      aria-hidden="true"
                    />
                  )}

                  <Icon className="relative size-[18px] shrink-0 transition-transform group-hover:scale-110" strokeWidth={1.9} />
                  <span className={cn("relative text-[14px] font-medium", isActive && "font-semibold", collapsed && "lg:hidden")}>
                    {item.label}
                  </span>
                </motion.button>
              </div>
            );
          })}
        </nav>

        <div className="border-t border-white/10 px-2.5 py-3">
          <Link href="/business" title="For Business" aria-label="For Business"
            className="mb-1 flex items-center justify-center gap-2 rounded-lg px-2 py-2 text-sm font-semibold text-pulse hover:bg-white/10">
            <BriefcaseBusiness size={16} />
            <span className={cn(collapsed && "lg:hidden")}>For Business</span>
          </Link>
          <Link
            href="/"
            aria-label="Back to product overview"
            title="Back to product overview"
            className="flex items-center justify-center rounded-lg px-2 py-1.5 text-[11px] font-medium text-sidebar-ink/75 transition-all hover:bg-white/10 hover:text-sidebar-ink"
          >
            <span className={cn("mr-2 text-sm", collapsed && "lg:hidden")}>Product overview</span><ArrowUpRight size={15} />
          </Link>
        </div>
      </aside>
    </>
  );
}
