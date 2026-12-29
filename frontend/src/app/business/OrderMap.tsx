import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { DeliveryMap } from "@/components/order/DeliveryMap";
import { OpsWebSocketClient } from "@/services/websocket";
import { mapBackendSnapshotToPolicySnapshot, pulseApi } from "@/services/api";
import type { PolicySnapshot } from "@/services/simulation/types";
import type { SelectedMapEntity, ActiveObstacleItem, BackendWsKpiSummary } from "@/types";

const StreetMap = dynamic(() => import("@/components/maps/StreetMapCanvas"), { ssr: false });
const layers = {
  showStores: true,
  showRiders: true,
  showDestinations: true,
  showRoutes: true,
  showBatchedOnly: false,
  showDelayedOnly: false,
  showDisruptions: true,
  showLabels: true,
  showBatchArcs: false,
  showH3Heatmap: false,
};

export function OrderMap(props: React.ComponentProps<typeof DeliveryMap>) {
  const { order: o, approach } = props;
  const [feed, setFeed] = useState<{ snapshot: PolicySnapshot; obstacles: ActiveObstacleItem[] }>();
  const [selection, select] = useState<SelectedMapEntity | null>(null);
  const [offline, setOffline] = useState(false);
  const [kpis, setKpis] = useState<BackendWsKpiSummary>();
  const reduced = useReducedMotion();
  const finished = o.delivered !== null || o.status === "CANCELLED_STOCKOUT";
  const [x, z] = o.target;
  const [storeX, storeZ] = o.origin;
  const [startX, startZ] = approach ?? o.origin;
  const bounds = useMemo(
    () => [
      { x: startX, z: startZ },
      { x: storeX, z: storeZ },
      { x, z },
    ],
    [x, z, startX, startZ, storeX, storeZ],
  );

  useEffect(() => {
    // Opening a new Ops socket starts playback. Read the final KPIs over HTTP instead.
    if (finished) {
      const controller = new AbortController();
      pulseApi
        .getSession(o.session_id, controller.signal)
        .then((summary) => {
          setKpis(summary.kpis.pulse);
          setOffline(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setOffline(true);
        });
      return () => controller.abort();
    }
    const client = new OpsWebSocketClient(o.session_id, {
      onSnapshot: (ws) => {
        setFeed((prev) => ({
          snapshot: mapBackendSnapshotToPolicySnapshot(ws, prev?.snapshot).snapshot,
          obstacles: ws.active_obstacles,
        }));
        setKpis(ws.kpis.pulse);
      },
      onStatusChange: (status) => setOffline(status !== "connected"),
      onError: () => setOffline(true),
    });
    client.connect();
    return () => client.close();
  }, [o.session_id, finished]);

  const snapshot = feed?.snapshot;
  const route = useMemo(() => {
    if (!snapshot) return;
    const rider = snapshot.riders.find((r) => r.id === o.rider_id);
    return {
      ...snapshot,
      stores: snapshot.stores.filter((s) => s.id === o.store_id),
      riders: rider && !finished ? [rider] : [],
      activeOrders: snapshot.activeOrders.filter(
        (a) => a.id === o.order_id || rider?.assignedOrderIds.includes(a.id),
      ),
    };
  }, [snapshot, o.rider_id, o.order_id, o.store_id, finished]);

  return (
    <>
      {route && feed && !offline && !finished ? (
        <div className="rf-map-card relative !h-[320px] overflow-hidden rounded-lg border border-rule-dark">
          <StreetMap
            sessionId={o.session_id}
            snapshot={route}
            locality="All locations"
            obstacles={feed.obstacles}
            layers={layers}
            selected={selection ?? { type: "order", id: o.order_id }}
            onSelect={select}
            routeBounds={bounds}
            resetTrigger={0}
            zoomStep={null}
            reducedMotion={!!reduced}
          />
        </div>
      ) : (
        <div>
          <DeliveryMap {...props} />
          <p className="mt-1 text-xs text-soft-dark">Simulated route diagram</p>
        </div>
      )}
      {kpis && !offline && (
        <section className="rounded-lg bg-track-dark p-3">
          <h3 className="mb-2 text-sm font-semibold">
            Network efficiency · {kpis.completed} delivered in this simulation
          </h3>
          <dl className="grid grid-cols-3 gap-2 text-xs text-soft-dark">
            {[
              ["On time", kpis.sla_pct.toFixed(1) + "%"],
              ["Avg. delivery", kpis.avg_deliv_min.toFixed(1) + " min"],
              ["Orders / rider-hour", kpis.orders_per_rider_hour?.toFixed(1) ?? "—"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="text-base font-bold text-surface">{kpis.completed ? value : "—"}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}
