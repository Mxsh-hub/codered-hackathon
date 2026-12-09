import {
  ChevronDown,
  ChevronUp,
  CloudRain,
  Eye,
  Layers,
  PackageX,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { formatSimClockShort } from '../sim/rng';
import { SCENARIOS } from '../sim/scenarios';
import type {
  DualWorldSnapshot,
  LiveOverrides,
  PolicyMode,
  ScenarioId,
} from '../sim/types';
import type { CameraPresetId, SelectedEntity } from '../three/CityViewport3D';

interface ControlTowerHUDProps {
  snapshot: DualWorldSnapshot;
  viewPolicy: PolicyMode;
  onChangePolicy: (mode: PolicyMode) => void;
  scenarioId: ScenarioId;
  onChangeScenario: (id: ScenarioId) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  speedMultiplier: number;
  onChangeSpeed: (s: number) => void;
  onReset: () => void;
  onJumpToMinute: (min: number) => void;
  overrides: LiveOverrides;
  onToggleOverride: (key: keyof LiveOverrides) => void;
  cameraPreset: CameraPresetId;
  onSelectCamera: (preset: CameraPresetId) => void;
  showRoutes: boolean;
  onToggleRoutes: () => void;
  dockCollapsed: boolean;
  onToggleDock: () => void;
  selectedEntity: SelectedEntity | null;
  onSelectEntity: (entity: SelectedEntity | null) => void;
  inspectorOpen: boolean;
  onToggleInspector: (open: boolean) => void;
  inspectorTab: 'stores' | 'alerts' | 'orders';
  onChangeInspectorTab: (tab: 'stores' | 'alerts' | 'orders') => void;
}

const REGIME_LABELS: Record<string, { label: string; colorClass: string }> = {
  NORMAL: { label: 'Nominal Operations', colorClass: 'text-emerald-400' },
  PEAK_SURGE: { label: 'Evening Peak Surge', colorClass: 'text-amber-400' },
  RAIN_SURGE: { label: 'Monsoon Rain Active', colorClass: 'text-sky-400' },
  STOCKOUT_ALERT: { label: 'DS-1 Stock-Out Active', colorClass: 'text-rose-400' },
  RAIN_AND_STOCKOUT: { label: 'Rain Surge + DS-1 Stock-Out', colorClass: 'text-rose-400' },
};

const CHAPTERS = [
  { label: '08:30', min: 90 },
  { label: '18:15', min: 675 },
  { label: '18:40 Rain', min: 700 },
  { label: '18:55 Stock', min: 715 },
];

export function ControlTowerHUD({
  snapshot,
  viewPolicy,
  onChangePolicy,
  scenarioId,
  onChangeScenario,
  isPlaying,
  onTogglePlay,
  speedMultiplier,
  onChangeSpeed,
  onReset,
  onJumpToMinute,
  overrides,
  onToggleOverride,
  cameraPreset,
  onSelectCamera,
  showRoutes,
  onToggleRoutes,
  dockCollapsed,
  onToggleDock,
  selectedEntity,
  onSelectEntity,
  inspectorOpen,
  onToggleInspector,
  inspectorTab,
  onChangeInspectorTab,
}: ControlTowerHUDProps) {
  const activeSnap = viewPolicy === 'pulse' ? snapshot.pulse : snapshot.baseline;
  const compareSnap = viewPolicy === 'pulse' ? snapshot.baseline : snapshot.pulse;
  const kpi = activeSnap.kpis;
  const cmp = compareSnap.kpis;
  const regimeInfo = REGIME_LABELS[activeSnap.regime] ?? REGIME_LABELS.NORMAL;

  const delivDeltaPct =
    cmp.avgDeliveryMin > 0
      ? ((kpi.avgDeliveryMin - cmp.avgDeliveryMin) / cmp.avgDeliveryMin) * 100
      : 0;
  const slaDeltaPp = kpi.withinSlaPct - cmp.withinSlaPct;

  const selectedStore =
    selectedEntity?.type === 'store'
      ? activeSnap.stores.find((s) => s.id === selectedEntity.id)
      : null;
  const selectedRider =
    selectedEntity?.type === 'rider'
      ? activeSnap.riders.find((r) => r.id === selectedEntity.id)
      : null;

  const isDrawerVisible = inspectorOpen || selectedStore !== null || selectedRider !== null;

  const effectiveRain =
    overrides.forceRain !== null ? overrides.forceRain : activeSnap.isRaining;
  const effectiveStockout =
    overrides.forceStockoutDS1 !== null
      ? overrides.forceStockoutDS1
      : activeSnap.stockoutStoreId !== null;
  const effectiveFleetDrop =
    overrides.forceFleetDrop !== null
      ? overrides.forceFleetDrop
      : activeSnap.fleetDropActive;

  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-4">
      {/* Top Sleek Telemetry Bar (no backdrop-blur over WebGL; solid dark translucent slate) */}
      <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#1e2a3b] bg-[#0d1421]/95 px-4 py-2.5">
        {/* Left: Sim Clock, Scenario, Policy Switcher */}
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-baseline gap-2.5">
            <span
              data-testid="sim-clock"
              className="font-mono text-lg font-semibold tracking-tight text-slate-100 tabular-nums"
            >
              {snapshot.clock}
            </span>
            <span className="text-xs text-slate-500" aria-hidden="true">
              /
            </span>
            <span className={`text-xs font-medium ${regimeInfo.colorClass}`}>
              {regimeInfo.label}
            </span>
          </div>

          <div className="h-4 w-px bg-slate-800" aria-hidden="true" />

          {/* Policy Mode Segmented Switch */}
          <div
            className="flex items-center rounded-md border border-slate-800 bg-[#090f1a] p-0.5"
            role="group"
            aria-label="Active Dispatch Policy View"
          >
            <button
              type="button"
              onClick={() => onChangePolicy('pulse')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewPolicy === 'pulse'
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              PULSE Engine
            </button>
            <button
              type="button"
              onClick={() => onChangePolicy('baseline')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewPolicy === 'baseline'
                  ? 'bg-rose-500/20 text-rose-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Baseline 1:1
            </button>
          </div>

          {/* Scenario Selector */}
          <label className="flex items-center gap-2 text-xs text-slate-400">
            <span className="sr-only">Simulation Scenario</span>
            <select
              aria-label="Simulation Scenario"
              value={scenarioId}
              onChange={(e) => onChangeScenario(e.target.value as ScenarioId)}
              className="rounded-md border border-slate-800 bg-[#090f1a] px-2.5 py-1 text-xs font-medium text-slate-200 focus:border-sky-500 focus:outline-none"
            >
              {Object.values(SCENARIOS).map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.shortLabel}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Right: Compact Live 5-KPI Strip (clean unboxed tabular numerals) */}
        <div className="flex flex-wrap items-center gap-5 text-xs">
          <div>
            <div className="text-[11px] text-slate-400">Avg Delivery</div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-sm font-semibold text-slate-100">
                {kpi.avgDeliveryMin > 0 ? `${kpi.avgDeliveryMin.toFixed(1)}m` : '--'}
              </span>
              {cmp.avgDeliveryMin > 0 && (
                <span
                  className={
                    delivDeltaPct <= 0 ? 'text-[11px] text-emerald-400' : 'text-[11px] text-rose-400'
                  }
                >
                  {delivDeltaPct > 0 ? '+' : ''}
                  {delivDeltaPct.toFixed(0)}%
                </span>
              )}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-400">Within-SLA</div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-sm font-semibold text-slate-100">
                {kpi.withinSlaPct.toFixed(1)}%
              </span>
              {kpi.completedOrders > 0 && (
                <span
                  className={
                    slaDeltaPp >= 0 ? 'text-[11px] text-emerald-400' : 'text-[11px] text-rose-400'
                  }
                >
                  {slaDeltaPp >= 0 ? '+' : ''}
                  {slaDeltaPp.toFixed(1)}pp
                </span>
              )}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-400">Cost / Order</div>
            <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
              ₹{kpi.costPerOrderInr.toFixed(2)}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-400">ETA MAE</div>
            <div
              className={`font-mono text-sm font-semibold tabular-nums ${
                kpi.etaMaeMin <= 2.0 ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {kpi.completedOrders > 0 ? `${kpi.etaMaeMin.toFixed(2)}m` : '--'}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-400">Active / Cancels</div>
            <div className="flex items-baseline gap-1 font-mono text-sm font-semibold tabular-nums">
              <span className="text-slate-100">{kpi.activeBacklog}</span>
              <span className="text-slate-500">/</span>
              <span className={kpi.cancelledStockout > 0 ? 'text-rose-400' : 'text-emerald-400'}>
                {kpi.cancelledStockout}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onToggleInspector(!isDrawerVisible)}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              isDrawerVisible
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                : 'border-slate-700 bg-[#121c2e] text-slate-200 hover:border-slate-600'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Inspector</span>
          </button>
        </div>
      </div>

      {/* On-Demand Right Inspector Drawer (only visible when user clicks a 3D store/rider or opens Inspector) */}
      {isDrawerVisible && (
        <aside
          aria-label="Live Operations Inspector"
          className="pointer-events-auto my-3 ml-auto flex max-h-[calc(100vh-225px)] w-[350px] max-w-[92vw] flex-col overflow-hidden rounded-lg border border-[#1e2a3b] bg-[#0d1421]/95"
        >
          {/* Entity Detail Header if user clicked a 3D Store or Rider */}
          {selectedStore ? (
            <div className="flex flex-col gap-3 overflow-y-auto p-4">
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <div className="text-xs text-slate-400">
                    Dark Store · {selectedStore.zone}
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-100">
                    {selectedStore.code} {selectedStore.name}
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label="Close store details"
                  onClick={() => onSelectEntity(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Picker Load</div>
                  <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {(selectedStore.pickerUtilization * 100).toFixed(0)}% ({selectedStore.activePickers} pickers)
                  </div>
                </div>
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Queue / Picking / Rack</div>
                  <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {selectedStore.queueCount} / {selectedStore.pickingCount} / {selectedStore.packedWaitCount}
                  </div>
                </div>
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Served Today</div>
                  <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                    {selectedStore.ordersServed}
                  </div>
                </div>
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Swaps / Failover / Cancels</div>
                  <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {selectedStore.ordersSubstituted} / {selectedStore.ordersDivertedOut} /{' '}
                    <span className={selectedStore.ordersCancelled > 0 ? 'text-rose-400' : 'text-emerald-400'}>
                      {selectedStore.ordersCancelled}
                    </span>
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-300">
                Stock Status:{' '}
                <span className={selectedStore.stockoutActive ? 'font-semibold text-rose-400' : 'font-semibold text-emerald-400'}>
                  {selectedStore.stockoutActive
                    ? 'A-Class SKU Stock-Out Active'
                    : 'All 1,500 SKUs Available'}
                </span>
              </div>
              <div className="text-xs text-slate-400">
                Live ETA Residual Drift:{' '}
                <span className="font-mono text-slate-200 tabular-nums">
                  {selectedStore.ewmaResidualMin >= 0 ? '+' : ''}
                  {selectedStore.ewmaResidualMin.toFixed(2)} min
                </span>
              </div>
            </div>
          ) : selectedRider ? (
            <div className="flex flex-col gap-3 overflow-y-auto p-4">
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <div className="text-xs text-slate-400">
                    Rider Telemetry · Safety Monitored
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-100">
                    {selectedRider.name}
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label="Close rider details"
                  onClick={() => onSelectEntity(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Status</div>
                  <div className="font-mono text-sm font-semibold text-sky-300">
                    {selectedRider.status.replace(/_/g, ' ')}
                  </div>
                </div>
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Current Batch / Speed</div>
                  <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {selectedRider.batchSize > 0 ? `${selectedRider.batchSize} ord` : 'None'} ·{' '}
                    {selectedRider.currentSpeedKmh.toFixed(1)} km/h
                  </div>
                </div>
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Continuous Riding (Cap 120m)</div>
                  <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                    {selectedRider.consecWorkMin.toFixed(1)}m / 120m
                  </div>
                </div>
                <div className="border-b border-slate-800/80 pb-2">
                  <div className="text-slate-400">Completed / Breaks</div>
                  <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {selectedRider.ordersDelivered} ord · {selectedRider.breaksTaken} rests
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-slate-400">Distance Driven (Total / Deadhead)</div>
                  <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {selectedRider.totalKm.toFixed(2)} km / {selectedRider.emptyKm.toFixed(2)} km
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 border-t border-slate-800 pt-2.5 text-xs text-emerald-400">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Hard speed cap &amp; 15-min mandatory rest guardrail active</span>
              </div>
            </div>
          ) : (
            <>
              {/* Inspector Tabs: Stores, Alerts, Live Orders */}
              <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
                <div className="flex items-center gap-1" role="tablist" aria-label="Inspector sections">
                  {(['stores', 'alerts', 'orders'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={inspectorTab === tab}
                      onClick={() => onChangeInspectorTab(tab)}
                      className={`rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                        inspectorTab === tab
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab === 'stores' ? 'Dark Stores' : tab === 'alerts' ? 'Alerts' : 'Order Feed'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  aria-label="Close inspector"
                  onClick={() => onToggleInspector(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3">
                {inspectorTab === 'stores' && (
                  <div className="space-y-2.5">
                    {activeSnap.stores.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onSelectEntity({ type: 'store', id: s.id })}
                        className="w-full rounded-md border border-slate-800/90 bg-[#101827] p-2.5 text-left transition-colors hover:border-slate-700"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-100">
                            {s.code} · {s.name}
                          </span>
                          <span
                            className={`font-mono font-semibold tabular-nums ${
                              s.stockoutActive
                                ? 'text-rose-400'
                                : s.pickerUtilization > 0.82
                                  ? 'text-rose-400'
                                  : s.pickerUtilization > 0.58
                                    ? 'text-amber-400'
                                    : 'text-emerald-400'
                            }`}
                          >
                            {s.stockoutActive ? 'STOCK-OUT' : `${Math.round(s.pickerUtilization * 100)}%`}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between font-mono text-[11px] text-slate-400 tabular-nums">
                          <span>
                            Queue {s.queueCount} · Pick {s.pickingCount} · Rack {s.packedWaitCount}
                          </span>
                          <span>{s.ordersServed} served</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {inspectorTab === 'alerts' && (
                  <div className="space-y-2.5">
                    {activeSnap.alerts.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">
                        No operational alerts fired yet. Jump to 18:40 Rain or toggle a disruption below.
                      </p>
                    ) : (
                      activeSnap.alerts.map((al) => (
                        <div
                          key={al.id}
                          className="border-b border-slate-800/80 pb-2.5 text-xs last:border-b-0"
                        >
                          <div className="flex items-center justify-between">
                            <span
                              className={`font-medium ${
                                al.severity === 'HIGH'
                                  ? 'text-rose-400'
                                  : al.severity === 'WARN'
                                    ? 'text-amber-400'
                                    : 'text-sky-300'
                              }`}
                            >
                              {al.title}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                              {al.clock}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                            {al.detail}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {inspectorTab === 'orders' && (
                  <div className="space-y-2">
                    {activeSnap.activeOrders.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">
                        Press Play or jump to a peak window to inspect live orders.
                      </p>
                    ) : (
                      activeSnap.activeOrders.slice(0, 14).map((o) => {
                        const slack = o.deadlineMin - activeSnap.simMin;
                        return (
                          <div
                            key={o.id}
                            className="flex items-center justify-between border-b border-slate-800/70 pb-2 text-xs last:border-b-0"
                          >
                            <div>
                              <div className="font-mono text-slate-200 tabular-nums">
                                #{o.id} · DS-{o.assignedStoreId + 1}
                                {o.batchSize > 1 ? ` · Batch ${o.batchSize}x` : ''}
                                {o.isCustomerInjected ? ' · Live User' : ''}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {o.status.replace(/_/g, ' ')} · ETA {o.predictedEtaMin.toFixed(1)}m
                              </div>
                            </div>
                            <div
                              className={`font-mono text-[11px] font-medium tabular-nums ${
                                slack < 0
                                  ? 'text-rose-400'
                                  : slack < 2.2
                                    ? 'text-amber-400'
                                    : 'text-emerald-400'
                              }`}
                            >
                              {slack >= 0 ? `${slack.toFixed(1)}m left` : `${Math.abs(slack).toFixed(1)}m late`}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </aside>
      )}

      {/* Unified Collapsible Bottom Control Dock (Zero Center Occlusion) */}
      <div className="pointer-events-auto mx-auto flex w-full max-w-[1260px] flex-col items-center">
        <button
          type="button"
          onClick={onToggleDock}
          className="flex items-center gap-1.5 rounded-t-md border border-b-0 border-[#1e2a3b] bg-[#0d1421]/95 px-3 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Show Controls (H)</span>
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Hide Controls (H)</span>
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="flex w-full flex-col gap-2 rounded-lg border border-[#1e2a3b] bg-[#0d1421]/95 px-3.5 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Playback & Speed */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? 'Pause simulation' : 'Play simulation'}
                className="flex items-center gap-1.5 rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap shrink-0"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                <span>{isPlaying ? 'Pause' : 'Play'}</span>
              </button>

              <button
                type="button"
                onClick={onReset}
                aria-label="Reset simulation"
                className="rounded-md border border-slate-800 bg-[#111927] p-1.5 text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>

              <div className="ml-1 flex items-center rounded-md border border-slate-800 bg-[#090f1a] p-0.5">
                {[1, 5, 15, 40].map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => onChangeSpeed(spd)}
                    className={`rounded px-2 py-1 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                      speedMultiplier === spd
                        ? 'bg-slate-700 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            {/* Chapter Time Jumps */}
            <div className="flex items-center gap-1">
              {CHAPTERS.map((ch) => (
                <button
                  key={ch.label}
                  type="button"
                  onClick={() => onJumpToMinute(ch.min)}
                  className="rounded-md border border-slate-800 bg-[#111927] px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-white whitespace-nowrap shrink-0"
                >
                  {ch.label}
                </button>
              ))}
            </div>

            {/* Live Disruption Injectors */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onToggleOverride('forceRain')}
                aria-pressed={effectiveRain}
                className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  effectiveRain
                    ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                    : 'border-slate-800 bg-[#111927] text-slate-300 hover:border-slate-700'
                }`}
              >
                <CloudRain className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Rain</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleOverride('forceStockoutDS1')}
                aria-pressed={effectiveStockout}
                className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  effectiveStockout
                    ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                    : 'border-slate-800 bg-[#111927] text-slate-300 hover:border-slate-700'
                }`}
              >
                <PackageX className="h-3.5 w-3.5" aria-hidden="true" />
                <span>DS-1 Stock-Out</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleOverride('forceFleetDrop')}
                aria-pressed={effectiveFleetDrop}
                className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  effectiveFleetDrop
                    ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                    : 'border-slate-800 bg-[#111927] text-slate-300 hover:border-slate-700'
                }`}
              >
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                <span>-14% Fleet</span>
              </button>
            </div>

            {/* Camera Presets & Routes Layer */}
            <div className="flex items-center gap-1">
              <div className="flex items-center rounded-md border border-slate-800 bg-[#090f1a] p-0.5">
                {(
                  [
                    { id: 'overview', label: 'City' },
                    { id: 'ds1', label: 'DS-1' },
                    { id: 'ds2', label: 'DS-2' },
                    { id: 'street', label: 'Street' },
                  ] as const
                ).map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    onClick={() => onSelectCamera(cam.id)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      cameraPreset === cam.id
                        ? 'bg-slate-700 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {cam.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={onToggleRoutes}
                aria-pressed={showRoutes}
                aria-label="Toggle 3D delivery routes"
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                  showRoutes
                    ? 'border-slate-600 bg-slate-800 text-slate-100'
                    : 'border-slate-800 bg-[#111927] text-slate-400'
                }`}
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Routes</span>
              </button>
            </div>
            </div>

            {/* Compact Progress & Legend Footer Row inside Dock */}
            <div className="flex w-full items-center justify-between gap-4 border-t border-slate-800/80 pt-2 text-[11px] text-slate-400">
              <div className="flex flex-wrap items-center gap-4">
                <span>
                  <span className="inline-block h-2 w-2 rounded-xs bg-emerald-500 mr-1.5 align-middle" />
                  Idle Rider
                </span>
                <span>
                  <span className="inline-block h-2 w-2 rounded-xs bg-sky-400 mr-1.5 align-middle" />
                  1:1 Express
                </span>
                <span>
                  <span className="inline-block h-2 w-2 rounded-xs bg-amber-400 mr-1.5 align-middle" />
                  Micro-Batch (2–3x)
                </span>
                <span>
                  <span className="inline-block h-2 w-2 rounded-xs bg-violet-400 mr-1.5 align-middle" />
                  Repositioning
                </span>
                <span>
                  <span className="inline-block h-2 w-2 rounded-xs bg-slate-400 mr-1.5 align-middle" />
                  Mandatory Rest
                </span>
              </div>

              <div className="flex items-center gap-2 font-mono tabular-nums">
                <Eye className="h-3 w-3 text-slate-500" aria-hidden="true" />
                <span>
                  {formatSimClockShort(snapshot.simMin)} / 23:00 ({snapshot.progressPct.toFixed(0)}%)
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
