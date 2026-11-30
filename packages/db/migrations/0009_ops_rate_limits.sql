-- 0009 — Distributed PostgreSQL rate-limit buckets inside `ops` schema (keeps public at 33 domain tables).
CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE IF NOT EXISTS ops.rate_limit_buckets (
  bucket_key   text        NOT NULL,
  window_start timestamptz NOT NULL,
  expires_at   timestamptz NOT NULL,
  hits         integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE INDEX IF NOT EXISTS ops_rate_limit_buckets_expires_idx
  ON ops.rate_limit_buckets (expires_at);

DO $$
BEGIN
  EXECUTE 'GRANT USAGE ON SCHEMA ops TO cadence_app, cadence_ingest';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ops.rate_limit_buckets TO cadence_app, cadence_ingest';
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  RAISE NOTICE 'skipping ops.rate_limit_buckets grants: %', SQLERRM;
END $$;
