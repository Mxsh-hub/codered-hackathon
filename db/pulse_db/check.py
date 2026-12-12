"""Connectivity check: prints Postgres version, extensions, SSL status, and schema."""

from __future__ import annotations

import asyncio
import sys

import asyncpg

from .config import get_settings


async def run_check() -> int:
    cfg = get_settings()
    if not cfg.db_url_session and not cfg.db_url_pooled:
        print(
            "ERROR: SUPABASE_DB_URL_SESSION / SUPABASE_DB_URL_POOLED not set.",
            file=sys.stderr,
        )
        return 1

    results = {}
    for label, dsn, stmt_cache in [
        ("session (:5432)", cfg.db_url_session, 100),
        ("pooled  (:6543)", cfg.db_url_pooled, 0),
    ]:
        if not dsn:
            continue
        conn = await asyncpg.connect(dsn=dsn, statement_cache_size=stmt_cache)
        try:
            version = await conn.fetchval("SELECT version()")
            ssl_active = await conn.fetchval(
                "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()"
            )
            exts = await conn.fetch(
                "SELECT name, default_version, installed_version "
                "FROM pg_available_extensions "
                "WHERE name IN ('postgis', 'pgcrypto', 'timescaledb', 'pg_stat_statements', 'pg_cron') "
                "ORDER BY name"
            )
            schema_exists = await conn.fetchval(
                "SELECT EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name = $1)",
                cfg.db_schema,
            )
            results[label] = {
                "version": version,
                "ssl": ssl_active,
                "schema_exists": schema_exists,
                "extensions": [dict(r) for r in exts],
            }
        finally:
            await conn.close()

    for label, info in results.items():
        print(f"=== {label} ===")
        print(f"Postgres : {info['version']}")
        print(f"SSL      : {info['ssl']}")
        print(f"Schema   : {cfg.db_schema} (exists={info['schema_exists']})")
        print("Extensions:")
        for ext in info["extensions"]:
            print(
                f"  - {ext['name']:20s} default={ext['default_version']} installed={ext['installed_version']}"
            )
    return 0


def main() -> None:
    raise SystemExit(asyncio.run(run_check()))


if __name__ == "__main__":
    main()
