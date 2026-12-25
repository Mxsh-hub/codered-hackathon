"""Offline contract tests for Phase 4 cities & cold-chain migration and repository."""

from __future__ import annotations

import asyncio
import inspect
import json
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from db.migrate import rewrite_sql_schema
from db.pulse_db.repositories import cities as cities_repo
from db.pulse_db.repositories.cities import CityRow

REPO_ROOT = Path(__file__).resolve().parents[1]
MIGRATION_PATH = (
    REPO_ROOT / "supabase" / "migrations" / "003_phase4_cities_and_cold_chain.sql"
)


class _FakeConn:
    """Minimal asyncpg-like connection stub recording SQL calls and tx depth."""

    def __init__(
        self,
        *,
        fetchrow_result: dict[str, Any] | None = None,
        fetch_result: list[dict[str, Any]] | None = None,
    ) -> None:
        self.calls: list[tuple[str, str, tuple[Any, ...], int]] = []
        self.tx_depth = 0
        self._fetchrow_result = fetchrow_result
        self._fetch_result = fetch_result if fetch_result is not None else []

    @asynccontextmanager
    async def transaction(self):
        self.tx_depth += 1
        try:
            yield self
        finally:
            self.tx_depth -= 1

    async def execute(self, sql: str, *args: Any) -> str:
        self.calls.append(("execute", sql, args, self.tx_depth))
        return "SELECT 1"

    async def fetchrow(self, sql: str, *args: Any) -> dict[str, Any] | None:
        self.calls.append(("fetchrow", sql, args, self.tx_depth))
        return self._fetchrow_result

    async def fetch(self, sql: str, *args: Any) -> list[dict[str, Any]]:
        self.calls.append(("fetch", sql, args, self.tx_depth))
        return self._fetch_result


class _FakePool:
    """Minimal asyncpg-like pool yielding a preconfigured `_FakeConn`."""

    def __init__(self, conn: _FakeConn) -> None:
        self._conn = conn

    @asynccontextmanager
    async def acquire(self):
        yield self._conn


# ---------------------------------------------------------------------------
# 1. Phase 4 SQL migration safety, RLS, cold-chain CHECKs, presets & rewrite
# ---------------------------------------------------------------------------
def test_phase4_migration_sql_contract_and_safety() -> None:
    assert MIGRATION_PATH.is_file(), f"Missing {MIGRATION_PATH}"
    sql = MIGRATION_PATH.read_text(encoding="utf-8")
    upper = sql.upper()

    # Forbidden destructive / policy-drop / bulk-load operations
    assert "DROP POLICY" not in upper
    assert "DROP TABLE" not in upper
    assert "TRUNCATE TABLE" not in upper
    assert "DELETE FROM" not in upper
    assert "COPY FROM" not in upper
    assert "\\COPY" not in upper
    assert "FORCE ROW LEVEL SECURITY" not in upper
    assert "GRANT DELETE" not in upper
    assert "GRANT TRUNCATE" not in upper
    assert "GRANT ALL" not in upper

    # pulse.cities table & columns
    assert "CREATE TABLE IF NOT EXISTS pulse.cities" in sql
    for col in (
        "city_id",
        "tenant_id",
        "display_name",
        "center_lat",
        "center_lon",
        "circuity_factor",
        "timezone",
        "h3_resolution",
        "is_preset",
        "stores_json",
        "created_at",
    ):
        assert re.search(rf"\b{col}\b", sql), f"Missing pulse.cities column {col}"
    assert "PRIMARY KEY (tenant_id, city_id)" in sql
    assert re.search(r"circuity_factor[^\n,]*DEFAULT\s+1\.32", sql)
    assert re.search(r"timezone[^\n,]*DEFAULT\s+'Asia/Kolkata'", sql)
    assert re.search(r"h3_resolution[^\n,]*DEFAULT\s+8", sql)
    assert re.search(r"is_preset[^\n,]*DEFAULT\s+FALSE", sql)
    assert re.search(r"stores_json[^\n,]*DEFAULT\s+'\[\]'::jsonb", sql)

    # Indexes
    assert "CREATE INDEX IF NOT EXISTS idx_cities_tenant" in sql
    assert "ON pulse.cities (tenant_id)" in sql
    assert "idx_dark_stores_tenant_city" in sql
    assert "(tenant_id, city_id)" in sql

    # RLS + guarded policy with preset visibility in USING only
    assert "ALTER TABLE pulse.cities ENABLE ROW LEVEL SECURITY;" in sql
    assert "FROM pg_policies" in sql
    assert "pulse_tenant_isolation" in sql
    assert "OR (is_preset = TRUE AND tenant_id = 'default')" in sql
    assert (
        "COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'default')"
        in sql
    )
    with_check_match = re.search(r"WITH CHECK\s*\((.*?)\)\s*\$pol\$", sql, re.DOTALL)
    assert with_check_match is not None
    assert "is_preset" not in with_check_match.group(1)

    # Least-privilege role-guarded grants
    assert "REVOKE ALL ON pulse.cities FROM PUBLIC;" in sql
    for role in ("anon", "authenticated", "pulse_copilot_ro", "pulse_app"):
        assert f"'{role}'" in sql
    assert "REVOKE ALL ON %I.%I FROM %I" in sql
    assert "IF v_role = 'pulse_app' THEN" in sql
    assert "GRANT SELECT, INSERT, UPDATE ON %I.%I TO %I" in sql

    # Cold-chain columns + guarded CHECK constraints
    assert "'skus'" in sql
    assert "'store_inventory_snapshot'" in sql
    assert "storage_class TEXT NOT NULL DEFAULT %L" in sql
    assert "shelf_life_hours_remaining DOUBLE PRECISION NOT NULL DEFAULT 720.0" in sql
    assert "FROM pg_constraint" in sql
    for cls_name in ("AMBIENT", "CHILLED_4C", "FROZEN_MINUS18C"):
        assert cls_name in sql
    assert "chk_skus_storage_class" in sql
    assert "chk_store_inventory_storage_class" in sql

    # Category/keyword backfill rules & propagation
    assert "(ice cream|frozen|kulfi|gelato|peas|nuggets|fries)" in sql
    assert "dairy & breakfast" in sql.lower()
    assert "fruits & veg" in sql.lower()
    assert "bakery" in sql.lower()
    for hours in ("168.0", "48.0", "36.0", "24.0", "720.0"):
        assert hours in sql
    assert "inv.sku_id = s.sku_id" in sql

    # 4 seeded presets with ON CONFLICT DO NOTHING
    for preset_id, lat, lon in (
        ("blr-se", "12.9279", "77.6271"),
        ("bom-bandra", "19.0330", "72.8355"),
        ("del-gurugram", "28.4595", "77.0266"),
        ("hyd-hitec", "17.4435", "78.3772"),
    ):
        assert f"'{preset_id}'" in sql
        assert lat in sql
        assert lon in sql
    assert "ON CONFLICT (tenant_id, city_id) DO NOTHING;" in sql

    # Compatibility with db.migrate.rewrite_sql_schema
    rewritten = rewrite_sql_schema(sql, "pulse_test_9999")
    assert "CREATE SCHEMA IF NOT EXISTS pulse_test_9999;" in rewritten
    assert "pulse_test_9999.cities" in rewritten
    assert "to_regclass('pulse_test_9999.skus')" in rewritten
    assert "to_regclass('pulse_test_9999.store_inventory_snapshot')" in rewritten
    assert "'pulse_test_9999.' || v_entry.tbl_name" in rewritten
    assert "pulse." not in rewritten


# ---------------------------------------------------------------------------
# 2. CityRow model & async repository signatures
# ---------------------------------------------------------------------------
def test_city_model_and_repository_signatures() -> None:
    row = CityRow(
        city_id="blr-se",
        display_name="SE Bengaluru",
        center_lat=12.9279,
        center_lon=77.6271,
    )
    assert row.tenant_id == "default"
    assert row.circuity_factor == 1.32
    assert row.timezone == "Asia/Kolkata"
    assert row.h3_resolution == 8
    assert row.is_preset is False
    assert row.stores_json == []

    for fn in (
        cities_repo.list_cities,
        cities_repo.get_city,
        cities_repo.upsert_city,
    ):
        assert inspect.iscoroutinefunction(fn)
        sig = inspect.signature(fn)
        for kw in ("tenant_id", "conn", "schema"):
            param = sig.parameters.get(kw)
            assert param is not None, f"Missing {kw} on {fn.__name__}"
            assert param.kind == inspect.Parameter.KEYWORD_ONLY
        assert sig.parameters["tenant_id"].default == "default"


# ---------------------------------------------------------------------------
# 3. Repository tenant context, presets-first ordering & validation
# ---------------------------------------------------------------------------
def test_cities_repository_tenant_context_and_queries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 24, 16, 0, tzinfo=timezone.utc)
    preset_stores = [
        {"store_id": 0, "code": "DS-1", "name": "Koramangala", "lat": 12.93, "lon": 77.62}
    ]
    preset_row = {
        "city_id": "blr-se",
        "tenant_id": "default",
        "display_name": "SE Bengaluru",
        "center_lat": 12.9279,
        "center_lon": 77.6271,
        "circuity_factor": 1.32,
        "timezone": "Asia/Kolkata",
        "h3_resolution": 8,
        "is_preset": True,
        "stores_json": json.dumps(preset_stores),
        "created_at": now,
    }
    custom_row = {
        "city_id": "pun-kp",
        "tenant_id": "tenant-alpha",
        "display_name": "Pune Koregaon Park",
        "center_lat": 18.5362,
        "center_lon": 73.8939,
        "circuity_factor": 1.34,
        "timezone": "Asia/Kolkata",
        "h3_resolution": 8,
        "is_preset": False,
        "stores_json": json.dumps(
            [{"store_id": 0, "code": "DS-1", "name": "KP North", "lat": 18.54, "lon": 73.89}]
        ),
        "created_at": now,
    }

    # list_cities orders presets-first and binds tenant context inside tx
    conn_list = _FakeConn(fetch_result=[preset_row, custom_row])
    listed = asyncio.run(
        cities_repo.list_cities(
            tenant_id="tenant-alpha", conn=conn_list, schema="pulse"
        )
    )
    assert [c.city_id for c in listed] == ["blr-se", "pun-kp"]
    assert listed[0].is_preset is True
    assert listed[0].stores_json == preset_stores
    assert conn_list.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    op, sql, args, tx_depth = conn_list.calls[1]
    assert op == "fetch"
    assert tx_depth == 1
    assert "FROM pulse.cities" in sql
    assert "WHERE tenant_id = $1 OR (is_preset = TRUE AND tenant_id = 'default')" in sql
    assert "ORDER BY is_preset DESC, city_id ASC" in sql
    assert args == ("tenant-alpha",)

    # get_city via global pool fallback prefers tenant row over default preset
    conn_pool = _FakeConn(fetchrow_result=custom_row)
    monkeypatch.setattr(cities_repo, "get_pool", lambda: _FakePool(conn_pool))
    monkeypatch.setattr(cities_repo, "get_active_schema", lambda: "pulse")

    fetched = asyncio.run(cities_repo.get_city("pun-kp", tenant_id="tenant-alpha"))
    assert isinstance(fetched, CityRow)
    assert fetched.city_id == "pun-kp"
    assert conn_pool.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    assert "ORDER BY CASE WHEN tenant_id = $1 THEN 0 ELSE 1 END" in conn_pool.calls[1][1]
    assert conn_pool.calls[1][2] == ("tenant-alpha", "pun-kp")

    conn_missing = _FakeConn(fetchrow_result=None)
    assert (
        asyncio.run(
            cities_repo.get_city(
                "unknown-city", tenant_id="tenant-alpha", conn=conn_missing
            )
        )
        is None
    )

    # upsert_city ignores spoofed tenant_id, strips preset flag for non-default tenant, accepts `stores`
    conn_upsert = _FakeConn(fetchrow_result=custom_row)
    saved = asyncio.run(
        cities_repo.upsert_city(
            {
                "city_id": "pun-kp",
                "tenant_id": "spoofed-tenant",
                "display_name": "Pune Koregaon Park",
                "center_lat": 18.5362,
                "center_lon": 73.8939,
                "is_preset": True,
                "stores": [
                    {"store_id": 0, "code": "DS-1", "name": "KP North", "lat": 18.54, "lon": 73.89}
                ],
            },
            tenant_id="tenant-alpha",
            conn=conn_upsert,
            schema="pulse",
        )
    )
    assert saved.tenant_id == "tenant-alpha"
    assert conn_upsert.calls[0][2] == ("tenant-alpha",)
    upsert_sql, upsert_args = conn_upsert.calls[1][1], conn_upsert.calls[1][2]
    assert "INSERT INTO pulse.cities" in upsert_sql
    assert "ON CONFLICT (tenant_id, city_id) DO UPDATE" in upsert_sql
    assert "WHERE pulse.cities.tenant_id = $1" in upsert_sql
    assert upsert_args[0] == "tenant-alpha"
    assert upsert_args[1] == "pun-kp"
    assert upsert_args[8] is False  # non-default tenant cannot mark is_preset=True
    assert json.loads(upsert_args[9])[0]["code"] == "DS-1"

    # default tenant may persist is_preset=True
    conn_default = _FakeConn(fetchrow_result=preset_row)
    asyncio.run(
        cities_repo.upsert_city(
            {
                "city_id": "blr-se",
                "display_name": "SE Bengaluru",
                "center_lat": 12.9279,
                "center_lon": 77.6271,
                "is_preset": True,
            },
            tenant_id="default",
            conn=conn_default,
            schema="pulse",
        )
    )
    assert conn_default.calls[1][2][8] is True

    # RETURNING None surfaces ValueError
    conn_none = _FakeConn(fetchrow_result=None)
    with pytest.raises(ValueError, match="could not be upserted"):
        asyncio.run(
            cities_repo.upsert_city(
                {
                    "city_id": "pun-kp",
                    "display_name": "Pune",
                    "center_lat": 18.5,
                    "center_lon": 73.8,
                },
                tenant_id="tenant-beta",
                conn=conn_none,
                schema="pulse",
            )
        )

    # Validation errors fail eagerly before touching DB
    conn_bad = _FakeConn()
    with pytest.raises(ValueError, match="Invalid tenant_id"):
        asyncio.run(
            cities_repo.list_cities(
                tenant_id="bad; DROP TABLE cities", conn=conn_bad
            )
        )
    with pytest.raises(ValueError, match="Invalid city_id"):
        asyncio.run(cities_repo.get_city("   ", conn=conn_bad))
    with pytest.raises(ValueError, match="Invalid display_name"):
        asyncio.run(
            cities_repo.upsert_city(
                {"city_id": "x", "display_name": " ", "center_lat": 12.0, "center_lon": 77.0},
                conn=conn_bad,
            )
        )
    with pytest.raises(ValueError, match="center_lat out of range"):
        asyncio.run(
            cities_repo.upsert_city(
                {"city_id": "x", "display_name": "X", "center_lat": 95.0, "center_lon": 77.0},
                conn=conn_bad,
            )
        )
    with pytest.raises(ValueError, match="center_lon out of range"):
        asyncio.run(
            cities_repo.upsert_city(
                {"city_id": "x", "display_name": "X", "center_lat": 12.0, "center_lon": -190.0},
                conn=conn_bad,
            )
        )
    with pytest.raises(ValueError, match="JSON array"):
        asyncio.run(
            cities_repo.upsert_city(
                {
                    "city_id": "x",
                    "display_name": "X",
                    "center_lat": 12.0,
                    "center_lon": 77.0,
                    "stores_json": '{"not": "a list"}',
                },
                conn=conn_bad,
            )
        )
    assert conn_bad.calls == []
