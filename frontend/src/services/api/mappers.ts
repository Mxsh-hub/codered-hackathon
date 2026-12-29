import { BENGALURU_DARK_STORES, SKU_CATALOG } from "@/services/simulation/scenarios";
import type {
  ActiveOrderState,
  DarkStoreState,
  DecomposedETA,
  HourlyBucket,
  OperationalAlert,
  OperationalRegime,
  OrderStatus,
  PolicyMode,
  PolicySnapshot,
  RiderState,
  RiderStatus,
  SimulationKPIs,
  Vec2Km,
} from "@/services/simulation/types";
import type {
  ActiveOverridesState,
  BackendOperationalRegime,
  BackendOpsWsSnapshot,
  BackendWsKpiSummary,
  BackendWsOrderSummary,
  BackendWsRiderSummary,
  BackendWsStoreSummary,
  CheckoutQuoteResult,
  PlaceOrderInput,
  PlaceOrderResult,
} from "@/types";

const CLUSTER_CENTER_LAT = 12.9279;
const CLUSTER_CENTER_LON = 77.6271;
const KM_PER_DEG_LAT = 111.32;
const KM_PER_DEG_LON =
  111.32 * Math.cos((CLUSTER_CENTER_LAT * Math.PI) / 180);

export function latlonToLocalKm(lat: number, lon: number): Vec2Km {
  return {
    x: Number(((lon - CLUSTER_CENTER_LON) * KM_PER_DEG_LON).toFixed(4)),
    z: Number(((CLUSTER_CENTER_LAT - lat) * KM_PER_DEG_LAT).toFixed(4)),
  };
}

export function localKmToLatlon(
  xKm: number,
  zKm: number,
): { lat: number; lon: number } {
  return {
    lat: Number((CLUSTER_CENTER_LAT - zKm / KM_PER_DEG_LAT).toFixed(6)),
    lon: Number((CLUSTER_CENTER_LON + xKm / KM_PER_DEG_LON).toFixed(6)),
  };
}

const VALID_REGIMES = new Set<OperationalRegime>([
  "NORMAL",
  "PEAK_SURGE",
  "RAIN_SURGE",
  "STOCKOUT_ALERT",
  "RAIN_AND_STOCKOUT",
]);

export function normalizeRawRegime(regime: string): BackendOperationalRegime {
  if (regime === "CRISIS_OVERLOAD") return "CRISIS_OVERLOAD";
  if (VALID_REGIMES.has(regime as OperationalRegime)) {
    return regime as OperationalRegime;
  }
  return "NORMAL";
}

export function mapToPolicyRegime(
  regime: string,
  isRaining: boolean,
  stockoutStoreId: number | null,
): OperationalRegime {
  if (regime === "CRISIS_OVERLOAD") {
    return "RAIN_AND_STOCKOUT";
  }
  if (VALID_REGIMES.has(regime as OperationalRegime)) {
    return regime as OperationalRegime;
  }
  if (isRaining && stockoutStoreId !== null) return "RAIN_AND_STOCKOUT";
  if (isRaining) return "RAIN_SURGE";
  if (stockoutStoreId !== null) return "STOCKOUT_ALERT";
  return "NORMAL";
}

const VALID_RIDER_STATUSES = new Set<RiderStatus>([
  "OFF_SHIFT",
  "IDLE",
  "APPROACHING_STORE",
  "DELIVERING_SINGLE",
  "DELIVERING_BATCH",
  "REPOSITIONING",
  "ON_BREAK",
]);

function mapRiderStatus(raw: string): {
  status: RiderStatus;
  isBrokenDown: boolean;
} {
  if (raw === "BROKEN_DOWN") {
    return { status: "OFF_SHIFT", isBrokenDown: true };
  }
  if (VALID_RIDER_STATUSES.has(raw as RiderStatus)) {
    return { status: raw as RiderStatus, isBrokenDown: false };
  }
  return { status: "IDLE", isBrokenDown: false };
}

const VALID_ORDER_STATUSES = new Set<OrderStatus>([
  "QUEUED_PICK",
  "PICKING",
  "PACKED_WAIT",
  "ASSIGNED_JIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED_STOCKOUT",
]);

function mapOrderStatus(raw: string): OrderStatus {
  if (VALID_ORDER_STATUSES.has(raw as OrderStatus)) {
    return raw as OrderStatus;
  }
  return "QUEUED_PICK";
}

function resolveVec2(
  xKm: number | undefined,
  zKm: number | undefined,
  lat: number | undefined,
  lon: number | undefined,
  fallback: Vec2Km = { x: 0, z: 0 },
): Vec2Km {
  if (
    typeof xKm === "number" &&
    Number.isFinite(xKm) &&
    typeof zKm === "number" &&
    Number.isFinite(zKm)
  ) {
    return { x: xKm, z: zKm };
  }
  if (
    typeof lat === "number" &&
    Number.isFinite(lat) &&
    typeof lon === "number" &&
    Number.isFinite(lon)
  ) {
    return latlonToLocalKm(lat, lon);
  }
  return fallback;
}

function mapWaypoints(
  points?: Array<{ x_km?: number; z_km?: number; x?: number; z?: number }>,
): Vec2Km[] {
  if (!Array.isArray(points)) return [];
  const out: Vec2Km[] = [];
  for (const pt of points) {
    const x = pt.x_km ?? pt.x;
    const z = pt.z_km ?? pt.z;
    if (typeof x === "number" && typeof z === "number") {
      out.push({ x, z });
    }
  }
  return out;
}

function mapStore(
  st: BackendWsStoreSummary,
  prevStore?: DarkStoreState,
): DarkStoreState {
  const cfg = BENGALURU_DARK_STORES.find((d) => d.id === st.id);
  const pos = resolveVec2(
    st.x_km,
    st.z_km,
    st.lat,
    st.lon,
    cfg?.pos ?? prevStore?.pos ?? { x: 0, z: 0 },
  );
  return {
    id: st.id,
    code: st.code ?? cfg?.code ?? `DS-${st.id + 1}`,
    name: st.name || cfg?.name || `Store ${st.id + 1}`,
    zone: st.zone ?? cfg?.zone ?? "SE Bengaluru",
    pos,
    activePickers:
      st.active_pickers ?? prevStore?.activePickers ?? cfg?.pickersNormal ?? 6,
    queueCount: st.pending ?? 0,
    pickingCount: st.picking ?? 0,
    packedWaitCount: st.packed_wait ?? 0,
    pickerUtilization: st.picker_util ?? 0,
    stockoutActive: Boolean(st.stockout_active || st.shutdown_active),
    ordersServed: st.orders_served ?? prevStore?.ordersServed ?? 0,
    ordersDivertedOut: st.orders_diverted_out ?? 0,
    ordersSubstituted: st.orders_substituted ?? 0,
    ordersCancelled: st.orders_cancelled ?? 0,
    ewmaResidualMin: st.ewma_residual_min ?? prevStore?.ewmaResidualMin ?? 0,
  };
}

function mapRider(
  r: BackendWsRiderSummary,
  prevRider?: RiderState,
): { rider: RiderState; isBrokenDown: boolean } {
  const { status, isBrokenDown } = mapRiderStatus(r.status);
  const pos = resolveVec2(
    r.x_km,
    r.z_km,
    r.lat,
    r.lon,
    prevRider?.pos ?? { x: 0, z: 0 },
  );
  const assignedOrderIds = Array.isArray(r.assigned_order_ids)
    ? r.assigned_order_ids
    : prevRider?.assignedOrderIds ?? [];

  return {
    isBrokenDown,
    rider: {
      id: r.id,
      name: r.name || prevRider?.name || `R-${String(r.id + 1).padStart(2, "0")}`,
      homeStoreId: r.home_store_id ?? prevRider?.homeStoreId ?? 0,
      shiftStartMin: prevRider?.shiftStartMin ?? 0,
      shiftEndMin: prevRider?.shiftEndMin ?? 960,
      status,
      pos,
      leg: r.leg ? {
        origin: { x: r.leg.origin[0], z: r.leg.origin[1] },
        destination: { x: r.leg.destination[0], z: r.leg.destination[1] },
        progress: r.leg.progress,
        remainingDropIds: r.leg.remaining_drop_ids,
      } : undefined,
      routeWaypoints: r.route_waypoints
        ? mapWaypoints(r.route_waypoints)
        : prevRider?.routeWaypoints ?? [],
      waypointIndex: prevRider?.waypointIndex ?? 0,
      currentSpeedKmh: r.speed_kmh ?? 0,
      maxRecordedSpeedDry: prevRider?.maxRecordedSpeedDry ?? r.speed_kmh ?? 0,
      maxRecordedSpeedRain: prevRider?.maxRecordedSpeedRain ?? 0,
      busyUntilMin: prevRider?.busyUntilMin ?? 0,
      nextFreePos: prevRider?.nextFreePos ?? pos,
      assignedStoreId: r.assigned_store_id ?? null,
      assignedOrderIds,
      batchSize: r.batch_size ?? assignedOrderIds.length,
      consecWorkMin: r.consec_work_min ?? 0,
      maxConsecWorkMin:
        r.max_consec_work_min ??
        Math.max(prevRider?.maxConsecWorkMin ?? 0, r.consec_work_min ?? 0),
      totalActiveMin: prevRider?.totalActiveMin ?? r.consec_work_min ?? 0,
      breaksTaken: r.breaks_taken ?? prevRider?.breaksTaken ?? (r.on_break ? 1 : 0),
      breakUntilMin: prevRider?.breakUntilMin ?? 0,
      ordersDelivered: r.orders_delivered ?? prevRider?.ordersDelivered ?? 0,
      totalKm: r.total_km ?? prevRider?.totalKm ?? 0,
      emptyKm: r.empty_km ?? prevRider?.emptyKm ?? 0,
      droppedForRain: r.dropped_for_rain ?? prevRider?.droppedForRain ?? false,
    },
  };
}

function mapOrder(o: BackendWsOrderSummary): ActiveOrderState {
  const orderId = o.id ?? o.order_id ?? 0;
  const nearestStoreId = o.nearest_store_id ?? o.assigned_store_id ?? 0;
  const assignedStoreId = o.assigned_store_id ?? nearestStoreId;
  const storeCfg = BENGALURU_DARK_STORES[nearestStoreId];
  const pos = resolveVec2(
    o.x_km,
    o.z_km,
    o.lat,
    o.lon,
    storeCfg?.pos ?? { x: 0, z: 0 },
  );
  const promisedSlaMin = o.promised_sla_min ?? 10;

  return {
    id: orderId,
    placedMin: o.placed_min ?? 0,
    pos,
    assignedStoreId,
    nearestStoreId,
    itemCount: o.item_count ?? 2,
    basketValueInr: o.basket_value_inr ?? 350,
    promisedSlaMin,
    deadlineMin: o.deadline_min ?? (o.placed_min ?? 0) + promisedSlaMin,
    predictedEtaMin: o.predicted_eta_min ?? promisedSlaMin,
    status: mapOrderStatus(String(o.status)),
    pickStartMin: o.pick_start_min ?? 0,
    packedMin: o.packed_min ?? 0,
    assignedMin: o.assigned_min ?? 0,
    pickupMin: o.pickup_min ?? 0,
    deliveredMin: o.delivered_min ?? 0,
    riderId: o.rider_id ?? null,
    batchId: o.batch_id ?? null,
    batchSize: o.batch_size ?? 1,
    wasSubstituted: Boolean(o.was_substituted),
    wasFailoverStore: Boolean(o.was_failover_store),
    wasFlexNudged: Boolean(o.was_flex_nudged),
    nudgeCreditInr: o.nudge_credit_inr ?? 0,
    isCustomerInjected: o.is_customer_injected,
    customerLabel: o.customer_label ?? undefined,
    skuNames:
      o.sku_names ??
      (Array.isArray(o.sku_ids) && o.sku_ids.length > 0
        ? o.sku_ids.map(
            (id) => SKU_CATALOG.find((s) => s.id === id)?.name ?? id,
          )
        : undefined),
    routePoints: o.route_points ? mapWaypoints(o.route_points) : undefined,
  };
}

export function mapWsKpiToSimulationKpis(
  raw: BackendWsKpiSummary | undefined,
  opts: {
    solverLatencyMs?: number;
    activeOrdersCount?: number;
    substitutedSum?: number;
    failoverSum?: number;
    maxRiderConsecWorkMin?: number;
    fallback?: SimulationKPIs;
  } = {},
): SimulationKPIs {
  const fb = opts.fallback;
  if (!raw && fb) return fb;

  const completed = raw?.completed ?? fb?.completedOrders ?? 0;
  const cancelled = raw?.cancelled ?? fb?.cancelledStockout ?? 0;
  const backlog = raw?.backlog ?? fb?.activeBacklog ?? 0;
  const totalPlaced =
    raw?.total_placed ??
    Math.max(
      completed + cancelled + (opts.activeOrdersCount ?? backlog),
      fb?.totalPlaced ?? 0,
    );

  const withinSlaPct =
    raw?.within_sla_pct ?? raw?.sla_pct ?? fb?.withinSlaPct ?? 100;
  const avgDeliv =
    raw?.avg_delivery_min ?? raw?.avg_deliv_min ?? fb?.avgDeliveryMin ?? 0;
  const p90Deliv = raw?.p90_deliv_min ?? fb?.p90DeliveryMin ?? avgDeliv;
  const costPerOrder =
    raw?.cost_per_order_inr ?? raw?.cost_inr ?? fb?.costPerOrderInr ?? 0;

  const hourly: HourlyBucket[] = Array.isArray(raw?.hourly)
    ? raw.hourly.map((h) => ({
        hour: h.hour,
        label: h.label,
        orders: h.orders,
        avgDeliveryMin: h.avg_delivery_min ?? h.avg_deliv_min ?? avgDeliv,
        slaPct: h.sla_pct,
        maxBacklog: h.max_backlog ?? 0,
        isRainHour: Boolean(h.is_rain_hour),
      }))
    : fb?.hourly ?? [];

  return {
    totalPlaced,
    completedOrders: completed,
    cancelledStockout: cancelled,
    activeBacklog: backlog,
    maxBacklog: Math.max(raw?.max_backlog ?? 0, backlog, fb?.maxBacklog ?? 0),
    avgDeliveryMin: avgDeliv,
    p90DeliveryMin: p90Deliv,
    withinSlaPct,
    strict10MinPct: raw?.strict_10min_pct ?? fb?.strict10MinPct ?? withinSlaPct,
    peakAvgDeliveryMin:
      raw?.peak_avg_delivery_min ?? fb?.peakAvgDeliveryMin ?? avgDeliv,
    rainAvgDeliveryMin:
      raw?.rain_avg_delivery_min ?? fb?.rainAvgDeliveryMin ?? avgDeliv,
    rainSlaPct: raw?.rain_sla_pct ?? fb?.rainSlaPct ?? withinSlaPct,
    etaMaeMin: raw?.eta_mae_min ?? fb?.etaMaeMin ?? 0,
    costPerOrderInr: costPerOrder,
    costBreakdown: raw?.cost_breakdown
      ? {
          riderShiftInr:
            raw.cost_breakdown.rider_shift_inr ??
            Math.round(costPerOrder * 0.48),
          fuelKmInr:
            raw.cost_breakdown.fuel_km_inr ?? Math.round(costPerOrder * 0.22),
          batchBonusInr:
            raw.cost_breakdown.batch_bonus_inr ??
            Math.round(costPerOrder * 0.08),
          pickingLaborInr:
            raw.cost_breakdown.picking_labor_inr ??
            Math.round(costPerOrder * 0.16),
          nudgeCreditInr:
            raw.cost_breakdown.nudge_credit_inr ??
            Math.round(costPerOrder * 0.04),
          cancellationLossInr:
            raw.cost_breakdown.cancellation_loss_inr ??
            Math.round(costPerOrder * 0.02),
        }
      : fb?.costBreakdown ?? {
          riderShiftInr: Math.round(costPerOrder * 0.48),
          fuelKmInr: Math.round(costPerOrder * 0.22),
          batchBonusInr: Math.round(costPerOrder * 0.08),
          pickingLaborInr: Math.round(costPerOrder * 0.16),
          nudgeCreditInr: Math.round(costPerOrder * 0.04),
          cancellationLossInr: Math.round(costPerOrder * 0.02),
        },
    kmPerOrder: raw?.km_per_order ?? fb?.kmPerOrder ?? 1.4,
    ordersPerRiderHour:
      raw?.orders_per_rider_hour ?? fb?.ordersPerRiderHour ?? 0,
    avgBatchSize: raw?.avg_batch_size ?? fb?.avgBatchSize ?? 1.0,
    rainAvgBatchSize: raw?.rain_avg_batch_size ?? fb?.rainAvgBatchSize ?? 1.0,
    substitutedCount:
      raw?.substituted_count ??
      opts.substitutedSum ??
      fb?.substitutedCount ??
      0,
    failoverCount:
      raw?.failover_count ?? opts.failoverSum ?? fb?.failoverCount ?? 0,
    flexNudgedCount: raw?.flex_nudged_count ?? fb?.flexNudgedCount ?? 0,
    giniFairness: raw?.gini_fairness ?? fb?.giniFairness ?? 0.12,
    maxConsecWorkMin:
      raw?.max_consec_work_min ??
      opts.maxRiderConsecWorkMin ??
      fb?.maxConsecWorkMin ??
      0,
    mandatoryBreaksEnforced:
      raw?.mandatory_breaks_enforced ?? fb?.mandatoryBreaksEnforced ?? 0,
    maxSpeedDryKmh: raw?.max_speed_dry_kmh ?? fb?.maxSpeedDryKmh ?? 28,
    maxSpeedRainKmh: raw?.max_speed_rain_kmh ?? fb?.maxSpeedRainKmh ?? 18,
    safetyCompliant: raw?.safety_compliant ?? fb?.safetyCompliant ?? true,
    p50DecisionMs:
      raw?.p50_decision_ms ??
      opts.solverLatencyMs ??
      fb?.p50DecisionMs ??
      0,
    p99DecisionMs:
      raw?.p99_decision_ms ??
      opts.solverLatencyMs ??
      fb?.p99DecisionMs ??
      0,
    hourly,
  };
}

export function mapBackendOverrides(
  raw?: Record<string, unknown> | null,
): ActiveOverridesState {
  if (!raw) {
    return {
      killSwitchToBaseline: false,
      maxBatchOverride: null,
      nudgeCreditInr: null,
    };
  }
  return {
    killSwitchToBaseline: Boolean(raw.kill_switch_to_baseline),
    maxBatchOverride:
      typeof raw.max_batch_override === "number"
        ? raw.max_batch_override
        : null,
    nudgeCreditInr:
      typeof raw.nudge_credit_inr === "number" ? raw.nudge_credit_inr : null,
  };
}

export interface MappedSnapshotBundle {
  snapshot: PolicySnapshot;
  baselineKpis: SimulationKPIs | null;
  rawRegime: BackendOperationalRegime;
  brokenDownRiderIds: number[];
  activeOverrides: ActiveOverridesState;
}

export function mapBackendSnapshotToPolicySnapshot(
  ws: BackendOpsWsSnapshot,
  prevSnapshot?: PolicySnapshot,
): MappedSnapshotBundle {
  const prevStoresById = new Map(
    (prevSnapshot?.stores ?? []).map((st) => [st.id, st]),
  );
  const prevRidersById = new Map(
    (prevSnapshot?.riders ?? []).map((r) => [r.id, r]),
  );

  const stores = ws.stores.map((st) => mapStore(st, prevStoresById.get(st.id)));

  const brokenDownRiderIds: number[] = [];
  const riders = ws.riders.map((r) => {
    const mapped = mapRider(r, prevRidersById.get(r.id));
    if (mapped.isBrokenDown) {
      brokenDownRiderIds.push(mapped.rider.id);
    }
    return mapped.rider;
  });

  const activeOrders = Array.isArray(ws.active_orders)
    ? ws.active_orders.map(mapOrder)
    : [];

  const recentDelivered = Array.isArray(ws.recent_delivered)
    ? ws.recent_delivered.map(mapOrder)
    : [];

  const rawRegime = normalizeRawRegime(String(ws.regime));

  const isRaining =
    typeof ws.is_raining === "boolean"
      ? ws.is_raining
      : rawRegime === "RAIN_SURGE" ||
        rawRegime === "RAIN_AND_STOCKOUT" ||
        rawRegime === "CRISIS_OVERLOAD" ||
        ws.active_obstacles.some(
          (obs) =>
            obs.active &&
            (obs.obstacle_type === "WEATHER_STORM" ||
              obs.obstacle_type === "ROAD_WATERLOGGING"),
        );

  const stockoutStoreId =
    ws.stockout_store_id !== undefined
      ? ws.stockout_store_id
      : stores.find((s) => s.stockoutActive)?.id ?? null;

  const fleetDropActive =
    typeof ws.fleet_drop_active === "boolean"
      ? ws.fleet_drop_active
      : ws.active_obstacles.some(
          (obs) =>
            obs.active &&
            (obs.obstacle_type === "FLEET_SHORTAGE" ||
              obs.obstacle_type === "FLEET_FATIGUE_WAVE"),
        );

  const regime = mapToPolicyRegime(rawRegime, isRaining, stockoutStoreId);

  const alerts: OperationalAlert[] = (ws.alerts ?? []).map((a, idx) => ({
    id: `${a.code}-${a.ts}-${idx}`,
    simMin: ws.sim_time_min,
    clock: a.ts || ws.clock,
    severity:
      a.severity === "CRITICAL" || a.severity === "HIGH"
        ? "HIGH"
        : a.severity === "MEDIUM"
          ? "WARN"
          : "INFO",
    code: a.code,
    title: a.code.replace(/_/g, " "),
    detail: a.msg,
  }));

  const substitutedSum = stores.reduce(
    (sum, st) => sum + st.ordersSubstituted,
    0,
  );
  const failoverSum = stores.reduce(
    (sum, st) => sum + st.ordersDivertedOut,
    0,
  );
  const maxRiderConsecWorkMin = riders.reduce(
    (max, r) => Math.max(max, r.maxConsecWorkMin),
    0,
  );

  const activeOverrides = mapBackendOverrides(ws.overrides);
  const mode: PolicyMode = activeOverrides.killSwitchToBaseline
    ? "baseline"
    : "pulse";

  const pulseRawKpi =
    ws.kpis?.pulse ??
    ws.kpis?.PULSE ??
    Object.values(ws.kpis ?? {})[0];
  const kpis = mapWsKpiToSimulationKpis(pulseRawKpi, {
    solverLatencyMs: ws.solver_latency_ms,
    activeOrdersCount: activeOrders.length,
    substitutedSum,
    failoverSum,
    maxRiderConsecWorkMin,
    fallback: prevSnapshot?.kpis,
  });

  const baseRawKpi = ws.kpis?.baseline ?? ws.kpis?.BASELINE;
  const baselineKpis = baseRawKpi
    ? mapWsKpiToSimulationKpis(baseRawKpi, {
        solverLatencyMs: ws.solver_latency_ms,
      })
    : null;

  return {
    snapshot: {
      mode,
      simMin: ws.sim_time_min,
      clock: ws.clock,
      regime,
      isRaining,
      stockoutStoreId,
      fleetDropActive,
      stores,
      riders,
      activeOrders,
      recentDelivered,
      alerts,
      kpis,
    },
    baselineKpis,
    rawRegime,
    brokenDownRiderIds,
    activeOverrides,
  };
}

export function mapCheckoutQuoteToDecomposedETA(
  quote: CheckoutQuoteResult,
): DecomposedETA {
  return {
    pickQueueMin: quote.decomposed_stages.pick_queue_min,
    pickPackMin: quote.decomposed_stages.pick_pack_min,
    riderSyncMin: quote.decomposed_stages.rider_sync_min,
    transitMin: quote.decomposed_stages.transit_min,
    handoverMin: quote.decomposed_stages.handover_min,
    residualAdjustMin: quote.decomposed_stages.residual_adjust_min,
    totalMin: quote.eta_point_min,
    lowMin: quote.eta_low_min,
    highMin: quote.eta_high_min,
    assignedStoreId: quote.store_id,
    assignedStoreName:
      quote.store_name ||
      BENGALURU_DARK_STORES[quote.store_id]?.name ||
      `Store ${quote.store_id + 1}`,
    stockoutDetected: quote.stockout_swaps.length > 0,
    substitutionAvailable: quote.stockout_swaps.length > 0,
    flexNudgeAvailable: Boolean(quote.flex_slot_nudge?.available),
  };
}

export function mapPlaceOrderToActiveOrder(
  placed: PlaceOrderResult,
  input: PlaceOrderInput,
): ActiveOrderState {
  const pos = resolveVec2(
    input.x_km ?? input.pos?.x,
    input.z_km ?? input.pos?.z,
    input.lat,
    input.lon,
    BENGALURU_DARK_STORES[placed.store_id]?.pos ?? { x: 0, z: 0 },
  );

  return {
    id: placed.order_id,
    placedMin: placed.placed_min,
    pos,
    assignedStoreId: placed.store_id,
    nearestStoreId: placed.store_id,
    itemCount: input.item_count ?? input.itemCount ?? 2,
    basketValueInr: input.basket_value_inr ?? input.basketValueInr ?? 350,
    promisedSlaMin: placed.promised_sla_min,
    deadlineMin: placed.placed_min + placed.promised_sla_min,
    predictedEtaMin: placed.eta_point_min,
    status: placed.status,
    pickStartMin: placed.placed_min,
    packedMin: 0,
    assignedMin: 0,
    pickupMin: 0,
    deliveredMin: 0,
    riderId: null,
    batchId: null,
    batchSize: 1,
    wasSubstituted: placed.was_substituted,
    wasFailoverStore: placed.was_failover,
    wasFlexNudged: placed.was_flex_nudged,
    nudgeCreditInr: placed.nudge_credit_inr,
    isCustomerInjected: true,
    customerLabel: input.customer_label ?? input.label ?? "Customer Order",
    skuNames: input.skuNames,
  };
}
