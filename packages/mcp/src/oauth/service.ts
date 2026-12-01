import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  canonicalizeResourceUri,
  isAllowedRedirectUriForRegistration,
  redirectUriMatches,
  type MetadataConfig,
} from './metadata';
import { isSupportedChallengeMethod, isValidCodeChallenge, verifyPkceS256 } from './pkce';
import {
  MCP_SCOPES,
  OAuthError,
  isMcpScope,
  type ConsentRecord,
  type DcrMode,
  type McpPrincipal,
  type McpScope,
  type OAuthClientRecord,
  type OAuthServiceConfig,
  type OAuthStorePort,
  type RateLimiterPort,
  type TokenEndpointAuthMethod,
  type TokenRecord,
  type TokenType,
} from './types';

export const AUTH_CODE_TTL_MS = 60_000;
export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
export const MCP_SESSION_IDLE_MS = 24 * 60 * 60_000;
/** `mt_lifetime_chk`: no token may outlive `created_at + 90 days`. */
export const MAX_TOKEN_LIFETIME_MS = 90 * 24 * 60 * 60_000;
export const DCR_UNUSED_TTL_MS = 24 * 60 * 60_000;
export const DCR_RATE_LIMIT = { limit: 10, windowMs: 60 * 60_000 } as const;

const WRITE_SCOPES: ReadonlySet<McpScope> = new Set(['nutrition:write', 'training:write', 'metrics:write', 'goals:write']);

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function randomToken(prefix = ''): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

function parseScopeString(scope: string | null | undefined): string[] {
  return (scope ?? '').split(/\s+/).filter(Boolean);
}

function withoutOAuthMetaScopes(scopes: readonly string[]): string[] {
  return scopes.filter((scope) => scope !== 'offline_access' && scope !== 'openid');
}

type FormLike = URLSearchParams | Record<string, string | undefined>;
function field(form: FormLike, key: string): string | undefined {
  if (form instanceof URLSearchParams) return form.get(key) ?? undefined;
  const v = form[key];
  return typeof v === 'string' ? v : undefined;
}

// ─────────────────────────────────────────── public result types

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
}

export interface ValidatedAuthorizationRequest {
  client: OAuthClientRecord;
  redirectUri: string;
  scopes: McpScope[];
  state: string | null;
  codeChallenge: string;
  resource: string;
}

/** Data for the consent screen (04 §2.4). No logo is ever fetched or shown. */
export interface ConsentView {
  clientName: string;
  clientNameSelfReported: true;
  clientUri: string | null;
  redirectHost: string;
  requestedScopes: Array<{ scope: McpScope; kind: 'read' | 'write'; defaultChecked: boolean }>;
  riskSummary: string;
}

export type AuthorizeValidation =
  | { ok: true; request: ValidatedAuthorizationRequest; consent: ConsentView; autoApprove: boolean }
  /** `redirectTo` is set only once the client + redirect URI are trusted (never redirect to an unvalidated URI). */
  | { ok: false; error: OAuthError; redirectTo?: string };

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface ClientRegistrationResponse {
  client_id: string;
  client_id_issued_at: number;
  client_secret?: string;
  client_secret_expires_at?: number;
  client_name: string;
  client_uri?: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: TokenEndpointAuthMethod;
  scope?: string;
}

export type BearerAuthResult =
  | { ok: true; principal: McpPrincipal }
  | { ok: false; status: 401; wwwAuthenticate: string; error: 'invalid_request' | 'invalid_token' };

export type SessionCheck = { ok: true } | { ok: false; status: 404 };

export interface OAuthServiceDeps {
  store: OAuthStorePort;
  rateLimiter?: RateLimiterPort;
  /** Resolves `https://` Client ID Metadata Documents through the Strict Public egress profile (04 §2.4). */
  resolveClientMetadataDocument?: (clientId: string) => Promise<OAuthClientRecord | null>;
  allowedCustomRedirectSchemes?: readonly string[];
}

/**
 * OAuth 2.1 Authorization Server + Resource Server protocol logic (04 §2) over injected ports.
 * Framework-agnostic: HTTP adapters live in `http-handler.ts`, the consent UI in `apps/web`.
 */
export class OAuthService {
  readonly issuer: string;
  readonly resource: string;
  readonly resourceMetadataUrl: string;
  private readonly dcrMode: DcrMode;
  private readonly metadataCfg: MetadataConfig;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(
    cfg: OAuthServiceConfig,
    private readonly deps: OAuthServiceDeps,
  ) {
    const issuer = canonicalizeResourceUri(cfg.publicUrl);
    if (!issuer) throw new Error(`Invalid CADENCE_PUBLIC_URL: ${cfg.publicUrl}`);
    const resource = canonicalizeResourceUri(issuer + (cfg.resourcePath ?? '/api/mcp'));
    if (!resource) throw new Error('Invalid MCP resource path');
    this.issuer = issuer;
    this.resource = resource;
    this.resourceMetadataUrl = `${issuer}/.well-known/oauth-protected-resource`;
    this.dcrMode = cfg.dcrMode ?? 'open';
    this.now = cfg.now ?? (() => new Date());
    this.newId = cfg.newId ?? randomUUID;
    this.metadataCfg = {
      issuer,
      resource,
      resourceName: cfg.resourceName ?? 'Cadence (self-hosted)',
      ...(cfg.resourceDocumentation ? { resourceDocumentation: cfg.resourceDocumentation } : {}),
      clientIdMetadataDocumentSupported: cfg.clientIdMetadataDocumentSupported ?? false,
    };
  }

  protectedResourceMetadata(): Record<string, unknown> {
    return buildProtectedResourceMetadata(this.metadataCfg);
  }

  authorizationServerMetadata(): Record<string, unknown> {
    return buildAuthorizationServerMetadata(this.metadataCfg);
  }

  // ─────────────────────────────────────────── WWW-Authenticate helpers (04 §2.3)

  wwwAuthenticate(opts: { error?: 'invalid_token' | 'invalid_request'; description?: string; scope?: string } = {}): string {
    const parts = [`resource_metadata="${this.resourceMetadataUrl}"`, `scope="${opts.scope ?? MCP_SCOPES.join(' ')}"`];
    if (opts.error) parts.unshift(`error="${opts.error}"`);
    if (opts.description) parts.push(`error_description="${opts.description.replace(/"/g, "'")}"`);
    return `Bearer ${parts.join(', ')}`;
  }

  insufficientScopeChallenge(neededScopes: readonly string[]): string {
    return `Bearer error="insufficient_scope", scope="${neededScopes.join(' ')}", resource_metadata="${this.resourceMetadataUrl}"`;
  }

  // ─────────────────────────────────────────── DCR (RFC 7591)

  async registerClient(body: unknown, ctx: { ipKey?: string } = {}): Promise<ClientRegistrationResponse> {
    if (this.dcrMode === 'disabled') throw new OAuthError('invalid_request', 'Dynamic client registration is disabled', 403);
    if (this.deps.rateLimiter && ctx.ipKey) {
      const rl = await this.deps.rateLimiter.consume(`dcr:${ctx.ipKey}`, DCR_RATE_LIMIT.limit, DCR_RATE_LIMIT.windowMs);
      if (!rl.allowed) throw new OAuthError('temporarily_unavailable', `Too many registrations; retry in ${rl.retryAfterS}s`, 429);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new OAuthError('invalid_client_metadata', 'Registration body must be a JSON object');
    }
    const b = body as Record<string, unknown>;

    const redirectUris = b.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length < 1 || redirectUris.length > 10) {
      throw new OAuthError('invalid_redirect_uri', 'redirect_uris must contain 1–10 URIs');
    }
    for (const u of redirectUris) {
      if (typeof u !== 'string' || u.length > 2048 || !isAllowedRedirectUriForRegistration(u, this.deps.allowedCustomRedirectSchemes)) {
        throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https:// or loopback http://127.0.0.1 / http://[::1] URIs');
      }
    }

    const method = (b.token_endpoint_auth_method ?? 'none') as TokenEndpointAuthMethod;
    if (!['none', 'client_secret_basic', 'client_secret_post'].includes(method)) {
      throw new OAuthError('invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
    }
    const grantTypes = (b.grant_types ?? ['authorization_code', 'refresh_token']) as unknown;
    if (
      !Array.isArray(grantTypes) ||
      !grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token') ||
      !grantTypes.includes('authorization_code')
    ) {
      throw new OAuthError('invalid_client_metadata', 'grant_types must be a subset of {authorization_code, refresh_token} including authorization_code');
    }
    const responseTypes = (b.response_types ?? ['code']) as unknown;
    if (!Array.isArray(responseTypes) || responseTypes.length !== 1 || responseTypes[0] !== 'code') {
      throw new OAuthError('invalid_client_metadata', 'response_types must be ["code"]');
    }
    const scopes = withoutOAuthMetaScopes(parseScopeString(typeof b.scope === 'string' ? b.scope : undefined));
    if (!scopes.every(isMcpScope)) throw new OAuthError('invalid_client_metadata', 'Unknown scope requested');

    const rawName = typeof b.client_name === 'string' ? b.client_name.trim() : '';
    const clientName = (rawName || 'Unnamed MCP client').slice(0, 100);
    let clientUri: string | null = null;
    if (b.client_uri !== undefined) {
      if (typeof b.client_uri !== 'string' || !/^https?:\/\//i.test(b.client_uri) || b.client_uri.length > 2048) {
        throw new OAuthError('invalid_client_metadata', 'client_uri must be an http(s) URL');
      }
      clientUri = b.client_uri;
    }
    // logo_uri is retained as an opaque string only: never fetched, never rendered (M-06).
    const logoUri = typeof b.logo_uri === 'string' ? b.logo_uri.slice(0, 2048) : null;

    const now = this.now();
    const clientId = randomToken('cad_cl_');
    const secret = method === 'none' ? undefined : randomToken('cad_cs_');
    const record: OAuthClientRecord = {
      id: this.newId(),
      clientId,
      registrationType: 'dynamic',
      clientName,
      clientUri,
      logoUri,
      redirectUris: redirectUris as string[],
      grantTypes: grantTypes as OAuthClientRecord['grantTypes'],
      tokenEndpointAuthMethod: method,
      clientSecretHash: secret ? hashToken(secret) : null,
      requestedScopes: scopes,
      // admin_approval: held (disabled) until an admin approves it in multi_user mode.
      status: this.dcrMode === 'admin_approval' ? 'disabled' : 'active',
      expiresAt: new Date(now.getTime() + DCR_UNUSED_TTL_MS),
      createdAt: now,
    };
    await this.deps.store.insertClient(record);
    await this.deps.store.appendAudit({ action: 'mcp.client_registered', outcome: 'success', clientRowId: record.id, at: now });
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(now.getTime() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: clientName,
      ...(clientUri ? { client_uri: clientUri } : {}),
      redirect_uris: record.redirectUris,
      grant_types: record.grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: method,
      ...(scopes.length ? { scope: scopes.join(' ') } : {}),
    };
  }

  private async findClient(clientId: string): Promise<OAuthClientRecord | null> {
    const c = await this.deps.store.findClientByClientId(clientId);
    if (c) return c;
    if (clientId.startsWith('https://') && this.deps.resolveClientMetadataDocument) {
      return this.deps.resolveClientMetadataDocument(clientId);
    }
    return null;
  }

  private isClientUsable(c: OAuthClientRecord): boolean {
    if (c.status !== 'active') return false;
    return !(c.expiresAt && c.expiresAt.getTime() <= this.now().getTime());
  }

  // ─────────────────────────────────────────── /oauth/authorize

  async validateAuthorizationRequest(params: AuthorizeParams, ctx: { userId?: string } = {}): Promise<AuthorizeValidation> {
    if (!params.client_id) return { ok: false, error: new OAuthError('invalid_request', 'client_id is required') };
    const client = await this.findClient(params.client_id);
    if (!client || !this.isClientUsable(client)) {
      return { ok: false, error: new OAuthError('invalid_client', 'Unknown, disabled or expired client', 401) };
    }
    const redirectUri = params.redirect_uri;
    if (!redirectUri || !client.redirectUris.some((r) => redirectUriMatches(r, redirectUri))) {
      // Never redirect to an unregistered URI.
      return { ok: false, error: new OAuthError('invalid_redirect_uri', 'redirect_uri does not match a registered URI') };
    }
    const fail = (e: OAuthError): AuthorizeValidation => ({
      ok: false,
      error: e,
      redirectTo: this.redirectWith(redirectUri, { error: e.error, error_description: e.description, state: params.state }),
    });
    if (params.response_type !== 'code') return fail(new OAuthError('unsupported_response_type', 'Only response_type=code is supported'));
    if (!isSupportedChallengeMethod(params.code_challenge_method)) {
      return fail(new OAuthError('invalid_request', 'PKCE code_challenge_method must be S256 (plain is not supported)'));
    }
    if (!isValidCodeChallenge(params.code_challenge)) return fail(new OAuthError('invalid_request', 'Invalid code_challenge'));
    const resource = this.canonicalMcpResource(params.resource);
    if (resource === null) return fail(new OAuthError('invalid_target', 'resource does not identify this MCP server'));

    const rawScopes = parseScopeString(params.scope);
    const explicitScopes = withoutOAuthMetaScopes(rawScopes);
    // A request with only OAuth meta-scopes has no explicit MCP scopes.
    const useClientScopes = params.scope === undefined || (rawScopes.length > 0 && explicitScopes.length === 0);
    const implicitScopes = useClientScopes && client.requestedScopes.length === 0;
    const requested = implicitScopes ? MCP_SCOPES : useClientScopes ? client.requestedScopes : explicitScopes;
    if (requested.length === 0 || !requested.every(isMcpScope)) return fail(new OAuthError('invalid_scope', 'Unknown or empty scope'));
    const scopes = [...new Set(requested)];

    const request: ValidatedAuthorizationRequest = {
      client,
      redirectUri,
      scopes,
      state: params.state ?? null,
      codeChallenge: params.code_challenge,
      resource,
    };
    const autoApprove = ctx.userId ? await this.priorConsentCovers(ctx.userId, request) : false;
    return { ok: true, request, consent: this.consentView(request, implicitScopes), autoApprove };
  }

  private canonicalMcpResource(input: string | undefined): string | null {
    const target = canonicalizeResourceUri(input ?? this.resource);
    return target === this.resource || target === this.issuer ? this.resource : null;
  }

  private consentView(req: ValidatedAuthorizationRequest, implicitScopes: boolean): ConsentView {
    return {
      clientName: req.client.clientName,
      clientNameSelfReported: true,
      clientUri: req.client.clientUri,
      redirectHost: new URL(req.redirectUri).host,
      requestedScopes: req.scopes.map((s) => ({
        scope: s,
        kind: WRITE_SCOPES.has(s) ? 'write' : 'read',
        defaultChecked: !implicitScopes || !WRITE_SCOPES.has(s),
      })),
      riskSummary: 'Tidemark records app activity and asks for your approval before applying goal changes or high-risk deletions.',
    };
  }

  /**
   * Prior consent covers the request only for the SAME client, the SAME redirect URI (loopback
   * ephemeral-port changes are RFC 8252-equivalent), and a scope set ⊆ previously granted scopes.
   */
  private async priorConsentCovers(userId: string, req: ValidatedAuthorizationRequest): Promise<boolean> {
    const prior = await this.deps.store.findLatestConsent(userId, req.client.id);
    if (!prior || prior.decision !== 'granted' || prior.clientRowId !== req.client.id) return false;
    if (!redirectUriMatches(prior.redirectUri, req.redirectUri)) return false;
    return req.scopes.every((s) => prior.scopes.includes(s));
  }

  /**
   * Completes `/oauth/authorize` for the signed-in user. `decision: 'auto'` re-checks prior consent
   * server-side (never trusts the caller). Returns the redirect URL carrying `code` or `error`.
   */
  async decideAuthorization(input: {
    request: ValidatedAuthorizationRequest;
    userId: string;
    decision: 'approve' | 'deny' | 'auto';
    grantedScopes?: readonly string[];
  }): Promise<{ redirectTo: string }> {
    const { request, userId } = input;
    const now = this.now();
    if (input.decision === 'deny') {
      await this.deps.store.insertConsent({
        id: this.newId(),
        userId,
        clientRowId: request.client.id,
        redirectUri: request.redirectUri,
        scopes: request.scopes,
        decision: 'denied',
        createdAt: now,
      });
      await this.deps.store.appendAudit({ action: 'mcp.consent_denied', outcome: 'denied', userId, clientRowId: request.client.id, at: now });
      return { redirectTo: this.redirectWith(request.redirectUri, { error: 'access_denied', state: request.state ?? undefined }) };
    }
    if ((await this.deps.store.getUserStatus(userId)) !== 'active') {
      return { redirectTo: this.redirectWith(request.redirectUri, { error: 'access_denied', state: request.state ?? undefined }) };
    }

    let scopes: McpScope[];
    let consentId: string | null = null;
    if (input.decision === 'auto') {
      if (!(await this.priorConsentCovers(userId, request))) throw new OAuthError('access_denied', 'Consent required', 403);
      const prior = await this.deps.store.findLatestConsent(userId, request.client.id);
      consentId = prior?.id ?? null;
      scopes = request.scopes;
    } else {
      // Tokens carry the INTERSECTION of requested and granted scopes.
      const granted = new Set(input.grantedScopes ?? request.scopes);
      scopes = request.scopes.filter((s) => granted.has(s));
      if (scopes.length === 0) {
        return { redirectTo: this.redirectWith(request.redirectUri, { error: 'access_denied', state: request.state ?? undefined }) };
      }
      const consent: ConsentRecord = {
        id: this.newId(),
        userId,
        clientRowId: request.client.id,
        redirectUri: request.redirectUri,
        scopes,
        decision: 'granted',
        createdAt: now,
      };
      await this.deps.store.insertConsent(consent);
      await this.deps.store.markClientConsented(request.client.id);
      await this.deps.store.appendAudit({
        action: 'mcp.consent_granted',
        outcome: 'success',
        userId,
        clientRowId: request.client.id,
        details: { scopes },
        at: now,
      });
      consentId = consent.id;
    }

    const code = randomToken();
    await this.deps.store.insertToken(
      this.tokenRecord({
        userId,
        clientRowId: request.client.id,
        tokenType: 'authorization_code',
        hash: hashToken(code),
        familyId: this.newId(),
        parentId: null,
        scopes,
        ttlMs: AUTH_CODE_TTL_MS,
        codeChallenge: request.codeChallenge,
        redirectUri: request.redirectUri,
        consentRecordId: consentId,
      }),
    );
    return {
      redirectTo: this.redirectWith(request.redirectUri, { code, state: request.state ?? undefined, iss: this.issuer }),
    };
  }

  private redirectWith(redirectUri: string, params: Record<string, string | undefined>): string {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
    return u.toString();
  }

  private tokenRecord(t: {
    userId: string;
    clientRowId: string;
    tokenType: TokenType;
    hash: string;
    familyId: string;
    parentId: string | null;
    scopes: McpScope[];
    ttlMs: number;
    codeChallenge?: string;
    redirectUri?: string;
    consentRecordId?: string | null;
    sessionProtocolVersion?: string | null;
  }): TokenRecord {
    const now = this.now();
    return {
      id: this.newId(),
      userId: t.userId,
      clientRowId: t.clientRowId,
      tokenType: t.tokenType,
      tokenHash: t.hash,
      familyId: t.familyId,
      parentId: t.parentId,
      scopes: t.scopes,
      resource: this.resource,
      codeChallenge: t.codeChallenge ?? null,
      codeChallengeMethod: t.codeChallenge ? 'S256' : null,
      redirectUri: t.redirectUri ?? null,
      consentRecordId: t.consentRecordId ?? null,
      sessionProtocolVersion: t.sessionProtocolVersion ?? null,
      expiresAt: new Date(now.getTime() + Math.min(t.ttlMs, MAX_TOKEN_LIFETIME_MS)),
      consumedAt: null,
      revokedAt: null,
      revokedReason: null,
      lastUsedAt: null,
      createdAt: now,
    };
  }

  // ─────────────────────────────────────────── client authentication at /oauth/token, /oauth/revoke

  private async authenticateClient(form: FormLike, authorizationHeader?: string | null): Promise<OAuthClientRecord> {
    let headerId: string | undefined;
    let headerSecret: string | undefined;
    if (authorizationHeader && /^basic\s+/i.test(authorizationHeader)) {
      try {
        const decoded = Buffer.from(authorizationHeader.replace(/^basic\s+/i, ''), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx < 0) throw new Error('malformed');
        headerId = decodeURIComponent(decoded.slice(0, idx));
        headerSecret = decodeURIComponent(decoded.slice(idx + 1));
      } catch {
        throw new OAuthError('invalid_client', 'Malformed Basic client authentication', 401);
      }
    }
    const bodyId = field(form, 'client_id');
    const bodySecret = field(form, 'client_secret');
    if (headerId && bodyId && headerId !== bodyId) throw new OAuthError('invalid_client', 'client_id mismatch', 401);
    const clientId = headerId ?? bodyId;
    if (!clientId) throw new OAuthError('invalid_client', 'Client authentication required', 401);
    const client = await this.findClient(clientId);
    if (!client || client.status !== 'active') throw new OAuthError('invalid_client', 'Unknown or disabled client', 401);

    const presented =
      client.tokenEndpointAuthMethod === 'client_secret_basic'
        ? headerSecret
        : client.tokenEndpointAuthMethod === 'client_secret_post'
          ? bodySecret
          : undefined;
    if (client.tokenEndpointAuthMethod === 'none') {
      if (headerSecret || bodySecret) throw new OAuthError('invalid_client', 'Public clients must not send a secret', 401);
      return client;
    }
    if (!presented || !client.clientSecretHash || !safeEqualHex(hashToken(presented), client.clientSecretHash)) {
      throw new OAuthError('invalid_client', 'Client authentication failed', 401);
    }
    return client;
  }

  // ─────────────────────────────────────────── /oauth/token

  async exchangeToken(form: FormLike, authorizationHeader?: string | null): Promise<TokenResponse> {
    const grantType = field(form, 'grant_type');
    if (grantType === 'authorization_code') return this.exchangeAuthorizationCode(form, authorizationHeader);
    if (grantType === 'refresh_token') return this.exchangeRefreshToken(form, authorizationHeader);
    throw new OAuthError('unsupported_grant_type', 'Only authorization_code and refresh_token are supported');
  }

  private async replayDetected(token: TokenRecord, action: 'mcp.code_replay' | 'mcp.refresh_reuse'): Promise<never> {
    const now = this.now();
    const revoked = await this.deps.store.revokeFamily(token.familyId, 'reuse_detected', now);
    await this.deps.store.appendAudit({
      action,
      outcome: 'denied',
      userId: token.userId,
      clientRowId: token.clientRowId,
      familyId: token.familyId,
      details: { revoked_tokens: revoked },
      at: now,
    });
    throw new OAuthError('invalid_grant', action === 'mcp.code_replay' ? 'Authorization code already used' : 'Refresh token reuse detected');
  }

  private async exchangeAuthorizationCode(form: FormLike, authorizationHeader?: string | null): Promise<TokenResponse> {
    const client = await this.authenticateClient(form, authorizationHeader);
    const code = field(form, 'code');
    if (!code) throw new OAuthError('invalid_request', 'code is required');
    const rec = await this.deps.store.findTokenByHash(hashToken(code));
    if (!rec || rec.tokenType !== 'authorization_code') throw new OAuthError('invalid_grant', 'Invalid authorization code');

    // Single use: any second presentation revokes the whole grant family.
    if (rec.consumedAt !== null || rec.revokedAt !== null) return this.replayDetected(rec, 'mcp.code_replay');
    const now = this.now();
    if (!(await this.deps.store.consumeToken(rec.id, now))) return this.replayDetected(rec, 'mcp.code_replay');

    if (rec.clientRowId !== client.id) {
      await this.deps.store.revokeFamily(rec.familyId, 'reuse_detected', now);
      throw new OAuthError('invalid_grant', 'Code was issued to another client');
    }
    if (rec.expiresAt.getTime() <= now.getTime()) throw new OAuthError('invalid_grant', 'Authorization code expired');
    if (field(form, 'redirect_uri') !== rec.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri mismatch');
    const resource = this.canonicalMcpResource(field(form, 'resource'));
    if (resource === null || resource !== rec.resource) {
      throw new OAuthError('invalid_target', 'resource does not match the authorization request');
    }
    if (!rec.codeChallenge || !verifyPkceS256(field(form, 'code_verifier'), rec.codeChallenge)) {
      throw new OAuthError('invalid_grant', 'PKCE verification failed');
    }
    if ((await this.deps.store.getUserStatus(rec.userId)) !== 'active') throw new OAuthError('invalid_grant', 'User is not active');
    return this.issueTokenPair(rec, rec.scopes, 'mcp.token_issued');
  }

  private async exchangeRefreshToken(form: FormLike, authorizationHeader?: string | null): Promise<TokenResponse> {
    const client = await this.authenticateClient(form, authorizationHeader);
    const presented = field(form, 'refresh_token');
    if (!presented) throw new OAuthError('invalid_request', 'refresh_token is required');
    const rec = await this.deps.store.findTokenByHash(hashToken(presented));
    if (!rec || rec.tokenType !== 'refresh') throw new OAuthError('invalid_grant', 'Invalid refresh token');
    if (rec.clientRowId !== client.id) throw new OAuthError('invalid_grant', 'Refresh token was issued to another client');

    // Rotation with reuse detection: a consumed (rotated) refresh token presented again revokes the family.
    if (rec.consumedAt !== null) return this.replayDetected(rec, 'mcp.refresh_reuse');
    if (rec.revokedAt !== null) throw new OAuthError('invalid_grant', 'Refresh token revoked');
    const now = this.now();
    if (rec.expiresAt.getTime() <= now.getTime()) throw new OAuthError('invalid_grant', 'Refresh token expired');

    // Validate request parameters BEFORE consuming, so a malformed request cannot burn a valid token.
    const resource = this.canonicalMcpResource(field(form, 'resource'));
    if (resource === null || resource !== rec.resource) {
      throw new OAuthError('invalid_target', 'resource does not match the original grant');
    }
    const requested = field(form, 'scope');
    let scopes = rec.scopes;
    if (requested !== undefined) {
      const narrowed = parseScopeString(requested);
      if (narrowed.length === 0 || !narrowed.every((s) => isMcpScope(s) && rec.scopes.includes(s))) {
        throw new OAuthError('invalid_scope', 'Requested scope exceeds the original grant');
      }
      scopes = narrowed as McpScope[];
    }
    if ((await this.deps.store.getUserStatus(rec.userId)) !== 'active') throw new OAuthError('invalid_grant', 'User is not active');
    if (!(await this.deps.store.consumeToken(rec.id, now))) return this.replayDetected(rec, 'mcp.refresh_reuse');
    return this.issueTokenPair(rec, scopes, 'mcp.token_refreshed');
  }

  private async issueTokenPair(parent: TokenRecord, scopes: McpScope[], action: 'mcp.token_issued' | 'mcp.token_refreshed'): Promise<TokenResponse> {
    const access = randomToken('cad_at_');
    const refresh = randomToken('cad_rt_');
    const base = { userId: parent.userId, clientRowId: parent.clientRowId, familyId: parent.familyId, parentId: parent.id, scopes };
    await this.deps.store.insertToken(
      this.tokenRecord({ ...base, tokenType: 'access', hash: hashToken(access), ttlMs: ACCESS_TOKEN_TTL_MS, consentRecordId: parent.consentRecordId }),
    );
    await this.deps.store.insertToken(
      this.tokenRecord({ ...base, tokenType: 'refresh', hash: hashToken(refresh), ttlMs: REFRESH_TOKEN_TTL_MS, consentRecordId: parent.consentRecordId }),
    );
    await this.deps.store.appendAudit({
      action,
      outcome: 'success',
      userId: parent.userId,
      clientRowId: parent.clientRowId,
      familyId: parent.familyId,
      at: this.now(),
    });
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_MS / 1000, refresh_token: refresh, scope: scopes.join(' ') };
  }

  // ─────────────────────────────────────────── /oauth/revoke (RFC 7009)

  /** Always succeeds for unknown tokens (RFC 7009 §2.2); client authentication failures throw 401. */
  async revoke(form: FormLike, authorizationHeader?: string | null): Promise<void> {
    const client = await this.authenticateClient(form, authorizationHeader);
    const token = field(form, 'token');
    if (!token) throw new OAuthError('invalid_request', 'token is required');
    const rec = await this.deps.store.findTokenByHash(hashToken(token));
    if (!rec || rec.clientRowId !== client.id || rec.revokedAt) return;
    const now = this.now();
    if (rec.tokenType === 'refresh') await this.deps.store.revokeFamily(rec.familyId, 'user_revoked', now);
    else await this.deps.store.revokeToken(rec.id, 'user_revoked', now);
    await this.deps.store.appendAudit({
      action: 'mcp.token_revoked',
      outcome: 'success',
      userId: rec.userId,
      clientRowId: rec.clientRowId,
      familyId: rec.familyId,
      at: now,
    });
  }

  // ─────────────────────────────────────────── Resource Server (04 §2.3)

  async authenticateBearer(authorizationHeader: string | null | undefined): Promise<BearerAuthResult> {
    if (!authorizationHeader || !/^bearer\s+\S+$/i.test(authorizationHeader.trim())) {
      return { ok: false, status: 401, error: 'invalid_request', wwwAuthenticate: this.wwwAuthenticate() };
    }
    const invalid = (description: string): BearerAuthResult => ({
      ok: false,
      status: 401,
      error: 'invalid_token',
      wwwAuthenticate: this.wwwAuthenticate({ error: 'invalid_token', description }),
    });
    const token = authorizationHeader.trim().replace(/^bearer\s+/i, '');
    const rec = await this.deps.store.findTokenByHash(hashToken(token));
    const now = this.now();
    if (!rec || rec.tokenType !== 'access') return invalid('Unknown token');
    if (rec.revokedAt) return invalid('Token revoked');
    if (rec.expiresAt.getTime() <= now.getTime()) return invalid('Token expired');
    // RFC 8707 audience binding: byte-exact after normalisation.
    if (rec.resource !== this.resource) return invalid('Token audience does not match this resource');
    const client = await this.deps.store.findClientById(rec.clientRowId);
    if (!client || client.status !== 'active') return invalid('Client disabled');
    if ((await this.deps.store.getUserStatus(rec.userId)) !== 'active') return invalid('User not active');
    return {
      ok: true,
      principal: {
        userId: rec.userId,
        clientId: client.clientId,
        clientRowId: rec.clientRowId,
        scopes: rec.scopes.filter((s) => (MCP_SCOPES as readonly string[]).includes(s)),
        familyId: rec.familyId,
        tokenId: rec.id,
        expiresAt: rec.expiresAt,
      },
    };
  }

  // ─────────────────────────────────────────── MCP session binding (04 §2.3 step 5, 03 §3.7)

  async createMcpSession(principal: McpPrincipal, sessionId: string, protocolVersion?: string | null): Promise<void> {
    await this.deps.store.insertToken(
      this.tokenRecord({
        userId: principal.userId,
        clientRowId: principal.clientRowId,
        tokenType: 'mcp_session',
        hash: hashToken(sessionId),
        familyId: principal.familyId,
        parentId: principal.tokenId,
        scopes: principal.scopes.length ? principal.scopes : ['nutrition:read'],
        ttlMs: MCP_SESSION_IDLE_MS,
        sessionProtocolVersion: protocolVersion ?? null,
      }),
    );
    await this.deps.store.appendAudit({
      action: 'mcp.session_created',
      outcome: 'success',
      userId: principal.userId,
      clientRowId: principal.clientRowId,
      familyId: principal.familyId,
      at: this.now(),
    });
  }

  /**
   * Session must belong to the same `(user_id, client_id)` and grant family as the bearer token.
   * Any mismatch → 404 (client re-initialises) + `mcp.session_mismatch` audit. On success the idle
   * expiry slides to `LEAST(now + 24 h, created_at + 90 d)`.
   */
  async validateMcpSession(principal: McpPrincipal, sessionId: string): Promise<SessionCheck> {
    const rec = await this.deps.store.findTokenByHash(hashToken(sessionId));
    const now = this.now();
    const valid =
      rec !== null &&
      rec.tokenType === 'mcp_session' &&
      rec.revokedAt === null &&
      rec.expiresAt.getTime() > now.getTime() &&
      rec.userId === principal.userId &&
      rec.clientRowId === principal.clientRowId &&
      rec.familyId === principal.familyId;
    if (!valid) {
      await this.deps.store.appendAudit({
        action: 'mcp.session_mismatch',
        outcome: 'denied',
        userId: principal.userId,
        clientRowId: principal.clientRowId,
        details: { reason: rec ? 'binding_mismatch_or_expired' : 'unknown_session' },
        at: now,
      });
      return { ok: false, status: 404 };
    }
    const clamp = Math.min(now.getTime() + MCP_SESSION_IDLE_MS, rec.createdAt.getTime() + MAX_TOKEN_LIFETIME_MS);
    await this.deps.store.touchToken(rec.id, now, new Date(clamp));
    return { ok: true };
  }

  async terminateMcpSession(principal: McpPrincipal, sessionId: string): Promise<SessionCheck> {
    const check = await this.validateMcpSession(principal, sessionId);
    if (!check.ok) return check;
    const rec = await this.deps.store.findTokenByHash(hashToken(sessionId));
    if (rec) await this.deps.store.revokeToken(rec.id, 'user_revoked', this.now());
    await this.deps.store.appendAudit({
      action: 'mcp.session_terminated',
      outcome: 'success',
      userId: principal.userId,
      clientRowId: principal.clientRowId,
      at: this.now(),
    });
    return { ok: true };
  }
}

/** Scope helper shared by the RS and the tool layer. */
export function hasScopes(granted: readonly string[], required: { allOf?: readonly string[]; anyOf?: readonly string[] }): boolean {
  if (required.allOf && !required.allOf.every((s) => granted.includes(s))) return false;
  if (required.anyOf && required.anyOf.length > 0 && !required.anyOf.some((s) => granted.includes(s))) return false;
  return true;
}
