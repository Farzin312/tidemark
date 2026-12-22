import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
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
const refreshBody = (token: string, client = 'c1') => ({
  method: 'POST',
  body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: client }),
});
const TOKEN_URL = 'https://cadence.example/oauth/token';
const agesAgo = (ms: number) => new Date(Date.now() - ms);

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
      [1, 2, 3].map(() => createRefreshSafeFetch(store(), endpoint)(TOKEN_URL, refreshBody('rt_1'))),
    );
    expect(calls).toEqual(['rt_1']);
    for (const r of responses) expect(await r.json()).toMatchObject({ access_token: 'at_2', refresh_token: 'rt_2' });
    expect(await store().load()).toMatchObject({ client: { client_id: 'c1' }, tokens: { refresh_token: 'rt_2' } });
  });

  it('removes a rejected grant, keeps it through a server error and passes other requests through', async () => {
    const client = { client_id: 'c1' };
    await store().save({ client, tokens: tokens(9) });
    expect((await createRefreshSafeFetch(store(), async () => new Response('down', { status: 503 }))(TOKEN_URL, refreshBody('rt_9'))).status).toBe(503);
    expect((await store().load()).tokens).toEqual(tokens(9));

    const { endpoint, calls } = rotatingEndpoint();
    const safeFetch = createRefreshSafeFetch(store(), endpoint);
    expect((await safeFetch(TOKEN_URL, refreshBody('rt_9'))).status).toBe(400);
    expect(await store().load()).toEqual({ client });
    expect((await safeFetch(TOKEN_URL, refreshBody('rt_9'))).status).toBe(400);
    await safeFetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code' }) });
    expect(calls).toEqual(['rt_9', '']);

    await store().save({ client, tokens: tokens(9) });
    await createRefreshSafeFetch(store(), async () => Response.json({ error: 'invalid_client' }, { status: 401 }))(TOKEN_URL, refreshBody('rt_9'));
    expect(await store().load()).toEqual({});
  });

  it('never puts back a token another bridge has already replaced', async () => {
    const client = { client_id: 'c1' };
    await store().save({ client, tokens: tokens(1) });
    const { endpoint } = rotatingEndpoint();
    const [slow, quick] = [store(), store()];
    const mine = await (await createRefreshSafeFetch(slow, endpoint)(TOKEN_URL, refreshBody('rt_1'))).json();
    await createRefreshSafeFetch(quick, endpoint)(TOKEN_URL, refreshBody('rt_2'));
    await provider(slow).saveTokens(mine); // the SDK saves again after every refresh
    expect(await store().load()).toEqual({ client, tokens: tokens(3) });

    const fresh = { client: { client_id: 'c2' }, tokens: tokens(8) };
    await store().save(fresh);
    await provider(quick).saveTokens(tokens(3));
    expect(await store().load()).toEqual(fresh);
  });

  it('adds the issuer the SDK stamps on tokens it has just refreshed', async () => {
    await store().save({ client: { client_id: 'c1' }, tokens: tokens(1) });
    const s = store();
    await createRefreshSafeFetch(s, rotatingEndpoint().endpoint)(TOKEN_URL, refreshBody('rt_1'));
    const p = provider(s);
    await p.saveClientInformation({ client_id: 'c1', issuer: SERVER.href });
    await p.saveTokens({ ...tokens(2), issuer: SERVER.href });
    expect(await store().load()).toEqual({
      client: { client_id: 'c1', issuer: SERVER.href },
      tokens: { ...tokens(2), issuer: SERVER.href },
    });
  });

  it('refreshes stored tokens as the client they were issued to, even while its own sign-in is open', async () => {
    const client = { client_id: 'b' };
    const s = store();
    const p = provider(s);
    await p.saveClientInformation({ client_id: 'a' });
    await p.saveCodeVerifier('va');
    await store().save({ client, tokens: tokens(1) });
    const { endpoint } = rotatingEndpoint();
    let sentAs: string | null = null;
    const watched = async (url: string | URL, init?: RequestInit) => {
      sentAs = (init?.body as URLSearchParams).get('client_id');
      return endpoint(url, init);
    };
    await p.saveTokens(await (await createRefreshSafeFetch(s, watched)(TOKEN_URL, refreshBody('rt_1', 'a'))).json());
    expect(sentAs).toBe('b');
    expect(await store().load()).toEqual({ client, tokens: tokens(2) });
    expect(p.codeVerifier()).toBe('va');
    await p.saveTokens(tokens(7));
    expect(await store().load()).toEqual({ client: { client_id: 'a' }, tokens: tokens(7) });
  });

  it('forgets only the client that was rejected', async () => {
    const other = { client: { client_id: 'b' }, tokens: tokens(4) };
    const p = provider();
    await p.saveClientInformation({ client_id: 'a' });
    await store().save(other);
    await p.invalidateCredentials('tokens');
    await p.invalidateCredentials('all');
    expect(await store().load()).toEqual(other);
    await p.saveCodeVerifier('v'); // now signing in as the stored client
    await p.invalidateCredentials('all');
    expect(await store().load()).toEqual({});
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
    await utimes(lock, agesAgo(60_000), agesAgo(60_000));
    expect(await s.withLock(async () => 'ran')).toBe('ran');
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('waits for a slow owner that is still running, and not for one that has died', async () => {
    const lock = `${store().path}.lock`;
    let release = () => {};
    let second = 'waiting';
    const first = store().withLock(() => new Promise<void>((resolve) => (release = resolve)));
    await expect.poll(() => readFile(lock, 'utf8').catch(() => '')).toMatch(new RegExp(`^${process.pid} `));
    await utimes(lock, agesAgo(120_000), agesAgo(120_000));
    const next = store().withLock(async () => (second = 'ran'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(second).toBe('waiting');
    release();
    await Promise.all([first, next]);
    expect(second).toBe('ran');

    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await writeFile(lock, `${dead} gone`);
    expect(await store().withLock(async () => 'ran')).toBe('ran');
    expect(await readdir(dir)).toEqual([]);
  });

  it('lets one bridge at a time in when many find an abandoned lock', async () => {
    const lock = `${store().path}.lock`;
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    let inside = 0;
    let most = 0;
    for (let round = 0; round < 5; round++) {
      await writeFile(lock, `${dead} gone`);
      await Promise.all(
        Array.from({ length: 6 }, () =>
          store().withLock(async () => {
            most = Math.max(most, ++inside);
            await new Promise((resolve) => setTimeout(resolve, 1));
            inside--;
          }),
        ),
      );
    }
    expect(most).toBe(1);
  });

  it('settles only after the lock it holds is released', async () => {
    const s = store();
    let done = false;
    void s.withLock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      done = true;
    });
    await expect.poll(() => readdir(dir)).toHaveLength(1);
    await s.settled();
    expect(done).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });
});
