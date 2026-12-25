"""Queue-aware decomposed ETA estimator combining Little's Law, H3 speeds, ONNX residual, and conformal CI."""

from __future__ import annotations

from typing import TYPE_CHECKING, List, Optional, Sequence, Tuple

import numpy as np

from engine.eta.infer_onnx import DEFAULT_CALIBRATOR_PATH, OnnxETAModel
from engine.shared.config import (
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
    DarkStoreState,
    DecomposedETA,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    RiderStatus,
    WorldSnapshot,
)
from engine.shared.geo import euclidean_km, local_km_to_h3, road_distance_km

if TYPE_CHECKING:
    from engine.core.store_router import StoreSelectionResult

DEFAULT_SCENARIO_START_HOUR: float = 7.0


def _active_obstacles_at(
    obstacles: Sequence[ActiveObstacle], sim_min: float
) -> List[ActiveObstacle]:
    """Filter obstacles currently active at simulation minute ``sim_min``."""
    active: List[ActiveObstacle] = []
    for obs in obstacles:
        if not obs.active or sim_min < obs.start_min:
            continue
        if obs.end_min is not None and sim_min >= obs.end_min:
            continue
        active.append(obs)
    return active


def _compute_weather_state(
    snapshot: WorldSnapshot, active_obs: Sequence[ActiveObstacle]
) -> Tuple[bool, Optional[float]]:
    """Resolve raining flag and strictly clamped rain speed cap (<= 18.0 km/h)."""
    is_raining = bool(snapshot.is_raining)
    cap: Optional[float] = snapshot.rain_speed_cap_kmh
    if is_raining and cap is None:
        cap = OPERATING_SPEED_RAIN_KMH

    for obs in active_obs:
        if obs.obstacle_type != ObstacleType.WEATHER_STORM:
            continue
        is_raining = True
        params = obs.params or {}
        if params.get("speed_cap_kmh") is not None:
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
    """Return active ROAD_WATERLOGGING speed cap for ``h3_cell`` if affected."""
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
    """Return per-H3 handover residual (min) from observed map and active GATE_GRIDLOCK."""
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


class DecomposedETAEstimator:
    """
    Production decomposed ETA estimator satisfying ``ETAEstimatorProtocol``.

    Combines Little's Law picking & rider-sync queueing stages, H3-observed
    transit physics, GATE_GRIDLOCK handover dwell, ONNX LightGBM residual
    prediction, online per-store EWMA drift correction, and MAPIE split-conformal
    confidence intervals (falling back cleanly when ONNX artifacts are absent).
    """

    def __init__(
        self,
        onnx_model: Optional[OnnxETAModel] = None,
        detour_factor: float = ROAD_DETOUR_FACTOR,
        model_path: str = settings.ONNX_ETA_MODEL_PATH,
        calibrator_path: str = DEFAULT_CALIBRATOR_PATH,
        start_hour: Optional[float] = None,
    ) -> None:
        """Initialize decomposed ETA estimator with optional pre-loaded OnnxETAModel."""
        self.detour_factor = float(detour_factor)
        self.start_hour = (
            DEFAULT_SCENARIO_START_HOUR if start_hour is None else float(start_hour)
        )
        self.onnx_model = (
            onnx_model
            if onnx_model is not None
            else OnnxETAModel(model_path=model_path, calibrator_path=calibrator_path)
        )

    @property
    def is_onnx_loaded(self) -> bool:
        """Return True if the backing ONNX Runtime session is loaded."""
        return self.onnx_model.is_loaded

    @staticmethod
    def _effective_transit_speed_and_mult(
        store: DarkStoreState,
        order_h3: str,
        snapshot: WorldSnapshot,
        active_obs: Sequence[ActiveObstacle],
        is_raining: bool,
        rain_cap: Optional[float],
    ) -> Tuple[float, float]:
        """Compute effective transit speed (km/h) and observed H3 speed multiplier."""
        if is_raining:
            base_speed = rain_cap if rain_cap is not None else OPERATING_SPEED_RAIN_KMH
            legal_cap = MAX_SPEED_RAIN_KMH
        else:
            base_speed = float(
                snapshot.metadata.get("ambient_speed_kmh", OPERATING_SPEED_DRY_KMH)
            )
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
        return max(4.0, min(legal_cap, eff_speed)), float(mult)

    @staticmethod
    def _compute_rider_sync_and_context(
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        active_obs: Sequence[ActiveObstacle],
        transit_speed_kmh: float = OPERATING_SPEED_DRY_KMH,
        is_raining: bool = False,
        pick_pack_min: float = 1.8,
        detour_factor: float = ROAD_DETOUR_FACTOR,
    ) -> Tuple[float, int, bool]:
        """Estimate approach-dwell + backlog-aware rider sync wait and return ``(wait_min, near_riders, fleet_drop)``."""
        has_fleet_shortage = snapshot.fleet_drop_active or any(
            o.obstacle_type == ObstacleType.FLEET_SHORTAGE for o in active_obs
        )
        enroute_horizon = 4.0 if (is_raining or has_fleet_shortage) else 3.2
        speed = max(4.0, float(transit_speed_kmh))
        stores = snapshot.stores or [store]

        near_riders = 0
        assigned_near_riders = 0
        active_fleet_count = 0
        rider_etas_to_store: List[float] = []

        for rider in snapshot.riders:
            if (
                rider.dropped_for_rain
                or rider.status
                in (RiderStatus.OFF_SHIFT, RiderStatus.ON_BREAK, RiderStatus.BROKEN_DOWN)
                or rider.consec_work_min >= TRIP_SAFETY_LOOKAHEAD_CAP_MIN
            ):
                continue
            active_fleet_count += 1
            if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                dist_euc = euclidean_km(rider.x_km, rider.z_km, store.x_km, store.z_km)
                if dist_euc <= 2.6:
                    near_riders += 1
                    nearest_s = min(
                        stores,
                        key=lambda s: euclidean_km(rider.x_km, rider.z_km, s.x_km, s.z_km),
                    )
                    if nearest_s.store_id == store.store_id:
                        assigned_near_riders += 1
                    app_km = road_distance_km(
                        rider.x_km, rider.z_km, store.x_km, store.z_km, detour_factor
                    )
                    rider_etas_to_store.append((app_km / speed) * 60.0 + 0.45)
            elif rider.status in (
                RiderStatus.DELIVERING_SINGLE,
                RiderStatus.DELIVERING_BATCH,
            ):
                rem = rider.busy_until_min - snapshot.sim_min
                if 0.0 <= rem <= enroute_horizon:
                    dist_euc = euclidean_km(
                        rider.next_free_x_km, rider.next_free_z_km, store.x_km, store.z_km
                    )
                    if dist_euc <= 2.6:
                        near_riders += 1
                        nearest_s = min(
                            stores,
                            key=lambda s: euclidean_km(
                                rider.next_free_x_km, rider.next_free_z_km, s.x_km, s.z_km
                            ),
                        )
                        if nearest_s.store_id == store.store_id:
                            assigned_near_riders += 1
                        app_km = road_distance_km(
                            rider.next_free_x_km,
                            rider.next_free_z_km,
                            store.x_km,
                            store.z_km,
                            detour_factor,
                        )
                        rider_etas_to_store.append(rem + (app_km / speed) * 60.0 + 0.45)

        # Estimate expected rider arrival + dwell past order packing time (zero target leak).
        # JIT lookahead overlaps ~1.0-1.25m of pick_pack_min while rider approaches store.
        pack_overlap = min(max(0.0, float(pick_pack_min)) * 0.65, 1.25)
        if rider_etas_to_store:
            rider_etas_to_store.sort()
            k_idx = min(len(rider_etas_to_store) - 1, max(0, store.packed_wait_count // 3))
            est_approach_dwell = max(0.35, rider_etas_to_store[k_idx] - pack_overlap)
        elif not snapshot.riders:
            # No fleet telemetry supplied (e.g. minimal quote snapshots): assume nominal dwell.
            est_approach_dwell = 0.45
        else:
            est_approach_dwell = max(0.45, (1.6 / speed) * 60.0 + 0.45 - pack_overlap)

        pending_dispatch = store.packed_wait_count + 0.35 * (
            store.queue_count + store.picking_count
        )
        # Demand-weighted fleet share avoids collapsing capacity to 0.5x when riders are en-route
        # while still honoring local scarcity in sparse unit-test snapshots.
        num_stores = max(1, len(stores))
        total_pending = sum(
            s.packed_wait_count + 0.35 * (s.queue_count + s.picking_count)
            for s in stores
        )
        if total_pending > 0.0:
            store_share = (0.5 / num_stores) + 0.5 * (pending_dispatch / total_pending)
        else:
            store_share = 1.0 / float(num_stores)
        fleet_share = active_fleet_count * store_share
        effective_rider_pool = max(1.0, float(assigned_near_riders), fleet_share)

        # Speed- and saturation-aware batch cycle throughput (pure queueing physics)
        congestion = min(1.0, pending_dispatch / max(1.0, 2.0 * effective_rider_pool))
        if is_raining:
            eff_batch = 1.15 + 0.75 * congestion  # capped at 2 in rain
        else:
            eff_batch = 1.10 + 1.00 * congestion  # up to 3 in dry surge
        trip_km = 2.0 + 0.55 * (eff_batch - 1.0)
        cycle_min = 0.45 + 0.95 * eff_batch + (trip_km / speed) * 60.0
        throughput_per_min = max(0.25, (effective_rider_pool * eff_batch) / cycle_min)

        local_supply = max(float(assigned_near_riders), 0.5 * float(near_riders))
        unmatched = max(0.0, pending_dispatch - local_supply)
        queue_wait = unmatched / throughput_per_min if unmatched > 0.0 else 0.0
        littles_wait = est_approach_dwell + queue_wait

        if has_fleet_shortage:
            # active_fleet_count already excludes dropped_for_rain riders; apply only a
            # mild residual volatility factor to avoid double-counting the fleet drop.
            littles_wait *= 1.08

        ewma_wait = max(0.0, float(store.ewma_dispatch_wait_min))
        if ewma_wait <= 0.0:
            blended = littles_wait
        elif unmatched >= 4.0:
            # During backlog surge, blend instantaneous Little's Law queue depth with
            # EWMA dispatch wait so transient peak queue spikes do not wildly overshoot.
            if littles_wait > ewma_wait + 4.0:
                blended = 0.60 * littles_wait + 0.40 * ewma_wait
            else:
                blended = 0.78 * littles_wait + 0.22 * ewma_wait
        elif unmatched <= 0.5 and ewma_wait > littles_wait + 2.0:
            # Post-surge clearing: let ETA decay rapidly once the queue drains
            blended = 0.80 * littles_wait + 0.20 * ewma_wait
        else:
            blended = 0.65 * littles_wait + 0.35 * ewma_wait
        return round(min(35.0, max(0.35, blended)), 3), near_riders, has_fleet_shortage

    @staticmethod
    def build_feature_vector(
        *,
        road_dist_km: float,
        transit_speed_kmh: float,
        order: OrderEvent,
        store: DarkStoreState,
        pickers: int,
        pick_backlog: float,
        near_riders: int,
        is_raining: bool,
        fleet_drop_active: bool,
        h3_speed_mult: float,
        gridlock_extra_min: float,
        analytical_base_min: float,
        sim_min: float,
        start_hour: Optional[float] = None,
    ) -> np.ndarray:
        """Assemble exact 16-element float32 feature vector matching ``ETA_FEATURE_NAMES``."""
        effective_start_hour = (
            DEFAULT_SCENARIO_START_HOUR if start_hour is None else float(start_hour)
        )
        hour_of_day = (effective_start_hour + float(sim_min) / 60.0) % 24.0
        return np.array(
            [
                float(road_dist_km),
                float(transit_speed_kmh),
                float(order.item_count),
                float(order.basket_weight_kg),
                1.0 if order.is_gated_society else 0.0,
                float(pickers),
                float(pick_backlog),
                float(store.packed_wait_count),
                float(near_riders),
                float(store.picker_utilization),
                1.0 if is_raining else 0.0,
                1.0 if fleet_drop_active else 0.0,
                float(h3_speed_mult),
                float(gridlock_extra_min),
                float(analytical_base_min),
                float(hour_of_day),
            ],
            dtype=np.float32,
        )

    def estimate_eta(
        self,
        order: OrderEvent,
        store: DarkStoreState,
        snapshot: WorldSnapshot,
        routing_result: Optional[StoreSelectionResult] = None,
        road_distance_km_override: Optional[float] = None,
    ) -> DecomposedETA:
        """Compute decomposed queue-aware ETA with ONNX residual and split-conformal CI."""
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

        # 3. Road transit speed (computed ahead of rider sync so approach time uses live H3 speed)
        dist_km = (
            float(road_distance_km_override)
            if road_distance_km_override is not None
            else road_distance_km(
                store.x_km, store.z_km, order.x_km, order.z_km, self.detour_factor
            )
        )
        transit_speed, h3_mult = self._effective_transit_speed_and_mult(
            store, order_h3, snapshot, active_obs, is_raining, rain_cap
        )

        # 4. Rider sync stage (approach/dwell + non-overlapping Little's Law + EWMA dispatch wait)
        rider_sync_min, near_riders, has_fleet_shortage = (
            self._compute_rider_sync_and_context(
                store,
                snapshot,
                active_obs,
                transit_speed_kmh=transit_speed,
                is_raining=is_raining,
                pick_pack_min=pick_pack_min,
                detour_factor=self.detour_factor,
            )
        )

        # 5. Road transit stage
        transit_min = round((dist_km / transit_speed) * 60.0, 3)

        # 6. Handover stage (base dwell + per-H3 GATE_GRIDLOCK residual)
        gridlock_extra = _gridlock_residual_for_cell(order_h3, snapshot, active_obs)
        handover_min = round(max(0.4, float(order.handover_min) + gridlock_extra), 3)

        analytical_base_min = (
            pick_queue_min
            + pick_pack_min
            + rider_sync_min
            + transit_min
            + handover_min
        )

        # 6. ONNX LightGBM residual + online per-store EWMA drift adjustment
        ml_residual = 0.0
        if self.onnx_model.is_loaded:
            features = self.build_feature_vector(
                road_dist_km=dist_km,
                transit_speed_kmh=transit_speed,
                order=order,
                store=store,
                pickers=pickers,
                pick_backlog=pick_backlog,
                near_riders=near_riders,
                is_raining=is_raining,
                fleet_drop_active=has_fleet_shortage,
                h3_speed_mult=h3_mult,
                gridlock_extra_min=gridlock_extra,
                analytical_base_min=analytical_base_min,
                sim_min=snapshot.sim_min,
                start_hour=self.start_hour,
            )
            ml_residual = self.onnx_model.predict_residual(features)

        ewma_drift = float(store.ewma_residual_min)
        # Mildly damp stale positive post-storm EWMA drift once the store queue has cleared
        if store.packed_wait_count == 0 and store.queue_count <= 2 and ewma_drift > 2.5:
            ewma_drift = 0.65 * ewma_drift
        elif rider_sync_min >= 10.0 and ewma_drift > 1.5:
            # Avoid stacking lagged storm-ramp EWMA drift on top of an already elevated Little's Law queue wait
            ewma_drift = min(1.5, 0.20 * ewma_drift)
        residual_adjust_min = round(
            max(-4.0, min(10.0, ml_residual + ewma_drift)), 3
        )
        total_min = round(max(1.5, analytical_base_min + residual_adjust_min), 2)

        # 7. Calibrated MAPIE split-conformal [low_min, high_min] interval
        half_width = self.onnx_model.conformal_halfwidth(
            regime=snapshot.regime,
            is_raining=is_raining,
            residual_abs=abs(residual_adjust_min),
            gridlock_extra=gridlock_extra,
        )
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
        flex_available = (
            total_min > max(7.5, order.promised_sla_min - 1.5)
            or is_raining
            or snapshot.regime == OperationalRegime.CRISIS_OVERLOAD
            or has_fleet_shortage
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
