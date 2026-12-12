"""Environment-driven configuration for Supabase Postgres + Redis Streams."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - optional in bare environments
    load_dotenv = None

_SCHEMA_RE = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")

# Load optional local db/.env.db and root .env without overriding already-set process env vars.
_REPO_ROOT = Path(__file__).resolve().parents[2]
_ENV_DB_PATH = _REPO_ROOT / "db" / ".env.db"
_ROOT_ENV_PATH = _REPO_ROOT / ".env"
if load_dotenv is not None:
    for _env_path in (_ENV_DB_PATH, _ROOT_ENV_PATH):
        if _env_path.exists():
            load_dotenv(_env_path, override=False)


def validate_schema_name(schema: str) -> str:
    """Validate a Postgres schema identifier to prevent SQL injection."""
    if not _SCHEMA_RE.match(schema):
        raise ValueError(f"Invalid Postgres schema identifier: {schema!r}")
    return schema


def ensure_sslmode_require(dsn: str) -> str:
    """Ensure sslmode=require is present on non-local Postgres DSNs."""
    if not dsn:
        return dsn
    parsed = urlparse(dsn)
    host = (parsed.hostname or "").lower()
    if host in {"localhost", "127.0.0.1", "::1"}:
        return dsn
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    if "sslmode" not in query:
        query["sslmode"] = "require"
    new_query = urlencode(query)
    return urlunparse(parsed._replace(query=new_query))


@dataclass(frozen=True)
class DatabaseSettings:
    supabase_url: str
    supabase_service_role_key: str
    supabase_anon_key: str
    db_url_pooled: str
    db_url_session: str
    db_schema: str
    copilot_db_url_readonly: str
    redis_url: str
    persister_consumer_group: str
    persister_batch_size: int
    persister_flush_ms: int
    telemetry_sample_every_n_ticks: int
    persister_metrics_port: int
    app_statement_timeout_ms: int = 2000

    @classmethod
    def from_env(cls, schema_override: str | None = None) -> "DatabaseSettings":
        schema = validate_schema_name(schema_override or os.getenv("SUPABASE_DB_SCHEMA", "pulse"))
        pooled = ensure_sslmode_require(
            os.getenv("SUPABASE_DB_URL_POOLED") or os.getenv("DATABASE_URL", "")
        )
        session = ensure_sslmode_require(os.getenv("SUPABASE_DB_URL_SESSION") or pooled)
        copilot = ensure_sslmode_require(os.getenv("COPILOT_DB_URL_READONLY", ""))

        return cls(
            supabase_url=os.getenv("SUPABASE_URL", ""),
            supabase_service_role_key=os.getenv("SUPABASE_SERVICE_ROLE_KEY", ""),
            supabase_anon_key=os.getenv("SUPABASE_ANON_KEY", ""),
            db_url_pooled=pooled,
            db_url_session=session,
            db_schema=schema,
            copilot_db_url_readonly=copilot,
            redis_url=os.getenv("REDIS_URL", "redis://localhost:6379/0"),
            persister_consumer_group=os.getenv("DB_PERSISTER_CONSUMER_GROUP", "cg:db-persister"),
            persister_batch_size=max(1, int(os.getenv("DB_PERSISTER_BATCH_SIZE", "500"))),
            persister_flush_ms=max(50, int(os.getenv("DB_PERSISTER_FLUSH_MS", "1000"))),
            telemetry_sample_every_n_ticks=max(
                1, int(os.getenv("DB_PERSISTER_TELEMETRY_SAMPLE_N", "1"))
            ),
            persister_metrics_port=int(os.getenv("DB_PERSISTER_METRICS_PORT", "9108")),
        )


def get_settings(schema_override: str | None = None) -> DatabaseSettings:
    """Build DatabaseSettings from current environment variables."""
    return DatabaseSettings.from_env(schema_override=schema_override)
