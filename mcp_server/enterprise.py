"""Enterprise MCP server (Port 8002) using MCP Python SDK v2.3.0+ ``MCPServer``.

Supports:
  - Stateless Streamable HTTP at ``/mcp`` (no trailing-slash ``307`` redirect).
  - HTTP metadata & health endpoints: ``GET /health``,
    ``GET /.well-known/oauth-protected-resource`` (RFC 9728, no DCR),
    and ``GET /discover`` (catalog with ``manifest_sha256``, ``ttlMs``, ``cacheScope``).
  - Stdio transport: ``python -m mcp_server.enterprise --transport stdio``.
  - Security middleware enforcing token-passthrough rejection, optional JWT/API-key auth,
    per-tenant token-bucket rate limiting (HTTP 429), and ``Mcp-Method`` / ``Mcp-Name`` headers.

Intentionally excludes legacy ``FastMCP`` and deprecated MCP primitives (Sampling, Roots, Logging),
and is NEVER mounted inside the Port 8000 gateway.
"""

from __future__ import annotations

import argparse
import functools
import inspect
import json
import os
import sys
import time
from typing import Any, Callable, Dict, Literal, Mapping, Optional, Sequence, Tuple
from urllib.parse import urlsplit

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from mcp_server.prompts import PROMPT_DEFINITIONS
from mcp_server.resources import RESOURCE_DEFINITIONS
from mcp_server.security import (
    McpAuthError,
    McpPrincipal,
    McpRateLimitError,
    McpSecurityError,
    TenantTokenBucket,
    assert_no_tenant_arg_override,
    build_dev_principal,
    build_protected_resource_metadata,
    compute_tool_manifest_sha256,
    is_auth_required,
    verify_manifest_pin,
    verify_mcp_auth_headers,
)
from mcp_server.ui_app import (
    ROI_SCORECARD_MIME,
    ROI_SCORECARD_URI,
    render_roi_scorecard_html,
)
from mcp_server.waves import (
    ENTERPRISE_TOOL_DEFINITIONS,
    audit_recorder,
    task_manager,
)

ENTERPRISE_SERVER_NAME = "rapid-flow-enterprise-mcp"
DEFAULT_ENTERPRISE_HOST = "127.0.0.1"
DEFAULT_ENTERPRISE_PORT = 8002
DEFAULT_ENTERPRISE_MCP_PATH = "/mcp"
MIN_SDK_VERSION = "2.3.0"
MANIFEST_CACHE_TTL_MS = 60_000
MANIFEST_CACHE_SCOPE = "public"
PROTOCOL_VERSION_DATE = "2026-07-28"

# Global default rate limiter (keyed on (tenant_id, mcp_method, mcp_name))
default_rate_limiter = TenantTokenBucket(rate_per_sec=10.0, capacity=30.0)


def _import_mcp_sdk() -> Tuple[type[Any], type[Any]]:
    """Import ``MCPServer`` and ``ToolAnnotations`` from MCP Python SDK v2.x."""
    mcp_server_cls = None
    last_err: Optional[Exception] = None
    for module_path in ("mcp.server.mcpserver", "mcp.server"):
        try:
            mod = __import__(module_path, fromlist=["MCPServer"])
            cand = getattr(mod, "MCPServer", None)
            if cand is not None:
                mcp_server_cls = cand
                break
        except ImportError as exc:
            last_err = exc

    if mcp_server_cls is None:
        raise ImportError(
            f"MCP Python SDK >= {MIN_SDK_VERSION} with MCPServer is required "
            f"(underlying error: {last_err})."
        ) from last_err

    from mcp.types import ToolAnnotations  # type: ignore[import-not-found]

    return mcp_server_cls, ToolAnnotations


def get_manifest_sha256(tool_defs: Optional[Sequence[Mapping[str, Any]]] = None) -> str:
    """Return the deterministic SHA-256 digest of the enterprise tool manifest."""
    return compute_tool_manifest_sha256(
        tool_defs if tool_defs is not None else ENTERPRISE_TOOL_DEFINITIONS
    )


def build_discover_payload(
    *,
    resource_url: str = f"http://{DEFAULT_ENTERPRISE_HOST}:{DEFAULT_ENTERPRISE_PORT}{DEFAULT_ENTERPRISE_MCP_PATH}",
    tool_defs: Optional[Sequence[Mapping[str, Any]]] = None,
    prompt_defs: Optional[Sequence[Mapping[str, Any]]] = None,
    resource_defs: Optional[Sequence[Mapping[str, Any]]] = None,
) -> Dict[str, Any]:
    """Build the ``/discover`` (``server/discover``) catalog with manifest pin metadata."""
    tools = tool_defs if tool_defs is not None else ENTERPRISE_TOOL_DEFINITIONS
    prompts = prompt_defs if prompt_defs is not None else PROMPT_DEFINITIONS
    resources = resource_defs if resource_defs is not None else RESOURCE_DEFINITIONS
    manifest_sha = compute_tool_manifest_sha256(tools)
    return {
        "server": ENTERPRISE_SERVER_NAME,
        "protocol_version": PROTOCOL_VERSION_DATE,
        "transport": "streamable_http_stateless",
        "endpoint": resource_url,
        "manifest_sha256": manifest_sha,
        "ttlMs": MANIFEST_CACHE_TTL_MS,
        "cacheScope": MANIFEST_CACHE_SCOPE,
        "ui_app": {
            "uri": ROI_SCORECARD_URI,
            "mime_type": ROI_SCORECARD_MIME,
        },
        "capabilities": {
            "tools": len(tools),
            "prompts": len(prompts),
            "resources": len(resources),
            "sampling": False,
            "roots": False,
            "logging": False,
            "dcr": False,
        },
        "tools": [
            {
                "name": td["name"],
                "title": td["title"],
                "wave": int(td.get("wave", 1)),
                "read_only_hint": bool((td.get("annotations") or {}).get("read_only_hint", False)),
                "destructive_hint": bool((td.get("annotations") or {}).get("destructive_hint", False)),
            }
            for td in tools
        ],
        "prompts": [pd["name"] for pd in prompts],
        "resources": [rd["uri"] for rd in resources],
    }


def _extract_jsonrpc_routing(body_bytes: bytes) -> Tuple[str, str, Dict[str, Any], Any]:
    """Extract ``(method, name, arguments, id)`` from a JSON-RPC request body."""
    if not body_bytes:
        return ("unknown", "", {}, None)
    try:
        parsed = json.loads(body_bytes.decode("utf-8"))
    except Exception:
        return ("invalid_json", "", {}, None)

    if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
        parsed = parsed[0]
    if not isinstance(parsed, dict):
        return ("unknown", "", {}, None)

    rpc_id = parsed.get("id")
    method = str(parsed.get("method") or "unknown").strip() or "unknown"
    params = parsed.get("params") if isinstance(parsed.get("params"), dict) else {}
    name = ""
    args: Dict[str, Any] = {}
    if method == "tools/call":
        name = str(params.get("name") or "")
        raw_args = params.get("arguments")
        if isinstance(raw_args, dict):
            args = raw_args
    elif method in ("prompts/get",):
        name = str(params.get("name") or "")
    elif method in ("resources/read",):
        name = str(params.get("uri") or "")
    return (method, name, args, rpc_id)


def _wrap_tool_with_audit(
    tool_name: str,
    fn: Callable[..., Any],
    *,
    principal_getter: Optional[Callable[[], Optional[McpPrincipal]]] = None,
) -> Callable[..., Any]:
    """Wrap a tool callable to record latency and outcomes in ``audit_recorder``."""
    from typing import get_type_hints

    sig = inspect.signature(fn)
    try:
        resolved_hints = get_type_hints(fn)
    except Exception:
        resolved_hints = dict(getattr(fn, "__annotations__", {}) or {})

    has_principal_kw = "principal" in sig.parameters
    public_params = []
    public_annotations: Dict[str, Any] = {}
    for name, param in sig.parameters.items():
        if name == "principal":
            continue
        ann = resolved_hints.get(name, param.annotation)
        public_params.append(param.replace(annotation=ann))
        if ann is not inspect.Parameter.empty:
            public_annotations[name] = ann
    return_ann = resolved_hints.get("return", sig.return_annotation)
    if return_ann is not inspect.Signature.empty:
        public_annotations["return"] = return_ann
    public_sig = sig.replace(parameters=public_params, return_annotation=return_ann)

    @functools.wraps(fn)
    def _wrapped(*args: Any, **kwargs: Any) -> Any:
        """Invoke tool function with optional active principal and audit capture."""
        started = time.perf_counter()
        principal = principal_getter() if principal_getter is not None else None
        active = principal if principal is not None else build_dev_principal()
        outcome = "allowed"
        try:
            call_kwargs = dict(kwargs)
            if has_principal_kw and "principal" not in call_kwargs:
                call_kwargs["principal"] = active
            result = fn(*args, **call_kwargs)
            if isinstance(result, Mapping):
                status_val = str(result.get("status", ""))
                if status_val == "input_required":
                    outcome = "input_required"
                elif status_val == "rejected":
                    outcome = "denied"
            return result
        except McpSecurityError:
            outcome = "denied_security"
            raise
        except Exception:
            outcome = "error"
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started) * 1000.0
            # Wave 3 functions already record granular audit events inside waves.py.
            if tool_name not in ("toggle_disruption_sandbox", "apply_ops_override_sandbox"):
                audit_recorder.record(
                    tenant_id=active.tenant_id,
                    tool_name=tool_name,
                    actor_sub=active.sub,
                    mcp_client_id=active.client_id,
                    token_jti=active.jti,
                    args=kwargs,
                    decision_outcome=outcome,
                    latency_ms=elapsed_ms,
                )

    _wrapped.__signature__ = public_sig  # type: ignore[attr-defined]
    _wrapped.__annotations__ = public_annotations
    return _wrapped


def _register_resources(server: Any, resource_defs: Sequence[Mapping[str, Any]]) -> None:
    """Register all non-UI and UI resources (including ``ui://rapidflow/roi-scorecard.html``)."""
    registered_uris = set()
    for rd in resource_defs:
        uri = str(rd["uri"])
        registered_uris.add(uri)
        meta: Dict[str, Any] = {}
        if "cache_ttl_ms" in rd:
            meta["ttlMs"] = int(rd["cache_ttl_ms"])
        if "cache_scope" in rd:
            meta["cacheScope"] = str(rd["cache_scope"])
        decorator = server.resource(
            uri,
            name=rd.get("name"),
            title=rd.get("title"),
            description=rd.get("description"),
            mime_type=rd.get("mime_type"),
            meta=meta or None,
        )
        decorator(rd["fn"])

    if ROI_SCORECARD_URI not in registered_uris:
        decorator = server.resource(
            ROI_SCORECARD_URI,
            name="roi_scorecard_app",
            title="Rapid Flow ROI Scorecard",
            description="Interactive CSP-safe Baseline vs. Rapid Flow ROI Scorecard MCP App.",
            mime_type=ROI_SCORECARD_MIME,
            meta={"ttlMs": MANIFEST_CACHE_TTL_MS, "cacheScope": "public"},
        )
        decorator(render_roi_scorecard_html)


def _register_prompts(server: Any, prompt_defs: Sequence[Mapping[str, Any]]) -> None:
    """Register all prompt templates exposed by the enterprise MCP server."""
    for pd in prompt_defs:
        decorator = server.prompt(
            name=pd["name"],
            title=pd.get("title"),
            description=pd.get("description"),
        )
        decorator(pd["fn"])


def create_enterprise_mcp_server(
    name: str = ENTERPRISE_SERVER_NAME,
    *,
    mcp_server_cls: Optional[type[Any]] = None,
    tool_annotations_cls: Optional[type[Any]] = None,
    principal_getter: Optional[Callable[[], Optional[McpPrincipal]]] = None,
) -> Any:
    """Create and configure the Enterprise ``MCPServer`` with Wave 1-3 tools, prompts, and resources."""
    if mcp_server_cls is None or tool_annotations_cls is None:
        sdk_server_cls, sdk_annotations_cls = _import_mcp_sdk()
        mcp_server_cls = mcp_server_cls or sdk_server_cls
        tool_annotations_cls = tool_annotations_cls or sdk_annotations_cls

    server = mcp_server_cls(
        name,
        title="Rapid Flow Enterprise MCP",
        instructions=(
            "Read-only quick-commerce operations intelligence, counterfactual replay, "
            "and MRTR-guarded sandbox tools. Never bypass safety clamps or pass external tokens."
        ),
        version="1.0.0",
    )

    for td in ENTERPRISE_TOOL_DEFINITIONS:
        annotations = tool_annotations_cls(**td["annotations"])
        wrapped_fn = _wrap_tool_with_audit(
            td["name"],
            td["fn"],
            principal_getter=principal_getter,
        )
        decorator = server.tool(
            name=td["name"],
            title=td["title"],
            description=td["description"],
            annotations=annotations,
        )
        decorator(wrapped_fn)

    _register_prompts(server, PROMPT_DEFINITIONS)
    _register_resources(server, RESOURCE_DEFINITIONS)
    return server


def _headers_from_scope(scope: Mapping[str, Any]) -> Dict[str, str]:
    """Decode raw ASGI header tuples into a plain string mapping."""
    headers: Dict[str, str] = {}
    for raw_name, raw_val in scope.get("headers") or ():
        headers[raw_name.decode("latin-1")] = raw_val.decode("latin-1")
    return headers


def _normalize_mcp_path(path: str) -> str:
    """Normalize MCP mount path (leading slash, no trailing slash except root)."""
    cleaned = str(path or DEFAULT_ENTERPRISE_MCP_PATH).strip()
    if not cleaned.startswith("/"):
        cleaned = "/" + cleaned
    if len(cleaned) > 1:
        cleaned = cleaned.rstrip("/")
    return cleaned


def _build_replay_receive(body_bytes: bytes, original_receive: Any) -> Any:
    """Create an ASGI ``receive`` callable that replays an already-read request body."""
    sent = False

    async def _receive() -> Dict[str, Any]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body_bytes, "more_body": False}
        return await original_receive()

    return _receive


def _append_headers(message: Dict[str, Any], extra_headers: Sequence[Tuple[str, str]]) -> None:
    """Append response headers to an ASGI ``http.response.start`` message."""
    if message.get("type") != "http.response.start":
        return
    headers = list(message.get("headers") or [])
    existing_lower = {k.decode("latin-1").lower() for k, _ in headers}
    for name, value in extra_headers:
        if name.lower() not in existing_lower:
            headers.append((name.encode("latin-1"), value.encode("latin-1")))
    message["headers"] = headers


def _resolve_resource_url(scope: Mapping[str, Any], mcp_path: str, fallback: str) -> str:
    """Derive RFC 9728 resource identifier URL from ASGI scope or fallback."""
    headers = _headers_from_scope(scope)
    host = headers.get("host") or headers.get("Host")
    scheme = str(scope.get("scheme") or "http")
    if host:
        return f"{scheme}://{host}{mcp_path}"
    return fallback


class EnterpriseMcpAsgiMiddleware:
    """Pure ASGI security & observability wrapper around the stateless MCP HTTP app."""

    def __init__(
        self,
        app: Any,
        *,
        mcp_path: str = DEFAULT_ENTERPRISE_MCP_PATH,
        resource_url: str,
        auth_required: Optional[bool] = None,
        rate_limiter: Optional[TenantTokenBucket] = None,
        expected_manifest_sha: Optional[str] = None,
        jwt_secret: Optional[str] = None,
        api_keys_json: Optional[str] = None,
        expected_audience: Optional[str] = None,
        principal_setter: Optional[Callable[[Optional[McpPrincipal]], Any]] = None,
    ) -> None:
        """Configure auth, rate limit, manifest pin, and metadata header middleware."""
        self.app = app
        self.mcp_path = _normalize_mcp_path(mcp_path)
        self.resource_url = resource_url
        self._auth_required_override = auth_required
        self.rate_limiter = rate_limiter if rate_limiter is not None else default_rate_limiter
        self.expected_manifest_sha = expected_manifest_sha
        self.jwt_secret = jwt_secret
        self.api_keys_json = api_keys_json
        self.expected_audience = expected_audience
        self.principal_setter = principal_setter
        self._actual_manifest_sha = get_manifest_sha256()

    def _effective_auth_required(self) -> bool:
        """Determine whether authentication is required for this request."""
        if self._auth_required_override is not None:
            return self._auth_required_override
        return is_auth_required()

    async def __call__(self, scope: Dict[str, Any], receive: Any, send: Any) -> None:
        """Handle metadata routes, enforce security checks on ``/mcp``, and inject headers."""
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        method = str(scope.get("method", "GET")).upper()
        raw_path = str(scope.get("path", "/"))
        normalized_path = _normalize_mcp_path(raw_path)

        # Normalize trailing slash on /mcp/ -> /mcp internally (zero HTTP 307 redirect!)
        if raw_path == f"{self.mcp_path}/":
            scope = dict(scope)
            scope["path"] = self.mcp_path
            raw_path = self.mcp_path

        # Public metadata & health routes (GET)
        if method == "GET" and normalized_path == "/health":
            resp = JSONResponse(
                {
                    "status": "ok",
                    "server": ENTERPRISE_SERVER_NAME,
                    "port": DEFAULT_ENTERPRISE_PORT,
                    "protocol_version": PROTOCOL_VERSION_DATE,
                    "manifest_sha256": self._actual_manifest_sha,
                    "isolation": "separate_process_stateless_http",
                    "auth_required": self._effective_auth_required(),
                    "tasks_tracked": len(task_manager.list_tasks(limit=25)),
                }
            )
            await resp(scope, receive, send)
            return

        if method == "GET" and normalized_path == "/.well-known/oauth-protected-resource":
            res_url = _resolve_resource_url(scope, self.mcp_path, self.resource_url)
            resp = JSONResponse(build_protected_resource_metadata(res_url))
            await resp(scope, receive, send)
            return

        if method == "GET" and normalized_path == "/discover":
            res_url = _resolve_resource_url(scope, self.mcp_path, self.resource_url)
            payload = build_discover_payload(resource_url=res_url)
            resp = JSONResponse(
                payload,
                headers={
                    "Cache-Control": f"public, max-age={MANIFEST_CACHE_TTL_MS // 1000}",
                    "Mcp-Method": "server/discover",
                    "Mcp-Name": ENTERPRISE_SERVER_NAME,
                },
            )
            await resp(scope, receive, send)
            return

        if normalized_path != self.mcp_path:
            await self.app(scope, receive, send)
            return

        # Enforce manifest pin drift check when configured
        if self.expected_manifest_sha and not verify_manifest_pin(
            self.expected_manifest_sha,
            self._actual_manifest_sha,
        ):
            resp = JSONResponse(
                {"error": "Tool manifest SHA-256 pin mismatch."},
                status_code=503,
            )
            await resp(scope, receive, send)
            return

        # Verify auth headers and reject token passthrough
        headers = _headers_from_scope(scope)
        try:
            principal = verify_mcp_auth_headers(
                headers,
                jwt_secret=self.jwt_secret,
                api_keys_json=self.api_keys_json,
                expected_audience=self.expected_audience,
                auth_required=self._effective_auth_required(),
            )
        except McpAuthError as exc:
            resp = JSONResponse(
                {"error": str(exc)},
                status_code=exc.status_code,
                headers={
                    "WWW-Authenticate": 'Bearer realm="rapid-flow-mcp"',
                    "Mcp-Method": "auth_error",
                },
            )
            await resp(scope, receive, send)
            return

        # Read body once for JSON-RPC routing, tenant override check, and rate limiting
        chunks: list[bytes] = []
        if method == "POST":
            while True:
                msg = await receive()
                if msg.get("type") == "http.disconnect":
                    return
                body_part = msg.get("body", b"")
                if body_part:
                    chunks.append(body_part)
                if not msg.get("more_body", False):
                    break
        body_bytes = b"".join(chunks)

        mcp_method, mcp_name, tool_args, rpc_id = (
            _extract_jsonrpc_routing(body_bytes) if method == "POST" else (method.lower(), "", {}, None)
        )
        response_headers: list[Tuple[str, str]] = [
            ("Mcp-Method", mcp_method),
            ("Mcp-Name", mcp_name or "-"),
        ]

        # Handle server/discover directly over JSON-RPC as well
        if method == "POST" and mcp_method == "server/discover":
            res_url = _resolve_resource_url(scope, self.mcp_path, self.resource_url)
            discover_result = build_discover_payload(resource_url=res_url)
            resp = JSONResponse(
                {"jsonrpc": "2.0", "id": rpc_id, "result": discover_result},
                headers=dict(response_headers),
            )
            await resp(scope, receive, send)
            return

        # Per-tenant token bucket rate limit
        try:
            self.rate_limiter.check_or_raise(principal.tenant_id, mcp_method, mcp_name)
        except McpRateLimitError as exc:
            resp = JSONResponse(
                {"error": str(exc)},
                status_code=429,
                headers={**dict(response_headers), "Retry-After": "1"},
            )
            await resp(scope, receive, send)
            return

        # Block tool argument tenant_id spoofing before dispatching to MCPServer
        if mcp_method == "tools/call" and tool_args:
            try:
                assert_no_tenant_arg_override(tool_args, principal)
            except McpSecurityError as exc:
                audit_recorder.record(
                    tenant_id=principal.tenant_id,
                    tool_name=mcp_name or "unknown",
                    actor_sub=principal.sub,
                    mcp_client_id=principal.client_id,
                    token_jti=principal.jti,
                    args=tool_args,
                    decision_outcome="denied_tenant_override",
                )
                resp = JSONResponse(
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "error": {"code": -32602, "message": str(exc)},
                    },
                    status_code=exc.status_code,
                    headers=dict(response_headers),
                )
                await resp(scope, receive, send)
                return

        state = scope.setdefault("state", {})
        state["mcp_principal"] = principal

        async def _send_with_headers(message: Dict[str, Any]) -> None:
            _append_headers(message, response_headers)
            await send(message)

        token = self.principal_setter(principal) if self.principal_setter is not None else None
        replay_receive = _build_replay_receive(body_bytes, receive) if method == "POST" else receive
        try:
            await self.app(scope, replay_receive, _send_with_headers)
        finally:
            if self.principal_setter is not None:
                self.principal_setter(None if token is None else token)


def create_enterprise_http_app(
    *,
    mcp_server: Optional[Any] = None,
    streamable_http_path: str = DEFAULT_ENTERPRISE_MCP_PATH,
    host: str = DEFAULT_ENTERPRISE_HOST,
    port: int = DEFAULT_ENTERPRISE_PORT,
    auth_required: Optional[bool] = None,
    rate_limiter: Optional[TenantTokenBucket] = None,
    expected_manifest_sha: Optional[str] = None,
    jwt_secret: Optional[str] = None,
    api_keys_json: Optional[str] = None,
    expected_audience: Optional[str] = None,
) -> Any:
    """Build the wrapped stateless Streamable HTTP ASGI app for Port 8002."""
    import contextvars

    principal_var: contextvars.ContextVar[Optional[McpPrincipal]] = contextvars.ContextVar(
        "enterprise_mcp_principal", default=None
    )

    def _get_principal() -> Optional[McpPrincipal]:
        return principal_var.get()

    def _set_principal(val: Any) -> Any:
        if val is None or isinstance(val, McpPrincipal):
            return principal_var.set(val)
        principal_var.reset(val)
        return None

    server = (
        mcp_server
        if mcp_server is not None
        else create_enterprise_mcp_server(principal_getter=_get_principal)
    )
    norm_path = _normalize_mcp_path(streamable_http_path)
    inner_app = server.streamable_http_app(
        streamable_http_path=norm_path,
        stateless_http=True,
        json_response=True,
        host=host,
    )
    # Disable Starlette slash redirects on the inner app as well.
    if hasattr(inner_app, "router"):
        inner_app.router.redirect_slashes = False

    resource_url = f"http://{host}:{port}{norm_path}"
    wrapped = EnterpriseMcpAsgiMiddleware(
        inner_app,
        mcp_path=norm_path,
        resource_url=resource_url,
        auth_required=auth_required,
        rate_limiter=rate_limiter,
        expected_manifest_sha=expected_manifest_sha,
        jwt_secret=jwt_secret,
        api_keys_json=api_keys_json,
        expected_audience=expected_audience,
        principal_setter=_set_principal,
    )
    # Expose inner router lifespan_context for httpx/Starlette test harnesses.
    wrapped.router = inner_app.router  # type: ignore[attr-defined]
    wrapped.routes = inner_app.routes  # type: ignore[attr-defined]
    return wrapped


def _build_parser() -> argparse.ArgumentParser:
    """Create CLI argument parser supporting ``--transport stdio | http --port 8002``."""
    parser = argparse.ArgumentParser(
        prog="mcp_server.enterprise",
        description="Rapid Flow Enterprise MCP Server (MCPServer v2.3.0+, Port 8002).",
    )
    parser.add_argument(
        "--transport",
        choices=("stdio", "http"),
        default="http",
        help="Transport protocol: 'http' (default, stateless Streamable HTTP) or 'stdio'.",
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_ENTERPRISE_HOST,
        help=f"Bind host for HTTP transport (default: {DEFAULT_ENTERPRISE_HOST}).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_ENTERPRISE_PORT,
        help=f"Bind port for HTTP transport (default: {DEFAULT_ENTERPRISE_PORT}).",
    )
    parser.add_argument(
        "--path",
        default=DEFAULT_ENTERPRISE_MCP_PATH,
        help=f"Streamable HTTP endpoint path (default: {DEFAULT_ENTERPRISE_MCP_PATH}).",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    """CLI entrypoint for launching the Rapid Flow Enterprise MCP Server."""
    args = _build_parser().parse_args(argv)
    transport: Literal["stdio", "http"] = args.transport
    if transport == "stdio":
        try:
            server = create_enterprise_mcp_server()
        except ImportError as exc:
            print(f"[rapid-flow-enterprise-mcp] ERROR: {exc}", file=sys.stderr)
            return 1
        server.run(transport="stdio")
        return 0

    try:
        import uvicorn
    except ImportError as exc:
        print(
            f"[rapid-flow-enterprise-mcp] ERROR: uvicorn is required for --transport http: {exc}",
            file=sys.stderr,
        )
        return 1

    # Ensure host/port matches RFC 8707 expected resource when not overridden
    os.environ.setdefault("MCP_RESOURCE_URL", f"http://{args.host}:{args.port}{args.path}")
    app = create_enterprise_http_app(
        streamable_http_path=args.path,
        host=args.host,
        port=args.port,
    )
    uvicorn.run(app, host=args.host, port=args.port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = [
    "DEFAULT_ENTERPRISE_HOST",
    "DEFAULT_ENTERPRISE_MCP_PATH",
    "DEFAULT_ENTERPRISE_PORT",
    "ENTERPRISE_SERVER_NAME",
    "MANIFEST_CACHE_SCOPE",
    "MANIFEST_CACHE_TTL_MS",
    "PROTOCOL_VERSION_DATE",
    "EnterpriseMcpAsgiMiddleware",
    "build_discover_payload",
    "create_enterprise_http_app",
    "create_enterprise_mcp_server",
    "default_rate_limiter",
    "get_manifest_sha256",
    "main",
]
