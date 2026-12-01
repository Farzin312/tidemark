/**
 * Start "Sign in with Google" (OAuth 2.0 authorization code + PKCE S256 + OIDC nonce).
 * Seals `{ state, nonce, code_verifier, next, inviteHash? }` into a 10-minute HttpOnly SameSite=Lax cookie and
 * redirects to Google. When Google sign-in is not configured, redirects to `/login?oauth_error=disabled`.
 *
 *   GET  ?next=…                      standard sign-in (no secrets in the URL)
 *   POST next, invite_token | invite  invited sign-up: the invite token travels in a same-origin form / JSON body —
 *                                     never in a query string that access logs, proxies or `Referer` would keep —
 *                                     and only its SHA-256 hash is sealed into the state cookie. 303 → Google.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { assertSameOrigin, GoogleAuthError, toAppError } from '@cadence/app';
import { getContainer } from '../../../../../server/container';
import { rateLimitByIp } from '../../../../../server/http';

export const dynamic = 'force-dynamic';

const NO_STORE_NO_REFERRER = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } as const;

function loginRedirect(code: string, status: 302 | 303 = 302): NextResponse {
  const url = new URL(`/login?oauth_error=${encodeURIComponent(code)}`, getContainer().config.publicUrl);
  return NextResponse.redirect(url, { status, headers: { ...NO_STORE_NO_REFERRER } });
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

const MAX_FIELD = 2048;

function field(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_FIELD ? v : null;
}

/** `{ next, invite_token | invite }` from an `application/x-www-form-urlencoded` (or multipart) form or a JSON body. */
async function readStartBody(req: NextRequest): Promise<{ next: string | null; inviteToken: string | null }> {
  const type = (req.headers.get('content-type') ?? '').toLowerCase();
  if (type.includes('application/json')) {
    let body: unknown = {};
    try {
      const text = await req.text();
      body = text.trim() ? (JSON.parse(text) as unknown) : {};
    } catch {
      body = {};
    }
    const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    return { next: field(o.next), inviteToken: field(o.invite_token) ?? field(o.invite) };
  }
  if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
    const form = await req.formData();
    return { next: field(form.get('next')), inviteToken: field(form.get('invite_token')) ?? field(form.get('invite')) };
  }
  return { next: null, inviteToken: null };
}

export async function POST(req: NextRequest): Promise<Response> {
  try {
    const c = getContainer();
    if (!c.googleAuth.enabled) return loginRedirect('disabled', 303);
    // Browser form posts always carry Origin: a cross-site POST must never plant a state cookie (login CSRF).
    assertSameOrigin(req, c.config.publicUrl);
    // The host-only state cookie must be set on the canonical callback origin; a body cannot be safely re-posted.
    const pubOrigin = canonicalOrigin(c.config.publicUrl);
    const reqOrigin = requestOrigin(req);
    if (pubOrigin && reqOrigin && reqOrigin !== pubOrigin) return loginRedirect('invalid_state', 303);
    await rateLimitByIp('auth:google', req);
    const body = await readStartBody(req);
    const start = await c.googleAuth.start({ next: body.next, inviteToken: body.inviteToken });
    const res = NextResponse.redirect(start.authorizeUrl, { status: 303, headers: { ...NO_STORE_NO_REFERRER } });
    const o = start.cookieOptions;
    res.cookies.set(start.stateCookieName, start.stateCookieValue, { httpOnly: o.httpOnly, secure: o.secure, sameSite: o.sameSite, path: o.path, maxAge: o.maxAge });
    return res;
  } catch (err) {
    if (err instanceof GoogleAuthError) return loginRedirect(err.reason, 303);
    const e = toAppError(err);
    if (e.status >= 500) console.error('[cadence] google oauth start (POST) failed', err);
    return loginRedirect(e.status === 429 ? 'rate_limited' : e.code === 'CSRF_ORIGIN_MISMATCH' ? 'invalid_state' : 'access_denied', 303);
  }
}
