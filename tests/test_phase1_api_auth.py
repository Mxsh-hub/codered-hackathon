"""Phase 1 tests for multi-tenant auth, DB bulky threshold, and read-only session hygiene."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from api import auth as api_auth
from api.main import create_app
from api.routes import db as db_routes
from api.schemas import CheckoutQuoteRequest, RuntimeMode
from api.session_manager import GatewaySessionManager, ManagedSession
from db.pulse_db.models import SkuRow
from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG
from engine.shared.geo import CLUSTER_CENTER_LAT, CLUSTER_CENTER_LON


def _b64url(data: bytes) -> str:
    """Encode bytes as unpadded base64url string for synthetic JWT construction."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_jwt(
    payload: dict,
    secret: str,
    *,
    alg: str = "HS256",
) -> str:
    """Build a signed JWT string using stdlib HS256 HMAC."""
    header = {"alg": alg, "typ": "JWT"}
    h_b64 = _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    p_b64 = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{p_b64}.{_b64url(sig)}"


def _build_echo_app() -> FastAPI:
    """Create a tiny FastAPI app with TenantAuthMiddleware to inspect resolved TenantContext."""
    app = FastAPI()
    app.add_middleware(api_auth.TenantAuthMiddleware)

    @app.get("/health")
    async def health() -> dict:
        """Public health probe route."""
        return {"status": "ok"}

    @app.post("/echo")
    async def echo(
        ctx: api_auth.TenantContext = Depends(api_auth.get_tenant_context),
    ) -> dict:
        """Return resolved tenant context derived strictly from verified credentials."""
        return {
            "tenant_id": ctx.tenant_id,
            "actor_sub": ctx.actor_sub,
            "role": ctx.role,
            "scopes": list(ctx.scopes),
            "auth_method": ctx.auth_method,
            "token_jti": ctx.token_jti,
        }

    @app.get("/admin-only")
    async def admin_only(
        ctx: api_auth.TenantContext = Depends(api_auth.require_scopes("admin")),
    ) -> dict:
        """Endpoint requiring admin scope."""
        return {"tenant_id": ctx.tenant_id, "ok": True}

    return app


def test_jwt_hs256_claims_and_strict_rejections(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify valid JWT tenant claim extraction and unconditional 401 on bad JWTs."""
    secret = "super-secret-phase1-key"
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("TENANT_API_KEYS_JSON", "{}")

    app = _build_echo_app()
    now = int(time.time())
    with TestClient(app) as client:
        for claim_payload, expected_tenant in (
            ({"sub": "u1", "tenant_id": "tenant-a", "exp": now + 300, "jti": "jti-1"}, "tenant-a"),
            ({"sub": "u2", "org_id": "org-b", "exp": now + 300}, "org-b"),
            (
                {
                    "sub": "u3",
                    "app_metadata": {"tenant_id": "meta-c", "scopes": ["read"]},
                    "exp": now + 300,
                },
                "meta-c",
            ),
        ):
            token = _sign_jwt(claim_payload, secret)
            resp = client.post("/echo", headers={"Authorization": f"Bearer {token}"})
            assert resp.status_code == 200
            data = resp.json()
            assert data["tenant_id"] == expected_tenant
            assert data["auth_method"] == "jwt_hs256"

        # Invalid/expired/malformed/unsigned tokens MUST return 401 even with AUTH_REQUIRED=false
        bad_tokens = [
            "not-a-jwt",
            "a.b",
            "a.b.c",
            _sign_jwt({"sub": "u1", "tenant_id": "t1", "exp": now - 10}, secret),
            _sign_jwt({"sub": "u1", "tenant_id": "t1", "exp": now + 300}, "wrong-secret"),
            _sign_jwt({"sub": "u1", "tenant_id": "t1", "exp": now + 300}, secret, alg="none"),
            _sign_jwt({"sub": "u1", "exp": now + 300}, secret),  # missing tenant claim
            _sign_jwt({"sub": "u1", "tenant_id": "t1"}, secret),  # missing exp
        ]
        for bad in bad_tokens:
            r = client.post("/echo", headers={"Authorization": f"Bearer {bad}"})
            assert r.status_code == 401, f"Expected 401 for token {bad!r}, got {r.status_code}"

        # Unset JWT secret also fails closed with 401
        monkeypatch.setenv("SUPABASE_JWT_SECRET", "")
        valid_tok = _sign_jwt({"sub": "u1", "tenant_id": "t1", "exp": now + 300}, secret)
        assert (
            client.post("/echo", headers={"Authorization": f"Bearer {valid_tok}"}).status_code
            == 401
        )


def test_api_key_auth_and_auth_required_modes(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify constant-time API key auth, scopes, AUTH_REQUIRED=true/false, and bad headers."""
    keys_cfg = json.dumps(
        {
            "sk-acme-1": "acme",
            "sk-admin-2": {
                "tenant_id": "ops-corp",
                "role": "admin",
                "scopes": ["read", "write", "admin"],
                "actor_sub": "svc-admin",
            },
        }
    )
    monkeypatch.setenv("TENANT_API_KEYS_JSON", keys_cfg)
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "unused-secret")
    monkeypatch.setenv("AUTH_REQUIRED", "false")

    app = _build_echo_app()
    with TestClient(app) as client:
        # Anonymous dev mode when AUTH_REQUIRED=false and no creds
        anon = client.post("/echo")
        assert anon.status_code == 200
        assert anon.json()["tenant_id"] == "default"
        assert anon.json()["auth_method"] == "anonymous_dev"

        # Valid X-API-Key & Bearer API key
        r1 = client.post("/echo", headers={"X-API-Key": "sk-acme-1"})
        assert r1.status_code == 200
        assert r1.json()["tenant_id"] == "acme"
        assert r1.json()["auth_method"] == "api_key"
        assert client.get("/admin-only", headers={"X-API-Key": "sk-acme-1"}).status_code == 403

        r2 = client.post("/echo", headers={"Authorization": "Bearer sk-admin-2"})
        assert r2.status_code == 200
        assert r2.json()["tenant_id"] == "ops-corp"
        assert r2.json()["actor_sub"] == "svc-admin"
        assert client.get("/admin-only", headers={"Authorization": "Bearer sk-admin-2"}).status_code == 200

        # Invalid/malformed creds MUST 401 even when AUTH_REQUIRED=false
        assert client.post("/echo", headers={"X-API-Key": "sk-bogus"}).status_code == 401
        assert client.post("/echo", headers={"X-API-Key": "  "}).status_code == 401
        assert client.post("/echo", headers={"Authorization": "Basic abc"}).status_code == 401
        assert client.post("/echo", headers={"Authorization": "Bearer   "}).status_code == 401
        assert (
            client.post(
                "/echo",
                headers={"Authorization": "Bearer sk-acme-1", "X-API-Key": "sk-admin-2"},
            ).status_code
            == 401
        )

        # AUTH_REQUIRED=true rejects missing creds while keeping /health & OPTIONS open
        monkeypatch.setenv("AUTH_REQUIRED", "true")
        assert client.post("/echo").status_code == 401
        assert client.get("/health").status_code == 200
        assert client.post("/echo", headers={"X-API-Key": "sk-acme-1"}).status_code == 200


def test_tenant_id_spoofing_ignored_and_cross_tenant_sessions_isolated(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Body/query tenant_id MUST be ignored and sessions are isolated per tenant."""
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv(
        "TENANT_API_KEYS_JSON",
        json.dumps({"key-alpha": "alpha", "key-beta": "beta"}),
    )

    manager = GatewaySessionManager()
    dummy_session = ManagedSession(
        session_id="sess-alpha-1",
        controller=SimpleNamespace(
            pulse_twin=None,
            _live_sim_min=0.0,
            _active_overrides={},
            close=lambda: None,
        ),  # type: ignore[arg-type]
        mode=RuntimeMode.HYBRID,
        scenario_id="SC-01",
        seed=2026,
        tenant_id="alpha",
    )
    manager._sessions[dummy_session.session_id] = dummy_session  # noqa: SLF001

    app = create_app(session_manager=manager)
    with TestClient(app) as client:
        # Spoofed query/body tenant_id cannot access alpha's session from beta's key
        cross = client.get(
            "/api/v1/engine/sessions/sess-alpha-1?tenant_id=alpha",
            headers={"X-API-Key": "key-beta"},
        )
        assert cross.status_code == 404

        cross_db = client.get(
            "/api/v1/db/runs?tenant_id=alpha",
            headers={"X-API-Key": "key-beta"},
        )
        assert cross_db.status_code == 200
        assert all(r["run_id"] != "sess-alpha-1" for r in cross_db.json())

        # Spoofed body tenant_id on checkout quote never leaks alpha's session_id
        spoof_q = client.post(
            "/api/v1/checkout/quote?tenant_id=alpha",
            json={"session_id": "sess-alpha-1", "tenant_id": "alpha", "sku_ids": ["sku-milk"]},
            headers={"X-API-Key": "key-beta"},
        )
        assert spoof_q.status_code == 200
        assert spoof_q.json()["session_id"] is None

        # Alpha sees its own run in /api/v1/db/runs
        own_db = client.get("/api/v1/db/runs", headers={"X-API-Key": "key-alpha"})
        assert own_db.status_code == 200
        assert any(r["run_id"] == "sess-alpha-1" for r in own_db.json())


def test_db_skus_bulky_threshold_and_sku_code(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify db /skus uses 8.0 kg BULKY_WEIGHT_THRESHOLD_KG and returns sku_code."""
    assert BULKY_WEIGHT_THRESHOLD_KG == 8.0
    assert CLUSTER_CENTER_LAT == 12.9279
    assert CLUSTER_CENTER_LON == 77.6271

    monkeypatch.setenv("AUTH_REQUIRED", "false")
    monkeypatch.setattr(db_routes, "_is_db_pool_active", lambda: True)
    mock_rows = [
        SkuRow(
            sku_id=idx,
            name=f"SKU {wt}kg",
            category="Staples",
            abc_class="A",
            price_inr=Decimal("100.00"),
            weight_kg=Decimal(str(wt)),
            zone="SE-BLR",
            sku_code=f"sku-wt-{idx}",
        )
        for idx, wt in enumerate((2.5, 3.0, 7.9, 8.0, 8.5, 12.0), start=1)
    ]
    monkeypatch.setattr(db_routes.skus_repo, "list_skus", AsyncMock(return_value=mock_rows))

    app = create_app()
    with TestClient(app) as client:
        all_resp = client.get("/api/v1/db/skus?limit=50")
        assert all_resp.status_code == 200
        items = {item["sku_code"]: item for item in all_resp.json()["items"]}
        assert items["sku-wt-2"]["bulky"] is False  # 3.0 kg MUST NOT be bulky
        assert items["sku-wt-3"]["bulky"] is False  # 7.9 kg
        assert items["sku-wt-4"]["bulky"] is False  # 8.0 kg (strictly > 8.0 matches SKUGraph)
        assert items["sku-wt-5"]["bulky"] is True   # 8.5 kg
        assert items["sku-wt-6"]["bulky"] is True   # 12.0 kg

        bulky_resp = client.get("/api/v1/db/skus?bulky_only=true")
        assert bulky_resp.status_code == 200
        bulky_codes = [item["sku_code"] for item in bulky_resp.json()["items"]]
        assert bulky_codes == ["sku-wt-5", "sku-wt-6"]


@pytest.mark.asyncio
async def test_no_auto_session_mutation_on_quote_and_copilot() -> None:
    """quote_checkout and build_copilot_context never auto-spawn HYBRID sessions."""
    manager = GatewaySessionManager()
    assert manager.active_session_count() == 0

    for sid in (None, "unknown-session-id"):
        quote = await manager.quote_checkout(
            CheckoutQuoteRequest(session_id=sid, sku_ids=["sku-milk", "sku-bread"])
        )
        assert quote.session_id is None
        assert quote.eta_point_min > 0.0
        assert manager.active_session_count() == 0

        ctx = await manager.build_copilot_context(session_id=sid)
        assert ctx["telemetry_available"] is False
        assert ctx["regime"] == "UNKNOWN"
        assert manager.active_session_count() == 0

    # Audit logger safely no-ops when DB pool is inactive
    logged = await api_auth.record_mcp_audit_event(
        tenant_id="default",
        tool_name="quote_checkout_eta",
        args_payload={"sku_ids": ["sku-milk"]},
    )
    assert logged is False
