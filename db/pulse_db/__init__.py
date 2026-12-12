"""PULSE warm-tier Postgres/PostGIS data-access package."""

from .config import DatabaseSettings, get_settings, validate_schema_name

try:
    from .pool import close_pool, get_pool, init_pool
except ImportError:  # pragma: no cover - asyncpg not installed in bare environment
    close_pool = None  # type: ignore[assignment]
    get_pool = None  # type: ignore[assignment]
    init_pool = None  # type: ignore[assignment]

__all__ = [
    "DatabaseSettings",
    "close_pool",
    "get_pool",
    "get_settings",
    "init_pool",
    "validate_schema_name",
]
