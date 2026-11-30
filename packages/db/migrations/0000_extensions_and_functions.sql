-- 0000 — extensions, shared functions (03 §3.0)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- UUIDv7 for PostgreSQL 16 (48-bit unix ms + version 7 + variant 10 + random).
-- Migration test asserts: version nibble = 7, variant bits = 10, monotonic-ish ordering.
CREATE OR REPLACE FUNCTION cadence_uuid_v7() RETURNS uuid
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  ts_ms bytea := substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3);
  b     bytea := ts_ms || gen_random_bytes(10);
BEGIN
  b := set_byte(b, 6, (b'0111' || get_byte(b, 6)::bit(4))::bit(8)::int);  -- version 7
  b := set_byte(b, 8, (b'10'   || get_byte(b, 8)::bit(6))::bit(8)::int);  -- RFC 4122/9562 variant
  RETURN encode(b, 'hex')::uuid;
END $$;

CREATE OR REPLACE FUNCTION cadence_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- Append-only guard. DELETE permitted only inside an account purge transaction.
CREATE OR REPLACE FUNCTION cadence_forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '% is append-only (UPDATE forbidden)', TG_TABLE_NAME USING ERRCODE = 'P0001';
  ELSIF TG_OP = 'DELETE' AND coalesce(current_setting('cadence.allow_purge', true), 'off') <> 'on' THEN
    RAISE EXCEPTION '% is append-only (DELETE only during account purge)', TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END $$;

-- IANA timezone validation (used by tables storing user_timezone).
CREATE OR REPLACE FUNCTION cadence_is_valid_timezone(tz text) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = tz) $$;

CREATE OR REPLACE FUNCTION cadence_check_timezone() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE col text := TG_ARGV[0]; tz text;
BEGIN
  EXECUTE format('SELECT ($1).%I', col) INTO tz USING NEW;
  IF tz IS NOT NULL AND NOT cadence_is_valid_timezone(tz) THEN
    RAISE EXCEPTION 'invalid IANA timezone: %', tz USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;

-- Current tenant from the transaction-local GUC set by ScopedDb (NULL when unset or reset to '').
CREATE OR REPLACE FUNCTION cadence_current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('cadence.user_id', true), '')::uuid $$;
