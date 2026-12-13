"""Pytest fixtures: creates and drops a throwaway schema `pulse_test_<hex>`."""

from __future__ import annotations

import os
import secrets
from typing import AsyncIterator

import asyncpg
import pytest
import pytest_asyncio

from db.migrate import apply_migrations
from db.pulse_db.config import get_settings


def _session_dsn() -> str:
    return get_settings().db_url_session


@pytest.fixture(scope="session")
def test_schema_name() -> str:
    return f"pulse_test_{secrets.token_hex(4)}"


@pytest_asyncio.fixture(scope="session")
async def migrated_schema(test_schema_name: str) -> AsyncIterator[str]:
    dsn = _session_dsn()
    if not dsn:
        pytest.skip("SUPABASE_DB_URL_SESSION is not configured; skipping live DB tests.")

    await apply_migrations(dsn=dsn, schema=test_schema_name)
    try:
        yield test_schema_name
    finally:
        conn = await asyncpg.connect(dsn=dsn, statement_cache_size=100)
        try:
            await conn.execute(f"DROP SCHEMA IF EXISTS {test_schema_name} CASCADE;")
        finally:
            await conn.close()


@pytest_asyncio.fixture
async def db_conn(migrated_schema: str) -> AsyncIterator[asyncpg.Connection]:
    dsn = _session_dsn()
    conn = await asyncpg.connect(dsn=dsn, statement_cache_size=100)
    try:
        yield conn
    finally:
        await conn.close()


@pytest_asyncio.fixture
async def db_pool(migrated_schema: str) -> AsyncIterator[asyncpg.Pool]:
    dsn = get_settings().db_url_pooled or _session_dsn()
    pool = await asyncpg.create_pool(dsn=dsn, min_size=1, max_size=4, statement_cache_size=0)
    try:
        yield pool
    finally:
        await pool.close()
