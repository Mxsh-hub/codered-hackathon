"""Asyncpg connection pool lifecycle configured for Supavisor transaction pooling."""

from __future__ import annotations

import re
import ssl
from contextlib import asynccontextmanager
from typing import AsyncIterator

import asyncpg

from .config import DatabaseSettings, get_settings, validate_schema_name

_pool: asyncpg.Pool | None = None
_active_schema: str = "pulse"
_TENANT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")


def _build_ssl_ctx(dsn: str) -> ssl.SSLContext | str | bool:
    """Build asyncpg SSL mode (TLS require for Supabase poolers, disabled for localhost)."""
    if "localhost" in dsn or "127.0.0.1" in dsn:
        return False
    if "sslrootcert=" in dsn:
        ctx = ssl.create_default_context()
        ctx.check_hostname = True
        ctx.verify_mode = ssl.CERT_REQUIRED
        return ctx
    return "require"


async def init_pool(
    settings: DatabaseSettings | None = None,
    *,
    use_session_url: bool = False,
    min_size: int = 2,
    max_size: int = 10,
) -> asyncpg.Pool:
    """Initialize global asyncpg pool (safe for FastAPI lifespan startup).

    Sets statement_cache_size=0 when using Supavisor transaction pooling (:6543).
    """
    global _pool, _active_schema
    if _pool is not None:
        return _pool

    cfg = settings or get_settings()
    dsn = cfg.db_url_session if use_session_url else cfg.db_url_pooled
    if not dsn:
        raise RuntimeError(
            "Database DSN is not configured. Set SUPABASE_DB_URL_POOLED or SUPABASE_DB_URL_SESSION."
        )

    _active_schema = validate_schema_name(cfg.db_schema)
    statement_cache_size = 100 if use_session_url else 0

    _pool = await asyncpg.create_pool(
        dsn=dsn,
        min_size=min_size,
        max_size=max_size,
        statement_cache_size=statement_cache_size,
        command_timeout=cfg.app_statement_timeout_ms / 1000.0 if not use_session_url else 60.0,
        ssl=_build_ssl_ctx(dsn),
    )
    return _pool


async def close_pool() -> None:
    """Close the global asyncpg pool (safe for FastAPI lifespan shutdown)."""
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def get_pool() -> asyncpg.Pool:
    """Return the initialized global pool."""
    if _pool is None:
        raise RuntimeError("Database pool has not been initialized. Call init_pool() first.")
    return _pool


def get_active_schema() -> str:
    """Return the active target schema name."""
    return _active_schema


def qualify_table(table: str, schema: str | None = None) -> str:
    """Return schema-qualified identifier validated against SQL injection."""
    target_schema = validate_schema_name(schema or _active_schema)
    if not table.replace("_", "").isalnum():
        raise ValueError(f"Invalid table identifier: {table!r}")
    return f"{target_schema}.{table}"


def validate_tenant_id(tenant_id: str) -> str:
    """Validate a tenant identifier before binding it to `app.tenant_id`."""
    if not isinstance(tenant_id, str):
        raise ValueError(f"Invalid tenant_id: {tenant_id!r}")
    cleaned = tenant_id.strip()
    if not _TENANT_ID_RE.match(cleaned):
        raise ValueError(f"Invalid tenant_id: {tenant_id!r}")
    return cleaned


async def set_tenant_context(conn: asyncpg.Connection, tenant_id: str) -> str:
    """Bind tenant_id to the current Postgres transaction via `app.tenant_id`."""
    validated = validate_tenant_id(tenant_id)
    await conn.execute("SELECT set_config('app.tenant_id', $1, true)", validated)
    return validated


@asynccontextmanager
async def acquire_connection(
    pool: asyncpg.Pool | None = None,
    *,
    tenant_id: str | None = None,
) -> AsyncIterator[asyncpg.Connection]:
    """Acquire a connection from the explicit or global pool, optionally scoping RLS tenant."""
    target_pool = pool or get_pool()
    async with target_pool.acquire() as conn:
        if tenant_id is not None:
            async with conn.transaction():
                await set_tenant_context(conn, tenant_id)
                yield conn
        else:
            yield conn
