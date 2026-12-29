"""Zero-dependency, CSP-safe MCP App HTML widget for Rapid Flow ROI Scorecard.

Implements the MCP Apps ``postMessage`` JSON-RPC 2.0 handshake (``ui/initialize``
and ``ui/notifications/tool-result``) with zero external CDNs, fonts, images, or
network calls. All untrusted payload strings are rendered exclusively via
``textContent`` (never ``innerHTML``).
"""

from __future__ import annotations

ROI_SCORECARD_URI = "ui://rapidflow/roi-scorecard.html"
ROI_SCORECARD_MIME = "text/html;profile=mcp-app"

_ROI_SCORECARD_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'" />
  <title>Rapid Flow ROI Scorecard</title>
  <style>
    :root {
      --bg: #f4f7f5;
      --surface: #ffffff;
      --forest: #0f3d2e;
      --forest-mid: #1a5c45;
      --mint: #16a34a;
      --mint-soft: #dcfce7;
      --slate: #475569;
      --muted: #64748b;
      --border: #d5e2db;
      --baseline: #94a3b8;
      --warn: #b45309;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: #0f172a;
      line-height: 1.4;
    }
    .card {
      max-width: 760px;
      margin: 0 auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      box-shadow: 0 2px 10px rgba(15, 61, 46, 0.06);
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 12px;
      margin-bottom: 16px;
    }
    .title-group h1 {
      margin: 0;
      font-size: 18px;
      color: var(--forest);
      letter-spacing: -0.01em;
    }
    .subtitle {
      margin: 2px 0 0;
      font-size: 12px;
      color: var(--muted);
    }
    .badges {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 600;
      padding: 4px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--forest);
    }
    .badge-mint {
      background: var(--mint-soft);
      border-color: #bbf7d0;
      color: var(--forest);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .kpi {
      background: #f8fbf9;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
    }
    .kpi-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .kpi-value {
      font-size: 20px;
      font-weight: 700;
      color: var(--forest);
    }
    .kpi-sub {
      font-size: 11px;
      color: var(--slate);
      margin-top: 2px;
    }
    .section {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      margin-bottom: 12px;
      background: #ffffff;
    }
    .section h2 {
      margin: 0 0 10px;
      font-size: 13px;
      font-weight: 700;
      color: var(--forest);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .bar-row {
      margin-bottom: 10px;
    }
    .bar-row:last-child { margin-bottom: 0; }
    .bar-meta {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      margin-bottom: 4px;
      font-weight: 600;
    }
    .bar-track {
      width: 100%;
      height: 12px;
      border-radius: 999px;
      background: #e2e8f0;
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 180ms ease;
    }
    .bar-baseline { background: var(--baseline); }
    .bar-rapid { background: linear-gradient(90deg, var(--forest-mid), var(--mint)); }
    .slider-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
    }
    .slider-row input[type="range"] {
      flex: 1;
      min-width: 180px;
      accent-color: var(--forest-mid);
    }
    .slider-value {
      font-size: 14px;
      font-weight: 700;
      color: var(--forest);
      min-width: 90px;
      text-align: right;
    }
    .footer {
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 11px;
      color: var(--muted);
      padding-top: 6px;
    }
    .status-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--mint);
      margin-right: 5px;
      vertical-align: middle;
    }
  </style>
</head>
<body>
  <main class="card" role="region" aria-label="Rapid Flow ROI Scorecard">
    <header class="header">
      <div class="title-group">
        <h1>Rapid Flow — ROI Scorecard</h1>
        <p class="subtitle">Read-only unit economics &amp; SLA comparison widget (CSP-safe MCP App)</p>
      </div>
      <div class="badges">
        <span class="badge badge-mint" id="provenance-badge">synthetic_benchmark</span>
        <span class="badge" id="handshake-badge">awaiting host</span>
      </div>
    </header>

    <section class="section" aria-label="SLA Comparison">
      <h2>10-Min SLA Attainment: Baseline vs. Rapid Flow</h2>
      <div class="bar-row">
        <div class="bar-meta">
          <span>Baseline FIFO</span>
          <span id="baseline-sla-label">54.6%</span>
        </div>
        <div class="bar-track" aria-hidden="true">
          <div class="bar-fill bar-baseline" id="baseline-sla-bar" style="width:54.6%"></div>
        </div>
      </div>
      <div class="bar-row">
        <div class="bar-meta">
          <span>Rapid Flow MILP + EWMA ETA</span>
          <span id="rapid-sla-label">78.5%</span>
        </div>
        <div class="bar-track" aria-hidden="true">
          <div class="bar-fill bar-rapid" id="rapid-sla-bar" style="width:78.5%"></div>
        </div>
      </div>
    </section>

    <section class="section" aria-label="Store Count Scaling">
      <h2>Interactive Network Rollout</h2>
      <div class="slider-row">
        <label for="store-slider" style="font-size:12px;font-weight:600;color:#334155;">Dark Stores</label>
        <input id="store-slider" type="range" min="1" max="100" step="1" value="5" />
        <span class="slider-value" id="store-count-label">5 stores</span>
      </div>
    </section>

    <section class="grid" aria-label="Financial and Sustainability KPIs">
      <div class="kpi">
        <div class="kpi-label">INR Lift / Order</div>
        <div class="kpi-value" id="lift-per-order">₹9.37</div>
        <div class="kpi-sub">net operational + SLA + cancel</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Monthly Network Lift</div>
        <div class="kpi-value" id="monthly-lift">₹9.14L</div>
        <div class="kpi-sub" id="monthly-orders-sub">97,500 orders/mo</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Annual Network Lift</div>
        <div class="kpi-value" id="annual-lift">₹1.10Cr</div>
        <div class="kpi-sub" id="per-store-sub">₹1.83L / store / mo</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">CO2 Avoided / Year</div>
        <div class="kpi-value" id="co2-avoided">18.3 t</div>
        <div class="kpi-sub" id="dead-km-sub">22,425 dead-km saved/mo</div>
      </div>
    </section>

    <footer class="footer">
      <span><span class="status-dot"></span><span id="status-note">Preview defaults shown until ui/notifications/tool-result arrives.</span></span>
      <span id="calc-source">ui://rapidflow/roi-scorecard.html</span>
    </footer>
  </main>

  <script>
    (function () {
      "use strict";

      var state = {
        storesCount: 5,
        ordersPerStorePerDay: 650,
        baselineSlaPct: 54.6,
        rapidSlaPct: 78.5,
        liftPerOrderInr: 9.37,
        monthlyPerStoreInr: 182715,
        deadKmPerStoreMonth: 4485,
        co2KgPerStoreMonth: 304.98,
        provenance: "synthetic_benchmark",
        calculatorSource: "preview_defaults"
      };

      function byId(id) { return document.getElementById(id); }

      function clamp(val, lo, hi) {
        if (!Number.isFinite(val)) return lo;
        return Math.min(hi, Math.max(lo, val));
      }

      function num(val, fallback) {
        var n = Number(val);
        return Number.isFinite(n) ? n : fallback;
      }

      function formatInrCompact(amount) {
        var absVal = Math.abs(amount);
        var sign = amount < 0 ? "-" : "";
        if (absVal >= 1e7) return sign + "₹" + (absVal / 1e7).toFixed(2) + "Cr";
        if (absVal >= 1e5) return sign + "₹" + (absVal / 1e5).toFixed(2) + "L";
        return sign + "₹" + Math.round(absVal).toLocaleString("en-IN");
      }

      function render() {
        var stores = clamp(Math.round(state.storesCount), 1, 100);
        var baseSla = clamp(state.baselineSlaPct, 0, 100);
        var rapidSla = clamp(state.rapidSlaPct, 0, 100);
        var monthlyNet = state.monthlyPerStoreInr * stores;
        var annualNet = monthlyNet * 12;
        var monthlyOrders = Math.round(state.ordersPerStorePerDay * 30 * stores);
        var deadKmMonth = state.deadKmPerStoreMonth * stores;
        var co2TonnesYear = (state.co2KgPerStoreMonth * stores * 12) / 1000;

        byId("provenance-badge").textContent = String(state.provenance || "synthetic_benchmark");
        byId("baseline-sla-label").textContent = baseSla.toFixed(1) + "%";
        byId("rapid-sla-label").textContent = rapidSla.toFixed(1) + "%";
        byId("baseline-sla-bar").style.width = baseSla.toFixed(1) + "%";
        byId("rapid-sla-bar").style.width = rapidSla.toFixed(1) + "%";

        byId("store-slider").value = String(stores);
        byId("store-count-label").textContent = stores + (stores === 1 ? " store" : " stores");

        byId("lift-per-order").textContent = "₹" + state.liftPerOrderInr.toFixed(2);
        byId("monthly-lift").textContent = formatInrCompact(monthlyNet);
        byId("annual-lift").textContent = formatInrCompact(annualNet);
        byId("per-store-sub").textContent = formatInrCompact(state.monthlyPerStoreInr) + " / store / mo";
        byId("monthly-orders-sub").textContent = monthlyOrders.toLocaleString("en-IN") + " orders/mo";
        byId("co2-avoided").textContent = co2TonnesYear.toFixed(1) + " t";
        byId("dead-km-sub").textContent = Math.round(deadKmMonth).toLocaleString("en-IN") + " dead-km saved/mo";
        byId("calc-source").textContent = String(state.calculatorSource || "ui://rapidflow/roi-scorecard.html");
      }

      function applyToolResultPayload(payload) {
        if (!payload || typeof payload !== "object") return;
        var data = payload.structuredContent;
        if (!data && Array.isArray(payload.content)) {
          for (var i = 0; i < payload.content.length; i++) {
            var item = payload.content[i];
            if (item && item.type === "text" && typeof item.text === "string") {
              try {
                data = JSON.parse(item.text);
                break;
              } catch (_err) {
                /* ignore non-JSON text blocks */
              }
            }
          }
        }
        if (!data || typeof data !== "object") data = payload;

        var assumptions = (data.assumptions && typeof data.assumptions === "object") ? data.assumptions : {};
        var stores = clamp(num(assumptions.stores_count != null ? assumptions.stores_count : data.stores_count, state.storesCount), 1, 100);
        state.storesCount = stores;
        state.ordersPerStorePerDay = Math.max(1, num(assumptions.orders_per_store_per_day, state.ordersPerStorePerDay));

        if (data.baseline_sla_pct != null) {
          state.baselineSlaPct = num(data.baseline_sla_pct, state.baselineSlaPct);
        } else if (assumptions.baseline_sla_miss_pct != null) {
          state.baselineSlaPct = 100 - num(assumptions.baseline_sla_miss_pct, 45.4);
        }
        if (data.rapid_flow_sla_pct != null) {
          state.rapidSlaPct = num(data.rapid_flow_sla_pct, state.rapidSlaPct);
        } else if (assumptions.rapid_flow_sla_miss_pct != null) {
          state.rapidSlaPct = 100 - num(assumptions.rapid_flow_sla_miss_pct, 21.5);
        }

        var perOrder = (data.per_order_inr && typeof data.per_order_inr === "object") ? data.per_order_inr : {};
        var liftPerOrder = num(
          data.realized_lift_per_order_inr != null ? data.realized_lift_per_order_inr :
            (perOrder.realized_lift != null ? perOrder.realized_lift : data.net_lift_per_order_inr),
          state.liftPerOrderInr
        );
        state.liftPerOrderInr = liftPerOrder;

        var monthlyNetwork = num(
          data.monthly_lift_network_inr != null ? data.monthly_lift_network_inr : data.monthly_network_inr,
          NaN
        );
        if (Number.isFinite(monthlyNetwork)) {
          state.monthlyPerStoreInr = monthlyNetwork / stores;
        } else if (data.monthly_per_store_inr != null) {
          state.monthlyPerStoreInr = num(data.monthly_per_store_inr, state.monthlyPerStoreInr);
        } else {
          state.monthlyPerStoreInr = liftPerOrder * state.ordersPerStorePerDay * 30;
        }

        if (data.dead_km_saved_per_store_month != null) {
          state.deadKmPerStoreMonth = num(data.dead_km_saved_per_store_month, state.deadKmPerStoreMonth);
        } else if (data.dead_km_saved_monthly_per_store != null) {
          state.deadKmPerStoreMonth = num(data.dead_km_saved_monthly_per_store, state.deadKmPerStoreMonth);
        } else if (data.dead_km_saved_monthly_network != null) {
          state.deadKmPerStoreMonth = num(data.dead_km_saved_monthly_network, state.deadKmPerStoreMonth * stores) / stores;
        }

        if (data.co2_kg_saved_network_year != null) {
          state.co2KgPerStoreMonth = num(data.co2_kg_saved_network_year, 0) / (stores * 12);
        } else if (data.co2_saved_kg_monthly_network != null) {
          state.co2KgPerStoreMonth = num(data.co2_saved_kg_monthly_network, 0) / stores;
        }

        if (typeof data.provenance === "string" && data.provenance.trim()) {
          state.provenance = data.provenance.trim();
        }
        if (typeof data.calculator_source === "string" && data.calculator_source.trim()) {
          state.calculatorSource = data.calculator_source.trim();
        } else {
          state.calculatorSource = "tool-result";
        }

        byId("status-note").textContent = "Live tool result received via ui/notifications/tool-result.";
        byId("handshake-badge").textContent = "connected";
        render();
      }

      byId("store-slider").addEventListener("input", function (evt) {
        state.storesCount = clamp(Number(evt.target.value), 1, 100);
        render();
      });

      window.addEventListener("message", function (event) {
        var msg = event && event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return;

        if (msg.method === "ui/initialize") {
          byId("handshake-badge").textContent = "initialized";
          if (msg.id !== undefined && window.parent && window.parent !== window) {
            window.parent.postMessage({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: "2026-07-28",
                appInfo: { name: "rapid-flow-roi-scorecard", version: "1.0.0" },
                capabilities: { toolResultNotifications: true }
              }
            }, "*");
          }
          return;
        }

        if (msg.method === "ui/notifications/tool-result") {
          applyToolResultPayload(msg.params);
        }
      });

      render();

      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          jsonrpc: "2.0",
          id: "rf-init-1",
          method: "ui/initialize",
          params: {
            protocolVersion: "2026-07-28",
            appInfo: { name: "rapid-flow-roi-scorecard", version: "1.0.0" },
            capabilities: { toolResultNotifications: true }
          }
        }, "*");
      }
    })();
  </script>
</body>
</html>
"""


def render_roi_scorecard_html() -> str:
    """Return the self-contained, CSP-safe Rapid Flow ROI Scorecard HTML document."""
    return _ROI_SCORECARD_HTML


__all__ = [
    "ROI_SCORECARD_MIME",
    "ROI_SCORECARD_URI",
    "render_roi_scorecard_html",
]
