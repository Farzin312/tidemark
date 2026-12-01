/**
 * Distributed, PostgreSQL-backed rate limiting (`ops.rate_limit_buckets` via `rateLimitRepo`). Every web instance,
 * Vercel function invocation and container shares the same fixed-window counters, so limits hold across processes
 * with no Redis. Client IPs are never stored: buckets keyed by IP use an HMAC of the address (keyed by the session
 * secret) so the table cannot be reversed into an IP list.
 *
 * `CADENCE_DISABLE_RATE_LIMIT=true` turns enforcement off (specific tests only); the default is always on.
 */
import { createHash, createHmac } from 'node:crypto';
import { rateLimitRepo, type ScopedDb } from '@cadence/db';
import type { RateLimiterPort } from '@cadence/mcp';
import { AppError } from './errors';

export interface RateLimitPolicy {
  readonly limit: number;
  readonly windowS: number;
}

/** Production limits. Keys are `<bucket>:<subject>` where the subject is an IP hash, user id or OAuth family/IP key. */
export const RATE_LIMITS = {
  /** Per client IP, across every identifier. */
  'auth:login': { limit: 15, windowS: 5 * 60 },
  /**
   * Failed password attempts per (identifier, client IP) pair — keyed by an HMAC of both inside AuthService. Peeked
   * BEFORE any account lookup so real and unknown identifiers answer the same 429, and one attacker IP can never lock
   * the real owner out from their own network (MED-2 / LOW-2).
   */
  'auth:login_pair': { limit: 5, windowS: 15 * 60 },
  'auth:register': { limit: 10, windowS: 15 * 60 },
  'auth:demo': { limit: 10, windowS: 15 * 60 },
  /** Google OAuth start + callback, per client IP. */
  'auth:google': { limit: 30, windowS: 5 * 60 },
  'ai:command': { limit: 30, windowS: 60 },
  'ai:probe': { limit: 10, windowS: 60 },
  'ai:voice': { limit: 10, windowS: 60 },
  /** Photo analysis (meal / label / scale / workout) — each call ships up to 5 MB to a model. */
  'ai:vision': { limit: 6, windowS: 60 },
  /** Password change / account email+username change, per user (each attempt runs Argon2id verification). */
  'auth:account': { limit: 10, windowS: 15 * 60 },
  'write:bulk': { limit: 60, windowS: 60 },
  export: { limit: 10, windowS: 10 * 60 },
  /** Baseline for every other cookie-authenticated write. */
  write: { limit: 120, windowS: 60 },
  'oauth:register': { limit: 10, windowS: 60 * 60 },
  'oauth:token': { limit: 120, windowS: 60 },
  mcp: { limit: 120, windowS: 60 },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitBucket = keyof typeof RATE_LIMITS;

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: Date;
  readonly retryAfterS: number;
}

export function rateLimitingDisabled(): boolean {
  return process.env.CADENCE_DISABLE_RATE_LIMIT === 'true';
}

/** Standard headers: `X-RateLimit-*` (reset = Unix epoch seconds) plus `Retry-After` when the request was refused. */
export function rateLimitHeaders(r: RateLimitResult): Record<string, string> {
  return {
    'x-ratelimit-limit': String(r.limit),
    'x-ratelimit-remaining': String(r.remaining),
    'x-ratelimit-reset': String(Math.ceil(r.resetAt.getTime() / 1000)),
    ...(r.allowed ? {} : { 'retry-after': String(r.retryAfterS) }),
  };
}

/** A 429 `RATE_LIMITED` AppError that carries the rate-limit headers for the HTTP layer. */
export function rateLimitedError(r: RateLimitResult): AppError {
  return new AppError('RATE_LIMITED', 'Too many requests. Try again later.', 429, {
    retryAfterS: r.retryAfterS,
    details: { limit: r.limit, reset_at: r.resetAt.toISOString() },
    headers: rateLimitHeaders(r),
  });
}

export class PgRateLimiter implements RateLimiterPort {
  readonly #db: ScopedDb;
  readonly #now: () => Date;
  readonly #ipKey: Buffer;

  constructor(db: ScopedDb, opts: { now?: () => Date; ipHashSecret?: string } = {}) {
    this.#db = db;
    this.#now = opts.now ?? (() => new Date());
    this.#ipKey = createHash('sha256').update(`cadence-rate-limit-ip:${opts.ipHashSecret ?? ''}`).digest();
  }

  /** Non-reversible, instance-keyed identifier for a client IP (hex, 32 chars). */
  hashIp(ip: string): string {
    return createHmac('sha256', this.#ipKey).update(ip.trim().toLowerCase()).digest('hex').slice(0, 32);
  }

  /** Consume one hit from `key` (already namespaced) against an explicit policy. */
  async consumeKey(key: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    const now = this.#now();
    if (rateLimitingDisabled()) {
      const windowMs = policy.windowS * 1000;
      return { allowed: true, limit: policy.limit, remaining: policy.limit, resetAt: new Date(Math.floor(now.getTime() / windowMs) * windowMs + windowMs), retryAfterS: 0 };
    }
    const d = await this.#db.withSystemTransaction((tx) =>
      rateLimitRepo.consumeRateLimit(tx, { key: key.slice(0, 200), limit: policy.limit, windowSeconds: policy.windowS, now }),
    );
    return { allowed: d.allowed, limit: d.limit, remaining: d.remaining, resetAt: d.resetAt, retryAfterS: d.retryAfterS };
  }

  /** Read the current window of `key` WITHOUT consuming a hit (`allowed` = one more hit would still fit). */
  async peekKey(key: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    const now = this.#now();
    if (rateLimitingDisabled()) {
      const windowMs = policy.windowS * 1000;
      return { allowed: true, limit: policy.limit, remaining: policy.limit, resetAt: new Date(Math.floor(now.getTime() / windowMs) * windowMs + windowMs), retryAfterS: 0 };
    }
    const d = await this.#db.withSystemTransaction((tx) =>
      rateLimitRepo.getRateLimit(tx, { key: key.slice(0, 200), limit: policy.limit, windowSeconds: policy.windowS, now }),
    );
    return { allowed: d.allowed, limit: d.limit, remaining: d.remaining, resetAt: d.resetAt, retryAfterS: d.retryAfterS };
  }

  /** Consume one hit from `<bucket>:<subject>` using the production policy for that bucket. */
  consume(bucket: RateLimitBucket, subject: string): Promise<RateLimitResult>;
  /** `RateLimiterPort` (used by `@cadence/mcp` for DCR and the MCP resource server). */
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
  consume(keyOrBucket: string, limitOrSubject: number | string, windowMs?: number): Promise<RateLimitResult> {
    if (typeof limitOrSubject === 'string') {
      const bucket = keyOrBucket as RateLimitBucket;
      return this.consumeKey(`${bucket}:${limitOrSubject}`, RATE_LIMITS[bucket]);
    }
    return this.#consumePort(keyOrBucket, limitOrSubject, windowMs ?? 60_000);
  }

  /** Maps `@cadence/mcp` keys onto Cadence's bucket namespace (`dcr:<ip>` → `oauth:register:<ipHash>`, `mcp:all:<family>` → `mcp:<family>`). */
  #consumePort(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    if (key.startsWith('dcr:')) return this.consumeKey(`oauth:register:${this.hashIp(key.slice(4))}`, RATE_LIMITS['oauth:register']);
    if (key.startsWith('mcp:all:')) return this.consumeKey(`mcp:${key.slice(8)}`, RATE_LIMITS.mcp);
    return this.consumeKey(key, { limit, windowS: Math.max(1, Math.round(windowMs / 1000)) });
  }

  /** Delete expired windows (maintenance sweep). */
  prune(): Promise<number> {
    return this.#db.withSystemTransaction((tx) => rateLimitRepo.pruneExpiredRateLimits(tx, this.#now()));
  }
}
