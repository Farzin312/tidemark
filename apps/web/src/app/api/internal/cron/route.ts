/**
 * Maintenance sweep for Vercel Cron (or any scheduler): `Authorization: Bearer $CRON_SECRET`.
 * - 503 when `CRON_SECRET` is not configured (the endpoint is inert until a secret is set),
 * - 401 on a missing / wrong secret (constant-time comparison of SHA-256 digests),
 * - otherwise prunes expired rate-limit windows, OAuth codes/tokens, idempotency keys and stale previews.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { errorResponse, AppError } from '@cadence/app';
import { getContainer } from '../../../../server/container';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();

function authorized(req: Request, secret: string): boolean {
  const header = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  const presented = m?.[1]?.trim() ?? '';
  // Equal-length digests: timingSafeEqual never throws and leaks neither content nor length.
  const ok = timingSafeEqual(digest(presented), digest(secret));
  return ok && presented.length > 0;
}

async function handle(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.trim() === '') return errorResponse(new AppError('CRON_NOT_CONFIGURED', 'CRON_SECRET is not configured', 503));
  if (!authorized(req, secret)) {
    return errorResponse(new AppError('UNAUTHENTICATED', 'Invalid cron secret', 401), { 'www-authenticate': 'Bearer realm="cadence-cron"' });
  }
  try {
    const data = await getContainer().runMaintenanceSweep();
    return Response.json({ ok: true, data }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    console.error('[cadence] maintenance sweep failed', err);
    return errorResponse(err);
  }
}

export const GET = handle;
export const POST = handle;
