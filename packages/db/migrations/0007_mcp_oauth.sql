-- 0007 — MCP OAuth (03 §3.7): mcp_oauth_clients, mcp_tokens. ti_mcp_client_fk is ON DELETE RESTRICT (M-05).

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
