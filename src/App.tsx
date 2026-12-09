import { useCallback, useEffect, useRef, useState } from 'react';
import { ControlTowerHUD } from './components/ControlTowerHUD';
import { CustomerPrototypeView } from './components/CustomerPrototypeView';
import { EvidenceView } from './components/EvidenceView';
import { PilotPlanView } from './components/PilotPlanView';
import {
  DualSimulationController,
  runLatencyStressTest,
  runReproducibleBenchmark,
} from './sim/engine';
import type {
  ActiveOrderState,
  BenchmarkReport,
  DecomposedETA,
  DualWorldSnapshot,
  LiveOverrides,
  PolicyMode,
  PolicySnapshot,
  ScenarioId,
} from './sim/types';
import {
  CityViewport3D,
  type CameraPresetId,
  type SelectedEntity,
} from './three/CityViewport3D';

type AppTab = 'tower' | 'evidence' | 'prototype' | 'pilot';

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('tower');
  const [scenarioId, setScenarioId] = useState<ScenarioId>('SC-01');
  const [viewPolicy, setViewPolicy] = useState<PolicyMode>('pulse');
  const [isPlaying, setIsPlaying] = useState(true);
  const [speedMultiplier, setSpeedMultiplier] = useState(5);
  const [showRoutes, setShowRoutes] = useState(true);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>('overview');
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState(0);
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'stores' | 'alerts' | 'orders'>('stores');
  const [trackedOrders, setTrackedOrders] = useState<ActiveOrderState[]>([]);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkReport, setBenchmarkReport] = useState<BenchmarkReport | null>(null);

  // Initialize deterministic dual simulator pre-warmed to 18:15 Evening Surge so first paint is immediately alive
  const controllerRef = useRef<DualSimulationController | null>(null);
  if (!controllerRef.current) {
    const ctrl = new DualSimulationController('SC-01');
    ctrl.jumpToMinute(675); // 18:15 Evening Peak Surge (just ahead of 18:30 Monsoon Rain)
    controllerRef.current = ctrl;
  }

  const [snapshot, setSnapshot] = useState<DualWorldSnapshot>(() =>
    controllerRef.current!.getSnapshot(),
  );
  const [overrides, setOverrides] = useState<LiveOverrides>({
    forceRain: null,
    forceStockoutDS1: null,
    forceFleetDrop: null,
  });

  // Mutable ref read directly inside Three.js animation loop without tearing down WebGL
  const threeSnapRef = useRef<PolicySnapshot>(snapshot.pulse);
  threeSnapRef.current = viewPolicy === 'pulse' ? snapshot.pulse : snapshot.baseline;

  // Compute full-day benchmark lazily when user visits Evidence or Pilot Plan so first paint of 3D Control Tower is instant
  useEffect(() => {
    if ((activeTab === 'evidence' || activeTab === 'pilot') && !benchmarkReport) {
      setBenchmarkRunning(true);
      const timer = window.setTimeout(() => {
        setBenchmarkReport(runReproducibleBenchmark(scenarioId));
        setBenchmarkRunning(false);
      }, 16);
      return () => window.clearTimeout(timer);
    }
  }, [activeTab, benchmarkReport, scenarioId]);

  // Throttled simulation heartbeat (~4.5 Hz UI sync, deterministic 15s ticks)
  useEffect(() => {
    if (!isPlaying) return;
    const ctrl = controllerRef.current;
    if (!ctrl) return;

    const intervalMs = speedMultiplier >= 40 ? 180 : 240;
    const ticksPerInterval =
      speedMultiplier === 1 ? 1 : speedMultiplier === 5 ? 2 : speedMultiplier === 15 ? 4 : 10;

    const id = window.setInterval(() => {
      if (ctrl.pulseSim.simMin >= ctrl.scenario.durationMin) {
        setIsPlaying(false);
        return;
      }
      ctrl.stepTicks(ticksPerInterval);
      const next = ctrl.getSnapshot();
      threeSnapRef.current = viewPolicy === 'pulse' ? next.pulse : next.baseline;
      setSnapshot(next);
    }, intervalMs);

    return () => window.clearInterval(id);
  }, [isPlaying, speedMultiplier, viewPolicy]);

  // Keyboard shortcuts: H toggles Control Dock, Space toggles Play/Pause on Control Tower
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      } else if (e.code === 'Space' && activeTab === 'tower') {
        e.preventDefault();
        setIsPlaying((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab]);

  const syncSnapshot = useCallback(
    (policyOverride?: PolicyMode) => {
      const ctrl = controllerRef.current!;
      const next = ctrl.getSnapshot();
      const mode = policyOverride ?? viewPolicy;
      threeSnapRef.current = mode === 'pulse' ? next.pulse : next.baseline;
      setSnapshot(next);
    },
    [viewPolicy],
  );

  const handleChangePolicy = useCallback(
    (mode: PolicyMode) => {
      setViewPolicy(mode);
      const snap = controllerRef.current!.getSnapshot();
      threeSnapRef.current = mode === 'pulse' ? snap.pulse : snap.baseline;
    },
    [],
  );

  const handleChangeScenario = useCallback(
    (nextId: ScenarioId) => {
      setScenarioId(nextId);
      const ctrl = controllerRef.current!;
      ctrl.loadScenario(nextId);
      ctrl.jumpToMinute(675);
      setOverrides({ forceRain: null, forceStockoutDS1: null, forceFleetDrop: null });
      setTrackedOrders([]);
      setSelectedEntity(null);
      syncSnapshot();
      // Recompute benchmark for the selected scenario
      setBenchmarkRunning(true);
      window.setTimeout(() => {
        setBenchmarkReport(runReproducibleBenchmark(nextId));
        setBenchmarkRunning(false);
      }, 20);
    },
    [syncSnapshot],
  );

  const handleReset = useCallback(() => {
    const ctrl = controllerRef.current!;
    ctrl.reset();
    ctrl.jumpToMinute(60); // 08:00 Morning Start
    setOverrides({ forceRain: null, forceStockoutDS1: null, forceFleetDrop: null });
    setSelectedEntity(null);
    setTrackedOrders([]);
    syncSnapshot();
  }, [syncSnapshot]);

  const handleJumpToMinute = useCallback(
    (min: number) => {
      const ctrl = controllerRef.current!;
      ctrl.overrides = { forceRain: null, forceStockoutDS1: null, forceFleetDrop: null };
      setOverrides({ forceRain: null, forceStockoutDS1: null, forceFleetDrop: null });
      ctrl.jumpToMinute(min);
      syncSnapshot();
    },
    [syncSnapshot],
  );

  const handleToggleOverride = useCallback(
    (key: keyof LiveOverrides) => {
      const ctrl = controllerRef.current!;
      const curSnap = ctrl.getSnapshot();
      const currentlyActive =
        key === 'forceRain'
          ? curSnap.pulse.isRaining
          : key === 'forceStockoutDS1'
            ? curSnap.pulse.stockoutStoreId !== null
            : curSnap.pulse.fleetDropActive;

      const nextVal = !currentlyActive;
      const updated: LiveOverrides = { ...ctrl.overrides, [key]: nextVal };
      ctrl.overrides = updated;
      setOverrides(updated);
      ctrl.stepTicks(1);
      syncSnapshot();
    },
    [syncSnapshot],
  );

  const handleSelectCamera = useCallback((preset: CameraPresetId) => {
    setCameraPreset(preset);
    setCameraPresetTrigger((n) => n + 1);
  }, []);

  const handleRunBenchmark = useCallback(
    (targetScenario: ScenarioId) => {
      setScenarioId(targetScenario);
      setBenchmarkRunning(true);
      window.setTimeout(() => {
        const rep = runReproducibleBenchmark(targetScenario);
        setBenchmarkReport(rep);
        setBenchmarkRunning(false);
      }, 25);
    },
    [],
  );

  const handleHeaderBenchmarkCTA = useCallback(() => {
    setActiveTab('evidence');
    handleRunBenchmark(scenarioId);
  }, [handleRunBenchmark, scenarioId]);

  const handleRunStressTest = useCallback(() => {
    const ms = runLatencyStressTest(550);
    setBenchmarkReport((prev) => (prev ? { ...prev, stressTest550Ms: ms } : prev));
  }, []);

  const handleEstimateETA = useCallback(
    (params: {
      pos: { x: number; z: number };
      itemCount: number;
      hasHighVelSku: boolean;
      acceptSubstitution: boolean;
      acceptFlexSlot: boolean;
      isGatedSociety: boolean;
    }): DecomposedETA => {
      const ctrl = controllerRef.current!;
      return ctrl.pulseSim.estimateCustomerETA(
        params.pos,
        params.itemCount,
        params.hasHighVelSku,
        params.acceptSubstitution,
        params.acceptFlexSlot,
        ctrl.overrides,
        params.isGatedSociety,
      );
    },
    [],
  );

  const handlePlaceOrder = useCallback(
    (params: {
      pos: { x: number; z: number };
      label: string;
      itemCount: number;
      basketValueInr: number;
      skuNames: string[];
      hasHighVelSku: boolean;
      acceptSubstitution: boolean;
      acceptFlexSlot: boolean;
      isGatedSociety: boolean;
    }): ActiveOrderState => {
      const ctrl = controllerRef.current!;
      const created = ctrl.pulseSim.injectCustomerOrder({
        ...params,
        overrides: ctrl.overrides,
      });
      // Advance 1 tick so order immediately enters picker queue and appears on 3D map
      ctrl.stepTicks(1);
      syncSnapshot();
      setTrackedOrders((prev) => [created, ...prev]);
      return created;
    },
    [syncSnapshot],
  );

  const handleTrackOn3DMap = useCallback(
    (storeId: number) => {
      setActiveTab('tower');
      setViewPolicy('pulse');
      setSelectedEntity({ type: 'store', id: storeId });
      handleSelectCamera(storeId === 0 ? 'ds1' : storeId === 1 ? 'ds2' : 'overview');
    },
    [handleSelectCamera],
  );

  const ensureReport = benchmarkReport ?? runReproducibleBenchmark(scenarioId);

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden bg-[#0b111b] text-slate-100"
      data-state={isPlaying ? 'running' : 'paused'}
      data-policy={viewPolicy}
      data-regime={snapshot.pulse.regime}
    >
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="z-30 flex h-14 shrink-0 items-center justify-between gap-8 border-b border-slate-800 bg-[#0b111b] px-6">
        {/* Zone 1: Single-Element Wordmark */}
        <a
          href="#tower"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('tower');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
        >
          PULSE
        </a>

        {/* Zone 2: 4 Clean Single-Line Nav Links */}
        <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium" aria-label="Primary Navigation">
          {(
            [
              { id: 'tower', label: 'Control Tower' },
              { id: 'evidence', label: 'A/B Evidence' },
              { id: 'prototype', label: 'Order Prototype' },
              { id: 'pilot', label: 'Pilot Plan' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-current={activeTab === item.id ? 'page' : undefined}
              className={`relative py-4 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'text-slate-50 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-sky-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: 1 Primary CTA */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleHeaderBenchmarkCTA}
            className="rounded-md bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap shrink-0"
          >
            Run Benchmark
          </button>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="relative flex-1 overflow-hidden">
        {/* Keep Three.js Control Tower mounted persistently (toggle visibility) so WebGL never tears down on tab switch */}
        <div
          className={
            activeTab === 'tower'
              ? 'relative h-full w-full'
              : 'pointer-events-none invisible absolute inset-0 h-full w-full'
          }
          aria-hidden={activeTab !== 'tower'}
        >
          <CityViewport3D
            snapshotRef={threeSnapRef}
            cameraPreset={cameraPreset}
            cameraPresetTrigger={cameraPresetTrigger}
            selectedEntity={selectedEntity}
            onSelectEntity={(ent) => {
              setSelectedEntity(ent);
              if (ent) setInspectorOpen(true);
            }}
            showRoutes={showRoutes}
          />
          <ControlTowerHUD
            snapshot={snapshot}
            viewPolicy={viewPolicy}
            onChangePolicy={handleChangePolicy}
            scenarioId={scenarioId}
            onChangeScenario={handleChangeScenario}
            isPlaying={isPlaying}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            speedMultiplier={speedMultiplier}
            onChangeSpeed={setSpeedMultiplier}
            onReset={handleReset}
            onJumpToMinute={handleJumpToMinute}
            overrides={overrides}
            onToggleOverride={handleToggleOverride}
            cameraPreset={cameraPreset}
            onSelectCamera={handleSelectCamera}
            showRoutes={showRoutes}
            onToggleRoutes={() => setShowRoutes((r) => !r)}
            dockCollapsed={dockCollapsed}
            onToggleDock={() => setDockCollapsed((c) => !c)}
            selectedEntity={selectedEntity}
            onSelectEntity={setSelectedEntity}
            inspectorOpen={inspectorOpen}
            onToggleInspector={setInspectorOpen}
            inspectorTab={inspectorTab}
            onChangeInspectorTab={setInspectorTab}
          />
        </div>

        {/* Scrollable Views for Evidence, Customer Ordering Prototype & Pilot Plan */}
        {activeTab === 'evidence' && (
          <div className="h-full overflow-y-auto bg-[#0b111b]">
            <EvidenceView
              report={ensureReport}
              scenarioId={scenarioId}
              isRunning={benchmarkRunning}
              onRunBenchmark={handleRunBenchmark}
              onRunStressTest={handleRunStressTest}
            />
          </div>
        )}

        {activeTab === 'prototype' && (
          <div className="h-full overflow-y-auto bg-[#0b111b]">
            <CustomerPrototypeView
              snapshot={snapshot}
              overrides={overrides}
              onToggleOverride={handleToggleOverride}
              estimateETA={handleEstimateETA}
              onPlaceOrder={handlePlaceOrder}
              trackedOrders={trackedOrders}
              onTrackOn3DMap={handleTrackOn3DMap}
            />
          </div>
        )}

        {activeTab === 'pilot' && (
          <div className="h-full overflow-y-auto bg-[#0b111b]">
            <PilotPlanView report={ensureReport} />
          </div>
        )}
      </main>
    </div>
  );
}
