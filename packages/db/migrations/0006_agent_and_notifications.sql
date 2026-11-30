-- 0006 — agent & notifications (03 §3.6): model_connections (B-01 envelope columns), agent_runs, tool_invocations,
-- notifications, plus deferred FKs into agent tables.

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
