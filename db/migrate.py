"""Idempotent SQL migration runner for Supabase/Postgres (session pooler :5432)."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import re
import sys
from pathlib import Path
from typing import Iterable

import asyncpg

from db.pulse_db.config import get_settings, validate_schema_name

DEFAULT_MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "supabase" / "migrations"


def rewrite_sql_schema(sql: str, target_schema: str) -> str:
    """Rewrite `pulse` schema references when applying into a throwaway test schema."""
    validate_schema_name(target_schema)
    if target_schema == "pulse":
        return sql
    # Replace qualified identifiers `pulse.foo`, `SCHEMA pulse`, and `search_path = pulse`
    rewritten = re.sub(r"\bpulse\.", f"{target_schema}.", sql)
    rewritten = re.sub(
        r"\b(SCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?)pulse\b",
        rf"\1{target_schema}",
        rewritten,
    )
    rewritten = re.sub(r"\bsearch_path\s*=\s*pulse\b", f"search_path = {target_schema}", rewritten)
    return rewritten


def list_migration_files(migrations_dir: Path = DEFAULT_MIGRATIONS_DIR) -> list[Path]:
    """Return ordered list of .sql migration files."""
    if not migrations_dir.exists():
        raise FileNotFoundError(f"Migrations directory not found: {migrations_dir}")
    return sorted(p for p in migrations_dir.iterdir() if p.is_file() and p.suffix == ".sql")


async def apply_migrations(
    dsn: str | None = None,
    *,
    schema: str | None = None,
    migrations_dir: Path = DEFAULT_MIGRATIONS_DIR,
    force_reapply: bool = False,
) -> list[str]:
    """Apply SQL migrations in order and return filenames executed in this run."""
    cfg = get_settings(schema_override=schema)
    target_dsn = dsn or cfg.db_url_session
    if not target_dsn:
        raise RuntimeError("SUPABASE_DB_URL_SESSION is required to run migrations.")

    target_schema = validate_schema_name(cfg.db_schema)
    files: Iterable[Path] = list_migration_files(migrations_dir)
    applied_now: list[str] = []

    conn = await asyncpg.connect(dsn=target_dsn, statement_cache_size=100)
    try:
        # Ensure schema + migrations tracking table exist before checking history
        await conn.execute(f"CREATE SCHEMA IF NOT EXISTS {target_schema};")
        await conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {target_schema}.schema_migrations (
                filename   TEXT PRIMARY KEY,
                sha256     CHAR(64) NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );
            """
        )

        existing = {
            row["filename"]: row["sha256"]
            for row in await conn.fetch(
                f"SELECT filename, sha256 FROM {target_schema}.schema_migrations"
            )
        }

        for path in files:
            raw_sql = path.read_text(encoding="utf-8")
            digest = hashlib.sha256(raw_sql.encode("utf-8")).hexdigest()
            if not force_reapply and path.name in existing:
                if existing[path.name] != digest:
                    raise RuntimeError(
                        f"Migration {path.name} checksum mismatch: DB={existing[path.name]} != disk={digest}"
                    )
                continue

            sql = rewrite_sql_schema(raw_sql, target_schema)
            async with conn.transaction():
                await conn.execute(sql)
                await conn.execute(
                    f"""
                    INSERT INTO {target_schema}.schema_migrations (filename, sha256)
                    VALUES ($1, $2)
                    ON CONFLICT (filename) DO UPDATE SET sha256 = EXCLUDED.sha256
                    """,
                    path.name,
                    digest,
                )
            applied_now.append(path.name)
    finally:
        await conn.close()

    return applied_now


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply PULSE SQL migrations.")
    parser.add_argument("--schema", default=None, help="Target schema (default: SUPABASE_DB_SCHEMA)")
    parser.add_argument(
        "--force-reapply",
        action="store_true",
        help="Re-run already-applied migrations to verify idempotency",
    )
    args = parser.parse_args()

    try:
        executed = asyncio.run(
            apply_migrations(schema=args.schema, force_reapply=args.force_reapply)
        )
    except Exception as exc:
        print(f"Migration failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc

    if executed:
        print(f"Applied {len(executed)} migration(s): {', '.join(executed)}")
    else:
        print("All migrations are already up to date.")


if __name__ == "__main__":
    main()
