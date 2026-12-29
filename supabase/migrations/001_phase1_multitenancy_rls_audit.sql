-- =============================================================================
-- PULSE Phase 1 Migration: Multi-Tenancy, RLS Isolation, SKU Code & MCP Audit
-- File: supabase/migrations/001_phase1_multitenancy_rls_audit.sql
--
-- Design guarantees:
--   - Strictly additive & idempotent (safe on already-seeded `pulse` schema).
--   - Non-destructive SQL only (no table drops, truncations, row deletions, or bulk file loads).
--   - Guarded with to_regclass(...) IS NOT NULL for partial/minimal schemas.
--   - Compatible with Supabase MCP `apply_migration` and `db.migrate` rewrites.
--
-- Role handling notes:
--   - `postgres` (table owner) and `service_role` (BYPASSRLS) bypass RLS
--     naturally because tables use ENABLE (not FORCE) ROW LEVEL SECURITY.
--   - `pulse_app` and `pulse_copilot_ro` must bind tenant scope per transaction:
--       SELECT set_config('app.tenant_id', $1, true);
--     When `app.tenant_id` is unset or empty, policies fail closed (0 rows).
--   - Views (`pulse.v_*`) owned by `postgres` run with owner privileges unless
--     created with `security_invoker = true`; keep `pulse_copilot_ro` restricted
--     to `SELECT` on approved views only (no raw table grants, no DML).
--   - Audit existing `pg_policies` if legacy permissive `USING (true)` policies
--     were created for `anon`, `authenticated`, or `pulse_app`.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS pulse;

-- -----------------------------------------------------------------------------
-- 1. Multi-tenancy columns (`tenant_id` on tenant-scoped tables, `city_id` on
--    spatial/session tables)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_tbl TEXT;
    v_reg REGCLASS;
    v_schema TEXT;
    v_name TEXT;
    v_tenant_tables CONSTANT TEXT[] := ARRAY[
        'dark_stores',
        'skus',
        'sku_substitutes',
        'riders',
        'engine_sessions',
        'simulation_runs',
        'benchmark_jobs',
        'run_artifacts',
        'orders',
        'order_items',
        'order_stage_events',
        'order_substitutions',
        'store_inventory_snapshot',
        'inventory_events',
        'tick_telemetry',
        'rider_telemetry',
        'solver_latency',
        'persister_dead_letter',
        'active_obstacles',
        'obstacle_events',
        'rider_incidents',
        'operator_overrides',
        'alerts'
    ];
    v_city_tables CONSTANT TEXT[] := ARRAY[
        'dark_stores',
        'engine_sessions',
        'simulation_runs',
        'orders',
        'riders'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tenant_tables LOOP
        v_reg := to_regclass('pulse.' || v_tbl);
        IF v_reg IS NOT NULL THEN
            SELECT n.nspname, c.relname
              INTO v_schema, v_name
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.oid = v_reg;

            EXECUTE format(
                'ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT %L',
                v_schema,
                v_name,
                'default'
            );
        END IF;
    END LOOP;

    FOREACH v_tbl IN ARRAY v_city_tables LOOP
        v_reg := to_regclass('pulse.' || v_tbl);
        IF v_reg IS NOT NULL THEN
            SELECT n.nspname, c.relname
              INTO v_schema, v_name
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.oid = v_reg;

            EXECUTE format(
                'ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS city_id TEXT NOT NULL DEFAULT %L',
                v_schema,
                v_name,
                'blr-se'
            );
        END IF;
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 2. SKU string code mapping (`pulse.skus.sku_code`) + collision-safe backfill
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_reg REGCLASS := to_regclass('pulse.skus');
    v_schema TEXT;
    v_name TEXT;
    v_has_name BOOLEAN;
    v_has_sku_id BOOLEAN;
BEGIN
    IF v_reg IS NULL THEN
        RETURN;
    END IF;

    SELECT n.nspname, c.relname
      INTO v_schema, v_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.oid = v_reg;

    EXECUTE format(
        'ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS sku_code TEXT',
        v_schema,
        v_name
    );

    SELECT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = v_reg AND attname = 'name' AND NOT attisdropped
    ) INTO v_has_name;

    SELECT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = v_reg AND attname = 'sku_id' AND NOT attisdropped
    ) INTO v_has_sku_id;

    IF v_has_sku_id THEN
        EXECUTE format(
            $upd$
            WITH existing_codes AS (
                SELECT sku_code
                  FROM %1$I.%2$I
                 WHERE sku_code IS NOT NULL AND btrim(sku_code) <> ''
            ),
            mapped AS (
                SELECT s.sku_id,
                       CASE
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%amul taaza toned milk%%' THEN 'sku-milk'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%licious classic brown eggs%%' THEN 'sku-eggs'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%health factory sourdough%%' THEN 'sku-bread'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%epigamia greek yogurt%%' THEN 'sku-curd'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%fresh red onions%%' THEN 'sku-onions'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%hybrid vine tomatoes%%' THEN 'sku-tomatoes'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%blue tokai cold brew%%' THEN 'sku-coffee'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%milky mist malai paneer%%' THEN 'sku-paneer'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%paper boat jaljeera%%' THEN 'sku-chips'
                           WHEN lower(COALESCE(%3$s, '')) LIKE '%%daawat rozana basmati rice%%' THEN 'sku-rice'
                           ELSE 'sku-' || lpad(s.sku_id::TEXT, 4, '0')
                       END AS base_code
                  FROM %1$I.%2$I s
                 WHERE s.sku_code IS NULL OR btrim(s.sku_code) = ''
            ),
            dedup AS (
                SELECT m.sku_id,
                       m.base_code,
                       row_number() OVER (PARTITION BY m.base_code ORDER BY m.sku_id) AS rn,
                       (ec.sku_code IS NOT NULL) AS exists_already
                  FROM mapped m
                  LEFT JOIN existing_codes ec ON ec.sku_code = m.base_code
            )
            UPDATE %1$I.%2$I s
               SET sku_code = CASE
                   WHEN d.rn = 1 AND NOT d.exists_already THEN d.base_code
                   ELSE 'sku-id-' || d.sku_id::TEXT
               END
              FROM dedup d
             WHERE s.sku_id = d.sku_id
               AND (s.sku_code IS NULL OR btrim(s.sku_code) = '')
            $upd$,
            v_schema,
            v_name,
            CASE WHEN v_has_name THEN 's.name' ELSE 'NULL::TEXT' END
        );
    END IF;

    EXECUTE format(
        'CREATE INDEX IF NOT EXISTS idx_skus_sku_code ON %I.%I (sku_code)',
        v_schema,
        v_name
    );
    EXECUTE format(
        'CREATE INDEX IF NOT EXISTS idx_skus_tenant_sku_code ON %I.%I (tenant_id, sku_code)',
        v_schema,
        v_name
    );
END $$;

-- -----------------------------------------------------------------------------
-- 3. Row-Level Security (RLS) keyed to `NULLIF(current_setting('app.tenant_id', true), '')`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_tbl TEXT;
    v_reg REGCLASS;
    v_schema TEXT;
    v_name TEXT;
    v_tenant_tables CONSTANT TEXT[] := ARRAY[
        'dark_stores',
        'skus',
        'sku_substitutes',
        'riders',
        'engine_sessions',
        'simulation_runs',
        'benchmark_jobs',
        'run_artifacts',
        'orders',
        'order_items',
        'order_stage_events',
        'order_substitutions',
        'store_inventory_snapshot',
        'inventory_events',
        'tick_telemetry',
        'rider_telemetry',
        'solver_latency',
        'persister_dead_letter',
        'active_obstacles',
        'obstacle_events',
        'rider_incidents',
        'operator_overrides',
        'alerts'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tenant_tables LOOP
        v_reg := to_regclass('pulse.' || v_tbl);
        IF v_reg IS NOT NULL THEN
            SELECT n.nspname, c.relname
              INTO v_schema, v_name
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.oid = v_reg;

            EXECUTE format(
                'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
                v_schema,
                v_name
            );
            EXECUTE format(
                'DROP POLICY IF EXISTS pulse_tenant_isolation ON %I.%I',
                v_schema,
                v_name
            );
            EXECUTE format(
                $pol$
                CREATE POLICY pulse_tenant_isolation ON %I.%I
                    AS PERMISSIVE
                    FOR ALL
                    USING (
                        NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
                        AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
                    )
                    WITH CHECK (
                        NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
                        AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
                    )
                $pol$,
                v_schema,
                v_name
            );
        END IF;
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Append-only MCP tool audit log (`pulse.mcp_audit_log`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pulse.mcp_audit_log (
    id               BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    ts               TIMESTAMPTZ NOT NULL DEFAULT now(),
    tenant_id        TEXT NOT NULL DEFAULT 'default',
    mcp_client_id    TEXT,
    actor_sub        TEXT,
    token_jti        TEXT,
    tool_name        TEXT NOT NULL,
    args_sha256      TEXT NOT NULL,
    elicitation_id   TEXT,
    decision_outcome TEXT NOT NULL,
    latency_ms       DOUBLE PRECISION CHECK (latency_ms IS NULL OR latency_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_mcp_audit_tenant_ts
    ON pulse.mcp_audit_log (tenant_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_tenant_tool_ts
    ON pulse.mcp_audit_log (tenant_id, tool_name, ts DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_token_jti
    ON pulse.mcp_audit_log (token_jti)
    WHERE token_jti IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mcp_audit_elicitation_id
    ON pulse.mcp_audit_log (elicitation_id)
    WHERE elicitation_id IS NOT NULL;

ALTER TABLE pulse.mcp_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pulse_mcp_audit_select ON pulse.mcp_audit_log;
CREATE POLICY pulse_mcp_audit_select ON pulse.mcp_audit_log
    AS PERMISSIVE
    FOR SELECT
    USING (
        NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
        AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
    );

DROP POLICY IF EXISTS pulse_mcp_audit_insert ON pulse.mcp_audit_log;
CREATE POLICY pulse_mcp_audit_insert ON pulse.mcp_audit_log
    AS PERMISSIVE
    FOR INSERT
    WITH CHECK (
        NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
        AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
    );

REVOKE UPDATE, DELETE, TRUNCATE ON pulse.mcp_audit_log FROM PUBLIC;

DO $$
DECLARE
    v_role TEXT;
    v_audit_reg REGCLASS := to_regclass('pulse.mcp_audit_log');
    v_schema TEXT;
    v_seq TEXT;
    v_roles CONSTANT TEXT[] := ARRAY[
        'pulse_app',
        'pulse_copilot_ro',
        'authenticated',
        'anon'
    ];
BEGIN
    IF v_audit_reg IS NULL THEN
        RETURN;
    END IF;

    SELECT n.nspname
      INTO v_schema
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.oid = v_audit_reg;

    v_seq := pg_get_serial_sequence(format('%I.mcp_audit_log', v_schema), 'id');

    FOREACH v_role IN ARRAY v_roles LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
            EXECUTE format(
                'REVOKE UPDATE, DELETE, TRUNCATE ON %I.mcp_audit_log FROM %I',
                v_schema,
                v_role
            );

            IF v_role = 'pulse_app' THEN
                EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', v_schema, v_role);
                EXECUTE format(
                    'GRANT SELECT, INSERT ON %I.mcp_audit_log TO %I',
                    v_schema,
                    v_role
                );
                IF v_seq IS NOT NULL THEN
                    EXECUTE format(
                        'GRANT USAGE, SELECT ON SEQUENCE %s TO %I',
                        v_seq,
                        v_role
                    );
                END IF;
            ELSE
                EXECUTE format(
                    'REVOKE INSERT ON %I.mcp_audit_log FROM %I',
                    v_schema,
                    v_role
                );
            END IF;
        END IF;
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Hot-path composite indexes on `(tenant_id, ...)`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_idx RECORD;
    v_reg REGCLASS;
    v_schema TEXT;
    v_name TEXT;
    v_col TEXT;
    v_cols_ok BOOLEAN;
BEGIN
    FOR v_idx IN
        SELECT * FROM (VALUES
            ('idx_dark_stores_tenant_store',       'dark_stores',              'tenant_id, store_id',                 ARRAY['tenant_id', 'store_id']),
            ('idx_skus_tenant_cat_abc',            'skus',                     'tenant_id, category, abc_class',      ARRAY['tenant_id', 'category', 'abc_class']),
            ('idx_sku_subs_tenant_sku',            'sku_substitutes',          'tenant_id, sku_id',                   ARRAY['tenant_id', 'sku_id']),
            ('idx_riders_tenant_store_active',     'riders',                   'tenant_id, home_store, active',       ARRAY['tenant_id', 'home_store', 'active']),
            ('idx_engine_sessions_tenant_created', 'engine_sessions',          'tenant_id, created_at DESC',          ARRAY['tenant_id', 'created_at']),
            ('idx_sim_runs_tenant_sess_started',   'simulation_runs',          'tenant_id, session_id, started_at DESC', ARRAY['tenant_id', 'session_id', 'started_at']),
            ('idx_orders_tenant_run_status',       'orders',                   'tenant_id, run_id, status',           ARRAY['tenant_id', 'run_id', 'status']),
            ('idx_orders_tenant_sess_placed',      'orders',                   'tenant_id, session_id, placed_at_min DESC', ARRAY['tenant_id', 'session_id', 'placed_at_min']),
            ('idx_order_items_tenant_run_order',   'order_items',              'tenant_id, run_id, order_id',         ARRAY['tenant_id', 'run_id', 'order_id']),
            ('idx_order_stages_tenant_run_order',  'order_stage_events',       'tenant_id, run_id, order_id, sim_min', ARRAY['tenant_id', 'run_id', 'order_id', 'sim_min']),
            ('idx_inv_snapshot_tenant_store_sku',  'store_inventory_snapshot', 'tenant_id, store_id, sku_id',         ARRAY['tenant_id', 'store_id', 'sku_id']),
            ('idx_inv_events_tenant_store_sku',    'inventory_events',         'tenant_id, store_id, sku_id',         ARRAY['tenant_id', 'store_id', 'sku_id']),
            ('idx_tick_tel_tenant_run_sim',        'tick_telemetry',           'tenant_id, run_id, sim_min DESC',     ARRAY['tenant_id', 'run_id', 'sim_min']),
            ('idx_rider_tel_tenant_run_rider_ts',  'rider_telemetry',          'tenant_id, run_id, rider_id, ts DESC', ARRAY['tenant_id', 'run_id', 'rider_id', 'ts']),
            ('idx_obstacles_tenant_sess_active',   'active_obstacles',         'tenant_id, session_id, active',       ARRAY['tenant_id', 'session_id', 'active']),
            ('idx_obstacle_evts_tenant_sess_sim',  'obstacle_events',          'tenant_id, session_id, sim_min',      ARRAY['tenant_id', 'session_id', 'sim_min']),
            ('idx_incidents_tenant_run_sim',       'rider_incidents',          'tenant_id, run_id, sim_min',          ARRAY['tenant_id', 'run_id', 'sim_min']),
            ('idx_alerts_tenant_run_sim',          'alerts',                   'tenant_id, run_id, sim_min',          ARRAY['tenant_id', 'run_id', 'sim_min'])
        ) AS t(idx_name, tbl_name, col_expr, required_cols)
    LOOP
        v_reg := to_regclass('pulse.' || v_idx.tbl_name);
        IF v_reg IS NULL THEN
            CONTINUE;
        END IF;

        v_cols_ok := TRUE;
        FOREACH v_col IN ARRAY v_idx.required_cols LOOP
            IF NOT EXISTS (
                SELECT 1 FROM pg_attribute
                 WHERE attrelid = v_reg AND attname = v_col AND NOT attisdropped
            ) THEN
                v_cols_ok := FALSE;
                EXIT;
            END IF;
        END LOOP;

        IF v_cols_ok THEN
            SELECT n.nspname, c.relname
              INTO v_schema, v_name
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.oid = v_reg;

            EXECUTE format(
                'CREATE INDEX IF NOT EXISTS %I ON %I.%I (%s)',
                v_idx.idx_name,
                v_schema,
                v_name,
                v_idx.col_expr
            );
        END IF;
    END LOOP;
END $$;
