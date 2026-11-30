import type { Queryable } from '../scoped-db';

export interface ConsumeRateLimitInput {
  readonly key: string;
  readonly limit: number;
  readonly windowSeconds: number;
  readonly now?: Date;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly count: number;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: Date;
  readonly retryAfterS: number;
}

/**
 * Atomic PostgreSQL fixed-window rate limiter backed by `ops.rate_limit_buckets`.
 * Persists across Vercel serverless invocations and multi-container deployments with zero Redis.
 */
export async function consumeRateLimit(db: Queryable, opts: ConsumeRateLimitInput): Promise<RateLimitDecision> {
  const now = opts.now ?? new Date();
  const windowMs = Math.max(1, Math.floor(opts.windowSeconds)) * 1000;
  const limit = Math.max(1, Math.floor(opts.limit));
  const nowMs = now.getTime();
  const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
  const windowStart = new Date(windowStartMs);
  const resetAt = new Date(windowStartMs + windowMs);

  const { rows } = await db.query<{ hits: number }>(
    `INSERT INTO ops.rate_limit_buckets (bucket_key, window_start, expires_at, hits)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (bucket_key, window_start)
     DO UPDATE SET hits = ops.rate_limit_buckets.hits + 1
     RETURNING hits`,
    [opts.key, windowStart.toISOString(), resetAt.toISOString()],
  );
  const count = rows[0]?.hits ?? 1;
  const remaining = Math.max(0, limit - count);
  const allowed = count <= limit;
  const retryAfterS = allowed ? 0 : Math.max(1, Math.ceil((resetAt.getTime() - nowMs) / 1000));
  return { allowed, count, limit, remaining, resetAt, retryAfterS };
}

/** Delete expired rate-limit windows; safe to run on a schedule or maintenance sweep. */
export async function pruneExpiredRateLimits(db: Queryable, now: Date = new Date()): Promise<number> {
  const res = await db.query<{ deleted: number }>(
    `WITH del AS (DELETE FROM ops.rate_limit_buckets WHERE expires_at <= $1 RETURNING 1)
     SELECT count(*)::int AS deleted FROM del`,
    [now.toISOString()],
  );
  return res.rows[0]?.deleted ?? 0;
}
