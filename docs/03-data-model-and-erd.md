# Cadence: Data Model, ERD and PostgreSQL 16 DDL Specification

> **Track B deliverable** · Status: **Proposed (pre-scaffold)** · Date: 2026-11-30
> Companions: [`02-architecture-and-adrs.md`](./02-architecture-and-adrs.md) · [`04-mcp-and-agent-contracts.md`](./04-mcp-and-agent-contracts.md) · [`09-implementation-backlog.md`](./09-implementation-backlog.md)
>
> Tags used below: **[V]** verified, **[H]** hypothesis, **[U]** re-check at implementation.

This document specifies **all 33 baseline tables**. Their exact names, grouped by domain, are:

| Group | Tables |
|---|---|
| Identity & governance (9) | `users`, `profiles`, `preferences`, `consent_records`, `goals`, `audit_events`, `sync_idempotency_keys`, `notifications`, `user_invitations` |
| Nutrition catalog (7) | `foods`, `food_sources`, `food_nutrients`, `food_portions`, `recipes`, `recipe_ingredients`, `user_food_aliases` |
| Diary (4) | `meal_entries`, `meal_entry_items`, `meal_entry_revisions`, `diary_days` |
| Body (1) | `body_measurements` |
| Training (7) | `exercises`, `exercise_variants`, `workout_templates`, `workout_template_days`, `workout_sessions`, `exercise_sets`, `cardio_activities` |
| Agent (3) | `model_connections`, `agent_runs`, `tool_invocations` |
| MCP / OAuth (2) | `mcp_oauth_clients`, `mcp_tokens` |
| **Total** | **33** |

pg-boss creates its own `pgboss` schema at runtime. Those tables are infrastructure and are **not** counted among the 33 domain tables.

---

## 1. Global conventions (Required Baseline)

| Concern | Convention |
|---|---|
| Primary keys | `id uuid PRIMARY KEY DEFAULT cadence_uuid_v7()`. UUIDv7 is time-ordered, which keeps B-tree inserts near the end of the index and makes IDs roughly sortable by creation time. **[V]** PostgreSQL 16 has no built-in `uuidv7()`; PostgreSQL 18 adds one **[U]**. We define `cadence_uuid_v7()` in migration `0000`. The app may also generate v7 IDs client-side (`uuidv7` npm) for offline creates; the server accepts them after validating the version nibble. |
| Timestamps | `created_at timestamptz NOT NULL DEFAULT now()`. `updated_at` is maintained by the trigger `cadence_touch_updated_at()`. |
| Enumerations | `text` + `CHECK (col IN (...))` instead of PG `ENUM` types. Values are easier to add in migrations, and Drizzle maps them to TS string unions. |
| Quantities | `numeric(p,s)`, never floats. Grams use `numeric(9,2)`. Normalized nutrient amounts and portion gram weights use `numeric(12,4)`. Canonical and effective loads use `numeric(16,12)` (preserving exact 12-decimal `lb × 0.45359237` conversions). |
| Money | Micro-USD in a `bigint`. |
| Unknown values | `NULL` means **unknown**. `0` means a measured zero. CHECKs never coerce `NULL`. |
| Ownership | Every user-owned row has `user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE`. Shared catalogue rows (`foods`, `exercises`, `exercise_variants`, `model_connections`) allow `user_id IS NULL`, which means instance-global. |
| Owner-consistent children | Each parent table exposes `UNIQUE (id, user_id)`. Children reference `(parent_id, user_id) → parent(id, user_id)`, which makes a cross-tenant parent link **physically impossible**. |
| Soft delete | User-facing records use `status` + `deleted_at`, and undo flips them back. Hard deletes happen only through account purge. |
| Append-only tables | `meal_entry_revisions`, `consent_records`, `audit_events`. The trigger `cadence_forbid_mutation()` blocks UPDATE, and blocks DELETE unless the transaction set `cadence.allow_purge = 'on'` (account purge only). These tables carry **no `ON DELETE SET NULL` FKs**, because a SET NULL is an UPDATE. They use soft references (plain `uuid` columns) for cross-links. |
| Catalogue references | FKs from user rows into shared catalogues use `ON DELETE NO ACTION`. Catalogue rows are archived, never deleted, and NO ACTION is checked at end of statement, so an account purge that cascades a user's own custom foods together with their meal items succeeds. |
| Extensions | `pgcrypto` (random bytes), `citext` (emails), `pg_trgm` (fuzzy search), `btree_gist` (`EXCLUDE` on uuid/text + daterange). All of these ship in the official `postgres:16` image as contrib modules **[V-general]**. |
| Constraint naming | `<table>_<purpose>_chk`, `<table>_<cols>_uq`, `<table>_<cols>_idx`, `<table>_<col>_fk`. |

Drizzle generates the table, index and FK DDL. Items that drizzle-kit does not emit, or that we choose to hand-write (extensions, functions, triggers, `EXCLUDE`, generated columns with expressions, partial unique indexes using `NULLS NOT DISTINCT`), live in `packages/db/migrations/custom/*.sql`. These are applied in order by the same migration runner. **[U]** Confirm current drizzle-kit coverage of `.where()` partial indexes and `NULLS NOT DISTINCT` at scaffold.

---

## 2. Entity-relationship diagram

```mermaid
erDiagram
    users ||--|| profiles : "has one"
    users ||--o{ preferences : "sets"
    users ||--o{ consent_records : "grants/revokes"
    users ||--o{ goals : "targets"
    users ||--o{ audit_events : "is subject of"
    users ||--o{ sync_idempotency_keys : "dedupes"
    users ||--o{ notifications : "receives"
    users ||--o{ user_invitations : "invites"
    goals |o--o{ goals : "supersedes"

    users |o--o{ foods : "owns custom (NULL = global)"
    foods ||--o{ food_sources : "lineage"
    foods ||--o{ food_nutrients : "versioned profiles"
    food_sources ||--o{ food_nutrients : "provides"
    foods ||--o{ food_portions : "household units"
    food_sources |o--o{ food_portions : "provides"
    users ||--o{ recipes : "authors"
    recipes |o--|| foods : "materialised as"
    recipes ||--o{ recipe_ingredients : "contains"
    foods ||--o{ recipe_ingredients : "used in"
    users ||--o{ user_food_aliases : "teaches"
    foods ||--o{ user_food_aliases : "resolves"

    users ||--o{ meal_entries : "logs"
    users ||--o{ diary_days : "marks completeness"
    meal_entries ||--|{ meal_entry_items : "contains"
    meal_entries ||--|{ meal_entry_revisions : "history"
    foods |o--o{ meal_entry_items : "resolved food"
    recipes |o--o{ meal_entry_items : "resolved recipe"
    food_portions |o--o{ meal_entry_items : "portion used"
    meal_entries |o--o{ meal_entries : "repeat of"

    users ||--o{ body_measurements : "observes"

    users |o--o{ exercises : "owns custom (NULL = global)"
    exercises ||--o{ exercise_variants : "variations"
    users ||--o{ workout_templates : "plans"
    workout_templates ||--|{ workout_template_days : "cycle positions"
    users ||--o{ workout_sessions : "performs"
    workout_templates |o--o{ workout_sessions : "instantiates"
    workout_template_days |o--o{ workout_sessions : "planned day"
    workout_sessions ||--o{ exercise_sets : "contains"
    exercises ||--o{ exercise_sets : "performed as"
    exercise_variants |o--o{ exercise_sets : "variant"
    users ||--o{ cardio_activities : "records"
    workout_sessions |o--o{ cardio_activities : "within"

    users |o--o{ model_connections : "configures (NULL = instance)"
    users ||--o{ agent_runs : "issues"
    model_connections |o--o{ agent_runs : "served by"
    agent_runs |o--o{ agent_runs : "continues"
    agent_runs ||--o{ tool_invocations : "calls"
    users ||--o{ tool_invocations : "acts as"

    mcp_oauth_clients ||--o{ mcp_tokens : "issued to"
    users ||--o{ mcp_tokens : "authorises"
    mcp_tokens |o--o{ mcp_tokens : "rotates from"
    mcp_oauth_clients |o--o{ tool_invocations : "invokes"
    consent_records |o--o{ mcp_tokens : "backs"

    users {
        uuid id PK
        citext email UK
        text role
        text status
        int session_epoch
    }
    meal_entries {
        uuid id PK
        uuid user_id FK
        date logged_date
        timestamptz logged_at
        text user_timezone
        text meal_slot
        text status
        int current_revision_number
    }
    meal_entry_items {
        uuid id PK
        uuid meal_entry_id FK
        uuid food_id FK
        uuid recipe_id FK
        numeric grams
        numeric quantity_original
        text unit_original
        jsonb nutrient_snapshot_json
    }
    meal_entry_revisions {
        uuid id PK
        uuid meal_entry_id FK
        int revision_number
        jsonb before_snapshot
        jsonb after_snapshot
        text source_channel
    }
    exercise_sets {
        uuid id PK
        uuid session_id FK
        uuid exercise_id FK
        text load_mode
        numeric input_load
        text input_unit
        numeric canonical_load_kg
        numeric bodyweight_ref_kg
        smallint reps
        numeric rir
        text set_type
    }
    mcp_tokens {
        uuid id PK
        uuid user_id FK
        uuid client_id FK
        text token_type
        bytea token_hash UK
        text resource
        text_array scopes
    }
```

Cardinality notes:
- `meal_entries ||--|{ meal_entry_items`: an *active* entry has at least one active item. The application enforces this; removing the last item soft-deletes the entry in the same revision.
- `meal_entries ||--|{ meal_entry_revisions`: every entry has at least revision 1, enforced by the `create` path.
- `recipes |o--|| foods`: each recipe is materialised as exactly one `foods` row of `kind='recipe'`, so search and logging treat recipes uniformly.

---

## 3. DDL specification

The DDL below is grouped by migration file. Migration order follows FK dependencies. Forward references (columns that point to tables created later) get their FKs added in the later migration via `ALTER TABLE`.

### 3.0 Migration `0000_extensions_and_functions.sql` (custom SQL)

```sql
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
```

**[H]** `pg_timezone_names` lookups are fast enough for write paths. Benchmark this, and replace it with an in-app allow-list check if needed. The app validates timezones with `Intl.supportedValuesOf('timeZone')` before writing in any case.

---

### 3.1 Migration `0001_identity.sql`

Tables: `users`, `profiles`, `preferences`, `consent_records`, `goals`, `audit_events`, `sync_idempotency_keys`.

```sql
-- ─────────────────────────────────────────── users
CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  email                 citext UNIQUE,
  email_verified_at     timestamptz,
  password_hash         text,
  role                  text NOT NULL DEFAULT 'member',
  status                text NOT NULL DEFAULT 'active',
  session_epoch         integer NOT NULL DEFAULT 0,
  failed_login_count    integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  deletion_requested_at timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_role_chk    CHECK (role IN ('owner','admin','member')),
  CONSTRAINT users_status_chk  CHECK (status IN ('active','disabled','pending_deletion')),
  CONSTRAINT users_epoch_chk   CHECK (session_epoch >= 0 AND failed_login_count >= 0),
  CONSTRAINT users_pwhash_chk  CHECK (password_hash IS NULL OR password_hash LIKE '$argon2id$%'),
  CONSTRAINT users_pending_chk CHECK ((status = 'pending_deletion') = (deletion_requested_at IS NOT NULL)),
  CONSTRAINT users_email_chk   CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+$')
);
CREATE UNIQUE INDEX users_single_owner_uq ON users (role) WHERE role = 'owner';
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── profiles (1:1)
CREATE TABLE profiles (
  id                       uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                  uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  display_name             text,
  timezone                 text NOT NULL DEFAULT 'UTC',
  locale                   text NOT NULL DEFAULT 'en-US',
  unit_system              text NOT NULL DEFAULT 'metric',
  body_weight_unit         text NOT NULL DEFAULT 'kg',
  load_unit                text NOT NULL DEFAULT 'kg',
  length_unit              text NOT NULL DEFAULT 'cm',
  distance_unit            text NOT NULL DEFAULT 'km',
  energy_unit              text NOT NULL DEFAULT 'kcal',
  week_start               smallint NOT NULL DEFAULT 1,
  day_boundary_minutes     smallint NOT NULL DEFAULT 0,
  birth_year               smallint,
  sex_for_energy_equations text,
  height_cm                numeric(5,1),
  activity_level           text,
  onboarding_completed_at  timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_name_chk     CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 80),
  CONSTRAINT profiles_units_chk    CHECK (unit_system IN ('metric','imperial')
                                      AND body_weight_unit IN ('kg','lb','st')
                                      AND load_unit IN ('kg','lb')
                                      AND length_unit IN ('cm','in')
                                      AND distance_unit IN ('km','mi')
                                      AND energy_unit IN ('kcal','kJ')),
  CONSTRAINT profiles_week_chk     CHECK (week_start BETWEEN 1 AND 7),
  CONSTRAINT profiles_boundary_chk CHECK (day_boundary_minutes BETWEEN 0 AND 360),
  CONSTRAINT profiles_birth_chk    CHECK (birth_year IS NULL OR birth_year BETWEEN 1900 AND 2100),
  CONSTRAINT profiles_sex_chk      CHECK (sex_for_energy_equations IS NULL OR sex_for_energy_equations IN ('male','female')),
  CONSTRAINT profiles_height_chk   CHECK (height_cm IS NULL OR height_cm BETWEEN 50 AND 280),
  CONSTRAINT profiles_activity_chk CHECK (activity_level IS NULL OR activity_level IN ('sedentary','light','moderate','active','very_active'))
);
CREATE TRIGGER profiles_touch BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER profiles_tz BEFORE INSERT OR UPDATE OF timezone ON profiles
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('timezone');
-- sex_for_energy_equations is used only for Mifflin-St Jeor cold-start; UI labels it as such and allows "prefer not to say" (NULL → sex-neutral average with wider uncertainty).

-- ─────────────────────────────────────────── preferences (namespaced KV)
CREATE TABLE preferences (
  id             uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  namespace      text NOT NULL,
  key            text NOT NULL,
  value_json     jsonb NOT NULL,
  schema_version smallint NOT NULL DEFAULT 1,
  updated_by     text NOT NULL DEFAULT 'user',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT preferences_ns_chk  CHECK (namespace ~ '^[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT preferences_key_chk CHECK (key ~ '^[a-z][a-z0-9_.]{1,63}$'),
  CONSTRAINT preferences_by_chk  CHECK (updated_by IN ('user','agent','mcp_client','system')),
  CONSTRAINT preferences_size_chk CHECK (pg_column_size(value_json) <= 16384),
  CONSTRAINT preferences_user_ns_key_uq UNIQUE (user_id, namespace, key)
);
CREATE TRIGGER preferences_touch BEFORE UPDATE ON preferences FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
-- Known keys (validated by zod registry in packages/contracts):
--   agent.auto_execute_tier1 (bool, default false) · agent.max_cost_usd_per_day (number|null)
--   agent.default_connection_id (uuid) · nutrition.default_meal_slot_by_hour (object)
--   nutrition.show_micronutrients (bool) · training.default_rest_seconds (int)
--   training.bodyweight_ref_source ('trend'|'latest_weigh_in') · ui.theme · ui.reduced_motion
--   notifications.<category>.enabled / quiet_hours (Phase 2)

-- ─────────────────────────────────────────── consent_records (append-only ledger)
CREATE TABLE consent_records (
  id             uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  consent_type   text NOT NULL,
  subject_type   text NOT NULL DEFAULT 'none',
  subject_id     uuid,
  decision       text NOT NULL,
  scopes         text[] NOT NULL DEFAULT '{}',
  policy_version text NOT NULL,
  details_json   jsonb NOT NULL DEFAULT '{}',
  source_channel text NOT NULL,
  ip_hash        bytea,
  user_agent     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consent_id_user_uq UNIQUE (id, user_id),
  CONSTRAINT consent_type_chk CHECK (consent_type IN (
      'privacy_policy','external_ai_transmission','remote_stt','tts',
      'web_push','mcp_client_authorization','data_export','account_deletion')),
  CONSTRAINT consent_subject_chk CHECK (subject_type IN ('none','model_connection','mcp_oauth_client')
                                    AND ((subject_type = 'none') = (subject_id IS NULL))),
  CONSTRAINT consent_decision_chk CHECK (decision IN ('granted','revoked','denied')),
  CONSTRAINT consent_channel_chk CHECK (source_channel IN ('ui','setup_wizard','mcp_consent_screen','system')),
  CONSTRAINT consent_ua_chk CHECK (user_agent IS NULL OR char_length(user_agent) <= 512),
  CONSTRAINT consent_mcp_scopes_chk CHECK (consent_type <> 'mcp_client_authorization' OR decision <> 'granted' OR cardinality(scopes) >= 1)
);
CREATE INDEX consent_current_idx ON consent_records (user_id, consent_type, subject_id, created_at DESC);
CREATE TRIGGER consent_append_only BEFORE UPDATE OR DELETE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION cadence_forbid_mutation();
-- Current state = latest row per (user_id, consent_type, subject_id):
--   SELECT DISTINCT ON (consent_type, subject_id) * FROM consent_records
--   WHERE user_id = $1 ORDER BY consent_type, subject_id, created_at DESC;

-- ─────────────────────────────────────────── goals
CREATE TABLE goals (
  id                          uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind                        text NOT NULL,
  status                      text NOT NULL DEFAULT 'active',
  effective_from              date NOT NULL,
  effective_to                date,
  target_weight_kg            numeric(5,2),
  target_rate_kg_per_week     numeric(4,3),
  energy_kcal                 numeric(6,0),
  protein_g                   numeric(5,1),
  carbohydrate_g              numeric(5,1),
  fat_g                       numeric(5,1),
  fiber_g                     numeric(5,1),
  sessions_per_week           smallint,
  target_json                 jsonb NOT NULL DEFAULT '{}',
  rationale                   text,
  proposed_by                 text NOT NULL DEFAULT 'user',
  proposal_tool_invocation_id uuid,                  -- FK added in 0006
  supersedes_goal_id          uuid,
  decided_at                  timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goals_id_user_uq UNIQUE (id, user_id),
  CONSTRAINT goals_supersedes_owner_fk FOREIGN KEY (supersedes_goal_id, user_id)
      REFERENCES goals(id, user_id) ON DELETE SET NULL (supersedes_goal_id),
  CONSTRAINT goals_kind_chk   CHECK (kind IN ('body_weight','nutrition_targets','training_frequency','body_measurement')),
  CONSTRAINT goals_status_chk CHECK (status IN ('proposed','active','superseded','archived','rejected')),
  CONSTRAINT goals_range_chk  CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT goals_values_chk CHECK (
        (target_weight_kg IS NULL OR target_weight_kg BETWEEN 20 AND 400)
    AND (target_rate_kg_per_week IS NULL OR target_rate_kg_per_week BETWEEN -1.5 AND 1.5)
    AND (energy_kcal IS NULL OR (energy_kcal > 800 AND energy_kcal <= 10000))
    AND (protein_g IS NULL OR protein_g >= 0) AND (carbohydrate_g IS NULL OR carbohydrate_g >= 0)
    AND (fat_g IS NULL OR fat_g >= 0) AND (fiber_g IS NULL OR fiber_g >= 0)
    AND (sessions_per_week IS NULL OR sessions_per_week BETWEEN 0 AND 21)),
  CONSTRAINT goals_payload_chk CHECK (
        (kind <> 'body_weight'        OR target_weight_kg IS NOT NULL)
    AND (kind <> 'nutrition_targets'  OR num_nonnulls(energy_kcal, protein_g, carbohydrate_g, fat_g) >= 1)
    AND (kind <> 'training_frequency' OR sessions_per_week IS NOT NULL)),
  CONSTRAINT goals_proposed_by_chk CHECK (proposed_by IN ('user','agent','mcp_client','system')),
  -- Non-user proposals must start life as 'proposed' and be decided in-app (Tier 3).
  CONSTRAINT goals_tier3_chk CHECK (proposed_by = 'user' OR status <> 'active' OR decided_at IS NOT NULL),
  CONSTRAINT goals_no_overlap_excl EXCLUDE USING gist (
      user_id WITH =,
      kind WITH =,
      coalesce(target_json->>'metric', '') WITH =,
      daterange(effective_from, effective_to, '[)') WITH &&
  ) WHERE (status = 'active')
);
CREATE INDEX goals_user_kind_idx ON goals (user_id, kind, effective_from DESC);
CREATE TRIGGER goals_touch BEFORE UPDATE ON goals FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── audit_events (append-only)
CREATE TABLE audit_events (
  id                 uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id            uuid REFERENCES users(id) ON DELETE CASCADE,  -- NULL = instance/system event
  actor_type         text NOT NULL,
  actor_ref          text,
  action             text NOT NULL,
  outcome            text NOT NULL DEFAULT 'success',
  entity_type        text,
  entity_id          uuid,
  request_id         text,
  agent_run_id       uuid,      -- soft refs (no FK): audit must survive run pruning
  tool_invocation_id uuid,
  mcp_client_id      uuid,
  ip_hash            bytea,
  metadata_json      jsonb NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_actor_chk   CHECK (actor_type IN ('user','agent','mcp_client','system','admin')),
  CONSTRAINT audit_action_chk  CHECK (action ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
  CONSTRAINT audit_outcome_chk CHECK (outcome IN ('success','denied','failed')),
  CONSTRAINT audit_meta_size_chk CHECK (pg_column_size(metadata_json) <= 8192)
);
CREATE INDEX audit_user_time_idx   ON audit_events (user_id, created_at DESC);
CREATE INDEX audit_entity_idx      ON audit_events (entity_type, entity_id) WHERE entity_id IS NOT NULL;
CREATE INDEX audit_denied_idx      ON audit_events (created_at DESC) WHERE outcome <> 'success';
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION cadence_forbid_mutation();

-- ─────────────────────────────────────────── sync_idempotency_keys
CREATE TABLE sync_idempotency_keys (
  id                         uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key            text NOT NULL,
  scope                      text NOT NULL,             -- operation, e.g. 'meals.commit_log'
  request_hash               bytea NOT NULL,            -- sha256(canonical_json(input))
  channel                    text NOT NULL,
  status                     text NOT NULL DEFAULT 'in_progress',
  response_status            smallint,
  response_body              jsonb,
  resource_type              text,
  resource_id                uuid,
  client_mutation_created_at timestamptz,
  locked_until               timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  completed_at               timestamptz,
  expires_at                 timestamptz NOT NULL DEFAULT now() + interval '30 days',
  CONSTRAINT idem_user_key_uq UNIQUE (user_id, idempotency_key),
  CONSTRAINT idem_key_chk     CHECK (char_length(idempotency_key) BETWEEN 16 AND 128),
  CONSTRAINT idem_hash_chk    CHECK (octet_length(request_hash) = 32),
  CONSTRAINT idem_channel_chk CHECK (channel IN ('pwa_sync','ui','agent','mcp')),
  CONSTRAINT idem_status_chk  CHECK (status IN ('in_progress','completed','failed_permanent')),
  CONSTRAINT idem_done_chk    CHECK (status = 'in_progress' OR (response_status IS NOT NULL AND completed_at IS NOT NULL)),
  CONSTRAINT idem_body_size_chk CHECK (response_body IS NULL OR pg_column_size(response_body) <= 65536)
);
CREATE INDEX idem_expires_idx ON sync_idempotency_keys (expires_at);

-- ─────────────────────────────────────────── user_invitations (multi-user single-use invite links)
CREATE TABLE user_invitations (
  id                 uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  token_hash         bytea NOT NULL UNIQUE,           -- SHA-256 of high-entropy invite token
  email              citext NOT NULL,
  role               text NOT NULL DEFAULT 'member',
  invited_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at         timestamptz NOT NULL,
  consumed_at        timestamptz,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ui_hash_chk   CHECK (octet_length(token_hash) = 32),
  CONSTRAINT ui_email_chk  CHECK (email ~ '^[^@\s]+@[^@\s]+$'),
  CONSTRAINT ui_role_chk   CHECK (role IN ('admin','member')),
  CONSTRAINT ui_expiry_chk CHECK (expires_at > created_at),
  CONSTRAINT ui_state_chk  CHECK (NOT (consumed_at IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX ui_active_email_idx ON user_invitations (email) WHERE consumed_at IS NULL AND revoked_at IS NULL;
```

---

### 3.2 Migration `0002_nutrition_catalog.sql`

Tables: `foods`, `food_sources`, `food_nutrients`, `food_portions`, `recipes`, `recipe_ingredients`, `user_food_aliases`.

```sql
-- ─────────────────────────────────────────── foods (canonical catalog)
CREATE TABLE foods (
  id                 uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id            uuid REFERENCES users(id) ON DELETE CASCADE,   -- NULL = instance-global
  kind               text NOT NULL,
  name               text NOT NULL,
  brand_name         text,
  search_text        text NOT NULL,             -- app-normalised: lower, NFKD, accents stripped, units expanded
  preparation_state  text NOT NULL DEFAULT 'unspecified',
  cooking_method     text,
  barcode_gtin       text,
  verification       text NOT NULL DEFAULT 'unverified',
  recipe_id          uuid,                       -- FK added after recipes is created
  primary_source_id  uuid,                       -- FK added after food_sources is created
  merged_into_food_id uuid REFERENCES foods(id) ON DELETE NO ACTION,
  archived_at        timestamptz,
  search_tsv         tsvector GENERATED ALWAYS AS
                       (to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(brand_name,''))) STORED,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT foods_kind_chk   CHECK (kind IN ('generic','branded','recipe','user_custom')),
  CONSTRAINT foods_name_chk   CHECK (char_length(name) BETWEEN 1 AND 300 AND (brand_name IS NULL OR char_length(brand_name) <= 200)),
  CONSTRAINT foods_state_chk  CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT foods_gtin_chk   CHECK (barcode_gtin IS NULL OR barcode_gtin ~ '^[0-9]{8,14}$'),
  CONSTRAINT foods_verif_chk  CHECK (verification IN ('authoritative','label_verified','community','user','unverified')),
  CONSTRAINT foods_owner_chk  CHECK ((kind IN ('user_custom','recipe')) = (user_id IS NOT NULL)),
  CONSTRAINT foods_recipe_chk CHECK ((kind = 'recipe') = (recipe_id IS NOT NULL)),
  CONSTRAINT foods_merge_chk  CHECK (merged_into_food_id IS NULL OR merged_into_food_id <> id)
);
CREATE INDEX foods_search_trgm_idx ON foods USING gin (search_text gin_trgm_ops) WHERE archived_at IS NULL;
CREATE INDEX foods_search_tsv_idx  ON foods USING gin (search_tsv) WHERE archived_at IS NULL;
CREATE INDEX foods_gtin_idx        ON foods (barcode_gtin) WHERE barcode_gtin IS NOT NULL AND archived_at IS NULL;
CREATE INDEX foods_user_idx        ON foods (user_id) WHERE user_id IS NOT NULL;
CREATE TRIGGER foods_touch BEFORE UPDATE ON foods FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
-- GTIN is intentionally NOT unique: the same barcode may exist as a USDA Branded record and an OFF record
-- with different label values ("same product, different label" adversarial case). Search ranks by
-- verification, then recency of source, and surfaces both with provenance.

-- ─────────────────────────────────────────── food_sources (lineage + licence)
CREATE TABLE food_sources (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  food_id             uuid NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  user_id             uuid REFERENCES users(id) ON DELETE CASCADE,  -- set for user_entry / label_ocr
  source_type         text NOT NULL,
  license             text NOT NULL,
  derived_from_odbl   boolean NOT NULL DEFAULT false,
  external_id         text,                     -- fdc_id, OFF code (GTIN), etc.
  source_version      text NOT NULL,            -- e.g. 'FDC SR Legacy 2018-04', 'OFF API v2 @2026-11-30T10:12Z'
  source_published_at date,
  fetched_at          timestamptz NOT NULL,
  cache_expires_at    timestamptz,              -- OFF runtime cache TTL
  source_url          text,
  attribution_text    text NOT NULL,
  raw_payload         jsonb,                    -- sanitised; OFF stored only in this per-instance runtime cache
  raw_payload_sha256  bytea,
  is_untrusted_text   boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'active',
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT food_sources_type_chk CHECK (source_type IN (
      'usda_foundation','usda_sr_legacy','usda_fndds','usda_branded',
      'open_food_facts','user_entry','label_ocr','recipe_calculation')),
  CONSTRAINT food_sources_license_chk CHECK (license IN ('cc0','odbl','user')),
  CONSTRAINT food_sources_license_map_chk CHECK (
      CASE
        WHEN source_type LIKE 'usda\_%'           THEN license = 'cc0'
        WHEN source_type = 'open_food_facts'      THEN license = 'odbl'
        ELSE                                           license = 'user'
      END),
  CONSTRAINT food_sources_odbl_flag_chk CHECK (license <> 'odbl' OR derived_from_odbl = false),
  CONSTRAINT food_sources_user_chk CHECK ((source_type IN ('user_entry','label_ocr','recipe_calculation')) = (user_id IS NOT NULL)),
  CONSTRAINT food_sources_ext_chk  CHECK (source_type IN ('user_entry','label_ocr','recipe_calculation') OR external_id IS NOT NULL),
  CONSTRAINT food_sources_status_chk CHECK (status IN ('active','superseded','withdrawn')),
  CONSTRAINT food_sources_hash_chk CHECK (raw_payload_sha256 IS NULL OR octet_length(raw_payload_sha256) = 32),
  CONSTRAINT food_sources_payload_size_chk CHECK (raw_payload IS NULL OR pg_column_size(raw_payload) <= 262144)
);
CREATE UNIQUE INDEX food_sources_ext_version_uq ON food_sources (source_type, external_id, source_version)
  WHERE external_id IS NOT NULL;
CREATE INDEX food_sources_food_idx    ON food_sources (food_id, status);
CREATE INDEX food_sources_refresh_idx ON food_sources (cache_expires_at) WHERE source_type = 'open_food_facts';

ALTER TABLE foods ADD CONSTRAINT foods_primary_source_fk
  FOREIGN KEY (primary_source_id) REFERENCES food_sources(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- ─────────────────────────────────────────── food_nutrients (versioned per-100g profiles)
CREATE TABLE food_nutrients (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  food_id                 uuid NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  food_source_id          uuid NOT NULL REFERENCES food_sources(id) ON DELETE NO ACTION,
  is_current              boolean NOT NULL DEFAULT true,
  basis                   text NOT NULL DEFAULT 'per_100g',
  density_g_per_ml        numeric(6,4),
  -- Core nutrients (canonical codes; NULL = unknown, never coerced to 0)
  energy_kcal             numeric(12,4),
  energy_derivation       text,
  protein_g               numeric(12,4),
  fat_g                   numeric(12,4),
  saturated_fat_g         numeric(12,4),
  trans_fat_g             numeric(12,4),
  carbohydrate_g          numeric(12,4),
  fiber_g                 numeric(12,4),
  sugars_g                numeric(12,4),
  added_sugars_g          numeric(12,4),
  sodium_mg               numeric(12,4),
  cholesterol_mg          numeric(12,4),
  potassium_mg            numeric(12,4),
  alcohol_g               numeric(12,4),
  estimated_core_codes    text[] NOT NULL DEFAULT '{}',
  -- Extended micronutrients keyed by canonical code: {"vit_c": {"amount": 12.3, "unit": "mg", "state": "known", "usda_nutrient_nbr": "401"}}
  micronutrients          jsonb NOT NULL DEFAULT '{}',
  completeness_json       jsonb NOT NULL,
  completeness_core_pct   numeric(5,2) NOT NULL,
  derivation              text NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fn_basis_chk   CHECK (basis IN ('per_100g','per_100ml')),
  CONSTRAINT fn_density_chk CHECK (basis = 'per_100g' OR density_g_per_ml IS NOT NULL),
  CONSTRAINT fn_density_range_chk CHECK (density_g_per_ml IS NULL OR density_g_per_ml BETWEEN 0.2 AND 3.0),
  CONSTRAINT fn_nonneg_chk  CHECK (
        coalesce(energy_kcal,0) >= 0 AND coalesce(protein_g,0) >= 0 AND coalesce(fat_g,0) >= 0
    AND coalesce(saturated_fat_g,0) >= 0 AND coalesce(trans_fat_g,0) >= 0 AND coalesce(carbohydrate_g,0) >= 0
    AND coalesce(fiber_g,0) >= 0 AND coalesce(sugars_g,0) >= 0 AND coalesce(added_sugars_g,0) >= 0
    AND coalesce(sodium_mg,0) >= 0 AND coalesce(cholesterol_mg,0) >= 0 AND coalesce(potassium_mg,0) >= 0
    AND coalesce(alcohol_g,0) >= 0),
  -- Analytical laboratory rows obey strict physical upper bounds; FDA/OFF rounded label derivations get documented headroom.
  CONSTRAINT fn_energy_range_chk CHECK (
        energy_kcal IS NULL
     OR (derivation = 'analytical' AND energy_kcal <= 902)
     OR (derivation <> 'analytical' AND energy_kcal <= 960)),
  CONSTRAINT fn_mass_balance_chk CHECK (
        basis <> 'per_100g'
     OR (derivation = 'analytical' AND coalesce(protein_g,0) + coalesce(fat_g,0) + coalesce(carbohydrate_g,0) + coalesce(alcohol_g,0) <= 100.5)
     OR (derivation <> 'analytical' AND coalesce(protein_g,0) + coalesce(fat_g,0) + coalesce(carbohydrate_g,0) + coalesce(alcohol_g,0) <= 115.0)),
  CONSTRAINT fn_est_codes_chk CHECK (estimated_core_codes <@ ARRAY[
      'energy_kcal','protein_g','fat_g','saturated_fat_g','trans_fat_g','carbohydrate_g',
      'fiber_g','sugars_g','added_sugars_g','sodium_mg','cholesterol_mg','potassium_mg','alcohol_g']::text[]),
  CONSTRAINT fn_sub_le_parent_chk CHECK (
        (saturated_fat_g IS NULL OR fat_g IS NULL OR saturated_fat_g <= fat_g + 0.5)
    AND (sugars_g IS NULL OR carbohydrate_g IS NULL OR sugars_g <= carbohydrate_g + 0.5)
    AND (added_sugars_g IS NULL OR sugars_g IS NULL OR added_sugars_g <= sugars_g + 0.5)),
  CONSTRAINT fn_energy_deriv_chk CHECK (energy_derivation IS NULL OR energy_derivation IN
      ('reported','atwater_specific','atwater_general','label','calculated')),
  CONSTRAINT fn_derivation_chk CHECK (derivation IN ('analytical','calculated','label','user','imputed','recipe')),
  CONSTRAINT fn_micros_obj_chk CHECK (jsonb_typeof(micronutrients) = 'object'),
  CONSTRAINT fn_complete_obj_chk CHECK (jsonb_typeof(completeness_json) = 'object'
                                    AND completeness_json ? 'core_known' AND completeness_json ? 'core_total'
                                    AND completeness_json ? 'missing'),
  CONSTRAINT fn_complete_pct_chk CHECK (completeness_core_pct BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX food_nutrients_one_current_uq ON food_nutrients (food_id) WHERE is_current;
CREATE INDEX food_nutrients_source_idx ON food_nutrients (food_source_id);

-- ─────────────────────────────────────────── food_portions
CREATE TABLE food_portions (
  id                uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  food_id           uuid NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  food_source_id    uuid REFERENCES food_sources(id) ON DELETE SET NULL,
  user_id           uuid REFERENCES users(id) ON DELETE CASCADE,   -- user-defined portion ("my bowl")
  label             text NOT NULL,
  unit_key          text NOT NULL,
  unit_quantity     numeric(8,3) NOT NULL DEFAULT 1,
  gram_weight       numeric(12,4) NOT NULL,
  preparation_state text NOT NULL,
  is_default        boolean NOT NULL DEFAULT false,
  source            text NOT NULL,
  sort_order        smallint NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fp_label_chk  CHECK (char_length(label) BETWEEN 1 AND 120),
  CONSTRAINT fp_unit_chk   CHECK (unit_key ~ '^[a-z_]{1,32}$'),
  CONSTRAINT fp_qty_chk    CHECK (unit_quantity > 0),
  CONSTRAINT fp_grams_chk  CHECK (gram_weight > 0 AND gram_weight <= 10000),
  CONSTRAINT fp_state_chk  CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT fp_source_chk CHECK (source IN ('usda','open_food_facts','label','user','derived')),
  CONSTRAINT fp_user_src_chk CHECK ((source = 'user') = (user_id IS NOT NULL))
);
CREATE INDEX food_portions_food_idx ON food_portions (food_id, sort_order);
CREATE UNIQUE INDEX food_portions_default_uq ON food_portions (food_id) WHERE is_default AND user_id IS NULL;

-- ─────────────────────────────────────────── recipes
CREATE TABLE recipes (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                    text NOT NULL,
  description             text,
  servings                numeric(6,2) NOT NULL DEFAULT 1,
  total_cooked_weight_g   numeric(9,2),
  yield_basis             text NOT NULL,
  food_id                 uuid UNIQUE REFERENCES foods(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  source_kind             text NOT NULL DEFAULT 'manual',
  source_url              text,
  imported_provenance_json jsonb,
  version                 integer NOT NULL DEFAULT 1,
  archived_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recipes_id_user_uq UNIQUE (id, user_id),
  CONSTRAINT recipes_name_chk   CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT recipes_serv_chk   CHECK (servings > 0 AND servings <= 1000),
  CONSTRAINT recipes_weight_chk CHECK (total_cooked_weight_g IS NULL OR total_cooked_weight_g > 0),
  CONSTRAINT recipes_yield_chk  CHECK (yield_basis IN ('measured_cooked_weight','sum_of_ingredients','servings_only')
                                   AND ((yield_basis = 'measured_cooked_weight') = (total_cooked_weight_g IS NOT NULL))),
  CONSTRAINT recipes_src_chk    CHECK (source_kind IN ('manual','url_import','agent')
                                   AND (source_kind <> 'url_import' OR source_url IS NOT NULL)),
  CONSTRAINT recipes_version_chk CHECK (version >= 1)
);
CREATE INDEX recipes_user_idx ON recipes (user_id) WHERE archived_at IS NULL;
CREATE TRIGGER recipes_touch BEFORE UPDATE ON recipes FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

ALTER TABLE foods ADD CONSTRAINT foods_recipe_fk
  FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- ─────────────────────────────────────────── recipe_ingredients
CREATE TABLE recipe_ingredients (
  id                uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  recipe_id         uuid NOT NULL,
  user_id           uuid NOT NULL,
  position          smallint NOT NULL,
  food_id           uuid NOT NULL REFERENCES foods(id) ON DELETE NO ACTION,
  grams             numeric(9,2) NOT NULL,
  quantity_original numeric(10,3) NOT NULL,
  unit_original     text NOT NULL,
  portion_id        uuid REFERENCES food_portions(id) ON DELETE SET NULL,
  preparation_state text NOT NULL,
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ri_recipe_owner_fk FOREIGN KEY (recipe_id, user_id) REFERENCES recipes(id, user_id) ON DELETE CASCADE,
  CONSTRAINT ri_position_uq UNIQUE (recipe_id, position),
  CONSTRAINT ri_pos_chk     CHECK (position >= 0),
  CONSTRAINT ri_grams_chk   CHECK (grams > 0 AND grams <= 50000),
  CONSTRAINT ri_qty_chk     CHECK (quantity_original > 0 AND char_length(unit_original) BETWEEN 1 AND 32),
  CONSTRAINT ri_state_chk   CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT ri_note_chk    CHECK (note IS NULL OR char_length(note) <= 300)
);
CREATE INDEX recipe_ingredients_food_idx ON recipe_ingredients (food_id);
CREATE TRIGGER recipe_ingredients_touch BEFORE UPDATE ON recipe_ingredients FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
-- Sub-recipes: food_id may reference a kind='recipe' food. Cycles are rejected by the app (DAG check
-- before commit) and by the recipe-nutrient computation (depth limit 4).

-- ─────────────────────────────────────────── user_food_aliases ("my rice" = cooked jasmine, 180 g)
CREATE TABLE user_food_aliases (
  id                        uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alias_text                text NOT NULL,
  alias_normalized          text NOT NULL,
  food_id                   uuid NOT NULL REFERENCES foods(id) ON DELETE NO ACTION,
  default_grams             numeric(9,2),
  default_portion_id        uuid REFERENCES food_portions(id) ON DELETE SET NULL,
  default_preparation_state text,
  origin                    text NOT NULL,
  confirmed_at              timestamptz NOT NULL,
  use_count                 integer NOT NULL DEFAULT 0,
  last_used_at              timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ufa_user_alias_uq UNIQUE (user_id, alias_normalized),
  CONSTRAINT ufa_alias_chk     CHECK (char_length(alias_normalized) BETWEEN 1 AND 120 AND alias_normalized = lower(alias_normalized)),
  CONSTRAINT ufa_grams_chk     CHECK (default_grams IS NULL OR (default_grams > 0 AND default_grams <= 5000)),
  CONSTRAINT ufa_state_chk     CHECK (default_preparation_state IS NULL OR default_preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT ufa_origin_chk    CHECK (origin IN ('manual','agent_confirmed','mcp_confirmed')),
  CONSTRAINT ufa_count_chk     CHECK (use_count >= 0)
);
CREATE INDEX ufa_alias_trgm_idx ON user_food_aliases USING gin (alias_normalized gin_trgm_ops);
CREATE TRIGGER ufa_touch BEFORE UPDATE ON user_food_aliases FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
-- Aliases are NEVER learned silently: an agent/MCP may only *propose* an alias; confirmed_at is set
-- when the user accepts it in the UI (or explicitly instructs "remember that …" → Tier 1 with undo).

-- ─────────────────────────────────────────── catalogue visibility guard (shared by several tables)
CREATE OR REPLACE FUNCTION cadence_assert_food_visible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE owner uuid;
BEGIN
  IF NEW.food_id IS NULL THEN RETURN NEW; END IF;
  SELECT user_id INTO owner FROM foods WHERE id = NEW.food_id;
  IF owner IS NOT NULL AND owner <> NEW.user_id THEN
    RAISE EXCEPTION 'food % not visible to user %', NEW.food_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ri_food_visible  BEFORE INSERT OR UPDATE OF food_id ON recipe_ingredients
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_food_visible();
CREATE TRIGGER ufa_food_visible BEFORE INSERT OR UPDATE OF food_id ON user_food_aliases
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_food_visible();
```

#### 3.2.1 Canonical nutrient code registry (code-level, not a table)

To stay within the 33-table baseline, nutrient definitions live in a **versioned TypeScript constant** (`packages/domain/src/nutrition/registry.ts`, `NUTRIENT_REGISTRY_VERSION = 1`). The 8 core nutrients tracked in `completeness_json` (`core_total = 8`) are `energy_kcal`, `protein_g`, `fat_g`, `saturated_fat_g`, `carbohydrate_g`, `fiber_g`, `sugars_g`, and `sodium_mg` (`trans_fat_g`, `added_sugars_g`, `cholesterol_mg`, `potassium_mg`, `alcohol_g` are optional extended columns tracked in `extended_missing`). Excerpt:

| Canonical code | Column / JSON key | Unit | USDA nutrient nbr **[U: verify against current FDC nutrient list at ingest]** | Core? | Display precision |
|---|---|---|---|---|---|
| `energy_kcal` | column | kcal | 208 | ✓ | 0 |
| `protein_g` | column | g | 203 | ✓ | 1 |
| `fat_g` | column | g | 204 | ✓ | 1 |
| `saturated_fat_g` | column | g | 606 | ✓ | 1 |
| `carbohydrate_g` | column | g | 205 (by difference) | ✓ | 1 |
| `fiber_g` | column | g | 291 | ✓ | 1 |
| `sugars_g` | column | g | 269 | ✓ | 1 |
| `sodium_mg` | column | mg | 307 | ✓ | 0 |
| `vit_c` | `micronutrients` | mg | 401 | | 1 |
| `calcium` | `micronutrients` | mg | 301 | | 0 |
| `iron` | `micronutrients` | mg | 303 | | 1 |
| `vit_d` | `micronutrients` | µg | 328 | | 1 |

`completeness_json` shape:

```json
{ "registry_version": 1, "core_known": 7, "core_total": 8, "core_pct": 87.5,
  "missing": ["sugars_g"], "micros_known": 21, "micros_reference_total": 34 }
```

---

### 3.3 Migration `0003_meals.sql`

Tables: `meal_entries`, `meal_entry_items`, `meal_entry_revisions`, `diary_days`.

```sql
-- ─────────────────────────────────────────── meal_entries
CREATE TABLE meal_entries (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  logged_date             date NOT NULL,          -- user's LOCAL calendar day (after day_boundary shift)
  logged_at               timestamptz NOT NULL,   -- instant of consumption (defaults to now; editable)
  user_timezone           text NOT NULL,          -- IANA tz captured at log time
  meal_slot               text NOT NULL,
  title                   text,
  status                  text NOT NULL DEFAULT 'active',
  deleted_at              timestamptz,
  current_revision_number integer NOT NULL DEFAULT 1,
  source_channel          text NOT NULL,
  repeat_of_meal_entry_id uuid,
  client_mutation_id      uuid,
  agent_run_id            uuid,                   -- FK added in 0006
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT me_id_user_uq      UNIQUE (id, user_id),
  CONSTRAINT me_repeat_owner_fk FOREIGN KEY (repeat_of_meal_entry_id, user_id)
      REFERENCES meal_entries(id, user_id) ON DELETE SET NULL (repeat_of_meal_entry_id),
  CONSTRAINT me_client_mut_uq   UNIQUE (user_id, client_mutation_id),
  CONSTRAINT me_slot_chk     CHECK (meal_slot IN ('breakfast','lunch','dinner','snack','pre_workout','post_workout','other')),
  CONSTRAINT me_status_chk   CHECK (status IN ('active','deleted') AND ((status = 'deleted') = (deleted_at IS NOT NULL))),
  CONSTRAINT me_rev_chk      CHECK (current_revision_number >= 1),
  CONSTRAINT me_channel_chk  CHECK (source_channel IN ('manual','agent','mcp')),
  CONSTRAINT me_title_chk    CHECK (title IS NULL OR char_length(title) <= 120),
  CONSTRAINT me_notes_chk    CHECK (notes IS NULL OR char_length(notes) <= 2000),
  -- logged_date must equal the local date of logged_at, or the day before (day_boundary_minutes ≤ 6h)
  CONSTRAINT me_local_date_chk CHECK (
      logged_date IN ((logged_at AT TIME ZONE user_timezone)::date,
                      (logged_at AT TIME ZONE user_timezone)::date - 1))
);
CREATE INDEX me_user_day_idx  ON meal_entries (user_id, logged_date) WHERE status = 'active';
CREATE INDEX me_user_time_idx ON meal_entries (user_id, logged_at DESC);
CREATE TRIGGER me_touch BEFORE UPDATE ON meal_entries FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER me_tz BEFORE INSERT OR UPDATE OF user_timezone ON meal_entries
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');

-- ─────────────────────────────────────────── meal_entry_items
CREATE TABLE meal_entry_items (
  id                        uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                   uuid NOT NULL,
  meal_entry_id             uuid NOT NULL,
  position                  smallint NOT NULL,
  item_kind                 text NOT NULL,
  food_id                   uuid REFERENCES foods(id) ON DELETE NO ACTION,
  recipe_id                 uuid,
  grams                     numeric(9,2) NOT NULL,
  quantity_original         numeric(10,3) NOT NULL,
  unit_original             text NOT NULL,
  portion_id                uuid REFERENCES food_portions(id) ON DELETE SET NULL,
  preparation_state         text NOT NULL,
  resolution_method         text NOT NULL,
  resolution_confidence     numeric(4,3),
  -- Immutable snapshot of per-100g nutrients + lineage AT LOG TIME (see §3.3.1).
  nutrient_snapshot_json    jsonb NOT NULL,
  snapshot_food_nutrient_id uuid REFERENCES food_nutrients(id) ON DELETE SET NULL,
  snapshot_schema_version   smallint NOT NULL DEFAULT 1,
  -- Denormalised totals = snapshot.per_100g × grams / 100 (domain engine). NULL = unknown.
  energy_kcal               numeric(9,2),
  protein_g                 numeric(9,3),
  carbohydrate_g            numeric(9,3),
  fat_g                     numeric(9,3),
  fiber_g                   numeric(9,3),
  status                    text NOT NULL DEFAULT 'active',
  removed_at                timestamptz,
  created_by_revision       integer NOT NULL,
  updated_by_revision       integer NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mei_entry_owner_fk FOREIGN KEY (meal_entry_id, user_id)
      REFERENCES meal_entries(id, user_id) ON DELETE CASCADE,
  CONSTRAINT mei_recipe_owner_fk FOREIGN KEY (recipe_id, user_id)
      REFERENCES recipes(id, user_id) ON DELETE NO ACTION,
  CONSTRAINT mei_kind_chk   CHECK (
        (item_kind = 'food'   AND food_id IS NOT NULL AND recipe_id IS NULL)
     OR (item_kind = 'recipe' AND recipe_id IS NOT NULL)),
  CONSTRAINT mei_grams_chk  CHECK (grams > 0 AND grams <= 5000),
  CONSTRAINT mei_qty_chk    CHECK (quantity_original > 0 AND char_length(unit_original) BETWEEN 1 AND 32),
  CONSTRAINT mei_state_chk  CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT mei_res_chk    CHECK (resolution_method IN ('manual_pick','barcode','user_alias','agent_search','repeat','recent','recipe')),
  CONSTRAINT mei_conf_chk   CHECK (resolution_confidence IS NULL OR resolution_confidence BETWEEN 0 AND 1),
  CONSTRAINT mei_snap_chk   CHECK (jsonb_typeof(nutrient_snapshot_json) = 'object'
                               AND nutrient_snapshot_json ? 'per_100g'
                               AND nutrient_snapshot_json ? 'source'
                               AND nutrient_snapshot_json ? 'engine_version'),
  CONSTRAINT mei_totals_chk CHECK (coalesce(energy_kcal,0) >= 0 AND coalesce(protein_g,0) >= 0
                               AND coalesce(carbohydrate_g,0) >= 0 AND coalesce(fat_g,0) >= 0 AND coalesce(fiber_g,0) >= 0),
  CONSTRAINT mei_status_chk CHECK (status IN ('active','removed') AND ((status = 'removed') = (removed_at IS NOT NULL))),
  CONSTRAINT mei_rev_chk    CHECK (created_by_revision >= 1 AND updated_by_revision >= created_by_revision),
  CONSTRAINT mei_pos_chk    CHECK (position >= 0)
);
CREATE UNIQUE INDEX mei_entry_pos_active_uq ON meal_entry_items (meal_entry_id, position) WHERE status = 'active';
CREATE INDEX mei_user_food_idx  ON meal_entry_items (user_id, food_id, created_at DESC) WHERE status = 'active';
CREATE INDEX mei_entry_idx      ON meal_entry_items (meal_entry_id);
CREATE TRIGGER mei_touch BEFORE UPDATE ON meal_entry_items FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER mei_food_visible BEFORE INSERT OR UPDATE OF food_id ON meal_entry_items
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_food_visible();

-- Snapshot immutability: once written, the snapshot may only change when the resolved food changes
-- (a "swap food" revision). Grams edits re-scale totals from the SAME snapshot.
CREATE OR REPLACE FUNCTION cadence_guard_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.nutrient_snapshot_json IS DISTINCT FROM OLD.nutrient_snapshot_json
     AND NEW.food_id IS NOT DISTINCT FROM OLD.food_id
     AND NEW.recipe_id IS NOT DISTINCT FROM OLD.recipe_id THEN
    RAISE EXCEPTION 'nutrient_snapshot_json is immutable unless the resolved food/recipe changes'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mei_snapshot_guard BEFORE UPDATE OF nutrient_snapshot_json ON meal_entry_items
  FOR EACH ROW EXECUTE FUNCTION cadence_guard_snapshot();

-- ─────────────────────────────────────────── meal_entry_revisions (append-only)
CREATE TABLE meal_entry_revisions (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                 uuid NOT NULL,
  meal_entry_id           uuid NOT NULL,
  revision_number         integer NOT NULL,
  operation               text NOT NULL,
  before_snapshot         jsonb,
  after_snapshot          jsonb NOT NULL,
  diff_json               jsonb NOT NULL DEFAULT '[]',
  reason                  text,
  source_channel          text NOT NULL,
  actor_type              text NOT NULL,
  undo_of_revision_number integer,
  idempotency_key         text,
  agent_run_id            uuid,    -- soft references (append-only table: no SET NULL FKs)
  tool_invocation_id      uuid,
  mcp_client_id           uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mer_entry_owner_fk FOREIGN KEY (meal_entry_id, user_id)
      REFERENCES meal_entries(id, user_id) ON DELETE CASCADE,
  CONSTRAINT mer_entry_rev_uq UNIQUE (meal_entry_id, revision_number),
  CONSTRAINT mer_rev_chk      CHECK (revision_number >= 1),
  CONSTRAINT mer_op_chk       CHECK (operation IN ('create','update','delete','restore','undo')),
  CONSTRAINT mer_create_chk   CHECK ((operation = 'create') = (before_snapshot IS NULL)
                                 AND (operation <> 'create' OR revision_number = 1)),
  CONSTRAINT mer_undo_chk     CHECK ((operation = 'undo') = (undo_of_revision_number IS NOT NULL)
                                 AND (undo_of_revision_number IS NULL OR undo_of_revision_number < revision_number)),
  CONSTRAINT mer_channel_chk  CHECK (source_channel IN ('manual','agent','mcp')),
  CONSTRAINT mer_actor_chk    CHECK (actor_type IN ('user','agent','mcp_client')),
  CONSTRAINT mer_reason_chk   CHECK (reason IS NULL OR char_length(reason) <= 500),
  CONSTRAINT mer_diff_chk     CHECK (jsonb_typeof(diff_json) = 'array')
);
CREATE INDEX mer_user_time_idx ON meal_entry_revisions (user_id, created_at DESC);
CREATE TRIGGER mer_append_only BEFORE UPDATE OR DELETE ON meal_entry_revisions
  FOR EACH ROW EXECUTE FUNCTION cadence_forbid_mutation();

-- ─────────────────────────────────────────── diary_days (day completeness & TDEE eligibility)
CREATE TABLE diary_days (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  logged_date         date NOT NULL,
  completeness_status text NOT NULL DEFAULT 'unlogged',
  diary_coverage      numeric(4,3),
  source              text NOT NULL DEFAULT 'system',
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dd_user_date_uq UNIQUE (user_id, logged_date),
  CONSTRAINT dd_status_chk   CHECK (completeness_status IN ('complete','partial','skipped','unlogged')),
  CONSTRAINT dd_coverage_chk CHECK (diary_coverage IS NULL OR diary_coverage BETWEEN 0 AND 1),
  CONSTRAINT dd_source_chk   CHECK (source IN ('user','system')),
  CONSTRAINT dd_notes_chk    CHECK (notes IS NULL OR char_length(notes) <= 300)
);
CREATE INDEX dd_user_status_idx ON diary_days (user_id, logged_date DESC);
CREATE TRIGGER dd_touch BEFORE UPDATE ON diary_days FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
```

#### 3.3.1 `nutrient_snapshot_json` (schema v1)

```json
{
  "schema_version": 1,
  "engine_version": "nutrition-engine@1.0.0",
  "food": { "id": "0193…", "name": "Rice, white, long-grain, regular, enriched, cooked",
            "brand": null, "kind": "generic", "preparation_state": "cooked" },
  "source": { "food_source_id": "0193…", "source_type": "usda_sr_legacy", "external_id": "<fdc_id>",
              "source_version": "FDC SR Legacy 2018-04", "license": "cc0", "derived_from_odbl": false,
              "fetched_at": "2026-11-30T09:00:00Z", "food_nutrient_id": "0193…" },
  "basis": "per_100g",
  "per_100g": { "energy_kcal": 130, "protein_g": 2.69, "fat_g": 0.28, "saturated_fat_g": 0.077,
                "carbohydrate_g": 28.17, "fiber_g": 0.4, "sugars_g": 0.05, "added_sugars_g": null,
                "sodium_mg": 1, "cholesterol_mg": 0, "potassium_mg": 35, "alcohol_g": null },
  "estimated_core_codes": [],
  "micronutrients": { "iron": { "amount": 1.2, "unit": "mg", "state": "known" } },
  "completeness": { "registry_version": 1, "core_known": 8, "core_total": 8, "core_pct": 100.0,
                    "missing": [], "extended_missing": ["added_sugars_g", "alcohol_g"] },
  "portion": null,
  "captured_at": "2026-11-30T12:31:07Z"
}
```

These values are **illustrative fixture values**. Real values come from the ingested USDA record, and the `fixtures/nutrition` tests pin exact expected numbers with provenance.

#### 3.3.2 Revision snapshots (`before_snapshot` / `after_snapshot`)

Each revision snapshot captures the **whole entry**, including the header and all *active* items with their totals. That makes every revision self-contained for display and for undo:

```json
{ "entry": { "logged_date": "2026-11-30", "logged_at": "…", "user_timezone": "Europe/Berlin",
             "meal_slot": "lunch", "status": "active", "title": null },
  "items": [ { "id": "item_rice", "position": 0, "food_id": "…", "grams": 180, "quantity_original": 180,
               "unit_original": "g", "preparation_state": "cooked", "energy_kcal": 234.0, "protein_g": 4.842 } ],
  "totals": { "energy_kcal": 481.5, "protein_g": 51.372, "carbohydrate_g": 50.706, "fat_g": 5.859, "fiber_g": 0.72,
              "unknown": [] } }
```

`diff_json` is an RFC 6902-style patch over the snapshot, used for compact display ("rice 180 g → 250 g").

#### 3.3.3 Revision write protocol (application service)

```
BEGIN;
  SELECT … FROM meal_entries WHERE id = $id AND user_id = $uid FOR UPDATE;      -- row lock
  IF current_revision_number <> $expected_revision THEN → 409 REVISION_CONFLICT;
  before := snapshot(entry, active items)
  apply changes (update grams → recompute totals from existing snapshot; add/remove items; swap food → new snapshot)
  after  := snapshot(...)
  UPDATE meal_entries SET current_revision_number = current_revision_number + 1;
  INSERT meal_entry_revisions (revision_number = new current, before, after, diff, source_channel, …);
  INSERT audit_events ('meal_entry.update');
  complete idempotency key;
COMMIT;
```

**Undo** of revision *n* creates revision *m = current + 1* with `operation='undo'`, `undo_of_revision_number = n`, and an `after_snapshot` equal to revision *n*'s `before_snapshot`. History is never rewritten. Undoing the undo is itself a new revision, which gives redo.

---

### 3.4 Migration `0004_body.sql`

```sql
CREATE TABLE body_measurements (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metric              text NOT NULL,
  measured_at         timestamptz NOT NULL,
  local_date          date NOT NULL,
  user_timezone       text NOT NULL,
  value_canonical     numeric(8,3) NOT NULL,
  canonical_unit      text NOT NULL,
  input_value         numeric(8,3) NOT NULL,
  input_unit          text NOT NULL,
  side                text NOT NULL DEFAULT 'none',
  context_json        jsonb NOT NULL DEFAULT '{}',   -- {"fasted":true,"post_void":true,"clothing":"light"}
  source_channel      text NOT NULL,
  device_ref          text,
  external_source     text,
  external_id         text,
  status              text NOT NULL DEFAULT 'active',
  deleted_at          timestamptz,
  excluded_from_trend boolean NOT NULL DEFAULT false,
  exclusion_reason    text,
  client_mutation_id  uuid,
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bm_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT bm_metric_chk CHECK (metric IN ('body_weight','body_fat_pct','waist','hips','chest','neck',
                                              'upper_arm','forearm','thigh','calf','resting_heart_rate')),
  CONSTRAINT bm_unit_value_chk CHECK (
       (metric = 'body_weight'        AND canonical_unit = 'kg'  AND value_canonical BETWEEN 20 AND 400)
    OR (metric = 'body_fat_pct'       AND canonical_unit = 'pct' AND value_canonical BETWEEN 2 AND 75)
    OR (metric = 'resting_heart_rate' AND canonical_unit = 'bpm' AND value_canonical BETWEEN 20 AND 250)
    OR (metric IN ('waist','hips','chest','neck','upper_arm','forearm','thigh','calf')
                                      AND canonical_unit = 'cm'  AND value_canonical BETWEEN 5 AND 300)),
  CONSTRAINT bm_input_unit_chk CHECK (input_unit IN ('kg','lb','st','cm','in','pct','bpm') AND input_value > 0),
  CONSTRAINT bm_side_chk   CHECK (side IN ('left','right','none')),
  CONSTRAINT bm_source_chk CHECK (source_channel IN ('manual','agent','mcp','import','device')),
  CONSTRAINT bm_status_chk CHECK (status IN ('active','deleted') AND ((status = 'deleted') = (deleted_at IS NOT NULL))),
  CONSTRAINT bm_excl_chk   CHECK (excluded_from_trend = false OR exclusion_reason IS NOT NULL),
  CONSTRAINT bm_local_date_chk CHECK (local_date = (measured_at AT TIME ZONE user_timezone)::date)
);
CREATE INDEX bm_user_metric_time_idx ON body_measurements (user_id, metric, measured_at) WHERE status = 'active';
CREATE UNIQUE INDEX bm_external_uq ON body_measurements (user_id, external_source, external_id) WHERE external_id IS NOT NULL;
CREATE TRIGGER bm_touch BEFORE UPDATE ON body_measurements FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER bm_tz BEFORE INSERT OR UPDATE OF user_timezone ON body_measurements
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');
```

Body measurements are **observations only**. Trend weight, rate, confidence bands and TDEE are computed estimates (02 §4.2) and are never written into this table. That keeps the distinction between observation and estimate structural.

---

### 3.5 Migration `0005_training.sql`

```sql
-- ─────────────────────────────────────────── exercises
CREATE TABLE exercises (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid REFERENCES users(id) ON DELETE CASCADE,  -- NULL = instance seed catalog
  slug                text NOT NULL,
  name                text NOT NULL,
  aliases             text[] NOT NULL DEFAULT '{}',
  search_text         text NOT NULL,
  tracking_type       text NOT NULL,
  default_load_mode   text NOT NULL DEFAULT 'external',
  bodyweight_fraction numeric(4,3),
  movement_pattern    text NOT NULL DEFAULT 'other',
  primary_muscles     text[] NOT NULL DEFAULT '{}',
  secondary_muscles   text[] NOT NULL DEFAULT '{}',
  equipment           text[] NOT NULL DEFAULT '{}',
  is_unilateral       boolean NOT NULL DEFAULT false,
  instructions        text,
  source              text NOT NULL,
  source_license      text,
  archived_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ex_owner_slug_uq UNIQUE NULLS NOT DISTINCT (user_id, slug),
  CONSTRAINT ex_slug_chk      CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  CONSTRAINT ex_name_chk      CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT ex_tracking_chk  CHECK (tracking_type IN ('load_reps','reps_only','duration','distance_duration','load_duration')),
  CONSTRAINT ex_loadmode_chk  CHECK (default_load_mode IN ('external','bodyweight_only','weighted_bodyweight','assisted_bodyweight')),
  CONSTRAINT ex_bwf_chk       CHECK (bodyweight_fraction IS NULL OR bodyweight_fraction BETWEEN 0 AND 1.2),
  CONSTRAINT ex_pattern_chk   CHECK (movement_pattern IN ('squat','hinge','lunge','horizontal_push','vertical_push',
                                     'horizontal_pull','vertical_pull','carry','core','isolation','cardio','mobility','other')),
  CONSTRAINT ex_source_chk    CHECK (source IN ('seed','user','import') AND ((source = 'seed') = (user_id IS NULL)))
);
CREATE INDEX ex_search_trgm_idx ON exercises USING gin (search_text gin_trgm_ops) WHERE archived_at IS NULL;
CREATE TRIGGER ex_touch BEFORE UPDATE ON exercises FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── exercise_variants
CREATE TABLE exercise_variants (
  id                           uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  exercise_id                  uuid NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  user_id                      uuid REFERENCES users(id) ON DELETE CASCADE,
  slug                         text NOT NULL,
  name                         text NOT NULL,
  grip                         text,
  stance                       text,
  angle_degrees                smallint,
  equipment_override           text[],
  load_mode_override           text,
  bodyweight_fraction_override numeric(4,3),
  attributes_json              jsonb NOT NULL DEFAULT '{}',
  archived_at                  timestamptz,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exv_uq        UNIQUE NULLS NOT DISTINCT (exercise_id, user_id, slug),
  CONSTRAINT exv_slug_chk  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT exv_grip_chk  CHECK (grip IS NULL OR grip IN ('pronated','supinated','neutral','mixed','none')),
  CONSTRAINT exv_angle_chk CHECK (angle_degrees IS NULL OR angle_degrees BETWEEN -90 AND 90),
  CONSTRAINT exv_lm_chk    CHECK (load_mode_override IS NULL OR load_mode_override IN
                                  ('external','bodyweight_only','weighted_bodyweight','assisted_bodyweight')),
  CONSTRAINT exv_bwf_chk   CHECK (bodyweight_fraction_override IS NULL OR bodyweight_fraction_override BETWEEN 0 AND 1.2)
);
CREATE TRIGGER exv_touch BEFORE UPDATE ON exercise_variants FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- A global (user_id NULL) variant may only hang off a global exercise; a user variant off a global
-- exercise or the same user's exercise.
CREATE OR REPLACE FUNCTION cadence_assert_variant_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ex_owner uuid;
BEGIN
  SELECT user_id INTO ex_owner FROM exercises WHERE id = NEW.exercise_id;
  IF (NEW.user_id IS NULL AND ex_owner IS NOT NULL)
     OR (ex_owner IS NOT NULL AND ex_owner <> NEW.user_id) THEN
    RAISE EXCEPTION 'variant ownership mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER exv_owner BEFORE INSERT OR UPDATE OF exercise_id, user_id ON exercise_variants
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_variant_owner();

-- ─────────────────────────────────────────── workout_templates (rotating N-session cycle)
CREATE TABLE workout_templates (
  id                   uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text,
  schedule_mode        text NOT NULL DEFAULT 'rotating_cycle',
  cycle_length         smallint NOT NULL,          -- number of SESSIONS in one cycle (e.g. 6)
  cycle_span_days      smallint NOT NULL,          -- calendar span of one cycle (e.g. 14)
  drift_policy         text NOT NULL DEFAULT 'sequence_preserving',
  catch_up_window_days smallint,
  anchor_date          date NOT NULL,              -- day_offset 0 of cycle #1
  next_cycle_position  smallint NOT NULL DEFAULT 1,
  cycle_number         integer NOT NULL DEFAULT 1,
  is_active            boolean NOT NULL DEFAULT false,
  version              integer NOT NULL DEFAULT 1,
  archived_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wt_id_user_uq   UNIQUE (id, user_id),
  CONSTRAINT wt_name_chk     CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT wt_mode_chk     CHECK (schedule_mode IN ('rotating_cycle','weekly_fixed','unscheduled')),
  CONSTRAINT wt_len_chk      CHECK (cycle_length BETWEEN 1 AND 28 AND cycle_span_days BETWEEN 1 AND 56
                                AND cycle_span_days >= cycle_length),
  CONSTRAINT wt_weekly_chk   CHECK (schedule_mode <> 'weekly_fixed' OR cycle_span_days = 7),
  CONSTRAINT wt_drift_chk    CHECK (drift_policy IN ('sequence_preserving','calendar_locked','catch_up_window')),
  CONSTRAINT wt_catchup_chk  CHECK ((drift_policy = 'catch_up_window') = (catch_up_window_days IS NOT NULL)
                                AND (catch_up_window_days IS NULL OR catch_up_window_days BETWEEN 1 AND 7)),
  CONSTRAINT wt_pos_chk      CHECK (next_cycle_position BETWEEN 1 AND cycle_length AND cycle_number >= 1),
  CONSTRAINT wt_version_chk  CHECK (version >= 1)
);
CREATE UNIQUE INDEX wt_one_active_uq ON workout_templates (user_id) WHERE is_active AND archived_at IS NULL;
CREATE TRIGGER wt_touch BEFORE UPDATE ON workout_templates FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── workout_template_days
CREATE TABLE workout_template_days (
  id                     uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  template_id            uuid NOT NULL,
  user_id                uuid NOT NULL,
  cycle_position         smallint NOT NULL,       -- 1..cycle_length (order within the cycle)
  day_offset             smallint,                -- 0..cycle_span_days-1 (calendar placement); NULL in unscheduled mode
  name                   text NOT NULL,           -- e.g. 'Upper A'
  focus                  text,
  planned_exercises      jsonb NOT NULL DEFAULT '[]',
  estimated_duration_min smallint,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wtd_tpl_owner_fk FOREIGN KEY (template_id, user_id)
      REFERENCES workout_templates(id, user_id) ON DELETE CASCADE,
  CONSTRAINT wtd_id_user_uq UNIQUE (id, user_id),
  CONSTRAINT wtd_pos_uq     UNIQUE (template_id, cycle_position),
  CONSTRAINT wtd_pos_chk    CHECK (cycle_position >= 1 AND (day_offset IS NULL OR day_offset >= 0)),
  CONSTRAINT wtd_name_chk   CHECK (char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT wtd_plan_chk   CHECK (jsonb_typeof(planned_exercises) = 'array'),
  CONSTRAINT wtd_dur_chk    CHECK (estimated_duration_min IS NULL OR estimated_duration_min BETWEEN 1 AND 600)
);
CREATE UNIQUE INDEX wtd_offset_uq ON workout_template_days (template_id, day_offset) WHERE day_offset IS NOT NULL;
CREATE TRIGGER wtd_touch BEFORE UPDATE ON workout_template_days FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- Cross-row bounds + monotonic day_offset by cycle_position (deferred so a whole template can be rewritten in one tx).
CREATE OR REPLACE FUNCTION cadence_check_template_days() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t workout_templates%ROWTYPE; bad int;
BEGIN
  SELECT * INTO t FROM workout_templates WHERE id = NEW.template_id;
  IF NEW.cycle_position > t.cycle_length THEN
    RAISE EXCEPTION 'cycle_position % exceeds cycle_length %', NEW.cycle_position, t.cycle_length;
  END IF;
  IF NEW.day_offset IS NOT NULL AND NEW.day_offset >= t.cycle_span_days THEN
    RAISE EXCEPTION 'day_offset % outside cycle_span_days %', NEW.day_offset, t.cycle_span_days;
  END IF;
  SELECT count(*) INTO bad FROM workout_template_days a JOIN workout_template_days b
    ON a.template_id = b.template_id AND a.cycle_position < b.cycle_position
   WHERE a.template_id = NEW.template_id AND a.day_offset IS NOT NULL AND b.day_offset IS NOT NULL
     AND a.day_offset >= b.day_offset;
  IF bad > 0 THEN RAISE EXCEPTION 'day_offset must increase with cycle_position'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wtd_bounds AFTER INSERT OR UPDATE ON workout_template_days
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cadence_check_template_days();

-- ─────────────────────────────────────────── workout_sessions
CREATE TABLE workout_sessions (
  id                    uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template_id           uuid,
  template_day_id       uuid,
  cycle_number          integer,
  cycle_position        smallint,
  title                 text,
  local_date            date NOT NULL,
  user_timezone         text NOT NULL,
  started_at            timestamptz,
  ended_at              timestamptz,
  status                text NOT NULL DEFAULT 'in_progress',
  plan_snapshot_json    jsonb,                     -- frozen planned day at start (template edits don't rewrite history)
  bodyweight_ref_kg     numeric(5,2),
  bodyweight_ref_source text,
  session_rpe           numeric(3,1),
  notes                 text,
  source_channel        text NOT NULL,
  client_mutation_id    uuid,
  agent_run_id          uuid,                      -- FK added in 0006
  deleted_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ws_id_user_uq    UNIQUE (id, user_id),
  CONSTRAINT ws_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT ws_tpl_fk     FOREIGN KEY (template_id, user_id)
      REFERENCES workout_templates(id, user_id) ON DELETE SET NULL (template_id),
  CONSTRAINT ws_tpl_day_fk FOREIGN KEY (template_day_id, user_id)
      REFERENCES workout_template_days(id, user_id) ON DELETE SET NULL (template_day_id),
  CONSTRAINT ws_status_chk CHECK (status IN ('planned','in_progress','completed','skipped','abandoned','deleted')),
  CONSTRAINT ws_times_chk  CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at)),
  CONSTRAINT ws_inprog_chk CHECK (status <> 'in_progress' OR (started_at IS NOT NULL AND ended_at IS NULL)),
  CONSTRAINT ws_done_chk   CHECK (status <> 'completed' OR (started_at IS NOT NULL AND ended_at IS NOT NULL)),
  CONSTRAINT ws_deleted_chk CHECK ((status = 'deleted') = (deleted_at IS NOT NULL)),
  CONSTRAINT ws_bw_chk     CHECK (bodyweight_ref_kg IS NULL OR bodyweight_ref_kg BETWEEN 20 AND 400),
  CONSTRAINT ws_bwsrc_chk  CHECK (bodyweight_ref_source IS NULL OR bodyweight_ref_source IN ('trend','latest_weigh_in','manual','profile')),
  CONSTRAINT ws_rpe_chk    CHECK (session_rpe IS NULL OR session_rpe BETWEEN 1 AND 10),
  CONSTRAINT ws_channel_chk CHECK (source_channel IN ('manual','agent','mcp')),
  -- cycle_number/position are historical snapshots: they intentionally survive template SET NULL.
  CONSTRAINT ws_cycle_chk  CHECK ((cycle_position IS NULL OR cycle_position >= 1) AND (cycle_number IS NULL OR cycle_number >= 1))
);
CREATE UNIQUE INDEX ws_one_in_progress_uq ON workout_sessions (user_id) WHERE status = 'in_progress';
CREATE INDEX ws_user_date_idx ON workout_sessions (user_id, local_date DESC) WHERE status <> 'deleted';
CREATE TRIGGER ws_touch BEFORE UPDATE ON workout_sessions FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER ws_tz BEFORE INSERT OR UPDATE OF user_timezone ON workout_sessions
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');

-- ─────────────────────────────────────────── exercise_sets
CREATE TABLE exercise_sets (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL,
  session_id          uuid NOT NULL,
  exercise_id         uuid NOT NULL REFERENCES exercises(id) ON DELETE NO ACTION,
  variant_id          uuid REFERENCES exercise_variants(id) ON DELETE NO ACTION,
  block_index         smallint NOT NULL,          -- exercise order within session
  set_index           smallint NOT NULL,          -- set order within block
  superset_group      smallint,
  set_type            text NOT NULL DEFAULT 'working',
  load_mode           text NOT NULL,
  input_load          numeric(10,4),              -- as typed by user (external load, added, or assistance magnitude)
  input_unit          text,
  canonical_load_kg   numeric(16,12),             -- input_load converted to kg (lb × 0.45359237, ≥12 dp)
  bodyweight_ref_kg   numeric(5,2),               -- snapshot at log time
  bodyweight_fraction numeric(4,3),               -- snapshot at log time
  effective_load_kg   numeric(16,12),             -- computed by training engine (02 §4.3); NULL if unknowable
  reps                smallint,
  rir                 numeric(3,1),
  duration_s          integer,
  distance_m          numeric(9,2),
  tempo               text,
  e1rm_kg             numeric(7,2),
  pr_flags            text[] NOT NULL DEFAULT '{}',
  is_completed        boolean NOT NULL DEFAULT true,
  completed_at        timestamptz,
  notes               text,
  client_mutation_id  uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT es_session_owner_fk FOREIGN KEY (session_id, user_id)
      REFERENCES workout_sessions(id, user_id) ON DELETE CASCADE,
  CONSTRAINT es_order_uq      UNIQUE (session_id, block_index, set_index),
  CONSTRAINT es_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT es_order_chk   CHECK (block_index >= 0 AND set_index >= 0),
  CONSTRAINT es_type_chk    CHECK (set_type IN ('warmup','working','top','backoff','drop','amrap','failure','rest_pause','cluster')),
  CONSTRAINT es_mode_chk    CHECK (load_mode IN ('external','bodyweight_only','weighted_bodyweight','assisted_bodyweight')),
  CONSTRAINT es_unit_chk    CHECK (input_unit IS NULL OR input_unit IN ('kg','lb')),
  CONSTRAINT es_unit_pair_chk CHECK ((input_load IS NULL) = (input_unit IS NULL)
                                 AND (input_load IS NULL) = (canonical_load_kg IS NULL)),
  CONSTRAINT es_nonneg_chk  CHECK (coalesce(input_load,0) >= 0 AND coalesce(canonical_load_kg,0) >= 0
                                AND coalesce(effective_load_kg,0) >= 0 AND coalesce(e1rm_kg,0) >= 0),
  -- Load-mode semantics
  CONSTRAINT es_external_chk  CHECK (load_mode <> 'external' OR canonical_load_kg IS NOT NULL OR reps IS NULL),
  CONSTRAINT es_bwonly_chk    CHECK (load_mode <> 'bodyweight_only' OR coalesce(canonical_load_kg,0) = 0),
  -- NB: explicit IS NOT NULL — a bare "canonical_load_kg > 0" evaluates to NULL and would PASS the CHECK (caught in DDL smoke test).
  CONSTRAINT es_bwplus_chk    CHECK (load_mode NOT IN ('weighted_bodyweight','assisted_bodyweight')
                                     OR (canonical_load_kg IS NOT NULL AND canonical_load_kg > 0)),
  CONSTRAINT es_assist_chk    CHECK (load_mode <> 'assisted_bodyweight' OR bodyweight_ref_kg IS NULL
                                     OR canonical_load_kg <= bodyweight_ref_kg),
  CONSTRAINT es_bw_needed_chk CHECK (load_mode = 'external' OR effective_load_kg IS NULL OR bodyweight_ref_kg IS NOT NULL),
  CONSTRAINT es_bw_range_chk  CHECK (bodyweight_ref_kg IS NULL OR bodyweight_ref_kg BETWEEN 20 AND 400),
  CONSTRAINT es_bwf_chk       CHECK (bodyweight_fraction IS NULL OR bodyweight_fraction BETWEEN 0 AND 1.2),
  CONSTRAINT es_reps_chk      CHECK (reps IS NULL OR reps BETWEEN 0 AND 1000),
  CONSTRAINT es_rir_chk       CHECK (rir IS NULL OR (rir BETWEEN 0 AND 10 AND rir * 2 = floor(rir * 2))),
  CONSTRAINT es_dur_chk       CHECK (duration_s IS NULL OR duration_s BETWEEN 1 AND 86400),
  CONSTRAINT es_dist_chk      CHECK (distance_m IS NULL OR distance_m > 0),
  CONSTRAINT es_tempo_chk     CHECK (tempo IS NULL OR tempo ~ '^[0-9X]{4}$'),
  CONSTRAINT es_measure_chk   CHECK (num_nonnulls(reps, duration_s, distance_m) >= 1),
  CONSTRAINT es_pr_chk        CHECK (pr_flags <@ ARRAY['e1rm','load','reps_at_load','volume']::text[])
);
CREATE INDEX es_user_ex_time_idx ON exercise_sets (user_id, exercise_id, completed_at DESC) WHERE is_completed;
CREATE INDEX es_session_idx ON exercise_sets (session_id);
CREATE TRIGGER es_touch BEFORE UPDATE ON exercise_sets FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

CREATE OR REPLACE FUNCTION cadence_assert_exercise_set_visible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ex_owner uuid; var_ex uuid; var_owner uuid;
BEGIN
  SELECT user_id INTO ex_owner FROM exercises WHERE id = NEW.exercise_id;
  IF ex_owner IS NOT NULL AND ex_owner <> NEW.user_id THEN
    RAISE EXCEPTION 'exercise % not visible to user %', NEW.exercise_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  IF NEW.variant_id IS NOT NULL THEN
    SELECT exercise_id, user_id INTO var_ex, var_owner FROM exercise_variants WHERE id = NEW.variant_id;
    IF var_ex IS DISTINCT FROM NEW.exercise_id THEN
      RAISE EXCEPTION 'variant % does not belong to exercise %', NEW.variant_id, NEW.exercise_id USING ERRCODE = '23514';
    END IF;
    IF var_owner IS NOT NULL AND var_owner <> NEW.user_id THEN
      RAISE EXCEPTION 'variant % not visible to user %', NEW.variant_id, NEW.user_id USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER es_exercise_visible BEFORE INSERT OR UPDATE OF exercise_id, variant_id ON exercise_sets
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_exercise_set_visible();

-- ─────────────────────────────────────────── cardio_activities
CREATE TABLE cardio_activities (
  id                     uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id             uuid,
  activity_type          text NOT NULL,
  local_date             date NOT NULL,
  user_timezone          text NOT NULL,
  started_at             timestamptz NOT NULL,
  duration_s             integer NOT NULL,
  distance_m             numeric(10,2),
  input_distance         numeric(10,3),
  input_distance_unit    text,
  avg_pace_s_per_km      numeric(8,2) GENERATED ALWAYS AS
                           (CASE WHEN distance_m > 0 THEN duration_s / (distance_m / 1000.0) END) STORED,
  avg_heart_rate         smallint,
  max_heart_rate         smallint,
  elevation_gain_m       numeric(7,1),
  energy_kcal_estimate   numeric(7,1),
  energy_estimate_method text,
  rpe                    numeric(3,1),
  source_channel         text NOT NULL,
  external_source        text,
  external_id            text,
  status                 text NOT NULL DEFAULT 'active',
  deleted_at             timestamptz,
  client_mutation_id     uuid,
  notes                  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ca_session_fk FOREIGN KEY (session_id, user_id)
      REFERENCES workout_sessions(id, user_id) ON DELETE SET NULL (session_id),
  CONSTRAINT ca_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT ca_type_chk    CHECK (activity_type IN ('run','walk','hike','cycle','indoor_cycle','row','swim','elliptical','stair','other')),
  CONSTRAINT ca_dur_chk     CHECK (duration_s BETWEEN 1 AND 172800),
  CONSTRAINT ca_dist_chk    CHECK (distance_m IS NULL OR distance_m > 0),
  CONSTRAINT ca_dist_pair_chk CHECK ((input_distance IS NULL) = (input_distance_unit IS NULL)
                                 AND (input_distance IS NULL OR distance_m IS NOT NULL)),
  CONSTRAINT ca_unit_chk    CHECK (input_distance_unit IS NULL OR input_distance_unit IN ('m','km','mi','yd')),
  CONSTRAINT ca_hr_chk      CHECK ((avg_heart_rate IS NULL OR avg_heart_rate BETWEEN 25 AND 250)
                               AND (max_heart_rate IS NULL OR max_heart_rate BETWEEN 25 AND 250)
                               AND (avg_heart_rate IS NULL OR max_heart_rate IS NULL OR max_heart_rate >= avg_heart_rate)),
  CONSTRAINT ca_energy_chk  CHECK ((energy_kcal_estimate IS NULL) = (energy_estimate_method IS NULL)
                               AND (energy_estimate_method IS NULL OR energy_estimate_method IN ('device','met_formula','user'))
                               AND coalesce(energy_kcal_estimate,0) >= 0),
  CONSTRAINT ca_rpe_chk     CHECK (rpe IS NULL OR rpe BETWEEN 1 AND 10),
  CONSTRAINT ca_source_chk  CHECK (source_channel IN ('manual','agent','mcp','import','device')),
  CONSTRAINT ca_status_chk  CHECK (status IN ('active','deleted') AND ((status = 'deleted') = (deleted_at IS NOT NULL))),
  CONSTRAINT ca_local_date_chk CHECK (local_date = (started_at AT TIME ZONE user_timezone)::date)
);
CREATE INDEX ca_user_date_idx ON cardio_activities (user_id, local_date DESC) WHERE status = 'active';
CREATE UNIQUE INDEX ca_external_uq ON cardio_activities (user_id, external_source, external_id) WHERE external_id IS NOT NULL;
CREATE TRIGGER ca_touch BEFORE UPDATE ON cardio_activities FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER ca_tz BEFORE INSERT OR UPDATE OF user_timezone ON cardio_activities
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');
```

#### 3.5.1 Rotating cycle and `drift_policy` semantics

The canonical example is a **6-session cycle spread across 2 weeks**: `cycle_length = 6`, `cycle_span_days = 14`, with `anchor_date` set to a Monday.

| cycle_position | day_offset | name |
|---|---|---|
| 1 | 0 (Mon wk1) | Upper A |
| 2 | 2 (Wed wk1) | Lower A |
| 3 | 4 (Fri wk1) | Push |
| 4 | 7 (Mon wk2) | Pull |
| 5 | 9 (Wed wk2) | Lower B |
| 6 | 11 (Fri wk2) | Upper B |

The three drift policies decide what happens when a session is missed:

| `drift_policy` | What "next planned session" means | If a session is missed |
|---|---|---|
| `sequence_preserving` (default) | Always the template day at `next_cycle_position`. The suggested date is the last completed date plus the gap to that day's `day_offset`, but never earlier than today. | The whole schedule slides. Nothing is skipped. `next_cycle_position` advances only on completion (or an explicit skip). |
| `calendar_locked` | The day whose `day_offset == (today − anchor_date) mod cycle_span_days`. If no session lands today, the next upcoming offset is shown. | The missed day is marked `skipped` (a `workout_sessions` row with `status='skipped'`, created lazily by the scheduler on first view after the date passes). Position follows the calendar. |
| `catch_up_window` | Like `calendar_locked`, but a missed session stays "due" for `catch_up_window_days`. | If done within the window, it counts and the following sessions are **not** shifted. After the window it is marked `skipped`. |

When a cycle completes (position 6 → 1), `cycle_number` increments.

Template edits create `version + 1`. Sessions keep `plan_snapshot_json`, so past workouts always show the plan as it was at the time.

#### 3.5.2 `planned_exercises` JSON (validated by zod, references checked in the app layer)

```json
[{ "exercise_id": "…", "variant_id": null, "order": 0, "superset_group": null,
   "load_mode": "weighted_bodyweight",
   "sets": [{ "set_type": "working", "count": 3, "reps_min": 6, "reps_max": 8, "target_rir": 2,
              "target_load_kg": 10, "rest_seconds": 150 }],
   "progression": { "rule": "double_progression", "increment_kg": 2.5 },
   "notes": "Pause at bottom" }]
```

Why JSON rather than a 34th table: template contents are always read and written as one unit, and the 33-table baseline is fixed. The trade-off is that exercise references inside the JSON cannot use FKs. To compensate, the app layer validates every `exercise_id` is visible to the user, and a nightly integrity job reports dangling references. A future `workout_template_exercises` table is listed as a candidate schema amendment.

---

### 3.6 Migration `0006_agent_and_notifications.sql`

```sql
-- ─────────────────────────────────────────── model_connections (BYOM; secrets envelope-encrypted)
CREATE TABLE model_connections (
  id                     uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                uuid REFERENCES users(id) ON DELETE CASCADE,   -- NULL = instance-wide (admin-managed)
  display_name           text NOT NULL,
  purpose                text NOT NULL,
  provider_kind          text NOT NULL,
  provider_label         text NOT NULL,
  base_url               text NOT NULL,
  model_id               text NOT NULL,
  data_egress            text NOT NULL,
  -- AES-256-GCM envelope (02 §7.5): ciphertext AAD = "model_connections|{id}|{user_id ?? 'instance'}"; wrapped-DEK AAD = "dek|{id}|v{key_version}".
  secret_ciphertext      bytea,
  secret_nonce           bytea,
  secret_auth_tag        bytea,
  wrapped_dek            bytea,          -- nonce(12) || ciphertext(32) || tag(16)
  key_version            smallint,
  secret_last4           text,
  capabilities_json      jsonb NOT NULL DEFAULT '{}',
  capabilities_overrides_json jsonb NOT NULL DEFAULT '{}',
  capabilities_probed_at timestamptz,
  compatibility_tier     text,           -- from eval harness: supported | limited | experimental | untested | unsupported
  pricing_json           jsonb,          -- {"input_per_mtok_usd":…, "output_per_mtok_usd":…, "cached_input_per_mtok_usd":…, "audio_per_min_usd":…, "source":"user_entered", "as_of":"2026-11-30"}
  request_options_json   jsonb NOT NULL DEFAULT '{}',   -- non-secret headers (e.g. OpenRouter HTTP-Referer)
  timeout_ms             integer NOT NULL DEFAULT 60000,
  max_retries            smallint NOT NULL DEFAULT 2,
  is_default             boolean NOT NULL DEFAULT false,
  status                 text NOT NULL DEFAULT 'active',
  last_error_code        text,
  last_verified_at       timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mc_purpose_chk  CHECK (purpose IN ('chat','stt','tts')),
  CONSTRAINT mc_kind_chk     CHECK (provider_kind IN ('openai_compatible','anthropic_messages')),
  CONSTRAINT mc_label_chk    CHECK (provider_label IN ('openai','anthropic','ollama','lm_studio','vllm','openrouter','whisper_local','custom')),
  CONSTRAINT mc_url_chk      CHECK (base_url ~ '^https?://[^\s]+$' AND char_length(base_url) <= 512),
  CONSTRAINT mc_model_chk    CHECK (char_length(model_id) BETWEEN 1 AND 200),
  CONSTRAINT mc_egress_chk   CHECK (data_egress IN ('local_network','remote_third_party')),
  CONSTRAINT mc_secret_all_or_none_chk CHECK (num_nulls(secret_ciphertext, secret_nonce, secret_auth_tag,
                                                        wrapped_dek, key_version, secret_last4) IN (0, 6)),
  CONSTRAINT mc_secret_sizes_chk CHECK (secret_nonce IS NULL OR (octet_length(secret_nonce) = 12
                                        AND octet_length(secret_auth_tag) = 16 AND octet_length(wrapped_dek) = 60)),
  CONSTRAINT mc_last4_chk    CHECK (secret_last4 IS NULL OR char_length(secret_last4) = 4),
  CONSTRAINT mc_keyver_chk   CHECK (key_version IS NULL OR key_version >= 1),
  CONSTRAINT mc_tier_chk     CHECK (compatibility_tier IS NULL OR compatibility_tier IN ('supported','limited','experimental','untested','unsupported')),
  CONSTRAINT mc_timeout_chk  CHECK (timeout_ms BETWEEN 1000 AND 600000 AND max_retries BETWEEN 0 AND 5),
  CONSTRAINT mc_status_chk   CHECK (status IN ('active','disabled','error'))
);
CREATE UNIQUE INDEX mc_one_default_uq ON model_connections (user_id, purpose) NULLS NOT DISTINCT WHERE is_default;
CREATE INDEX mc_user_idx ON model_connections (user_id, purpose);
CREATE INDEX mc_keyver_idx ON model_connections (key_version) WHERE key_version IS NOT NULL;
CREATE TRIGGER mc_touch BEFORE UPDATE ON model_connections FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── agent_runs (per-run ledger)
CREATE TABLE agent_runs (
  id                         uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_connection_id        uuid REFERENCES model_connections(id) ON DELETE SET NULL,
  stt_connection_id          uuid REFERENCES model_connections(id) ON DELETE SET NULL,
  parent_run_id              uuid,
  channel                    text NOT NULL,
  input_kind                 text NOT NULL,
  input_text                 text NOT NULL,
  transcript_confidence      numeric(4,3),
  status                     text NOT NULL DEFAULT 'running',
  model_id_snapshot          text,
  provider_kind_snapshot     text,
  prompt_version             text NOT NULL,
  tool_catalog_version       text NOT NULL,
  plan_json                  jsonb,
  final_message              text,
  input_tokens               integer,
  output_tokens              integer,
  cached_input_tokens        integer,
  llm_call_count             smallint NOT NULL DEFAULT 0,
  stt_audio_seconds          numeric(7,2),
  cost_usd_micros            bigint,
  cost_basis                 text NOT NULL DEFAULT 'unknown',
  latency_ms                 integer,
  error_code                 text,
  contains_untrusted_content boolean NOT NULL DEFAULT false,
  started_at                 timestamptz NOT NULL DEFAULT now(),
  finished_at                timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_id_user_uq  UNIQUE (id, user_id),
  CONSTRAINT ar_parent_owner_fk FOREIGN KEY (parent_run_id, user_id)
      REFERENCES agent_runs(id, user_id) ON DELETE SET NULL (parent_run_id),
  CONSTRAINT ar_channel_chk CHECK (channel IN ('chat','voice','quick_command')),
  CONSTRAINT ar_input_chk   CHECK (input_kind IN ('text','voice_transcript') AND char_length(input_text) BETWEEN 1 AND 4000),
  CONSTRAINT ar_conf_chk    CHECK (transcript_confidence IS NULL OR transcript_confidence BETWEEN 0 AND 1),
  CONSTRAINT ar_status_chk  CHECK (status IN ('running','awaiting_confirmation','awaiting_clarification',
                                              'completed','failed','cancelled','timed_out')),
  CONSTRAINT ar_tokens_chk  CHECK (coalesce(input_tokens,0) >= 0 AND coalesce(output_tokens,0) >= 0
                               AND coalesce(cached_input_tokens,0) >= 0 AND llm_call_count >= 0),
  CONSTRAINT ar_cost_chk    CHECK (cost_basis IN ('priced','local_zero','unknown')
                               AND (cost_basis <> 'unknown' OR cost_usd_micros IS NULL)
                               AND (cost_basis <> 'local_zero' OR cost_usd_micros = 0)
                               AND (cost_usd_micros IS NULL OR cost_usd_micros >= 0)),
  CONSTRAINT ar_finish_chk  CHECK ((status IN ('running','awaiting_confirmation','awaiting_clarification')) = (finished_at IS NULL))
);
CREATE INDEX ar_user_time_idx ON agent_runs (user_id, created_at DESC);
CREATE INDEX ar_open_idx ON agent_runs (status) WHERE status IN ('running','awaiting_confirmation','awaiting_clarification');

-- ─────────────────────────────────────────── tool_invocations (agent + MCP + UI quick actions)
CREATE TABLE tool_invocations (
  id                 uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_run_id       uuid,
  mcp_client_id      uuid,                     -- FK added in 0007
  mcp_session_ref    uuid,                     -- mcp_tokens.id of the session row (soft ref)
  channel            text NOT NULL,
  tool_name          text NOT NULL,
  tool_version       text NOT NULL,
  risk_tier          smallint NOT NULL,
  status             text NOT NULL,
  input_json         jsonb NOT NULL,           -- redacted per contract (no secrets; free text truncated)
  input_sha256       bytea NOT NULL,
  output_json        jsonb,
  error_code         text,
  preview_token_hash bytea UNIQUE,
  preview_expires_at timestamptz,
  confirmed_at       timestamptz,
  confirmed_via      text,
  idempotency_key    text,
  scopes_used        text[] NOT NULL DEFAULT '{}',
  affected_entities  jsonb NOT NULL DEFAULT '[]',  -- [{"type":"meal_entry","id":"…","revision":2}]
  duration_ms        integer,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ti_run_owner_fk FOREIGN KEY (agent_run_id, user_id) REFERENCES agent_runs(id, user_id) ON DELETE CASCADE,
  CONSTRAINT ti_channel_chk CHECK (channel IN ('agent','mcp','ui_quick_action')
                               AND ((channel = 'agent') = (agent_run_id IS NOT NULL))),
  CONSTRAINT ti_name_chk    CHECK (tool_name ~ '^[a-z][a-z0-9_]{2,63}$'),
  CONSTRAINT ti_tier_chk    CHECK (risk_tier BETWEEN 0 AND 3),
  CONSTRAINT ti_status_chk  CHECK (status IN ('executed','previewed','awaiting_confirmation','committed',
                                              'rejected','expired','failed','undone','proposal_created')),
  CONSTRAINT ti_hash_chk    CHECK (octet_length(input_sha256) = 32
                               AND (preview_token_hash IS NULL OR octet_length(preview_token_hash) = 32)),
  CONSTRAINT ti_preview_chk CHECK ((preview_token_hash IS NULL) = (preview_expires_at IS NULL)),
  CONSTRAINT ti_confirm_chk CHECK (confirmed_via IS NULL OR confirmed_via IN ('ui','mcp_second_call','mcp_elicitation','auto_policy')),
  CONSTRAINT ti_input_size_chk CHECK (pg_column_size(input_json) <= 32768)
);
CREATE INDEX ti_user_time_idx ON tool_invocations (user_id, created_at DESC);
CREATE INDEX ti_run_idx ON tool_invocations (agent_run_id) WHERE agent_run_id IS NOT NULL;
CREATE INDEX ti_pending_idx ON tool_invocations (preview_expires_at) WHERE status IN ('previewed','awaiting_confirmation');
CREATE TRIGGER ti_touch BEFORE UPDATE ON tool_invocations FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── notifications (Inbox + Phase 2 push)
CREATE TABLE notifications (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category            text NOT NULL,
  channel             text NOT NULL DEFAULT 'inbox',
  status              text NOT NULL DEFAULT 'pending',
  title               text NOT NULL,
  body                text,
  explain_why         text NOT NULL,          -- "Why am I seeing this?" (mandatory)
  action_json         jsonb,                  -- {"type":"confirm_proposal","tool_invocation_id":"…"} | deep link
  related_entity_type text,
  related_entity_id   uuid,
  dedupe_key          text NOT NULL,
  scheduled_for       timestamptz,
  delivered_at        timestamptz,
  read_at             timestamptz,
  acted_at            timestamptz,
  snoozed_until       timestamptz,
  expires_at          timestamptz,
  job_ref             text,
  failure_reason      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nt_dedupe_uq   UNIQUE (user_id, dedupe_key),
  CONSTRAINT nt_category_chk CHECK (category IN ('proposal_pending','sync_conflict','undo_available','system',
                                                 'missed_log_question','daily_digest','weekly_digest',
                                                 'workout_reminder','goal_progress','suggestion')),
  CONSTRAINT nt_channel_chk CHECK (channel IN ('inbox','web_push','email')),
  CONSTRAINT nt_status_chk  CHECK (status IN ('pending','scheduled','delivered','read','acted','dismissed',
                                              'snoozed','suppressed','failed','expired')),
  CONSTRAINT nt_text_chk    CHECK (char_length(title) BETWEEN 1 AND 120 AND (body IS NULL OR char_length(body) <= 1000)
                               AND char_length(explain_why) BETWEEN 1 AND 300),
  CONSTRAINT nt_snooze_chk  CHECK ((status = 'snoozed') = (snoozed_until IS NOT NULL)),
  CONSTRAINT nt_sched_chk   CHECK (status <> 'scheduled' OR scheduled_for IS NOT NULL)
);
CREATE INDEX nt_user_inbox_idx ON notifications (user_id, status, created_at DESC);
CREATE INDEX nt_due_idx ON notifications (scheduled_for) WHERE status = 'scheduled';
CREATE TRIGGER nt_touch BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── deferred FKs into agent tables
ALTER TABLE meal_entries     ADD CONSTRAINT me_agent_run_fk FOREIGN KEY (agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL;
ALTER TABLE workout_sessions ADD CONSTRAINT ws_agent_run_fk FOREIGN KEY (agent_run_id) REFERENCES agent_runs(id) ON DELETE SET NULL;
ALTER TABLE goals ADD CONSTRAINT goals_proposal_fk FOREIGN KEY (proposal_tool_invocation_id) REFERENCES tool_invocations(id) ON DELETE SET NULL;
```

---

### 3.7 Migration `0007_mcp_oauth.sql`

```sql
-- ─────────────────────────────────────────── mcp_oauth_clients
CREATE TABLE mcp_oauth_clients (
  id                         uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  client_id                  text NOT NULL UNIQUE,     -- opaque random (DCR/static) or https URL (metadata document)
  registration_type          text NOT NULL,
  client_name                text NOT NULL,            -- SELF-ASSERTED: consent UI labels it unverified
  client_uri                 text,
  logo_uri                   text,
  software_id                text,
  software_version           text,
  redirect_uris              text[] NOT NULL,
  grant_types                text[] NOT NULL DEFAULT ARRAY['authorization_code','refresh_token'],
  token_endpoint_auth_method text NOT NULL DEFAULT 'none',
  client_secret_hash         bytea,
  requested_scopes           text[] NOT NULL DEFAULT '{}',
  owner_user_id              uuid REFERENCES users(id) ON DELETE SET NULL,  -- for static clients created in UI
  status                     text NOT NULL DEFAULT 'active',
  registration_ip_hash       bytea,
  metadata_fetched_at        timestamptz,
  last_used_at               timestamptz,
  expires_at                 timestamptz,               -- unused DCR registrations expire (24 h) until first consent
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT moc_clientid_chk CHECK (char_length(client_id) BETWEEN 16 AND 512),
  CONSTRAINT moc_regtype_chk  CHECK (registration_type IN ('dynamic','static','metadata_document')),
  CONSTRAINT moc_cimd_chk     CHECK (registration_type <> 'metadata_document' OR client_id ~ '^https://'),
  CONSTRAINT moc_name_chk     CHECK (char_length(client_name) BETWEEN 1 AND 100),
  CONSTRAINT moc_redirect_chk CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  CONSTRAINT moc_grants_chk   CHECK (grant_types <@ ARRAY['authorization_code','refresh_token']::text[]
                                 AND 'authorization_code' = ANY (grant_types)),
  CONSTRAINT moc_auth_chk     CHECK (token_endpoint_auth_method IN ('none','client_secret_basic','client_secret_post')
                                 AND ((token_endpoint_auth_method = 'none') = (client_secret_hash IS NULL))),
  CONSTRAINT moc_secret_chk   CHECK (client_secret_hash IS NULL OR octet_length(client_secret_hash) = 32),
  CONSTRAINT moc_scopes_chk   CHECK (requested_scopes <@ ARRAY['nutrition:read','nutrition:write','training:read',
                                     'training:write','metrics:read','metrics:write','goals:read','goals:write',
                                     'profile:read']::text[]),
  CONSTRAINT moc_status_chk   CHECK (status IN ('active','disabled','expired_unused'))
);
CREATE INDEX moc_expiry_idx ON mcp_oauth_clients (expires_at) WHERE expires_at IS NOT NULL AND status = 'active';
CREATE TRIGGER moc_touch BEFORE UPDATE ON mcp_oauth_clients FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
-- Redirect URI rules (app-enforced at registration, 04 §2.4): https:// URIs match exact string; loopback
-- http://127.0.0.1:{port}/… and http://[::1]:{port}/… match scheme + loopback host + path with any ephemeral port (RFC 8252 §7.3).

-- ─────────────────────────────────────────── mcp_tokens (codes, access, refresh, MCP sessions — all hashed)
CREATE TABLE mcp_tokens (
  id                    uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id             uuid NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  token_type            text NOT NULL,
  token_hash            bytea NOT NULL UNIQUE,      -- SHA-256 of 256-bit random token; plaintext never stored
  family_id             uuid NOT NULL,              -- authorization grant lineage (refresh rotation / reuse detection)
  parent_id             uuid REFERENCES mcp_tokens(id) ON DELETE SET NULL,
  scopes                text[] NOT NULL,
  resource              text NOT NULL,              -- RFC 8707 audience; must equal canonical MCP server URI
  code_challenge        text,
  code_challenge_method text,
  redirect_uri          text,
  consent_record_id     uuid,
  session_protocol_version text,                    -- for token_type = 'mcp_session'
  expires_at            timestamptz NOT NULL,
  consumed_at           timestamptz,                -- auth codes: single use; refresh: rotated
  revoked_at            timestamptz,
  revoked_reason        text,
  last_used_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mt_consent_owner_fk FOREIGN KEY (consent_record_id, user_id)
      REFERENCES consent_records(id, user_id) ON DELETE NO ACTION,
  CONSTRAINT mt_type_chk   CHECK (token_type IN ('authorization_code','access','refresh','mcp_session')),
  CONSTRAINT mt_hash_chk   CHECK (octet_length(token_hash) = 32),
  CONSTRAINT mt_scopes_chk CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['nutrition:read','nutrition:write',
                                  'training:read','training:write','metrics:read','metrics:write','goals:read',
                                  'goals:write','profile:read']::text[]),
  CONSTRAINT mt_pkce_chk   CHECK (token_type <> 'authorization_code'
                               OR (code_challenge IS NOT NULL AND code_challenge_method = 'S256'
                                   AND redirect_uri IS NOT NULL AND char_length(code_challenge) = 43)),
  CONSTRAINT mt_pkce_only_codes_chk CHECK (token_type = 'authorization_code' OR code_challenge IS NULL),
  CONSTRAINT mt_resource_chk CHECK (resource ~ '^https?://'),
  CONSTRAINT mt_lifetime_chk CHECK (expires_at > created_at AND expires_at <= created_at + interval '90 days'),
  CONSTRAINT mt_revoked_chk CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)
                               AND (revoked_reason IS NULL OR revoked_reason IN
                                    ('user_revoked','rotation','reuse_detected','client_disabled','expired',
                                     'scope_change','admin','password_change')))
);
CREATE INDEX mt_user_client_idx ON mcp_tokens (user_id, client_id, token_type) WHERE revoked_at IS NULL;
CREATE INDEX mt_family_idx ON mcp_tokens (family_id);
CREATE INDEX mt_expiry_idx ON mcp_tokens (expires_at);

-- ─────────────────────────────────────────── deferred FKs into MCP tables
ALTER TABLE tool_invocations ADD CONSTRAINT ti_mcp_client_fk
  FOREIGN KEY (mcp_client_id) REFERENCES mcp_oauth_clients(id) ON DELETE RESTRICT;
ALTER TABLE tool_invocations ADD CONSTRAINT ti_mcp_channel_chk
  CHECK (channel <> 'mcp' OR mcp_client_id IS NOT NULL OR status IN ('failed','rejected','expired'));
```

Clients are **disabled** (`status = 'disabled'`), never hard-deleted while historical `tool_invocations` exist (`ON DELETE RESTRICT` preserves `ti_mcp_channel_chk`).

**Default token lifetimes** (app-enforced, all within the 90-day CHECK):

| Token type | Lifetime | Notes |
|---|---|---|
| `authorization_code` | 60 s | Single use |
| `access` | 1 h | |
| `refresh` | 30 d | Rotating |
| `mcp_session` | 24 h idle | Extended on use, clamped to `LEAST(now() + interval '24 hours', created_at + interval '90 days')` |

---

## 4. Ownership, query-scoping invariants and boot modes

### 4.1 Invariants (all enforced, with test IDs referenced in 09)

| ID | Invariant | Enforcement |
|---|---|---|
| **INV-1** | Every read or write of a user-owned table filters `user_id = ctx.userId`. Client input never supplies `user_id`. | `ScopedDb` wrapper (only export of `packages/db`). ESLint `no-restricted-imports` on `drizzle-orm` outside `packages/db`. Repository isolation test generated for every table. |
| **INV-2** | A child row's owner equals its parent's owner. | Composite FKs `(parent_id, user_id) → parent(id, user_id)` on `goals` (supersedes), `meal_entries` (repeat), `meal_entry_items` (entries & recipes), `meal_entry_revisions`, `recipe_ingredients`, `workout_template_days`, `workout_sessions` (→ templates/days), `exercise_sets`, `cardio_activities` (→ sessions), `agent_runs` (parent), `tool_invocations` (→ agent_runs), and `mcp_tokens` (→ consent_records). |
| **INV-3** | References into shared catalogues point only to global rows or the user's own rows. | Triggers `cadence_assert_food_visible`, `cadence_assert_variant_owner`, `cadence_assert_exercise_set_visible`. App checks for planned JSON. |
| **INV-4** | Cross-tenant lookups return `NOT_FOUND`, never `FORBIDDEN` (no existence oracle). | App-service convention, plus an MCP E2E test. |
| **INV-5** | History is append-only: revisions, consent, audit. | `cadence_forbid_mutation` trigger. Purge only inside `cadence.allow_purge`. |
| **INV-6** | Snapshots are immutable unless the resolved food changes. | `cadence_guard_snapshot` trigger. |
| **INV-7** | At most one owner; at most one in-progress workout per user; at most one active template per user; at most one active goal per kind per period. | Partial unique indexes, plus `EXCLUDE` on goals. |
| **INV-8** | MCP tokens are hashed, audience-bound, scope-subset of the consent, PKCE S256 only. | `mcp_tokens` CHECKs plus AS logic (04 §2). |
| **INV-9** | Secrets never leave the server in plaintext. | Column-level envelope encryption, `server-only` crypto package, bundle grep in CI. |
| **INV-10** | Local-date fields agree with instant + timezone. | `*_local_date_chk` CHECKs plus timezone validation triggers. |

### 4.2 Recommended Innovation: Row-Level Security policy template

```sql
ALTER TABLE meal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE meal_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY meal_entries_owner ON meal_entries
  USING (user_id = current_setting('cadence.user_id', true)::uuid)
  WITH CHECK (user_id = current_setting('cadence.user_id', true)::uuid);
-- Shared catalogues:
CREATE POLICY foods_visible ON foods
  USING (user_id IS NULL OR user_id = current_setting('cadence.user_id', true)::uuid)
  WITH CHECK (user_id = current_setting('cadence.user_id', true)::uuid);  -- users can only create their own
```

- The app connects as role `cadence_app`, which is not the table owner and has no `BYPASSRLS`.
- `ScopedDb.transaction()` runs `SELECT set_config('cadence.user_id', $1, true)` at the start of each transaction.
- Global catalogue ingestion and system jobs connect as `cadence_ingest`. That role has `BYPASSRLS` and may only be used by worker jobs whose `ctx.actor = 'system'`.

### 4.3 Boot modes

| Aspect | `CADENCE_MODE=single_user` (default) | `CADENCE_MODE=multi_user` |
|---|---|---|
| Account creation | First-run wizard (setup token required) creates the `owner`; registration closed afterwards | Owner/admin invites; optional open registration |
| Schema | **Identical**: `user_id` on every owned row | Identical |
| Isolation | `ScopedDb` + composite FKs (RLS optional) | `ScopedDb` + composite FKs + **RLS on** |
| Model connections | Owner may use private-network base URLs freely | Private-network URLs only for admin-managed instance-wide connections (or explicit env opt-in) |
| Global catalogue writes | Owner may promote own foods/exercises to global | Admin only |
| MCP | Same OAuth AS; one user consents | Each user consents per client; tokens bound to `user_id` |
| Switching | `single_user → multi_user`: change the env, restart, run `pnpm db:rls:enable`. **No data migration.** | Reverse is allowed only when exactly one active user exists |

---

## 5. Data-lifecycle and retention defaults

| Data | Retention | Mechanism |
|---|---|---|
| Meal entries, revisions, body, training | Until user deletes | Soft delete + undo; purge on account deletion |
| `sync_idempotency_keys` | 30 days | `idempotency.prune` cron |
| `agent_runs` + `tool_invocations` | 180 days (user-configurable 30–730) | `agent.prune` cron. Revisions keep soft refs, and audit keeps the action record. |
| Expired previews | Status `expired` after 10 min | `preview.expire` cron |
| `mcp_tokens` | Revoked or expired rows pruned after 30 days | `mcp.cleanup` |
| OFF cached payloads | Refreshed when `cache_expires_at` passes (default 30 days) | Lazy refresh job |
| Audio | **Not stored** | Discarded after STT |
| `audit_events` | 2 years (configurable) | Purge job with `cadence.allow_purge` |

---

## 6. Test hooks for the schema (feeds 09)

- `packages/db/test/migrations.spec.ts`: apply all migrations to an empty PG 16 database, check that exactly **33** tables exist outside `pgboss` and `ops`, and check that `cadence_uuid_v7()` returns version 7 and the RFC variant.
- `packages/db/test/constraints.spec.ts`: a table-driven test that runs one violating insert per CHECK and expects the named constraint error.
- `packages/db/test/isolation.spec.ts`: two users; every repository method called with user B's context against user A's IDs must return empty or `NOT_FOUND`.
- `packages/db/test/append-only.spec.ts`: UPDATE and DELETE on revisions, consent and audit must fail. A purge with `allow_purge` must succeed.
- `packages/db/test/local-date.spec.ts`: DST transitions (`America/New_York` and `Europe/Berlin`), crossing the date line (`Pacific/Auckland` ↔ `Pacific/Honolulu`), and day-boundary shifts.
- `packages/db/test/rls.spec.ts` (multi_user): queries without `cadence.user_id` set must return 0 rows.
