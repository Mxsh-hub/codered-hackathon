"""FastAPI API Gateway (Port 8000) with CORS, lifespan, REST routes, and Ops WebSocket."""

from __future__ import annotations

from contextlib import asynccontextmanager
import logging
from typing import Any, Dict, List, Optional

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from api.auth import TenantAuthMiddleware
from api.routes import (
    benchmarks_router,
    chaos_router,
    checkout_router,
    copilot_router,
    db_router,
    live_router,
    ops_router,
)
from api.routes.businesses import router as businesses_router
from api.routes.dry_run import router as dry_run_router
from api.routes.economics import router as economics_router
from api.routes.journeys import router as journeys_router
from api.routes.replay import router as replay_router
from api.routes.tenants import router as tenants_router
from api.session_manager import GatewaySessionManager, SessionNotFoundError
from db.pulse_db.config import get_settings as get_db_settings
from db.pulse_db.pool import close_pool, init_pool
from engine.shared.config import settings
from engine.shared.ports import EventBus, StateStore

logger = logging.getLogger(__name__)


def _parse_cors_origins(raw: str) -> List[str]:
    """Parse comma-separated CORS_ORIGINS setting and ensure Next.js dev origins."""
    origins: List[str] = []
    for item in (raw or "").split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned and cleaned not in origins:
            origins.append(cleaned)
    if "*" not in origins:
        for dev_origin in (
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:3001",
            "http://127.0.0.1:3001",
        ):
            if dev_origin not in origins:
                origins.append(dev_origin)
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
        """Initialize Redis fallback, optional Postgres pool, and HTTP pools on startup."""
        await manager.startup()
        _app.state.db_connected = False
        try:
            db_cfg = get_db_settings()
            if db_cfg.db_url_pooled:
                await init_pool()
                _app.state.db_connected = True
        except Exception as exc:
            logger.warning(
                "Database pool initialization failed; continuing without Postgres: %s",
                exc,
            )
            _app.state.db_connected = False

        try:
            yield
        finally:
            try:
                await close_pool()
            except Exception as exc:
                logger.warning("Database pool shutdown error: %s", exc)
            finally:
                _app.state.db_connected = False
                await manager.shutdown()

    api = FastAPI(
        title="Rapid Flow API Gateway",
        version="1.0.0",
        description=(
            "FastAPI REST & WebSocket gateway bridging /ops, /order, /lab, "
            "standalone Port 8001 PulseCoreEngine, and SimPy Bengaluru World Twin."
        ),
        lifespan=lifespan,
    )
    api.state.session_manager = manager
    api.state.db_connected = False

    # Auth middleware sits inside CORSMiddleware so 401 responses still carry CORS headers.
    api.add_middleware(TenantAuthMiddleware)
    cors_origins = _parse_cors_origins(settings.CORS_ORIGINS)
    api.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=("*" not in cors_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    api.include_router(checkout_router)
    api.include_router(journeys_router)
    api.include_router(businesses_router)
    api.include_router(ops_router)
    api.include_router(chaos_router)
    api.include_router(live_router)
    api.include_router(benchmarks_router)
    api.include_router(copilot_router)
    api.include_router(db_router)
    api.include_router(replay_router)
    api.include_router(economics_router)
    api.include_router(dry_run_router)
    api.include_router(tenants_router)

    @api.get("/livez")
    async def livez() -> Dict[str, str]:
        """Ultra-lightweight liveness probe with zero downstream or DB calls."""
        return {"status": "ok"}

    @api.get("/health")
    async def health() -> Dict[str, Any]:
        """Return API Gateway health, storage backends, and Port 8001 connectivity."""
        return {
            "status": "ok",
            "service": "pulse-api-gateway",
            "state_backend": type(manager.state_store).__name__,
            "event_bus_backend": type(manager.event_bus).__name__,
            "db_connected": bool(getattr(api.state, "db_connected", False)),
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
