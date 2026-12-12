"""Chaos obstacle CRUD + deterministic YAML replay export tests."""

from __future__ import annotations

import pytest
import yaml

from db.pulse_db.models import EngineSessionCreate, ObstacleCreate
from db.pulse_db.repositories import chaos, sessions


@pytest.mark.asyncio
async def test_chaos_inject_tune_resolve_and_export_yaml(migrated_schema: str, db_conn) -> None:
    sess = await sessions.create_session(
        EngineSessionCreate(mode="DUAL_LOCKSTEP_AB", scenario_id="SC-01", seed=2026),
        conn=db_conn,
        schema=migrated_schema,
    )

    obs1 = await chaos.inject_obstacle(
        ObstacleCreate(
            session_id=sess.session_id,
            obstacle_type="WEATHER_STORM",
            severity=1.0,
            params={"intensity_mm_hr": 35.0, "radius_km": 3.0},
            start_sim_min=690.0,
            end_sim_min=780.0,
        ),
        conn=db_conn,
        schema=migrated_schema,
    )
    obs2 = await chaos.inject_obstacle(
        ObstacleCreate(
            session_id=sess.session_id,
            obstacle_type="FLEET_SHORTAGE",
            severity=0.35,
            params={"dropout_pct": 35.0, "store_ids": [0, 1]},
            start_sim_min=705.0,
            preset_name="PRESET_BLACK_SWAN_MONSOON",
        ),
        conn=db_conn,
        schema=migrated_schema,
    )

    tuned = await chaos.tune_obstacle(
        obstacle_id=obs2.obstacle_id,
        sim_min=715.0,
        severity=0.45,
        params_patch={"dropout_pct": 45.0},
        conn=db_conn,
        schema=migrated_schema,
    )
    assert tuned is not None
    assert tuned.params["dropout_pct"] == 45.0

    resolved = await chaos.resolve_obstacle(
        obstacle_id=obs2.obstacle_id,
        sim_min=750.0,
        conn=db_conn,
        schema=migrated_schema,
    )
    assert resolved is not None
    assert resolved.active is False
    assert resolved.end_sim_min == 750.0

    yaml_text = await chaos.export_session_yaml(
        sess.session_id, conn=db_conn, schema=migrated_schema
    )
    doc = yaml.safe_load(yaml_text)
    assert doc["scenario_id"] == "SC-01"
    assert doc["seed"] == 2026
    assert len(doc["disruptions"]) == 2
    assert doc["disruptions"][0]["start_min"] == 690.0
    assert doc["disruptions"][1]["end_min"] == 750.0
    actions = [(e["action"], e["sim_min"]) for e in doc["obstacle_events"]]
    assert ("INJECTED", 690.0) in actions
    assert ("INJECTED", 705.0) in actions
    assert ("TUNED", 715.0) in actions
    assert ("RESOLVED", 750.0) in actions
