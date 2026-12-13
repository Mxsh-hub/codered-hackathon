"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Compass,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Store,
  Truck,
} from "lucide-react";
import { PulseTrendLineChart } from "@/components/ui/analytics-primitives";
import { cn } from "@/lib";
import {
  deriveOrderDelayInfo,
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { BengaluruCity3D, type CameraPresetId } from "@/three/BengaluruCity3D";

export function OverviewView({
  onOpenCopilot,
}: {
  onOpenCopilot?: () => void;
}) {
  const {
    snapshot,
    snapshotRef,
    selectedLocality,
    selectedMapEntity,
    setSelectedMapEntity,
    setActiveSection,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedOrderId,
    incidents,
    settings,
    connectionMode,
    wsStatus,
    sessionId,
    rawRegime,
    baselineKpis,
    dbHealth,
    activeObstacles,
  } = usePulseOps();

  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>("overview");
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState(0);
  const [zoomStepTrigger, setZoomStepTrigger] = useState<{
    dir: "in" | "out";
    seq: number;
  } | null>(null);

  const kpis = useMemo(() => {
    const activeOrdersCount = snapshot.activeOrders.length;
    const activeRidersCount = snapshot.riders.filter(
      (r) => r.status !== "IDLE" && r.status !== "OFF_SHIFT",
    ).length;
    const totalRiders = snapshot.riders.filter(
      (r) => r.status !== "OFF_SHIFT",
    ).length;
    const completedDeliveries = snapshot.kpis.completedOrders;
    const pendingOrders = snapshot.stores.reduce(
      (sum, st) => sum + st.queueCount + st.pickingCount,
      0,
    );
    const atRiskOrders = snapshot.activeOrders.filter((ord) => {
      return deriveOrderDelayInfo(ord, snapshot).isDelayed;
    }).length;

    return {
      activeOrdersCount,
      activeRidersCount,
      totalRiders,
      completedDeliveries,
      pendingOrders,
      atRiskOrders,
    };
  }, [snapshot]);

  const networkHealth = useMemo(() => {
    const overloadedStores = snapshot.stores.filter(
      (st) => st.queueCount >= 8 || st.stockoutActive,
    ).length;
    const operationalStores = snapshot.stores.length - overloadedStores;
    const delayedRiders = snapshot.riders.filter(
      (r) => deriveRiderDelayInfo(r, snapshot).isDelayed,
    ).length;
    const activeIncidents = incidents.filter(
      (i) => i.status === "Active",
    ).length;

    return {
      operationalStores,
      overloadedStores,
      delayedRiders,
      activeIncidents,
    };
  }, [snapshot, incidents]);

  const hourlyOrderSeries = useMemo(
    () =>
      snapshot.kpis.hourly
        .filter((h) => h.orders > 0)
        .map((h) => ({
          label: h.label.slice(0, 5),
          value: h.orders,
          secondaryLabel: `${h.slaPct.toFixed(0)}% SLA${h.isRainHour ? " · Rain" : ""}`,
        })),
    [snapshot.kpis.hourly],
  );

  const priorityIncidents = useMemo(() => incidents.slice(0, 3), [incidents]);

  const selectedEntitySummary = useMemo(() => {
    if (!selectedMapEntity) return null;
    if (selectedMapEntity.type === "store") {
      const st = snapshot.stores.find((s) => s.id === selectedMapEntity.id);
      if (!st) return null;
      return {
        kind: "Dark store",
        title: `${st.code} · ${st.name}`,
        meta: st.stockoutActive
          ? "Stock-out exception active"
          : `${st.queueCount} queued · ${Math.round(st.pickerUtilization * 100)}% picker load`,
        onOpenModule: () => {
          setSelectedStoreId(st.id);
          setActiveSection("dark-stores");
        },
      };
    }
    if (selectedMapEntity.type === "rider") {
      const r = snapshot.riders.find((rd) => rd.id === selectedMapEntity.id);
      if (!r) return null;
      const delay = deriveRiderDelayInfo(r, snapshot);
      return {
        kind: "Rider",
        title: `${r.name} · ${r.status.replaceAll("_", " ").toLowerCase()}`,
        meta: delay.isDelayed
          ? `${delay.reason} (+${delay.delayMinutes}m)`
          : `${r.assignedOrderIds.length} assigned · ${resolveLocalityForPos(
              r.pos,
              r.assignedStoreId ?? r.homeStoreId,
            )}`,
        onOpenModule: () => {
          setSelectedRiderId(r.id);
          setActiveSection("riders");
        },
      };
    }
    const ord = snapshot.activeOrders.find((o) => o.id === selectedMapEntity.id);
    if (!ord) return null;
    const delay = deriveOrderDelayInfo(ord, snapshot);
    return {
      kind: "Order",
      title: `Order #${ord.id}`,
      meta: delay.isDelayed
        ? `${ord.status.replaceAll("_", " ").toLowerCase()} · ${delay.reason}`
        : `${ord.status.replaceAll("_", " ").toLowerCase()} · DS-${ord.assignedStoreId + 1}`,
      onOpenModule: () => {
        setSelectedOrderId(ord.id);
        setActiveSection("orders");
      },
    };
  }, [
    selectedMapEntity,
    snapshot,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedOrderId,
    setActiveSection,
  ]);

  const handleCameraPreset = (preset: CameraPresetId) => {
    setCameraPreset(preset);
    setCameraPresetTrigger((n) => n + 1);
  };

  return (
    <div className="space-y-4">
      {/* 1. Unified Soft Ivory Statistics Panel */}
      <section aria-label="Operational summary statistics">
        <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
          <div className="grid grid-cols-2 gap-y-4 md:grid-cols-3 lg:grid-cols-5 lg:gap-y-0 lg:divide-x lg:divide-rule-dark/80">
            <div className="pr-4">
              <p className="text-[13px] text-soft-dark">Active orders</p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-display text-[30px] font-semibold leading-none tabular-nums text-surface">
                  {kpis.activeOrdersCount}
                </span>
                <span className="text-[12px] text-soft-dark">in flight</span>
              </div>
            </div>

            <div className="lg:px-5">
              <p className="text-[13px] text-soft-dark">Active riders</p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-display text-[30px] font-semibold leading-none tabular-nums text-surface">
                  {kpis.activeRidersCount}
                </span>
                <span className="text-[13px] tabular-nums text-soft-dark">
                  / {kpis.totalRiders}
                </span>
              </div>
            </div>

            <div className="pr-4 lg:px-5">
              <p className="text-[13px] text-soft-dark">Completed today</p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-display text-[30px] font-semibold leading-none tabular-nums text-surface">
                  {kpis.completedDeliveries.toLocaleString("en-IN")}
                </span>
                <span className="text-[12px] font-medium tabular-nums text-ok-text">
                  {snapshot.kpis.withinSlaPct.toFixed(1)}% SLA
                </span>
              </div>
              {baselineKpis && (
                <p className="mt-1 text-[11px] tabular-nums text-soft-dark">
                  vs {baselineKpis.withinSlaPct.toFixed(1)}% baseline SLA
                </p>
              )}
            </div>

            <div className="lg:px-5">
              <p className="text-[13px] text-soft-dark">Pending pick queue</p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="font-display text-[30px] font-semibold leading-none tabular-nums text-surface">
                  {kpis.pendingOrders}
                </span>
                <span className="text-[12px] text-soft-dark">waiting</span>
              </div>
            </div>

            <div className="col-span-2 md:col-span-1 lg:pl-5">
              <p className="text-[13px] text-soft-dark">Orders at risk</p>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span
                  className={cn(
                    "font-display text-[30px] font-semibold leading-none tabular-nums",
                    kpis.atRiskOrders > 0
                      ? "text-alarm-text"
                      : "text-ok-text",
                  )}
                >
                  {kpis.atRiskOrders}
                </span>
                <span className="text-[12px] text-soft-dark">SLA watch</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Large Soft Ivory City Operations Container wrapping interactive 3D City */}
      <section aria-label="City operations 3D twin">
        <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-[17px] font-semibold text-surface">
                City operations
              </h2>
              <span className="rounded-full bg-mint px-2.5 py-0.5 text-[12px] font-medium text-surface">
                {cameraPreset === "topdown" ? "Top-down view" : "3D view"}
              </span>
              <span className="rounded-full border border-rule-dark bg-track-dark px-2.5 py-0.5 text-[11px] font-medium text-soft-dark">
                {connectionMode === "backend" && sessionId
                  ? `Session ${sessionId.slice(0, 8)} · ${wsStatus}`
                  : "Local twin mode"}
                {" · "}
                {rawRegime.replaceAll("_", " ")}
                {activeObstacles.filter((o) => o.active).length > 0
                  ? ` · ${activeObstacles.filter((o) => o.active).length} obstacles`
                  : ""}
              </span>
              <span className="hidden text-[13px] text-soft-dark sm:inline">
                · Click any dark store, scooter, or route
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleCameraPreset("overview")}
                className={cn(
                  "h-8 rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors",
                  cameraPreset === "overview"
                    ? "border-forest bg-forest text-sidebar-ink"
                    : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
                )}
              >
                3D view
              </button>
              <button
                type="button"
                onClick={() => handleCameraPreset("topdown")}
                className={cn(
                  "h-8 rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors",
                  cameraPreset === "topdown"
                    ? "border-forest bg-forest text-sidebar-ink"
                    : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
                )}
              >
                Top-down
              </button>
              <button
                type="button"
                onClick={() =>
                  setZoomStepTrigger((z) => ({
                    dir: "in",
                    seq: (z?.seq ?? 0) + 1,
                  }))
                }
                aria-label="Zoom in map"
                className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setZoomStepTrigger((z) => ({
                    dir: "out",
                    seq: (z?.seq ?? 0) + 1,
                  }))
                }
                aria-label="Zoom out map"
                className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedMapEntity(null);
                  handleCameraPreset("overview");
                }}
                aria-label="Reset camera"
                className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setActiveSection("live-operations")}
                className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-pulse px-3 text-[12px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
              >
                <Compass className="h-3.5 w-3.5" />
                Live map
              </button>
            </div>
          </div>

          <div className="relative h-[430px] w-full overflow-hidden rounded-[10px] border border-rule-dark sm:h-[500px]">
            <BengaluruCity3D
              snapshotRef={snapshotRef}
              snapshot={snapshot}
              cameraPreset={cameraPreset}
              cameraPresetTrigger={cameraPresetTrigger}
              zoomStepTrigger={zoomStepTrigger}
              selectedEntity={selectedMapEntity}
              onSelectEntity={setSelectedMapEntity}
              showLabels={settings.showMapLabels}
              showRoutes={settings.showRoutesByDefault}
              filterLocality={selectedLocality}
              reducedMotion={settings.reducedMotion}
              interactive
            />

            {selectedEntitySummary && (
              <div className="absolute right-3 bottom-3 left-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-forest/30 bg-panel-dark/95 px-4 py-3 backdrop-blur-sm sm:left-auto sm:min-w-[320px]">
                <div className="min-w-0">
                  <span className="text-[12px] font-medium text-amber-text">
                    {selectedEntitySummary.kind}
                  </span>
                  <p className="truncate font-display text-[15px] font-semibold text-surface">
                    {selectedEntitySummary.title}
                  </p>
                  <p className="truncate text-[13px] text-soft-dark">
                    {selectedEntitySummary.meta}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveSection("live-operations")}
                    className="h-8 rounded-[8px] border border-rule-dark bg-track-dark px-3 text-[12px] font-medium text-surface hover:border-surface"
                  >
                    Investigate
                  </button>
                  <button
                    type="button"
                    onClick={selectedEntitySummary.onOpenModule}
                    className="h-8 rounded-[8px] bg-pulse px-3 text-[12px] font-semibold text-ink hover:bg-pulse-deep hover:text-[#F4F5F0]"
                  >
                    Open module
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. Below City: Muted Mint Analytical Panel + Soft Ivory Network Health & Incidents */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Muted Mint Analytical Section */}
        <div className="rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-6">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[17px] font-semibold text-surface">
                  Order activity
                </h2>
                <span className="rounded-full bg-panel-dark px-2 py-0.5 text-[11px] font-medium text-soft-dark">
                  {dbHealth?.database_reachable
                    ? "Postgres + Supabase"
                    : dbHealth?.supabase_rest_reachable
                      ? "Supabase REST"
                      : "Gateway / Twin"}
                </span>
              </div>
              <p className="text-[13px] text-soft-dark">
                Hourly order throughput across 5 stores ({snapshot.kpis.avgDeliveryMin.toFixed(1)} min avg delivery
                {baselineKpis
                  ? ` vs ${baselineKpis.avgDeliveryMin.toFixed(1)} min baseline`
                  : ""}
                )
              </p>
            </div>
            <div className="flex items-center gap-3">
              {onOpenCopilot && (
                <button
                  type="button"
                  onClick={onOpenCopilot}
                  className="inline-flex items-center gap-1 rounded-[8px] border border-forest/25 bg-panel-dark px-2.5 py-1 text-[12px] font-medium text-surface hover:bg-forest hover:text-sidebar-ink"
                >
                  <Sparkles className="h-3 w-3 text-amber-text" />
                  Ask Copilot
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveSection("simulation-lab")}
                className="text-[12px] font-medium text-surface underline decoration-forest/30 underline-offset-4 hover:decoration-forest"
              >
                Simulation lab →
              </button>
            </div>
          </div>

          <PulseTrendLineChart
            series={hourlyOrderSeries}
            strokeColor="#477D85"
            heightClass="h-44"
            ariaLabel="Hourly simulated order activity curve"
          />

          <div className="mt-3 grid grid-cols-5 gap-2">
            {snapshot.stores.map((st) => {
              const pct = Math.round(st.pickerUtilization * 100);
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => {
                    setSelectedStoreId(st.id);
                    setActiveSection("dark-stores");
                  }}
                  className="rounded-[9px] border border-rule-dark/80 bg-panel-dark/75 p-2 text-left transition-colors hover:bg-panel-dark"
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold text-surface">
                    <span>{st.code}</span>
                    <span
                      className={
                        st.stockoutActive
                          ? "text-alarm-text"
                          : pct >= 85
                            ? "text-amber-text"
                            : "text-ok-text"
                      }
                    >
                      {pct}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-void">
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width] duration-500",
                        st.stockoutActive
                          ? "bg-alarm"
                          : pct >= 85
                            ? "bg-pulse"
                            : "bg-ok",
                      )}
                      style={{ width: `${Math.min(100, pct)}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Soft Ivory Network Health & Priority Incidents */}
        <div className="flex flex-col justify-between gap-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-6">
          <div>
            <div className="flex items-center justify-between border-b border-rule-dark pb-2.5">
              <div>
                <h2 className="font-display text-[17px] font-semibold text-surface">
                  Network health &amp; incidents
                </h2>
                <p className="text-[13px] text-soft-dark">
                  {snapshot.stores.length} stores active in catchment
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveSection("alerts")}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-surface underline decoration-rule-dark underline-offset-4 hover:decoration-surface"
              >
                Alerts console
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => setActiveSection("dark-stores")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Healthy stores</span>
                  <Store className="h-3.5 w-3.5 text-ok-text" />
                </div>
                <p className="mt-1 font-display text-[20px] font-semibold tabular-nums text-surface">
                  {networkHealth.operationalStores} / {snapshot.stores.length}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection("dark-stores")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Under load</span>
                  <AlertTriangle className="h-3.5 w-3.5 text-pulse" />
                </div>
                <p className="mt-1 font-display text-[20px] font-semibold tabular-nums text-surface">
                  {networkHealth.overloadedStores}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection("riders")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Delayed riders</span>
                  <Truck className="h-3.5 w-3.5 text-alarm-text" />
                </div>
                <p
                  className={cn(
                    "mt-1 font-display text-[20px] font-semibold tabular-nums",
                    networkHealth.delayedRiders > 0
                      ? "text-alarm-text"
                      : "text-surface",
                  )}
                >
                  {networkHealth.delayedRiders}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection("alerts")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Active alerts</span>
                  <span className="h-2 w-2 rounded-full bg-alarm" />
                </div>
                <p className="mt-1 font-display text-[20px] font-semibold tabular-nums text-surface">
                  {networkHealth.activeIncidents}
                </p>
              </button>
            </div>
          </div>

          <div className="space-y-2.5 border-t border-rule-dark pt-3">
            <p className="text-[13px] font-medium text-soft-dark">
              Priority incidents
            </p>
            {priorityIncidents.length === 0 ? (
              <p className="py-2 text-[13px] text-soft-dark">
                No active corridor or stock-out exceptions at {snapshot.clock}.
              </p>
            ) : (
              priorityIncidents.map((inc) => {
                const dotTone =
                  inc.severity === "Critical"
                    ? "bg-alarm"
                    : inc.severity === "Warning"
                      ? "bg-pulse"
                      : "bg-rain";
                return (
                  <div
                    key={inc.id}
                    className="flex items-start gap-2.5 rounded-[10px] border border-rule-dark/80 bg-track-dark/70 px-3 py-2"
                  >
                    <span
                      className={cn(
                        "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                        dotTone,
                      )}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 text-[12px] text-soft-dark">
                        <span>
                          {inc.timestamp} · {inc.affectedEntity}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              inc.targetView === "dark-stores" &&
                              typeof inc.targetId === "number"
                            ) {
                              setSelectedStoreId(inc.targetId);
                              setActiveSection("dark-stores");
                            } else if (
                              inc.targetView === "riders" &&
                              typeof inc.targetId === "number"
                            ) {
                              setSelectedRiderId(inc.targetId);
                              setActiveSection("riders");
                            } else {
                              setActiveSection("alerts");
                            }
                          }}
                          className="shrink-0 font-medium text-teal-text hover:underline"
                        >
                          Inspect →
                        </button>
                      </div>
                      <p className="text-[13px] font-medium text-surface">
                        {inc.title}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
