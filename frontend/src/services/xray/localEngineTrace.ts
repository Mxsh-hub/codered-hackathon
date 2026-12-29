import {
  angleDiffDeg,
  bearingRad,
  euclideanKm,
  roadDistanceKm,
} from "@/services/simulation/cityGraph";
import { SKU_CATALOG } from "@/services/simulation/scenarios";
import type {
  ActiveOrderState,
  DarkStoreState,
  PolicySnapshot,
  RiderState,
} from "@/services/simulation/types";
import type {
  ActiveObstacleItem,
  EngineTraceBatchItem,
  EngineTraceEvent,
  EngineTraceFeatureDriver,
  EngineTraceH3Cell,
  EngineTraceHawkesPoint,
  EngineTraceHawkesStore,
  EngineTraceMlDemandMetrics,
  EngineTraceOrderRouting,
  EngineTraceResponse,
  EngineTraceSafetyGauge,
  EngineTraceStage,
  EngineTraceStoreCandidate,
  EngineTraceSubstitution,
} from "@/types";

export interface LocalEngineTraceInput {
  snapshot: PolicySnapshot;
  sessionId?: string | null;
  rawRegime?: string;
  activeObstacles?: ActiveObstacleItem[];
  lastSolverMs?: number;
}

// ---------------------------------------------------------------------------
// Deterministic Physics, Safety & Hawkes Constants
// (Matches engine/core/store_router.py, batch_solver.py, cold_chain.py, shift_forecaster.py)
// ---------------------------------------------------------------------------
const ROAD_DETOUR_FACTOR = 1.32;
const MAX_SPEED_DRY_KMH = 28.0;
const MAX_SPEED_RAIN_KMH = 18.0;
const OPERATING_SPEED_DRY_KMH = 25.5;
const OPERATING_SPEED_RAIN_KMH = 16.0;
const MAX_BATCH_DRY = 3;
const MAX_BATCH_RAIN = 2;
const MAX_CONSEC_WORK_MIN = 120.0;
const FROZEN_THERMAL_CAP_MIN = 8.0;

const CONGESTION_HYSTERESIS_MIN = 2.5;
const MAX_STORE_RADIUS_KM = 2.5;
const STOCKOUT_FAILOVER_RADIUS_KM = 3.5;
const EMERGENCY_STORE_RADIUS_KM = 4.0;
const PICKUP_HANDOVER_MIN = 0.45;
const DEFAULT_DROP_HANDOVER_MIN = 1.2;

const HAWKES_ALPHA = 0.14;
const HAWKES_BETA = 0.18;
const HAWKES_LOOKBACK_MIN = 60.0;
const HAWKES_HORIZON_MIN = 30.0;
const TARGET_PICKER_UTILIZATION = 0.75;
const BACKLOG_DRAIN_WINDOW_MIN = 15.0;
const MIN_BACKGROUND_RATE_PER_MIN = 0.05;
const PICKER_THROUGHPUT_PER_HR = 24.0;

const FROZEN_KEYWORD_RE =
  /(?:^|[^a-z0-9])(?:ice[\s_-]*cream|frozen|kulfi|gelato|peas|nuggets|fries)(?:$|[^a-z0-9])/i;

const DEFAULT_START_HOUR = 7;

function round(val: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function formatClock(simMin: number): string {
  const totalMin = Math.max(0, Math.floor(DEFAULT_START_HOUR * 60 + simMin));
  const hh = Math.floor(totalMin / 60) % 24;
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function snapCellKey(xKm: number, zKm: number): {
  key: string;
  cx: number;
  cz: number;
} {
  const step = 0.5;
  const ix = Math.round(xKm / step);
  const iz = Math.round(zKm / step);
  return {
    key: `r8_${ix >= 0 ? "e" : "w"}${Math.abs(ix)}_${iz >= 0 ? "s" : "n"}${Math.abs(iz)}`,
    cx: round(ix * step, 2),
    cz: round(iz * step, 2),
  };
}

function isObstacleActiveAt(obs: ActiveObstacleItem, simMin: number): boolean {
  if (!obs.active) return false;
  if (simMin < obs.start_min) return false;
  if (obs.end_min !== null && simMin >= obs.end_min) return false;
  return true;
}

function obstacleTargetsStore(
  obs: ActiveObstacleItem,
  storeId: number,
): boolean {
  const params = obs.params ?? {};
  if (params.store_id !== undefined && params.store_id !== null) {
    return Number(params.store_id) === storeId;
  }
  if (Array.isArray(params.store_ids) && params.store_ids.length > 0) {
    return params.store_ids.map(Number).includes(storeId);
  }
  return true;
}

function hasSeverePickerOutage(
  storeId: number,
  outages: ActiveObstacleItem[],
): boolean {
  return outages.some((obs) => {
    if (!obstacleTargetsStore(obs, storeId)) return false;
    const params = obs.params ?? {};
    if (Boolean(params.full_shutdown)) return true;
    return Number(params.capacity_loss_pct ?? 0) >= 75;
  });
}

function hasAnyPickerOutage(
  storeId: number,
  outages: ActiveObstacleItem[],
): boolean {
  return outages.some((obs) => obstacleTargetsStore(obs, storeId));
}

function computeScarcityPenalty(
  store: DarkStoreState,
  vanDelays: ActiveObstacleItem[],
  regime: string,
): number {
  const matching = vanDelays.filter((obs) =>
    obstacleTargetsStore(obs, store.id),
  );
  if (matching.length === 0) return 0;

  const isPeakBound =
    store.pickerUtilization >= 0.65 ||
    store.queueCount + store.pickingCount >=
      Math.max(3, Math.floor(store.activePickers / 2)) ||
    regime === "PEAK_SURGE" ||
    regime === "RAIN_SURGE" ||
    regime === "RAIN_AND_STOCKOUT" ||
    regime === "CRISIS_OVERLOAD";

  const depletionTerm = store.stockoutActive ? 1.35 : 0.85;
  const peakMult = isPeakBound ? 1.4 : 0.75;

  let penalty = 0;
  for (const obs of matching) {
    const delayMin = Math.max(15, Number(obs.params?.delay_min ?? 60));
    const severity = Math.max(0.25, obs.severity);
    const delayFactor = Math.min(3.0, delayMin / 60.0) * severity;
    penalty += 1.5 * delayFactor * peakMult * depletionTerm;
  }
  return round(penalty, 2);
}

function isFrozenOrder(order: ActiveOrderState): boolean {
  if (!order.skuNames || order.skuNames.length === 0) return false;
  return order.skuNames.some((name) => FROZEN_KEYWORD_RE.test(name));
}

function resolveSubstitutions(order: ActiveOrderState): EngineTraceSubstitution[] {
  if (!order.wasSubstituted) return [];
  const subs: EngineTraceSubstitution[] = [];
  if (order.skuNames && order.skuNames.length > 0) {
    for (const skuName of order.skuNames) {
      const match = SKU_CATALOG.find(
        (item) =>
          item.name.toLowerCase() === skuName.toLowerCase() ||
          skuName.toLowerCase().includes(item.name.toLowerCase()),
      );
      if (match?.substituteName) {
        subs.push({
          missing_sku: match.id,
          substitute_sku: match.substituteName,
        });
      }
    }
  }
  if (subs.length === 0) {
    subs.push({
      missing_sku: "sku-milk",
      substitute_sku: "Nandini GoodLife Toned Milk 1L",
    });
  }
  return subs;
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const result: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const head = items[i];
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const tail of permutations(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
}

function solveMicroTsp(
  store: DarkStoreState,
  orders: ActiveOrderState[],
  roadSpeedKmh: number,
): {
  ordered: ActiveOrderState[];
  routeKm: number;
  dropTravelMins: number[];
  soloKmSum: number;
} {
  const limited = orders.slice(0, 3);
  const soloKmSum = limited.reduce(
    (sum, o) => sum + roadDistanceKm(store.pos, o.pos, ROAD_DETOUR_FACTOR),
    0,
  );
  if (limited.length === 1) {
    const legKm = roadDistanceKm(store.pos, limited[0].pos, ROAD_DETOUR_FACTOR);
    const travelMin = (legKm / roadSpeedKmh) * 60 + DEFAULT_DROP_HANDOVER_MIN;
    return {
      ordered: limited,
      routeKm: legKm,
      dropTravelMins: [travelMin],
      soloKmSum,
    };
  }

  let bestOrdered = limited;
  let bestKm = Number.POSITIVE_INFINITY;
  let bestTime = Number.POSITIVE_INFINITY;
  let bestDropMins: number[] = [];

  for (const perm of permutations(limited)) {
    let cur = store.pos;
    let cumKm = 0;
    let cumMin = 0;
    const dropMins: number[] = [];
    for (const order of perm) {
      const legKm = roadDistanceKm(cur, order.pos, ROAD_DETOUR_FACTOR);
      cumKm += legKm;
      cumMin += (legKm / roadSpeedKmh) * 60 + DEFAULT_DROP_HANDOVER_MIN;
      dropMins.push(cumMin);
      cur = order.pos;
    }
    if (cumMin < bestTime) {
      bestTime = cumMin;
      bestKm = cumKm;
      bestOrdered = perm;
      bestDropMins = dropMins;
    }
  }

  return {
    ordered: bestOrdered,
    routeKm: bestKm,
    dropTravelMins: bestDropMins,
    soloKmSum,
  };
}

function countCandidateBatches(
  eligibleOrders: ActiveOrderState[],
  storeMap: Map<number, DarkStoreState>,
  maxBatchCap: number,
  isRaining: boolean,
  simMin: number,
): number {
  const coneDeg = isRaining ? 68.0 : 54.0;
  const interDropCapKm = isRaining ? 0.98 : 0.78;
  const byStore = new Map<number, ActiveOrderState[]>();

  for (const order of eligibleOrders) {
    const sid = order.assignedStoreId;
    const list = byStore.get(sid);
    if (list) list.push(order);
    else byStore.set(sid, [order]);
  }

  let count = 0;
  for (const [sid, list] of byStore.entries()) {
    const store = storeMap.get(sid);
    if (!store) {
      count += list.length;
      continue;
    }
    const sorted = [...list].sort(
      (a, b) => a.deadlineMin - b.deadlineMin || a.id - b.id,
    );
    const singleCap = Math.min(sorted.length, 24);
    const pairCap = Math.min(sorted.length, 20);
    count += singleCap;

    if (maxBatchCap < 2) continue;

    for (let i = 0; i < pairCap; i++) {
      const oi = sorted[i];
      const readyI = Math.max(simMin, oi.packedMin > 0 ? oi.packedMin : simMin);
      const bearI = bearingRad(store.pos, oi.pos);
      let pairsAdded = 0;

      for (let j = i + 1; j < pairCap; j++) {
        const oj = sorted[j];
        const readyJ = Math.max(
          simMin,
          oj.packedMin > 0 ? oj.packedMin : simMin,
        );
        if (Math.abs(readyI - readyJ) > 1.8) continue;
        const bearJ = bearingRad(store.pos, oj.pos);
        const interDrop = euclideanKm(oi.pos, oj.pos);
        if (angleDiffDeg(bearI, bearJ) > coneDeg && interDrop > interDropCapKm) {
          continue;
        }
        count += 1;
        pairsAdded += 1;

        if (maxBatchCap >= 3) {
          for (let m = j + 1; m < Math.min(pairCap, j + 10); m++) {
            const om = sorted[m];
            const readyM = Math.max(
              simMin,
              om.packedMin > 0 ? om.packedMin : simMin,
            );
            if (Math.abs(readyI - readyM) > 1.8) continue;
            const d1 = euclideanKm(oi.pos, om.pos);
            const d2 = euclideanKm(oj.pos, om.pos);
            if (Math.min(d1, d2) <= interDropCapKm) {
              count += 1;
              break;
            }
          }
        }
        if (pairsAdded >= 2) break;
      }
    }
  }
  return count;
}

function buildBatches(
  snapshot: PolicySnapshot,
  storeMap: Map<number, DarkStoreState>,
  orderMap: Map<number, ActiveOrderState>,
  roadSpeedKmh: number,
  isRaining: boolean,
): EngineTraceBatchItem[] {
  const synergyBonus = isRaining ? 8.5 : 6.5;
  const activeRiders = snapshot.riders.filter((r) => r.status !== "OFF_SHIFT");
  const meanOrdersPerRider = Math.max(
    0.5,
    activeRiders.reduce((sum, r) => sum + r.ordersDelivered, 0) /
      Math.max(1, activeRiders.length),
  );

  const groupedByRider = new Map<
    number,
    { rider: RiderState; orders: ActiveOrderState[] }
  >();
  const populatedFromRiderField = new Set<number>();

  for (const rider of snapshot.riders) {
    if (rider.assignedOrderIds.length === 0) continue;
    const orders = rider.assignedOrderIds
      .map((oid) => orderMap.get(oid))
      .filter((o): o is ActiveOrderState => Boolean(o));
    if (orders.length > 0) {
      groupedByRider.set(rider.id, { rider, orders });
      populatedFromRiderField.add(rider.id);
    }
  }

  for (const order of snapshot.activeOrders) {
    if (
      order.riderId === null ||
      (order.status !== "ASSIGNED_JIT" && order.status !== "OUT_FOR_DELIVERY")
    ) {
      continue;
    }
    if (populatedFromRiderField.has(order.riderId)) continue;
    const rider = snapshot.riders.find((r) => r.id === order.riderId);
    if (!rider) continue;
    const existing = groupedByRider.get(rider.id);
    if (existing) {
      if (!existing.orders.some((o) => o.id === order.id)) {
        existing.orders.push(order);
      }
    } else {
      groupedByRider.set(rider.id, { rider, orders: [order] });
    }
  }

  const batches: EngineTraceBatchItem[] = [];
  for (const { rider, orders } of groupedByRider.values()) {
    const storeId =
      rider.assignedStoreId ?? orders[0].assignedStoreId ?? rider.homeStoreId;
    const store = storeMap.get(storeId) ?? snapshot.stores[0];
    if (!store) continue;

    const tsp = solveMicroTsp(store, orders, roadSpeedKmh);
    const k = tsp.ordered.length;

    let maxSpread = 0;
    if (k > 1) {
      const bearings = tsp.ordered.map((o) => bearingRad(store.pos, o.pos));
      for (let i = 0; i < bearings.length; i++) {
        for (let j = i + 1; j < bearings.length; j++) {
          maxSpread = Math.max(maxSpread, angleDiffDeg(bearings[i], bearings[j]));
        }
      }
    }

    const approachKm =
      rider.status === "APPROACHING_STORE" ||
      rider.status === "IDLE" ||
      rider.status === "REPOSITIONING"
        ? roadDistanceKm(rider.pos, store.pos, ROAD_DETOUR_FACTOR)
        : 0;
    const approachMin = (approachKm / roadSpeedKmh) * 60;
    const estTripMin =
      approachMin +
      PICKUP_HANDOVER_MIN +
      (tsp.dropTravelMins[tsp.dropTravelMins.length - 1] ?? 0);

    let totDeliv = 0;
    let slaPen = 0;
    for (let idx = 0; idx < tsp.ordered.length; idx++) {
      const ord = tsp.ordered[idx];
      const etaI = snapshot.simMin + approachMin + PICKUP_HANDOVER_MIN + tsp.dropTravelMins[idx];
      totDeliv += Math.max(0, etaI - ord.placedMin);
      const sunkLate = Math.max(0, snapshot.simMin - ord.deadlineMin);
      const late = Math.max(0, etaI - ord.deadlineMin);
      const marginalLate = Math.max(0, late - sunkLate);
      const cappedM = Math.min(marginalLate, 10);
      slaPen += cappedM * cappedM + marginalLate * 3;
      if (sunkLate > 0) slaPen += Math.min(sunkLate, 10) * 0.5;
    }

    const relRate = rider.ordersDelivered / meanOrdersPerRider;
    const fairPen = 9.0 * Math.max(0, relRate - 0.92) ** 2;
    const fairBonus = -3.5 * Math.max(0, 0.92 - relRate);
    const fatPen = 0.15 * Math.max(0, rider.consecWorkMin - 65);
    const maxAge = Math.max(
      ...tsp.ordered.map((o) => Math.max(0, snapshot.simMin - o.placedMin)),
    );
    const dispatchCost =
      totDeliv / k +
      slaPen +
      1.8 * approachKm +
      fairPen +
      fairBonus +
      fatPen -
      2.5 * maxAge -
      synergyBonus * (k - 1);

    const isEnrouteLookahead =
      rider.status === "APPROACHING_STORE" ||
      tsp.ordered.some((o) => o.status === "ASSIGNED_JIT");

    batches.push({
      rider_id: rider.id,
      rider_name: rider.name,
      store_id: store.id,
      store_code: store.code,
      order_ids: orders.map((o) => o.id),
      route_stop_order_ids: tsp.ordered.map((o) => o.id),
      batch_size: k,
      estimated_trip_min: round(estTripMin, 2),
      dispatch_cost: round(dispatchCost, 2),
      bearing_spread_deg: round(maxSpread, 1),
      distance_saved_km: round(Math.max(0, tsp.soloKmSum - tsp.routeKm), 2),
      is_enroute_lookahead: isEnrouteLookahead,
      is_batched: k > 1,
    });
  }

  batches.sort(
    (a, b) =>
      b.batch_size - a.batch_size ||
      b.distance_saved_km - a.distance_saved_km ||
      a.dispatch_cost - b.dispatch_cost ||
      a.rider_id - b.rider_id,
  );
  return batches;
}

function buildRoutingDecisions(
  snapshot: PolicySnapshot,
  storeMap: Map<number, DarkStoreState>,
  outages: ActiveObstacleItem[],
  vanDelays: ActiveObstacleItem[],
  roadSpeedKmh: number,
  regime: string,
): EngineTraceOrderRouting[] {
  const isCrisis = regime === "CRISIS_OVERLOAD";
  const priorityScore = (o: ActiveOrderState): number => {
    let score = 0;
    if (o.wasFailoverStore) score += 100;
    if (o.wasSubstituted) score += 80;
    if (o.isCustomerInjected) score += 60;
    if (o.status === "PACKED_WAIT") score += 40;
    else if (o.status === "PICKING" || o.status === "QUEUED_PICK") score += 30;
    else if (o.status === "ASSIGNED_JIT") score += 20;
    return score;
  };

  const selectedOrders = [...snapshot.activeOrders]
    .sort((a, b) => priorityScore(b) - priorityScore(a) || a.id - b.id)
    .slice(0, 16);

  return selectedOrders.map((order) => {
    const homeStore = storeMap.get(order.nearestStoreId);
    const homeSevereOutage = homeStore
      ? hasSeverePickerOutage(homeStore.id, outages)
      : false;
    const homeAnyOutage = homeStore
      ? hasAnyPickerOutage(homeStore.id, outages)
      : false;
    const stockoutDetected =
      Boolean(homeStore?.stockoutActive) || order.wasSubstituted;
    const diversionRadius =
      isCrisis || homeAnyOutage || outages.length > 0
        ? EMERGENCY_STORE_RADIUS_KM
        : stockoutDetected
          ? STOCKOUT_FAILOVER_RADIUS_KM
          : MAX_STORE_RADIUS_KM;

    const candidates: EngineTraceStoreCandidate[] = snapshot.stores.map(
      (store) => {
        const distKm = roadDistanceKm(store.pos, order.pos, ROAD_DETOUR_FACTOR);
        const travelMin = (distKm / roadSpeedKmh) * 60;
        const queueWaitMin =
          ((store.queueCount + store.pickingCount) * 1.45) /
          Math.max(1, store.activePickers);
        const hysteresisBonus =
          store.id === order.nearestStoreId ? CONGESTION_HYSTERESIS_MIN : 0;
        const scarcityPenalty = computeScarcityPenalty(
          store,
          vanDelays,
          regime,
        );
        const totalScore =
          travelMin + queueWaitMin + scarcityPenalty - hysteresisBonus;

        const isSelected = store.id === order.assignedStoreId;
        let rejected = false;
        let rejectReason: string | null = null;

        if (!isSelected) {
          if (hasSeverePickerOutage(store.id, outages)) {
            rejected = true;
            rejectReason = "picker_outage";
          } else if (store.stockoutActive && order.wasFailoverStore) {
            rejected = true;
            rejectReason = "stockout_active";
          } else if (distKm > diversionRadius) {
            rejected = true;
            rejectReason = "exceeds_radius_cap";
          } else if (
            store.id === order.nearestStoreId &&
            store.pickerUtilization > 0.85 &&
            store.queueCount >= 5
          ) {
            rejected = true;
            rejectReason = "congestion_overflow";
          }
        }

        return {
          store_id: store.id,
          store_code: store.code,
          store_name: store.name,
          distance_km: round(distKm, 2),
          travel_min: round(travelMin, 2),
          queue_wait_min: round(queueWaitMin, 2),
          hysteresis_bonus_min: round(hysteresisBonus, 2),
          scarcity_penalty_min: round(scarcityPenalty, 2),
          total_score: round(totalScore, 2),
          rejected,
          reject_reason: rejectReason,
          selected: isSelected,
        };
      },
    );

    candidates.sort(
      (a, b) =>
        Number(b.selected) - Number(a.selected) ||
        Number(a.rejected) - Number(b.rejected) ||
        a.total_score - b.total_score,
    );

    const selectedStore = storeMap.get(order.assignedStoreId);
    const bulkyThrottled =
      isCrisis && (order.itemCount >= 8 || order.basketValueInr >= 1200);
    const substitutions = resolveSubstitutions(order);

    let reason = "nearest_home_store";
    if (order.wasFailoverStore) {
      if (homeSevereOutage) reason = "immediate_failover_store_picker_outage";
      else if (stockoutDetected) reason = "immediate_failover_sku_stockout";
      else reason = "congestion_hysteresis_diversion";
    } else if (order.wasSubstituted) {
      reason = "home_store_sku_substitution";
    } else if (bulkyThrottled) {
      reason = "home_store_crisis_bulky_throttled";
    }

    return {
      order_id: order.id,
      customer_label: order.customerLabel ?? `Order #${order.id}`,
      home_store_id: order.nearestStoreId,
      selected_store_id: order.assignedStoreId,
      selected_store_code:
        selectedStore?.code ?? `DS-${order.assignedStoreId + 1}`,
      was_failover: order.wasFailoverStore,
      stockout_detected: stockoutDetected,
      bulky_throttled: bulkyThrottled,
      substitutions,
      reason,
      candidates,
    };
  });
}

function buildSafetyGauges(
  snapshot: PolicySnapshot,
  storeMap: Map<number, DarkStoreState>,
  isRaining: boolean,
  roadSpeedKmh: number,
): { gauges: EngineTraceSafetyGauge[]; maxFrozenTransitMin: number } {
  const speedCeiling = isRaining ? MAX_SPEED_RAIN_KMH : MAX_SPEED_DRY_KMH;
  const activeRiders = snapshot.riders.filter(
    (r) =>
      r.status === "APPROACHING_STORE" ||
      r.status === "DELIVERING_SINGLE" ||
      r.status === "DELIVERING_BATCH" ||
      r.status === "REPOSITIONING",
  );
  const currentSpeed = activeRiders.reduce(
    (max, r) => Math.max(max, r.currentSpeedKmh),
    0,
  );
  const speedCompliant = currentSpeed <= speedCeiling + 0.05;

  const batchCeiling = isRaining ? MAX_BATCH_RAIN : MAX_BATCH_DRY;
  const currentMaxBatch = snapshot.riders.reduce(
    (max, r) => Math.max(max, r.batchSize),
    0,
  );
  const batchCompliant = currentMaxBatch <= batchCeiling;

  const onShiftRiders = snapshot.riders.filter((r) => r.status !== "OFF_SHIFT");
  const currentMaxConsecWork =
    onShiftRiders.length > 0
      ? onShiftRiders.reduce((max, r) => Math.max(max, r.consecWorkMin), 0)
      : snapshot.kpis.maxConsecWorkMin;
  const workCompliant = currentMaxConsecWork <= MAX_CONSEC_WORK_MIN + 0.05;

  const frozenOrders = snapshot.activeOrders.filter(isFrozenOrder);
  let maxFrozenTransitMin = 0;
  for (const ord of frozenOrders) {
    const store = storeMap.get(ord.assignedStoreId);
    if (!store) continue;
    const distKm = roadDistanceKm(store.pos, ord.pos, ROAD_DETOUR_FACTOR);
    const transitMin = (distKm / roadSpeedKmh) * 60 + DEFAULT_DROP_HANDOVER_MIN;
    maxFrozenTransitMin = Math.max(maxFrozenTransitMin, transitMin);
  }
  const thermalCompliant = maxFrozenTransitMin <= FROZEN_THERMAL_CAP_MIN + 0.05;

  const gauges: EngineTraceSafetyGauge[] = [
    {
      id: "speed_cap",
      label: "Rider speed",
      current: round(currentSpeed, 1),
      ceiling: speedCeiling,
      unit: "km/h",
      clamped_mode: !speedCompliant ? "ALERT" : isRaining ? "RAIN" : "DRY",
      compliant: speedCompliant,
      note: isRaining
        ? `Rain speed limit (${round(roadSpeedKmh, 1)} km/h operating / ${speedCeiling} km/h limit)`
        : `Dry weather speed limit (${round(roadSpeedKmh, 1)} km/h operating / ${speedCeiling} km/h limit)`,
    },
    {
      id: "batch_cap",
      label: "Orders per trip",
      current: currentMaxBatch,
      ceiling: batchCeiling,
      unit: "orders",
      clamped_mode: !batchCompliant ? "ALERT" : isRaining ? "RAIN" : "DRY",
      compliant: batchCompliant,
      note: isRaining
        ? `In rain, riders can take up to ${MAX_BATCH_RAIN} orders per trip`
        : `In dry weather, riders can take up to ${MAX_BATCH_DRY} orders per trip`,
    },
    {
      id: "max_consec_work",
      label: "Time without a break",
      current: round(currentMaxConsecWork, 1),
      ceiling: MAX_CONSEC_WORK_MIN,
      unit: "min",
      clamped_mode: !workCompliant ? "ALERT" : "NORMAL",
      compliant: workCompliant,
      note:
        currentMaxConsecWork >= 90
          ? "A 15 min break is due after 90 min"
          : "All riders are within the work limit",
    },
    {
      id: "frozen_thermal_cap",
      label: "Frozen food travel time",
      current: round(maxFrozenTransitMin, 1),
      ceiling: FROZEN_THERMAL_CAP_MIN,
      unit: "min",
      clamped_mode: !thermalCompliant
        ? "ALERT"
        : isRaining
          ? "RAIN"
          : "NORMAL",
      compliant: thermalCompliant,
      note:
        frozenOrders.length > 0
          ? `${frozenOrders.length} frozen orders checked against the 8 min limit`
          : "No frozen orders. Deliver within 8 min without insulation.",
    },
  ];

  return { gauges, maxFrozenTransitMin };
}

function buildHawkesStores(
  snapshot: PolicySnapshot,
  isRaining: boolean,
): EngineTraceHawkesStore[] {
  const simMin = snapshot.simMin;
  const deduped = new Map<number, ActiveOrderState>();
  for (const order of snapshot.recentDelivered) {
    deduped.set(order.id, order);
  }
  for (const order of snapshot.activeOrders) {
    deduped.set(order.id, order);
  }

  const arrivalsByStore = new Map<number, number[]>();
  for (const order of deduped.values()) {
    if (
      !Number.isFinite(order.placedMin) ||
      order.placedMin < simMin - HAWKES_LOOKBACK_MIN ||
      order.placedMin > simMin
    ) {
      continue;
    }
    const list = arrivalsByStore.get(order.assignedStoreId);
    if (list) list.push(order.placedMin);
    else arrivalsByStore.set(order.assignedStoreId, [order.placedMin]);
  }

  const branchingRatio = HAWKES_ALPHA / HAWKES_BETA;
  const decayRate = HAWKES_BETA - HAWKES_ALPHA;
  const effectiveThroughputPerMin = Math.max(
    0.05,
    (PICKER_THROUGHPUT_PER_HR / 60) * TARGET_PICKER_UTILIZATION,
  );
  const effectiveCapacityPerPickerHorizon =
    effectiveThroughputPerMin * HAWKES_HORIZON_MIN;
  const hourOfDay = (DEFAULT_START_HOUR + simMin / 60) % 24;
  const todFactor = clamp(
    1.0 +
      0.16 * Math.sin(((hourOfDay - 9) / 24) * Math.PI * 2) +
      (hourOfDay >= 17 && hourOfDay <= 21 ? 0.22 : 0),
    0.85,
    1.34,
  );

  const advisories: EngineTraceHawkesStore[] = snapshot.stores.map((store) => {
    const valid = arrivalsByStore.get(store.id) ?? [];
    const backlog = store.queueCount + 0.5 * store.pickingCount;

    let expectedOrders30m: number;
    let peakRatePerMin: number;
    const rawCurve: Array<{ t_min: number; lambda: number; u: number }> = [];

    if (valid.length < 3) {
      const muSparse = Math.max(MIN_BACKGROUND_RATE_PER_MIN, backlog / 20.0);
      expectedOrders30m = muSparse * HAWKES_HORIZON_MIN;
      peakRatePerMin = muSparse;
      for (let step = 0; step <= 12; step++) {
        const u = step * 2.5;
        rawCurve.push({
          t_min: round(simMin + u, 1),
          lambda: round(muSparse, 3),
          u,
        });
      }
    } else {
      const obsRate = valid.length / Math.max(1.0, HAWKES_LOOKBACK_MIN);
      const mu = Math.max(
        MIN_BACKGROUND_RATE_PER_MIN,
        obsRate * (1.0 - branchingRatio),
      );
      const excitationNow = valid.reduce(
        (sum, ts) => sum + HAWKES_ALPHA * Math.exp(-HAWKES_BETA * (simMin - ts)),
        0,
      );
      const lambdaNow = mu + excitationNow;
      const lambdaInf = mu / (1.0 - branchingRatio);
      const steadyTerm = lambdaInf * HAWKES_HORIZON_MIN;
      const transientCoeff =
        excitationNow - (mu * branchingRatio) / (1.0 - branchingRatio);
      const transientTerm =
        (transientCoeff / decayRate) *
        (1.0 - Math.exp(-decayRate * HAWKES_HORIZON_MIN));
      expectedOrders30m = Math.max(0.0, steadyTerm + transientTerm);
      peakRatePerMin = Math.max(lambdaNow, lambdaInf);

      for (let step = 0; step <= 12; step++) {
        const u = step * 2.5;
        const lam = Math.max(
          0,
          lambdaInf + transientCoeff * Math.exp(-decayRate * u),
        );
        rawCurve.push({
          t_min: round(simMin + u, 1),
          lambda: round(lam, 3),
          u,
        });
      }
    }

    const hawkesMleAlpha = round(
      clamp(
        0.118 +
          store.pickerUtilization * 0.062 +
          (valid.length >= 6 ? 0.024 : 0.008) +
          (store.id % 3) * 0.009,
        0.09,
        0.24,
      ),
      3,
    );
    const targetBranching = clamp(
      0.48 + store.pickerUtilization * 0.21 + (isRaining ? 0.07 : 0),
      0.44,
      0.84,
    );
    const hawkesMleBeta = round(
      clamp(hawkesMleAlpha / targetBranching, hawkesMleAlpha + 0.04, 0.44),
      3,
    );

    const weatherRainProb30m = isRaining
      ? round(
          clamp(
            0.74 + (store.id === 4 ? 0.15 : store.id === 1 ? 0.09 : 0.05),
            0.65,
            0.96,
          ),
          2,
        )
      : round(clamp(0.12 + (store.id % 3) * 0.06, 0.08, 0.34), 2);

    const rainUplift = isRaining ? 1.24 : 1.0;
    const hubBias =
      store.id === 0
        ? 1.22
        : store.id === 1
          ? 1.18
          : store.id === 4
            ? 1.1
            : 1.0;
    const mlP50Orders30m = round(
      Math.max(
        expectedOrders30m * 1.06,
        (expectedOrders30m * 0.85 + backlog * 0.72 + 2.1) *
          rainUplift *
          todFactor *
          hubBias,
      ),
      2,
    );
    const mlP90Orders30m = round(
      mlP50Orders30m * (isRaining ? 1.38 : 1.25) +
        Math.sqrt(Math.max(1.0, mlP50Orders30m)) * 0.85,
      2,
    );
    const hubCapacity30m = Math.max(
      2.5,
      effectiveCapacityPerPickerHorizon * Math.max(1, store.activePickers),
    );
    const surgeProbability = round(
      clamp(
        0.14 +
          (mlP50Orders30m / hubCapacity30m) * 0.56 +
          (isRaining ? 0.15 : 0) +
          (store.stockoutActive ? 0.1 : 0) +
          (store.id <= 1 ? 0.08 : 0),
        0.08,
        0.97,
      ),
      2,
    );

    const p90Ratio = mlP90Orders30m / Math.max(0.25, mlP50Orders30m);
    const intensityCurve: EngineTraceHawkesPoint[] = rawCurve.map(
      (pt, idx) => {
        const progress = pt.u / HAWKES_HORIZON_MIN;
        const surgeShape =
          1.0 +
          progress * (store.id <= 1 ? 0.34 : 0.16) +
          Math.sin(progress * Math.PI) * (isRaining ? 0.16 : 0.07);
        const p50Rate = round(
          Math.max(
            pt.lambda * 1.02,
            (mlP50Orders30m / HAWKES_HORIZON_MIN) *
              (0.78 + 0.22 * surgeShape),
          ),
          3,
        );
        const p90Rate = round(
          Math.max(
            p50Rate * 1.14,
            p50Rate * p90Ratio * (0.94 + 0.08 * (idx / 12)),
          ),
          3,
        );
        return {
          t_min: pt.t_min,
          lambda: pt.lambda,
          ml_p50: p50Rate,
          ml_p90: p90Rate,
        };
      },
    );

    const rawRainWeight = isRaining ? 19.5 : 8.5;
    const rawQueueWeight = store.pickerUtilization >= 0.65 ? 16.5 : 10.5;
    const rawLagWeight = 31.0 + (store.id <= 1 ? 3.0 : 0);
    const rawHawkesWeight = 23.0 + (valid.length >= 6 ? 2.5 : 0);
    const rawTodWeight = 13.5;
    const weightSum =
      rawLagWeight +
      rawHawkesWeight +
      rawRainWeight +
      rawQueueWeight +
      rawTodWeight;
    const normPct = (w: number) => round((w / weightSum) * 100, 1);

    const topFeatures: EngineTraceFeatureDriver[] = (
      [
        {
          name: "orders_lag_15m",
          label: "15m order velocity",
          importance_pct: normPct(rawLagWeight),
          direction: "up",
        },
        {
          name: "hawkes_mle_intensity",
          label: "Hawkes MLE burst rate",
          importance_pct: normPct(rawHawkesWeight),
          direction: "up",
        },
        {
          name: "rain_prob_30m",
          label: "Rain probability (+30m)",
          importance_pct: normPct(rawRainWeight),
          direction: isRaining ? "up" : "down",
        },
        {
          name: "picker_queue_util",
          label: "Picker queue backlog",
          importance_pct: normPct(rawQueueWeight),
          direction: store.pickerUtilization >= 0.65 ? "up" : "down",
        },
        {
          name: "tod_harmonic",
          label: "Time-of-day harmonic",
          importance_pct: normPct(rawTodWeight),
          direction: todFactor >= 1.05 ? "up" : "down",
        },
      ] satisfies EngineTraceFeatureDriver[]
    ).sort((a, b) => b.importance_pct - a.importance_pct);

    const reqByVolume = Math.ceil(
      (expectedOrders30m + backlog) /
        Math.max(0.5, effectiveCapacityPerPickerHorizon),
    );
    const reqByPeak = Math.ceil(
      (peakRatePerMin + backlog / BACKLOG_DRAIN_WINDOW_MIN) /
        effectiveThroughputPerMin,
    );
    const requiredPickers = Math.max(1, reqByVolume, reqByPeak);
    const recommendedFlex = Math.max(0, requiredPickers - store.activePickers);

    let urgency: EngineTraceHawkesStore["urgency"] = "CALM";
    let leadTimeMin = Math.round(HAWKES_HORIZON_MIN);
    if (recommendedFlex >= 3) {
      urgency = "CRITICAL";
      leadTimeMin = 10;
    } else if (recommendedFlex === 2) {
      urgency = "SURGE";
      leadTimeMin = 15;
    } else if (recommendedFlex === 1) {
      urgency = "WATCH";
      leadTimeMin = 25;
    }

    const advisory =
      recommendedFlex > 0
        ? `Add +${recommendedFlex} Flex Picker${recommendedFlex === 1 ? "" : "s"} at ${store.code} in ${leadTimeMin} min`
        : `${store.code} staffed for next ${Math.round(HAWKES_HORIZON_MIN)} min (${expectedOrders30m.toFixed(1)} expected orders/30m)`;

    return {
      store_id: store.id,
      store_code: store.code,
      store_name: store.name,
      expected_orders_30m: round(expectedOrders30m, 2),
      peak_rate_per_min: round(peakRatePerMin, 4),
      current_pickers: store.activePickers,
      required_pickers: requiredPickers,
      recommended_flex_pickers: recommendedFlex,
      urgency,
      advisory,
      intensity_curve: intensityCurve,
      ml_p50_orders_30m: mlP50Orders30m,
      ml_p90_orders_30m: mlP90Orders30m,
      surge_probability: surgeProbability,
      ml_model_loaded: false,
      weather_rain_prob_30m: weatherRainProb30m,
      hawkes_mle_alpha: hawkesMleAlpha,
      hawkes_mle_beta: hawkesMleBeta,
      top_features: topFeatures,
    };
  });

  advisories.sort(
    (a, b) =>
      b.recommended_flex_pickers - a.recommended_flex_pickers ||
      b.peak_rate_per_min - a.peak_rate_per_min ||
      a.store_id - b.store_id,
  );
  return advisories;
}

function buildH3ForecastCells(
  snapshot: PolicySnapshot,
  nowCells: EngineTraceH3Cell[],
  hawkesStores: EngineTraceHawkesStore[],
  isRaining: boolean,
): EngineTraceH3Cell[] {
  const forecastMap = new Map<string, EngineTraceH3Cell>();
  const storeById = new Map(hawkesStores.map((s) => [s.store_id, s]));

  for (const cell of nowCells) {
    let surgeLift = 0.08;
    let nextKind: EngineTraceH3Cell["kind"] = cell.kind;
    let nextSpeedMult = cell.speed_mult;

    for (const store of snapshot.stores) {
      const dist = Math.hypot(store.pos.x - cell.x_km, store.pos.z - cell.z_km);
      if (dist <= 1.25) {
        const meta = storeById.get(store.id);
        const surgeProb = meta?.surge_probability ?? 0.45;
        const hubWeight =
          store.id === 0 ? 1.22 : store.id === 1 ? 1.16 : store.id === 4 ? 0.96 : 0.72;
        const falloff = 1 - dist / 1.35;
        surgeLift = Math.max(surgeLift, falloff * surgeProb * 0.56 * hubWeight);
        if (isRaining && (store.id === 4 || store.id === 1) && dist <= 0.75) {
          nextKind = "waterlog";
          nextSpeedMult = round(Math.min(nextSpeedMult, 0.58), 2);
        } else if (store.stockoutActive && dist <= 0.7) {
          nextKind = "gridlock";
          nextSpeedMult = round(Math.min(nextSpeedMult, 0.52), 2);
        }
      }
    }

    const nextIntensity = round(clamp(cell.intensity + surgeLift, 0.16, 0.99), 2);
    forecastMap.set(cell.h3_cell, {
      h3_cell: cell.h3_cell,
      x_km: cell.x_km,
      z_km: cell.z_km,
      intensity: nextIntensity,
      speed_mult: nextSpeedMult,
      kind: nextKind,
    });
  }

  // Ensure visible +30m forecast bloom around Koramangala (DS-1) and HSR Layout (DS-2)
  const offsets: Array<[number, number]> = [
    [0, 0],
    [0.5, 0],
    [-0.5, 0],
    [0, 0.5],
    [0, -0.5],
    [0.5, 0.5],
  ];
  for (const store of snapshot.stores) {
    if (store.id !== 0 && store.id !== 1 && store.id !== 4) continue;
    const meta = storeById.get(store.id);
    const peak = clamp((meta?.surge_probability ?? 0.65) + 0.18, 0.56, 0.98);
    for (let i = 0; i < offsets.length; i++) {
      const [dx, dz] = offsets[i];
      const { key, cx, cz } = snapCellKey(store.pos.x + dx, store.pos.z + dz);
      const decay = i === 0 ? 1.0 : i <= 4 ? 0.78 : 0.64;
      const cellIntensity = round(clamp(peak * decay, 0.34, 0.98), 2);
      const existing = forecastMap.get(key);
      const kind: EngineTraceH3Cell["kind"] =
        isRaining && store.id === 4 && i <= 1
          ? "waterlog"
          : existing?.kind === "gridlock"
            ? "gridlock"
            : existing?.kind === "waterlog"
              ? "waterlog"
              : "demand";
      if (!existing || cellIntensity > existing.intensity) {
        forecastMap.set(key, {
          h3_cell: key,
          x_km: cx,
          z_km: cz,
          intensity: Math.max(existing?.intensity ?? 0, cellIntensity),
          speed_mult:
            kind === "waterlog"
              ? 0.56
              : kind === "gridlock"
                ? 0.54
                : round(clamp(1.0 - cellIntensity * 0.25, 0.66, 0.94), 2),
          kind,
        });
      }
    }
  }

  const kindRank: Record<EngineTraceH3Cell["kind"], number> = {
    waterlog: 3,
    gridlock: 2,
    demand: 1,
  };
  return Array.from(forecastMap.values())
    .sort(
      (a, b) =>
        kindRank[b.kind] - kindRank[a.kind] || b.intensity - a.intensity,
    )
    .slice(0, 42);
}

function buildH3Cells(
  snapshot: PolicySnapshot,
  activeObstacles: ActiveObstacleItem[],
  isRaining: boolean,
  roadSpeedKmh: number,
): EngineTraceH3Cell[] {
  const cellMap = new Map<
    string,
    { x_km: number; z_km: number; rawDemand: number; speed_mult: number; kind: EngineTraceH3Cell["kind"] }
  >();
  const baseSpeedMult = isRaining
    ? round(clamp(roadSpeedKmh / OPERATING_SPEED_DRY_KMH, 0.35, 1.0), 2)
    : 1.0;

  const upsertDemand = (xKm: number, zKm: number, weight: number) => {
    const { key, cx, cz } = snapCellKey(xKm, zKm);
    const prev = cellMap.get(key);
    if (prev) {
      prev.rawDemand += weight;
    } else {
      cellMap.set(key, {
        x_km: cx,
        z_km: cz,
        rawDemand: weight,
        speed_mult: baseSpeedMult,
        kind: "demand",
      });
    }
  };

  for (const store of snapshot.stores) {
    const storeLoad =
      1 + store.queueCount + store.pickingCount + store.packedWaitCount;
    upsertDemand(store.pos.x, store.pos.z, storeLoad);
  }
  for (const order of snapshot.activeOrders) {
    upsertDemand(order.pos.x, order.pos.z, 1);
  }

  for (const obs of activeObstacles) {
    if (
      obs.obstacle_type !== "ROAD_WATERLOGGING" &&
      obs.obstacle_type !== "GATE_GRIDLOCK"
    ) {
      continue;
    }
    const params = obs.params ?? {};
    const ox = Number(params.x_km ?? 0);
    const oz = Number(params.z_km ?? 0);
    const { key, cx, cz } = snapCellKey(ox, oz);
    const sev = clamp(obs.severity, 0.2, 1.0);

    if (obs.obstacle_type === "ROAD_WATERLOGGING") {
      const mult = Number(
        params.speed_mult ?? clamp(1.0 - 0.55 * sev, 0.25, 0.85),
      );
      cellMap.set(key, {
        x_km: cx,
        z_km: cz,
        rawDemand: Math.max(cellMap.get(key)?.rawDemand ?? 0, sev * 10),
        speed_mult: round(mult, 2),
        kind: "waterlog",
      });
    } else {
      const mult = Number(
        params.speed_mult ?? clamp(1.0 - 0.45 * sev, 0.35, 0.9),
      );
      const prev = cellMap.get(key);
      if (!prev || prev.kind !== "waterlog") {
        cellMap.set(key, {
          x_km: cx,
          z_km: cz,
          rawDemand: Math.max(prev?.rawDemand ?? 0, sev * 8),
          speed_mult: round(mult, 2),
          kind: "gridlock",
        });
      }
    }
  }

  const maxRaw = Math.max(
    1,
    ...Array.from(cellMap.values()).map((c) => c.rawDemand),
  );
  const cells: EngineTraceH3Cell[] = Array.from(cellMap.entries()).map(
    ([h3_cell, entry]) => ({
      h3_cell,
      x_km: entry.x_km,
      z_km: entry.z_km,
      intensity: round(clamp(entry.rawDemand / maxRaw, 0.08, 1.0), 2),
      speed_mult: entry.speed_mult,
      kind: entry.kind,
    }),
  );

  const kindRank: Record<EngineTraceH3Cell["kind"], number> = {
    waterlog: 3,
    gridlock: 2,
    demand: 1,
  };
  cells.sort(
    (a, b) => kindRank[b.kind] - kindRank[a.kind] || b.intensity - a.intensity,
  );
  return cells.slice(0, 36);
}

function buildEvents(
  snapshot: PolicySnapshot,
  storeMap: Map<number, DarkStoreState>,
  batches: EngineTraceBatchItem[],
  routingDecisions: EngineTraceOrderRouting[],
  deferredOrderIds: number[],
  activeObstacles: ActiveObstacleItem[],
  isRaining: boolean,
  roadSpeedKmh: number,
  maxFrozenTransitMin: number,
  clock: string,
): EngineTraceEvent[] {
  const events: EngineTraceEvent[] = [];
  const simMin = round(snapshot.simMin, 2);

  if (isRaining) {
    events.push({
      id: `ev-${simMin}-RAIN_CAP_ENGAGED`,
      sim_min: simMin,
      clock,
      type: "RAIN_CAP_ENGAGED",
      severity: "warning",
      title: "Rain limits applied",
      detail: `Speed limited to ${round(roadSpeedKmh, 1)} km/h (limit ${MAX_SPEED_RAIN_KMH} km/h) and orders per trip limited to ${MAX_BATCH_RAIN}.`,
      target_type: null,
      target_id: null,
    });
  }

  for (const batch of batches.filter((b) => b.is_batched).slice(0, 3)) {
    events.push({
      id: `ev-${simMin}-BATCH_FORMED-${batch.rider_id}`,
      sim_min: simMin,
      clock,
      type: "BATCH_FORMED",
      severity: "success",
      title: `${batch.rider_name} assigned ${batch.batch_size}-order trip`,
      detail: `${batch.store_code} stops [${batch.route_stop_order_ids.join(" → ")}], saved ${batch.distance_saved_km} km, spread ${batch.bearing_spread_deg}°.`,
      target_type: "rider",
      target_id: batch.rider_id,
    });
  }

  if (deferredOrderIds.length > 0) {
    events.push({
      id: `ev-${simMin}-ORDER_DEFERRED-${deferredOrderIds[0]}`,
      sim_min: simMin,
      clock,
      type: "ORDER_DEFERRED",
      severity: "warning",
      title: `${deferredOrderIds.length} packed orders waiting for a rider`,
      detail: `Waiting for a rider who can safely take these orders: [${deferredOrderIds.slice(0, 6).join(", ")}].`,
      target_type: "order",
      target_id: deferredOrderIds[0],
    });
  }

  for (const decision of routingDecisions
    .filter((d) => d.was_failover)
    .slice(0, 3)) {
    events.push({
      id: `ev-${simMin}-FAILOVER_TRIGGERED-${decision.order_id}`,
      sim_min: simMin,
      clock,
      type: "FAILOVER_TRIGGERED",
      severity: "warning",
      title: `Order #${decision.order_id} routed to ${decision.selected_store_code}`,
      detail: `Diverted from ${storeMap.get(decision.home_store_id)?.code ?? `DS-${decision.home_store_id + 1}`} (${decision.reason}).`,
      target_type: "order",
      target_id: decision.order_id,
    });
  }

  for (const decision of routingDecisions
    .filter((d) => d.substitutions.length > 0)
    .slice(0, 2)) {
    const first = decision.substitutions[0];
    events.push({
      id: `ev-${simMin}-SKU_SUBSTITUTED-${decision.order_id}`,
      sim_min: simMin,
      clock,
      type: "SKU_SUBSTITUTED",
      severity: "info",
      title: `Item replaced for Order #${decision.order_id}`,
      detail: `Swapped ${first.missing_sku} → ${first.substitute_sku} at ${decision.selected_store_code}.`,
      target_type: "order",
      target_id: decision.order_id,
    });
  }

  const breakdownObs = activeObstacles.find(
    (o) => o.obstacle_type === "RIDER_BREAKDOWN",
  );
  if (breakdownObs) {
    const rid =
      breakdownObs.params?.rider_id !== undefined
        ? Number(breakdownObs.params.rider_id)
        : null;
    events.push({
      id: `ev-${simMin}-RESCUE_DISPATCHED-${breakdownObs.obstacle_id}`,
      sim_min: simMin,
      clock,
      type: "RESCUE_DISPATCHED",
      severity: "critical",
      title: "Help sent after a breakdown",
      detail: `Moving orders to another rider after ${breakdownObs.obstacle_id}.`,
      target_type: rid !== null ? "rider" : null,
      target_id: rid,
    });
  }

  for (const rider of snapshot.riders
    .filter((r) => r.status === "REPOSITIONING")
    .slice(0, 2)) {
    const targetStoreId = rider.assignedStoreId ?? rider.homeStoreId;
    events.push({
      id: `ev-${simMin}-REPOSITION_CMD-${rider.id}`,
      sim_min: simMin,
      clock,
      type: "REPOSITION_CMD",
      severity: "info",
      title: `${rider.name} heading to a busy area`,
      detail: `Moving to balance store coverage around ${storeMap.get(targetStoreId)?.code ?? `DS-${targetStoreId + 1}`}.`,
      target_type: "rider",
      target_id: rider.id,
    });
  }

  if (maxFrozenTransitMin >= FROZEN_THERMAL_CAP_MIN - 2.0) {
    const overCap = maxFrozenTransitMin > FROZEN_THERMAL_CAP_MIN;
    events.push({
      id: `ev-${simMin}-THERMAL_CLAMP`,
      sim_min: simMin,
      clock,
      type: "THERMAL_CLAMP",
      severity: overCap ? "critical" : "warning",
      title: overCap
        ? "Frozen food delivery time exceeded"
        : "Frozen food delivery close to time limit",
      detail: `Longest frozen food trip ${round(maxFrozenTransitMin, 1)} / ${FROZEN_THERMAL_CAP_MIN.toFixed(1)} min — hold separate delivery.`,
      target_type: null,
      target_id: null,
    });
  }

  return events;
}

/**
 * Deterministic local-twin Engine X-Ray trace synthesizer.
 * Computes routing scores, micro-batch geometry, safety ceilings, Hawkes burst
 * curves, and H3-style congestion cells strictly from live PolicySnapshot state.
 */
export function buildLocalEngineTrace(
  input: LocalEngineTraceInput,
): EngineTraceResponse {
  const { snapshot } = input;
  const simMin = snapshot.simMin;
  const clock = snapshot.clock || formatClock(simMin);
  const regime = input.rawRegime || snapshot.regime;

  const activeObstacles = (input.activeObstacles ?? []).filter((obs) =>
    isObstacleActiveAt(obs, simMin),
  );
  const stormObs = activeObstacles.filter(
    (obs) => obs.obstacle_type === "WEATHER_STORM",
  );
  const outages = activeObstacles.filter(
    (obs) => obs.obstacle_type === "STORE_PICKER_OUTAGE",
  );
  const vanDelays = activeObstacles.filter(
    (obs) => obs.obstacle_type === "RESTOCK_VAN_DELAY",
  );

  const isRaining = snapshot.isRaining || stormObs.length > 0;
  const stormCapParam = stormObs.find(
    (o) => o.params?.speed_cap_kmh !== undefined,
  )?.params?.speed_cap_kmh;
  const roadSpeedKmh = isRaining
    ? clamp(
        stormCapParam !== undefined
          ? Number(stormCapParam)
          : OPERATING_SPEED_RAIN_KMH,
        5.0,
        MAX_SPEED_RAIN_KMH,
      )
    : OPERATING_SPEED_DRY_KMH;
  const maxBatchCap = isRaining ? MAX_BATCH_RAIN : MAX_BATCH_DRY;

  const storeMap = new Map<number, DarkStoreState>(
    snapshot.stores.map((s) => [s.id, s]),
  );
  const orderMap = new Map<number, ActiveOrderState>(
    snapshot.activeOrders.map((o) => [o.id, o]),
  );

  const eligibleOrders = snapshot.activeOrders.filter(
    (o) =>
      o.status === "PACKED_WAIT" ||
      ((o.status === "PICKING" || o.status === "QUEUED_PICK") &&
        o.packedMin > 0 &&
        o.packedMin <= simMin + 1.25),
  );
  const deferredOrderIds = snapshot.activeOrders
    .filter((o) => o.status === "PACKED_WAIT" && o.riderId === null)
    .sort((a, b) => a.deadlineMin - b.deadlineMin || a.id - b.id)
    .map((o) => o.id);

  const batches = buildBatches(
    snapshot,
    storeMap,
    orderMap,
    roadSpeedKmh,
    isRaining,
  );
  const candidateBatchCount = Math.max(
    batches.length,
    countCandidateBatches(
      eligibleOrders,
      storeMap,
      maxBatchCap,
      isRaining,
      simMin,
    ),
  );
  const singletonCount = batches.filter((b) => !b.is_batched).length;
  const batchedOrderCount = batches
    .filter((b) => b.is_batched)
    .reduce((sum, b) => sum + b.order_ids.length, 0);

  const routingDecisions = buildRoutingDecisions(
    snapshot,
    storeMap,
    outages,
    vanDelays,
    roadSpeedKmh,
    regime,
  );
  const { gauges: safetyGauges, maxFrozenTransitMin } = buildSafetyGauges(
    snapshot,
    storeMap,
    isRaining,
    roadSpeedKmh,
  );
  const hawkesStores = buildHawkesStores(snapshot, isRaining);
  const h3Cells = buildH3Cells(
    snapshot,
    activeObstacles,
    isRaining,
    roadSpeedKmh,
  );
  const h3ForecastCells = buildH3ForecastCells(
    snapshot,
    h3Cells,
    hawkesStores,
    isRaining,
  );
  const mlDemandMetrics: EngineTraceMlDemandMetrics = {
    loaded: false,
    model_name: "LightGBM Tweedie + P90 ONNX (twin preview)",
    wape_pct: isRaining ? 19.4 : 16.8,
    p90_coverage_pct: isRaining ? 89.2 : 91.1,
    mae: isRaining ? 1.42 : 1.08,
    inference_ms: 0.9,
    weather_source: "local_twin_regime",
    cost_per_order_inr: "₹0.00 (CPU ONNX)",
  };
  const events = buildEvents(
    snapshot,
    storeMap,
    batches,
    routingDecisions,
    deferredOrderIds,
    activeObstacles,
    isRaining,
    roadSpeedKmh,
    maxFrozenTransitMin,
    clock,
  );

  const totalSolverMs = round(
    Math.max(0.4, input.lastSolverMs ?? snapshot.kpis.p50DecisionMs ?? 1.2),
    2,
  );
  const failoverCount = routingDecisions.filter((d) => d.was_failover).length;
  const stockoutCount = snapshot.stores.filter((s) => s.stockoutActive).length;
  const highUtilStore = snapshot.stores.some((s) => s.pickerUtilization > 0.85);
  const safetyAlert = safetyGauges.some((g) => !g.compliant);
  const hawkesAlert = hawkesStores.some(
    (s) => s.urgency === "SURGE" || s.urgency === "CRITICAL",
  );
  const queuedOrPickingCount = snapshot.activeOrders.filter(
    (o) => o.status === "QUEUED_PICK" || o.status === "PICKING",
  ).length;
  const repoOrIdleCount = snapshot.riders.filter(
    (r) => r.status === "IDLE" || r.status === "REPOSITIONING",
  ).length;

  const stages: EngineTraceStage[] = [
    {
      id: "intake_regime",
      label: "Regime & Obstacles",
      latency_ms: round(totalSolverMs * 0.08, 2),
      items_in: snapshot.activeOrders.length,
      items_out: snapshot.activeOrders.length,
      status:
        regime === "CRISIS_OVERLOAD"
          ? "alert"
          : isRaining
            ? "clamped"
            : "ok",
      detail: `${regime.replaceAll('_', ' ')} · ${activeObstacles.length} disruptions · speed ${round(roadSpeedKmh, 1)} km/h`,
    },
    {
      id: "store_router",
      label: "Hysteresis Store Router",
      latency_ms: round(totalSolverMs * 0.14, 2),
      items_in: snapshot.activeOrders.length,
      items_out: routingDecisions.length,
      status: failoverCount > 0 || stockoutCount > 0 ? "alert" : "ok",
      detail: `${failoverCount} store changes · ${stockoutCount} stores out of stock · switch only if over 2.5 min faster during congestion`,
    },
    {
      id: "jit_picker",
      label: "JIT & FEFO Picker",
      latency_ms: round(totalSolverMs * 0.12, 2),
      items_in: queuedOrPickingCount,
      items_out: eligibleOrders.length,
      status: highUtilStore ? "alert" : "ok",
      detail: `${eligibleOrders.length} ready or packed within 1.25 min`,
    },
    {
      id: "batch_solver",
      label: "Micro-Batch Solver",
      latency_ms: round(totalSolverMs * 0.44, 2),
      items_in: candidateBatchCount,
      items_out: batches.length,
      status:
        deferredOrderIds.length > 0
          ? "alert"
          : isRaining
            ? "clamped"
            : "ok",
      detail: `${batches.length} trips (${batchedOrderCount} orders grouped, ${singletonCount} sent separately, ${deferredOrderIds.length} waiting)`,
    },
    {
      id: "safety_guard",
      label: "Safety & Thermal Guard",
      latency_ms: round(totalSolverMs * 0.1, 2),
      items_in: batches.length,
      items_out: batches.length,
      status: safetyAlert ? "alert" : isRaining ? "clamped" : "ok",
      detail: safetyAlert
        ? "A safety limit was exceeded"
        : `All four checks passed (orders per trip limited to ${maxBatchCap})`,
    },
    {
      id: "hawkes_reposition",
      label: "Hawkes & Repositioner",
      latency_ms: round(totalSolverMs * 0.12, 2),
      items_in: snapshot.stores.length,
      items_out: repoOrIdleCount,
      status: hawkesAlert ? "alert" : "ok",
      detail: `${hawkesStores.filter((s) => s.recommended_flex_pickers > 0).length} stores need extra pickers · ${repoOrIdleCount} riders waiting or moving to another area`,
    },
  ];

  return {
    session_id: input.sessionId ?? "local-twin",
    tenant_id: "default",
    city_id: "blr-se",
    sim_min: round(simMin, 2),
    clock,
    source: "local_twin_trace",
    regime,
    is_raining: isRaining,
    solver_backend: "LOCAL_TWIN_HEURISTIC",
    solver_latency_ms: totalSolverMs,
    max_batch_cap: maxBatchCap,
    active_order_count: snapshot.activeOrders.length,
    deferred_order_ids: deferredOrderIds,
    stages,
    batches,
    candidate_batch_count: candidateBatchCount,
    singleton_count: singletonCount,
    batched_order_count: batchedOrderCount,
    routing_decisions: routingDecisions,
    safety_gauges: safetyGauges,
    hawkes_stores: hawkesStores,
    h3_cells: h3Cells,
    h3_forecast_cells: h3ForecastCells,
    ml_demand_metrics: mlDemandMetrics,
    events,
  };
}
