"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Bell,
  Bike,
  Database,
  Globe2,
  MapPin,
  Menu,
  PackageCheck,
  Pause,
  Play,
  Presentation,
  Search,
  ShoppingBag,
  Sparkles,
  X,
} from "lucide-react";
import { OPS_NAV_ITEMS } from "@/constants";
import { HeaderHeartbeat } from "@/components/ui/kinetic-primitives";
import { cn } from "@/lib";
import { resolveLocalityForPos } from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { usePulseOps } from "@/stores/PulseOpsContext";

interface OpsHeaderProps {
  onOpenMobileMenu: () => void;
  onOpenCopilot?: () => void;
  activeCityLabel?: string;
  activeCityMeta?: string;
  onOpenMultiCity?: () => void;
  pitchOpen?: boolean;
  onTogglePitch?: () => void;
}

export function OpsHeader({
  onOpenMobileMenu,
  onOpenCopilot,
  activeCityLabel,
  activeCityMeta,
  onOpenMultiCity,
  pitchOpen = false,
  onTogglePitch,
}: OpsHeaderProps) {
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
    connectionMode,
    wsStatus,
    sessionId,
    dbHealth,
    rawRegime,
  } = usePulseOps();

  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const prefersReducedMotion = useReducedMotion();

  const searchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (searchRef.current && !searchRef.current.contains(t)) {
        setSearchOpen(false);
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

  const liveBadgeDotClass =
    connectionMode === "backend"
      ? wsStatus === "connected"
        ? "bg-ok"
        : wsStatus === "reconnecting" || wsStatus === "connecting"
          ? "bg-pulse"
          : "bg-alarm"
      : connectionMode === "connecting"
        ? "bg-pulse"
        : "bg-rain";

  const liveBadgeFullText =
    connectionMode === "backend"
      ? `Live backend · ${wsStatus === "connected" ? "WS" : wsStatus} · ${snapshot.clock}`
      : connectionMode === "connecting"
        ? `Connecting · ${snapshot.clock}`
        : `Local fallback · ${snapshot.clock}`;

  const liveBadgeCompactText =
    connectionMode === "backend"
      ? `Live · ${wsStatus === "connected" ? "WS" : wsStatus} · ${snapshot.clock}`
      : connectionMode === "connecting"
        ? `Connecting · ${snapshot.clock}`
        : `Local · ${snapshot.clock}`;

  const showLivePing =
    !prefersReducedMotion &&
    ((connectionMode === "backend" && wsStatus === "connected") ||
      wsStatus === "reconnecting" ||
      wsStatus === "connecting" ||
      connectionMode === "connecting");

  const heartbeatTone: "marigold" | "teal" | "alarm" =
    connectionMode === "connecting" ||
    wsStatus === "connecting" ||
    wsStatus === "reconnecting"
      ? "teal"
      : activeIncidentCount > 0 &&
          (!isLiveTicking ||
            connectionMode !== "backend" ||
            wsStatus !== "connected")
        ? "alarm"
        : "marigold";

  const heartbeatActive =
    isLiveTicking ||
    connectionMode === "connecting" ||
    wsStatus === "connecting" ||
    wsStatus === "reconnecting";

  return (
    <header className="sticky top-0 z-30 border-b border-rule-dark/80 bg-graphite/95 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-5 lg:px-6 xl:flex-nowrap xl:gap-3">
        {/* Left: mobile menu + heading + live status + subtitle */}
        <div className="flex min-w-0 shrink items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface transition-colors hover:border-surface lg:hidden"
            aria-label="Open navigation menu"
          >
            <Menu className="h-4 w-4" />
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 xl:flex-nowrap">
              <h1 className="truncate whitespace-nowrap font-display text-[19px] font-semibold leading-tight text-surface xl:text-[20px]">
                {headingText}
              </h1>

              <span
                title={liveBadgeFullText}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-forest/15 bg-mint px-2 py-0.5 text-[11px] font-medium text-surface tabular-nums"
              >
                <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                  {showLivePing && (
                    <span
                      className={cn(
                        "absolute inline-flex h-full w-full animate-ping rounded-full opacity-60",
                        liveBadgeDotClass,
                      )}
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={cn(
                      "relative inline-flex h-2 w-2 rounded-full",
                      liveBadgeDotClass,
                    )}
                  />
                </span>
                <span className="2xl:hidden">{liveBadgeCompactText}</span>
                <span className="hidden 2xl:inline">{liveBadgeFullText}</span>
              </span>

              <button
                type="button"
                onClick={() => setActiveSection("settings")}
                title="View backend & database health in Settings"
                className="hidden shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-rule-dark bg-panel-dark px-2 py-0.5 text-[11px] font-medium text-soft-dark transition-all hover:border-forest/40 hover:text-surface min-[1400px]:inline-flex"
              >
                <Database className="h-3 w-3 shrink-0 text-teal-text" />
                {dbHealth?.database_reachable
                  ? "Postgres DB"
                  : dbHealth?.supabase_rest_reachable
                    ? "Supabase REST"
                    : connectionMode === "backend"
                      ? "Gateway Store"
                      : "Local Store"}
              </button>
            </div>
            <p className="mt-0.5 truncate text-[12px] text-soft-dark">
              {activeCityLabel ?? "South-East Bengaluru"}
              {selectedLocality !== "All locations"
                ? ` · ${selectedLocality}`
                : ` · ${activeCityMeta ?? "5 dark store zones"}`}
              {rawRegime !== "NORMAL"
                ? ` · ${rawRegime.replaceAll("_", " ").toLowerCase()}`
                : ""}
            </p>
          </div>
        </div>

        {/* Right controls — single razor-sharp row at xl/1440px */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5 sm:flex-initial xl:shrink-0 xl:flex-nowrap">
          <div className="hidden h-8 items-center gap-1 rounded-[10px] border border-rule-dark bg-panel-dark px-2 min-[1560px]:flex">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-soft-dark" />
            <label htmlFor="header-locality-select" className="sr-only">
              Filter region
            </label>
            <select
              id="header-locality-select"
              value={selectedLocality}
              onChange={(e) => setSelectedLocality(e.target.value)}
              className="max-w-[120px] bg-panel-dark text-[12px] font-medium text-surface focus:outline-none"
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
            className="relative min-w-[200px] flex-1 sm:w-52 sm:flex-initial md:w-56 xl:w-[244px] 2xl:w-[268px]"
          >
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-soft-dark" />
            <input
              type="search"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search orders, riders..."
              aria-label="Global entity search"
              className="h-8 w-full rounded-[10px] border border-rule-dark bg-panel-dark pr-7 pl-8 text-[12.5px] text-surface transition-[border-color,box-shadow] placeholder:text-soft-dark focus:border-forest/60 focus:shadow-[0_0_0_2px_rgba(229,173,72,0.18)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear global search"
                className="absolute top-1/2 right-2 -translate-y-1/2 text-soft-dark transition-colors hover:text-surface"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}

            <AnimatePresence>
              {searchOpen && groupedResults && (
                <motion.div
                  initial={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, y: 6, scale: 0.985 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: 4, scale: 0.985 }
                  }
                  transition={{
                    duration: prefersReducedMotion ? 0 : 0.16,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  className="absolute right-0 left-0 z-50 mt-1.5 max-h-96 overflow-y-auto rounded-[12px] border border-rule-dark bg-panel-dark p-2 shadow-[0_12px_28px_rgba(25,44,38,0.14)] sm:left-auto sm:w-96"
                >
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
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <motion.button
            type="button"
            whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
            onClick={() => setIsLiveTicking(!isLiveTicking)}
            title={
              isLiveTicking
                ? "Pause simulated clock"
                : "Resume simulated clock"
            }
            aria-label={
              isLiveTicking ? "Pause simulated clock" : "Resume simulated clock"
            }
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface transition-colors hover:border-forest/40 hover:bg-track-dark sm:inline-flex"
          >
            {isLiveTicking ? (
              <Pause className="h-3.5 w-3.5 text-rain" />
            ) : (
              <Play className="h-3.5 w-3.5 text-ok-text" />
            )}
          </motion.button>

          <Link
            href={
              sessionId
                ? `/order?session_id=${encodeURIComponent(sessionId)}`
                : "/order"
            }
            title="Open customer checkout demo"
            aria-label="Open customer order demo"
            className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] border border-rule-dark bg-panel-dark px-2 text-[12px] font-medium text-soft-dark transition-all hover:-translate-y-[1px] hover:border-forest/40 hover:text-surface active:translate-y-0 md:inline-flex"
          >
            <ShoppingBag className="h-3.5 w-3.5 shrink-0 text-ok-text" />
            <span className="hidden min-[1360px]:inline">Order</span>
          </Link>

          <Link
            href={
              sessionId
                ? `/rider?session_id=${encodeURIComponent(sessionId)}`
                : "/rider"
            }
            title="Open mobile rider telemetry demo"
            aria-label="Open rider demo"
            className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] border border-rule-dark bg-panel-dark px-2 text-[12px] font-medium text-soft-dark transition-all hover:-translate-y-[1px] hover:border-forest/40 hover:text-surface active:translate-y-0 md:inline-flex"
          >
            <Bike className="h-3.5 w-3.5 shrink-0 text-teal-text" />
            <span className="hidden min-[1360px]:inline">Rider</span>
          </Link>

          <Link
            href={
              sessionId
                ? `/picker?session_id=${encodeURIComponent(sessionId)}`
                : "/picker"
            }
            title="Open dark-store handheld picker queue"
            aria-label="Open picker demo"
            className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] border border-rule-dark bg-panel-dark px-2 text-[12px] font-medium text-soft-dark transition-all hover:-translate-y-[1px] hover:border-forest/40 hover:text-surface active:translate-y-0 md:inline-flex"
          >
            <PackageCheck className="h-3.5 w-3.5 shrink-0 text-amber-text" />
            <span className="hidden min-[1360px]:inline">Picker</span>
          </Link>

          {onOpenMultiCity && (
            <motion.button
              type="button"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
              onClick={onOpenMultiCity}
              title={`Switch city (${activeCityLabel ?? "SE Bengaluru"})`}
              aria-label="Open multi-city selector"
              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] border border-rule-dark bg-panel-dark px-2 text-[12px] font-medium text-surface transition-all hover:-translate-y-[1px] hover:border-forest/50 hover:bg-track-dark"
            >
              <Globe2 className="h-3.5 w-3.5 shrink-0 text-teal-text" />
              <span className="hidden sm:inline">City</span>
            </motion.button>
          )}

          {onTogglePitch && (
            <motion.button
              type="button"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
              onClick={onTogglePitch}
              title="Toggle 90-second guided investor pitch storybar"
              aria-pressed={pitchOpen}
              aria-label="Toggle investor pitch storybar"
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] border px-2 text-[12px] font-semibold transition-all hover:-translate-y-[1px]",
                pitchOpen
                  ? "border-forest bg-forest text-sidebar-ink shadow-xs"
                  : "border-rule-dark bg-panel-dark text-surface hover:border-forest/50 hover:bg-track-dark",
              )}
            >
              <Presentation
                className={cn(
                  "h-3.5 w-3.5 shrink-0",
                  pitchOpen ? "text-pulse" : "text-amber-text",
                )}
              />
              <span className="hidden sm:inline">Pitch</span>
            </motion.button>
          )}

          {onOpenCopilot && (
            <motion.button
              type="button"
              whileHover={prefersReducedMotion ? undefined : { y: -1, scale: 1.02 }}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
              onClick={onOpenCopilot}
              title="Open Operations Copilot"
              aria-label="Open Operations Copilot"
              className="rf-cta-sheen inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] border border-forest/25 bg-mint px-2.5 text-[12px] font-semibold text-surface shadow-[0_1px_2px_rgba(25,44,38,0.06)] transition-colors hover:bg-forest hover:text-sidebar-ink"
            >
              <Sparkles className="relative z-10 h-3.5 w-3.5 shrink-0 text-amber-text" />
              <span className="relative z-10 hidden sm:inline">Copilot</span>
            </motion.button>
          )}

          <motion.button
            type="button"
            whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
            onClick={() => setActiveSection("alerts")}
            className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface transition-colors hover:border-forest/40 hover:bg-track-dark"
            aria-label={`${activeIncidentCount} active incidents`}
            title="Open alerts & recovery"
          >
            <motion.span
              key={`bell-${activeIncidentCount}`}
              initial={false}
              animate={
                !prefersReducedMotion && activeIncidentCount > 0
                  ? { rotate: [0, -14, 12, -8, 4, 0] }
                  : { rotate: 0 }
              }
              transition={{ duration: 0.52, ease: [0.22, 1, 0.36, 1] }}
              className="inline-flex items-center justify-center"
            >
              <Bell className="h-4 w-4" />
            </motion.span>
            <AnimatePresence mode="popLayout">
              {activeIncidentCount > 0 && (
                <motion.span
                  key={activeIncidentCount}
                  initial={
                    prefersReducedMotion
                      ? { opacity: 1, scale: 1 }
                      : { opacity: 0, scale: 0.35, y: -2 }
                  }
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.4 }
                  }
                  transition={
                    prefersReducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 600, damping: 18 }
                  }
                  className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-alarm px-1 text-[10px] font-semibold tabular-nums text-[#F4F5F0] shadow-xs"
                >
                  {activeIncidentCount}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
      </div>
      <HeaderHeartbeat active={heartbeatActive} tone={heartbeatTone} />
    </header>
  );
}
