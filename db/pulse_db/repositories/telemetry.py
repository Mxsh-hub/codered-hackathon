"""Bulk COPY telemetry repository (tick_telemetry, rider_telemetry, solver_latency, alerts)."""

from __future__ import annotations

from datetime import datetime
from typing import Iterable, Sequence
from uuid import UUID

import asyncpg

from db.pulse_db.models import RiderTelemetryRecord, TickTelemetryRecord
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


def _resolve_batch_tenant(
    rows: Sequence[TickTelemetryRecord | RiderTelemetryRecord],
    tenant_id: str | None,
) -> str | None:
    if tenant_id is not None:
        for r in rows:
            if r.tenant_id is not None and r.tenant_id != tenant_id:
                raise ValueError(
                    f"Mixed tenant_id in telemetry batch: {r.tenant_id!r} != {tenant_id!r}"
                )
        return tenant_id
    row_tenants = {r.tenant_id for r in rows if r.tenant_id is not None}
    if not row_tenants:
        return None
    if len(row_tenants) > 1:
        raise ValueError(f"Mixed tenant_id values in telemetry batch: {sorted(row_tenants)!r}")
    return next(iter(row_tenants))


async def bulk_insert_tick_telemetry(
    rows: Sequence[TickTelemetryRecord],
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> int:
    """Bulk COPY tick_telemetry via ON COMMIT DROP staging table with conflict dedup."""
    if not rows:
        return 0
    t_target = qualify_table("tick_telemetry", schema or get_active_schema())
    effective_tenant = _resolve_batch_tenant(rows, tenant_id)

    async def _run(c: asyncpg.Connection) -> int:
        async with c.transaction():
            if effective_tenant is not None:
                active_tenant = await set_tenant_context(c, effective_tenant)
                records = [
                    (
                        r.ts,
                        r.run_id,
                        float(r.sim_min),
                        r.regime,
                        int(r.active_orders),
                        int(r.backlog_count),
                        float(r.solver_ms),
                        float(r.rolling_sla_pct),
                        float(r.rolling_eta_mae),
                        r.policy_mode,
                        active_tenant,
                    )
                    for r in rows
                ]
                await c.execute(
                    """
                    CREATE TEMP TABLE _pulse_tick_stage (
                        ts              TIMESTAMPTZ NOT NULL,
                        run_id          UUID NOT NULL,
                        sim_min         REAL NOT NULL,
                        regime          VARCHAR(32) NOT NULL,
                        active_orders   INT NOT NULL,
                        backlog_count   INT NOT NULL,
                        solver_ms       REAL NOT NULL,
                        rolling_sla_pct REAL NOT NULL,
                        rolling_eta_mae REAL NOT NULL,
                        policy_mode     VARCHAR(32),
                        tenant_id       TEXT NOT NULL
                    ) ON COMMIT DROP
                    """
                )
                await c.copy_records_to_table(
                    "_pulse_tick_stage",
                    records=records,
                    columns=[
                        "ts",
                        "run_id",
                        "sim_min",
                        "regime",
                        "active_orders",
                        "backlog_count",
                        "solver_ms",
                        "rolling_sla_pct",
                        "rolling_eta_mae",
                        "policy_mode",
                        "tenant_id",
                    ],
                )
                status = await c.execute(
                    f"""
                    INSERT INTO {t_target} (
                        ts, run_id, sim_min, regime, active_orders, backlog_count,
                        solver_ms, rolling_sla_pct, rolling_eta_mae, policy_mode, tenant_id
                    )
                    SELECT
                        ts, run_id, sim_min, regime, active_orders, backlog_count,
                        solver_ms, rolling_sla_pct, rolling_eta_mae, policy_mode, tenant_id
                    FROM _pulse_tick_stage
                    ON CONFLICT (run_id, sim_min, ts) DO NOTHING
                    """
                )
            else:
                records = [
                    (
                        r.ts,
                        r.run_id,
                        float(r.sim_min),
                        r.regime,
                        int(r.active_orders),
                        int(r.backlog_count),
                        float(r.solver_ms),
                        float(r.rolling_sla_pct),
                        float(r.rolling_eta_mae),
                        r.policy_mode,
                    )
                    for r in rows
                ]
                await c.execute(
                    """
                    CREATE TEMP TABLE _pulse_tick_stage (
                        ts              TIMESTAMPTZ NOT NULL,
                        run_id          UUID NOT NULL,
                        sim_min         REAL NOT NULL,
                        regime          VARCHAR(32) NOT NULL,
                        active_orders   INT NOT NULL,
                        backlog_count   INT NOT NULL,
                        solver_ms       REAL NOT NULL,
                        rolling_sla_pct REAL NOT NULL,
                        rolling_eta_mae REAL NOT NULL,
                        policy_mode     VARCHAR(32)
                    ) ON COMMIT DROP
                    """
                )
                await c.copy_records_to_table(
                    "_pulse_tick_stage",
                    records=records,
                    columns=[
                        "ts",
                        "run_id",
                        "sim_min",
                        "regime",
                        "active_orders",
                        "backlog_count",
                        "solver_ms",
                        "rolling_sla_pct",
                        "rolling_eta_mae",
                        "policy_mode",
                    ],
                )
                status = await c.execute(
                    f"""
                    INSERT INTO {t_target} (
                        ts, run_id, sim_min, regime, active_orders, backlog_count,
                        solver_ms, rolling_sla_pct, rolling_eta_mae, policy_mode
                    )
                    SELECT
                        ts, run_id, sim_min, regime, active_orders, backlog_count,
                        solver_ms, rolling_sla_pct, rolling_eta_mae, policy_mode
                    FROM _pulse_tick_stage
                    ON CONFLICT (run_id, sim_min, ts) DO NOTHING
                    """
                )
            return int(status.split()[-1])

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def bulk_insert_rider_telemetry(
    rows: Sequence[RiderTelemetryRecord],
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> int:
    """Bulk COPY rider_telemetry via ON COMMIT DROP staging table (strict lon/lat order)."""
    if not rows:
        return 0
    t_target = qualify_table("rider_telemetry", schema or get_active_schema())
    effective_tenant = _resolve_batch_tenant(rows, tenant_id)

    async def _run(c: asyncpg.Connection) -> int:
        async with c.transaction():
            if effective_tenant is not None:
                active_tenant = await set_tenant_context(c, effective_tenant)
                records = [
                    (
                        r.ts,
                        r.run_id,
                        int(r.rider_id),
                        r.status,
                        float(r.speed_kmh),
                        float(r.consec_work_min),
                        bool(r.on_break),
                        float(r.lon),
                        float(r.lat),
                        active_tenant,
                    )
                    for r in rows
                ]
                await c.execute(
                    """
                    CREATE TEMP TABLE _pulse_rider_stage (
                        ts              TIMESTAMPTZ NOT NULL,
                        run_id          UUID NOT NULL,
                        rider_id        INT NOT NULL,
                        status          VARCHAR(24) NOT NULL,
                        speed_kmh       REAL NOT NULL,
                        consec_work_min REAL NOT NULL,
                        on_break        BOOLEAN NOT NULL,
                        lon             DOUBLE PRECISION NOT NULL,
                        lat             DOUBLE PRECISION NOT NULL,
                        tenant_id       TEXT NOT NULL
                    ) ON COMMIT DROP
                    """
                )
                await c.copy_records_to_table(
                    "_pulse_rider_stage",
                    records=records,
                    columns=[
                        "ts",
                        "run_id",
                        "rider_id",
                        "status",
                        "speed_kmh",
                        "consec_work_min",
                        "on_break",
                        "lon",
                        "lat",
                        "tenant_id",
                    ],
                )
                status = await c.execute(
                    f"""
                    INSERT INTO {t_target} (
                        ts, run_id, rider_id, status, speed_kmh, consec_work_min,
                        on_break, location, tenant_id
                    )
                    SELECT
                        ts, run_id, rider_id, status, speed_kmh, consec_work_min, on_break,
                        ST_SetSRID(ST_MakePoint(lon, lat), 4326)::geography, tenant_id
                    FROM _pulse_rider_stage
                    ON CONFLICT (run_id, rider_id, ts) DO NOTHING
                    """
                )
            else:
                records = [
                    (
                        r.ts,
                        r.run_id,
                        int(r.rider_id),
                        r.status,
                        float(r.speed_kmh),
                        float(r.consec_work_min),
                        bool(r.on_break),
                        float(r.lon),
                        float(r.lat),
                    )
                    for r in rows
                ]
                await c.execute(
                    """
                    CREATE TEMP TABLE _pulse_rider_stage (
                        ts              TIMESTAMPTZ NOT NULL,
                        run_id          UUID NOT NULL,
                        rider_id        INT NOT NULL,
                        status          VARCHAR(24) NOT NULL,
                        speed_kmh       REAL NOT NULL,
                        consec_work_min REAL NOT NULL,
                        on_break        BOOLEAN NOT NULL,
                        lon             DOUBLE PRECISION NOT NULL,
                        lat             DOUBLE PRECISION NOT NULL
                    ) ON COMMIT DROP
                    """
                )
                await c.copy_records_to_table(
                    "_pulse_rider_stage",
                    records=records,
                    columns=[
                        "ts",
                        "run_id",
                        "rider_id",
                        "status",
                        "speed_kmh",
                        "consec_work_min",
                        "on_break",
                        "lon",
                        "lat",
                    ],
                )
                status = await c.execute(
                    f"""
                    INSERT INTO {t_target} (
                        ts, run_id, rider_id, status, speed_kmh, consec_work_min, on_break, location
                    )
                    SELECT
                        ts, run_id, rider_id, status, speed_kmh, consec_work_min, on_break,
                        ST_SetSRID(ST_MakePoint(lon, lat), 4326)::geography
                    FROM _pulse_rider_stage
                    ON CONFLICT (run_id, rider_id, ts) DO NOTHING
                    """
                )
            return int(status.split()[-1])

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)


async def insert_alerts(
    alerts: Iterable[tuple[UUID, float, str, str, str, datetime]],
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    rows = list(alerts)
    if not rows:
        return
    t_alerts = qualify_table("alerts", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"""
            INSERT INTO {t_alerts} (run_id, sim_min, severity, code, msg, ts, tenant_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
        """
        async def _run(c: asyncpg.Connection) -> None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                await c.executemany(sql, [(*row, active_tenant) for row in rows])
    else:
        sql = f"""
            INSERT INTO {t_alerts} (run_id, sim_min, severity, code, msg, ts)
            VALUES ($1, $2, $3, $4, $5, $6)
        """
        async def _run(c: asyncpg.Connection) -> None:
            await c.executemany(sql, rows)

    if conn is not None:
        await _run(conn)
    else:
        async with get_pool().acquire() as c:
            await _run(c)
