"""CLI utility to export a live chaos session's obstacle history to replayable YAML."""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path
from uuid import UUID

import asyncpg

from db.pulse_db.config import get_settings
from db.pulse_db.repositories.chaos import export_session_yaml


async def _export(session_id: UUID, schema: str | None) -> str:
    cfg = get_settings(schema_override=schema)
    dsn = cfg.db_url_session or cfg.db_url_pooled
    if not dsn:
        raise RuntimeError("Database URL is required.")
    conn = await asyncpg.connect(dsn=dsn, statement_cache_size=0)
    try:
        return await export_session_yaml(session_id, conn=conn, schema=cfg.db_schema)
    finally:
        await conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Export a chaos session to YAML scenario.")
    parser.add_argument("session_id", type=UUID, help="Engine session UUID")
    parser.add_argument("--schema", default=None, help="Target schema (default: pulse)")
    parser.add_argument("--out", type=Path, default=None, help="Optional output YAML path")
    args = parser.parse_args()

    yaml_text = asyncio.run(_export(args.session_id, args.schema))
    if args.out is not None:
        args.out.write_text(yaml_text, encoding="utf-8")
        print(f"Wrote {args.out}")
    else:
        print(yaml_text)


if __name__ == "__main__":
    main()
