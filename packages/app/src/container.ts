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
import { createPool, ScopedDb, type IsolationLevel, type Pool, type UserTx } from '@cadence/db';
import { OpenFoodFactsClient } from '@cadence/food-sources';
import { createMcpHttpHandler, createOAuthRoutes, OAuthService, type McpHttpHandler, type OAuthRoutes } from '@cadence/mcp';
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

/**
 * ScopedDb whose RLS enforcement is decided by an async probe at startup. User transactions wait for the probe (one
 * round-trip, once per process); system transactions never switch roles and are unaffected.
 */
class AdaptiveRlsScopedDb extends ScopedDb {
  readonly #rlsDb: ScopedDb;
  readonly #probe: Promise<boolean>;
  readonly #failClosed: boolean;
  #enforce = false;

  /** `failClosed`: when the probe resolves false (or errors), user transactions throw 503 instead of running without RLS. */
  constructor(pool: Pool, probe: () => Promise<boolean>, opts: { failClosed?: boolean } = {}) {
    super(pool, { enforceRls: false });
    this.#rlsDb = new ScopedDb(pool, { enforceRls: true });
    this.#failClosed = opts.failClosed === true;
    this.#probe = probe()
      .catch((err: unknown) => {
        console.warn(
          `[cadence] RLS role probe failed; ${this.#failClosed ? 'user transactions will fail closed' : 'relying on ScopedDb tenant scoping'}`,
          err instanceof Error ? err.message : err,
        );
        return false;
      })
      .then((v) => (this.#enforce = v));
  }

  /** Resolves to whether user transactions run under the RLS-enforced `cadence_app` role. */
  get rlsReady(): Promise<boolean> {
    return this.#probe;
  }

  override get enforcesRls(): boolean {
    return this.#enforce;
  }

  override async withUserTransaction<T>(userId: string, fn: (tx: UserTx) => Promise<T>, opts: { isolation?: IsolationLevel; readOnly?: boolean } = {}): Promise<T> {
    if (await this.#probe) return this.#rlsDb.withUserTransaction(userId, fn, opts);
    if (this.#failClosed) throw new AppError('INTERNAL_ERROR', 'Database tenant isolation (RLS) is unavailable', 503);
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

function buildDb(pool: Pool, config: AppConfig, mode: boolean | 'auto'): ScopedDb {
  if (mode === true || mode === false) return new ScopedDb(pool, { enforceRls: mode });
  if (config.mode !== 'multi_user') return new ScopedDb(pool, { enforceRls: false });
  return new AdaptiveRlsScopedDb(pool, () => probeRlsRole(pool), { failClosed: config.appEnv === 'production' });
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
      const r = await limiter.consume('oauth:token', limiter.hashIp(clientIpOf(req)));
      if (!r.allowed) {
        return new Response(JSON.stringify({ error: 'temporarily_unavailable', error_description: `Too many token requests; retry in ${r.retryAfterS}s` }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...rateLimitHeaders(r) },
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
  const base: AppDeps = { db, config, keyring: buildKeyring(config), off: buildOff(config), now };
  const deps: CommandDeps = { ...base, breakers };
  const oauthStore = new PgOAuthStore(db);
  const oauth = new OAuthService({ publicUrl: config.publicUrl, resourcePath: '/api/mcp', dcrMode: 'open', now, newId: () => uuidv7(now().getTime()) }, { store: oauthStore, rateLimiter });
  const mcp = createMcpHttpHandler({
    oauth,
    executor: new McpToolExecutor(base),
    rateLimiter,
    allowedOrigins: [new URL(config.publicUrl).origin],
    ...(options.mcpJsonResponse ? { enableJsonResponse: true } : {}),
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
    oauthRoutes: rateLimitedOAuthRoutes(createOAuthRoutes(oauth), rateLimiter),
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
