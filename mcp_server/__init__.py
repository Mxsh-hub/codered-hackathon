"""Minimal read-only MCP prototype for Rapid Flow investor demos.

Exposes four pure, side-effect-free compute tools over ``mcp.server.MCPServer``
supporting both stateless Streamable HTTP and stdio transports.
"""

from __future__ import annotations

from mcp_server.tools import (
    TOOL_DEFINITIONS,
    TOOL_REGISTRY,
    audit_safety_compliance,
    compute_unit_economics,
    quote_checkout_eta,
    route_order_dry_run,
)

__all__ = [
    "TOOL_DEFINITIONS",
    "TOOL_REGISTRY",
    "audit_safety_compliance",
    "compute_unit_economics",
    "quote_checkout_eta",
    "route_order_dry_run",
]
