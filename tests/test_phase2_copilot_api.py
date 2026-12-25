"""Phase 2 API tests for Operations Copilot Decision 2, deep-explain, and incident triage routes."""

from __future__ import annotations

import base64
import json
from types import SimpleNamespace
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.auth import TenantAuthMiddleware
from api.copilot_instructions import CopilotInsight
from api.routes import get_session_manager
from api.routes.copilot import (
    get_decision_client,
    get_genai_client,
    router as copilot_router,
)
from api.schemas import CopilotQueryResponse, IncidentEvaluateResponse

# Minimal valid 1x1 JPEG bytes header+payload for unit testing
_TINY_JPEG_B64 = base64.b64encode(
    b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
).decode("ascii")


def _sample_context(
    session_id: str = "sess-alpha",
    *,
    store_name: str = "DS-1 Koramangala",
    with_pii: bool = False,
) -> Dict[str, Any]:
    """Build a realistic read-only telemetry context bundle for route tests."""
    ctx: Dict[str, Any] = {
        "session_id": session_id,
        "mode": "DUAL_LOCKSTEP_AB",
        "scenario_id": "SC-01",
        "seed": 2026,
        "telemetry_available": True,
        "sim_time_min": 18.5,
        "clock": "10:18:30",
        "regime": "RAIN_SURGE",
        "is_raining": True,
        "rain_speed_cap_kmh": 18.0,
        "fleet_drop_active": False,
        "overrides": {},
        "kpis": {
            "pulse": {
                "within_sla_pct": 93.7,
                "avg_delivery_min": 8.4,
                "eta_mae_min": 0.9,
                "active_backlog": 9,
                "cost_per_order_inr": 24.5,
                "safety_compliant": True,
                "max_speed_rain_kmh": 16.0,
                "substituted_count": 2,
                "failover_count": 1,
                "flex_nudged_count": 3,
            },
            "baseline": {
                "within_sla_pct": 78.2,
                "avg_delivery_min": 11.9,
                "eta_mae_min": 2.4,
            },
        },
        "stores": [
            {
                "store_id": 0,
                "name": store_name,
                "zone": "Koramangala",
                "picker_utilization": 0.89,
                "queue_count": 6,
                "stockout_active": False,
                "shutdown_active": False,
            }
        ],
        "rider_summary": {
            "active_count": 18,
            "status_counts": {"IDLE": 4, "DELIVERING_BATCH": 14},
            "max_consec_work_min": 72.0,
            "avg_moving_speed_kmh": 15.8,
        },
        "active_obstacles": [
            {
                "obstacle_id": "obs-rain-1",
                "obstacle_type": "WEATHER_STORM",
                "severity": 1.3,
                "start_min": 10.0,
                "end_min": 35.0,
            }
        ],
        "alerts": [
            {
                "ts": "10:18:00",
                "severity": "HIGH",
                "code": "RAIN_ACTIVE",
                "msg": "Rain speed clamp <= 18.0 km/h enforced.",
            }
        ],
    }
    if with_pii:
        ctx["customer_note"] = "Ring doorbell twice behind yellow gate"
        ctx["phone"] = "+91-9876543210"
        ctx["address_landmark"] = "Near Flat 4B"
        ctx["customer_label"] = "Priya Sharma"
    return ctx


def _empty_context(session_id: Optional[str] = None) -> Dict[str, Any]:
    """Mirror GatewaySessionManager._empty_copilot_context for missing/cross-tenant sessions."""
    return {
        "session_id": session_id or "none",
        "mode": None,
        "scenario_id": None,
        "seed": None,
        "telemetry_available": False,
        "sim_time_min": "insufficient telemetry",
        "clock": "insufficient telemetry",
        "regime": "UNKNOWN",
        "is_raining": False,
        "rain_speed_cap_kmh": None,
        "fleet_drop_active": False,
        "overrides": {},
        "kpis": {"pulse": None, "baseline": None},
        "stores": [],
        "rider_summary": {
            "active_count": 0,
            "status_counts": {},
            "max_consec_work_min": None,
            "avg_moving_speed_kmh": 0.0,
        },
        "active_obstacles": [],
        "alerts": [],
    }


class _StubSessionManager:
    """Minimal GatewaySessionManager stub recording read-only Copilot context lookups."""

    def __init__(self, sessions: Dict[str, tuple[str, Dict[str, Any]]]) -> None:
        """Store mapping of session_id -> (owner_tenant_id, context_bundle)."""
        self._sessions = sessions
        self.calls: List[Dict[str, Any]] = []

    async def build_copilot_context(
        self,
        session_id: Optional[str] = None,
        include_baseline_comparison: bool = True,
        tenant_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Return owner telemetry when tenant matches, else empty insufficient-telemetry context."""
        self.calls.append(
            {
                "session_id": session_id,
                "include_baseline_comparison": include_baseline_comparison,
                "tenant_id": tenant_id,
            }
        )
        if not session_id or session_id not in self._sessions:
            return _empty_context(session_id)
        owner_tenant, ctx = self._sessions[session_id]
        if tenant_id is not None and tenant_id != owner_tenant:
            return _empty_context(session_id)
        return dict(ctx)


def _build_test_app(
    manager: _StubSessionManager,
    *,
    genai_client: Optional[Any] = None,
    decision_client: Optional[Any] = None,
) -> FastAPI:
    """Create a minimal FastAPI app mounting only the Copilot router and auth middleware."""
    app = FastAPI()
    app.add_middleware(TenantAuthMiddleware)
    app.include_router(copilot_router)
    app.dependency_overrides[get_session_manager] = lambda: manager
    app.dependency_overrides[get_genai_client] = lambda: genai_client
    app.dependency_overrides[get_decision_client] = lambda: decision_client
    return app


def _clear_provider_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Clear Gemini/OpenRouter keys and auth overrides for deterministic offline tests."""
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("COPILOT_LLM_API_KEY", "")
    monkeypatch.setenv("COPILOT_DB_URL_READONLY", "")
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    monkeypatch.setenv("ENABLE_OPENROUTER_DECISION2", "false")


def _sample_copilot_insight() -> CopilotInsight:
    """Return a valid structured CopilotInsight for mocked generative tests."""
    return CopilotInsight(
        root_cause_summary="Monsoon rain speed clamp (<=18.0 km/h) elevated transit time.",
        regime_analysis="RAIN_SURGE active; Rapid Flow SLA 93.7% vs Baseline 78.2%.",
        active_obstacle_impacts=["WEATHER_STORM clamping speed<=18.0 km/h"],
        pulse_mitigations_active=["Rain micro-batch cap k<=2", "Flex-slot nudges"],
        recommended_operator_actions=["P1 (Advisory): Monitor DS-1 Koramangala queue."],
        cited_metrics=[],
        safety_status="Compliant: max_speed_rain=16.0 km/h (cap 18.0 km/h)",
        confidence_note="Grounded strictly in read-only session telemetry.",
    )


def _mock_decision_triage_client(captured_kwargs: Optional[List[Dict[str, Any]]] = None) -> Any:
    """Build a fake google-genai client exposing `.decisions.create` for 4 triage questions."""

    def _create(**kwargs: Any) -> Dict[str, Any]:
        if captured_kwargs is not None:
            captured_kwargs.append(kwargs)
        return {
            "decisions": {
                "primary_bottleneck": {
                    "choice": "RAIN_SPEED_CLAMP",
                    "probabilities": {
                        "RAIN_SPEED_CLAMP": 0.72,
                        "DS_STOCKOUT": 0.06,
                        "PICKER_SATURATION": 0.08,
                        "FLEET_SHORTAGE": 0.05,
                        "GATE_GRIDLOCK": 0.05,
                        "NOMINAL": 0.04,
                    },
                },
                "escalate_to_crisis_overload": {"noul": 0.82},
                "recommended_playbook": {
                    "choice": "CAP_BATCH_K2",
                    "probabilities": {
                        "CAP_BATCH_K2": 0.68,
                        "ENABLE_FLEX_NUDGE": 0.12,
                        "TRIGGER_EMERGENCY_FAILOVER_4KM": 0.05,
                        "REBALANCE_SURPLUS_RIDERS": 0.05,
                        "EXPEDITE_EXPRESS_REPICK": 0.05,
                        "MONITOR_ONLY": 0.05,
                    },
                },
                "sla_recovery_confidence": {
                    "score": 1.9,
                    "probabilities": {
                        "Low": 0.10,
                        "Moderate": 0.20,
                        "High": 0.50,
                        "Very High": 0.20,
                    },
                },
            },
            "usage": {"total_output_tokens": 0},
        }

    return SimpleNamespace(decisions=SimpleNamespace(create=_create))


def _mock_decision_incident_client(captured_kwargs: Optional[List[Dict[str, Any]]] = None) -> Any:
    """Build a fake google-genai client exposing `.decisions.create` for 5 incident questions."""

    def _create(**kwargs: Any) -> Dict[str, Any]:
        if captured_kwargs is not None:
            captured_kwargs.append(kwargs)
        return {
            "decisions": {
                "incident_category": {
                    "choice": "waterlogging",
                    "probabilities": {
                        "road_breakdown": 0.10,
                        "waterlogging": 0.74,
                        "damaged_parcel": 0.06,
                        "store_congestion": 0.05,
                        "nominal": 0.05,
                    },
                },
                "waterlogging_verified": {"noul": 0.91},
                "damage_severity": {
                    "score": 2.1,
                    "probabilities": {
                        "None": 0.05,
                        "Minor": 0.15,
                        "Moderate": 0.45,
                        "Severe": 0.35,
                    },
                },
                "auto_approve_refund": {"noul": 0.64},
                "trigger_rescue_dispatch": {"noul": 0.87},
            },
            "usage": {"total_output_tokens": 0},
        }

    return SimpleNamespace(decisions=SimpleNamespace(create=_create))


def test_query_decision2_offline_fallback_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify mode='decision-2' offline fallback emits full rubric, playbook, latency, and insight."""
    _clear_provider_env(monkeypatch)
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1"))})
    app = _build_test_app(manager)

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/ops/copilot/query",
            json={
                "session_id": "sess-1",
                "question": "Why is SLA dropping?",
                "mode": "decision-2",
            },
        )
    assert resp.status_code == 200, resp.text
    body = CopilotQueryResponse.model_validate(resp.json())
    assert body.mode == "offline_fallback"
    assert body.engine_mode == "offline-rubric-fallback"
    assert body.advisory_only is True
    assert body.latency_ms is not None and body.latency_ms >= 0.0
    assert body.playbook_summary
    assert body.decision_rubric is not None
    for key in (
        "choice",
        "choice_probabilities",
        "noul_probability",
        "noul",
        "escalation_noul",
        "score",
        "score_raw",
        "score_label",
        "score_probabilities",
        "playbook_choice",
        "playbook_probabilities",
        "probabilities",
    ):
        assert key in body.decision_rubric
    assert body.raw_insight is not None
    CopilotInsight.model_validate(body.raw_insight)


def test_query_decision2_mocked_decision_client(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify mode='decision-2' uses injected get_decision_client and surfaces 0 output tokens."""
    _clear_provider_env(monkeypatch)
    captured: List[Dict[str, Any]] = []
    decision_client = _mock_decision_triage_client(captured)
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1"))})
    app = _build_test_app(manager, decision_client=decision_client)

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/ops/copilot/query",
            json={
                "session_id": "sess-1",
                "question": "Classify the bottleneck and playbook.",
                "mode": "decision-2",
            },
        )
    assert resp.status_code == 200, resp.text
    body = CopilotQueryResponse.model_validate(resp.json())
    assert body.mode == "decision-2"
    assert body.engine_mode == "gemini-decision-2"
    assert body.advisory_only is True
    assert body.latency_ms is not None and body.latency_ms >= 0.0
    assert body.playbook_summary
    assert body.decision_rubric is not None
    assert body.decision_rubric["choice"] == "RAIN_SPEED_CLAMP"
    assert body.decision_rubric["playbook_choice"] == "CAP_BATCH_K2"
    assert body.decision_rubric["noul_probability"] == pytest.approx(0.82)
    assert body.decision_rubric["escalation_noul"] == pytest.approx(0.82)
    assert body.decision_rubric["usage_output_tokens"] == 0
    assert body.raw_insight is not None
    CopilotInsight.model_validate(body.raw_insight)
    assert len(captured) == 1
    assert "questions" in captured[0]


def test_query_decision2_app_state_client_hook(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify app.state.copilot_decision_client resolves cleanly through get_decision_client."""
    _clear_provider_env(monkeypatch)
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1"))})
    app = FastAPI()
    app.add_middleware(TenantAuthMiddleware)
    app.include_router(copilot_router)
    app.dependency_overrides[get_session_manager] = lambda: manager
    app.dependency_overrides[get_genai_client] = lambda: None
    app.state.copilot_decision_client = _mock_decision_triage_client()

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/ops/copilot/query",
            json={"session_id": "sess-1", "question": "Check triage"},
        )
    assert resp.status_code == 200, resp.text
    body = CopilotQueryResponse.model_validate(resp.json())
    assert body.mode == "decision-2"
    assert body.engine_mode == "gemini-decision-2"


def test_deep_explain_routes_strictly_to_genai_and_ignores_decision_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify deep_explain=True bypasses get_decision_client, strips PII, and calls get_genai_client."""
    _clear_provider_env(monkeypatch)
    insight = _sample_copilot_insight()
    mock_generate = AsyncMock(return_value=SimpleNamespace(parsed=None, text=insight.model_dump_json()))
    mock_genai = SimpleNamespace(aio=SimpleNamespace(models=SimpleNamespace(generate_content=mock_generate)))

    def _forbidden_decision_create(**kwargs: Any) -> Dict[str, Any]:
        raise AssertionError("Decision 2 client must not be invoked when deep_explain=True")

    mock_decision = SimpleNamespace(decisions=SimpleNamespace(create=_forbidden_decision_create))
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1", with_pii=True))})
    app = _build_test_app(manager, genai_client=mock_genai, decision_client=mock_decision)

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/ops/copilot/query",
            json={
                "session_id": "sess-1",
                "question": "Explain rain impact in detail.",
                "deep_explain": True,
            },
        )
    assert resp.status_code == 200, resp.text
    body = CopilotQueryResponse.model_validate(resp.json())
    assert body.mode == "deep-explain"
    assert body.decision_rubric is None
    assert body.latency_ms is not None and body.latency_ms >= 0.0
    assert body.advisory_only is True
    assert body.raw_insight is not None
    CopilotInsight.model_validate(body.raw_insight)

    mock_generate.assert_awaited_once()
    sent_contents = mock_generate.await_args.kwargs["contents"]
    assert "Priya Sharma" not in sent_contents
    assert "9876543210" not in sent_contents
    assert "Ring doorbell" not in sent_contents
    assert "Near Flat 4B" not in sent_contents


def test_deep_explain_failure_falls_back_offline(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify deep_explain=True degrades cleanly to offline_fallback on LLM error."""
    _clear_provider_env(monkeypatch)
    mock_generate = AsyncMock(side_effect=RuntimeError("upstream unavailable"))
    mock_genai = SimpleNamespace(aio=SimpleNamespace(models=SimpleNamespace(generate_content=mock_generate)))
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1"))})
    app = _build_test_app(manager, genai_client=mock_genai)

    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/ops/copilot/query",
            json={
                "session_id": "sess-1",
                "question": "Explain surge",
                "mode": "deep-explain",
            },
        )
    assert resp.status_code == 200, resp.text
    body = CopilotQueryResponse.model_validate(resp.json())
    assert body.mode == "offline_fallback"
    assert body.latency_ms is not None and body.latency_ms >= 0.0
    assert body.raw_insight is not None
    CopilotInsight.model_validate(body.raw_insight)


def test_legacy_none_mode_routing_matrix(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify backward-compatible routing when both mode and deep_explain are omitted."""
    _clear_provider_env(monkeypatch)
    insight = _sample_copilot_insight()
    mock_generate = AsyncMock(return_value=SimpleNamespace(parsed=None, text=insight.model_dump_json()))
    mock_genai = SimpleNamespace(aio=SimpleNamespace(models=SimpleNamespace(generate_content=mock_generate)))
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1"))})

    # Legacy override with only genai_client -> mode="gemini"
    app_genai = _build_test_app(manager, genai_client=mock_genai, decision_client=None)
    with TestClient(app_genai) as client:
        r_genai = client.post(
            "/api/v1/ops/copilot/query",
            json={"session_id": "sess-1", "question": "Diagnose rain impact."},
        )
    assert r_genai.status_code == 200, r_genai.text
    b_genai = CopilotQueryResponse.model_validate(r_genai.json())
    assert b_genai.mode == "gemini"
    assert b_genai.latency_ms is not None and b_genai.latency_ms >= 0.0
    mock_generate.assert_awaited_once()

    # Legacy with neither client nor keys -> Decision 2 offline rubric
    app_offline = _build_test_app(manager, genai_client=None, decision_client=None)
    with TestClient(app_offline) as client:
        r_off = client.post(
            "/api/v1/ops/copilot/query",
            json={"session_id": "sess-1", "question": "Diagnose rain impact."},
        )
    assert r_off.status_code == 200, r_off.text
    b_off = CopilotQueryResponse.model_validate(r_off.json())
    assert b_off.mode == "offline_fallback"
    assert b_off.engine_mode == "offline-rubric-fallback"
    assert b_off.decision_rubric is not None
    assert b_off.playbook_summary
    assert b_off.latency_ms is not None and b_off.latency_ms >= 0.0
    assert b_off.raw_insight is not None
    CopilotInsight.model_validate(b_off.raw_insight)


def test_query_decision2_invalid_image_returns_400(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify invalid MIME, corrupt base64, and oversize image payloads return HTTP 400 on /query."""
    _clear_provider_env(monkeypatch)
    manager = _StubSessionManager({"sess-1": ("default", _sample_context("sess-1"))})
    app = _build_test_app(manager)
    oversize_b64 = base64.b64encode(b"\x00" * (5 * 1024 * 1024 + 1)).decode("ascii")

    cases = [
        ("image/gif", _TINY_JPEG_B64),
        ("image/jpeg", "!!!not-valid-base64!!!"),
        ("image/jpeg", oversize_b64),
    ]
    with TestClient(app) as client:
        for mime_type, payload in cases:
            resp = client.post(
                "/api/v1/ops/copilot/query",
                json={
                    "session_id": "sess-1",
                    "question": "Check rider photo",
                    "mode": "decision-2",
                    "incident_photo_base64": payload,
                    "incident_photo_mime_type": mime_type,
                },
            )
            assert resp.status_code == 400, f"Expected 400 for {mime_type}, got {resp.status_code}: {resp.text}"


def test_evaluate_incident_valid_no_session_autocreate_and_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify /evaluate-incident returns all 5 signals, skips session creation, and rejects bad images."""
    _clear_provider_env(monkeypatch)
    manager = _StubSessionManager({})
    app_offline = _build_test_app(manager)

    with TestClient(app_offline) as client:
        ok_resp = client.post(
            "/api/v1/ops/copilot/evaluate-incident",
            json={
                "incident_photo_base64": _TINY_JPEG_B64,
                "incident_photo_mime_type": "image/jpeg",
                "note": "Waterlogging blocking Koramangala road",
                "rider_id": 7,
                "order_id": 42,
            },
        )
    assert ok_resp.status_code == 200, ok_resp.text
    assert manager.calls == []
    parsed = IncidentEvaluateResponse.model_validate(ok_resp.json())
    assert parsed.advisory_only is True
    assert parsed.engine_mode == "offline-rubric-fallback"
    assert parsed.mime_type == "image/jpeg"
    assert parsed.payload_bytes > 0
    assert parsed.latency_ms >= 0.0
    assert parsed.incident_category
    assert parsed.category_probabilities
    assert isinstance(parsed.waterlogging_verified, bool)
    assert 0.0 <= parsed.waterlogging_probability <= 1.0
    assert 0.0 <= parsed.damage_severity <= 3.0
    assert parsed.damage_severity_label
    assert parsed.damage_severity_probabilities
    assert isinstance(parsed.auto_approve_refund, bool)
    assert 0.0 <= parsed.auto_approve_refund_probability <= 1.0
    assert isinstance(parsed.trigger_rescue_dispatch, bool)
    assert 0.0 <= parsed.trigger_rescue_dispatch_probability <= 1.0

    # Mocked Decision 2 client returning official 5-question Decisions API response
    captured: List[Dict[str, Any]] = []
    app_mock = _build_test_app(manager, decision_client=_mock_decision_incident_client(captured))
    with TestClient(app_mock) as client:
        d2_resp = client.post(
            "/api/v1/ops/copilot/evaluate-incident",
            json={
                "incident_photo_base64": _TINY_JPEG_B64,
                "incident_photo_mime_type": "image/jpeg",
                "note": "Deep puddle at junction",
            },
        )
    assert d2_resp.status_code == 200, d2_resp.text
    d2_parsed = IncidentEvaluateResponse.model_validate(d2_resp.json())
    assert d2_parsed.engine_mode == "gemini-decision-2"
    assert d2_parsed.incident_category == "waterlogging"
    assert d2_parsed.waterlogging_verified is True
    assert d2_parsed.waterlogging_probability == pytest.approx(0.91)
    assert d2_parsed.damage_severity == pytest.approx(2.1)
    assert d2_parsed.auto_approve_refund is True
    assert d2_parsed.trigger_rescue_dispatch is True
    assert d2_parsed.usage_output_tokens == 0
    assert d2_parsed.advisory_only is True
    assert manager.calls == []
    assert len(captured) == 1

    # Invalid image error cases -> HTTP 400
    oversize_b64 = base64.b64encode(b"\x00" * (5 * 1024 * 1024 + 1)).decode("ascii")
    with TestClient(app_offline) as client:
        for mime_type, payload in (
            ("image/svg+xml", _TINY_JPEG_B64),
            ("image/jpeg", "corrupt!base64!payload"),
            ("image/jpeg", oversize_b64),
        ):
            bad_resp = client.post(
                "/api/v1/ops/copilot/evaluate-incident",
                json={
                    "incident_photo_base64": payload,
                    "incident_photo_mime_type": mime_type,
                },
            )
            assert bad_resp.status_code == 400, f"Expected 400 for {mime_type}, got {bad_resp.status_code}"


def test_copilot_tenant_isolation_and_cross_tenant_insufficient_telemetry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify verified tenant_id reaches build_copilot_context and cross-tenant gets insufficient telemetry."""
    _clear_provider_env(monkeypatch)
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv(
        "TENANT_API_KEYS_JSON",
        json.dumps({"key-alpha": "tenant-alpha", "key-beta": "tenant-beta"}),
    )

    secret_store = "DS-SECRET-ALPHA"
    manager = _StubSessionManager(
        {"sess-alpha": ("tenant-alpha", _sample_context("sess-alpha", store_name=secret_store))}
    )
    app = _build_test_app(manager)

    with TestClient(app) as client:
        # Owner tenant receives grounded telemetry
        r_alpha = client.post(
            "/api/v1/ops/copilot/query",
            headers={"X-API-Key": "key-alpha"},
            json={
                "session_id": "sess-alpha",
                "question": "Summarize SLA and bottlenecks.",
                "mode": "decision-2",
            },
        )
        assert r_alpha.status_code == 200, r_alpha.text
        b_alpha = CopilotQueryResponse.model_validate(r_alpha.json())
        assert manager.calls[-1]["tenant_id"] == "tenant-alpha"
        assert b_alpha.cited_metrics["regime"] == {
            "value": "RAIN_SURGE",
            "unit": None,
            "source": "session",
        }
        assert b_alpha.cited_metrics["sim_time_min"] == {
            "value": "18.50",
            "unit": "min",
            "source": "session",
        }

        # Cross-tenant request gets insufficient telemetry and zero leaked values
        r_beta = client.post(
            "/api/v1/ops/copilot/query",
            headers={"X-API-Key": "key-beta"},
            json={
                "session_id": "sess-alpha",
                "question": "Summarize SLA and bottlenecks.",
                "mode": "decision-2",
            },
        )
        assert r_beta.status_code == 200, r_beta.text
        b_beta = CopilotQueryResponse.model_validate(r_beta.json())
        assert manager.calls[-1]["tenant_id"] == "tenant-beta"
        assert b_beta.cited_metrics["sim_time_min"] == "insufficient telemetry"
        beta_dump = json.dumps(b_beta.model_dump(mode="json"))
        assert "insufficient telemetry" in beta_dump.lower()
        assert secret_store not in beta_dump
        assert "93.7" not in beta_dump

        # Cross-tenant incident lookup also passes verified tenant_id
        r_inc_beta = client.post(
            "/api/v1/ops/copilot/evaluate-incident",
            headers={"X-API-Key": "key-beta"},
            json={
                "session_id": "sess-alpha",
                "incident_photo_base64": _TINY_JPEG_B64,
                "incident_photo_mime_type": "image/jpeg",
            },
        )
        assert r_inc_beta.status_code == 200, r_inc_beta.text
        assert manager.calls[-1]["tenant_id"] == "tenant-beta"
        inc_beta = IncidentEvaluateResponse.model_validate(r_inc_beta.json())
        assert inc_beta.advisory_only is True
