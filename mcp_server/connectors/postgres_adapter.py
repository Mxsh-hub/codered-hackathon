"""Read-only Postgres/Supabase SELECT reference adapter for Rapid Flow MCP.

Security guarantees:
  - Allow-listed ``pulse.*`` views/tables only (rejects ``auth.*``, ``pg_catalog.*``, etc.).
  - Rejects all mutations, DDL, DCL, multi-statements, and comment-obfuscated SQL.
  - Enforces ``statement_timeout = '3000ms'`` (<= 3s) and row cap <= 25.
  - Strips PII and prompt-injection tags before returning rows or WorldSnapshots.
"""

from __future__ import annotations

import os
import re
from typing import Any, Callable, Dict, FrozenSet, List, Mapping, Optional, Sequence

from mcp_server.connectors.base import (
    ConnectorDependencyError,
    ConnectorSecurityError,
    InboundSchemaMapper,
    MappingConfig,
    sanitize_inbound_record,
)

DEFAULT_STATEMENT_TIMEOUT_MS = 3000
MAX_ROWS_CAP = 25

ALLOWED_POSTGRES_RELATIONS: FrozenSet[str] = frozenset(
    {
        "v_run_scorecard",
        "v_ab_comparison",
        "v_chaos_timeline",
        "v_incident_summary",
        "v_rider_safety",
        "dark_stores",
        "skus",
        "sku_substitutes",
        "cities",
    }
)

_COMMENT_RE = re.compile(r"--[^\n]*|/\*.*?\*/", flags=re.DOTALL)
_STRING_LIT_RE = re.compile(r"'(?:''|[^'])*'")
_FORBIDDEN_SQL_RE = re.compile(
    r"\b("
    r"INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|"
    r"MERGE|UPSERT|COPY|CALL|DO|EXECUTE|VACUUM|ANALYZE|REINDEX|"
    r"LOCK|SET|RESET|LISTEN|NOTIFY|PG_SLEEP|INTO|SECURITY"
    r")\b",
    flags=re.IGNORECASE,
)
_RELATION_REF_RE = re.compile(
    r"\b(?:FROM|JOIN)\s+([\"A-Za-z0-9_.\-]+)",
    flags=re.IGNORECASE,
)
_TENANT_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

QueryExecutor = Callable[[str, int, str, int], Sequence[Mapping[str, Any]]]


def _strip_comments_and_literals(sql: str) -> str:
    """Remove SQL comments and single-quoted string contents for safe token inspection."""
    no_comments = _COMMENT_RE.sub(" ", sql)
    return _STRING_LIT_RE.sub("''", no_comments)


def _extract_and_check_relations(stripped_sql: str, allowed: FrozenSet[str]) -> List[str]:
    """Validate that every FROM/JOIN relation targets an allow-listed pulse relation."""
    refs = _RELATION_REF_RE.findall(stripped_sql)
    if not refs:
        raise ConnectorSecurityError("Read-only SELECT must reference an allow-listed relation.")

    normalized_refs: List[str] = []
    for raw_ref in refs:
        cleaned = raw_ref.strip().strip(",").replace('"', "").lower()
        if cleaned.startswith("("):
            continue
        if "." in cleaned:
            parts = cleaned.split(".")
            if len(parts) != 2 or parts[0] != "pulse":
                raise ConnectorSecurityError(
                    f"Disallowed schema reference '{raw_ref}'. Only 'pulse' schema is permitted."
                )
            rel_name = parts[1]
        else:
            rel_name = cleaned

        if rel_name not in allowed:
            raise ConnectorSecurityError(
                f"Disallowed table or view '{raw_ref}'. "
                f"Allowed relations: {', '.join(sorted(allowed))}."
            )
        normalized_refs.append(rel_name)
    return normalized_refs


def validate_readonly_select_sql(
    sql: str,
    *,
    allowed_relations: FrozenSet[str] = ALLOWED_POSTGRES_RELATIONS,
) -> str:
    """Validate that ``sql`` is a single read-only SELECT against allow-listed relations."""
    raw = str(sql or "").strip()
    if not raw:
        raise ConnectorSecurityError("SQL query must be non-empty.")

    # Allow at most a single trailing semicolon; reject multi-statement payloads.
    if raw.endswith(";"):
        raw_body = raw[:-1].rstrip()
    else:
        raw_body = raw

    stripped = _strip_comments_and_literals(raw_body).strip()
    if not stripped:
        raise ConnectorSecurityError("SQL query contains no executable statement.")
    if ";" in stripped:
        raise ConnectorSecurityError("Multi-statement SQL is strictly prohibited.")

    first_token = stripped.split(None, 1)[0].upper()
    if first_token not in ("SELECT", "WITH"):
        raise ConnectorSecurityError(
            f"Only read-only SELECT statements are permitted (got '{first_token}')."
        )

    bad_match = _FORBIDDEN_SQL_RE.search(stripped)
    if bad_match:
        raise ConnectorSecurityError(
            f"Forbidden SQL keyword '{bad_match.group(1).upper()}' rejected by read-only policy."
        )

    _extract_and_check_relations(stripped, allowed_relations)
    return raw_body


class PostgresReadOnlyAdapter:
    """Reference read-only Postgres/Supabase adapter with 3s timeout and row capping."""

    def __init__(
        self,
        dsn: Optional[str] = None,
        *,
        allowed_relations: FrozenSet[str] = ALLOWED_POSTGRES_RELATIONS,
        statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
        max_rows: int = MAX_ROWS_CAP,
        query_executor: Optional[QueryExecutor] = None,
    ) -> None:
        """Configure read-only Postgres adapter (inject ``query_executor`` for offline tests)."""
        self.dsn = dsn if dsn is not None else os.environ.get("COPILOT_DB_URL_READONLY")
        self.allowed_relations = allowed_relations
        self.statement_timeout_ms = max(100, min(int(statement_timeout_ms), DEFAULT_STATEMENT_TIMEOUT_MS))
        self.max_rows = max(1, min(int(max_rows), MAX_ROWS_CAP))
        self._query_executor = query_executor

    def _default_execute(
        self,
        sql: str,
        limit: int,
        tenant_id: str,
        timeout_ms: int,
    ) -> List[Dict[str, Any]]:
        """Execute validated SELECT via optional ``psycopg`` inside a read-only transaction."""
        if not self.dsn:
            raise ConnectorDependencyError(
                "Postgres DSN is not configured. Set COPILOT_DB_URL_READONLY or pass dsn=..."
            )
        try:
            import psycopg  # type: ignore[import-not-found]
            from psycopg.rows import dict_row  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ConnectorDependencyError(
                "psycopg is not installed. Install with: pip install 'psycopg[binary]>=3.1'."
            ) from exc

        wrapped_sql = f"SELECT * FROM ({sql}) AS _rf_ro LIMIT {int(limit)}"
        timeout_sec = max(1.0, timeout_ms / 1000.0)
        with psycopg.connect(self.dsn, connect_timeout=int(max(1, round(timeout_sec)))) as conn:
            with conn.transaction():
                with conn.cursor(row_factory=dict_row) as cur:
                    cur.execute("SET LOCAL TRANSACTION READ ONLY")
                    cur.execute(f"SET LOCAL statement_timeout = '{int(timeout_ms)}ms'")
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
                    cur.execute(wrapped_sql)
                    rows = cur.fetchall()
                    return [dict(r) for r in rows]

    def execute_select(
        self,
        sql: str,
        *,
        tenant_id: str = "default",
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Validate and run a read-only SELECT, stripping PII and enforcing row/timeout caps."""
        clean_tenant = str(tenant_id or "default").strip()
        if not _TENANT_ID_RE.fullmatch(clean_tenant):
            raise ConnectorSecurityError(f"Invalid tenant_id '{clean_tenant}'.")

        validated_sql = validate_readonly_select_sql(sql, allowed_relations=self.allowed_relations)
        eff_limit = max(1, min(int(limit if limit is not None else self.max_rows), self.max_rows))

        executor = self._query_executor or self._default_execute
        raw_rows = executor(validated_sql, eff_limit, clean_tenant, self.statement_timeout_ms)

        sanitized_rows: List[Dict[str, Any]] = []
        stripped_fields: set[str] = set()
        for row in list(raw_rows)[:eff_limit]:
            clean_row, row_stripped = sanitize_inbound_record(row)
            sanitized_rows.append(clean_row)
            stripped_fields.update(row_stripped)

        return {
            "source": "postgres_readonly",
            "read_only": True,
            "tenant_id": clean_tenant,
            "statement_timeout_ms": self.statement_timeout_ms,
            "row_cap": eff_limit,
            "row_count": len(sanitized_rows),
            "stripped_pii_fields": sorted(stripped_fields),
            "rows": sanitized_rows,
        }

    def fetch_world_snapshot(
        self,
        sql: str,
        *,
        tenant_id: str = "default",
        column_map: Optional[Mapping[str, str]] = None,
        city_id: str = "blr-se",
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Execute a read-only SELECT and map returned rows into a WorldSnapshot."""
        result = self.execute_select(sql, tenant_id=tenant_id, limit=limit)
        mapper = InboundSchemaMapper(
            MappingConfig(
                city_id=city_id,
                column_map={str(k): str(v) for k, v in (column_map or {}).items()},
            )
        )
        return mapper.map_to_world_snapshot(
            result["rows"],
            session_id=f"pg-ro-{result['tenant_id']}",
        )


__all__ = [
    "ALLOWED_POSTGRES_RELATIONS",
    "DEFAULT_STATEMENT_TIMEOUT_MS",
    "MAX_ROWS_CAP",
    "PostgresReadOnlyAdapter",
    "validate_readonly_select_sql",
]
