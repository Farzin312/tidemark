-- 0001 — identity & governance (03 §3.1): users, profiles, preferences, consent_records, goals,
-- audit_events, sync_idempotency_keys, user_invitations (M-01).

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

-- ─────────────────────────────────────────── user_invitations (multi-user single-use invite links, M-01)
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
