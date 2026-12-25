"""Rapid Flow minimal read-only MCPServer (MCP Python SDK v2.3.0+).

Supports:
  - Stateless Streamable HTTP: ``mcp.streamable_http_app(stateless_http=True, json_response=True)``
  - Stdio transport: ``mcp.run(transport="stdio")``

Intentionally excludes deprecated MCP features (NO Sampling, NO Roots, NO Logging)
and deferred post-pitch enterprise scope (NO OAuth 2.1 / EMA / ID-JAG,
NO ``io.modelcontextprotocol/tasks``, NO Snowflake/BigQuery, NO multi-tenant RLS).
"""

from __future__ import annotations

import argparse
import sys
from typing import Any, Literal, Tuple

from mcp_server.tools import TOOL_DEFINITIONS

SERVER_NAME = "rapid-flow-readonly-proto"
DEFAULT_HTTP_HOST = "127.0.0.1"
DEFAULT_HTTP_PORT = 8080
DEFAULT_MCP_PATH = "/mcp"
MIN_SDK_VERSION = "2.3.0"


def _import_mcp_sdk() -> Tuple[type[Any], type[Any]]:
    """Import ``MCPServer`` and ``ToolAnnotations`` from MCP Python SDK v2.x.

    Refuses legacy ``FastMCP`` fallback so v2.3.0 contract stays strict.
    Raises ``ImportError`` with actionable install instructions when missing.
    """
    mcp_server_cls = None
    last_err: Exception | None = None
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
            f"MCP Python SDK >= {MIN_SDK_VERSION} with MCPServer is not installed "
            "(legacy FastMCP is intentionally NOT used). "
            f"Install with: pip install 'mcp>={MIN_SDK_VERSION}'. "
            f"Underlying error: {last_err}"
        ) from last_err

    from mcp.types import ToolAnnotations  # type: ignore[import-not-found]

    return mcp_server_cls, ToolAnnotations


def create_mcp_server(
    name: str = SERVER_NAME,
    *,
    mcp_server_cls: type[Any] | None = None,
    tool_annotations_cls: type[Any] | None = None,
) -> Any:
    """Build and return an ``MCPServer`` with the 4 pure read-only tools registered.

    Accepts optional ``mcp_server_cls`` / ``tool_annotations_cls`` injection so
    unit tests can verify registration without requiring network access to install ``mcp``.
    """
    if mcp_server_cls is None or tool_annotations_cls is None:
        sdk_server_cls, sdk_annotations_cls = _import_mcp_sdk()
        mcp_server_cls = mcp_server_cls or sdk_server_cls
        tool_annotations_cls = tool_annotations_cls or sdk_annotations_cls

    server = mcp_server_cls(name)

    for tool_def in TOOL_DEFINITIONS:
        annotations = tool_annotations_cls(**tool_def["annotations"])
        decorator = server.tool(
            name=tool_def["name"],
            title=tool_def["title"],
            description=tool_def["description"],
            annotations=annotations,
        )
        decorator(tool_def["fn"])

    return server


def create_streamable_http_app(
    *,
    mcp_server: Any | None = None,
    streamable_http_path: str = DEFAULT_MCP_PATH,
    host: str = DEFAULT_HTTP_HOST,
) -> Any:
    """Return a stateless Streamable HTTP ASGI app (JSON responses, no session state)."""
    server = mcp_server if mcp_server is not None else create_mcp_server()
    return server.streamable_http_app(
        streamable_http_path=streamable_http_path,
        stateless_http=True,
        json_response=True,
        host=host,
    )


def _build_parser() -> argparse.ArgumentParser:
    """Create CLI argument parser supporting ``--transport stdio | http``."""
    parser = argparse.ArgumentParser(
        prog="mcp_server.server",
        description="Rapid Flow minimal read-only MCP prototype (MCPServer v2.3.0+).",
    )
    parser.add_argument(
        "--transport",
        choices=("stdio", "http"),
        default="stdio",
        help="Transport protocol: 'stdio' (default) or stateless Streamable 'http'.",
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_HTTP_HOST,
        help=f"Bind host for HTTP transport (default: {DEFAULT_HTTP_HOST}).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_HTTP_PORT,
        help=f"Bind port for HTTP transport (default: {DEFAULT_HTTP_PORT}).",
    )
    parser.add_argument(
        "--path",
        default=DEFAULT_MCP_PATH,
        help=f"Streamable HTTP endpoint path (default: {DEFAULT_MCP_PATH}).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint for launching the Rapid Flow read-only MCP server."""
    args = _build_parser().parse_args(argv)
    try:
        server = create_mcp_server()
    except ImportError as exc:
        print(f"[rapid-flow-mcp] ERROR: {exc}", file=sys.stderr)
        return 1

    transport: Literal["stdio", "http"] = args.transport
    if transport == "stdio":
        server.run(transport="stdio")
        return 0

    try:
        import uvicorn
    except ImportError as exc:
        print(
            f"[rapid-flow-mcp] ERROR: uvicorn is required for --transport http: {exc}",
            file=sys.stderr,
        )
        return 1

    app = create_streamable_http_app(
        mcp_server=server,
        streamable_http_path=args.path,
        host=args.host,
    )
    uvicorn.run(app, host=args.host, port=args.port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
