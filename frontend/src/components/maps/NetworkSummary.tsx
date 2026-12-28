import { Bike, ChevronRight, CircleCheck, Package, Pause, Play, Settings, Store, TriangleAlert } from "lucide-react";
import { usePulseOps } from "@/stores/PulseOpsContext";
import { SCENARIOS } from "@/services/simulation/scenarios";
import type { SelectedMapEntity } from "@/types";

export function NetworkSummary({ onSelect, delayed }: {
  onSelect: (entity: SelectedMapEntity) => void;
  delayed: number;
}) {
  const {
    snapshot, isLiveTicking, setIsLiveTicking, setActiveSection, connectionMode,
    wsStatus, settings, runtimeMode, scenarioId,
  } = usePulseOps();
  const { stores, riders, activeOrders, kpis } = snapshot;
  const onRoute = riders.filter((r) => r.status === "DELIVERING_SINGLE" || r.status === "DELIVERING_BATCH");
  const finished = connectionMode === "backend" && runtimeMode === "DUAL_LOCKSTEP_AB"
    && snapshot.simMin >= SCENARIOS[scenarioId].durationMin;
  const pausedBySettings = settings.reducedMotion && runtimeMode !== "HYBRID";
  const playing = isLiveTicking && !pausedBySettings;
  const status = finished ? "Complete" : !playing ? "Paused" : connectionMode === "local-fallback" ? "Local demo"
    : wsStatus === "connected" ? "Live" : "Syncing";
  const metrics = [
    { label: "Active orders", value: activeOrders.length, icon: Package, tone: "bg-orange-50 text-orange-600" },
    { label: "Delivering", value: onRoute.length, icon: Bike, tone: "bg-[#f8edf1] text-[#96315e]" },
    { label: "Delivered", value: kpis.completedOrders, icon: CircleCheck, tone: "bg-emerald-50 text-emerald-700" },
    { label: "Delayed", value: delayed, icon: TriangleAlert, tone: "bg-rose-50 text-rose-600" },
  ];
  const playbackLabel = pausedBySettings ? "Open reduced motion settings" : playing ? "Pause simulation" : "Resume simulation";

  return (
    <div>
      <div className="rf-network-hero relative isolate overflow-hidden rounded-xl px-4 py-3 text-white">
        <div className="flex items-center gap-2 text-[11px] font-bold tracking-wider uppercase">
          <span className={`size-2 rounded-full ring-4 ring-white/10 ${status === "Live" ? "bg-emerald-300" : "bg-amber-300"}`} />
          {status} <span className="font-normal text-sidebar-ink/85">· Simulation</span>
        </div>
        <div className="mt-2 flex items-center justify-between">
          <div>
            <h2 className="font-display text-[22px] font-bold leading-tight">Bengaluru</h2>
            <p className="mt-1 text-[13px] text-sidebar-ink/85"><time className="font-mono text-pulse">{snapshot.clock}</time> · {stores.length} dark stores</p>
          </div>
          {finished ? (
            <a href="/ops?tab=street-map" target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-[13px] font-semibold text-orange-800 hover:bg-orange-50">
              <Play size={13} fill="currentColor" /> New demo
            </a>
          ) : (
            <button type="button" title={playbackLabel} aria-label={playbackLabel}
              onClick={() => pausedBySettings ? setActiveSection("settings") : setIsLiveTicking(!isLiveTicking)}
              className="grid size-10 place-items-center rounded-full bg-pulse text-ink transition-colors hover:bg-white">
              {pausedBySettings ? <Settings size={17} /> : playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
            </button>
          )}
        </div>
      </div>

      <div className="rf-map-totals grid grid-cols-2 my-3">
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className="px-3 py-2">
            <div className="flex items-center justify-between gap-1">
              <strong className="font-display text-[26px] font-bold leading-none">{value}</strong>
              <span className={`grid size-8 place-items-center rounded-lg ${tone}`}><Icon size={17} /></span>
            </div>
            <p className="mt-1 text-[13px] font-medium text-soft-dark">{label}</p>
          </div>
        ))}
      </div>
      <div className="mb-1 flex items-center justify-between gap-2 border-t border-rule-dark pt-3">
        <h3 className="text-[16px] font-semibold">Dark stores</h3>
        <button type="button" onClick={() => setActiveSection("dark-stores")} className="px-1 text-[13px] font-semibold text-orange-700 hover:underline">View all</button>
      </div>
      <div className="rf-store-list divide-y divide-rule-dark/70">
        {stores.map((store) => {
          const count = activeOrders.filter((order) => order.assignedStoreId === store.id).length;
          return (
            <button key={store.id} type="button" onClick={() => onSelect({ type: "store", id: store.id })}
              className="group flex w-full items-center gap-3 rounded-lg py-2.5 text-left transition-colors hover:bg-track-dark">
              <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${store.stockoutActive ? "bg-alarm-wash text-alarm-text" : "bg-orange-50 text-orange-600"}`}>
                <Store size={19} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-[14px]">{store.name}</span>
                <span className="block text-[12px] text-soft-dark">{store.code} · {count} {count === 1 ? "order" : "orders"} · {store.stockoutActive ? "Stock-out" : `${store.queueCount} queued`}</span>
              </span>
              <ChevronRight size={16} className="text-muted-dark transition-transform group-hover:translate-x-0.5" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
