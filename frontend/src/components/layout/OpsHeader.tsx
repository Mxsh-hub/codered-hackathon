"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  ChevronDown,
  MapPin,
  Menu,
  Pause,
  Play,
  Search,
  Settings,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";
import { OPS_NAV_ITEMS } from "@/constants";
import { cn } from "@/lib";
import { resolveLocalityForPos } from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { usePulseOps } from "@/stores/PulseOpsContext";

interface OpsHeaderProps {
  onOpenMobileMenu: () => void;
}

export function OpsHeader({ onOpenMobileMenu }: OpsHeaderProps) {
  const {
    snapshot,
    activeSection,
    setActiveSection,
    isLiveTicking,
    setIsLiveTicking,
    selectedLocality,
    setSelectedLocality,
    activeIncidentCount,
    setSelectedOrderId,
    setSelectedRiderId,
    setSelectedStoreId,
    setSelectedMapEntity,
    viewEntityOnMap,
  } = usePulseOps();

  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const searchRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (searchRef.current && !searchRef.current.contains(t)) {
        setSearchOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(t)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const currentNav = useMemo(
    () =>
      OPS_NAV_ITEMS.find((i) => i.id === activeSection) ?? OPS_NAV_ITEMS[0],
    [activeSection],
  );

  const headingText =
    activeSection === "overview" ? "Operations overview" : currentNav.label;

  const groupedResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;

    const orders = snapshot.activeOrders
      .filter((o) => {
        const loc = resolveLocalityForPos(o.pos, o.assignedStoreId).toLowerCase();
        return (
          String(o.id).includes(q) ||
          `#${o.id}`.includes(q) ||
          o.status.toLowerCase().includes(q) ||
          loc.includes(q) ||
          (o.customerLabel?.toLowerCase().includes(q) ?? false)
        );
      })
      .slice(0, 4);

    const riders = snapshot.riders
      .filter((r) => {
        const loc = resolveLocalityForPos(
          r.pos,
          r.assignedStoreId ?? r.homeStoreId,
        ).toLowerCase();
        return (
          r.name.toLowerCase().includes(q) ||
          String(r.id).includes(q) ||
          r.status.toLowerCase().includes(q) ||
          loc.includes(q) ||
          r.assignedOrderIds.some((id) => String(id).includes(q))
        );
      })
      .slice(0, 4);

    const stores = snapshot.stores
      .filter(
        (s) =>
          s.code.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.zone.toLowerCase().includes(q),
      )
      .slice(0, 5);

    const localities = LOCALITY_FILTERS.filter(
      (loc) => loc !== "All locations" && loc.toLowerCase().includes(q),
    );

    const total =
      orders.length + riders.length + stores.length + localities.length;

    return { orders, riders, stores, localities, total };
  }, [searchQuery, snapshot]);

  return (
    <header className="sticky top-0 z-30 border-b border-rule-dark/80 bg-graphite/95 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-7">
        {/* Left: mobile menu + Operations overview heading + South-East Bengaluru subtitle */}
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface hover:border-surface lg:hidden"
            aria-label="Open navigation menu"
          >
            <Menu className="h-4 w-4" />
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate font-display text-[22px] font-semibold leading-tight text-surface">
                {headingText}
              </h1>

              <span className="inline-flex items-center gap-1.5 rounded-full bg-mint px-2.5 py-0.5 text-[12px] font-medium text-surface">
                <span className="h-2 w-2 rounded-full bg-rain" />
                Simulated twin · {snapshot.clock}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[13px] text-soft-dark">
              South-East Bengaluru
              {selectedLocality !== "All locations"
                ? ` · ${selectedLocality}`
                : " · 5 dark store zones"}
            </p>
          </div>
        </div>

        {/* Right controls */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 sm:flex-initial">
          <div className="hidden h-9 items-center gap-1.5 rounded-[10px] border border-rule-dark bg-panel-dark px-2.5 md:flex">
            <MapPin className="h-3.5 w-3.5 text-soft-dark" />
            <label htmlFor="header-locality-select" className="sr-only">
              Filter region
            </label>
            <select
              id="header-locality-select"
              value={selectedLocality}
              onChange={(e) => setSelectedLocality(e.target.value)}
              className="bg-panel-dark text-[13px] font-medium text-surface focus:outline-none"
            >
              <option value="All locations">All 5 stores</option>
              {LOCALITY_FILTERS.filter((l) => l !== "All locations").map(
                (loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ),
              )}
            </select>
          </div>

          <div
            ref={searchRef}
            className="relative min-w-0 flex-1 sm:w-60 sm:flex-initial"
          >
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-soft-dark" />
            <input
              type="search"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search order, rider, store..."
              aria-label="Global entity search"
              className="h-9 w-full rounded-[10px] border border-rule-dark bg-panel-dark pr-7 pl-8 text-[13px] text-surface placeholder:text-soft-dark focus:border-surface focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear global search"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-soft-dark hover:text-surface"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}

            {searchOpen && groupedResults && (
              <div className="absolute right-0 left-0 z-50 mt-1.5 max-h-96 overflow-y-auto rounded-[12px] border border-rule-dark bg-panel-dark p-2 shadow-[0_6px_18px_rgba(25,44,38,0.08)] sm:left-auto sm:w-96">
                {groupedResults.total === 0 ? (
                  <p className="px-2 py-4 text-center text-[13px] text-soft-dark">
                    No matching orders, riders, dark stores, or localities.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {groupedResults.stores.length > 0 && (
                      <div>
                        <p className="px-2 pb-1 text-[12px] font-medium text-soft-dark">
                          Dark stores
                        </p>
                        {groupedResults.stores.map((st) => (
                          <div
                            key={st.id}
                            className="flex items-center justify-between rounded-[8px] px-2 py-1.5 text-[13px] hover:bg-track-dark"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedStoreId(st.id);
                                setActiveSection("dark-stores");
                                setSearchOpen(false);
                              }}
                              className="min-w-0 flex-1 text-left"
                            >
                              <span className="font-medium text-surface">
                                {st.code} · {st.name}
                              </span>
                              <span className="ml-2 text-[12px] text-soft-dark">
                                {st.stockoutActive
                                  ? "Stock-out"
                                  : `Queue ${st.queueCount}`}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                viewEntityOnMap({ type: "store", id: st.id });
                                setSearchOpen(false);
                              }}
                              className="ml-2 shrink-0 rounded-[8px] border border-rule-dark px-2 py-0.5 text-[12px] text-teal-text hover:border-surface"
                            >
                              Map
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {groupedResults.orders.length > 0 && (
                      <div>
                        <p className="px-2 pb-1 text-[12px] font-medium text-soft-dark">
                          Orders
                        </p>
                        {groupedResults.orders.map((ord) => (
                          <div
                            key={ord.id}
                            className="flex items-center justify-between rounded-[8px] px-2 py-1.5 text-[13px] hover:bg-track-dark"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedOrderId(ord.id);
                                setActiveSection("orders");
                                setSearchOpen(false);
                              }}
                              className="min-w-0 flex-1 text-left"
                            >
                              <span className="font-medium tabular-nums text-surface">
                                #{ord.id}
                              </span>
                              <span className="ml-2 text-[12px] text-soft-dark">
                                {ord.status.replaceAll("_", " ").toLowerCase()} ·{" "}
                                {resolveLocalityForPos(
                                  ord.pos,
                                  ord.assignedStoreId,
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                viewEntityOnMap({ type: "order", id: ord.id });
                                setSearchOpen(false);
                              }}
                              className="ml-2 shrink-0 rounded-[8px] border border-rule-dark px-2 py-0.5 text-[12px] text-teal-text hover:border-surface"
                            >
                              Map
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {groupedResults.riders.length > 0 && (
                      <div>
                        <p className="px-2 pb-1 text-[12px] font-medium text-soft-dark">
                          Riders
                        </p>
                        {groupedResults.riders.map((r) => (
                          <div
                            key={r.id}
                            className="flex items-center justify-between rounded-[8px] px-2 py-1.5 text-[13px] hover:bg-track-dark"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRiderId(r.id);
                                setActiveSection("riders");
                                setSearchOpen(false);
                              }}
                              className="min-w-0 flex-1 text-left"
                            >
                              <span className="font-medium tabular-nums text-surface">
                                {r.name}
                              </span>
                              <span className="ml-2 text-[12px] text-soft-dark">
                                {r.status.replaceAll("_", " ").toLowerCase()} ·{" "}
                                {resolveLocalityForPos(
                                  r.pos,
                                  r.assignedStoreId ?? r.homeStoreId,
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                viewEntityOnMap({ type: "rider", id: r.id });
                                setSearchOpen(false);
                              }}
                              className="ml-2 shrink-0 rounded-[8px] border border-rule-dark px-2 py-0.5 text-[12px] text-teal-text hover:border-surface"
                            >
                              Map
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {groupedResults.localities.length > 0 && (
                      <div>
                        <p className="px-2 pb-1 text-[12px] font-medium text-soft-dark">
                          Localities
                        </p>
                        {groupedResults.localities.map((loc) => (
                          <button
                            key={loc}
                            type="button"
                            onClick={() => {
                              setSelectedLocality(loc);
                              setSelectedMapEntity(null);
                              setActiveSection("live-operations");
                              setSearchOpen(false);
                            }}
                            className="flex w-full items-center justify-between rounded-[8px] px-2 py-1.5 text-left text-[13px] hover:bg-track-dark"
                          >
                            <span className="font-medium text-surface">
                              {loc}
                            </span>
                            <span className="text-[12px] text-soft-dark">
                              Focus on map
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsLiveTicking(!isLiveTicking)}
            title={
              isLiveTicking
                ? "Pause simulated clock"
                : "Resume simulated clock"
            }
            aria-label={
              isLiveTicking ? "Pause simulated clock" : "Resume simulated clock"
            }
            className="hidden h-9 items-center gap-1.5 rounded-[10px] border border-rule-dark bg-panel-dark px-3 text-[13px] font-medium text-surface transition-colors hover:bg-track-dark sm:inline-flex"
          >
            {isLiveTicking ? (
              <Pause className="h-3.5 w-3.5 text-rain" />
            ) : (
              <Play className="h-3.5 w-3.5 text-ok-text" />
            )}
            <span className="hidden xl:inline">
              {isLiveTicking ? "Pause" : "Resume"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSection("alerts")}
            className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface transition-colors hover:bg-track-dark"
            aria-label={`${activeIncidentCount} active incidents`}
            title="Open alerts & recovery"
          >
            <Bell className="h-4 w-4" />
            {activeIncidentCount > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-alarm px-1 text-[10px] font-semibold tabular-nums text-[#F4F5F0]">
                {activeIncidentCount}
              </span>
            )}
          </button>

          <div ref={profileRef} className="relative">
            <button
              type="button"
              onClick={() => setProfileOpen((p) => !p)}
              aria-expanded={profileOpen}
              className="flex h-9 items-center gap-2 rounded-[10px] border border-rule-dark bg-panel-dark pr-2.5 pl-1.5 text-left transition-colors hover:bg-track-dark"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-[7px] bg-forest text-[11px] font-semibold text-sidebar-ink">
                SL
              </span>
              <span className="hidden text-[13px] font-medium text-surface md:inline">
                Shift lead
              </span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 text-soft-dark transition-transform",
                  profileOpen && "rotate-180",
                )}
              />
            </button>

            {profileOpen && (
              <div className="absolute right-0 z-50 mt-1.5 w-72 rounded-[12px] border border-rule-dark bg-panel-dark p-4 shadow-[0_6px_18px_rgba(25,44,38,0.08)]">
                <div className="flex items-start justify-between border-b border-rule-dark pb-3">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <UserCheck className="h-3.5 w-3.5 text-rain" />
                      <p className="font-display text-[14px] font-semibold text-surface">
                        Control desk 01 · Shift lead
                      </p>
                    </div>
                    <p className="mt-0.5 text-[12px] text-soft-dark">
                      Demo operator profile (no login needed)
                    </p>
                  </div>
                  <span className="rounded-full bg-mint px-2 py-0.5 text-[11px] font-medium text-surface">
                    Demo
                  </span>
                </div>

                <dl className="mt-3 space-y-2 text-[13px]">
                  <div className="flex justify-between">
                    <dt className="text-soft-dark">Role</dt>
                    <dd className="font-medium text-surface">
                      City operations supervisor
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-soft-dark">Active shift</dt>
                    <dd className="font-medium tabular-nums text-surface">
                      17:30–23:00
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-soft-dark">Region</dt>
                    <dd className="font-medium text-surface">
                      SE Bengaluru (5 stores)
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-soft-dark">Data source</dt>
                    <dd className="inline-flex items-center gap-1 text-teal-text">
                      <ShieldAlert className="h-3 w-3" />
                      Local digital twin
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 border-t border-rule-dark pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSection("settings");
                      setProfileOpen(false);
                    }}
                    className="flex h-8 w-full items-center justify-center gap-1.5 rounded-[8px] border border-rule-dark bg-track-dark text-[13px] font-medium text-surface transition-colors hover:border-surface"
                  >
                    <Settings className="h-3.5 w-3.5 text-soft-dark" />
                    Workspace settings
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
