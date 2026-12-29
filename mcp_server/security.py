"""Security, auth, rate-limiting, MRTR confirmation, and audit helpers for Enterprise MCP.

Design constraints:
  - Strictly decoupled from ``engine.simulator``, ``engine.world``, and legacy ``FastMCP``.
  - Enforces RFC 9728 protected-resource metadata without Dynamic Client Registration (DCR).
  - Blocks token passthrough headers and cross-tenant tool argument injection.
  - Provides stateless HMAC-SHA256 MRTR approval tokens bound to tenant, tool, args, and expiry.
  - Strips PII and prompt-injection delimiters, caps response summaries (< 2 KB), and records
    structured audit metadata into an in-memory ring buffer with an optional DB writer hook.
"""

from __future__ import annotations

import base64
import binascii
import collections
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Deque, Dict, List, Mapping, Optional, Sequence, Tuple

from pydantic import BaseModel, ConfigDict, Field

from engine.shared.config import settings

DEFAULT_ROW_CAP = 25
DEFAULT_SUMMARY_MAX_BYTES = 2048
_TENANT_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_TRUTHY_VALUES = frozenset({"1", "true", "yes", "on"})
_EPHEMERAL_MRTR_SECRET: bytes = secrets.token_bytes(32)

PASSTHROUGH_TOKEN_HEADERS: frozenset[str] = frozenset(
    {
        "x-external-token",
        "x-forwarded-access-token",
        "x-upstream-token",
        "x-proxy-authorization",
        "x-id-token",
        "x-oauth-token",
        "x-access-token",
    }
)

PII_STRIP_KEYS: frozenset[str] = frozenset(
    {
        "customer_note",
        "address_landmark",
        "phone",
        "email",
        "street_address",
        "customer_name",
        "rider_name",
        "delivery_instructions",
    }
)

_TENANT_ARG_KEYS: frozenset[str] = frozenset({"tenant_id", "tenantid"})

_PROMPT_INJECTION_TAG_RE = re.compile(
    r"</?(?:operator_question|telemetry_context_json|system_instruction|system|assistant)(?:\s[^>]*)?>"
    r"|<\|(?:im_start|im_end|endoftext)\|>",
    flags=re.IGNORECASE,
)


class McpSecurityError(Exception):
    """Raised when an MCP security invariant is violated."""

    status_code: int = 403

    def __init__(self, message: str, *, status_code: int = 403) -> None:
        """Initialize the security error with an HTTP-aligned status code."""
        super().__init__(message)
        self.status_code = status_code


class McpAuthError(McpSecurityError):
    """Raised when MCP authentication fails or token passthrough is attempted."""

    status_code: int = 401

    def __init__(self, message: str) -> None:
        """Initialize an HTTP 401 authentication error."""
        super().__init__(message, status_code=401)


class McpRateLimitError(McpSecurityError):
    """Raised when a tenant exceeds its MCP token-bucket quota."""

    status_code: int = 429

    def __init__(self, message: str = "Rate limit exceeded for tenant MCP method.") -> None:
        """Initialize an HTTP 429 rate-limit error."""
        super().__init__(message, status_code=429)


class McpPrincipal(BaseModel):
    """Verified identity principal for an enterprise MCP request."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    tenant_id: str = Field(min_length=1, max_length=64)
    sub: str = Field(default="anonymous", min_length=1)
    jti: Optional[str] = None
    client_id: Optional[str] = None
    scopes: Tuple[str, ...] = ("mcp:read",)
    auth_method: str = "anonymous_dev"

    def has_scope(self, scope: str) -> bool:
        """Return True when the principal grants the requested scope or wildcard."""
        return scope in self.scopes or "*" in self.scopes


def _env_or_setting(name: str, default: Any = None) -> Any:
    """Read configuration from ``os.environ`` first, falling back to ``settings``."""
    if name in os.environ:
        return os.environ.get(name)
    return getattr(settings, name, default)


def is_auth_required() -> bool:
    """Return True when ``AUTH_REQUIRED`` is truthy in environment or settings."""
    raw = _env_or_setting("AUTH_REQUIRED", False)
    if isinstance(raw, bool):
        return raw
    return str(raw or "").strip().lower() in _TRUTHY_VALUES


def get_default_tenant_id() -> str:
    """Return the validated default tenant ID for local unauthenticated dev mode."""
    raw = str(_env_or_setting("DEFAULT_TENANT_ID", "default") or "default").strip()
    return raw if _TENANT_ID_PATTERN.fullmatch(raw) else "default"


def build_dev_principal(*, client_id: Optional[str] = None) -> McpPrincipal:
    """Construct a local development principal when ``AUTH_REQUIRED`` is disabled."""
    return McpPrincipal(
        tenant_id=get_default_tenant_id(),
        sub="anonymous",
        jti=None,
        client_id=client_id,
        scopes=("mcp:read", "mcp:write", "mcp:sandbox"),
        auth_method="anonymous_dev",
    )


def _get_header_ci(headers: Mapping[str, Any], target: str) -> Optional[str]:
    """Return the first header value matching ``target`` case-insensitively."""
    lower_target = target.lower()
    for key, value in headers.items():
        if str(key).lower() == lower_target:
            return str(value)
    return None


def _reject_passthrough_headers(headers: Mapping[str, Any]) -> None:
    """Reject forbidden upstream/external token passthrough headers."""
    for key, value in headers.items():
        lower_key = str(key).strip().lower()
        if lower_key in PASSTHROUGH_TOKEN_HEADERS and value is not None:
            raise McpAuthError(
                f"Token passthrough header '{key}' is prohibited on Enterprise MCP."
            )


def _validate_tenant_id(raw: Any) -> Optional[str]:
    """Validate and normalize a tenant identifier."""
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned or not _TENANT_ID_PATTERN.fullmatch(cleaned):
        return None
    return cleaned


def _b64url_encode(data: bytes) -> str:
    """Encode raw bytes to unpadded base64url ASCII text."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    """Strictly decode an ASCII base64url segment."""
    if not segment:
        raise ValueError("Empty base64url segment.")
    try:
        raw_ascii = segment.encode("ascii")
    except UnicodeEncodeError as exc:
        raise ValueError("Non-ASCII character in base64url segment.") from exc
    padded = raw_ascii + b"=" * (-len(raw_ascii) % 4)
    try:
        return base64.urlsafe_b64decode(padded)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Malformed base64url encoding.") from exc


def _normalize_scopes(raw_scopes: Any, role: str = "operator") -> Tuple[str, ...]:
    """Normalize JWT/API-key scopes from a list or whitespace/comma-separated string."""
    if isinstance(raw_scopes, str):
        parts = [item.strip() for item in raw_scopes.replace(",", " ").split() if item.strip()]
        return tuple(dict.fromkeys(parts)) if parts else ("mcp:read",)
    if isinstance(raw_scopes, Sequence) and not isinstance(raw_scopes, (bytes, bytearray)):
        parts = [str(item).strip() for item in raw_scopes if str(item).strip()]
        if parts:
            return tuple(dict.fromkeys(parts))
    if role.lower() in ("viewer", "readonly", "read_only"):
        return ("mcp:read",)
    return ("mcp:read", "mcp:write")


def _parse_api_keys_config(raw_json: Optional[str]) -> Dict[str, Dict[str, Any]]:
    """Parse ``TENANT_API_KEYS_JSON`` into a normalized API-key metadata mapping."""
    if not raw_json or not str(raw_json).strip():
        return {}
    try:
        parsed = json.loads(str(raw_json))
    except json.JSONDecodeError:
        return {}
    if not isinstance(parsed, dict):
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
                "sub": f"api-key:{tenant_id}",
                "scopes": ("mcp:read", "mcp:write"),
                "client_id": f"api-key:{tenant_id}",
            }
        elif isinstance(value, dict):
            tenant_id = _validate_tenant_id(value.get("tenant_id"))
            if tenant_id is None:
                continue
            role = str(value.get("role") or "operator").strip() or "operator"
            scopes = _normalize_scopes(value.get("scopes"), role)
            sub = str(value.get("actor_sub") or value.get("sub") or f"api-key:{tenant_id}").strip()
            client_id = str(value.get("client_id") or f"api-key:{tenant_id}").strip()
            normalized[key.strip()] = {
                "tenant_id": tenant_id,
                "sub": sub or f"api-key:{tenant_id}",
                "scopes": scopes,
                "client_id": client_id or None,
            }
    return normalized


def _verify_api_key(
    presented_key: str,
    *,
    api_keys_json: Optional[str] = None,
    client_id_header: Optional[str] = None,
) -> Optional[McpPrincipal]:
    """Verify an API key using a full constant-time scan without early return."""
    candidate = str(presented_key or "").strip()
    if not candidate:
        return None
    config_text = (
        str(_env_or_setting("TENANT_API_KEYS_JSON", "") or "")
        if api_keys_json is None
        else api_keys_json
    )
    key_map = _parse_api_keys_config(config_text)
    if not key_map:
        return None

    candidate_bytes = candidate.encode("utf-8")
    matched: Optional[Dict[str, Any]] = None
    for configured_key, meta in key_map.items():
        if hmac.compare_digest(candidate_bytes, configured_key.encode("utf-8")):
            matched = meta

    if matched is None:
        return None

    key_jti = hashlib.sha256(candidate_bytes).hexdigest()[:16]
    return McpPrincipal(
        tenant_id=str(matched["tenant_id"]),
        sub=str(matched["sub"]),
        jti=key_jti,
        client_id=client_id_header or matched.get("client_id"),
        scopes=tuple(matched["scopes"]),
        auth_method="api_key",
    )


def _audience_matches(claim_aud: Any, expected: str) -> bool:
    """Return True if JWT ``aud`` claim matches ``expected`` (string or list)."""
    target = expected.strip().rstrip("/")
    if isinstance(claim_aud, str):
        return hmac.compare_digest(claim_aud.strip().rstrip("/"), target)
    if isinstance(claim_aud, list):
        return any(
            isinstance(item, str) and hmac.compare_digest(item.strip().rstrip("/"), target)
            for item in claim_aud
        )
    return False


def _verify_jwt_hs256(
    token: str,
    *,
    jwt_secret: Optional[str] = None,
    expected_audience: Optional[str] = None,
    client_id_header: Optional[str] = None,
) -> McpPrincipal:
    """Verify an HS256 JWT (plus optional RFC 8707 ``aud`` check) into an ``McpPrincipal``."""
    secret = (
        str(_env_or_setting("SUPABASE_JWT_SECRET", "") or "").strip()
        if jwt_secret is None
        else str(jwt_secret).strip()
    )
    if not secret:
        raise McpAuthError("SUPABASE_JWT_SECRET is not configured.")

    parts = token.split(".")
    if len(parts) != 3 or any(not p for p in parts):
        raise McpAuthError("Malformed JWT token.")

    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        actual_sig = _b64url_decode(sig_b64)
    except Exception as exc:
        raise McpAuthError("Malformed JWT encoding or JSON payload.") from exc

    if not isinstance(header, dict) or not isinstance(payload, dict):
        raise McpAuthError("Malformed JWT header or payload object.")
    if header.get("alg") != "HS256":
        raise McpAuthError("Unsupported JWT signing algorithm.")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    if not hmac.compare_digest(actual_sig, expected_sig):
        raise McpAuthError("Invalid JWT signature.")

    now = time.time()
    exp = payload.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)):
        raise McpAuthError("JWT missing valid exp claim.")
    if float(exp) <= now:
        raise McpAuthError("JWT token has expired.")

    nbf = payload.get("nbf")
    if nbf is not None:
        if isinstance(nbf, bool) or not isinstance(nbf, (int, float)):
            raise McpAuthError("JWT has invalid nbf claim.")
        if float(nbf) > now:
            raise McpAuthError("JWT token is not yet valid.")

    aud_target = (
        expected_audience
        if expected_audience is not None
        else str(os.environ.get("MCP_EXPECTED_AUDIENCE", "") or "").strip()
    )
    if aud_target and not _audience_matches(payload.get("aud"), aud_target):
        raise McpAuthError(f"JWT audience does not match required resource '{aud_target}'.")

    app_metadata = payload.get("app_metadata")
    raw_tenant = (
        payload.get("tenant_id")
        or payload.get("org_id")
        or (app_metadata.get("tenant_id") if isinstance(app_metadata, dict) else None)
    )
    tenant_id = _validate_tenant_id(raw_tenant)
    if tenant_id is None:
        raise McpAuthError("JWT missing valid tenant_id claim.")

    meta_role = app_metadata.get("role") if isinstance(app_metadata, dict) else None
    role = str(payload.get("role") or meta_role or "operator").strip() or "operator"
    raw_scopes = (
        payload.get("scopes") if payload.get("scopes") is not None else payload.get("scope")
    )
    if raw_scopes is None and isinstance(app_metadata, dict):
        raw_scopes = app_metadata.get("scopes")
    scopes = _normalize_scopes(raw_scopes, role)

    sub = str(payload.get("sub") or "jwt-user").strip() or "jwt-user"
    raw_jti = payload.get("jti")
    jti = str(raw_jti).strip() if raw_jti else None
    client_id = (
        str(
            payload.get("client_id")
            or payload.get("azp")
            or payload.get("cid")
            or client_id_header
            or ""
        ).strip()
        or None
    )

    return McpPrincipal(
        tenant_id=tenant_id,
        sub=sub,
        jti=jti,
        client_id=client_id,
        scopes=scopes,
        auth_method="jwt_hs256",
    )


def verify_mcp_auth_headers(
    headers: Mapping[str, Any],
    *,
    jwt_secret: Optional[str] = None,
    api_keys_json: Optional[str] = None,
    expected_audience: Optional[str] = None,
    auth_required: bool = True,
) -> McpPrincipal:
    """Authenticate MCP HTTP headers via HS256 JWT or constant-time API key.

    Rejects token passthrough headers, missing/forged/expired tokens, and
    conflicting tenant credentials with ``McpAuthError``.
    """
    _reject_passthrough_headers(headers)

    auth_header = _get_header_ci(headers, "authorization")
    api_key_header = _get_header_ci(headers, "x-api-key")
    client_id_header = (
        _get_header_ci(headers, "mcp-client-id") or _get_header_ci(headers, "x-client-id")
    )
    if client_id_header is not None:
        client_id_header = client_id_header.strip() or None

    if auth_header is None and api_key_header is None:
        if auth_required:
            raise McpAuthError("Authentication credentials required.")
        return build_dev_principal(client_id=client_id_header)

    bearer_principal: Optional[McpPrincipal] = None
    if auth_header is not None:
        stripped = auth_header.strip()
        if not stripped:
            raise McpAuthError("Empty Authorization header.")
        parts = stripped.split(None, 1)
        if len(parts) != 2 or parts[0].lower() != "bearer":
            raise McpAuthError("Authorization header must use Bearer scheme.")
        token = parts[1].strip()
        if not token or any(ch.isspace() for ch in token):
            raise McpAuthError("Malformed Bearer token.")

        api_match = _verify_api_key(
            token,
            api_keys_json=api_keys_json,
            client_id_header=client_id_header,
        )
        if api_match is not None:
            bearer_principal = api_match
        elif token.count(".") == 2:
            bearer_principal = _verify_jwt_hs256(
                token,
                jwt_secret=jwt_secret,
                expected_audience=expected_audience,
                client_id_header=client_id_header,
            )
        else:
            raise McpAuthError("Invalid or unrecognized bearer credential.")

    api_key_principal: Optional[McpPrincipal] = None
    if api_key_header is not None:
        cleaned_key = api_key_header.strip()
        if not cleaned_key:
            raise McpAuthError("Empty X-API-Key header.")
        api_key_principal = _verify_api_key(
            cleaned_key,
            api_keys_json=api_keys_json,
            client_id_header=client_id_header,
        )
        if api_key_principal is None:
            raise McpAuthError("Invalid or unrecognized API key.")

    if bearer_principal is not None and api_key_principal is not None:
        if bearer_principal.tenant_id != api_key_principal.tenant_id:
            raise McpAuthError("Conflicting tenant credentials in request headers.")
        return bearer_principal

    return bearer_principal or api_key_principal or build_dev_principal(client_id=client_id_header)


def assert_no_tenant_arg_override(
    args: Optional[Mapping[str, Any]],
    principal: McpPrincipal,
) -> Dict[str, Any]:
    """Reject tool argument ``tenant_id`` overrides and strip tenant keys before execution."""
    if not args:
        return {}
    cleaned: Dict[str, Any] = {}
    for key, value in args.items():
        if str(key).strip().lower() in _TENANT_ARG_KEYS:
            if not isinstance(value, str) or value.strip() != principal.tenant_id:
                raise McpSecurityError(
                    f"Tool argument '{key}' cannot override authenticated tenant_id "
                    f"'{principal.tenant_id}'."
                )
            continue
        cleaned[str(key)] = value
    return cleaned


def build_protected_resource_metadata(
    resource_url: str,
    *,
    authorization_servers: Optional[Sequence[str]] = None,
    scopes_supported: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    """Build RFC 9728 OAuth 2.1 Protected Resource Metadata without DCR endpoints."""
    normalized_resource = resource_url.strip().rstrip("/")
    if authorization_servers is not None:
        auth_servers = [s.strip().rstrip("/") for s in authorization_servers if s and s.strip()]
    else:
        supabase_url = str(_env_or_setting("SUPABASE_URL", "") or "").strip().rstrip("/")
        auth_servers = (
            [f"{supabase_url}/auth/v1"]
            if supabase_url
            else ["https://auth.rapidflow.local"]
        )

    scopes = list(scopes_supported) if scopes_supported is not None else [
        "mcp:read",
        "mcp:write",
        "mcp:sandbox",
    ]
    return {
        "resource": normalized_resource,
        "resource_name": "Rapid Flow Enterprise MCP",
        "authorization_servers": auth_servers,
        "bearer_methods_supported": ["header"],
        "scopes_supported": scopes,
        "client_id_metadata_document_supported": True,
    }


def _extract_tool_schema_for_hash(tool_def: Mapping[str, Any]) -> Any:
    """Extract JSON-serializable schema representation for manifest hashing."""
    input_model = tool_def.get("input_model")
    if input_model is not None and hasattr(input_model, "model_json_schema"):
        return input_model.model_json_schema()
    return tool_def.get("input_schema", {})


def compute_tool_manifest_sha256(tool_defs: Sequence[Mapping[str, Any]]) -> str:
    """Compute a deterministic SHA-256 digest over the registered MCP tool manifest."""
    entries: List[Dict[str, Any]] = []
    for td in tool_defs:
        entries.append(
            {
                "name": str(td.get("name", "")),
                "title": str(td.get("title", "")),
                "description": str(td.get("description", "")),
                "wave": int(td.get("wave", 1)),
                "annotations": dict(td.get("annotations") or {}),
                "input_schema": _extract_tool_schema_for_hash(td),
            }
        )
    entries.sort(key=lambda item: item["name"])
    canonical = json.dumps(entries, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def verify_manifest_pin(expected_sha: str, actual_sha: str) -> bool:
    """Compare expected and actual manifest SHA-256 digests in constant time."""
    exp = str(expected_sha or "").strip().lower()
    act = str(actual_sha or "").strip().lower()
    if not exp or not act:
        return False
    return hmac.compare_digest(exp, act)


class TenantTokenBucket:
    """Thread-safe token-bucket rate limiter keyed on ``(tenant_id, mcp_method, mcp_name)``."""

    def __init__(
        self,
        *,
        rate_per_sec: float = 10.0,
        capacity: float = 30.0,
        time_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        """Initialize refill rate, burst capacity, and monotonic clock source."""
        if rate_per_sec <= 0.0 or capacity <= 0.0:
            raise ValueError("rate_per_sec and capacity must be positive.")
        self._rate = float(rate_per_sec)
        self._capacity = float(capacity)
        self._time_fn = time_fn
        self._lock = threading.Lock()
        self._buckets: Dict[Tuple[str, str, str], Tuple[float, float]] = {}

    def allow(
        self,
        tenant_id: str,
        mcp_method: str,
        mcp_name: str = "",
        *,
        tokens: float = 1.0,
    ) -> bool:
        """Consume ``tokens`` from the keyed bucket; return False when exhausted."""
        key = (str(tenant_id), str(mcp_method), str(mcp_name))
        now = self._time_fn()
        with self._lock:
            avail, last_ts = self._buckets.get(key, (self._capacity, now))
            elapsed = max(0.0, now - last_ts)
            avail = min(self._capacity, avail + elapsed * self._rate)
            if avail < tokens:
                self._buckets[key] = (avail, now)
                return False
            self._buckets[key] = (avail - tokens, now)
            return True

    def check_or_raise(
        self,
        tenant_id: str,
        mcp_method: str,
        mcp_name: str = "",
        *,
        tokens: float = 1.0,
    ) -> None:
        """Consume ``tokens`` or raise ``McpRateLimitError`` (HTTP 429)."""
        if not self.allow(tenant_id, mcp_method, mcp_name, tokens=tokens):
            raise McpRateLimitError(
                f"Rate limit exceeded for tenant='{tenant_id}' method='{mcp_method}' name='{mcp_name}'."
            )

    def reset(self) -> None:
        """Clear all token-bucket state."""
        with self._lock:
            self._buckets.clear()


def canonical_args_sha256(args: Optional[Mapping[str, Any]]) -> str:
    """Compute canonical SHA-256 of tool arguments excluding ``approval_token``."""
    filtered: Dict[str, Any] = {}
    for key, value in (args or {}).items():
        if key == "approval_token":
            continue
        if value is not None:
            filtered[str(key)] = value
    canonical = json.dumps(filtered, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _resolve_mrtr_secret(secret: Optional[str]) -> bytes:
    """Resolve the HMAC secret for stateless MRTR confirmation tokens."""
    if secret is not None and str(secret).strip():
        return str(secret).strip().encode("utf-8")
    env_mrtr = str(os.environ.get("MCP_MRTR_SECRET", "") or "").strip()
    if env_mrtr:
        return env_mrtr.encode("utf-8")
    jwt_secret = str(_env_or_setting("SUPABASE_JWT_SECRET", "") or "").strip()
    if jwt_secret:
        return jwt_secret.encode("utf-8")
    return _EPHEMERAL_MRTR_SECRET


def issue_mrtr_approval_token(
    principal: McpPrincipal,
    tool_name: str,
    args: Mapping[str, Any],
    *,
    secret: Optional[str] = None,
    ttl_sec: int = 300,
) -> str:
    """Issue a stateless HMAC-SHA256 MRTR approval token bound to tenant, tool, args, and expiry."""
    now = int(time.time())
    exp = now + max(1, int(ttl_sec))
    payload = {
        "v": 1,
        "tenant_id": principal.tenant_id,
        "sub": principal.sub,
        "tool_name": str(tool_name),
        "args_sha256": canonical_args_sha256(args),
        "jti": secrets.token_hex(8),
        "iat": now,
        "exp": exp,
    }
    payload_b64 = _b64url_encode(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    )
    sig = hmac.new(
        _resolve_mrtr_secret(secret),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_mrtr_approval_token(
    token: str,
    principal: McpPrincipal,
    tool_name: str,
    args: Mapping[str, Any],
    *,
    secret: Optional[str] = None,
) -> bool:
    """Verify an HMAC-SHA256 MRTR confirmation token against principal, tool, args, and expiry."""
    if not token or not isinstance(token, str) or "." not in token:
        return False
    parts = token.strip().split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return False
    payload_b64, sig_b64 = parts
    try:
        actual_sig = _b64url_decode(sig_b64)
        expected_sig = hmac.new(
            _resolve_mrtr_secret(secret),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        if not hmac.compare_digest(actual_sig, expected_sig):
            return False
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        return False

    if not isinstance(payload, dict) or payload.get("v") != 1:
        return False
    exp = payload.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)) or float(exp) <= time.time():
        return False
    if not hmac.compare_digest(str(payload.get("tenant_id", "")), principal.tenant_id):
        return False
    if not hmac.compare_digest(str(payload.get("tool_name", "")), str(tool_name)):
        return False
    expected_args_sha = canonical_args_sha256(args)
    return hmac.compare_digest(str(payload.get("args_sha256", "")), expected_args_sha)


def sanitize_text(text: str, *, max_len: int = 512) -> str:
    """Strip prompt-injection delimiter tags and control characters from text."""
    cleaned = _PROMPT_INJECTION_TAG_RE.sub("", str(text))
    cleaned = cleaned.replace("\x00", "").strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len]
    return cleaned


def sanitize_mcp_payload(obj: Any) -> Any:
    """Recursively strip PII keys and prompt-injection delimiters from MCP payloads."""
    if isinstance(obj, Mapping):
        sanitized: Dict[str, Any] = {}
        for key, value in obj.items():
            if str(key).strip().lower() in PII_STRIP_KEYS:
                continue
            sanitized[str(key)] = sanitize_mcp_payload(value)
        return sanitized
    if isinstance(obj, list):
        return [sanitize_mcp_payload(item) for item in obj]
    if isinstance(obj, tuple):
        return [sanitize_mcp_payload(item) for item in obj]
    if isinstance(obj, str):
        return sanitize_text(obj, max_len=2048)
    return obj


def _json_byte_len(obj: Any) -> int:
    """Return the UTF-8 byte length of compact serialized JSON."""
    return len(json.dumps(obj, separators=(",", ":"), default=str).encode("utf-8"))


def enforce_summary_size_cap(
    summary_dict: Mapping[str, Any],
    max_bytes: int = DEFAULT_SUMMARY_MAX_BYTES,
) -> Dict[str, Any]:
    """Ensure a JSON summary dictionary serializes within ``max_bytes``."""
    data: Dict[str, Any] = dict(sanitize_mcp_payload(summary_dict))
    raw_bytes = _json_byte_len(data)
    if raw_bytes <= max_bytes:
        return data

    # Step 1: Trim list fields progressively from largest list first.
    digest = hashlib.sha256(
        json.dumps(data, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    ).hexdigest()
    data["truncated"] = True
    data["original_bytes"] = raw_bytes

    list_keys = sorted(
        (k for k, v in data.items() if isinstance(v, list)),
        key=lambda k: len(data[k]),
        reverse=True,
    )
    for key in list_keys:
        while isinstance(data.get(key), list) and data[key] and _json_byte_len(data) > max_bytes:
            data[key] = data[key][:-1]
        if _json_byte_len(data) <= max_bytes:
            return data

    # Step 2: Shorten verbose string fields.
    for key in list(data.keys()):
        if isinstance(data[key], str) and len(data[key]) > 96 and _json_byte_len(data) > max_bytes:
            data[key] = data[key][:93] + "..."
        if _json_byte_len(data) <= max_bytes:
            return data

    # Step 3: Minimal guaranteed-bounded envelope.
    compact: Dict[str, Any] = {
        "truncated": True,
        "original_bytes": raw_bytes,
        "sha256": digest,
    }
    for key in ("status", "taskId", "read_only", "provenance"):
        if key in data:
            candidate = dict(compact)
            candidate[key] = data[key]
            if _json_byte_len(candidate) <= max_bytes:
                compact = candidate
    return compact


class McpAuditRecorder:
    """Thread-safe in-memory ring buffer for MCP audit events with optional DB writer hook."""

    def __init__(
        self,
        *,
        max_events: int = 500,
        db_writer: Optional[Callable[[Dict[str, Any]], Any]] = None,
    ) -> None:
        """Initialize the ring buffer capacity and optional ``pulse.mcp_audit_log`` writer."""
        self._events: Deque[Dict[str, Any]] = collections.deque(maxlen=max(1, int(max_events)))
        self._lock = threading.Lock()
        self._db_writer = db_writer

    def set_db_writer(self, writer: Optional[Callable[[Dict[str, Any]], Any]]) -> None:
        """Attach or detach an optional persistence callback for audit rows."""
        self._db_writer = writer

    def record(
        self,
        *,
        tenant_id: str,
        tool_name: str,
        decision_outcome: str = "allowed",
        actor_sub: str = "anonymous",
        mcp_client_id: Optional[str] = None,
        token_jti: Optional[str] = None,
        args: Optional[Mapping[str, Any]] = None,
        args_sha256: Optional[str] = None,
        elicitation_id: Optional[str] = None,
        latency_ms: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Record a sanitized MCP audit event and invoke the optional DB hook."""
        event: Dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "mcp_client_id": mcp_client_id,
            "actor_sub": str(actor_sub),
            "token_jti": token_jti,
            "tool_name": str(tool_name),
            "args_sha256": args_sha256 or canonical_args_sha256(args),
            "elicitation_id": elicitation_id,
            "decision_outcome": str(decision_outcome),
            "latency_ms": round(float(latency_ms), 2) if latency_ms is not None else None,
            "recorded_at": datetime.now(timezone.utc).isoformat(),
        }
        with self._lock:
            self._events.append(event)

        if self._db_writer is not None:
            try:
                self._db_writer(dict(event))
            except Exception:
                # Audit persistence must never break tool execution or leak tracebacks.
                pass
        return event

    def recent(
        self,
        *,
        tenant_id: Optional[str] = None,
        limit: int = DEFAULT_ROW_CAP,
    ) -> List[Dict[str, Any]]:
        """Return newest-first audit events optionally scoped to ``tenant_id``."""
        capped = max(1, min(DEFAULT_ROW_CAP, int(limit)))
        with self._lock:
            items = list(self._events)
        if tenant_id is not None:
            items = [item for item in items if item["tenant_id"] == tenant_id]
        items.reverse()
        return items[:capped]

    def summary(self, *, tenant_id: Optional[str] = None) -> Dict[str, Any]:
        """Compute a compact aggregate summary of recorded MCP audit outcomes."""
        with self._lock:
            items = list(self._events)
        if tenant_id is not None:
            items = [item for item in items if item["tenant_id"] == tenant_id]
        outcomes: Dict[str, int] = {}
        tools: Dict[str, int] = {}
        for item in items:
            outcome = str(item.get("decision_outcome", "unknown"))
            tool = str(item.get("tool_name", "unknown"))
            outcomes[outcome] = outcomes.get(outcome, 0) + 1
            tools[tool] = tools.get(tool, 0) + 1
        top_tools = sorted(tools.items(), key=lambda kv: kv[1], reverse=True)[:10]
        return {
            "read_only": True,
            "tenant_id": tenant_id or "all",
            "total_events": len(items),
            "outcomes": outcomes,
            "top_tools": [{"tool": k, "count": v} for k, v in top_tools],
        }

    def clear(self) -> None:
        """Clear all buffered in-memory audit events."""
        with self._lock:
            self._events.clear()


__all__ = [
    "DEFAULT_ROW_CAP",
    "DEFAULT_SUMMARY_MAX_BYTES",
    "PASSTHROUGH_TOKEN_HEADERS",
    "PII_STRIP_KEYS",
    "McpAuditRecorder",
    "McpAuthError",
    "McpPrincipal",
    "McpRateLimitError",
    "McpSecurityError",
    "TenantTokenBucket",
    "assert_no_tenant_arg_override",
    "build_dev_principal",
    "build_protected_resource_metadata",
    "canonical_args_sha256",
    "compute_tool_manifest_sha256",
    "enforce_summary_size_cap",
    "get_default_tenant_id",
    "is_auth_required",
    "issue_mrtr_approval_token",
    "sanitize_mcp_payload",
    "sanitize_text",
    "verify_manifest_pin",
    "verify_mcp_auth_headers",
    "verify_mrtr_approval_token",
]
