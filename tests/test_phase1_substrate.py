"""Phase 1 verification tests for environment, scenarios, and shared substrate."""

from __future__ import annotations

import ast
import asyncio
import importlib
import math
from pathlib import Path
from typing import Dict, List

import h3
import pytest
import yaml

from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    SAFETY_CONSTANTS,
    settings,
)
from engine.shared.contracts import (
    ActiveObstacle,
    BatchAssignment,
    DarkStoreState,
    DecomposedETA,
    DispatchPlan,
    DomainEvent,
    DomainEventType,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    RepositionCommand,
    RescueCommand,
    RiderState,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    OsrmRoutingProvider,
    build_multi_stop_route,
    build_road_polyline,
    cell_to_latlng,
    cluster_h3_grid,
    get_dark_store_by_id,
    haversine_road_distance_km,
    latlng_to_cell,
    latlon_to_local_km,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)
from engine.shared.ports import (
    EVENT_STREAM_MAP,
    STREAM_COMMANDS,
    STREAM_DISRUPTIONS,
    STREAM_ORDERS,
    STREAM_TICKS,
    InMemoryEventBus,
    InMemoryStateStore,
    ParquetTelemetrySink,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
SCENARIOS_DIR = REPO_ROOT / "data" / "scenarios"
ENGINE_SHARED_DIR = REPO_ROOT / "engine" / "shared"
ENGINE_CORE_DIR = REPO_ROOT / "engine" / "core"

PACKAGE_IMPORT_MAP: Dict[str, str] = {
    "fastapi": "fastapi",
    "uvicorn[standard]": "uvicorn",
    "pydantic>=2.0": "pydantic",
    "pydantic-settings": "pydantic_settings",
    "httpx": "httpx",
    "websockets": "websockets",
    "redis": "redis",
    "simpy": "simpy",
    "h3": "h3",
    "ortools": "ortools",
    "scipy": "scipy",
    "numpy": "numpy",
    "pandas": "pandas",
    "lightgbm": "lightgbm",
    "onnxruntime": "onnxruntime",
    "onnxmltools": "onnxmltools",
    "skl2onnx": "skl2onnx",
    "mapie": "mapie",
    "pyarrow": "pyarrow",
    "pyyaml": "yaml",
    "pytest": "pytest",
    "pytest-asyncio": "pytest_asyncio",
    "google-genai>=3.2.0; python_version>=\"3.11\"": "google.genai",
    "google-genai>=2.33.0; python_version<\"3.11\"": "google.genai",
    "mcp>=2.3.0": "mcp",
    "python-multipart>=0.0.9": "python_multipart",
    "asyncpg>=0.30.0": "asyncpg",
    "psycopg[binary]>=3.2.0": "psycopg",
}


# ---------------------------------------------------------------------------
# 1. Environment & Package Imports
# ---------------------------------------------------------------------------
def test_requirements_packages_import_cleanly() -> None:
    """Every package declared in requirements.txt must import inside .venv."""
    req_path = REPO_ROOT / "requirements.txt"
    assert req_path.is_file(), "requirements.txt is missing"

    lines = [
        line.strip()
        for line in req_path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    assert len(lines) >= 23

    for req in lines:
        assert req in PACKAGE_IMPORT_MAP, f"Unmapped requirement: {req}"
        module_name = PACKAGE_IMPORT_MAP[req]
        mod = importlib.import_module(module_name)
        assert mod is not None


def test_config_defaults_and_safety_guardrails() -> None:
    """Verify Settings defaults and immutable safety constants."""
    assert settings.API_PORT == 8000
    assert settings.CORE_ENGINE_PORT == 8001
    assert settings.CORE_ENGINE_URL == "http://127.0.0.1:8001"
    assert settings.SOLVER_WALL_CLOCK_CAP_MS == 400
    assert settings.DEFAULT_SCENARIO_SEED == 2026

    assert MAX_SPEED_DRY_KMH == 28.0
    assert MAX_SPEED_RAIN_KMH == 18.0
    assert MAX_CONTINUOUS_WORK_MIN == 120.0
    assert MANDATORY_BREAK_TRIGGER_MIN == 90.0
    assert SAFETY_CONSTANTS.trip_safety_lookahead_cap_min == 118.0
    assert MANDATORY_BREAK_MIN == 15.0
    assert MAX_BATCH_DRY == 3
    assert MAX_BATCH_RAIN == 2
    assert ROAD_DETOUR_FACTOR == 1.32


# ---------------------------------------------------------------------------
# 2. Scenario YAML Parity (SC-01, SC-02, SC-03)
# ---------------------------------------------------------------------------
EXPECTED_SCENARIOS = {
    "sc01_monsoon_stockout.yaml": {
        "scenario_id": "SC-01",
        "seed": 2026,
        "demand_scale": 1.0,
        "disruption_types": ["monsoon_rain_and_fleet_drop", "store_sku_stockout"],
        "obstacle_types": ["WEATHER_STORM", "FLEET_SHORTAGE", "SKU_STOCKOUT"],
    },
    "sc02_dry_peak_stockout.yaml": {
        "scenario_id": "SC-02",
        "seed": 2027,
        "demand_scale": 1.02,
        "disruption_types": ["store_sku_stockout"],
        "obstacle_types": ["SKU_STOCKOUT"],
    },
    "sc03_extreme_surge_rain.yaml": {
        "scenario_id": "SC-03",
        "seed": 2028,
        "demand_scale": 1.08,
        "disruption_types": ["monsoon_rain_and_fleet_drop", "store_sku_stockout"],
        "obstacle_types": ["WEATHER_STORM", "FLEET_SHORTAGE", "SKU_STOCKOUT"],
    },
}

EXPECTED_SHIFTS = [
    {"shift_id": 1, "count": 38, "start_min": 0, "end_min": 480},
    {"shift_id": 2, "count": 22, "start_min": 60, "end_min": 540},
    {"shift_id": 3, "count": 38, "start_min": 420, "end_min": 900},
    {"shift_id": 4, "count": 40, "start_min": 540, "end_min": 960},
]

EXPECTED_GUARDRAILS = {
    "max_speed_dry_kmh": 28.0,
    "max_speed_rain_kmh": 18.0,
    "max_continuous_work_min": 120.0,
    "mandatory_break_trigger_min": 90.0,
    "trip_safety_lookahead_cap_min": 118.0,
    "mandatory_break_min": 15.0,
    "max_batch_dry": 3,
    "max_batch_rain": 2,
}


@pytest.mark.parametrize("filename,expected", list(EXPECTED_SCENARIOS.items()))
def test_scenario_yaml_parity(filename: str, expected: dict) -> None:
    """All 3 scenario YAML files load cleanly and match seeds, shifts, stores, guardrails."""
    path = SCENARIOS_DIR / filename
    assert path.is_file(), f"Missing scenario YAML: {path}"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))

    assert data["scenario_id"] == expected["scenario_id"]
    assert data["seed"] == expected["seed"]
    assert data["duration_min"] == 960
    assert data["start_hour"] == 7
    assert data["tick_sec"] == 15
    assert data["road_detour_factor"] == pytest.approx(1.32)
    assert data["demand_scale"] == pytest.approx(expected["demand_scale"])

    # Fleet shifts & safety guardrails
    assert data["fleet_shifts"] == EXPECTED_SHIFTS
    assert data["safety_guardrails"] == EXPECTED_GUARDRAILS

    # 5 Bengaluru dark stores with exact coordinate & picker parity
    stores = data["stores"]
    assert len(stores) == 5
    for store_yaml in stores:
        canon = get_dark_store_by_id(store_yaml["id"])
        assert store_yaml["code"] == canon.code
        assert store_yaml["name"] == canon.name
        assert store_yaml["zone"] == canon.zone
        assert store_yaml["x_km"] == pytest.approx(canon.x_km, abs=1e-6)
        assert store_yaml["z_km"] == pytest.approx(canon.z_km, abs=1e-6)
        assert store_yaml["lat"] == pytest.approx(canon.lat, abs=1e-6)
        assert store_yaml["lon"] == pytest.approx(canon.lon, abs=1e-6)
        assert store_yaml["pickers_normal"] == canon.pickers_normal
        assert store_yaml["pickers_peak"] == canon.pickers_peak
        assert store_yaml["demand_weight"] == pytest.approx(canon.demand_weight)
        assert store_yaml["gated_society_share"] == pytest.approx(
            canon.gated_society_share
        )

    assert [d["type"] for d in data["disruptions"]] == expected["disruption_types"]
    assert [o["obstacle_type"] for o in data["obstacles"]] == expected["obstacle_types"]
    for obs in data["obstacles"]:
        ActiveObstacle.model_validate(obs)


# ---------------------------------------------------------------------------
# 3. Geospatial Projection, H3 Res-8 & OSRM Fallback
# ---------------------------------------------------------------------------
def test_geo_round_trip_and_h3_res8_for_all_stores() -> None:
    """Verify (lat, lon) <-> (x_km, z_km) round-trip and H3 Res-8 cells for all 5 stores."""
    assert len(BENGALURU_DARK_STORES) == 5

    center_x, center_z = latlon_to_local_km(CLUSTER_CENTER_LAT, CLUSTER_CENTER_LON)
    assert center_x == pytest.approx(0.0, abs=1e-9)
    assert center_z == pytest.approx(0.0, abs=1e-9)

    for store in BENGALURU_DARK_STORES:
        lat, lon = local_km_to_latlon(store.x_km, store.z_km)
        assert lat == pytest.approx(store.lat, abs=1e-9)
        assert lon == pytest.approx(store.lon, abs=1e-9)

        rt_x, rt_z = latlon_to_local_km(lat, lon)
        assert rt_x == pytest.approx(store.x_km, abs=1e-9)
        assert rt_z == pytest.approx(store.z_km, abs=1e-9)

        # H3 Resolution-8 validity
        cell = local_km_to_h3(store.x_km, store.z_km, resolution=8)
        assert cell == store.h3_cell
        assert cell == latlng_to_cell(store.lat, store.lon, resolution=8)
        assert h3.is_valid_cell(cell)
        assert h3.get_resolution(cell) == 8

        cell_lat, cell_lon = cell_to_latlng(cell)
        assert math.isfinite(cell_lat) and math.isfinite(cell_lon)

    grid = cluster_h3_grid(min_km=-3.0, max_km=3.0, step_km=0.5, resolution=8)
    assert len(grid) > 10
    assert all(h3.is_valid_cell(c) and h3.get_resolution(c) == 8 for c in grid)

    ds1 = get_dark_store_by_id(0)
    ds2 = get_dark_store_by_id(1)
    assert road_distance_km(ds1.x_km, ds1.z_km, ds2.x_km, ds2.z_km) > 0.08
    polyline = build_road_polyline(ds1.x_km, ds1.z_km, ds2.x_km, ds2.z_km)
    assert polyline[0] == (ds1.x_km, ds1.z_km)
    assert polyline[-1] == (ds2.x_km, ds2.z_km)
    multi = build_multi_stop_route([(ds1.x_km, ds1.z_km), (ds2.x_km, ds2.z_km)])
    assert multi[0] == (ds1.x_km, ds1.z_km)
    assert multi[-1] == (ds2.x_km, ds2.z_km)


def test_osrm_routing_provider_offline_fallback() -> None:
    """OsrmRoutingProvider falls back cleanly to 1.32x Haversine when OSRM is offline."""
    ds1 = get_dark_store_by_id(0)
    ds5 = get_dark_store_by_id(4)
    origins = [(ds1.lat, ds1.lon)]
    destinations = [(ds1.lat, ds1.lon), (ds5.lat, ds5.lon)]

    expected_km = haversine_road_distance_km(
        ds1.lat, ds1.lon, ds5.lat, ds5.lon, detour_factor=1.32
    )

    # Unreachable local OSRM endpoint triggers HTTP error -> automatic 1.32x fallback
    provider = OsrmRoutingProvider(
        base_url="http://127.0.0.1:59999", timeout_sec=0.1, detour_factor=1.32
    )
    dist_sync, dur_sync = provider.get_distance_matrix_sync(
        origins, destinations, speed_kmh=25.5
    )
    assert provider.last_used_fallback is True
    assert dist_sync[0][0] == 0.0
    assert dur_sync[0][0] == 0.0
    assert dist_sync[0][1] == pytest.approx(expected_km, rel=1e-6)
    assert dur_sync[0][1] == pytest.approx((expected_km / 25.5) * 60.0, rel=1e-6)

    async def _run_async() -> float:
        dist_mat, dur_mat = await provider.get_distance_matrix(
            origins, destinations, speed_kmh=16.0
        )
        assert provider.last_used_fallback is True
        assert dist_mat[0][1] == pytest.approx(expected_km, rel=1e-6)
        assert dur_mat[0][1] == pytest.approx((expected_km / 16.0) * 60.0, rel=1e-6)
        return await provider.get_route_distance_km(
            (ds1.lat, ds1.lon), (ds5.lat, ds5.lon)
        )

    async_dist = asyncio.run(_run_async())
    assert async_dist == pytest.approx(expected_km, rel=1e-6)


# ---------------------------------------------------------------------------
# 4. Domain Contracts Validation
# ---------------------------------------------------------------------------
def test_contracts_enums_and_models() -> None:
    """Validate all 10 obstacle types, 4 runtime modes, 6 regimes, and events."""
    assert {m.value for m in RuntimeMode} == {
        "LIVE",
        "HYBRID",
        "SIMULATION",
        "DUAL_LOCKSTEP_AB",
    }
    assert {r.value for r in OperationalRegime} == {
        "NORMAL",
        "PEAK_SURGE",
        "RAIN_SURGE",
        "STOCKOUT_ALERT",
        "RAIN_AND_STOCKOUT",
        "CRISIS_OVERLOAD",
    }
    assert {o.value for o in ObstacleType} == {
        "SKU_STOCKOUT",
        "FLEET_SHORTAGE",
        "WEATHER_STORM",
        "ROAD_WATERLOGGING",
        "FLASH_DEMAND_SURGE",
        "STORE_PICKER_OUTAGE",
        "RIDER_BREAKDOWN",
        "RESTOCK_VAN_DELAY",
        "GATE_GRIDLOCK",
        "FLEET_FATIGUE_WAVE",
    }
    assert len(ObstacleType) == 10
    assert {e.value for e in DomainEventType} == {
        "order.placed",
        "inventory.updated",
        "rider.telemetry",
        "rider.incident",
        "obstacle.injected",
    }

    ds = get_dark_store_by_id(0)
    store_state = DarkStoreState(
        store_id=ds.store_id,
        code=ds.code,
        name=ds.name,
        zone=ds.zone,
        x_km=ds.x_km,
        z_km=ds.z_km,
        lat=ds.lat,
        lon=ds.lon,
        h3_cell=ds.h3_cell,
    )
    rider_state = RiderState(rider_id=1, name="R-001", home_store_id=0)
    eta = DecomposedETA(
        pick_queue_min=1.0,
        pick_pack_min=1.8,
        rider_sync_min=0.5,
        transit_min=3.2,
        handover_min=1.2,
        total_min=7.7,
        low_min=6.5,
        high_min=9.1,
        assigned_store_id=0,
        assigned_store_name=ds.name,
    )
    order = OrderEvent(
        order_id=101,
        placed_min=12.5,
        x_km=-0.4,
        z_km=-0.2,
        eta_breakdown=eta,
    )
    obstacle = ActiveObstacle(
        obstacle_id="obs-1",
        obstacle_type=ObstacleType.GATE_GRIDLOCK,
        start_min=10.0,
        end_min=30.0,
        params={"h3_cells": [ds.h3_cell], "extra_handover_min": 2.5},
    )
    snapshot = WorldSnapshot(
        session_id="sess-test",
        runtime_mode=RuntimeMode.HYBRID,
        sim_min=12.5,
        regime=OperationalRegime.PEAK_SURGE,
        stores=[store_state],
        riders=[rider_state],
        active_orders=[order],
        active_obstacles=[obstacle],
    )
    roundtrip = WorldSnapshot.model_validate_json(snapshot.model_dump_json())
    assert roundtrip.session_id == "sess-test"
    assert roundtrip.runtime_mode == RuntimeMode.HYBRID
    assert roundtrip.regime == OperationalRegime.PEAK_SURGE

    plan = DispatchPlan(
        session_id="sess-test",
        sim_min=12.5,
        assignments=[
            BatchAssignment(
                rider_id=1, store_id=0, order_ids=[101], estimated_trip_min=4.5
            )
        ],
        rescue_commands=[
            RescueCommand(
                incident_rider_id=2,
                affected_order_ids=[102],
                recovery_action="RESCUE_RIDER_DISPATCHED",
                rescue_rider_id=1,
            )
        ],
        reposition_commands=[
            RepositionCommand(
                rider_id=3, target_store_id=0, target_x_km=ds.x_km, target_z_km=ds.z_km
            )
        ],
    )
    assert len(plan.assignments) == 1

    for ev_type in DomainEventType:
        ev = DomainEvent(
            event_type=ev_type,
            session_id="sess-test",
            sim_min=12.5,
            payload={"ok": True},
        )
        assert ev.event_id


# ---------------------------------------------------------------------------
# 5. Ports: InMemoryStateStore, InMemoryEventBus, ParquetTelemetrySink
# ---------------------------------------------------------------------------
def test_in_memory_state_store_atomic_sku_and_state() -> None:
    """Verify InMemoryStateStore atomic SKU decrement never goes negative."""

    async def _exercise() -> None:
        store = InMemoryStateStore()
        session = "s1"

        await store.set_sku_stock(session, 0, {"SKU-A": 3, "SKU-B": 1})
        assert await store.get_sku_stock(session, 0, "SKU-A") == {"SKU-A": 3}

        ok1, rem1 = await store.atomic_decrement_sku(session, 0, "SKU-A", qty=2)
        assert (ok1, rem1) == (True, 1)

        # Insufficient stock must fail without mutating remaining stock
        ok2, rem2 = await store.atomic_decrement_sku(session, 0, "SKU-A", qty=2)
        assert (ok2, rem2) == (False, 1)

        ok3, rem3 = await store.atomic_decrement_sku(session, 0, "SKU-A", qty=1)
        assert (ok3, rem3) == (True, 0)

        # Concurrent decrements against SKU-B (stock=1) should allow exactly 1 winner
        results = await asyncio.gather(
            store.atomic_decrement_sku(session, 0, "SKU-B", qty=1),
            store.atomic_decrement_sku(session, 0, "SKU-B", qty=1),
            store.atomic_decrement_sku(session, 0, "SKU-B", qty=1),
        )
        successes = [r for r in results if r[0]]
        failures = [r for r in results if not r[0]]
        assert len(successes) == 1
        assert len(failures) == 2
        assert await store.get_sku_stock(session, 0, "SKU-B") == {"SKU-B": 0}

        # Missing SKU
        assert await store.atomic_decrement_sku(session, 0, "MISSING", qty=1) == (
            False,
            0,
        )

        # Rider geo + nearby query
        ds1 = get_dark_store_by_id(0)
        ds5 = get_dark_store_by_id(4)
        await store.update_rider_geo(session, 10, ds1.lat, ds1.lon)
        await store.update_rider_geo(session, 20, ds5.lat, ds5.lon)
        nearby = await store.get_nearby_riders(session, ds1.lat, ds1.lon, radius_km=1.0)
        assert len(nearby) == 1
        assert nearby[0][0] == 10

    asyncio.run(_exercise())


def test_in_memory_event_bus_publish_and_consume() -> None:
    """Verify EventBus stream publish, domain event routing, consume, and ack."""

    async def _exercise() -> None:
        bus = InMemoryEventBus()
        assert EVENT_STREAM_MAP[DomainEventType.ORDER_PLACED] == STREAM_ORDERS
        assert EVENT_STREAM_MAP[DomainEventType.RIDER_TELEMETRY] == STREAM_TICKS
        assert EVENT_STREAM_MAP[DomainEventType.OBSTACLE_INJECTED] == STREAM_DISRUPTIONS

        ev1 = DomainEvent(
            event_type=DomainEventType.ORDER_PLACED,
            session_id="s1",
            sim_min=1.0,
            payload={"order_id": 1},
        )
        ev2 = DomainEvent(
            event_type=DomainEventType.INVENTORY_UPDATED,
            session_id="s1",
            sim_min=2.0,
            payload={"sku": "SKU-A", "qty": 0},
        )
        id1 = await bus.publish_domain_event(ev1)
        id2 = await bus.publish_domain_event(ev2)

        all_msgs = await bus.consume(STREAM_ORDERS, last_id="0-0")
        assert [m[0] for m in all_msgs] == [id1, id2]
        assert all_msgs[0][1]["event_type"] == "order.placed"

        after_first = await bus.consume(STREAM_ORDERS, last_id=id1)
        assert [m[0] for m in after_first] == [id2]

        plan = DispatchPlan(session_id="s1", sim_min=2.0)
        cmd_id = await bus.publish_command("s1", plan)
        cmd_msgs = await bus.consume(f"{STREAM_COMMANDS}:s1", last_id="0-0")
        assert len(cmd_msgs) == 1 and cmd_msgs[0][0] == cmd_id
        await bus.ack(f"{STREAM_COMMANDS}:s1", "world-group", cmd_id)

    asyncio.run(_exercise())


def test_parquet_telemetry_sink_writes_manifest(tmp_path: Path) -> None:
    """Verify ParquetTelemetrySink flushes Parquet tables and SHA-256 manifest."""

    async def _exercise() -> None:
        sink = ParquetTelemetrySink(output_dir=tmp_path)
        await sink.record_orders(
            "run-1", [OrderEvent(order_id=1, placed_min=0.5, x_km=0.1, z_km=-0.1)]
        )
        await sink.record_tick("run-1", {"sim_min": 0.25, "regime": "NORMAL"})
        written = await sink.flush("run-1")
        assert "orders.parquet" in written
        assert "ticks.parquet" in written
        assert Path(written["manifest.json"]).is_file()

    asyncio.run(_exercise())


# ---------------------------------------------------------------------------
# 6. Architectural Guardrail: Zero simulator/world imports in shared/ or core/
# ---------------------------------------------------------------------------
def _find_forbidden_imports(directory: Path, forbidden_prefixes: List[str]) -> List[str]:
    violations: List[str] = []
    if not directory.exists():
        return violations
    for py_file in sorted(directory.rglob("*.py")):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if any(
                        alias.name == p or alias.name.startswith(f"{p}.")
                        for p in forbidden_prefixes
                    ):
                        violations.append(f"{py_file.name}: import {alias.name}")
            elif isinstance(node, ast.ImportFrom) and node.module:
                if any(
                    node.module == p or node.module.startswith(f"{p}.")
                    for p in forbidden_prefixes
                ):
                    violations.append(f"{py_file.name}: from {node.module} import ...")
    return violations


def test_architectural_guardrail_no_simulator_or_world_imports() -> None:
    """engine/shared/ (and engine/core/ once built) must never import simulator/world."""
    forbidden = ["engine.simulator", "engine.world"]
    shared_violations = _find_forbidden_imports(ENGINE_SHARED_DIR, forbidden)
    assert shared_violations == [], f"Forbidden imports in engine/shared/: {shared_violations}"

    core_violations = _find_forbidden_imports(ENGINE_CORE_DIR, forbidden)
    assert core_violations == [], f"Forbidden imports in engine/core/: {core_violations}"
