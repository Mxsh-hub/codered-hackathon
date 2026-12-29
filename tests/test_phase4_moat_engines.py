"""Unit tests for Phase 4 moat engines: cold-chain, multi-city, Hawkes forecaster, and parameterization."""

from __future__ import annotations

import ast
import copy
import json
import math
from pathlib import Path

import pytest

from engine.core.cold_chain import (
    CHILLED_MAX_TRANSIT_MIN,
    FROZEN_MAX_TRANSIT_MIN,
    ColdChainSkuMeta,
    StorageClass,
    check_thermal_constraint,
    classify_sku_storage,
    compute_fefo_pick_boost,
    prioritize_fefo_pick_queue,
    suggest_near_expiry_bundles,
)
from engine.core.pulse_engine import DEFAULT_PEAK_WINDOWS_SIM_MIN, PulseCoreEngine
from engine.core.shift_forecaster import forecast_store_bursts
from engine.eta.decomposed_eta import (
    DEFAULT_SCENARIO_START_HOUR,
    DecomposedETAEstimator,
)
from engine.shared.city_builder import (
    CITY_PRESETS,
    MultiCityProfileProvider,
    city_config_to_profile,
    list_city_presets,
    parse_custom_stores_csv_or_json,
)
from engine.shared.config import MAX_BATCH_DRY
from engine.shared.contracts import (
    DarkStoreState,
    OperationalRegime,
    OrderEvent,
    WorldSnapshot,
)


# ---------------------------------------------------------------------------
# Cold-Chain, FEFO Prioritization, and Near-Expiry Bundling
# ---------------------------------------------------------------------------
def test_classify_sku_storage_rules() -> None:
    """Verify frozen keyword precedence, category defaults, and non-match fallback."""
    assert classify_sku_storage("Kwality Walls Vanilla Ice Cream", "Desserts") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("Frozen Sweet Corn", "Fruits & Veg") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("Malai Kulfi Stick", "Snacks") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("Dark Chocolate Gelato", "Dairy & Breakfast") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("Safal Green Peas", "Fruits & Veg") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("McCain Crispy Chicken Nuggets", "Instant Meals") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("French Fries Crinkle Cut", "Snacks") == (
        StorageClass.FROZEN_MINUS18C,
        168.0,
    )
    assert classify_sku_storage("Amul Taaza Toned Milk", "Dairy & Breakfast") == (
        StorageClass.CHILLED_4C,
        48.0,
    )
    assert classify_sku_storage("Hybrid Vine Tomatoes", "Fruits & Veg") == (
        StorageClass.CHILLED_4C,
        36.0,
    )
    assert classify_sku_storage("The Health Factory Sourdough", "Bakery") == (
        StorageClass.AMBIENT,
        24.0,
    )
    assert classify_sku_storage("Organic Chickpeas", "Staples") == (
        StorageClass.AMBIENT,
        720.0,
    )


def test_fefo_pick_boost_bounds_and_monotonicity() -> None:
    """FEFO boost must remain within [0.0, 12.0] and increase as shelf life shrinks."""
    for sc in StorageClass:
        for hrs in (-5.0, 0.0, 1.0, 6.0, 12.0, 24.0, 48.0, 168.0, 720.0, 2000.0):
            val = compute_fefo_pick_boost(sc, hrs)
            assert 0.0 <= val <= 12.0

    assert compute_fefo_pick_boost(StorageClass.AMBIENT, 2.0) > compute_fefo_pick_boost(
        StorageClass.AMBIENT, 24.0
    )
    assert compute_fefo_pick_boost(StorageClass.AMBIENT, 24.0) > compute_fefo_pick_boost(
        StorageClass.AMBIENT, 720.0
    )
    assert compute_fefo_pick_boost(
        StorageClass.FROZEN_MINUS18C, 6.0
    ) > compute_fefo_pick_boost(StorageClass.CHILLED_4C, 6.0)
    assert compute_fefo_pick_boost(
        StorageClass.CHILLED_4C, 6.0
    ) > compute_fefo_pick_boost(StorageClass.AMBIENT, 6.0)


def test_thermal_constraint_frozen_cap_and_insulated_override() -> None:
    """Enforce <= 8.0 min uninsulated frozen cap and never relax MAX_BATCH_DRY."""
    ok_frozen = check_thermal_constraint(
        [StorageClass.AMBIENT, StorageClass.FROZEN_MINUS18C], 5.0, insulated_bag=False
    )
    assert ok_frozen.feasible is True
    assert ok_frozen.strictest_storage_class == StorageClass.FROZEN_MINUS18C
    assert ok_frozen.max_transit_min == FROZEN_MAX_TRANSIT_MIN
    assert ok_frozen.recommended_max_batch <= MAX_BATCH_DRY

    tight_frozen = check_thermal_constraint(
        [StorageClass.FROZEN_MINUS18C], 7.0, insulated_bag=False
    )
    assert tight_frozen.feasible is True
    assert tight_frozen.recommended_max_batch == 1
    assert tight_frozen.requires_insulated_bag is True

    violated_frozen = check_thermal_constraint(
        [StorageClass.FROZEN_MINUS18C], 9.5, insulated_bag=False
    )
    assert violated_frozen.feasible is False
    assert violated_frozen.recommended_max_batch == 1
    assert violated_frozen.requires_insulated_bag is True
    assert violated_frozen.violation_reason is not None

    insulated_ok = check_thermal_constraint(
        [StorageClass.FROZEN_MINUS18C], 9.5, insulated_bag=True
    )
    assert insulated_ok.feasible is True
    assert insulated_ok.insulated_bag is True
    assert insulated_ok.recommended_max_batch <= MAX_BATCH_DRY
    assert insulated_ok.recommended_max_batch == 2

    insulated_over = check_thermal_constraint(
        [StorageClass.FROZEN_MINUS18C], 16.0, insulated_bag=True
    )
    assert insulated_over.feasible is False
    assert insulated_over.recommended_max_batch == 1

    chilled_violated = check_thermal_constraint(
        [StorageClass.CHILLED_4C], CHILLED_MAX_TRANSIT_MIN + 2.0, insulated_bag=False
    )
    assert chilled_violated.feasible is False
    assert chilled_violated.recommended_max_batch == 1

    ambient_ok = check_thermal_constraint([], 25.0, insulated_bag=False)
    assert ambient_ok.feasible is True
    assert ambient_ok.strictest_storage_class == StorageClass.AMBIENT
    assert ambient_ok.recommended_max_batch == MAX_BATCH_DRY


def test_prioritize_fefo_pick_queue_accepts_dicts_and_models() -> None:
    """Queue ordering combines JIT slack urgency and FEFO boost without mutating input."""
    items = [
        {
            "order_id": 101,
            "sku_id": "sku-rice",
            "sku_name": "Basmati Rice",
            "category": "Staples",
            "effective_slack_min": 5.0,
            "shelf_life_hours_remaining": 720.0,
        },
        ColdChainSkuMeta(
            sku_id="sku-milk",
            name="Amul Taaza Toned Milk",
            category="Dairy & Breakfast",
            storage_class=StorageClass.CHILLED_4C,
            shelf_life_hours_remaining=3.0,
        ),
        {
            "order_id": 102,
            "sku_id": "sku-ice",
            "sku_name": "Vanilla Ice Cream",
            "category": "Desserts",
            "placed_min": 0.0,
            "promised_sla_min": 8.0,
            "base_pick_min": 1.8,
            "shelf_life_hours_remaining": 2.0,
        },
    ]
    before = copy.deepcopy(items)
    ranked = prioritize_fefo_pick_queue(items, sim_min=5.0)
    assert items == before
    assert [r.order_id for r in ranked] == [102, 1, 101]
    assert ranked[0].storage_class == StorageClass.FROZEN_MINUS18C
    assert ranked[0].thermal_cap_min == FROZEN_MAX_TRANSIT_MIN
    assert ranked[0].combined_priority_score >= ranked[1].combined_priority_score
    assert ranked[1].combined_priority_score >= ranked[2].combined_priority_score


def test_suggest_near_expiry_bundles_no_mutation() -> None:
    """Near-expiry bundle generator respects horizon, markdown tiers, max_bundles, and immutability."""
    inventory = [
        {
            "sku_id": "sku-milk",
            "name": "Amul Taaza Milk",
            "category": "Dairy & Breakfast",
            "shelf_life_hours_remaining": 1.5,
            "stock_qty": 12,
        },
        {
            "sku_id": "sku-curd",
            "name": "Epigamia Curd",
            "category": "Dairy & Breakfast",
            "shelf_life_hours_remaining": 6.0,
            "stock_qty": 8,
        },
        {
            "sku_id": "sku-bread",
            "name": "Sourdough Loaf",
            "category": "Bakery",
            "shelf_life_hours_remaining": 10.0,
            "stock_qty": 5,
        },
        {
            "sku_id": "sku-empty",
            "name": "Expired Yogurt",
            "category": "Dairy & Breakfast",
            "shelf_life_hours_remaining": 1.0,
            "stock_qty": 0,
        },
        {
            "sku_id": "sku-coffee",
            "name": "Blue Tokai Cold Brew",
            "category": "Beverages",
            "shelf_life_hours_remaining": 480.0,
            "stock_qty": 30,
        },
    ]
    snapshot_before = copy.deepcopy(inventory)
    bundles = suggest_near_expiry_bundles(inventory, horizon_hours=12.0, max_bundles=2)
    assert inventory == snapshot_before
    assert len(bundles) == 2
    assert bundles[0].primary_sku_id == "sku-milk"
    assert bundles[0].markdown_pct == 40.0
    assert bundles[0].pair_with_sku_id == "sku-coffee"
    assert bundles[1].primary_sku_id == "sku-curd"
    assert bundles[1].markdown_pct == 20.0


# ---------------------------------------------------------------------------
# Multi-City Builder & Provider
# ---------------------------------------------------------------------------
def test_city_presets_match_supabase_seed() -> None:
    """Verify exact 4 preset IDs, centroids, and 5 stores with valid H3 cells."""
    expected_centers = {
        "blr-se": (12.9279, 77.6271),
        "bom-bandra": (19.0330, 72.8355),
        "del-gurugram": (28.4595, 77.0266),
        "hyd-hitec": (17.4435, 78.3772),
    }
    assert set(CITY_PRESETS.keys()) == set(expected_centers.keys())
    presets = list_city_presets()
    assert len(presets) == 4

    for cfg in presets:
        lat, lon = expected_centers[cfg.city_id]
        assert math.isclose(cfg.center_lat, lat, abs_tol=1e-4)
        assert math.isclose(cfg.center_lon, lon, abs_tol=1e-4)
        assert cfg.is_preset is True
        assert len(cfg.stores) == 5
        for st in cfg.stores:
            assert len(st.h3_cell) >= 12
        profile = city_config_to_profile(cfg)
        assert profile.city_id == cfg.city_id
        assert len(profile.dark_stores) == 5


def test_parse_custom_stores_csv_and_json() -> None:
    """Custom CSV (with BOM) and JSON uploads compute centroid, local km, and H3 cells."""
    csv_bytes = (
        "\ufeffstore_id,code,name,zone,lat,lon,pickers_normal,pickers_peak\n"
        "0,PNQ-1,Koregaon Park,KP,18.5362,73.8940,6,10\n"
        "1,PNQ-2,Viman Nagar,VN,18.5679,73.9143,5,8\n"
    ).encode("utf-8")
    cfg_csv = parse_custom_stores_csv_or_json(
        csv_bytes,
        "pune.csv",
        city_id="pnq-east",
        display_name="Pune East",
        circuity_factor=1.35,
    )
    assert cfg_csv.is_preset is False
    assert cfg_csv.city_id == "pnq-east"
    assert len(cfg_csv.stores) == 2
    assert math.isclose(cfg_csv.center_lat, (18.5362 + 18.5679) / 2.0, abs_tol=1e-5)
    assert math.isclose(cfg_csv.center_lon, (73.8940 + 73.9143) / 2.0, abs_tol=1e-5)
    assert cfg_csv.stores[0].h3_cell and cfg_csv.stores[1].h3_cell
    assert cfg_csv.stores[0].x_km < cfg_csv.stores[1].x_km
    assert cfg_csv.stores[0].z_km > cfg_csv.stores[1].z_km  # +z is South

    json_payload = {
        "stores": [
            {"code": "MAA-1", "name": "Adyar Hub", "latitude": 13.0012, "longitude": 80.2565},
            {"code": "MAA-2", "name": "Velachery Hub", "latitude": 12.9815, "longitude": 80.2180},
        ]
    }
    cfg_json = parse_custom_stores_csv_or_json(
        json.dumps(json_payload).encode("utf-8"),
        "chennai.json",
        city_id="maa-south",
        display_name="Chennai South",
    )
    assert len(cfg_json.stores) == 2
    assert cfg_json.stores[0].code == "MAA-1"


@pytest.mark.parametrize(
    "content,filename,kwargs",
    [
        (b"", "empty.csv", {}),
        (b"a,b\n1,2\n", "stores.txt", {}),
        (b"{bad json", "stores.json", {}),
        (b'{"wrong": []}', "stores.json", {}),
        (b"store_id,name,lat,lon\n", "header_only.csv", {}),
        (b"name,lat,lon\n,12.9,77.6\n", "noname.csv", {}),
        (b"name,lat,lon\nBadLat,99.0,77.6\n", "badlat.csv", {}),
        (b"name,lat,lon\nBadLon,12.9,190.0\n", "badlon.csv", {}),
        (b"store_id,code,name,lat,lon\n0,DS-1,A,12.9,77.6\n0,DS-2,B,12.91,77.61\n", "dupid.csv", {}),
        (b"store_id,code,name,lat,lon\n0,ds-1,A,12.9,77.6\n1,DS-1,B,12.91,77.61\n", "dupcode.csv", {}),
        (b"name,lat,lon\nValid,12.9,77.6\n", "badcirc.csv", {"circuity_factor": 0.5}),
    ],
)
def test_parse_custom_stores_invalid_inputs(
    content: bytes, filename: str, kwargs: dict
) -> None:
    """Invalid store files or metadata raise ValueError cleanly."""
    with pytest.raises(ValueError):
        parse_custom_stores_csv_or_json(
            content,
            filename,
            city_id="test-city",
            display_name="Test City",
            **kwargs,
        )


def test_multi_city_profile_provider_and_engine_integration() -> None:
    """MultiCityProfileProvider serves presets, custom cities, and rejects unknown IDs."""
    provider = MultiCityProfileProvider(default_city_id="bom-bandra")
    assert provider.get_profile().city_id == "bom-bandra"
    assert len(provider.get_dark_stores("hyd-hitec")) == 5
    assert provider.get_routing_url("del-gurugram")

    with pytest.raises(KeyError):
        provider.get_profile("nonexistent-city")

    engine = PulseCoreEngine(city_profile_provider=provider)
    assert engine.city_profile.city_id == "bom-bandra"


# ---------------------------------------------------------------------------
# Hawkes Shift Forecaster
# ---------------------------------------------------------------------------
def test_hawkes_shift_forecaster_burst_vs_calm_and_sparse() -> None:
    """Burst arrival cluster triggers higher Hawkes demand and flex-picker advisory."""
    stores = [
        DarkStoreState(
            store_id=0,
            code="DS-1",
            name="Koramangala 4th Block",
            zone="Koramangala",
            x_km=-0.65,
            z_km=-0.35,
            lat=12.931,
            lon=77.621,
            active_pickers=6,
            queue_count=8,
            picking_count=4,
        ),
        {
            "store_id": 1,
            "code": "DS-2",
            "name": "HSR Layout Sector 2",
            "active_pickers": 6,
            "queue_count": 0,
            "picking_count": 0,
        },
        {
            "store_id": 2,
            "code": "DS-3",
            "name": "Indiranagar 100ft Rd",
            "active_pickers": 5,
            "queue_count": 0,
            "picking_count": 0,
        },
    ]
    sim_min = 40.0
    burst_arrivals = [sim_min - 0.15 * i for i in range(24)] + [sim_min + 5.0]  # future ignored
    calm_arrivals = [sim_min - 50.0, sim_min - 32.0, sim_min - 14.0]
    arrivals_by_store = {
        0: burst_arrivals,
        1: calm_arrivals,
        2: [],  # sparse fallback
    }

    advisories = forecast_store_bursts(
        stores,
        arrivals_by_store,
        sim_min=sim_min,
        horizon_min=30.0,
        picker_throughput_per_hr=24.0,
    )
    by_id = {a.store_id: a for a in advisories}
    burst = by_id[0]
    calm = by_id[1]
    sparse = by_id[2]

    assert advisories[0].store_id == 0  # sorted most urgent first
    assert burst.expected_orders_30m > calm.expected_orders_30m
    assert burst.peak_arrival_rate_per_min > calm.peak_arrival_rate_per_min
    assert burst.recommended_flex_pickers >= 2
    assert burst.urgency in ("SURGE", "CRITICAL")
    assert "Add +" in burst.advisory and "Flex Picker" in burst.advisory and "DS-1" in burst.advisory

    assert calm.recommended_flex_pickers == 0
    assert calm.urgency == "CALM"
    assert sparse.recommended_flex_pickers == 0
    assert sparse.urgency == "CALM"
    assert sparse.expected_orders_30m >= 0.0


# ---------------------------------------------------------------------------
# start_hour & peak_windows Parameterization + Isolation Guardrail
# ---------------------------------------------------------------------------
def test_decomposed_eta_start_hour_parameterization() -> None:
    """Default start_hour remains 7.0 and custom start_hour shifts feature index 15."""
    default_est = DecomposedETAEstimator()
    custom_est = DecomposedETAEstimator(start_hour=18.0)
    assert default_est.start_hour == DEFAULT_SCENARIO_START_HOUR == 7.0
    assert custom_est.start_hour == 18.0

    store = DarkStoreState(
        store_id=0,
        code="DS-1",
        name="Koramangala",
        zone="Koramangala",
        x_km=0.0,
        z_km=0.0,
        lat=12.9279,
        lon=77.6271,
    )
    order = OrderEvent(order_id=1, placed_min=0.0, x_km=0.5, z_km=0.5)
    fv_default = default_est.build_feature_vector(
        road_dist_km=1.0,
        transit_speed_kmh=25.5,
        order=order,
        store=store,
        pickers=6,
        pick_backlog=0.0,
        near_riders=5,
        is_raining=False,
        fleet_drop_active=False,
        h3_speed_mult=1.0,
        gridlock_extra_min=0.0,
        analytical_base_min=5.0,
        sim_min=120.0,
    )
    fv_explicit_default = default_est.build_feature_vector(
        road_dist_km=1.0,
        transit_speed_kmh=25.5,
        order=order,
        store=store,
        pickers=6,
        pick_backlog=0.0,
        near_riders=5,
        is_raining=False,
        fleet_drop_active=False,
        h3_speed_mult=1.0,
        gridlock_extra_min=0.0,
        analytical_base_min=5.0,
        sim_min=120.0,
        start_hour=7.0,
    )
    fv_custom = custom_est.build_feature_vector(
        road_dist_km=1.0,
        transit_speed_kmh=25.5,
        order=order,
        store=store,
        pickers=6,
        pick_backlog=0.0,
        near_riders=5,
        is_raining=False,
        fleet_drop_active=False,
        h3_speed_mult=1.0,
        gridlock_extra_min=0.0,
        analytical_base_min=5.0,
        sim_min=120.0,
        start_hour=custom_est.start_hour,
    )
    assert math.isclose(float(fv_default[15]), float(fv_explicit_default[15]), abs_tol=1e-6)
    assert math.isclose(float(fv_default[15]), 9.0, abs_tol=1e-5)
    assert math.isclose(float(fv_custom[15]), 20.0, abs_tol=1e-5)


def test_pulse_engine_peak_windows_and_isolation() -> None:
    """Custom peak_windows drive evaluate_regime while default windows remain bit-identical."""
    default_engine = PulseCoreEngine()
    assert default_engine.get_peak_windows() == DEFAULT_PEAK_WINDOWS_SIM_MIN
    assert default_engine.start_hour == 7.0
    assert default_engine.is_peak_sim_min(120.0) is True
    assert default_engine.is_peak_sim_min(240.0) is True
    assert default_engine.is_peak_sim_min(300.0) is False
    assert default_engine.is_peak_sim_min(660.0) is True

    custom_engine = PulseCoreEngine(peak_windows=((30.0, 90.0),), start_hour=18.0)
    assert custom_engine.get_peak_windows() == ((30.0, 90.0),)
    assert custom_engine.start_hour == 18.0
    assert custom_engine.eta_estimator.start_hour == 18.0  # type: ignore[attr-defined]
    assert custom_engine.is_peak_sim_min(60.0) is True
    assert custom_engine.is_peak_sim_min(150.0) is False

    snap_60 = WorldSnapshot(session_id="p4-test", sim_min=60.0)
    snap_150 = WorldSnapshot(session_id="p4-test", sim_min=150.0)
    assert default_engine.evaluate_regime(snap_60) == OperationalRegime.NORMAL
    assert default_engine.evaluate_regime(snap_150) == OperationalRegime.PEAK_SURGE
    assert custom_engine.evaluate_regime(snap_60) == OperationalRegime.PEAK_SURGE
    assert custom_engine.evaluate_regime(snap_150) == OperationalRegime.NORMAL

    no_peak_engine = PulseCoreEngine(peak_windows=())
    assert no_peak_engine.get_peak_windows() == ()
    assert no_peak_engine.evaluate_regime(snap_150) == OperationalRegime.NORMAL

    # Verify zero simulator/world imports inside new & touched engine/core modules
    repo_root = Path(__file__).resolve().parents[1]
    for rel in (
        "engine/core/cold_chain.py",
        "engine/core/shift_forecaster.py",
        "engine/core/pulse_engine.py",
    ):
        tree = ast.parse((repo_root / rel).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith(("engine.simulator", "engine.world"))
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith(("engine.simulator", "engine.world"))
