import { cellToBoundary, isValidCell } from "h3-js";
import type { FeatureCollection, Geometry } from "geojson";
import { localKmToLatlon } from "@/services/api/mappers";
import { deriveFallbackH3Cells } from "@/services/simulation/heatmap";
import type { ActiveOrderState, PolicySnapshot, Vec2Km } from "@/services/simulation/types";
import type { ActiveObstacleItem, SelectedMapEntity } from "@/types";
import type { StreetRoads } from "./streetRoads";
import type { StreetFleet } from "./streetRiders";

export interface StreetMapLayers {
  showStores: boolean;
  showRiders: boolean;
  showDestinations: boolean;
  showRoutes: boolean;
  showBatchedOnly: boolean;
  showDelayedOnly: boolean;
  showDisruptions: boolean;
  showLabels: boolean;
  showBatchArcs: boolean;
  showH3Heatmap: boolean;
}

export const STREET_MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

export function geographicPosition(pos: Vec2Km): [number, number] {
  const { lat, lon } = localKmToLatlon(pos.x, pos.z);
  return [lon, lat];
}

export function buildStreetMapOverlay(
  snapshot: PolicySnapshot,
  locality: string,
  selected: SelectedMapEntity | null,
  layers: StreetMapLayers,
  obstacles: ActiveObstacleItem[],
  roads: StreetRoads,
  fleet: StreetFleet,
) {
  const { stores, riders, activeOrders, simMin } = snapshot;
  const features: FeatureCollection["features"] = [];
  const markers: { id: number; label: string; color: string; focused: boolean }[] = [];
  const localityStores = new Set(stores.filter((store) => store.zone === locality).map((store) => store.id));
  const matchesStore = (id: number) => locality === "All locations" || localityStores.has(id);
  const matchesRider = (rider: PolicySnapshot["riders"][number]) =>
    (selected?.type === "rider" && selected.id === rider.id) ||
    matchesStore(rider.homeStoreId) || (rider.assignedStoreId !== null && matchesStore(rider.assignedStoreId));
  const nearDeadline = (order: ActiveOrderState) => simMin > order.deadlineMin - 0.5;
  const active = (order: ActiveOrderState) =>
    order.status !== "DELIVERED" && order.status !== "CANCELLED_STOCKOUT";
  const localityOrders = activeOrders.filter((order) => active(order) && (
    matchesStore(order.assignedStoreId) || (selected?.type === "order" && selected.id === order.id)
  ));
  const delayedOrderIds = new Set(activeOrders.filter((order) => active(order) && nearDeadline(order)).map((order) => order.id));

  function add(geometry: Geometry, properties: Record<string, string | number | boolean>) {
    features.push({ type: "Feature", geometry, properties });
  }

  function point(kind: SelectedMapEntity["type"], id: number, pos: Vec2Km, label: string, color: string, dim = false) {
    const focused = selected?.type === kind && selected.id === id;
    add({ type: "Point", coordinates: geographicPosition(pos) }, {
      kind, entity: kind, id, label, color, dim, focused,
      text: layers.showLabels && kind !== "store" && focused ? label : "",
    });
  }

  if (layers.showStores) {
    for (const store of stores) {
      point("store", store.id, store.pos, `${store.code} · ${store.name}`,
        layers.showDisruptions && store.stockoutActive ? "#c52445" : "#352524",
        !matchesStore(store.id));
    }
  }

  if (layers.showRiders) {
    for (const rider of riders) {
      if (rider.status === "OFF_SHIFT" || !matchesRider(rider)) continue;
      if (layers.showBatchedOnly && rider.batchSize <= 1) continue;
      const delayed = rider.assignedOrderIds.some((id) => delayedOrderIds.has(id));
      if (layers.showDelayedOnly && !delayed) continue;
      const color = delayed && layers.showDisruptions ? "#d82d48" : rider.batchSize > 1 ? "#16815e" : "#ffae16";
      const focused = selected?.type === "rider" && selected.id === rider.id;
      markers.push({ id: rider.id, label: rider.name, color, focused });
    }
  }

  // Orders can finish while the map is opening. Keep the chosen drop visible.
  if (selected?.type === "order" && layers.showDestinations && !localityOrders.some((o) => o.id === selected.id)) {
    const delivered = snapshot.recentDelivered.find((o) => o.id === selected.id);
    if (delivered) point("order", delivered.id, delivered.pos, `Order #${delivered.id}`, "#126256");
  }

  for (const order of localityOrders) {
    if (layers.showBatchedOnly && order.batchSize <= 1) continue;
    if (layers.showDelayedOnly && !nearDeadline(order)) continue;
    const delayed = layers.showDisruptions && simMin > order.deadlineMin;
    const color = delayed ? "#d82d48" : order.batchSize > 1 ? "#983868" : "#ea5822";
    if (layers.showDestinations) point("order", order.id, order.pos, `Order #${order.id}`, "#ef4773");
    const matchesSelection = !selected || (
      selected.type === "store" ? selected.id === order.assignedStoreId
        : selected.type === "rider" ? selected.id === order.riderId
          : selected.id === order.id
    );
    if (layers.showRoutes && matchesSelection &&
      (order.status === "OUT_FOR_DELIVERY" || order.status === "ASSIGNED_JIT")) {
      const store = stores.find((item) => item.id === order.assignedStoreId);
      if (!store) continue;
      const rider = riders.find((item) => item.id === order.riderId);
      // The active leg is drawn with the rider below. In a batch it may
      // start at a previous customer who has left the active orders list.
      if (rider && fleet.headingTo(rider.id, order.pos)) continue;
      const drops = rider?.leg?.remainingDropIds ?? rider?.assignedOrderIds ?? [];
      const index = drops.indexOf(order.id);
      const previous = index > 0 ? activeOrders.find((item) => item.id === drops[index - 1]) : undefined;
      const path = roads.route(previous?.pos ?? store.pos, order.pos);
      if (!path || path.points.length < 2) continue;
      add({ type: "LineString", coordinates: path.points.map(geographicPosition) }, {
        kind: "route", entity: "order", id: order.id, label: `Order #${order.id} route`, color,
        focused: Boolean(selected || order.isCustomerInjected),
      });
    }
  }

  if (layers.showRoutes) {
    for (const rider of riders) {
      if (!matchesRider(rider) || rider.status === "OFF_SHIFT") continue;
      if (layers.showBatchedOnly && rider.batchSize <= 1) continue;
      if (layers.showDelayedOnly && !rider.assignedOrderIds.some((id) => delayedOrderIds.has(id))) continue;
      if (selected?.type === "rider" && selected.id !== rider.id) continue;
      if (selected?.type === "order" && !rider.assignedOrderIds.includes(selected.id)) continue;
      if (selected?.type === "store" && selected.id !== rider.assignedStoreId) continue;
      const route = fleet.route(rider.id);
      if (!route || route.points.length < 2) continue;
      add({ type: "LineString", coordinates: route.points.map(geographicPosition) }, {
        kind: "route", entity: "rider", id: rider.id, label: rider.name,
        color: selected ? "#aa250f" : rider.batchSize > 1 ? "#983868" : "#ea5822", focused: Boolean(selected),
      });
    }
  }

  if (layers.showBatchArcs) {
    const groups = new Map<string, ActiveOrderState[]>();
    const riderByOrder = new Map<number, number>();
    for (const rider of riders) {
      if (rider.status === "OFF_SHIFT" || !matchesRider(rider)) continue;
      for (const id of rider.assignedOrderIds) riderByOrder.set(id, rider.id);
    }
    for (const order of localityOrders) {
      const riderId = riderByOrder.get(order.id) ?? order.riderId;
      const key = riderId !== null ? `rider-${riderId}` : order.batchId !== null ? `batch-${order.batchId}` : null;
      if (!key) continue;
      const group = groups.get(key);
      if (group) group.push(order);
      else groups.set(key, [order]);
    }
    for (const orders of groups.values()) {
      if (orders.length < 2 || (layers.showDelayedOnly && !orders.some(nearDeadline))) continue;
      const store = stores.find((item) => item.id === orders[0].assignedStoreId);
      if (!store) continue;
      const coordinates = [];
      const rider = riders.find((item) => item.id === orders[0].riderId);
      const sequence = rider?.leg?.remainingDropIds ?? rider?.assignedOrderIds;
      if (sequence) orders.sort((a, b) => sequence.indexOf(a.id) - sequence.indexOf(b.id));
      let previous = rider && fleet.headingTo(rider.id, orders[0].pos)
        ? fleet.route(rider.id)?.points[0] ?? store.pos : store.pos;
      for (const order of orders) {
        const path = roads.route(previous, order.pos);
        if (!path) break;
        coordinates.push(...path.points.map(geographicPosition));
        previous = order.pos;
      }
      if (coordinates.length >= 2) add({ type: "LineString", coordinates }, { kind: "batch", color: "#983868" });
    }
  }

  if (layers.showH3Heatmap) {
    for (const cell of deriveFallbackH3Cells(snapshot, layers.showDisruptions)) {
      const polygon = Array.from({ length: 6 }, (_, index) => {
        const angle = (index + 0.5) * Math.PI / 3;
        return geographicPosition({ x: cell.x_km + 0.56 * Math.cos(angle), z: cell.z_km + 0.56 * Math.sin(angle) });
      });
      polygon.push(polygon[0]);
      const color = cell.kind === "gridlock" ? "#bf6852" : cell.kind === "waterlog" ? "#477d85"
        : cell.intensity > 0.55 ? "#e5ad48" : "#5a9d82";
      add({ type: "Polygon", coordinates: [polygon] }, { kind: "heat", color, intensity: cell.intensity });
    }
  }

  if (layers.showDisruptions) {
    for (const obstacle of obstacles) {
      if (!obstacle.active || !["ROAD_WATERLOGGING", "GATE_GRIDLOCK"].includes(obstacle.obstacle_type)) continue;
      const raw = obstacle.params.h3_cells ?? obstacle.params.target_h3_cells;
      if (!Array.isArray(raw)) continue;
      for (const cell of raw) {
        if (typeof cell !== "string" || !isValidCell(cell)) continue;
        const polygon = cellToBoundary(cell, true);
        add({ type: "Polygon", coordinates: [polygon] }, {
          kind: "obstacle",
          color: obstacle.obstacle_type === "ROAD_WATERLOGGING" ? "#477d85" : "#bf6852",
          intensity: Math.max(0.35, Math.min(1, obstacle.severity)),
        });
      }
    }
  }

  const overlay: FeatureCollection = { type: "FeatureCollection", features };
  return { overlay, markers };
}
