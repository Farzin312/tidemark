/** MCP OAuth repositories: mcp_oauth_clients (instance-level registry) and mcp_tokens (hashed, rotating families). */
import type { SystemTx, UserTx } from '../scoped-db';
import type { McpOAuthClientRow, McpTokenRow } from './types';

// ─────────────────────────────────────────── clients (system scope: DCR / CIMD happen before a user is known)

export async function registerClient(
  tx: SystemTx,
  c: {
    clientId: string;
    registrationType: McpOAuthClientRow['registration_type'];
    clientName: string;
    redirectUris: string[];
    clientUri?: string | null;
    logoUri?: string | null;
    softwareId?: string | null;
    softwareVersion?: string | null;
    grantTypes?: string[];
    tokenEndpointAuthMethod?: McpOAuthClientRow['token_endpoint_auth_method'];
    clientSecretHash?: Buffer | null;
    requestedScopes?: string[];
    registrationIpHash?: Buffer | null;
    expiresAt?: Date | null;
  },
): Promise<McpOAuthClientRow> {
  const { rows } = await tx.query<McpOAuthClientRow>(
    `INSERT INTO mcp_oauth_clients (client_id, registration_type, client_name, client_uri, logo_uri, software_id, software_version,
       redirect_uris, grant_types, token_endpoint_auth_method, client_secret_hash, requested_scopes, registration_ip_hash, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::text[], ARRAY['authorization_code','refresh_token']),$10,$11,$12,$13,$14) RETURNING *`,
    [
      c.clientId, c.registrationType, c.clientName, c.clientUri ?? null, c.logoUri ?? null, c.softwareId ?? null, c.softwareVersion ?? null,
      c.redirectUris, c.grantTypes ?? null, c.tokenEndpointAuthMethod ?? 'none', c.clientSecretHash ?? null, c.requestedScopes ?? [],
      c.registrationIpHash ?? null, c.expiresAt ?? null,
    ],
  );
  return rows[0]!;
}

export async function getClientByClientId(tx: SystemTx | UserTx, clientId: string): Promise<McpOAuthClientRow | null> {
  const { rows } = await tx.query<McpOAuthClientRow>('SELECT * FROM mcp_oauth_clients WHERE client_id = $1', [clientId]);
  return rows[0] ?? null;
}

export async function getClientById(tx: SystemTx | UserTx, id: string): Promise<McpOAuthClientRow | null> {
  const { rows } = await tx.query<McpOAuthClientRow>('SELECT * FROM mcp_oauth_clients WHERE id = $1', [id]);
  return rows[0] ?? null;
}

/** Clients the user has authorised (at least one non-revoked token), with scopes + last use. */
export async function listAuthorizedClients(
  tx: UserTx,
): Promise<{ client: McpOAuthClientRow; scopes: string[]; last_used_at: Date | null; active_tokens: number }[]> {
  const { rows } = await tx.query<McpOAuthClientRow & { granted_scopes: string[]; token_last_used: Date | null; active_tokens: number }>(
    `SELECT c.*, t.granted_scopes, t.token_last_used, t.active_tokens
       FROM mcp_oauth_clients c
       JOIN LATERAL (
         SELECT array_agg(DISTINCT s ORDER BY s) AS granted_scopes, max(tk.last_used_at) AS token_last_used,
                count(DISTINCT tk.id)::int AS active_tokens
           FROM mcp_tokens tk CROSS JOIN LATERAL unnest(tk.scopes) AS s
          WHERE tk.client_id = c.id AND tk.user_id = $1 AND tk.revoked_at IS NULL AND tk.expires_at > now()
            AND tk.token_type IN ('access','refresh')
       ) t ON t.active_tokens > 0
      ORDER BY c.client_name`,
    [tx.userId],
  );
  return rows.map(({ granted_scopes, token_last_used, active_tokens, ...client }) => ({
    client: client as McpOAuthClientRow,
    scopes: granted_scopes,
    last_used_at: token_last_used,
    active_tokens,
  }));
}

// ─────────────────────────────────────────── tokens

export interface TokenInsert {
  clientId: string;
  tokenType: McpTokenRow['token_type'];
  tokenHash: Buffer;
  familyId: string;
  parentId?: string | null;
  scopes: string[];
  resource: string;
  expiresAt: Date;
  codeChallenge?: string | null;
  codeChallengeMethod?: 'S256' | null;
  redirectUri?: string | null;
  consentRecordId?: string | null;
  sessionProtocolVersion?: string | null;
}

export async function insertToken(tx: UserTx, t: TokenInsert): Promise<McpTokenRow> {
  const { rows } = await tx.query<McpTokenRow>(
    `INSERT INTO mcp_tokens (user_id, client_id, token_type, token_hash, family_id, parent_id, scopes, resource, expires_at,
       code_challenge, code_challenge_method, redirect_uri, consent_record_id, session_protocol_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [
      tx.userId, t.clientId, t.tokenType, t.tokenHash, t.familyId, t.parentId ?? null, t.scopes, t.resource, t.expiresAt,
      t.codeChallenge ?? null, t.codeChallengeMethod ?? null, t.redirectUri ?? null, t.consentRecordId ?? null,
      t.sessionProtocolVersion ?? null,
    ],
  );
  return rows[0]!;
}

/** Bearer lookup (system scope: the user is unknown until the hash resolves). Locks the row for consume/rotate. */
export async function findTokenByHash(tx: SystemTx, tokenHash: Buffer, opts: { forUpdate?: boolean } = {}): Promise<McpTokenRow | null> {
  const { rows } = await tx.query<McpTokenRow>(
    `SELECT * FROM mcp_tokens WHERE token_hash = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function consumeToken(tx: SystemTx, id: string): Promise<boolean> {
  const res = await tx.query('UPDATE mcp_tokens SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL', [id]);
  return (res.rowCount ?? 0) > 0;
}

export async function touchToken(tx: SystemTx, id: string): Promise<void> {
  await tx.query(`UPDATE mcp_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`, [id]);
}

/** Revoke a whole family (refresh reuse detection, user revoke). */
export async function revokeFamily(tx: SystemTx | UserTx, familyId: string, reason: NonNullable<McpTokenRow['revoked_reason']>): Promise<number> {
  const res = await tx.query(
    'UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = $2 WHERE family_id = $1 AND revoked_at IS NULL',
    [familyId, reason],
  );
  return res.rowCount ?? 0;
}

/** Revoke all of the user's tokens for a client ("Disconnect" in Settings → Connected apps). */
export async function revokeClientForUser(tx: UserTx, clientUuid: string, reason: NonNullable<McpTokenRow['revoked_reason']> = 'user_revoked'): Promise<number> {
  const res = await tx.query(
    'UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = $3 WHERE user_id = $1 AND client_id = $2 AND revoked_at IS NULL',
    [tx.userId, clientUuid, reason],
  );
  return res.rowCount ?? 0;
}

/** Password change / sign-out-everywhere. */
export async function revokeAllTokensForUser(tx: UserTx, reason: NonNullable<McpTokenRow['revoked_reason']> = 'password_change'): Promise<number> {
  const res = await tx.query('UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL', [
    tx.userId,
    reason,
  ]);
  return res.rowCount ?? 0;
}

export async function pruneExpiredTokens(tx: SystemTx, olderThanDays = 30): Promise<number> {
  const res = await tx.query(`DELETE FROM mcp_tokens WHERE expires_at < now() - make_interval(days => $1)`, [olderThanDays]);
  return res.rowCount ?? 0;
}
