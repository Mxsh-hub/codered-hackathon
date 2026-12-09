"""Verification tests for StochasticFluctuationField, CRN isolation, and online EWMA ETA adaptation."""

from __future__ import annotations

import statistics

import pytest

from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.config import MANDATORY_BREAK_MIN, OPERATING_SPEED_DRY_KMH, ROAD_DETOUR_FACTOR
from engine.shared.contracts import DarkStoreState, OrderEvent, RuntimeMode, WorldSnapshot
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    cluster_h3_grid,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)
from engine.world.fluctuations import (
    OU_CONGESTION_MAX,
    OU_CONGESTION_MIN,
    StochasticFluctuationField,
)


def _canonical_stores() -> list[DarkStoreState]:
    """Build initial DarkStoreState list from canonical Bengaluru stores."""
    return [
        DarkStoreState(
            store_id=s.store_id,
            code=s.code,
            name=s.name,
            zone=s.zone,
            x_km=s.x_km,
            z_km=s.z_km,
            lat=s.lat,
            lon=s.lon,
            h3_cell=s.h3_cell,
        )
        for s in BENGALURU_DARK_STORES
    ]


def test_hawkes_and_ou_reproducibility_under_fixed_seed() -> None:
    """Hawkes demand bursts and OU H3 traffic drift reproduce identically under fixed seed."""
    cells = cluster_h3_grid()
    f1 = StochasticFluctuationField(h3_cells=cells, seed=2026)
    f2 = StochasticFluctuationField(h3_cells=cells, seed=2026)

    target_cell = cells[0]
    assert f1.demand_multiplier_for_cell(target_cell) == 1.0

    # Trigger Hawkes self-excitation burst
    for _ in range(5):
        e1 = f1.record_order_arrival(target_cell)
        e2 = f2.record_order_arrival(target_cell)
        assert e1 == pytest.approx(e2)
    assert f1.demand_multiplier_for_cell(target_cell) > 1.3

    # Step OU traffic & Hawkes decay across 20 minutes
    for m in range(20):
        ou1 = f1.step_minute(tod_min=float(660 + m))
        ou2 = f2.step_minute(tod_min=float(660 + m))
        assert ou1 == ou2
        assert all(OU_CONGESTION_MIN <= v <= OU_CONGESTION_MAX for v in ou1.values())

        cell = cells[m % len(cells)]
        assert f1.sample_minute_arrivals(2.5, h3_cell=cell) == f2.sample_minute_arrivals(
            2.5, h3_cell=cell
        )
        assert f1.sample_noisy_gps_speed(22.0) == f2.sample_noisy_gps_speed(22.0)

    # Without new arrivals, Hawkes excitement decays back down
    assert f1.demand_multiplier_for_cell(target_cell) < 1.15


def test_crn_four_stream_isolation() -> None:
    """Verify rng_obstacles never perturbs rng_demand, rng_traffic, or rng_ops (and streams isolate)."""
    cells = cluster_h3_grid()
    f1 = StochasticFluctuationField(h3_cells=cells, seed=777)
    f2 = StochasticFluctuationField(h3_cells=cells, seed=777)

    # Heavily advance rng_obstacles on f2 only
    dropped = f2.sample_obstacle_dropout_ids(list(range(1, 101)), dropout_pct=40.0)
    broken = f2.sample_obstacle_breakdown_riders(list(range(1, 101)), count=5)
    assert len(dropped) == 40
    assert len(broken) == 5

    for m in range(12):
        assert f1.step_minute(tod_min=float(420 + m)) == f2.step_minute(
            tod_min=float(420 + m)
        )
        assert f1.sample_noisy_gps_speed(21.5) == f2.sample_noisy_gps_speed(21.5)
        assert f1.sample_minute_arrivals(2.2, h3_cell=cells[0]) == f2.sample_minute_arrivals(
            2.2, h3_cell=cells[0]
        )
        assert f1.sample_basket_order_profile(0, tod_min=float(420 + m)) == (
            f2.sample_basket_order_profile(0, tod_min=float(420 + m))
        )
        assert f1.sample_pick_duration_min(4, tod_min=float(420 + m)) == (
            f2.sample_pick_duration_min(4, tod_min=float(420 + m))
        )
        assert f1.sample_handover_min(is_gated_society=True) == (
            f2.sample_handover_min(is_gated_society=True)
        )
        assert f1.sample_restock_arrival_min(420.0) == f2.sample_restock_arrival_min(420.0)
        assert f1.sample_rider_login_jitter_min(8.0) == f2.sample_rider_login_jitter_min(8.0)
        assert f1.sample_stochastic_break_min(MANDATORY_BREAK_MIN) == (
            f2.sample_stochastic_break_min(MANDATORY_BREAK_MIN)
        )

    # Extra rng_demand draws on f2 must not perturb rng_traffic or rng_ops
    for _ in range(10):
        f2.sample_correlated_basket(item_count=5, tod_min=500.0)
    assert f1.step_minute(tod_min=500.0) == f2.step_minute(tod_min=500.0)
    assert f1.sample_pick_duration_min(3, tod_min=500.0) == f2.sample_pick_duration_min(
        3, tod_min=500.0
    )


def test_online_ewma_and_h3_telemetry_adaptation_under_ou_speed_drift() -> None:
    """Online EWMA + H3 speed telemetry keeps PulseCoreEngine ETA MAE < 2.0 min under OU drift."""
    cells = cluster_h3_grid()
    field = StochasticFluctuationField(
        h3_cells=cells,
        seed=2028,
        ou_theta=0.30,
        ou_sigma=0.04,
    )
    engine = PulseCoreEngine()
    session_id = "stochastic-ewma-test"
    stores = _canonical_stores()
    store0 = stores[0]

    order_x = store0.x_km + 1.8
    order_z = store0.z_km + 1.2
    order_lat, order_lon = local_km_to_latlon(order_x, order_z)
    order_h3 = local_km_to_h3(order_x, order_z)
    dist_km = road_distance_km(store0.x_km, store0.z_km, order_x, order_z, ROAD_DETOUR_FACTOR)

    adapted_errors: list[float] = []
    unadapted_errors: list[float] = []

    # Simulate 30 minutes of persistent OU traffic slowdown (base_congestion=0.55)
    for m in range(30):
        sim_min = float(m)
        field.step_minute(tod_min=660.0 + sim_min, base_congestion=0.55)

        true_store_mult = field.congestion_for_cell(store0.h3_cell)
        true_order_mult = field.congestion_for_cell(order_h3)
        true_mult = 0.5 * (true_store_mult + true_order_mult)
        true_speed_kmh = max(4.0, OPERATING_SPEED_DRY_KMH * true_mult)

        pick_min = field.sample_pick_duration_min(item_count=3, tod_min=660.0 + sim_min)
        handover_min = field.sample_handover_min(is_gated_society=False)
        transit_min = (dist_km / true_speed_kmh) * 60.0
        actual_deliv_min = pick_min + 0.45 + transit_min + handover_min

        order = OrderEvent(
            order_id=1000 + m,
            placed_min=sim_min,
            x_km=order_x,
            z_km=order_z,
            lat=order_lat,
            lon=order_lon,
            h3_cell=order_h3,
            nearest_store_id=store0.store_id,
            item_count=3,
            base_pick_min=1.2,
            handover_min=0.8,
            promised_sla_min=10.0,
        )
        snapshot = WorldSnapshot(
            session_id=session_id,
            runtime_mode=RuntimeMode.LIVE,
            sim_min=sim_min,
            stores=stores,
        )

        # Unadapted baseline quote (fresh session with no telemetry/EWMA history)
        unadapted_eta = engine.quote_checkout(
            order, snapshot.model_copy(update={"session_id": "unadapted-baseline"})
        )
        # Adapted quote using accumulated H3 speed telemetry + EWMA residual
        adapted_eta = engine.quote_checkout(order, snapshot)

        if m >= 6:
            unadapted_errors.append(abs(actual_deliv_min - unadapted_eta.total_min))
            adapted_errors.append(abs(actual_deliv_min - adapted_eta.total_min))

        # Feed noisy GPS telemetry & delivery residual back into PulseCoreEngine
        noisy_store_speed = field.sample_noisy_gps_speed(
            OPERATING_SPEED_DRY_KMH * true_store_mult
        )
        noisy_order_speed = field.sample_noisy_gps_speed(
            OPERATING_SPEED_DRY_KMH * true_order_mult
        )
        engine.record_rider_telemetry(
            session_id=session_id,
            rider_id=1,
            lat=store0.lat,
            lon=store0.lon,
            speed_kmh=noisy_store_speed,
            sim_min=sim_min,
            h3_cell=store0.h3_cell,
        )
        engine.record_rider_telemetry(
            session_id=session_id,
            rider_id=2,
            lat=order_lat,
            lon=order_lon,
            speed_kmh=noisy_order_speed,
            sim_min=sim_min,
            h3_cell=order_h3,
        )
        engine.record_delivery_residual(
            session_id=session_id,
            store_id=store0.store_id,
            predicted_eta_min=adapted_eta.total_min,
            actual_deliv_min=actual_deliv_min,
            h3_cell=order_h3,
            actual_handover_min=handover_min,
        )

    adapted_mae = statistics.fmean(adapted_errors)
    unadapted_mae = statistics.fmean(unadapted_errors)
    assert adapted_mae < 2.0, f"Adapted ETA MAE {adapted_mae:.3f}m exceeded 2.0m"
    assert adapted_mae < unadapted_mae, (
        f"Expected online adaptation ({adapted_mae:.3f}m) to beat unadapted ({unadapted_mae:.3f}m)"
    )
