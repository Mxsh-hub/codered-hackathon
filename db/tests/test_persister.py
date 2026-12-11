"""Stream persister decoding, ACK-after-commit, dead-letter, and redelivery tests."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from uuid import uuid4

import pytest

from db.persister.stream_persister import PersisterStats, _decode_fields, process_stream_batch
from db.pulse_db.models import EngineSessionCreate, SimulationRunCreate
from db.pulse_db.repositories import runs, sessions


class _FakeRedis:
    def __init__(self) -> None:
        self.acked: list[tuple[str, str, tuple[str, ...]]] = []

    async def xack(self, stream: str, group: str, *ids: str) -> int:
        self.acked.append((stream, group, ids))
        return len(ids)


class _FailingTx:
    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FailingConn:
    def transaction(self):
        return _FailingTx()

    async def execute(self, *args, **kwargs):
        raise RuntimeError("simulated DB outage")

    async def copy_records_to_table(self, *args, **kwargs):
        raise RuntimeError("simulated DB outage")


class _FailingAcquire:
    async def __aenter__(self):
        return _FailingConn()

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FailingPool:
    def acquire(self):
        return _FailingAcquire()


def test_decode_fields_handles_bytes_and_json() -> None:
    decoded = _decode_fields({b"run_id": b"abc", b"riders": b'[{"rider_id": 1}]'})
    assert decoded["run_id"] == "abc"
    assert decoded["riders"] == [{"rider_id": 1}]

    envelope = _decode_fields({"payload": json.dumps({"event_type": "tick.snapshot", "sim_min": 5.0})})
    assert envelope["event_type"] == "tick.snapshot"


def test_prometheus_metrics_format() -> None:
    st = PersisterStats(ticks_written=4, acks=4, dead_letters=1)
    text = st.to_prometheus()
    assert 'pulse_persister_rows_written{kind="ticks"} 4' in text
    assert "pulse_persister_acks 4" in text
    assert "pulse_persister_dead_letters 1" in text


@pytest.mark.asyncio
async def test_ack_never_called_if_db_commit_fails() -> None:
    fake_redis = _FakeRedis()
    batch = [
        (
            "stream:ticks",
            "1-0",
            {
                b"run_id": str(uuid4()).encode(),
                b"sim_min": b"10.0",
                b"regime": b"NORMAL",
                b"active_orders": b"5",
                b"backlog_count": b"1",
                b"solver_ms": b"1.2",
                b"rolling_sla_pct": b"95.0",
                b"rolling_eta_mae": b"1.1",
            },
        )
    ]
    with pytest.raises(RuntimeError, match="simulated DB outage"):
        await process_stream_batch(
            fake_redis,
            _FailingPool(),  # type: ignore[arg-type]
            batch,
            group="cg:db-persister",
        )
    assert fake_redis.acked == []


@pytest.mark.asyncio
async def test_persister_roundtrip_idempotent_redelivery_and_dlq(
    migrated_schema: str, db_pool
) -> None:
    fake_redis = _FakeRedis()
    async with db_pool.acquire() as conn:
        sess = await sessions.create_session(
            EngineSessionCreate(mode="SIMULATION", scenario_id="SC-01", seed=2026),
            conn=conn,
            schema=migrated_schema,
        )
        run = await runs.create_run(
            SimulationRunCreate(
                session_id=sess.session_id,
                scenario_id="SC-01",
                policy_mode="PULSE",
                rng_seed=2026,
                config_sha256="b" * 64,
            ),
            conn=conn,
            schema=migrated_schema,
        )

    ts_iso = datetime(2026, 12, 11, 18, 30, tzinfo=timezone.utc).isoformat()
    obs_id = str(uuid4())
    batch = [
        (
            "stream:ticks",
            "100-0",
            {
                "run_id": str(run.run_id),
                "ts": ts_iso,
                "sim_min": "690.25",
                "regime": "RAIN_SURGE",
                "active_orders": "42",
                "backlog_count": "7",
                "solver_ms": "4.5",
                "rolling_sla_pct": "88.5",
                "rolling_eta_mae": "1.6",
                "riders": json.dumps(
                    [
                        {
                            "rider_id": 1,
                            "status": "DELIVERING_BATCH",
                            "speed_kmh": 16.0,
                            "consec_work_min": 55.0,
                            "on_break": False,
                            "lat": 12.9352,
                            "lon": 77.6245,
                        }
                    ]
                ),
            },
        ),
        (
            "stream:orders",
            "100-1",
            {
                "event_type": "order.placed",
                "run_id": str(run.run_id),
                "session_id": str(sess.session_id),
                "order_id": "555",
                "placed_at_min": "690.1",
                "lat": "12.9352",
                "lon": "77.6245",
                "is_gated": "1",
                "sla_target_min": "10.0",
                "eta_pred_min": "8.5",
                "status": "QUEUED_PICK",
                "source": "SIM",
            },
        ),
        (
            "stream:disruptions",
            "100-2",
            {
                "event_type": "obstacle.injected",
                "obstacle_id": obs_id,
                "session_id": str(sess.session_id),
                "obstacle_type": "WEATHER_STORM",
                "severity": "1.0",
                "start_sim_min": "690.0",
                "params": json.dumps({"intensity_mm_hr": 30}),
            },
        ),
        (
            "stream:orders",
            "100-3",
            {"bad": "payload_missing_run_id"},
        ),
    ]

    await process_stream_batch(
        fake_redis, db_pool, batch, group="cg:db-persister", schema=migrated_schema
    )
    # Redeliver identical batch -> must remain idempotent without duplicates
    await process_stream_batch(
        fake_redis, db_pool, batch, group="cg:db-persister", schema=migrated_schema
    )

    assert len(fake_redis.acked) >= 3
    async with db_pool.acquire() as conn:
        tick_cnt = await conn.fetchval(
            f"SELECT COUNT(*) FROM {migrated_schema}.tick_telemetry WHERE run_id = $1", run.run_id
        )
        rider_cnt = await conn.fetchval(
            f"SELECT COUNT(*) FROM {migrated_schema}.rider_telemetry WHERE run_id = $1", run.run_id
        )
        order_cnt = await conn.fetchval(
            f"SELECT COUNT(*) FROM {migrated_schema}.orders WHERE run_id = $1", run.run_id
        )
        obs_cnt = await conn.fetchval(
            f"SELECT COUNT(*) FROM {migrated_schema}.active_obstacles WHERE obstacle_id = $1",
            obs_id,
        )
        dlq_cnt = await conn.fetchval(
            f"SELECT COUNT(*) FROM {migrated_schema}.persister_dead_letter WHERE msg_id = '100-3'"
        )
        assert tick_cnt == 1
        assert rider_cnt == 1
        assert order_cnt == 1
        assert obs_cnt == 1
        assert dlq_cnt == 1
