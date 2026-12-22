/**
 * `cadence-mcp --server <url>`: thin stdio ⇄ Streamable HTTP proxy (04 §1).
 *
 * - No domain logic, no DB credentials, no local data store: every JSON-RPC message is forwarded
 *   verbatim to `<server>/api/mcp`, so there is exactly one enforcement path.
 * - OAuth 2.1 with PKCE S256 + RFC 8252 loopback redirect (`http://127.0.0.1:<ephemeral>/callback`),
 *   driven by the SDK's `OAuthClientProvider` flow (discovery → DCR → authorize → token, RFC 8707 resource).
 * - Tokens are stored in a 0600 file under `~/.config/cadence-mcp/`. OS-keychain storage is a
 *   Slice-6 [U] item (04 §1); the file fallback is used until a keychain library is chosen.
 * - Hosts start one bridge per agent session, so many processes share that file. Refresh tokens are
 *   single use and a replay revokes the whole grant, so every refresh and sign-in is one locked step.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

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
const SQLITE_BUSY = 5;
/** How long one bridge keeps its sign-in page open, and how long the others wait for it before they report an error. */
const SIGN_IN_LIMIT_MS = 3 * 60_000;
const SIGN_IN_WAIT_MS = 60_000;
const SIGN_IN_POLL_MS = 1_000;
/** Hosts stop a bridge that has not quit after about 2 seconds, so ending the remote session must not hold it up. */
const END_SESSION_MS = 1_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The sign-in shared by every bridge for one server: a client and the tokens issued to it, or nothing. */
export class FileStateStore {
  readonly path: string;
  private readonly running = new Set<Promise<unknown>>();
  private closing = false;
  constructor(serverUrl: URL, dir = process.env.CADENCE_MCP_STATE_DIR ?? join(homedir(), '.config', 'cadence-mcp')) {
    const key = createHash('sha256').update(serverUrl.origin).digest('hex').slice(0, 16);
    this.path = join(dir, `${key}.json`);
  }
  async load(): Promise<StoredState> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as StoredState;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' || e instanceof SyntaxError) return {};
      throw e; // Reading it as empty would let a refresh replace a good sign-in with nothing.
    }
  }
  /** Call it inside `withLock`. Write-then-rename, so another bridge never reads a half-written file. */
  async save(state: StoredState): Promise<void> {
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await rename(tmp, this.path);
  }
  /** For reading and replacing the stored sign-in. `close` waits for it. */
  withLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock('lock', LOCK_POLL_MS, Infinity, async () => {
      const run = fn();
      this.running.add(run);
      try {
        return await run;
      } finally {
        this.running.delete(run);
      }
    });
  }
  /** Held while a sign-in page is open, so bridges that all need one open a single page. */
  withSignInLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock('sign-in', SIGN_IN_POLL_MS, SIGN_IN_WAIT_MS, fn);
  }
  /**
   * Cross-process mutex: an open SQLite transaction on an empty database. The operating system holds that lock and
   * drops it when the process ends, so it needs no expiry, which a slow request or a sleeping computer could outlast.
   */
  private async lock<T>(name: string, pollMs: number, waitMs: number, fn: () => Promise<T>): Promise<T> {
    this.assertOpen();
    const file = `${this.path}.${name}.sqlite`;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    // Only creates it. Opening and closing the file outside SQLite would drop a lock this process already holds.
    await writeFile(file, '', { flag: 'wx', mode: 0o600 }).catch(() => undefined);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file);
    const tryLock = (): boolean => {
      try {
        db.exec('BEGIN IMMEDIATE');
        return true;
      } catch (e) {
        if (((e as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY) return false;
        throw e;
      }
    };
    try {
      const deadline = Date.now() + waitMs;
      while (!tryLock()) {
        if (Date.now() > deadline) throw new Error('Another session is waiting for you to sign in. Finish that in the browser, then try again.');
        await sleep(pollMs);
        this.assertOpen();
      }
      this.assertOpen();
      return await fn();
    } finally {
      db.close();
    }
  }
  assertOpen(): void {
    if (this.closing) throw new Error('The bridge is closing');
  }
  /** Starts no more locked work and waits for what is running, so exiting cannot lose a token the server just rotated. */
  async close(): Promise<void> {
    this.closing = true;
    await Promise.allSettled(this.running);
  }
}

/** One refresh or sign-in. It works on its own copy of the stored pair, so concurrent attempts cannot mix. */
class SignInAttempt implements OAuthClientProvider {
  authorizationUrl: URL | undefined;
  private verifier: string | undefined;
  private redeemed = false;
  private readonly nonce = randomUUID();

  constructor(
    readonly redirectUrl: string,
    private readonly scope: string,
    private pair: StoredState,
  ) {}

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Cadence MCP stdio bridge',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: this.scope,
    };
  }
  /** A client without tokens is not kept: the server forgets unused registrations after a day. */
  get result(): StoredState {
    return this.pair.tokens ? this.pair : {};
  }
  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.pair.client;
  }
  saveClientInformation(client: OAuthClientInformationMixed): void {
    // Only called for a new registration, and tokens only work with the client they were issued to.
    this.pair = { client };
  }
  tokens(): OAuthTokens | undefined {
    return this.pair.tokens;
  }
  saveTokens(tokens: OAuthTokens): void {
    this.pair = { ...this.pair, tokens };
  }
  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }
  /** Returned with the answer, so a page left over from an earlier attempt cannot complete this one. */
  state(): string {
    return this.nonce;
  }
  codeVerifier(): string {
    if (!this.verifier) throw new Error('No PKCE code verifier saved');
    this.redeemed = true;
    return this.verifier;
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    // The SDK would send a refused code again, and the server treats a code it sees twice as stolen.
    if (this.redeemed) throw new Error('The server refused this sign-in. Try again.');
    if (scope === 'verifier') this.verifier = undefined;
    else if (scope === 'tokens') this.pair = this.pair.client ? { client: this.pair.client } : {};
    else if (scope !== 'discovery') this.pair = {};
  }
}

export interface SignedInFetchOptions {
  mcpUrl: URL;
  scope: string;
  store: FileStateStore;
  redirectUrl: string;
  /** Shows the sign-in page and resolves with the authorization code. */
  askToSignIn: (url: URL) => Promise<string>;
  signInLimitMs?: number;
  baseFetch?: FetchLike;
}

/**
 * Fetch that sends the stored access token and renews it when the server refuses it. The SDK's own flow reads and
 * writes credentials in separate steps, which many bridges sharing one file cannot do safely, so it runs in here.
 */
export function createSignedInFetch(options: SignedInFetchOptions): FetchLike {
  const { mcpUrl, store, askToSignIn, signInLimitMs = SIGN_IN_LIMIT_MS, baseFetch = fetch } = options;
  let renewing: Promise<void> | undefined;
  let lostSession: string | undefined;

  const send = async (url: string | URL, init?: RequestInit): Promise<{ token: string | undefined; res: Response }> => {
    const token = (await store.load()).tokens?.access_token;
    const headers = new Headers(init?.headers);
    if (token) headers.set('authorization', `Bearer ${token}`);
    if (headers.get('mcp-session-id') === lostSession) headers.delete('mcp-session-id');
    return { token, res: await baseFetch(url, { ...init, headers }) };
  };
  const isRenewed = async (refused: string | undefined): Promise<boolean> => {
    const token = (await store.load()).tokens?.access_token;
    return token !== undefined && token !== refused;
  };

  const renew = async (refused: string | undefined, res: Response): Promise<void> => {
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(res);
    const request = { serverUrl: mcpUrl, resourceMetadataUrl, scope, fetchFn: baseFetch };

    const renewed = await store.withLock(async () => {
      if (await isRenewed(refused)) return true;
      const attempt = new SignInAttempt(options.redirectUrl, options.scope, await store.load());
      if (!attempt.tokens()) return false;
      try {
        if ((await auth(attempt, request)) === 'AUTHORIZED') return true;
      } finally {
        await store.save(attempt.result);
      }
      if (attempt.tokens()) throw new Error('The server could not renew the sign-in just now. Try again.');
      return false;
    });
    if (renewed) return;

    await store.withSignInLock(async () => {
      if (await isRenewed(refused)) return;
      const attempt = new SignInAttempt(options.redirectUrl, options.scope, {});
      await auth(attempt, request);
      if (!attempt.authorizationUrl) return;
      store.assertOpen();
      let timer: NodeJS.Timeout | undefined;
      const tooLate = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('The sign-in was not finished in time. Try again.')), signInLimitMs);
      });
      const authorizationCode = await Promise.race([askToSignIn(attempt.authorizationUrl), tooLate]).finally(() => clearTimeout(timer));
      await store.withLock(async () => {
        await auth(attempt, { ...request, authorizationCode });
        await store.save(attempt.result);
      });
    });
  };

  return async (url, init) => {
    let { token, res } = await send(url, init);
    // Twice, because the first renewal may be one another request had already started for an older token.
    for (let i = 0; i < 2 && res.status === 401 && init?.method !== 'DELETE'; i++) {
      await res.body?.cancel();
      renewing ??= renew(token, res).finally(() => (renewing = undefined));
      await renewing;
      ({ token, res } = await send(url, init));
    }
    // The server ties a session to the sign-in that opened it, so a newer sign-in ends the session of every other
    // bridge. It also answers requests without a session, which is how this bridge carries on.
    const session = new Headers(init?.headers).get('mcp-session-id');
    if (res.status === 404 && session && init?.method === 'POST') {
      await res.body?.cancel();
      lostSession = session;
      ({ res } = await send(url, init));
    }
    return res;
  };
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
async function startLoopback(): Promise<{ server: Server; redirectUrl: string; nextCode: (state: string | null) => Promise<string> }> {
  let waiter: { state: string | null; resolve: (c: string) => void; reject: (e: Error) => void } | null = null;
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    if (!waiter || u.searchParams.get('state') !== waiter.state) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Cadence: this sign-in page is out of date. Use the newest one.');
      return;
    }
    const code = u.searchParams.get('code');
    const error = u.searchParams.get('error');
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(code ? 'Cadence: authorization complete. You can close this tab.' : `Cadence: authorization failed (${error ?? 'unknown'}).`);
    if (code) waiter.resolve(code);
    else waiter.reject(new Error(`Authorization failed: ${error ?? 'unknown'}`));
    waiter = null;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    server,
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    nextCode: (state) =>
      new Promise<string>((resolve, reject) => {
        waiter = { state, resolve, reject };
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
  const askToSignIn = (url: URL): Promise<string> => {
    process.stderr.write(`cadence-mcp: authorize this device in your browser:\n  ${url.toString()}\n`);
    if (!args.noBrowser) openBrowser(url.toString());
    return loopback.nextCode(url.searchParams.get('state'));
  };
  const remote = new StreamableHTTPClientTransport(args.mcpUrl, {
    fetch: createSignedInFetch({ mcpUrl: args.mcpUrl, scope: args.scope, store, redirectUrl: loopback.redirectUrl, askToSignIn }),
  });
  const local = new StdioServerTransport();

  remote.onmessage = (msg) => {
    // Track the negotiated protocol version so the HTTP transport sends MCP-Protocol-Version.
    const result = (msg as { result?: { protocolVersion?: unknown } }).result;
    if (result && typeof result.protocolVersion === 'string') remote.setProtocolVersion(result.protocolVersion);
    void local.send(msg).catch((err: unknown) => process.stderr.write(`cadence-mcp: stdout error: ${String(err)}\n`));
  };
  remote.onerror = (err) => process.stderr.write(`cadence-mcp: remote error: ${err.message}\n`);
  local.onmessage = (msg) => {
    void remote.send(msg).catch((err: unknown) => {
      process.stderr.write(`cadence-mcp: ${(err as Error).message}\n`);
      const id = (msg as { id?: string | number }).id;
      if (id !== undefined) {
        void local.send({ jsonrpc: '2.0', id, error: { code: -32000, message: `Cadence bridge: ${(err as Error).message}` } });
      }
    });
  };

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    const ended = Promise.race([remote.terminateSession().catch(() => undefined), sleep(END_SESSION_MS)]);
    await Promise.all([ended, store.close()]);
    process.exit(0);
  };
  local.onclose = () => void stop();
  // The SDK transport ignores stdin EOF, so without this a bridge outlives a host that crashed or quit.
  process.stdin.once('end', () => void stop());
  // Without these, writing to a host that has gone ends the process at once and loses a refresh in progress.
  process.stdout.on('error', () => void stop());
  process.stderr.on('error', () => undefined);
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());

  await remote.start();
  await local.start();
}
