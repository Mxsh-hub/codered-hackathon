"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import {
  buildStoreInventoryRows,
  deriveOrderDelayInfo,
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { BengaluruCity3D, type CameraPresetId } from "@/three/BengaluruCity3D";

export function LiveMapView() {
  const {
    snapshot,
    snapshotRef,
    selectedLocality,
    setSelectedLocality,
    selectedMapEntity,
    setSelectedMapEntity,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedOrderId,
    setActiveSection,
    incidents,
    settings,
  } = usePulseOps();

  const [viewMode, setViewMode] = useState<"3D" | "2D">(
    settings.mapViewMode === "2d" ? "2D" : "3D",
  );
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>(
    settings.mapViewMode === "2d" ? "topdown" : "overview",
  );
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState(0);
  const [zoomStepTrigger, setZoomStepTrigger] = useState<{
    dir: "in" | "out";
    seq: number;
  } | null>(null);

  const [showStores, setShowStores] = useState(true);
  const [showRiders, setShowRiders] = useState(true);
  const [showDestinations, setShowDestinations] = useState(true);
  const [showRoutes, setShowRoutes] = useState(settings.showRoutesByDefault);
  const [showBatchedOnly, setShowBatchedOnly] = useState(false);
  const [showDelayedOnly, setShowDelayedOnly] = useState(false);
  const [showDisruptions, setShowDisruptions] = useState(true);
  const [showLabels, setShowLabels] = useState(settings.showMapLabels);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === wrapperRef.current);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = () => {
    if (!wrapperRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void wrapperRef.current.requestFullscreen();
    }
  };

  const applyViewMode = (mode: "3D" | "2D") => {
    setViewMode(mode);
    setCameraPreset(mode === "2D" ? "topdown" : "overview");
    setCameraPresetTrigger((n) => n + 1);
  };

  const focusPreset = (preset: CameraPresetId) => {
    setViewMode(preset === "topdown" ? "2D" : "3D");
    setCameraPreset(preset);
    setCameraPresetTrigger((n) => n + 1);
  };

  const inspectedStore = useMemo(() => {
    if (selectedMapEntity?.type !== "store") return null;
    const st = snapshot.stores.find((s) => s.id === selectedMapEntity.id);
    if (!st) return null;
    const skuRows = buildStoreInventoryRows(st);
    const lowStock = skuRows.filter((r) => r.status !== "Healthy").length;
    const storeRiders = snapshot.riders.filter(
      (r) => (r.assignedStoreId ?? r.homeStoreId) === st.id,
    );
    const storeOrders = snapshot.activeOrders.filter(
      (o) => o.assignedStoreId === st.id,
    );
    const relatedIncidents = incidents.filter(
      (i) =>
        i.affectedEntity.includes(st.code) ||
        i.affectedEntity.includes(st.name),
    );
    return { st, lowStock, storeRiders, storeOrders, relatedIncidents };
  }, [selectedMapEntity, snapshot, incidents]);

  const inspectedRider = useMemo(() => {
    if (selectedMapEntity?.type !== "rider") return null;
    const rider = snapshot.riders.find((r) => r.id === selectedMapEntity.id);
    if (!rider) return null;
    const delay = deriveRiderDelayInfo(rider, snapshot);
    const assignedOrders = snapshot.activeOrders.filter((o) =>
      rider.assignedOrderIds.includes(o.id),
    );
    return {
      rider,
      delay,
      locality: resolveLocalityForPos(
        rider.pos,
        rider.assignedStoreId ?? rider.homeStoreId,
      ),
      assignedOrders,
    };
  }, [selectedMapEntity, snapshot]);

  const inspectedOrder = useMemo(() => {
    if (selectedMapEntity?.type !== "order") return null;
    const ord = snapshot.activeOrders.find(
      (o) => o.id === selectedMapEntity.id,
    );
    if (!ord) return null;
    const delay = deriveOrderDelayInfo(ord, snapshot);
    const assignedRider = snapshot.riders.find((r) => r.id === ord.riderId);
    return {
      ord,
      delay,
      assignedRider,
      locality: resolveLocalityForPos(ord.pos, ord.assignedStoreId),
    };
  }, [selectedMapEntity, snapshot]);

  const delayedOrdersList = useMemo(
    () =>
      snapshot.activeOrders
        .map((o) => ({ o, d: deriveOrderDelayInfo(o, snapshot) }))
        .filter((x) => x.d.isDelayed)
        .slice(0, 6),
    [snapshot],
  );

  return (
    <div
      ref={wrapperRef}
      className={cn(
        "flex flex-col gap-3",
        isFullscreen && "h-screen bg-graphite p-4",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-rule-dark bg-panel-dark px-4 py-3 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-mint px-2.5 py-0.5 text-[12px] font-medium text-surface">
            Simulated operations map
          </span>

          <select
            aria-label="Filter map locality"
            value={selectedLocality}
            onChange={(e) => setSelectedLocality(e.target.value)}
            className="h-8 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] text-surface focus:outline-none"
          >
            {LOCALITY_FILTERS.map((loc) => (
              <option key={loc} value={loc}>
                {loc === "All locations" ? "All localities (5 stores)" : loc}
              </option>
            ))}
          </select>

          <select
            aria-label="Focus dark store camera"
            value={cameraPreset}
            onChange={(e) => focusPreset(e.target.value as CameraPresetId)}
            className="h-8 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] text-surface focus:outline-none"
          >
            <option value="overview">City overview (3D)</option>
            <option value="topdown">2D top-down plan</option>
            <option value="street">Street elevation</option>
            <option value="ds0">DS-1 · Koramangala</option>
            <option value="ds1">DS-2 · HSR Layout</option>
            <option value="ds2">DS-3 · Indiranagar</option>
            <option value="ds3">DS-4 · BTM Layout</option>
            <option value="ds4">DS-5 · Bellandur</option>
          </select>

          <div className="inline-flex h-8 items-center rounded-[9px] border border-rule-dark bg-track-dark p-0.5">
            {(["3D", "2D"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => applyViewMode(m)}
                className={cn(
                  "h-full rounded-[7px] px-2.5 text-[12px] font-medium transition-colors",
                  viewMode === m
                    ? "bg-forest text-sidebar-ink"
                    : "text-soft-dark hover:text-surface",
                )}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setFiltersOpen((f) => !f)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-[9px] border px-3 text-[13px] font-medium transition-colors",
              filtersOpen
                ? "border-forest bg-forest text-sidebar-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            Layers
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              setZoomStepTrigger((z) => ({ dir: "in", seq: (z?.seq ?? 0) + 1 }))
            }
            aria-label="Zoom in"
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
            aria-label="Zoom out"
            className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedMapEntity(null);
              focusPreset(viewMode === "2D" ? "topdown" : "overview");
            }}
            aria-label="Reset camera"
            className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark hover:text-surface"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            aria-label={
              inspectorOpen ? "Collapse inspector" : "Expand inspector"
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-surface hover:border-surface"
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Inspector</span>
          </button>
        </div>
      </div>

      {filtersOpen && (
        <div className="flex flex-wrap items-center gap-2 rounded-[14px] border border-rule-dark bg-mint px-4 py-2.5 text-[13px]">
          {[
            { label: "Dark stores", state: showStores, set: setShowStores },
            { label: "Riders", state: showRiders, set: setShowRiders },
            {
              label: "Destinations",
              state: showDestinations,
              set: setShowDestinations,
            },
            { label: "Routes", state: showRoutes, set: setShowRoutes },
            {
              label: "Batched only",
              state: showBatchedOnly,
              set: setShowBatchedOnly,
            },
            {
              label: "Delayed only",
              state: showDelayedOnly,
              set: setShowDelayedOnly,
            },
            {
              label: "Disruptions",
              state: showDisruptions,
              set: setShowDisruptions,
            },
            { label: "Labels", state: showLabels, set: setShowLabels },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => item.set(!item.state)}
              className={cn(
                "rounded-[9px] border px-3 py-1 text-[12px] font-medium transition-colors",
                item.state
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-rule-dark bg-panel-dark text-soft-dark hover:text-surface",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div
          className={cn(
            "relative overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
            inspectorOpen ? "lg:col-span-8" : "lg:col-span-12",
            isFullscreen ? "h-[calc(100vh-145px)]" : "h-[520px] sm:h-[600px]",
          )}
        >
          <BengaluruCity3D
            snapshotRef={snapshotRef}
            snapshot={snapshot}
            cameraPreset={cameraPreset}
            cameraPresetTrigger={cameraPresetTrigger}
            zoomStepTrigger={zoomStepTrigger}
            selectedEntity={selectedMapEntity}
            onSelectEntity={(ent) => {
              setSelectedMapEntity(ent);
              if (ent) setInspectorOpen(true);
            }}
            showStores={showStores}
            showRiders={showRiders}
            showDestinations={showDestinations}
            showRoutes={showRoutes}
            showBatchedOnly={showBatchedOnly}
            showDelayedOnly={showDelayedOnly}
            showDisruptions={showDisruptions}
            showLabels={showLabels}
            filterLocality={selectedLocality}
            reducedMotion={settings.reducedMotion}
            interactive
          />

          {/* Style Guide Map Legend */}
          <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-4 rounded-[6px] border border-rule-dark bg-[#ECF0EE]/95 px-3.5 py-2 text-[13px] text-[#12202B] backdrop-blur-sm">
            <span className="inline-flex items-center gap-2">
              <i className="h-2.5 w-2.5 rounded-full border border-[#F7F9F8] bg-pulse shadow-[0_0_0_1px_#B6C4C3]" />
              Rapid Flow rider
            </span>
            <span className="inline-flex items-center gap-2">
              <i className="h-3 w-3 rounded-full border border-[#F7F9F8] bg-rain shadow-[0_0_0_1px_#B6C4C3]" />
              Batched trip
            </span>
            <span className="inline-flex items-center gap-2">
              <i className="h-3.5 w-3.5 rounded-full border-2 border-[#F7F9F8] bg-[#12202B] shadow-[0_0_0_1px_#B6C4C3]" />
              Dark store
            </span>
            <span className="inline-flex items-center gap-2">
              <i className="h-3.5 w-3.5 rounded-full border-2 border-[#F7F9F8] bg-alarm shadow-[0_0_0_1px_#B6C4C3]" />
              Store stock-out
            </span>
          </div>
        </div>

        {inspectorOpen && (
          <aside className="flex flex-col rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] lg:col-span-4">
            <div className="flex items-center justify-between border-b border-rule-dark pb-2.5">
              <div>
                <h2 className="font-display text-[15px] font-semibold text-surface">
                  Entity inspector
                </h2>
                <p className="text-[13px] text-soft-dark">
                  Contextual details for selected item
                </p>
              </div>
              {selectedMapEntity && (
                <button
                  type="button"
                  onClick={() => setSelectedMapEntity(null)}
                  className="text-[13px] font-medium text-soft-dark hover:text-surface"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="mt-3 flex-1 space-y-4 overflow-y-auto">
              {inspectedStore && (
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[12px] font-medium text-amber-text">
                        Dark store
                      </span>
                      <h3 className="font-display text-[18px] font-semibold text-surface">
                        {inspectedStore.st.code} · {inspectedStore.st.name}
                      </h3>
                      <p className="text-[13px] text-soft-dark">
                        {inspectedStore.st.zone}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                        inspectedStore.st.stockoutActive
                          ? TELEMETRY_TONE_BADGE.critical
                          : inspectedStore.st.queueCount >= 8
                            ? TELEMETRY_TONE_BADGE.warning
                            : TELEMETRY_TONE_BADGE.healthy,
                      )}
                    >
                      {inspectedStore.st.stockoutActive
                        ? "Stock-out"
                        : inspectedStore.st.queueCount >= 8
                          ? "High load"
                          : "Normal"}
                    </span>
                  </div>

                  <dl className="grid grid-cols-2 gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
                    <div>
                      <dt className="text-[12px] text-soft-dark">Order volume</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {inspectedStore.storeOrders.length} active
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-soft-dark">Dispatch queue</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {inspectedStore.st.queueCount +
                          inspectedStore.st.packedWaitCount}{" "}
                        waiting
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-soft-dark">Picker use</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {Math.round(inspectedStore.st.pickerUtilization * 100)}%
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-soft-dark">Inventory</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {inspectedStore.lowStock} SKUs low
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-soft-dark">Nearby riders</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {inspectedStore.storeRiders.length} riders
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-soft-dark">Incidents</dt>
                      <dd className="font-semibold tabular-nums text-surface">
                        {inspectedStore.relatedIncidents.length}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedStoreId(inspectedStore.st.id);
                      setActiveSection("dark-stores");
                    }}
                    className="flex h-10 w-full items-center justify-between rounded-[6px] bg-pulse px-4 text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
                  >
                    Open dark store workspace
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {inspectedRider && (
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[12px] font-medium text-teal-text">
                        Rider unit
                      </span>
                      <h3 className="font-display text-[18px] font-semibold tabular-nums text-surface">
                        {inspectedRider.rider.name}
                      </h3>
                      <p className="text-[13px] text-soft-dark">
                        {inspectedRider.locality} · DS-
                        {(inspectedRider.rider.assignedStoreId ??
                          inspectedRider.rider.homeStoreId) + 1}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                        inspectedRider.delay.isDelayed
                          ? TELEMETRY_TONE_BADGE.critical
                          : TELEMETRY_TONE_BADGE.healthy,
                      )}
                    >
                      {inspectedRider.rider.status
                        .replaceAll("_", " ")
                        .toLowerCase()}
                    </span>
                  </div>

                  <dl className="space-y-2 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Assigned orders</dt>
                      <dd className="font-medium tabular-nums text-surface">
                        {inspectedRider.assignedOrders.length > 0
                          ? inspectedRider.assignedOrders
                              .map((o) => `#${o.id}`)
                              .join(", ")
                          : "Idle"}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Delay status</dt>
                      <dd
                        className={cn(
                          "font-medium",
                          inspectedRider.delay.isDelayed
                            ? "text-alarm-text"
                            : "text-ok-text",
                        )}
                      >
                        {inspectedRider.delay.isDelayed
                          ? `+${inspectedRider.delay.delayMinutes} min`
                          : "On schedule"}
                      </dd>
                    </div>
                    {inspectedRider.delay.isDelayed && (
                      <>
                        <div>
                          <dt className="text-soft-dark">Delay reason</dt>
                          <dd className="mt-0.5 font-medium text-surface">
                            {inspectedRider.delay.reason} —{" "}
                            {inspectedRider.delay.explanation}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-soft-dark">Recovery action</dt>
                          <dd className="mt-0.5 text-teal-text">
                            {inspectedRider.delay.recoveryAction}
                          </dd>
                        </div>
                      </>
                    )}
                  </dl>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRiderId(inspectedRider.rider.id);
                      setActiveSection("riders");
                    }}
                    className="flex h-10 w-full items-center justify-between rounded-[6px] border border-rule-dark bg-track-dark px-4 text-[14px] font-medium text-surface hover:border-surface"
                  >
                    Open in riders module
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {inspectedOrder && (
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[12px] font-medium text-amber-text">
                        Order tracking
                      </span>
                      <h3 className="font-display text-[18px] font-semibold tabular-nums text-surface">
                        Order #{inspectedOrder.ord.id}
                      </h3>
                      <p className="text-[13px] text-soft-dark">
                        {inspectedOrder.locality} · DS-
                        {inspectedOrder.ord.assignedStoreId + 1}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                        inspectedOrder.delay.isDelayed
                          ? TELEMETRY_TONE_BADGE.critical
                          : TELEMETRY_TONE_BADGE.neutral,
                      )}
                    >
                      {inspectedOrder.ord.status
                        .replaceAll("_", " ")
                        .toLowerCase()}
                    </span>
                  </div>

                  <dl className="space-y-2 rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px]">
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Assigned rider</dt>
                      <dd className="font-medium tabular-nums text-surface">
                        {inspectedOrder.assignedRider?.name ?? "Unassigned"}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Promised window</dt>
                      <dd className="font-medium tabular-nums text-surface">
                        {Math.round(inspectedOrder.ord.promisedSlaMin)} min SLA
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-soft-dark">Delay</dt>
                      <dd
                        className={cn(
                          "font-medium",
                          inspectedOrder.delay.isDelayed
                            ? "text-alarm-text"
                            : "text-ok-text",
                        )}
                      >
                        {inspectedOrder.delay.isDelayed
                          ? `${inspectedOrder.delay.reason} (+${inspectedOrder.delay.delayMinutes}m)`
                          : "On time"}
                      </dd>
                    </div>
                    {inspectedOrder.delay.isDelayed && (
                      <div>
                        <dt className="text-soft-dark">Recovery</dt>
                        <dd className="mt-0.5 text-teal-text">
                          {inspectedOrder.delay.recoveryAction}
                        </dd>
                      </div>
                    )}
                  </dl>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedOrderId(inspectedOrder.ord.id);
                      setActiveSection("orders");
                    }}
                    className="flex h-10 w-full items-center justify-between rounded-[6px] bg-pulse px-4 text-[14px] font-medium text-ink transition-colors hover:bg-pulse-deep hover:text-[#F7F9F8]"
                  >
                    Open order detail
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {!selectedMapEntity && (
                <div className="space-y-4">
                  <p className="rounded-[6px] border border-rule-dark bg-track-dark p-3 text-[13px] leading-relaxed text-soft-dark">
                    Click a dark store warehouse, delivery scooter, or route on
                    the map to isolate its trip and inspect timing details.
                  </p>

                  <div>
                    <p className="mb-2 text-[13px] font-medium text-soft-dark">
                      Quick store focus
                    </p>
                    <div className="space-y-1.5">
                      {snapshot.stores.map((st, idx) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => {
                            setSelectedMapEntity({ type: "store", id: st.id });
                            focusPreset(`ds${idx}` as CameraPresetId);
                          }}
                          className="flex w-full items-center justify-between rounded-[6px] border border-rule-dark bg-track-dark px-3 py-2 text-left text-[13px] hover:border-surface"
                        >
                          <span className="font-medium text-surface">
                            {st.code} · {st.name}
                          </span>
                          <span className="text-[12px] tabular-nums text-soft-dark">
                            {st.queueCount} queued
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {delayedOrdersList.length > 0 && (
                    <div>
                      <p className="mb-2 text-[13px] font-medium text-alarm-text">
                        Delayed orders on map ({delayedOrdersList.length})
                      </p>
                      <div className="space-y-1.5">
                        {delayedOrdersList.map(({ o, d }) => (
                          <button
                            key={o.id}
                            type="button"
                            onClick={() =>
                              setSelectedMapEntity({ type: "order", id: o.id })
                            }
                            className="flex w-full items-center justify-between rounded-[6px] border border-rule-dark bg-alarm-wash px-3 py-2 text-left text-[13px]"
                          >
                            <span className="font-semibold tabular-nums text-surface">
                              #{o.id}
                            </span>
                            <span className="truncate pl-2 text-[12px] text-alarm-text">
                              {d.reason} (+{d.delayMinutes}m)
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
