-- =============================================================================
-- PULSE / Rapid Flow Phase 5 Migration: MCP View Security, Role Timeout & Tasks
-- File: supabase/migrations/004_phase5_mcp_security_and_tasks.sql
--
-- Design guarantees:
--   - Strictly additive & idempotent (safe to re-run without dropping objects).
--   - Uses guarded pg_policies / pg_constraint / to_regclass checks (no policy drops).
--   - Compatible with Supabase MCP `apply_migration` and `db.migrate` rewrites.
--
-- Role handling notes:
--   - All 5 read views (`v_run_scorecard`, `v_ab_comparison`, `v_chaos_timeline`,
--     `v_incident_summary`, `v_rider_safety`) are switched to `security_invoker = true`
--     so caller RLS policies are always enforced on view reads.
--   - `pulse_copilot_ro` receives a guarded `statement_timeout = '3s'` cap to
--     bound copilot/MCP read queries.
--   - `pulse.mcp_tasks` is restricted strictly to `pulse_app` (SELECT, INSERT,
--     UPDATE only; DELETE revoked); `PUBLIC`, `anon`, `authenticated`, and
--     `pulse_copilot_ro` have ALL privileges revoked.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS pulse;

-- -----------------------------------------------------------------------------
-- 1. Enforce `security_invoker = true` on all 5 analytics/safety views
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('pulse.v_run_scorecard') IS NOT NULL THEN
        ALTER VIEW pulse.v_run_scorecard SET (security_invoker = true);
    END IF;
    IF to_regclass('pulse.v_ab_comparison') IS NOT NULL THEN
        ALTER VIEW pulse.v_ab_comparison SET (security_invoker = true);
    END IF;
    IF to_regclass('pulse.v_chaos_timeline') IS NOT NULL THEN
        ALTER VIEW pulse.v_chaos_timeline SET (security_invoker = true);
    END IF;
    IF to_regclass('pulse.v_incident_summary') IS NOT NULL THEN
        ALTER VIEW pulse.v_incident_summary SET (security_invoker = true);
    END IF;
    IF to_regclass('pulse.v_rider_safety') IS NOT NULL THEN
        ALTER VIEW pulse.v_rider_safety SET (security_invoker = true);
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Guarded statement timeout cap for read-only copilot/MCP role
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pulse_copilot_ro') THEN
        BEGIN
            ALTER ROLE pulse_copilot_ro SET statement_timeout = '3s';
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE NOTICE 'Skipping statement_timeout for pulse_copilot_ro: insufficient_privilege';
        END;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Async MCP task tracking table (`pulse.mcp_tasks`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pulse.mcp_tasks (
    task_id             TEXT PRIMARY KEY,
    tenant_id           TEXT NOT NULL DEFAULT 'default',
    tool_name           TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'submitted',
    progress_pct        DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    result_summary_json JSONB,
    artifact_uri        TEXT,
    error_text          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at          TIMESTAMPTZ
);

DO $$
DECLARE
    v_reg    REGCLASS := to_regclass('pulse.mcp_tasks');
    v_schema TEXT;
    v_name   TEXT;
BEGIN
    IF v_reg IS NULL THEN
        RETURN;
    END IF;

    SELECT n.nspname, c.relname
      INTO v_schema, v_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.oid = v_reg;

    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conrelid = v_reg
           AND conname = 'chk_mcp_tasks_status'
    ) THEN
        EXECUTE format(
            'ALTER TABLE %I.%I ADD CONSTRAINT chk_mcp_tasks_status CHECK (status IN (''submitted'', ''working'', ''input_required'', ''completed'', ''failed'', ''cancelled''))',
            v_schema,
            v_name
        );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_mcp_tasks_tenant_status
    ON pulse.mcp_tasks (tenant_id, status, created_at DESC);

-- -----------------------------------------------------------------------------
-- 4. Row-Level Security (RLS) on `pulse.mcp_tasks`
-- -----------------------------------------------------------------------------
ALTER TABLE pulse.mcp_tasks ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_reg    REGCLASS := to_regclass('pulse.mcp_tasks');
    v_schema TEXT;
    v_name   TEXT;
BEGIN
    IF v_reg IS NULL THEN
        RETURN;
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
END $$;

-- -----------------------------------------------------------------------------
-- 5. Role-guarded least-privilege grants on `pulse.mcp_tasks`
-- -----------------------------------------------------------------------------
REVOKE ALL ON pulse.mcp_tasks FROM PUBLIC;

DO $$
DECLARE
    v_role   TEXT;
    v_reg    REGCLASS := to_regclass('pulse.mcp_tasks');
    v_schema TEXT;
    v_name   TEXT;
    v_roles  CONSTANT TEXT[] := ARRAY[
        'anon',
        'authenticated',
        'pulse_copilot_ro',
        'pulse_app'
    ];
BEGIN
    IF v_reg IS NULL THEN
        RETURN;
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
                EXECUTE format('REVOKE DELETE ON %I.%I FROM %I', v_schema, v_name, v_role);
            END IF;
        END IF;
    END LOOP;
END $$;
