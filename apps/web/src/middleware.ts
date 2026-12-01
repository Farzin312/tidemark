import { NextResponse, type NextRequest } from 'next/server';

/** `/login` and `/setup` (and their sub-paths) may carry one-time invite / setup material in the URL fragment. */
function isAuthEntryPath(pathname: string): boolean {
  return pathname === '/login' || pathname.startsWith('/login/') || pathname === '/setup' || pathname.startsWith('/setup/');
}

/**
 * Request-time response headers:
 *   - `X-Robots-Tag: noindex, nofollow` on staging and Vercel Preview deployments, so prebuilt images run in a staging
 *     environment never accidentally invite search indexing.
 *   - `/login` + `/setup`: `Referrer-Policy: no-referrer` (outbound navigations — e.g. to Google — never leak the
 *     page URL) and `Cache-Control: no-store` (no shared / back-forward cache copies of auth pages).
 */
export function middleware(req: NextRequest) {
  const res = NextResponse.next();
  const env = (process.env.CADENCE_ENV ?? '').trim().toLowerCase();
  const isStaging = env === 'staging' || env === 'preview' || process.env.VERCEL_ENV === 'preview';
  if (isStaging) {
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  if (isAuthEntryPath(req.nextUrl.pathname)) {
    res.headers.set('Referrer-Policy', 'no-referrer');
    res.headers.set('Cache-Control', 'no-store');
  }
  return res;
}
