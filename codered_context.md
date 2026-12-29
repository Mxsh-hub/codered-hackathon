# Project Context & Specification

## 1. Objective & Scope

### Core Goal
Build **PULSE** (*Predictive Unified Logistics & Synchronized Execution*), an end-to-end quick-commerce optimization, deterministic city-zone digital twin simulator, and live operations platform for **CODERED'26**. PULSE resolves 10-minute delivery breakdowns across dark stores, picking, inventory, and rider dispatch during evening demand surges, monsoon rain, fleet shortages, and SKU stock-outs in an Indian metro cluster (South-East Bengaluru: ~36 km², 5 dark stores, ~66 average active riders, 3,456–4,025 orders/day).

### Required Deliverables
1. **End-to-End Operational Innovation (PULSE Engine):** Unified 15-second rolling-horizon optimizer coupling congestion/inventory-aware dynamic store routing, stock-out recovery (SKU swaps + failover), JIT pick–dispatch synchronization, spatio-temporal micro-batching ($k \le 3$ dry, $k \le 2$ rain), en-route rider lookahead assignment, decomposed queue-aware ETA prediction, proactive H3 rider rebalancing, checkout flexible-slot nudges, and hard safety/fairness guardrails.
2. **Deterministic City-Zone Digital Twin Simulator:** Simulates 5 Bengaluru dark stores, 60–78 active riders across 4 overlapping shifts, ~3,456–4,025 orders/day across `SC-01`/`SC-02`/`SC-03`, SKU-level stock-out disruptions, reproducible Haversine road-detour routing (`routing_mode="haversine_1.32x"`, zero-setup benchmark default; optional OSRM Docker profile), and hard physics-enforced safety constraints.
3. **Fair Baseline Comparison:** 5-seed identical-seed comparison (`2026–2030`, sample std `ddof=1`) against `BaselinePolicy` (Nearest Store + FIFO Picking + 1:1 Nearest Idle Rider + Static Heuristic ETA) and `baseline_with_swaps` across 3 deterministic scenarios (`SC-01`, `SC-02`, `SC-03`).
4. **Live Operations Control Tower, Role Consoles & Customer Prototype:** Next.js 15 app serving `/ops` (Control Tower with A/B comparison, alerts, disruption toggles, kill-switch), `/order` (mobile-first customer ordering wired to `POST /api/v1/checkout/quote` and `POST /api/v1/orders` with decomposed ETA, 80% conformal CI, `O(1)` SKU swap modal, and overload-only flex nudges), `/picker` (dark-store picker console), and `/rider` (rider task & safety console).
5. **Reproducible Verification & Pitch Deck:** Automated safety/latency audit harness (`Pytest` + SHA-256 Parquet manifests), 12-week Bengaluru pilot plan, and a finalized **10-slide CODERED'26 pitch deck** (`PULSE_CODERED26_10Pages.pptx`).

### Verified 5-Seed Evaluation Benchmarks (`SC-01`, `SEEDS=2026–2030`, `3,596.0 ± 52.08` Orders, `routing_mode="haversine_1.32x"`, `enable_repositioning=False`)
> Source of truth: `results/scorecard.csv`, `results/scorecard.json`, `results/ablation.csv`, `results/ablation.json`, and `results/parquet/sc-0{1,2,3}/*/manifest.json` (`sample_ddof1`). Headline SLA is strictly **identical-clock `<= 10.0 min`** (`strict_10min_pct`); flex-extended `promised_sla_min` and actual billed nudge credits are reported separately.

| Criterion | Challenge Target | Baseline (5-seed) | Rapid Flow / PULSE (5-seed) | Status |
| :--- | :--- | :---: | :---: | :---: |
| Avg Delivery Time | $\ge 15\%$ lower | `24.28 ± 0.99 min` | **`10.10 ± 0.20 min`** (`-58.4%`) | PASS |
| P90 Tail Delivery Time | Minimize | `60.26 ± 3.74 min` | **`15.70 ± 0.78 min`** (`-74.0%`) | PASS |
| **Strict $\le 10$-Min SLA (Headline)** | Higher (identical clock) | `46.61 ± 0.84%` | **`63.52 ± 1.18%`** (`+16.9 pp`) | PASS |
| Promised SLA (`within_promised_sla_pct`) | Transparent separate metric | `47.45 ± 0.84%` | `74.27 ± 1.60%` | Reported |
| Rain $\le 14$-Min SLA (identical clock) | Resilient | `5.34 ± 1.42%` (`n=645.8`) | **`37.48 ± 5.99%`** (`n=727.2`, `+32.1 pp`) | PASS |
| Monsoon Rain Avg / Promised SLA | Resilient | `42.02 ± 1.79m` / `5.34%` | `16.30 ± 0.80m` / `53.96 ± 5.15%` | PASS |
| Fill Rate (`fill_rate_pct`) / Cancels | Maximize / Zero loss | `97.73 ± 0.22%` (`81.4` canc) | **`100.00 ± 0.00%`** (`0.0` canc) | PASS |
| Completed Fulfillment (incl. tail) | Maximize | `95.15 ± 0.55%` (`3,421.4`) | **`100.00 ± 0.00%`** (`3,596.0`) | PASS |
| Cost / Completed Order (incl. actual flex) | $\le$ Baseline | `₹52.73 ± 0.41` | **`₹50.20 ± 0.39`** (`-4.8%`, `5/5` win) | PASS |
| Actual Flex Nudge Spend / Avg Credit | Honest billed offer | `₹0.00` (`0` nudges) | **`₹5,377.20 ± 168.08`** (`281.6` nudges, `₹19.10` wtd avg) | PASS |
| Travel Distance / Order | Lower | `2.463 ± 0.018 km` | **`1.758 ± 0.027 km`** (`-28.6%`) | PASS |
| Rider Utilization (`rider_utilization_pct`)* | Honest active share | `47.75 ± 0.73%` | **`37.87 ± 0.71%`** (`1.162x` avg batch) | Reported |
| Checkout ETA MAE | `< 2.0 min` | `18.995 ± 1.006 min` | **`1.713 ± 0.082 min`** (`-91.0%`) | PASS (`5/5`) |
| Dispatch Latency (P99 full day) | `< 2,000 ms` (`400 ms` cap) | `1.711 ms` (ablation) | **`263.61 ± 56.82 ms`** | PASS (`5/5`) |
| Rider Safety (Continuous Work Cap) | $\le 120.0\text{ min}$ | Compliant | **`107.85 ± 2.33 min`** | PASS (`5/5`) |
| Speed Compliance (Dry `28` / Rain `18`) | `100%` | `100%` | **`100%`** | PASS (`5/5`) |
| Workload Fairness (Gini) | Lower = Fairer | `0.1582 ± 0.0131` | **`0.1286 ± 0.0075`** (`-18.7%`) | PASS |

*\*`rider_utilization_pct` nuance: Rapid Flow shows **lower** active duty % (`37.87%` vs `47.75%` on `SC-01`, `35.53%` vs `38.30%` on `SC-02`, `41.52%` vs `49.44%` on `SC-03`) because micro-batching and shorter routes complete the same or more orders in less total rider-time — i.e., **higher throughput efficiency per active rider-hour**.*

### Multi-Scenario 5-Seed Generalization (`2026–2030`, `routing_mode="haversine_1.32x"`, `enable_repositioning=False`)
- **`SC-01` (Evening Surge + Monsoon + DS-1 Stock-Out, `3,596.0 ± 52.08` orders):** Pure Baseline `₹52.73 ± 0.41`, `baseline_with_swaps` `₹51.90 ± 0.39` (`26.6` cancels, `26.64m` avg) vs Rapid Flow **`10.10 ± 0.20m` / `63.52 ± 1.18%` strict ≤10m (`74.27%` promised) / `100.0%` fill (`0` cancels, `54.8` swaps, `26.6` failovers) / `₹50.20 ± 0.39` / `1.713 ± 0.082m` MAE / `5/5` Safety PASS** (`manifest`: `results/parquet/sc-01/lockstep-sc-01-1c7a95d6/manifest.json`).
- **`SC-02` (Dry Peak + DS-1 Stock-Out, `3,455.8 ± 87.33` orders):** Pure Baseline `9.12 ± 0.10m` / `69.56 ± 1.25%` strict ≤10m (`98.43%` fill, `54.4` cancels) / `₹50.15 ± 0.73` / `3.844 ± 0.101m` MAE vs Rapid Flow **`8.62 ± 0.09m` / `75.24 ± 1.36%` strict ≤10m (`75.85%` promised) / `100.0%` fill (`0` cancels, `42.4` swaps, `12.0` failovers) / `₹49.53 ± 0.69` (`-1.25%`, `5/5` win vs pure Baseline) / `1.227 ± 0.034m` MAE / `35.8 ± 15.4` nudges (`₹397.60`, `₹11.11` wtd avg) / `35.53%` util (vs `38.30%`) / `55.65ms` P99 / `99.85m` max consec / `5/5` Safety PASS**. *Honest comparison:* `baseline_with_swaps` averaged **`₹49.30 ± 0.79`** (`₹0.23` lower than Rapid Flow `₹49.53 ± 0.69`) because `baseline_with_swaps` ran `0` flex nudges and `12.0` fewer rescued failover trips, while delivering slower (`9.23m` vs `8.62m`), lower strict ≤10m SLA (`68.60%` vs `75.24%`), and higher cancels (`12.0` vs `0.0`).
- **`SC-03` (Extreme Surge + 110m Rain + 70m Stock-Out, `4,024.8 ± 100.0` orders, uncontended):** Pure Baseline `32.10 ± 0.48m` / `48.47 ± 1.42%` strict ≤10m (`2.65 ± 0.98%` rain ≤14m, `97.12%` fill, `115.8` cancels) / `₹51.94 ± 0.50` / `26.830 ± 0.468m` MAE (`baseline_with_swaps` `₹50.62 ± 0.67`) vs Rapid Flow **`12.51 ± 0.29m` (`-61.0%`) / `P90 25.17 ± 1.53m` (`-72.7%` vs Baseline `92.31 ± 2.05m`) / `57.06 ± 0.81%` strict ≤10m (`65.21%` promised) / `14.96 ± 1.65%` rain ≤14m (`n=1,015.8`) / `100.0%` fill (`99.99%` completed, `0` cancels, `80.2` swaps, `35.6` failovers) / `₹47.98 ± 0.67` (`-7.6%`, `5/5` win) / `410.0 ± 14.3` nudges (`₹7,993.20`, `₹19.50` wtd avg) / `41.52%` util (vs `49.44%`) / `109.65m` max consec / `280.52 ± 59.36ms` P99 (max `356.63ms`) / `2.720 ± 0.121m` MAE**. **Honest Safety Audit: `0/5` FAIL on `eta_mae_min < 2.0m` only** (speed, work cap, breaks, batch cap, and latency all PASS). Even a future-peeking oracle `(10m-bucket, store_id)` mean on `SC-03` hits an irreducible **`MAE = 2.283m` floor** (`2.489m` 10m-bucket mean), so our non-leaky model sits `~0.44m` above the theoretical floor with near-zero bias (`~+0.16m`).

### 5-Seed 6-Arm `SC-01` Ablation & H3 Repositioning Honesty Gate (`results/ablation.json`)
| Arm | Avg (m) | P90 (m) | Strict $\le 10$m | Rain $\le 14$m | Cancels | Flex / Spend | Cost/Ord | Km/Ord | Util% | ETA MAE | Gini | Safety |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `full_pulse` (H3 repo OFF) | `10.10±0.20` | `15.70±0.78` | `63.52±1.18%` | `37.48±5.99%` | `0.0` | `281.6` / `₹5,377.20` | `₹50.20±0.39` | `1.758` | `37.87%` | `1.713±0.082m` | `0.1286` | `5/5` |
| `no_batching` (`k=1`) | `12.62±0.47` | `27.97±2.15` | `60.31±1.03%` | `22.54±4.76%` | `0.0` | `342.8` / `₹6,744.80` | `₹49.69±0.42` | `1.944` | `41.32%` | `2.195±0.124m` | `0.1116` | `0/5` |
| `no_jit_lookahead` | `11.34±0.17` | `17.68±0.60` | `51.23±1.09%` | `24.49±2.78%` | `0.0` | `294.8` / `₹5,660.40` | `₹50.04±0.35` | `1.805` | `38.64%` | `1.847±0.071m` | `0.1302` | `5/5` |
| `no_rebalance` | `10.10±0.20` | `15.70±0.78` | `63.52±1.18%` | `37.48±5.99%` | `0.0` | `281.6` / `₹5,377.20` | `₹50.20±0.39` | `1.758` | `37.87%` | `1.713±0.082m` | `0.1286` | `5/5` |
| `baseline_with_swaps` | `26.64±1.07` | `69.30±4.28` | `46.51±0.84%` | `4.92±1.23%` | `26.6` | `0.0` / `₹0.00` | `₹51.90±0.39` | `2.452` | `47.75%` | `21.360±1.094m` | `0.1592` | `5/5` |
| `baseline` | `24.28±0.99` | `60.26±3.74` | `46.61±0.84%` | `5.34±1.42%` | `81.4` | `0.0` / `₹0.00` | `₹52.73±0.41` | `2.463` | `47.75%` | `18.995±1.006m` | `0.1582` | `5/5` |

- **H3 Repositioning Decision (`enable_repositioning=False` default):** After tightening `engine/core/repositioner.py` (10m cooldown, 1.4km non-overlapping supply radius, rain/crisis guard, origin surplus >=2, 2.0km cap), 5-seed ablation showed **`0.000` delta on all 8 operational metrics on `SC-01`** and a sub-noise mixed wash on `SC-03` (`avg -0.014m`, `p90 -0.008m`, `strict10 +0.10pp`, `cost -₹0.02`, `km -0.002`, vs `rain14 -0.22pp`, `eta_mae +0.016m`, `gini +0.0012` slightly worse). Therefore `H3DemandRepositioner` is **defaulted OFF (`enable_repositioning=False`)** and remains opt-in for experiments.

---

## 2. Tech Stack & Environment

### Core Runtime & Libraries
- **Backend & Simulation:** Python `3.11+`, `FastAPI`, `Uvicorn` (`uvloop`), `Pydantic v2`, `SimPy`, `NumPy`, `Pandas`, `Pytest`, `PyArrow` (`Parquet`).
- **Geospatial & Routing:** `OSMnx` / `OSRM` optional Docker profile (`--profile osrm`); **reproducible zero-setup benchmark default is `routing_mode="haversine_1.32x"`**, plus `h3` (`H3-py` Resolution 8).
- **Optimization & ML:** `Google OR-Tools` (`HiGHS` MILP solver), `SciPy` (`scipy.optimize.linear_sum_assignment`), `LightGBM`, `ONNX Runtime`, `MAPIE` (Split-Conformal intervals).
- **Frontend:** `Next.js 15` (App Router), `React 19`, `TypeScript`, `MapLibre GL JS`, `Deck.gl` (WebGL2), `Zustand`, `TanStack Query`, `Zod`, `Tailwind CSS`, `shadcn/ui`, `ECharts` / `Recharts`.
- **Databases & Storage:** `Redis 7` (Streams, GEO, Lua atomic scripts), `PostgreSQL 16` + `TimescaleDB` + `PostGIS`, `MinIO` / S3-compatible object storage (Parquet logs).
- **Infra & Observability:** `Docker Compose`, `Kubernetes` (`Helm`), `Prometheus`, `Grafana`, `OpenTelemetry`, `GitHub Actions`.
- **Deck Generation Tooling:** `python-pptx`, `matplotlib`, `Pillow`, `numpy`.

### Performance & Hardware Constraints
- Dispatch solver hard wall-clock budget: `< 400 ms` incumbent cap (strict requirement `< 2,000 ms` at `500+` concurrent active orders).
- Routing lookup: `routing_mode="haversine_1.32x"` is the zero-setup reproducible benchmark mode (stamped explicitly in KPIs/scorecards; never spoofed as OSRM when OSRM is inactive). Optional local `osrm-bengaluru` Docker profile (`--profile osrm`) is available on port `5000`.
- Checkout quote P99 latency: `< 60 ms` (ONNX ETA inference `< 5 ms`, Redis state `< 1 ms`).
- Control Tower map rendering: `60 FPS` via WebGL2 (`Deck.gl`) with transient Zustand writes bypassing React VDOM re-renders.

### Required `.env` Keys (Names Only)
```ini
APP_ENV
API_HOST
API_PORT
CORS_ORIGINS
DATABASE_URL
POSTGRES_USER
POSTGRES_PASSWORD
POSTGRES_DB
REDIS_URL
OSRM_BASE_URL
MINIO_ENDPOINT
MINIO_ACCESS_KEY
MINIO_SECRET_KEY
MINIO_BUCKET
ONNX_ETA_MODEL_PATH
DEFAULT_SCENARIO_SEED
SOLVER_WALL_CLOCK_CAP_MS
PROMETHEUS_MULTIPROC_DIR
OTEL_EXPORTER_OTLP_ENDPOINT
NEXT_PUBLIC_API_BASE_URL
NEXT_PUBLIC_WS_BASE_URL
NEXT_PUBLIC_MAP_STYLE_URL
COPILOT_LLM_API_KEY
COPILOT_LLM_MODEL
```

---

## 3. Architecture & Data Flow

### 4-Plane System Design
1. **Frontend Plane (`Next.js 15` in `frontend/`):**
   - `/ops`: Live Control Tower with split-screen A/B mode, Simulation Lab, Alerts, Dark Stores, Riders, Orders, and optional enterprise panels.
   - `/order`: Mobile-first Customer Prototype (`POST /api/v1/checkout/quote` + `POST /api/v1/orders`, decomposed ETA + 80% CI, `O(1)` SKU swap modal, overload-only flex nudge, honest `ProvenanceBadge` offline fallback).
   - `/picker`: Dark-store picker handheld workflow console.
   - `/rider`: Rider task queue & fatigue safety console.
2. **Backend Plane (`FastAPI` + `Redis Streams` + `SimPy`):**
   - `api-gateway` (Port `8000`): REST/WebSocket gateway, checkout quotes, operator overrides.
   - `pulse-core-engine` (Port `8001`): Decoupled optimization engine + `DispatchPolicy` + Regime State Machine (`15s` tick).
   - `osrm-bengaluru` (Port `5000`, optional `--profile osrm`): Optional local Bengaluru OSM road graph; benchmarks default to `routing_mode="haversine_1.32x"`.
   - **Hot vs. Cold Separation:** Hot dispatch path reads strictly from Redis / in-memory mirror (`< 50 ms`). Cold telemetry persistence to TimescaleDB & Parquet runs asynchronously via Redis Streams consumer groups (`stream:orders`, `stream:ticks`, `stream:disruptions`).
3. **AI / ML & OR Plane:**
   - **Hot Path (`< 400 ms` cap):** LightGBM/ONNX + Little's Law queueing + MAPIE Conformal CI + EWMA online residual drift (`eta_ewma_err`); `O(1)` SKU substitution graph; Rolling-Horizon Micro-Batching (angular pruning + exact micro-TSP + HiGHS MILP). Proactive `H3DemandRepositioner` is implemented and opt-in (`enable_repositioning=False` default after 5-seed ablation showed `0.000` delta on `SC-01` and sub-noise wash on `SC-03`).
   - **Async Path (`1–3 s`, Optional):** Read-only Operations Copilot LLM for incident root-cause summaries (strictly OFF the dispatch/checkout hot path).
4. **Polyglot Storage Plane:**
   - **Hot (`Redis 7`):** `riders:geo:{session_id}` (GEO), `store:{id}:sku_stock` (Lua atomic decrement), `store:{id}:metrics` (pick queues, EWMA state), Redis Streams.
   - **Warm (`PostgreSQL 16 + TimescaleDB + PostGIS`):** Transactional orders, dark stores, 1,500 SKUs, substitution graph, 15s hypertable telemetry & rider safety logs.
   - **Cold (`MinIO / Parquet`):** Immutable run replays (`orders.parquet`, `rider_safety_ticks.parquet`, `solver_latency.parquet`) + `manifest.json` (SHA-256 hashes).

### End-to-End Hot-Path Data Flows
- **Checkout Quote (`< 60 ms` warm P95):** `POST /api/v1/checkout/quote` -> Haversine `1.32x` distance lookup (or optional OSRM) + hot stock/queue read -> Hysteresis Store Router (detects stock-out -> `O(1)` SKU swap) -> Decomposed ETA + Conformal CI + overload-only Flex-Slot check -> JSON response.
- **15s Dispatch Tick (`55.65–280.52 ms` P99 across 5-seed `SC-01..03`):** SimPy/Clock fires tick -> Hard Physics updates breaks (`>= 90m -> 15m`) & clamps speed (`16 km/h` rain / `25.5 km/h` dry) -> Stage A: Per-store slack sort + angular/proximity pruning + exact micro-TSP ($k! \le 6$) -> Stage B: Global HiGHS MILP set-partitioning matching (marginal lateness cost, zero starvation) to idle + en-route riders with safety lookahead (`<= 118m`) & Gini penalty -> Commands applied -> Tick published via EventBus/Redis Streams -> WebSocket fan-out + async persistence.

### Target Repository Structure
```text
pulse-qcommerce/
├── CONTEXT.md
├── docker-compose.yml
├── .env.example
├── data/
│   ├── osm/                         # Cached Bengaluru OSMnx graph & OSRM .osrm files
│   └── scenarios/
│       ├── sc01_monsoon_stockout.yaml
│       ├── sc02_dry_peak_stockout.yaml
│       └── sc03_extreme_surge_rain.yaml
├── engine/
│   ├── simulator/                   # SimPy twin, 5 Bengaluru stores, NHPP demand, safety physics
│   ├── policies/
│   │   ├── base.py                  # DispatchPolicy Protocol
│   │   ├── baseline.py              # Nearest Store + FIFO + 1:1 Idle Rider + Static ETA
│   │   └── pulse/                   # store_router.py, jit_picker.py, batch_solver.py, repositioner.py
│   ├── eta/                         # decomposed_eta.py, train_lgbm.py, conformal.py
│   └── evaluation/                  # kpi.py, unit_economics.py, safety_audit.py
├── api/
│   ├── main.py                      # FastAPI gateway + WS fan-out
│   ├── routes/                      # checkout.py, ops.py, benchmarks.py, copilot.py
│   └── schemas.py                   # Pydantic v2 contracts
├── frontend/
│   └── src/
│       ├── app/                     # page.tsx, ops/page.tsx, order/page.tsx, picker/page.tsx, rider/page.tsx
│       ├── components/              # map/layers/*, ops/*, customer/*
│       ├── stores/                  # useTelemetryStore.ts, usePlaybackStore.ts
│       └── lib/                     # wsClient.ts, contracts.ts
├── benchmarks/
│   ├── run_suite.py                 # Multi-scenario Baseline vs PULSE + safety verification
│   ├── run_ablation.py              # Causal module ablation study
│   └── stress_latency.py            # 550+ concurrent active order latency benchmark
├── observability/                   # prometheus.yml, grafana/dashboards/*.json
└── deck/
    ├── build_pulse_ppt_10pages.py
    ├── update_page6.py
    ├── update_page9.py
    └── PULSE_CODERED26_10Pages.pptx
```

---

## 4. Schemas, Contracts & Key Implementations

### 4.1 PostgreSQL 16 + TimescaleDB + PostGIS Schema
```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE simulation_runs (
    run_id          UUID PRIMARY KEY,
    scenario_id     VARCHAR(32) NOT NULL,
    policy_mode     VARCHAR(32) NOT NULL,
    rng_seed        INTEGER NOT NULL,
    config_sha256   CHAR(64) NOT NULL,
    started_at      TIMESTAMPTZ DEFAULT NOW(),
    summary_kpis    JSONB,
    safety_passed   BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE dark_stores (
    store_id        SMALLINT PRIMARY KEY,
    name            VARCHAR(64) NOT NULL,
    location        GEOGRAPHY(POINT, 4326) NOT NULL,
    catchment_geom  GEOGRAPHY(POLYGON, 4326),
    picker_capacity SMALLINT NOT NULL
);

CREATE TABLE skus (
    sku_id          INT PRIMARY KEY,
    name            VARCHAR(128) NOT NULL,
    category        VARCHAR(64) NOT NULL,
    abc_class       CHAR(1) CHECK (abc_class IN ('A','B','C')),
    price_inr       NUMERIC(8,2) NOT NULL,
    weight_kg       NUMERIC(5,2) NOT NULL,
    zone            VARCHAR(32) NOT NULL
);

CREATE TABLE sku_substitutes (
    sku_id          INT REFERENCES skus(sku_id),
    sub_sku_id      INT REFERENCES skus(sku_id),
    similarity      REAL NOT NULL,
    PRIMARY KEY (sku_id, sub_sku_id)
);

CREATE TABLE orders (
    order_id         BIGINT NOT NULL,
    run_id           UUID REFERENCES simulation_runs(run_id),
    placed_at_min    REAL NOT NULL,
    customer_loc     GEOGRAPHY(POINT, 4326) NOT NULL,
    is_gated         BOOLEAN NOT NULL,
    assigned_store   SMALLINT REFERENCES dark_stores(store_id),
    sla_target_min   REAL NOT NULL,
    eta_pred_min     REAL NOT NULL,
    actual_deliv_min REAL,
    batch_size       SMALLINT DEFAULT 1,
    substituted      BOOLEAN DEFAULT FALSE,
    nudge_credit_inr NUMERIC(6,2) DEFAULT 0,
    status           VARCHAR(24) NOT NULL,
    PRIMARY KEY (run_id, order_id)
);

CREATE TABLE tick_telemetry (
    ts              TIMESTAMPTZ NOT NULL,
    run_id          UUID NOT NULL,
    sim_min         REAL NOT NULL,
    regime          VARCHAR(32) NOT NULL,
    active_orders   INT NOT NULL,
    backlog_count   INT NOT NULL,
    solver_ms       REAL NOT NULL,
    rolling_sla_pct REAL NOT NULL,
    rolling_eta_mae REAL NOT NULL
);
SELECT create_hypertable('tick_telemetry', 'ts', chunk_time_interval => INTERVAL '1 day');
CREATE INDEX idx_tick_run_sim ON tick_telemetry (run_id, sim_min DESC);

CREATE TABLE rider_telemetry (
    ts              TIMESTAMPTZ NOT NULL,
    run_id          UUID NOT NULL,
    rider_id        INT NOT NULL,
    status          VARCHAR(24) NOT NULL,
    speed_kmh       REAL NOT NULL,
    consec_work_min REAL NOT NULL,
    on_break        BOOLEAN NOT NULL,
    location        GEOGRAPHY(POINT, 4326) NOT NULL
);
SELECT create_hypertable('rider_telemetry', 'ts', chunk_time_interval => INTERVAL '1 day');
```

### 4.2 API Endpoints & WebSocket Telemetry Contract
- `POST /api/v1/checkout/quote` -> `{store_id, eta_point_min, eta_low_min, eta_high_min, decomposed_stages, stockout_swaps[], flex_slot_nudge?}`
- `POST /api/v1/orders` -> Atomic SKU decrement (Redis Lua) + inject into active session.
- `GET /api/v1/orders/{order_id}/track` -> Live stage timestamps, rider position, remaining ETA.
- `WS /ws/v1/ops/{session_id}` -> 15s tick stream + playback control frames (`1x`, `5x`, `20x`, `pause`).
- `POST /api/v1/ops/{session_id}/disruption` -> `{type: "RAIN"|"STOCKOUT"|"FLEET_DROP", store_id?, active: bool, params}`.
- `POST /api/v1/ops/{session_id}/override` -> `{kill_switch_to_baseline?, max_batch_override?, nudge_credit_inr?, force_rebalance?}`.
- `POST /api/v1/benchmarks/run` & `GET /api/v1/benchmarks/{job_id}/scorecard` -> Deterministic A/B / Ablation runner + SHA-256 audit.
- `POST /api/v1/ops/copilot/query` -> Async read-only incident explanation (advisory only).

**WebSocket Snapshot Payload (`WS /ws/v1/ops/{session_id}`):**
```json
{
  "sim_time_min": 707.25,
  "clock": "18:47:15",
  "regime": "RAIN_SURGE_AND_STOCKOUT",
  "solver_latency_ms": 1.12,
  "kpis": {
    "pulse":    { "strict_10min_pct": 63.52, "promised_sla_pct": 74.27, "avg_deliv_min": 10.10, "eta_mae_min": 1.71,  "cost_inr": 50.20, "fill_rate_pct": 100.0, "routing_mode": "haversine_1.32x", "backlog": 79 },
    "baseline": { "strict_10min_pct": 46.61, "promised_sla_pct": 47.45, "avg_deliv_min": 24.28, "eta_mae_min": 19.00, "cost_inr": 52.73, "fill_rate_pct": 97.73, "routing_mode": "haversine_1.32x", "backlog": 316 }
  },
  "stores": [
    { "id": 0, "name": "DS-1 Koramangala", "picker_util": 0.91, "pending": 19, "stockout_active": true }
  ],
  "riders": [
    { "id": 14, "lat": 12.9342, "lon": 77.6265, "status": "DELIVERING_BATCH", "batch_size": 2, "speed_kmh": 16.0, "consec_work_min": 88.4, "on_break": false }
  ],
  "alerts": [
    { "ts": "18:45:00", "severity": "HIGH", "code": "STORE_STOCKOUT", "msg": "DS-1 stockout: 30 swaps + 11 failovers active (0 cancels)" }
  ]
}
```

### 4.3 Scenario Config (`data/scenarios/sc01_monsoon_stockout.yaml`)
```yaml
scenario_id: SC-01
name: "Bengaluru Full Day: Evening Surge + Monsoon Rain + DS-1 Stockout"
seed: 2026
duration_min: 960
tick_sec: 15
road_detour_factor: 1.32
stores:
  - { id: 0, name: "DS-1 Koramangala", x: 2.2, y: 3.0, pickers: 8 }
  - { id: 1, name: "DS-2 HSR Layout",  x: 3.7, y: 2.1, pickers: 7 }
  - { id: 2, name: "DS-3 Indiranagar", x: 2.5, y: 4.6, pickers: 7 }
  - { id: 3, name: "DS-4 BTM Layout",  x: 1.4, y: 1.7, pickers: 7 }
  - { id: 4, name: "DS-5 Bellandur",   x: 4.8, y: 3.5, pickers: 7 }
fleet_shifts:
  - { count: 38, start_min: 0,   end_min: 480 }
  - { count: 22, start_min: 60,  end_min: 540 }
  - { count: 38, start_min: 420, end_min: 900 }
  - { count: 40, start_min: 540, end_min: 960 }
safety_guardrails:
  max_speed_dry_kmh: 28.0
  max_speed_rain_kmh: 18.0
  max_continuous_work_min: 120.0
  mandatory_break_trigger_min: 90.0
  trip_safety_lookahead_cap_min: 118.0
  mandatory_break_min: 15.0
  max_batch_dry: 3
  max_batch_rain: 2
disruptions:
  - type: monsoon_rain_and_fleet_drop
    start_min: 690
    end_min: 780
    demand_multiplier: 1.32
    speed_cap_kmh: 16.0
    fleet_dropout_pct: 14.3
  - type: store_sku_stockout
    store_id: 0
    start_min: 705
    end_min: 765
    affected_order_share: 0.35
```

### 4.4 Policy Abstraction Interface & Core PULSE Cost Logic
```python
from typing import Protocol

class DispatchPolicy(Protocol):
    def quote_checkout(self, cart, state): ...
    def route_order(self, order, state): ...
    def prioritize_pick_queue(self, store_id: int, queue: list, state): ...
    def solve_dispatch_tick(self, sim_time: float, state): ...
    def compute_repositioning(self, sim_time: float, state): ...
    def on_regime_change(self, regime: str) -> None: ...
```

**Finalized PULSE Dispatch Cost Formula (per feasible rider `r` and micro-batch `b`):**
```python
# Hard safety lookahead filter (mandatory before cost scoring)
if r["consec_work_min"] + est_trip_dur > 118.0:
    continue  # Ineligible; rider must finish shift or take mandatory 15m break

# Quadratic Gini fairness + fatigue terms
r_rate = r["completed_orders"] / max(0.5, (t - r["shift_start"] + 15.0) / 60.0)
fair_pen = 9.0 * max(0.0, (r_rate / max(0.5, mean_comp)) - 0.92) ** 2
fair_bonus = -3.5 * max(0.0, 0.92 - (r_rate / max(0.5, mean_comp)))
fat_pen = 0.15 * max(0.0, r["consec_work_min"] - 65.0)

cost_mat[bi, ri] = (
    1.0 * (tot_deliv / len(batch))
    + sum((max(0.0, eta_i - d_i) ** 2) * 2.5 + max(0.0, eta_i - d_i) * 3.0 for eta_i, d_i in drop_evals)
    + 1.8 * d_app
    + 1.5 * store_wait
    + fair_pen + fair_bonus + fat_pen
    - 2.5 * max_age
    - 6.5 * (len(batch) - 1)
)
```

**Unit Economics Formula (Indian Q-Commerce ₹ Benchmarks):**
```python
total_op_cost = (
    eff_rider_hrs * 100.0          # Fixed shift base ₹100/hr
    + total_km * 4.5               # Fuel/running ₹4.5/km
    + batch_extra_stops * 12.0     # Extra batch stop bonus ₹12
    + completed_orders * 9.5       # Dark-store picker labor ₹9.5/order
    + actual_nudge_credit_total    # Actual offered flex credit per nudged order (₹12/₹16/₹18/₹20; gated OFF in nominal dry peaks)
    + cancelled_orders * 45.0      # Stock-out cancellation margin/churn loss ₹45
)
cost_per_order_inr = total_op_cost / max(1, completed_orders)
# Note: compute_unit_economics(..., nudge_credit_total_inr=...) bills actual offered credits
# (backward-compatible fallback to accepted_nudges * ₹10.0 only when omitted by legacy callers).
```

### 4.5 CLI Commands & Automated Safety Assertions
```bash
# Benchmarks & verification
python benchmarks/run_suite.py --scenarios SC-01,SC-02,SC-03 --verify-safety --export results/scorecard.csv
python benchmarks/run_ablation.py --scenario data/scenarios/sc01_monsoon_stockout.yaml --seed 2026
python benchmarks/stress_latency.py --concurrent-orders 550 --ticks 100

# Full stack launch
docker compose up --build

# Pitch deck build & targeted page updates
pip install python-pptx matplotlib pillow numpy
python deck/build_pulse_ppt_10pages.py
python deck/update_page6.py
python deck/update_page9.py
```

**Post-Run Mandatory Safety Assertions (`engine/evaluation/safety_audit.py`):**
```python
assert max(rider_speed_dry_kmh) <= 28.0
assert max(rider_speed_rain_kmh) <= 18.0
assert max(rider_consec_work_min) <= 120.0
assert all(b >= 15.0 for b in break_durations_min)
assert max(batch_size_dry) <= 3 and max(batch_size_rain) <= 2
assert p99_dispatch_latency_ms < 2000.0
assert eta_mae_min < 2.0  # Pass on SC-01 (5/5) & SC-02 (5/5); honest FAIL on SC-03 (2.720±0.121m vs 2.283m oracle floor)
# Additional reported KPIs: fill_rate_pct, completed_fulfillment_pct, rider_utilization_pct,
# flex_nudge_cost_inr, avg_flex_nudge_credit_inr, routing_mode ("haversine_1.32x")
```

---

## 5. Hard Constraints & Rejected Approaches

### Architectural & Operational Constraints
- **Hard Physics Safety Layer:** Speed caps (`28 km/h` dry, `18 km/h` rain; operating `25.5` / `16.0`) and mandatory 15-min breaks MUST be enforced inside the physics engine below the policy layer so no algorithm can cheat.
- **Zero-Starvation Guarantee:** Aged orders receive `-2.5 * max_age` priority boost and wider rider reach when `max_age >= 7.0m` to prevent tail stranding (`0` unassigned tail orders).
- **LLM Off the Hot Path:** Any GenAI Operations Copilot MUST run strictly asynchronously as read-only/advisory; never place LLM inference in checkout quote or 15s dispatch ticks.
- **No Paid Map API Lock-In:** Use OpenStreetMap (`OSMnx` / `OSRM` / `MapLibre GL` + `Deck.gl`) exclusively.

### Rejected Approaches (Do Not Re-Introduce)
1. **Unconstrained Congestion Store Rerouting (Rejected):** Ablation revealed Braess-like herding oscillation—diverting orders to distant stores breaks spatial batch density and drains neighboring fleets, degrading avg delivery time (`8.83m -> 10.12m`). *Fix:* Enforce a **`2.5-minute` hysteresis guard + `2.5 km` distance cap** for congestion diversion; allow immediate failover only on actual stock-out.
2. **Naive Linear Rider-Wait ETA Estimator (Rejected):** Simple `(pending - near_riders) * 0.45` underestimated monsoon backlog queues (`6.75m` rain MAE, `2.55m` overall MAE > `2.0m` cap). *Fix:* Use **Little's Law queueing (`backlog / throughput_rate`) blended with rolling EWMA store dispatch wait, speed-based approach dwell, active on-shift rider filtering, and damped online EWMA residual correction** (`1.713 ± 0.082m` on `SC-01`, `1.227 ± 0.034m` on `SC-02`, `2.720 ± 0.121m` on `SC-03` vs `2.283m` oracle floor).
3. **Late Break Trigger at `>= 100–115 min` Without Trip Lookahead (Rejected):** Allowed riders accepting a 20m rain batch to cross the 120-min continuous work ceiling (`121.8–133.6 min`). *Fix:* Trigger mandatory break at **`>= 90.0 min`** AND enforce **`consec_work + est_trip_dur <= 118.0 min`** inside the solver eligibility filter (`SC-01`: `107.85 ± 2.33 min`, `SC-02`: `99.85 ± 1.56 min`, `SC-03`: `109.65 ± 2.20 min`).
4. **Undersized Static 60-Rider Flat Fleet (Rejected):** A 20-rider morning shift vs. 276 orders/hr created unrecoverable 1,000-order backlogs in both policies. *Fix:* Use realistic 4-shift overlapping Bengaluru staffing (`~66` avg active, `60` morning peak, `78` evening peak, `~67` during rain drop-off).
5. **12-Slide Deck / Technical Page 6 / Ablation Panel on Page 9 (Rejected per User Final Spec):**
   - Deck capped strictly at **10 slides** (`PULSE_CODERED26_10Pages.pptx`), dark CODERED'26 orb theme, all content `y <= 6.28"` to clear the bottom-right red `CODERED'26` logo (`x: 10.83–12.47"`, `y: 6.51–6.68"`).
   - **Page 2:** Must use `01–04` numbered-circle 2×2 cards + bottom `HARD DESIGN BOUNDARY` banner.
   - **Page 5 (Why Current Solutions Fail):** Must use 4 tall pill-topped vertical comparison columns.
   - **Page 6 (Our Solution — Human-First Flow):** Must use 2 large outer capsules + 4 stacked sub-cards each, strictly **zero numbers and zero technical jargon**.
   - **Page 9 (Impact Charts):** Causal ablation graph **removed**; `Verified PULSE Reductions vs. Baseline` horizontal bar chart **expanded full-width across bottom row** (`gs[1, :]`).
   - **Page 10 (Resources & Stack):** Bottom-right green quadrant replaced with **Infrastructure, DevOps & Observability** (`Docker Compose & Kubernetes (Helm)`, `Prometheus, Grafana & OpenTelemetry`, `GitHub Actions, Pytest & Parquet Telemetry`).

---

## 6. Current State & Next Steps

### Completed Core Milestones
- [x] Decoupled `pulse-core-engine` (`engine/core/`, Port `8001`), FastAPI gateway (`api/`, Port `8000`), and Next.js 15 frontend (`frontend/` routes `/`, `/ops`, `/order`, `/picker`, `/rider`).
- [x] Completed Core Credibility Sprint: honest actual-offered flex-nudge billing + dry-peak gating, `fill_rate_pct` / `rider_utilization_pct` / `routing_mode="haversine_1.32x"` KPIs, `batch_solver.py` marginal-lateness starvation fix, `decomposed_eta.py` physics calibration, `repositioner.py` tightening + 5-seed honesty gate (`enable_repositioning=False` default), dead root Vite prototype cleanup (`src/`, `index.html`, `vite.config.ts`, `package.json`, `tsconfig.json`, `bun.lock`, `metadata.json`).
- [x] Executed final 5-seed (`2026–2030`, `ddof=1`) benchmark suite + 6-arm `SC-01` ablation (`results/scorecard.*`, `results/ablation.*`, `verifiedBenchmarks.ts`): beats pure Baseline cost/order on 15/15 seeds (`SC-01` `-4.8%`, `SC-02` `-1.25%`, `SC-03` `-7.6%`), `100.0%` fill rate (`0` cancels), `SC-01`/`SC-02` `5/5` Safety PASS, `SC-03` honest `0/5` ETA MAE FAIL (`2.720±0.121m` vs `2.283m` oracle floor; speed/work/breaks/batch/latency all PASS).
- [x] Delivered 10-slide CODERED'26 pitch deck scripts (`build_pulse_ppt_10pages.py`, `update_page6.py`, `update_page9.py`).

### Optional Enterprise Extensions (Phases 1–5 Modules)
These modules sit cleanly alongside the core dispatch/benchmark stack as optional enterprise extensions:
- **Multi-Tenant Auth & Tenant Routes:** `api/auth.py`, `api/routes/tenants.py`, `engine/shared/city_builder.py`, `MultiCityModal.tsx`.
- **Decision Engine & Copilot Upgrades:** `api/decision_engine.py`, `api/routes/dry_run.py`, `api/routes/copilot.py`.
- **Replay Auditing, CFO Unit Economics & Cold Chain / Shift Forecasting:** `api/routes/replay.py`, `api/routes/economics.py`, `engine/evaluation/replay_auditor.py`, `engine/core/cold_chain.py`, `engine/core/shift_forecaster.py`, `CfoUnitEconomicsCard.tsx`, `ReplayAuditPanel.tsx`, `PitchStorybar.tsx`.
- **MCP Server & Enterprise Persistence:** `mcp_server/`, `McpAdminCard.tsx`, `db/` + `supabase/` repositories (optional `DATABASE_URL` / Supabase Postgres + Redis Streams persister).

### Remaining / Open Items
- [ ] Optional OSRM Docker profile (`--profile osrm`) Bengaluru `.osm.pbf` pre-bake if switching from reproducible `haversine_1.32x` benchmark mode to live road-graph routing.
- [ ] Optional `GEMINI_API_KEY` / `COPILOT_LLM_API_KEY` configuration if live LLM Copilot mode is desired instead of deterministic offline fallback.
- [ ] Optional follow-up: investigate `SC-03` storm-cliff stochastic variance (note irreducible `2.283m` oracle floor prevents `< 2.0m` without future leakage or scenario change).