"""Focused offline unit tests for Phase 1 database substrate deliverables."""

from __future__ import annotations

import asyncio
import inspect
import math
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import yaml

from db.migrate import rewrite_sql_schema
from db.pulse_db import geo as db_geo
from db.pulse_db.models import (
    BULKY_WEIGHT_THRESHOLD_KG as DB_BULKY_THRESHOLD_KG,
    DarkStoreRow,
    EngineSessionCreate,
    ObstacleCreate,
    OrderCreate,
    OrderItemInput,
    RiderIncidentCreate,
    RiderRow,
    RiderTelemetryRecord,
    SimulationRunCreate,
    SkuRow,
    TickTelemetryRecord,
)
from db.pulse_db.pool import set_tenant_context, validate_tenant_id
from db.pulse_db.repositories import (
    benchmarks,
    chaos,
    incidents,
    orders,
    riders,
    runs,
    sessions,
    skus,
    stores,
    telemetry,
)
from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG as ENGINE_BULKY_THRESHOLD_KG
from engine.shared import geo as engine_geo

REPO_ROOT = Path(__file__).resolve().parents[1]
MIGRATION_PATH = REPO_ROOT / "supabase" / "migrations" / "001_phase1_multitenancy_rls_audit.sql"
COMPOSE_PATH = REPO_ROOT / "docker-compose.yml"


class _FakeConn:
    """Minimal asyncpg-like connection stub recording SQL calls."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, tuple[Any, ...]]] = []
        self.tx_depth = 0

    @asynccontextmanager
    async def transaction(self):
        self.tx_depth += 1
        try:
            yield self
        finally:
            self.tx_depth -= 1

    async def execute(self, sql: str, *args: Any) -> str:
        self.calls.append(("execute", sql, args))
        return "INSERT 0 1"

    async def executemany(self, sql: str, args: Any) -> None:
        self.calls.append(("executemany", sql, tuple(args)))

    async def copy_records_to_table(
        self, table_name: str, *, records: Any, columns: Any
    ) -> None:
        self.calls.append(("copy", table_name, (tuple(columns), len(records))))

    async def fetch(self, sql: str, *args: Any) -> list[dict[str, Any]]:
        self.calls.append(("fetch", sql, args))
        return []

    async def fetchrow(self, sql: str, *args: Any) -> dict[str, Any] | None:
        self.calls.append(("fetchrow", sql, args))
        return None

    async def fetchval(self, sql: str, *args: Any) -> Any:
        self.calls.append(("fetchval", sql, args))
        return 1


# ---------------------------------------------------------------------------
# 1. Geo Parity: db/pulse_db/geo.py <-> engine/shared/geo.py
# ---------------------------------------------------------------------------
def test_db_geo_matches_engine_geo_exactly() -> None:
    assert db_geo.CLUSTER_CENTER_LAT == engine_geo.CLUSTER_CENTER_LAT == 12.9279
    assert db_geo.CLUSTER_CENTER_LON == engine_geo.CLUSTER_CENTER_LON == 77.6271
    assert db_geo.KM_PER_DEG_LAT == engine_geo.KM_PER_DEG_LAT == 111.32
    assert math.isclose(db_geo.KM_PER_DEG_LON, engine_geo.KM_PER_DEG_LON, rel_tol=0.0, abs_tol=1e-12)

    assert db_geo.CENTER_LAT == engine_geo.CLUSTER_CENTER_LAT
    assert db_geo.CENTER_LON == engine_geo.CLUSTER_CENTER_LON

    assert len(db_geo.DARK_STORE_COORDS) == len(engine_geo.BENGALURU_DARK_STORES) == 5
    for store in engine_geo.BENGALURU_DARK_STORES:
        db_lat, db_lon = db_geo.DARK_STORE_COORDS[store.store_id]
        assert math.isclose(db_lat, store.lat, abs_tol=1e-9)
        assert math.isclose(db_lon, store.lon, abs_tol=1e-9)

    for x_km, z_km in [(-1.65, 1.15), (0.0, 0.0), (2.05, -1.65)]:
        lat_db, lon_db = db_geo.km_to_latlon(x_km, z_km)
        lat_eng, lon_eng = engine_geo.local_km_to_latlon(x_km, z_km)
        assert math.isclose(lat_db, lat_eng, abs_tol=1e-12)
        assert math.isclose(lon_db, lon_eng, abs_tol=1e-12)
        rx, rz = db_geo.latlon_to_km(lat_db, lon_db)
        assert math.isclose(rx, x_km, abs_tol=1e-9)
        assert math.isclose(rz, z_km, abs_tol=1e-9)

    assert db_geo.make_point_wkt(77.6245, 12.9352) == "SRID=4326;POINT(77.624500 12.935200)"
    with pytest.raises(ValueError):
        db_geo.make_point_wkt(181.0, 12.9)
    with pytest.raises(ValueError):
        db_geo.make_point_wkt(77.6, -91.0)


# ---------------------------------------------------------------------------
# 2. docker-compose.yml structure & profiles
# ---------------------------------------------------------------------------
def test_docker_compose_defines_redis_and_optional_profiles() -> None:
    assert COMPOSE_PATH.is_file(), "docker-compose.yml is missing"
    data = yaml.safe_load(COMPOSE_PATH.read_text(encoding="utf-8"))
    services = data["services"]

    assert "redis" in services
    redis_svc = services["redis"]
    assert str(redis_svc["image"]).startswith("redis:7")
    assert not redis_svc.get("profiles")
    assert any(str(p).endswith(":6379") for p in redis_svc["ports"])

    pg_svc = services["postgres"]
    assert "postgis" in str(pg_svc["image"]).lower()
    assert "postgres" in pg_svc["profiles"]
    assert "POSTGRES_USER" in pg_svc["environment"]
    assert "POSTGRES_PASSWORD" in pg_svc["environment"]
    assert "POSTGRES_DB" in pg_svc["environment"]

    osrm_svc = services["osrm-bengaluru"]
    assert "osrm" in osrm_svc["profiles"]
    assert any(str(p).endswith(":5000") for p in osrm_svc["ports"])


# ---------------------------------------------------------------------------
# 3. Phase 1 SQL Migration safety, RLS, audit table & schema rewrite
# ---------------------------------------------------------------------------
def test_phase1_migration_sql_contract_and_safety() -> None:
    assert MIGRATION_PATH.is_file(), f"Missing {MIGRATION_PATH}"
    sql = MIGRATION_PATH.read_text(encoding="utf-8")
    upper = sql.upper()

    # Forbidden destructive / server-side file operations
    assert "COPY FROM" not in upper
    assert "\\COPY" not in upper
    assert "DROP TABLE" not in upper
    assert "TRUNCATE TABLE" not in upper
    assert "DELETE FROM" not in upper

    # Multi-tenancy columns & guards
    assert "to_regclass(" in sql
    assert "ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT %L" in sql
    assert "'default'" in sql
    assert "ADD COLUMN IF NOT EXISTS city_id TEXT NOT NULL DEFAULT %L" in sql
    assert "'blr-se'" in sql
    for tbl in ("dark_stores", "engine_sessions", "simulation_runs", "orders", "riders"):
        assert f"'{tbl}'" in sql

    # SKU code mapping + index
    assert "ADD COLUMN IF NOT EXISTS sku_code TEXT" in sql
    assert "idx_skus_sku_code" in sql
    assert "idx_skus_tenant_sku_code" in sql
    assert "'sku-milk'" in sql

    # RLS isolation keyed to app.tenant_id
    assert "ENABLE ROW LEVEL SECURITY" in upper
    assert "FORCE ROW LEVEL SECURITY" not in upper
    assert "NULLIF(current_setting('app.tenant_id', true), '')" in sql

    # Append-only mcp_audit_log with all required columns and role-guarded revokes
    assert "CREATE TABLE IF NOT EXISTS pulse.mcp_audit_log" in sql
    for col in (
        "id",
        "ts",
        "tenant_id",
        "mcp_client_id",
        "actor_sub",
        "token_jti",
        "tool_name",
        "args_sha256",
        "elicitation_id",
        "decision_outcome",
        "latency_ms",
    ):
        assert re.search(rf"\b{col}\b", sql), f"Missing column {col} in mcp_audit_log"
    assert "REVOKE UPDATE, DELETE, TRUNCATE ON" in upper
    for role in ("pulse_app", "pulse_copilot_ro", "authenticated", "anon"):
        assert f"'{role}'" in sql

    # Compatibility with db.migrate.rewrite_sql_schema
    rewritten = rewrite_sql_schema(sql, "pulse_test_9999")
    assert "pulse_test_9999.mcp_audit_log" in rewritten
    assert "pulse_test_9999.skus" in rewritten
    assert "CREATE SCHEMA IF NOT EXISTS pulse_test_9999;" in rewritten
    assert "pulse." not in rewritten


# ---------------------------------------------------------------------------
# 4. pool.set_tenant_context & validate_tenant_id
# ---------------------------------------------------------------------------
def test_set_tenant_context_and_validation() -> None:
    conn = _FakeConn()
    result = asyncio.run(set_tenant_context(conn, "acme-blr_01"))
    assert result == "acme-blr_01"
    assert conn.calls == [
        ("execute", "SELECT set_config('app.tenant_id', $1, true)", ("acme-blr_01",))
    ]

    assert validate_tenant_id("  default  ") == "default"
    for bad in ("", "   ", "acme; DROP TABLE orders", "-leading-dash", "a b"):
        with pytest.raises(ValueError):
            validate_tenant_id(bad)


# ---------------------------------------------------------------------------
# 5. Models: bulky threshold parity (8.0 kg), sku_code, optional tenant_id
# ---------------------------------------------------------------------------
def test_models_bulky_threshold_and_optional_tenant_id() -> None:
    assert DB_BULKY_THRESHOLD_KG == ENGINE_BULKY_THRESHOLD_KG == 8.0

    non_bulky = SkuRow(
        sku_id=1,
        name="Atta 8kg",
        category="Staples",
        abc_class="A",
        price_inr=Decimal("400.00"),
        weight_kg=Decimal("8.00"),
        zone="HEAVY",
        sku_code="sku-atta-8",
    )
    bulky = SkuRow(
        sku_id=2,
        name="Rice Sack 10kg",
        category="Staples",
        abc_class="B",
        price_inr=Decimal("900.00"),
        weight_kg=Decimal("10.00"),
        zone="HEAVY",
        sku_code="sku-rice-10",
    )
    assert non_bulky.is_bulky is False
    assert bulky.is_bulky is True
    assert non_bulky.sku_code == "sku-atta-8"
    assert non_bulky.tenant_id is None

    # Backward compatibility: existing constructors omit tenant_id/city_id
    ds = DarkStoreRow(store_id=0, name="DS-1", lat=12.93, lon=77.62, picker_capacity=8)
    rider = RiderRow(rider_id=1, shift_id=1)
    sess = EngineSessionCreate(mode="HYBRID")
    run = SimulationRunCreate(scenario_id="SC-01", policy_mode="PULSE", config_sha256="a" * 64)
    order = OrderCreate(
        order_id=1,
        run_id=uuid4(),
        placed_at_min=10.0,
        lat=12.93,
        lon=77.62,
        eta_pred_min=8.0,
    )
    assert ds.tenant_id is None and ds.city_id is None
    assert rider.tenant_id is None and rider.city_id is None
    assert sess.tenant_id is None and sess.city_id is None
    assert run.tenant_id is None and run.city_id is None
    assert order.tenant_id is None and order.city_id is None


# ---------------------------------------------------------------------------
# 6. Repositories: backward compatibility & tenant_id scoping
# ---------------------------------------------------------------------------
def test_repositories_preserve_default_and_scope_when_tenant_given() -> None:
    run_id = uuid4()
    sess_id = uuid4()
    now = datetime(2026, 12, 23, 9, 0, tzinfo=timezone.utc)

    # Default (no tenant_id): no set_config, no tenant_id column written
    c_default = _FakeConn()
    asyncio.run(
        orders.create_order(
            OrderCreate(
                order_id=42,
                run_id=run_id,
                placed_at_min=5.0,
                lat=12.93,
                lon=77.62,
                eta_pred_min=7.5,
            ),
            items=[OrderItemInput(line_no=1, sku_id=1, qty=1, unit_price_inr=Decimal("74.00"))],
            conn=c_default,
            schema="pulse",
        )
    )
    assert all("set_config" not in call[1] for call in c_default.calls)
    assert all("tenant_id" not in call[1] for call in c_default.calls)

    # Scoped tenant_id: binds app.tenant_id and writes tenant_id
    c_tenant = _FakeConn()
    asyncio.run(
        orders.create_order(
            OrderCreate(
                order_id=43,
                run_id=run_id,
                placed_at_min=6.0,
                lat=12.93,
                lon=77.62,
                eta_pred_min=7.5,
                tenant_id="tenant-alpha",
            ),
            items=[OrderItemInput(line_no=1, sku_id=1, qty=1, unit_price_inr=Decimal("74.00"))],
            conn=c_tenant,
            schema="pulse",
        )
    )
    assert any(
        call[0] == "execute"
        and "set_config('app.tenant_id', $1, true)" in call[1]
        and call[2] == ("tenant-alpha",)
        for call in c_tenant.calls
    )
    assert any("INSERT INTO pulse.orders" in call[1] and "tenant_id" in call[1] for call in c_tenant.calls)

    # sku_code lookup + tenant scoping across remaining repositories
    c_ops = _FakeConn()
    asyncio.run(skus.get_sku_by_code("sku-milk", tenant_id="tenant-alpha", conn=c_ops, schema="pulse"))
    assert any("sku_code = $6" in call[1] and "tenant_id = $5" in call[1] for call in c_ops.calls)

    asyncio.run(stores.list_dark_stores(conn=c_ops, tenant_id="tenant-alpha", schema="pulse"))
    asyncio.run(riders.list_riders(conn=c_ops, tenant_id="tenant-alpha", schema="pulse"))
    asyncio.run(
        incidents.record_incident(
            RiderIncidentCreate(run_id=run_id, rider_id=1, sim_min=10.0, incident_type="BREAKDOWN"),
            tenant_id="tenant-alpha",
            conn=c_ops,
            schema="pulse",
        )
    )
    asyncio.run(
        telemetry.bulk_insert_tick_telemetry(
            [
                TickTelemetryRecord(
                    ts=now,
                    run_id=run_id,
                    sim_min=1.0,
                    regime="NORMAL",
                    active_orders=3,
                    backlog_count=0,
                    solver_ms=12.0,
                    rolling_sla_pct=96.0,
                    rolling_eta_mae=0.8,
                )
            ],
            tenant_id="tenant-alpha",
            conn=c_ops,
            schema="pulse",
        )
    )
    assert any(
        call[0] == "copy" and "tenant_id" in call[2][0]
        for call in c_ops.calls
    )

    # Mixed tenant_id in telemetry batch fails loudly
    with pytest.raises(ValueError, match="Mixed tenant_id"):
        asyncio.run(
            telemetry.bulk_insert_rider_telemetry(
                [
                    RiderTelemetryRecord(
                        ts=now,
                        run_id=run_id,
                        rider_id=1,
                        status="IDLE",
                        speed_kmh=0.0,
                        consec_work_min=0.0,
                        on_break=False,
                        lat=12.93,
                        lon=77.62,
                        tenant_id="tenant-a",
                    ),
                    RiderTelemetryRecord(
                        ts=now,
                        run_id=run_id,
                        rider_id=2,
                        status="IDLE",
                        speed_kmh=0.0,
                        consec_work_min=0.0,
                        on_break=False,
                        lat=12.93,
                        lon=77.62,
                        tenant_id="tenant-b",
                    ),
                ],
                conn=c_ops,
                schema="pulse",
            )
        )

    # Ensure benchmarks/sessions/runs/chaos accept tenant_id kwargs cleanly
    for fn in (
        benchmarks.create_job,
        sessions.create_session,
        runs.create_run,
        chaos.inject_obstacle,
    ):
        param = inspect.signature(fn).parameters.get("tenant_id")
        assert param is not None and param.kind == inspect.Parameter.KEYWORD_ONLY
    assert ObstacleCreate(
        session_id=sess_id,
        obstacle_type="WEATHER_STORM",
        start_sim_min=10.0,
        tenant_id="tenant-alpha",
    ).tenant_id == "tenant-alpha"
