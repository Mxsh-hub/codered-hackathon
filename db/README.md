# PULSE Warm-Tier Database (`Supabase Postgres + PostGIS`)

This directory (`db/`) and [`../supabase/`](../supabase/) implement the **warm/cold metadata tier** of PULSE in a dedicated `pulse` schema with Row Level Security (RLS) enabled on every table.

---

## 1. Connection Architecture

| Workload | Pooler / Port | `asyncpg` / `psycopg` Setting | Why |
|---|---|---|---|
| **Runtime** (FastAPI, `stream_persister`) | Supavisor **Transaction Pooler (`:6543`)** | `asyncpg`: `statement_cache_size=0`<br>`psycopg 3`: `prepare_threshold=None` | Transaction pooling multiplexes backend connections across transactions, which breaks prepared statements. |
| **Migrations / Seeding / Long COPY** | Supavisor **Session Pooler (`:5432`)** (or direct IPv4/IPv6) | Standard `statement_cache_size=100` | DDL, advisory locks, and multi-statement migrations require session affinity. |
| **Operations Copilot (LLM)** | Transaction or Session Pooler | Role `pulse_copilot_ro` (`statement_timeout = '3s'`) | `SELECT` only on `pulse.v_*` views; raw tables and DML are denied. |

All non-local connections enforce `sslmode=require` (automatically added by `db.pulse_db.config.ensure_sslmode_require`), and all queries qualify the `pulse.` schema explicitly so they never depend on session-level `search_path`.

---

## 2. Quickstart

### Install Python Dependencies
```bash
pip install -r db/requirements-db.txt
```

### Configure Environment
Copy `db/.env.db.example` to `db/.env.db` (git-ignored by `.env*`) and fill in your Supabase credentials:
- `SUPABASE_DB_URL_SESSION` (`:5432`, required for migrations and seeding)
- `SUPABASE_DB_URL_POOLED` (`:6543`, required by the runtime persister)
- `SUPABASE_URL` and `SUPABASE_ANON_KEY` (optional; only used by the anon RLS probe)
- `COPILOT_DB_URL_READONLY` (optional; role `pulse_copilot_ro`)

Get the Postgres connection string from the Supabase project's **Connect** panel and use
the database password in it. The anon/publishable and service-role API keys are not
Postgres credentials and cannot apply migrations. Do not paste API keys or database
passwords into source files or commit `db/.env.db`.

### Check Connectivity & Extensions
```bash
python -m db.pulse_db.check
```
Prints Postgres version, SSL state, and availability of `postgis`, `pgcrypto`, `timescaledb`, `pg_stat_statements`, and `pg_cron`.

### Apply Migrations (`0001` – `0011`)
```bash
python -m db.migrate
```
Migrations are additive and idempotent, tracked in `pulse.schema_migrations`. `0006_telemetry.sql` automatically uses TimescaleDB hypertables if the extension is available, or falls back safely to BRIN indexes on `ts` + composite B-tree indexes.

### Seed Reference Data (`SEED=2026`)
```bash
python -m db.seed.seed_reference
```
Idempotently seeds:
- `dark_stores`: 5 Bengaluru dark stores
- `riders`: 118 riders across 4 overlapping shifts
- `skus`: 1,500 Pareto ABC SKUs (including the 10 UI anchor SKUs + substitute partners)
- `sku_substitutes`: ~6,000 category-matched similarity edges (`similarity` in `[0, 1]`, no self-loops)
- `store_inventory_snapshot`: 7,500 initial stock rows (5 stores × 1,500 SKUs)

### Run the Redis Streams Persister
```bash
python -m db.persister.stream_persister
```
Consumes `stream:orders`, `stream:ticks`, `stream:disruptions`, and `stream:commands:*` under consumer group `cg:db-persister`, commits idempotent batches (`COPY` via staging tables for telemetry) before calling `XACK`, recovers pending entries on startup via `XAUTOCLAIM`, and routes malformed payloads to `pulse.persister_dead_letter`.

### Export a Live Chaos Session to Replayable YAML
```bash
python -m db.seed.export_scenario_from_session <session_uuid> --out data/scenarios/replay.yaml
```

### Run Database Tests
```bash
pytest db/tests -v
```
Tests create a throwaway schema (`pulse_test_<hex>`), apply all 11 migrations, run the suite, and `DROP SCHEMA ... CASCADE` on teardown without touching `pulse` data.

---

## 3. Free-Tier Size Budget & Retention

| Data / Run (`SC-01`, 960 min, 78 active riders) | Row Count | Est. Size (Heap + Indexes) |
|---|---|---|
| `rider_telemetry` (every 15s tick) | ~300,000 rows | **~35–45 MB / run** |
| `tick_telemetry` (every 15s tick) | 3,840 rows | **< 1 MB / run** |
| `orders` + `order_items` + `order_stage_events` | ~3,229 orders | **~2–4 MB / run** |
| **Single-policy full run total** | — | **~40–50 MB / run** |
| **`DUAL_LOCKSTEP_AB` full run total** | — | **~80–100 MB / run** |

To stay comfortably inside Supabase's 500 MB free-tier storage cap:
1. Set `DB_PERSISTER_TELEMETRY_SAMPLE_N=4` to store 1-minute snapshots instead of 15-second snapshots (**~10–12 MB / run**).
2. Prune older runs periodically using:
   ```sql
   SELECT pulse.prune_runs(20);
   ```
   This retains the 20 most recent runs and cascades/deletes older telemetry, incidents, and alerts.
