"""Phase 4 API route tests: multi-city onboarding, storyboard, forecast, picker & live rescue."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from api.main import create_app
from api.routes import tenants as tenants_routes
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.core.pulse_engine import PulseCoreEngine
from engine.shared.contracts import OrderStatus, RuntimeMode
from engine.simulator.twin import SimPyWorldTwin


def _b64url(data: bytes) -> str:
    """Encode bytes as unpadded base64url text for synthetic HS256 JWT tokens."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_jwt(tenant_id: str, secret: str) -> str:
    """Sign a short-lived HS256 JWT scoped to tenant_id."""
    header = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = _b64url(
        json.dumps(
            {
                "sub": f"user-{tenant_id}",
                "tenant_id": tenant_id,
                "role": "operator",
                "exp": int(time.time()) + 300,
            },
            separators=(",", ":"),
        ).encode()
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = _b64url(hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def _build_stub_session(
    *,
    session_id: str,
    tenant_id: str = "default",
    steps: int = 3,
    client_stub: Any = None,
) -> tuple[GatewaySessionManager, ManagedSession, SimPyWorldTwin]:
    """Create a GatewaySessionManager holding an in-process SimPyWorldTwin stub session."""
    policy = PulseCoreEngine()
    twin = SimPyWorldTwin(
        scenario="SC-01",
        seed=2026,
        session_id=session_id,
        runtime_mode=RuntimeMode.SIMULATION,
        policy=policy,
        record_safety_ticks=False,
    )
    for _ in range(steps):
        twin.step_tick(policy)

    manager = GatewaySessionManager()
    stub_controller = SimpleNamespace(
        pulse_twin=twin,
        baseline_twin=None,
        client=client_stub,
        _live_sim_min=twin.sim_min,
        _active_overrides={},
        close=lambda: None,
    )
    managed = ManagedSession(
        session_id=session_id,
        controller=stub_controller,  # type: ignore[arg-type]
        mode=RuntimeMode.SIMULATION,
        scenario_id="SC-01",
        seed=2026,
        tenant_id=tenant_id,
    )
    manager._sessions[session_id] = managed  # noqa: SLF001
    return (manager, managed, twin)


@pytest.fixture(autouse=True)
def _clear_tenant_city_cache() -> None:
    """Ensure clean in-memory per-tenant city cache before each test."""
    with tenants_routes._CACHE_LOCK:  # noqa: SLF001
        tenants_routes._TENANT_CITY_CACHE.clear()  # noqa: SLF001


def test_list_presets_and_create_city_with_tenant_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify 4 built-in presets, custom city creation, and strict cross-tenant isolation."""
    secret = "phase4-tenant-jwt-secret"
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("TENANT_API_KEYS_JSON", "{}")

    app = create_app()
    client = TestClient(app)
    headers_a = {"Authorization": f"Bearer {_sign_jwt('tenant-alpha', secret)}"}
    headers_b = {"Authorization": f"Bearer {_sign_jwt('tenant-beta', secret)}"}

    # Both tenants see the 4 built-in presets
    r_presets = client.get("/api/v1/tenants/cities", headers=headers_a)
    assert r_presets.status_code == 200, r_presets.text
    preset_ids = {c["city_id"] for c in r_presets.json()}
    assert {"blr-se", "bom-bandra", "del-gurugram", "hyd-hitec"}.issubset(preset_ids)

    # Attempting to overwrite a built-in preset returns HTTP 400
    r_overwrite = client.post(
        "/api/v1/tenants/cities",
        headers=headers_a,
        json={
            "city_id": "blr-se",
            "display_name": "Override Attempt",
            "stores": [
                {"store_id": 0, "code": "X-1", "name": "Store X", "lat": 12.93, "lon": 77.62}
            ],
        },
    )
    assert r_overwrite.status_code == 400

    # Tenant Alpha creates a custom Pune city
    r_create = client.post(
        "/api/v1/tenants/cities",
        headers=headers_a,
        json={
            "city_id": "pnq-koregaon",
            "display_name": "Pune Koregaon Park",
            "circuity_factor": 1.34,
            "timezone": "Asia/Kolkata",
            "stores": [
                {"store_id": 0, "code": "PNQ-1", "name": "Koregaon Park", "lat": 18.5362, "lon": 73.8940},
                {"store_id": 1, "code": "PNQ-2", "name": "Viman Nagar", "lat": 18.5679, "lon": 73.9143},
            ],
        },
    )
    assert r_create.status_code == 200, r_create.text
    created = r_create.json()
    assert created["city_id"] == "pnq-koregaon"
    assert created["tenant_id"] == "tenant-alpha"
    assert created["is_preset"] is False
    assert len(created["stores"]) == 2

    # Tenant Alpha sees custom city; Tenant Beta does NOT
    ids_a = {c["city_id"] for c in client.get("/api/v1/tenants/cities", headers=headers_a).json()}
    ids_b = {c["city_id"] for c in client.get("/api/v1/tenants/cities", headers=headers_b).json()}
    assert "pnq-koregaon" in ids_a
    assert "pnq-koregaon" not in ids_b


def test_upload_city_stores_csv_json_bad_and_oversized(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify CSV/JSON multipart city onboarding, HTTP 400 bad schema, and HTTP 413 cap."""
    secret = "phase4-upload-jwt-secret"
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("TENANT_API_KEYS_JSON", "{}")

    app = create_app()
    client = TestClient(app)
    headers_a = {"Authorization": f"Bearer {_sign_jwt('tenant-csv-a', secret)}"}
    headers_b = {"Authorization": f"Bearer {_sign_jwt('tenant-csv-b', secret)}"}

    # Valid CSV upload
    csv_bytes = (
        "store_id,code,name,lat,lon,pickers_normal,pickers_peak\n"
        "0,CHN-1,Adyar,13.0012,80.2565,6,10\n"
        "1,CHN-2,Indira Nagar,12.9916,80.2589,5,9\n"
    ).encode("utf-8")
    r_csv = client.post(
        "/api/v1/tenants/cities/upload",
        headers=headers_a,
        files={"file": ("chennai.csv", csv_bytes, "text/csv")},
        data={
            "city_id": "maa-adyar",
            "display_name": "Chennai Adyar",
            "circuity_factor": "1.30",
            "timezone": "Asia/Kolkata",
        },
    )
    assert r_csv.status_code == 200, r_csv.text
    assert r_csv.json()["city_id"] == "maa-adyar"
    assert len(r_csv.json()["stores"]) == 2

    # Valid JSON upload
    json_bytes = json.dumps(
        [
            {"store_id": 0, "code": "AMD-1", "name": "SG Highway", "lat": 23.0300, "lon": 72.5070},
            {"store_id": 1, "code": "AMD-2", "name": "Navrangpura", "lat": 23.0365, "lon": 72.5611},
        ]
    ).encode("utf-8")
    r_json = client.post(
        "/api/v1/tenants/cities/upload",
        headers=headers_a,
        files={"file": ("ahmedabad.json", json_bytes, "application/json")},
        data={
            "city_id": "amd-west",
            "display_name": "Ahmedabad West",
            "circuity_factor": "1.28",
            "timezone": "Asia/Kolkata",
        },
    )
    assert r_json.status_code == 200, r_json.text
    assert r_json.json()["city_id"] == "amd-west"

    # Cross-tenant isolation check on uploaded cities
    ids_b = {c["city_id"] for c in client.get("/api/v1/tenants/cities", headers=headers_b).json()}
    assert "maa-adyar" not in ids_b
    assert "amd-west" not in ids_b

    # Invalid CSV schema -> HTTP 400
    r_bad = client.post(
        "/api/v1/tenants/cities/upload",
        headers=headers_a,
        files={"file": ("bad.csv", b"foo,bar\n1,2\n", "text/csv")},
        data={"city_id": "bad-city", "display_name": "Bad City"},
    )
    assert r_bad.status_code == 400

    # Oversized upload (> 2 MB) -> HTTP 413
    oversized = b"x" * ((2 * 1024 * 1024) + 64)
    r_big = client.post(
        "/api/v1/tenants/cities/upload",
        headers=headers_a,
        files={"file": ("big.csv", oversized, "text/csv")},
        data={"city_id": "big-city", "display_name": "Big City"},
    )
    assert r_big.status_code == 413


def test_storyboard_shift_forecast_and_picker_queue_demo_no_auto_create(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Demo/missing session routes return SC-01 references without auto-creating sessions."""
    monkeypatch.setenv("AUTH_REQUIRED", "false")
    app = create_app()
    client = TestClient(app)
    manager = app.state.session_manager
    assert manager.active_session_count() == 0

    r_story = client.get("/api/v1/ops/demo/pitch-storyboard")
    assert r_story.status_code == 200, r_story.text
    story = r_story.json()
    assert story["provenance"] == "synthetic_reference"
    assert story["total_duration_sec"] == 90
    assert len(story["acts"]) == 4
    assert [a["act_number"] for a in story["acts"]] == [1, 2, 3, 4]

    r_forecast = client.get("/api/v1/ops/missing-demo/shift-forecast")
    assert r_forecast.status_code == 200, r_forecast.text
    forecast = r_forecast.json()
    assert forecast["provenance"] == "synthetic_reference"
    assert len(forecast["advisories"]) == 5

    r_picker = client.get("/api/v1/ops/demo/picker-queue?store_id=0")
    assert r_picker.status_code == 200, r_picker.text
    picker = r_picker.json()
    assert picker["provenance"] == "synthetic_reference"
    assert len(picker["items"]) >= 4
    frozen_items = [i for i in picker["items"] if i["storage_class"] == "FROZEN_MINUS18C"]
    assert frozen_items and frozen_items[0]["thermal_cap_min"] == 8.0
    assert any(i["swap_suggestion"] for i in picker["items"])
    assert len(picker["near_expiry_bundles"]) >= 1

    # Strictly zero session auto-creation
    assert manager.active_session_count() == 0


def test_ops_read_only_routes_against_stub_twin_and_live_incident_rescue(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify live stub twin telemetry, stockout O(1) swap prompt, and immediate WS incident rescue."""
    secret = "phase4-live-jwt-secret"
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("TENANT_API_KEYS_JSON", "{}")

    broadcast_payloads: List[Dict[str, Any]] = []

    class _FakeWs:
        """Minimal async WebSocket stand-in capturing immediate incident broadcasts."""

        async def send_json(self, payload: Dict[str, Any]) -> None:
            """Record outbound JSON snapshot payload."""
            broadcast_payloads.append(payload)

    class _FakeCoreClient:
        """Minimal Port 8001 client stand-in returning immediate rescue commands."""

        def ingest_event(
            self,
            session_id: str,
            event_type: Any,
            payload: Dict[str, Any],
            sim_min: float,
            _idempotency_key: Any,
            _source: str,
        ) -> Dict[str, Any]:
            """Return deterministic rescue command when RIDER_INCIDENT arrives."""
            if getattr(event_type, "value", str(event_type)) == "rider.incident":
                return {
                    "regime": "RAIN_SURGE",
                    "rescue_commands": [
                        {
                            "incident_rider_id": payload["rider_id"],
                            "recovery_action": "RESCUE_RIDER_DISPATCHED",
                            "rescue_rider_id": 2,
                            "affected_order_ids": payload.get("assigned_order_ids") or [101],
                        }
                    ],
                }
            return {"regime": "NORMAL", "rescue_commands": []}

    manager, managed, twin = _build_stub_session(
        session_id="p4-live-sess",
        tenant_id="tenant-ops",
        steps=4,
        client_stub=_FakeCoreClient(),
    )
    managed.subscribers.add(_FakeWs())  # type: ignore[arg-type]

    # Force a real pending order with zeroed sku-milk at Store 0 to check live O(1) swap
    twin.store_stocks[0]["sku-milk"] = 0
    if twin.active_orders:
        first_order = twin.active_orders[0]
        first_order.assigned_store_id = 0
        first_order.status = OrderStatus.QUEUED_PICK
        first_order.sku_ids = ["sku-milk"]

    app = create_app(session_manager=manager)
    client = TestClient(app)
    headers_ops = {"Authorization": f"Bearer {_sign_jwt('tenant-ops', secret)}"}
    headers_other = {"Authorization": f"Bearer {_sign_jwt('tenant-other', secret)}"}

    # Live session storyboard, shift-forecast, and picker-queue
    story = client.get("/api/v1/ops/p4-live-sess/pitch-storyboard", headers=headers_ops)
    assert story.status_code == 200, story.text
    assert story.json()["provenance"] == "simulation_session"
    assert story.json()["total_duration_sec"] == 90

    forecast = client.get("/api/v1/ops/p4-live-sess/shift-forecast", headers=headers_ops)
    assert forecast.status_code == 200, forecast.text
    assert forecast.json()["provenance"] == "simulation_session"
    assert len(forecast.json()["advisories"]) == 5

    picker = client.get("/api/v1/ops/p4-live-sess/picker-queue?store_id=0", headers=headers_ops)
    assert picker.status_code == 200, picker.text
    picker_body = picker.json()
    assert picker_body["provenance"] == "simulation_session"
    if twin.active_orders:
        assert any(
            i["sku_id"] == "sku-milk" and i["swap_suggestion"] is not None
            for i in picker_body["items"]
        )

    # Cross-tenant isolation returns 404 on ops & live telemetry routes
    assert (
        client.get("/api/v1/ops/p4-live-sess/pitch-storyboard", headers=headers_other).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/live/riders/0/telemetry",
            headers=headers_other,
            json={"session_id": "p4-live-sess", "status": "BROKEN_DOWN", "incident": True},
        ).status_code
        == 404
    )

    # Breakdown incident on a default-tenant session returns rescue commands promptly
    # and triggers WS snapshot broadcast. (GatewaySessionManager.ingest_rider_telemetry
    # currently resolves sessions with default tenant_id="default".)
    def_broadcast_payloads: List[Dict[str, Any]] = []

    class _FakeDefaultWs:
        """Minimal async WebSocket stand-in capturing default-tenant incident broadcasts."""

        async def send_json(self, payload: Dict[str, Any]) -> None:
            """Record outbound JSON snapshot payload."""
            def_broadcast_payloads.append(payload)

    default_mgr, default_managed, _default_twin = _build_stub_session(
        session_id="p4-live-default",
        tenant_id="default",
        steps=2,
        client_stub=_FakeCoreClient(),
    )
    default_managed.subscribers.add(_FakeDefaultWs())  # type: ignore[arg-type]
    default_client = TestClient(create_app(session_manager=default_mgr))
    headers_default = {"Authorization": f"Bearer {_sign_jwt('default', secret)}"}

    r_inc = default_client.post(
        "/api/v1/live/riders/0/telemetry",
        headers=headers_default,
        json={
            "session_id": "p4-live-default",
            "lat": 12.935,
            "lon": 77.624,
            "speed_kmh": 0.0,
            "status": "BROKEN_DOWN",
            "incident": True,
            "assigned_order_ids": [101],
        },
    )
    assert r_inc.status_code == 200, r_inc.text
    inc_body = r_inc.json()
    assert len(inc_body["rescue_commands"]) == 1
    assert inc_body["rescue_commands"][0]["recovery_action"] == "RESCUE_RIDER_DISPATCHED"
    assert len(def_broadcast_payloads) >= 1
