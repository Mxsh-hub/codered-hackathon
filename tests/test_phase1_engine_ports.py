"""Phase 1 unit tests for multi-tenant engine ports, Redis key isolation, and safety clamping."""

from __future__ import annotations

import ast
import asyncio
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from fastapi.testclient import TestClient

from engine.core.pulse_engine import PulseCoreEngine
from engine.core.service import create_app
from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
    Settings,
)
from engine.shared.contracts import (
    ActiveObstacle,
    DarkStoreState,
    DispatchPlan,
    DomainEvent,
    DomainEventType,
    ObstacleType,
    OrderEvent,
    RiderState,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    KM_PER_DEG_LAT,
)
from engine.shared.ports import (
    CityProfile,
    DefaultCatalogProvider,
    DefaultCityProfileProvider,
    InMemoryStateStore,
    RedisStateStore,
    TenantSafetyAndCostConfig,
)

REPO_ROOT = Path(__file__).resolve().parents[1]


class _FakePipeline:
    """Minimal async Redis pipeline capturing commands for unit testing."""

    def __init__(self, client: "_FakeRedis") -> None:
        self._client = client
        self._ops: List[Tuple[str, Tuple[Any, ...], Dict[str, Any]]] = []

    def delete(self, *keys: str) -> "_FakePipeline":
        self._ops.append(("delete", keys, {}))
        return self

    def hset(self, key: str, mapping: Dict[str, str]) -> "_FakePipeline":
        self._ops.append(("hset", (key,), {"mapping": mapping}))
        return self

    def sadd(self, key: str, *values: str) -> "_FakePipeline":
        self._ops.append(("sadd", (key, *values), {}))
        return self

    async def execute(self) -> List[Any]:
        out: List[Any] = []
        for op, args, kwargs in self._ops:
            fn = getattr(self._client, op)
            out.append(await fn(*args, **kwargs))
        self._ops.clear()
        return out


class _FakeRedis:
    """Minimal in-memory fake redis.asyncio client for testing RedisStateStore."""

    def __init__(self) -> None:
        self.kv: Dict[str, str] = {}
        self.hashes: Dict[str, Dict[str, str]] = {}
        self.sets: Dict[str, Set[str]] = {}
        self.geo: Dict[str, Dict[str, Tuple[float, float]]] = {}

    def register_script(self, _lua: str) -> Any:
        async def _script(keys: List[str], args: List[str]) -> Tuple[int, int]:
            key = keys[0]
            field = args[0]
            qty = int(args[1])
            bucket = self.hashes.get(key, {})
            if field not in bucket:
                return (0, 0)
            cur = int(bucket[field])
            if qty <= 0 or cur < qty:
                return (0, cur)
            rem = cur - qty
            bucket[field] = str(rem)
            return (1, rem)

        return _script

    def pipeline(self) -> _FakePipeline:
        return _FakePipeline(self)

    async def set(self, key: str, val: str) -> bool:
        self.kv[key] = str(val)
        return True

    async def get(self, key: str) -> Optional[str]:
        return self.kv.get(key)

    async def hset(
        self,
        key: str,
        field: Optional[str] = None,
        value: Optional[str] = None,
        mapping: Optional[Dict[str, str]] = None,
    ) -> int:
        bucket = self.hashes.setdefault(key, {})
        if mapping is not None:
            for k, v in mapping.items():
                bucket[str(k)] = str(v)
            return len(mapping)
        assert field is not None and value is not None
        bucket[str(field)] = str(value)
        return 1

    async def hget(self, key: str, field: str) -> Optional[str]:
        return self.hashes.get(key, {}).get(field)

    async def hgetall(self, key: str) -> Dict[str, str]:
        return dict(self.hashes.get(key, {}))

    async def hdel(self, key: str, field: str) -> int:
        return 1 if self.hashes.get(key, {}).pop(field, None) is not None else 0

    async def geoadd(self, key: str, entry: Tuple[float, float, str]) -> int:
        lon, lat, member = entry
        self.geo.setdefault(key, {})[str(member)] = (float(lat), float(lon))
        return 1

    async def sadd(self, key: str, *values: str) -> int:
        s = self.sets.setdefault(key, set())
        before = len(s)
        for v in values:
            s.add(str(v))
        return len(s) - before

    async def smembers(self, key: str) -> Set[str]:
        return set(self.sets.get(key, set()))

    async def delete(self, *keys: str) -> int:
        removed = 0
        for key in keys:
            if key in self.kv:
                del self.kv[key]
                removed += 1
            if key in self.hashes:
                del self.hashes[key]
                removed += 1
            if key in self.sets:
                del self.sets[key]
                removed += 1
            if key in self.geo:
                del self.geo[key]
                removed += 1
        return removed

    def all_keys(self) -> Set[str]:
        return set(self.kv) | set(self.hashes) | set(self.sets) | set(self.geo)


def _sample_snapshot(session_id: str, tenant_id: str = "default") -> WorldSnapshot:
    cfg = BENGALURU_DARK_STORES[0]
    store = DarkStoreState(
        store_id=cfg.store_id,
        tenant_id=tenant_id,
        code=cfg.code,
        name=cfg.name,
        zone=cfg.zone,
        x_km=cfg.x_km,
        z_km=cfg.z_km,
        lat=cfg.lat,
        lon=cfg.lon,
        h3_cell=cfg.h3_cell,
    )
    return WorldSnapshot(session_id=session_id, tenant_id=tenant_id, sim_min=5.0, stores=[store])


def test_redis_key_namespacing_prevents_empty_default_and_cross_tenant_collisions() -> None:
    """Empty, 'default', and distinct tenant/session scopes must produce distinct Redis keys."""
    for fn, extra in (
        (RedisStateStore.snapshot_key, ()),
        (RedisStateStore.riders_geo_key, ()),
        (RedisStateStore.sku_stock_key, (0,)),
        (RedisStateStore.store_metrics_key, (0,)),
        (RedisStateStore.obstacles_key, ()),
        (RedisStateStore.h3_speed_key, ()),
        (RedisStateStore.runtime_telemetry_key, ()),
        (RedisStateStore.session_keys_index_key, ()),
    ):
        k_empty = fn("", *extra, tenant_id="default")
        k_default = fn("default", *extra, tenant_id="default")
        k_s1_a = fn("sim-1", *extra, tenant_id="tenant-a")
        k_s1_b = fn("sim-1", *extra, tenant_id="tenant-b")
        k_def_a = fn("default", *extra, tenant_id="tenant-a")
        k_def_b = fn("default", *extra, tenant_id="tenant-b")

        all_keys = [k_empty, k_default, k_s1_a, k_s1_b, k_def_a, k_def_b]
        assert len(set(all_keys)) == len(all_keys), f"Collision in {fn.__name__}: {all_keys}"
        assert k_empty.startswith("default::")
        assert k_default.startswith("default:default:")
        assert k_s1_a.startswith("tenant-a:sim-1:")
        assert k_s1_b.startswith("tenant-b:sim-1:")
        assert k_def_a.startswith("tenant-a:default:")
        assert k_def_b.startswith("tenant-b:default:")


def test_delete_session_cleans_inmemory_and_redis_without_cross_tenant_bleed() -> None:
    """delete_session removes every key for target (tenant, session) while isolating siblings."""

    async def _run() -> None:
        obs = ActiveObstacle(
            obstacle_id="obs-1", obstacle_type=ObstacleType.WEATHER_STORM, start_min=0.0
        )

        # 1. InMemoryStateStore
        mem = InMemoryStateStore()
        for t_id, s_id in (("tenant-a", "default"), ("tenant-b", "default"), ("tenant-a", "other")):
            await mem.set_snapshot(s_id, _sample_snapshot(s_id, t_id), tenant_id=t_id)
            await mem.set_sku_stock(s_id, 0, {"sku-milk": 12}, tenant_id=t_id)
            await mem.update_rider_geo(s_id, 1, 12.93, 77.62, tenant_id=t_id)
            await mem.upsert_obstacle(s_id, obs, tenant_id=t_id)
            await mem.update_h3_speed_mult(s_id, "886189251bfffff", 0.7, tenant_id=t_id)
            await mem.update_store_metrics(s_id, 0, {"ewma_residual_min": 1.2}, tenant_id=t_id)
            await mem.set_engine_runtime_telemetry(
                s_id, {"h3_speed_mult": {"cell": 0.8}, "store_ewma_count": {"0": 2}}, tenant_id=t_id
            )

        assert await mem.delete_session("default", tenant_id="tenant-a") is True
        assert await mem.delete_session("default", tenant_id="tenant-a") is False

        assert await mem.get_snapshot("default", tenant_id="tenant-a") is None
        assert await mem.get_sku_stock("default", 0, tenant_id="tenant-a") == {}
        assert await mem.get_nearby_riders("default", 12.93, 77.62, 5.0, tenant_id="tenant-a") == []
        assert await mem.list_obstacles("default", tenant_id="tenant-a") == []
        assert await mem.get_h3_speed_map("default", tenant_id="tenant-a") == {}
        assert await mem.get_store_metrics("default", 0, tenant_id="tenant-a") == {}
        assert await mem.get_engine_runtime_telemetry("default", tenant_id="tenant-a") == {}

        # Siblings intact
        assert await mem.get_snapshot("default", tenant_id="tenant-b") is not None
        assert await mem.get_sku_stock("default", 0, tenant_id="tenant-b") == {"sku-milk": 12}
        assert await mem.get_snapshot("other", tenant_id="tenant-a") is not None

        # 2. RedisStateStore (FakeRedis)
        fake = _FakeRedis()
        rstore = RedisStateStore(client=fake)
        for t_id, s_id in (("tenant-a", "default"), ("tenant-b", "default"), ("tenant-a", "")):
            await rstore.set_snapshot(s_id, _sample_snapshot(s_id, t_id), tenant_id=t_id)
            await rstore.set_sku_stock(s_id, 0, {"sku-milk": 8}, tenant_id=t_id)
            await rstore.update_rider_geo(s_id, 7, 12.93, 77.62, tenant_id=t_id)
            await rstore.upsert_obstacle(s_id, obs, tenant_id=t_id)
            await rstore.update_h3_speed_mult(s_id, "886189251bfffff", 0.75, tenant_id=t_id)
            await rstore.update_store_metrics(s_id, 0, {"ewma_residual_min": 0.6}, tenant_id=t_id)
            await rstore.set_engine_runtime_telemetry(
                s_id, {"h3_speed_mult": {"cell": 0.75}}, tenant_id=t_id
            )

        assert await rstore.delete_session("default", tenant_id="tenant-a") is True
        remaining = fake.all_keys()
        assert not any(k.startswith("tenant-a:default:") for k in remaining)
        assert any(k.startswith("tenant-b:default:") for k in remaining)
        assert any(k.startswith("tenant-a::") for k in remaining)

    asyncio.run(_run())


def test_plugin_ports_and_safety_ceiling_clamping() -> None:
    """Default providers expose canonical data and tenant safety overrides only tighten."""
    catalog = DefaultCatalogProvider(sku_code_map={999: "sku-milk"})
    assert catalog.bulky_weight_threshold_kg == BULKY_WEIGHT_THRESHOLD_KG == 8.0
    assert catalog.resolve_sku_code(999) == "sku-milk"
    assert catalog.resolve_sku_code("sku-milk") == "sku-milk"
    assert catalog.resolve_sku_code(1) == "sku-milk"
    assert catalog.is_bulky("sku-milk") is False
    bulky_ids = catalog.sku_graph.bulky_sku_ids()
    assert bulky_ids and catalog.is_bulky(bulky_ids[0]) is True

    city_provider = DefaultCityProfileProvider()
    profile = city_provider.get_profile()
    assert isinstance(profile, CityProfile)
    assert profile.city_id == "blr-se"
    assert profile.center_lat == CLUSTER_CENTER_LAT == 12.9279
    assert profile.center_lon == CLUSTER_CENTER_LON == 77.6271
    assert profile.km_per_deg_lat == KM_PER_DEG_LAT == 111.32
    assert profile.detour_factor == 1.32
    assert profile.timezone == "Asia/Kolkata"
    assert len(city_provider.get_dark_stores()) == len(BENGALURU_DARK_STORES) == 5

    # Attempt to relax safety rules above legal ceilings -> must be strictly clamped
    relaxed = TenantSafetyAndCostConfig(
        tenant_id="bad-tenant",
        currency_code="inr",
        max_speed_dry_kmh=45.0,
        max_speed_rain_kmh=26.0,
        operating_speed_dry_kmh=40.0,
        operating_speed_rain_kmh=24.0,
        max_continuous_work_min=180.0,
        mandatory_break_trigger_min=110.0,
        trip_safety_lookahead_cap_min=150.0,
        mandatory_break_min=5.0,
        max_batch_dry=6,
        max_batch_rain=5,
    )
    assert relaxed.currency_code == "INR"
    assert relaxed.max_speed_dry_kmh == MAX_SPEED_DRY_KMH == 28.0
    assert relaxed.max_speed_rain_kmh == MAX_SPEED_RAIN_KMH == 18.0
    assert relaxed.operating_speed_dry_kmh <= MAX_SPEED_DRY_KMH
    assert relaxed.operating_speed_rain_kmh <= MAX_SPEED_RAIN_KMH
    assert relaxed.max_continuous_work_min == MAX_CONTINUOUS_WORK_MIN == 120.0
    assert relaxed.mandatory_break_trigger_min == MANDATORY_BREAK_TRIGGER_MIN == 90.0
    assert relaxed.trip_safety_lookahead_cap_min == TRIP_SAFETY_LOOKAHEAD_CAP_MIN == 118.0
    assert relaxed.mandatory_break_min == MANDATORY_BREAK_MIN == 15.0
    assert relaxed.max_batch_dry == MAX_BATCH_DRY == 3
    assert relaxed.max_batch_rain == MAX_BATCH_RAIN == 2

    # Stricter overrides are honored by both config and PulseCoreEngine
    stricter = TenantSafetyAndCostConfig(
        tenant_id="safe-co",
        max_speed_dry_kmh=22.0,
        max_speed_rain_kmh=14.0,
        max_continuous_work_min=90.0,
        mandatory_break_min=20.0,
        max_batch_dry=2,
        max_batch_rain=1,
        flex_nudge_credit=15.0,
    )
    assert stricter.max_speed_dry_kmh == 22.0
    assert stricter.max_speed_rain_kmh == 14.0
    assert stricter.mandatory_break_trigger_min == 90.0
    assert stricter.trip_safety_lookahead_cap_min == 90.0
    assert stricter.mandatory_break_min == 20.0
    assert stricter.max_batch_cap(is_raining=False) == 2
    assert stricter.max_batch_cap(is_raining=True) == 1

    engine = PulseCoreEngine(
        catalog_provider=catalog,
        city_profile_provider=city_provider,
        tenant_config=stricter,
        tenant_id="safe-co",
    )
    dry_params = engine.compute_adaptation_params(_sample_snapshot("s-dry", "safe-co"))
    assert dry_params.max_batch_cap == 2
    assert dry_params.flex_nudge_credit_inr == 15.0

    rain_snap = _sample_snapshot("s-rain", "safe-co").model_copy(update={"is_raining": True})
    rain_params = engine.compute_adaptation_params(rain_snap)
    assert rain_params.max_batch_cap == 1
    assert rain_params.rain_speed_cap_kmh is not None and rain_params.rain_speed_cap_kmh <= 14.0


def test_engine_runtime_telemetry_persistence_and_service_delete() -> None:
    """Runtime telemetry dicts round-trip across StateStore and DELETE clears all session state."""

    async def _run() -> None:
        store = InMemoryStateStore()
        engine_a = PulseCoreEngine(tenant_id="tenant-x")
        engine_a.record_rider_telemetry(
            session_id="sess-1",
            rider_id=1,
            lat=12.93,
            lon=77.62,
            speed_kmh=18.0,
            sim_min=10.0,
            h3_cell="886189251bfffff",
        )
        engine_a.record_delivery_residual(
            session_id="sess-1",
            store_id=0,
            predicted_eta_min=9.0,
            actual_deliv_min=12.0,
            dispatch_wait_min=2.5,
            h3_cell="886189251bfffff",
            actual_handover_min=2.7,
        )
        await engine_a.persist_runtime_telemetry(store, "sess-1", tenant_id="tenant-x")

        engine_b = PulseCoreEngine(tenant_id="tenant-x")
        loaded = await engine_b.hydrate_runtime_telemetry(store, "sess-1", tenant_id="tenant-x")
        assert "h3_speed_mult" in loaded
        assert "store_ewma_err" in loaded
        assert "store_ewma_count" in loaded
        assert engine_b.get_observed_h3_speeds("sess-1") == engine_a.get_observed_h3_speeds("sess-1")
        assert engine_b.get_store_residuals("sess-1") == engine_a.get_store_residuals("sess-1")
        assert engine_b._store_ewma_count["sess-1"][0] == 1  # noqa: SLF001

        # Verify tenant isolation on telemetry
        engine_c = PulseCoreEngine(tenant_id="tenant-y")
        other_loaded = await engine_c.hydrate_runtime_telemetry(store, "sess-1", tenant_id="tenant-y")
        assert other_loaded == {}

    asyncio.run(_run())

    # Service DELETE /v1/engine/sessions/{id} invokes StateStore.delete_session
    mem_store = InMemoryStateStore()
    app = create_app(state_store=mem_store, tenant_id="acme")
    client = TestClient(app)
    create_resp = client.post("/v1/engine/sessions", json={"session_id": "svc-s1"})
    assert create_resp.status_code == 200
    assert asyncio.run(mem_store.get_sku_stock("svc-s1", 0, tenant_id="acme"))

    del_resp = client.delete("/v1/engine/sessions/svc-s1")
    assert del_resp.status_code == 200
    assert asyncio.run(mem_store.get_snapshot("svc-s1", tenant_id="acme")) is None
    assert asyncio.run(mem_store.get_sku_stock("svc-s1", 0, tenant_id="acme")) == {}


def test_config_contracts_defaults_and_zero_simulator_imports() -> None:
    """Verify new Settings fields, contract defaults, and strict hexagonal isolation."""
    cfg = Settings(_env_file=None)
    assert cfg.AUTH_REQUIRED is False
    assert cfg.SUPABASE_JWT_SECRET is None
    assert cfg.TENANT_API_KEYS_JSON is None
    assert cfg.DEFAULT_TENANT_ID == "default"
    assert cfg.DEFAULT_CITY_ID == "blr-se"

    assert DarkStoreState(
        store_id=0, code="DS-1", name="Test", zone="Z", x_km=0.0, z_km=0.0, lat=12.9, lon=77.6
    ).tenant_id == "default"
    assert RiderState(rider_id=1).city_id == "blr-se"
    assert OrderEvent(order_id=1, placed_min=0.0, x_km=0.0, z_km=0.0).tenant_id == "default"
    assert ActiveObstacle(
        obstacle_id="o1", obstacle_type=ObstacleType.GATE_GRIDLOCK, start_min=0.0
    ).tenant_id == "default"
    assert DomainEvent(
        event_type=DomainEventType.ORDER_PLACED, session_id="s1", sim_min=0.0
    ).city_id == "blr-se"
    assert WorldSnapshot(session_id="s1", sim_min=0.0).tenant_id == "default"
    assert DispatchPlan(session_id="s1", sim_min=0.0).city_id == "blr-se"

    forbidden = ("engine.simulator", "engine.world")
    for rel in ("engine/shared/ports.py", "engine/core/pulse_engine.py", "engine/core/service.py"):
        tree = ast.parse((REPO_ROOT / rel).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not any(alias.name.startswith(p) for p in forbidden), f"{rel}: {alias.name}"
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert not any(node.module.startswith(p) for p in forbidden), f"{rel}: {node.module}"
