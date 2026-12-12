"""Copilot read-only role tests (view-only SELECT, no DML, 3s statement_timeout)."""

from __future__ import annotations

import asyncpg
import pytest

from db.pulse_db.config import get_settings


@pytest.mark.asyncio
async def test_copilot_role_view_only_and_no_dml(migrated_schema: str, db_conn) -> None:
    async with db_conn.transaction():
        await db_conn.execute("SET LOCAL ROLE pulse_copilot_ro")
        # Views are readable
        rows = await db_conn.fetch(f"SELECT * FROM {migrated_schema}.v_run_scorecard LIMIT 5")
        assert isinstance(rows, list)

        # Raw tables are denied
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            async with db_conn.transaction():
                await db_conn.fetch(f"SELECT * FROM {migrated_schema}.orders LIMIT 1")

        # DML against raw tables is denied
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            async with db_conn.transaction():
                await db_conn.execute(f"DELETE FROM {migrated_schema}.orders WHERE FALSE")


@pytest.mark.asyncio
async def test_copilot_role_statement_timeout_enforced(migrated_schema: str, db_conn) -> None:
    # Verify role-level config has 3s timeout and enforces it when applied
    timeout_val = await db_conn.fetchval(
        """
        SELECT unnest(setconfig)
        FROM pg_db_role_setting s
        JOIN pg_roles r ON r.oid = s.setrole
        WHERE r.rolname = 'pulse_copilot_ro'
        """
    )
    assert timeout_val == "statement_timeout=3s"

    async with db_conn.transaction():
        await db_conn.execute("SET LOCAL ROLE pulse_copilot_ro")
        await db_conn.execute("SET LOCAL statement_timeout = '3s'")
        with pytest.raises(asyncpg.QueryCanceledError):
            await db_conn.execute("SELECT pg_sleep(4)")


@pytest.mark.asyncio
async def test_copilot_external_dsn_if_configured() -> None:
    dsn = get_settings().copilot_db_url_readonly
    if not dsn:
        pytest.skip("COPILOT_DB_URL_READONLY not set; skipping external copilot DSN check.")
    conn = await asyncpg.connect(dsn=dsn, statement_cache_size=0)
    try:
        rows = await conn.fetch("SELECT * FROM pulse.v_run_scorecard LIMIT 1")
        assert isinstance(rows, list)
    finally:
        await conn.close()
