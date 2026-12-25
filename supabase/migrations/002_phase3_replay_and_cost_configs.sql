-- =============================================================================
-- PULSE / Rapid Flow Phase 3 Migration: Replay Jobs & Tenant Cost Configs
-- File: supabase/migrations/002_phase3_replay_and_cost_configs.sql
--
-- Design guarantees:
--   - Strictly additive & idempotent (safe to re-run without dropping objects).
--   - Uses guarded pg_policies existence checks instead of policy drops.
--   - Compatible with Supabase MCP `apply_migration` and `db.migrate` rewrites.
--
-- Role handling notes:
--   - `postgres` (table owner) and `service_role` (BYPASSRLS) bypass RLS
--     naturally because tables use ENABLE (not FORCE) ROW LEVEL SECURITY.
--   - `pulse_app` must bind tenant scope per transaction via:
--       SELECT set_config('app.tenant_id', $1, true);
--     When `app.tenant_id` is unset or empty, policies resolve to 'default'.
--   - `PUBLIC`, `anon`, `authenticated`, and `pulse_copilot_ro` have ALL
--     privileges revoked; `pulse_app` receives SELECT, INSERT, UPDATE only.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS pulse;

-- -----------------------------------------------------------------------------
-- 1. Replay audit jobs (`pulse.replay_jobs`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pulse.replay_jobs (
    job_id          TEXT PRIMARY KEY,
    tenant_id       TEXT NOT NULL DEFAULT 'default',
    source_type     TEXT NOT NULL DEFAULT 'upload',
    source_name     TEXT NOT NULL DEFAULT '',
    preset_id       TEXT,
    provenance      TEXT NOT NULL DEFAULT 'uploaded_replay',
    input_sha256    TEXT,
    stream_sha256   TEXT,
    status          TEXT NOT NULL DEFAULT 'pending',
    progress_pct    DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    orders_loaded   INT NOT NULL DEFAULT 0,
    duration_min    DOUBLE PRECISION,
    summary_json    JSONB,
    artifact_uri    TEXT,
    error_text      TEXT,
    warnings_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    elapsed_sec     DOUBLE PRECISION,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_replay_jobs_tenant_created
    ON pulse.replay_jobs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_replay_jobs_tenant_status
    ON pulse.replay_jobs (tenant_id, status);

-- -----------------------------------------------------------------------------
-- 2. Tenant unit-economics & CFO cost configs (`pulse.tenant_cost_configs`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pulse.tenant_cost_configs (
    tenant_id                   TEXT PRIMARY KEY,
    currency_code               TEXT NOT NULL DEFAULT 'INR',
    realized_capture_pct        DOUBLE PRECISION NOT NULL DEFAULT 65.0,
    aov_inr                     DOUBLE PRECISION NOT NULL DEFAULT 380.0,
    sla_penalty_inr             DOUBLE PRECISION NOT NULL DEFAULT 15.0,
    rider_hourly_cost_inr       DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    fuel_cost_per_km_inr        DOUBLE PRECISION NOT NULL DEFAULT 4.5,
    batch_extra_stop_bonus_inr  DOUBLE PRECISION NOT NULL DEFAULT 12.0,
    picker_labor_per_order_inr  DOUBLE PRECISION NOT NULL DEFAULT 9.5,
    flex_nudge_credit_inr       DOUBLE PRECISION NOT NULL DEFAULT 10.0,
    cancelled_order_loss_inr    DOUBLE PRECISION NOT NULL DEFAULT 45.0,
    co2_kg_per_km               DOUBLE PRECISION NOT NULL DEFAULT 0.082,
    gross_margin_pct            DOUBLE PRECISION NOT NULL DEFAULT 22.0,
    orders_per_store_per_day    INT NOT NULL DEFAULT 1200,
    stores_count                INT NOT NULL DEFAULT 5,
    days_per_month              DOUBLE PRECISION NOT NULL DEFAULT 30.0,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 3. Row-Level Security (RLS) keyed to
--    COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'default')
-- -----------------------------------------------------------------------------
ALTER TABLE pulse.replay_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.tenant_cost_configs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_tbl TEXT;
    v_reg REGCLASS;
    v_schema TEXT;
    v_name TEXT;
    v_tables CONSTANT TEXT[] := ARRAY[
        'replay_jobs',
        'tenant_cost_configs'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        v_reg := to_regclass('pulse.' || v_tbl);
        IF v_reg IS NULL THEN
            CONTINUE;
        END IF;

        SELECT n.nspname, c.relname
          INTO v_schema, v_name
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.oid = v_reg;

        IF NOT EXISTS (
            SELECT 1
              FROM pg_policies
             WHERE schemaname = v_schema
               AND tablename = v_name
               AND policyname = 'pulse_tenant_isolation'
        ) THEN
            EXECUTE format(
                $pol$
                CREATE POLICY pulse_tenant_isolation ON %I.%I
                    AS PERMISSIVE
                    FOR ALL
                    USING (
                        tenant_id = COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'default')
                    )
                    WITH CHECK (
                        tenant_id = COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'default')
                    )
                $pol$,
                v_schema,
                v_name
            );
        END IF;
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Role-guarded least-privilege grants
-- -----------------------------------------------------------------------------
REVOKE ALL ON pulse.replay_jobs FROM PUBLIC;
REVOKE ALL ON pulse.tenant_cost_configs FROM PUBLIC;

DO $$
DECLARE
    v_tbl TEXT;
    v_role TEXT;
    v_reg REGCLASS;
    v_schema TEXT;
    v_name TEXT;
    v_tables CONSTANT TEXT[] := ARRAY[
        'replay_jobs',
        'tenant_cost_configs'
    ];
    v_roles CONSTANT TEXT[] := ARRAY[
        'anon',
        'authenticated',
        'pulse_copilot_ro',
        'pulse_app'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        v_reg := to_regclass('pulse.' || v_tbl);
        IF v_reg IS NULL THEN
            CONTINUE;
        END IF;

        SELECT n.nspname, c.relname
          INTO v_schema, v_name
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.oid = v_reg;

        FOREACH v_role IN ARRAY v_roles LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
                EXECUTE format('REVOKE ALL ON %I.%I FROM %I', v_schema, v_name, v_role);

                IF v_role = 'pulse_app' THEN
                    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', v_schema, v_role);
                    EXECUTE format(
                        'GRANT SELECT, INSERT, UPDATE ON %I.%I TO %I',
                        v_schema,
                        v_name,
                        v_role
                    );
                END IF;
            END IF;
        END LOOP;
    END LOOP;
END $$;
