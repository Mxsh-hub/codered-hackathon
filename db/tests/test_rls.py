"""RLS enforcement and anon REST denial tests."""

from __future__ import annotations

import httpx
import pytest

from db.pulse_db.config import get_settings


@pytest.mark.asyncio
async def test_rls_enabled_on_all_tables(migrated_schema: str, db_conn) -> None:
    rows = await db_conn.fetch(
        """
        SELECT c.relname, c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind = 'r'
        """,
        migrated_schema,
    )
    assert len(rows) >= 23
    unprotected = [r["relname"] for r in rows if not r["relrowsecurity"]]
    assert unprotected == [], f"Tables missing RLS: {unprotected}"


@pytest.mark.asyncio
async def test_anon_rest_cannot_read_pulse_tables() -> None:
    cfg = get_settings()
    if not cfg.supabase_url or not cfg.supabase_anon_key:
        pytest.skip("SUPABASE_URL / SUPABASE_ANON_KEY not set; skipping REST RLS probe.")

    headers = {
        "apikey": cfg.supabase_anon_key,
        "Authorization": f"Bearer {cfg.supabase_anon_key}",
        "Accept-Profile": cfg.db_schema,
    }
    async with httpx.AsyncClient(timeout=5.0) as client:
        resp = await client.get(f"{cfg.supabase_url.rstrip('/')}/rest/v1/orders?select=*", headers=headers)
    assert resp.status_code in (401, 403, 404, 406)
