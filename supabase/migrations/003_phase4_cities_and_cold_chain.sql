-- =============================================================================
-- PULSE / Rapid Flow Phase 4 Migration: Multi-City Presets & Cold-Chain Schema
-- File: supabase/migrations/003_phase4_cities_and_cold_chain.sql
--
-- Design guarantees:
--   - Strictly additive & idempotent (safe to re-run without dropping objects).
--   - Uses guarded pg_policies / pg_constraint existence checks (no policy drops).
--   - Guarded with to_regclass(...) IS NOT NULL for partial/minimal schemas.
--   - Compatible with Supabase MCP `apply_migration` and `db.migrate` rewrites.
--
-- Role handling notes:
--   - `postgres` (table owner) and `service_role` (BYPASSRLS) bypass RLS
--     naturally because tables use ENABLE (not FORCE) ROW LEVEL SECURITY.
--   - `pulse_app` must bind tenant scope per transaction via:
--       SELECT set_config('app.tenant_id', $1, true);
--     When `app.tenant_id` is unset or empty, policies resolve to 'default'.
--   - `PUBLIC`, `anon`, `authenticated`, and `pulse_copilot_ro` have ALL
--     privileges revoked on pulse cities table; `pulse_app` receives
--     SELECT, INSERT, UPDATE only.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS pulse;

-- -----------------------------------------------------------------------------
-- 1. Multi-city configuration & preset table (`pulse.cities`)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pulse.cities (
    city_id          TEXT NOT NULL,
    tenant_id        TEXT NOT NULL DEFAULT 'default',
    display_name     TEXT NOT NULL,
    center_lat       DOUBLE PRECISION NOT NULL,
    center_lon       DOUBLE PRECISION NOT NULL,
    circuity_factor  DOUBLE PRECISION NOT NULL DEFAULT 1.32,
    timezone         TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    h3_resolution    SMALLINT NOT NULL DEFAULT 8,
    is_preset        BOOLEAN NOT NULL DEFAULT FALSE,
    stores_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, city_id)
);

CREATE INDEX IF NOT EXISTS idx_cities_tenant
    ON pulse.cities (tenant_id);

-- Guarded composite index on dark_stores (tenant_id, city_id)
DO $$
DECLARE
    v_reg    REGCLASS := to_regclass('pulse.dark_stores');
    v_schema TEXT;
    v_name   TEXT;
BEGIN
    IF v_reg IS NULL THEN
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = v_reg AND attname = 'tenant_id' AND NOT attisdropped
    ) AND EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = v_reg AND attname = 'city_id' AND NOT attisdropped
    ) THEN
        SELECT n.nspname, c.relname
          INTO v_schema, v_name
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.oid = v_reg;

        EXECUTE format(
            'CREATE INDEX IF NOT EXISTS idx_dark_stores_tenant_city ON %I.%I (tenant_id, city_id)',
            v_schema,
            v_name
        );
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Row-Level Security (RLS) on `pulse.cities`
--    Tenants can read their own cities plus shared 'default' presets;
--    writes are strictly restricted to the active tenant.
-- -----------------------------------------------------------------------------
ALTER TABLE pulse.cities ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_reg    REGCLASS := to_regclass('pulse.cities');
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
                    OR (is_preset = TRUE AND tenant_id = 'default')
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
-- 3. Role-guarded least-privilege grants on `pulse.cities`
-- -----------------------------------------------------------------------------
REVOKE ALL ON pulse.cities FROM PUBLIC;

DO $$
DECLARE
    v_role   TEXT;
    v_reg    REGCLASS := to_regclass('pulse.cities');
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
            END IF;
        END IF;
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Cold-chain columns & guarded CHECK constraints on `pulse.skus` and
--    `pulse.store_inventory_snapshot`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_entry    RECORD;
    v_reg      REGCLASS;
    v_schema   TEXT;
    v_name     TEXT;
BEGIN
    FOR v_entry IN
        SELECT * FROM (VALUES
            ('skus',                     'chk_skus_storage_class'),
            ('store_inventory_snapshot', 'chk_store_inventory_storage_class')
        ) AS t(tbl_name, con_name)
    LOOP
        v_reg := to_regclass('pulse.' || v_entry.tbl_name);
        IF v_reg IS NULL THEN
            CONTINUE;
        END IF;

        SELECT n.nspname, c.relname
          INTO v_schema, v_name
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.oid = v_reg;

        EXECUTE format(
            'ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS storage_class TEXT NOT NULL DEFAULT %L',
            v_schema,
            v_name,
            'AMBIENT'
        );
        EXECUTE format(
            'ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS shelf_life_hours_remaining DOUBLE PRECISION NOT NULL DEFAULT 720.0',
            v_schema,
            v_name
        );

        IF NOT EXISTS (
            SELECT 1
              FROM pg_constraint
             WHERE conrelid = v_reg
               AND conname = v_entry.con_name
        ) THEN
            EXECUTE format(
                'ALTER TABLE %I.%I ADD CONSTRAINT %I CHECK (storage_class IN (''AMBIENT'', ''CHILLED_4C'', ''FROZEN_MINUS18C''))',
                v_schema,
                v_name,
                v_entry.con_name
            );
        END IF;
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Set-based category/keyword backfill on `pulse.skus` + propagation to
--    `pulse.store_inventory_snapshot`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_sku_reg      REGCLASS := to_regclass('pulse.skus');
    v_inv_reg      REGCLASS := to_regclass('pulse.store_inventory_snapshot');
    v_sku_schema   TEXT;
    v_sku_name     TEXT;
    v_inv_schema   TEXT;
    v_inv_name     TEXT;
    v_has_name     BOOLEAN;
    v_has_category BOOLEAN;
    v_has_sku_id   BOOLEAN;
    v_has_tenant   BOOLEAN;
BEGIN
    IF v_sku_reg IS NULL THEN
        RETURN;
    END IF;

    SELECT n.nspname, c.relname
      INTO v_sku_schema, v_sku_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.oid = v_sku_reg;

    SELECT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = v_sku_reg AND attname = 'name' AND NOT attisdropped
    ) INTO v_has_name;

    SELECT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = v_sku_reg AND attname = 'category' AND NOT attisdropped
    ) INTO v_has_category;

    IF v_has_name OR v_has_category THEN
        EXECUTE format(
            $upd$
            UPDATE %1$I.%2$I s
               SET storage_class = CASE
                       WHEN lower(COALESCE(%3$s, '')) ~ '(ice cream|frozen|kulfi|gelato|peas|nuggets|fries)'
                           THEN 'FROZEN_MINUS18C'
                       WHEN lower(COALESCE(%4$s, '')) = 'dairy & breakfast'
                           THEN 'CHILLED_4C'
                       WHEN lower(COALESCE(%4$s, '')) = 'fruits & veg'
                           THEN 'CHILLED_4C'
                       WHEN lower(COALESCE(%4$s, '')) = 'bakery'
                           THEN 'AMBIENT'
                       ELSE 'AMBIENT'
                   END,
                   shelf_life_hours_remaining = CASE
                       WHEN lower(COALESCE(%3$s, '')) ~ '(ice cream|frozen|kulfi|gelato|peas|nuggets|fries)'
                           THEN 168.0
                       WHEN lower(COALESCE(%4$s, '')) = 'dairy & breakfast'
                           THEN 48.0
                       WHEN lower(COALESCE(%4$s, '')) = 'fruits & veg'
                           THEN 36.0
                       WHEN lower(COALESCE(%4$s, '')) = 'bakery'
                           THEN 24.0
                       ELSE 720.0
                   END
             WHERE s.storage_class = 'AMBIENT'
               AND s.shelf_life_hours_remaining = 720.0
            $upd$,
            v_sku_schema,
            v_sku_name,
            CASE WHEN v_has_name THEN 's.name' ELSE 'NULL::TEXT' END,
            CASE WHEN v_has_category THEN 's.category' ELSE 'NULL::TEXT' END
        );
    END IF;

    IF v_inv_reg IS NULL THEN
        RETURN;
    END IF;

    SELECT n.nspname, c.relname
      INTO v_inv_schema, v_inv_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.oid = v_inv_reg;

    SELECT (
        EXISTS (
            SELECT 1 FROM pg_attribute
             WHERE attrelid = v_sku_reg AND attname = 'sku_id' AND NOT attisdropped
        )
        AND EXISTS (
            SELECT 1 FROM pg_attribute
             WHERE attrelid = v_inv_reg AND attname = 'sku_id' AND NOT attisdropped
        )
    ) INTO v_has_sku_id;

    SELECT (
        EXISTS (
            SELECT 1 FROM pg_attribute
             WHERE attrelid = v_sku_reg AND attname = 'tenant_id' AND NOT attisdropped
        )
        AND EXISTS (
            SELECT 1 FROM pg_attribute
             WHERE attrelid = v_inv_reg AND attname = 'tenant_id' AND NOT attisdropped
        )
    ) INTO v_has_tenant;

    IF v_has_sku_id THEN
        EXECUTE format(
            $prop$
            UPDATE %1$I.%2$I inv
               SET storage_class = s.storage_class,
                   shelf_life_hours_remaining = s.shelf_life_hours_remaining
              FROM %3$I.%4$I s
             WHERE inv.sku_id = s.sku_id
               %5$s
               AND (
                   inv.storage_class IS DISTINCT FROM s.storage_class
                   OR (
                       inv.shelf_life_hours_remaining = 720.0
                       AND s.shelf_life_hours_remaining <> 720.0
                   )
               )
            $prop$,
            v_inv_schema,
            v_inv_name,
            v_sku_schema,
            v_sku_name,
            CASE WHEN v_has_tenant THEN 'AND inv.tenant_id = s.tenant_id' ELSE '' END
        );
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 6. Seed 4 built-in Indian city presets (`tenant_id = 'default'`, `is_preset = TRUE`)
-- -----------------------------------------------------------------------------
INSERT INTO pulse.cities (
    city_id,
    tenant_id,
    display_name,
    center_lat,
    center_lon,
    circuity_factor,
    timezone,
    h3_resolution,
    is_preset,
    stores_json
)
VALUES
    (
        'blr-se',
        'default',
        'SE Bengaluru',
        12.9279,
        77.6271,
        1.32,
        'Asia/Kolkata',
        8,
        TRUE,
        '[
            {"store_id": 0, "code": "DS-1", "name": "Koramangala 4th Block", "lat": 12.931044, "lon": 77.621109},
            {"store_id": 1, "code": "DS-2", "name": "HSR Layout Sector 2", "lat": 12.919366, "lon": 77.634013},
            {"store_id": 2, "code": "DS-3", "name": "Indiranagar 100ft Rd", "lat": 12.942722, "lon": 77.634934},
            {"store_id": 3, "code": "DS-4", "name": "BTM Layout 2nd Stage", "lat": 12.917569, "lon": 77.611892},
            {"store_id": 4, "code": "DS-5", "name": "Bellandur Sarjapur Rd", "lat": 12.924756, "lon": 77.645994}
        ]'::jsonb
    ),
    (
        'bom-bandra',
        'default',
        'Mumbai',
        19.0330,
        72.8355,
        1.35,
        'Asia/Kolkata',
        8,
        TRUE,
        '[
            {"store_id": 0, "code": "DS-1", "name": "Bandra West Linking Rd", "lat": 19.060000, "lon": 72.834000},
            {"store_id": 1, "code": "DS-2", "name": "Lower Parel Peninsula", "lat": 18.998600, "lon": 72.826600},
            {"store_id": 2, "code": "DS-3", "name": "Dadar Shivaji Park", "lat": 19.027000, "lon": 72.838000},
            {"store_id": 3, "code": "DS-4", "name": "Worli Sea Face", "lat": 19.017600, "lon": 72.816200},
            {"store_id": 4, "code": "DS-5", "name": "BKC G-Block", "lat": 19.065300, "lon": 72.868700}
        ]'::jsonb
    ),
    (
        'del-gurugram',
        'default',
        'Gurugram',
        28.4595,
        77.0266,
        1.30,
        'Asia/Kolkata',
        8,
        TRUE,
        '[
            {"store_id": 0, "code": "DS-1", "name": "DLF Cyber Hub", "lat": 28.494600, "lon": 77.088800},
            {"store_id": 1, "code": "DS-2", "name": "Golf Course Rd Sec 43", "lat": 28.456500, "lon": 77.093200},
            {"store_id": 2, "code": "DS-3", "name": "MG Road Sikanderpur", "lat": 28.481000, "lon": 77.093400},
            {"store_id": 3, "code": "DS-4", "name": "Sector 29 Market", "lat": 28.468200, "lon": 77.063000},
            {"store_id": 4, "code": "DS-5", "name": "Sohna Rd Sector 49", "lat": 28.412600, "lon": 77.043400}
        ]'::jsonb
    ),
    (
        'hyd-hitec',
        'default',
        'Hyderabad',
        17.4435,
        78.3772,
        1.32,
        'Asia/Kolkata',
        8,
        TRUE,
        '[
            {"store_id": 0, "code": "DS-1", "name": "HITEC City Mindspace", "lat": 17.443500, "lon": 78.377200},
            {"store_id": 1, "code": "DS-2", "name": "Gachibowli Financial Dist", "lat": 17.423900, "lon": 78.348900},
            {"store_id": 2, "code": "DS-3", "name": "Madhapur Ayyappa Society", "lat": 17.448300, "lon": 78.391500},
            {"store_id": 3, "code": "DS-4", "name": "Kondapur Botanical Rd", "lat": 17.460000, "lon": 78.356800},
            {"store_id": 4, "code": "DS-5", "name": "Jubilee Hills Rd 36", "lat": 17.431200, "lon": 78.407100}
        ]'::jsonb
    )
ON CONFLICT (tenant_id, city_id) DO NOTHING;
