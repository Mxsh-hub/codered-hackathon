"use client";

import { BellIcon, MenuIcon, SearchIcon } from "./OpsIcons";

interface OpsHeaderProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  alertCount: number;
  onOpenAlerts: () => void;
  onOpenMobileMenu: () => void;
  activeSectionLabel: string;
}

export function OpsHeader({
  searchQuery,
  onSearchChange,
  alertCount,
  onOpenAlerts,
  onOpenMobileMenu,
  activeSectionLabel,
}: OpsHeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-rule-dark bg-graphite/95 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 xl:flex-nowrap lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="rounded-[6px] border border-rule-dark bg-panel-dark p-2 text-surface hover:border-soft-dark lg:hidden"
            aria-label="Open navigation menu"
          >
            <MenuIcon className="h-5 w-5" />
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-display text-lg font-bold tracking-tight text-surface sm:text-xl">
                Operations Control Tower
              </h1>

              <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-ok-wash px-2.5 py-0.5 text-xs font-medium text-ok">
                <span className="h-1.5 w-1.5 rounded-full bg-ok" />
                Operational · Simulated baseline
              </span>
            </div>

            <p className="mt-0.5 truncate text-xs text-soft-dark">
              View:{" "}
              <span className="font-medium text-surface">
                {activeSectionLabel}
              </span>{" "}
              · South-East Bengaluru cluster (5 dark stores)
            </p>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-end gap-2.5 sm:flex-initial">
          <div className="relative w-full max-w-xs sm:w-56 xl:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-soft-dark" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search rider, order, or dark store..."
              aria-label="Search orders, riders, or dark stores"
              className="h-9 w-full rounded-[6px] border border-rule-dark bg-panel-dark pr-3 pl-9 text-sm text-surface placeholder:text-soft-dark focus:border-pulse focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={onOpenAlerts}
            className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-surface transition-colors hover:border-soft-dark"
            aria-label={`View ${alertCount} active operational alerts`}
            title="Jump to operational alerts"
          >
            <BellIcon className="h-4 w-4" />
            {alertCount > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-alarm px-1 text-[10px] font-semibold text-surface">
                {alertCount}
              </span>
            )}
          </button>

          <div className="hidden items-center gap-2.5 rounded-[6px] border border-rule-dark bg-panel-dark py-1 pr-3 pl-1.5 sm:flex">
            <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-pulse font-display text-xs font-bold text-ink">
              OP
            </div>
            <div className="leading-tight">
              <p className="text-xs font-medium text-surface">Shift lead</p>
              <p className="text-[11px] text-soft-dark">Control desk 01</p>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
