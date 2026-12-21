import { mkdir, mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileStateStore, LoopbackOAuthProvider, createRefreshSafeFetch } from '../cli/stdio-bridge';

const SERVER = new URL('https://cadence.example');
const REDIRECT = 'http://127.0.0.1:53111/callback';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cadence-mcp-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const store = () => new FileStateStore(SERVER, dir);
const provider = (s = store()) => new LoopbackOAuthProvider(REDIRECT, 'nutrition:read', s, () => undefined);
const tokens = (n: number) => ({ access_token: `at_${n}`, token_type: 'Bearer', refresh_token: `rt_${n}` });
const refreshBody = (token: string) => ({ method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token }) });

/** Rotates like the real token endpoint: a second use of a refresh token is a replay. */
function rotatingEndpoint() {
  let current = 1;
  const calls: string[] = [];
  const endpoint = async (_url: string | URL, init?: RequestInit): Promise<Response> => {
    const presented = (init?.body as URLSearchParams).get('refresh_token') ?? '';
    calls.push(presented);
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (presented !== `rt_${current}`) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    current += 1;
    return Response.json(tokens(current));
  };
  return { endpoint, calls };
}

describe('stdio bridge shared state', () => {
  it('rotates a refresh token once when several bridges refresh together', async () => {
    await store().save({ client: { client_id: 'c1' }, tokens: tokens(1) });
    const { endpoint, calls } = rotatingEndpoint();
    const responses = await Promise.all(
      [1, 2, 3].map(() => createRefreshSafeFetch(store(), endpoint)('https://cadence.example/oauth/token', refreshBody('rt_1'))),
    );
    expect(calls).toEqual(['rt_1']);
    for (const r of responses) expect(await r.json()).toMatchObject({ access_token: 'at_2', refresh_token: 'rt_2' });
    expect(await store().load()).toMatchObject({ client: { client_id: 'c1' }, tokens: { refresh_token: 'rt_2' } });
  });

  it('keeps stored tokens when a refresh is rejected and passes other requests through', async () => {
    await store().save({ tokens: tokens(9) });
    const { endpoint, calls } = rotatingEndpoint();
    const safeFetch = createRefreshSafeFetch(store(), endpoint);
    expect((await safeFetch('https://cadence.example/oauth/token', refreshBody('rt_9'))).status).toBe(400);
    expect((await store().load()).tokens).toEqual(tokens(9));
    await safeFetch('https://cadence.example/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code' }) });
    expect(calls).toEqual(['rt_9', '']);
  });

  it('uses tokens another bridge saved after this one started', async () => {
    const early = provider();
    expect(await early.tokens()).toBeUndefined();
    await provider().saveTokens(tokens(2));
    expect(await early.tokens()).toEqual(tokens(2));
  });

  it('keeps each concurrent sign-in on its own client and verifier', async () => {
    const [a, b] = [provider(), provider()];
    await a.saveClientInformation({ client_id: 'a' });
    await a.saveCodeVerifier('va');
    await b.saveClientInformation({ client_id: 'b' });
    await b.saveCodeVerifier('vb');
    await b.saveTokens(tokens(2));
    expect(a.codeVerifier()).toBe('va');
    expect(await a.clientInformation()).toEqual({ client_id: 'a' });
    await a.saveTokens(tokens(3));
    expect(await store().load()).toEqual({ client: { client_id: 'a' }, tokens: tokens(3) });
  });

  it('writes a 0600 file, leaves no temp files and recovers a stale lock', async () => {
    const s = store();
    await s.save({ tokens: tokens(1) });
    expect((await stat(s.path)).mode & 0o777).toBe(0o600);
    const lock = `${s.path}.lock`;
    await mkdir(lock);
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    expect(await s.withLock(async () => 'ran')).toBe('ran');
    expect(await readdir(dir)).toHaveLength(1);
  });
});
