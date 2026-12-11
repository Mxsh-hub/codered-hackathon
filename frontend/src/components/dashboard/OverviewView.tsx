"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Compass,
  Minus,
  Plus,
  RotateCcw,
  Store,
  Truck,
} from "lucide-react";
import { cn } from "@/lib";
import {
  deriveOrderDelayInfo,
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { BengaluruCity3D, type CameraPresetId } from "@/three/BengaluruCity3D";

export function OverviewView() {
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
      riderPct:
        totalRiders > 0
          ? Math.round((activeRidersCount / totalRiders) * 100)
          : 0,
      atRiskPct:
        activeOrdersCount > 0
          ? Math.round((atRiskOrders / activeOrdersCount) * 100)
          : 0,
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
      {/* Compact Top Operational KPI Strip (Style Guide Metric Tile proportions) */}
      <section aria-label="Operational key metrics">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="flex flex-col gap-1.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
            <p className="text-[13px] text-soft-dark">Active orders</p>
            <div className="flex items-baseline gap-1.5">
              <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums text-surface">
                {kpis.activeOrdersCount}
              </span>
              <span className="text-[13px] text-soft-dark">in flight</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-track-dark">
              <div
                className="h-full rounded-full bg-rain transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, Math.round((kpis.activeOrdersCount / 160) * 100))}%`,
                }}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
            <p className="text-[13px] text-soft-dark">Active riders</p>
            <div className="flex items-baseline gap-1.5">
              <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums text-surface">
                {kpis.activeRidersCount}
              </span>
              <span className="text-[13px] tabular-nums text-soft-dark">
                / {kpis.totalRiders} fleet
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-track-dark">
              <div
                className="h-full rounded-full bg-pulse transition-[width] duration-500"
                style={{ width: `${kpis.riderPct}%` }}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
            <p className="text-[13px] text-soft-dark">Completed today</p>
            <div className="flex items-baseline gap-1.5">
              <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums text-surface">
                {kpis.completedDeliveries.toLocaleString("en-IN")}
              </span>
              <span className="ml-auto text-[13px] font-medium tabular-nums text-ok-text">
                {snapshot.kpis.withinSlaPct.toFixed(1)}% SLA
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-track-dark">
              <div
                className="h-full rounded-full bg-ok transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, Math.round(snapshot.kpis.withinSlaPct))}%`,
                }}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4">
            <p className="text-[13px] text-soft-dark">Pending pick queue</p>
            <div className="flex items-baseline gap-1.5">
              <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums text-surface">
                {kpis.pendingOrders}
              </span>
              <span className="text-[13px] text-soft-dark">queued</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-track-dark">
              <div
                className="h-full rounded-full bg-base transition-[width] duration-500"
                style={{
                  width: `${Math.min(100, Math.round((kpis.pendingOrders / 30) * 100))}%`,
                }}
              />
            </div>
          </div>

          <div className="col-span-2 flex flex-col gap-1.5 rounded-[6px] border border-rule-dark bg-panel-dark p-4 sm:col-span-1">
            <p className="text-[13px] text-soft-dark">Orders at risk</p>
            <div className="flex items-baseline gap-1.5">
              <span
                className={cn(
                  "font-display text-[28px] font-semibold leading-none tracking-[-0.01em] tabular-nums",
                  kpis.atRiskOrders > 0 ? "text-amber-text" : "text-ok-text",
                )}
              >
                {kpis.atRiskOrders}
              </span>
              <span className="text-[13px] text-soft-dark">SLA risk</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-track-dark">
              <div
                className="h-full rounded-full bg-alarm transition-[width] duration-500"
                style={{ width: `${Math.min(100, kpis.atRiskPct * 2)}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Main Content Grid: 3D Bengaluru City (~70%) + Health & Priority Incidents */}
      <section className="grid grid-cols-1 gap-3 xl:grid-cols-12">
        <div className="xl:col-span-8">
          <div className="overflow-hidden rounded-[6px] border border-rule-dark bg-panel-dark">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark px-4 py-3">
              <div>
                <h2 className="font-display text-[15px] font-semibold text-surface">
                  South-East Bengaluru digital twin
                </h2>
                <p className="text-[13px] text-soft-dark">
                  Click any dark store, scooter, or route to inspect live status
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleCameraPreset("overview")}
                  className={cn(
                    "h-8 rounded-[6px] border px-2.5 text-[13px] font-medium transition-colors",
                    cameraPreset === "overview"
                      ? "border-surface bg-track-dark text-surface"
                      : "border-rule-dark bg-panel-dark text-soft-dark hover:bg-track-dark hover:text-surface",
                  )}
                >
                  3D overview
                </button>
                <button
                  type="button"
                  onClick={() => handleCameraPreset("topdown")}
                  className={cn(
                    "h-8 rounded-[6px] border px-2.5 text-[13px] font-medium transition-colors",
                    cameraPreset === "topdown"
                      ? "border-surface bg-track-dark text-surface"
                      : "border-rule-dark bg-panel-dark text-soft-dark hover:bg-track-dark hover:text-surface",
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
                  className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:bg-track-dark hover:text-surface"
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
                  className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:bg-track-dark hover:text-surface"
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
                  className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-panel-dark text-soft-dark hover:bg-track-dark hover:text-surface"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSection("live-operations")}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-pulse px-3 text-[13px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
                >
                  <Compass className="h-3.5 w-3.5" />
                  Live map
                </button>
              </div>
            </div>

            <div className="relative h-[430px] w-full sm:h-[520px]">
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
                <div className="absolute right-3 bottom-3 left-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-surface bg-panel-dark/95 px-4 py-3 backdrop-blur-sm sm:left-auto sm:min-w-[320px]">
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
                      className="h-8 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-surface hover:border-surface"
                    >
                      Investigate
                    </button>
                    <button
                      type="button"
                      onClick={selectedEntitySummary.onOpenModule}
                      className="h-8 rounded-[6px] bg-pulse px-3 text-[13px] font-medium text-ink hover:bg-pulse-deep hover:text-[#F7F9F8]"
                    >
                      Open module
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Network Health + Alert Feed */}
        <div className="space-y-3 xl:col-span-4">
          <div className="rounded-[6px] border border-rule-dark bg-panel-dark p-4">
            <div className="flex items-center justify-between border-b border-rule-dark pb-2.5">
              <h2 className="font-display text-[15px] font-semibold text-surface">
                Network health
              </h2>
              <span className="text-[13px] tabular-nums text-soft-dark">
                Avg {snapshot.kpis.avgDeliveryMin.toFixed(1)} min
              </span>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setActiveSection("dark-stores")}
                className="rounded-[6px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[13px] text-soft-dark">
                  <span>Healthy stores</span>
                  <Store className="h-3.5 w-3.5 text-ok-text" />
                </div>
                <p className="mt-1 font-display text-[22px] font-semibold leading-none tabular-nums text-surface">
                  {networkHealth.operationalStores} / {snapshot.stores.length}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection("dark-stores")}
                className="rounded-[6px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[13px] text-soft-dark">
                  <span>Under pressure</span>
                  <AlertTriangle className="h-3.5 w-3.5 text-pulse" />
                </div>
                <p
                  className={cn(
                    "mt-1 font-display text-[22px] font-semibold leading-none tabular-nums",
                    networkHealth.overloadedStores > 0
                      ? "text-amber-text"
                      : "text-surface",
                  )}
                >
                  {networkHealth.overloadedStores}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection("riders")}
                className="rounded-[6px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[13px] text-soft-dark">
                  <span>Delayed riders</span>
                  <Truck className="h-3.5 w-3.5 text-alarm-text" />
                </div>
                <p
                  className={cn(
                    "mt-1 font-display text-[22px] font-semibold leading-none tabular-nums",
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
                className="rounded-[6px] border border-rule-dark bg-track-dark p-3 text-left transition-colors hover:border-surface"
              >
                <div className="flex items-center justify-between text-[13px] text-soft-dark">
                  <span>Active alerts</span>
                  <span className="h-2 w-2 rounded-full bg-alarm" />
                </div>
                <p className="mt-1 font-display text-[22px] font-semibold leading-none tabular-nums text-surface">
                  {networkHealth.activeIncidents}
                </p>
              </button>
            </div>
          </div>

          {/* Priority Incidents (Style Guide Alert Feed: 8px dot, timestamp first, plain message second) */}
          <div className="rounded-[6px] border border-rule-dark bg-panel-dark p-4">
            <div className="flex items-center justify-between border-b border-rule-dark pb-2.5">
              <h2 className="font-display text-[15px] font-semibold text-surface">
                Alert feed
              </h2>
              <button
                type="button"
                onClick={() => setActiveSection("alerts")}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-surface underline decoration-rule-dark underline-offset-4 hover:decoration-surface"
              >
                View all
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {priorityIncidents.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-soft-dark">
                No priority operational disruptions at {snapshot.clock}.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {priorityIncidents.map((inc) => {
                  const dotTone =
                    inc.severity === "Critical"
                      ? "bg-alarm"
                      : inc.severity === "Warning"
                        ? "bg-pulse"
                        : "bg-base";
                  return (
                    <div
                      key={inc.id}
                      className="flex gap-3 border-b border-rule-dark pb-3 last:border-b-0 last:pb-0"
                    >
                      <span
                        className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dotTone)}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[13px] text-soft-dark">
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
                        <p className="text-[14px] leading-[1.4] text-surface">
                          {inc.title}: {inc.shortExplanation}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
