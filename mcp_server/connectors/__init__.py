"""Inbound read-only warehouse connectors and PII-safe schema mappers."""

from __future__ import annotations

from mcp_server.connectors.base import (
    ConnectorDependencyError,
    ConnectorSecurityError,
    DEFAULT_COLUMN_ALIASES,
    InboundSchemaMapper,
    MappingConfig,
    PII_FIELD_NAMES,
    hash_customer_id,
    map_records_to_world_snapshot,
    sanitize_inbound_record,
)
from mcp_server.connectors.bigquery_adapter import (
    BigQueryRemoteMcpAdapter,
    validate_bigquery_readonly_sql,
)
from mcp_server.connectors.postgres_adapter import (
    ALLOWED_POSTGRES_RELATIONS,
    PostgresReadOnlyAdapter,
    validate_readonly_select_sql,
)

__all__ = [
    "ALLOWED_POSTGRES_RELATIONS",
    "BigQueryRemoteMcpAdapter",
    "ConnectorDependencyError",
    "ConnectorSecurityError",
    "DEFAULT_COLUMN_ALIASES",
    "InboundSchemaMapper",
    "MappingConfig",
    "PII_FIELD_NAMES",
    "PostgresReadOnlyAdapter",
    "hash_customer_id",
    "map_records_to_world_snapshot",
    "sanitize_inbound_record",
    "validate_bigquery_readonly_sql",
    "validate_readonly_select_sql",
]
