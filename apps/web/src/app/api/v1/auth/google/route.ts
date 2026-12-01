/**
 * Start "Sign in with Google" (OAuth 2.0 authorization code + PKCE S256 + OIDC nonce).
 * Seals `{ state, nonce, code_verifier, next }` into a 10-minute HttpOnly SameSite=Lax cookie and 302s to Google.
 * When Google sign-in is not configured, redirects to `/login?oauth_error=disabled`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { GoogleAuthError, toAppError } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { rateLimitByIp } from '../../../../../server/http';

export const dynamic = 'force-dynamic';

function loginRedirect(code: string): NextResponse {
  const url = new URL(`/login?oauth_error=${encodeURIComponent(code)}`, getContainer().config.publicUrl);
  return NextResponse.redirect(url, { status: 302, headers: { 'cache-control': 'no-store' } });
}

function canonicalOrigin(publicUrl: string): string | null {
  try {
    return new URL(publicUrl).origin;
  } catch {
    return null;
  }
}

function requestOrigin(req: NextRequest): string | null {
  const host = (req.headers.get('x-forwarded-host') ?? req.headers.get('host'))?.split(',')[0]?.trim();
  const proto = (req.headers.get('x-forwarded-proto') ?? req.nextUrl.protocol.replace(':', '')).split(',')[0]?.trim().toLowerCase();
  if (host && (proto === 'http' || proto === 'https')) {
    try {
      return new URL(`${proto}://${host}`).origin;
    } catch {
      return null;
    }
  }
  return req.nextUrl.origin;
}

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const c = getContainer();
    if (!c.googleAuth.enabled) return loginRedirect('disabled');
    // Redirect alternate deployment hosts to the canonical callback origin before setting the host-only state cookie.
    const pubOrigin = canonicalOrigin(c.config.publicUrl);
    const reqOrigin = requestOrigin(req);
    if (pubOrigin && reqOrigin && reqOrigin !== pubOrigin) {
      return NextResponse.redirect(`${c.config.publicUrl}/api/v1/auth/google${req.nextUrl.search}`, {
        status: 302,
        headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      });
    }
    await rateLimitByIp('auth:google', req);
    const inviteToken = req.nextUrl.searchParams.get('invite_token') ?? req.nextUrl.searchParams.get('invite');
    const start = await c.googleAuth.start({ next: req.nextUrl.searchParams.get('next'), inviteToken });
    const res = NextResponse.redirect(start.authorizeUrl, { status: 302, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    const o = start.cookieOptions;
    res.cookies.set(start.stateCookieName, start.stateCookieValue, { httpOnly: o.httpOnly, secure: o.secure, sameSite: o.sameSite, path: o.path, maxAge: o.maxAge });
    return res;
  } catch (err) {
    if (err instanceof GoogleAuthError) return loginRedirect(err.reason);
    const e = toAppError(err);
    if (e.status >= 500) console.error('[cadence] google oauth start failed', err);
    return loginRedirect(e.status === 429 ? 'rate_limited' : 'access_denied');
  }
}
