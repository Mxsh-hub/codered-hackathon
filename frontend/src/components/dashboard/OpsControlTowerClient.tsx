"use client";

import { useEffect, useState } from "react";
import { OpsHeader } from "@/components/layout/OpsHeader";
import { OpsSidebar } from "@/components/layout/OpsSidebar";
import { OverviewView } from "@/components/dashboard/OverviewView";
import { LiveMapView } from "@/components/maps/LiveMapView";
import { OrdersModule } from "@/components/orders/OrdersModule";
import { RidersModule } from "@/components/riders/RidersModule";
import { DarkStoresModule } from "@/components/dashboard/DarkStoresModule";
import { AlertsRecoveryModule } from "@/components/alerts/AlertsRecoveryModule";
import { SimulationLabModule } from "@/components/simulation/SimulationLabModule";
import { OpsSettingsPanel } from "@/components/dashboard/OpsSettingsPanel";
import { OperationsCopilotDrawer } from "@/components/dashboard/OperationsCopilotDrawer";
import { PulseOpsProvider, usePulseOps } from "@/stores/PulseOpsContext";
import type { OpsNavSection } from "@/types";

const VALID_SECTIONS: OpsNavSection[] = [
  "overview",
  "live-operations",
  "orders",
  "riders",
  "dark-stores",
  "alerts",
  "simulation-lab",
  "settings",
];

function OpsShellContent({ initialTab }: { initialTab?: string }) {
  const {
    activeSection,
    setActiveSection,
    activeIncidentCount,
    settings,
  } = usePulseOps();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);

  // Sync optional initial query param (?tab=simulation-lab etc.) on mount
  useEffect(() => {
    if (
      initialTab &&
      VALID_SECTIONS.includes(initialTab as OpsNavSection)
    ) {
      setActiveSection(initialTab as OpsNavSection);
    }
  }, [initialTab, setActiveSection]);

  const badgeCount = settings.enableIncidentAlerts ? activeIncidentCount : 0;

  return (
    <div
      className={`flex h-screen max-h-dvh w-full overflow-hidden bg-graphite text-surface lg:pl-[var(--sidebar-width)] lg:transition-[padding-left] lg:duration-200 lg:ease-out ${
        sidebarCollapsed ? "[--sidebar-width:68px]" : "[--sidebar-width:116px]"
      }`}
    >
      <OpsSidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        alertCount={badgeCount}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <OpsHeader
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenCopilot={() => setCopilotOpen(true)}
        />

        <main className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-5 sm:px-6 lg:px-7">
          {activeSection === "overview" && (
            <OverviewView onOpenCopilot={() => setCopilotOpen(true)} />
          )}
          {activeSection === "live-operations" && <LiveMapView />}
          {activeSection === "orders" && <OrdersModule />}
          {activeSection === "riders" && <RidersModule />}
          {activeSection === "dark-stores" && <DarkStoresModule />}
          {activeSection === "alerts" && <AlertsRecoveryModule />}
          {activeSection === "simulation-lab" && <SimulationLabModule />}
          {activeSection === "settings" && <OpsSettingsPanel />}
        </main>
      </div>

      <OperationsCopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
      />
    </div>
  );
}

export function OpsControlTowerClient({ initialTab }: { initialTab?: string }) {
  const resolvedInitial: OpsNavSection =
    initialTab && VALID_SECTIONS.includes(initialTab as OpsNavSection)
      ? (initialTab as OpsNavSection)
      : "overview";

  return (
    <PulseOpsProvider initialSection={resolvedInitial}>
      <OpsShellContent initialTab={initialTab} />
    </PulseOpsProvider>
  );
}
