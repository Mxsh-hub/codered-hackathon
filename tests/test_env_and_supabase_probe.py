"""Tests for root .env loading, Supabase REST health probe, and gitignore safety."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_root_env_populates_engine_and_db_settings() -> None:
    """Root .env populates engine.shared.config.Settings and db.pulse_db.config.get_settings."""
    from db.pulse_db.config import get_settings as get_db_settings
    from engine.shared.config import Settings

    env_path = REPO_ROOT / ".env"
    assert env_path.is_file(), "Expected local root .env file to exist"

    eng_settings = Settings()
    db_settings = get_db_settings()

    assert bool(eng_settings.SUPABASE_SERVICE_ROLE_KEY)
    assert bool(db_settings.supabase_service_role_key)
    assert eng_settings.SUPABASE_SERVICE_ROLE_KEY == db_settings.supabase_service_role_key
    assert eng_settings.SUPABASE_DB_SCHEMA == "pulse"
    assert db_settings.db_schema == "pulse"
    assert eng_settings.CORE_ENGINE_URL == "http://127.0.0.1:8001"


def test_db_health_reports_key_and_handles_missing_supabase_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GET /api/v1/db/health reports supabase_key_configured=True and handles missing URL."""
    import api.main as api_main
    import api.routes.db as db_routes

    monkeypatch.setattr(api_main, "init_pool", AsyncMock())
    monkeypatch.setattr(api_main, "close_pool", AsyncMock())
    monkeypatch.setattr(
        api_main,
        "get_db_settings",
        lambda: SimpleNamespace(db_url_pooled="", db_schema="pulse"),
    )

    secret_val = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or "sb_secret_fallback_test"
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.setattr(db_routes.settings, "SUPABASE_URL", None)
    monkeypatch.setattr(db_routes.settings, "SUPABASE_SERVICE_ROLE_KEY", secret_val)
    monkeypatch.setattr(
        db_routes,
        "get_db_settings",
        lambda: SimpleNamespace(
            db_url_pooled="",
            db_schema="pulse",
            supabase_url="",
            supabase_service_role_key=secret_val,
        ),
    )

    app = api_main.create_app()
    with TestClient(app) as client:
        resp = client.get("/api/v1/db/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["supabase_url_configured"] is False
        assert body["supabase_key_configured"] is True
        assert body["supabase_rest_reachable"] is False
        assert body["supabase_rest_status"] is None
        assert body["supabase_rest_error"] is None
        assert secret_val not in resp.text


@pytest.mark.asyncio
async def test_probe_supabase_rest_mocked_ok_and_error_without_secret_leak(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """_probe_supabase_rest() handles 200 OK and errors without leaking the service key."""
    import api.main as api_main
    import api.routes.db as db_routes

    fake_url = "https://mock-project.supabase.co"
    fake_secret = "sb_secret_mock_never_leak_98765"

    monkeypatch.setattr(
        db_routes,
        "get_db_settings",
        lambda: SimpleNamespace(
            db_url_pooled="",
            db_schema="pulse",
            supabase_url=fake_url,
            supabase_service_role_key=fake_secret,
        ),
    )
    monkeypatch.setattr(db_routes.settings, "SUPABASE_URL", fake_url)
    monkeypatch.setattr(db_routes.settings, "SUPABASE_SERVICE_ROLE_KEY", fake_secret)

    captured: Dict[str, Any] = {}

    class FakeOkAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            captured["timeout"] = kwargs.get("timeout")

        async def __aenter__(self) -> "FakeOkAsyncClient":
            return self

        async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
            return None

        async def get(self, url: str, headers: Dict[str, str] | None = None) -> Any:
            captured["url"] = url
            captured["headers"] = headers or {}
            return SimpleNamespace(status_code=200)

    monkeypatch.setattr(
        db_routes, "httpx", SimpleNamespace(AsyncClient=FakeOkAsyncClient)
    )
    res_ok = await db_routes._probe_supabase_rest()
    assert res_ok == (True, True, True, 200, None)
    assert captured["url"] == f"{fake_url}/rest/v1/"
    assert captured["timeout"] == 2.0
    assert captured["headers"]["apikey"] == fake_secret
    assert captured["headers"]["Authorization"] == f"Bearer {fake_secret}"

    # Verify /api/v1/db/health surface for 200 OK
    monkeypatch.setattr(api_main, "init_pool", AsyncMock())
    monkeypatch.setattr(api_main, "close_pool", AsyncMock())
    monkeypatch.setattr(
        api_main,
        "get_db_settings",
        lambda: SimpleNamespace(db_url_pooled="", db_schema="pulse"),
    )
    app = api_main.create_app()
    with TestClient(app) as client:
        h_ok = client.get("/api/v1/db/health")
        assert h_ok.status_code == 200
        body_ok = h_ok.json()
        assert body_ok["supabase_url_configured"] is True
        assert body_ok["supabase_key_configured"] is True
        assert body_ok["supabase_rest_reachable"] is True
        assert body_ok["supabase_rest_status"] == 200
        assert body_ok["supabase_rest_error"] is None
        assert fake_secret not in h_ok.text

    # Error case: exception message containing secret must be redacted
    class FakeErrAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeErrAsyncClient":
            return self

        async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
            return None

        async def get(self, url: str, headers: Dict[str, str] | None = None) -> Any:
            raise httpx.ConnectError(f"upstream error with key {fake_secret}")

    monkeypatch.setattr(
        db_routes, "httpx", SimpleNamespace(AsyncClient=FakeErrAsyncClient)
    )
    url_cfg, key_cfg, reachable, status, err = await db_routes._probe_supabase_rest()
    assert (url_cfg, key_cfg, reachable, status) == (True, True, False, None)
    assert err is not None
    assert fake_secret not in err
    assert "[REDACTED]" in err

    with TestClient(app) as client:
        h_err = client.get("/api/v1/db/health")
        assert h_err.status_code == 200
        body_err = h_err.json()
        assert body_err["supabase_url_configured"] is True
        assert body_err["supabase_key_configured"] is True
        assert body_err["supabase_rest_reachable"] is False
        assert body_err["supabase_rest_status"] is None
        assert body_err["supabase_rest_error"] is not None
        assert fake_secret not in h_err.text


def test_git_status_does_not_include_dotenv() -> None:
    """git status --short must not expose local .env as untracked or modified."""
    proc = subprocess.run(
        ["git", "status", "--short"],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    tracked_or_untracked = [
        line[3:].strip() for line in proc.stdout.splitlines() if len(line) > 3
    ]
    assert ".env" not in tracked_or_untracked


def test_copilot_openrouter_client_selection_and_placeholder_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """_resolve_api_key ignores placeholder tokens and selects OpenRouterGenAIClient for sk-or-v1 keys."""
    import api.routes.copilot as copilot_mod

    monkeypatch.setenv("GEMINI_API_KEY", "MY_GEMINI_API_KEY")
    monkeypatch.setenv("COPILOT_LLM_API_KEY", "sk-or-v1-unit-test-token")
    monkeypatch.setattr(copilot_mod.settings, "GEMINI_API_KEY", "MY_GEMINI_API_KEY")
    monkeypatch.setattr(copilot_mod.settings, "COPILOT_LLM_API_KEY", "sk-or-v1-unit-test-token")

    resolved = copilot_mod._resolve_api_key()
    assert resolved == "sk-or-v1-unit-test-token"

    fake_request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    client = copilot_mod.get_genai_client(fake_request)
    assert isinstance(client, copilot_mod.OpenRouterGenAIClient)


@pytest.mark.asyncio
async def test_openrouter_client_fallback_on_402_429_and_blank_content(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """OpenRouterGenAIClient retries fallback models on 402/429 or blank content until valid JSON arrives."""
    import json
    import api.routes.copilot as copilot_mod

    attempted_models: list[str] = []
    valid_payload = {
        "root_cause_summary": "DS-1 SLA dropped due to rain speed cap.",
        "regime_analysis": "Active regime RAIN_AND_STOCKOUT.",
        "active_obstacle_impacts": ["WEATHER_STORM clamping speed<=18.0 km/h"],
        "pulse_mitigations_active": ["HIGHS Set-Partitioning MILP (k<=2)"],
        "recommended_operator_actions": ["Shift overflow orders to DS-2."],
        "cited_metrics": [
            {"metric": "within_sla_pct", "value": "78.5%", "source": "telemetry.kpis.pulse"}
        ],
        "safety_status": "Compliant: max_speed_rain<=18.0 km/h",
        "confidence_note": "Observed in mocked telemetry.",
    }

    class FakeOpenRouterAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeOpenRouterAsyncClient":
            return self

        async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
            return None

        async def post(self, url: str, headers: Dict[str, str], json: Dict[str, Any]) -> Any:
            model = json["model"]
            attempted_models.append(model)
            idx = len(attempted_models)
            if idx == 1:
                return httpx.Response(402, request=httpx.Request("POST", url))
            if idx == 2:
                return httpx.Response(429, request=httpx.Request("POST", url))
            if idx == 3:
                return httpx.Response(
                    200,
                    request=httpx.Request("POST", url),
                    json={"model": model, "choices": [{"message": {"content": None}}]},
                )
            import json as _json

            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "model": "resolved/free-model",
                    "choices": [{"message": {"content": _json.dumps(valid_payload)}}],
                },
            )

    monkeypatch.setattr(
        copilot_mod,
        "httpx",
        SimpleNamespace(
            AsyncClient=FakeOpenRouterAsyncClient,
            HTTPStatusError=httpx.HTTPStatusError,
        ),
    )

    client = copilot_mod.OpenRouterGenAIClient("sk-or-v1-unit-test-token")
    resp = await client.aio.models.generate_content(
        model="google/gemini-4-hydrogen",
        contents="Why did DS-1 SLA drop?",
    )
    assert len(attempted_models) == 4
    assert attempted_models[0] == "google/gemini-4-hydrogen"
    assert resp.used_model == "resolved/free-model"
    insight = copilot_mod._extract_insight_from_response(resp)
    assert "rain speed cap" in insight.root_cause_summary
