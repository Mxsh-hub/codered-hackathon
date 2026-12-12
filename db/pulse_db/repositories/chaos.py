"""Chaos & Obstacle Studio repository (CRUD, timeline, overrides, YAML export)."""

from __future__ import annotations

import json
from typing import Any, Optional
from uuid import UUID

import asyncpg
import yaml

from db.pulse_db.models import ObstacleCreate, ObstacleRow
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table


def _row_to_obstacle(row: asyncpg.Record) -> ObstacleRow:
    data = dict(row)
    if isinstance(data.get("params"), str):
        data["params"] = json.loads(data["params"])
    return ObstacleRow(**data)


async def inject_obstacle(
    payload: ObstacleCreate,
    *,
    obstacle_id: UUID | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> ObstacleRow:
    target_schema = schema or get_active_schema()
    t_obs = qualify_table("active_obstacles", target_schema)
    t_evt = qualify_table("obstacle_events", target_schema)
    params_json = json.dumps(payload.params)

    async def _run(c: asyncpg.Connection) -> ObstacleRow:
        async with c.transaction():
            if obstacle_id is not None:
                row = await c.fetchrow(
                    f"""
                    INSERT INTO {t_obs} (
                        obstacle_id, session_id, obstacle_type, severity, params,
                        start_sim_min, end_sim_min, active, preset_name, created_by
                    )
                    VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, TRUE, $8, $9)
                    ON CONFLICT (obstacle_id) DO UPDATE SET
                        severity = EXCLUDED.severity,
                        params   = EXCLUDED.params,
                        end_sim_min = EXCLUDED.end_sim_min,
                        active   = TRUE
                    RETURNING *
                    """,
                    obstacle_id,
                    payload.session_id,
                    payload.obstacle_type,
                    payload.severity,
                    params_json,
                    payload.start_sim_min,
                    payload.end_sim_min,
                    payload.preset_name,
                    payload.created_by,
                )
            else:
                row = await c.fetchrow(
                    f"""
                    INSERT INTO {t_obs} (
                        session_id, obstacle_type, severity, params,
                        start_sim_min, end_sim_min, active, preset_name, created_by
                    )
                    VALUES ($1, $2, $3, $4::jsonb, $5, $6, TRUE, $7, $8)
                    RETURNING *
                    """,
                    payload.session_id,
                    payload.obstacle_type,
                    payload.severity,
                    params_json,
                    payload.start_sim_min,
                    payload.end_sim_min,
                    payload.preset_name,
                    payload.created_by,
                )

            await c.execute(
                f"""
                INSERT INTO {t_evt} (obstacle_id, session_id, action, sim_min, severity, params_diff)
                VALUES ($1, $2, 'INJECTED', $3, $4, $5::jsonb)
                """,
                row["obstacle_id"],
                payload.session_id,
                payload.start_sim_min,
                payload.severity,
                params_json,
            )
            return _row_to_obstacle(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def tune_obstacle(
    *,
    obstacle_id: UUID,
    sim_min: float,
    severity: Optional[float] = None,
    params_patch: Optional[dict[str, Any]] = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[ObstacleRow]:
    target_schema = schema or get_active_schema()
    t_obs = qualify_table("active_obstacles", target_schema)
    t_evt = qualify_table("obstacle_events", target_schema)
    patch_json = json.dumps(params_patch or {})

    async def _run(c: asyncpg.Connection) -> Optional[ObstacleRow]:
        async with c.transaction():
            row = await c.fetchrow(
                f"""
                UPDATE {t_obs}
                SET severity = COALESCE($2, severity),
                    params   = params || $3::jsonb
                WHERE obstacle_id = $1
                RETURNING *
                """,
                obstacle_id,
                severity,
                patch_json,
            )
            if not row:
                return None
            await c.execute(
                f"""
                INSERT INTO {t_evt} (obstacle_id, session_id, action, sim_min, severity, params_diff)
                VALUES ($1, $2, 'TUNED', $3, $4, $5::jsonb)
                """,
                obstacle_id,
                row["session_id"],
                sim_min,
                row["severity"],
                patch_json,
            )
            return _row_to_obstacle(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def resolve_obstacle(
    *,
    obstacle_id: UUID,
    sim_min: float,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[ObstacleRow]:
    target_schema = schema or get_active_schema()
    t_obs = qualify_table("active_obstacles", target_schema)
    t_evt = qualify_table("obstacle_events", target_schema)

    async def _run(c: asyncpg.Connection) -> Optional[ObstacleRow]:
        async with c.transaction():
            row = await c.fetchrow(
                f"""
                UPDATE {t_obs}
                SET active      = FALSE,
                    end_sim_min = COALESCE(end_sim_min, $2),
                    resolved_at = now()
                WHERE obstacle_id = $1
                RETURNING *
                """,
                obstacle_id,
                sim_min,
            )
            if not row:
                return None
            await c.execute(
                f"""
                INSERT INTO {t_evt} (obstacle_id, session_id, action, sim_min, severity, params_diff)
                VALUES ($1, $2, 'RESOLVED', $3, $4, '{{}}'::jsonb)
                """,
                obstacle_id,
                row["session_id"],
                sim_min,
                row["severity"],
            )
            return _row_to_obstacle(row)

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def list_obstacles(
    session_id: UUID,
    *,
    active_only: bool = False,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[ObstacleRow]:
    t_obs = qualify_table("active_obstacles", schema or get_active_schema())
    sql = f"""
        SELECT * FROM {t_obs}
        WHERE session_id = $1
          AND ($2::bool = FALSE OR active = TRUE)
        ORDER BY start_sim_min ASC, created_at ASC
    """
    if conn is not None:
        rows = await conn.fetch(sql, session_id, active_only)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, session_id, active_only)
    return [_row_to_obstacle(r) for r in rows]


async def get_chaos_timeline(
    session_id: UUID,
    *,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> list[dict[str, Any]]:
    t_view = qualify_table("v_chaos_timeline", schema or get_active_schema())
    sql = f"SELECT * FROM {t_view} WHERE session_id = $1 ORDER BY sim_min ASC, event_id ASC"
    if conn is not None:
        rows = await conn.fetch(sql, session_id)
    else:
        async with get_pool().acquire() as c:
            rows = await c.fetch(sql, session_id)
    out = []
    for r in rows:
        d = dict(r)
        for k in ("params", "params_diff"):
            if isinstance(d.get(k), str):
                d[k] = json.loads(d[k])
        out.append(d)
    return out


async def record_override(
    *,
    session_id: UUID,
    sim_min: float,
    payload: dict[str, Any],
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    t_ovr = qualify_table("operator_overrides", schema or get_active_schema())
    sql = f"INSERT INTO {t_ovr} (session_id, sim_min, payload) VALUES ($1, $2, $3::jsonb)"
    payload_json = json.dumps(payload)
    if conn is not None:
        await conn.execute(sql, session_id, sim_min, payload_json)
    else:
        async with get_pool().acquire() as c:
            await c.execute(sql, session_id, sim_min, payload_json)


async def export_session_yaml(
    session_id: UUID,
    *,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> str:
    """Export a live/chaos session's obstacle timeline as replayable scenario YAML."""
    target_schema = schema or get_active_schema()
    t_sess = qualify_table("engine_sessions", target_schema)
    t_obs = qualify_table("active_obstacles", target_schema)
    t_evt = qualify_table("obstacle_events", target_schema)

    async def _run(c: asyncpg.Connection) -> dict[str, Any]:
        sess = await c.fetchrow(f"SELECT * FROM {t_sess} WHERE session_id = $1", session_id)
        if not sess:
            raise KeyError(f"Session {session_id} not found")
        obs_rows = await c.fetch(
            f"""
            SELECT * FROM {t_obs}
            WHERE session_id = $1
            ORDER BY start_sim_min ASC, created_at ASC
            """,
            session_id,
        )
        evt_rows = await c.fetch(
            f"""
            SELECT * FROM {t_evt}
            WHERE session_id = $1
            ORDER BY sim_min ASC, id ASC
            """,
            session_id,
        )
        disruptions = []
        for o in obs_rows:
            params = json.loads(o["params"]) if isinstance(o["params"], str) else dict(o["params"])
            entry: dict[str, Any] = {
                "obstacle_id": str(o["obstacle_id"]),
                "type": o["obstacle_type"],
                "start_min": float(o["start_sim_min"]),
                "end_min": float(o["end_sim_min"]) if o["end_sim_min"] is not None else None,
                "severity": float(o["severity"]),
                "params": params,
            }
            if o["preset_name"]:
                entry["preset_name"] = o["preset_name"]
            disruptions.append(entry)

        events = []
        for e in evt_rows:
            diff = (
                json.loads(e["params_diff"])
                if isinstance(e["params_diff"], str)
                else dict(e["params_diff"])
            )
            events.append(
                {
                    "obstacle_id": str(e["obstacle_id"]),
                    "action": e["action"],
                    "sim_min": float(e["sim_min"]),
                    "severity": float(e["severity"]) if e["severity"] is not None else None,
                    "params_diff": diff,
                }
            )

        return {
            "scenario_id": sess["scenario_id"] or "SC-CHAOS-REPLAY",
            "name": f"Chaos Replay {sess['session_id']}",
            "seed": int(sess["seed"]),
            "duration_min": 960,
            "tick_sec": 15,
            "road_detour_factor": 1.32,
            "safety_guardrails": {
                "max_speed_dry_kmh": 28.0,
                "max_speed_rain_kmh": 18.0,
                "max_continuous_work_min": 120.0,
                "mandatory_break_trigger_min": 90.0,
                "trip_safety_lookahead_cap_min": 118.0,
                "mandatory_break_min": 15.0,
                "max_batch_dry": 3,
                "max_batch_rain": 2,
            },
            "source_session_id": str(sess["session_id"]),
            "source_mode": sess["mode"],
            "disruptions": disruptions,
            "obstacle_events": events,
        }

    if conn is not None:
        doc = await _run(conn)
    else:
        async with get_pool().acquire() as c:
            doc = await _run(c)
    return yaml.safe_dump(doc, sort_keys=False)
