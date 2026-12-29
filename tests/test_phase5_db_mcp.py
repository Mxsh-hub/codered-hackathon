"""Offline contract tests for Phase 5 MCP security/tasks migration and repository."""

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
from db.pulse_db.repositories import mcp as mcp_repo
from db.pulse_db.repositories.mcp import McpAuditLogRow, McpTaskRow

REPO_ROOT = Path(__file__).resolve().parents[1]
MIGRATION_PATH = (
    REPO_ROOT / "supabase" / "migrations" / "004_phase5_mcp_security_and_tasks.sql"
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
# 1. Phase 5 SQL migration safety, views, role timeout, RLS, CHECK & rewrite
# ---------------------------------------------------------------------------
def test_phase5_migration_sql_contract_and_safety() -> None:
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

    # security_invoker = true on all 5 views (guarded with to_regclass)
    views = (
        "v_run_scorecard",
        "v_ab_comparison",
        "v_chaos_timeline",
        "v_incident_summary",
        "v_rider_safety",
    )
    for view in views:
        assert f"to_regclass('pulse.{view}') IS NOT NULL" in sql
        assert f"ALTER VIEW pulse.{view} SET (security_invoker = true);" in sql

    # Guarded statement_timeout = '3s' for pulse_copilot_ro
    assert "rolname = 'pulse_copilot_ro'" in sql
    assert "ALTER ROLE pulse_copilot_ro SET statement_timeout = '3s';" in sql
    assert "EXCEPTION WHEN insufficient_privilege" in sql

    # pulse.mcp_tasks table & columns
    assert "CREATE TABLE IF NOT EXISTS pulse.mcp_tasks" in sql
    for col in (
        "task_id",
        "tenant_id",
        "tool_name",
        "status",
        "progress_pct",
        "result_summary_json",
        "artifact_uri",
        "error_text",
        "created_at",
        "updated_at",
        "expires_at",
    ):
        assert re.search(rf"\b{col}\b", sql), f"Missing pulse.mcp_tasks column {col}"
    assert "task_id             TEXT PRIMARY KEY" in sql
    assert re.search(r"tenant_id[^\n,]*DEFAULT\s+'default'", sql)
    assert re.search(r"status[^\n,]*DEFAULT\s+'submitted'", sql)
    assert re.search(r"progress_pct[^\n,]*DEFAULT\s+0\.0", sql)

    # Guarded CHECK constraint covering all 6 MCP task states
    assert "FROM pg_constraint" in sql
    assert "chk_mcp_tasks_status" in sql
    for state in (
        "submitted",
        "working",
        "input_required",
        "completed",
        "failed",
        "cancelled",
    ):
        assert state in sql

    # Composite index
    assert "CREATE INDEX IF NOT EXISTS idx_mcp_tasks_tenant_status" in sql
    assert "ON pulse.mcp_tasks (tenant_id, status, created_at DESC);" in sql

    # RLS + guarded policy
    assert "ALTER TABLE pulse.mcp_tasks ENABLE ROW LEVEL SECURITY;" in sql
    assert "FROM pg_policies" in sql
    assert "pulse_tenant_isolation" in sql
    assert (
        "COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'default')"
        in sql
    )

    # Least-privilege grants: revoke all from anon/authenticated/pulse_copilot_ro;
    # grant SELECT, INSERT, UPDATE and explicitly REVOKE DELETE for pulse_app.
    assert "REVOKE ALL ON pulse.mcp_tasks FROM PUBLIC;" in sql
    for role in ("anon", "authenticated", "pulse_copilot_ro", "pulse_app"):
        assert f"'{role}'" in sql
    assert "REVOKE ALL ON %I.%I FROM %I" in sql
    assert "IF v_role = 'pulse_app' THEN" in sql
    assert "GRANT SELECT, INSERT, UPDATE ON %I.%I TO %I" in sql
    assert "REVOKE DELETE ON %I.%I FROM %I" in sql

    # Compatibility with db.migrate.rewrite_sql_schema
    rewritten = rewrite_sql_schema(sql, "pulse_test_9999")
    assert "CREATE SCHEMA IF NOT EXISTS pulse_test_9999;" in rewritten
    assert "pulse_test_9999.mcp_tasks" in rewritten
    for view in views:
        assert f"to_regclass('pulse_test_9999.{view}') IS NOT NULL" in rewritten
        assert f"ALTER VIEW pulse_test_9999.{view} SET (security_invoker = true);" in rewritten
    assert "pulse." not in rewritten


# ---------------------------------------------------------------------------
# 2. Models & async repository signatures
# ---------------------------------------------------------------------------
def test_mcp_models_and_repository_signatures() -> None:
    task = McpTaskRow(task_id="task-001", tool_name="run_counterfactual_replay")
    assert task.tenant_id == "default"
    assert task.status == "submitted"
    assert task.progress_pct == 0.0
    assert task.result_summary_json is None

    audit = McpAuditLogRow(
        tool_name="quote_checkout_eta",
        args_sha256="a" * 64,
        decision_outcome="allowed",
    )
    assert audit.tenant_id == "default"
    assert audit.id is None
    assert audit.latency_ms is None

    for fn in (
        mcp_repo.upsert_mcp_task,
        mcp_repo.get_mcp_task,
        mcp_repo.list_mcp_tasks,
        mcp_repo.list_mcp_audit_logs,
    ):
        assert inspect.iscoroutinefunction(fn)
        sig = inspect.signature(fn)
        for kw in ("tenant_id", "conn", "schema"):
            param = sig.parameters.get(kw)
            assert param is not None, f"Missing {kw} on {fn.__name__}"
            assert param.kind == inspect.Parameter.KEYWORD_ONLY
        assert sig.parameters["tenant_id"].default == "default"

    assert inspect.signature(mcp_repo.list_mcp_tasks).parameters["status"].default is None
    assert inspect.signature(mcp_repo.list_mcp_tasks).parameters["limit"].default == 50
    assert inspect.signature(mcp_repo.list_mcp_audit_logs).parameters["limit"].default == 50


# ---------------------------------------------------------------------------
# 3. Task repository tenant context, SQL scoping & validation (mocked pool)
# ---------------------------------------------------------------------------
def test_mcp_task_repository_tenant_context_and_queries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 24, 16, 30, tzinfo=timezone.utc)
    sample_row = {
        "task_id": "task-123",
        "tenant_id": "tenant-alpha",
        "tool_name": "run_counterfactual_replay",
        "status": "completed",
        "progress_pct": 100.0,
        "result_summary_json": json.dumps({"sla_delta_pp": 7.5}),
        "artifact_uri": "data/parquet/replays/task-123.parquet",
        "error_text": None,
        "created_at": now,
        "updated_at": now,
        "expires_at": now,
    }

    conn_upsert = _FakeConn(fetchrow_result=sample_row)
    upserted = asyncio.run(
        mcp_repo.upsert_mcp_task(
            {
                "task_id": "task-123",
                "tenant_id": "spoofed-tenant",
                "tool_name": "run_counterfactual_replay",
                "status": "completed",
                "progress_pct": 100.0,
                "result_summary_json": {"sla_delta_pp": 7.5},
                "artifact_uri": "data/parquet/replays/task-123.parquet",
                "error": None,
                "created_at": "2026-12-24T16:30:00Z",
                "updated_at": "2026-12-24T16:30:00Z",
                "expires_at": "2026-12-25T16:30:00Z",
            },
            tenant_id="tenant-alpha",
            conn=conn_upsert,
            schema="pulse",
        )
    )
    assert isinstance(upserted, McpTaskRow)
    assert upserted.tenant_id == "tenant-alpha"
    assert upserted.result_summary_json == {"sla_delta_pp": 7.5}
    assert conn_upsert.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    op, sql, args, tx_depth = conn_upsert.calls[1]
    assert op == "fetchrow"
    assert tx_depth == 1
    assert "INSERT INTO pulse.mcp_tasks" in sql
    assert "WHERE pulse.mcp_tasks.tenant_id = $2" in sql
    assert args[0] == "task-123"
    assert args[1] == "tenant-alpha"
    assert args[3] == "completed"
    assert json.loads(args[5]) == {"sla_delta_pp": 7.5}
    assert isinstance(args[8], datetime)
    assert isinstance(args[9], datetime)
    assert isinstance(args[10], datetime)

    # RETURNING None surfaces ValueError (cross-tenant conflict)
    conn_conflict = _FakeConn(fetchrow_result=None)
    with pytest.raises(ValueError, match="could not be upserted"):
        asyncio.run(
            mcp_repo.upsert_mcp_task(
                {"task_id": "task-123", "tool_name": "run_counterfactual_replay"},
                tenant_id="tenant-beta",
                conn=conn_conflict,
                schema="pulse",
            )
        )

    # get_mcp_task via global pool fallback
    conn_pool = _FakeConn(fetchrow_result=sample_row)
    monkeypatch.setattr(mcp_repo, "get_pool", lambda: _FakePool(conn_pool))
    monkeypatch.setattr(mcp_repo, "get_active_schema", lambda: "pulse")

    fetched = asyncio.run(mcp_repo.get_mcp_task("task-123", tenant_id="tenant-alpha"))
    assert isinstance(fetched, McpTaskRow)
    assert fetched.task_id == "task-123"
    assert conn_pool.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    assert "SELECT * FROM pulse.mcp_tasks WHERE tenant_id = $1 AND task_id = $2" in conn_pool.calls[1][1]
    assert conn_pool.calls[1][2] == ("tenant-alpha", "task-123")

    assert (
        asyncio.run(
            mcp_repo.get_mcp_task(
                "missing-task",
                tenant_id="tenant-alpha",
                conn=_FakeConn(fetchrow_result=None),
            )
        )
        is None
    )

    # list_mcp_tasks without and with status filter + limit clamping
    conn_list = _FakeConn(fetch_result=[sample_row])
    listed = asyncio.run(
        mcp_repo.list_mcp_tasks(
            tenant_id="tenant-alpha", limit=9999, conn=conn_list, schema="pulse"
        )
    )
    assert len(listed) == 1 and listed[0].task_id == "task-123"
    assert "WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2" in conn_list.calls[1][1]
    assert conn_list.calls[1][2] == ("tenant-alpha", 500)

    conn_filtered = _FakeConn(fetch_result=[sample_row])
    asyncio.run(
        mcp_repo.list_mcp_tasks(
            tenant_id="tenant-alpha",
            status="working",
            limit=0,
            conn=conn_filtered,
            schema="pulse",
        )
    )
    assert (
        "WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT $3"
        in conn_filtered.calls[1][1]
    )
    assert conn_filtered.calls[1][2] == ("tenant-alpha", "working", 1)

    # Eager validation failures before touching DB
    conn_bad = _FakeConn()
    with pytest.raises(ValueError, match="Invalid tenant_id"):
        asyncio.run(
            mcp_repo.list_mcp_tasks(
                tenant_id="bad; DROP TABLE mcp_tasks", conn=conn_bad
            )
        )
    with pytest.raises(ValueError, match="Invalid task_id"):
        asyncio.run(mcp_repo.get_mcp_task("   ", conn=conn_bad))
    with pytest.raises(ValueError, match="Invalid tool_name"):
        asyncio.run(mcp_repo.upsert_mcp_task({"task_id": "t-1"}, conn=conn_bad))
    with pytest.raises(ValueError, match="Invalid status"):
        asyncio.run(
            mcp_repo.upsert_mcp_task(
                {"task_id": "t-1", "tool_name": "x", "status": "unknown_state"},
                conn=conn_bad,
            )
        )
    with pytest.raises(ValueError, match="Invalid status"):
        asyncio.run(mcp_repo.list_mcp_tasks(status="bogus", conn=conn_bad))
    with pytest.raises(json.JSONDecodeError):
        asyncio.run(
            mcp_repo.upsert_mcp_task(
                {
                    "task_id": "t-1",
                    "tool_name": "x",
                    "result_summary_json": "{not valid json",
                },
                conn=conn_bad,
            )
        )
    assert conn_bad.calls == []


# ---------------------------------------------------------------------------
# 4. Audit log repository tenant context & 1..100 limit clamping
# ---------------------------------------------------------------------------
def test_mcp_audit_log_repository_and_limit_clamp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 24, 16, 35, tzinfo=timezone.utc)
    audit_row = {
        "id": 42,
        "ts": now,
        "tenant_id": "tenant-alpha",
        "mcp_client_id": "claude-desktop",
        "actor_sub": "user-123",
        "token_jti": "jti-abc",
        "tool_name": "quote_checkout_eta",
        "args_sha256": "c" * 64,
        "elicitation_id": None,
        "decision_outcome": "allowed",
        "latency_ms": 18.4,
    }

    conn_high = _FakeConn(fetch_result=[audit_row])
    monkeypatch.setattr(mcp_repo, "get_pool", lambda: _FakePool(conn_high))
    monkeypatch.setattr(mcp_repo, "get_active_schema", lambda: "pulse")

    logs = asyncio.run(mcp_repo.list_mcp_audit_logs(tenant_id="tenant-alpha", limit=250))
    assert len(logs) == 1
    assert isinstance(logs[0], McpAuditLogRow)
    assert logs[0].id == 42
    assert logs[0].tool_name == "quote_checkout_eta"
    assert logs[0].decision_outcome == "allowed"
    assert conn_high.calls[0] == (
        "execute",
        "SELECT set_config('app.tenant_id', $1, true)",
        ("tenant-alpha",),
        1,
    )
    op, sql, args, tx_depth = conn_high.calls[1]
    assert op == "fetch"
    assert tx_depth == 1
    assert "FROM pulse.mcp_audit_log" in sql
    assert "WHERE tenant_id = $1" in sql
    assert "ORDER BY ts DESC" in sql
    assert args == ("tenant-alpha", 100)  # clamped max 100

    conn_low = _FakeConn(fetch_result=[audit_row])
    asyncio.run(
        mcp_repo.list_mcp_audit_logs(
            tenant_id="tenant-alpha", limit=0, conn=conn_low, schema="pulse"
        )
    )
    assert conn_low.calls[1][2] == ("tenant-alpha", 1)  # clamped min 1

    conn_bad = _FakeConn()
    with pytest.raises(ValueError, match="Invalid tenant_id"):
        asyncio.run(
            mcp_repo.list_mcp_audit_logs(
                tenant_id="bad; DROP TABLE mcp_audit_log", conn=conn_bad
            )
        )
    assert conn_bad.calls == []
