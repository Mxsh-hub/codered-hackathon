# PULSE Frontend Context (`frontend/`)

> **Scope:** Strictly covers the Next.js frontend application inside `frontend/`.  
> **Project:** **PULSE** (*Predictive Unified Logistics & Synchronized Execution*) — CODERED'26 quick-commerce digital twin and operations control platform modeled on **South-East Bengaluru**.

---

## 1. Tech Stack & Configuration

Defined in `frontend/package.json` and root `frontend/` config files:

* **Framework:** Next.js `15.5.29` (App Router + Turbopack)
* **UI Library:** React `19.1.0` / React DOM `19.1.0`
* **Language:** TypeScript `^5` (`strict: true`, path alias `@/* -> ./src/*` in `tsconfig.json`)
* **Styling:** Tailwind CSS `^4` via `@tailwindcss/postcss` (`postcss.config.mjs`), CSS-first `@theme inline` tokens in `src/app/globals.css`
* **Fonts:** `Bricolage_Grotesque` (`500`, `600`, `700` → `--font-display`) and `Hanken_Grotesk` (`400`, `500`, `600` → `--font-body`) loaded via `next/font/google` in `src/app/layout.tsx`
* **Linting:** ESLint `^9` with `eslint-config-next` (`15.5.29`) in `eslint.config.mjs`
* **Environment Keys (`src/config/env.ts`):**
  * `NEXT_PUBLIC_API_BASE_URL` (fallback: `http://localhost:8000`)
  * `NEXT_PUBLIC_WS_BASE_URL` (fallback: `ws://localhost:8000`)
* **External Runtime Dependencies:** None added beyond `next`, `react`, and `react-dom` (no charting, icon, or map SDK packages installed yet).

### Scripts (`frontend/package.json`)

```bash
npm run dev     # next dev --turbopack (http://localhost:3000)
npm run build   # next build --turbopack
npm run start   # next start
npm run lint    # eslint
```

---

## 2. Folder & File Structure (`frontend/src/`)

```text
frontend/
├── context.md
├── eslint.config.mjs
├── next.config.ts
├── package.json
├── postcss.config.mjs
├── tsconfig.json
└── src/
    ├── app/
    │   ├── favicon.ico
    │   ├── globals.css
    │   ├── layout.tsx
    │   ├── page.tsx                              # Route: / (Landing Page)
    │   └── ops/
    │       └── page.tsx                          # Route: /ops (Operations Control Tower)
    ├── components/
    │   ├── alerts/
    │   │   └── AlertsPanel.tsx                   # Incident feed & acknowledge toggles
    │   ├── customer/
    │   │   └── .gitkeep                          # Reserved for future /order customer app
    │   ├── dashboard/
    │   │   ├── DarkStoresPanel.tsx               # 5 South-East Bengaluru store capacity cards
    │   │   ├── KpiCardsGrid.tsx                  # 4 shift-snapshot KPI tiles
    │   │   ├── LandingCapabilities.tsx           # Editorial 4-capability index on /
    │   │   ├── LandingExperienceClient.tsx       # Client orchestrator for /
    │   │   ├── OpsControlTowerClient.tsx         # Client orchestrator for /ops
    │   │   ├── OpsSettingsPanel.tsx              # Local browser UI preferences
    │   │   └── PerformanceAnalyticsSection.tsx   # SC-01 benchmarks + simulated charts
    │   ├── layout/
    │   │   ├── LandingHeader.tsx                 # Top nav bar on /
    │   │   ├── OpsHeader.tsx                     # Sticky search/status/alerts header on /ops
    │   │   ├── OpsIcons.tsx                      # Shared inline SVG brand mark & UI icons
    │   │   └── OpsSidebar.tsx                    # Responsive 8-module navigation sidebar
    │   ├── maps/
    │   │   ├── LiveOperationsMap.tsx             # /ops South-East Bengaluru schematic map
    │   │   └── SimulatedLogisticsNetwork.tsx     # / animated scenario network centerpiece
    │   ├── orders/
    │   │   └── OrderOverviewSection.tsx          # 5-stage order pipeline + sample queue table
    │   ├── riders/
    │   │   └── RiderOverviewTable.tsx            # Filterable fleet table + progress/work cap
    │   └── simulation/
    │       └── SimulationLabPreview.tsx          # Reserved SC-01/02/03 workspace preview
    ├── config/
    │   └── env.ts
    ├── constants/
    │   └── index.ts                              # APP_NAME, OPS_NAV_ITEMS, semantic badge tokens
    ├── hooks/
    │   └── .gitkeep
    ├── lib/
    │   └── index.ts                              # cn() class-merging utility
    ├── services/
    │   ├── api/.gitkeep
    │   ├── websocket/.gitkeep
    │   └── mock/
    │       ├── landingNetwork.ts                 # 5-store SE-BLR topology, 3 scenarios, SC-01 benchmarks
    │       └── opsControlTower.ts                # Mock shift data + VERIFIED_SC01_BENCHMARKS
    ├── stores/
    │   └── .gitkeep
    └── types/
        └── index.ts                              # Shared domain & UI TypeScript contracts
```

---

## 3. Design System & Current Visual State

### Palette & Typography (`src/app/globals.css` & `src/constants/index.ts`)

The frontend follows an **Architectural Telemetry** design direction (deep charcoal/obsidian surfaces with restrained semantic accents, tabular numerals, and reduced-motion accessibility):

| Role | Token | Hex / Value | Usage |
| :--- | :--- | :--- | :--- |
| Deep Canvas | `--void` | `#080b0f` | Map wells, header backdrop, footer |
| Primary Ground | `--graphite` | `#0d1117` | Page background + `.telemetry-backdrop` (`56px` hairline grid) |
| Panel Surface | `--panel-dark` | `#121821` | Command containers, sidebar, scenario console |
| Elevated Track | `--track-dark` | `#19222d` | Progress bar tracks, active nav background |
| Hairline Border | `--rule-dark` | `#232f3d` | `1px` borders and horizontal/vertical dividers |
| Typography | `--surface` / `--soft-dark` / `--muted-dark` | `#edf1f5` / `#8c9ba8` / `#5d6c7a` | Display titles, body copy, technical metadata |
| Muted Amber (PULSE) | `--pulse` / `--amber-text` | `#d99b26` / `#ebb64e` | Primary CTAs, active PULSE routes/riders, active highlights |
| Steel Slate (Baseline) | `--base` | `#68859a` | Baseline riders, baseline comparison bars |
| Steel Teal (Rain/Batch) | `--rain` | `#458996` | Monsoon rain regime, `k <= 2` / `k <= 3` batched trips |
| Restrained Red (Alarm) | `--alarm` / `--alarm-text` | `#c94a38` / `#e68576` | Critical alerts, `DS-1` stock-out watch, delayed riders |
| Muted Sage (Ok) | `--ok` / `--ok-text` | `#3a9470` / `#74c6a3` | Verified `SC-01` improvements, nominal status |

### Visual Migration Status

* **`/` (Landing Page):** Fully upgraded to the **Architectural Telemetry** dark-charcoal system (`Stage 1` + `Stage 2`).
* **`/ops` (Operations Control Tower):** Currently uses the **Graphite Command Frame + Daylight Map** intermediate styling (`#EAEEEC` light map canvas, `#F7F9F8` Alerts feed & `SC-01` benchmark tiles, `#10171D`/`#162029` graphite shell, `TONE_BADGE_CLASSES` light wash pills). Upgrading `/ops` to match the dark **Architectural Telemetry** tokens (`Stage 3`) is pending user approval.

---

## 4. Implemented Features & Routes

### Route 1: `/` — Introduction & Interactive Network Experience (`src/app/page.tsx`)

1. **Header (`LandingHeader.tsx`):** Sticky obsidian bar with `PULSE` wordmark, `Predictive Unified Logistics & Synchronized Execution`, section anchors (`01 // NETWORK`, `02 // BENCHMARKS`, `03 // ARCHITECTURE`), and `Enter control tower →` link to `/ops`.
2. **Hero & `SC-01` Summary Strip (`LandingExperienceClient.tsx`):** Bold `Bricolage Grotesque` headline (*"A smarter way to orchestrate urban deliveries."*), operational scope tag (`SE-BLR // 5 dark stores // ~66 riders // 3,596±52 daily orders`), unboxed 3-column hairline `SC-01` 5-seed summary (`10.10±0.20 min`, `63.52±1.18%` strict ≤10m, `0 cancels`, `haversine_1.32x`), and primary `/ops` CTA.
3. **Centrepiece Animated Logistics Network (`SimulatedLogisticsNetwork.tsx`):**
   * Dark-slate (`#0B1016`) schematic map of **South-East Bengaluru** displaying the 5 dark stores projected from relative simulator coordinates (`sc01_monsoon_stockout.yaml`, explicitly non-GPS):
     * `DS-1 Koramangala` — `Sim (2.2, 3.0) km`
     * `DS-2 HSR Layout` — `Sim (3.7, 2.1) km`
     * `DS-3 Indiranagar` — `Sim (2.5, 4.6) km`
     * `DS-4 BTM Layout` — `Sim (1.4, 1.7) km`
     * `DS-5 Bellandur` — `Sim (4.8, 3.5) km`
   * **Smooth `requestAnimationFrame` Rider Loops:** S-curve sinusoidal easing (`0.5 - 0.5 * cos(πt)`) along 8 quadratic Bezier corridors to 8 South-East Bengaluru destinations (`Domlur`, `100ft Rd`, `Ejipura`, `Ecospace`, `Sarjapur Jn`, `HSR Sec 2`, `Silk Board`, `BTM 2nd Stg`), with `Pause / Resume loop` and `prefers-reduced-motion` support.
   * **3 Interactive Scenarios (coupled to `Scenario Console`):**
     * `01 Baseline dispatch` — 5 active steel-slate corridors (`24.28±0.99 min avg`, `46.61±0.84%` strict ≤10m SLA, `81.4` stock-out cancels).
     * `02 PULSE optimization` — All 8 corridors active with muted-amber PULSE and teal micro-batched riders (`10.10±0.20 min avg (-58.4%)`, `63.52±1.18%` strict ≤10m SLA / `74.27±1.60%` promised, `0 cancellations`, `37.87%` vs `47.75%` util — higher throughput per active rider-hour, H3 repo defaulted OFF).
     * `03 Monsoon & stock-out recovery` — Cool teal rain wash (`16.0 km/h cap · k <= 2`), `DS-1 Koramangala` flagged in restrained red (`Stock-out 35% · Swapping`), and live visual route failover (`FAILOVER: DS-3 → EJIPURA`).
   * **Click-to-Inspect Store:** Clicking any dark store highlights its outgoing routes and displays store metadata in the bottom inspector bar (`Clear` resets).
4. **Verified `SC-01` Benchmark Ledger & Disruption Timeline (`LandingExperienceClient.tsx`):**
   * Asymmetric `4` / `8` ledger comparing `BaselinePolicy` vs. `PULSE` across verified 5-seed `SC-01` (`2026–2030`, `3,596±52` orders, `routing_mode="haversine_1.32x"`) metrics with `500ms`-eased dual bars.
   * 4-step horizontal timeline explaining **01 Disruption Trigger → 02 Baseline Impact → 03 PULSE Recovery → 04 Verified Outcome**, with an `Inspect Stage 03 on map ↑` trigger.
5. **Architectural Capabilities & Closing CTA (`LandingCapabilities.tsx`):** Asymmetric `5` / `7` editorial split detailing *Dynamic route optimization*, *Intelligent rider allocation*, *Dark store synchronization*, and *Predictive exception recovery*, followed by a closing `/ops` entry deck.

### Route 2: `/ops` — Operations Control Tower (`src/app/ops/page.tsx`)

1. **Responsive Shell (`OpsSidebar.tsx`, `OpsHeader.tsx`, `OpsControlTowerClient.tsx`):**
   * 8 working sidebar views: `Overview`, `Live operations`, `Orders`, `Riders`, `Dark stores`, `Alerts`, `Simulation lab`, `Settings` (with mobile slide-over drawer).
   * Global search field dynamically filtering map nodes, dark stores, orders, riders, and alerts.
   * Synchronized active alert counter across the Alerts feed, sidebar badge, and header bell button.
2. **Shift Snapshot KPIs (`KpiCardsGrid.tsx`):** Displays `3,596` Total orders (matching `SC-01` 5-seed mean `3,596±52`), `66` Active riders, `2,840` Completed deliveries, and `120` Pending orders clearly labelled as simulated mid-shift snapshot figures.
3. **Live Operations Dispatch Schematic (`LiveOperationsMap.tsx`):** Interactive South-East Bengaluru schematic with `Routes on/off`, `Drop-offs on/off`, search highlighting/dimming, and click-to-inspect details for stores, riders, and drop-off pins.
4. **Alerts Feed (`AlertsPanel.tsx`):** 3 illustrative operational alerts (delayed delivery `ORD-8829`, high volume `DS-3 Indiranagar`, low-stock watch `DS-1 Koramangala`) with severity indicators and acknowledge/reopen actions.
5. **Order Overview (`OrderOverviewSection.tsx`):** 5-colour pipeline distribution bar, 5 clickable stage filter cards, `Show all stages` reset, and sample orders table.
6. **Rider Overview (`RiderOverviewTable.tsx`):** Filterable table (`All`, `On Route`, `Delayed`, `Picking Up`, `Standby`) displaying `Rider ID`, `Assigned orders`, `Current status`, `Delivery progress` (`500ms` bars), and continuous work-time guardrails (`.../120m work`).
7. **Performance Analytics (`PerformanceAnalyticsSection.tsx`):** Separates **Verified `SC-01` (`Seed 2026`) Baseline vs. PULSE** comparison tiles from 3 simulated shift visualizations (*Orders over time* interactive SVG chart, *Delivery performance* SLA bands, *Rider utilization* across the 5 hubs).
8. **Secondary Views:** `DarkStoresPanel.tsx` (5 store cards with bay utilization & SKU stock health), `SimulationLabPreview.tsx` (static `SC-01`/`SC-02`/`SC-03` preview, backend not connected), and `OpsSettingsPanel.tsx` (local UI toggle controls).

---

## 5. Data Provenance Rules

1. **Verified Benchmarks (`VERIFIED_BENCHMARK_RESULTS` / `VERIFIED_SC01_BENCHMARKS`):** Sourced verbatim from 5-seed Python runs (`2026–2030`, sample std `ddof=1`, `routing_mode="haversine_1.32x"`, `enable_repositioning=False`) in `results/scorecard.json` and `results/ablation.json` (`opsControlTower.ts` derives `VERIFIED_SC01_BENCHMARKS` directly from `verifiedBenchmarks.ts`).
2. **Simulated Operational Data (`MOCK_*`, `SIMULATED_*`):** Static illustrative figures and relative `(x, y)` schematic coordinates—never represented as live GPS or real-time backend telemetry.
3. **Backend Integration:** FastAPI REST/WebSocket client wired (`src/services/api/`, `PulseOpsContext.tsx`) with graceful offline fallback explicitly labeled via `ProvenanceBadge`.

---

## 6. Implemented Routes & Remaining Notes

* **Active Routes:** `/` (Landing), `/ops` (Control Tower & Simulation Lab), `/order` (mobile-first Customer Ordering wired to `POST /api/v1/checkout/quote` & `POST /api/v1/orders`, decomposed ETA + 80% CI, `O(1)` SKU swap modal, overload-only flex nudges), `/picker` (Dark-store Picker console), `/rider` (Rider task & safety console).
* **5-Seed Notes:** `SC-02` `baseline_with_swaps` (`₹49.30±0.79`) was `₹0.23` below Rapid Flow (`₹49.53±0.69`, vs pure Baseline `₹50.15±0.73`). `SC-03` ETA MAE is honestly reported `0/5` FAIL vs `<2.0m` (`2.720±0.121m`, oracle floor `2.283m`). `H3DemandRepositioner` is defaulted OFF (`enable_repositioning=False`) after 5-seed ablation.
* **Optional Enterprise Modules:** `MultiCityModal.tsx`, `CfoUnitEconomicsCard.tsx`, `McpAdminCard.tsx`, `PitchStorybar.tsx`, `ReplayAuditPanel.tsx` (Phases 1–5 extensions).
* **Build Font Fetch:** `next/font/google` fetches `Bricolage Grotesque` and `Hanken Grotesk` over HTTPS during `npm run build` if not cached locally.
