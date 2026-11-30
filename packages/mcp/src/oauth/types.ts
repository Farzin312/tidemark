/**
 * OAuth 2.1 AS/RS ports and records (04 §2, 03 §3.7 `mcp_oauth_clients` / `mcp_tokens` / `consent_records`).
 * Implemented by `@cadence/app` over `ScopedDb`; this package never imports `@cadence/db` or `@cadence/crypto`.
 */

export const MCP_SCOPES = [
  'nutrition:read',
  'nutrition:write',
  'training:read',
  'training:write',
  'metrics:read',
  'metrics:write',
  'goals:read',
  'goals:write',
  'profile:read',
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export function isMcpScope(s: string): s is McpScope {
  return (MCP_SCOPES as readonly string[]).includes(s);
}

export type ClientRegistrationType = 'dynamic' | 'static' | 'metadata_document';
export type ClientStatus = 'active' | 'disabled' | 'expired_unused';
export type TokenEndpointAuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post';
export type TokenType = 'authorization_code' | 'access' | 'refresh' | 'mcp_session';
export type RevokedReason =
  | 'user_revoked'
  | 'rotation'
  | 'reuse_detected'
  | 'client_disabled'
  | 'expired'
  | 'scope_change'
  | 'admin'
  | 'password_change';

export interface OAuthClientRecord {
  /** Internal row id (`mcp_oauth_clients.id`). */
  id: string;
  /** Public `client_id`. */
  clientId: string;
  registrationType: ClientRegistrationType;
  /** SELF-ASSERTED; the consent UI labels it "self-reported by the app". */
  clientName: string;
  clientUri: string | null;
  /** Stored for completeness; NEVER fetched or rendered (M-06). */
  logoUri: string | null;
  redirectUris: string[];
  grantTypes: Array<'authorization_code' | 'refresh_token'>;
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  /** Hex SHA-256 of the client secret, `null` for public clients. */
  clientSecretHash: string | null;
  requestedScopes: McpScope[];
  status: ClientStatus;
  /** Unused DCR registrations expire after 24 h until the first consent. */
  expiresAt: Date | null;
  createdAt: Date;
}

export interface TokenRecord {
  id: string;
  userId: string;
  /** Internal client row id. */
  clientRowId: string;
  tokenType: TokenType;
  /** Hex SHA-256 of the 256-bit random token; plaintext is never stored. */
  tokenHash: string;
  familyId: string;
  parentId: string | null;
  scopes: McpScope[];
  /** RFC 8707 audience; canonical MCP resource URI. */
  resource: string;
  codeChallenge: string | null;
  codeChallengeMethod: 'S256' | null;
  redirectUri: string | null;
  consentRecordId: string | null;
  sessionProtocolVersion: string | null;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
  revokedReason: RevokedReason | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface ConsentRecord {
  id: string;
  userId: string;
  clientRowId: string;
  redirectUri: string;
  scopes: McpScope[];
  decision: 'granted' | 'denied';
  createdAt: Date;
}

export interface AuditEvent {
  action:
    | 'mcp.client_registered'
    | 'mcp.consent_granted'
    | 'mcp.consent_denied'
    | 'mcp.token_issued'
    | 'mcp.token_refreshed'
    | 'mcp.code_replay'
    | 'mcp.refresh_reuse'
    | 'mcp.token_revoked'
    | 'mcp.session_created'
    | 'mcp.session_mismatch'
    | 'mcp.session_terminated';
  outcome: 'success' | 'denied';
  userId?: string | null;
  clientRowId?: string | null;
  familyId?: string | null;
  details?: Record<string, unknown>;
  at: Date;
}

export interface OAuthStorePort {
  insertClient(client: OAuthClientRecord): Promise<void>;
  findClientByClientId(clientId: string): Promise<OAuthClientRecord | null>;
  findClientById(id: string): Promise<OAuthClientRecord | null>;
  /** First consent clears the unused-registration expiry. */
  markClientConsented(id: string): Promise<void>;

  insertToken(token: TokenRecord): Promise<void>;
  findTokenByHash(tokenHash: string): Promise<TokenRecord | null>;
  /**
   * Atomically set `consumed_at` iff it is still NULL and the token is not revoked
   * (`UPDATE … WHERE consumed_at IS NULL AND revoked_at IS NULL RETURNING id`).
   * Returns false when another request already consumed it (replay / race).
   */
  consumeToken(id: string, at: Date): Promise<boolean>;
  revokeToken(id: string, reason: RevokedReason, at: Date): Promise<void>;
  /** Revokes every unrevoked token in the grant family (codes, access, refresh, sessions). */
  revokeFamily(familyId: string, reason: RevokedReason, at: Date): Promise<number>;
  touchToken(id: string, lastUsedAt: Date, newExpiresAt?: Date): Promise<void>;

  findLatestConsent(userId: string, clientRowId: string): Promise<ConsentRecord | null>;
  insertConsent(consent: ConsentRecord): Promise<void>;

  getUserStatus(userId: string): Promise<'active' | 'disabled' | 'deleted' | null>;
  appendAudit(event: AuditEvent): Promise<void>;
}

/** Fixed-window limiter port (DCR: 10/hour/IP; RS: 120 req/min, 30 writes/min per token). */
export interface RateLimiterPort {
  consume(key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfterS: number }>;
}

export type DcrMode = 'open' | 'admin_approval' | 'disabled';

export interface OAuthServiceConfig {
  /** `CADENCE_PUBLIC_URL`, e.g. `https://cadence.example.home`. Also the AS `issuer`. */
  publicUrl: string;
  /** MCP endpoint path, default `/api/mcp`. */
  resourcePath?: string;
  dcrMode?: DcrMode;
  resourceName?: string;
  resourceDocumentation?: string;
  /** Advertise Client ID Metadata Document support (revision-dependent, 04 §2.1 [U]). */
  clientIdMetadataDocumentSupported?: boolean;
  now?: () => Date;
  /** Random id generator for row ids / family ids (UUIDv7 in production). */
  newId?: () => string;
}

/** Authenticated Resource-Server principal (built into `CommandContext` by the app). */
export interface McpPrincipal {
  userId: string;
  clientId: string;
  clientRowId: string;
  scopes: McpScope[];
  familyId: string;
  tokenId: string;
  expiresAt: Date;
}

export class OAuthError extends Error {
  constructor(
    readonly error:
      | 'invalid_request'
      | 'invalid_client'
      | 'invalid_grant'
      | 'unauthorized_client'
      | 'unsupported_grant_type'
      | 'invalid_scope'
      | 'access_denied'
      | 'unsupported_response_type'
      | 'invalid_redirect_uri'
      | 'invalid_client_metadata'
      | 'invalid_target'
      | 'temporarily_unavailable'
      | 'server_error',
    readonly description: string,
    readonly status: number = 400,
  ) {
    super(description);
    this.name = 'OAuthError';
  }

  toJSON(): { error: string; error_description: string } {
    return { error: this.error, error_description: this.description };
  }
}
