"""Multi-tenant JWT HS256 / API key authentication and audit logging helpers."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Tuple

from fastapi import Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse

from db.pulse_db.pool import acquire_connection, get_pool, qualify_table
from engine.shared.config import settings

logger = logging.getLogger(__name__)

_TENANT_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_TRUTHY_VALUES = {"1", "true", "yes", "on"}
_PUBLIC_HTTP_PATHS = frozenset({"/health", "/docs", "/redoc", "/openapi.json"})


@dataclass(frozen=True)
class TenantContext:
    """Verified multi-tenant identity and authorization context for a request."""

    tenant_id: str
    actor_sub: str = "anonymous"
    role: str = "operator"
    scopes: Tuple[str, ...] = ("read", "write")
    auth_method: str = "anonymous_dev"
    token_jti: Optional[str] = None

    def has_scope(self, scope: str) -> bool:
        """Return True if this context grants the requested scope or wildcard."""
        return scope in self.scopes or "*" in self.scopes


def _env_or_setting(name: str, default: Any = None) -> Any:
    """Read configuration from os.environ override first, falling back to settings."""
    if name in os.environ:
        return os.environ.get(name)
    return getattr(settings, name, default)


def _is_auth_required() -> bool:
    """Return True when AUTH_REQUIRED is enabled via environment or settings."""
    raw = _env_or_setting("AUTH_REQUIRED", False)
    if isinstance(raw, bool):
        return raw
    return str(raw or "").strip().lower() in _TRUTHY_VALUES


def _get_jwt_secret() -> str:
    """Return configured SUPABASE_JWT_SECRET or empty string if unset."""
    raw = _env_or_setting("SUPABASE_JWT_SECRET", "")
    return str(raw or "").strip()


def _get_api_keys_json() -> str:
    """Return configured TENANT_API_KEYS_JSON string or empty string if unset."""
    raw = _env_or_setting("TENANT_API_KEYS_JSON", "")
    return str(raw or "").strip()


def _get_default_tenant_id() -> str:
    """Return validated DEFAULT_TENANT_ID used only in unauthenticated dev mode."""
    raw = str(_env_or_setting("DEFAULT_TENANT_ID", "default") or "default").strip()
    return raw if _TENANT_ID_PATTERN.fullmatch(raw) else "default"


def _default_dev_context() -> TenantContext:
    """Build the default local operator TenantContext when AUTH_REQUIRED is False."""
    return TenantContext(
        tenant_id=_get_default_tenant_id(),
        actor_sub="anonymous",
        role="operator",
        scopes=("read", "write"),
        auth_method="anonymous_dev",
        token_jti=None,
    )


def _unauthorized(detail: str) -> HTTPException:
    """Construct a standardized HTTP 401 exception with Bearer challenge header."""
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _validate_tenant_id(raw: Any) -> Optional[str]:
    """Validate and normalize a tenant identifier, returning None if invalid."""
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned or not _TENANT_ID_PATTERN.fullmatch(cleaned):
        return None
    return cleaned


def _b64url_decode(segment: str) -> bytes:
    """Strictly decode a base64url JWT segment without accepting non-ASCII input."""
    if not segment:
        raise ValueError("Empty JWT segment.")
    try:
        raw_ascii = segment.encode("ascii")
    except UnicodeEncodeError as exc:
        raise ValueError("Non-ASCII character in JWT segment.") from exc
    padded = raw_ascii + b"=" * (-len(raw_ascii) % 4)
    try:
        return base64.urlsafe_b64decode(padded)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Malformed base64url encoding in JWT segment.") from exc


def _normalize_scopes(raw_scopes: Any, role: str) -> Tuple[str, ...]:
    """Normalize JWT/API-key scopes from list or space-separated string."""
    if isinstance(raw_scopes, str):
        parts = [item.strip() for item in raw_scopes.replace(",", " ").split() if item.strip()]
        return tuple(dict.fromkeys(parts)) if parts else ("read",)
    if isinstance(raw_scopes, Sequence) and not isinstance(raw_scopes, (bytes, bytearray)):
        parts = [str(item).strip() for item in raw_scopes if str(item).strip()]
        if parts:
            return tuple(dict.fromkeys(parts))
    if role.lower() in ("viewer", "readonly", "read_only"):
        return ("read",)
    return ("read", "write")


def decode_and_verify_jwt_hs256(token: str, secret: Optional[str] = None) -> TenantContext:
    """Verify an HS256 JWT signature and expiration and return a TenantContext."""
    jwt_secret = _get_jwt_secret() if secret is None else str(secret).strip()
    if not jwt_secret:
        raise _unauthorized("JWT verification secret is not configured.")

    parts = token.split(".")
    if len(parts) != 3 or any(not p for p in parts):
        raise _unauthorized("Malformed JWT token.")

    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        actual_sig = _b64url_decode(sig_b64)
    except Exception as exc:
        raise _unauthorized("Malformed JWT encoding or JSON payload.") from exc

    if not isinstance(header, dict) or not isinstance(payload, dict):
        raise _unauthorized("Malformed JWT header or payload object.")
    if header.get("alg") != "HS256":
        raise _unauthorized("Unsupported JWT signing algorithm.")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(
        jwt_secret.encode("utf-8"),
        signing_input,
        hashlib.sha256,
    ).digest()
    if not hmac.compare_digest(actual_sig, expected_sig):
        raise _unauthorized("Invalid JWT signature.")

    now = time.time()
    exp = payload.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)):
        raise _unauthorized("JWT missing valid exp claim.")
    if float(exp) <= now:
        raise _unauthorized("JWT token has expired.")

    nbf = payload.get("nbf")
    if nbf is not None:
        if isinstance(nbf, bool) or not isinstance(nbf, (int, float)):
            raise _unauthorized("JWT has invalid nbf claim.")
        if float(nbf) > now:
            raise _unauthorized("JWT token is not yet valid.")

    app_metadata = payload.get("app_metadata")
    raw_tenant = (
        payload.get("tenant_id")
        or payload.get("org_id")
        or (app_metadata.get("tenant_id") if isinstance(app_metadata, dict) else None)
    )
    tenant_id = _validate_tenant_id(raw_tenant)
    if tenant_id is None:
        raise _unauthorized("JWT missing valid tenant_id claim.")

    meta_role = app_metadata.get("role") if isinstance(app_metadata, dict) else None
    role = str(payload.get("role") or meta_role or "operator").strip() or "operator"
    raw_scopes = (
        payload.get("scopes")
        if payload.get("scopes") is not None
        else payload.get("scope")
    )
    if raw_scopes is None and isinstance(app_metadata, dict):
        raw_scopes = app_metadata.get("scopes")
    scopes = _normalize_scopes(raw_scopes, role)

    actor_sub = str(payload.get("sub") or "jwt-user").strip() or "jwt-user"
    raw_jti = payload.get("jti")
    token_jti = str(raw_jti).strip() if raw_jti else None

    return TenantContext(
        tenant_id=tenant_id,
        actor_sub=actor_sub,
        role=role,
        scopes=scopes,
        auth_method="jwt_hs256",
        token_jti=token_jti,
    )


def _parse_api_keys_config(raw_json: Optional[str]) -> Dict[str, Dict[str, Any]]:
    """Parse TENANT_API_KEYS_JSON into a normalized key -> metadata mapping."""
    if not raw_json or not str(raw_json).strip():
        return {}
    try:
        parsed = json.loads(str(raw_json))
    except json.JSONDecodeError as exc:
        logger.warning("Invalid TENANT_API_KEYS_JSON configuration: %s", exc)
        return {}

    if not isinstance(parsed, dict):
        logger.warning("TENANT_API_KEYS_JSON must be a JSON object.")
        return {}

    normalized: Dict[str, Dict[str, Any]] = {}
    for key, value in parsed.items():
        if not isinstance(key, str) or not key.strip():
            continue
        if isinstance(value, str):
            tenant_id = _validate_tenant_id(value)
            if tenant_id is None:
                continue
            normalized[key.strip()] = {
                "tenant_id": tenant_id,
                "role": "operator",
                "scopes": ("read", "write"),
                "actor_sub": f"api-key:{tenant_id}",
            }
        elif isinstance(value, dict):
            tenant_id = _validate_tenant_id(value.get("tenant_id"))
            if tenant_id is None:
                continue
            role = str(value.get("role") or "operator").strip() or "operator"
            scopes = _normalize_scopes(value.get("scopes"), role)
            actor_sub = str(value.get("actor_sub") or f"api-key:{tenant_id}").strip()
            normalized[key.strip()] = {
                "tenant_id": tenant_id,
                "role": role,
                "scopes": scopes,
                "actor_sub": actor_sub or f"api-key:{tenant_id}",
            }
    return normalized


def verify_tenant_api_key(
    presented_key: str,
    raw_json: Optional[str] = None,
) -> Optional[TenantContext]:
    """Verify a presented API key in constant time across TENANT_API_KEYS_JSON."""
    candidate = str(presented_key or "").strip()
    if not candidate:
        return None
    config_text = _get_api_keys_json() if raw_json is None else raw_json
    key_map = _parse_api_keys_config(config_text)
    if not key_map:
        return None

    candidate_bytes = candidate.encode("utf-8")
    matched_meta: Optional[Dict[str, Any]] = None
    # Scan all configured keys without early return to avoid timing side channels.
    for configured_key, meta in key_map.items():
        if hmac.compare_digest(candidate_bytes, configured_key.encode("utf-8")):
            matched_meta = meta

    if matched_meta is None:
        return None

    key_digest = hashlib.sha256(candidate_bytes).hexdigest()[:16]
    return TenantContext(
        tenant_id=str(matched_meta["tenant_id"]),
        actor_sub=str(matched_meta["actor_sub"]),
        role=str(matched_meta["role"]),
        scopes=tuple(matched_meta["scopes"]),
        auth_method="api_key",
        token_jti=key_digest,
    )


def _get_header_ci(headers: Mapping[str, str], target: str) -> Optional[str]:
    """Return the first header value matching target case-insensitively."""
    lower_target = target.lower()
    for k, v in headers.items():
        if k.lower() == lower_target:
            return v
    return None


def resolve_tenant_context_from_headers(headers: Mapping[str, str]) -> TenantContext:
    """Resolve and strictly verify TenantContext from HTTP Authorization/X-API-Key headers."""
    auth_header = _get_header_ci(headers, "authorization")
    api_key_header = _get_header_ci(headers, "x-api-key")

    if auth_header is None and api_key_header is None:
        if _is_auth_required():
            raise _unauthorized("Authentication credentials required.")
        return _default_dev_context()

    auth_ctx: Optional[TenantContext] = None
    if auth_header is not None:
        stripped = auth_header.strip()
        if not stripped:
            raise _unauthorized("Empty Authorization header.")
        parts = stripped.split(None, 1)
        if len(parts) != 2 or parts[0].lower() != "bearer":
            raise _unauthorized("Authorization header must use Bearer scheme.")
        bearer_token = parts[1].strip()
        if not bearer_token or any(ch.isspace() for ch in bearer_token):
            raise _unauthorized("Malformed Bearer token.")

        api_key_match = verify_tenant_api_key(bearer_token)
        if api_key_match is not None:
            auth_ctx = api_key_match
        elif bearer_token.count(".") == 2:
            auth_ctx = decode_and_verify_jwt_hs256(bearer_token)
        else:
            raise _unauthorized("Invalid or unrecognized bearer credential.")

    api_key_ctx: Optional[TenantContext] = None
    if api_key_header is not None:
        cleaned_key = api_key_header.strip()
        if not cleaned_key:
            raise _unauthorized("Empty X-API-Key header.")
        api_key_ctx = verify_tenant_api_key(cleaned_key)
        if api_key_ctx is None:
            raise _unauthorized("Invalid or unrecognized API key.")

    if auth_ctx is not None and api_key_ctx is not None:
        if auth_ctx.tenant_id != api_key_ctx.tenant_id:
            raise _unauthorized("Conflicting tenant credentials in request headers.")
        return auth_ctx
    return auth_ctx or api_key_ctx or _default_dev_context()


def get_tenant_context(request: Request) -> TenantContext:
    """FastAPI dependency returning the verified TenantContext for the current request."""
    cached = getattr(request.state, "tenant_context", None)
    if isinstance(cached, TenantContext):
        return cached
    ctx = resolve_tenant_context_from_headers(request.headers)
    request.state.tenant_context = ctx
    return ctx


def require_scopes(*required_scopes: str) -> Callable[..., Any]:
    """Build a FastAPI dependency requiring all listed authorization scopes."""
    normalized_required = tuple(s.strip() for s in required_scopes if s.strip())

    async def _dependency(
        tenant_ctx: TenantContext = Depends(get_tenant_context),
    ) -> TenantContext:
        """Enforce required scopes against the verified request TenantContext."""
        missing = [scope for scope in normalized_required if not tenant_ctx.has_scope(scope)]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing required scope(s): {', '.join(missing)}",
            )
        return tenant_ctx

    return _dependency


class TenantAuthMiddleware:
    """Pure ASGI middleware verifying HTTP tenant auth without intercepting WebSockets."""

    def __init__(self, app: Any) -> None:
        """Wrap an ASGI application with tenant context resolution and enforcement."""
        self.app = app

    async def __call__(self, scope: Dict[str, Any], receive: Any, send: Any) -> None:
        """Attach verified TenantContext to HTTP requests; skip WS, OPTIONS, and health."""
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        method = str(scope.get("method", "")).upper()
        path = str(scope.get("path", ""))
        if method == "OPTIONS" or path in _PUBLIC_HTTP_PATHS:
            state = scope.setdefault("state", {})
            state.setdefault("tenant_context", _default_dev_context())
            await self.app(scope, receive, send)
            return

        headers: Dict[str, str] = {}
        for raw_name, raw_val in scope.get("headers") or ():
            headers[raw_name.decode("latin-1")] = raw_val.decode("latin-1")

        try:
            ctx = resolve_tenant_context_from_headers(headers)
        except HTTPException as exc:
            response = JSONResponse(
                status_code=exc.status_code,
                content={"detail": exc.detail},
                headers=exc.headers or None,
            )
            await response(scope, receive, send)
            return

        state = scope.setdefault("state", {})
        state["tenant_context"] = ctx
        await self.app(scope, receive, send)


async def record_mcp_audit_event(
    *,
    tenant_id: str,
    tool_name: str,
    actor_sub: str = "anonymous",
    mcp_client_id: Optional[str] = None,
    token_jti: Optional[str] = None,
    args_payload: Optional[Any] = None,
    args_sha256: Optional[str] = None,
    elicitation_id: Optional[str] = None,
    decision_outcome: str = "allowed",
    latency_ms: Optional[float] = None,
) -> bool:
    """Append an audit event to pulse.mcp_audit_log when DB pool is active."""
    try:
        get_pool()
    except RuntimeError:
        logger.debug(
            "Skipping MCP audit log write (DB pool inactive): tenant=%s tool=%s outcome=%s",
            tenant_id,
            tool_name,
            decision_outcome,
        )
        return False

    resolved_sha = args_sha256
    if not resolved_sha:
        canonical = json.dumps(args_payload if args_payload is not None else {}, sort_keys=True, default=str)
        resolved_sha = hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    try:
        table = qualify_table("mcp_audit_log")
        async with acquire_connection() as conn:
            await conn.execute("SELECT set_config('app.tenant_id', $1, true)", tenant_id)
            await conn.execute(
                f"""
                INSERT INTO {table} (
                    tenant_id, mcp_client_id, actor_sub, token_jti,
                    tool_name, args_sha256, elicitation_id, decision_outcome, latency_ms
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                """,
                tenant_id,
                mcp_client_id,
                actor_sub,
                token_jti,
                tool_name,
                resolved_sha,
                elicitation_id,
                decision_outcome,
                latency_ms,
            )
        return True
    except Exception as exc:
        logger.warning(
            "Failed writing MCP audit event for tenant=%s tool=%s: %s",
            tenant_id,
            tool_name,
            exc,
        )
        return False
