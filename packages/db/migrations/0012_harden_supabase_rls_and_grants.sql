-- 0012 — Supabase Data API hardening (MED-6).
--
-- 1. `mcp_oauth_clients` gets RLS. The login/owner role (system transactions, the OAuth AS/RS) bypasses RLS as the
--    table owner, and `cadence_ingest` has BYPASSRLS, so server-side behaviour is unchanged. `anon` /
--    `authenticated` (Supabase PostgREST) and every other role see ZERO rows. `cadence_app` (RLS-enforced user
--    transactions) gets a single read-only policy: the clients the CURRENT user has authorised or that appear in
--    their own audit trail (Settings → Connected apps, activity feed). Without `cadence.user_id` it sees nothing.
--
-- 2. Supabase's `anon` / `authenticated` roles lose every privilege on `public` and `ops` (tables, sequences,
--    functions, schema) plus the default privileges for future objects. Tidemark never uses the Data API; the
--    anon key is public by design, so these grants are pure attack surface. Each step is guarded: roles or schemas
--    that do not exist (plain Postgres, Docker) are skipped and insufficient privileges only raise a NOTICE.

ALTER TABLE mcp_oauth_clients ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cadence_app') THEN
    EXECUTE $p$
      CREATE POLICY mcp_oauth_clients_authorized ON mcp_oauth_clients FOR SELECT TO cadence_app
        USING (
          EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.client_id = mcp_oauth_clients.id AND t.user_id = cadence_current_user_id())
          OR EXISTS (SELECT 1 FROM audit_events a WHERE a.mcp_client_id = mcp_oauth_clients.id AND a.user_id = cadence_current_user_id())
        )
    $p$;
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_object OR duplicate_object THEN
  RAISE NOTICE 'skipping mcp_oauth_clients cadence_app policy: %', SQLERRM;
END $$;

DO $$
DECLARE
  r text;
  has_ops boolean := EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'ops');
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
      IF has_ops THEN
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA ops FROM %I', r);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA ops FROM %I', r);
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ops FROM %I', r);
        EXECUTE format('REVOKE ALL ON SCHEMA ops FROM %I', r);
      END IF;
    EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
      RAISE NOTICE 'could not fully revoke Data API privileges from %: %', r, SQLERRM;
    END;
  END LOOP;
END $$;
