"""PULSE API Gateway route modules and shared FastAPI dependency helpers."""

from __future__ import annotations

from typing import Awaitable, NoReturn, TypeVar

import httpx
from fastapi import HTTPException, Request

from api.session_manager import GatewayNotFoundError, GatewaySessionManager

_T = TypeVar("_T")


def get_session_manager(request: Request) -> GatewaySessionManager:
    """Return the active GatewaySessionManager bound to FastAPI app.state."""
    manager = getattr(request.app.state, "session_manager", None)
    if manager is None:
        raise HTTPException(
            status_code=503,
            detail="GatewaySessionManager is not initialized on application state.",
        )
    return manager


def handle_gateway_exception(exc: Exception) -> NoReturn:
    """Translate domain and upstream Port 8001 exceptions into HTTP responses."""
    if isinstance(exc, HTTPException):
        raise exc
    if isinstance(exc, (GatewayNotFoundError, FileNotFoundError)):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code if exc.response is not None else 502
        detail = exc.response.text if exc.response is not None else str(exc)
        raise HTTPException(status_code=status, detail=detail) from exc
    if isinstance(exc, httpx.HTTPError):
        raise HTTPException(
            status_code=503,
            detail=f"Upstream Port 8001 Core Engine error: {exc}",
        ) from exc
    raise exc


async def run_gateway_call(awaitable: Awaitable[_T]) -> _T:
    """Await a GatewaySessionManager operation and map domain errors to HTTP codes."""
    try:
        return await awaitable
    except Exception as exc:  # pragma: no cover - translated deterministically
        handle_gateway_exception(exc)


from api.routes.benchmarks import router as benchmarks_router
from api.routes.chaos import router as chaos_router
from api.routes.checkout import router as checkout_router
from api.routes.copilot import router as copilot_router
from api.routes.db import router as db_router
from api.routes.live import router as live_router
from api.routes.ops import router as ops_router

__all__ = [
    "benchmarks_router",
    "chaos_router",
    "checkout_router",
    "copilot_router",
    "db_router",
    "get_session_manager",
    "handle_gateway_exception",
    "live_router",
    "ops_router",
    "run_gateway_call",
]
