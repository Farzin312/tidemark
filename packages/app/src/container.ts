/**
 * Composition root: one pool, one ScopedDb, the auth service, the PostgreSQL-backed rate limiter, circuit breakers,
 * the MCP OAuth service + Streamable HTTP handler, and the application deps every service receives. The web app keeps
 * a single instance per process (globalThis singleton in `apps/web/src/server/container.ts`).
 *
 * Multi-user isolation: in `multi_user` mode the container probes once whether the `cadence_app` role exists and the
 * login role may assume it. When it can (local / self-hosted Postgres 16), user transactions run as `cadence_app` so
 * Postgres RLS backs up ScopedDb's tenant-scoped queries. On managed Postgres where that role cannot be created
 * (e.g. Supabase), isolation relies on ScopedDb's mandatory `user_id` scoping + composite owner FKs — EXCEPT in
 * `multi_user` + `production`, where the probe is mandatory: if RLS cannot be enforced, user transactions fail closed
 * with 503 instead of silently running without the database backstop.
 */
import { CircuitBreakerRegistry } from '@cadence/agent';
import { createKeyring, loadMasterKey, type Keyring } from '@cadence/crypto';
import { createPool, pgErrorInfo, ScopedDb, type IsolationLevel, type Pool, type UserTx } from '@cadence/db';
import { OpenFoodFactsClient, UsdaFdcClient } from '@cadence/food-sources';
import { buildMcpInstructions, createMcpHttpHandler, createOAuthRoutes, mcpResourceDocumentationUrl, OAuthService, type McpHttpHandler, type OAuthRoutes } from '@cadence/mcp';
import { AuthService } from './auth';
import { AppError } from './errors';
import { GoogleAuthService, type GoogleIdTokenVerifier } from './google-auth';
import { loadConfig, type AppConfig } from './config';
import { uuidv7, type AppDeps } from './core';
import { clientIpOf } from './http-guards';
import { runMaintenanceSweep, type MaintenanceSweepResult } from './maintenance';
import { McpToolExecutor, PgOAuthStore } from './mcp/ports';
import { PgRateLimiter, rateLimitedError, rateLimitHeaders, type RateLimitBucket, type RateLimitResult } from './rate-limit';
import type { CommandDeps } from './services/command';

export interface AppContainerOptions {
  config?: Partial<AppConfig>;
  /** Reuse an existing pool (tests); otherwise one is created from `DATABASE_URL`. */
  pool?: Pool;
  poolMax?: number;
  now?: () => Date;
  /**
   * Postgres RLS enforcement for user transactions. `'auto'` (default) probes for the `cadence_app` role in
   * `multi_user` mode and stays off in `single_user` mode.
   */
  enforceRls?: boolean | 'auto';
  /** Return plain JSON from `/api/mcp` POST instead of SSE (tests). */
  mcpJsonResponse?: boolean;
  /** Google sign-in seams (tests): token-endpoint `fetch` and ID-token verifier. */
  google?: { fetch?: typeof fetch; verifyIdToken?: GoogleIdTokenVerifier };
}

export interface AppContainer {
  readonly config: AppConfig;
  readonly pool: Pool;
  readonly db: ScopedDb;
  readonly deps: CommandDeps;
  readonly auth: AuthService;
  /** "Sign in with Google" (OAuth 2.0 + PKCE S256 + OIDC); `enabled` only when the client id + secret are configured. */
  readonly googleAuth: GoogleAuthService;
  /** Distributed PostgreSQL rate limiter (also the `RateLimiterPort` for OAuth DCR and the MCP resource server). */
  readonly rateLimiter: PgRateLimiter;
  readonly breakers: CircuitBreakerRegistry;
  readonly oauth: OAuthService;
  readonly oauthStore: PgOAuthStore;
  readonly oauthRoutes: OAuthRoutes;
  readonly mcp: McpHttpHandler;
  /** Consume one hit of `<bucket>:<subject>`; never throws on excess (check `allowed`). */
  rateLimit(bucket: RateLimitBucket, subject: string): Promise<RateLimitResult>;
  /** Like `rateLimit`, but throws 429 `RATE_LIMITED` (carrying `Retry-After` + `X-RateLimit-*` headers) on excess. */
  enforceRateLimit(bucket: RateLimitBucket, subject: string): Promise<RateLimitResult>;
  /** Non-reversible, instance-keyed hash of a client IP for IP-keyed buckets and audit rows. */
  hashClientIp(ip: string): string;
  /** Prune expired rate-limit windows, OAuth codes/tokens, idempotency keys and stale previews (cron). */
  runMaintenanceSweep(): Promise<MaintenanceSweepResult>;
  close(): Promise<void>;
}

const RLS_ROLE_ERRCODES = new Set(['22023', '42704', '42501']);

/**
 * Fail-closed RLS wrapper for `multi_user` + `production`: enforces `SET LOCAL ROLE cadence_app` inside every user
 * transaction with no separate startup probe or sticky failure cache. Only genuine role/privilege failures mentioning
 * `cadence_app` translate to 503.
 */
class MandatoryRlsScopedDb extends ScopedDb {
  constructor(pool: Pool) {
    super(pool, { enforceRls: true });
  }

  get rlsReady(): Promise<boolean> {
    return Promise.resolve(true);
  }

  override async withUserTransaction<T>(userId: string, fn: (tx: UserTx) => Promise<T>, opts: { isolation?: IsolationLevel; readOnly?: boolean } = {}): Promise<T> {
    try {
      return await super.withUserTransaction(userId, fn, opts);
    } catch (err) {
      const info = pgErrorInfo(err);
      if (info.code && RLS_ROLE_ERRCODES.has(info.code) && /cadence_app/i.test(info.message)) {
        throw new AppError('INTERNAL_ERROR', 'Database tenant isolation (RLS) is unavailable', 503);
      }
      throw err;
    }
  }
}

/**
 * Lazy RLS wrapper for non-production `multi_user`: probes `cadence_app` on first user transaction instead of at
 * container startup, and only caches definitive PostgreSQL responses (transient connection errors retry next call).
 */
class AdaptiveRlsScopedDb extends ScopedDb {
  readonly #rlsDb: ScopedDb;
  readonly #probeFn: () => Promise<boolean>;
  #resolved: boolean | null = null;
  #inFlight: Promise<boolean> | null = null;
  #enforce = false;

  constructor(pool: Pool, probe: () => Promise<boolean>) {
    super(pool, { enforceRls: false });
    this.#rlsDb = new ScopedDb(pool, { enforceRls: true });
    this.#probeFn = probe;
  }

  async #resolve(): Promise<boolean> {
    if (this.#resolved !== null) return this.#resolved;
    if (!this.#inFlight) {
      this.#inFlight = this.#probeFn()
        .then((v) => {
          this.#resolved = v;
          this.#enforce = v;
          return v;
        })
        .catch((err: unknown) => {
          console.warn(
            '[cadence] RLS role probe failed; relying on ScopedDb tenant scoping until retry',
            err instanceof Error ? err.message : err,
          );
          return false;
        })
        .finally(() => {
          this.#inFlight = null;
        });
    }
    return this.#inFlight;
  }

  /** Resolves to whether user transactions run under the RLS-enforced `cadence_app` role. */
  get rlsReady(): Promise<boolean> {
    return this.#resolve();
  }

  override get enforcesRls(): boolean {
    return this.#enforce;
  }

  override async withUserTransaction<T>(userId: string, fn: (tx: UserTx) => Promise<T>, opts: { isolation?: IsolationLevel; readOnly?: boolean } = {}): Promise<T> {
    if (await this.#resolve()) return this.#rlsDb.withUserTransaction(userId, fn, opts);
    return super.withUserTransaction(userId, fn, opts);
  }
}

/** True when `cadence_app` exists and the current login role is a member (or superuser) and may `SET ROLE` to it. */
async function probeRlsRole(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ member: boolean }>(`SELECT pg_has_role(current_user, oid, 'MEMBER') AS member FROM pg_roles WHERE rolname = 'cadence_app'`);
  return rows[0]?.member === true;
}

function buildKeyring(config: AppConfig): Keyring | null {
  if (!config.masterKeyB64) return null;
  try {
    return createKeyring({ masterKey: loadMasterKey(config.masterKeyB64) });
  } catch {
    // Invalid master key: BYOM key storage is disabled (routes answer 422 POLICY_DENIED) rather than crash startup.
    return null;
  }
}

function buildOff(config: AppConfig): OpenFoodFactsClient | null {
  if (!config.offEnabled) return null;
  try {
    return new OpenFoodFactsClient({ userAgent: config.offUserAgent });
  } catch {
    return null;
  }
}

/** USDA FDC text search for runtime read-only candidates; only when an API key is configured (never logged). */
function buildUsda(config: AppConfig): UsdaFdcClient | null {
  if (!config.usdaApiKey) return null;
  try {
    return new UsdaFdcClient({ apiKey: config.usdaApiKey, timeoutMs: 4_000 });
  } catch {
    return null;
  }
}

function buildDb(pool: Pool, config: AppConfig, mode: boolean | 'auto'): ScopedDb {
  if (mode === true || mode === false) return new ScopedDb(pool, { enforceRls: mode });
  if (config.mode !== 'multi_user') return new ScopedDb(pool, { enforceRls: false });
  if (config.appEnv === 'production') return new MandatoryRlsScopedDb(pool);
  return new AdaptiveRlsScopedDb(pool, () => probeRlsRole(pool));
}

/** Re-emit a Response with extra headers (route Responses may have immutable header lists). */
function withHeaders(res: Response, headers: Record<string, string>): Response {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

/** OAuth token endpoint limited per client IP (`oauth:token:<ipHash>`, 120/min) with RFC 6749-shaped 429 bodies. */
function rateLimitedOAuthRoutes(inner: OAuthRoutes, limiter: PgRateLimiter): OAuthRoutes {
  return {
    ...inner,
    async token(req) {
      if (req.method === 'OPTIONS') return inner.token(req);
      const r = await limiter.consume('oauth:token', limiter.hashIp(clientIpOf(req)));
      if (!r.allowed) {
        return new Response(JSON.stringify({ error: 'temporarily_unavailable', error_description: `Too many token requests; retry in ${r.retryAfterS}s` }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...rateLimitHeaders(r), ...inner.corsHeaders(req) },
        });
      }
      return withHeaders(await inner.token(req), rateLimitHeaders(r));
    },
  };
}

export function defaultPoolMax(): number {
  const fromEnv = Number(process.env.CADENCE_DB_POOL_MAX);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  // Serverless (Vercel Fluid Compute) instances share a transaction pooler (e.g. Supabase Supavisor): keep it small.
  return process.env.VERCEL ? 3 : 10;
}

export function createAppContainer(options: AppContainerOptions = {}): AppContainer {
  const config = loadConfig(options.config ?? {});
  const ownsPool = !options.pool;
  const pool = options.pool ?? createPool({ ...(config.databaseUrl ? { connectionString: config.databaseUrl } : {}), max: options.poolMax ?? defaultPoolMax(), applicationName: 'cadence-web' });
  const db = buildDb(pool, config, options.enforceRls ?? 'auto');
  const now = options.now ?? (() => new Date());
  const rateLimiter = new PgRateLimiter(db, { now, ...(config.sessionSecret ? { ipHashSecret: config.sessionSecret } : {}) });
  const breakers = new CircuitBreakerRegistry();
  const base: AppDeps = { db, config, keyring: buildKeyring(config), off: buildOff(config), usda: buildUsda(config), now };
  const deps: CommandDeps = { ...base, breakers };
  const oauthStore = new PgOAuthStore(db);
  // RFC 9728 `resource_documentation` points at the canonical in-app connected-apps page (derived from CADENCE_PUBLIC_URL only).
  const resourceDocumentation = mcpResourceDocumentationUrl(config.publicUrl);
  const oauth = new OAuthService({
    publicUrl: config.publicUrl, resourcePath: '/api/mcp', resourceName: 'Tidemark', dcrMode: 'open', now, newId: () => uuidv7(now().getTime()),
    ...(resourceDocumentation ? { resourceDocumentation } : {}),
  }, { store: oauthStore, rateLimiter });
  const allowedOrigins = [
    new URL(config.publicUrl).origin, 'https://chatgpt.com', 'https://chat.openai.com', 'https://claude.ai',
    ...(process.env.CADENCE_MCP_ALLOWED_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
  ];
  const mcp = createMcpHttpHandler({
    oauth,
    executor: new McpToolExecutor(base),
    instructions: buildMcpInstructions(config.publicUrl),
    rateLimiter,
    allowedOrigins,
    enableJsonResponse: Boolean(process.env.VERCEL) || options.mcpJsonResponse === true,
  });
  const auth = new AuthService(db, config, now);
  const googleAuth = new GoogleAuthService({
    db,
    config,
    auth,
    now,
    ...(options.google?.fetch ? { fetch: options.google.fetch } : {}),
    ...(options.google?.verifyIdToken ? { verifyIdToken: options.google.verifyIdToken } : {}),
  });
  return {
    config,
    pool,
    db,
    deps,
    auth,
    googleAuth,
    rateLimiter,
    breakers,
    oauth,
    oauthStore,
    oauthRoutes: rateLimitedOAuthRoutes(createOAuthRoutes(oauth, { allowedOrigins }), rateLimiter),
    mcp,
    rateLimit: (bucket, subject) => rateLimiter.consume(bucket, subject),
    async enforceRateLimit(bucket, subject) {
      const r = await rateLimiter.consume(bucket, subject);
      if (!r.allowed) throw rateLimitedError(r);
      return r;
    },
    hashClientIp: (ip) => rateLimiter.hashIp(ip),
    runMaintenanceSweep: () => runMaintenanceSweep(db, rateLimiter, now),
    async close() {
      await mcp.closeAll();
      if (ownsPool) await pool.end();
    },
  };
}
