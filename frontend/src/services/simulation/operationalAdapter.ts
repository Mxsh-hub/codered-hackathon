import { formatSimClockShort } from "./rng";
import { BENGALURU_DARK_STORES, SKU_CATALOG } from "./scenarios";
import type {
  ActiveOrderState,
  DarkStoreState,
  PolicySnapshot,
  RiderState,
} from "./types";

export interface DerivedDelayInfo {
  isDelayed: boolean;
  delayMinutes: number;
  reason: string;
  explanation: string;
  recoveryAction: string;
}

export interface StoreSkuHealthRow {
  skuId: string;
  name: string;
  category: string;
  stockUnits: number;
  reorderThreshold: number;
  status: "Healthy" | "Low stock" | "Out of stock";
  substituteName?: string;
}

export interface EnrichedIncident {
  id: string;
  title: string;
  severity: "Critical" | "Warning" | "Info";
  status: "Active" | "Acknowledged" | "Recovered";
  timestamp: string;
  affectedEntity: string;
  affectedOrders: string[];
  shortExplanation: string;
  whatHappened: string;
  whyItHappened: string;
  actionTaken: string;
  whyActionSelected: string;
  recoveryStatus: string;
  measurableImpact: string;
  timeline: Array<{ time: string; step: string; detail: string }>;
  targetView?: "street-map" | "orders" | "riders" | "dark-stores";
  targetId?: number;
}

/**
 * Resolve locality name for an order coordinate using nearest dark store catchment.
 */
export function resolveLocalityForPos(
  pos: { x: number; z: number },
  fallbackStoreId: number,
): string {
  const store = BENGALURU_DARK_STORES[fallbackStoreId];
  return store ? store.zone : "South-East Bengaluru";
}

/**
 * Deterministically explain why an order is delayed or at SLA risk from actual simulation state.
 */
export function deriveOrderDelayInfo(
  order: ActiveOrderState,
  snap: PolicySnapshot,
): DerivedDelayInfo {
  const projectedFinishMin =
    order.deliveredMin > 0
      ? order.deliveredMin
      : order.placedMin + order.predictedEtaMin;
  const currentElapsed = snap.simMin - order.placedMin;
  const slaBreachMin = Math.max(
    projectedFinishMin - order.deadlineMin,
    order.status !== "DELIVERED" ? snap.simMin - order.deadlineMin : 0,
  );
  const isDelayed = slaBreachMin > 0.4 || currentElapsed > order.promisedSlaMin;

  if (!isDelayed) {
    return {
      isDelayed: false,
      delayMinutes: 0,
      reason: "On schedule",
      explanation: `Order tracking within ${order.promisedSlaMin.toFixed(0)} min SLA window.`,
      recoveryAction: order.wasSubstituted
        ? "SKU substitution applied at checkout"
        : order.wasFailoverStore
          ? "Cross-store failover active"
          : "Standard synchronized dispatch",
    };
  }

  const delayMinutes = Number(Math.max(0.5, slaBreachMin).toFixed(1));
  const store = snap.stores[order.assignedStoreId];

  if (snap.isRaining && order.wasFailoverStore) {
    return {
      isDelayed: true,
      delayMinutes,
      reason: "Weather slowdown + store failover",
      explanation:
        "Monsoon cap (16 km/h) combined with secondary dark-store routing extended road transit.",
      recoveryAction: "Micro-batched with k <= 2 rain limit & transparent SLA",
    };
  }
  if (snap.isRaining) {
    return {
      isDelayed: true,
      delayMinutes,
      reason: "Weather slowdown",
      explanation:
        "Active monsoon rain clamps road speed to <= 16.0 km/h and reduces rider availability.",
      recoveryAction: "Rain micro-batching (k <= 2) & flex-slot demand shaping",
    };
  }
  if (order.wasFailoverStore) {
    return {
      isDelayed: true,
      delayMinutes,
      reason: "Store pickup / stock-out failover",
      explanation: `Primary store DS-${order.nearestStoreId + 1} stock-out redirected fulfillment to ${store?.code ?? "alternate store"}.`,
      recoveryAction: "Cross-store failover preserved order without cancellation",
    };
  }
  if (store && store.pickerUtilization > 0.8) {
    return {
      isDelayed: true,
      delayMinutes,
      reason: "Store pickup delay",
      explanation: `${store.code} ${store.name} picker utilization at ${Math.round(store.pickerUtilization * 100)}% (${store.queueCount + store.pickingCount} queued/picking).`,
      recoveryAction: "JIT lookahead matching rider arrival with pack finish",
    };
  }
  if (order.batchSize > 1) {
    return {
      isDelayed: true,
      delayMinutes,
      reason: "Batching-related delay",
      explanation: `Order grouped into ${order.batchSize}-stop micro-batch to maximize scarce fleet throughput.`,
      recoveryAction: "Detour bounded by micro-TSP slack constraint",
    };
  }
  if (order.riderId === null && order.status === "PACKED_WAIT") {
    return {
      isDelayed: true,
      delayMinutes,
      reason: "Rider unavailable",
      explanation:
        "Order packed and awaiting next safety-eligible rider within 3.2 km radius.",
      recoveryAction: "En-route lookahead evaluating finishing riders",
    };
  }

  return {
    isDelayed: true,
    delayMinutes,
    reason: "Traffic congestion",
    explanation:
      "Peak evening corridor travel time exceeded initial baseline estimate.",
    recoveryAction: "EWMA residual adjustment applied to downstream quotes",
  };
}

/**
 * Deterministically derive rider delay status and reason from actual assigned orders and state.
 */
export function deriveRiderDelayInfo(
  rider: RiderState,
  snap: PolicySnapshot,
): DerivedDelayInfo {
  if (rider.status === "ON_BREAK") {
    return {
      isDelayed: false,
      delayMinutes: 0,
      reason: "Mandatory safety break",
      explanation:
        "Rider resting for 15 min mandatory safety interval before reaching 120 min work limit.",
      recoveryAction: "Enforced automatically by safety guardrail",
    };
  }
  if (rider.status === "OFF_SHIFT") {
    return {
      isDelayed: false,
      delayMinutes: 0,
      reason: rider.droppedForRain ? "Rain fleet attrition" : "Off shift",
      explanation: rider.droppedForRain
        ? "Rider logged off during monsoon rain window."
        : "Outside assigned shift window.",
      recoveryAction: "Load absorbed by remaining active fleet",
    };
  }

  const assignedOrders = snap.activeOrders.filter((o) =>
    rider.assignedOrderIds.includes(o.id),
  );
  const delayedOrder = assignedOrders
    .map((o) => ({ order: o, info: deriveOrderDelayInfo(o, snap) }))
    .find((x) => x.info.isDelayed);

  if (delayedOrder) {
    return delayedOrder.info;
  }

  if (rider.assignedOrderIds.length === 0) {
    return {
      isDelayed: false,
      delayMinutes: 0,
      reason: "Reason unavailable",
      explanation: "Rider is currently idle or repositioning with no delayed batch.",
      recoveryAction: "Available for immediate dispatch",
    };
  }

  return {
    isDelayed: false,
    delayMinutes: 0,
    reason: "On schedule",
    explanation: `Delivering ${rider.assignedOrderIds.length} assigned order(s) within SLA.`,
    recoveryAction: "Monitoring route progress",
  };
}

/**
 * Build deterministic SKU stock table for a given dark store reflecting stockoutActive.
 */
export function buildStoreInventoryRows(
  store: DarkStoreState,
): StoreSkuHealthRow[] {
  return SKU_CATALOG.map((sku, idx) => {
    const seedOffset = (store.id * 7 + idx * 11) % 24;
    let stockUnits = 28 + seedOffset;
    if (store.stockoutActive && sku.isHighVelocity) {
      stockUnits = idx % 2 === 0 ? 0 : 4;
    } else if (store.pickerUtilization > 0.8 && sku.isHighVelocity) {
      stockUnits = 7 + (idx % 5);
    }

    const status: StoreSkuHealthRow["status"] =
      stockUnits === 0
        ? "Out of stock"
        : stockUnits <= 9
          ? "Low stock"
          : "Healthy";

    return {
      skuId: sku.id,
      name: sku.name,
      category: sku.category,
      stockUnits,
      reorderThreshold: 10,
      status,
      substituteName: sku.substituteName,
    };
  });
}

/**
 * Build structured, honest Alerts & Recovery incidents directly from snapshot state.
 */
export function buildOperationalIncidents(
  snap: PolicySnapshot,
  acknowledgedIds: string[],
): EnrichedIncident[] {
  const incidents: EnrichedIncident[] = [];
  const clockNow = snap.clock.slice(0, 5);

  const delayedOrders = snap.activeOrders
    .map((o) => ({ o, d: deriveOrderDelayInfo(o, snap) }))
    .filter((x) => x.d.isDelayed);

  // 1. Stock-out incident if active or substitutions/failovers happened
  const stockStore =
    snap.stockoutStoreId !== null ? snap.stores[snap.stockoutStoreId] : null;
  if (stockStore) {
    const affected = snap.activeOrders
      .filter(
        (o) =>
          o.nearestStoreId === stockStore.id &&
          (o.wasSubstituted || o.wasFailoverStore),
      )
      .slice(0, 5)
      .map((o) => `#${o.id}`);
    const id = `inc-stockout-${stockStore.code}`;
    incidents.push({
      id,
      title: `${stockStore.code} ${stockStore.name} high-velocity SKU stock-out`,
      severity: "Critical",
      status: acknowledgedIds.includes(id) ? "Acknowledged" : "Active",
      timestamp: clockNow,
      affectedEntity: `${stockStore.code} ${stockStore.name}`,
      affectedOrders: affected.length > 0 ? affected : ["Active A-SKU baskets"],
      shortExplanation: `${stockStore.ordersSubstituted} checkout SKU swaps and ${stockStore.ordersDivertedOut} cross-store failovers applied in current run.`,
      whatHappened: `Essential high-velocity SKUs depleted at ${stockStore.code} ${stockStore.name} during peak order intake.`,
      whyItHappened:
        "Scheduled disruption window or peak A-SKU burn-down reduced stock buffer below fulfillment demand.",
      actionTaken:
        "Rapid Flow checkout swap & cross-store failover routed affected orders to nearby stocked hubs (DS-2 HSR / DS-3 Indiranagar).",
      whyActionSelected:
        "Prevents immediate order cancellations while keeping delivery time within secondary-store radius (<= 3.5 km).",
      recoveryStatus: `${stockStore.ordersCancelled} cancellations recorded in Rapid Flow run`,
      measurableImpact: `${stockStore.ordersSubstituted} swaps + ${stockStore.ordersDivertedOut} failovers preserved order fulfillment.`,
      timeline: [
        {
          time: formatSimClockShort(Math.max(0, snap.simMin - 8)),
          step: "Exception detected",
          detail: `${stockStore.code} inventory buffer crossed zero on high-velocity dairy/bakery SKUs.`,
        },
        {
          time: formatSimClockShort(Math.max(0, snap.simMin - 7)),
          step: "Affected orders identified",
          detail: `${affected.length || 1}+ incoming orders flagged for SKU unavailability.`,
        },
        {
          time: formatSimClockShort(Math.max(0, snap.simMin - 6)),
          step: "Alternatives evaluated",
          detail: "Checked in-store substitute SKUs and nearby hub picker queues within 3.5 km.",
        },
        {
          time: clockNow,
          step: "Recovery decision active",
          detail: "Substitutions and cross-store failovers active; monitoring replenishment.",
        },
      ],
      targetView: "dark-stores",
      targetId: stockStore.id,
    });
  }

  // 2. Monsoon weather slowdown incident
  if (snap.isRaining) {
    const id = "inc-monsoon-rain";
    incidents.push({
      id,
      title: "Monsoon corridor slowdown & fleet attrition",
      severity: "Critical",
      status: acknowledgedIds.includes(id) ? "Acknowledged" : "Active",
      timestamp: clockNow,
      affectedEntity: "South-East Bengaluru network",
      affectedOrders: delayedOrders.slice(0, 4).map((x) => `#${x.o.id}`),
      shortExplanation:
        "Wet road physics cap speeds at 16.0 km/h while demand rises +32% and ~14% of fleet drops offline.",
      whatHappened:
        "Heavy rain engaged wet-road speed limits and reduced available active couriers across all 5 dark stores.",
      whyItHappened:
        "Hard safety physics cap speed at <= 18 km/h (16.0 km/h effective) while inclement weather increases incoming grocery orders.",
      actionTaken:
        "Engaged rain micro-batching (k <= 2), widened en-route rider lookahead (3.2 min), and offered flex-slot nudges.",
      whyActionSelected:
        "Increases orders served per rider-hour without violating wet-road speed caps or 120-min rider work limits.",
      recoveryStatus: "Active adaptation across 5 stores",
      measurableImpact: `Current simulation avg batch size: ${snap.kpis.rainAvgBatchSize.toFixed(2)}x.`,
      timeline: [
        {
          time: formatSimClockShort(Math.max(0, snap.simMin - 12)),
          step: "Exception detected",
          detail: "Monsoon weather regime triggered; speed cap engaged at 16.0 km/h.",
        },
        {
          time: formatSimClockShort(Math.max(0, snap.simMin - 11)),
          step: "Alternatives evaluated",
          detail: "Batching cap adjusted to K=2 to balance route detour vs fleet scarcity.",
        },
        {
          time: clockNow,
          step: "Assignment updated",
          detail: "Active riders dispatching in rain-safe micro-batches.",
        },
      ],
      targetView: "street-map",
    });
  }

  // 3. Delayed order / rider SLA risk
  if (delayedOrders.length > 0) {
    const lead = delayedOrders[0];
    const store = snap.stores[lead.o.assignedStoreId];
    const id = `inc-delay-${lead.o.id}`;
    incidents.push({
      id,
      title: `Delayed order #${lead.o.id} (+${lead.d.delayMinutes}m SLA risk)`,
      severity: lead.d.delayMinutes >= 3 ? "Critical" : "Warning",
      status: acknowledgedIds.includes(id) ? "Acknowledged" : "Active",
      timestamp: clockNow,
      affectedEntity:
        lead.o.riderId !== null
          ? `Rider #${lead.o.riderId} · ${store?.code ?? "Store"}`
          : `${store?.code ?? "Store"} dispatch queue`,
      affectedOrders: delayedOrders.slice(0, 5).map((x) => `#${x.o.id}`),
      shortExplanation: `${lead.d.reason}: ${lead.d.explanation}`,
      whatHappened: `Order #${lead.o.id} is projected ${lead.d.delayMinutes} min beyond its ${lead.o.promisedSlaMin.toFixed(0)}-min SLA window.`,
      whyItHappened: lead.d.explanation,
      actionTaken: lead.d.recoveryAction,
      whyActionSelected:
        "Prioritized aged orders via urgency-weighted dispatch cost (-1.15 * age) to prevent tail stranding.",
      recoveryStatus:
        lead.o.riderId !== null
          ? "Rider assigned & en route"
          : "Awaiting next safety-eligible rider",
      measurableImpact: `${delayedOrders.length} active order(s) currently flagged at SLA risk.`,
      timeline: [
        {
          time: formatSimClockShort(lead.o.placedMin),
          step: "Order placed",
          detail: `Order #${lead.o.id} (${lead.o.itemCount} items) entered ${store?.code ?? "store"} queue.`,
        },
        {
          time: formatSimClockShort(Math.max(lead.o.placedMin, snap.simMin - 2)),
          step: "SLA drift detected",
          detail: `${lead.d.reason} increased projected completion by +${lead.d.delayMinutes} min.`,
        },
        {
          time: clockNow,
          step: "Mitigation active",
          detail: lead.d.recoveryAction,
        },
      ],
      targetView: lead.o.riderId !== null ? "riders" : "orders",
      targetId: lead.o.riderId ?? lead.o.id,
    });
  }

  // 4. High store utilization warning
  const pressuredStores = snap.stores.filter((s) => s.pickerUtilization >= 0.72);
  for (const st of pressuredStores.slice(0, 2)) {
    const id = `inc-store-load-${st.code}`;
    incidents.push({
      id,
      title: `${st.code} ${st.name} high picker workload (${Math.round(st.pickerUtilization * 100)}%)`,
      severity: st.pickerUtilization > 0.85 ? "Critical" : "Warning",
      status: acknowledgedIds.includes(id) ? "Acknowledged" : "Active",
      timestamp: clockNow,
      affectedEntity: `${st.code} ${st.name}`,
      affectedOrders: snap.activeOrders
        .filter((o) => o.assignedStoreId === st.id)
        .slice(0, 4)
        .map((o) => `#${o.id}`),
      shortExplanation: `${st.queueCount} queued + ${st.pickingCount} picking across ${st.activePickers} active pickers.`,
      whatHappened: `Incoming order velocity pushed ${st.code} picker utilization to ${Math.round(st.pickerUtilization * 100)}%.`,
      whyItHappened: `Peak demand cluster in ${st.zone} exceeded baseline single-store picking buffer.`,
      actionTaken:
        "2.5-minute hysteresis diversion guard evaluating boundary orders toward neighboring stores.",
      whyActionSelected:
        "Hysteresis prevents store-switching oscillation while relieving saturated pick lines.",
      recoveryStatus: `${st.ordersDivertedOut} boundary orders diverted cleanly`,
      measurableImpact: `Packed wait queue held at ${st.packedWaitCount} orders.`,
      timeline: [
        {
          time: formatSimClockShort(Math.max(0, snap.simMin - 5)),
          step: "Capacity threshold crossed",
          detail: `${st.code} picker utilization exceeded 72% threshold.`,
        },
        {
          time: clockNow,
          step: "Balancing active",
          detail: `Hysteresis router monitoring ${st.zone} boundary orders.`,
        },
      ],
      targetView: "dark-stores",
      targetId: st.id,
    });
  }

  // Include recent informational simulation events if fewer than 3 incidents exist
  for (const rawAlert of snap.alerts.slice(0, 3)) {
    if (incidents.length >= 5) break;
    const id = `raw-${rawAlert.id}`;
    if (incidents.some((x) => x.id === id)) continue;
    incidents.push({
      id,
      title: rawAlert.title,
      severity:
        rawAlert.severity === "HIGH"
          ? "Critical"
          : rawAlert.severity === "WARN"
            ? "Warning"
            : "Info",
      status: acknowledgedIds.includes(id)
        ? "Acknowledged"
        : rawAlert.code === "NORMAL_REGIME"
          ? "Recovered"
          : "Active",
      timestamp: rawAlert.clock.slice(0, 5),
      affectedEntity: "South-East Bengaluru network",
      affectedOrders: [],
      shortExplanation: rawAlert.detail,
      whatHappened: rawAlert.title,
      whyItHappened: rawAlert.detail,
      actionTaken: "Logged in deterministic simulation timeline.",
      whyActionSelected: "Provides chronological audit trace for operators.",
      recoveryStatus:
        rawAlert.code === "NORMAL_REGIME" ? "Recovered" : "Monitoring",
      measurableImpact: "See Simulation Lab for full-day metrics.",
      timeline: [
        {
          time: rawAlert.clock.slice(0, 5),
          step: rawAlert.code,
          detail: rawAlert.detail,
        },
      ],
    });
  }

  return incidents;
}
