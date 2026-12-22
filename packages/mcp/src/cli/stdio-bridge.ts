/**
 * `cadence-mcp --server <url>`: thin stdio ⇄ Streamable HTTP proxy (04 §1).
 *
 * - No domain logic, no DB credentials, no local data store: every JSON-RPC message is forwarded
 *   verbatim to `<server>/api/mcp`, so there is exactly one enforcement path.
 * - OAuth 2.1 with PKCE S256 + RFC 8252 loopback redirect (`http://127.0.0.1:<ephemeral>/callback`),
 *   driven by the SDK's `OAuthClientProvider` flow (discovery → DCR → authorize → token, RFC 8707 resource).
 * - Tokens are stored in a 0600 file under `~/.config/cadence-mcp/`. OS-keychain storage is a
 *   Slice-6 [U] item (04 §1); the file fallback is used until a keychain library is chosen.
 * - Hosts start one bridge per agent session, so several processes share that file. Refresh tokens are
 *   single use and a replay revokes the whole grant, so that file is only written under a lock, and
 *   never with tokens another process has already replaced.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

const DEFAULT_SCOPES = 'nutrition:read nutrition:write training:read training:write metrics:read metrics:write goals:read profile:read';

export interface BridgeArgs {
  server: URL;
  mcpUrl: URL;
  scope: string;
  noBrowser: boolean;
}

export function parseBridgeArgs(argv: readonly string[]): BridgeArgs {
  let server: string | undefined;
  let scope = DEFAULT_SCOPES;
  let noBrowser = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--server') server = argv[++i];
    else if (a?.startsWith('--server=')) server = a.slice('--server='.length);
    else if (a === '--scope') scope = argv[++i] ?? scope;
    else if (a === '--no-browser') noBrowser = true;
    else if (a === '--help' || a === '-h') throw new Error('usage');
  }
  if (!server) throw new Error('usage');
  const base = new URL(server);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) {
    throw new Error('--server must be https:// (plain http is only allowed for loopback development)');
  }
  const mcpUrl = base.pathname.replace(/\/+$/, '').endsWith('/api/mcp') ? base : new URL('/api/mcp', base);
  return { server: base, mcpUrl, scope, noBrowser };
}

interface StoredState {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
}

const LOCK_POLL_MS = 50;
/** A lock that names no process: a bridge died while writing it, or it is an older bridge's directory. */
const LOCK_UNOWNED_MS = 30_000;
/** Longer than any request can take (fetch gives up after 5 + 5 minutes), so its process id was reused. */
const LOCK_MAX_MS = 10 * 60_000;
/** Hosts stop a bridge that has not quit after about 2 seconds, so ending the remote session must not hold it up. */
const END_SESSION_MS = 1_000;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

const isTaken = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'EEXIST';
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class FileStateStore {
  readonly path: string;
  /** Refresh tokens this process got from a refresh, which stored them itself. */
  readonly refreshed = new Set<string>();
  private readonly running = new Set<Promise<unknown>>();
  constructor(serverUrl: URL, dir = process.env.CADENCE_MCP_STATE_DIR ?? join(homedir(), '.config', 'cadence-mcp')) {
    const key = createHash('sha256').update(serverUrl.origin).digest('hex').slice(0, 16);
    this.path = join(dir, `${key}.json`);
  }
  async load(): Promise<StoredState> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as StoredState;
    } catch {
      return {};
    }
  }
  /** Write-then-rename, so another bridge never reads a half-written file. */
  async save(state: StoredState): Promise<void> {
    await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await rename(tmp, this.path);
  }
  /** Cross-process mutex: a file that names its owner. It is kept while the owner runs, however slow the owner is. */
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const lock = `${this.path}.lock`;
    const owner = `${process.pid} ${randomUUID()}`;
    await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 });
    for (;;) {
      try {
        await writeFile(lock, owner, { flag: 'wx', mode: 0o600 });
        break;
      } catch (e) {
        if (!isTaken(e)) throw e;
        if (await this.isAbandoned(lock)) await this.clearAbandoned(lock);
        else await sleep(LOCK_POLL_MS);
      }
    }
    const run = (async () => {
      try {
        return await fn();
      } finally {
        if ((await readFile(lock, 'utf8').catch(() => '')) === owner) await rm(lock, { force: true });
      }
    })();
    this.running.add(run);
    try {
      return await run;
    } finally {
      this.running.delete(run);
    }
  }
  /** Resolves once this process holds no lock, so exiting cannot lose a token the server has just rotated. */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled(this.running);
  }
  private async isAbandoned(lock: string): Promise<boolean> {
    const held = await stat(lock).catch(() => null);
    if (!held) return false;
    const age = Date.now() - held.mtimeMs;
    const pid = Number.parseInt(await readFile(lock, 'utf8').catch(() => ''), 10);
    return pid > 0 ? !isRunning(pid) || age > LOCK_MAX_MS : age > LOCK_UNOWNED_MS;
  }
  /** One process at a time, looking again first: otherwise a slow one could remove the lock that replaced the abandoned one. */
  private async clearAbandoned(lock: string): Promise<void> {
    const guard = `${lock}.clearing`;
    try {
      await mkdir(guard);
    } catch (e) {
      if (!isTaken(e)) throw e;
      const held = await stat(guard).catch(() => null);
      if (held && Date.now() - held.mtimeMs > LOCK_UNOWNED_MS) await rm(guard, { recursive: true, force: true });
      else await sleep(LOCK_POLL_MS);
      return;
    }
    try {
      if (await this.isAbandoned(lock)) await rm(lock, { recursive: true, force: true });
    } finally {
      await rm(guard, { recursive: true, force: true });
    }
  }
}

async function oauthError(res: Response): Promise<unknown> {
  const body: unknown = await res.clone().json().catch(() => null);
  return body && typeof body === 'object' && 'error' in body ? body.error : undefined;
}

/**
 * Token-endpoint fetch that rotates each refresh token once across all bridges. Only the stored client and
 * token are ever sent, always as the pair they were issued as. If another process replaced the token being
 * presented, the stored one is returned instead, and a pair the server rejects is removed here, while it is
 * certain which pair that was.
 */
export function createRefreshSafeFetch(store: FileStateStore, baseFetch: FetchLike = fetch): FetchLike {
  return async (url, init) => {
    const body = init?.body;
    const refresh = body instanceof URLSearchParams && body.get('grant_type') === 'refresh_token' ? body : null;
    const presented = refresh?.get('refresh_token');
    if (!refresh || !presented) return baseFetch(url, init);
    return store.withLock(async () => {
      const state = await store.load();
      const stored = state.tokens?.refresh_token;
      if (!stored) return Response.json({ error: 'invalid_grant', error_description: 'No longer signed in' }, { status: 400 });
      if (stored !== presented) {
        store.refreshed.add(stored);
        return Response.json(state.tokens);
      }
      const params = new URLSearchParams(refresh);
      if (state.client) params.set('client_id', state.client.client_id);
      const res = await baseFetch(url, { ...init, body: params });
      if (res.ok) {
        const tokens = { ...state.tokens, ...((await res.clone().json()) as OAuthTokens) };
        store.refreshed.add(tokens.refresh_token ?? stored);
        await store.save({ ...state, tokens });
      } else {
        const error = await oauthError(res);
        if (error === 'invalid_client' || error === 'unauthorized_client') await store.save({});
        else if (error === 'invalid_grant') await store.save(state.client ? { client: state.client } : {});
      }
      return res;
    });
  };
}

export class LoopbackOAuthProvider implements OAuthClientProvider {
  /** This process's own sign-in, kept apart from the shared file until its tokens arrive. */
  private pending: { client?: OAuthClientInformationMixed; codeVerifier?: string } = {};

  constructor(
    private readonly redirect: string,
    private readonly scope: string,
    private readonly store: FileStateStore,
    private readonly onRedirect: (url: URL) => void,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Cadence MCP stdio bridge',
      redirect_uris: [this.redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: this.scope,
    };
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    return this.pending.client ?? (await this.store.load()).client;
  }
  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    this.pending.client = info;
  }
  /** Always read from disk: another bridge may have refreshed since the last request. */
  async tokens(): Promise<OAuthTokens | undefined> {
    return (await this.store.load()).tokens;
  }
  /** Tokens only work with the client they were issued to, so both are written together. */
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const { client: own, codeVerifier } = this.pending;
    const refreshed = this.store.refreshed.has(tokens.refresh_token ?? '');
    await this.store.withLock(async () => {
      const state = await this.store.load();
      // The refresh stored these already. This only adds the SDK's issuer stamp, unless another bridge has moved on.
      if (refreshed && state.tokens?.refresh_token !== tokens.refresh_token) return;
      const client = own && (!refreshed || own.client_id === state.client?.client_id) ? own : state.client;
      await this.store.save({ ...(client ? { client } : {}), tokens });
    });
    if (!refreshed || !codeVerifier) this.pending = {}; // else this process's own sign-in is still open in the browser
  }
  redirectToAuthorization(url: URL): void {
    this.onRedirect(url);
  }
  async saveCodeVerifier(v: string): Promise<void> {
    const client = await this.clientInformation();
    this.pending = { ...(client ? { client } : {}), codeVerifier: v };
  }
  codeVerifier(): string {
    if (!this.pending.codeVerifier) throw new Error('No PKCE code verifier saved');
    return this.pending.codeVerifier;
  }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'verifier') delete this.pending.codeVerifier;
    if (scope !== 'all' && scope !== 'client') return; // a refresh that fails removes its own tokens
    const rejected = this.pending.client?.client_id;
    this.pending = {};
    await this.store.withLock(async () => {
      if (rejected && (await this.store.load()).client?.client_id === rejected) await this.store.save({});
    });
  }
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  try {
    // Argument vector, never a shell string.
    spawn(cmd, [url], { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* URL is also printed to stderr */
  }
}

/** Loopback listener bound to 127.0.0.1 on an ephemeral port (RFC 8252 §7.3). */
async function startLoopback(): Promise<{ server: Server; redirectUrl: string; nextCode: () => Promise<string> }> {
  let waiter: { resolve: (c: string) => void; reject: (e: Error) => void } | null = null;
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const code = u.searchParams.get('code');
    const error = u.searchParams.get('error');
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(code ? 'Cadence: authorization complete. You can close this tab.' : `Cadence: authorization failed (${error ?? 'unknown'}).`);
    if (code) waiter?.resolve(code);
    else waiter?.reject(new Error(`Authorization failed: ${error ?? 'unknown'}`));
    waiter = null;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    server,
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    nextCode: () =>
      new Promise<string>((resolve, reject) => {
        waiter = { resolve, reject };
      }),
  };
}

export async function runStdioBridge(argv: readonly string[]): Promise<void> {
  let args: BridgeArgs;
  try {
    args = parseBridgeArgs(argv);
  } catch (e) {
    process.stderr.write(
      (e as Error).message === 'usage'
        ? 'Usage: cadence-mcp --server <https://your-cadence-host> [--scope "<scopes>"] [--no-browser]\n'
        : `cadence-mcp: ${(e as Error).message}\n`,
    );
    process.exitCode = 2;
    return;
  }

  const store = new FileStateStore(args.server);
  const loopback = await startLoopback();
  let pendingCode: Promise<string> | null = null;
  const provider = new LoopbackOAuthProvider(loopback.redirectUrl, args.scope, store, (url) => {
    pendingCode = loopback.nextCode();
    process.stderr.write(`cadence-mcp: authorize this device in your browser:\n  ${url.toString()}\n`);
    if (!args.noBrowser) openBrowser(url.toString());
  });

  const remote = new StreamableHTTPClientTransport(args.mcpUrl, { authProvider: provider, fetch: createRefreshSafeFetch(store) });
  const local = new StdioServerTransport();

  const forward = async (msg: JSONRPCMessage): Promise<void> => {
    try {
      await remote.send(msg);
    } catch (e) {
      if (!(e instanceof UnauthorizedError) || !pendingCode) throw e;
      const code = await pendingCode;
      pendingCode = null;
      await remote.finishAuth(code);
      await remote.send(msg);
    }
  };

  remote.onmessage = (msg) => {
    // Track the negotiated protocol version so the HTTP transport sends MCP-Protocol-Version.
    const result = (msg as { result?: { protocolVersion?: unknown } }).result;
    if (result && typeof result.protocolVersion === 'string') remote.setProtocolVersion(result.protocolVersion);
    void local.send(msg).catch((err: unknown) => process.stderr.write(`cadence-mcp: stdout error: ${String(err)}\n`));
  };
  remote.onerror = (err) => process.stderr.write(`cadence-mcp: remote error: ${err.message}\n`);
  local.onmessage = (msg) => {
    void forward(msg).catch((err: unknown) => {
      process.stderr.write(`cadence-mcp: ${(err as Error).message}\n`);
      const id = (msg as { id?: string | number }).id;
      if (id !== undefined) {
        void local.send({ jsonrpc: '2.0', id, error: { code: -32000, message: `Cadence bridge: ${(err as Error).message}` } });
      }
    });
  };

  const shutdown = async () => {
    loopback.server.close();
    await Promise.race([remote.terminateSession().catch(() => undefined), sleep(END_SESSION_MS)]);
    await store.settled();
    await remote.close().catch(() => undefined);
    await local.close().catch(() => undefined);
  };
  local.onclose = () => void shutdown();
  // The SDK transport ignores stdin EOF, so without this a bridge outlives a host that crashed or quit.
  process.stdin.once('end', () => void shutdown().finally(() => process.exit(0)));
  process.on('SIGINT', () => void shutdown().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().finally(() => process.exit(0)));

  await remote.start();
  await local.start();
}
