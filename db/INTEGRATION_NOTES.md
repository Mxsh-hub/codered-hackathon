# PULSE Database Integration Notes (Handoffs for Teammates)

> Because the database workstream is strictly scoped to `supabase/` and `db/`, **no files outside those two folders were edited**. Use the exact snippets below when wiring `api/`, `engine/`, `docker-compose.yml`, `.env.example`, and `observability/`.

---

## 1. Environment Variables (`.env.example`)

Add / map these keys in the root `.env.example`:
```ini
# Point backend DATABASE_URL to the Supavisor transaction pooler (:6543)
DATABASE_URL=${SUPABASE_DB_URL_POOLED}
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=      # server-side only (NEVER prefix with NEXT_PUBLIC_)
SUPABASE_DB_URL_POOLED=         # :6543 transaction pooler (statement_cache_size=0)
SUPABASE_DB_URL_SESSION=        # :5432 session pooler (migrations / seed)
SUPABASE_DB_SCHEMA=pulse
COPILOT_DB_URL_READONLY=        # pulse_copilot_ro login DSN (3s timeout, SELECT on pulse.v_*)
DB_PERSISTER_CONSUMER_GROUP=cg:db-persister
DB_PERSISTER_BATCH_SIZE=500
DB_PERSISTER_FLUSH_MS=1000
DB_PERSISTER_TELEMETRY_SAMPLE_N=1
```

---

## 2. FastAPI Lifespan (`api/main.py`)

Wire `init_pool` / `close_pool` into FastAPI's lifespan handler (never import or query DB on the `< 50 ms` dispatch or `< 60 ms` checkout hot path):

```python
from contextlib import asynccontextmanager
from fastapi import FastAPI
from db.pulse_db.pool import close_pool, init_pool

@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_pool()      # uses SUPABASE_DB_URL_POOLED with statement_cache_size=0
    try:
        yield
    finally:
        await close_pool()

app = FastAPI(lifespan=lifespan)
```

---

## 3. Repository Mapping per Backend Route

| Route File / Endpoint | Repository Functions to Call (`db.pulse_db.repositories.*`) | Notes |
|---|---|---|
| `api/routes/checkout.py` | `stores.list_dark_stores()`, `skus.get_substitutes()` | Warm cache / startup precompute only; keep live quote on Redis |
| `api/routes/orders.py` (`POST /api/v1/orders`, `GET /orders/{id}/track`) | `orders.create_order()`, `orders.record_stage()`, `orders.mark_substituted()`, `orders.get_track()` | In `LIVE`/`HYBRID` mode, pass `session.run_id_pulse` as `run_id` |
| `api/routes/ops.py` (`POST /api/v1/engine/sessions`, overrides) | `sessions.create_session()`, `sessions.set_kill_switch()`, `sessions.get_ab_comparison()`, `chaos.record_override()` | Also creates `simulation_runs` rows via `runs.create_run()` |
| Chaos routes (`/api/v1/chaos/{session_id}/obstacles*`) | `chaos.inject_obstacle()`, `chaos.tune_obstacle()`, `chaos.resolve_obstacle()`, `chaos.list_obstacles()`, `chaos.get_chaos_timeline()`, `chaos.export_session_yaml()` | Every inject/tune/resolve automatically appends to `pulse.obstacle_events` |
| Live ingestion (`/api/v1/live/stores/{id}/inventory`) | `stores.apply_inventory_delta()` | Appends audit row to `pulse.inventory_events` |
| `api/routes/benchmarks.py` | `benchmarks.create_job()`, `benchmarks.update_job()`, `benchmarks.get_job()`, `runs.finish_run()`, `runs.register_artifact()`, `runs.get_run_scorecard()` | `/lab` reads `pulse.v_run_scorecard` & `pulse.v_ab_comparison` |
| `api/routes/copilot.py` | Connect via `COPILOT_DB_URL_READONLY` (`pulse_copilot_ro`) | Query only `pulse.v_run_scorecard`, `pulse.v_ab_comparison`, `pulse.v_rider_safety`, `pulse.v_chaos_timeline`, `pulse.v_incident_summary` |

---

## 4. Docker Compose (`docker-compose.yml`)

1. **Drop `timescale/timescaledb-ha:pg16`:** Supabase Postgres + PostGIS replaces the local TimescaleDB container.
2. **Add `db-persister` service:**
```yaml
  db-persister:
    build: .
    command: python -m db.persister.stream_persister
    env_file:
      - .env
      - db/.env.db
    depends_on:
      - redis
    ports:
      - "9108:9108"
    restart: unless-stopped
```

---

## 5. Prometheus Scrape Target (`observability/prometheus.yml`)

Add a scrape job for the stream persister metrics endpoint (`:9108`):
```yaml
  - job_name: "pulse_db_persister"
    static_configs:
      - targets: ["db-persister:9108"]
```

---

## 6. Observed Spec vs. Existing `src/sim/` Differences

1. **Dark store coordinates & picker capacity:** `src/sim/scenarios.ts` defines relative km `{x, z}` (`-1.65..2.05`) and `pickersNormal`/`pickersPeak`, whereas `codered_context.md` §4.3 lists `{x: 1.4..4.8, y: 1.7..4.6}` and `pickers: 8,7,7,7,7`. `pulse.dark_stores` seeds approximate WGS84 Bengaluru coordinates (`12.9352, 77.6245` etc.) and preserves both `picker_capacity` and `pickers_normal`/`pickers_peak`/`sim_x_km`/`sim_z_km`. Update `db/pulse_db/geo.py` `DARK_STORE_COORDS` if `engine/` introduces exact surveyed GPS coordinates.
2. **Fleet size:** `src/sim/engine.ts` (`createInitialFleet`) creates **118 riders** (`22/18/38/40`), whereas `codered_context.md` §4.3 lists **138 riders** (`38/22/38/40`). `db/seed/seed_reference.py` seeds `1..118` to match `src/sim/engine.ts`.
3. **Rider hourly cost:** `src/sim/engine.ts` uses `₹110/hr` while `codered_context.md` §4.4 uses `₹100/hr`. Ensure `benchmarks/` and `engine/evaluation/unit_economics.py` agree on one constant.
4. **Status & policy names:** `pulse.orders` and `pulse.order_stage_events` accept both `src/sim/types.ts` statuses (`QUEUED_PICK`, `PACKED_WAIT`, `ASSIGNED_JIT`, `OUT_FOR_DELIVERY`, `CANCELLED_STOCKOUT`) and spec §4.3 statuses (`QUEUED`, `PACKED`, `RIDER_ASSIGNED`, `PICKED_UP`, `CANCELLED`).
5. **SKU IDs:** `src/sim/scenarios.ts` `SKU_CATALOG` uses string IDs (`sku-milk`, etc.) while spec §4.1 `pulse.skus` uses `sku_id INT`. `seed_reference.py` maps those 10 anchor SKUs + 5 substitute partners to `sku_id` `1..15` with `sku_code` set to the string ID.
6. **TimescaleDB fallback:** When `timescaledb` is unavailable on Supabase Postgres, `0006_telemetry.sql` uses plain tables + BRIN indexes on `ts`. Backend/Copilot SQL must use standard PostgreSQL `date_trunc(...)` rather than Timescale-only `time_bucket(...)`.
