"""Migration idempotency and DDL completeness tests."""

from __future__ import annotations

import pytest

from db.migrate import apply_migrations, list_migration_files, rewrite_sql_schema
from db.pulse_db.config import get_settings


def test_migration_files_ordered_0001_to_0011() -> None:
    files = list_migration_files()
    names = [f.name for f in files]
    assert len(names) == 11
    assert names[0].startswith("0001_")
    assert names[-1].startswith("0011_")


def test_schema_rewrite_preserves_sql_structure() -> None:
    raw = "CREATE TABLE IF NOT EXISTS pulse.orders (id INT); GRANT USAGE ON SCHEMA pulse TO pulse_app;"
    out = rewrite_sql_schema(raw, "pulse_test_1234")
    assert "pulse_test_1234.orders" in out
    assert "SCHEMA pulse_test_1234" in out
    assert "pulse." not in out


@pytest.mark.asyncio
async def test_migrations_apply_twice_idempotently(migrated_schema: str, db_conn) -> None:
    dsn = get_settings().db_url_session
    # Re-run every migration a second time with force_reapply=True
    reapplied = await apply_migrations(dsn=dsn, schema=migrated_schema, force_reapply=True)
    assert len(reapplied) == 11

    expected_tables = {
        "dark_stores",
        "skus",
        "sku_substitutes",
        "riders",
        "engine_sessions",
        "simulation_runs",
        "benchmark_jobs",
        "run_artifacts",
        "orders",
        "order_items",
        "order_stage_events",
        "order_substitutions",
        "store_inventory_snapshot",
        "inventory_events",
        "tick_telemetry",
        "rider_telemetry",
        "solver_latency",
        "persister_dead_letter",
        "active_obstacles",
        "obstacle_events",
        "rider_incidents",
        "operator_overrides",
        "alerts",
    }
    rows = await db_conn.fetch(
        """
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = $1 AND table_type = 'BASE TABLE'
        """,
        migrated_schema,
    )
    present = {r["table_name"] for r in rows}
    assert expected_tables.issubset(present)

    # Verify spec columns exist on key tables
    order_cols = {
        r["column_name"]
        for r in await db_conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='orders'",
            migrated_schema,
        )
    }
    assert {
        "order_id",
        "run_id",
        "placed_at_min",
        "customer_loc",
        "is_gated",
        "assigned_store",
        "sla_target_min",
        "eta_pred_min",
        "actual_deliv_min",
        "batch_size",
        "substituted",
        "nudge_credit_inr",
        "status",
    }.issubset(order_cols)
