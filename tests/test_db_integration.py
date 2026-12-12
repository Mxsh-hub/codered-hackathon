"""Integration tests for db.pulse_db, db.persister, api.main, api.routes.db, and api.routes.copilot."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, Dict, List
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from db.pulse_db.models import DarkStoreRow, SkuRow, SkuSubstituteRow


def _make_db_settings(
    *,
    db_url_pooled: str = "",
    copilot_db_url_readonly: str = "",
    db_schema: str = "pulse",
) -> SimpleNamespace:
    """Build a lightweight DatabaseSettings-compatible stub for monkeypatching."""
    return SimpleNamespace(
        db_url_pooled=db_url_pooled,
        copilot_db_url_readonly=copilot_db_url_readonly,
        db_schema=db_schema,
    )


def test_db_api_engine_clean_imports() -> None:
    """Verify db.pulse_db and db.persister.stream_persister import cleanly with api & engine."""
    import api.main
    import api.routes.copilot
    import api.routes.db
    import api.session_manager
    import db.persister.stream_persister
    import db.pulse_db.config
    import db.pulse_db.models
    import db.pulse_db.pool
    import db.pulse_db.repositories
    import engine.core.service

    assert hasattr(db.pulse_db.pool, "init_pool")
    assert hasattr(db.pulse_db.pool, "close_pool")
    assert hasattr(db.persister.stream_persister, "STATIC_STREAMS")
    assert hasattr(api.main, "create_app")
    assert hasattr(api.routes.db, "router")
    assert hasattr(api.routes.copilot, "router")
    assert hasattr(api.session_manager, "GatewaySessionManager")
    assert hasattr(engine.core.service, "app")


def test_lifespan_db_unset_graceful_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    """api/main.py lifespan starts cleanly with db_connected=False when DB URL is unset."""
    import api.main as api_main

    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_DB_URL_POOLED", raising=False)
    monkeypatch.setattr(
        api_main,
        "get_db_settings",
        lambda: _make_db_settings(db_url_pooled="", db_schema="pulse"),
    )
    init_mock = AsyncMock()
    close_mock = AsyncMock()
    monkeypatch.setattr(api_main, "init_pool", init_mock)
    monkeypatch.setattr(api_main, "close_pool", close_mock)

    app = api_main.create_app()
    with TestClient(app) as client:
        assert app.state.db_connected is False
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["db_connected"] is False

    init_mock.assert_not_awaited()
    close_mock.assert_awaited_once()


def test_lifespan_db_active_and_error_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    """api/main.py lifespan sets db_connected=True when init_pool succeeds and False on error."""
    import api.main as api_main

    monkeypatch.setattr(
        api_main,
        "get_db_settings",
        lambda: _make_db_settings(
            db_url_pooled="postgresql://user:pass@localhost:6543/postgres",
            db_schema="pulse",
        ),
    )
    init_mock = AsyncMock(return_value=object())
    close_mock = AsyncMock()
    monkeypatch.setattr(api_main, "init_pool", init_mock)
    monkeypatch.setattr(api_main, "close_pool", close_mock)

    app = api_main.create_app()
    with TestClient(app) as client:
        assert app.state.db_connected is True
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json()["db_connected"] is True

    init_mock.assert_awaited_once()
    close_mock.assert_awaited_once()

    # Now simulate unreachable DB during init_pool -> must not crash startup
    failing_init = AsyncMock(side_effect=OSError("connection refused"))
    close_mock2 = AsyncMock()
    monkeypatch.setattr(api_main, "init_pool", failing_init)
    monkeypatch.setattr(api_main, "close_pool", close_mock2)

    app2 = api_main.create_app()
    with TestClient(app2) as client2:
        assert app2.state.db_connected is False
        resp2 = client2.get("/health")
        assert resp2.status_code == 200
        assert resp2.json()["db_connected"] is False

    failing_init.assert_awaited_once()
    close_mock2.assert_awaited_once()


def test_db_routes_fallback_when_pool_inactive(monkeypatch: pytest.MonkeyPatch) -> None:
    """api/routes/db.py falls back to in-memory/Parquet when DB pool is inactive."""
    import api.main as api_main
    import api.routes.db as db_routes

    monkeypatch.setattr(
        api_main,
        "get_db_settings",
        lambda: _make_db_settings(db_url_pooled="", db_schema="pulse"),
    )
    monkeypatch.setattr(
        db_routes,
        "get_db_settings",
        lambda: _make_db_settings(db_url_pooled="", db_schema="pulse"),
    )
    monkeypatch.setattr(db_routes, "_is_db_pool_active", lambda: False)
    monkeypatch.setattr(api_main, "init_pool", AsyncMock())
    monkeypatch.setattr(api_main, "close_pool", AsyncMock())

    app = api_main.create_app()
    with TestClient(app) as client:
        health = client.get("/api/v1/db/health")
        assert health.status_code == 200
        h = health.json()
        assert h["database_configured"] is False
        assert h["database_reachable"] is False
        assert h["db_schema"] == "pulse"

        stores = client.get("/api/v1/db/dark-stores")
        assert stores.status_code == 200
        assert len(stores.json()) == 5

        skus = client.get("/api/v1/db/skus?limit=5")
        assert skus.status_code == 200
        assert skus.json()["total"] == 1500
        assert len(skus.json()["items"]) == 5

        subs = client.get("/api/v1/db/skus/sku-milk/substitutes")
        assert subs.status_code == 200
        assert len(subs.json()) >= 1


def test_db_routes_delegate_to_repositories_when_pool_active(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """api/routes/db.py delegates to db.pulse_db.repositories.* when pool is active."""
    import api.main as api_main
    import api.routes.db as db_routes

    monkeypatch.setattr(
        api_main,
        "get_db_settings",
        lambda: _make_db_settings(db_url_pooled="", db_schema="pulse"),
    )
    monkeypatch.setattr(api_main, "init_pool", AsyncMock())
    monkeypatch.setattr(api_main, "close_pool", AsyncMock())
    monkeypatch.setattr(
        db_routes,
        "get_db_settings",
        lambda: _make_db_settings(
            db_url_pooled="postgresql://user:pass@localhost:6543/postgres",
            db_schema="pulse",
        ),
    )
    monkeypatch.setattr(db_routes, "_is_db_pool_active", lambda: True)

    fake_conn = SimpleNamespace(fetchval=AsyncMock(return_value=1))

    @asynccontextmanager
    async def fake_acquire_connection():
        yield fake_conn

    monkeypatch.setattr(db_routes, "acquire_connection", fake_acquire_connection)

    mock_stores = [
        DarkStoreRow(
            store_id=1,
            name="Mock Koramangala Store",
            lat=12.9352,
            lon=77.6245,
            picker_capacity=6,
            code="ST-01",
            zone="SE-BLR",
            pickers_normal=4,
            pickers_peak=6,
            demand_weight=0.25,
            gated_society_share=0.30,
            sim_x_km=0.0,
            sim_z_km=0.0,
        )
    ]
    monkeypatch.setattr(
        db_routes.stores_repo,
        "list_dark_stores",
        AsyncMock(return_value=mock_stores),
    )

    mock_skus = [
        SkuRow(
            sku_id=101,
            name="Mock A2 Milk 1L",
            category="Dairy",
            abc_class="A",
            price_inr=Decimal("82.50"),
            weight_kg=Decimal("1.00"),
            zone="SE-BLR",
            sku_code="sku-mock-101",
        )
    ]
    monkeypatch.setattr(
        db_routes.skus_repo,
        "list_skus",
        AsyncMock(return_value=mock_skus),
    )
    monkeypatch.setattr(
        db_routes.skus_repo,
        "get_substitutes",
        AsyncMock(
            return_value=[
                SkuSubstituteRow(
                    sku_id=101,
                    sub_sku_id=102,
                    similarity=0.95,
                    sub_name="Mock Toned Milk 1L",
                    sub_price_inr=Decimal("64.00"),
                )
            ]
        ),
    )

    run_uuid = uuid4()
    monkeypatch.setattr(
        db_routes.runs_repo,
        "get_run_scorecard",
        AsyncMock(
            return_value={
                "run_id": str(run_uuid),
                "scenario_id": "SC-01",
                "policy_mode": "SIMULATION",
                "rng_seed": 2026,
                "config_sha256": "a" * 64,
                "safety_passed": True,
                "summary_kpis": {"sim_min": 42.0, "within_sla_pct": 85.0},
                "parquet_uri": "results/mock",
            }
        ),
    )

    obs_uuid = uuid4()
    monkeypatch.setattr(
        db_routes.chaos_repo,
        "list_obstacles",
        AsyncMock(
            return_value=[
                SimpleNamespace(
                    obstacle_id=obs_uuid,
                    session_id=run_uuid,
                    obstacle_type="WEATHER_STORM",
                    severity=0.8,
                    params={"intensity_mm_hr": 25.0},
                    start_sim_min=10.0,
                    end_sim_min=30.0,
                    active=True,
                    created_by="operator",
                )
            ]
        ),
    )

    inc_uuid = uuid4()
    monkeypatch.setattr(
        db_routes.incidents_repo,
        "list_incidents",
        AsyncMock(
            return_value=[
                {
                    "incident_id": inc_uuid,
                    "run_id": run_uuid,
                    "rider_id": 7,
                    "sim_min": 15.5,
                    "incident_type": "BREAKDOWN",
                    "affected_orders": [1001, 1002],
                    "recovery_action": "RESCUED_BY_RIDER_9",
                    "recovery_ms": 14.2,
                }
            ]
        ),
    )

    app = api_main.create_app()
    with TestClient(app) as client:
        h = client.get("/api/v1/db/health")
        assert h.status_code == 200
        assert h.json()["database_configured"] is True
        assert h.json()["database_reachable"] is True

        stores = client.get("/api/v1/db/dark-stores")
        assert stores.status_code == 200
        assert len(stores.json()) == 1
        assert stores.json()[0]["name"] == "Mock Koramangala Store"

        skus = client.get("/api/v1/db/skus")
        assert skus.status_code == 200
        assert skus.json()["items"][0]["sku_id"] == "sku-mock-101"
        assert skus.json()["items"][0]["price_inr"] == 82.5

        subs = client.get("/api/v1/db/skus/101/substitutes")
        assert subs.status_code == 200
        assert subs.json()[0]["sub_sku_id"] == "102"
        assert subs.json()[0]["similarity"] == 0.95

        run_resp = client.get(f"/api/v1/db/runs/{run_uuid}")
        assert run_resp.status_code == 200
        assert run_resp.json()["source"] == "postgres"
        assert run_resp.json()["safety_passed"] is True

        obs_resp = client.get(f"/api/v1/db/runs/{run_uuid}/obstacles")
        assert obs_resp.status_code == 200
        assert obs_resp.json()[0]["obstacle_type"] == "WEATHER_STORM"

        inc_resp = client.get(f"/api/v1/db/runs/{run_uuid}/incidents")
        assert inc_resp.status_code == 200
        assert inc_resp.json()[0]["incident_type"] == "BREAKDOWN"
        assert inc_resp.json()[0]["affected_orders"] == [1001, 1002]


@pytest.mark.asyncio
async def test_copilot_readonly_db_enrichment_and_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """api/routes/copilot.py enriches context from pulse.v_* when configured and falls back cleanly."""
    import api.routes.copilot as copilot_routes

    # 1. Unset -> returns context untouched without db_views
    monkeypatch.delenv("COPILOT_DB_URL_READONLY", raising=False)
    monkeypatch.setattr(
        copilot_routes,
        "get_db_settings",
        lambda: _make_db_settings(copilot_db_url_readonly="", db_schema="pulse"),
    )
    base_ctx: Dict[str, Any] = {"session_id": "s1", "sim_time_min": 12.0}
    out_unset = await copilot_routes._enrich_context_from_readonly_db(dict(base_ctx))
    assert "db_views" not in out_unset

    # 2. Configured -> queries pulse.v_* views via asyncpg and converts UUID/Decimal/datetime
    monkeypatch.setenv(
        "COPILOT_DB_URL_READONLY",
        "postgresql://copilot_ro:pass@localhost:6543/postgres",
    )
    monkeypatch.setattr(
        copilot_routes,
        "get_db_settings",
        lambda: _make_db_settings(
            copilot_db_url_readonly="postgresql://copilot_ro:pass@localhost:6543/postgres",
            db_schema="pulse",
        ),
    )

    sample_uuid = uuid4()
    sample_dt = datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc)
    fetched_queries: List[str] = []

    class FakeConn:
        async def fetch(self, query: str) -> List[Dict[str, Any]]:
            fetched_queries.append(query)
            return [
                {
                    "run_id": sample_uuid,
                    "within_sla_pct": Decimal("82.45"),
                    "created_at": sample_dt,
                }
            ]

        close = AsyncMock()

    fake_conn = FakeConn()
    connect_mock = AsyncMock(return_value=fake_conn)
    monkeypatch.setattr(copilot_routes.asyncpg, "connect", connect_mock)

    out_enriched = await copilot_routes._enrich_context_from_readonly_db(dict(base_ctx))
    connect_mock.assert_awaited_once()
    fake_conn.close.assert_awaited_once()
    assert "db_views" in out_enriched
    expected_views = {
        "v_run_scorecard",
        "v_ab_comparison",
        "v_rider_safety",
        "v_chaos_timeline",
        "v_incident_summary",
    }
    assert set(out_enriched["db_views"].keys()) == expected_views
    assert len(fetched_queries) == 5
    for vname in expected_views:
        assert any(f"pulse.{vname}" in q for q in fetched_queries)
        row = out_enriched["db_views"][vname][0]
        assert row["run_id"] == str(sample_uuid)
        assert row["within_sla_pct"] == 82.45
        assert row["created_at"] == sample_dt.isoformat()
