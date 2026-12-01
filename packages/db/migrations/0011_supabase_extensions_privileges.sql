-- 0011 — Grant custom RLS roles USAGE on the `extensions` schema (Supabase / managed Postgres)
-- and pin `cadence_uuid_v7()` search_path so `gen_random_bytes(integer)` always resolves under
-- `SET LOCAL ROLE cadence_app` / `cadence_ingest` (safe no-op when `extensions` schema is absent).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    GRANT USAGE ON SCHEMA extensions TO cadence_app, cadence_ingest;
    IF EXISTS (
      SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'extensions' AND p.proname = 'gen_random_bytes'
    ) THEN
      GRANT EXECUTE ON FUNCTION extensions.gen_random_bytes(integer) TO cadence_app, cadence_ingest;
    END IF;
  END IF;
END $$;

ALTER FUNCTION cadence_uuid_v7() SET search_path = public, extensions, pg_catalog;
