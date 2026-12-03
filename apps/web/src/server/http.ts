/**
 * Route-handler plumbing for `/api/v1/**`: the `{ ok, data } | { ok:false, error }` envelope, AppError → HTTP status,
 * JSON body parsing (400 on malformed JSON), session-cookie authentication (+ rolling re-issue), a same-origin CSRF
 * check on state-changing requests (403 `CSRF_ORIGIN_MISMATCH`), and distributed PostgreSQL-backed rate limits
 * (`X-RateLimit-*` on every limited response, `Retry-After` on 429).
 *
 * All security logic lives in `@cadence/app`; this file only adapts it to Next.js route handlers.
 */
import { NextResponse, type NextRequest } from 'next/server';
import {
  AppError,
  assertSameOrigin as assertSameOriginFor,
  clientIpOf,
  Errors,
  isStateChangingMethod,
  rateLimitHeaders,
  toAppError,
  type CadenceApi,
  type CurrentUser,
  type QueryInput,
  type RateLimitBucket,
  type RateLimitResult,
  type ResolvedSession,
  type SessionIssue,
} from '@cadence/app';
import { getApi, getContainer } from './container';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export function ok(data: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json({ ok: true, data }, { status, headers: { ...NO_STORE, ...headers } });
}

export function fail(err: unknown): NextResponse {
  const e = toAppError(err);
  if (e.status >= 500) console.error('[cadence] request failed', err);
  return NextResponse.json({ ok: false, error: e.toBody() }, { status: e.status, headers: { ...NO_STORE, ...e.responseHeaders() } });
}

export async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw Errors.badRequest('Request body must be valid JSON');
  }
}

export function queryOf(req: NextRequest): QueryInput {
  const q: QueryInput = {};
  for (const [k, v] of req.nextUrl.searchParams.entries()) q[k] = v;
  return q;
}

export function clientIp(req: Request): string {
  return clientIpOf(req);
}

export function idempotencyKeyOf(req: Request): string | undefined {
  return req.headers.get('idempotency-key') ?? undefined;
}

/** CSRF defence in depth (cookies are SameSite=Lax): a cross-origin `Origin`/`Referer` on a write → 403. */
function assertSameOrigin(req: NextRequest): void {
  assertSameOriginFor(req, getContainer().config.publicUrl);
}

/** Consume one hit of `<bucket>:<subject>`; throws 429 `RATE_LIMITED` with `Retry-After` + `X-RateLimit-*` on excess. */
export function rateLimit(bucket: RateLimitBucket, subject: string): Promise<RateLimitResult> {
  return getContainer().enforceRateLimit(bucket, subject);
}

/** Rate-limit by the (hashed) client IP — for unauthenticated routes. */
export function rateLimitByIp(bucket: RateLimitBucket, req: Request): Promise<RateLimitResult> {
  const c = getContainer();
  return c.enforceRateLimit(bucket, c.hashClientIp(clientIp(req)));
}

function attachHeaders(res: Response, headers: Record<string, string>): Response {
  try {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  } catch {
    // Immutable header list (e.g. Response.redirect): re-wrap.
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(headers)) h.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  }
}

export function setSessionCookie(res: NextResponse, issue: SessionIssue): void {
  const c = issue.cookie;
  res.cookies.set(c.name, issue.token, { httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, path: c.path, maxAge: c.maxAge });
}

export function clearSessionCookie(res: NextResponse): void {
  const c = getContainer().auth.cookie;
  res.cookies.set(c.name, '', { httpOnly: true, secure: c.secure, sameSite: c.sameSite, path: '/', maxAge: 0 });
}

/** The decrypted, DB-verified session (user, rolling re-issue, and the household claims from the sealed cookie). */
export async function currentSession(req: NextRequest): Promise<ResolvedSession | null> {
  const auth = getContainer().auth;
  return auth.getCurrentUser(req.cookies.get(auth.cookieName)?.value ?? null);
}

export interface AuthedArgs<P> {
  req: NextRequest;
  user: CurrentUser;
  userId: string;
  /** Full resolved session — `householdOwnerId` / `householdOwnerEpoch` come only from the sealed cookie. */
  session: ResolvedSession;
  params: P;
  query: QueryInput;
  api: CadenceApi;
}

type RouteContext<P> = { params: Promise<P> };

export interface AuthedOptions {
  status?: number;
  /**
   * Per-user rate-limit bucket (`<bucket>:<userId>`), applied to every method of this handler. Without it,
   * state-changing requests use the baseline `write` bucket (120/min) and reads are not limited.
   */
  limit?: RateLimitBucket;
}

/** Authenticated JSON route. Returning a `Response` passes it through; anything else is wrapped in the envelope. */
export function authed<P extends Record<string, string> = Record<string, string>>(
  fn: (a: AuthedArgs<P>) => Promise<unknown>,
  opts: AuthedOptions = {},
): (req: NextRequest, ctx: RouteContext<P>) => Promise<Response> {
  return async (req, ctx) => {
    try {
      assertSameOrigin(req);
      const session = await currentSession(req);
      if (!session) throw Errors.unauthenticated();
      const bucket = opts.limit ?? (isStateChangingMethod(req.method) ? 'write' : null);
      const limited = bucket ? await rateLimit(bucket, session.user.id) : null;
      const params = (await ctx.params) ?? ({} as P);
      const out = await fn({ req, user: session.user, userId: session.user.id, session, params, query: queryOf(req), api: getApi() });
      const res = out instanceof Response ? out : ok(out, opts.status ?? 200);
      // A handler that issued a new session itself (profile switch, password change) wins over the rolling re-issue.
      if (session.reissue && res instanceof NextResponse && !res.cookies.get(session.reissue.cookie.name)) setSessionCookie(res, session.reissue);
      return limited ? attachHeaders(res, rateLimitHeaders(limited)) : res;
    } catch (err) {
      return fail(err);
    }
  };
}

export interface OpenOptions {
  status?: number;
  /** Per-client-IP rate-limit bucket (`<bucket>:<ipHash>`). */
  limit?: RateLimitBucket;
}

/** Unauthenticated JSON route (health, login, register). */
export function open<P extends Record<string, string> = Record<string, string>>(
  fn: (a: { req: NextRequest; params: P; query: QueryInput; api: CadenceApi }) => Promise<unknown>,
  opts: OpenOptions = {},
): (req: NextRequest, ctx: RouteContext<P>) => Promise<Response> {
  return async (req, ctx) => {
    try {
      assertSameOrigin(req);
      const limited = opts.limit ? await rateLimitByIp(opts.limit, req) : null;
      const params = (await ctx.params) ?? ({} as P);
      const out = await fn({ req, params, query: queryOf(req), api: getApi() });
      const res = out instanceof Response ? out : ok(out, opts.status ?? 200);
      return limited ? attachHeaders(res, rateLimitHeaders(limited)) : res;
    } catch (err) {
      return fail(err);
    }
  };
}

export { AppError };
