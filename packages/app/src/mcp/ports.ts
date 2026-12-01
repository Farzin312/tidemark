/**
 * PostgreSQL adapters for the `@cadence/mcp` ports.
 *
 * - `PgOAuthStore`: `mcp_oauth_clients` (instance-global), `mcp_tokens` and `consent_records`, accessed only through
 *   `withSystemTransaction` (bearer lookup happens before a user is known). Hashes cross the port as hex and are stored
 *   as 32-byte `bytea`; plaintext tokens and client secrets never reach this layer.
 * - `McpToolExecutor`: the 24-tool executor shared with the in-app agent, bound to an MCP principal (scopes, client row).
 */
import { identityRepo, type ScopedDb, type SystemTx } from '@cadence/db';
import type {
  AuditEvent,
  ConsentRecord,
  McpScope,
  McpToolExecutorPort,
  OAuthClientRecord,
  OAuthStorePort,
  RevokedReason,
  TokenRecord,
  ToolErrorCode,
  ToolExecutionOutcome,
  ToolExecutionRequest,
} from '@cadence/mcp';
import type { ActorContext, AppDeps } from '../core';
import { runTool } from '../services/tools';

const hexToBytes = (hex: string): Buffer => Buffer.from(hex, 'hex');
const bytesToHex = (b: Buffer | null): string | null => (b ? b.toString('hex') : null);

interface ClientRow {
  id: string;
  client_id: string;
  registration_type: OAuthClientRecord['registrationType'];
  client_name: string;
  client_uri: string | null;
  logo_uri: string | null;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: OAuthClientRecord['tokenEndpointAuthMethod'];
  client_secret_hash: Buffer | null;
  requested_scopes: string[];
  status: OAuthClientRecord['status'];
  expires_at: Date | null;
  created_at: Date;
}

interface TokenRow {
  id: string;
  user_id: string;
  client_id: string;
  token_type: TokenRecord['tokenType'];
  token_hash: Buffer;
  family_id: string;
  parent_id: string | null;
  scopes: string[];
  resource: string;
  code_challenge: string | null;
  code_challenge_method: string | null;
  redirect_uri: string | null;
  consent_record_id: string | null;
  session_protocol_version: string | null;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
  revoked_reason: RevokedReason | null;
  last_used_at: Date | null;
  created_at: Date;
}

function toClient(r: ClientRow): OAuthClientRecord {
  return {
    id: r.id,
    clientId: r.client_id,
    registrationType: r.registration_type,
    clientName: r.client_name,
    clientUri: r.client_uri,
    logoUri: r.logo_uri,
    redirectUris: r.redirect_uris,
    grantTypes: r.grant_types.filter((g): g is 'authorization_code' | 'refresh_token' => g === 'authorization_code' || g === 'refresh_token'),
    tokenEndpointAuthMethod: r.token_endpoint_auth_method,
    clientSecretHash: bytesToHex(r.client_secret_hash),
    requestedScopes: r.requested_scopes as McpScope[],
    status: r.status,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  };
}

function toToken(r: TokenRow): TokenRecord {
  return {
    id: r.id,
    userId: r.user_id,
    clientRowId: r.client_id,
    tokenType: r.token_type,
    tokenHash: r.token_hash.toString('hex'),
    familyId: r.family_id,
    parentId: r.parent_id,
    scopes: r.scopes as McpScope[],
    resource: r.resource,
    codeChallenge: r.code_challenge,
    codeChallengeMethod: r.code_challenge_method === 'S256' ? 'S256' : null,
    redirectUri: r.redirect_uri,
    consentRecordId: r.consent_record_id,
    sessionProtocolVersion: r.session_protocol_version,
    expiresAt: r.expires_at,
    consumedAt: r.consumed_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    lastUsedAt: r.last_used_at,
    createdAt: r.created_at,
  };
}

const CLIENT_COLS = `id, client_id, registration_type, client_name, client_uri, logo_uri, redirect_uris, grant_types,
  token_endpoint_auth_method, client_secret_hash, requested_scopes, status, expires_at, created_at`;

export class PgOAuthStore implements OAuthStorePort {
  constructor(private readonly db: ScopedDb) {}

  private sys<T>(fn: (tx: SystemTx) => Promise<T>): Promise<T> {
    return this.db.withSystemTransaction(fn);
  }

  async insertClient(c: OAuthClientRecord): Promise<void> {
    await this.sys((tx) =>
      tx.query(
        `INSERT INTO mcp_oauth_clients (id, client_id, registration_type, client_name, client_uri, logo_uri, redirect_uris, grant_types,
           token_endpoint_auth_method, client_secret_hash, requested_scopes, status, expires_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          c.id,
          c.clientId,
          c.registrationType,
          c.clientName.slice(0, 100),
          c.clientUri,
          c.logoUri,
          c.redirectUris,
          c.grantTypes,
          c.tokenEndpointAuthMethod,
          c.clientSecretHash ? hexToBytes(c.clientSecretHash) : null,
          c.requestedScopes,
          c.status,
          c.expiresAt,
          c.createdAt,
        ],
      ),
    );
  }

  async findClientByClientId(clientId: string): Promise<OAuthClientRecord | null> {
    const { rows } = await this.sys((tx) => tx.query<ClientRow>(`SELECT ${CLIENT_COLS} FROM mcp_oauth_clients WHERE client_id = $1`, [clientId]));
    return rows[0] ? toClient(rows[0]) : null;
  }

  async findClientById(id: string): Promise<OAuthClientRecord | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const { rows } = await this.sys((tx) => tx.query<ClientRow>(`SELECT ${CLIENT_COLS} FROM mcp_oauth_clients WHERE id = $1`, [id]));
    return rows[0] ? toClient(rows[0]) : null;
  }

  async markClientConsented(id: string): Promise<void> {
    await this.sys((tx) => tx.query(`UPDATE mcp_oauth_clients SET expires_at = NULL, last_used_at = now() WHERE id = $1`, [id]));
  }

  async insertToken(t: TokenRecord): Promise<void> {
    await this.sys((tx) =>
      tx.query(
        `INSERT INTO mcp_tokens (id, user_id, client_id, token_type, token_hash, family_id, parent_id, scopes, resource, code_challenge,
           code_challenge_method, redirect_uri, consent_record_id, session_protocol_version, expires_at, consumed_at, revoked_at,
           revoked_reason, last_used_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [
          t.id,
          t.userId,
          t.clientRowId,
          t.tokenType,
          hexToBytes(t.tokenHash),
          t.familyId,
          t.parentId,
          t.scopes,
          t.resource,
          t.codeChallenge,
          t.codeChallengeMethod,
          t.redirectUri,
          t.consentRecordId,
          t.sessionProtocolVersion,
          t.expiresAt,
          t.consumedAt,
          t.revokedAt,
          t.revokedReason,
          t.lastUsedAt,
          t.createdAt,
        ],
      ),
    );
  }

  async findTokenByHash(tokenHash: string): Promise<TokenRecord | null> {
    if (!/^[0-9a-f]{64}$/i.test(tokenHash)) return null;
    const { rows } = await this.sys((tx) => tx.query<TokenRow>(`SELECT * FROM mcp_tokens WHERE token_hash = $1`, [hexToBytes(tokenHash)]));
    return rows[0] ? toToken(rows[0]) : null;
  }

  async consumeToken(id: string, at: Date): Promise<boolean> {
    const r = await this.sys((tx) => tx.query(`UPDATE mcp_tokens SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL RETURNING id`, [id, at]));
    return (r.rowCount ?? 0) === 1;
  }

  async revokeToken(id: string, reason: RevokedReason, at: Date): Promise<void> {
    await this.sys((tx) => tx.query(`UPDATE mcp_tokens SET revoked_at = $3, revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL`, [id, reason, at]));
  }

  async revokeFamily(familyId: string, reason: RevokedReason, at: Date): Promise<number> {
    const r = await this.sys((tx) => tx.query(`UPDATE mcp_tokens SET revoked_at = $3, revoked_reason = $2 WHERE family_id = $1 AND revoked_at IS NULL`, [familyId, reason, at]));
    return r.rowCount ?? 0;
  }

  async touchToken(id: string, lastUsedAt: Date, newExpiresAt?: Date): Promise<void> {
    await this.sys(async (tx) => {
      const r = await tx.query<{ client_id: string }>(
        `UPDATE mcp_tokens SET last_used_at = $2, expires_at = coalesce($3, expires_at) WHERE id = $1 RETURNING client_id`,
        [id, lastUsedAt, newExpiresAt ?? null],
      );
      const clientId = r.rows[0]?.client_id;
      if (clientId) await tx.query(`UPDATE mcp_oauth_clients SET last_used_at = $2 WHERE id = $1`, [clientId, lastUsedAt]);
    });
  }

  async findLatestConsent(userId: string, clientRowId: string): Promise<ConsentRecord | null> {
    const { rows } = await this.sys((tx) =>
      tx.query<{ id: string; user_id: string; subject_id: string; scopes: string[]; decision: string; details_json: { redirect_uri?: string }; created_at: Date }>(
        `SELECT id, user_id, subject_id, scopes, decision, details_json, created_at FROM consent_records
          WHERE user_id = $1 AND consent_type = 'mcp_client_authorization' AND subject_type = 'mcp_oauth_client' AND subject_id = $2
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [userId, clientRowId],
      ),
    );
    const r = rows[0];
    if (!r) return null;
    // A user-side revocation ("revoked") reads as no standing grant.
    if (r.decision !== 'granted' && r.decision !== 'denied') return null;
    return {
      id: r.id,
      userId: r.user_id,
      clientRowId: r.subject_id,
      redirectUri: r.details_json.redirect_uri ?? '',
      scopes: r.scopes as McpScope[],
      decision: r.decision,
      createdAt: r.created_at,
    };
  }

  async insertConsent(c: ConsentRecord): Promise<void> {
    await this.sys((tx) =>
      tx.query(
        `INSERT INTO consent_records (id, user_id, consent_type, subject_type, subject_id, decision, scopes, policy_version, details_json, source_channel, created_at)
         VALUES ($1, $2, 'mcp_client_authorization', 'mcp_oauth_client', $3, $4, $5, 'mcp-consent@1', $6::jsonb, 'mcp_consent_screen', $7)`,
        [c.id, c.userId, c.clientRowId, c.decision, c.scopes, JSON.stringify({ redirect_uri: c.redirectUri }), c.createdAt],
      ),
    );
  }

  async getUserStatus(userId: string): Promise<'active' | 'disabled' | 'deleted' | null> {
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
    const { rows } = await this.sys((tx) => tx.query<{ status: string }>(`SELECT status FROM users WHERE id = $1`, [userId]));
    const s = rows[0]?.status;
    if (s === undefined) return 'deleted';
    return s === 'active' ? 'active' : 'disabled';
  }

  async appendAudit(e: AuditEvent): Promise<void> {
    await this.sys((tx) =>
      identityRepo.appendSystemAudit(tx, e.userId ?? null, {
        actorType: e.userId ? 'mcp_client' : 'system',
        actorRef: e.clientRowId ?? null,
        action: e.action,
        outcome: e.outcome,
        entityType: e.clientRowId ? 'mcp_oauth_client' : null,
        entityId: e.clientRowId ?? null,
        mcpClientId: e.clientRowId ?? null,
        metadata: { ...(e.familyId ? { family_id: e.familyId } : {}), ...(e.details ?? {}) },
      }),
    );
  }
}

// ─────────────────────────────────────────── tool executor

const MCP_ERROR_CODES = new Set<ToolErrorCode>([
  'UNAUTHENTICATED',
  'INSUFFICIENT_SCOPE',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'AMBIGUOUS_INPUT',
  'UNIT_CONVERSION_UNAVAILABLE',
  'STATE_MISMATCH',
  'PREVIEW_EXPIRED',
  'PREVIEW_MISMATCH',
  'CONFIRMATION_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_IN_PROGRESS',
  'REVISION_CONFLICT',
  'CONFLICT_ACTIVE_WORKOUT',
  'SESSION_NOT_OPEN',
  'POLICY_DENIED',
  'RATE_LIMITED',
  'SOURCE_UNAVAILABLE',
  'UNDO_NOT_AVAILABLE',
  'INTERNAL',
]);

/** App error codes outside the MCP vocabulary map onto the closest public code; the original stays in details. */
export function toMcpErrorCode(code: string): ToolErrorCode {
  if (MCP_ERROR_CODES.has(code as ToolErrorCode)) return code as ToolErrorCode;
  if (code === 'GOAL_FLOOR_VIOLATION' || code === 'FORBIDDEN') return 'POLICY_DENIED';
  if (code === 'CONFLICT') return 'STATE_MISMATCH';
  if (code === 'UNAUTHORIZED') return 'UNAUTHENTICATED';
  if (code === 'INTERNAL_ERROR') return 'INTERNAL';
  return 'VALIDATION_FAILED';
}

export class McpToolExecutor implements McpToolExecutorPort {
  constructor(private readonly deps: AppDeps) {}

  async execute(req: ToolExecutionRequest): Promise<ToolExecutionOutcome> {
    const ctx: ActorContext = {
      userId: req.principal.userId,
      actor: 'mcp_client',
      channel: 'mcp',
      mcpClientRowId: req.principal.clientRowId,
      requestId: String(req.requestId),
    };
    const r = await runTool(this.deps, ctx, req.toolName, req.args, { channel: 'mcp', scopes: req.principal.scopes, autoExecuteTier1: true });
    if (!r.ok) {
      const code = toMcpErrorCode(r.error.code);
      return {
        ok: false,
        error: {
          code,
          message: r.error.message,
          retryable: r.error.retryable,
          ...(r.error.retry_after_s !== undefined ? { retry_after_s: r.error.retry_after_s } : {}),
          ...(r.error.details || code !== r.error.code ? { details: { ...(r.error.details ?? {}), ...(code !== r.error.code ? { app_code: r.error.code } : {}) } } : {}),
        },
      };
    }
    const structuredContent: Record<string, unknown> = { ...r.data };
    if (r.status === 'awaiting_confirmation' || r.status === 'proposal_created') structuredContent.status = r.data.status ?? r.status;
    if (r.untrusted) structuredContent.contains_untrusted_content = true;
    return { ok: true, structuredContent, summary: `${req.toolName}: ${r.status}` };
  }
}
