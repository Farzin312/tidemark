/**
 * Periodic maintenance (Vercel Cron → `/api/internal/cron`, or any scheduler): prunes expired rate-limit windows,
 * expired OAuth authorization codes / tokens and never-consented DCR clients, expired idempotency keys, and expires
 * stale previews / undo notifications. Every statement is idempotent and bounded to rows already past expiry.
 */
import { identityRepo, type ScopedDb } from '@cadence/db';
import type { PgRateLimiter } from './rate-limit';

export interface MaintenanceSweepResult {
  rate_limit_buckets_pruned: number;
  oauth_codes_pruned: number;
  oauth_tokens_pruned: number;
  oauth_clients_pruned: number;
  idempotency_keys_pruned: number;
  previews_expired: number;
  undo_notifications_expired: number;
  duration_ms: number;
}

/** Expired rotated/revoked tokens are kept for a grace period so refresh-token reuse detection still sees them. */
const TOKEN_GRACE = `interval '1 day'`;

export async function runMaintenanceSweep(db: ScopedDb, limiter: PgRateLimiter, now: () => Date): Promise<MaintenanceSweepResult> {
  const started = Date.now();
  const rateLimitBuckets = await limiter.prune();
  const at = now();
  const rest = await db.withSystemTransaction(async (tx) => {
    const codes = await tx.query(
      `DELETE FROM mcp_tokens
        WHERE token_type = 'authorization_code' AND expires_at < $1
          AND (consumed_at IS NULL OR NOT EXISTS (
            SELECT 1 FROM mcp_tokens live
             WHERE live.family_id = mcp_tokens.family_id AND live.revoked_at IS NULL AND live.expires_at > $1
          ))`,
      [at],
    );
    const tokens = await tx.query(`DELETE FROM mcp_tokens WHERE token_type <> 'authorization_code' AND expires_at < $1::timestamptz - ${TOKEN_GRACE}`, [at]);
    const clients = await tx.query(
      `DELETE FROM mcp_oauth_clients c
        WHERE c.registration_type = 'dynamic' AND c.expires_at IS NOT NULL AND c.expires_at < $1
          AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.client_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM tool_invocations ti WHERE ti.mcp_client_id = c.id)`,
      [at],
    );
    const idempotency = await identityRepo.pruneExpiredIdempotencyKeys(tx);
    const previews = await tx.query(
      `UPDATE tool_invocations SET status = 'expired'
        WHERE status IN ('previewed','awaiting_confirmation') AND preview_expires_at IS NOT NULL AND preview_expires_at < $1`,
      [at],
    );
    const undo = await tx.query(
      `UPDATE notifications SET status = 'expired'
        WHERE category = 'undo_available' AND expires_at IS NOT NULL AND expires_at < $1
          AND status IN ('pending','scheduled','delivered')`,
      [at],
    );
    return {
      oauth_codes_pruned: codes.rowCount ?? 0,
      oauth_tokens_pruned: tokens.rowCount ?? 0,
      oauth_clients_pruned: clients.rowCount ?? 0,
      idempotency_keys_pruned: idempotency,
      previews_expired: previews.rowCount ?? 0,
      undo_notifications_expired: undo.rowCount ?? 0,
    };
  });
  return { rate_limit_buckets_pruned: rateLimitBuckets, ...rest, duration_ms: Date.now() - started };
}
