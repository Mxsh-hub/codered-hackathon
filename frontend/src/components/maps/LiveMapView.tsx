"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ChevronRight,
  Cpu,
  Hexagon,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Waypoints,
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
import type { SelectedMapEntity } from "@/types";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { BengaluruCity3D, type CameraPresetId } from "@/three/BengaluruCity3D";

const StreetMapCanvas = dynamic(() => import("./StreetMapCanvas"), {
  ssr: false,
  loading: () => <div role="status" className="absolute inset-0 grid place-content-center bg-track-dark text-sm">Loading map…</div>,
});

export function LiveMapView({ street = false }: { street?: boolean }) {
  const {
    snapshot,
    snapshotRef,
    sessionId,
    selectedLocality,
    setSelectedLocality,
    selectedMapEntity,
    setSelectedMapEntity,
    setSelectedStoreId,
    setSelectedRiderId,
    setSelectedOrderId,
    setActiveSection,
    incidents,
    activeObstacles,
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
  const [showBatchArcs, setShowBatchArcs] = useState(true);
  const [showH3Heatmap, setShowH3Heatmap] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const layers = useMemo(() => ({
    showStores, showRiders, showDestinations, showRoutes, showBatchedOnly,
    showDelayedOnly, showDisruptions, showLabels, showBatchArcs, showH3Heatmap,
  }), [showStores, showRiders, showDestinations, showRoutes, showBatchedOnly,
    showDelayedOnly, showDisruptions, showLabels, showBatchArcs, showH3Heatmap,
  ]);

  const selectEntity = (entity: SelectedMapEntity | null) => {
    setSelectedMapEntity(entity);
    if (entity) setInspectorOpen(true);
  };

  const wrapperRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();
  const shouldReduceMotion = Boolean(
    prefersReducedMotion || settings.reducedMotion,
  );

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
    const ord = snapshot.activeOrders.find((o) => o.id === selectedMapEntity.id)
      ?? snapshot.recentDelivered.find((o) => o.id === selectedMapEntity.id);
    if (!ord) return null;
    const completed = ord.status === "DELIVERED" && ord.deliveredMin > 0;
    const delay = deriveOrderDelayInfo(ord, completed ? { ...snapshot, simMin: ord.deliveredMin } : snapshot);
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

  const entityKey = selectedMapEntity
    ? `${selectedMapEntity.type}-${selectedMapEntity.id}`
    : "empty";

  return (
    <div
      ref={wrapperRef}
      className={cn(
        "flex flex-col gap-3",
        isFullscreen && "h-screen bg-graphite p-4",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-rule-dark bg-panel-dark px-3.5 py-2.5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 whitespace-nowrap rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-medium text-surface">
            {street ? "OpenFreeMap · Simulation overlays" : "Simulated operations map"}
          </span>

          <select
            aria-label="Filter map locality"
            value={selectedLocality}
            onChange={(e) => setSelectedLocality(e.target.value)}
            className="h-8 max-w-[190px] rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[12.5px] text-surface transition-colors hover:border-forest/40 focus:outline-none"
          >
            {LOCALITY_FILTERS.map((loc) => (
              <option key={loc} value={loc}>
                {loc === "All locations" ? "All localities (5 stores)" : loc}
              </option>
            ))}
          </select>

          {street ? (
            <>
              <select
                aria-label="Focus dark store"
                value={selectedMapEntity?.type === "store" ? selectedMapEntity.id : ""}
                onChange={(event) => {
                  const id = event.target.value;
                  selectEntity(id === "" ? null : { type: "store", id: Number(id) });
                  if (id === "") setCameraPresetTrigger((value) => value + 1);
                }}
                className="h-8 max-w-[185px] rounded-control border border-rule-dark bg-track-dark px-2.5 text-[12.5px] text-surface"
              >
                <option value="">City overview</option>
                {snapshot.stores.map((store) => (
                  <option key={store.id} value={store.id}>{store.code} · {store.zone}</option>
                ))}
              </select>
              {showDisruptions && snapshot.isRaining && (
                <span className="rounded-full bg-rain-wash px-2 py-0.5 text-xs font-medium text-teal-text">Rain active</span>
              )}
              {showDisruptions && snapshot.fleetDropActive && (
                <span className="rounded-full bg-alarm-wash px-2 py-0.5 text-xs font-medium text-alarm-text">Fleet shortage</span>
              )}
            </>
          ) : (
            <>
              <select
                aria-label="Focus dark store camera"
                value={cameraPreset}
                onChange={(e) => focusPreset(e.target.value as CameraPresetId)}
                className="h-8 max-w-[185px] rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[12.5px] text-surface transition-colors hover:border-forest/40 focus:outline-none"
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

              <div className="inline-flex h-8 shrink-0 items-center rounded-[9px] border border-rule-dark bg-track-dark p-0.5">
                {(["3D", "2D"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => applyViewMode(m)}
                    className={cn(
                      "h-full whitespace-nowrap rounded-[7px] px-2.5 text-[12px] font-medium transition-colors",
                      viewMode === m
                        ? "bg-forest text-sidebar-ink"
                        : "text-soft-dark hover:text-surface",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </>
          )}

          <button
            type="button"
            onClick={() => setFiltersOpen((f) => !f)}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-colors",
              filtersOpen
                ? "border-forest bg-forest text-sidebar-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:border-forest/40 hover:text-surface",
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            Layers
          </button>
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              setZoomStepTrigger((z) => ({ dir: "in", seq: (z?.seq ?? 0) + 1 }))
            }
            aria-label="Zoom in"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark transition-colors hover:border-forest/40 hover:text-surface"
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
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark transition-colors hover:border-forest/40 hover:text-surface"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedMapEntity(null);
              if (street) setCameraPresetTrigger((value) => value + 1);
              else focusPreset(viewMode === "2D" ? "topdown" : "overview");
            }}
            aria-label="Reset camera"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark transition-colors hover:border-forest/40 hover:text-surface"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark transition-colors hover:border-forest/40 hover:text-surface"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveSection("engine-xray")}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border border-pulse/55 bg-pulse-wash px-2.5 text-[12px] font-semibold text-ink transition-colors hover:border-pulse hover:bg-pulse"
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>Engine X-Ray →</span>
          </button>
          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            aria-label={
              inspectorOpen ? "Collapse inspector" : "Expand inspector"
            }
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-colors",
              inspectorOpen
                ? "border-forest/40 bg-mint text-surface hover:border-forest"
                : "border-rule-dark bg-track-dark text-surface hover:border-forest/40",
            )}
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

      <AnimatePresence initial={false}>
        {filtersOpen && (
          <motion.div
            key="live-map-layers"
            initial={
              shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: -6 }
            }
            animate={{ opacity: 1, y: 0 }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: shouldReduceMotion ? 0 : 0.18,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="flex flex-wrap items-center gap-2 rounded-[14px] border border-rule-dark bg-mint px-4 py-2.5 text-[13px]"
          >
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
              {
                label: street ? "Batch routes" : "Batch arcs",
                state: showBatchArcs,
                set: setShowBatchArcs,
              },
              {
                label: "H3 heatmap",
                state: showH3Heatmap,
                set: setShowH3Heatmap,
              },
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
          </motion.div>
        )}
      </AnimatePresence>

      <div
        className={cn(
          "grid grid-cols-1 gap-4",
          inspectorOpen &&
            "min-[900px]:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_340px]",
        )}
      >
        <div
          className={cn(
            "relative min-w-0 overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
            isFullscreen
              ? "h-[calc(100vh-140px)]"
              : "h-[460px] sm:h-[520px] min-[900px]:h-[min(calc(100vh-228px),640px)] min-[900px]:min-h-[440px] xl:min-h-[500px]",
          )}
        >
          {street ? (
            <StreetMapCanvas
              sessionId={sessionId}
              snapshot={snapshot}
              obstacles={activeObstacles}
              locality={selectedLocality}
              layers={layers}
              selected={selectedMapEntity}
              onSelect={selectEntity}
              resetTrigger={cameraPresetTrigger}
              zoomStep={zoomStepTrigger}
              reducedMotion={shouldReduceMotion}
            />
          ) : (
            <BengaluruCity3D
              snapshotRef={snapshotRef}
              snapshot={snapshot}
              cameraPreset={cameraPreset}
              cameraPresetTrigger={cameraPresetTrigger}
              zoomStepTrigger={zoomStepTrigger}
              selectedEntity={selectedMapEntity}
              onSelectEntity={selectEntity}
              {...layers}
              filterLocality={selectedLocality}
              reducedMotion={settings.reducedMotion}
              interactive
            />
          )}

          {/* Compact X-Ray Overlay Toggle Chips */}
          <div className="absolute top-3 right-3 z-20 flex flex-nowrap items-center gap-1.5 rounded-[10px] border border-rule-dark bg-panel-dark/92 p-1 shadow-[0_4px_12px_rgba(25,44,38,0.08)] backdrop-blur-sm">
            <button
              type="button"
              onClick={() => setShowBatchArcs((v) => !v)}
              aria-pressed={showBatchArcs}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-semibold transition-colors",
                showBatchArcs
                  ? "border-pulse bg-pulse text-ink shadow-[0_1px_4px_rgba(229,173,72,0.3)]"
                  : "border-transparent bg-track-dark text-soft-dark hover:text-surface",
              )}
            >
              <Waypoints className="h-3.5 w-3.5" />
              {street ? "Batch routes" : "Batch arcs"}
            </button>
            <button
              type="button"
              onClick={() => setShowH3Heatmap((v) => !v)}
              aria-pressed={showH3Heatmap}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-semibold transition-colors",
                showH3Heatmap
                  ? "border-forest bg-forest text-sidebar-ink"
                  : "border-transparent bg-track-dark text-soft-dark hover:text-surface",
              )}
            >
              <Hexagon className="h-3.5 w-3.5" />
              H3 heatmap
            </button>
          </div>

          {/* Rapid Flow Map Legend */}
          <div className={cn(
            "pointer-events-none absolute left-3 right-3 z-20 flex w-fit max-w-[calc(100%-24px)] flex-wrap items-center gap-x-3.5 gap-y-1 rounded-[10px] border border-rule-dark bg-panel-dark/92 px-3.5 py-2 text-[12px] font-medium text-surface shadow-[0_4px_12px_rgba(25,44,38,0.08)] backdrop-blur-sm",
            street ? "bottom-9" : "bottom-3",
          )}>
            <span className="inline-flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-pulse shadow-[0_0_0_1px_#becbc3]" />
              Rapid Flow rider
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-rain shadow-[0_0_0_1px_#becbc3]" />
              Batched trip
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="h-3 w-3 rounded-full border-2 border-panel-dark bg-forest shadow-[0_0_0_1px_#becbc3]" />
              Dark store
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="h-3 w-3 rounded-full border-2 border-panel-dark bg-alarm shadow-[0_0_0_1px_#becbc3]" />
              Store stock-out
            </span>
            {street && (
              <span className="inline-flex items-center gap-1.5">
                <i className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-rain shadow-[0_0_0_1px_#becbc3]" />
                Order destination
              </span>
            )}
            {showBatchArcs && (
              <span className="inline-flex items-center gap-1.5">
                <i
                  className="h-1.5 w-4 rounded-full"
                  style={{
                    background:
                      "linear-gradient(90deg, #e5ad48 0%, #439784 65%, #bf6852 100%)",
                  }}
                />
                {street ? "Batch routes" : "Batch arcs"}
              </span>
            )}
            {showH3Heatmap && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <i
                    className="h-2.5 w-2.5 rounded-[2px] border border-[#5a9d82]"
                    style={{
                      background:
                        "linear-gradient(135deg, #5a9d82 0%, #e5ad48 100%)",
                    }}
                  />
                  H3 demand
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <i className="h-2.5 w-2.5 rounded-[2px] border border-[#2d5e67] bg-[#477d85]" />
                  Waterlog
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <i className="h-2.5 w-2.5 rounded-[2px] border border-[#8f4432] bg-[#bf6852]" />
                  Gridlock
                </span>
              </>
            )}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {inspectorOpen && (
            <motion.aside
              key="entity-inspector"
              initial={
                shouldReduceMotion
                  ? { opacity: 1 }
                  : { opacity: 0, x: 14 }
              }
              animate={{ opacity: 1, x: 0 }}
              exit={
                shouldReduceMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: 14 }
              }
              transition={{
                duration: shouldReduceMotion ? 0 : 0.22,
                ease: [0.22, 1, 0.36, 1],
              }}
              className={cn(
                "flex min-w-0 flex-col rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)]",
                isFullscreen
                  ? "h-[calc(100vh-140px)]"
                  : "min-[900px]:h-[min(calc(100vh-228px),640px)] min-[900px]:min-h-[440px] xl:min-h-[500px]",
              )}
            >
              <div className="flex items-center justify-between border-b border-rule-dark pb-2.5">
                <div>
                  <h2 className="font-display text-[15px] font-semibold text-surface">
                    Entity inspector
                  </h2>
                  <p className="text-[12px] text-soft-dark">
                    Contextual details for selected item
                  </p>
                </div>
                {selectedMapEntity && (
                  <button
                    type="button"
                    onClick={() => setSelectedMapEntity(null)}
                    className="rounded-[8px] px-2 py-1 text-[12px] font-medium text-soft-dark transition-colors hover:bg-track-dark hover:text-surface"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-0.5">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={entityKey}
                    initial={
                      shouldReduceMotion
                        ? { opacity: 1 }
                        : { opacity: 0, y: 8 }
                    }
                    animate={{ opacity: 1, y: 0 }}
                    exit={
                      shouldReduceMotion
                        ? { opacity: 0 }
                        : { opacity: 0, y: -4 }
                    }
                    transition={{
                      duration: shouldReduceMotion ? 0 : 0.18,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className="space-y-4"
                  >
                    {inspectedStore && (
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[12px] font-medium text-amber-text">
                              Dark store
                            </span>
                            <h3 className="truncate font-display text-[18px] font-semibold text-surface">
                              {inspectedStore.st.code} ·{" "}
                              {inspectedStore.st.name}
                            </h3>
                            <p className="text-[13px] text-soft-dark">
                              {inspectedStore.st.zone}
                            </p>
                          </div>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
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

                        <dl className="grid grid-cols-2 gap-3 rounded-[10px] border border-rule-dark bg-track-dark p-3 text-[13px]">
                          <div>
                            <dt className="text-[12px] text-soft-dark">
                              Order volume
                            </dt>
                            <dd className="font-semibold tabular-nums text-surface">
                              {inspectedStore.storeOrders.length} active
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[12px] text-soft-dark">
                              Dispatch queue
                            </dt>
                            <dd className="font-semibold tabular-nums text-surface">
                              {inspectedStore.st.queueCount +
                                inspectedStore.st.packedWaitCount}{" "}
                              waiting
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[12px] text-soft-dark">
                              Picker use
                            </dt>
                            <dd className="font-semibold tabular-nums text-surface">
                              {Math.round(
                                inspectedStore.st.pickerUtilization * 100,
                              )}
                              %
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[12px] text-soft-dark">
                              Inventory
                            </dt>
                            <dd className="font-semibold tabular-nums text-surface">
                              {inspectedStore.lowStock} SKUs low
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[12px] text-soft-dark">
                              Nearby riders
                            </dt>
                            <dd className="font-semibold tabular-nums text-surface">
                              {inspectedStore.storeRiders.length} riders
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[12px] text-soft-dark">
                              Incidents
                            </dt>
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
                          className="flex h-10 w-full items-center justify-between rounded-[10px] bg-pulse px-4 text-[13px] font-semibold text-ink transition-all hover:-translate-y-[1px] hover:bg-pulse-deep hover:text-[#F4F5F0]"
                        >
                          Open dark store workspace
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    )}

                    {inspectedRider && (
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[12px] font-medium text-teal-text">
                              Rider unit
                            </span>
                            <h3 className="truncate font-display text-[18px] font-semibold tabular-nums text-surface">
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
                              "shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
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

                        <dl className="space-y-2 rounded-[10px] border border-rule-dark bg-track-dark p-3 text-[13px]">
                          <div className="flex justify-between gap-2">
                            <dt className="text-soft-dark">Assigned orders</dt>
                            <dd className="text-right font-medium tabular-nums text-surface">
                              {inspectedRider.assignedOrders.length > 0
                                ? inspectedRider.assignedOrders
                                    .map((o) => `#${o.id}`)
                                    .join(", ")
                                : "Idle"}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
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
                                <dt className="text-soft-dark">
                                  Recovery action
                                </dt>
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
                          className="flex h-10 w-full items-center justify-between rounded-[10px] border border-rule-dark bg-track-dark px-4 text-[13px] font-medium text-surface transition-all hover:-translate-y-[1px] hover:border-forest/50"
                        >
                          Open in riders module
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    )}

                    {inspectedOrder && (
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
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
                              "shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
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

                        <dl className="space-y-2 rounded-[10px] border border-rule-dark bg-track-dark p-3 text-[13px]">
                          <div className="flex justify-between gap-2">
                            <dt className="text-soft-dark">Assigned rider</dt>
                            <dd className="font-medium tabular-nums text-surface">
                              {inspectedOrder.assignedRider?.name ??
                                "Unassigned"}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-soft-dark">Promised window</dt>
                            <dd className="font-medium tabular-nums text-surface">
                              {Math.round(inspectedOrder.ord.promisedSlaMin)}{" "}
                              min SLA
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-soft-dark">Delay</dt>
                            <dd
                              className={cn(
                                "text-right font-medium",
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
                          className="flex h-10 w-full items-center justify-between rounded-[10px] bg-pulse px-4 text-[13px] font-semibold text-ink transition-all hover:-translate-y-[1px] hover:bg-pulse-deep hover:text-[#F4F5F0]"
                        >
                          Open order detail
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    )}

                    {!selectedMapEntity && (
                      <div className="space-y-4">
                        <p className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-[12.5px] leading-relaxed text-soft-dark">
                          Click a dark store warehouse, delivery scooter, or
                          route on the map to isolate its trip and inspect
                          timing details.
                        </p>

                        <div>
                          <p className="mb-2 text-[12px] font-medium text-soft-dark">
                            Quick store focus
                          </p>
                          <div className="space-y-1.5">
                            {snapshot.stores.map((st, idx) => (
                              <button
                                key={st.id}
                                type="button"
                                onClick={() => {
                                  setSelectedMapEntity({
                                    type: "store",
                                    id: st.id,
                                  });
                                  focusPreset(`ds${idx}` as CameraPresetId);
                                }}
                                className="flex w-full items-center justify-between rounded-[10px] border border-rule-dark bg-track-dark px-3 py-2 text-left text-[13px] transition-[transform,border-color,background-color] duration-150 hover:-translate-y-[1px] hover:border-forest/45 hover:bg-panel-dark"
                              >
                                <span className="truncate font-medium text-surface">
                                  {st.code} · {st.name}
                                </span>
                                <span className="shrink-0 pl-2 text-[12px] tabular-nums text-soft-dark">
                                  {st.queueCount} queued
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>

                        {delayedOrdersList.length > 0 && (
                          <div>
                            <p className="mb-2 text-[12px] font-medium text-alarm-text">
                              Delayed orders on map ({delayedOrdersList.length})
                            </p>
                            <div className="space-y-1.5">
                              {delayedOrdersList.map(({ o, d }) => (
                                <button
                                  key={o.id}
                                  type="button"
                                  onClick={() =>
                                    setSelectedMapEntity({
                                      type: "order",
                                      id: o.id,
                                    })
                                  }
                                  className="flex w-full items-center justify-between rounded-[10px] border border-rule-dark bg-alarm-wash px-3 py-2 text-left text-[13px] transition-[transform,border-color] duration-150 hover:-translate-y-[1px] hover:border-alarm/50"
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
                  </motion.div>
                </AnimatePresence>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
