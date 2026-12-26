"""End-to-end gateway tests for the controlled order journey."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from api.auth import TenantContext, get_tenant_context
from api.journeys import session_record
from api.routes.journeys import router

BASE = "/api/v1/journeys"
BASKET = dict(sku_ids=["sku-milk", "sku-milk", "sku-bread"], destination="Koramangala",
              x_km=-0.95, z_km=-0.05, is_gated_society=True)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("PULSE_JOURNEY_DB", str(tmp_path / "test.sqlite3"))
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_tenant_context] = lambda: TenantContext("test")
    with TestClient(app) as c:
        yield c


def checkout(client, **overrides):
    basket = BASKET | overrides
    response = client.post(BASE + "/quote", json=basket)
    assert response.status_code == 200, response.text
    quote = response.json()
    return dict(**basket, request_id=str(uuid4()), subtotal=243,
                store_id=quote["store_id"], eta_min=quote["eta_point_min"])


def place(client, req):
    response = client.post(BASE + "/orders", json=req)
    assert response.status_code == 200, response.text
    order = response.json()["order"]
    return f"{BASE}/{order['session_id']}/orders/{order['order_id']}"


def act(client, path, role, action, status=200, **extra):
    order = client.get(path).json()["order"]
    body = dict(role=role, action=action, version=order["version"]) | extra
    response = client.post(path + "/actions", json=body)
    assert response.status_code == status, response.text
    if status == 200:
        assert client.get(path).json() == response.json()
    return response.json()


def test_approval_pickup_and_outcome(client):
    req = checkout(client)
    path = place(client, req)
    original = client.get(path).json()
    assert original["order"]["stage"] == "queued"
    assert place(client, req) == path
    assert client.get(path).json() == original
    act(client, path, "rider", "start", 409)
    act(client, path, "picker", "start")
    act(client, path, "picker", "shortage", 422, sku_id="bad")
    hold = act(client, path, "picker", "shortage", sku_id="sku-milk")
    assert hold["available"]["sku-milk"] == 0
    offer = hold["order"]["shortage"]["offer"]
    assert offer["quantity"] == 2 and offer["sku_id"] == "sku-sub-milk-nandini"
    act(client, path, "picker", "pack", 409)
    act(client, path, "customer", "approve", 409, version=1)
    approved = act(client, path, "customer", "approve")
    assert approved["order"]["subtotal"] == 95 + 2 * offer["price"]
    assert approved["order"]["solver"]
    assert approved["available"][offer["sku_id"]] == hold["available"][offer["sku_id"]]
    packed = act(client, path, "picker", "pack")["order"]
    assert packed["stage"] == "assigned"
    rider = packed["rider_id"]
    act(client, path, "rider", "pickup", 409, rider_id=rider + 1)
    assert act(client, path, "rider", "pickup", rider_id=rider)["order"]["stage"] == "transit"
    delivered = act(client, path, "rider", "deliver", rider_id=rider)
    assert delivered["order"]["promised_at"] == original["order"]["promised_at"]
    assert delivered["order"]["delivered_at"]
    assert delivered["orders"][0]["on_time"] is True
    act(client, path, "rider", "deliver", 409, rider_id=rider)
    assert client.get(path).json() == delivered
    assert len(delivered["order"]["events"]) == 10


def test_decline_and_tenant_isolation(client):
    req = checkout(client)
    path = place(client, req)
    picking = act(client, path, "picker", "start")
    hold = act(client, path, "picker", "shortage", sku_id="sku-milk")
    offer = hold["order"]["shortage"]["offer"]["sku_id"]
    result = act(client, path, "customer", "decline")
    assert result["order"]["stage"] == "cancelled"
    assert result["available"]["sku-bread"] == picking["available"]["sku-bread"] + 1
    assert result["available"]["sku-milk"] == 0
    with session_record("test", req["request_id"]) as session:
        assert session.stock[req["store_id"]][offer] == hold["available"][offer] + 2
    client.app.dependency_overrides[get_tenant_context] = lambda: TenantContext("other")
    assert client.get(path).status_code == 404


def test_races_retry_and_no_partial_hold(client):
    req = checkout(client)
    with ThreadPoolExecutor(max_workers=2) as pool:
        paths = list(pool.map(lambda _: place(client, req), range(2)))
    assert paths[0] == paths[1]
    sid = req["request_id"]
    with session_record("test", sid, write=True) as session:
        assert len(session.orders) == 1
        for stock in session.stock.values():
            stock["sku-milk"] = 1
    before = client.get(paths[0]).json()
    second = req | {"request_id": str(uuid4()), "session_id": sid}
    assert client.post(BASE + "/orders", json=second).status_code == 409
    assert client.get(paths[0]).json() == before
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post(paths[0] + "/actions", json={
            "action": "start", "role": "picker", "version": 1,
        }).status_code, range(2)))
    assert sorted(responses) == [200, 409]


def test_no_double_assignment_and_late_delivery(client):
    req = checkout(client)
    first = place(client, req)
    act(client, first, "picker", "start")
    rider = act(client, first, "picker", "pack")["order"]["rider_id"]
    second = place(client, checkout(client, session_id=req["request_id"]))
    act(client, second, "picker", "start")
    another = act(client, second, "picker", "pack")
    assert len(another["orders"]) == 2
    assert another["order"]["rider_id"] != rider
    act(client, first, "rider", "pickup", rider_id=rider)
    with session_record("test", req["request_id"], write=True) as session:
        session.orders[1].placed_at -= timedelta(minutes=11)
        session.orders[1].promised_at -= timedelta(minutes=11)
    final = act(client, first, "rider", "deliver", rider_id=rider)
    assert final["order"]["elapsed_seconds"] >= 660
    assert final["order"]["on_time"] is False


def test_binding_and_no_equivalent_available(client):
    req = checkout(client)
    assert client.post(BASE + "/orders", json=req | {"subtotal": 1}).status_code == 409
    path = place(client, req)
    client.app.dependency_overrides[get_tenant_context] = lambda: TenantContext("test", role="rider")
    act(client, path, "picker", "start", 403)
    client.app.dependency_overrides[get_tenant_context] = lambda: TenantContext("test")
    act(client, path, "picker", "start")
    with session_record("test", req["request_id"], write=True) as session:
        for sku in ("sku-sub-milk-nandini", "sku-sub-milk-amul-gold"):
            session.stock[req["store_id"]][sku] = 1
    result = act(client, path, "picker", "shortage", sku_id="sku-milk")
    assert result["order"]["shortage"]["offer"] is None
    act(client, path, "customer", "approve", 409)
    assert act(client, path, "customer", "decline")["order"]["stage"] == "cancelled"
