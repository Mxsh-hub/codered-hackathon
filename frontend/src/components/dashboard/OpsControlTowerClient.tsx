"use client";

import { useState } from "react";
import { AlertsPanel } from "@/components/alerts/AlertsPanel";
import { DarkStoresPanel } from "@/components/dashboard/DarkStoresPanel";
import { KpiCardsGrid } from "@/components/dashboard/KpiCardsGrid";
import { OpsSettingsPanel } from "@/components/dashboard/OpsSettingsPanel";
import { PerformanceAnalyticsSection } from "@/components/dashboard/PerformanceAnalyticsSection";
import { OpsHeader } from "@/components/layout/OpsHeader";
import { OpsSidebar } from "@/components/layout/OpsSidebar";
import { LiveOperationsMap } from "@/components/maps/LiveOperationsMap";
import { OrderOverviewSection } from "@/components/orders/OrderOverviewSection";
import { RiderOverviewTable } from "@/components/riders/RiderOverviewTable";
import { SimulationLabPreview } from "@/components/simulation/SimulationLabPreview";
import { OPS_NAV_ITEMS } from "@/constants";
import {
  MOCK_CUSTOMER_NODES,
  MOCK_DARK_STORES,
  MOCK_DELIVERY_PERFORMANCE,
  MOCK_DELIVERY_ROUTES,
  MOCK_KPI_METRICS,
  MOCK_MAP_RIDERS,
  MOCK_OPERATIONAL_ALERTS,
  MOCK_ORDERS_OVER_TIME,
  MOCK_ORDER_STAGES,
  MOCK_RIDER_RECORDS,
  MOCK_RIDER_UTILIZATION,
  MOCK_SAMPLE_ORDERS,
  VERIFIED_SC01_BENCHMARKS,
} from "@/services/mock/opsControlTower";
import type { OpsNavSection } from "@/types";

export function OpsControlTowerClient() {
  const [activeSection, setActiveSection] = useState<OpsNavSection>("overview");
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [acknowledgedAlertIds, setAcknowledgedAlertIds] = useState<string[]>(
    [],
  );

  const toggleAlertAcknowledge = (id: string) => {
    setAcknowledgedAlertIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const activeAlertCount = Math.max(
    0,
    MOCK_OPERATIONAL_ALERTS.length - acknowledgedAlertIds.length,
  );

  const activeNavItem =
    OPS_NAV_ITEMS.find((item) => item.id === activeSection) ?? OPS_NAV_ITEMS[0];

  const renderMainContent = () => {
    switch (activeSection) {
      case "live-operations":
        return (
          <div className="space-y-4">
            <LiveOperationsMap
              stores={MOCK_DARK_STORES}
              riders={MOCK_MAP_RIDERS}
              customers={MOCK_CUSTOMER_NODES}
              routes={MOCK_DELIVERY_ROUTES}
              searchQuery={searchQuery}
            />
            <DarkStoresPanel
              stores={MOCK_DARK_STORES}
              searchQuery={searchQuery}
            />
          </div>
        );
      case "orders":
        return (
          <div className="space-y-4">
            <KpiCardsGrid metrics={MOCK_KPI_METRICS} />
            <OrderOverviewSection
              stages={MOCK_ORDER_STAGES}
              sampleOrders={MOCK_SAMPLE_ORDERS}
              searchQuery={searchQuery}
            />
          </div>
        );
      case "riders":
        return (
          <div className="space-y-4">
            <RiderOverviewTable
              riders={MOCK_RIDER_RECORDS}
              searchQuery={searchQuery}
            />
            <PerformanceAnalyticsSection
              ordersSeries={MOCK_ORDERS_OVER_TIME}
              deliveryBands={MOCK_DELIVERY_PERFORMANCE}
              utilizationBands={MOCK_RIDER_UTILIZATION}
              verifiedBenchmarks={VERIFIED_SC01_BENCHMARKS}
            />
          </div>
        );
      case "dark-stores":
        return (
          <div className="space-y-4">
            <DarkStoresPanel
              stores={MOCK_DARK_STORES}
              searchQuery={searchQuery}
            />
            <LiveOperationsMap
              stores={MOCK_DARK_STORES}
              riders={MOCK_MAP_RIDERS}
              customers={MOCK_CUSTOMER_NODES}
              routes={MOCK_DELIVERY_ROUTES}
              searchQuery={searchQuery}
            />
          </div>
        );
      case "alerts":
        return (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="xl:col-span-5">
              <AlertsPanel
                alerts={MOCK_OPERATIONAL_ALERTS}
                searchQuery={searchQuery}
                acknowledgedIds={acknowledgedAlertIds}
                onToggleAcknowledge={toggleAlertAcknowledge}
              />
            </div>
            <div className="xl:col-span-7">
              <LiveOperationsMap
                stores={MOCK_DARK_STORES}
                riders={MOCK_MAP_RIDERS}
                customers={MOCK_CUSTOMER_NODES}
                routes={MOCK_DELIVERY_ROUTES}
                searchQuery={searchQuery}
              />
            </div>
          </div>
        );
      case "simulation-lab":
        return <SimulationLabPreview />;
      case "settings":
        return <OpsSettingsPanel />;
      case "overview":
      default:
        return (
          <div className="space-y-4">
            {/* 1. Shift Snapshot KPIs */}
            <KpiCardsGrid metrics={MOCK_KPI_METRICS} />

            {/* 2. South-East Bengaluru Daylight Dispatch Schematic + Alerts Feed */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="xl:col-span-8">
                <LiveOperationsMap
                  stores={MOCK_DARK_STORES}
                  riders={MOCK_MAP_RIDERS}
                  customers={MOCK_CUSTOMER_NODES}
                  routes={MOCK_DELIVERY_ROUTES}
                  searchQuery={searchQuery}
                />
              </div>
              <div className="xl:col-span-4">
                <AlertsPanel
                  alerts={MOCK_OPERATIONAL_ALERTS}
                  searchQuery={searchQuery}
                  acknowledgedIds={acknowledgedAlertIds}
                  onToggleAcknowledge={toggleAlertAcknowledge}
                />
              </div>
            </div>

            {/* 3. Order Overview Pipeline */}
            <OrderOverviewSection
              stages={MOCK_ORDER_STAGES}
              sampleOrders={MOCK_SAMPLE_ORDERS}
              searchQuery={searchQuery}
            />

            {/* 4. Rider Overview Table */}
            <RiderOverviewTable
              riders={MOCK_RIDER_RECORDS}
              searchQuery={searchQuery}
            />

            {/* 5. Verified SC-01 Comparison + Simulated Analytics */}
            <PerformanceAnalyticsSection
              ordersSeries={MOCK_ORDERS_OVER_TIME}
              deliveryBands={MOCK_DELIVERY_PERFORMANCE}
              utilizationBands={MOCK_RIDER_UTILIZATION}
              verifiedBenchmarks={VERIFIED_SC01_BENCHMARKS}
            />
          </div>
        );
    }
  };

  return (
    <div className="flex min-h-screen bg-graphite text-surface">
      <OpsSidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        alertCount={activeAlertCount}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <OpsHeader
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          alertCount={activeAlertCount}
          onOpenAlerts={() => setActiveSection("alerts")}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          activeSectionLabel={activeNavItem.label}
        />

        <main className="flex-1 px-4 py-5 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-[1600px]">{renderMainContent()}</div>
        </main>
      </div>
    </div>
  );
}
