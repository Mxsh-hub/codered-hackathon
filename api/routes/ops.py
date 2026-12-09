"""Engine session lifecycle, disruption toggles, and operator override routes."""

from __future__ import annotations

from typing import Dict

from fastapi import APIRouter, Depends

from api.routes import get_session_manager, run_gateway_call
from api.schemas import (
    CreateEngineSessionRequest,
    DisruptionToggleRequest,
    DisruptionToggleResponse,
    OperatorOverrideRequest,
    OperatorOverrideResponse,
    SessionSummaryResponse,
)
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1", tags=["ops"])


@router.post("/engine/sessions", response_model=SessionSummaryResponse)
async def create_engine_session(
    req: CreateEngineSessionRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> SessionSummaryResponse:
    """Initialize a LIVE, HYBRID, SIMULATION, or DUAL_LOCKSTEP_AB session."""
    return await run_gateway_call(manager.create_session(req))


@router.get("/engine/sessions/{session_id}", response_model=SessionSummaryResponse)
async def get_engine_session(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> SessionSummaryResponse:
    """Retrieve summary metadata, KPIs, and playback state for an active session."""
    return await run_gateway_call(manager.get_session_summary(session_id))


@router.delete("/engine/sessions/{session_id}")
async def delete_engine_session(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> Dict[str, str]:
    """Stop playback, close Port 8001 resources, and remove the gateway session."""
    return await run_gateway_call(manager.delete_session(session_id))


@router.post("/ops/{session_id}/disruption", response_model=DisruptionToggleResponse)
async def toggle_ops_disruption(
    session_id: str,
    req: DisruptionToggleRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> DisruptionToggleResponse:
    """Toggle a quick ops disruption (RAIN, STOCKOUT, or FLEET_DROP) on or off."""
    return await run_gateway_call(manager.toggle_disruption(session_id, req))


@router.post("/ops/{session_id}/override", response_model=OperatorOverrideResponse)
async def apply_ops_override(
    session_id: str,
    req: OperatorOverrideRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> OperatorOverrideResponse:
    """Apply live kill-switch, batch cap, nudge credit, or forced rebalance overrides."""
    return await run_gateway_call(manager.apply_override(session_id, req))
