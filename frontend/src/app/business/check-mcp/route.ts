import { mcpInput, mcpTool, mcpURL } from "../integration";

const protocol = "2026-07-28";

// Fixed endpoint and read-only call. The browser cannot select a host, method or tool.
async function rpc(method: "tools/list" | "tools/call", signal: AbortSignal) {
  const call = method === "tools/call";
  const response = await fetch(mcpURL, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": protocol,
      "MCP-Method": method,
      ...(call ? { "MCP-Name": mcpTool } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: call ? 2 : 1,
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocol,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
        ...(call ? { name: mcpTool, arguments: mcpInput } : {}),
      },
    }),
  });
  if (response.status === 401 || response.status === 403) throw new Error("auth");
  if (!response.ok) throw new Error("server");
  const data = await response.json();
  if (!data.result || data.result.isError) throw new Error("tool");
  return data.result;
}

export async function POST() {
  try {
    const signal = AbortSignal.timeout(10000);
    const { tools } = await rpc("tools/list", signal);
    if (
      !Array.isArray(tools) ||
      !tools.some((t) => t.name === mcpTool && t.annotations?.readOnlyHint === true)
    )
      throw new Error("tool");
    const reply = await rpc("tools/call", signal);
    const quote = reply.structuredContent ?? JSON.parse(reply.content[0].text);
    if (quote.read_only !== true || !Number.isFinite(quote.eta_point_min)) throw new Error("tool");
    return Response.json({
      count: tools.length,
      readonly: tools.filter((t) => t.annotations?.readOnlyHint).length,
      eta: quote.eta_point_min,
      store: quote.store_name,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    return Response.json(
      {
        detail:
          reason === "auth"
            ? "This server requires credentials. Configure the key in your MCP client and run the test prompt there."
            : reason === "tool"
              ? "The server did not return the expected read-only ETA tool result."
              : "Could not reach the enterprise MCP service. Check the server command and endpoint, then retry.",
      },
      { status: reason === "auth" ? 403 : 502 },
    );
  }
}
