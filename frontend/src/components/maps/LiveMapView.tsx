"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  ArrowLeft,
  ChevronRight,
  Clock,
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
  TrendingUp,
  Waypoints,
} from "lucide-react";
import { NetworkSummary } from "./NetworkSummary";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";
import { pulseApi } from "@/services/api";
import {
  buildStoreInventoryRows,
  deriveOrderDelayInfo,
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { buildLocalEngineTrace } from "@/services/xray/localEngineTrace";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { BengaluruCity3D, type CameraPresetId } from "@/three/BengaluruCity3D";
import type { EngineTraceResponse, SelectedMapEntity } from "@/types";

const StreetMapCanvas = dynamic(() => import("./StreetMapCanvas"), {
  ssr: false,
  loading: () => <div role="status" className="absolute inset-0 grid place-content-center bg-track-dark text-sm">Loading map…</div>,
});

export function LiveMapView({ street = false, notifications }: { street?: boolean; notifications?: React.ReactNode }) {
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
    connectionMode,
    rawRegime,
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
  const [forecastHorizonMin, setForecastHorizonMin] = useState<number>(0);
  const [traceData, setTraceData] = useState<EngineTraceResponse | null>(null);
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
  const inspectorRef = useRef<HTMLElement>(null);
  const rawRegimeRef = useRef(rawRegime);
  rawRegimeRef.current = rawRegime;
  const activeObstaclesRef = useRef(activeObstacles);
  activeObstaclesRef.current = activeObstacles;

  const prefersReducedMotion = useReducedMotion();
  const shouldReduceMotion = Boolean(
    prefersReducedMotion || settings.reducedMotion,
  );

  // Fetch ML H3 forecast + engine trace while H3 heatmap or +15m/+30m forecast is active
  const traceActive = showH3Heatmap || forecastHorizonMin > 0;
  useEffect(() => {
    if (!traceActive) return;

    let cancelled = false;
    let inFlightController: AbortController | null = null;

    const loadTrace = async () => {
      inFlightController?.abort();
      const controller = new AbortController();
      inFlightController = controller;

      if (connectionMode === "backend" && sessionId) {
        try {
          const res = await pulseApi.getEngineTrace(
            sessionId,
            controller.signal,
          );
          if (!cancelled) setTraceData(res);
          return;
        } catch {
          if (controller.signal.aborted || cancelled) return;
        }
      }

      if (!cancelled) {
        setTraceData(
          buildLocalEngineTrace({
            snapshot: snapshotRef.current,
            sessionId,
            rawRegime: rawRegimeRef.current,
            activeObstacles: activeObstaclesRef.current,
          }),
        );
      }
    };

    void loadTrace();
    const intervalId = window.setInterval(() => {
      void loadTrace();
    }, 8_000);

    return () => {
      cancelled = true;
      inFlightController?.abort();
      window.clearInterval(intervalId);
    };
  }, [traceActive, connectionMode, sessionId, snapshotRef]);

  const applyForecastHorizon = (minutes: number) => {
    const clamped = Math.max(0, Math.min(30, Math.round(minutes)));
    setForecastHorizonMin(clamped);
    if (clamped > 0 && !showH3Heatmap) {
      setShowH3Heatmap(true);
    }
  };

  const toggleH3Heatmap = () => {
    setShowH3Heatmap((prev) => {
      const next = !prev;
      if (!next) setForecastHorizonMin(0);
      return next;
    });
  };

  const topSurgeStore = useMemo(() => {
    const stores = traceData?.hawkes_stores;
    if (!stores || stores.length === 0) return null;
    return [...stores].sort(
      (a, b) =>
        (b.ml_p90_orders_30m ?? b.expected_orders_30m) -
        (a.ml_p90_orders_30m ?? a.expected_orders_30m),
    )[0];
  }, [traceData]);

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
        .filter((x) => x.d.isDelayed),
    [snapshot],
  );

  const entityKey = selectedMapEntity
    ? `${selectedMapEntity.type}-${selectedMapEntity.id}`
    : "empty";

  // On narrow screens the inspector sits below the map. Reveal it when a
  // pin is selected while keeping the map in view whenever space permits.
  useEffect(() => {
    if (entityKey === "empty" || !inspectorOpen || window.matchMedia("(min-width: 64rem)").matches) return;
    inspectorRef.current?.scrollIntoView({ block: "nearest", behavior: shouldReduceMotion ? "auto" : "smooth" });
  }, [entityKey, inspectorOpen, shouldReduceMotion]);

  return (
    <div
      ref={wrapperRef}
      className={cn(
        "rf-map flex h-full flex-col gap-3",
        isFullscreen && "h-screen bg-graphite p-4",
      )}
    >
      <div className="rf-map-toolbar flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-rule-dark bg-panel-dark p-3">
        <div className="rf-map-filters flex min-w-0 flex-wrap items-center gap-2">
          <select
            aria-label="Filter map locality"
            value={selectedLocality}
            onChange={(e) => { setSelectedLocality(e.target.value); selectEntity(null); }}
            className="h-8 max-w-[190px] rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[12.5px] text-surface transition-colors hover:border-forest/40 focus:outline-none"
          >
            {LOCALITY_FILTERS.map((loc) => (
              <option key={loc} value={loc}>
                {loc === "All locations" ? "All localities" : loc}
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

              <div className="rf-view-toggle inline-flex shrink-0 items-center rounded-[9px] border border-rule-dark bg-track-dark p-0.5">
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
            title="Layers"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((f) => !f)}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-colors",
              filtersOpen
                ? "border-forest bg-forest text-sidebar-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:border-forest/40 hover:text-surface",
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            <span className="max-[440px]:sr-only">Layers</span>
          </button>
        </div>

        <div className="rf-map-actions flex shrink-0 flex-nowrap items-center gap-1.5">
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
            aria-label="Open Engine X-Ray"
            title="Open Engine X-Ray"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border border-stone-100 bg-stone-50 px-2.5 text-[13px] font-semibold text-stone-700 transition-colors hover:bg-stone-100"
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>Engine X-Ray</span>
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
                ? "border-[#bd3a19] bg-[#bd3a19] text-white hover:bg-[#95280e]"
                : "border-rule-dark bg-track-dark text-surface hover:border-forest/40",
            )}
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
            <span className="hidden xl:inline">Inspector</span>
          </button>
          {isFullscreen && notifications}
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
          "rf-map-grid grid flex-1 grid-cols-1 gap-4",
          inspectorOpen && "lg:grid-cols-[minmax(0,1fr)_294px] xl:grid-cols-[minmax(0,1fr)_324px]",
        )}
      >
        <div className="rf-map-card flex min-w-0 flex-col overflow-hidden rounded-2xl border border-rule-dark bg-panel-dark">
          <div className="relative min-h-0 flex-1 overflow-hidden">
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
              showBatchArcs={showBatchArcs}
              showH3Heatmap={showH3Heatmap}
              h3OverlayCells={traceData?.h3_cells}
              h3ForecastCells={traceData?.h3_forecast_cells}
              forecastHorizonMin={forecastHorizonMin}
              filterLocality={selectedLocality}
              reducedMotion={settings.reducedMotion}
              interactive
            />
          )}

          {/* Compact X-Ray Overlay & ML +30m Forecast Slider */}
          <div className="absolute top-3 right-3 z-20 flex max-w-[calc(100%-24px)] flex-col items-end gap-1.5">
            <div className="flex flex-wrap items-center justify-end gap-1.5 rounded-[11px] border border-rule-dark bg-panel-dark/94 p-1 shadow-[0_6px_18px_rgba(25,44,38,0.1)] backdrop-blur-sm">
              <button
                type="button"
                onClick={() => setShowBatchArcs((v) => !v)}
                aria-pressed={showBatchArcs}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-semibold transition-colors",
                  showBatchArcs
                    ? "border-[#e9bacb] bg-[#f4e1e8] text-[#772748]"
                    : "border-transparent bg-track-dark text-soft-dark hover:text-surface",
                )}
              >
                <Waypoints className="h-3.5 w-3.5" />
                {street ? "Batch routes" : "Batch arcs"}
              </button>
              <button
                type="button"
                onClick={toggleH3Heatmap}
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

              <span
                aria-hidden="true"
                className="mx-0.5 hidden h-5 w-px bg-rule-dark sm:inline-block"
              />

              {/* Now <-> ML +30m Forecast Horizon Control */}
              <div
                role="group"
                aria-label="ML demand forecast horizon"
                className="inline-flex h-7 items-center gap-1 rounded-[8px] border border-rule-dark bg-track-dark/95 px-1"
              >
                <Clock className="ml-1 hidden h-3 w-3 shrink-0 text-teal-text sm:block" />
                {([0, 15, 30] as const).map((horizon) => {
                  const active = forecastHorizonMin === horizon;
                  return (
                    <button
                      key={horizon}
                      type="button"
                      onClick={() => applyForecastHorizon(horizon)}
                      aria-pressed={active}
                      className={cn(
                        "h-5.5 whitespace-nowrap rounded-[6px] px-2 text-[11px] font-semibold tabular-nums transition-all",
                        active
                          ? horizon === 0
                            ? "bg-forest text-sidebar-ink"
                            : "bg-pulse text-ink shadow-[0_1px_4px_rgba(229,173,72,0.35)]"
                          : "text-soft-dark hover:bg-panel-dark hover:text-surface",
                      )}
                    >
                      {horizon === 0 ? "Now" : `+${horizon}m`}
                    </button>
                  );
                })}
                <div className="hidden items-center gap-1.5 pl-1 pr-1.5 md:flex">
                  <input
                    type="range"
                    min={0}
                    max={30}
                    step={5}
                    value={forecastHorizonMin}
                    onChange={(e) =>
                      applyForecastHorizon(Number(e.target.value))
                    }
                    aria-label="Forecast horizon in minutes"
                    className="h-1.5 w-16 cursor-pointer appearance-none rounded-full bg-rule-dark accent-[#e5ad48]"
                  />
                  <span className="w-8 text-right font-mono text-[10.5px] font-semibold tabular-nums text-surface">
                    {forecastHorizonMin === 0 ? "LIVE" : `+${forecastHorizonMin}m`}
                  </span>
                </div>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {forecastHorizonMin > 0 && (
                <motion.div
                  key="ml-forecast-pill"
                  initial={
                    shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: -4 }
                  }
                  animate={{ opacity: 1, y: 0 }}
                  exit={
                    shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }
                  }
                  transition={{
                    duration: shouldReduceMotion ? 0 : 0.18,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  className="pointer-events-none flex flex-wrap items-center gap-2 rounded-full border border-pulse/55 bg-forest/95 px-3 py-1 text-[11px] font-medium text-sidebar-ink shadow-[0_6px_18px_rgba(25,44,38,0.22)] backdrop-blur-sm"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full bg-pulse",
                        !shouldReduceMotion && "animate-pulse",
                      )}
                    />
                    <TrendingUp className="h-3 w-3 text-pulse" />
                    <span className="font-semibold text-[#faf9f4]">
                      LightGBM Tweedie + P90 ONNX · +{forecastHorizonMin}m surge
                      preview
                    </span>
                  </span>
                  {topSurgeStore && (
                    <span className="rounded-full bg-panel-dark/14 px-2 py-0.5 font-mono text-[10px] tabular-nums text-mint">
                      Peak {topSurgeStore.store_code} · P90{" "}
                      {(
                        topSurgeStore.ml_p90_orders_30m ??
                        topSurgeStore.expected_orders_30m
                      ).toFixed(1)}{" "}
                      ord/30m
                    </span>
                  )}
                  <span className="font-mono text-[10px] text-mint/85">
                    {traceData?.ml_demand_metrics?.loaded
                      ? `ONNX live${typeof traceData.ml_demand_metrics.inference_ms === "number" ? ` · ${traceData.ml_demand_metrics.inference_ms.toFixed(1)}ms` : ""}`
                      : "twin preview"}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          </div>
          {/* Map legend stays outside the interactive viewport. */}
          <div className="rf-map-legend flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-rule-dark px-4 py-3 text-[12.5px] font-medium">
            <span className="inline-flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-pulse shadow-[0_0_0_1px_#becbc3]" />
              Rider
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-rain shadow-[0_0_0_1px_#becbc3]" />
              Batched trip
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="size-3 rounded-[4px] bg-forest" />
              Dark store
            </span>
            {snapshot.stores.some((st) => st.stockoutActive) && showDisruptions && (
              <span className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-full bg-alarm" />Stock-out</span>
            )}
            {street && (
              <span className="inline-flex items-center gap-1.5">
                <i className="size-2.5 rounded-full bg-[#ef4773]" />
                Drop-off
              </span>
            )}
            {showBatchArcs && (
              <span className="inline-flex items-center gap-1.5">
                <i
                  className="h-1.5 w-4 rounded-full"
                  style={{
                    background:
                      street ? "repeating-linear-gradient(90deg, #983868 0 5px, transparent 5px 7px)" : "linear-gradient(90deg, #e5ad48, #439784, #bf6852)",
                  }}
                />
                {street ? "Batch routes" : "Batch arcs"}
              </span>
            )}
            {showH3Heatmap && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <i
                    className="h-2.5 w-3 rounded-[2px] border border-[#5a9d82]"
                    style={{
                      background:
                        forecastHorizonMin > 0
                          ? "linear-gradient(135deg, #5a9d82 0%, #e5ad48 56%, #bf6852 100%)"
                          : "linear-gradient(135deg, #5a9d82 0%, #e5ad48 100%)",
                    }}
                  />
                  {forecastHorizonMin > 0
                    ? `ML +${forecastHorizonMin}m surge`
                    : "H3 demand"}
                </span>
                {forecastHorizonMin > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-soft-dark">
                    <i className="h-2.5 w-1.5 rounded-[1px] bg-gradient-to-t from-[#5a9d82] via-[#e5ad48] to-[#bf6852]" />
                    Height = intensity
                  </span>
                )}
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
              ref={inspectorRef}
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
              className="rf-inspector flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-rule-dark bg-panel-dark p-4"
            >
              {selectedMapEntity && (
                <div className="mb-4 border-b border-rule-dark pb-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMapEntity(null);
                      wrapperRef.current?.scrollIntoView({ block: "start", behavior: shouldReduceMotion ? "auto" : "smooth" });
                    }}
                    className="inline-flex items-center gap-2 text-[14px] font-semibold text-orange-700 hover:underline"
                  >
                    <ArrowLeft size={16} /> Network overview
                  </button>
                </div>
              )}
              <div key={entityKey} className="min-h-0 flex-1 overflow-y-auto">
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
                            <span className="text-[12px] font-semibold text-orange-700">
                              Dark store
                            </span>
                            <h3 className="break-words font-display text-[18px] font-semibold leading-tight text-surface">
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
                            <span className="text-[12px] font-semibold text-orange-700">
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

                    {!inspectedStore && !inspectedOrder && !inspectedRider && (
                      <div className="space-y-4">
                        <NetworkSummary
                          delayed={delayedOrdersList.length}
                          onSelect={(entity) => {
                            selectEntity(entity);
                            if (!street) focusPreset(`ds${entity.id}` as CameraPresetId);
                          }}
                        />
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
