/**
 * `cadence-mcp --server <url>`: thin stdio ⇄ Streamable HTTP proxy (04 §1).
 *
 * - No domain logic, no DB credentials, no local data store: every JSON-RPC message is forwarded
 *   verbatim to `<server>/api/mcp`, so there is exactly one enforcement path.
 * - OAuth 2.1 with PKCE S256 + RFC 8252 loopback redirect (`http://127.0.0.1:<ephemeral>/callback`),
 *   driven by the SDK's `OAuthClientProvider` flow (discovery → DCR → authorize → token, RFC 8707 resource).
 * - Tokens are stored in a 0600 file under `~/.config/cadence-mcp/`. OS-keychain storage is a
 *   Slice-6 [U] item (04 §1); the file fallback is used until a keychain library is chosen.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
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
  codeVerifier?: string;
}

class FileStateStore {
  readonly path: string;
  constructor(serverUrl: URL) {
    const key = createHash('sha256').update(serverUrl.origin).digest('hex').slice(0, 16);
    this.path = join(process.env.CADENCE_MCP_STATE_DIR ?? join(homedir(), '.config', 'cadence-mcp'), `${key}.json`);
  }
  async load(): Promise<StoredState> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as StoredState;
    } catch {
      return {};
    }
  }
  async save(state: StoredState): Promise<void> {
    await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 });
    await writeFile(this.path, JSON.stringify(state), { mode: 0o600 });
    await chmod(this.path, 0o600);
  }
}

class LoopbackOAuthProvider implements OAuthClientProvider {
  constructor(
    private readonly redirect: string,
    private readonly scope: string,
    private readonly store: FileStateStore,
    private saved: StoredState,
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

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.saved.client;
  }
  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    this.saved = { ...this.saved, client: info };
    await this.store.save(this.saved);
  }
  tokens(): OAuthTokens | undefined {
    return this.saved.tokens;
  }
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    this.saved = { ...this.saved, tokens };
    await this.store.save(this.saved);
  }
  redirectToAuthorization(url: URL): void {
    this.onRedirect(url);
  }
  async saveCodeVerifier(v: string): Promise<void> {
    this.saved = { ...this.saved, codeVerifier: v };
    await this.store.save(this.saved);
  }
  codeVerifier(): string {
    if (!this.saved.codeVerifier) throw new Error('No PKCE code verifier saved');
    return this.saved.codeVerifier;
  }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'all') this.saved = {};
    else if (scope === 'client') delete this.saved.client;
    else if (scope === 'tokens') delete this.saved.tokens;
    else if (scope === 'verifier') delete this.saved.codeVerifier;
    await this.store.save(this.saved);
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
  const provider = new LoopbackOAuthProvider(loopback.redirectUrl, args.scope, store, await store.load(), (url) => {
    pendingCode = loopback.nextCode();
    process.stderr.write(`cadence-mcp: authorize this device in your browser:\n  ${url.toString()}\n`);
    if (!args.noBrowser) openBrowser(url.toString());
  });

  const remote = new StreamableHTTPClientTransport(args.mcpUrl, { authProvider: provider });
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
    await remote.terminateSession().catch(() => undefined);
    await remote.close().catch(() => undefined);
    await local.close().catch(() => undefined);
  };
  local.onclose = () => void shutdown();
  process.on('SIGINT', () => void shutdown().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().finally(() => process.exit(0)));

  await remote.start();
  await local.start();
}
