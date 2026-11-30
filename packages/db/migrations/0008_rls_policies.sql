-- 0008 — Row-Level Security policies (03 §4.2, 02 §7.7) — defence in depth behind ScopedDb + composite FKs.
--
-- Roles:
--   cadence_app    NOLOGIN, NOBYPASSRLS — ScopedDb switches to it with `SET LOCAL ROLE cadence_app` when RLS
--                  enforcement is on (default in multi_user mode). Policies read `cadence.user_id`, which
--                  ScopedDb sets transaction-locally via set_config(..., true).
--   cadence_ingest NOLOGIN, BYPASSRLS   — global catalogue ingestion / system jobs (ctx.actor = 'system').
--
-- RLS is ENABLED (not FORCED): the table owner / migration role keeps full access for migrations, seeds and
-- system jobs, while any session running as cadence_app is filtered. Queries without cadence.user_id set
-- see 0 rows (cadence_current_user_id() returns NULL).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cadence_app') THEN
    CREATE ROLE cadence_app NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cadence_ingest') THEN
    CREATE ROLE cadence_ingest NOLOGIN BYPASSRLS;
  END IF;
  EXECUTE 'GRANT USAGE ON SCHEMA public TO cadence_app, cadence_ingest';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cadence_app, cadence_ingest';
  EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO cadence_app, cadence_ingest';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO cadence_app, cadence_ingest';
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  RAISE NOTICE 'skipping cadence role creation/grants on managed postgres: %', SQLERRM;
END $$;

-- Allow the migration/app login role to assume both roles (no-op for superusers).
DO $$
BEGIN
  EXECUTE format('GRANT cadence_app, cadence_ingest TO %I', current_user);
EXCEPTION WHEN others THEN
  RAISE NOTICE 'could not grant cadence roles to %: %', current_user, SQLERRM;
END $$;

-- ─────────────────────────────────────────── user-owned tables: user_id = current tenant
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles','preferences','consent_records','goals','audit_events','sync_idempotency_keys','notifications',
    'recipes','recipe_ingredients','user_food_aliases',
    'meal_entries','meal_entry_items','meal_entry_revisions','diary_days',
    'body_measurements',
    'workout_templates','workout_template_days','workout_sessions','exercise_sets','cardio_activities',
    'agent_runs','tool_invocations','mcp_tokens'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (user_id = cadence_current_user_id()) WITH CHECK (user_id = cadence_current_user_id())',
      t || '_owner', t);
  END LOOP;
END $$;

-- ─────────────────────────────────────────── shared catalogues: global rows readable, writes only to own rows
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['foods','food_sources','food_portions','exercises','exercise_variants','model_connections'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (user_id IS NULL OR user_id = cadence_current_user_id()) WITH CHECK (user_id = cadence_current_user_id())',
      t || '_visible', t);
  END LOOP;
END $$;

-- ─────────────────────────────────────────── special cases
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_self ON users
  USING (id = cadence_current_user_id())
  WITH CHECK (id = cadence_current_user_id());

ALTER TABLE user_invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_invitations_inviter ON user_invitations
  USING (invited_by_user_id = cadence_current_user_id())
  WITH CHECK (invited_by_user_id = cadence_current_user_id());

-- food_nutrients has no user_id: visibility follows the parent food.
ALTER TABLE food_nutrients ENABLE ROW LEVEL SECURITY;
CREATE POLICY food_nutrients_visible ON food_nutrients
  USING (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                  AND (f.user_id IS NULL OR f.user_id = cadence_current_user_id())))
  WITH CHECK (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                  AND f.user_id = cadence_current_user_id()));

-- mcp_oauth_clients are instance-global AS registrations (no tenant column); they are read by the
-- Authorization/Resource Server through system transactions and are intentionally not RLS-scoped.
