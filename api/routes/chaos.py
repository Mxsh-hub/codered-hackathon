"""Chaos & Obstacle Studio CRUD, presets, and deterministic YAML replay routes."""

from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, Query
from fastapi.responses import PlainTextResponse

from api.routes import get_session_manager, run_gateway_call
from api.schemas import (
    ChaosPresetResponse,
    ObstacleCreateRequest,
    ObstacleListResponse,
    ObstaclePatchRequest,
    ObstacleResponse,
)
from api.session_manager import GatewaySessionManager

router = APIRouter(prefix="/api/v1/chaos", tags=["chaos"])


@router.post("/{session_id}/obstacles", response_model=ObstacleResponse)
async def create_obstacle(
    session_id: str,
    req: ObstacleCreateRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> ObstacleResponse:
    """Inject any of the 10 stackable chaos obstacles live into the session."""
    return await run_gateway_call(manager.create_obstacle(session_id, req))


@router.get("/{session_id}/obstacles", response_model=ObstacleListResponse)
async def list_obstacles(
    session_id: str,
    export_yaml: bool = Query(default=False),
    active_only: bool = Query(default=False),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> ObstacleListResponse:
    """List stacked obstacles for a session, with optional YAML replay export."""
    return await run_gateway_call(
        manager.list_obstacles(
            session_id, export_yaml=export_yaml, active_only=active_only
        )
    )


@router.get("/{session_id}/obstacles/export/yaml", response_class=PlainTextResponse)
async def export_obstacles_yaml(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> PlainTextResponse:
    """Export all session chaos obstacles as deterministic YAML replay text."""
    yaml_text = await run_gateway_call(manager.export_chaos_yaml(session_id))
    return PlainTextResponse(content=yaml_text, media_type="application/x-yaml")


@router.patch("/{session_id}/obstacles/{obstacle_id}", response_model=ObstacleResponse)
async def patch_obstacle(
    session_id: str,
    obstacle_id: str,
    req: ObstaclePatchRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> ObstacleResponse:
    """Live-tune severity, params, active state, or window of an existing obstacle."""
    return await run_gateway_call(manager.patch_obstacle(session_id, obstacle_id, req))


@router.delete("/{session_id}/obstacles/{obstacle_id}")
async def delete_obstacle(
    session_id: str,
    obstacle_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> Dict[str, str]:
    """Deactivate and remove an obstacle immediately from Twins and Port 8001."""
    return await run_gateway_call(manager.delete_obstacle(session_id, obstacle_id))


@router.post("/{session_id}/presets/{preset_name}", response_model=ChaosPresetResponse)
async def apply_chaos_preset(
    session_id: str,
    preset_name: str,
    start_min: Optional[float] = Query(default=None, ge=0.0),
    duration_min: Optional[float] = Query(default=None, gt=0.0),
    body: Optional[Dict[str, Any]] = Body(default=None),
    manager: GatewaySessionManager = Depends(get_session_manager),
) -> ChaosPresetResponse:
    """Trigger a 1-click multi-obstacle chaos preset identically across Twins and Port 8001."""
    eff_start = start_min
    eff_dur = duration_min
    if body:
        if eff_start is None and body.get("start_min") is not None:
            eff_start = float(body["start_min"])
        if eff_dur is None and body.get("duration_min") is not None:
            eff_dur = float(body["duration_min"])
    return await run_gateway_call(
        manager.apply_chaos_preset(
            session_id,
            preset_name,
            start_min=eff_start,
            duration_min=eff_dur,
        )
    )
