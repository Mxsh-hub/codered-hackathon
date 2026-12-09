# Project Context & Specification

## 1. Objective & Scope

### Core Goal
Build **PULSE** (*Predictive Unified Logistics & Synchronized Execution*), an end-to-end quick-commerce optimization, deterministic city-zone digital twin simulator, and live operations platform for **CODERED'26**. PULSE resolves 10-minute delivery breakdowns across dark stores, picking, inventory, and rider dispatch during evening demand surges, monsoon rain, fleet shortages, and SKU stock-outs in an Indian metro cluster (South-East Bengaluru: ~36 km², 5 dark stores, ~66 average active riders, 3,200–3,500+ orders/day).

### Required Deliverables
1. **End-to-End Operational Innovation (PULSE Engine):** Unified 15-second rolling-horizon optimizer coupling congestion/inventory-aware dynamic store routing, stock-out recovery (SKU swaps + failover), JIT pick–dispatch synchronization, spatio-temporal micro-batching ($k \le 3$ dry, $k \le 2$ rain), en-route rider lookahead assignment, decomposed queue-aware ETA prediction, proactive H3 rider rebalancing, checkout flexible-slot nudges, and hard safety/fairness guardrails.
2. **Deterministic City-Zone Digital Twin Simulator:** Simulates 5 Bengaluru dark stores, 60–78 active riders across 4 overlapping shifts, 3,229–3,508 orders/day, SKU-level stock-out disruptions, realistic road travel times (OpenStreetMap/OSRM + circuity `1.32x`), and hard physics-enforced safety constraints.
3. **Fair Baseline Comparison:** Identical-seed comparison against `BaselinePolicy` (Nearest Store + FIFO Picking + 1:1 Nearest Idle Rider + Static Heuristic ETA) across 3 deterministic scenarios (`SC-01`, `SC-02`, `SC-03`).
4. **Live Operations Control Tower & Customer Prototype:** Real-time 60 FPS GPU-accelerated map (`/ops`) with split-screen Baseline vs. PULSE replay, alert feed, live disruption toggles, kill-switch override, and mobile-first ordering app (`/order`) with live decomposed ETA, instant SKU swap modal, and rain flexible-slot nudges.
5. **Reproducible Verification & Pitch Deck:** Automated safety/latency audit harness (`Pytest` + SHA-256 hashing), 12-week Bengaluru pilot plan, and a finalized **10-slide CODERED'26 pitch deck** (`PULSE_CODERED26_10Pages.pptx`).

### Verified Evaluation Targets & Benchmarks (`SC-01`, `SEED=2026`, 3,229 Orders)
| Criterion | Challenge Target | Baseline | PULSE (Verified) | Status |
| :--- | :--- | :---: | :---: | :---: |
| Avg Delivery Time | $\ge 15\%$ lower | `20.00 min` | **`9.57 min`** (`-52.2%`) | PASS |
| P90 Tail Delivery Time | Minimize | `53.04 min` | **`15.59 min`** (`-70.6%`) | PASS |
| On-Time Within-SLA Rate | $\ge +20\%$ relative | `54.56%` | **`78.48%`** (`+43.8%` rel) | PASS |
| Strict $\le 10$-Min Rate | Higher | `54.56%` | **`69.99%`** (`+28.3%` rel) | PASS |
| Monsoon Rain Avg / SLA | Resilient | `39.06m` / `2.44%` | **`16.59m` / `46.42%`** | PASS |
| Completed / Stock-Out Cancels | Maximize / Zero loss | `3,182` (`41` cancel, `6` tail) | **`3,229` (`0` cancel, `0` tail)** | PASS |
| Cost Per Completed Order | $\le$ Baseline | `₹54.94` | **`₹53.39`** (`-2.8%`) | PASS |
| Travel Distance / Order | Lower | `2.65 km` | **`2.11 km`** (`-20.4%`) | PASS |
| Peak OPRH / Rain Batch Size | Higher utilization | `5.32/hr` / `1.00x` | **`5.51/hr` / `1.58x`** | PASS |
| Checkout ETA MAE | `< 2.0 min` | `14.37 min` | **`1.88 min`** (`-86.9%`) | PASS |
| Dispatch Latency (550 Active Orders) | `< 2,000 ms` | `0.18 ms` (P99) | **`12.19 ms`** (`1.50 ms` P99 full day) | PASS |
| Rider Safety (Continuous Work Cap) | $\le 120.0\text{ min}$ | `117.62 min` | **`107.14 min`** (`75` mandatory breaks) | PASS |
| Speed Compliance (Dry `28` / Rain `18`) | `100%` | `100%` (`25.5` max) | **`100%` (`25.5` max, `16.0` rain)** | PASS |
| Workload Fairness (Gini) | Lower = Fairer | `0.19` | **`0.16`** (`-15.8%`) | PASS |

### Multi-Scenario Generalization (Verified)
- **`SC-02` (Dry Peak + DS-1 Stock-out, `SEED=2027`, 3,260 orders):** Baseline `8.60m` / `74.7%` SLA (`26` cancels) / `₹52.86` / `2.98m` MAE vs. PULSE **`7.78m` / `86.2%` SLA (`0` cancels) / `₹52.15` / `1.02m` MAE**.
- **`SC-03` (Extreme Surge + 110m Rain + 70m Stock-out, `SEED=2028`, 3,508 orders):** Baseline `30.79m` / `46.9%` SLA (`1.27%` rain SLA, `33` cancels) / `₹53.92` / `25.12m` MAE vs. PULSE **`11.11m` / `73.2%` SLA (`39.36%` rain SLA, `0` cancels) / `₹51.23` / `3.22m` MAE**.

---

## 2. Tech Stack & Environment

### Core Runtime & Libraries
- **Backend & Simulation:** Python `3.11+`, `FastAPI`, `Uvicorn` (`uvloop`), `Pydantic v2`, `SimPy`, `NumPy`, `Pandas`, `Pytest`, `PyArrow` (`Parquet`).
- **Geospatial & Routing:** `OSMnx`, `OSRM` (C++ Docker MLD/CH local routing engine using Geofabrik OpenStreetMap India extract), `h3` (`H3-py` Resolution 8).
- **Optimization & ML:** `Google OR-Tools` (`HiGHS` MILP solver), `SciPy` (`scipy.optimize.linear_sum_assignment`), `LightGBM`, `ONNX Runtime`, `MAPIE` (Split-Conformal intervals).
- **Frontend:** `Next.js 15` (App Router), `React 19`, `TypeScript`, `MapLibre GL JS`, `Deck.gl` (WebGL2), `Zustand`, `TanStack Query`, `Zod`, `Tailwind CSS`, `shadcn/ui`, `ECharts` / `Recharts`.
- **Databases & Storage:** `Redis 7` (Streams, GEO, Lua atomic scripts), `PostgreSQL 16` + `TimescaleDB` + `PostGIS`, `MinIO` / S3-compatible object storage (Parquet logs).
- **Infra & Observability:** `Docker Compose`, `Kubernetes` (`Helm`), `Prometheus`, `Grafana`, `OpenTelemetry`, `GitHub Actions`.
- **Deck Generation Tooling:** `python-pptx`, `matplotlib`, `Pillow`, `numpy`.

### Performance & Hardware Constraints
- Dispatch solver hard wall-clock budget: `< 400 ms` incumbent cap (strict requirement `< 2,000 ms` at `500+` concurrent active orders).
- OSRM local table lookup latency: `< 0.5 ms` per O-D query (Haversine `1.32x` circuity automatic fallback if OSRM unavailable).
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
1. **Frontend Plane (`Next.js 15`):**
   - `/ops`: Live Control Tower (`MapLibre GL + Deck.gl`). Supports lockstep split-screen camera sync comparing `run_id_baseline` and `run_id_pulse` simultaneously, client-side `requestAnimationFrame` kinematic interpolation between 15s ticks, `OrderJourneyDrawer`, `RiderSafetyDrawer`, `DisruptionConsole`, and 1-click kill-switch.
   - `/order`: Mobile-first Customer Prototype (`PinDropPicker`, `LiveCatalogGrid`, `DecomposedEtaBadge` showing point + 80% CI, `StockoutSwapModal`, `FlexSlotNudgeCard`).
   - `/lab`: Reproducible scenario runner, ablation viewer, SHA-256 scorecard export.
2. **Backend Plane (`FastAPI` + `Redis Streams` + `SimPy` + `OSRM`):**
   - `api-gateway` (Port `8000`): REST/WebSocket gateway, checkout quotes, operator overrides.
   - `sim-optimizer` (Internal): Dual-twin lockstep simulator + swappable `DispatchPolicy` engine + Regime State Machine (`15s` tick).
   - `osrm-bengaluru` (Port `5000`): Pre-baked Bengaluru OSM road graph.
   - **Hot vs. Cold Separation:** Hot dispatch path reads strictly from Redis / in-memory mirror (`< 50 ms`). Cold telemetry persistence to TimescaleDB & MinIO Parquet runs asynchronously via Redis Streams consumer groups (`stream:orders`, `stream:ticks`, `stream:disruptions`).
3. **AI / ML & OR Plane:**
   - **Hot Path (`< 50 ms`):** ONNX LightGBM + Little's Law queueing + MAPIE Conformal CI + EWMA online residual drift (`eta_ewma_err`); `O(1)` Redis precomputed SKU substitution graph; 2-min H3 Res-8 demand forecaster & rider transportation LP; Rolling-Horizon Micro-Batching (angular pruning + exact micro-TSP + Hungarian/HiGHS ILP).
   - **Async Path (`1–3 s`, Optional):** Read-only Operations Copilot LLM via structured SQL/Redis tool-calling for incident root-cause summaries (strictly OFF the dispatch/checkout hot path).
4. **Polyglot Storage Plane:**
   - **Hot (`Redis 7`):** `riders:geo:{session_id}` (GEO), `store:{id}:sku_stock` (Lua atomic decrement), `store:{id}:metrics` (pick queues, EWMA state), Redis Streams.
   - **Warm (`PostgreSQL 16 + TimescaleDB + PostGIS`):** Transactional orders, dark stores, 1,500 SKUs, substitution graph, 15s hypertable telemetry & rider safety logs.
   - **Cold (`MinIO / Parquet`):** Immutable run replays (`orders.parquet`, `rider_safety_ticks.parquet`, `solver_latency.parquet`) + `manifest.json` (SHA-256 hashes).

### End-to-End Hot-Path Data Flows
- **Checkout Quote (`< 60 ms`):** `POST /api/v1/checkout/quote` -> OSRM distance lookup (`0.5 ms`) + Redis stock/queue read (`1 ms`) -> Hysteresis Store Router (detects stock-out -> `O(1)` Redis SKU swap) -> ONNX ETA + Conformal CI (`3 ms`) + Regime Flex-Slot check -> JSON response.
- **15s Dispatch Tick (`1.5–12.2 ms`):** SimPy/Clock fires tick -> Hard Physics updates breaks (`>= 90m -> 15m`) & clamps speed (`16 km/h` rain / `25.5 km/h` dry) -> Stage A: Per-store slack sort + angular/proximity pruning + exact micro-TSP ($k! \le 6$) -> Stage B: Global Hungarian/ILP matching to idle + en-route riders (`<= 3.2m`) with safety lookahead (`<= 118m`) & Gini penalty -> Commands applied -> Tick published via Redis Streams -> WebSocket fan-out to Deck.gl + async TimescaleDB write.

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
│       ├── app/                     # ops/page.tsx, order/page.tsx, lab/page.tsx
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
    "pulse":    { "sla_pct": 78.48, "avg_deliv_min": 9.57,  "eta_mae_min": 1.88,  "cost_inr": 53.39, "backlog": 154 },
    "baseline": { "sla_pct": 54.56, "avg_deliv_min": 20.00, "eta_mae_min": 14.37, "cost_inr": 54.94, "backlog": 362 }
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
    + accepted_nudges * 10.0       # Flexible +6m slot loyalty credit ₹10
    + cancelled_orders * 45.0      # Stock-out cancellation margin/churn loss ₹45
)
cost_per_order_inr = total_op_cost / max(1, completed_orders)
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
assert eta_mae_min < 2.0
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
2. **Naive Linear Rider-Wait ETA Estimator (Rejected):** Simple `(pending - near_riders) * 0.45` underestimated monsoon backlog queues (`6.75m` rain MAE, `2.55m` overall MAE > `2.0m` cap). *Fix:* Use **Little's Law queueing (`backlog / throughput_rate`) blended with rolling EWMA store dispatch wait + online EWMA residual correction** (`1.88m` overall MAE).
3. **Late Break Trigger at `>= 100–115 min` Without Trip Lookahead (Rejected):** Allowed riders accepting a 20m rain batch to cross the 120-min continuous work ceiling (`121.8–133.6 min`). *Fix:* Trigger mandatory break at **`>= 90.0 min`** AND enforce **`consec_work + est_trip_dur <= 118.0 min`** inside the solver eligibility filter (`max_consec = 107.14 min`).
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

### Completed Milestones
- [x] Designed complete PULSE architecture (Frontend, Backend, 3-Tier Polyglot Database, Hybrid OR/ML AI Integration).
- [x] Built and executed deterministic Python discrete-event simulator comparing Baseline vs. PULSE across `SC-01` (`SEED=2026`), `SC-02` (`SEED=2027`), `SC-03` (`SEED=2028`), causal ablation study, and 550-order latency stress test (`12.19 ms`).
- [x] Verified all 4 challenge evaluation gates simultaneously (`-52.2%` delivery time, `+43.8%` relative SLA, `-2.8%` cost/order, `1.88m` ETA MAE, `12.19 ms` @ 550 orders, `100%` speed/break safety).
- [x] Finalized 12-week Bengaluru cluster pilot plan and 3-tier B2B SaaS/API monetization model.
- [x] Delivered complete 10-slide CODERED'26 pitch deck scripts (`build_pulse_ppt_10pages.py`, `update_page6.py`, `update_page9.py`) and updated Page 10 Infrastructure/DevOps tech stack copy.

### Immediate Next Tasks (Execution Order)
- [ ] **1. Scaffold Repository & Docker Compose:** Create `docker-compose.yml` for `osrm-bengaluru`, `redis:7`, `timescale/timescaledb-ha:pg16`, `api-gateway`, `sim-optimizer`, `frontend`, and `prometheus/grafana`; apply SQL DDL migrations.
- [ ] **2. Package Simulator & Policy Modules:** Refactor verified Python simulation prototype into `engine/simulator/`, `engine/policies/baseline.py`, `engine/policies/pulse/`, and `engine/evaluation/safety_audit.py`; connect real Bengaluru OSM road graph via OSRM table API with Haversine `1.32x` fallback.
- [ ] **3. Train & Export Production ETA ONNX Model:** Generate multi-seed Parquet runs -> train LightGBM L1 regressor + MAPIE conformal calibrator -> export `eta_model.onnx` -> wire live EWMA residual tracker in Redis + precompute 1,500-SKU substitution table.
- [ ] **4. Implement FastAPI Gateway & WebSocket Fan-Out:** Build `/api/v1/checkout/quote`, `/api/v1/orders` (Redis Lua atomic stock decrement), `/api/v1/ops/{id}/disruption`, `/api/v1/ops/{id}/override`, and lockstep A/B `WS /ws/v1/ops/{id}` consumer from Redis Streams.
- [ ] **5. Build Next.js 15 Control Tower & Customer Prototype:** Implement `/ops` (`MapLibre GL + Deck.gl` 60 FPS layers, split-screen A/B toggle, disruption buttons, Rider Safety & Order Journey drawers), `/order` (live catalog, Decomposed ETA badge, Swap Modal, Flex Slot Nudge), and `/lab` (reproducible benchmark runner).
- [ ] **6. Update Page 10 Quadrant 4 in Deck Script & Run Final CI Verification:** Apply the Infrastructure/DevOps text into `build_pulse_ppt_10pages.py` Slide 10, run `pytest` safety/determinism suite + `stress_latency.py` at 550+ concurrent orders, and rehearse the 5-minute live demo flow.

### Open Questions / Unresolved Blockers
- [ ] Confirm exact Bengaluru `.osm.pbf` bounding-box crop (`[12.88, 77.58, 12.99, 77.69]`) and whether OSRM car vs. two-wheeler custom Lua speed profile will be pre-baked into the Docker image for offline hackathon judging.
- [ ] Confirm whether the optional read-only GenAI Operations Copilot (`POST /api/v1/ops/copilot/query`) is enabled for the demo or disabled to keep the live demo 100% air-gapped/offline.