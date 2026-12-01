import { beforeEach, expect, it, vi } from 'vitest';
import {
  computeS256Challenge, createMcpHttpHandler, InMemoryOAuthStore, OAuthService,
  type McpToolExecutorPort,
} from '../index';

const origin = 'https://fitness.example';
const resource = origin + '/api/mcp';
const redirect = 'https://client.example/callback';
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

const handler = () => createMcpHttpHandler({ oauth, executor: { execute }, enableJsonResponse: true, allowedOrigins: ['https://chatgpt.com', 'https://claude.ai'] });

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

function request(token: string, method: string, sessionId?: string, body?: object, clientOrigin = 'https://chatgpt.com') {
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
  expect(warm.sessionCount()).toBe(1);
  return { warm, sessionId: sessionId! };
}

const list = { id: 2, method: 'tools/list' };

it('dispatches initialized notifications, listing and calls on a fresh MCP instance', async () => {
  const token = await tokenFor('user-a');
  const { warm, sessionId } = await initialized(token);
  const cold = handler();
  expect((await cold.handle(request(token, 'POST', sessionId, { method: 'notifications/initialized' }))).status).toBe(202);
  const listed = await cold.handle(request(token, 'POST', sessionId, list, 'https://claude.ai'));
  expect(listed.status).toBe(200);
  expect(listed.headers.get('mcp-session-id')).toBe(sessionId);
  expect(await listed.json()).toMatchObject({ id: 2, result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'foods_search' })]) } });
  const called = await cold.handle(request(token, 'POST', sessionId, {
    id: 3, method: 'tools/call', params: { name: 'foods_search', arguments: { query: 'rice' } },
  }));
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

it('rejects a different user or unknown session on a cold instance', async () => {
  const token = await tokenFor('user-a');
  const other = await tokenFor('user-b');
  const { warm, sessionId } = await initialized(token);
  const cold = handler();
  expect((await cold.handle(request(other, 'POST', sessionId, list))).status).toBe(404);
  expect((await cold.handle(request(token, 'POST', 'missing-session', list))).status).toBe(404);
  await warm.closeAll();
});
