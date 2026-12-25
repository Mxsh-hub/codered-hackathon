"""Zero-copy BigQuery Remote MCP reference client stub and schema mapper.

Gracefully handles absent ``google-cloud-bigquery`` dependencies or credentials
with an actionable ``ConnectorDependencyError`` while always supporting offline
read-only SQL validation and ``InboundSchemaMapper`` row conversion.
"""

from __future__ import annotations

import os
import re
from typing import Any, Dict, FrozenSet, List, Mapping, Optional, Sequence

from mcp_server.connectors.base import (
    ConnectorDependencyError,
    ConnectorSecurityError,
    InboundSchemaMapper,
    MappingConfig,
    map_records_to_world_snapshot,
    sanitize_inbound_record,
)

DEFAULT_BIGQUERY_TIMEOUT_SEC = 3.0
MAX_ROWS_CAP = 25

_COMMENT_RE = re.compile(r"--[^\n]*|/\*.*?\*/", flags=re.DOTALL)
_STRING_LIT_RE = re.compile(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"")
_FORBIDDEN_BQ_RE = re.compile(
    r"\b("
    r"INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|MERGE|TRUNCATE|"
    r"EXPORT|CALL|EXECUTE|GRANT|REVOKE|LOAD|BEGIN|COMMIT|ROLLBACK"
    r")\b",
    flags=re.IGNORECASE,
)


def validate_bigquery_readonly_sql(
    sql: str,
    *,
    allowed_tables: Optional[FrozenSet[str]] = None,
) -> str:
    """Validate that a BigQuery query is a single read-only SELECT statement."""
    raw = str(sql or "").strip()
    if not raw:
        raise ConnectorSecurityError("BigQuery SQL must be non-empty.")

    raw_body = raw[:-1].rstrip() if raw.endswith(";") else raw
    stripped = _STRING_LIT_RE.sub("''", _COMMENT_RE.sub(" ", raw_body)).strip()
    if not stripped:
        raise ConnectorSecurityError("BigQuery SQL contains no executable statement.")
    if ";" in stripped:
        raise ConnectorSecurityError("Multi-statement BigQuery SQL is prohibited.")

    first_token = stripped.split(None, 1)[0].upper()
    if first_token not in ("SELECT", "WITH"):
        raise ConnectorSecurityError(
            f"BigQuery adapter allows read-only SELECT only (got '{first_token}')."
        )

    bad_match = _FORBIDDEN_BQ_RE.search(stripped)
    if bad_match:
        raise ConnectorSecurityError(
            f"Forbidden BigQuery keyword '{bad_match.group(1).upper()}' rejected."
        )

    if allowed_tables:
        lower_refs = [
            match.strip("`\"' ").lower()
            for match in re.findall(r"\b(?:FROM|JOIN)\s+([`\"A-Za-z0-9_.\-:]+)", stripped, flags=re.IGNORECASE)
        ]
        allowed_low = {t.lower() for t in allowed_tables}
        for ref in lower_refs:
            if ref.startswith("("):
                continue
            if ref not in allowed_low:
                raise ConnectorSecurityError(
                    f"Disallowed BigQuery table '{ref}'. Allowed: {', '.join(sorted(allowed_tables))}."
                )

    return raw_body


class BigQueryRemoteMcpAdapter:
    """Zero-copy BigQuery Remote MCP stub/adapter mapping rows via InboundSchemaMapper."""

    def __init__(
        self,
        project_id: Optional[str] = None,
        *,
        allowed_tables: Optional[FrozenSet[str]] = None,
        timeout_sec: float = DEFAULT_BIGQUERY_TIMEOUT_SEC,
        max_rows: int = MAX_ROWS_CAP,
        client: Any = None,
    ) -> None:
        """Initialize adapter with optional GCP project ID, allow-list, and client."""
        self.project_id = project_id or os.environ.get("BIGQUERY_PROJECT_ID") or os.environ.get("GOOGLE_CLOUD_PROJECT")
        self.allowed_tables = allowed_tables
        self.timeout_sec = max(0.5, min(float(timeout_sec), DEFAULT_BIGQUERY_TIMEOUT_SEC))
        self.max_rows = max(1, min(int(max_rows), MAX_ROWS_CAP))
        self._client = client

    def _resolve_client(self) -> Any:
        """Return injected client or construct ``google.cloud.bigquery.Client`` lazily."""
        if self._client is not None:
            return self._client

        try:
            from google.cloud import bigquery  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ConnectorDependencyError(
                "google-cloud-bigquery is not installed. Zero-copy BigQuery queries require "
                "either `pip install google-cloud-bigquery` with ADC credentials or connecting "
                "via Google's BigQuery Remote MCP endpoint."
            ) from exc

        creds_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
        if not self.project_id and not creds_path:
            raise ConnectorDependencyError(
                "BigQuery credentials are not configured. Set GOOGLE_APPLICATION_CREDENTIALS "
                "and BIGQUERY_PROJECT_ID (or inject a pre-configured client)."
            )

        try:
            return bigquery.Client(project=self.project_id)
        except Exception as exc:
            raise ConnectorDependencyError(
                f"Failed to initialize BigQuery client with current credentials: {exc}"
            ) from exc

    def execute_select(
        self,
        sql: str,
        *,
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Validate and run a bounded read-only BigQuery SELECT with PII stripping."""
        validated_sql = validate_bigquery_readonly_sql(sql, allowed_tables=self.allowed_tables)
        eff_limit = max(1, min(int(limit if limit is not None else self.max_rows), self.max_rows))
        client = self._resolve_client()

        wrapped_sql = f"SELECT * FROM ({validated_sql}) LIMIT {int(eff_limit)}"
        job = client.query(wrapped_sql)
        raw_rows = list(job.result(timeout=self.timeout_sec))[:eff_limit]

        sanitized_rows: List[Dict[str, Any]] = []
        stripped_fields: set[str] = set()
        for row in raw_rows:
            row_dict = dict(row.items()) if hasattr(row, "items") else dict(row)
            clean_row, row_stripped = sanitize_inbound_record(row_dict)
            sanitized_rows.append(clean_row)
            stripped_fields.update(row_stripped)

        return {
            "source": "bigquery_remote_mcp",
            "read_only": True,
            "project_id": self.project_id,
            "timeout_sec": self.timeout_sec,
            "row_cap": eff_limit,
            "row_count": len(sanitized_rows),
            "stripped_pii_fields": sorted(stripped_fields),
            "rows": sanitized_rows,
        }

    def map_bigquery_rows(
        self,
        rows: Sequence[Mapping[str, Any]],
        *,
        column_map: Optional[Mapping[str, str]] = None,
        city_id: str = "blr-se",
        session_id: str = "bq-remote-mcp-snapshot",
    ) -> Dict[str, Any]:
        """Map BigQuery rows (offline or fetched) into a PII-stripped WorldSnapshot."""
        return map_records_to_world_snapshot(
            rows,
            column_map=column_map,
            city_id=city_id,
            session_id=session_id,
        )

    def fetch_world_snapshot(
        self,
        sql: str,
        *,
        column_map: Optional[Mapping[str, str]] = None,
        city_id: str = "blr-se",
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Execute a read-only BigQuery SELECT and convert results via InboundSchemaMapper."""
        result = self.execute_select(sql, limit=limit)
        mapper = InboundSchemaMapper(
            MappingConfig(
                city_id=city_id,
                column_map={str(k): str(v) for k, v in (column_map or {}).items()},
            )
        )
        return mapper.map_to_world_snapshot(
            result["rows"],
            session_id=f"bq-ro-{self.project_id or 'default'}",
        )


__all__ = [
    "BigQueryRemoteMcpAdapter",
    "DEFAULT_BIGQUERY_TIMEOUT_SEC",
    "MAX_ROWS_CAP",
    "validate_bigquery_readonly_sql",
]
