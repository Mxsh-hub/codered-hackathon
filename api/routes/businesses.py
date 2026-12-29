"""Tenant-scoped demo storefronts. Orders are owned by the existing HYBRID session."""

import asyncio
from contextlib import closing
from pathlib import Path
import sqlite3
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from api.auth import TenantContext, require_scopes
from api.routes import get_session_manager, run_gateway_call
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1/businesses", tags=["business demo"])
PROFILE_DB = Path(__file__).resolve().parents[2] / "data" / "business_demo.sqlite3"


class Storefront(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=2, max_length=60)
    category: Literal["Grocery", "Convenience", "Supermarket", "Online retail"]
    destination: Literal["pin-kora", "pin-hsr", "pin-indira", "pin-btm", "pin-bellandur"]


def _profile(tenant: str, key: str, setup: Storefront | None) -> Storefront:
    """Persist demo configuration only, without copying order or rider records."""
    with closing(sqlite3.connect(PROFILE_DB)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS storefronts (
            tenant TEXT, id TEXT, profile TEXT NOT NULL, PRIMARY KEY (tenant, id)
        )""")
        if setup:
            db.execute("INSERT OR IGNORE INTO storefronts VALUES (?, ?, ?)",
                       (tenant, key, setup.model_dump_json()))
        row = db.execute("SELECT profile FROM storefronts WHERE tenant=? AND id=?",
                         (tenant, key)).fetchone()
    if row is None:
        raise HTTPException(404, "Demo store not found.")
    saved = Storefront.model_validate_json(row[0])
    if setup and saved != setup:
        raise HTTPException(409, "This demo store already exists.")
    return saved


@router.post("/{business_id}/connect")
async def connect(
    business_id: UUID,
    setup: Storefront | None = None,
    ctx: TenantContext = Depends(require_scopes("read", "write")),
    manager: GatewaySessionManager = Depends(get_session_manager),
):
    """Register once or reconnect by ID, including after a simulation restart."""
    if ctx.role in ("rider", "picker"):
        raise HTTPException(403, "This role cannot connect a storefront.")
    key = str(business_id)
    profile = await asyncio.to_thread(_profile, ctx.tenant_id, key, setup)
    session = await run_gateway_call(manager.business_session(ctx.tenant_id, key))
    async with session.async_lock:
        return {
            **profile.model_dump(), "id": key, "session_id": session.session_id,
            "orders": list(reversed(session.checkout_eta)),
        }
