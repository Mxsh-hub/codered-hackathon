"""Standalone Redis Streams -> Supabase Postgres persister.

Reads from `stream:orders`, `stream:ticks`, `stream:disruptions`, and discovered
`stream:commands:*` using consumer group `cg:db-persister` (read-only on Redis;
never XTRIM/DEL/FLUSH*). Commits idempotent batches to Supabase before XACK.
"""

from __future__ import annotations

import asyncio
import json
import logging
import signal
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID

import asyncpg
import redis.asyncio as aioredis
from redis.exceptions import ResponseError

from db.pulse_db.config import DatabaseSettings, get_settings
from db.pulse_db.models import (
    ObstacleCreate,
    OrderCreate,
    OrderItemInput,
    RiderIncidentCreate,
    RiderTelemetryRecord,
    TickTelemetryRecord,
)
from db.pulse_db.pool import close_pool, init_pool, qualify_table
from db.pulse_db.repositories import chaos, incidents, orders, telemetry

logger = logging.getLogger("pulse.persister")

STATIC_STREAMS = ("stream:orders", "stream:ticks", "stream:disruptions")


@dataclass
class PersisterStats:
    ticks_written: int = 0
    rider_telemetry_written: int = 0
    orders_written: int = 0
    obstacles_written: int = 0
    incidents_written: int = 0
    dead_letters: int = 0
    acks: int = 0
    errors: int = 0
    tick_counter_by_run: dict[str, int] = field(default_factory=dict)

    def to_prometheus(self) -> str:
        lines = [
            "# HELP pulse_persister_rows_written Total rows persisted by type",
            "# TYPE pulse_persister_rows_written counter",
            f'pulse_persister_rows_written{{kind="ticks"}} {self.ticks_written}',
            f'pulse_persister_rows_written{{kind="rider_telemetry"}} {self.rider_telemetry_written}',
            f'pulse_persister_rows_written{{kind="orders"}} {self.orders_written}',
            f'pulse_persister_rows_written{{kind="obstacles"}} {self.obstacles_written}',
            f'pulse_persister_rows_written{{kind="incidents"}} {self.incidents_written}',
            "# HELP pulse_persister_dead_letters Total dead-lettered messages",
            "# TYPE pulse_persister_dead_letters counter",
            f"pulse_persister_dead_letters {self.dead_letters}",
            "# HELP pulse_persister_acks Total stream messages acknowledged after DB commit",
            "# TYPE pulse_persister_acks counter",
            f"pulse_persister_acks {self.acks}",
            "# HELP pulse_persister_errors Total batch processing errors",
            "# TYPE pulse_persister_errors counter",
            f"pulse_persister_errors {self.errors}",
        ]
        return "\n".join(lines) + "\n"


def _parse_ts(val: Any) -> datetime:
    if isinstance(val, datetime):
        return val if val.tzinfo else val.replace(tzinfo=timezone.utc)
    if isinstance(val, (int, float)):
        return datetime.fromtimestamp(float(val), tz=timezone.utc)
    if isinstance(val, str) and val:
        s = val.replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc)


def _decode_fields(raw_fields: dict[Any, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in raw_fields.items():
        key = k.decode("utf-8") if isinstance(k, (bytes, bytearray)) else str(k)
        val = v.decode("utf-8") if isinstance(v, (bytes, bytearray)) else v
        if isinstance(val, str) and val.startswith(("{", "[")):
            try:
                out[key] = json.loads(val)
                continue
            except json.JSONDecodeError:
                pass
        out[key] = val
    # Support single-field {"payload": "...json..."} envelope as well
    if "payload" in out and isinstance(out["payload"], dict) and len(out) == 1:
        return out["payload"]
    return out


async def ensure_consumer_group(
    redis_client: Any,
    stream: str,
    group: str,
) -> None:
    """Idempotently create cg:db-persister on a stream without altering other groups."""
    try:
        await redis_client.xgroup_create(stream, group, id="0-0", mkstream=True)
    except ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


async def discover_command_streams(redis_client: Any) -> list[str]:
    """Read-only scan for stream:commands:* streams."""
    found: list[str] = []
    cursor = 0
    while True:
        cursor, keys = await redis_client.scan(cursor=cursor, match="stream:commands:*", count=100)
        for k in keys:
            found.append(k.decode("utf-8") if isinstance(k, (bytes, bytearray)) else str(k))
        if cursor == 0:
            break
    return sorted(set(found))


async def _write_dead_letter(
    conn: asyncpg.Connection,
    stream: str,
    msg_id: str,
    payload: dict[str, Any],
    error: str,
    schema: str,
) -> None:
    t_dlq = qualify_table("persister_dead_letter", schema)
    await conn.execute(
        f"""
        INSERT INTO {t_dlq} (stream, msg_id, payload, error)
        VALUES ($1, $2, $3::jsonb, $4)
        ON CONFLICT (stream, msg_id) DO NOTHING
        """,
        stream,
        msg_id,
        json.dumps(payload, default=str),
        error[:2000],
    )


async def _handle_order_message(
    conn: asyncpg.Connection,
    data: dict[str, Any],
    schema: str,
) -> None:
    event_type = str(data.get("event_type", "order.placed"))
    run_id = UUID(str(data["run_id"]))
    order_id = int(data["order_id"])

    if event_type == "order.placed" or "placed_at_min" in data:
        items_raw = data.get("items") or []
        items = [
            OrderItemInput(
                line_no=int(it.get("line_no", idx + 1)),
                sku_id=int(it["sku_id"]),
                qty=int(it.get("qty", 1)),
                unit_price_inr=Decimal(str(it.get("unit_price_inr", "0"))),
                original_sku_id=(
                    int(it["original_sku_id"]) if it.get("original_sku_id") is not None else None
                ),
            )
            for idx, it in enumerate(items_raw)
        ]
        order = OrderCreate(
            order_id=order_id,
            run_id=run_id,
            placed_at_min=float(data["placed_at_min"]),
            lat=float(data["lat"]),
            lon=float(data["lon"]),
            is_gated=bool(data.get("is_gated", False)),
            assigned_store=(
                int(data["assigned_store"]) if data.get("assigned_store") is not None else None
            ),
            sla_target_min=float(data.get("sla_target_min", 10.0)),
            eta_pred_min=float(data["eta_pred_min"]),
            eta_low_min=(
                float(data["eta_low_min"]) if data.get("eta_low_min") is not None else None
            ),
            eta_high_min=(
                float(data["eta_high_min"]) if data.get("eta_high_min") is not None else None
            ),
            batch_size=int(data.get("batch_size", 1)),
            substituted=bool(data.get("substituted", False)),
            nudge_credit_inr=Decimal(str(data.get("nudge_credit_inr", "0"))),
            status=str(data.get("status", "QUEUED_PICK")),
            session_id=UUID(str(data["session_id"])) if data.get("session_id") else None,
            source=str(data.get("source", "SIM")),
            rider_id=int(data["rider_id"]) if data.get("rider_id") is not None else None,
            cancel_reason=data.get("cancel_reason"),
        )
        await orders.create_order(order, items or None, conn=conn, schema=schema)
        return

    if event_type == "order.substituted":
        await orders.mark_substituted(
            run_id=run_id,
            order_id=order_id,
            from_sku_id=int(data["from_sku_id"]),
            to_sku_id=int(data["to_sku_id"]) if data.get("to_sku_id") is not None else None,
            kind=str(data.get("kind", "SKU_SWAP")),
            accepted=bool(data.get("accepted", True)),
            line_no=int(data["line_no"]) if data.get("line_no") is not None else None,
            conn=conn,
            schema=schema,
        )
        return

    # Stage transition / delivery / cancellation
    stage = str(data.get("stage") or data.get("status") or "PICKING")
    await orders.record_stage(
        run_id=run_id,
        order_id=order_id,
        stage=stage,
        sim_min=float(data["sim_min"]),
        store_id=int(data["store_id"]) if data.get("store_id") is not None else None,
        rider_id=int(data["rider_id"]) if data.get("rider_id") is not None else None,
        actual_deliv_min=(
            float(data["actual_deliv_min"]) if data.get("actual_deliv_min") is not None else None
        ),
        cancel_reason=data.get("cancel_reason"),
        ts=_parse_ts(data.get("ts")),
        conn=conn,
        schema=schema,
    )


async def _handle_disruption_message(
    conn: asyncpg.Connection,
    data: dict[str, Any],
    schema: str,
    stats: PersisterStats,
) -> None:
    event_type = str(data.get("event_type", ""))
    if event_type == "rider.incident" or "incident_type" in data:
        inc_id = UUID(str(data["incident_id"])) if data.get("incident_id") else None
        affected = [int(x) for x in (data.get("affected_orders") or [])]
        await incidents.record_incident(
            RiderIncidentCreate(
                run_id=UUID(str(data["run_id"])),
                rider_id=int(data["rider_id"]),
                sim_min=float(data["sim_min"]),
                incident_type=str(data["incident_type"]),
                affected_orders=affected,
                recovery_action=data.get("recovery_action"),
                recovery_ms=(
                    float(data["recovery_ms"]) if data.get("recovery_ms") is not None else None
                ),
            ),
            incident_id=inc_id,
            conn=conn,
            schema=schema,
        )
        stats.incidents_written += 1
        return

    obs_id = UUID(str(data["obstacle_id"])) if data.get("obstacle_id") else None
    if event_type == "obstacle.resolved" and obs_id is not None:
        await chaos.resolve_obstacle(
            obstacle_id=obs_id,
            sim_min=float(data["sim_min"]),
            conn=conn,
            schema=schema,
        )
        stats.obstacles_written += 1
        return

    if event_type == "obstacle.tuned" and obs_id is not None:
        await chaos.tune_obstacle(
            obstacle_id=obs_id,
            sim_min=float(data["sim_min"]),
            severity=float(data["severity"]) if data.get("severity") is not None else None,
            params_patch=data.get("params_diff") or data.get("params") or {},
            conn=conn,
            schema=schema,
        )
        stats.obstacles_written += 1
        return

    if event_type in ("obstacle.injected", "") and "obstacle_type" in data:
        await chaos.inject_obstacle(
            ObstacleCreate(
                session_id=UUID(str(data["session_id"])),
                obstacle_type=str(data["obstacle_type"]),
                severity=float(data.get("severity", 1.0)),
                params=data.get("params") or {},
                start_sim_min=float(data.get("start_sim_min", data.get("sim_min", 0.0))),
                end_sim_min=(
                    float(data["end_sim_min"]) if data.get("end_sim_min") is not None else None
                ),
                preset_name=data.get("preset_name"),
                created_by=str(data.get("created_by", "operator")),
            ),
            obstacle_id=obs_id,
            conn=conn,
            schema=schema,
        )
        stats.obstacles_written += 1
        return

    raise ValueError(f"Unknown disruption message shape: {event_type!r}")


async def _handle_command_message(
    conn: asyncpg.Connection,
    data: dict[str, Any],
    schema: str,
    stats: PersisterStats,
) -> None:
    event_type = str(data.get("event_type", ""))
    if event_type == "rescue.triggered" and data.get("run_id") and data.get("rider_id") is not None:
        inc_id = UUID(str(data["incident_id"])) if data.get("incident_id") else None
        await incidents.record_incident(
            RiderIncidentCreate(
                run_id=UUID(str(data["run_id"])),
                rider_id=int(data["rider_id"]),
                sim_min=float(data.get("sim_min", 0.0)),
                incident_type=str(data.get("incident_type", "BREAKDOWN_MIDTRIP")),
                affected_orders=[int(x) for x in (data.get("order_ids") or [])],
                recovery_action=data.get("recovery_action", "RESCUE_RIDER_DISPATCHED"),
                recovery_ms=(
                    float(data["recovery_ms"]) if data.get("recovery_ms") is not None else None
                ),
            ),
            incident_id=inc_id,
            conn=conn,
            schema=schema,
        )
        stats.incidents_written += 1
    elif event_type == "override.applied" and data.get("session_id"):
        await chaos.record_override(
            session_id=UUID(str(data["session_id"])),
            sim_min=float(data.get("sim_min", 0.0)),
            payload=data.get("payload") or {},
            conn=conn,
            schema=schema,
        )
    elif event_type in {"dispatch.assigned", "reposition.issued"}:
        # Command stream operational events that do not require a separate table
        return
    else:
        raise ValueError(f"Unsupported command event_type: {event_type!r}")


async def process_stream_batch(
    redis_client: Any,
    pool: asyncpg.Pool,
    batch: list[tuple[str, str, dict[Any, Any]]],
    *,
    group: str,
    schema: str = "pulse",
    sample_every_n_ticks: int = 1,
    stats: PersisterStats | None = None,
) -> PersisterStats:
    """Persist one batch of (stream, msg_id, fields) inside DB transactions, then XACK."""
    st = stats or PersisterStats()
    if not batch:
        return st

    tick_records: list[TickTelemetryRecord] = []
    rider_records: list[RiderTelemetryRecord] = []
    alert_records: list[tuple[UUID, float, str, str, str, datetime]] = []
    tick_ack_targets: list[tuple[str, str]] = []
    other_messages: list[tuple[str, str, dict[str, Any]]] = []
    dead_letters: list[tuple[str, str, dict[str, Any], str]] = []

    for stream, msg_id, raw_fields in batch:
        try:
            data = _decode_fields(raw_fields)
        except Exception as exc:
            dead_letters.append((stream, msg_id, {"raw": repr(raw_fields)}, str(exc)))
            continue

        if stream == "stream:ticks":
            try:
                run_id = UUID(str(data["run_id"]))
                ts = _parse_ts(data.get("ts"))
                sim_min = float(data["sim_min"])
                run_key = str(run_id)
                idx = st.tick_counter_by_run.get(run_key, 0)
                st.tick_counter_by_run[run_key] = idx + 1

                if idx % max(1, sample_every_n_ticks) == 0:
                    tick_records.append(
                        TickTelemetryRecord(
                            ts=ts,
                            run_id=run_id,
                            sim_min=sim_min,
                            regime=str(data.get("regime", "NORMAL")),
                            active_orders=int(data.get("active_orders", 0)),
                            backlog_count=int(data.get("backlog_count", 0)),
                            solver_ms=float(data.get("solver_ms", 0.0)),
                            rolling_sla_pct=float(data.get("rolling_sla_pct", 100.0)),
                            rolling_eta_mae=float(data.get("rolling_eta_mae", 0.0)),
                            policy_mode=data.get("policy_mode"),
                        )
                    )
                    for r in data.get("riders") or []:
                        rider_records.append(
                            RiderTelemetryRecord(
                                ts=ts,
                                run_id=run_id,
                                rider_id=int(r["rider_id"]),
                                status=str(r["status"]),
                                speed_kmh=float(r.get("speed_kmh", 0.0)),
                                consec_work_min=float(r.get("consec_work_min", 0.0)),
                                on_break=bool(r.get("on_break", False)),
                                lat=float(r["lat"]),
                                lon=float(r["lon"]),
                            )
                        )
                for a in data.get("alerts") or []:
                    alert_records.append(
                        (
                            run_id,
                            float(a.get("sim_min", sim_min)),
                            str(a.get("severity", "INFO")),
                            str(a.get("code", "ALERT")),
                            str(a.get("msg", "")),
                            _parse_ts(a.get("ts", ts)),
                        )
                    )
                tick_ack_targets.append((stream, msg_id))
            except Exception as exc:
                dead_letters.append((stream, msg_id, data, str(exc)))
        else:
            other_messages.append((stream, msg_id, data))

    ack_targets: list[tuple[str, str]] = []

    async with pool.acquire() as conn:
        # 1. Bulk COPY tick + rider telemetry + alerts atomically
        if tick_ack_targets:
            async with conn.transaction():
                if tick_records:
                    await telemetry.bulk_insert_tick_telemetry(
                        tick_records, conn=conn, schema=schema
                    )
                    st.ticks_written += len(tick_records)
                if rider_records:
                    await telemetry.bulk_insert_rider_telemetry(
                        rider_records, conn=conn, schema=schema
                    )
                    st.rider_telemetry_written += len(rider_records)
                if alert_records:
                    await telemetry.insert_alerts(alert_records, conn=conn, schema=schema)
            ack_targets.extend(tick_ack_targets)

        # 2. Orders, disruptions, commands inside individual savepoint/tx
        for stream, msg_id, data in other_messages:
            try:
                async with conn.transaction():
                    if stream == "stream:orders":
                        await _handle_order_message(conn, data, schema)
                        st.orders_written += 1
                    elif stream == "stream:disruptions":
                        await _handle_disruption_message(conn, data, schema, st)
                    elif stream.startswith("stream:commands:"):
                        await _handle_command_message(conn, data, schema, st)
                    else:
                        raise ValueError(f"Unrecognized stream {stream!r}")
                ack_targets.append((stream, msg_id))
            except Exception as exc:
                dead_letters.append((stream, msg_id, data, str(exc)))

        # 3. Persist malformed messages to dead-letter table before ACKing
        for stream, msg_id, payload, err in dead_letters:
            async with conn.transaction():
                await _write_dead_letter(conn, stream, msg_id, payload, err, schema)
            st.dead_letters += 1
            ack_targets.append((stream, msg_id))

    # 4. XACK strictly AFTER Postgres commit
    if ack_targets:
        by_stream: dict[str, list[str]] = {}
        for stream, msg_id in ack_targets:
            by_stream.setdefault(stream, []).append(msg_id)
        for stream, ids in by_stream.items():
            await redis_client.xack(stream, group, *ids)
            st.acks += len(ids)

    return st


async def _start_metrics_server(port: int, stats: PersisterStats) -> asyncio.AbstractServer | None:
    if port <= 0:
        return None

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            await reader.read(1024)
            body = stats.to_prometheus().encode("utf-8")
            resp = (
                b"HTTP/1.1 200 OK\r\n"
                b"Content-Type: text/plain; version=0.0.4\r\n"
                + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode("ascii")
                + body
            )
            writer.write(resp)
            await writer.drain()
        finally:
            writer.close()

    return await asyncio.start_server(handle, host="0.0.0.0", port=port)


async def run_persister(settings: DatabaseSettings | None = None) -> None:
    cfg = settings or get_settings()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )

    pool = await init_pool(cfg, use_session_url=False, min_size=2, max_size=8)
    redis_client = aioredis.from_url(cfg.redis_url, decode_responses=False)
    stats = PersisterStats()
    consumer_name = f"persister-{cfg.db_schema}"
    stop_event = asyncio.Event()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    metrics_server = await _start_metrics_server(cfg.persister_metrics_port, stats)
    known_streams: set[str] = set()

    async def refresh_streams() -> None:
        discovered = await discover_command_streams(redis_client)
        for s in list(STATIC_STREAMS) + discovered:
            if s not in known_streams:
                await ensure_consumer_group(redis_client, s, cfg.persister_consumer_group)
                known_streams.add(s)

    try:
        await refresh_streams()
        # Recover pending entries on startup via XAUTOCLAIM
        for s in sorted(known_streams):
            try:
                res = await redis_client.xautoclaim(
                    s,
                    cfg.persister_consumer_group,
                    consumer_name,
                    min_idle_time=30000,
                    start_id="0-0",
                    count=cfg.persister_batch_size,
                )
                claimed = res[1] if isinstance(res, (list, tuple)) and len(res) > 1 else []
                if claimed:
                    batch = [(s, mid.decode() if isinstance(mid, bytes) else str(mid), flds) for mid, flds in claimed]
                    await process_stream_batch(
                        redis_client,
                        pool,
                        batch,
                        group=cfg.persister_consumer_group,
                        schema=cfg.db_schema,
                        sample_every_n_ticks=cfg.telemetry_sample_every_n_ticks,
                        stats=stats,
                    )
            except Exception as exc:
                logger.warning("XAUTOCLAIM failed for %s: %s", s, exc)

        logger.info("Stream persister listening on streams=%s", sorted(known_streams))
        loop_iter = 0
        while not stop_event.is_set():
            loop_iter += 1
            if loop_iter % 15 == 0:
                await refresh_streams()

            stream_map = {s: ">" for s in sorted(known_streams)}
            try:
                replies = await redis_client.xreadgroup(
                    groupname=cfg.persister_consumer_group,
                    consumername=consumer_name,
                    streams=stream_map,
                    count=cfg.persister_batch_size,
                    block=cfg.persister_flush_ms,
                )
            except Exception as exc:
                stats.errors += 1
                logger.error("XREADGROUP error: %s", exc)
                await asyncio.sleep(1.0)
                continue

            if not replies:
                continue

            batch: list[tuple[str, str, dict[Any, Any]]] = []
            for raw_stream, entries in replies:
                sname = raw_stream.decode("utf-8") if isinstance(raw_stream, bytes) else str(raw_stream)
                for raw_id, fields in entries:
                    mid = raw_id.decode("utf-8") if isinstance(raw_id, bytes) else str(raw_id)
                    batch.append((sname, mid, fields))

            try:
                await process_stream_batch(
                    redis_client,
                    pool,
                    batch,
                    group=cfg.persister_consumer_group,
                    schema=cfg.db_schema,
                    sample_every_n_ticks=cfg.telemetry_sample_every_n_ticks,
                    stats=stats,
                )
            except Exception as exc:
                stats.errors += 1
                logger.exception("Batch persistence failed (will retry via pending entries): %s", exc)
    finally:
        if metrics_server is not None:
            metrics_server.close()
            await metrics_server.wait_closed()
        await redis_client.aclose()
        await close_pool()


def main() -> None:
    asyncio.run(run_persister())


if __name__ == "__main__":
    main()
