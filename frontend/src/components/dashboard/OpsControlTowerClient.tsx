"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Bell, Menu } from "lucide-react";
import { OpsHeader } from "@/components/layout/OpsHeader";
import { OpsSidebar } from "@/components/layout/OpsSidebar";
import { OverviewView } from "@/components/dashboard/OverviewView";
import { LiveMapView } from "@/components/maps/LiveMapView";
import { OrdersModule } from "@/components/orders/OrdersModule";
import { RidersModule } from "@/components/riders/RidersModule";
import { DarkStoresModule } from "@/components/dashboard/DarkStoresModule";
import { OpsNotificationCenter } from "@/components/alerts/OpsNotificationCenter";
import { SimulationLabModule } from "@/components/simulation/SimulationLabModule";
import { EngineXrayModule } from "@/components/xray/EngineXrayModule";
import { OpsSettingsPanel } from "@/components/dashboard/OpsSettingsPanel";
import { OperationsCopilotDrawer } from "@/components/dashboard/OperationsCopilotDrawer";
import {
  DEFAULT_CITY_PRESET,
  MultiCityModal,
} from "@/components/dashboard/MultiCityModal";
import { PitchStorybar } from "@/components/dashboard/PitchStorybar";
import { AmbientMeshBackdrop } from "@/components/ui/kinetic-primitives";
import { PulseOpsProvider, usePulseOps } from "@/stores/PulseOpsContext";
import type { CityConfigItem, OpsNavSection } from "@/types";

const VALID_SECTIONS: OpsNavSection[] = [
  "overview",
  "city-map",
  "street-map",
  "orders",
  "riders",
  "dark-stores",
  "simulation-lab",
  "engine-xray",
  "settings",
];

function OpsShellContent({ initialTab, initialSession }: { initialTab?: string; initialSession?: string }) {
  const {
    connectionMode,
    activeSection,
    setActiveSection,
    activeIncidentCount,
    settings,
    sessionId,
    jumpToMinute,
    applyChaosPreset,
  } = usePulseOps();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notification, setNotification] = useState<string | null | undefined>(
    initialTab === "alerts" ? null : undefined,
  );
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [pitchOpen, setPitchOpen] = useState(false);
  const [multiCityOpen, setMultiCityOpen] = useState(false);
  const [activeCity, setActiveCity] =
    useState<CityConfigItem>(DEFAULT_CITY_PRESET);
  const mainRef = useRef<HTMLElement>(null);
  const prefersReducedMotion = useReducedMotion();
  const shouldReduceMotion = Boolean(
    prefersReducedMotion || settings.reducedMotion,
  );

  // Sync optional initial query param (?tab=simulation-lab etc.) on mount
  useEffect(() => {
    if (
      initialTab &&
      VALID_SECTIONS.includes(initialTab as OpsNavSection)
    ) {
      setActiveSection(initialTab as OpsNavSection);
    }
  }, [initialTab, setActiveSection]);

  // Keep map links shareable without reloading the active simulation session.
  useEffect(() => {
    const url = new URL(window.location.href);
    const tab = url.searchParams.get("tab");
    const isMap = (value: string | null) => value === "street-map" || value === "city-map";
    if (tab === activeSection || (!isMap(activeSection) && !isMap(tab))) return;
    url.searchParams.set("tab", activeSection);
    window.history.replaceState(null, "", url);
  }, [activeSection]);

  // Smoothly reset main scroll position whenever active tab switches
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    if (el.scrollTop > 0) {
      el.scrollTo({
        top: 0,
        behavior: shouldReduceMotion ? "auto" : "smooth",
      });
    }
  }, [activeSection, shouldReduceMotion]);

  const badgeCount = settings.enableIncidentAlerts ? activeIncidentCount : 0;
  const openNotifications = (incidentId?: string) => setNotification(incidentId ?? null);
  const notificationButton = (
    <button
      type="button"
      onClick={() => openNotifications()}
      aria-label={badgeCount ? `Notifications, ${badgeCount} active` : "Notifications"}
      aria-haspopup="dialog"
      aria-expanded={notification !== undefined}
      className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface transition-colors hover:border-forest/40 hover:bg-track-dark"
    >
      <Bell className="h-4 w-4" aria-hidden="true" />
      {badgeCount > 0 && (
        <span className="absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-alarm px-1 text-[10px] font-semibold tabular-nums text-white" aria-hidden="true">
          {badgeCount}
        </span>
      )}
    </button>
  );

  if (initialSession && connectionMode !== "backend") {
    return (
      <main className="grid min-h-screen place-content-center gap-4 bg-graphite p-6 text-surface">
        <h1 className="text-xl font-semibold">
          {connectionMode === "connecting" ? "Connecting to your order…" : "Order simulation unavailable"}
        </h1>
        {connectionMode === "local-fallback" && (
          <>
            <p>The gateway may be offline or the session may have expired.</p>
            <a className="underline" href="/order">Return to checkout</a>
          </>
        )}
      </main>
    );
  }

  return (
    <div
      className={`flex h-screen max-h-dvh w-full overflow-hidden bg-graphite text-surface lg:pl-[var(--sidebar-width)] lg:transition-[padding-left] lg:duration-300 lg:ease-[cubic-bezier(0.22,1,0.36,1)] ${
        sidebarCollapsed ? "[--sidebar-width:68px]" : "[--sidebar-width:116px]"
      }`}
    >
      <OpsSidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {activeSection === "overview" ? (
          <OpsHeader
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            notifications={notificationButton}
            onOpenCopilot={() => setCopilotOpen(true)}
            activeCityLabel={activeCity.display_name}
            activeCityMeta={`${activeCity.stores.length} stores · ${activeCity.circuity_factor.toFixed(2)}x detour`}
            onOpenMultiCity={() => setMultiCityOpen(true)}
            pitchOpen={pitchOpen}
            onTogglePitch={() => setPitchOpen((p) => !p)}
          />
        ) : (
          <div className="flex shrink-0 items-center justify-between px-4 pt-3 sm:px-5 lg:justify-end lg:px-6">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="grid h-8 w-8 place-items-center rounded-[10px] border border-rule-dark bg-panel-dark text-surface lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>
            {notificationButton}
          </div>
        )}

        {activeSection === "overview" && pitchOpen && (
          <PitchStorybar
            open={pitchOpen}
            onClose={() => setPitchOpen(false)}
            sessionId={sessionId}
            onJumpToMinute={jumpToMinute}
            onApplyChaosPreset={(presetName) => applyChaosPreset(presetName)}
            onSelectSection={setActiveSection}
            onOpenCopilot={() => setCopilotOpen(true)}
            onOpenCfoCard={() => setActiveSection("simulation-lab")}
          />
        )}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {!shouldReduceMotion && (
            <AmbientMeshBackdrop variant="light" className="opacity-55" />
          )}
          <main
            ref={mainRef}
            className="relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-5 pb-12 sm:px-6 lg:px-7"
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={activeSection}
                initial={
                  shouldReduceMotion
                    ? { opacity: 1 }
                    : { opacity: 0, y: 12, scale: 0.992 }
                }
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={
                  shouldReduceMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: -6, scale: 0.995 }
                }
                transition={{
                  duration: shouldReduceMotion ? 0 : 0.26,
                  ease: [0.16, 1, 0.3, 1],
                }}
                className="min-h-full"
              >
                {activeSection === "overview" && (
                  <OverviewView
                    onOpenCopilot={() => setCopilotOpen(true)}
                    onOpenNotifications={openNotifications}
                  />
                )}
                {activeSection === "city-map" && <LiveMapView />}
                {activeSection === "street-map" && <LiveMapView street />}
                {activeSection === "orders" && <OrdersModule />}
                {activeSection === "riders" && <RidersModule />}
                {activeSection === "dark-stores" && (
                  <DarkStoresModule onOpenNotifications={openNotifications} />
                )}
                {activeSection === "simulation-lab" && <SimulationLabModule />}
                {activeSection === "engine-xray" && <EngineXrayModule />}
                {activeSection === "settings" && <OpsSettingsPanel />}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>

      <OpsNotificationCenter
        selection={notification}
        onSelect={setNotification}
        onClose={() => setNotification(undefined)}
      />

      <OperationsCopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
      />

      <MultiCityModal
        open={multiCityOpen}
        onClose={() => setMultiCityOpen(false)}
        activeCity={activeCity}
        onSelectCity={(city) => setActiveCity(city)}
      />
    </div>
  );
}

export function OpsControlTowerClient({ initialTab, initialSession }: { initialTab?: string; initialSession?: string }) {
  // Existing bookmarks and links from older dashboards should open Street Map.
  const tab = initialTab === "live-operations" || initialTab === "live-map" ? "street-map" : initialTab;
  const resolvedInitial: OpsNavSection =
    tab && VALID_SECTIONS.includes(tab as OpsNavSection)
      ? (tab as OpsNavSection)
      : "overview";

  return (
    <PulseOpsProvider initialSection={resolvedInitial} initialSession={initialSession}>
      <OpsShellContent initialTab={tab} initialSession={initialSession} />
    </PulseOpsProvider>
  );
}
