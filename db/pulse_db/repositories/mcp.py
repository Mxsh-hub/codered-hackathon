"""MCP async task tracking and audit log repository (Phase 5)."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Dict, List, Optional

import asyncpg
from pydantic import BaseModel, ConfigDict

from db.pulse_db.pool import (
    get_active_schema,
    get_pool,
    qualify_table,
    set_tenant_context,
    validate_tenant_id,
)

VALID_MCP_TASK_STATUSES: frozenset[str] = frozenset(
    {
        "submitted",
        "working",
        "input_required",
        "completed",
        "failed",
        "cancelled",
    }
)


class McpTaskRow(BaseModel):
    """Pydantic v2 representation of a row in `pulse.mcp_tasks`."""

    model_config = ConfigDict(from_attributes=True)

    task_id: str
    tenant_id: str = "default"
    tool_name: str
    status: str = "submitted"
    progress_pct: float = 0.0
    result_summary_json: Optional[dict[str, Any]] = None
    artifact_uri: Optional[str] = None
    error_text: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None


class McpAuditLogRow(BaseModel):
    """Pydantic v2 representation of a row in `pulse.mcp_audit_log`."""

    model_config = ConfigDict(from_attributes=True)

    id: Optional[int] = None
    ts: Optional[datetime] = None
    tenant_id: str = "default"
    mcp_client_id: Optional[str] = None
    actor_sub: Optional[str] = None
    token_jti: Optional[str] = None
    tool_name: str
    args_sha256: str
    elicitation_id: Optional[str] = None
    decision_outcome: str
    latency_ms: Optional[float] = None


def _parse_optional_ts(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        if cleaned.endswith("Z"):
            cleaned = f"{cleaned[:-1]}+00:00"
        return datetime.fromisoformat(cleaned)
    raise ValueError(f"Invalid timestamp value: {value!r}")


def _serialize_json(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        # Validate JSON string eagerly so malformed payloads fail before DB round-trip.
        json.loads(value)
        return value
    return json.dumps(value)


def _resolve_task_id(task_id: Any) -> str:
    if not isinstance(task_id, str) or not task_id.strip():
        raise ValueError(f"Invalid task_id: {task_id!r}")
    return task_id.strip()


def _resolve_tool_name(tool_name: Any) -> str:
    if not isinstance(tool_name, str) or not tool_name.strip():
        raise ValueError(f"Invalid tool_name: {tool_name!r}")
    return tool_name.strip()


def _resolve_status(status: Any) -> str:
    if not isinstance(status, str) or status.strip() not in VALID_MCP_TASK_STATUSES:
        raise ValueError(
            f"Invalid status {status!r}; expected one of {sorted(VALID_MCP_TASK_STATUSES)}"
        )
    return status.strip()


def _row_to_mcp_task(row: asyncpg.Record) -> McpTaskRow:
    data = dict(row)
    if isinstance(data.get("result_summary_json"), str):
        data["result_summary_json"] = json.loads(data["result_summary_json"])
    return McpTaskRow(**data)


def _row_to_mcp_audit_log(row: asyncpg.Record) -> McpAuditLogRow:
    return McpAuditLogRow(**dict(row))


async def upsert_mcp_task(
    task: Dict[str, Any],
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> McpTaskRow:
    """Insert or update a tenant-scoped MCP task row in `pulse.mcp_tasks`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    task_id = _resolve_task_id(task.get("task_id", ""))
    tool_name = _resolve_tool_name(task.get("tool_name", ""))
    status = _resolve_status(
        task.get("status") if task.get("status") is not None else "submitted"
    )
    progress_pct = float(task.get("progress_pct") or 0.0)
    result_summary_json = _serialize_json(task.get("result_summary_json"))
    artifact_uri = task.get("artifact_uri")
    error_text = task.get("error_text") if "error_text" in task else task.get("error")
    created_at = _parse_optional_ts(task.get("created_at"))
    updated_at = _parse_optional_ts(task.get("updated_at"))
    expires_at = _parse_optional_ts(task.get("expires_at"))

    t_tasks = qualify_table("mcp_tasks", schema or get_active_schema())
    sql = f"""
        INSERT INTO {t_tasks} (
            task_id,
            tenant_id,
            tool_name,
            status,
            progress_pct,
            result_summary_json,
            artifact_uri,
            error_text,
            created_at,
            updated_at,
            expires_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6::jsonb, $7, $8,
            COALESCE($9::timestamptz, now()),
            COALESCE($10::timestamptz, now()),
            $11::timestamptz
        )
        ON CONFLICT (task_id) DO UPDATE SET
            tool_name = EXCLUDED.tool_name,
            status = EXCLUDED.status,
            progress_pct = EXCLUDED.progress_pct,
            result_summary_json = COALESCE(EXCLUDED.result_summary_json, {t_tasks}.result_summary_json),
            artifact_uri = COALESCE(EXCLUDED.artifact_uri, {t_tasks}.artifact_uri),
            error_text = EXCLUDED.error_text,
            updated_at = EXCLUDED.updated_at,
            expires_at = COALESCE(EXCLUDED.expires_at, {t_tasks}.expires_at)
        WHERE {t_tasks}.tenant_id = $2
        RETURNING *
    """

    async def _run(c: asyncpg.Connection) -> McpTaskRow:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(
                sql,
                task_id,
                active_tenant,
                tool_name,
                status,
                progress_pct,
                result_summary_json,
                artifact_uri,
                error_text,
                created_at,
                updated_at,
                expires_at,
            )
            if row is None:
                raise ValueError(
                    f"MCP task {task_id!r} could not be upserted for tenant {active_tenant!r}"
                )
            return _row_to_mcp_task(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def get_mcp_task(
    task_id: str,
    *,
    tenant_id: str = "default",
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[McpTaskRow]:
    """Fetch a single MCP task scoped explicitly to `tenant_id`."""
    resolved_tenant = validate_tenant_id(tenant_id)
    cleaned_task_id = _resolve_task_id(task_id)
    t_tasks = qualify_table("mcp_tasks", schema or get_active_schema())
    sql = f"SELECT * FROM {t_tasks} WHERE tenant_id = $1 AND task_id = $2"

    async def _run(c: asyncpg.Connection) -> Optional[McpTaskRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            row = await c.fetchrow(sql, active_tenant, cleaned_task_id)
            return _row_to_mcp_task(row) if row else None

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def list_mcp_tasks(
    *,
    tenant_id: str = "default",
    status: Optional[str] = None,
    limit: int = 50,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> List[McpTaskRow]:
    """List recent MCP tasks for `tenant_id`, optionally filtered by status."""
    resolved_tenant = validate_tenant_id(tenant_id)
    resolved_status = _resolve_status(status) if status is not None else None
    clamped_limit = max(1, min(int(limit), 500))
    t_tasks = qualify_table("mcp_tasks", schema or get_active_schema())

    if resolved_status is not None:
        sql = (
            f"SELECT * FROM {t_tasks} "
            f"WHERE tenant_id = $1 AND status = $2 "
            f"ORDER BY created_at DESC "
            f"LIMIT $3"
        )
    else:
        sql = (
            f"SELECT * FROM {t_tasks} "
            f"WHERE tenant_id = $1 "
            f"ORDER BY created_at DESC "
            f"LIMIT $2"
        )

    async def _run(c: asyncpg.Connection) -> List[McpTaskRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            if resolved_status is not None:
                rows = await c.fetch(sql, active_tenant, resolved_status, clamped_limit)
            else:
                rows = await c.fetch(sql, active_tenant, clamped_limit)
            return [_row_to_mcp_task(row) for row in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def list_mcp_audit_logs(
    *,
    tenant_id: str = "default",
    limit: int = 50,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> List[McpAuditLogRow]:
    """List recent MCP audit log entries for `tenant_id` (limit clamped 1..100)."""
    resolved_tenant = validate_tenant_id(tenant_id)
    clamped_limit = max(1, min(int(limit), 100))
    t_audit = qualify_table("mcp_audit_log", schema or get_active_schema())
    sql = (
        f"SELECT * FROM {t_audit} "
        f"WHERE tenant_id = $1 "
        f"ORDER BY ts DESC "
        f"LIMIT $2"
    )

    async def _run(c: asyncpg.Connection) -> List[McpAuditLogRow]:
        async with c.transaction():
            active_tenant = await set_tenant_context(c, resolved_tenant)
            rows = await c.fetch(sql, active_tenant, clamped_limit)
            return [_row_to_mcp_audit_log(row) for row in rows]

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
