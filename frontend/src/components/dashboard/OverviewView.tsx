"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AnimatePresence,
  animate,
  motion,
} from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  AlertTriangle,
  Bike,
  CircleCheck,
  Package,
  ClipboardList,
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
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import { cn } from "@/lib";
import { resolveRuntimeProvenance } from "@/lib/provenance";
import {
  deriveOrderDelayInfo,
  deriveRiderDelayInfo,
  resolveLocalityForPos,
} from "@/services/simulation/operationalAdapter";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { BengaluruCity3D, type CameraPresetId } from "@/three/BengaluruCity3D";

function AnimatedMetricValue({
  value,
  formatter,
  reducedMotion,
  className,
}: {
  value: number;
  formatter?: (val: number) => string;
  reducedMotion: boolean;
  className?: string;
}) {
  const [displayValue, setDisplayValue] = useState<number>(value);
  const [flash, setFlash] = useState(false);
  const prevRef = useRef<number>(value);

  useEffect(() => {
    const from = prevRef.current;
    if (from === value) return;
    prevRef.current = value;

    if (reducedMotion) {
      setDisplayValue(value);
      return;
    }

    setFlash(true);
    const flashTimer = window.setTimeout(() => setFlash(false), 520);
    const controls = animate(from, value, {
      duration: 0.42,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (latest) => setDisplayValue(Math.round(latest)),
    });

    return () => {
      window.clearTimeout(flashTimer);
      controls.stop();
    };
  }, [value, reducedMotion]);

  const rendered = formatter
    ? formatter(displayValue)
    : String(displayValue);

  return (
    <span
      className={cn(
        "rounded-[6px] transition-[background-color,box-shadow] duration-500 tabular-nums",
        flash && "bg-pulse-wash/75 shadow-[0_0_0_3px_rgba(247,232,202,0.55)]",
        className,
      )}
    >
      {rendered}
    </span>
  );
}

function TelemetryKpiCell({
  children,
  triggerKey,
  tone = "pulse",
  index,
  reducedMotion,
  className,
}: {
  children: React.ReactNode;
  triggerKey: number;
  tone?: "pulse" | "ok" | "rain" | "alarm";
  index: number;
  reducedMotion: boolean;
  className?: string;
}) {
  const [highlight, setHighlight] = useState(false);
  const prevKeyRef = useRef(triggerKey);

  useEffect(() => {
    if (prevKeyRef.current === triggerKey) return;
    prevKeyRef.current = triggerKey;
    if (reducedMotion) return;
    setHighlight(true);
    const timer = window.setTimeout(() => setHighlight(false), 680);
    return () => window.clearTimeout(timer);
  }, [triggerKey, reducedMotion]);

  const { icon: Icon, palette } = [
    { icon: Package, palette: "text-orange-700" },
    { icon: Bike, palette: "text-[#87315b]" },
    { icon: CircleCheck, palette: "text-emerald-700" },
    { icon: ClipboardList, palette: "text-amber-700" },
    { icon: AlertTriangle, palette: "text-rose-700" },
  ][index];

  const toneBorderClass =
    tone === "alarm"
      ? "ring-alarm/50 shadow-[0_6px_18px_-10px_rgba(191,104,82,0.45)]"
      : tone === "ok"
        ? "ring-ok/50 shadow-[0_6px_18px_-10px_rgba(113,143,112,0.45)]"
        : tone === "rain"
          ? "ring-rain/50 shadow-[0_6px_18px_-10px_rgba(71,125,133,0.45)]"
          : "ring-pulse/60 shadow-[0_6px_18px_-10px_rgba(229,173,72,0.5)]";

  const toneBarColor =
    tone === "alarm"
      ? "#bf6852"
      : tone === "ok"
        ? "#718f70"
        : tone === "rain"
          ? "#477d85"
          : "#e5ad48";

  return (
    <motion.div
      initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      whileHover={reducedMotion ? undefined : { y: -2 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : {
              opacity: { duration: 0.24, delay: index * 0.04, ease: [0.22, 1, 0.36, 1] },
              y: { type: "spring", stiffness: 420, damping: 28 },
            }
      }
      className={cn(
        "rf-kpi group relative min-w-0 rounded-xl px-3 py-3 transition-shadow duration-300",
        palette,
        !reducedMotion &&
          "hover:bg-track-dark/70 hover:shadow-[0_10px_22px_-16px_rgba(25,44,38,0.3)]",
        highlight && !reducedMotion && cn("bg-pulse-wash/30 ring-1", toneBorderClass),
        className,
      )}
    >
      <AnimatePresence>
        {highlight && !reducedMotion && (
          <motion.span
            key={triggerKey}
            aria-hidden="true"
            initial={{ scaleX: 0, opacity: 0.95 }}
            animate={{ scaleX: 1, opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute inset-x-2 top-0 h-[2px] origin-left rounded-full"
            style={{ backgroundColor: toneBarColor }}
          />
        )}
      </AnimatePresence>
      <Icon className="absolute right-3 top-3 hidden size-[18px] min-[1300px]:block" />
      {children}
    </motion.div>
  );
}

export function OverviewView({
  onOpenCopilot,
  onOpenNotifications,
}: {
  onOpenCopilot?: () => void;
  onOpenNotifications: (incidentId?: string) => void;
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
    runtimeMode,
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
  const prefersReducedMotion = useReducedMotion();
  const shouldReduceMotion = Boolean(
    prefersReducedMotion || settings.reducedMotion,
  );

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

  const dataProvenance = resolveRuntimeProvenance({
    connectionMode,
    runtimeMode,
  });

  const liveActivityDot =
    connectionMode === "backend"
      ? wsStatus === "connected"
        ? "bg-ok"
        : wsStatus === "reconnecting" || wsStatus === "connecting"
          ? "bg-pulse"
          : "bg-alarm"
      : connectionMode === "connecting"
        ? "bg-pulse"
        : "bg-rain";

  const liveActivityLabel =
    connectionMode === "backend"
      ? wsStatus === "connected"
        ? "Live feed"
        : "WS syncing"
      : connectionMode === "connecting"
        ? "Connecting"
        : "Local twin";

  return (
    <div className="space-y-4">
      {/* 1. Unified Soft Ivory Statistics Panel */}
      <motion.section
        aria-label="Operational summary statistics"
        initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: shouldReduceMotion ? 0 : 0.28,
          ease: [0.22, 1, 0.36, 1],
        }}
      >
        <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] font-semibold text-soft-dark">
              Performance ·{" "}
              <span className="text-surface">
                {connectionMode === "backend"
                  ? runtimeMode.replaceAll("_", " ")
                  : "LOCAL TWIN"}
              </span>
            </p>
            <ProvenanceBadge provenance={dataProvenance} />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5 xl:gap-3">
            <TelemetryKpiCell
              triggerKey={kpis.activeOrdersCount}
              tone="pulse"
              index={0}
              reducedMotion={shouldReduceMotion}
              className="md:px-3 xl:px-4"
            >
              <p className="text-[12.5px] text-soft-dark xl:text-[13px]">
                Active orders
              </p>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 xl:gap-x-2">
                <AnimatedMetricValue
                  value={kpis.activeOrdersCount}
                  reducedMotion={shouldReduceMotion}
                  className="font-display text-[26px] font-semibold leading-none text-surface xl:text-[30px]"
                />
                <span className="whitespace-nowrap text-[11.5px] text-soft-dark xl:text-[12px]">
                  in flight
                </span>
              </div>
            </TelemetryKpiCell>

            <TelemetryKpiCell
              triggerKey={kpis.activeRidersCount}
              tone="rain"
              index={1}
              reducedMotion={shouldReduceMotion}
              className="md:px-3 xl:px-4"
            >
              <p className="text-[12.5px] text-soft-dark xl:text-[13px]">
                Active riders
              </p>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 xl:gap-x-2">
                <AnimatedMetricValue
                  value={kpis.activeRidersCount}
                  reducedMotion={shouldReduceMotion}
                  className="font-display text-[26px] font-semibold leading-none text-surface xl:text-[30px]"
                />
                <span className="whitespace-nowrap text-[12px] tabular-nums text-soft-dark xl:text-[13px]">
                  / {kpis.totalRiders}
                </span>
              </div>
            </TelemetryKpiCell>

            <TelemetryKpiCell
              triggerKey={kpis.completedDeliveries}
              tone="ok"
              index={2}
              reducedMotion={shouldReduceMotion}
              className="md:px-3 xl:px-4"
            >
              <p className="text-[12.5px] text-soft-dark xl:text-[13px]">
                Completed today
              </p>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 xl:gap-x-2">
                <AnimatedMetricValue
                  value={kpis.completedDeliveries}
                  formatter={(v) => v.toLocaleString("en-IN")}
                  reducedMotion={shouldReduceMotion}
                  className="font-display text-[26px] font-semibold leading-none text-surface xl:text-[30px]"
                />
                <span className="whitespace-nowrap text-[11.5px] font-medium tabular-nums text-ok-text xl:text-[12px]">
                  {snapshot.kpis.withinSlaPct.toFixed(1)}% SLA
                </span>
              </div>
              {baselineKpis && (
                <p className="mt-1 text-[11px] tabular-nums text-soft-dark">
                  vs {baselineKpis.withinSlaPct.toFixed(1)}% baseline SLA
                </p>
              )}
            </TelemetryKpiCell>

            <TelemetryKpiCell
              triggerKey={kpis.pendingOrders}
              tone="pulse"
              index={3}
              reducedMotion={shouldReduceMotion}
              className="md:px-3 xl:px-4"
            >
              <p className="text-[12.5px] text-soft-dark xl:text-[13px]">
                Pick queue
              </p>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 xl:gap-x-2">
                <AnimatedMetricValue
                  value={kpis.pendingOrders}
                  reducedMotion={shouldReduceMotion}
                  className="font-display text-[26px] font-semibold leading-none text-surface xl:text-[30px]"
                />
                <span className="whitespace-nowrap text-[11.5px] text-soft-dark xl:text-[12px]">
                  waiting
                </span>
              </div>
            </TelemetryKpiCell>

            <TelemetryKpiCell
              triggerKey={kpis.atRiskOrders}
              tone={kpis.atRiskOrders > 0 ? "alarm" : "ok"}
              index={4}
              reducedMotion={shouldReduceMotion}
              className="col-span-2 sm:col-span-1 md:px-3 xl:px-4"
            >
              <p className="text-[12.5px] text-soft-dark xl:text-[13px]">
                Orders at risk
              </p>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 xl:gap-x-2">
                <AnimatedMetricValue
                  value={kpis.atRiskOrders}
                  reducedMotion={shouldReduceMotion}
                  className={cn(
                    "font-display text-[26px] font-semibold leading-none xl:text-[30px]",
                    kpis.atRiskOrders > 0 ? "text-alarm-text" : "text-ok-text",
                  )}
                />
                <span className="whitespace-nowrap text-[11.5px] text-soft-dark xl:text-[12px]">
                  SLA watch
                </span>
              </div>
            </TelemetryKpiCell>
          </div>
        </div>
      </motion.section>

      {/* 2. Large Soft Ivory City Operations Container wrapping interactive 3D City */}
      <motion.section
        aria-label="City operations 3D twin"
        initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: shouldReduceMotion ? 0 : 0.32,
          delay: shouldReduceMotion ? 0 : 0.05,
          ease: [0.22, 1, 0.36, 1],
        }}
      >
        <div className="rounded-[14px] border border-rule-dark bg-panel-dark p-4 shadow-[0_1px_2px_rgba(25,44,38,0.04)] sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 xl:flex-nowrap">
            <div className="flex min-w-0 flex-wrap items-center gap-2 xl:flex-nowrap">
              <h2 className="shrink-0 whitespace-nowrap font-display text-[17px] font-semibold text-surface">
                City operations
              </h2>
              <span className="shrink-0 whitespace-nowrap rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-medium text-surface">
                {cameraPreset === "topdown" ? "Top-down view" : "3D view"}
              </span>
              <span className="truncate whitespace-nowrap rounded-full border border-rule-dark bg-track-dark px-2.5 py-0.5 text-[11px] font-medium text-soft-dark tabular-nums">
                {connectionMode === "backend" && sessionId
                  ? `Session ${sessionId.slice(0, 8)} · ${wsStatus}`
                  : "Local twin mode"}
                {" · "}
                {rawRegime.replaceAll("_", " ")}
                {activeObstacles.filter((o) => o.active).length > 0
                  ? ` · ${activeObstacles.filter((o) => o.active).length} obstacles`
                  : ""}
              </span>
              <span className="hidden shrink-0 whitespace-nowrap text-[12px] text-soft-dark 2xl:inline">
                · Click any dark store, scooter, or route
              </span>
            </div>

            <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleCameraPreset("overview")}
                className={cn(
                  "h-8 whitespace-nowrap rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors",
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
                  "h-8 whitespace-nowrap rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors",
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
                aria-label="Zoom out map"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark transition-colors hover:border-forest/40 hover:text-surface"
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
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-rule-dark bg-track-dark text-soft-dark transition-colors hover:border-forest/40 hover:text-surface"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <motion.button
                type="button"
                whileHover={shouldReduceMotion ? undefined : { y: -1.5, scale: 1.02 }}
                whileTap={shouldReduceMotion ? undefined : { scale: 0.96 }}
                onClick={() => setActiveSection("street-map")}
                className="rf-cta-sheen inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] bg-pulse px-3 text-[12px] font-semibold text-ink shadow-[0_3px_10px_rgba(229,173,72,0.34)] transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
              >
                <Compass className="h-3.5 w-3.5" />
                Street Map
              </motion.button>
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

            <AnimatePresence>
              {selectedEntitySummary && (
                <motion.div
                  key={`${selectedMapEntity?.type}-${selectedMapEntity?.id}`}
                  initial={
                    shouldReduceMotion
                      ? { opacity: 1 }
                      : { opacity: 0, y: 12, scale: 0.98 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={
                    shouldReduceMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: 8, scale: 0.98 }
                  }
                  transition={{
                    duration: shouldReduceMotion ? 0 : 0.2,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  className="absolute right-3 bottom-3 left-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-forest/30 bg-panel-dark/95 px-4 py-3 shadow-[0_10px_28px_rgba(25,44,38,0.16)] backdrop-blur-sm sm:left-auto sm:min-w-[320px]"
                >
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
                      onClick={() => setActiveSection("street-map")}
                      className="h-8 rounded-[8px] border border-rule-dark bg-track-dark px-3 text-[12px] font-medium text-surface transition-colors hover:border-surface"
                    >
                      Investigate
                    </button>
                    <button
                      type="button"
                      onClick={selectedEntitySummary.onOpenModule}
                      className="h-8 rounded-[8px] bg-pulse px-3 text-[12px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
                    >
                      Open module
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </motion.section>

      {/* 3. Below City: Muted Mint Analytical Panel + Soft Ivory Network Health & Incidents */}
      <motion.section
        className="grid grid-cols-1 gap-4 xl:grid-cols-12"
        initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: shouldReduceMotion ? 0 : 0.34,
          delay: shouldReduceMotion ? 0 : 0.1,
          ease: [0.22, 1, 0.36, 1],
        }}
      >
        {/* Muted Mint Analytical Section */}
        <div className="rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] xl:col-span-6">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[17px] font-semibold text-surface">
                  Order activity
                </h2>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-forest/15 bg-panel-dark/90 px-2 py-0.5 text-[11px] font-medium text-surface">
                  <span className="relative flex h-1.5 w-1.5 items-center justify-center">
                    {!shouldReduceMotion &&
                      connectionMode === "backend" &&
                      wsStatus === "connected" && (
                        <span
                          className={cn(
                            "absolute inline-flex h-full w-full animate-ping rounded-full opacity-65",
                            liveActivityDot,
                          )}
                          aria-hidden="true"
                        />
                      )}
                    <span
                      className={cn(
                        "relative inline-flex h-1.5 w-1.5 rounded-full",
                        liveActivityDot,
                      )}
                    />
                  </span>
                  {liveActivityLabel}
                </span>
                <span className="rounded-full bg-panel-dark/85 px-2 py-0.5 text-[11px] font-medium text-soft-dark">
                  {dbHealth?.database_reachable
                    ? "Postgres + Supabase"
                    : dbHealth?.supabase_rest_reachable
                      ? "Supabase REST"
                      : "Gateway / Twin"}
                </span>
              </div>
              <p className="mt-0.5 text-[13px] text-soft-dark">
                Hourly order throughput across 5 stores (
                {snapshot.kpis.avgDeliveryMin.toFixed(1)} min avg delivery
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
                  className="inline-flex items-center gap-1 rounded-[8px] border border-forest/25 bg-panel-dark px-2.5 py-1 text-[12px] font-medium text-surface transition-all hover:-translate-y-[1px] hover:bg-forest hover:text-sidebar-ink"
                >
                  <Sparkles className="h-3 w-3 text-amber-text" />
                  Ask Copilot
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveSection("simulation-lab")}
                className="text-[12px] font-medium text-surface underline decoration-forest/30 underline-offset-4 transition-colors hover:decoration-forest"
              >
                Simulation lab →
              </button>
            </div>
          </div>

          <div className="rounded-[12px] border border-forest/10 bg-panel-dark/70 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.65)]">
            <PulseTrendLineChart
              series={hourlyOrderSeries}
              strokeColor="#477D85"
              heightClass="h-44"
              ariaLabel="Hourly simulated order activity curve"
            />
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {snapshot.stores.map((st, idx) => {
              const pct = Math.round(st.pickerUtilization * 100);
              return (
                <motion.button
                  key={st.id}
                  type="button"
                  initial={
                    shouldReduceMotion
                      ? { opacity: 1 }
                      : { opacity: 0, y: 12, scale: 0.96 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  whileHover={
                    shouldReduceMotion ? undefined : { y: -3, scale: 1.025 }
                  }
                  whileTap={shouldReduceMotion ? undefined : { scale: 0.97 }}
                  transition={
                    shouldReduceMotion
                      ? { duration: 0 }
                      : {
                          type: "spring",
                          stiffness: 380,
                          damping: 24,
                          delay: 0.14 + idx * 0.045,
                        }
                  }
                  onClick={() => {
                    setSelectedStoreId(st.id);
                    setActiveSection("dark-stores");
                  }}
                  className={cn(
                    "rounded-[10px] border border-rule-dark/80 bg-panel-dark/85 p-2 text-left transition-[background-color,border-color,box-shadow] duration-200 hover:border-forest/40 hover:bg-panel-dark hover:shadow-[0_8px_18px_-6px_rgba(25,44,38,0.16)]",
                    st.stockoutActive && "border-alarm/40",
                    !st.stockoutActive && pct >= 85 && "border-pulse/50",
                  )}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold text-surface">
                    <span>{st.code}</span>
                    <span
                      className={cn(
                        "tabular-nums",
                        st.stockoutActive
                          ? "text-alarm-text"
                          : pct >= 85
                            ? "text-amber-text"
                            : "text-ok-text",
                      )}
                    >
                      {pct}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-void">
                    <motion.div
                      initial={false}
                      animate={{ width: `${Math.min(100, pct)}%` }}
                      transition={{
                        duration: shouldReduceMotion ? 0 : 0.45,
                        ease: [0.22, 1, 0.36, 1],
                      }}
                      className={cn(
                        "h-full rounded-full",
                        st.stockoutActive
                          ? "bg-alarm shadow-[0_0_8px_rgba(191,104,82,0.55)]"
                          : pct >= 85
                            ? "bg-pulse shadow-[0_0_8px_rgba(229,173,72,0.5)]"
                            : "bg-ok",
                      )}
                    />
                  </div>
                </motion.button>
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
                onClick={() => onOpenNotifications()}
                className="group inline-flex items-center gap-1 text-[13px] font-medium text-surface underline decoration-rule-dark underline-offset-4 transition-colors hover:decoration-surface"
              >
                Notifications
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <motion.button
                type="button"
                initial={
                  shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 8 }
                }
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: shouldReduceMotion ? 0 : 0.26,
                  delay: shouldReduceMotion ? 0 : 0.14,
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileTap={shouldReduceMotion ? undefined : { scale: 0.98 }}
                onClick={() => setActiveSection("dark-stores")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-forest/40 hover:shadow-[0_6px_14px_rgba(25,44,38,0.08)]"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Healthy stores</span>
                  <Store className="h-3.5 w-3.5 text-ok-text" />
                </div>
                <p className="mt-1 font-display text-[20px] font-semibold tabular-nums text-surface">
                  <AnimatedMetricValue
                    value={networkHealth.operationalStores}
                    reducedMotion={shouldReduceMotion}
                  />{" "}
                  / {snapshot.stores.length}
                </p>
              </motion.button>

              <motion.button
                type="button"
                initial={
                  shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 8 }
                }
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: shouldReduceMotion ? 0 : 0.26,
                  delay: shouldReduceMotion ? 0 : 0.18,
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileTap={shouldReduceMotion ? undefined : { scale: 0.98 }}
                onClick={() => setActiveSection("dark-stores")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-forest/40 hover:shadow-[0_6px_14px_rgba(25,44,38,0.08)]"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Under load</span>
                  <AlertTriangle className="h-3.5 w-3.5 text-pulse" />
                </div>
                <p className="mt-1 font-display text-[20px] font-semibold tabular-nums text-surface">
                  <AnimatedMetricValue
                    value={networkHealth.overloadedStores}
                    reducedMotion={shouldReduceMotion}
                  />
                </p>
              </motion.button>

              <motion.button
                type="button"
                initial={
                  shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 8 }
                }
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: shouldReduceMotion ? 0 : 0.26,
                  delay: shouldReduceMotion ? 0 : 0.22,
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileTap={shouldReduceMotion ? undefined : { scale: 0.98 }}
                onClick={() => setActiveSection("riders")}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-forest/40 hover:shadow-[0_6px_14px_rgba(25,44,38,0.08)]"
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
                  <AnimatedMetricValue
                    value={networkHealth.delayedRiders}
                    reducedMotion={shouldReduceMotion}
                  />
                </p>
              </motion.button>

              <motion.button
                type="button"
                initial={
                  shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 8 }
                }
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: shouldReduceMotion ? 0 : 0.26,
                  delay: shouldReduceMotion ? 0 : 0.26,
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileTap={shouldReduceMotion ? undefined : { scale: 0.98 }}
                onClick={() => onOpenNotifications()}
                className="rounded-[10px] border border-rule-dark bg-track-dark p-3 text-left transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-forest/40 hover:shadow-[0_6px_14px_rgba(25,44,38,0.08)]"
              >
                <div className="flex items-center justify-between text-[12px] text-soft-dark">
                  <span>Active alerts</span>
                  <span className="relative flex h-2 w-2 items-center justify-center">
                    {!shouldReduceMotion && networkHealth.activeIncidents > 0 && (
                      <span
                        className="absolute inline-flex h-full w-full animate-ping rounded-full bg-alarm opacity-70"
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className={cn(
                        "relative inline-flex h-2 w-2 rounded-full",
                        networkHealth.activeIncidents > 0 ? "bg-alarm" : "bg-ok",
                      )}
                    />
                  </span>
                </div>
                <p className="mt-1 font-display text-[20px] font-semibold tabular-nums text-surface">
                  <AnimatedMetricValue
                    value={networkHealth.activeIncidents}
                    reducedMotion={shouldReduceMotion}
                  />
                </p>
              </motion.button>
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
              priorityIncidents.map((inc, idx) => {
                const dotTone =
                  inc.severity === "Critical"
                    ? "bg-alarm"
                    : inc.severity === "Warning"
                      ? "bg-pulse"
                      : "bg-rain";
                return (
                  <motion.div
                    key={inc.id}
                    initial={
                      shouldReduceMotion
                        ? { opacity: 1 }
                        : { opacity: 0, y: 8 }
                    }
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: shouldReduceMotion ? 0 : 0.26,
                      delay: shouldReduceMotion ? 0 : 0.2 + idx * 0.05,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className="flex items-start gap-2.5 rounded-[10px] border border-rule-dark/80 bg-track-dark/70 px-3 py-2 transition-[transform,border-color,box-shadow,background-color] duration-200 hover:-translate-y-0.5 hover:border-forest/35 hover:bg-track-dark hover:shadow-[0_6px_14px_rgba(25,44,38,0.06)]"
                  >
                    <span className="relative mt-1.5 flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                      {!shouldReduceMotion && inc.status === "Active" && (
                        <motion.span
                          aria-hidden="true"
                          initial={{ scale: 0.85, opacity: 0.7 }}
                          animate={{ scale: 2.35, opacity: 0 }}
                          transition={{
                            duration: inc.severity === "Critical" ? 1.55 : 2.15,
                            repeat: Infinity,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          className={cn("absolute inline-flex h-full w-full rounded-full", dotTone)}
                        />
                      )}
                      <span
                        className={cn(
                          "relative inline-flex h-2 w-2 rounded-full",
                          dotTone,
                        )}
                        aria-hidden="true"
                      />
                    </span>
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
                              onOpenNotifications(inc.id);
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
                  </motion.div>
                );
              })
            )}
          </div>
        </div>
      </motion.section>
    </div>
  );
}
