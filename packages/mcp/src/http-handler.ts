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
  instructions?: string;
  /** Allowed `Origin` values (DNS-rebinding defence). Default: the Tidemark public origin only. */
  allowedOrigins?: readonly string[];
  /** Per-token limits: 120 req/min overall, 30 writes/min, 10 `meals_preview_log`/min (04 §2.3 step 9). */
  rateLimiter?: RateLimiterPort;
  /** Never use SSE: POST answers in plain JSON and GET answers 405 (serverless hosts, tests). */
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
  /** Web-standard handler for `POST|GET|DELETE|OPTIONS /api/mcp` (Next.js route handlers, Hono, Workers…). */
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

/** This server never pushes messages, so on Vercel an open stream would sit idle until the function times out. */
function noStream(): Response {
  return jsonRpcError(405, -32000, 'No live SSE stream on this instance. Use POST for MCP requests.', { allow: 'POST, DELETE' });
}

const MCP_METHODS = 'GET, POST, DELETE, OPTIONS';
const OAUTH_METHODS = 'POST, OPTIONS';

function createOriginCors(allowedOrigins: readonly string[], methods: string) {
  const origins = new Set(allowedOrigins);
  const allows = (origin: string | null) => origin === null || origins.has(origin);
  const headers = (req: Request): { vary: string; [name: string]: string } => {
    const origin = req.headers.get('origin');
    if (origin === null || !allows(origin)) return { vary: 'Origin' };
    return {
      vary: 'Origin',
      'access-control-allow-origin': origin,
      'access-control-expose-headers': 'Mcp-Session-Id, WWW-Authenticate',
    };
  };
  return {
    allows,
    headers,
    preflight(req: Request): Response {
      if (!allows(req.headers.get('origin'))) return new Response(null, { status: 403, headers: headers(req) });
      return new Response(null, {
        status: 204,
        headers: {
          ...headers(req),
          'access-control-allow-methods': methods,
          'access-control-allow-headers': 'Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version, Accept',
          'access-control-max-age': '600',
        },
      });
    },
    decorate(req: Request, response: Response): Response {
      const { vary, ...corsHeaders } = headers(req);
      const responseHeaders = new Headers(response.headers);
      responseHeaders.append('vary', vary);
      for (const [name, value] of Object.entries(corsHeaders)) responseHeaders.set(name, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
    },
  };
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
 * `WebStandardStreamableHTTPServerTransport`. Requests reaching the MCP server are authenticated,
 * origin- and protocol-version-checked, rate-limited and scope-checked. Requests with session IDs
 * are also bound to `(user_id, client_id, family)`.
 */
export function createMcpHttpHandler(opts: McpHttpHandlerOptions): McpHttpHandler {
  const sessions = new Map<string, SessionEntry>();
  const catalog = opts.catalog ?? CADENCE_TOOL_CATALOG;
  const byName = new Map(catalog.map((d) => [d.name, d] as const));
  const supported = opts.supportedProtocolVersions ?? SUPPORTED_PROTOCOL_VERSIONS;
  const cors = createOriginCors(opts.allowedOrigins ?? [new URL(opts.oauth.issuer).origin], MCP_METHODS);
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

  async function dispatchStateless(req: Request, body: unknown, principal: McpPrincipal, sessionId: string | null): Promise<Response> {
    const server = createCadenceMcpServer({ executor: opts.executor, catalog, ...(opts.instructions !== undefined ? { instructions: opts.instructions } : {}) });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    let transportRequest = req;
    if (sessionId) {
      // OAuth storage already validated the cold session. Keep its ID out of the stateless SDK transport.
      const headers = new Headers(req.headers);
      headers.delete('mcp-session-id');
      transportRequest = new Request(req.url, { method: req.method, headers, signal: req.signal });
    }
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(transportRequest, { parsedBody: body, authInfo: authInfoFor(principal, sessionId) });
      if (sessionId) response.headers.set('mcp-session-id', sessionId);
      return response;
    } finally {
      await server.close();
    }
  }

  async function handle(req: Request): Promise<Response> {
    if (!cors.allows(req.headers.get('origin'))) return jsonRpcError(403, -32000, 'Forbidden origin');
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      return new Response(null, { status: 405, headers: { allow: MCP_METHODS } });
    }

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
      if (req.method === 'GET' && (!entry || opts.enableJsonResponse)) return noStream();
      if (!entry) {
        if (msgs.some((m) => isInitializeRequest(m))) {
          return jsonRpcError(400, -32600, 'Invalid Request: Server already initialized');
        }
        return dispatchStateless(req, body, principal, sessionId);
      }
      return entry.transport.handleRequest(req, {
        ...(req.method === 'POST' ? { parsedBody: body } : {}),
        authInfo: authInfoFor(principal, sessionId),
      });
    }

    const forbidden = scopeCheck(principal, msgs);
    if (forbidden) return forbidden;
    if (req.method === 'GET' && opts.enableJsonResponse) return noStream();
    if (req.method !== 'POST') {
      return jsonRpcError(400, -32000, 'Bad Request: Mcp-Session-Id header is required');
    }
    if (!msgs.some((m) => isInitializeRequest(m))) return dispatchStateless(req, body, principal, null);
    if (sessions.size >= maxSessions) return jsonRpcError(503, -32000, 'Too many active sessions');

    const initVersion = msgs.find((m) => m.method === 'initialize')?.params?.protocolVersion;
    let createdSid: string | null = null;
    const server = createCadenceMcpServer({ executor: opts.executor, catalog, ...(opts.instructions !== undefined ? { instructions: opts.instructions } : {}) });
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
      if (req.method === 'OPTIONS') return cors.preflight(req);
      try {
        return cors.decorate(req, await handle(req));
      } catch {
        return cors.decorate(req, jsonRpcError(500, -32603, 'Internal error'));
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
  corsHeaders(req: Request): Record<string, string>;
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
export function createOAuthRoutes(oauth: OAuthService, opts: { allowedOrigins?: readonly string[] } = {}): OAuthRoutes {
  const cors = createOriginCors(opts.allowedOrigins ?? [new URL(oauth.issuer).origin], OAUTH_METHODS);

  async function handle(req: Request, action: () => Promise<Response>): Promise<Response> {
    if (req.method === 'OPTIONS') return cors.preflight(req);
    try {
      return cors.decorate(req, await action());
    } catch (e) {
      return cors.decorate(req, oauthErrorResponse(e));
    }
  }

  const metadataResponse = (body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' },
    });
  return {
    corsHeaders: cors.headers,
    protectedResourceMetadata: () => metadataResponse(oauth.protectedResourceMetadata()),
    authorizationServerMetadata: () => metadataResponse(oauth.authorizationServerMetadata()),
    register(req, ctx = {}) {
      return handle(req, async () => {
        let body: unknown;
        try {
          body = JSON.parse(await req.text()) as unknown;
        } catch {
          throw new OAuthError('invalid_client_metadata', 'Body must be JSON');
        }
        const res = await oauth.registerClient(body, ctx);
        return new Response(JSON.stringify(res), { status: 201, headers: { 'content-type': 'application/json', ...NO_STORE } });
      });
    },
    token(req) {
      return handle(req, async () => {
        const res = await oauth.exchangeToken(await readForm(req), req.headers.get('authorization'));
        return new Response(JSON.stringify(res), { status: 200, headers: { 'content-type': 'application/json', ...NO_STORE } });
      });
    },
    revoke(req) {
      return handle(req, async () => {
        await oauth.revoke(await readForm(req), req.headers.get('authorization'));
        return new Response(null, { status: 200, headers: NO_STORE });
      });
    },
  };
}
