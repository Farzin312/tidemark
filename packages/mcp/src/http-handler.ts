import { createHash, randomBytes } from 'node:crypto';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { SUPPORTED_PROTOCOL_VERSIONS, isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { OAuthError, type McpPrincipal, type RateLimiterPort } from './oauth/types';
import type { OAuthService } from './oauth/service';
import { PRINCIPAL_KEY, SESSION_REF_KEY, createCadenceMcpServer, type McpToolExecutorPort } from './server';
import { CADENCE_TOOL_CATALOG, missingScopes, type McpToolDescriptor } from './tools/catalog';

export interface McpHttpHandlerOptions {
  oauth: OAuthService;
  executor: McpToolExecutorPort;
  catalog?: readonly McpToolDescriptor[];
  /** Allowed `Origin` values (DNS-rebinding defence). Default: the Cadence public origin only. */
  allowedOrigins?: readonly string[];
  /** Per-token limits: 120 req/min overall, 30 writes/min, 10 `meals_preview_log`/min (04 §2.3 step 9). */
  rateLimiter?: RateLimiterPort;
  /** Return plain JSON instead of SSE for POST responses (tests / simple hosts). */
  enableJsonResponse?: boolean;
  supportedProtocolVersions?: readonly string[];
  /** Upper bound on live in-memory sessions in this process. */
  maxSessions?: number;
}

interface SessionEntry {
  transport: WebStandardStreamableHTTPServerTransport;
  server: McpServer;
  userId: string;
  clientRowId: string;
  familyId: string;
}

export interface McpHttpHandler {
  /** Web-standard handler for `POST|GET|DELETE /api/mcp` (Next.js route handlers, Hono, Workers…). */
  handle(req: Request): Promise<Response>;
  sessionCount(): number;
  closeAll(): Promise<void>;
}

function jsonRpcError(status: number, code: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function sessionRef(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
}

type JsonRpcLike = { method?: unknown; params?: { name?: unknown; arguments?: unknown; protocolVersion?: unknown } };

function messagesOf(body: unknown): JsonRpcLike[] {
  if (Array.isArray(body)) return body.filter((m): m is JsonRpcLike => typeof m === 'object' && m !== null);
  return typeof body === 'object' && body !== null ? [body as JsonRpcLike] : [];
}

/**
 * Streamable HTTP Resource Server for `/api/mcp` (04 §2.3), built on the SDK's
 * `WebStandardStreamableHTTPServerTransport` (stateful sessions). Every request is authenticated
 * (OAuth bearer, RFC 8707 audience), session-bound to `(user_id, client_id, family)`, origin- and
 * protocol-version-checked, rate-limited and scope-checked BEFORE it reaches the MCP server.
 */
export function createMcpHttpHandler(opts: McpHttpHandlerOptions): McpHttpHandler {
  const sessions = new Map<string, SessionEntry>();
  const catalog = opts.catalog ?? CADENCE_TOOL_CATALOG;
  const byName = new Map(catalog.map((d) => [d.name, d] as const));
  const supported = opts.supportedProtocolVersions ?? SUPPORTED_PROTOCOL_VERSIONS;
  const allowedOrigins = new Set(opts.allowedOrigins ?? [new URL(opts.oauth.issuer).origin]);
  const maxSessions = opts.maxSessions ?? 1000;

  const authInfoFor = (p: McpPrincipal, sid: string | null): AuthInfo => ({
    // The bearer token is consumed here and never forwarded downstream (no token passthrough).
    token: '[redacted]',
    clientId: p.clientId,
    scopes: [...p.scopes],
    expiresAt: Math.floor(p.expiresAt.getTime() / 1000),
    resource: new URL(opts.oauth.resource),
    extra: { [PRINCIPAL_KEY]: p, [SESSION_REF_KEY]: sid ? sessionRef(sid) : null },
  });

  async function rateLimit(p: McpPrincipal, msgs: JsonRpcLike[]): Promise<Response | null> {
    const rl = opts.rateLimiter;
    if (!rl) return null;
    const checks: Array<[string, number]> = [[`mcp:all:${p.familyId}`, 120]];
    for (const m of msgs) {
      if (m.method !== 'tools/call' || typeof m.params?.name !== 'string') continue;
      const d = byName.get(m.params.name);
      if (d && !d.annotations.readOnlyHint) checks.push([`mcp:write:${p.familyId}`, 30]);
      if (m.params.name === 'meals_preview_log') checks.push([`mcp:preview:${p.familyId}`, 10]);
    }
    for (const [key, limit] of checks) {
      const r = await rl.consume(key, limit, 60_000);
      if (!r.allowed) return jsonRpcError(429, -32000, 'Rate limited', { 'retry-after': String(r.retryAfterS) });
    }
    return null;
  }

  function scopeCheck(p: McpPrincipal, msgs: JsonRpcLike[]): Response | null {
    const needed = new Set<string>();
    for (const m of msgs) {
      if (m.method !== 'tools/call' || typeof m.params?.name !== 'string') continue;
      const d = byName.get(m.params.name);
      if (!d) continue; // unknown tool → JSON-RPC -32602 from the server
      for (const s of missingScopes(d.requiredScopes(m.params.arguments ?? {}), p.scopes)) needed.add(s);
    }
    if (needed.size === 0) return null;
    return new Response(
      JSON.stringify({ error: 'insufficient_scope', error_description: `Required scope: ${[...needed].join(' ')}` }),
      {
        status: 403,
        headers: { 'content-type': 'application/json', 'www-authenticate': opts.oauth.insufficientScopeChallenge([...needed]) },
      },
    );
  }

  async function handle(req: Request): Promise<Response> {
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      return new Response(null, { status: 405, headers: { allow: 'GET, POST, DELETE' } });
    }
    const origin = req.headers.get('origin');
    if (origin && !allowedOrigins.has(origin)) return jsonRpcError(403, -32000, 'Forbidden origin');

    const auth = await opts.oauth.authenticateBearer(req.headers.get('authorization'));
    if (!auth.ok) {
      return new Response(JSON.stringify({ error: auth.error, error_description: 'Authentication required' }), {
        status: 401,
        headers: { 'content-type': 'application/json', 'www-authenticate': auth.wwwAuthenticate },
      });
    }
    const principal = auth.principal;

    const protocolVersion = req.headers.get('mcp-protocol-version');
    if (protocolVersion && !supported.includes(protocolVersion)) {
      return jsonRpcError(400, -32000, `Unsupported MCP-Protocol-Version: ${protocolVersion}`);
    }

    let body: unknown;
    if (req.method === 'POST') {
      try {
        body = JSON.parse(await req.text()) as unknown;
      } catch {
        return jsonRpcError(400, -32700, 'Parse error');
      }
    }
    const msgs = messagesOf(body);

    const limited = await rateLimit(principal, msgs);
    if (limited) return limited;
    const sessionId = req.headers.get('mcp-session-id');
    if (sessionId) {
      // Session binding: (user_id, client_id, family) must match, otherwise 404 → client re-initialises.
      const check = await opts.oauth.validateMcpSession(principal, sessionId);
      const entry = sessions.get(sessionId);
      if (
        !check.ok ||
        (entry && (entry.userId !== principal.userId || entry.clientRowId !== principal.clientRowId || entry.familyId !== principal.familyId))
      ) {
        return jsonRpcError(404, -32001, 'Session not found');
      }
      const forbidden = scopeCheck(principal, msgs);
      if (forbidden) return forbidden;
      if (req.method === 'DELETE') {
        await opts.oauth.terminateMcpSession(principal, sessionId);
        if (!entry) return new Response(null, { status: 200 });
        const res = await entry.transport.handleRequest(req, { authInfo: authInfoFor(principal, sessionId) });
        sessions.delete(sessionId);
        return res;
      }
      if (!entry) {
        if (req.method === 'GET') {
          return jsonRpcError(405, -32000, 'No live SSE stream on this instance. Use POST for MCP requests.', { allow: 'POST, DELETE' });
        }
        if (msgs.some((m) => isInitializeRequest(m))) {
          return jsonRpcError(400, -32600, 'Invalid Request: Server already initialized');
        }
        // OAuth storage owns the session. A cold process only needs an SDK transport for this request.
        const server = createCadenceMcpServer({ executor: opts.executor, catalog });
        const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
        const headers = new Headers(req.headers);
        headers.delete('mcp-session-id');
        const transportRequest = new Request(req.url, { method: req.method, headers, signal: req.signal });
        try {
          await server.connect(transport);
          const response = await transport.handleRequest(transportRequest, { parsedBody: body, authInfo: authInfoFor(principal, sessionId) });
          const responseHeaders = new Headers(response.headers);
          responseHeaders.set('mcp-session-id', sessionId);
          return new Response(response.body, { status: response.status, headers: responseHeaders });
        } finally {
          await server.close();
        }
      }
      return entry.transport.handleRequest(req, {
        ...(req.method === 'POST' ? { parsedBody: body } : {}),
        authInfo: authInfoFor(principal, sessionId),
      });
    }

    const forbidden = scopeCheck(principal, msgs);
    if (forbidden) return forbidden;
    if (req.method !== 'POST' || !msgs.some((m) => isInitializeRequest(m))) {
      return jsonRpcError(400, -32000, 'Bad Request: Mcp-Session-Id header is required');
    }
    if (sessions.size >= maxSessions) return jsonRpcError(503, -32000, 'Too many active sessions');

    const initVersion = msgs.find((m) => m.method === 'initialize')?.params?.protocolVersion;
    let createdSid: string | null = null;
    const server = createCadenceMcpServer({ executor: opts.executor, catalog });
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomBytes(32).toString('base64url'),
      ...(opts.enableJsonResponse ? { enableJsonResponse: true } : {}),
      onsessioninitialized: async (sid) => {
        createdSid = sid;
        await opts.oauth.createMcpSession(principal, sid, typeof initVersion === 'string' ? initVersion : protocolVersion);
        sessions.set(sid, { transport, server, userId: principal.userId, clientRowId: principal.clientRowId, familyId: principal.familyId });
      },
      onsessionclosed: (sid) => {
        sessions.delete(sid);
      },
    });
    transport.onclose = () => {
      if (createdSid) sessions.delete(createdSid);
    };
    await server.connect(transport);
    return transport.handleRequest(req, { parsedBody: body, authInfo: authInfoFor(principal, null) });
  }

  return {
    handle: async (req) => {
      try {
        return await handle(req);
      } catch {
        return jsonRpcError(500, -32603, 'Internal error');
      }
    },
    sessionCount: () => sessions.size,
    closeAll: async () => {
      const entries = [...sessions.values()];
      sessions.clear();
      await Promise.all(entries.map((e) => e.server.close().catch(() => undefined)));
    },
  };
}

// ─────────────────────────────────────────── OAuth HTTP routes (well-known, register, token, revoke)

const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

function oauthErrorResponse(e: unknown): Response {
  const err = e instanceof OAuthError ? e : new OAuthError('server_error', 'Unexpected error', 500);
  const headers: Record<string, string> = { 'content-type': 'application/json', ...NO_STORE };
  if (err.status === 401) headers['www-authenticate'] = 'Basic realm="cadence-oauth"';
  return new Response(JSON.stringify(err.toJSON()), { status: err.status, headers });
}

async function readForm(req: Request): Promise<URLSearchParams> {
  const ct = req.headers.get('content-type') ?? '';
  if (!ct.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    throw new OAuthError('invalid_request', 'Content-Type must be application/x-www-form-urlencoded');
  }
  return new URLSearchParams(await req.text());
}

export interface OAuthRoutes {
  protectedResourceMetadata(req: Request): Response;
  authorizationServerMetadata(req: Request): Response;
  register(req: Request, ctx?: { ipKey?: string }): Promise<Response>;
  token(req: Request): Promise<Response>;
  revoke(req: Request): Promise<Response>;
}

/**
 * Web-standard handlers for the non-UI OAuth endpoints. `/oauth/authorize` is rendered by the web
 * app (session cookie + consent screen) using `OAuthService.validateAuthorizationRequest` and
 * `OAuthService.decideAuthorization`.
 */
export function createOAuthRoutes(oauth: OAuthService): OAuthRoutes {
  const metadataResponse = (body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' },
    });
  return {
    protectedResourceMetadata: () => metadataResponse(oauth.protectedResourceMetadata()),
    authorizationServerMetadata: () => metadataResponse(oauth.authorizationServerMetadata()),
    async register(req, ctx = {}) {
      try {
        let body: unknown;
        try {
          body = JSON.parse(await req.text()) as unknown;
        } catch {
          throw new OAuthError('invalid_client_metadata', 'Body must be JSON');
        }
        const res = await oauth.registerClient(body, ctx);
        return new Response(JSON.stringify(res), { status: 201, headers: { 'content-type': 'application/json', ...NO_STORE } });
      } catch (e) {
        return oauthErrorResponse(e);
      }
    },
    async token(req) {
      try {
        const res = await oauth.exchangeToken(await readForm(req), req.headers.get('authorization'));
        return new Response(JSON.stringify(res), { status: 200, headers: { 'content-type': 'application/json', ...NO_STORE } });
      } catch (e) {
        return oauthErrorResponse(e);
      }
    },
    async revoke(req) {
      try {
        await oauth.revoke(await readForm(req), req.headers.get('authorization'));
        return new Response(null, { status: 200, headers: NO_STORE });
      } catch (e) {
        return oauthErrorResponse(e);
      }
    },
  };
}
