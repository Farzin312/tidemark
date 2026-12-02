import { NextResponse, type NextRequest } from 'next/server';

/**
 * Session cookie names. Mirrors `sessionCookieName()` in `@cadence/crypto` (`packages/crypto/src/session.ts`):
 * the `__Host-` cookie everywhere except plain-HTTP localhost development, which uses the `_dev` fallback.
 * The web layer may not import `@cadence/crypto` (Waypost boundary `no-db-or-crypto-in-web`), and middleware must
 * stay free of the app container, so the two names are repeated here. Keep them in step with that file.
 */
const SESSION_COOKIE_SECURE = '__Host-cadence_session';
const SESSION_COOKIE_DEV = 'cadence_session_dev';

/** App routes that render the signed-in chrome. Mirrors `APP_PATHS` in `components/shell/ShellFrame.tsx`. */
const PROTECTED_PATHS = ['/coach', '/nutrition', '/training', '/cardio', '/progress', '/goals', '/activity', '/settings'];

/** `/login` and `/setup` (and their sub-paths) may carry one-time invite / setup material in the URL fragment. */
function isAuthEntryPath(pathname: string): boolean {
  return pathname === '/login' || pathname.startsWith('/login/') || pathname === '/setup' || pathname.startsWith('/setup/');
}

/**
 * True only for the signed-in app pages. Everything else — `/login`, `/setup`, `/api/**`, `/oauth/**`,
 * `/.well-known/**`, `/_next/**`, `manifest.json`, `sw.js`, icons, `favicon.ico` — is never gated here.
 */
function isProtectedPath(pathname: string): boolean {
  return pathname === '/' || PROTECTED_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Presence check only: a non-empty session cookie lets the request through. Whether that token is still valid
 * (expiry, session epoch, account status) is decided by `/api/v1/*`, which answers 401 and lets the client's
 * `UNAUTH_EVENT` handler send the browser to `/login`. The `_dev` cookie only counts outside production builds.
 */
function hasSessionCookie(req: NextRequest): boolean {
  if (req.cookies.get(SESSION_COOKIE_SECURE)?.value) return true;
  return process.env.NODE_ENV !== 'production' && Boolean(req.cookies.get(SESSION_COOKIE_DEV)?.value);
}

/**
 * Request-time gate and response headers:
 *   - Signed-in app pages without a session cookie answer `307 → /login?next=…` before any HTML is rendered, so
 *     a signed-out visit never paints the app chrome or fires a burst of 401 API calls.
 *   - `X-Robots-Tag: noindex, nofollow` on staging and Vercel Preview deployments, so prebuilt images run in a staging
 *     environment never accidentally invite search indexing.
 *   - `/login` + `/setup`: `Referrer-Policy: no-referrer` (outbound navigations — e.g. to Google — never leak the
 *     page URL) and `Cache-Control: no-store` (no shared / back-forward cache copies of auth pages).
 */
export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const env = (process.env.CADENCE_ENV ?? '').trim().toLowerCase();
  const isStaging = env === 'staging' || env === 'preview' || process.env.VERCEL_ENV === 'preview';

  if (isProtectedPath(pathname) && !hasSessionCookie(req)) {
    const res = NextResponse.redirect(new URL('/login?next=' + encodeURIComponent(pathname + search), req.url), 307);
    // The answer depends on the cookie, so it must never be reused for a signed-in visit.
    res.headers.set('Cache-Control', 'no-store');
    if (isStaging) res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  }

  const res = NextResponse.next();
  if (isStaging) {
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  if (isAuthEntryPath(pathname)) {
    res.headers.set('Referrer-Policy', 'no-referrer');
    res.headers.set('Cache-Control', 'no-store');
  }
  return res;
}
