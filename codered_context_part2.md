# Project Context & Specification — Part 2: Standalone Real-Time Engine, Stochastic Fluctuations & Interactive Obstacle Studio

> **Continuation Of:** `CONTEXT.md` (Sections 1–6)  
> **Scope Added:** Strictly decoupled production `pulse-core-engine` (capable of `LIVE`, `HYBRID`, and `SIMULATION` execution with zero simulation coupling), continuous stochastic fluctuation physics (Hawkes bursts + Ornstein-Uhlenbeck H3 traffic + organic SKU depletion), and a 10-type stackable **Chaos & Obstacle Injection Engine** with full API, DB, and Control Tower UI specs.

---

## 7. Real Standalone Engine vs. World Twin Decoupling

### 7.1 Hexagonal (Ports & Adapters) Runtime Architecture
The optimization engine (`pulse-core-engine`) MUST be an **independent, stateful production microservice** with **zero imports from `engine/simulator/`**. It reacts exclusively to standardized domain events over HTTP/Redis Streams, making it identical whether driven by real users/riders or by the stochastic city simulator.

```text
+---------------------------------------------------------------------------------------------------+
|                           INPUT ADAPTERS (SWAPPABLE WORLD SOURCES)                                |
|  [A. LIVE MODE]                    [B. SIMULATION MODE]              [C. HYBRID MODE (DEMO)]      |
|  • Real Customer App (/order)      • Stochastic World Twin           • Real /order Checkouts +    |
|  • Real Rider GPS Webhooks         • Hawkes Demand + OU Traffic        Background Stochastic City |
|  • Real WMS POS & Weather APIs     • Chaos/Obstacle Studio           • Live Manual Obstacles      |
+-----------------+-----------------------------------+----------------------------------+----------+
                  |                                   |                                  |
                  +-----------------------------------+----------------------------------+
                                                      | (Normalized Events via Redis Streams / REST)
                                                      v
=====================================================================================================
                   STANDALONE PRODUCTION SERVICE: `pulse-core-engine` (Port 8001)
=====================================================================================================
  [Event Ingestion Loop]        [State Mirror (Redis 7)]          [15s Rolling-Horizon Ticker]
  • order.placed                • Live Store SKU Ledgers          • Regime State Machine
  • inventory.updated           • Live Picker Heaps               • Micro-Batch Generator (k≤3 / ≤2)
  • rider.telemetry             • Live Rider GPS + Fatigue        • OR-Tools HiGHS Set-Partition ILP
  • rider.incident (breakdown)  • H3 Live Speed Multipliers       • En-Route Lookahead Matcher
  • obstacle.injected           • EWMA Residual Trackers          • Mid-Trip Rescue Re-Dispatcher
=====================================================================================================
                                                      | (Actionable Commands via `stream:commands`)
                                                      v
  [Command Consumers]: Rider Task App / Dark-Store Picker Handhelds / World Twin / Control Tower WS
```

### 7.2 Supported Runtime Modes (`RUNTIME_MODE` env / API switch)
| Mode | Clock Source | Order & Telemetry Source | Purpose |
| :--- | :--- | :--- | :--- |
| **`LIVE`** | Wall clock (`1x` real time) | Real `/order` API, real rider GPS/status endpoints, live WMS stock edits | Production deployment & real-time interactive demo |
| **`HYBRID`** *(Recommended for Live Judging)* | Wall clock (`1x` or `2x`) | Background stochastic Bengaluru city orders **merged with** live orders placed by judges in `/order` + live injected obstacles | Shows real engine handling both 500+ concurrent background load and judge's own live order |
| **`SIMULATION`** | Virtual SimPy clock (`1x–50x`) | Stochastic World Twin (`FluctuationGenerator` + `ObstacleOrchestrator`) | Fast full-day 16-hour runs & stress benchmarks |
| **`DUAL_LOCKSTEP_AB`** | Shared virtual/wall clock | Feeds identical event stream + identical obstacles to both `BaselineEngine` and `PulseCoreEngine` simultaneously | Live split-screen A/B proof on Control Tower |

### 7.3 Real Engine Upgrade: Set-Partitioning MILP (Google OR-Tools `HiGHS`) + Mid-Trip Rescue
Unlike a simple greedy-first batcher, the standalone production `pulse-core-engine` solves **joint batch selection AND rider assignment** using **Google OR-Tools (`pywraplp` with `HIGHS` backend)** with a strict `400 ms` wall-clock cap (falling back to `scipy.optimize.linear_sum_assignment` on partitioned clusters if needed):
- **Decision Variables:** $x_{r, b} \in \{0,1\}$ (rider $r$ assigned to candidate batch $b$), $y_i \in \{0,1\}$ (defer order $i$ one 15s tick with urgency-scaled penalty $M_{\text{defer}}(i)$).
- **Exact Set-Partitioning Constraint:** Every eligible order $i$ is covered by **at most one overlapping candidate batch** or explicitly deferred:
  $$\sum_{r \in \mathcal{R}_{\text{avail}}} \sum_{b \in \mathcal{B}: i \in b} x_{r, b} + y_i = 1 \quad \forall i \in \mathcal{O}_{\text{elig}}(t)$$
  $$\sum_{b \in \mathcal{B}} x_{r, b} \le 1 \quad \forall r \in \mathcal{R}_{\text{avail}}(t)$$
- **Real-Time Incident Recovery (`on_rider_incident`):** If a rider breaks down mid-trip or drops offline while carrying active orders, `pulse-core-engine` immediately triggers **Rescue Mode**:
  - If rider has **not yet picked up** from store: unassigns batch cleanly and re-injects orders with `priority_boost = +15.0`.
  - If rider **already picked up** and broke down mid-route: dispatches nearest safety-eligible rescue rider to rendezvous (or triggers priority express re-pick at nearest stocked dark store if faster than rendezvous) and pushes live revised ETA to affected customers.

---

## 8. Realistic Stochastic Fluctuation Engine (Non-Static World Physics)

To ensure simulations reflect genuine urban volatility rather than flat scripted curves, `engine/world/fluctuations.py` drives continuous stochastic variations using **4 isolated deterministic RNG streams** (`rng_demand`, `rng_traffic`, `rng_ops`, `rng_obstacles` seeded from master `SEED`) so adding or removing an obstacle never scrambles unrelated random draws (Common Random Numbers variance reduction).

### 8.1 Four Continuous Fluctuation Models
1. **Self-Exciting Demand Fluctuations (Non-Homogeneous Hawkes Process per H3 Cell):**
   - Order arrival intensity in H3 hex $h$ at time $t$ fluctuates dynamically with localized viral/weather clustering:
     $$\lambda_h(t) = \mu_h(\text{tod}) \cdot \gamma_{\text{weather}}(t) \cdot \gamma_{\text{obstacle}}(h, t) + \sum_{t_k < t} \alpha_h \, e^{-\beta (t - t_k)}$$
   - Creates organic unpredictable micro-bursts (e.g., 12 orders hitting one apartment cluster within 4 minutes) even outside scheduled peak hours.
2. **Spatio-Temporal Traffic Fluctuations (Ornstein-Uhlenbeck Process per H3 Res-8 Cell):**
   - Each H3 cell maintains a continuous mean-reverting congestion multiplier $C_h(t) \in [0.45, 1.15]$ updated every minute:
     $$C_h(t + \Delta t) = C_h(t) + \theta (\bar{C}_h(\text{tod}) - C_h(t))\Delta t + \sigma_h \sqrt{\Delta t}\,\epsilon_t, \quad \epsilon_t \sim \mathcal{N}(0,1)$$
   - Effective edge travel speed is strictly clamped by physics:
     $$v_{\text{actual}}(e, t) = \min\!\Big(v_{\text{legal\_cap}}(e), \; v_{\text{weather\_cap}}(t), \; v_{\text{base}}(e) \cdot C_{h(e)}(t) \cdot \eta_{\text{waterlog}}(e, t)\Big)$$
   - Because `pulse-core-engine` does **not** see hidden $C_h(t)$ directly—it only observes noisy GPS speeds from completed legs and updates its live EWMA/H3 speed map—the ETA and routing engine must genuinely adapt to real-time traffic drift.
3. **Organic SKU Inventory Burn-Down & Co-Purchase Correlations:**
   - Each dark store tracks live unit counts across 1,500 SKUs (Pareto ABC velocity). Baskets sample correlated item groups (e.g., `Dairy + Bakery`, `Snacks + Cold Drinks`, `Fresh Veg`).
   - High-velocity A-SKUs naturally approach low-stock thresholds during surges unless replenished by scheduled mid-day restock vans (which themselves have stochastic arrival jitter $\pm 20\text{ min}$).
4. **Dark-Store & Rider Micro-Fluctuations:**
   - Picker service times follow shifted Lognormal distributions (modeling occasional bin-search or fragile-packing delays) + picker shift-handover throughput dips (`-15%` for 10 min).
   - Rider login jitter ($\pm 8\text{ min}$), stochastic break/offline churn, and heavy-tailed apartment handover dwell (elevator congestion, COD cash handover).

---

## 9. Interactive Chaos & Multi-Obstacle Injection Studio (10 Stackable Obstacles)

Operators, automated tests, and judges can inject, stack, tune, and remove **10 real-world obstacle types** either declaratively via YAML scenarios OR **live mid-run** from the Control Tower UI / REST API.

### 9.1 Full Stackable Obstacle Taxonomy
| Obstacle Type (`type`) | Configurable Parameters | Physical World Effect | Required PULSE Engine Adaptive Response |
| :--- | :--- | :--- | :--- |
| **`SKU_STOCKOUT`** | `store_ids[]`, `scope` (`top_a_skus` / `category` / `sku_ids[]`), `depletion_pct` (`10–100%`), `restock_min` | Zeroes target SKU stock across 1 or multiple stores simultaneously | Instant checkout swap graph -> secondary/tertiary store failover -> partial-basket / high-value split-order recovery if all nearby stores lack SKU |
| **`FLEET_SHORTAGE`** | `dropout_pct` (`5–60%`), `scope` (`city` / `store_ids[]`), `ramp_min` | Takes `X%` of active idle/finishing riders offline (simulates strikes, competitor poaching, heavy rain attrition) | Auto-expands deferred commitment (`45s -> 120s`), pushes batching toward `k=3` (dry) / `k=2` (rain), widens en-route lookahead (`2.5m -> 4.0m`), escalates flex-slot nudge credit (`₹10 -> ₹18`) |
| **`WEATHER_STORM`** | `center_lat/lon`, `radius_km`, `intensity_mm_hr` (`5–80`), `drift_vector` | Dynamic rain polygon clamping wet speed (`20 -> 12 km/h` by intensity) + demand surge (`+15% to +55%`) | Regime switches to `RAIN_SURGE`, tightens batch cap `k=2`, dynamically recalibrates transparent rain SLA & wet-road ETA |
| **`ROAD_WATERLOGGING`** | `h3_cells[]` or `polygon`, `speed_cap_kmh` (`4–10`), `blocked_edges[]` | Throttles or closes specific Bengaluru choke points (e.g., Bellandur ORR, Silk Board, Ejipura) | OSRM/graph dynamic edge weight update reroutes riders around waterlogged cells; online H3 EWMA ETA detects slowdown within 2 min |
| **`FLASH_DEMAND_SURGE`** | `multiplier` (`1.5x–4.5x`), `target_h3_cells[]` or `store_ids[]`, `duration_min` | Sudden localized or city-wide order spike (IPL match end, festival promo) | Predictive 2-min H3 repositioning pulls surplus riders inward; hysteresis congestion router balances boundary catchments; flex-slot nudges shave peak |
| **`STORE_PICKER_OUTAGE`** | `store_id`, `capacity_loss_pct` (`25–100%`), `full_shutdown` (`bool`) | Cuts picker pool (POS crash, power outage, or 100% dark-store closure) | Immediate catchment failover: diverts 100% of orders (on shutdown) or excess queue (via hysteresis guard) to adjacent stores; expands max store radius `2.5 -> 3.8 km` |
| **`RIDER_BREAKDOWN`** | `rider_id` or `count`, `mid_trip_only` (`bool`) | Active rider drops offline mid-route carrying 1–3 orders | Triggers `on_rider_incident()` Rescue Re-Dispatch or priority express re-pick at nearest stocked store + live customer ETA push |
| **`RESTOCK_VAN_DELAY`** | `store_ids[]`, `delay_min` (`30–180`) | Delays scheduled inventory replenishment vans, inducing organic cascading stock-outs | Store router raises `ScarcityPenalty` on remaining A-SKU units to conserve stock at peak-bound stores |
| **`GATE_GRIDLOCK`** | `h3_cells[]`, `extra_handover_min` (`+1.5 to +5.0`) | Simulates gated-society entry/elevator congestion during evening rush | Online per-hex handover residual updates checkout ETA and penalizes bundling multiple gridlocked societies onto one batch |
| **`FLEET_FATIGUE_WAVE`** | `preloaded_work_min` (`60–85`), `affected_pct` (`20–50%`) | Shifts wave of riders closer to mandatory 120m work cap simultaneously | Fairness/fatigue guard staggers breaks smoothly via trip lookahead (`<= 118m`) without causing synchronized fleet cliff |

### 9.2 Obstacle Stacking & Physics Composition Rules
Multiple obstacles may be active concurrently (e.g., **40% Fleet Shortage + DS-1 & DS-4 Simultaneous Stock-Out + Bellandur Waterlogging + Heavy Rain**):
- **Speed Composition (Strict Hard Cap):** `v_eff = min(v_road_legal, v_rain_cap, v_waterlog_cap, v_base * C_h3)` — never violates `<= 28 km/h` dry or `<= 18 km/h` rain.
- **Demand Composition (Capped Realistic Saturation):** `lambda_eff = lambda_base * min(5.0, prod(active_demand_multipliers))`.
- **Graceful Crisis Degradation (`CRISIS_OVERLOAD` Regime):** When stacked obstacles push fleet utilization `> 92%` OR active backlog `> 20 min`:
  1. Expands emergency cross-store catchment cap from `2.5 km` $\to$ `4.0 km` (for closed/stocked-out stores).
  2. Escalates opt-in Flexible Slot Nudge (`+10 min` window, `₹15–₹20` credit) to shave urgent demand organically.
  3. Temporarily throttles non-essential heavy/bulky SKUs (`> 8 kg`) at checkout so limited fleet serves maximum households.
  4. **Never relaxes hard safety limits** (speed caps and mandatory 15-min rest breaks remain 100% inviolable even under `-50%` fleet crisis).

### 9.3 One-Click Extreme Chaos Presets (For Judges & Stress Tests)
- **`PRESET_CASCADING_STOCKOUT`:** `DS-1` loses 60% A-SKUs + `DS-2` loses 40% A-SKUs + 90-min restock van delay.
- **`PRESET_FLEET_STRIKE_40`:** Sudden `-40%` city-wide driver drop during evening peak (`18:15–19:45`).
- **`PRESET_BLACK_SWAN_MONSOON`:** `45 mm/hr` storm (`14 km/h` cap) + `-30%` fleet drop + Bellandur ORR waterlogging (`7 km/h`) + `DS-1` 50% picker outage simultaneously.
- **`PRESET_DS1_TOTAL_SHUTDOWN`:** `DS-1 Koramangala` 100% closed for 60 minutes during evening peak, testing full multi-store catchment absorption.

---

## 10. Concrete Schemas, API Routes & Core Engine Implementation

### 10.1 Extended Database Tables (`PostgreSQL 16 + TimescaleDB`)
```sql
CREATE TABLE active_obstacles (
    obstacle_id     UUID PRIMARY KEY,
    session_id      UUID NOT NULL,
    obstacle_type   VARCHAR(40) NOT NULL,        -- SKU_STOCKOUT, FLEET_SHORTAGE, WEATHER_STORM, etc.
    severity        REAL NOT NULL DEFAULT 1.0,
    params          JSONB NOT NULL,              -- {"dropout_pct": 40, "store_ids": [0, 1], ...}
    start_sim_min   REAL NOT NULL,
    end_sim_min     REAL,                        -- NULL = manual live toggle until removed
    active          BOOLEAN NOT NULL DEFAULT TRUE,
    created_by      VARCHAR(32) DEFAULT 'operator',
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE rider_incidents (
    incident_id     UUID PRIMARY KEY,
    run_id          UUID NOT NULL,
    rider_id        INT NOT NULL,
    sim_min         REAL NOT NULL,
    incident_type   VARCHAR(32) NOT NULL,        -- BREAKDOWN_MIDTRIP, DROPOUT, MANDATORY_BREAK
    affected_orders BIGINT[] NOT NULL,
    recovery_action VARCHAR(40),                 -- RESCUE_RIDER_DISPATCHED, EXPRESS_REPICK, REQUEUED
    recovery_ms     REAL
);
```

**Additional Hot Redis Keys (`Redis 7`):**
- `chaos:{session_id}:obstacles` (`HASH`: `obstacle_id -> JSON spec`) — read by both World Twin and Engine Regime Monitor in `< 0.5 ms`.
- `h3:{session_id}:speed_mult` (`HASH`: `h3_index -> live observed speed multiplier`) — updated continuously from rider GPS legs (used by `pulse-core-engine` without cheating on ground-truth `C_h`).
- `stream:commands:{session_id}` (`STREAM`) — dispatch tasks, pick priorities, rescue re-assignments, and reposition targets emitted by `pulse-core-engine`.

### 10.2 New Engine & Chaos Control API Endpoints
- `POST /api/v1/engine/sessions` — Create session with `{mode: "LIVE"|"HYBRID"|"SIMULATION"|"DUAL_LOCKSTEP_AB", scenario_id?, seed, fluctuation_config}`.
- `POST /api/v1/chaos/{session_id}/obstacles` — Inject any of the 10 stackable obstacle types live.
- `PATCH /api/v1/chaos/{session_id}/obstacles/{obstacle_id}` — Live-tune severity mid-run (e.g., slide fleet shortage from `15%` to `45%` or stock-out from `30%` to `80%`).
- `DELETE /api/v1/chaos/{session_id}/obstacles/{obstacle_id}` — Resolve/deactivate obstacle immediately.
- `GET /api/v1/chaos/{session_id}/obstacles` — List all currently active stacked obstacles and historical chaos timeline.
- `POST /api/v1/chaos/{session_id}/presets/{preset_name}` — Trigger 1-click multi-obstacle chaos preset.
- `POST /api/v1/live/riders/{rider_id}/telemetry` — Real rider GPS/status ingestion endpoint (used in `LIVE` / `HYBRID` mode).
- `POST /api/v1/live/stores/{store_id}/inventory` — Real WMS SKU stock delta webhook (used in `LIVE` / `HYBRID` mode).

### 10.2b Database & Telemetry Persistence API Endpoints (`/api/v1/db/*`)
Aligned 1-to-1 with the PostgreSQL/TimescaleDB/PostGIS tables in Section 4.1 & Section 10.1 (`dark_stores`, `skus`, `sku_substitutes`, `simulation_runs`, `orders`, `tick_telemetry`, `rider_telemetry`, `active_obstacles`, `rider_incidents`), backed by live session state, Parquet/SHA-256 artifacts, Redis/InMemory hot state, and optional `DATABASE_URL` readiness probing:
- `GET /api/v1/db/health` — Check PostgreSQL (`DATABASE_URL`), `StateStore` (`RedisStateStore` / `InMemoryStateStore`), `EventBus`, and Parquet artifact directory readiness.
- `GET /api/v1/db/dark-stores` — Return canonical `dark_stores` master records (WGS84 `lat`/`lon`, local `(x_km, z_km)`, `h3_cell`, picker capacities, demand weights, gated-society share).
- `GET /api/v1/db/skus` — Paginated/filtered query over the 1,500-SKU `skus` catalog (`abc_class`, `category`, `bulky_only`, `search`, `limit`, `offset`).
- `GET /api/v1/db/skus/{sku_id}/substitutes` — Return precomputed `O(1)` `sku_substitutes` graph edges and similarity scores for `sku_id`.
- `GET /api/v1/db/runs` — List `simulation_runs` metadata across active sessions and persisted Parquet `manifest.json` runs.
- `GET /api/v1/db/runs/{run_id}` — Fetch a single `simulation_runs` record (`config_sha256`, `summary_kpis`, `safety_passed`, `manifest_path`).
- `GET /api/v1/db/runs/{run_id}/orders` — Query `orders` records for a run (filterable by `status`, `assigned_store`, `substituted`, `limit`, `offset`).
- `GET /api/v1/db/runs/{run_id}/telemetry/ticks` — Query `tick_telemetry` hypertable-shaped records (`sim_min`, `regime`, `active_orders`, `backlog_count`, `solver_ms`, `rolling_sla_pct`, `rolling_eta_mae`).
- `GET /api/v1/db/runs/{run_id}/telemetry/riders` — Query `rider_telemetry` hypertable-shaped records (`rider_id`, `status`, `speed_kmh`, `consec_work_min`, `on_break`, `lat`, `lon`).
- `GET /api/v1/db/runs/{run_id}/obstacles` — Query `active_obstacles` records for `run_id`/`session_id` (supports `active_only`).
- `GET /api/v1/db/runs/{run_id}/incidents` — Query `rider_incidents` & recovery action records (`RESCUE_RIDER_DISPATCHED`, `EXPRESS_REPICK`, `REQUEUED`).
- `POST /api/v1/db/runs/{run_id}/persist` — Flush and persist run telemetry (`orders.parquet`, `rider_safety_ticks.parquet`, `solver_latency.parquet`, `ticks.parquet`, SHA-256 `manifest.json`) to `PARQUET_OUTPUT_DIR`.

**Live Obstacle Injection Payload (`POST /api/v1/chaos/{session_id}/obstacles`):**
```json
{
  "obstacle_type": "FLEET_SHORTAGE",
  "duration_min": 45.0,
  "params": {
    "dropout_pct": 35.0,
    "scope": "store_ids",
    "store_ids": [0, 1],
    "ramp_min": 3.0
  }
}
```

### 10.3 Core Blueprint: Standalone `PulseCoreEngine` (OR-Tools HiGHS Set-Partitioning + Obstacle Adaptation)
```python
import time
from typing import Dict, List, Tuple
from ortools.linear_solver import pywraplp

class PulseCoreEngine:
    """
    Standalone production dispatch engine. Zero dependency on simulator internals.
    Consumes normalized WorldSnapshot (from Redis in LIVE/HYBRID or from Twin in SIM)
    and emits DispatchPlan + RescueCommands within < 400 ms hard solver budget.
    """
    def __init__(self, solver_cap_ms: int = 400):
        self.solver_cap_ms = solver_cap_ms

    def solve_set_partition_milp(
        self,
        eligible_orders: List[dict],
        candidate_batches: List[Tuple[int, List[dict]]],
        avail_riders: List[dict],
        cost_fn,
        defer_penalty_fn,
    ) -> Tuple[List[Tuple[int, int]], List[int], float]:
        t0 = time.perf_counter()
        solver = pywraplp.Solver.CreateSolver("HIGHS")
        if solver is None:
            solver = pywraplp.Solver.CreateSolver("CBC")
        solver.SetTimeLimit(self.solver_cap_ms)

        x = {}  # (bi, ri) -> BoolVar
        order_to_vars: Dict[int, List] = {o["id"]: [] for o in eligible_orders}
        rider_to_vars: Dict[int, List] = {ri: [] for ri in range(len(avail_riders))}

        for bi, (s_id, batch) in enumerate(candidate_batches):
            for ri, rider in enumerate(avail_riders):
                c = cost_fn(rider, s_id, batch)
                if c is None:  # Filtered by hard safety lookahead (consec + trip > 118m) or distance cap
                    continue
                var = solver.BoolVar(f"x_{bi}_{ri}")
                x[(bi, ri)] = (var, c)
                rider_to_vars[ri].append(var)
                for o in batch:
                    order_to_vars[o["id"]].append(var)

        y = {}  # oid -> BoolVar (explicit 15s deferral variable)
        for o in eligible_orders:
            oid = o["id"]
            y[oid] = solver.BoolVar(f"y_{oid}")
            # Exact set-partitioning: each order assigned to <=1 batch OR explicitly deferred
            solver.Add(solver.Sum(order_to_vars[oid]) + y[oid] == 1)

        # Each rider gets at most one batch
        for ri, vars_r in rider_to_vars.items():
            if vars_r:
                solver.Add(solver.Sum(vars_r) <= 1)

        # Objective: minimize assignment cost + urgency-weighted deferral penalty
        obj_terms = [c * var for (var, c) in x.values()]
        obj_terms += [defer_penalty_fn(o) * y[o["id"]] for o in eligible_orders]
        solver.Minimize(solver.Sum(obj_terms))

        status = solver.Solve()
        assignments, deferred = [], []
        if status in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
            for (bi, ri), (var, _) in x.items():
                if var.solution_value() > 0.5:
                    assignments.append((bi, ri))
            for o in eligible_orders:
                if y[o["id"]].solution_value() > 0.5:
                    deferred.append(o["id"])

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return assignments, deferred, elapsed_ms
```

### 10.4 Core Blueprint: Stochastic Fluctuations & Stackable `ObstacleOrchestrator`
```python
import math
import numpy as np
from dataclasses import dataclass, field
from typing import Dict, List, Optional

@dataclass
class ActiveObstacle:
    obstacle_id: str
    obstacle_type: str        # SKU_STOCKOUT, FLEET_SHORTAGE, WEATHER_STORM, ROAD_WATERLOGGING, etc.
    start_min: float
    end_min: Optional[float]  # None => live manual toggle until deleted
    params: dict = field(default_factory=dict)
    active: bool = True

class StochasticFluctuationField:
    """Correlated Ornstein-Uhlenbeck H3 traffic + Hawkes burst demand (seeded & reproducible)."""
    def __init__(self, h3_cells: List[str], seed: int = 2026):
        self.rng_traffic = np.random.default_rng(seed + 101)
        self.rng_demand  = np.random.default_rng(seed + 202)
        self.h3_congestion: Dict[str, float] = {h: 1.0 for h in h3_cells}
        self.hawkes_excitement: Dict[str, float] = {h: 0.0 for h in h3_cells}

    def step_minute(self, tod_min: float, base_congestion: float):
        theta, sigma = 0.18, 0.06  # Mean-reverting traffic jitter per H3 cell
        for h, c in self.h3_congestion.items():
            dc = theta * (base_congestion - c) + sigma * self.rng_traffic.normal()
            self.h3_congestion[h] = float(np.clip(c + dc, 0.45, 1.15))
            # Exponential decay of Hawkes self-exciting order burst
            self.hawkes_excitement[h] *= math.exp(-0.22)

    def record_order_arrival(self, h3_cell: str, alpha: float = 0.08):
        self.hawkes_excitement[h3_cell] = min(1.8, self.hawkes_excitement.get(h3_cell, 0.0) + alpha)

class ObstacleOrchestrator:
    """Composes N concurrent obstacles into hard physics bounds without violating safety caps."""
    def __init__(self):
        self.obstacles: Dict[str, ActiveObstacle] = {}

    def upsert(self, obs: ActiveObstacle):
        self.obstacles[obs.obstacle_id] = obs

    def remove(self, obstacle_id: str):
        self.obstacles.pop(obstacle_id, None)

    def active_at(self, t: float) -> List[ActiveObstacle]:
        return [
            o for o in self.obstacles.values()
            if o.active and o.start_min <= t and (o.end_min is None or t <= o.end_min)
        ]

    def effective_speed_cap(self, t: float, h3_cell: str, base_speed: float, ou_mult: float) -> Tuple[float, bool]:
        cap = 28.0
        raining = False
        waterlog_mult = 1.0
        for obs in self.active_at(t):
            if obs.obstacle_type == "WEATHER_STORM":
                raining = True
                mm_hr = obs.params.get("intensity_mm_hr", 25.0)
                storm_cap = max(12.0, 18.0 - 0.10 * mm_hr)  # Clamps strictly <= 18 km/h
                cap = min(cap, storm_cap)
            elif obs.obstacle_type == "ROAD_WATERLOGGING":
                if h3_cell in obs.params.get("h3_cells", []):
                    cap = min(cap, obs.params.get("speed_cap_kmh", 7.0))
                    waterlog_mult = min(waterlog_mult, 0.5)
        v = min(cap, base_speed * ou_mult * waterlog_mult)
        return max(5.0, v), raining

    def effective_fleet_dropout_pct(self, t: float, store_id: int) -> float:
        drop = 0.0
        for obs in self.active_at(t):
            if obs.obstacle_type == "FLEET_SHORTAGE":
                s_ids = obs.params.get("store_ids")
                if not s_ids or store_id in s_ids:
                    drop = min(65.0, drop + obs.params.get("dropout_pct", 20.0))
        return drop
```

---

## 11. Control Tower "Chaos & Obstacle Studio" UI & Extreme-Load Constraints

### 11.1 New Frontend Components (`frontend/src/components/chaos/`)
- **`ObstacleStudioDrawer.tsx`:** Slide-over control panel in `/ops` allowing judges/operators to add, stack, and live-adjust obstacles while watching both Baseline and PULSE react in split-screen.
- **`FleetSliderControl.tsx`:** Live slider (`0%` to `-60%` driver fleet drop) with scope selector (City-wide vs. Specific Dark Store) and instant active-rider delta badge.
- **`MultiStoreStockoutMatrix.tsx`:** Interactive 5-store × Top-Category grid (`Dairy`, `Bakery`, `Fresh Veg`, `Beverages`, `All A-SKUs`) to trigger single- or multi-store cascading stock-outs in 1 click.
- **`MapZonePainter.tsx`:** Deck.gl interactive polygon/H3 selector to drop a live **Monsoon Storm Cell** or **Road Waterlogging Zone** directly onto Bengaluru roads (e.g., Bellandur ORR or Silk Board).
- **`ChaosTimelineTrack.tsx`:** Synchronized event markers plotted directly on the streaming KPI charts showing the exact timestamp each obstacle was injected vs. when PULSE stabilized backlog & SLA.
- **`ModeSwitchHeader.tsx`:** Live toggle between `LIVE`, `HYBRID` (judge orders + stochastic Bengaluru load), and `DUAL_LOCKSTEP_AB`.

### 11.2 Hard Constraints Added by Real Engine & Extreme Obstacles
- **Zero Simulator Leakage:** `pulse-core-engine` MUST NOT read hidden ground-truth `StochasticFluctuationField.h3_congestion` or future obstacle schedules; it infers traffic/demand changes solely from live telemetry, order arrivals, and explicit active weather/WMS alerts.
- **Safety Never Compromised Under Extreme Chaos:** Even if an operator stacks `-50%` Fleet Shortage + `DS-1` Full Shutdown + Heavy Monsoon, the engine MUST enforce `speed <= 18 km/h` (rain) and `consec_work <= 120.0 min` (mandatory 15m breaks)—trading off SLA gracefully via `CRISIS_OVERLOAD` nudges/throttling rather than unsafe speeding.
- **Deterministic Chaos Replay:** Every live manual obstacle injected during a demo session is logged to `active_obstacles` with exact `sim_min` so any judge's ad-hoc chaos session can be exported as a YAML scenario and replayed bit-for-bit against Baseline.

---

## 12. Updated Implementation Milestones & Verification Tests (Extends Section 6)

### Additional Tasks Integrated Into Execution Order
- [ ] **2b. Decouple `pulse-core-engine` as Standalone Microservice:** Extract `PulseCoreEngine` (OR-Tools `HIGHS` Set-Partitioning MILP + `on_rider_incident` Mid-Trip Rescue + `CRISIS_OVERLOAD` graceful degradation) into its own container (`Port 8001`) communicating exclusively via Redis Streams & REST—zero imports from `engine/simulator/`.
- [ ] **2c. Implement Stochastic Fluctuations & `ObstacleOrchestrator`:** Build `engine/world/fluctuations.py` (Hawkes burst demand + Ornstein-Uhlenbeck H3 traffic + correlated SKU depletion) and `engine/world/obstacles.py` supporting all 10 stackable obstacle types + 4 extreme chaos presets.
- [ ] **4b. Wire Live Chaos & Hybrid Mode Endpoints:** Add `/api/v1/engine/sessions`, `/api/v1/chaos/{id}/obstacles` (POST/PATCH/DELETE/GET), `/api/v1/chaos/{id}/presets/{name}`, and real `/api/v1/live/riders/{id}/telemetry` + `/api/v1/live/stores/{id}/inventory` ingestion routes.
- [ ] **5b. Build Control Tower Chaos & Obstacle Studio UI:** Add `ObstacleStudioDrawer`, `FleetSliderControl`, `MultiStoreStockoutMatrix`, `MapZonePainter`, `ChaosTimelineTrack`, and `ModeSwitchHeader` (`LIVE` / `HYBRID` / `DUAL_LOCKSTEP_AB`) into `/ops`.
- [ ] **6b. Automated Extreme-Chaos Verification Suite (`Pytest`):**
  - `tests/test_decoupled_live_engine.py`: Verifies `pulse-core-engine` runs in `LIVE` mode on real HTTP orders + rider telemetry with simulator container stopped.
  - `tests/test_stochastic_fluctuations.py`: Verifies Hawkes demand bursts & Ornstein-Uhlenbeck H3 speed drift reproduce identically under fixed seed and trigger online EWMA ETA adaptation (`MAE < 2.0m`).
  - `tests/test_extreme_obstacle_stacking.py`: Runs `PRESET_BLACK_SWAN_MONSOON` and `PRESET_FLEET_STRIKE_40` proving `< 2s` solve latency, zero deadlocks, zero safety/break violations, and strict SLA/delivery superiority over Baseline.
  - `tests/test_midtrip_rider_rescue.py`: Injects `RIDER_BREAKDOWN` mid-delivery and verifies rescue re-dispatch/express re-pick completes order with live customer ETA update.