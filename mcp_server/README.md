# Rapid Flow — Minimal Read-Only MCP Prototype

Minimal **read-only** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) prototype built for the 30-second Claude / Antigravity investor demo.

Targets **MCP Python SDK `>=2.3.0`** (`MCPServer`, **not** legacy `FastMCP`) with:
- **Zero deprecated MCP features**: no Sampling, no Roots, no Logging.
- **Zero DB mutations / zero hot-path coupling**: all 4 tools are pure, deterministic, side-effect-free compute calls.
- **Dual transport**: `--transport stdio` and stateless Streamable HTTP (`stateless_http=True, json_response=True`).

---

## Exposed Read-Only Tools (4)

| Tool | Purpose | Reused Engine Module |
| --- | --- | --- |
| `quote_checkout_eta` | Checkout ETA + split-conformal `[low, high]` band for store, distance, rain, and backlog | `engine.eta.decomposed_eta.DecomposedETAEstimator` |
| `compute_unit_economics` | CFO P&L delta (INR per-order, monthly/annual per-store & network lift, dead-km, CO2 saved) | `engine.evaluation.unit_economics` |
| `audit_safety_compliance` | Checks fatigue (`<=120m`), breaks (`>=15m`), batch caps (`3` dry / `2` rain), weight/bulky limits, speed caps (`28`/`18 km/h`), and Gini fairness | `engine.evaluation.safety_audit` + `engine.evaluation.kpi.compute_gini` |
| `route_order_dry_run` | Pure read-only scoring & hysteresis routing dry-run across the 5 SE Bengaluru dark stores | `engine.core.store_router.HysteresisStoreRouter` |

All tools are annotated with `ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)`.

---

## Install Prerequisite

```powershell
.venv\Scripts\pip.exe install "mcp>=2.3.0"
```

---

## 30-Second Demo Instructions

### Option A — Stdio Transport (Claude Desktop / Antigravity)

Launch directly to smoke-test:

```powershell
.venv\Scripts\python.exe -m mcp_server.server --transport stdio
```

Add to your MCP client config (e.g., `claude_desktop_config.json` or Antigravity MCP config):

```json
{
  "mcpServers": {
    "rapid-flow": {
      "command": "C:\\Users\\aruna\\Desktop\\Code\\codered-hackathon\\.venv\\Scripts\\python.exe",
      "args": ["-m", "mcp_server.server", "--transport", "stdio"],
      "cwd": "C:\\Users\\aruna\\Desktop\\Code\\codered-hackathon"
    }
  }
}
```

### Option B — Stateless Streamable HTTP Transport

Start the server:

```powershell
.venv\Scripts\python.exe -m mcp_server.server --transport http --host 127.0.0.1 --port 8080 --path /mcp
```

Endpoint: `http://127.0.0.1:8080/mcp` (stateless HTTP, JSON responses, no server-side session state).

Connect any Streamable HTTP MCP client:

```json
{
  "mcpServers": {
    "rapid-flow-http": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

### 30-Second Investor Prompt Script

1. **Checkout ETA under monsoon**:
   > *"Quote a checkout ETA from Koramangala (store 0) at 1.4 km during rain with a picker backlog of 9 and tell me the conformal confidence band."*
   → calls `quote_checkout_eta`.
2. **CFO P&L delta**:
   > *"Using 650 orders/store/day across 5 stores at ₹380 AOV and ₹25 SLA penalty, compute our monthly and annual INR lift and CO2 saved."*
   → calls `compute_unit_economics`.
3. **Safety compliance check**:
   > *"Audit safety compliance for max_consec_work_min=112, max_batch_rain=2, max_basket_weight_kg=6.2, and rider_delivery_counts=[20, 22, 19, 21, 20]."*
   → calls `audit_safety_compliance`.
4. **Zero-mutation routing dry-run**:
   > *"Run a routing dry-run for (12.9352, 77.6245) during rain assuming store 0 has a full picker outage."*
   → calls `route_order_dry_run`.

---

## Verification

Run the MCP prototype test suite:

```powershell
.venv\Scripts\python.exe -m pytest tests/test_mcp_proto.py -v
```

---

## Explicit Post-Pitch Deferral List

Deliberately excluded from this minimal prototype:
- OAuth 2.1 / Enterprise Managed Authorization (EMA) / ID-JAG token federation
- `io.modelcontextprotocol/tasks` async long-running task lifecycle
- Snowflake / BigQuery / warehouse data connectors
- Multi-tenant Postgres Row-Level Security (RLS)
- Write / mutate / dispatch-override tools (read-only only for investor safety)
- Hot-path coupling to the live 15-second MILP dispatch loop
- Deprecated MCP primitives (Sampling, Roots, Logging)
