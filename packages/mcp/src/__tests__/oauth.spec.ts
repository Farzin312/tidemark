import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CADENCE_TOOL_CATALOG,
  DEFAULT_MCP_INSTRUCTIONS,
  InMemoryOAuthStore,
  InMemoryRateLimiter,
  MCP_SCOPES,
  OAuthError,
  OAuthService,
  canonicalizeResourceUri,
  computeS256Challenge,
  createMcpHttpHandler,
  createOAuthRoutes,
  hashToken,
  redirectUriMatches,
  buildMcpInstructions,
  mcpResourceDocumentationUrl,
  webPath,
  webUrl,
  type McpToolExecutorPort,
  type ToolExecutionRequest,
} from '../index';

const PUBLIC_URL = 'https://cadence.example.home';
const RESOURCE = 'https://cadence.example.home/api/mcp';
const LOOPBACK = 'http://127.0.0.1:53111/callback';

let store: InMemoryOAuthStore;
let oauth: OAuthService;

beforeEach(() => {
  store = new InMemoryOAuthStore();
  store.userStatus.set('user-a', 'active');
  store.userStatus.set('user-b', 'active');
  oauth = new OAuthService({ publicUrl: PUBLIC_URL }, { store, rateLimiter: new InMemoryRateLimiter() });
});

const verifier = () => randomBytes(32).toString('base64url'); // 43 chars

async function registerClient(redirectUris: string[] = [LOOPBACK], extra: Record<string, unknown> = {}) {
  return oauth.registerClient({ client_name: 'Test Host', redirect_uris: redirectUris, token_endpoint_auth_method: 'none', ...extra }, { ipKey: 'ip-1' });
}

async function authorizeCode(opts: {
  userId: string;
  clientId: string;
  codeVerifier: string;
  redirectUri?: string;
  scope?: string;
  grantedScopes?: string[];
}): Promise<string> {
  const v = await oauth.validateAuthorizationRequest(
    {
      response_type: 'code',
      client_id: opts.clientId,
      redirect_uri: opts.redirectUri ?? LOOPBACK,
      scope: opts.scope ?? 'nutrition:read nutrition:write',
      state: 'st-1',
      code_challenge: computeS256Challenge(opts.codeVerifier),
      code_challenge_method: 'S256',
      resource: RESOURCE,
    },
    { userId: opts.userId },
  );
  if (!v.ok) throw v.error;
  const { redirectTo } = await oauth.decideAuthorization({
    request: v.request,
    userId: opts.userId,
    decision: 'approve',
    ...(opts.grantedScopes ? { grantedScopes: opts.grantedScopes } : {}),
  });
  const u = new URL(redirectTo);
  expect(u.searchParams.get('state')).toBe('st-1');
  expect(u.searchParams.get('iss')).toBe(PUBLIC_URL);
  return u.searchParams.get('code')!;
}

function codeForm(clientId: string, code: string, codeVerifier: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: codeVerifier,
    redirect_uri: LOOPBACK,
    resource: RESOURCE,
    ...extra,
  });
}

async function issueTokens(userId: string, scope = 'nutrition:read nutrition:write') {
  const client = await registerClient();
  const cv = verifier();
  const code = await authorizeCode({ userId, clientId: client.client_id, codeVerifier: cv, scope });
  const tokens = await oauth.exchangeToken(codeForm(client.client_id, code, cv));
  return { client, tokens, code, cv };
}

// ─────────────────────────────────────────── metadata

describe('discovery metadata (RFC 9728 / RFC 8414)', () => {
  it('publishes PRM and AS metadata with S256 only and the three token auth methods', () => {
    const prm = oauth.protectedResourceMetadata();
    expect(prm).toMatchObject({ resource: RESOURCE, authorization_servers: [PUBLIC_URL], bearer_methods_supported: ['header'] });
    const as = oauth.authorizationServerMetadata();
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.token_endpoint_auth_methods_supported).toEqual(['none', 'client_secret_basic', 'client_secret_post']);
    expect(as.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(as.registration_endpoint).toBe(`${PUBLIC_URL}/oauth/register`);
    expect(as.revocation_endpoint).toBe(`${PUBLIC_URL}/oauth/revoke`);
  });

  it('publishes resource_documentation derived from the canonical public URL', () => {
    expect(oauth.protectedResourceMetadata()).not.toHaveProperty('resource_documentation');
    const documentation = mcpResourceDocumentationUrl('HTTPS://Cadence.Example.Home:443/');
    expect(documentation).toBe(`${PUBLIC_URL}/settings#apps`);
    const documented = new OAuthService({ publicUrl: PUBLIC_URL, resourceDocumentation: documentation! }, { store, rateLimiter: new InMemoryRateLimiter() });
    expect(documented.protectedResourceMetadata()).toMatchObject({ resource: RESOURCE, resource_documentation: `${PUBLIC_URL}/settings#apps` });
    // Never derived from credentials-bearing or non-http(s) URLs.
    expect(mcpResourceDocumentationUrl('https://user:pw@cadence.example.home')).toBeUndefined();
    expect(mcpResourceDocumentationUrl('javascript:alert(1)')).toBeUndefined();
  });

  it('builds canonical web deep links and instructions without leaking query data', () => {
    expect(webPath('nutrition', { date: '2026-12-01' })).toBe('/nutrition?date=2026-12-01');
    expect(webPath('nutrition', { date: '2026-12-01&token=x' })).toBe('/nutrition');
    expect(webUrl(`${PUBLIC_URL}/`, 'training')).toBe(`${PUBLIC_URL}/training`);
    expect(webUrl(null, 'settings_apps')).toBe('/settings#apps');
    const instructions = buildMcpInstructions(PUBLIC_URL);
    for (const route of ['/nutrition?date=YYYY-MM-DD', '/training', '/goals', '/progress', '/activity', '/settings#apps']) {
      expect(instructions).toContain(`${PUBLIC_URL}${route}`);
      expect(DEFAULT_MCP_INSTRUCTIONS).toContain(route);
    }
    expect(instructions).toContain(`The Tidemark web app is ${PUBLIC_URL}.`);
    expect(buildMcpInstructions('https://user:secret@cadence.example.home')).not.toContain('secret');
    for (const text of [DEFAULT_MCP_INSTRUCTIONS, instructions]) {
      expect(text).toContain('match_quality');
      expect(text).toContain('light does not make tuna a Light + Fit Greek yogurt');
      expect(text).toContain('Never create a custom food with foods_manage until the user confirms it');
      expect(text).toContain('action defer with defer_days');
      expect(text).toContain('AMBIGUOUS_INPUT');
    }
  });

  it('canonicalises resource URIs (case, default port, trailing slash)', () => {
    expect(canonicalizeResourceUri('HTTPS://Cadence.Example.Home:443/api/mcp/')).toBe(RESOURCE);
    expect(canonicalizeResourceUri('https://cadence.example.home/api/mcp?x=1')).toBeNull();
  });
});

// ─────────────────────────────────────────── PKCE

describe('PKCE', () => {
  it('rejects code_challenge_method=plain unconditionally (and a missing method)', async () => {
    const client = await registerClient();
    for (const method of ['plain', undefined]) {
      const v = await oauth.validateAuthorizationRequest({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: LOOPBACK,
        scope: 'nutrition:read',
        code_challenge: 'a'.repeat(43),
        ...(method ? { code_challenge_method: method } : {}),
        resource: RESOURCE,
      });
      expect(v.ok).toBe(false);
      if (!v.ok) {
        expect(v.error.error).toBe('invalid_request');
        expect(v.error.description).toMatch(/S256/);
        expect(new URL(v.redirectTo!).searchParams.get('error')).toBe('invalid_request');
      }
    }
  });

  it('rejects a wrong code_verifier at the token endpoint', async () => {
    const client = await registerClient();
    const cv = verifier();
    const code = await authorizeCode({ userId: 'user-a', clientId: client.client_id, codeVerifier: cv });
    await expect(oauth.exchangeToken(codeForm(client.client_id, code, verifier()))).rejects.toMatchObject({ error: 'invalid_grant' });
  });
});

// ─────────────────────────────────────────── RFC 8707 audience

describe('RFC 8707 resource / audience binding', () => {
  it('rejects an explicit wrong resource and defaults omitted authorize and token resources', async () => {
    const client = await registerClient();
    const base = {
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: LOOPBACK,
      scope: 'nutrition:read',
      code_challenge: computeS256Challenge(verifier()),
      code_challenge_method: 'S256',
    };
    const wrong = await oauth.validateAuthorizationRequest({ ...base, resource: 'https://evil.example/api/mcp' });
    expect(!wrong.ok && wrong.error.error).toBe('invalid_target');
    const other = await oauth.validateAuthorizationRequest({ ...base, resource: 'https://cadence.example.home/api/other' });
    expect(!other.ok && other.error.error).toBe('invalid_target');
    const missing = await oauth.validateAuthorizationRequest(base);
    expect(missing.ok && missing.request.resource).toBe(RESOURCE);
    const cv = verifier();
    const code = await authorizeCode({ userId: 'user-a', clientId: client.client_id, codeVerifier: cv });
    const form = codeForm(client.client_id, code, cv);
    form.delete('resource');
    expect((await oauth.exchangeToken(form)).access_token).toBeTruthy();
  });

  it('binds the issuer resource alias to the MCP endpoint through authorize, exchange and refresh', async () => {
    const client = await registerClient();
    const cv = verifier();
    const result = await oauth.validateAuthorizationRequest({
      response_type: 'code', client_id: client.client_id, redirect_uri: LOOPBACK,
      code_challenge_method: 'S256', code_challenge: computeS256Challenge(cv), resource: PUBLIC_URL + '/',
    });
    if (!result.ok) throw result.error;
    expect(result.request.resource).toBe(RESOURCE);
    const { redirectTo } = await oauth.decideAuthorization({ request: result.request, userId: 'user-a', decision: 'approve' });
    const code = new URL(redirectTo).searchParams.get('code')!;
    const tokens = await oauth.exchangeToken(codeForm(client.client_id, code, cv, { resource: PUBLIC_URL }));
    const rotated = await oauth.exchangeToken({
      grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token, resource: PUBLIC_URL,
    });
    expect((await oauth.authenticateBearer(`Bearer ${rotated.access_token}`)).ok).toBe(true);
    expect([...store.tokens.values()].map((token) => token.resource)).toEqual(Array(store.tokens.size).fill(RESOURCE));
  });

  it('offers read and write scopes to clients that omit scope, with inferred writes unchecked', async () => {
    const client = await registerClient();
    const result = await oauth.validateAuthorizationRequest({
      response_type: 'code', client_id: client.client_id, redirect_uri: LOOPBACK,
      code_challenge_method: 'S256', code_challenge: computeS256Challenge(verifier()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw result.error;
    expect(result.consent.requestedScopes).toEqual(expect.arrayContaining([
      { scope: 'nutrition:read', kind: 'read', defaultChecked: true },
      { scope: 'nutrition:write', kind: 'write', defaultChecked: false },
      { scope: 'training:write', kind: 'write', defaultChecked: false },
    ]));
  });

  it('rejects a wrong resource at /token', async () => {
    const client = await registerClient();
    const cv = verifier();
    const code = await authorizeCode({ userId: 'user-a', clientId: client.client_id, codeVerifier: cv });
    await expect(
      oauth.exchangeToken(codeForm(client.client_id, code, cv, { resource: 'https://evil.example/api/mcp' })),
    ).rejects.toMatchObject({ error: 'invalid_target' });
  });

  it('the resource server rejects a token whose audience is not this MCP endpoint', async () => {
    const { tokens } = await issueTokens('user-a');
    expect((await oauth.authenticateBearer(`Bearer ${tokens.access_token}`)).ok).toBe(true);
    const rec = [...store.tokens.values()].find((t) => t.tokenHash === hashToken(tokens.access_token))!;
    store.tokens.get(rec.id)!.resource = 'https://other-server.example/api/mcp';
    const res = await oauth.authenticateBearer(`Bearer ${tokens.access_token}`);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(401);
      expect(res.wwwAuthenticate).toContain('error="invalid_token"');
    }
  });
});

// ─────────────────────────────────────────── redirect URIs (RFC 8252 §7.3)

describe('redirect URI validation', () => {
  it('accepts any ephemeral loopback port but rejects a path mismatch', async () => {
    const client = await registerClient([LOOPBACK, 'http://[::1]:4000/cb']);
    const req = (redirect_uri: string) =>
      oauth.validateAuthorizationRequest({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri,
        scope: 'nutrition:read',
        code_challenge: computeS256Challenge(verifier()),
        code_challenge_method: 'S256',
        resource: RESOURCE,
      });
    expect((await req('http://127.0.0.1:61234/callback')).ok).toBe(true);
    expect((await req('http://[::1]:59999/cb')).ok).toBe(true);
    const pathMismatch = await req('http://127.0.0.1:61234/other');
    expect(pathMismatch.ok).toBe(false);
    if (!pathMismatch.ok) {
      expect(pathMismatch.error.error).toBe('invalid_redirect_uri');
      expect(pathMismatch.redirectTo).toBeUndefined(); // never redirect to an unvalidated URI
    }
    expect((await req('http://localhost:61234/callback')).ok).toBe(false);
    expect((await req('http://[::1]:59999/callback')).ok).toBe(false); // host must match too
  });

  it('requires exact matches for https redirect URIs', () => {
    expect(redirectUriMatches('https://app.example/cb', 'https://app.example/cb')).toBe(true);
    expect(redirectUriMatches('https://app.example/cb', 'https://app.example:8443/cb')).toBe(false);
    expect(redirectUriMatches('https://app.example/cb', 'https://app.example/cb?x=1')).toBe(false);
  });

  it('DCR rejects non-https, non-loopback redirect URIs and stores logo_uri without fetching', async () => {
    await expect(registerClient(['http://evil.example/cb'])).rejects.toMatchObject({ error: 'invalid_redirect_uri' });
    await expect(registerClient(['http://localhost:3000/cb'])).rejects.toMatchObject({ error: 'invalid_redirect_uri' });
    await expect(registerClient(['myapp://cb'])).rejects.toMatchObject({ error: 'invalid_redirect_uri' });
    await expect(registerClient([LOOPBACK], { grant_types: ['implicit'] })).rejects.toMatchObject({ error: 'invalid_client_metadata' });
    const ok = await registerClient(['https://app.example/cb'], { logo_uri: 'http://169.254.169.254/logo.svg' });
    expect(ok.client_id).toMatch(/^cad_cl_/);
  });

  it('rate-limits DCR to 10 registrations per hour per IP', async () => {
    for (let i = 0; i < 10; i++) await registerClient();
    await expect(registerClient()).rejects.toMatchObject({ error: 'temporarily_unavailable', status: 429 });
  });
});

// ─────────────────────────────────────────── consent

describe('consent enforcement', () => {
  it('ignores OAuth meta-scopes and pre-checks explicit MCP scopes', async () => {
    const client = await registerClient([LOOPBACK], { scope: 'nutrition:read offline_access openid' });
    expect(client.scope).toBe('nutrition:read');
    const base = {
      response_type: 'code', client_id: client.client_id, redirect_uri: LOOPBACK,
      code_challenge_method: 'S256', code_challenge: computeS256Challenge(verifier()),
    };
    const requested = await oauth.validateAuthorizationRequest({ ...base, scope: [...MCP_SCOPES, 'offline_access', 'openid'].join(' ') });
    if (!requested.ok) throw requested.error;
    expect(requested.request.scopes).toEqual(MCP_SCOPES);
    expect(requested.consent.requestedScopes).toEqual(MCP_SCOPES.map((scope) => ({
      scope, kind: scope.endsWith(':write') ? 'write' : 'read', defaultChecked: true,
    })));
    const flagsOnly = await oauth.validateAuthorizationRequest({ ...base, scope: 'openid offline_access' });
    expect(flagsOnly.ok && flagsOnly.request.scopes).toEqual(['nutrition:read']);
    const flagsOnlyClient = await registerClient([LOOPBACK], { scope: 'offline_access openid' });
    expect(flagsOnlyClient.scope).toBeUndefined();
    const inferred = await oauth.validateAuthorizationRequest({ ...base, client_id: flagsOnlyClient.client_id, scope: 'offline_access openid' });
    if (!inferred.ok) throw inferred.error;
    expect(inferred.consent.requestedScopes.find(({ scope }) => scope === 'goals:write')?.defaultChecked).toBe(false);

    await expect(registerClient([LOOPBACK], { scope: 'offline_access arbitrary' })).rejects.toMatchObject({ error: 'invalid_client_metadata' });
    const unknown = await oauth.validateAuthorizationRequest({ ...base, scope: 'openid arbitrary' });
    expect(!unknown.ok && unknown.error.error).toBe('invalid_scope');
  });

  it('tokens carry the intersection of requested and granted scopes', async () => {
    const client = await registerClient();
    const cv = verifier();
    const code = await authorizeCode({
      userId: 'user-a',
      clientId: client.client_id,
      codeVerifier: cv,
      scope: 'nutrition:read nutrition:write',
      grantedScopes: ['nutrition:read', 'goals:write'],
    });
    const t = await oauth.exchangeToken(codeForm(client.client_id, code, cv));
    expect(t.scope).toBe('nutrition:read');
  });

  it('never auto-approves a broader scope set, a different client, or a different redirect host', async () => {
    const client = await registerClient([LOOPBACK, 'https://app.example/cb']);
    await authorizeCode({ userId: 'user-a', clientId: client.client_id, codeVerifier: verifier(), scope: 'nutrition:read' });
    const check = (clientId: string, scope: string, redirect_uri = LOOPBACK) =>
      oauth.validateAuthorizationRequest(
        {
          response_type: 'code',
          client_id: clientId,
          redirect_uri,
          scope,
          code_challenge: computeS256Challenge(verifier()),
          code_challenge_method: 'S256',
          resource: RESOURCE,
        },
        { userId: 'user-a' },
      );
    const same = await check(client.client_id, 'nutrition:read', 'http://127.0.0.1:60000/callback');
    expect(same.ok && same.autoApprove).toBe(true);
    const broader = await check(client.client_id, 'nutrition:read nutrition:write');
    expect(broader.ok && broader.autoApprove).toBe(false);
    const otherRedirect = await check(client.client_id, 'nutrition:read', 'https://app.example/cb');
    expect(otherRedirect.ok && otherRedirect.autoApprove).toBe(false);
    const other = await registerClient();
    const otherClient = await check(other.client_id, 'nutrition:read');
    expect(otherClient.ok && otherClient.autoApprove).toBe(false);
    // A forged 'auto' decision is re-checked server-side.
    if (broader.ok) {
      await expect(oauth.decideAuthorization({ request: broader.request, userId: 'user-a', decision: 'auto' })).rejects.toBeInstanceOf(OAuthError);
    }
  });
});

// ─────────────────────────────────────────── code replay / refresh reuse

describe('token lifecycle: replay and reuse detection', () => {
  it('authorization-code replay revokes the whole family', async () => {
    const { client, tokens, code, cv } = await issueTokens('user-a');
    expect((await oauth.authenticateBearer(`Bearer ${tokens.access_token}`)).ok).toBe(true);

    await expect(oauth.exchangeToken(codeForm(client.client_id, code, cv))).rejects.toMatchObject({ error: 'invalid_grant' });

    expect((await oauth.authenticateBearer(`Bearer ${tokens.access_token}`)).ok).toBe(false);
    await expect(
      oauth.exchangeToken(new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token })),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
    expect(store.audit.some((e) => e.action === 'mcp.code_replay')).toBe(true);
    const family = [...store.tokens.values()].filter((t) => t.tokenType !== 'authorization_code');
    expect(family.every((t) => t.revokedReason === 'reuse_detected')).toBe(true);
  });

  it('refresh rotation works once; reuse of a rotated refresh token revokes the family', async () => {
    const { client, tokens } = await issueTokens('user-a');
    const refreshForm = (rt: string) => new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: rt, resource: RESOURCE });

    const rotated = await oauth.exchangeToken(refreshForm(tokens.refresh_token));
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect((await oauth.authenticateBearer(`Bearer ${rotated.access_token}`)).ok).toBe(true);

    await expect(oauth.exchangeToken(refreshForm(tokens.refresh_token))).rejects.toMatchObject({ error: 'invalid_grant' });
    expect((await oauth.authenticateBearer(`Bearer ${rotated.access_token}`)).ok).toBe(false);
    await expect(oauth.exchangeToken(refreshForm(rotated.refresh_token))).rejects.toMatchObject({ error: 'invalid_grant' });
    expect(store.audit.some((e) => e.action === 'mcp.refresh_reuse')).toBe(true);
  });

  it('refresh may narrow but never broaden scopes; revocation endpoint revokes the family', async () => {
    const { client, tokens } = await issueTokens('user-a', 'nutrition:read');
    await expect(
      oauth.exchangeToken(
        new URLSearchParams({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token, scope: 'nutrition:write' }),
      ),
    ).rejects.toMatchObject({ error: 'invalid_scope' });
    // The failed (invalid_scope) request did not burn the refresh token.
    const routes = createOAuthRoutes(oauth);
    const res = await routes.revoke(
      new Request(`${PUBLIC_URL}/oauth/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: client.client_id, token: tokens.refresh_token }).toString(),
      }),
    );
    expect(res.status).toBe(200);
    expect((await oauth.authenticateBearer(`Bearer ${tokens.access_token}`)).ok).toBe(false);
  });

  it('confidential clients must authenticate (client_secret_basic)', async () => {
    const reg = await oauth.registerClient({ client_name: 'Conf', redirect_uris: [LOOPBACK], token_endpoint_auth_method: 'client_secret_basic' });
    expect(reg.client_secret).toBeDefined();
    const cv = verifier();
    const code = await authorizeCode({ userId: 'user-a', clientId: reg.client_id, codeVerifier: cv });
    const form = codeForm(reg.client_id, code, cv);
    await expect(oauth.exchangeToken(form, `Basic ${Buffer.from(`${reg.client_id}:wrong`).toString('base64')}`)).rejects.toMatchObject({
      error: 'invalid_client',
      status: 401,
    });
  });
});

// ─────────────────────────────────────────── Resource Server over Streamable HTTP

class RecordingExecutor implements McpToolExecutorPort {
  readonly calls: ToolExecutionRequest[] = [];
  async execute(req: ToolExecutionRequest) {
    this.calls.push(req);
    return { ok: true as const, structuredContent: { results: [], warnings: [] }, summary: '0 results' };
  }
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-host', version: '1.0.0' } },
};

function mcpRequest(token: string | null, body: unknown, sessionId?: string, method = 'POST'): Request {
  return new Request(RESOURCE, {
    method,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('Streamable HTTP resource server', () => {
  let executor: RecordingExecutor;
  let handler: ReturnType<typeof createMcpHttpHandler>;
  beforeEach(() => {
    executor = new RecordingExecutor();
    handler = createMcpHttpHandler({ oauth, executor, enableJsonResponse: true });
  });

  async function initSession(token: string): Promise<string> {
    const res = await handler.handle(mcpRequest(token, INIT));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: { instructions: DEFAULT_MCP_INSTRUCTIONS } });
    const sid = res.headers.get('mcp-session-id');
    expect(sid).toBeTruthy();
    const ack = await handler.handle(mcpRequest(token, { jsonrpc: '2.0', method: 'notifications/initialized' }, sid!));
    expect(ack.status).toBe(202);
    return sid!;
  }

  it('answers 401 with WWW-Authenticate resource_metadata when unauthenticated', async () => {
    const res = await handler.handle(mcpRequest(null, INIT));
    expect(res.status).toBe(401);
    const h = res.headers.get('www-authenticate')!;
    expect(h).toContain(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource"`);
    expect(h).toContain(`scope="${MCP_SCOPES.join(' ')}"`);
    const bad = await handler.handle(mcpRequest('cad_at_bogus', INIT));
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('lists all 24 tools with annotations and executes an in-scope call', async () => {
    const { tokens } = await issueTokens('user-a');
    const sid = await initSession(tokens.access_token);
    const list = await handler.handle(mcpRequest(tokens.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, sid));
    const body = (await list.json()) as { result: { tools: Array<{ name: string; annotations: Record<string, unknown> }> } };
    expect(body.result.tools).toHaveLength(24);
    expect(body.result.tools.map((t) => t.name)).toEqual(CADENCE_TOOL_CATALOG.map((t) => t.name));
    expect(body.result.tools.find((t) => t.name === 'foods_search')!.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    expect(body.result.tools.some((t) => t.name === 'ask_clarification' || t.name === 'present_summary')).toBe(false);

    const call = await handler.handle(
      mcpRequest(tokens.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'foods_search', arguments: { query: 'rice' } } }, sid),
    );
    const callBody = (await call.json()) as { result: { structuredContent: unknown; isError?: boolean } };
    expect(callBody.result.isError).toBeFalsy();
    expect(executor.calls[0]).toMatchObject({ toolName: 'foods_search', baseTier: 0, principal: { userId: 'user-a' } });
    expect(executor.calls[0]!.sessionRef).not.toBe(sid); // raw session id never leaves the transport layer
  });

  it('publishes the training program schema and applies action-specific scopes to calls', async () => {
    const { tokens } = await issueTokens('user-a', 'training:read');
    const sid = await initSession(tokens.access_token);
    const rpc = async (id: number, method: string, params?: object) =>
      handler.handle(mcpRequest(tokens.access_token, { jsonrpc: '2.0', id, method, params }, sid));
    const list = await (await rpc(10, 'tools/list')).json();
    expect(list.result.tools).toContainEqual(expect.objectContaining({
      name: 'training_program_manage',
      inputSchema: expect.objectContaining({ type: 'object', required: ['action'] }),
    }));
    const program = list.result.tools.find((t: { name: string }) => t.name === 'training_program_manage');
    expect(program.inputSchema.properties.action.enum).toEqual(expect.arrayContaining(['advance', 'defer']));
    expect(program.inputSchema.properties).toHaveProperty('defer_days');
    expect(program.inputSchema.properties).toHaveProperty('anchor_date');
    const planned = JSON.stringify(program.inputSchema.properties.days);
    for (const field of ['optional', 'alternatives', 'is_unilateral', 'progression_rule', 'is_deload', 'resolution_mode']) expect(planned).toContain(`"${field}"`);
    for (const tool of list.result.tools as { name: string; description: string; inputSchema: Record<string, unknown> }[]) {
      const json = JSON.stringify(tool.inputSchema);
      expect(json).not.toContain('"$schema"');
      expect('oneOf' in tool.inputSchema && 'properties' in tool.inputSchema).toBe(false);
    }
    const search = list.result.tools.find((t: { name: string }) => t.name === 'foods_search');
    expect(search.description).toContain('generic_fallback');
    expect(search.description).toContain('external_candidates');
    const call = await (await rpc(11, 'tools/call', { name: 'training_program_manage', arguments: { action: 'list' } })).json();
    expect(call.result.isError).toBeFalsy();
    expect(executor.calls[0]).toMatchObject({ toolName: 'training_program_manage', baseTier: 0 });

    const denied = await rpc(12, 'tools/call', { name: 'training_program_manage', arguments: { action: 'install_preset', preset_id: 'upper_lower_4' } });
    expect(denied.status).toBe(403);
    expect(denied.headers.get('www-authenticate')).toContain('scope="training:write"');
  });

  it('allows the new read actions with read scopes and challenges for writes', async () => {
    const { tokens } = await issueTokens('user-a', 'nutrition:read training:read');
    const sid = await initSession(tokens.access_token);
    const invoke = (name: string, args: object) => handler.handle(mcpRequest(tokens.access_token, {
      jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name, arguments: args },
    }, sid));
    const id = '0193f1b0-7c2e-7aa1-9e51-3c6d2f0a1b11';
    for (const [name, read, write, scope] of [
      ['foods_manage', { action: 'list_custom' }, { action: 'archive', food_id: id }, 'nutrition'],
      ['recipes_manage', { action: 'list' }, { action: 'archive', recipe_id: id }, 'nutrition'],
      ['exercises_manage', { action: 'get', exercise_id: id }, { action: 'update', exercise_id: id, name: 'New name' }, 'training'],
    ] as const) {
      const result = await (await invoke(name, read)).json();
      expect(result.result.isError).toBeFalsy();
      expect(executor.calls.at(-1)).toMatchObject({ toolName: name, baseTier: 0 });
      const denied = await invoke(name, write);
      expect(denied.status).toBe(403);
      expect(denied.headers.get('www-authenticate')).toContain(`scope="${scope}:write"`);
    }
    await expect((await invoke('workouts_query', { action: 'active' })).json()).resolves.toHaveProperty('result.structuredContent');
    expect(executor.calls.at(-1)).toMatchObject({ toolName: 'workouts_query', baseTier: 0 });
  });

  it('missing scope returns 403 insufficient_scope with a step-up challenge', async () => {
    const { tokens } = await issueTokens('user-a', 'nutrition:read');
    const sid = await initSession(tokens.access_token);
    const res = await handler.handle(
      mcpRequest(
        tokens.access_token,
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'meals_commit_log', arguments: { preview_token: `pv_${'a'.repeat(32)}`, idempotency_key: 'k'.repeat(16) } },
        },
        sid,
      ),
    );
    expect(res.status).toBe(403);
    const h = res.headers.get('www-authenticate')!;
    expect(h).toContain('error="insufficient_scope"');
    expect(h).toContain('scope="nutrition:write"');
    expect(h).toContain('resource_metadata=');
    expect(executor.calls).toHaveLength(0);
  });

  it('cross-user Mcp-Session-Id swap returns 404 (and so does a cross-client swap)', async () => {
    const a = await issueTokens('user-a');
    const b = await issueTokens('user-b');
    const sidA = await initSession(a.tokens.access_token);

    const swapped = await handler.handle(mcpRequest(b.tokens.access_token, { jsonrpc: '2.0', id: 5, method: 'tools/list' }, sidA));
    expect(swapped.status).toBe(404);
    expect(store.audit.some((e) => e.action === 'mcp.session_mismatch' && e.userId === 'user-b')).toBe(true);

    // Same user, different client → also 404.
    const a2 = await issueTokens('user-a');
    const crossClient = await handler.handle(mcpRequest(a2.tokens.access_token, { jsonrpc: '2.0', id: 6, method: 'tools/list' }, sidA));
    expect(crossClient.status).toBe(404);

    // Rightful owner still works.
    const own = await handler.handle(mcpRequest(a.tokens.access_token, { jsonrpc: '2.0', id: 7, method: 'tools/list' }, sidA));
    expect(own.status).toBe(200);
  });

  it('session survives refresh rotation (same family), clamps lifetime to 90 days, and DELETE terminates it', async () => {
    const a = await issueTokens('user-a');
    const sid = await initSession(a.tokens.access_token);
    const rotated = await oauth.exchangeToken(
      new URLSearchParams({ grant_type: 'refresh_token', client_id: a.client.client_id, refresh_token: a.tokens.refresh_token }),
    );
    const ok = await handler.handle(mcpRequest(rotated.access_token, { jsonrpc: '2.0', id: 8, method: 'tools/list' }, sid));
    expect(ok.status).toBe(200);

    const session = [...store.tokens.values()].find((t) => t.tokenHash === hashToken(sid))!;
    expect(session.tokenType).toBe('mcp_session');
    expect(session.expiresAt.getTime() - session.createdAt.getTime()).toBeLessThanOrEqual(90 * 24 * 3600_000);

    const del = await handler.handle(mcpRequest(rotated.access_token, undefined, sid, 'DELETE'));
    expect(del.status).toBe(200);
    const after = await handler.handle(mcpRequest(rotated.access_token, { jsonrpc: '2.0', id: 9, method: 'tools/list' }, sid));
    expect(after.status).toBe(404);
  });

  it('rejects foreign Origin headers and unsupported protocol versions', async () => {
    const { tokens } = await issueTokens('user-a');
    const evil = mcpRequest(tokens.access_token, INIT);
    const withOrigin = new Request(evil, { headers: { ...Object.fromEntries(evil.headers), origin: 'https://evil.example' } });
    expect((await handler.handle(withOrigin)).status).toBe(403);
    const badVersion = new Request(RESOURCE, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '1999-01-01',
      },
      body: JSON.stringify(INIT),
    });
    expect((await handler.handle(badVersion)).status).toBe(400);
  });
});
