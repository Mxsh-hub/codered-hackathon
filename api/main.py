"""FastAPI API Gateway (Port 8000) with CORS, lifespan, REST routes, and Ops WebSocket."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from api.routes import (
    benchmarks_router,
    chaos_router,
    checkout_router,
    copilot_router,
    db_router,
    live_router,
    ops_router,
)
from api.session_manager import GatewaySessionManager, SessionNotFoundError
from engine.shared.config import settings
from engine.shared.ports import EventBus, StateStore


def _parse_cors_origins(raw: str) -> List[str]:
    """Parse comma-separated CORS_ORIGINS setting into a clean list."""
    origins = [item.strip() for item in (raw or "").split(",") if item.strip()]
    return origins or ["*"]


def create_app(
    session_manager: Optional[GatewaySessionManager] = None,
    state_store: Optional[StateStore] = None,
    event_bus: Optional[EventBus] = None,
    core_engine_url: Optional[str] = None,
) -> FastAPI:
    """Create and configure the PULSE FastAPI API Gateway application."""
    manager = session_manager or GatewaySessionManager(
        state_store=state_store,
        event_bus=event_bus,
        core_engine_url=core_engine_url,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        """Initialize Redis fallback + HTTP pools on startup and clean up on exit."""
        await manager.startup()
        try:
            yield
        finally:
            await manager.shutdown()

    api = FastAPI(
        title="PULSE API Gateway",
        version="1.0.0",
        description=(
            "FastAPI REST & WebSocket gateway bridging /ops, /order, /lab, "
            "standalone Port 8001 PulseCoreEngine, and SimPy Bengaluru World Twin."
        ),
        lifespan=lifespan,
    )
    api.state.session_manager = manager

    cors_origins = _parse_cors_origins(settings.CORS_ORIGINS)
    api.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=("*" not in cors_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    api.include_router(checkout_router)
    api.include_router(ops_router)
    api.include_router(chaos_router)
    api.include_router(live_router)
    api.include_router(benchmarks_router)
    api.include_router(copilot_router)
    api.include_router(db_router)

    @api.get("/health")
    async def health() -> Dict[str, Any]:
        """Return API Gateway health, storage backends, and Port 8001 connectivity."""
        return {
            "status": "ok",
            "service": "pulse-api-gateway",
            "state_backend": type(manager.state_store).__name__,
            "event_bus_backend": type(manager.event_bus).__name__,
            "active_sessions": manager.active_session_count(),
            "core_engine_url": manager.core_engine_url,
            "core_engine": await manager.core_engine_health(),
        }

    @api.websocket("/ws/v1/ops/{session_id}")
    async def ops_websocket(websocket: WebSocket, session_id: str) -> None:
        """Stream live OpsWsSnapshot ticks and accept playback control frames."""
        await websocket.accept()
        try:
            initial = await manager.register_ws(session_id, websocket)
        except SessionNotFoundError:
            await websocket.send_json({"error": f"Session '{session_id}' not found"})
            await websocket.close(code=4404)
            return

        await websocket.send_json(initial.model_dump(mode="json"))
        try:
            while True:
                raw_text = await websocket.receive_text()
                updated = await manager.handle_ws_control_frame(session_id, raw_text)
                if updated is not None:
                    await websocket.send_json(updated.model_dump(mode="json"))
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            manager.unregister_ws(session_id, websocket)

    return api


app: FastAPI = create_app()


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=settings.API_HOST,
        port=settings.API_PORT,
        log_level="info",
    )
