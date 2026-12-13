"""Repository round-trip, geo coordinate order, and bulk COPY perf sanity tests."""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4

import pytest

from db.pulse_db.config import get_settings
from db.pulse_db.geo import km_to_latlon, latlon_to_km, make_point_wkt
from db.pulse_db.models import (
    EngineSessionCreate,
    OrderCreate,
    OrderItemInput,
    RiderTelemetryRecord,
    SimulationRunCreate,
)
from db.pulse_db.repositories import orders, runs, sessions, telemetry
from db.seed.seed_reference import seed_all


def test_geo_lon_lat_order_and_km_roundtrip() -> None:
    wkt = make_point_wkt(77.6245, 12.9352)
    assert wkt == "SRID=4326;POINT(77.624500 12.935200)"
    with pytest.raises(ValueError):
        make_point_wkt(190.0, 12.9)
    with pytest.raises(ValueError):
        make_point_wkt(77.6, 95.0)

    lat, lon = km_to_latlon(-0.65, -0.35)
    x_km, z_km = latlon_to_km(lat, lon)
    assert abs(x_km - (-0.65)) < 1e-3
    assert abs(z_km - (-0.35)) < 1e-3


@pytest.mark.asyncio
async def test_order_lifecycle_and_substitution_roundtrip(migrated_schema: str, db_conn) -> None:
    await seed_all(schema=migrated_schema, dsn=get_settings().db_url_session)

    sess = await sessions.create_session(
        EngineSessionCreate(mode="HYBRID", scenario_id="SC-01", seed=2026),
        conn=db_conn,
        schema=migrated_schema,
    )
    run = await runs.create_run(
        SimulationRunCreate(
            session_id=sess.session_id,
            scenario_id="SC-01",
            policy_mode="PULSE",
            rng_seed=2026,
            config_sha256="a" * 64,
        ),
        conn=db_conn,
        schema=migrated_schema,
    )

    await orders.create_order(
        OrderCreate(
            order_id=90001,
            run_id=run.run_id,
            placed_at_min=705.2,
            lat=12.9352,
            lon=77.6245,
            is_gated=True,
            assigned_store=0,
            sla_target_min=10.0,
            eta_pred_min=8.4,
            eta_low_min=7.2,
            eta_high_min=9.8,
            status="QUEUED_PICK",
            session_id=sess.session_id,
            source="LIVE",
        ),
        items=[
            OrderItemInput(line_no=1, sku_id=1, qty=2, unit_price_inr=Decimal("74.00")),
        ],
        conn=db_conn,
        schema=migrated_schema,
    )

    await orders.mark_substituted(
        run_id=run.run_id,
        order_id=90001,
        from_sku_id=1,
        to_sku_id=11,
        kind="SKU_SWAP",
        accepted=True,
        line_no=1,
        conn=db_conn,
        schema=migrated_schema,
    )
    await orders.record_stage(
        run_id=run.run_id,
        order_id=90001,
        stage="DELIVERED",
        sim_min=713.5,
        store_id=0,
        rider_id=14,
        actual_deliv_min=8.3,
        conn=db_conn,
        schema=migrated_schema,
    )

    track = await orders.get_track(run_id=run.run_id, order_id=90001, conn=db_conn, schema=migrated_schema)
    assert track is not None
    assert track.status == "DELIVERED"
    assert track.substituted is True
    assert abs(track.lat - 12.9352) < 1e-4
    assert abs(track.lon - 77.6245) < 1e-4
    assert [s.stage for s in track.stages] == ["QUEUED_PICK", "DELIVERED"]

    scorecard = await runs.get_run_scorecard(run.run_id, conn=db_conn, schema=migrated_schema)
    assert scorecard is not None
    assert scorecard["completed_orders"] == 1
    assert scorecard["substituted_count"] == 1


@pytest.mark.asyncio
async def test_bulk_copy_telemetry_perf_sanity(migrated_schema: str, db_conn) -> None:
    run_id = uuid4()
    base_ts = datetime(2026, 12, 11, 18, 0, tzinfo=timezone.utc)
    # 10,000 rider telemetry rows in unit test (scalable to 300k via same COPY path)
    rows = [
        RiderTelemetryRecord(
            ts=base_ts + timedelta(seconds=15 * (i // 78)),
            run_id=run_id,
            rider_id=(i % 78) + 1,
            status="DELIVERING_BATCH",
            speed_kmh=16.0,
            consec_work_min=45.0,
            on_break=False,
            lat=12.9352,
            lon=77.6245,
        )
        for i in range(10000)
    ]
    t0 = time.perf_counter()
    inserted = await telemetry.bulk_insert_rider_telemetry(rows, conn=db_conn, schema=migrated_schema)
    elapsed = time.perf_counter() - t0
    assert inserted == 10000
    assert elapsed < 10.0
