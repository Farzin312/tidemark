/**
 * Google OAuth 2.0 / OIDC redirect URI (`${CADENCE_PUBLIC_URL}/api/v1/auth/google/callback` — register it exactly in
 * Google Cloud Console for each environment). Always clears the one-time state cookie, then either sets the standard
 * Tidemark JWE session cookie and 302s to the sealed same-origin `next`, or 302s to `/login?oauth_error=<code>`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { clientIpOf, GoogleAuthError, toAppError, toGoogleAuthErrorCode } from '@cadence/app';
import { getContainer } from '../../../../../../server/container';
import { rateLimitByIp, setSessionCookie } from '../../../../../../server/http';

export const dynamic = 'force-dynamic';

function clearStateCookie(res: NextResponse): void {
  const g = getContainer().googleAuth;
  const o = g.cookieOptions;
  res.cookies.set(g.stateCookieName, '', { httpOnly: true, secure: o.secure, sameSite: o.sameSite, path: o.path, maxAge: 0 });
}

function loginRedirect(code: string): NextResponse {
  const url = new URL(`/login?oauth_error=${encodeURIComponent(code)}`, getContainer().config.publicUrl);
  const res = NextResponse.redirect(url, { status: 302, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  clearStateCookie(res);
  return res;
}

export async function GET(req: NextRequest): Promise<Response> {
  const c = getContainer();
  try {
    if (!c.googleAuth.enabled) return loginRedirect('disabled');
    await rateLimitByIp('auth:google', req);
    const params = req.nextUrl.searchParams;
    const providerError = params.get('error');
    if (providerError) return loginRedirect(toGoogleAuthErrorCode(providerError === 'access_denied' ? 'access_denied' : null));
    const code = params.get('code');
    const state = params.get('state');
    if (!state) return loginRedirect('invalid_state');
    if (!code) return loginRedirect('missing_code');
    const ipHash = Buffer.from(c.hashClientIp(clientIpOf(req)), 'hex');
    const done = await c.googleAuth.complete({ code, state, stateCookieValue: req.cookies.get(c.googleAuth.stateCookieName)?.value ?? null, ipHash });
    const res = NextResponse.redirect(new URL(done.next, c.config.publicUrl), { status: 302, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    clearStateCookie(res);
    setSessionCookie(res, done.issue);
    return res;
  } catch (err) {
    if (err instanceof GoogleAuthError) return loginRedirect(err.reason);
    const e = toAppError(err);
    if (e.status >= 500) console.error('[cadence] google oauth callback failed', err);
    return loginRedirect(e.status === 429 ? 'rate_limited' : 'access_denied');
  }
}
