"""Standalone PULSE Core Optimization Engine (zero simulator/world coupling)."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Protocol, Sequence, Tuple, runtime_checkable

from engine.core.batch_solver import MicroBatchMILPSolver
from engine.core.jit_picker import JitPicker
from engine.core.repositioner import H3DemandRepositioner
from engine.core.rescue import IncidentRescueHandler
from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG, SKUGraph
from engine.core.store_router import HysteresisStoreRouter, StoreSelectionResult
from engine.eta.decomposed_eta import DecomposedETAEstimator
from engine.shared.config import (
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
    settings,
)
from engine.shared.contracts import (
    ActiveObstacle,
    BatchAssignment,
    DarkStoreState,
    DecomposedETA,
    DispatchPlan,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RepositionCommand,
    RescueCommand,
    RiderState,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    euclidean_km,
    latlng_to_cell,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)
from engine.shared.ports import (
    CatalogProvider,
    CityProfileProvider,
    DefaultCatalogProvider,
    DefaultCityProfileProvider,
    RoutingProvider,
    StateStore,
    TenantSafetyAndCostConfig,
)


@runtime_checkable
class ETAEstimatorProtocol(Protocol):
    """Protocol for pluggable checkout & dispatch ETA estimators (analytical or ONNX)."""

    def estimate_eta(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        routing_result: Optional[StoreSelectionResult] = None,
        road_distance_km_override: Optional[float] = None,
    ) -> DecomposedETA:
        """Return decomposed queue-aware ETA and conformal [low_min, high_min] interval."""
        ...


@dataclass(frozen=True)
class RegimeAdaptationParams:
    """Adaptive operational parameters derived from regime, active obstacles, and overrides."""

    regime: OperationalRegime
    is_raining: bool
    rain_speed_cap_kmh: Optional[float]
    max_batch_cap: int
    jit_lookahead_min: float
    enroute_lookahead_min: float
    batch_synergy_bonus: float
    flex_nudge_credit_inr: float
    flex_nudge_extra_min: int
    bulky_throttle_active: bool
    fleet_utilization: float
    backlog_min: float
    flex_nudge_eligible: bool = False


@dataclass
class CheckoutQuoteDetails:
    """Extended checkout quote bundle pairing DecomposedETA with routing & nudge metadata."""

    eta: DecomposedETA
    routing: StoreSelectionResult
    regime: OperationalRegime
    flex_nudge_credit_inr: float = 0.0
    flex_nudge_extra_min: int = 0
    substitutions_applied: Dict[str, str] = field(default_factory=dict)


def _is_obstacle_active(obs: ActiveObstacle, sim_min: float) -> bool:
    """Return True if an ActiveObstacle is active at sim_min."""
    if not obs.active:
        return False
    if sim_min < obs.start_min:
        return False
    if obs.end_min is not None and sim_min >= obs.end_min:
        return False
    return True


def _active_obstacles_at(
    obstacles: Sequence[ActiveObstacle], sim_min: float
) -> List[ActiveObstacle]:
    """Filter obstacles active at sim_min."""
    return [obs for obs in obstacles if _is_obstacle_active(obs, sim_min)]


def _canonical_stores() -> List[DarkStoreState]:
    """Build default DarkStoreState list from canonical Bengaluru store metadata."""
    return [
        DarkStoreState(
            store_id=cfg.store_id,
            code=cfg.code,
            name=cfg.name,
            zone=cfg.zone,
            x_km=cfg.x_km,
            z_km=cfg.z_km,
            lat=cfg.lat,
            lon=cfg.lon,
            h3_cell=cfg.h3_cell,
            pickers_normal=cfg.pickers_normal,
            pickers_peak=cfg.pickers_peak,
            active_pickers=cfg.pickers_normal,
        )
        for cfg in BENGALURU_DARK_STORES
    ]


def _resolve_store_for_id(
    store_id: int, stores: Sequence[DarkStoreState]
) -> DarkStoreState:
    """Find DarkStoreState matching store_id, falling back to canonical store geometry."""
    for store in stores:
        if store.store_id == store_id:
            return store
    if stores:
        return stores[0]
    return _canonical_stores()[0]


def _compute_weather_state(
    snapshot: WorldSnapshot, active_obs: Sequence[ActiveObstacle]
) -> Tuple[bool, Optional[float]]:
    """Resolve raining flag and strictly capped rain speed limit (<= 18.0 km/h)."""
    is_raining = bool(snapshot.is_raining)
    cap: Optional[float] = snapshot.rain_speed_cap_kmh
    if is_raining and cap is None:
        cap = OPERATING_SPEED_RAIN_KMH

    for obs in active_obs:
        if obs.obstacle_type != ObstacleType.WEATHER_STORM:
            continue
        is_raining = True
        params = obs.params or {}
        if "speed_cap_kmh" in params and params["speed_cap_kmh"] is not None:
            storm_cap = float(params["speed_cap_kmh"])
        else:
            mm_hr = float(params.get("intensity_mm_hr", 20.0))
            storm_cap = max(12.0, MAX_SPEED_RAIN_KMH - 0.10 * mm_hr)
        storm_cap = max(5.0, min(MAX_SPEED_RAIN_KMH, storm_cap))
        cap = storm_cap if cap is None else min(cap, storm_cap)

    if is_raining and cap is not None:
        cap = max(5.0, min(MAX_SPEED_RAIN_KMH, float(cap)))
    return is_raining, cap


def _waterlog_cap_for_cell(
    h3_cell: str, active_obs: Sequence[ActiveObstacle]
) -> Optional[float]:
    """Return active ROAD_WATERLOGGING speed cap for h3_cell if affected."""
    cap: Optional[float] = None
    for obs in active_obs:
        if obs.obstacle_type != ObstacleType.ROAD_WATERLOGGING:
            continue
        params = obs.params or {}
        cells = params.get("h3_cells") or []
        if not cells or h3_cell in cells:
            raw_cap = float(params.get("speed_cap_kmh", 7.0))
            bounded = max(4.0, min(MAX_SPEED_DRY_KMH, raw_cap))
            cap = bounded if cap is None else min(cap, bounded)
    return cap


def _gridlock_residual_for_cell(
    h3_cell: str,
    snapshot: WorldSnapshot,
    active_obs: Sequence[ActiveObstacle],
) -> float:
    """Return per-H3 handover residual (min) combining observed map and active GATE_GRIDLOCK."""
    observed = max(0.0, float(snapshot.h3_handover_residual_min.get(h3_cell, 0.0)))
    obs_extra = 0.0
    for obs in active_obs:
        if obs.obstacle_type != ObstacleType.GATE_GRIDLOCK:
            continue
        params = obs.params or {}
        cells = params.get("h3_cells") or []
        if not cells or h3_cell in cells:
            extra = float(params.get("extra_handover_min", 2.5)) * max(0.25, obs.severity)
            obs_extra = max(obs_extra, extra)
    return max(observed, obs_extra)


class AnalyticalETAEstimator:
    """Little's Law queueing + observed H3 speeds + EWMA drift + conformal interval."""

    def __init__(
        self,
        detour_factor: float = ROAD_DETOUR_FACTOR,
        base_conformal_halfwidth_min: float = 1.65,
    ) -> None:
        """Initialize analytical ETA estimator with road detour factor and base CI half-width."""
        self.detour_factor = float(detour_factor)
        self.base_conformal_halfwidth_min = float(base_conformal_halfwidth_min)

    def _effective_transit_speed_kmh(
        self,
        store: DarkStoreState,
        order_h3: str,
        snapshot: WorldSnapshot,
        active_obs: Sequence[ActiveObstacle],
        is_raining: bool,
        rain_cap: Optional[float],
    ) -> float:
        """Compute effective transit speed from live H3 telemetry and safety caps."""
        if is_raining:
            base_speed = rain_cap if rain_cap is not None else OPERATING_SPEED_RAIN_KMH
            legal_cap = MAX_SPEED_RAIN_KMH
        else:
            base_speed = float(snapshot.metadata.get("ambient_speed_kmh", OPERATING_SPEED_DRY_KMH))
            legal_cap = MAX_SPEED_DRY_KMH

        base_speed = max(4.0, min(legal_cap, base_speed))
        store_h3 = store.h3_cell or local_km_to_h3(store.x_km, store.z_km)
        speed_map = snapshot.h3_observed_speed_mult
        if speed_map:
            mult = 0.5 * (speed_map.get(store_h3, 1.0) + speed_map.get(order_h3, 1.0))
            mult = max(0.25, min(1.25, mult))
        else:
            mult = 1.0

        eff_speed = min(legal_cap, base_speed * mult)
        waterlog_cap = _waterlog_cap_for_cell(order_h3, active_obs)
        if waterlog_cap is not None:
            eff_speed = min(eff_speed, waterlog_cap)
        return max(4.0, min(legal_cap, eff_speed))

    def _compute_rider_sync_min(
        self,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        active_obs: Sequence[ActiveObstacle],
    ) -> float:
        """Estimate rider sync wait using Little's Law on store backlog vs nearby riders."""
        near_riders = 0
        for rider in snapshot.riders:
            if rider.dropped_for_rain or rider.consec_work_min >= TRIP_SAFETY_LOOKAHEAD_CAP_MIN:
                continue
            if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                dist = euclidean_km(rider.x_km, rider.z_km, store.x_km, store.z_km)
                if dist <= 2.6:
                    near_riders += 1
            elif rider.status in (
                RiderStatus.DELIVERING_SINGLE,
                RiderStatus.DELIVERING_BATCH,
            ):
                rem = rider.busy_until_min - snapshot.sim_min
                if 0.0 <= rem <= 3.2:
                    dist = euclidean_km(
                        rider.next_free_x_km, rider.next_free_z_km, store.x_km, store.z_km
                    )
                    if dist <= 2.6:
                        near_riders += 1

        pending_dispatch = store.packed_wait_count + 0.35 * (
            store.queue_count + store.picking_count
        )
        # Nominal cycle throughput per nearby rider (~10-12 min round trip => ~0.10 orders/min)
        effective_pool = max(1.0, float(near_riders) + 0.5 * max(1, store.active_pickers))
        throughput_per_min = max(0.35, 0.14 * effective_pool)

        unmatched = max(0.0, pending_dispatch - near_riders)
        littles_wait = unmatched / throughput_per_min if unmatched > 0.0 else 0.45

        has_fleet_shortage = snapshot.fleet_drop_active or any(
            o.obstacle_type == ObstacleType.FLEET_SHORTAGE for o in active_obs
        )
        if has_fleet_shortage:
            littles_wait *= 1.25

        ewma_wait = max(0.0, float(store.ewma_dispatch_wait_min))
        if ewma_wait > 0.0:
            blended = 0.65 * littles_wait + 0.35 * ewma_wait
        else:
            blended = littles_wait
        return round(min(25.0, max(0.35, blended)), 3)

    def estimate_eta(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        routing_result: Optional[StoreSelectionResult] = None,
        road_distance_km_override: Optional[float] = None,
    ) -> DecomposedETA:
        """Compute Little's Law + H3 speed + EWMA drift decomposed ETA with conformal CI."""
        active_obs = _active_obstacles_at(snapshot.active_obstacles, snapshot.sim_min)
        is_raining, rain_cap = _compute_weather_state(snapshot, active_obs)
        order_h3 = order.h3_cell or local_km_to_h3(order.x_km, order.z_km)

        # 1. Pick queue stage (Little's Law over dark-store picker pool)
        pickers = max(1, store.active_pickers)
        pick_rate_per_min = max(0.35, pickers / 1.65)
        pick_backlog = store.queue_count + 0.5 * store.picking_count
        pick_queue_min = round(min(25.0, pick_backlog / pick_rate_per_min), 3)

        # 2. Pick & pack stage
        pick_pack_min = round(max(0.5, float(order.base_pick_min)), 3)

        # 3. Rider sync stage (Little's Law + EWMA dispatch wait)
        rider_sync_min = self._compute_rider_sync_min(store, snapshot, active_obs)

        # 4. Road transit stage (observed H3 speeds + safety/weather/waterlog caps)
        dist_km = (
            float(road_distance_km_override)
            if road_distance_km_override is not None
            else road_distance_km(
                store.x_km, store.z_km, order.x_km, order.z_km, self.detour_factor
            )
        )
        transit_speed = self._effective_transit_speed_kmh(
            store, order_h3, snapshot, active_obs, is_raining, rain_cap
        )
        transit_min = round((dist_km / transit_speed) * 60.0, 3)

        # 5. Handover stage (base dwell + per-H3 GATE_GRIDLOCK residual)
        gridlock_extra = _gridlock_residual_for_cell(order_h3, snapshot, active_obs)
        handover_min = round(max(0.4, float(order.handover_min) + gridlock_extra), 3)

        # 6. Online per-store EWMA residual drift adjustment
        residual_adjust_min = round(
            max(-4.0, min(12.0, float(store.ewma_residual_min))), 3
        )

        raw_total = (
            pick_queue_min
            + pick_pack_min
            + rider_sync_min
            + transit_min
            + handover_min
            + residual_adjust_min
        )
        total_min = round(max(1.5, raw_total), 2)

        # 7. Split-conformal uncertainty half-width calibrated by regime & residual magnitude
        half_width = self.base_conformal_halfwidth_min
        if is_raining:
            half_width += 0.9
        if snapshot.regime == OperationalRegime.CRISIS_OVERLOAD:
            half_width += 1.25
        elif snapshot.regime in (
            OperationalRegime.RAIN_AND_STOCKOUT,
            OperationalRegime.PEAK_SURGE,
        ):
            half_width += 0.55
        half_width += min(2.0, abs(residual_adjust_min) * 0.35 + gridlock_extra * 0.25)

        low_min = round(max(1.0, total_min - half_width), 2)
        high_min = round(max(low_min + 0.5, total_min + half_width), 2)

        stockout_detected = (
            routing_result.stockout_detected
            if routing_result is not None
            else (order.is_stockout_sku or store.stockout_active)
        )
        sub_available = bool(routing_result and routing_result.substitutions_applied) or (
            stockout_detected and order.accepts_substitution
        )
        has_fleet_shortage = snapshot.fleet_drop_active or any(
            o.obstacle_type == ObstacleType.FLEET_SHORTAGE for o in active_obs
        )
        severe_overload = total_min >= max(15.0, order.promised_sla_min + 5.0)
        flex_available = (
            is_raining
            or snapshot.regime == OperationalRegime.CRISIS_OVERLOAD
            or has_fleet_shortage
            or severe_overload
        )

        return DecomposedETA(
            pick_queue_min=pick_queue_min,
            pick_pack_min=pick_pack_min,
            rider_sync_min=rider_sync_min,
            transit_min=transit_min,
            handover_min=handover_min,
            residual_adjust_min=residual_adjust_min,
            total_min=total_min,
            low_min=low_min,
            high_min=high_min,
            assigned_store_id=max(0, store.store_id),
            assigned_store_name=store.name,
            stockout_detected=stockout_detected,
            substitution_available=sub_available,
            flex_nudge_available=flex_available,
        )


DEFAULT_PEAK_WINDOWS_SIM_MIN: Tuple[Tuple[float, float], ...] = (
    (120.0, 240.0),
    (660.0, 840.0),
)


class PulseCoreEngine:
    """
    Standalone production PULSE dispatch, routing, ETA, and rescue engine.

    Zero imports from engine.simulator or engine.world. Reacts purely to
    WorldSnapshot and DomainEvent streams.
    """

    def __init__(
        self,
        sku_graph: Optional[SKUGraph] = None,
        store_router: Optional[HysteresisStoreRouter] = None,
        jit_picker: Optional[JitPicker] = None,
        batch_solver: Optional[MicroBatchMILPSolver] = None,
        rescue_handler: Optional[IncidentRescueHandler] = None,
        repositioner: Optional[H3DemandRepositioner] = None,
        eta_estimator: Optional[ETAEstimatorProtocol] = None,
        routing_provider: Optional[RoutingProvider] = None,
        solver_cap_ms: int = settings.SOLVER_WALL_CLOCK_CAP_MS,
        detour_factor: float = ROAD_DETOUR_FACTOR,
        catalog_provider: Optional[CatalogProvider] = None,
        city_profile_provider: Optional[CityProfileProvider] = None,
        tenant_config: Optional[TenantSafetyAndCostConfig] = None,
        tenant_id: str = settings.DEFAULT_TENANT_ID,
        peak_windows: Optional[Tuple[Tuple[float, float], ...]] = None,
        start_hour: float = 7.0,
        enable_repositioning: bool = False,
    ) -> None:
        """Initialize standalone PulseCoreEngine sub-components and online telemetry state."""
        self.tenant_id = tenant_id or settings.DEFAULT_TENANT_ID
        self.start_hour = float(start_hour)
        self.enable_repositioning = bool(enable_repositioning)
        self._peak_windows: Tuple[Tuple[float, float], ...] = (
            DEFAULT_PEAK_WINDOWS_SIM_MIN
            if peak_windows is None
            else tuple((float(start), float(end)) for start, end in peak_windows)
        )
        self.tenant_config = tenant_config or TenantSafetyAndCostConfig(
            tenant_id=self.tenant_id
        )
        self.city_profile_provider = city_profile_provider or DefaultCityProfileProvider()
        self.city_profile = self.city_profile_provider.get_profile()
        resolved_detour = (
            float(detour_factor)
            if detour_factor != ROAD_DETOUR_FACTOR
            else float(self.city_profile.detour_factor)
        )
        self.detour_factor = resolved_detour
        self.catalog_provider = catalog_provider or DefaultCatalogProvider(
            sku_graph=sku_graph
        )
        underlying_graph = getattr(self.catalog_provider, "sku_graph", None)
        self.sku_graph = sku_graph or underlying_graph or SKUGraph()
        self.store_router = store_router or HysteresisStoreRouter(
            sku_graph=self.sku_graph,
            road_detour_factor=self.detour_factor,
        )
        self.jit_picker = jit_picker or JitPicker()
        self.batch_solver = batch_solver or MicroBatchMILPSolver(
            solver_cap_ms=solver_cap_ms,
            detour_factor=self.detour_factor,
        )
        self.rescue_handler = rescue_handler or IncidentRescueHandler(
            detour_factor=self.detour_factor,
        )
        self.repositioner = repositioner or H3DemandRepositioner(
            detour_factor=self.detour_factor,
        )
        self.eta_estimator: ETAEstimatorProtocol = eta_estimator or DecomposedETAEstimator(
            detour_factor=self.detour_factor,
            start_hour=self.start_hour,
        )
        self.routing_provider = routing_provider
        self.last_routing_mode: str = f"haversine_{self.detour_factor:.2f}x"

        # Per-session online learned telemetry state (never reads hidden ground truth)
        self._h3_speed_mult: Dict[str, Dict[str, float]] = {}
        self._store_ewma_residual: Dict[str, Dict[int, float]] = {}
        self._store_ewma_count: Dict[str, Dict[int, int]] = {}
        self._store_ewma_dispatch_wait: Dict[str, Dict[int, float]] = {}
        self._h3_handover_residual: Dict[str, Dict[str, float]] = {}
        self._repositioners: Dict[str, H3DemandRepositioner] = {}

    def _default_stores_for_profile(self) -> List[DarkStoreState]:
        """Build default DarkStoreState list from injected CityProfileProvider."""
        stores = self.city_profile_provider.get_dark_stores()
        if not stores:
            return _canonical_stores()
        return [
            DarkStoreState(
                store_id=cfg.store_id,
                tenant_id=self.tenant_id,
                city_id=self.city_profile.city_id,
                code=cfg.code,
                name=cfg.name,
                zone=cfg.zone,
                x_km=cfg.x_km,
                z_km=cfg.z_km,
                lat=cfg.lat,
                lon=cfg.lon,
                h3_cell=cfg.h3_cell,
                pickers_normal=cfg.pickers_normal,
                pickers_peak=cfg.pickers_peak,
                active_pickers=cfg.pickers_normal,
            )
            for cfg in stores
        ]

    def _session_repositioner(self, session_id: str) -> H3DemandRepositioner:
        """Return session-scoped H3DemandRepositioner so arrival histories stay isolated."""
        repo = self._repositioners.get(session_id)
        if repo is None:
            repo = H3DemandRepositioner(
                interval_min=self.repositioner.interval_min,
                lookback_window_min=self.repositioner.lookback_window_min,
                min_dist_km=self.repositioner.min_dist_km,
                max_dist_km=self.repositioner.max_dist_km,
                detour_factor=self.detour_factor,
            )
            self._repositioners[session_id] = repo
        return repo

    def clear_session_state(self, session_id: str) -> None:
        """Release per-session online EWMA maps and repositioner state."""
        self._h3_speed_mult.pop(session_id, None)
        self._store_ewma_residual.pop(session_id, None)
        self._store_ewma_count.pop(session_id, None)
        self._store_ewma_dispatch_wait.pop(session_id, None)
        self._h3_handover_residual.pop(session_id, None)
        self._repositioners.pop(session_id, None)

    def export_runtime_telemetry(self, session_id: str) -> Dict[str, Any]:
        """Export JSON-serializable online runtime telemetry dicts for a session."""
        residuals = self._store_ewma_residual.get(session_id, {})
        counts = self._store_ewma_count.get(session_id, {})
        waits = self._store_ewma_dispatch_wait.get(session_id, {})
        return {
            "h3_speed_mult": dict(self._h3_speed_mult.get(session_id, {})),
            "store_ewma_residual": {str(k): float(v) for k, v in residuals.items()},
            "store_ewma_err": {str(k): float(v) for k, v in residuals.items()},
            "store_ewma_count": {str(k): int(v) for k, v in counts.items()},
            "store_ewma_dispatch_wait": {str(k): float(v) for k, v in waits.items()},
            "h3_handover_residual": dict(self._h3_handover_residual.get(session_id, {})),
        }

    def load_runtime_telemetry(
        self, session_id: str, telemetry: Dict[str, Any]
    ) -> None:
        """Hydrate per-session online runtime telemetry dicts from StateStore payload."""
        if not telemetry:
            return
        raw_h3 = telemetry.get("h3_speed_mult") or telemetry.get("_h3_speed_mult")
        if isinstance(raw_h3, dict):
            self._h3_speed_mult[session_id] = {
                str(k): float(v) for k, v in raw_h3.items()
            }
        raw_res = (
            telemetry.get("store_ewma_residual")
            or telemetry.get("store_ewma_err")
            or telemetry.get("_store_ewma_err")
        )
        if isinstance(raw_res, dict):
            self._store_ewma_residual[session_id] = {
                int(k): float(v) for k, v in raw_res.items()
            }
        raw_cnt = telemetry.get("store_ewma_count") or telemetry.get("_store_ewma_count")
        if isinstance(raw_cnt, dict):
            self._store_ewma_count[session_id] = {
                int(k): max(0, int(v)) for k, v in raw_cnt.items()
            }
        raw_wait = telemetry.get("store_ewma_dispatch_wait")
        if isinstance(raw_wait, dict):
            self._store_ewma_dispatch_wait[session_id] = {
                int(k): float(v) for k, v in raw_wait.items()
            }
        raw_handover = telemetry.get("h3_handover_residual")
        if isinstance(raw_handover, dict):
            self._h3_handover_residual[session_id] = {
                str(k): float(v) for k, v in raw_handover.items()
            }

    async def persist_runtime_telemetry(
        self,
        state_store: StateStore,
        session_id: str,
        tenant_id: Optional[str] = None,
    ) -> None:
        """Persist session online runtime telemetry dicts into the configured StateStore."""
        await state_store.set_engine_runtime_telemetry(
            session_id,
            self.export_runtime_telemetry(session_id),
            tenant_id=tenant_id or self.tenant_id,
        )

    async def hydrate_runtime_telemetry(
        self,
        state_store: StateStore,
        session_id: str,
        tenant_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Load session online runtime telemetry dicts from StateStore into engine memory."""
        telemetry = await state_store.get_engine_runtime_telemetry(
            session_id, tenant_id=tenant_id or self.tenant_id
        )
        if telemetry:
            self.load_runtime_telemetry(session_id, telemetry)
        return telemetry

    def get_peak_windows(self) -> Tuple[Tuple[float, float], ...]:
        """Return configured simulation-minute peak windows as immutable (start, end) pairs."""
        return self._peak_windows

    def is_peak_sim_min(self, sim_min: float) -> bool:
        """Return True if sim_min falls inside any configured peak window (inclusive)."""
        val = float(sim_min)
        return any(start <= val <= end for start, end in self._peak_windows)

    def get_observed_h3_speeds(self, session_id: str) -> Dict[str, float]:
        """Return live EWMA H3 observed speed multipliers for session_id."""
        return dict(self._h3_speed_mult.get(session_id, {}))

    def get_store_residuals(self, session_id: str) -> Dict[int, float]:
        """Return live EWMA ETA residuals (min) per store for session_id."""
        return dict(self._store_ewma_residual.get(session_id, {}))

    def record_rider_telemetry(
        self,
        session_id: str,
        rider_id: int,
        lat: float,
        lon: float,
        speed_kmh: float,
        sim_min: float,
        is_raining: bool = False,
        h3_cell: Optional[str] = None,
        baseline_speed_kmh: Optional[float] = None,
        alpha: float = 0.25,
    ) -> Dict[str, float]:
        """Update live H3 observed speed multiplier EWMA from rider GPS telemetry."""
        _ = (rider_id, sim_min)  # Retained for telemetry call-site clarity & auditing
        cell = h3_cell or latlng_to_cell(lat, lon)
        cell_map = self._h3_speed_mult.setdefault(session_id, {})
        if speed_kmh > 0.5:
            nominal = (
                float(baseline_speed_kmh)
                if baseline_speed_kmh is not None and baseline_speed_kmh > 1.0
                else (
                    self.tenant_config.operating_speed_rain_kmh
                    if is_raining
                    else self.tenant_config.operating_speed_dry_kmh
                )
            )
            obs_mult = max(0.25, min(1.25, float(speed_kmh) / nominal))
            prev = cell_map.get(cell, 1.0)
            cell_map[cell] = round((1.0 - alpha) * prev + alpha * obs_mult, 4)
        return dict(cell_map)

    def record_delivery_residual(
        self,
        session_id: str,
        store_id: int,
        predicted_eta_min: float,
        actual_deliv_min: float,
        dispatch_wait_min: Optional[float] = None,
        h3_cell: Optional[str] = None,
        actual_handover_min: Optional[float] = None,
        expected_handover_min: float = 1.2,
        alpha: float = 0.20,
    ) -> float:
        """Update online per-store EWMA ETA residual (and optional H3 handover residual)."""
        err = max(-8.0, min(12.0, float(actual_deliv_min) - float(predicted_eta_min)))
        store_map = self._store_ewma_residual.setdefault(session_id, {})
        prev = store_map.get(store_id, 0.0)
        updated = round((1.0 - alpha) * prev + alpha * err, 4)
        store_map[store_id] = updated
        count_map = self._store_ewma_count.setdefault(session_id, {})
        count_map[store_id] = count_map.get(store_id, 0) + 1

        if dispatch_wait_min is not None:
            wait_map = self._store_ewma_dispatch_wait.setdefault(session_id, {})
            prev_wait = wait_map.get(store_id, max(0.0, float(dispatch_wait_min)))
            wait_map[store_id] = round(
                (1.0 - alpha) * prev_wait + alpha * max(0.0, float(dispatch_wait_min)), 4
            )

        if h3_cell and actual_handover_min is not None:
            extra = max(0.0, float(actual_handover_min) - float(expected_handover_min))
            h3_map = self._h3_handover_residual.setdefault(session_id, {})
            prev_h = h3_map.get(h3_cell, 0.0)
            h3_map[h3_cell] = round((1.0 - alpha) * prev_h + alpha * extra, 4)

        return updated

    def _compute_fleet_and_backlog(
        self, snapshot: WorldSnapshot, active_obs: Sequence[ActiveObstacle]
    ) -> Tuple[float, float]:
        """Compute (fleet_utilization, backlog_min) from snapshot riders & active orders."""
        undelivered = [
            o
            for o in snapshot.active_orders
            if o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
        ]
        active_riders = [
            r
            for r in snapshot.riders
            if r.status != RiderStatus.OFF_SHIFT and not r.dropped_for_rain
        ]
        working_riders = [
            r
            for r in active_riders
            if r.status
            in (
                RiderStatus.APPROACHING_STORE,
                RiderStatus.DELIVERING_SINGLE,
                RiderStatus.DELIVERING_BATCH,
            )
        ]

        if not active_riders:
            fleet_util = 1.0 if undelivered else 0.0
        else:
            fleet_util = len(working_riders) / len(active_riders)

        # Factor active FLEET_SHORTAGE obstacle pressure when riders haven't yet flipped status
        for obs in active_obs:
            if obs.obstacle_type == ObstacleType.FLEET_SHORTAGE:
                drop_pct = float((obs.params or {}).get("dropout_pct", 0.0))
                if drop_pct >= 45.0 and len(undelivered) > max(1, len(active_riders)) * 1.5:
                    fleet_util = max(fleet_util, min(1.0, fleet_util + drop_pct / 200.0))

        max_age_min = max(
            (max(0.0, snapshot.sim_min - o.placed_min) for o in undelivered),
            default=0.0,
        )
        if undelivered and active_riders:
            # Approximate drain time if orders exceed immediate fleet capacity
            est_drain_min = len(undelivered) / max(0.5, len(active_riders) * 0.35)
        elif undelivered:
            est_drain_min = 25.0
        else:
            est_drain_min = 0.0

        backlog_min = max(max_age_min, est_drain_min)
        return (fleet_util, backlog_min)

    def evaluate_regime(self, snapshot: WorldSnapshot) -> OperationalRegime:
        """Evaluate the 6-state OperationalRegime from current snapshot & active obstacles."""
        active_obs = _active_obstacles_at(snapshot.active_obstacles, snapshot.sim_min)
        fleet_util, backlog_min = self._compute_fleet_and_backlog(snapshot, active_obs)

        if fleet_util > 0.92 or backlog_min > 20.0:
            return OperationalRegime.CRISIS_OVERLOAD

        is_raining, _ = _compute_weather_state(snapshot, active_obs)
        has_stockout = any(
            s.stockout_active or s.shutdown_active for s in snapshot.stores
        ) or any(
            o.obstacle_type in (ObstacleType.SKU_STOCKOUT, ObstacleType.STORE_PICKER_OUTAGE)
            for o in active_obs
        )

        if is_raining and has_stockout:
            return OperationalRegime.RAIN_AND_STOCKOUT
        if is_raining:
            return OperationalRegime.RAIN_SURGE
        if has_stockout:
            return OperationalRegime.STOCKOUT_ALERT

        undelivered_count = sum(
            1
            for o in snapshot.active_orders
            if o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
        )
        is_peak = (
            undelivered_count >= 25
            or fleet_util >= 0.72
            or any(s.picker_utilization >= 0.75 for s in snapshot.stores)
            or any(
                o.obstacle_type in (ObstacleType.FLASH_DEMAND_SURGE, ObstacleType.FLEET_SHORTAGE)
                for o in active_obs
            )
            or self.is_peak_sim_min(snapshot.sim_min)
        )
        if is_peak:
            return OperationalRegime.PEAK_SURGE
        return OperationalRegime.NORMAL

    def compute_adaptation_params(
        self, snapshot: WorldSnapshot, overrides: Optional[Dict[str, Any]] = None
    ) -> RegimeAdaptationParams:
        """Compute regime- and obstacle-driven operational tuning while preserving safety caps."""
        active_obs = _active_obstacles_at(snapshot.active_obstacles, snapshot.sim_min)
        is_raining, rain_cap = _compute_weather_state(snapshot, active_obs)
        fleet_util, backlog_min = self._compute_fleet_and_backlog(snapshot, active_obs)
        regime = self.evaluate_regime(snapshot)

        hard_batch_cap = self.tenant_config.max_batch_cap(is_raining)
        if is_raining and rain_cap is not None:
            rain_cap = min(rain_cap, self.tenant_config.max_speed_rain_kmh)
        max_batch_cap = hard_batch_cap
        jit_lookahead_min = 1.25
        enroute_lookahead_min = 3.2
        batch_synergy_bonus = 8.5 if is_raining else 6.5
        flex_nudge_credit_inr = self.tenant_config.flex_nudge_credit
        flex_nudge_extra_min = 6

        has_fleet_shortage = snapshot.fleet_drop_active or any(
            o.obstacle_type == ObstacleType.FLEET_SHORTAGE for o in active_obs
        )
        if has_fleet_shortage:
            # Widen deferred commitment (45s->120s), push k=3/k=2, widen en-route lookahead, escalate nudge
            jit_lookahead_min = 2.0
            enroute_lookahead_min = 4.0
            batch_synergy_bonus = 12.0 if is_raining else 10.5
            flex_nudge_credit_inr = 18.0

        if regime == OperationalRegime.CRISIS_OVERLOAD:
            jit_lookahead_min = max(jit_lookahead_min, 2.0)
            enroute_lookahead_min = max(enroute_lookahead_min, 4.0)
            batch_synergy_bonus = max(batch_synergy_bonus, 12.0 if is_raining else 10.5)
            flex_nudge_credit_inr = 20.0 if (has_fleet_shortage or backlog_min > 30.0) else 16.0
            flex_nudge_extra_min = 10
        elif regime in (OperationalRegime.RAIN_SURGE, OperationalRegime.RAIN_AND_STOCKOUT):
            flex_nudge_credit_inr = max(flex_nudge_credit_inr, 12.0)

        severe_overload = fleet_util >= 0.88 or backlog_min >= 15.0
        flex_nudge_eligible = (
            is_raining
            or regime == OperationalRegime.CRISIS_OVERLOAD
            or has_fleet_shortage
            or severe_overload
        )

        if overrides:
            if overrides.get("max_batch_override") is not None:
                req_cap = int(overrides["max_batch_override"])
                # Safety guardrail: never exceed rain cap (2) in rain or dry cap (3) in dry
                max_batch_cap = max(1, min(hard_batch_cap, req_cap))
            if overrides.get("nudge_credit_inr") is not None:
                flex_nudge_credit_inr = max(0.0, float(overrides["nudge_credit_inr"]))
                if flex_nudge_credit_inr <= 0.0:
                    flex_nudge_eligible = False

        return RegimeAdaptationParams(
            regime=regime,
            is_raining=is_raining,
            rain_speed_cap_kmh=rain_cap,
            max_batch_cap=max_batch_cap,
            jit_lookahead_min=jit_lookahead_min,
            enroute_lookahead_min=enroute_lookahead_min,
            batch_synergy_bonus=batch_synergy_bonus,
            flex_nudge_credit_inr=flex_nudge_credit_inr,
            flex_nudge_extra_min=flex_nudge_extra_min,
            bulky_throttle_active=(regime == OperationalRegime.CRISIS_OVERLOAD),
            fleet_utilization=round(fleet_util, 4),
            backlog_min=round(backlog_min, 2),
            flex_nudge_eligible=flex_nudge_eligible,
        )

    def _enrich_snapshot(
        self, snapshot: WorldSnapshot, params: RegimeAdaptationParams
    ) -> WorldSnapshot:
        """Return working WorldSnapshot enriched with learned EWMA maps & active obstacles."""
        sid = snapshot.session_id
        merged_h3_speed = dict(self._h3_speed_mult.get(sid, {}))
        merged_h3_speed.update(snapshot.h3_observed_speed_mult)

        # Incorporate explicit ROAD_WATERLOGGING obstacles into observed H3 speed map
        active_obs = _active_obstacles_at(snapshot.active_obstacles, snapshot.sim_min)
        nominal_dry = OPERATING_SPEED_DRY_KMH
        for obs in active_obs:
            if obs.obstacle_type == ObstacleType.ROAD_WATERLOGGING:
                cap = float((obs.params or {}).get("speed_cap_kmh", 7.0))
                waterlog_mult = max(0.25, min(1.0, cap / nominal_dry))
                for cell in (obs.params or {}).get("h3_cells", []):
                    prev = merged_h3_speed.get(cell, 1.0)
                    merged_h3_speed[cell] = min(prev, waterlog_mult)

        merged_handover = dict(self._h3_handover_residual.get(sid, {}))
        merged_handover.update(snapshot.h3_handover_residual_min)
        for obs in active_obs:
            if obs.obstacle_type == ObstacleType.GATE_GRIDLOCK:
                extra = float((obs.params or {}).get("extra_handover_min", 2.5)) * max(
                    0.25, obs.severity
                )
                for cell in (obs.params or {}).get("h3_cells", []):
                    merged_handover[cell] = max(merged_handover.get(cell, 0.0), extra)

        stores = list(snapshot.stores) if snapshot.stores else self._default_stores_for_profile()
        res_map = self._store_ewma_residual.get(sid, {})
        wait_map = self._store_ewma_dispatch_wait.get(sid, {})
        updated_stores: List[DarkStoreState] = []
        for store in stores:
            updates: Dict[str, Any] = {}
            if store.ewma_residual_min == 0.0 and store.store_id in res_map:
                updates["ewma_residual_min"] = res_map[store.store_id]
            if store.ewma_dispatch_wait_min == 0.0 and store.store_id in wait_map:
                updates["ewma_dispatch_wait_min"] = wait_map[store.store_id]
            updated_stores.append(store.model_copy(update=updates) if updates else store)

        return snapshot.model_copy(
            update={
                "regime": params.regime,
                "is_raining": params.is_raining,
                "rain_speed_cap_kmh": params.rain_speed_cap_kmh,
                "fleet_drop_active": snapshot.fleet_drop_active
                or any(o.obstacle_type == ObstacleType.FLEET_SHORTAGE for o in active_obs),
                "stores": updated_stores,
                "h3_observed_speed_mult": merged_h3_speed,
                "h3_handover_residual_min": merged_handover,
            }
        )

    def route_order(
        self,
        order: OrderEvent,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
    ) -> StoreSelectionResult:
        """Select optimal dark store with 2.5m/2.5km hysteresis, 4.0km failover, and scarcity."""
        params = self.compute_adaptation_params(snapshot)
        working = self._enrich_snapshot(snapshot, params)
        road_speed = (
            params.rain_speed_cap_kmh
            if (params.is_raining and params.rain_speed_cap_kmh is not None)
            else self.tenant_config.operating_speed_dry_kmh
        )
        return self.store_router.select_store(
            order=order,
            stores=working.stores,
            sku_stocks=sku_stocks,
            active_obstacles=working.active_obstacles,
            regime=params.regime,
            road_speed_kmh=road_speed,
            sim_min=working.sim_min,
        )

    def quote_checkout_with_details(
        self,
        order: OrderEvent,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
        overrides: Optional[Dict[str, Any]] = None,
        use_routing_provider: bool = False,
    ) -> CheckoutQuoteDetails:
        """Compute full checkout quote including DecomposedETA, store selection, and flex nudge."""
        params = self.compute_adaptation_params(snapshot, overrides=overrides)
        working = self._enrich_snapshot(snapshot, params)
        road_speed = (
            params.rain_speed_cap_kmh
            if (params.is_raining and params.rain_speed_cap_kmh is not None)
            else self.tenant_config.operating_speed_dry_kmh
        )
        routing = self.store_router.select_store(
            order=order,
            stores=working.stores,
            sku_stocks=sku_stocks,
            active_obstacles=working.active_obstacles,
            regime=params.regime,
            road_speed_kmh=road_speed,
            sim_min=working.sim_min,
        )
        target_id = routing.store_id if routing.store_id >= 0 else order.nearest_store_id
        store = _resolve_store_for_id(target_id, working.stores)

        dist_override: Optional[float] = None
        if use_routing_provider and self.routing_provider is not None:
            o_lat, o_lon = (
                (order.lat, order.lon)
                if (order.lat is not None and order.lon is not None)
                else local_km_to_latlon(order.x_km, order.z_km)
            )
            dist_override = self.routing_provider.get_route_distance_km_sync(
                (store.lat, store.lon), (o_lat, o_lon)
            )
            used_fallback = bool(getattr(self.routing_provider, "last_used_fallback", True))
            self.last_routing_mode = (
                f"haversine_{self.detour_factor:.2f}x" if used_fallback else "osrm"
            )
        else:
            self.last_routing_mode = f"haversine_{self.detour_factor:.2f}x"

        eta = self.eta_estimator.estimate_eta(
            order=order,
            store=store,
            snapshot=working,
            routing_result=routing,
            road_distance_km_override=dist_override,
        )
        # During dry shortages/overload, only offer flex credits on orders actually
        # facing SLA breach risk (avoid paying ₹18-₹20 for 3-9 min orders).
        order_at_sla_risk = params.is_raining or (
            eta.total_min >= float(order.promised_sla_min)
        )
        nudge_allowed = bool(
            eta.flex_nudge_available
            and params.flex_nudge_eligible
            and order_at_sla_risk
            and params.flex_nudge_credit_inr > 0.0
        )
        if eta.flex_nudge_available != nudge_allowed:
            eta = eta.model_copy(update={"flex_nudge_available": nudge_allowed})
        nudge_credit = params.flex_nudge_credit_inr if nudge_allowed else 0.0
        nudge_extra = params.flex_nudge_extra_min if nudge_allowed else 0

        return CheckoutQuoteDetails(
            eta=eta,
            routing=routing,
            regime=params.regime,
            flex_nudge_credit_inr=nudge_credit,
            flex_nudge_extra_min=nudge_extra,
            substitutions_applied=dict(routing.substitutions_applied),
        )

    def quote_checkout(
        self,
        order: OrderEvent,
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
        overrides: Optional[Dict[str, Any]] = None,
        use_routing_provider: bool = False,
    ) -> DecomposedETA:
        """Compute queue-aware DecomposedETA for checkout within < 50 ms budget."""
        return self.quote_checkout_with_details(
            order=order,
            snapshot=snapshot,
            sku_stocks=sku_stocks,
            overrides=overrides,
            use_routing_provider=use_routing_provider,
        ).eta

    def handle_rider_incident(
        self,
        incident_rider: RiderState,
        affected_orders: List[OrderEvent],
        snapshot: WorldSnapshot,
        sku_stocks: Optional[Dict[int, Dict[str, int]]] = None,
    ) -> List[RescueCommand]:
        """Trigger immediate pre-pickup requeue or post-pickup mid-trip rescue / express repick."""
        params = self.compute_adaptation_params(snapshot)
        working = self._enrich_snapshot(snapshot, params)
        self.rescue_handler.enroute_lookahead_min = params.enroute_lookahead_min
        return self.rescue_handler.on_rider_incident(
            incident_rider=incident_rider,
            affected_orders=affected_orders,
            snapshot=working,
            sku_stocks=sku_stocks,
        )

    def _solve_baseline_kill_switch(
        self, working: WorldSnapshot, pick_priorities: Dict[int, List[int]]
    ) -> DispatchPlan:
        """Safe 1:1 FIFO nearest-rider fallback when operator kill_switch is active."""
        t0 = time.perf_counter()
        eligible = self.batch_solver.filter_eligible_orders(
            working.active_orders, working.sim_min, jit_lookahead_min=0.0
        )
        eligible.sort(key=lambda o: (o.placed_min, o.order_id))

        lookahead_cap = min(
            TRIP_SAFETY_LOOKAHEAD_CAP_MIN, self.tenant_config.trip_safety_lookahead_cap_min
        )
        idle_riders = [
            r
            for r in working.riders
            if r.status == RiderStatus.IDLE
            and not r.dropped_for_rain
            and r.consec_work_min < lookahead_cap
        ]
        used_riders: set[int] = set()
        assignments: List[BatchAssignment] = []
        deferred: List[int] = []
        stores = working.stores or self._default_stores_for_profile()
        base_speed = (
            working.rain_speed_cap_kmh
            if (working.is_raining and working.rain_speed_cap_kmh is not None)
            else self.tenant_config.operating_speed_dry_kmh
        )

        for order in eligible:
            sid = (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            store = _resolve_store_for_id(sid, stores)
            drop_km = road_distance_km(
                store.x_km, store.z_km, order.x_km, order.z_km, self.detour_factor
            )
            best_rider: Optional[RiderState] = None
            best_app_km = float("inf")
            best_trip = 0.0

            for rider in idle_riders:
                if rider.rider_id in used_riders:
                    continue
                app_km = road_distance_km(
                    rider.x_km, rider.z_km, store.x_km, store.z_km, self.detour_factor
                )
                trip_min = ((app_km + drop_km) / max(4.0, base_speed)) * 60.0 + order.handover_min + 0.45
                if rider.consec_work_min + trip_min > lookahead_cap:
                    continue
                if app_km < best_app_km:
                    best_app_km = app_km
                    best_rider = rider
                    best_trip = trip_min

            if best_rider is not None:
                used_riders.add(best_rider.rider_id)
                assignments.append(
                    BatchAssignment(
                        rider_id=best_rider.rider_id,
                        store_id=store.store_id,
                        order_ids=[order.order_id],
                        route_stop_order_ids=[order.order_id],
                        estimated_trip_min=round(best_trip, 3),
                        dispatch_cost=round(best_app_km + drop_km, 4),
                        is_enroute_lookahead=False,
                    )
                )
            else:
                deferred.append(order.order_id)

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return DispatchPlan(
            session_id=working.session_id,
            sim_min=working.sim_min,
            regime=working.regime,
            assignments=assignments,
            deferred_order_ids=deferred,
            pick_priorities=pick_priorities,
            rescue_commands=[],
            reposition_commands=[],
            solver_backend="BASELINE_KILL_SWITCH",
            solver_latency_ms=round(elapsed_ms, 3),
            max_batch_cap=1,
            warnings=["kill_switch_active: reverted to 1:1 FIFO baseline dispatch"],
        )

    def solve_tick(
        self,
        snapshot: WorldSnapshot,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> DispatchPlan:
        """Run one 15-second rolling-horizon PULSE optimization tick."""
        params = self.compute_adaptation_params(snapshot, overrides=overrides)
        working = self._enrich_snapshot(snapshot, params)

        # 1. Prioritize dark-store pick queues (JIT pick-dispatch sync)
        pick_priorities: Dict[int, List[int]] = {}
        for store in working.stores:
            prioritized = self.jit_picker.prioritize_pick_queue_ids(
                store_id=store.store_id,
                orders=working.active_orders,
                sim_min=working.sim_min,
                store_state=store,
            )
            if prioritized:
                pick_priorities[store.store_id] = prioritized

        # 2. Check operator kill-switch override
        if overrides and bool(
            overrides.get("kill_switch") or overrides.get("kill_switch_to_baseline")
        ):
            return self._solve_baseline_kill_switch(working, pick_priorities)

        # 3. Handle any broken-down riders still carrying active orders
        rescue_commands: List[RescueCommand] = []
        orders_by_id = {o.order_id: o for o in working.active_orders}
        for rider in working.riders:
            if rider.status == RiderStatus.BROKEN_DOWN and rider.assigned_order_ids:
                affected = [
                    orders_by_id[oid]
                    for oid in rider.assigned_order_ids
                    if oid in orders_by_id
                    and orders_by_id[oid].status
                    not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
                ]
                if affected:
                    rescue_commands.extend(
                        self.handle_rider_incident(rider, affected, working)
                    )

        # 4. Solve joint micro-batch selection & rider assignment (OR-Tools HiGHS MILP)
        assignments, deferred_ids, solver_backend, solver_latency_ms = self.batch_solver.solve(
            snapshot=working,
            max_batch_cap=params.max_batch_cap,
            enroute_lookahead_min=params.enroute_lookahead_min,
            jit_lookahead_min=params.jit_lookahead_min,
            batch_synergy_bonus=params.batch_synergy_bonus,
        )

        # 5. Proactive H3 Res-8 demand forecasting & rider repositioning LP
        force_rebalance = bool(overrides and overrides.get("force_rebalance"))
        disable_rebalance = bool(overrides and overrides.get("disable_rebalance"))
        if (self.enable_repositioning and not disable_rebalance) or force_rebalance:
            repo = self._session_repositioner(working.session_id)
            reposition_commands: List[RepositionCommand] = repo.reposition(
                working, force=force_rebalance
            )
        else:
            reposition_commands = []

        warnings: List[str] = []
        if params.regime == OperationalRegime.CRISIS_OVERLOAD:
            warnings.append(
                f"CRISIS_OVERLOAD: catchment=4.0km, bulky_throttled=True, "
                f"flex_nudge=INR {params.flex_nudge_credit_inr:.0f}, "
                f"util={params.fleet_utilization:.2f}, backlog={params.backlog_min:.1f}m"
            )
        if params.is_raining:
            cap_val = params.rain_speed_cap_kmh or OPERATING_SPEED_RAIN_KMH
            warnings.append(
                f"RAIN_SAFETY_CAP: speed<={cap_val:.1f}km/h (legal<={MAX_SPEED_RAIN_KMH:.1f}), "
                f"max_batch={params.max_batch_cap}"
            )

        return DispatchPlan(
            session_id=working.session_id,
            sim_min=working.sim_min,
            regime=params.regime,
            assignments=assignments,
            deferred_order_ids=deferred_ids,
            pick_priorities=pick_priorities,
            rescue_commands=rescue_commands,
            reposition_commands=reposition_commands,
            solver_backend=solver_backend,
            solver_latency_ms=round(solver_latency_ms, 3),
            max_batch_cap=params.max_batch_cap,
            warnings=warnings,
        )
