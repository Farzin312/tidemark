import { NextResponse } from 'next/server';

/**
 * Enforce `X-Robots-Tag: noindex, nofollow` at request time for staging and Vercel Preview deployments,
 * so prebuilt images run in a staging environment never accidentally invite search indexing.
 */
export function middleware() {
  const res = NextResponse.next();
  const env = (process.env.CADENCE_ENV ?? '').trim().toLowerCase();
  const isStaging = env === 'staging' || env === 'preview' || process.env.VERCEL_ENV === 'preview';
  if (isStaging) {
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return res;
}
