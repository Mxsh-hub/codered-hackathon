"""Offline contract tests for Phase 3 replay & cost-config migration and repository."""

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
from db.pulse_db.repositories import replay as replay_repo
from db.pulse_db.repositories.replay import ReplayJobRow, TenantCostConfigRow

REPO_ROOT = Path(__file__).resolve().parents[1]
MIGRATION_PATH = (
    REPO_ROOT / "supabase" / "migrations" / "002_phase3_replay_and_cost_configs.sql"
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
# 1. Phase 3 SQL migration safety, RLS, grants & schema rewrite contract
# ---------------------------------------------------------------------------
def test_phase3_migration_sql_contract_and_safety() -> None:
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

    # Tables & columns
    assert "CREATE TABLE IF NOT EXISTS pulse.replay_jobs" in sql
    assert "CREATE TABLE IF NOT EXISTS pulse.tenant_cost_configs" in sql

    for col in (
        "job_id",
        "tenant_id",
        "source_type",
        "source_name",
        "preset_id",
        "provenance",
        "input_sha256",
        "stream_sha256",
        "status",
        "progress_pct",
        "orders_loaded",
        "duration_min",
        "summary_json",
        "artifact_uri",
        "error_text",
        "warnings_json",
        "elapsed_sec",
        "created_at",
        "completed_at",
    ):
        assert re.search(rf"\b{col}\b", sql), f"Missing replay_jobs column {col}"

    expected_cost_defaults = {
        "currency_code": "'INR'",
        "realized_capture_pct": "65.0",
        "aov_inr": "380.0",
        "sla_penalty_inr": "15.0",
        "rider_hourly_cost_inr": "100.0",
        "fuel_cost_per_km_inr": "4.5",
        "batch_extra_stop_bonus_inr": "12.0",
        "picker_labor_per_order_inr": "9.5",
        "flex_nudge_credit_inr": "10.0",
        "cancelled_order_loss_inr": "45.0",
        "co2_kg_per_km": "0.082",
        "gross_margin_pct": "22.0",
        "orders_per_store_per_day": "1200",
        "stores_count": "5",
        "days_per_month": "30.0",
    }
    for col, default_lit in expected_cost_defaults.items():
        pattern = rf"\b{col}\b[^\n,]*DEFAULT\s+{re.escape(default_lit)}"
        assert re.search(pattern, sql), f"Missing default {default_lit} for {col}"
    assert re.search(r"\bupdated_at\b[^\n,]*TIMESTAMPTZ", sql)

    # Indexes
    assert "CREATE INDEX IF NOT EXISTS idx_replay_jobs_tenant_created" in sql
    assert "(tenant_id, created_at DESC)" in sql
    assert "CREATE INDEX IF NOT EXISTS idx_replay_jobs_tenant_status" in sql
    assert "(tenant_id, status)" in sql

    # RLS + idempotent guarded policy creation
    assert "ALTER TABLE pulse.replay_jobs ENABLE ROW LEVEL SECURITY;" in sql
    assert "ALTER TABLE pulse.tenant_cost_configs ENABLE ROW LEVEL SECURITY;" in sql
    assert "FROM pg_policies" in sql
    assert "pulse_tenant_isolation" in sql
    assert (
        "COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'default')"
        in sql
    )

    # Least-privilege role-guarded grants
    assert "REVOKE ALL ON pulse.replay_jobs FROM PUBLIC;" in sql
    assert "REVOKE ALL ON pulse.tenant_cost_configs FROM PUBLIC;" in sql
    for role in ("anon", "authenticated", "pulse_copilot_ro", "pulse_app"):
        assert f"'{role}'" in sql
    assert "REVOKE ALL ON %I.%I FROM %I" in sql
    assert "IF v_role = 'pulse_app' THEN" in sql
    assert "GRANT SELECT, INSERT, UPDATE ON %I.%I TO %I" in sql
    assert "GRANT DELETE" not in upper
    assert "GRANT TRUNCATE" not in upper
    assert "GRANT ALL" not in upper

    # Compatibility with db.migrate.rewrite_sql_schema
    rewritten = rewrite_sql_schema(sql, "pulse_test_9999")
    assert "CREATE SCHEMA IF NOT EXISTS pulse_test_9999;" in rewritten
    assert "pulse_test_9999.replay_jobs" in rewritten
    assert "pulse_test_9999.tenant_cost_configs" in rewritten
    assert "pulse." not in rewritten


# ---------------------------------------------------------------------------
# 2. Models & async repository signatures
# ---------------------------------------------------------------------------
def test_models_and_repository_signatures() -> None:
    cfg = TenantCostConfigRow()
    assert cfg.tenant_id == "default"
    assert cfg.currency_code == "INR"
    assert cfg.realized_capture_pct == 65.0
    assert cfg.aov_inr == 380.0
    assert cfg.sla_penalty_inr == 15.0
    assert cfg.rider_hourly_cost_inr == 100.0
    assert cfg.fuel_cost_per_km_inr == 4.5
    assert cfg.batch_extra_stop_bonus_inr == 12.0
    assert cfg.picker_labor_per_order_inr == 9.5
    assert cfg.flex_nudge_credit_inr == 10.0
    assert cfg.cancelled_order_loss_inr == 45.0
    assert cfg.co2_kg_per_km == 0.082
    assert cfg.gross_margin_pct == 22.0
    assert cfg.orders_per_store_per_day == 1200
    assert cfg.stores_count == 5
    assert cfg.days_per_month == 30.0

    job = ReplayJobRow(job_id="rep-001")
    assert job.tenant_id == "default"
    assert job.status == "pending"
    assert job.warnings_json == []

    for fn in (
        replay_repo.upsert_replay_job,
        replay_repo.get_replay_job,
        replay_repo.list_replay_jobs,
        replay_repo.get_tenant_cost_config,
        replay_repo.upsert_tenant_cost_config,
    ):
        assert inspect.iscoroutinefunction(fn)
        tenant_param = inspect.signature(fn).parameters.get("tenant_id")
        assert tenant_param is not None
        assert tenant_param.kind == inspect.Parameter.KEYWORD_ONLY
        assert tenant_param.default == "default"


# ---------------------------------------------------------------------------
# 3. Repository tenant context, SQL scoping & serialization (fake conn/pool)
# ---------------------------------------------------------------------------
def test_replay_job_repository_tenant_context_and_queries() -> None:
    now = datetime(2026, 12, 24, 15, 0, tzinfo=timezone.utc)
    sample_row = {
        "job_id": "rep-123",
        "tenant_id": "tenant-alpha",
        "source_type": "upload",
        "source_name": "orders.csv",
        "preset_id": None,
        "provenance": "uploaded_replay",
        "input_sha256": "a" * 64,
        "stream_sha256": "b" * 64,
        "status": "completed",
        "progress_pct": 100.0,
        "orders_loaded": 204,
        "duration_min": 1440.0,
        "summary_json": json.dumps({"strict_10min_delta_pp": 8.4}),
        "artifact_uri": "data/parquet/replays/rep-123.parquet",
        "error_text": None,
        "warnings_json": json.dumps(["phantom-inventory warning"]),
        "elapsed_sec": 1.25,
        "created_at": now,
        "completed_at": now,
    }

    conn_upsert = _FakeConn(fetchrow_result=sample_row)
    upserted = asyncio.run(
        replay_repo.upsert_replay_job(
            {
                "job_id": "rep-123",
                "tenant_id": "spoofed-tenant",
                "source_type": "upload",
                "source_name": "orders.csv",
                "status": "completed",
                "progress_pct": 100.0,
                "orders_loaded": 204,
                "duration_min": 1440.0,
                "summary_json": {"strict_10min_delta_pp": 8.4},
                "warnings_json": ["phantom-inventory warning"],
                "created_at_utc": "2026-12-24T15:00:00Z",
                "completed_at_utc": "2026-12-24T15:00:00Z",
            },
            tenant_id="tenant-alpha",
            conn=conn_upsert,
            schema="pulse",
        )
    )
    assert isinstance(upserted, ReplayJobRow)
    assert upserted.tenant_id == "tenant-alpha"
    assert upserted.summary_json == {"strict_10min_delta_pp": 8.4}
    assert upserted.warnings_json == ["phantom-inventory warning"]

    assert conn_upsert.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    op, sql, args, tx_depth = conn_upsert.calls[1]
    assert op == "fetchrow"
    assert tx_depth == 1
    assert "INSERT INTO pulse.replay_jobs" in sql
    assert "WHERE pulse.replay_jobs.tenant_id = $2" in sql
    assert args[1] == "tenant-alpha"
    assert json.loads(args[12]) == {"strict_10min_delta_pp": 8.4}
    assert json.loads(args[15]) == ["phantom-inventory warning"]
    assert isinstance(args[17], datetime)
    assert isinstance(args[18], datetime)

    # Conflict owned by another tenant yields None from RETURNING -> ValueError
    conn_conflict = _FakeConn(fetchrow_result=None)
    with pytest.raises(ValueError, match="could not be upserted"):
        asyncio.run(
            replay_repo.upsert_replay_job(
                {"job_id": "rep-123"},
                tenant_id="tenant-beta",
                conn=conn_conflict,
                schema="pulse",
            )
        )

    # get_replay_job filters explicitly on WHERE tenant_id = $1
    conn_get = _FakeConn(fetchrow_result=sample_row)
    fetched = asyncio.run(
        replay_repo.get_replay_job(
            "rep-123", tenant_id="tenant-alpha", conn=conn_get, schema="pulse"
        )
    )
    assert fetched is not None and fetched.job_id == "rep-123"
    assert conn_get.calls[0][1] == "SELECT set_config('app.tenant_id', $1, true)"
    assert conn_get.calls[0][2] == ("tenant-alpha",)
    assert "WHERE tenant_id = $1 AND job_id = $2" in conn_get.calls[1][1]
    assert conn_get.calls[1][2] == ("tenant-alpha", "rep-123")

    # list_replay_jobs scopes tenant_id and clamps limit
    conn_list = _FakeConn(fetch_result=[sample_row])
    items = asyncio.run(
        replay_repo.list_replay_jobs(
            tenant_id="tenant-alpha", limit=9999, conn=conn_list, schema="pulse"
        )
    )
    assert len(items) == 1 and items[0].job_id == "rep-123"
    assert conn_list.calls[0][2] == ("tenant-alpha",)
    assert "WHERE tenant_id = $1" in conn_list.calls[1][1]
    assert conn_list.calls[1][2] == ("tenant-alpha", 500)


def test_cost_config_repository_and_pool_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 24, 15, 0, tzinfo=timezone.utc)
    cfg_row = {
        "tenant_id": "tenant-alpha",
        "currency_code": "USD",
        "realized_capture_pct": 70.0,
        "aov_inr": 420.0,
        "sla_penalty_inr": 20.0,
        "rider_hourly_cost_inr": 110.0,
        "fuel_cost_per_km_inr": 5.0,
        "batch_extra_stop_bonus_inr": 12.0,
        "picker_labor_per_order_inr": 9.5,
        "flex_nudge_credit_inr": 10.0,
        "cancelled_order_loss_inr": 45.0,
        "co2_kg_per_km": 0.082,
        "gross_margin_pct": 24.0,
        "orders_per_store_per_day": 1500,
        "stores_count": 12,
        "days_per_month": 30.0,
        "updated_at": now,
    }

    conn_pool = _FakeConn(fetchrow_result=cfg_row)
    monkeypatch.setattr(replay_repo, "get_pool", lambda: _FakePool(conn_pool))
    monkeypatch.setattr(replay_repo, "get_active_schema", lambda: "pulse")

    loaded = asyncio.run(replay_repo.get_tenant_cost_config(tenant_id="tenant-alpha"))
    assert isinstance(loaded, TenantCostConfigRow)
    assert loaded.currency_code == "USD"
    assert loaded.stores_count == 12
    assert conn_pool.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    assert "SELECT * FROM pulse.tenant_cost_configs WHERE tenant_id = $1" in conn_pool.calls[1][1]
    assert conn_pool.calls[1][2] == ("tenant-alpha",)

    conn_upsert = _FakeConn(fetchrow_result=cfg_row)
    saved = asyncio.run(
        replay_repo.upsert_tenant_cost_config(
            {
                "tenant_id": "spoofed-tenant",
                "currency_code": "USD",
                "realized_capture_pct": 70.0,
                "stores_count": 12,
            },
            tenant_id="tenant-alpha",
            conn=conn_upsert,
            schema="pulse",
        )
    )
    assert saved.tenant_id == "tenant-alpha"
    assert conn_upsert.calls[0][2] == ("tenant-alpha",)
    assert "INSERT INTO pulse.tenant_cost_configs" in conn_upsert.calls[1][1]
    assert "WHERE pulse.tenant_cost_configs.tenant_id = $1" in conn_upsert.calls[1][1]
    assert conn_upsert.calls[1][2][0] == "tenant-alpha"

    # Invalid tenant_id & empty job_id fail before touching DB
    conn_bad = _FakeConn()
    with pytest.raises(ValueError, match="Invalid tenant_id"):
        asyncio.run(
            replay_repo.get_tenant_cost_config(
                tenant_id="bad; DROP TABLE replay_jobs", conn=conn_bad
            )
        )
    with pytest.raises(ValueError, match="Invalid job_id"):
        asyncio.run(replay_repo.get_replay_job("   ", conn=conn_bad))
    assert conn_bad.calls == []
