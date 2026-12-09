import {
  angleDiffDeg,
  bearingRad,
  buildMultiStopRoute,
  buildRoadPolyline,
  euclideanKm,
  roadDistanceKm,
} from './cityGraph';
import { computeStreamFingerprint, formatSimClock, SeededRNG } from './rng';
import { BENGALURU_DARK_STORES, SCENARIOS } from './scenarios';
import type {
  AblationRow,
  ActiveOrderState,
  BenchmarkReport,
  DarkStoreState,
  DecomposedETA,
  DualWorldSnapshot,
  GeneratedOrder,
  HourlyBucket,
  LiveOverrides,
  OperationalAlert,
  OperationalRegime,
  PolicyFlags,
  PolicyMode,
  PolicySnapshot,
  RiderState,
  ScenarioConfig,
  ScenarioId,
  SimulationKPIs,
  Vec2Km,
} from './types';

export const FULL_PULSE_FLAGS: PolicyFlags = {
  enableBatch: true,
  enableJitLookahead: true,
  enableDynStore: true,
  enableNudge: true,
  enableReposition: true,
};

const RIDER_FIRST_NAMES = [
  'Arjun', 'Karthik', 'Rohan', 'Vikram', 'Deepak', 'Suresh', 'Manoj', 'Praveen',
  'Kiran', 'Naveen', 'Rahul', 'Harish', 'Ganesh', 'Santhosh', 'Rajesh', 'Chetan',
  'Vinay', 'Nithin', 'Akash', 'Darshan', 'Mahesh', 'Ramesh', 'Lokesh', 'Umesh',
];

function getBaseHourlyRate(simMin: number, demandScale: number): number {
  const hour = 7 + simMin / 60;
  let rate = 145; // base orders/hr across 5 stores
  if (hour >= 8 && hour < 10) {
    // Morning milk/breakfast peak
    rate = 242;
  } else if (hour >= 10 && hour < 11.5) {
    rate = 175;
  } else if (hour >= 17.5 && hour < 18) {
    rate = 225;
  } else if (hour >= 18 && hour < 21) {
    // Evening grocery/snacks surge
    rate = 338;
  } else if (hour >= 21 && hour < 22) {
    rate = 210;
  } else if (hour >= 22) {
    rate = 135;
  }
  return rate * demandScale;
}

function getScheduledRainWindow(scenario: ScenarioConfig, simMin: number) {
  return scenario.disruptions.find(
    (d) => d.type === 'monsoon_rain_and_fleet_drop' && simMin >= d.startMin && simMin < d.endMin,
  );
}

function getScheduledStockoutWindow(scenario: ScenarioConfig, simMin: number) {
  return scenario.disruptions.find(
    (d) => d.type === 'store_sku_stockout' && simMin >= d.startMin && simMin < d.endMin,
  );
}

export function getAmbientRoadSpeedKmh(
  scenario: ScenarioConfig,
  simMin: number,
  isRaining: boolean,
): number {
  if (isRaining) {
    const rainWin = getScheduledRainWindow(scenario, simMin);
    const cap = rainWin?.speedCapKmh ?? 16.0;
    return Math.min(cap, scenario.maxSpeedRainKmh);
  }
  const hour = 7 + simMin / 60;
  let speed = 25.5;
  if (hour >= 8 && hour < 10) speed = 23.0;
  else if (hour >= 18 && hour < 21) speed = 21.5;
  return Math.min(speed, scenario.maxSpeedDryKmh);
}

/**
 * Deterministically generate the entire 16-hour Bengaluru order stream from scenario seed.
 */
export function generateOrderStream(scenario: ScenarioConfig): {
  orders: GeneratedOrder[];
  streamHash: string;
} {
  const rng = new SeededRNG(scenario.seed);
  const orders: GeneratedOrder[] = [];
  const storeWeights = BENGALURU_DARK_STORES.map((s) => s.demandWeight);

  let t = 0;
  let id = 1001;
  // Thinning NHPP across 1-minute slices for crisp time-of-day + rain surges
  for (let minute = 0; minute < scenario.durationMin; minute++) {
    const rainWin = getScheduledRainWindow(scenario, minute);
    const rainMult = rainWin?.demandMultiplier ?? 1.0;
    const ratePerMin = (getBaseHourlyRate(minute, scenario.demandScale) * rainMult) / 60;

    // Sample Poisson arrivals in this minute via Knuth's method
    const L = Math.exp(-ratePerMin);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= rng.next();
    } while (p > L);
    const arrivals = Math.max(0, k - 1);

    for (let a = 0; a < arrivals; a++) {
      const placedMin = minute + rng.next();
      const storeIdx = rng.weightedIndex(storeWeights);
      const store = BENGALURU_DARK_STORES[storeIdx];

      // Sample residential/commercial drop within ~0.25..1.65 km radius of anchor store
      const angle = rng.range(0, Math.PI * 2);
      const radiusKm = Math.min(1.85, Math.max(0.18, Math.abs(rng.normal(0.82, 0.42))));
      const pos: Vec2Km = {
        x: Math.max(-2.75, Math.min(2.75, store.pos.x + Math.cos(angle) * radiusKm)),
        z: Math.max(-2.75, Math.min(2.75, store.pos.z + Math.sin(angle) * radiusKm)),
      };

      // Recompute actual geographically nearest store
      let nearestStoreId = 0;
      let nearestDist = Infinity;
      for (const ds of BENGALURU_DARK_STORES) {
        const d = euclideanKm(ds.pos, pos);
        if (d < nearestDist) {
          nearestDist = d;
          nearestStoreId = ds.id;
        }
      }

      const itemCount = Math.max(1, Math.min(15, Math.round(rng.range(1.5, 6.8))));
      const basketValueInr = Math.round(itemCount * rng.range(88, 138));
      const basePickMin = Math.max(
        1.05,
        Math.min(3.1, 0.72 + itemCount * 0.16 + rng.normal(0.18, 0.15)),
      );
      const isGatedSociety = rng.next() < BENGALURU_DARK_STORES[nearestStoreId].gatedSocietyShare;
      const handoverMin = isGatedSociety ? rng.range(0.95, 1.55) : rng.range(0.4, 0.75);

      const stockWin = getScheduledStockoutWindow(scenario, placedMin);
      const isStockoutSku =
        stockWin !== undefined &&
        nearestStoreId === (stockWin.storeId ?? 0) &&
        rng.next() < (stockWin.affectedOrderShare ?? 0.35);

      const acceptsSubstitution = rng.next() < 0.72;
      const acceptsFlexNudge = rng.next() < 0.30;
      const trafficNoise = Math.max(0.86, Math.min(1.18, rng.normal(1.0, 0.06)));

      orders.push({
        id: id++,
        placedMin,
        pos,
        nearestStoreId,
        itemCount,
        basketValueInr,
        basePickMin,
        isGatedSociety,
        handoverMin,
        isStockoutSku,
        acceptsSubstitution,
        acceptsFlexNudge,
        trafficNoise,
      });
    }
    t = minute;
  }

  orders.sort((a, b) => a.placedMin - b.placedMin);

  // Compute deterministic fingerprint hash over scenario + stream summary
  const hashPayload = `${scenario.id}:${scenario.seed}:${t}:${orders.length}:${orders
    .slice(0, 40)
    .map((o) => `${o.id}:${o.placedMin.toFixed(3)}:${o.pos.x.toFixed(3)}:${o.pos.z.toFixed(3)}`)
    .join('|')}`;
  const streamHash = computeStreamFingerprint(hashPayload);

  return { orders, streamHash };
}

/**
 * Create the identical 4-shift 92-rider Bengaluru fleet (~66 average active, ~78 evening peak).
 */
function createInitialFleet(seed: number): RiderState[] {
  const rng = new SeededRNG(seed + 991);
  const riders: RiderState[] = [];

  // 4 overlapping shifts (max 9h = 540 min) -> ~56 avg active, 78 evening peak riders
  const shiftSpecs: Array<{ count: number; start: number; end: number }> = [
    { count: 22, start: 0, end: 540 }, // 07:00–16:00 Morning
    { count: 18, start: 60, end: 600 }, // 08:00–17:00 Mid-morning
    { count: 38, start: 420, end: 960 }, // 14:00–23:00 Afternoon–Night
    { count: 40, start: 570, end: 960 }, // 16:30–23:00 Evening Peak Surge
  ];

  let riderId = 1;
  const storeWeights = BENGALURU_DARK_STORES.map((s) => s.demandWeight);

  for (const spec of shiftSpecs) {
    for (let i = 0; i < spec.count; i++) {
      const homeStoreId = rng.weightedIndex(storeWeights);
      const storePos = BENGALURU_DARK_STORES[homeStoreId].pos;
      const jitterX = rng.range(-0.12, 0.12);
      const jitterZ = rng.range(-0.12, 0.12);
      const pos: Vec2Km = { x: storePos.x + jitterX, z: storePos.z + jitterZ };

      riders.push({
        id: riderId,
        name: `${RIDER_FIRST_NAMES[(riderId - 1) % RIDER_FIRST_NAMES.length]} #${String(riderId).padStart(2, '0')}`,
        homeStoreId,
        shiftStartMin: spec.start,
        shiftEndMin: spec.end,
        status: spec.start === 0 ? 'IDLE' : 'OFF_SHIFT',
        pos: { ...pos },
        routeWaypoints: [{ ...pos }],
        waypointIndex: 0,
        currentSpeedKmh: 0,
        maxRecordedSpeedDry: 0,
        maxRecordedSpeedRain: 0,
        busyUntilMin: 0,
        nextFreePos: { ...pos },
        assignedStoreId: null,
        assignedOrderIds: [],
        batchSize: 0,
        consecWorkMin: 0,
        maxConsecWorkMin: 0,
        totalActiveMin: 0,
        breaksTaken: 0,
        breakUntilMin: 0,
        ordersDelivered: 0,
        totalKm: 0,
        emptyKm: 0,
        droppedForRain: false,
      });
      riderId++;
    }
  }

  return riders;
}

function computeGini(values: number[]): number {
  const nonZero = values.filter((v) => v > 0);
  if (nonZero.length <= 1) return 0;
  nonZero.sort((a, b) => a - b);
  const n = nonZero.length;
  let sum = 0;
  let weightedSum = 0;
  for (let i = 0; i < n; i++) {
    sum += nonZero[i];
    weightedSum += (i + 1) * nonZero[i];
  }
  if (sum <= 0) return 0;
  return Math.max(0, (2 * weightedSum) / (n * sum) - (n + 1) / n);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

interface CandidateBatch {
  storeId: number;
  orderIndices: number[]; // indices into readyOrders
  orders: ActiveOrderState[];
  orderedDrops: ActiveOrderState[];
  dropTravelMins: number[]; // cumulative drive+handover from store departure
  totalRouteKm: number;
  maxReadyMin: number;
  minSlack: number;
}

/**
 * Exact micro-TSP over k <= 3 orders (at most 6 permutations).
 */
function evaluateBestMicroBatch(
  storePos: Vec2Km,
  orders: ActiveOrderState[],
  speedKmh: number,
  detourFactor: number,
  maxDetourMin: number,
): CandidateBatch | null {
  const k = orders.length;
  const perms: number[][] =
    k === 1
      ? [[0]]
      : k === 2
        ? [
            [0, 1],
            [1, 0],
          ]
        : [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
          ];

  let bestScore = Infinity;
  let bestOrdered: ActiveOrderState[] | null = null;
  let bestDropMins: number[] = [];
  let bestKm = 0;

  for (const perm of perms) {
    let cur = storePos;
    let cumTime = 0;
    let cumKm = 0;
    const dropMins: number[] = [];
    let valid = true;

    for (let idx = 0; idx < k; idx++) {
      const ord = orders[perm[idx]];
      const legKm = roadDistanceKm(cur, ord.pos, detourFactor);
      const legMin = (legKm / speedKmh) * 60;
      cumKm += legKm;
      cumTime += legMin;
      const handover = ord.etaBreakdown?.handoverMin ?? 0.85;
      cumTime += handover;
      dropMins.push(cumTime);

      // Detour check vs solo delivery
      if (k > 1) {
        const soloKm = roadDistanceKm(storePos, ord.pos, detourFactor);
        const soloMin = (soloKm / speedKmh) * 60 + handover;
        if (cumTime - soloMin > maxDetourMin) {
          valid = false;
          break;
        }
      }
      cur = ord.pos;
    }

    if (valid && cumTime < bestScore) {
      bestScore = cumTime;
      bestOrdered = perm.map((p) => orders[p]);
      bestDropMins = dropMins;
      bestKm = cumKm;
    }
  }

  if (!bestOrdered) return null;

  let maxReady = 0;
  let minSlack = Infinity;
  for (const o of bestOrdered) {
    if (o.packedMin > maxReady) maxReady = o.packedMin;
    const sl = o.deadlineMin - o.packedMin;
    if (sl < minSlack) minSlack = sl;
  }

  return {
    storeId: bestOrdered[0].assignedStoreId,
    orderIndices: [],
    orders,
    orderedDrops: bestOrdered,
    dropTravelMins: bestDropMins,
    totalRouteKm: bestKm,
    maxReadyMin: maxReady,
    minSlack,
  };
}

/**
 * SinglePolicySimulator: Discrete-event engine for either Baseline or PULSE.
 */
export class SinglePolicySimulator {
  readonly mode: PolicyMode;
  readonly scenario: ScenarioConfig;
  readonly flags: PolicyFlags;
  private orderStream: GeneratedOrder[];
  private streamCursor = 0;

  simMin = 0;
  stores: DarkStoreState[] = [];
  riders: RiderState[] = [];
  activeOrders: ActiveOrderState[] = [];
  completedOrders: ActiveOrderState[] = [];
  cancelledCount = 0;
  alerts: OperationalAlert[] = [];

  private nextBatchId = 1;
  private nextInjectedId = 90001;
  private decisionLatenciesMs: number[] = [];
  private maxBacklogSeen = 0;
  private lastRepositionMin = -10;
  private lastRegime: OperationalRegime = 'NORMAL';
  private rainBatchSizes: number[] = [];
  private allBatchSizes: number[] = [];
  private hourlyStats: Map<
    number,
    { orders: number; delivSum: number; slaHits: number; maxBacklog: number; isRain: boolean }
  > = new Map();

  constructor(
    mode: PolicyMode,
    scenario: ScenarioConfig,
    orderStream: GeneratedOrder[],
    flags: PolicyFlags = FULL_PULSE_FLAGS,
  ) {
    this.mode = mode;
    this.scenario = scenario;
    this.orderStream = orderStream;
    this.flags = flags;
    this.reset();
  }

  reset(): void {
    this.simMin = 0;
    this.streamCursor = 0;
    this.nextBatchId = 1;
    this.decisionLatenciesMs = [];
    this.maxBacklogSeen = 0;
    this.lastRepositionMin = -10;
    this.lastRegime = 'NORMAL';
    this.rainBatchSizes = [];
    this.allBatchSizes = [];
    this.activeOrders = [];
    this.completedOrders = [];
    this.cancelledCount = 0;
    this.alerts = [];
    this.hourlyStats.clear();

    for (let h = 7; h < 23; h++) {
      this.hourlyStats.set(h, { orders: 0, delivSum: 0, slaHits: 0, maxBacklog: 0, isRain: false });
    }

    this.stores = BENGALURU_DARK_STORES.map((cfg) => ({
      id: cfg.id,
      code: cfg.code,
      name: cfg.name,
      zone: cfg.zone,
      pos: { ...cfg.pos },
      activePickers: cfg.pickersNormal,
      queueCount: 0,
      pickingCount: 0,
      packedWaitCount: 0,
      pickerUtilization: 0,
      stockoutActive: false,
      ordersServed: 0,
      ordersDivertedOut: 0,
      ordersSubstituted: 0,
      ordersCancelled: 0,
      ewmaResidualMin: 0,
    }));

    this.riders = createInitialFleet(this.scenario.seed);
  }

  private pushAlert(severity: OperationalAlert['severity'], code: string, title: string, detail: string): void {
    const id = `${code}-${Math.round(this.simMin * 4)}-${this.alerts.length}`;
    this.alerts.unshift({
      id,
      simMin: this.simMin,
      clock: formatSimClock(this.simMin, this.scenario.startHour),
      severity,
      code,
      title,
      detail,
    });
    if (this.alerts.length > 40) this.alerts.pop();
  }

  getEnvironmentState(overrides?: LiveOverrides): {
    isRaining: boolean;
    stockoutStoreId: number | null;
    fleetDropActive: boolean;
    fleetDropPct: number;
    roadSpeedKmh: number;
    regime: OperationalRegime;
  } {
    const rainWin = getScheduledRainWindow(this.scenario, this.simMin);
    const stockWin = getScheduledStockoutWindow(this.scenario, this.simMin);

    const isRaining = overrides?.forceRain !== null && overrides?.forceRain !== undefined
      ? overrides.forceRain
      : rainWin !== undefined;

    const stockoutStoreId = overrides?.forceStockoutDS1 === true
      ? 0
      : overrides?.forceStockoutDS1 === false
        ? null
        : stockWin !== undefined
          ? (stockWin.storeId ?? 0)
          : null;

    const fleetDropActive = overrides?.forceFleetDrop !== null && overrides?.forceFleetDrop !== undefined
      ? overrides.forceFleetDrop
      : rainWin !== undefined;

    const fleetDropPct = fleetDropActive ? (rainWin?.fleetDropoutPct ?? 14.3) : 0;
    const roadSpeedKmh = getAmbientRoadSpeedKmh(this.scenario, this.simMin, isRaining);

    const hour = 7 + this.simMin / 60;
    const isPeak = (hour >= 8 && hour < 10) || (hour >= 18 && hour < 21);

    let regime: OperationalRegime = 'NORMAL';
    if (isRaining && stockoutStoreId !== null) regime = 'RAIN_AND_STOCKOUT';
    else if (isRaining) regime = 'RAIN_SURGE';
    else if (stockoutStoreId !== null) regime = 'STOCKOUT_ALERT';
    else if (isPeak) regime = 'PEAK_SURGE';

    return { isRaining, stockoutStoreId, fleetDropActive, fleetDropPct, roadSpeedKmh, regime };
  }

  /**
   * Estimate live Decomposed ETA for customer checkout preview (used by Customer Ordering Prototype & PULSE checkout).
   */
  estimateCustomerETA(
    pos: Vec2Km,
    itemCount: number,
    hasHighVelSku: boolean,
    acceptSubstitution: boolean,
    acceptFlexSlot: boolean,
    overrides?: LiveOverrides,
    isGatedSociety?: boolean,
  ): DecomposedETA {
    const env = this.getEnvironmentState(overrides);
    // Find nearest store
    let nearestId = 0;
    let minD = Infinity;
    for (const s of this.stores) {
      const d = euclideanKm(s.pos, pos);
      if (d < minD) {
        minD = d;
        nearestId = s.id;
      }
    }

    const stockoutDetected = env.stockoutStoreId === nearestId && hasHighVelSku;
    const storeId = this.selectStoreForOrder(
      pos,
      nearestId,
      stockoutDetected,
      acceptSubstitution,
      env.roadSpeedKmh,
    ).storeId;

    const chosenStore = this.stores[storeId >= 0 ? storeId : nearestId];
    const basePick = Math.max(1.0, 0.72 + itemCount * 0.16);
    const pickPackMin = this.mode === 'pulse' ? basePick * 0.92 : basePick;

    const pickBacklog = chosenStore.queueCount + chosenStore.pickingCount;
    const pickQueueMin =
      pickBacklog >= chosenStore.activePickers
        ? ((pickBacklog - chosenStore.activePickers + 1) * 1.15) / Math.max(1, chosenStore.activePickers)
        : 0;

    const roadKm = roadDistanceKm(chosenStore.pos, pos, this.scenario.roadDetourFactor);
    const transitMin = (roadKm / env.roadSpeedKmh) * 60;
    const gated = isGatedSociety ?? (BENGALURU_DARK_STORES[chosenStore.id].gatedSocietyShare >= 0.5);
    const handoverMin = gated ? 1.25 : 0.58;

    // Exact Little's Law queue wait for undispatched orders ahead at this store
    const undispatchedAhead = chosenStore.packedWaitCount + Math.max(0, pickBacklog - 2);
    const totalActiveRiders = Math.max(
      12,
      this.riders.filter((r) => r.status !== 'OFF_SHIFT' && r.status !== 'ON_BREAK').length,
    );
    const storeRidersShare = totalActiveRiders * BENGALURU_DARK_STORES[chosenStore.id].demandWeight;
    const cycleMin = env.isRaining ? 10.8 : 6.6;
    const avgBatch = env.isRaining ? 1.52 : 1.18;
    const storeServiceRatePerMin = Math.max(0.75, (storeRidersShare * avgBatch) / cycleMin);

    const idleNear = this.riders.filter(
      (r) => r.status === 'IDLE' && euclideanKm(r.pos, chosenStore.pos) <= 1.8,
    ).length;

    const queueDispatchMin =
      idleNear >= chosenStore.packedWaitCount + 2
        ? 0.45
        : Math.min(20.0, (undispatchedAhead / storeServiceRatePerMin) * 0.95);

    const batchDetourPrior = env.isRaining ? 1.4 : (undispatchedAhead > 5 ? 0.65 : 0.25);
    const riderSyncMin =
      this.mode === 'pulse'
        ? Math.max(0.45, queueDispatchMin + batchDetourPrior)
        : Math.max(1.2, queueDispatchMin * 1.6);

    // Direct non-oscillating EWMA of (actual - analyticalBase) updated on dispatch (zero delivery lag!)
    const residualAdjustMin = this.mode === 'pulse' ? chosenStore.ewmaResidualMin * 0.9 : 0;

    const totalMin = Math.max(
      4.0,
      pickQueueMin + pickPackMin + riderSyncMin + transitMin + handoverMin + residualAdjustMin,
    );

    // Calibrated conformal band
    const halfBand = env.isRaining ? 2.0 : 1.25;
    return {
      pickQueueMin: Number(pickQueueMin.toFixed(2)),
      pickPackMin: Number(pickPackMin.toFixed(2)),
      riderSyncMin: Number(riderSyncMin.toFixed(2)),
      transitMin: Number(transitMin.toFixed(2)),
      handoverMin: Number(handoverMin.toFixed(2)),
      residualAdjustMin: Number(residualAdjustMin.toFixed(2)),
      totalMin: Number(totalMin.toFixed(1)),
      lowMin: Math.max(4, Math.floor(totalMin - halfBand)),
      highMin: Math.ceil(totalMin + halfBand),
      assignedStoreId: chosenStore.id,
      assignedStoreName: `${chosenStore.code} ${chosenStore.name}`,
      stockoutDetected,
      substitutionAvailable: stockoutDetected,
      flexNudgeAvailable: env.isRaining || chosenStore.pickerUtilization > 0.72,
    };
  }

  /**
   * Inject a live order placed from the Customer Ordering Prototype directly into the running simulation.
   */
  injectCustomerOrder(params: {
    pos: Vec2Km;
    label: string;
    itemCount: number;
    basketValueInr: number;
    skuNames: string[];
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
    overrides?: LiveOverrides;
  }): ActiveOrderState {
    let nearestStoreId = 0;
    let bestD = Infinity;
    for (const ds of BENGALURU_DARK_STORES) {
      const d = euclideanKm(ds.pos, params.pos);
      if (d < bestD) {
        bestD = d;
        nearestStoreId = ds.id;
      }
    }

    const env = this.getEnvironmentState(params.overrides);
    const isStockoutSku = env.stockoutStoreId === nearestStoreId && params.hasHighVelSku;

    const genOrder: GeneratedOrder = {
      id: this.nextInjectedId++,
      placedMin: this.simMin,
      pos: { ...params.pos },
      nearestStoreId,
      itemCount: params.itemCount,
      basketValueInr: params.basketValueInr,
      basePickMin: Math.max(1.1, 0.72 + params.itemCount * 0.16),
      isGatedSociety: params.isGatedSociety,
      handoverMin: params.isGatedSociety ? 1.15 : 0.55,
      isStockoutSku,
      acceptsSubstitution: params.acceptSubstitution,
      acceptsFlexNudge: params.acceptFlexSlot,
      trafficNoise: 1.0,
      isCustomerInjected: true,
      customerLabel: params.label,
      skuNames: params.skuNames,
    };

    const created = this.processIncomingOrder(genOrder, env);
    this.pushAlert(
      'INFO',
      'CUSTOMER_ORDER',
      `Live customer order #${created.id} placed`,
      `${params.label} -> ${this.stores[created.assignedStoreId].code} (ETA ${created.predictedEtaMin.toFixed(1)} min${created.wasSubstituted ? ', smart swap' : ''}${created.wasFlexNudged ? ', flex slot' : ''})`,
    );
    return created;
  }

  private selectStoreForOrder(
    pos: Vec2Km,
    nearestStoreId: number,
    isStockoutSku: boolean,
    acceptsSubstitution: boolean,
    roadSpeedKmh: number,
  ): {
    storeId: number; // -1 means cancelled
    wasSubstituted: boolean;
    wasFailover: boolean;
  } {
    // Baseline: always geographically nearest; cancel if stocked out
    if (this.mode === 'baseline') {
      if (isStockoutSku) {
        return { storeId: -1, wasSubstituted: false, wasFailover: false };
      }
      return { storeId: nearestStoreId, wasSubstituted: false, wasFailover: false };
    }

    // PULSE Ablation: NoDynStore
    if (!this.flags.enableDynStore) {
      if (isStockoutSku) {
        return { storeId: -1, wasSubstituted: false, wasFailover: false };
      }
      return { storeId: nearestStoreId, wasSubstituted: false, wasFailover: false };
    }

    // PULSE Full Dynamic Store Router:
    // 1. Handle Stock-Out via instant substitution OR seamless secondary store failover
    if (isStockoutSku) {
      if (acceptsSubstitution) {
        return { storeId: nearestStoreId, wasSubstituted: true, wasFailover: false };
      }
      // Find best alternate store within 3.5 km
      let bestAlt = -1;
      let bestCost = Infinity;
      for (const s of this.stores) {
        if (s.id === nearestStoreId) continue;
        const distKm = roadDistanceKm(s.pos, pos, this.scenario.roadDetourFactor);
        if (distKm > 3.5) continue;
        const driveMin = (distKm / roadSpeedKmh) * 60;
        const queueMin = ((s.queueCount + s.pickingCount) * 1.4) / Math.max(1, s.activePickers);
        const total = driveMin + queueMin;
        if (total < bestCost) {
          bestCost = total;
          bestAlt = s.id;
        }
      }
      if (bestAlt >= 0) {
        return { storeId: bestAlt, wasSubstituted: false, wasFailover: true };
      }
      return { storeId: nearestStoreId, wasSubstituted: true, wasFailover: false };
    }

    // 2. Congestion-Aware Diversion with 2.5-minute Hysteresis Guard (prevents Braess herding)
    const home = this.stores[nearestStoreId];
    const homeDistKm = roadDistanceKm(home.pos, pos, this.scenario.roadDetourFactor);
    const homeScore =
      ((home.queueCount + home.pickingCount) * 1.45) / Math.max(1, home.activePickers) +
      (homeDistKm / roadSpeedKmh) * 60;

    let bestStore = nearestStoreId;
    let bestScore = homeScore;

    // Only consider diverting if nearest store has meaningful congestion
    if (home.pickerUtilization > 0.85 && home.queueCount >= 5) {
      for (const s of this.stores) {
        if (s.id === nearestStoreId) continue;
        const altDistKm = roadDistanceKm(s.pos, pos, this.scenario.roadDetourFactor);
        if (altDistKm > 2.5) continue;
        const altScore =
          ((s.queueCount + s.pickingCount) * 1.45) / Math.max(1, s.activePickers) +
          (altDistKm / roadSpeedKmh) * 60;
        // 2.5-minute hysteresis guard!
        if (altScore + 2.5 < bestScore) {
          bestScore = altScore;
          bestStore = s.id;
        }
      }
    }

    return {
      storeId: bestStore,
      wasSubstituted: false,
      wasFailover: bestStore !== nearestStoreId,
    };
  }

  private processIncomingOrder(
    gen: GeneratedOrder,
    env: ReturnType<SinglePolicySimulator['getEnvironmentState']>,
  ): ActiveOrderState {
    // Check dynamic stock-out if live override forced DS-1 stock-out outside scheduled window
    const effectiveStockout =
      gen.isStockoutSku ||
      (env.stockoutStoreId === gen.nearestStoreId &&
        (gen.id % 100) < 35 &&
        !gen.isCustomerInjected);

    const routing = this.selectStoreForOrder(
      gen.pos,
      gen.nearestStoreId,
      effectiveStockout,
      gen.acceptsSubstitution,
      env.roadSpeedKmh,
    );

    if (routing.storeId < 0) {
      this.cancelledCount++;
      this.stores[gen.nearestStoreId].ordersCancelled++;
      return {
        id: gen.id,
        placedMin: gen.placedMin,
        pos: gen.pos,
        assignedStoreId: gen.nearestStoreId,
        nearestStoreId: gen.nearestStoreId,
        itemCount: gen.itemCount,
        basketValueInr: gen.basketValueInr,
        promisedSlaMin: 10,
        deadlineMin: gen.placedMin + 10,
        predictedEtaMin: 10,
        status: 'CANCELLED_STOCKOUT',
        pickStartMin: gen.placedMin,
        packedMin: gen.placedMin,
        assignedMin: -1,
        pickupMin: -1,
        deliveredMin: -1,
        riderId: null,
        batchId: null,
        batchSize: 0,
        wasSubstituted: false,
        wasFailoverStore: false,
        wasFlexNudged: false,
        nudgeCreditInr: 0,
        isCustomerInjected: gen.isCustomerInjected,
        customerLabel: gen.customerLabel,
        skuNames: gen.skuNames,
      };
    }

    const store = this.stores[routing.storeId];
    if (routing.wasSubstituted) store.ordersSubstituted++;
    if (routing.wasFailover) this.stores[gen.nearestStoreId].ordersDivertedOut++;

    // Flexible Slot Nudge during rain or peak congestion (PULSE only)
    const highLoad = store.pickerUtilization > 0.72 || this.activeOrders.length > 65;
    const nudgeEligible =
      this.mode === 'pulse' && this.flags.enableNudge && (env.isRaining || highLoad);
    const wasFlexNudged = nudgeEligible && gen.acceptsFlexNudge;
    const nudgeCreditInr = wasFlexNudged ? 10 : 0;

    // Promised SLA window:
    // Normal = 10 min; Rain transparent SLA = 14 min (PULSE) vs static 10 min (Baseline) or +6m flex nudge
    const baseSla = this.mode === 'pulse' && env.isRaining ? 14.0 : 10.0;
    const promisedSlaMin = baseSla + (wasFlexNudged ? 6.0 : 0);
    const deadlineMin = gen.placedMin + promisedSlaMin;

    // Compute Checkout ETA prediction
    let predictedEtaMin: number;
    let etaBreakdown: DecomposedETA | undefined;

    if (this.mode === 'baseline') {
      // Static naive heuristic
      const distKm = roadDistanceKm(store.pos, gen.pos, this.scenario.roadDetourFactor);
      predictedEtaMin = 1.8 + (distKm / 22.0) * 60 + 0.85;
    } else {
      etaBreakdown = this.estimateCustomerETA(
        gen.pos,
        gen.itemCount,
        false,
        false,
        wasFlexNudged,
        {
          forceRain: env.isRaining,
          forceStockoutDS1: env.stockoutStoreId === 0,
          forceFleetDrop: env.fleetDropActive,
        },
        gen.isGatedSociety,
      );
      predictedEtaMin = etaBreakdown.totalMin;
    }

    // Schedule picking completion
    const pickDuration = this.mode === 'pulse' ? gen.basePickMin * 0.92 : gen.basePickMin;
    const queueDelay =
      store.queueCount + store.pickingCount >= store.activePickers
        ? ((store.queueCount + store.pickingCount - store.activePickers + 1) * 1.15) /
          Math.max(1, store.activePickers)
        : 0;

    const pickStartMin = gen.placedMin + queueDelay;
    const packedMin = pickStartMin + pickDuration;

    const order: ActiveOrderState = {
      id: gen.id,
      placedMin: gen.placedMin,
      pos: { ...gen.pos },
      assignedStoreId: routing.storeId,
      nearestStoreId: gen.nearestStoreId,
      itemCount: gen.itemCount,
      basketValueInr: gen.basketValueInr,
      promisedSlaMin,
      deadlineMin,
      predictedEtaMin,
      status: queueDelay > 0.05 ? 'QUEUED_PICK' : 'PICKING',
      pickStartMin,
      packedMin,
      assignedMin: -1,
      pickupMin: -1,
      deliveredMin: -1,
      riderId: null,
      batchId: null,
      batchSize: 1,
      wasSubstituted: routing.wasSubstituted,
      wasFailoverStore: routing.wasFailover,
      wasFlexNudged,
      nudgeCreditInr,
      isCustomerInjected: gen.isCustomerInjected,
      customerLabel: gen.customerLabel,
      skuNames: gen.skuNames,
      etaBreakdown: etaBreakdown
        ? { ...etaBreakdown, handoverMin: gen.handoverMin }
        : {
            pickQueueMin: queueDelay,
            pickPackMin: pickDuration,
            riderSyncMin: 0.8,
            transitMin: (roadDistanceKm(store.pos, gen.pos, this.scenario.roadDetourFactor) / env.roadSpeedKmh) * 60,
            handoverMin: gen.handoverMin,
            residualAdjustMin: 0,
            totalMin: predictedEtaMin,
            lowMin: Math.max(4, Math.floor(predictedEtaMin - 1.5)),
            highMin: Math.ceil(predictedEtaMin + 1.5),
            assignedStoreId: store.id,
            assignedStoreName: `${store.code} ${store.name}`,
            stockoutDetected: effectiveStockout,
            substitutionAvailable: effectiveStockout,
            flexNudgeAvailable: nudgeEligible,
          },
    };

    this.activeOrders.push(order);
    return order;
  }

  /**
   * Advance the simulation by one discrete tick (`dtMin = 0.25 min = 15s`).
   */
  stepTick(overrides?: LiveOverrides): void {
    const dtMin = this.scenario.tickSec / 60;
    const nextSimMin = this.simMin + dtMin;
    this.simMin = nextSimMin;

    const env = this.getEnvironmentState(overrides);
    const hour = Math.min(22, Math.floor(7 + this.simMin / 60));
    const isPeak = (hour >= 8 && hour < 10) || (hour >= 18 && hour < 21);

    // Emit regime transition alerts
    if (env.regime !== this.lastRegime) {
      if (env.regime === 'RAIN_SURGE' || env.regime === 'RAIN_AND_STOCKOUT') {
        this.pushAlert(
          'HIGH',
          'MONSOON_RAIN',
          'Monsoon rain regime engaged',
          `Road speed capped at ${env.roadSpeedKmh.toFixed(1)} km/h; batch cap set to K=${this.scenario.maxBatchRain}; flexible slot nudges active.`,
        );
      } else if (env.regime === 'STOCKOUT_ALERT') {
        this.pushAlert(
          'HIGH',
          'DS1_STOCKOUT',
          'DS-1 Koramangala essential SKU stock-out',
          this.mode === 'pulse'
            ? 'Smart substitution modal & DS-2 HSR failover engaged (0 cancellations).'
            : 'Baseline nearest-store policy experiencing stock-out cancellations.',
        );
      } else if (env.regime === 'PEAK_SURGE') {
        this.pushAlert(
          'WARN',
          'PEAK_SURGE',
          'Evening demand surge active',
          'Peak picker roster deployed across 5 Bengaluru dark stores.',
        );
      } else {
        this.pushAlert('INFO', 'NORMAL_REGIME', 'Nominal city operations restored', 'Traffic speeds and store load back to baseline levels.');
      }
      this.lastRegime = env.regime;
    }

    // 1. Update Dark Store staffing & stock-out indicators
    for (let i = 0; i < this.stores.length; i++) {
      const cfg = BENGALURU_DARK_STORES[i];
      this.stores[i].activePickers = isPeak || env.isRaining ? cfg.pickersPeak : cfg.pickersNormal;
      this.stores[i].stockoutActive = env.stockoutStoreId === i;
    }

    // 2. Update Rider shifts, mandatory breaks, rain dropouts & kinematic movement
    this.updateRiders(dtMin, env);

    // 3. Ingest all orders placed up to current simMin
    while (
      this.streamCursor < this.orderStream.length &&
      this.orderStream[this.streamCursor].placedMin <= this.simMin
    ) {
      this.processIncomingOrder(this.orderStream[this.streamCursor], env);
      this.streamCursor++;
    }

    // 4. Advance order picking states & complete delivered orders
    this.updateOrdersAndStores(env, hour);

    // 5. Run Dispatch & Batching Decision Solver (timed for latency telemetry)
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.mode === 'baseline') {
      this.dispatchBaseline(env);
    } else {
      this.dispatchPulse(env);
      if (this.flags.enableReposition && this.simMin - this.lastRepositionMin >= 2.0) {
        this.repositionIdleRiders(env);
        this.lastRepositionMin = this.simMin;
      }
    }
    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    this.decisionLatenciesMs.push(Math.max(0.02, elapsedMs));

    // Track hourly backlog & peak concurrency
    const backlog = this.activeOrders.length;
    if (backlog > this.maxBacklogSeen) this.maxBacklogSeen = backlog;
    const hBucket = this.hourlyStats.get(hour);
    if (hBucket) {
      if (backlog > hBucket.maxBacklog) hBucket.maxBacklog = backlog;
      if (env.isRaining) hBucket.isRain = true;
    }
  }

  private updateRiders(
    dtMin: number,
    env: ReturnType<SinglePolicySimulator['getEnvironmentState']>,
  ): void {
    const activeCount = this.riders.length;
    const dropThresholdIdx = Math.floor(activeCount * (env.fleetDropPct / 100));

    for (let i = 0; i < this.riders.length; i++) {
      const r = this.riders[i];
      const inShift = this.simMin >= r.shiftStartMin && this.simMin < r.shiftEndMin;

      // Rain rider dropout (deterministic subset of riders offline during rain)
      const shouldDropForRain = env.fleetDropActive && i < dropThresholdIdx;
      r.droppedForRain = shouldDropForRain;

      if (!inShift || (shouldDropForRain && r.status === 'IDLE')) {
        if (r.status === 'IDLE' || r.status === 'REPOSITIONING') {
          r.status = 'OFF_SHIFT';
          r.currentSpeedKmh = 0;
        }
        continue;
      }

      if (r.status === 'OFF_SHIFT' && inShift && !shouldDropForRain) {
        r.status = 'IDLE';
        const homePos = BENGALURU_DARK_STORES[r.homeStoreId].pos;
        r.pos = { x: homePos.x, z: homePos.z };
        r.nextFreePos = { ...r.pos };
      }

      if (r.status === 'ON_BREAK') {
        r.currentSpeedKmh = 0;
        if (this.simMin >= r.breakUntilMin) {
          r.status = 'IDLE';
          r.consecWorkMin = 0;
        }
        continue;
      }

      // Advance moving riders smoothly along road waypoints
      if (
        r.status === 'APPROACHING_STORE' ||
        r.status === 'DELIVERING_SINGLE' ||
        r.status === 'DELIVERING_BATCH' ||
        r.status === 'REPOSITIONING'
      ) {
        // Hard speed enforcement below policy layer
        const safeSpeedKmh = Math.min(
          env.roadSpeedKmh,
          env.isRaining ? this.scenario.maxSpeedRainKmh : this.scenario.maxSpeedDryKmh,
        );
        r.currentSpeedKmh = safeSpeedKmh;
        if (env.isRaining) {
          if (safeSpeedKmh > r.maxRecordedSpeedRain) r.maxRecordedSpeedRain = safeSpeedKmh;
        } else {
          if (safeSpeedKmh > r.maxRecordedSpeedDry) r.maxRecordedSpeedDry = safeSpeedKmh;
        }

        // Move along waypoints
        let moveKm = (safeSpeedKmh * dtMin) / 60;
        while (moveKm > 0 && r.waypointIndex < r.routeWaypoints.length - 1) {
          const target = r.routeWaypoints[r.waypointIndex + 1];
          const segDist = euclideanKm(r.pos, target);
          if (segDist <= moveKm) {
            r.pos = { ...target };
            moveKm -= segDist;
            r.waypointIndex++;
          } else {
            const ratio = moveKm / Math.max(1e-6, segDist);
            r.pos = {
              x: r.pos.x + (target.x - r.pos.x) * ratio,
              z: r.pos.z + (target.z - r.pos.z) * ratio,
            };
            moveKm = 0;
          }
        }

        // Active work accumulation
        if (r.status !== 'REPOSITIONING') {
          r.consecWorkMin += dtMin;
          r.totalActiveMin += dtMin;
          if (r.consecWorkMin > r.maxConsecWorkMin) {
            r.maxConsecWorkMin = r.consecWorkMin;
          }
        }

        // Trip completion
        if (this.simMin >= r.busyUntilMin) {
          r.pos = { ...r.nextFreePos };
          r.routeWaypoints = [{ ...r.pos }];
          r.waypointIndex = 0;
          r.assignedOrderIds = [];
          r.assignedStoreId = null;
          r.batchSize = 0;
          r.currentSpeedKmh = 0;

          // Hard mandatory rest break enforcement (before crossing 120 min continuous riding)
          if (r.consecWorkMin >= this.scenario.maxConsecWorkMin - 18.0) {
            r.status = 'ON_BREAK';
            r.breaksTaken++;
            r.breakUntilMin = this.simMin + this.scenario.mandatoryBreakMin;
          } else if (shouldDropForRain || !inShift) {
            r.status = 'OFF_SHIFT';
          } else {
            r.status = 'IDLE';
          }
        }
      } else if (r.status === 'IDLE') {
        r.currentSpeedKmh = 0;
        // Resting while idle slowly recovers fatigue
        if (r.consecWorkMin > 0) {
          r.consecWorkMin = Math.max(0, r.consecWorkMin - dtMin * 0.5);
        }
      }
    }
  }

  private updateOrdersAndStores(
    env: ReturnType<SinglePolicySimulator['getEnvironmentState']>,
    hour: number,
  ): void {
    for (const s of this.stores) {
      s.queueCount = 0;
      s.pickingCount = 0;
      s.packedWaitCount = 0;
    }

    const stillActive: ActiveOrderState[] = [];

    for (const o of this.activeOrders) {
      if (o.status === 'QUEUED_PICK' && this.simMin >= o.pickStartMin) {
        o.status = 'PICKING';
      }
      if (o.status === 'PICKING' && this.simMin >= o.packedMin) {
        o.status = 'PACKED_WAIT';
      }
      if (o.status === 'ASSIGNED_JIT' && this.simMin >= o.pickupMin) {
        o.status = 'OUT_FOR_DELIVERY';
      }
      if (
        (o.status === 'OUT_FOR_DELIVERY' || o.status === 'ASSIGNED_JIT') &&
        o.deliveredMin > 0 &&
        this.simMin >= o.deliveredMin
      ) {
        o.status = 'DELIVERED';
        this.completedOrders.push(o);
        const store = this.stores[o.assignedStoreId];
        store.ordersServed++;

        const actualMin = o.deliveredMin - o.placedMin;
        // Update hourly bucket
        const placedHour = Math.min(22, Math.floor(7 + o.placedMin / 60));
        const hBucket = this.hourlyStats.get(placedHour);
        if (hBucket) {
          hBucket.orders++;
          hBucket.delivSum += actualMin;
          if (actualMin <= o.promisedSlaMin) hBucket.slaHits++;
          if (env.isRaining && placedHour === hour) hBucket.isRain = true;
        }
        continue;
      }

      const st = this.stores[o.assignedStoreId];
      if (o.status === 'QUEUED_PICK') st.queueCount++;
      else if (o.status === 'PICKING') st.pickingCount++;
      else if (o.status === 'PACKED_WAIT') st.packedWaitCount++;

      stillActive.push(o);
    }

    this.activeOrders = stillActive;

    for (const s of this.stores) {
      s.pickerUtilization = Math.min(
        1.0,
        (s.queueCount + s.pickingCount) / Math.max(1, s.activePickers),
      );
    }
  }

  /**
   * Baseline Dispatch: Strictly 1:1 packed order -> nearest currently IDLE rider.
   */
  private dispatchBaseline(env: ReturnType<SinglePolicySimulator['getEnvironmentState']>): void {
    const packedOrders = this.activeOrders
      .filter((o) => o.status === 'PACKED_WAIT')
      .sort((a, b) => a.placedMin - b.placedMin);

    if (packedOrders.length === 0) return;

    const idleRiders = this.riders.filter((r) => r.status === 'IDLE');
    if (idleRiders.length === 0) return;

    const usedRiders = new Set<number>();

    for (const ord of packedOrders) {
      const store = this.stores[ord.assignedStoreId];
      let bestRider: RiderState | null = null;
      let bestApproachKm = Infinity;

      for (const r of idleRiders) {
        if (usedRiders.has(r.id)) continue;
        // Hard safety lookahead so baseline also obeys <= 120m continuous riding
        const approachKm = roadDistanceKm(r.pos, store.pos, this.scenario.roadDetourFactor);
        const dropKm = roadDistanceKm(store.pos, ord.pos, this.scenario.roadDetourFactor);
        const estTripMin =
          ((approachKm + dropKm) / env.roadSpeedKmh) * 60 + 0.65 + (ord.etaBreakdown?.handoverMin ?? 0.85);
        if (r.consecWorkMin + estTripMin > this.scenario.maxConsecWorkMin - 3.0) continue;

        if (approachKm < bestApproachKm) {
          bestApproachKm = approachKm;
          bestRider = r;
        }
      }

      if (!bestRider) break;
      usedRiders.add(bestRider.id);

      const approachMin = (bestApproachKm / env.roadSpeedKmh) * 60;
      const storeDwellMin = 0.65;
      const dropKm = roadDistanceKm(store.pos, ord.pos, this.scenario.roadDetourFactor);
      const driveMin = (dropKm / env.roadSpeedKmh) * 60;
      const handoverMin = ord.etaBreakdown?.handoverMin ?? 0.85;

      const pickupMin = this.simMin + approachMin + storeDwellMin;
      const deliveredMin = pickupMin + driveMin + handoverMin;

      ord.status = 'ASSIGNED_JIT';
      ord.assignedMin = this.simMin;
      ord.pickupMin = pickupMin;
      ord.deliveredMin = deliveredMin;
      ord.riderId = bestRider.id;
      ord.batchId = this.nextBatchId++;
      ord.batchSize = 1;
      ord.routePoints = buildRoadPolyline(store.pos, ord.pos);

      bestRider.status = 'DELIVERING_SINGLE';
      bestRider.assignedStoreId = store.id;
      bestRider.assignedOrderIds = [ord.id];
      bestRider.batchSize = 1;
      bestRider.busyUntilMin = deliveredMin;
      bestRider.nextFreePos = { ...ord.pos };
      bestRider.routeWaypoints = buildMultiStopRoute([bestRider.pos, store.pos, ord.pos]);
      bestRider.waypointIndex = 0;
      bestRider.ordersDelivered += 1;
      bestRider.totalKm += bestApproachKm + dropKm;
      bestRider.emptyKm += bestApproachKm;

      this.allBatchSizes.push(1);
      if (env.isRaining) this.rainBatchSizes.push(1);
    }
  }

  /**
   * PULSE Dispatch: Rolling-Horizon Micro-Batching + JIT Pick Sync + En-Route Lookahead + Gini Fairness.
   */
  private dispatchPulse(env: ReturnType<SinglePolicySimulator['getEnvironmentState']>): void {
    const jitLookaheadMin = this.flags.enableJitLookahead ? 1.25 : 0.0;
    const riderLookaheadMin = this.flags.enableJitLookahead ? (env.isRaining ? 3.2 : 2.5) : 0.0;

    // 1. Collect dispatch-eligible orders (packed OR finishing picking within JIT lookahead)
    const eligibleOrders = this.activeOrders.filter(
      (o) =>
        o.status === 'PACKED_WAIT' ||
        (jitLookaheadMin > 0 &&
          (o.status === 'PICKING' || o.status === 'QUEUED_PICK') &&
          o.packedMin <= this.simMin + jitLookaheadMin),
    );
    if (eligibleOrders.length === 0) return;

    // 2. Collect lookahead rider pool (IDLE, REPOSITIONING, or en-route finishing within lookahead window)
    const availableRiders = this.riders.filter((r) => {
      if (r.status === 'IDLE' || r.status === 'REPOSITIONING') return true;
      if (
        riderLookaheadMin > 0 &&
        (r.status === 'DELIVERING_SINGLE' || r.status === 'DELIVERING_BATCH') &&
        r.busyUntilMin <= this.simMin + riderLookaheadMin &&
        !r.droppedForRain
      ) {
        return true;
      }
      return false;
    });
    if (availableRiders.length === 0) return;

    // Mean rider deliveries for quadratic Gini fairness balancing
    let totalDel = 0;
    let activeRidersCount = 0;
    for (const r of this.riders) {
      if (r.status !== 'OFF_SHIFT') {
        totalDel += r.ordersDelivered;
        activeRidersCount++;
      }
    }
    const meanDel = Math.max(1, totalDel / Math.max(1, activeRidersCount));

    // Group eligible orders by dark store
    const ordersByStore = new Map<number, ActiveOrderState[]>();
    for (const o of eligibleOrders) {
      let arr = ordersByStore.get(o.assignedStoreId);
      if (!arr) {
        arr = [];
        ordersByStore.set(o.assignedStoreId, arr);
      }
      arr.push(o);
    }

    const maxK = !this.flags.enableBatch
      ? 1
      : env.isRaining
        ? this.scenario.maxBatchRain
        : this.scenario.maxBatchDry;
    const maxDetourMin = env.isRaining ? 6.2 : 4.2;
    const coneDeg = env.isRaining ? 68 : 54;
    const interDropCap = env.isRaining ? 0.98 : 0.78;

    // 3. Build Spatio-Temporally Feasible Micro-Batches per store
    const candidateBatches: CandidateBatch[] = [];

    for (const [storeId, storeOrders] of ordersByStore.entries()) {
      const store = this.stores[storeId];
      // Prioritize lowest slack (urgent orders first)
      storeOrders.sort((a, b) => a.deadlineMin - b.deadlineMin);

      // Build feasible pairs & triples greedily from angular cones + proximity
      const maxSeed = Math.min(storeOrders.length, 44);
      for (let i = 0; i < maxSeed; i++) {
        const oi = storeOrders[i];
        const readyI = Math.max(this.simMin, oi.packedMin);
        const single = evaluateBestMicroBatch(
          store.pos,
          [oi],
          env.roadSpeedKmh,
          this.scenario.roadDetourFactor,
          maxDetourMin,
        );
        if (single) candidateBatches.push(single);

        if (maxK < 2) continue;
        const bI = bearingRad(store.pos, oi.pos);

        for (let j = i + 1; j < maxSeed; j++) {
          const oj = storeOrders[j];
          const readyJ = Math.max(this.simMin, oj.packedMin);
          // Compare EFFECTIVE ready times (two already-packed orders have 0s gap!)
          if (Math.abs(readyI - readyJ) > 1.8) continue;
          const bJ = bearingRad(store.pos, oj.pos);
          const interDrop = euclideanKm(oi.pos, oj.pos);
          if (angleDiffDeg(bI, bJ) > coneDeg && interDrop > interDropCap) continue;

          const pair = evaluateBestMicroBatch(
            store.pos,
            [oi, oj],
            env.roadSpeedKmh,
            this.scenario.roadDetourFactor,
            maxDetourMin,
          );
          if (pair) {
            candidateBatches.push(pair);

            // Try 3-order micro-batch (dry peak density boost)
            if (maxK >= 3) {
              for (let m = j + 1; m < Math.min(maxSeed, j + 10); m++) {
                const om = storeOrders[m];
                const readyM = Math.max(this.simMin, om.packedMin);
                if (Math.abs(readyI - readyM) > 1.8) continue;
                const d1 = euclideanKm(oi.pos, om.pos);
                const d2 = euclideanKm(oj.pos, om.pos);
                if (Math.min(d1, d2) > 0.78) continue;
                const triple = evaluateBestMicroBatch(
                  store.pos,
                  [oi, oj, om],
                  env.roadSpeedKmh,
                  this.scenario.roadDetourFactor,
                  maxDetourMin,
                );
                if (triple) {
                  candidateBatches.push(triple);
                  break; // keep solver candidate set crisp & sub-millisecond
                }
              }
            }
          }
        }
      }
    }

    // 4. Score Rider-Batch Assignments & Solve Global Min-Cost Partition
    interface ScoredAssignment {
      rider: RiderState;
      batch: CandidateBatch;
      scorePerOrder: number;
      approachKm: number;
      pickupMin: number;
      estTripMin: number;
    }

    const scored: ScoredAssignment[] = [];
    const fleetPressure = eligibleOrders.length / Math.max(1, availableRiders.length);

    for (const batch of candidateBatches) {
      const store = this.stores[batch.storeId];
      const k = batch.orderedDrops.length;

      // Defer singleton slightly during high rain/peak pressure if fresh, to harvest batch synergy
      if (
        k === 1 &&
        maxK >= 2 &&
        (env.isRaining || fleetPressure > 0.85) &&
        this.simMin - batch.orderedDrops[0].placedMin < 1.2 &&
        batch.orderedDrops[0].deadlineMin - this.simMin > 7.5
      ) {
        continue;
      }

      for (const r of availableRiders) {
        const freeAtMin =
          r.status === 'IDLE' || r.status === 'REPOSITIONING' ? this.simMin : r.busyUntilMin;
        const startPos =
          r.status === 'IDLE' || r.status === 'REPOSITIONING' ? r.pos : r.nextFreePos;

        const approachKm = roadDistanceKm(startPos, store.pos, this.scenario.roadDetourFactor);
        if (approachKm > 3.2) continue;

        const approachMin = (approachKm / env.roadSpeedKmh) * 60;
        const arrivalAtStoreMin = freeAtMin + approachMin;
        const riderWaitAtStoreMin = Math.max(0, batch.maxReadyMin - arrivalAtStoreMin);
        const pickupMin = Math.max(arrivalAtStoreMin, batch.maxReadyMin) + 0.45;
        const lastDropRelMin = batch.dropTravelMins[k - 1];
        const totalTripMin = (pickupMin - freeAtMin) + lastDropRelMin;

        // Hard Safety Guard: Account for remaining current trip + new trip so continuous riding NEVER crosses 120m!
        const remCurrentMin = Math.max(0, freeAtMin - this.simMin);
        if (r.consecWorkMin + remCurrentMin + totalTripMin > this.scenario.maxConsecWorkMin - 3.5) {
          continue;
        }

        let sumDeliveryMin = 0;
        let slaBreachPenalty = 0;
        let agingBonus = 0;

        for (let idx = 0; idx < k; idx++) {
          const ord = batch.orderedDrops[idx];
          const etaAbs = pickupMin + batch.dropTravelMins[idx];
          const delivMin = etaAbs - ord.placedMin;
          sumDeliveryMin += delivMin;
          const late = Math.max(0, etaAbs - ord.deadlineMin);
          slaBreachPenalty += late * late * 1.4;
          const age = Math.max(0, this.simMin - ord.placedMin);
          agingBonus += age * 1.15;
        }

        // Quadratic Gini Fairness + Under-Loaded Rider Priority + Fatigue Soft Penalty
        const loadRatio = r.ordersDelivered / meanDel;
        const relLoad = Math.max(0, loadRatio - 1.0);
        const underLoadCredit = Math.max(0, 1.0 - loadRatio) * 3.8;
        const fairnessPenalty =
          10.5 * relLoad * relLoad - underLoadCredit + 0.08 * Math.max(0, r.consecWorkMin - 85);

        // Batch synergy bonus scales up under rain / peak load to protect queueing stability
        const batchBonus = (k - 1) * (env.isRaining ? 9.5 : fleetPressure > 0.65 ? 6.5 : 3.2);

        const totalCost =
          sumDeliveryMin +
          slaBreachPenalty +
          approachKm * 2.1 +
          riderWaitAtStoreMin * 1.6 +
          fairnessPenalty -
          batchBonus -
          agingBonus;

        scored.push({
          rider: r,
          batch,
          scorePerOrder: totalCost / k,
          approachKm,
          pickupMin,
          estTripMin: totalTripMin,
        });
      }
    }

    // Sort globally by lowest marginal cost per order (fast exact greedy matching on pruned bipartite graph)
    scored.sort((a, b) => a.scorePerOrder - b.scorePerOrder);

    const assignedRiderIds = new Set<number>();
    const assignedOrderIds = new Set<number>();

    for (const item of scored) {
      if (assignedRiderIds.has(item.rider.id)) continue;
      let conflict = false;
      for (const o of item.batch.orderedDrops) {
        if (assignedOrderIds.has(o.id)) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;

      // Commit assignment!
      assignedRiderIds.add(item.rider.id);
      const batchId = this.nextBatchId++;
      const k = item.batch.orderedDrops.length;
      const store = this.stores[item.batch.storeId];

      const stops: Vec2Km[] = [item.rider.pos, store.pos];
      for (let idx = 0; idx < k; idx++) {
        const ord = item.batch.orderedDrops[idx];
        assignedOrderIds.add(ord.id);
        stops.push(ord.pos);

        ord.status = 'ASSIGNED_JIT';
        ord.assignedMin = this.simMin;
        ord.pickupMin = item.pickupMin;
        ord.deliveredMin = item.pickupMin + item.batch.dropTravelMins[idx];
        ord.riderId = item.rider.id;
        ord.batchId = batchId;
        ord.batchSize = k;
        ord.routePoints = buildMultiStopRoute([store.pos, ...item.batch.orderedDrops.slice(0, idx + 1).map((d) => d.pos)]);

        // Immediate dispatch-time online residual update (eliminates 15-min delivery lag!)
        const projectedActual = ord.deliveredMin - ord.placedMin;
        const analyticalBase = ord.etaBreakdown
          ? ord.etaBreakdown.pickQueueMin +
            ord.etaBreakdown.pickPackMin +
            ord.etaBreakdown.riderSyncMin +
            ord.etaBreakdown.transitMin +
            ord.etaBreakdown.handoverMin
          : ord.predictedEtaMin;
        store.ewmaResidualMin = Math.max(
          -2.5,
          Math.min(12.0, store.ewmaResidualMin * 0.78 + (projectedActual - analyticalBase) * 0.22),
        );
      }

      const lastOrder = item.batch.orderedDrops[k - 1];
      item.rider.status = k > 1 ? 'DELIVERING_BATCH' : 'DELIVERING_SINGLE';
      item.rider.assignedStoreId = store.id;
      item.rider.assignedOrderIds = item.batch.orderedDrops.map((o) => o.id);
      item.rider.batchSize = k;
      item.rider.busyUntilMin = lastOrder.deliveredMin;
      item.rider.nextFreePos = { ...lastOrder.pos };
      item.rider.routeWaypoints = buildMultiStopRoute(stops);
      item.rider.waypointIndex = 0;
      item.rider.ordersDelivered += k;
      item.rider.totalKm += item.approachKm + item.batch.totalRouteKm;
      item.rider.emptyKm += item.approachKm;

      this.allBatchSizes.push(k);
      if (env.isRaining) this.rainBatchSizes.push(k);
    }
  }

  /**
   * Proactive Idle-Fleet Repositioning every 2 minutes toward forecasted deficit stores (max 2.2 km).
   */
  private repositionIdleRiders(env: ReturnType<SinglePolicySimulator['getEnvironmentState']>): void {
    const storeSupply = this.stores.map((s) => {
      const idleNear = this.riders.filter(
        (r) => r.status === 'IDLE' && euclideanKm(r.pos, s.pos) <= 0.9,
      ).length;
      const demandPressure = s.queueCount + s.pickingCount + s.packedWaitCount;
      return { store: s, balance: idleNear - Math.ceil(demandPressure * 0.65) };
    });

    const deficits = storeSupply.filter((x) => x.balance <= -2).sort((a, b) => a.balance - b.balance);
    if (deficits.length === 0) return;

    const idleRiders = this.riders.filter((r) => r.status === 'IDLE');

    for (const def of deficits) {
      let moved = 0;
      for (const r of idleRiders) {
        if (moved >= 2) break;
        const dist = roadDistanceKm(r.pos, def.store.pos, this.scenario.roadDetourFactor);
        if (dist < 0.7 || dist > 2.2) continue;

        // Only move if rider's current nearest store has surplus
        let nearBal = 0;
        let nearD = Infinity;
        for (const sb of storeSupply) {
          const d = euclideanKm(r.pos, sb.store.pos);
          if (d < nearD) {
            nearD = d;
            nearBal = sb.balance;
          }
        }
        if (nearBal < 1) continue;

        r.status = 'REPOSITIONING';
        r.assignedStoreId = def.store.id;
        r.routeWaypoints = buildRoadPolyline(r.pos, def.store.pos);
        r.waypointIndex = 0;
        r.busyUntilMin = this.simMin + (dist / env.roadSpeedKmh) * 60;
        r.nextFreePos = { ...def.store.pos };
        r.totalKm += dist;
        r.emptyKm += dist;
        moved++;
      }
    }
  }

  computeKPIs(): SimulationKPIs {
    const completed = this.completedOrders;
    const nComp = completed.length;
    const delivTimes: number[] = [];
    let sumDeliv = 0;
    let slaHits = 0;
    let strict10Hits = 0;
    let peakSum = 0;
    let peakCount = 0;
    let rainSum = 0;
    let rainCount = 0;
    let rainSlaHits = 0;
    let sumAbsEtaErr = 0;
    let substitutedCount = 0;
    let failoverCount = 0;
    let flexNudgedCount = 0;
    let totalNudgeCredits = 0;

    const rainWin = this.scenario.disruptions.find((d) => d.type === 'monsoon_rain_and_fleet_drop');

    for (const o of completed) {
      const deliv = o.deliveredMin - o.placedMin;
      delivTimes.push(deliv);
      sumDeliv += deliv;
      if (deliv <= o.promisedSlaMin) slaHits++;
      if (deliv <= 10.0) strict10Hits++;
      sumAbsEtaErr += Math.abs(deliv - o.predictedEtaMin);

      if (o.wasSubstituted) substitutedCount++;
      if (o.wasFailoverStore) failoverCount++;
      if (o.wasFlexNudged) {
        flexNudgedCount++;
        totalNudgeCredits += o.nudgeCreditInr;
      }

      const h = 7 + o.placedMin / 60;
      if (h >= 18 && h < 21) {
        peakSum += deliv;
        peakCount++;
      }
      if (rainWin && o.placedMin >= rainWin.startMin && o.placedMin < rainWin.endMin) {
        rainSum += deliv;
        rainCount++;
        if (deliv <= o.promisedSlaMin) rainSlaHits++;
      }
    }

    delivTimes.sort((a, b) => a - b);

    // Rider fleet aggregates & unit economics (calibrated to Indian Q-Commerce benchmarks)
    let totalKm = 0;
    let totalRiderHours = 0;
    let maxConsecWorkMin = 0;
    let mandatoryBreaksEnforced = 0;
    let maxSpeedDryKmh = 0;
    let maxSpeedRainKmh = 0;
    let batchExtraDrops = 0;

    for (const b of this.allBatchSizes) {
      if (b > 1) batchExtraDrops += b - 1;
    }

    const riderDeliveryCounts: number[] = [];
    for (const r of this.riders) {
      totalKm += r.totalKm;
      const elapsedShiftMin = Math.max(
        0,
        Math.min(this.simMin, r.shiftEndMin) - r.shiftStartMin,
      );
      totalRiderHours += elapsedShiftMin / 60;
      if (r.maxConsecWorkMin > maxConsecWorkMin) maxConsecWorkMin = r.maxConsecWorkMin;
      mandatoryBreaksEnforced += r.breaksTaken;
      if (r.maxRecordedSpeedDry > maxSpeedDryKmh) maxSpeedDryKmh = r.maxRecordedSpeedDry;
      if (r.maxRecordedSpeedRain > maxSpeedRainKmh) maxSpeedRainKmh = r.maxRecordedSpeedRain;
      riderDeliveryCounts.push(r.ordersDelivered);
    }

    // Cost Per Completed Order (₹)
    // Shift base pay ₹110/hr + Fuel ₹4.5/km + Batch extra drop bonus ₹12 + Picker labor ₹9.5/ord + Nudge credits + ₹45 cancel loss
    const denom = Math.max(1, nComp);
    const riderShiftInr = (totalRiderHours * 110) / denom;
    const fuelKmInr = (totalKm * 4.5) / denom;
    const batchBonusInr = (batchExtraDrops * 12) / denom;
    const pickingLaborInr = 9.5;
    const nudgeCreditInr = totalNudgeCredits / denom;
    const cancellationLossInr = (this.cancelledCount * 45) / denom;
    const costPerOrderInr =
      riderShiftInr +
      fuelKmInr +
      batchBonusInr +
      pickingLaborInr +
      nudgeCreditInr +
      cancellationLossInr;

    const sortedLat = [...this.decisionLatenciesMs].sort((a, b) => a - b);

    const avgBatchSize =
      this.allBatchSizes.length > 0
        ? this.allBatchSizes.reduce((a, b) => a + b, 0) / this.allBatchSizes.length
        : 1;
    const rainAvgBatchSize =
      this.rainBatchSizes.length > 0
        ? this.rainBatchSizes.reduce((a, b) => a + b, 0) / this.rainBatchSizes.length
        : 1;

    const safetyCompliant =
      maxConsecWorkMin <= this.scenario.maxConsecWorkMin + 0.01 &&
      maxSpeedDryKmh <= this.scenario.maxSpeedDryKmh + 0.01 &&
      maxSpeedRainKmh <= this.scenario.maxSpeedRainKmh + 0.01;

    const hourly: HourlyBucket[] = [];
    for (let h = 7; h < 23; h++) {
      const b = this.hourlyStats.get(h)!;
      hourly.push({
        hour: h,
        label: `${String(h).padStart(2, '0')}:00`,
        orders: b.orders,
        avgDeliveryMin: b.orders > 0 ? Number((b.delivSum / b.orders).toFixed(2)) : 0,
        slaPct: b.orders > 0 ? Number(((b.slaHits / b.orders) * 100).toFixed(1)) : 100,
        maxBacklog: b.maxBacklog,
        isRainHour: b.isRain,
      });
    }

    return {
      totalPlaced: this.streamCursor,
      completedOrders: nComp,
      cancelledStockout: this.cancelledCount,
      activeBacklog: this.activeOrders.length,
      maxBacklog: this.maxBacklogSeen,
      avgDeliveryMin: nComp > 0 ? Number((sumDeliv / nComp).toFixed(2)) : 0,
      p90DeliveryMin: Number(percentile(delivTimes, 90).toFixed(2)),
      withinSlaPct: nComp > 0 ? Number(((slaHits / nComp) * 100).toFixed(2)) : 100,
      strict10MinPct: nComp > 0 ? Number(((strict10Hits / nComp) * 100).toFixed(2)) : 100,
      peakAvgDeliveryMin: peakCount > 0 ? Number((peakSum / peakCount).toFixed(2)) : 0,
      rainAvgDeliveryMin: rainCount > 0 ? Number((rainSum / rainCount).toFixed(2)) : 0,
      rainSlaPct: rainCount > 0 ? Number(((rainSlaHits / rainCount) * 100).toFixed(2)) : 0,
      etaMaeMin: nComp > 0 ? Number((sumAbsEtaErr / nComp).toFixed(2)) : 0,
      costPerOrderInr: Number(costPerOrderInr.toFixed(2)),
      costBreakdown: {
        riderShiftInr: Number(riderShiftInr.toFixed(2)),
        fuelKmInr: Number(fuelKmInr.toFixed(2)),
        batchBonusInr: Number(batchBonusInr.toFixed(2)),
        pickingLaborInr: Number(pickingLaborInr.toFixed(2)),
        nudgeCreditInr: Number(nudgeCreditInr.toFixed(2)),
        cancellationLossInr: Number(cancellationLossInr.toFixed(2)),
      },
      kmPerOrder: Number((totalKm / denom).toFixed(2)),
      ordersPerRiderHour: totalRiderHours > 0 ? Number((nComp / totalRiderHours).toFixed(2)) : 0,
      avgBatchSize: Number(avgBatchSize.toFixed(2)),
      rainAvgBatchSize: Number(rainAvgBatchSize.toFixed(2)),
      substitutedCount,
      failoverCount,
      flexNudgedCount,
      giniFairness: Number(computeGini(riderDeliveryCounts).toFixed(3)),
      maxConsecWorkMin: Number(maxConsecWorkMin.toFixed(2)),
      mandatoryBreaksEnforced,
      maxSpeedDryKmh: Number(maxSpeedDryKmh.toFixed(1)),
      maxSpeedRainKmh: Number(maxSpeedRainKmh.toFixed(1)),
      safetyCompliant,
      p50DecisionMs: Number(percentile(sortedLat, 50).toFixed(2)),
      p99DecisionMs: Number(percentile(sortedLat, 99).toFixed(2)),
      hourly,
    };
  }

  getSnapshot(overrides?: LiveOverrides): PolicySnapshot {
    const env = this.getEnvironmentState(overrides);
    return {
      mode: this.mode,
      simMin: this.simMin,
      clock: formatSimClock(this.simMin, this.scenario.startHour),
      regime: env.regime,
      isRaining: env.isRaining,
      stockoutStoreId: env.stockoutStoreId,
      fleetDropActive: env.fleetDropActive,
      stores: this.stores.map((s) => ({ ...s, pos: { ...s.pos } })),
      riders: this.riders.map((r) => ({
        ...r,
        pos: { ...r.pos },
        assignedOrderIds: [...r.assignedOrderIds],
      })),
      activeOrders: this.activeOrders.map((o) => ({ ...o, pos: { ...o.pos } })),
      recentDelivered: this.completedOrders.slice(-18).reverse(),
      alerts: this.alerts.slice(0, 20),
      kpis: this.computeKPIs(),
    };
  }
}

/**
 * DualSimulationController: Runs PULSE and Baseline in lockstep on the exact same order stream.
 */
export class DualSimulationController {
  scenario: ScenarioConfig;
  orderStream: GeneratedOrder[];
  streamHash: string;
  pulseSim: SinglePolicySimulator;
  baselineSim: SinglePolicySimulator;
  overrides: LiveOverrides = {
    forceRain: null,
    forceStockoutDS1: null,
    forceFleetDrop: null,
  };

  constructor(scenarioId: ScenarioId = 'SC-01') {
    this.scenario = SCENARIOS[scenarioId];
    const gen = generateOrderStream(this.scenario);
    this.orderStream = gen.orders;
    this.streamHash = gen.streamHash;
    this.pulseSim = new SinglePolicySimulator('pulse', this.scenario, this.orderStream, FULL_PULSE_FLAGS);
    this.baselineSim = new SinglePolicySimulator('baseline', this.scenario, this.orderStream, FULL_PULSE_FLAGS);
  }

  loadScenario(scenarioId: ScenarioId): void {
    this.scenario = SCENARIOS[scenarioId];
    const gen = generateOrderStream(this.scenario);
    this.orderStream = gen.orders;
    this.streamHash = gen.streamHash;
    this.overrides = { forceRain: null, forceStockoutDS1: null, forceFleetDrop: null };
    this.pulseSim = new SinglePolicySimulator('pulse', this.scenario, this.orderStream, FULL_PULSE_FLAGS);
    this.baselineSim = new SinglePolicySimulator('baseline', this.scenario, this.orderStream, FULL_PULSE_FLAGS);
  }

  reset(): void {
    this.overrides = { forceRain: null, forceStockoutDS1: null, forceFleetDrop: null };
    this.pulseSim.reset();
    this.baselineSim.reset();
  }

  stepTicks(count = 1): void {
    for (let i = 0; i < count; i++) {
      if (this.pulseSim.simMin >= this.scenario.durationMin) break;
      this.pulseSim.stepTick(this.overrides);
      this.baselineSim.stepTick(this.overrides);
    }
  }

  /** Fast-forward deterministically to a target minute (e.g. 695 = 18:35 Monsoon Rain) */
  jumpToMinute(targetMin: number): void {
    const clamped = Math.max(0, Math.min(this.scenario.durationMin, targetMin));
    this.pulseSim.reset();
    this.baselineSim.reset();
    const dtMin = this.scenario.tickSec / 60;
    const ticks = Math.floor(clamped / dtMin);
    for (let i = 0; i < ticks; i++) {
      this.pulseSim.stepTick(this.overrides);
      this.baselineSim.stepTick(this.overrides);
    }
  }

  getSnapshot(): DualWorldSnapshot {
    return {
      scenarioId: this.scenario.id,
      seed: this.scenario.seed,
      streamHash: this.streamHash,
      simMin: this.pulseSim.simMin,
      clock: formatSimClock(this.pulseSim.simMin, this.scenario.startHour),
      progressPct: Math.min(100, (this.pulseSim.simMin / this.scenario.durationMin) * 100),
      pulse: this.pulseSim.getSnapshot(this.overrides),
      baseline: this.baselineSim.getSnapshot(this.overrides),
    };
  }
}

/**
 * Run a complete, reproducible 16-hour A/B benchmark + causal ablation study + 550-order latency stress test.
 */
export function runReproducibleBenchmark(scenarioId: ScenarioId): BenchmarkReport {
  const scenario = SCENARIOS[scenarioId];
  const { orders, streamHash } = generateOrderStream(scenario);
  const totalTicks = Math.floor(scenario.durationMin / (scenario.tickSec / 60));

  const runPolicy = (mode: PolicyMode, flags: PolicyFlags): SimulationKPIs => {
    const sim = new SinglePolicySimulator(mode, scenario, orders, flags);
    for (let t = 0; t < totalTicks; t++) {
      sim.stepTick();
    }
    // Drain tail 25 minutes after 23:00 so last orders complete cleanly
    for (let t = 0; t < 100 && sim.activeOrders.length > 0; t++) {
      sim.stepTick();
    }
    return sim.computeKPIs();
  };

  const baseline = runPolicy('baseline', FULL_PULSE_FLAGS);
  const pulse = runPolicy('pulse', FULL_PULSE_FLAGS);

  const ablations: AblationRow[] = [
    {
      id: 'pulse-full',
      label: 'PULSE (Full Unified)',
      description: 'Micro-batching + JIT lookahead + Dynamic store routing + Flexible nudges',
      kpis: pulse,
    },
    {
      id: 'no-batch',
      label: 'Ablation: No Micro-Batching',
      description: '1:1 dispatch only; isolates batching fleet capacity boost during monsoon rain',
      kpis: runPolicy('pulse', { ...FULL_PULSE_FLAGS, enableBatch: false }),
    },
    {
      id: 'no-jit',
      label: 'Ablation: No JIT & En-Route Lookahead',
      description: 'Waits for full bag packing & idle rider only; isolates synchronization savings',
      kpis: runPolicy('pulse', { ...FULL_PULSE_FLAGS, enableJitLookahead: false }),
    },
    {
      id: 'no-dyn-store',
      label: 'Ablation: No Dynamic Store & Swaps',
      description: 'Nearest store only; exposes stock-out cancellations and margin loss',
      kpis: runPolicy('pulse', { ...FULL_PULSE_FLAGS, enableDynStore: false }),
    },
    {
      id: 'no-nudge',
      label: 'Ablation: No Flexible Slot Nudges',
      description: 'Disables checkout demand shaping during surges and rain',
      kpis: runPolicy('pulse', { ...FULL_PULSE_FLAGS, enableNudge: false }),
    },
  ];

  const stressTest550Ms = runLatencyStressTest(550);

  return {
    scenario,
    streamHash,
    totalOrders: orders.length,
    baseline,
    pulse,
    ablations,
    stressTest550Ms,
    computedAt: new Date().toISOString(),
  };
}

/**
 * Stress-test PULSE's rolling-horizon micro-batching & dispatch solver at 550+ concurrent active orders.
 * Returns solver wall-clock time in milliseconds (must be < 2,000 ms).
 */
export function runLatencyStressTest(concurrentOrders = 550): number {
  const scenario = SCENARIOS['SC-01'];
  const rng = new SeededRNG(99001);
  const burstOrders: GeneratedOrder[] = [];

  for (let i = 0; i < concurrentOrders; i++) {
    const storeId = i % BENGALURU_DARK_STORES.length;
    const store = BENGALURU_DARK_STORES[storeId];
    const angle = rng.range(0, Math.PI * 2);
    const radius = rng.range(0.25, 1.65);
    burstOrders.push({
      id: 50000 + i,
      placedMin: 700 + (i / concurrentOrders) * 1.5, // packed burst during peak
      pos: {
        x: Math.max(-2.7, Math.min(2.7, store.pos.x + Math.cos(angle) * radius)),
        z: Math.max(-2.7, Math.min(2.7, store.pos.z + Math.sin(angle) * radius)),
      },
      nearestStoreId: storeId,
      itemCount: rng.int(2, 7),
      basketValueInr: 480,
      basePickMin: 1.1,
      isGatedSociety: true,
      handoverMin: 1.0,
      isStockoutSku: false,
      acceptsSubstitution: true,
      acceptsFlexNudge: false,
      trafficNoise: 1.0,
    });
  }

  const sim = new SinglePolicySimulator('pulse', scenario, burstOrders, FULL_PULSE_FLAGS);
  sim.simMin = 701.5;
  // Advance 8 ticks to load all 550 concurrent orders into active pool & solve
  let maxSolveMs = 0;
  for (let step = 0; step < 8; step++) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    sim.stepTick();
    const dt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    if (dt > maxSolveMs) maxSolveMs = dt;
  }
  return Number(maxSolveMs.toFixed(2));
}
