import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMcpHttpHandler, createOAuthRoutes, InMemoryOAuthStore, OAuthService } from '../index';
import { FileStateStore, createSignedInFetch } from '../cli/stdio-bridge';

const SERVER = new URL('https://cadence.example');
const MCP_URL = new URL('/api/mcp', SERVER);
const HOUR = 60 * 60_000;

let dir: string;
let clock: number;
let records: InMemoryOAuthStore;
let oauth: OAuthService;
let requests: string[];
/** Runs before the real server sees a request, and may answer it instead. */
let before: (path: string) => Promise<Response | void> | void;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cadence-mcp-'));
  clock = Date.now();
  records = new InMemoryOAuthStore();
  records.userStatus.set('user-a', 'active');
  oauth = new OAuthService({ publicUrl: SERVER.origin, now: () => new Date(clock) }, { store: records });
  requests = [];
  before = () => undefined;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The real OAuth and MCP handlers, called without a network. */
async function server(input: string | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const path = new URL(request.url).pathname;
  requests.push(`${request.method} ${path}`);
  const answer = await before(path);
  if (answer) return answer;
  const routes = createOAuthRoutes(oauth);
  if (path === '/oauth/token') return routes.token(request);
  if (path === '/oauth/register') return routes.register(request);
  if (path === '/.well-known/oauth-authorization-server') return routes.authorizationServerMetadata(request);
  if (path.startsWith('/.well-known/oauth-protected-resource')) return routes.protectedResourceMetadata(request);
  if (path !== '/api/mcp') return new Response(null, { status: 404 });
  const executor = { execute: async () => ({ ok: true as const, structuredContent: {} }) };
  return createMcpHttpHandler({ oauth, executor, enableJsonResponse: true }).handle(request);
}

async function approve(url: URL): Promise<string> {
  const checked = await oauth.validateAuthorizationRequest(Object.fromEntries(url.searchParams), { userId: 'user-a' });
  if (!checked.ok) throw checked.error;
  const { redirectTo } = await oauth.decideAuthorization({ request: checked.request, userId: 'user-a', decision: 'approve' });
  return new URL(redirectTo).searchParams.get('code')!;
}

function bridge(port: number, askToSignIn: (url: URL) => Promise<string> = approve) {
  const store = new FileStateStore(SERVER, dir);
  const asked: URL[] = [];
  const fetch = createSignedInFetch({
    mcpUrl: MCP_URL,
    scope: 'nutrition:read',
    store,
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    askToSignIn: (url) => {
      asked.push(url);
      return askToSignIn(url);
    },
    baseFetch: server,
  });
  const post = (method: string, params: object, extra: Record<string, string>) =>
    fetch(MCP_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  const call = async (extra = {}) => (await post('tools/list', {}, extra)).status;
  const openSession = async () => {
    const client = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } };
    return (await post('initialize', client, {})).headers.get('mcp-session-id')!;
  };
  return { store, asked, call, openSession, fetch };
}

const revokeAll = () => records.tokens.forEach((token) => (token.revokedAt = new Date(clock)));
const never = () => new Promise<string>(() => undefined);
const refreshes = () => requests.filter((r) => r === 'POST /oauth/token').length;
const replays = () => records.audit.filter((e) => e.action.includes('reuse') || e.action.includes('replay'));

/** The stored client and tokens belong together and still work: an hour later one bridge can renew them. */
async function expectWorkingSignIn() {
  clock += 2 * HOUR;
  const later = bridge(53999, never);
  expect(await later.call()).toBe(200);
  expect(later.asked).toEqual([]);
  expect(replays()).toEqual([]);
}

it('signs in through the browser once and keeps the sign-in for later bridges', async () => {
  const first = bridge(53001);
  expect(await Promise.all([first.call(), first.call()])).toEqual([200, 200]);
  expect(first.asked).toHaveLength(1);
  const second = bridge(53002, never);
  expect(await second.call()).toBe(200);
  await expectWorkingSignIn();
});

it('renews once when many bridges find the access token expired together', async () => {
  await bridge(53001).call();
  clock += 2 * HOUR;
  requests = [];
  const all = Array.from({ length: 8 }, (_, i) => bridge(53010 + i, never));
  expect(await Promise.all(all.flatMap((b) => [b.call(), b.call()]))).toEqual(Array(16).fill(200));
  expect(refreshes()).toBe(1);
  await expectWorkingSignIn();
});

it('asks again after access is revoked, and takes over a sign-in finished in another bridge', async () => {
  await bridge(53001).call();
  revokeAll();
  const waiting = bridge(53002, never);
  const result = waiting.call();
  await expect.poll(() => waiting.asked).toHaveLength(1);
  expect(await waiting.store.load()).toEqual({});
  expect(await bridge(53003).call()).toBe(200);
  expect(await result).toBe(200);
  await expectWorkingSignIn();
});

it('carries on when a newer sign-in ends the session it opened', async () => {
  const b = bridge(53001);
  const session = { 'mcp-session-id': await b.openSession() };
  expect(await b.call(session)).toBe(200);
  revokeAll();
  expect(await bridge(53002).call()).toBe(200);
  expect(await Promise.all([b.call(session), b.call(session)])).toEqual([200, 200]);
  requests = [];
  expect(await b.call(session)).toBe(200);
  expect(requests).toEqual(['POST /api/mcp']);
});

it('stores one whole sign-in when two bridges finish theirs together', async () => {
  let release = () => {};
  const both = new Promise<void>((resolve) => (release = resolve));
  const slow = async (url: URL) => (await both, approve(url));
  const pair = [bridge(53001, slow), bridge(53002, slow)];
  const results = Promise.all(pair.map((b) => b.call()));
  await expect.poll(() => pair.map((b) => b.asked.length)).toEqual([1, 1]);
  release();
  expect(await results).toEqual([200, 200]);
  await expectWorkingSignIn();
});

it('keeps the sign-in and opens no browser when the server fails to renew it', async () => {
  const b = bridge(53001);
  await b.call();
  const stored = await b.store.load();
  clock += 2 * HOUR;
  before = async (path) => {
    if (path === '/oauth/token') return new Response('down', { status: 503 });
  };
  await expect(b.call()).rejects.toThrow('could not renew');
  expect(await b.store.load()).toEqual(stored);
  expect(b.asked).toHaveLength(1);
  before = () => undefined;
  expect(await b.call()).toBe(200);
  await expectWorkingSignIn();
});

it('registers again when the server no longer knows the client', async () => {
  const b = bridge(53001);
  await b.call();
  const { client } = await b.store.load();
  records.clients.clear();
  records.tokens.clear();
  expect(await b.call()).toBe(200);
  expect((await b.store.load()).client?.client_id).not.toBe(client?.client_id);
  await expectWorkingSignIn();
});

it('finishes a refresh before closing, and starts nothing after', async () => {
  const b = bridge(53001);
  await b.call();
  const old = (await b.store.load()).tokens?.refresh_token;
  clock += 2 * HOUR;
  let release = () => {};
  let started = false;
  before = async (path) => {
    if (path !== '/oauth/token') return;
    started = true;
    await new Promise<void>((resolve) => (release = resolve));
  };
  const call = b.call();
  await expect.poll(() => started).toBe(true);
  const closed = b.store.close();
  before = () => undefined;
  release();
  await closed;
  expect((await b.store.load()).tokens?.refresh_token).not.toBe(old);
  await call;
  await expect(b.store.withLock(async () => 'ran')).rejects.toThrow('closing');
  await expectWorkingSignIn();
});

it('does not sign in again just to end a session', async () => {
  const b = bridge(53001);
  expect((await b.fetch(MCP_URL, { method: 'DELETE' })).status).toBe(401);
  expect(b.asked).toEqual([]);
});

it('waits for another process however old its lock is, and goes on once that process is killed', async () => {
  const store = new FileStateStore(SERVER, dir);
  await store.withLock(async () => undefined);
  const file = `${store.path}.lock.sqlite`;
  const script = `new (require('node:sqlite').DatabaseSync)(${JSON.stringify(file)}).exec('BEGIN IMMEDIATE'); console.log('held'); setInterval(() => {}, 1000)`;
  const holder = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(holder.stdout, 'data');
  const longAgo = new Date(Date.now() - 24 * HOUR);
  await utimes(file, longAgo, longAgo);
  let ran = false;
  const next = store.withLock(async () => (ran = true));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(ran).toBe(false);
  holder.kill('SIGKILL');
  expect(await next).toBe(true);
});

it('keeps its files private and leaves no temporary ones', async () => {
  const b = bridge(53001);
  await b.call();
  const names = await readdir(dir);
  expect(names).toHaveLength(2);
  for (const name of names) expect((await stat(join(dir, name))).mode & 0o777).toBe(0o600);
});
