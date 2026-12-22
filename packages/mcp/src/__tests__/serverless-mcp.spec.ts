import { beforeEach, expect, it, vi } from 'vitest';
import {
  computeS256Challenge, createMcpHttpHandler, createOAuthRoutes, InMemoryOAuthStore, OAuthService,
  type McpToolExecutorPort,
} from '../index';

const origin = 'https://fitness.example';
const resource = origin + '/api/mcp';
const redirect = 'https://client.example/callback';
const chatgpt = 'https://chatgpt.com';
const verifier = 'v'.repeat(43);
const execute = vi.fn<McpToolExecutorPort['execute']>();
let oauth: OAuthService;

beforeEach(() => {
  const store = new InMemoryOAuthStore();
  store.userStatus.set('user-a', 'active');
  store.userStatus.set('user-b', 'active');
  oauth = new OAuthService({ publicUrl: origin }, { store });
  execute.mockReset().mockResolvedValue({ ok: true, structuredContent: { found: true } });
});

const handler = (options: Partial<Parameters<typeof createMcpHttpHandler>[0]> = {}) =>
  createMcpHttpHandler({ oauth, executor: { execute }, enableJsonResponse: true, allowedOrigins: [chatgpt, 'https://claude.ai'], ...options });

async function tokenFor(userId: string) {
  const client = await oauth.registerClient({ client_name: 'Test client', redirect_uris: [redirect] });
  const authorization = await oauth.validateAuthorizationRequest({
    client_id: client.client_id, redirect_uri: redirect, response_type: 'code',
    code_challenge: computeS256Challenge(verifier), code_challenge_method: 'S256',
    resource, scope: 'nutrition:read',
  });
  if (!authorization.ok) throw authorization.error;
  const { redirectTo } = await oauth.decideAuthorization({ request: authorization.request, userId, decision: 'approve' });
  return (await oauth.exchangeToken({
    grant_type: 'authorization_code', client_id: client.client_id, code: new URL(redirectTo).searchParams.get('code')!,
    code_verifier: verifier, redirect_uri: redirect, resource,
  })).access_token;
}

function request(token: string, method: string, sessionId?: string, body?: object, clientOrigin = chatgpt) {
  const headers = new Headers({
    authorization: `Bearer ${token}`, origin: clientOrigin, 'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  });
  if (sessionId) {
    headers.set('mcp-session-id', sessionId);
    headers.set('mcp-protocol-version', '2025-06-18');
  }
  return new Request(resource, { method, headers, ...(body ? { body: JSON.stringify({ jsonrpc: '2.0', ...body }) } : {}) });
}

async function initialized(token: string) {
  const warm = handler();
  const response = await warm.handle(request(token, 'POST', undefined, {
    id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } },
  }));
  expect(response.status).toBe(200);
  const sessionId = response.headers.get('mcp-session-id');
  expect(sessionId).toBeTruthy();
  expectCors(response);
  expect(warm.sessionCount()).toBe(1);
  return { warm, sessionId: sessionId! };
}

const list = { id: 2, method: 'tools/list' };
const call = { id: 3, method: 'tools/call', params: { name: 'foods_search', arguments: { query: 'rice' } } };

function expectCors(response: Response, allowedOrigin = chatgpt) {
  expect(response.headers.get('access-control-allow-origin')).toBe(allowedOrigin);
  expect(response.headers.get('vary')).toBe('Origin');
  expect(response.headers.get('access-control-expose-headers')).toBe('Mcp-Session-Id, WWW-Authenticate');
}

it.each([
  ['/api/mcp', 'GET, POST, DELETE, OPTIONS'],
  ['/oauth/register', 'POST, OPTIONS'],
  ['/oauth/token', 'POST, OPTIONS'],
  ['/oauth/revoke', 'POST, OPTIONS'],
] as const)('checks origins on %s preflight', async (path, methods) => {
  const mcp = handler();
  const routes = createOAuthRoutes(oauth, { allowedOrigins: [chatgpt] });
  const handle = path === '/api/mcp' ? mcp.handle : routes[path === '/oauth/register' ? 'register' : path === '/oauth/token' ? 'token' : 'revoke'];
  const preflight = (clientOrigin?: string) => handle(new Request(origin + path, {
    method: 'OPTIONS',
    headers: clientOrigin === undefined ? {} : { origin: clientOrigin },
  }));

  const accepted = await preflight(chatgpt);
  expect(accepted.status).toBe(204);
  expect(accepted.body).toBeNull();
  expectCors(accepted);
  expect(accepted.headers.get('access-control-allow-methods')).toBe(methods);
  expect(accepted.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version, Accept');
  expect(accepted.headers.get('access-control-max-age')).toBe('600');

  const foreign = await preflight('https://untrusted.example');
  expect(foreign.status).toBe(403);
  expect(foreign.headers.has('access-control-allow-origin')).toBe(false);

  const omitted = await preflight();
  expect(omitted.status).toBe(204);
  expect(omitted.headers.get('vary')).toBe('Origin');
  expect(omitted.headers.has('access-control-allow-origin')).toBe(false);
});

it('serves public discovery metadata and adds checked CORS to OAuth successes and errors', async () => {
  const routes = createOAuthRoutes(oauth);
  const metadata = [
    routes.protectedResourceMetadata(new Request(origin + '/.well-known/oauth-protected-resource')),
    routes.authorizationServerMetadata(new Request(origin + '/.well-known/oauth-authorization-server')),
  ];
  for (const response of metadata) {
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  }
  const registered = await routes.register(new Request(origin + '/oauth/register', {
    method: 'POST', headers: { origin }, body: JSON.stringify({ redirect_uris: [redirect] }),
  }));
  expect(registered.status).toBe(201);
  expectCors(registered, origin);
  const invalid = await routes.token(new Request(origin + '/oauth/token', {
    method: 'POST', headers: { origin }, body: 'invalid',
  }));
  expect(invalid.status).toBe(400);
  expectCors(invalid, origin);
});

it('lists and calls tools and answers ping without creating a session', async () => {
  const token = await tokenFor('user-a');
  const mcp = handler({ enableJsonResponse: false });
  for (const [payload, result] of [
    [list, { tools: expect.arrayContaining([expect.objectContaining({ name: 'foods_search' })]) }],
    [call, { structuredContent: { found: true } }],
    [{ id: 4, method: 'ping' }, {}],
  ] as const) {
    const response = await mcp.handle(request(token, 'POST', undefined, payload));
    expect(response.status).toBe(200);
    expect(response.headers.has('mcp-session-id')).toBe(false);
    expectCors(response);
    expect(await response.json()).toMatchObject({ id: payload.id, result });
  }
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    sessionRef: null, principal: expect.objectContaining({ userId: 'user-a' }),
  }));
  expect(mcp.sessionCount()).toBe(0);
});

it('applies OAuth, scopes and rate limits to requests without a session', async () => {
  const token = await tokenFor('user-a');
  const mcp = handler();
  const unauthenticated = await mcp.handle(request('invalid', 'POST', undefined, call));
  expect(unauthenticated.status).toBe(401);
  expectCors(unauthenticated);
  const forbidden = await mcp.handle(request(token, 'POST', undefined, {
    ...call, params: { name: 'meals_commit_log', arguments: {} },
  }));
  expect(forbidden.status).toBe(403);
  expect(forbidden.headers.get('www-authenticate')).toContain('scope="nutrition:write"');
  expectCors(forbidden);

  const consume = vi.fn(async () => ({ allowed: false, remaining: 0, retryAfterS: 15 }));
  const limited = await handler({ rateLimiter: { consume } }).handle(request(token, 'POST', undefined, call));
  expect(limited.status).toBe(429);
  expect(limited.headers.get('retry-after')).toBe('15');
  expectCors(limited);
  expect(consume).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^mcp:all:/), 120, 60_000);
  expect(execute).not.toHaveBeenCalled();
});

it('dispatches initialized notifications, listing and calls on a fresh MCP instance', async () => {
  const token = await tokenFor('user-a');
  const { warm, sessionId } = await initialized(token);
  const cold = handler();
  expect((await cold.handle(request(token, 'POST', sessionId, { method: 'notifications/initialized' }))).status).toBe(202);
  const listed = await cold.handle(request(token, 'POST', sessionId, list, 'https://claude.ai'));
  expect(listed.status).toBe(200);
  expect(listed.headers.get('mcp-session-id')).toBe(sessionId);
  expect(await listed.json()).toMatchObject({ id: 2, result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'foods_search' })]) } });
  const called = await cold.handle(request(token, 'POST', sessionId, call));
  expect(called.status).toBe(200);
  expect(called.headers.get('mcp-session-id')).toBe(sessionId);
  expect(await called.json()).toMatchObject({ id: 3, result: { structuredContent: { found: true } } });
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ sessionRef: expect.any(String), principal: expect.objectContaining({ userId: 'user-a' }) }));
  expect(execute.mock.calls[0]?.[0].sessionRef).not.toBe(sessionId);
  expect(cold.sessionCount()).toBe(0);
  await warm.closeAll();
});

it('rejects cold GET and terminates a cold session across instances on DELETE', async () => {
  const token = await tokenFor('user-a');
  const { warm, sessionId } = await initialized(token);
  const cold = handler();
  const get = await cold.handle(request(token, 'GET', sessionId));
  expect(get.status).toBe(405);
  expect(get.headers.get('allow')).toBe('POST, DELETE');
  const deleted = await cold.handle(request(token, 'DELETE', sessionId));
  expect(deleted.status).toBe(200);
  expect(deleted.body).toBeNull();
  for (const instance of [cold, warm]) {
    expect((await instance.handle(request(token, 'POST', sessionId, list))).status).toBe(404);
  }
  await warm.closeAll();
});

it('refuses an idle SSE stream on the instance that owns the session', async () => {
  const token = await tokenFor('user-a');
  const { warm, sessionId } = await initialized(token);
  const get = await warm.handle(request(token, 'GET', sessionId));
  expect(get.status).toBe(405);
  expect(get.headers.get('allow')).toBe('POST, DELETE');
  expectCors(get);
  expect((await warm.handle(request(token, 'GET', 'missing-session'))).status).toBe(404);
  expect((await warm.handle(request(token, 'GET'))).status).toBe(405);
  const listed = await warm.handle(request(token, 'POST', sessionId, list));
  expect(listed.status).toBe(200);
  expect(warm.sessionCount()).toBe(1);
  await warm.closeAll();
});

it('keeps the SSE stream on hosts that answer with SSE', async () => {
  const token = await tokenFor('user-a');
  const mcp = handler({ enableJsonResponse: false });
  const started = await mcp.handle(request(token, 'POST', undefined, {
    id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } },
  }));
  const get = await mcp.handle(request(token, 'GET', started.headers.get('mcp-session-id')!));
  expect(get.status).toBe(200);
  expect(get.headers.get('content-type')).toBe('text/event-stream');
  await get.body?.cancel();
  await mcp.closeAll();
});

it('rejects a different user or unknown session on a cold instance', async () => {
  const token = await tokenFor('user-a');
  const other = await tokenFor('user-b');
  const { warm, sessionId } = await initialized(token);
  const cold = handler();
  expect((await cold.handle(request(other, 'POST', sessionId, list))).status).toBe(404);
  expect((await cold.handle(request(token, 'POST', 'missing-session', list))).status).toBe(404);
  await warm.closeAll();
});

it('strips object-level oneOf and $schema from published MCP tools/list schemas', async () => {
  const token = await tokenFor('user-a');
  const res = await handler().handle(request(token, 'POST', undefined, list));
  expect(res.status).toBe(200);
  const payload = (await res.json()) as { result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> } };
  const hasForbidden = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(hasForbidden);
    if (!v || typeof v !== 'object') return false;
    const rec = v as Record<string, unknown>;
    if ('$schema' in rec) return true;
    if ('oneOf' in rec && 'properties' in rec) return true;
    return Object.values(rec).some(hasForbidden);
  };
  for (const t of payload.result.tools) {
    expect(hasForbidden(t.inputSchema), `tool ${t.name} leaked oneOf/$schema`).toBe(false);
  }
});
