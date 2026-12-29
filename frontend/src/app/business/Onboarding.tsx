"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CodeXml,
  Copy,
  Download,
  ExternalLink,
  Network,
  ShoppingBag,
} from "lucide-react";
import { resolveApiBaseUrl } from "@/config/env";
import { CUSTOMER_PRESET_PINS } from "@/services/simulation/scenarios";
import { journeyQuote } from "@/services/api/journeys";
import { categories, connectStore, field, profileKey, type Business } from "./shared";
import { products } from "./Products";
import { apiExample, exampleBasket, mcpCommand, mcpConfig, mcpURL, type Mapping } from "./integration";

const methods = [
  {
    id: "api",
    title: "REST API",
    icon: CodeXml,
    description: "Send orders from your checkout, get delivery estimates and track each rider.",
  },
  {
    id: "mcp",
    title: "MCP server",
    icon: Network,
    description: "Connect an AI assistant to query inventory, test routing and estimate delivery costs.",
  },
] as const;
type Method = (typeof methods)[number]["id"];

function Snippet({ text, filename }: { text: string; filename: string }) {
  const [state, setState] = useState("");
  const code = useRef<HTMLPreElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("Copied");
    } catch {
      if (code.current) {
        const range = document.createRange();
        range.selectNodeContents(code.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setState("Press Ctrl/Cmd + C");
    }
    setTimeout(() => setState(""), 2200);
  }
  return (
    <div className="biz-snippet">
      <div>
        <span>{filename}</span>
        <button type="button" onClick={copy}>
          <Copy size={14} />
          {state || "Copy"}
        </button>
        <a
          download={filename}
          href={"data:text/plain;charset=utf-8," + encodeURIComponent(text)}
          aria-label={"Download " + filename}
          title="Download"
        >
          <Download size={16} />
        </a>
      </div>
      <pre ref={code} tabIndex={0}>
        <code>{text}</code>
      </pre>
    </div>
  );
}

function MethodChooser({ choose }: { choose: (method: Method) => void }) {
  return (
    <>
      <p className="biz-eyebrow">Step 01 / Connection method</p>
      <h2>How will you connect?</h2>
      <p className="biz-description">
        Choose the system that will talk to Rapid Flow. You can set up both integrations separately.
      </p>
      <div className="biz-options">
        {methods.map(({ id, title, icon: Icon, description }) => (
          <button key={id} onClick={() => choose(id)} className={"biz-option " + id}>
            <span className="biz-symbol">
              <Icon size={27} strokeWidth={1.8} />
            </span>
            <span>
              <strong>{title}</strong>
              <span>{description}</span>
            </span>
            <ChevronRight size={21} />
          </button>
        ))}
      </div>
      <p className="biz-foot">
        For order placement and dispatch, choose the REST API. MCP tools support analysis and sandbox
        controls.
      </p>
    </>
  );
}

type ApiResult = { store: Business; eta: number; selected: string; promise?: number; mapping: Mapping };
type McpResult = { count: number; readonly: number; store: string; eta: number };

function ApiSetup({ finish }: { finish: (result: ApiResult) => void }) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState(categories[0]);
  const [destination, setDestination] = useState(CUSTOMER_PRESET_PINS[0].id);
  const [sku, setSku] = useState(products[0].id);
  const [external, setExternal] = useState("ITEM-001");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ key: string; id: string } | null>(null);

  async function test() {
    if (busy) return;
    if (name.trim().length < 2 || !external.trim()) {
      setError("Enter your business name and a product code.");
      return;
    }
    setBusy(true);
    setError("");
    const setup = { name: name.trim(), category, destination };
    const key = JSON.stringify(setup);
    try {
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      const store = await connectStore(attempt.current.id, setup);
      const quote = await journeyQuote(
        { ...exampleBasket(destination, sku), session_id: store.session_id },
        new AbortController().signal,
      );
      if (quote.stockout_swaps.length)
        throw Error("This product needs a substitution. Choose a different test product.");
      try {
        localStorage.setItem(profileKey, store.id);
      } catch {
        /* The returned store link still works. */
      }
      finish({
        store,
        eta: quote.eta_point_min,
        selected: quote.store_name,
        promise: quote.promised_sla_min,
        mapping: { sku, external: external.trim() },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The gateway did not respond.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void test();
      }}
    >
      <p className="biz-eyebrow">Step 02 / REST API</p>
      <h2>Connect your checkout</h2>
      <p className="biz-description">
        Map one product from your catalog to a demo item. We’ll register your store and request an ETA
        without placing an order.
      </p>
      <fieldset className="biz-form" disabled={busy}>
        <label className="col-span-full">
          Business name
          <input
            className={field}
            placeholder="Company or store name"
            required
            minLength={2}
            maxLength={60}
            value={name}
            autoComplete="organization"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Business type
          <select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Test delivery area
          <select className={field} value={destination} onChange={(e) => setDestination(e.target.value)}>
            {CUSTOMER_PRESET_PINS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.zone}
              </option>
            ))}
          </select>
        </label>
        <label>
          Your product code
          <input
            className={field}
            required
            maxLength={80}
            value={external}
            onChange={(e) => setExternal(e.target.value)}
          />
        </label>
        <label>
          Rapid Flow item
          <select className={field} value={sku} onChange={(e) => setSku(e.target.value)}>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      <p className="biz-foot">
        This test uses the current gateway. For a protected gateway, configure your tenant key in{" "}
        <Link href="/ops?tab=settings">Control Tower settings</Link> before testing.
      </p>
      {error && (
        <p role="alert" className="biz-error">
          {error}
        </p>
      )}
      <button className="biz-action" disabled={busy}>
        {busy ? "Checking the gateway…" : "Run test quote"} <ArrowRight size={17} />
      </button>
    </form>
  );
}

function ApiHandoff({ result }: { result: ApiResult }) {
  const { store, eta, selected, promise, mapping } = result;
  const base = resolveApiBaseUrl() + "/api/v1";
  const text = apiExample(base, store.id, store.destination, mapping);
  return (
    <>
      <p className="biz-eyebrow">Step 03 / REST API</p>
      <h2>Test quote received</h2>
      <p className="biz-result">
        <Check size={19} /> {store.name} · {selected} · {eta.toFixed(1)} min ETA · {promise} min promise
      </p>
      <h3>Call Rapid Flow from your backend</h3>
      <ol className="biz-guide">
        <li>
          Download the example and run <code>node rapid-flow.mjs</code> where you can reach{" "}
          <code>{base}</code>. Use Node.js 18 or newer.
        </li>
        <li>
          To override the gateway, set <code>RAPID_FLOW_URL</code> to its base including{" "}
          <code>/api/v1</code>. For a protected gateway, set <code>RAPID_FLOW_API_KEY</code> on your server.
          The client sends it as <code>X-API-Key</code>.
        </li>
        <li>
          Call <code>prepare(lines, address)</code> from your checkout. Each line needs a product code and
          quantity. Use the local delivery coordinates shown in <code>testAddress</code>.
        </li>
        <li>
          After approval, call <code>submit(review, request_id)</code> with the prepare result and a unique
          order UUID. Save both for retries. Read delivery updates with <code>track(receipt)</code>.
        </li>
      </ol>
      <Snippet filename="rapid-flow.mjs" text={text} />
      <p className="biz-foot">
        This example targets your simulated store. It only requests a quote until you call submit.
      </p>
      <Link className="biz-action" href={"/business/demo?store=" + encodeURIComponent(store.id)}>
        Open store demo <ArrowRight size={17} />
      </Link>
    </>
  );
}

function McpSetup({ result, finish }: { result: McpResult | null; finish: (result: McpResult) => void }) {
  const [client, setClient] = useState("mcpServers");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function test() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/business/check-mcp", { method: "POST" });
      const data = await response.json();
      if (!response.ok) setError(data.detail);
      else finish(data);
    } catch {
      setError("Connection failed. Confirm the MCP service is running and retry.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="biz-eyebrow">Step {result ? "03" : "02"} / MCP server</p>
      <h2>{result ? "ETA tool verified" : "Connect your assistant"}</h2>
      {result ? (
        <>
          <p className="biz-result">
            <Check size={19} />
            {result.count} tools found · {result.readonly} read-only · {result.eta.toFixed(1)} min ETA
          </p>
          <h3>Confirm from your own client</h3>
          <p className="biz-description">
            The website reached the enterprise server. Reload your MCP client and try this prompt to verify
            its connection.
          </p>
          <blockquote>
            Use quote_checkout_eta for two items from {result.store} (store 0), 1.2 km away. Report the ETA
            and confidence interval.
          </blockquote>
        </>
      ) : (
        <>
          <p className="biz-description">
            Use a Streamable HTTP client compatible with MCP 2026-07-28. For local testing, start the
            enterprise server from the project root with the project dependencies installed.
          </p>
          <Snippet filename="start-mcp.txt" text={mcpCommand} />
          <p className="biz-foot">
            For a client on another machine, use the reachable address of your deployed server in place of
            the local URL.
          </p>
        </>
      )}
      <h3>Client configuration</h3>
      <p className="biz-description">
        Paste <code>{mcpURL}</code> into your client’s HTTP server field, or merge the matching JSON into
        its MCP settings.
      </p>
      <div className="biz-switch">
        {["mcpServers", "servers"].map((c) => (
          <button key={c} aria-pressed={client === c} onClick={() => setClient(c)}>
            {c}
          </button>
        ))}
      </div>
      <Snippet filename="mcp.json" text={mcpConfig(client)} />
      <p className="biz-foot">
        If your server requires an API key, configure <code>X-API-Key</code> in your client’s secret
        settings. This check lists tools and runs one read-only ETA calculation.
      </p>
      {error && (
        <p role="alert" className="biz-error">
          {error}
        </p>
      )}
      {!result && (
        <button className="biz-action" disabled={busy} onClick={test}>
          {busy ? "Testing MCP…" : "Test MCP server"} <ArrowRight size={17} />
        </button>
      )}
    </>
  );
}

export function Onboarding() {
  const [method, setMethod] = useState<Method | null>(null);
  const [api, setApi] = useState<ApiResult | null>(null);
  const [mcp, setMcp] = useState<McpResult | null>(null);
  const step = !method ? 0 : api || mcp ? 2 : 1;
  const content = useRef<HTMLElement>(null);
  useEffect(() => {
    if (method) {
      content.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [method, step]);
  function reset() {
    setMethod(null);
    setApi(null);
    setMcp(null);
    window.scrollTo(0, 0);
  }
  return (
    <main className="biz-wrap biz-onboarding">
      <div className="biz-heading">
        <div>
          <p className="biz-eyebrow">
            For business <span className="min-[881px]:hidden"> / Sandbox</span>
          </p>
          <h1>Connect to Rapid Flow</h1>
        </div>
        <Link className="biz-quiet" href="/business/demo">
          <ShoppingBag size={16} /> Try the store demo <ExternalLink size={14} />
        </Link>
      </div>
      <div className="biz-sheet">
        <aside className="biz-rail">
          <h2>Integration setup</h2>
          <ol>
            {["Choose a method", "Configure", "Verify & integrate"].map((label, i) => (
              <li
                key={label}
                aria-current={i === step ? "step" : undefined}
                className={i < step ? "passed" : ""}
              >
                <span>{i < step ? <Check size={16} /> : i + 1}</span>
                {label}
              </li>
            ))}
          </ol>
          <div className="biz-rail-note">
            <strong>Sandbox environment</strong>
            <p>Test with simulated orders in Bengaluru. No payments or real deliveries.</p>
          </div>
        </aside>
        <section ref={content} tabIndex={-1} className="biz-content">
          {method && (
            <button onClick={reset} className="biz-back">
              <ArrowLeft size={15} />
              {step === 2 ? "Set up another integration" : "Change method"}
            </button>
          )}
          {!method ? (
            <MethodChooser choose={setMethod} />
          ) : method === "api" ? (
            api ? (
              <ApiHandoff result={api} />
            ) : (
              <ApiSetup finish={setApi} />
            )
          ) : (
            <McpSetup result={mcp} finish={setMcp} />
          )}
        </section>
      </div>
    </main>
  );
}
