# PULSE Database Discovery Report

**Generated:** 2026-12-11  
**Workspace Inspected:** `c:\Users\Shivam.s\Downloads\codered-hackathon-main\codered-hackathon-main`  
**Spec Sources:** `codered_context.md` (§1–§6), `codered_context_part2.md` (§7–§12)

---

## 1. Repository State & Inventory

At discovery time, this repository contains the **frontend + in-browser TypeScript simulation prototype** and the two architecture specification documents:

| Path | Present? | Notes |
|---|---|---|
| `src/` (`App.tsx`, `components/`, `sim/`, `three/`) | Yes | React 19 + Vite + Three.js prototype with `DualSimulationController` |
| `codered_context.md`, `codered_context_part2.md` | Yes | Authoritative architecture, DDL (§4.1, §10.1), API & stream contracts |
| `.env.example` | Yes | Contains only `GEMINI_API_KEY`, `APP_URL` |
| `api/` (`main.py`, `routes/*.py`, `schemas.py`) | **No** | Not yet in this repo (teammate backend workstream) |
| `engine/` (`simulator/`, `policies/`, `world/`, `evaluation/`) | **No** | Not yet in this repo; TS equivalent lives in `src/sim/` |
| `benchmarks/` (`run_suite.py`, `run_ablation.py`, `stress_latency.py`) | **No** | Not yet in this repo; TS equivalent lives in `src/sim/engine.ts` |
| `observability/`, `docker-compose.yml`, `deck/` | **No** | Not yet in this repo |

**Grep check (`DATABASE_URL`, `asyncpg`, `psycopg`, `sqlalchemy`, `INSERT`, `SELECT`, `xadd`, `XADD`, `stream:`):**
- Zero matches for SQL drivers, SQL statements, or Redis stream producers in `src/` (the current app runs client-side in TypeScript).
- All DB reads/writes, Pydantic contracts, and Redis stream schemas below are therefore derived from:
  1. The existing TypeScript domain types and simulation state in `src/sim/types.ts`, `src/sim/scenarios.ts`, and `src/sim/engine.ts`.
  2. The backend/engine specifications in `codered_context.md` (§3–§4) and `codered_context_part2.md` (§7–§11).

**TimescaleDB Availability Check:**
- Pending live Supabase credentials (`SUPABASE_DB_URL_SESSION`).
- Migration `0006_telemetry.sql` is written with a safe `DO $$ ... END $$;` branch: if `timescaledb` is installed in `pg_extension` (or installable), it converts `tick_telemetry` and `rider_telemetry` to 1-day hypertables; otherwise it creates BRIN indexes on `ts` + composite B-tree indexes `(run_id, sim_min DESC)` and `(run_id, rider_id, ts DESC)`.

---

## 2. Expected Database Reads & Writes (Derived from Spec + `src/sim/`)

| Future Consumer | Operation | Target Tables / Views | Notes |
|---|---|---|---|
| `api/routes/checkout.py` | Read | `pulse.dark_stores`, `pulse.skus`, `pulse.sku_substitutes`, `pulse.store_inventory_snapshot` | Warm fallback/catalog load; hot checkout path uses Redis |
| `api/routes/orders.py` | Write / Read | `pulse.orders`, `pulse.order_items`, `pulse.order_stage_events`, `pulse.order_substitutions` | Live order persistence + `GET /api/v1/orders/{id}/track` |
| `api/routes/ops.py` & Chaos routes | Read / Write | `pulse.engine_sessions`, `pulse.active_obstacles`, `pulse.obstacle_events`, `pulse.operator_overrides`, `pulse.alerts` | Session lifecycle, 10-type obstacle CRUD, YAML export |
| `api/routes/live.py` | Write | `pulse.store_inventory_snapshot`, `pulse.inventory_events`, `pulse.rider_telemetry` | WMS webhook audit + live rider GPS ingestion |
| `api/routes/benchmarks.py` | Read / Write | `pulse.simulation_runs`, `pulse.benchmark_jobs`, `pulse.run_artifacts`, `pulse.v_run_scorecard`, `pulse.v_ab_comparison` | `/lab` scorecards, ablations, SHA-256 manifests |
| `api/routes/copilot.py` | Read-only | `pulse.v_run_scorecard`, `pulse.v_ab_comparison`, `pulse.v_rider_safety`, `pulse.v_chaos_timeline`, `pulse.v_incident_summary` | Uses `pulse_copilot_ro` role (`statement_timeout = 3s`) |
| `db/persister/stream_persister.py` | Bulk Write | `pulse.tick_telemetry`, `pulse.rider_telemetry`, `pulse.orders`, `pulse.order_stage_events`, `pulse.active_obstacles`, `pulse.obstacle_events`, `pulse.rider_incidents`, `pulse.alerts`, `pulse.persister_dead_letter` | Async ingestion from Redis Streams via `cg:db-persister` |

---

## 3. Redis Stream Contracts (Expected by `stream_persister.py`)

Since `api/` and `engine/` are not yet present in the repo, the persister implements the canonical stream contracts from `codered_context.md` §3 and `codered_context_part2.md` §10.1, with defensive parsing and dead-lettering for unknown payloads.

1. **`stream:orders`**
   - Events: `order.placed`, `order.stage_changed`, `order.substituted`, `order.delivered`, `order.cancelled`
   - Expected fields: `event_type`, `run_id`, `session_id` (opt), `order_id`, `placed_at_min`, `lat`, `lon`, `is_gated`, `assigned_store`, `sla_target_min`, `eta_pred_min`, `eta_low_min` (opt), `eta_high_min` (opt), `actual_deliv_min` (opt), `batch_size`, `substituted`, `nudge_credit_inr`, `status`, `source` (`SIM`/`LIVE`), `rider_id` (opt), `cancel_reason` (opt), `stage`, `sim_min`, `ts`, `items` (JSON list), `substitutions` (JSON list).
2. **`stream:ticks`**
   - Events: `tick.snapshot` (15s tick telemetry + batched rider telemetry + alerts)
   - Expected fields: `run_id`, `policy_mode` (opt), `ts`, `sim_min`, `regime`, `active_orders`, `backlog_count`, `solver_ms`, `rolling_sla_pct`, `rolling_eta_mae`, `riders` (JSON array of `{rider_id, status, speed_kmh, consec_work_min, on_break, lat, lon}`), `alerts` (JSON array of `{sim_min, severity, code, msg, ts}`).
3. **`stream:disruptions`**
   - Events: `obstacle.injected`, `obstacle.tuned`, `obstacle.resolved`, `rider.incident`
   - Expected fields: `event_type`, `session_id`, `run_id` (opt), `obstacle_id`, `obstacle_type`, `severity`, `params` (JSON), `start_sim_min`, `end_sim_min`, `active`, `created_by`, `sim_min`, `ts`; or for incidents: `incident_id`, `run_id`, `rider_id`, `sim_min`, `incident_type`, `affected_orders` (JSON array), `recovery_action`, `recovery_ms`.
4. **`stream:commands:{session_id}`** (pattern-discovered read-only)
   - Events: `dispatch.assigned`, `rescue.triggered`, `reposition.issued`, `override.applied`
   - Expected fields: `event_type`, `session_id`, `run_id` (opt), `sim_min`, `rider_id` (opt), `order_ids` (JSON), `incident_id` (opt), `recovery_action` (opt), `recovery_ms` (opt), `payload` (JSON), `ts`.

---

## 4. Schema Mismatches & Gaps Between `src/sim/` and Spec DDL

| Area | `src/sim/` Code (`types.ts` / `scenarios.ts` / `engine.ts`) | Spec DDL (`codered_context.md` / Plan) | Resolution in `pulse` Schema |
|---|---|---|---|
| **Dark Store Coordinates** | `BENGALURU_DARK_STORES` uses relative km `{x, z}` (`-1.65..2.05`) centered near Koramangala/HSR; §4.3 YAML uses `{x: 1.4..4.8, y: 1.7..4.6}` | `dark_stores.location` is `GEOGRAPHY(POINT, 4326)` (lat/lon) | Seed uses approximate Bengaluru WGS84 coordinates from plan §4.1 and stores `code`, `zone`, `pickers_normal`, `pickers_peak`, `demand_weight`, `gated_society_share`, `sim_x_km`, `sim_z_km` as additive columns |
| **Picker Capacity** | `pickersNormal` (7,6,6,5,6) and `pickersPeak` (11,10,9,8,9) | `dark_stores.picker_capacity` (`8,7,7,7,7` in §4.3 YAML) | Keep `picker_capacity` (`8,7,7,7,7` or peak) and add `pickers_normal`, `pickers_peak` |
| **Order Status Enum** | `QUEUED_PICK`, `PICKING`, `PACKED_WAIT`, `ASSIGNED_JIT`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED_STOCKOUT` | Plan §4.3 mentions `QUEUED, PICKING, PACKED, RIDER_ASSIGNED, PICKED_UP, DELIVERED, CANCELLED` | `CHECK` constraints accept **both** sets of status/stage strings |
| **Policy Modes** | `'pulse'`, `'baseline'` + ablation IDs `'pulse-full'`, `'no-batch'`, `'no-jit'`, `'no-dyn-store'`, `'no-nudge'` | `'BASELINE'`, `'PULSE'` | Allow both uppercase/lowercase and ablation identifiers in `simulation_runs.policy_mode` |
| **Operational Regimes** | `NORMAL`, `PEAK_SURGE`, `RAIN_SURGE`, `STOCKOUT_ALERT`, `RAIN_AND_STOCKOUT` | `RAIN_SURGE_AND_STOCKOUT`, `CRISIS_OVERLOAD` | Stored in `VARCHAR(32)` covering all regime strings |
| **Fleet Shifts** | `engine.ts` `createInitialFleet` creates **118 riders** (`22, 18, 38, 40` across 4 shifts) | §4.3 YAML `fleet_shifts` has **138 riders** (`38, 22, 38, 40`) | Seed `1..118` matching `src/sim/engine.ts` (or configurable; logged in `INTEGRATION_NOTES.md`) |
| **SKU IDs** | `SKU_CATALOG` has 10 UI sample SKUs with string IDs (`'sku-milk'`, etc.) | `skus.sku_id INT PRIMARY KEY` with 1,500 Pareto ABC SKUs | Keep `sku_id INT PK`, add optional `sku_code VARCHAR(32) UNIQUE`; map the 10 UI SKUs to `sku_id` 1..10 and generate 1,490 deterministic SKUs (`SEED=2026`) |
| **Unit Economics Rider Rate** | `engine.ts` line 1701 uses `totalRiderHours * 110` | `codered_context.md` §4.4 uses `eff_rider_hrs * 100.0` | Logged in `INTEGRATION_NOTES.md`; scorecard view computes configurable/standard formula and exposes inputs |
| **Live Orders `run_id`** | Live customer orders are injected directly into active `pulseSim`/`baselineSim` | `orders` PK is `(run_id, order_id)` | In `LIVE`/`HYBRID` mode, `orders.run_id` references `engine_sessions.run_id_pulse` |
