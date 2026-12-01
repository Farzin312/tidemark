/**
 * Framework-agnostic HTTP guards shared by the Next.js route plumbing (`apps/web/src/server/http.ts`), the cron
 * endpoint and the integration tests: same-origin CSRF defence, client IP extraction and the JSON error envelope.
 */
import { AppError, toAppError } from './errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isStateChangingMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

function originOf(value: string): string | null {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * The browser-asserted origin of a request: `Origin`, else the origin of `Referer`. `null` when neither header is
 * present (server-to-server / CLI calls). An unparseable or opaque value (`Origin: null`) returns `'null'`, which
 * never matches an allowed origin.
 */
export function requestSourceOrigin(req: Request): string | null {
  const origin = req.headers.get('origin');
  if (origin !== null) return originOf(origin.trim()) ?? 'null';
  const referer = req.headers.get('referer');
  if (referer === null || referer.trim() === '') return null;
  return originOf(referer.trim()) ?? 'null';
}

/** Origins a same-site browser request may carry: the configured public URL and the host the request was sent to. */
export function allowedRequestOrigins(req: Request, publicUrl: string): Set<string> {
  const allowed = new Set<string>();
  const pub = originOf(publicUrl);
  if (pub) allowed.add(pub);
  let url: URL | null = null;
  try {
    url = new URL(req.url);
    allowed.add(url.origin);
  } catch {
    url = null;
  }
  const proto = (req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || url?.protocol.replace(':', '') || 'https').toLowerCase();
  const hosts = [req.headers.get('x-forwarded-host')?.split(',')[0]?.trim(), req.headers.get('host')?.trim()];
  for (const host of hosts) {
    if (!host) continue;
    for (const scheme of new Set([proto, url?.protocol.replace(':', '')])) {
      if (scheme !== 'http' && scheme !== 'https') continue;
      const o = originOf(`${scheme}://${host}`);
      if (o) allowed.add(o);
    }
  }
  return allowed;
}

/**
 * CSRF defence in depth for cookie-authenticated writes (cookies are already SameSite=Lax). A state-changing request
 * whose `Origin` (or `Referer` origin) matches neither `publicUrl` nor the request host is rejected with
 * 403 `CSRF_ORIGIN_MISMATCH`. Requests without either header (curl, server-side fetch) pass. Bearer-authenticated
 * protocol endpoints (`/api/mcp`, `/oauth/**`) are never checked here — they carry no ambient credentials.
 */
export function assertSameOrigin(req: Request, publicUrl: string): void {
  if (!isStateChangingMethod(req.method)) return;
  let path = '/';
  try {
    path = new URL(req.url).pathname;
  } catch {
    /* keep default */
  }
  if (path === '/api/mcp' || path.startsWith('/api/mcp/') || path.startsWith('/oauth/')) return;
  const source = requestSourceOrigin(req);
  if (source === null) return;
  if (allowedRequestOrigins(req, publicUrl).has(source)) return;
  throw new AppError('CSRF_ORIGIN_MISMATCH', 'Cross-origin request rejected', 403);
}

/** Rightmost trusted hop of `X-Forwarded-For` (honours `CADENCE_TRUSTED_PROXY_HOPS`, default 1), or null. */
function forwardedForHop(req: Request): string | null {
  const fwd = req.headers.get('x-forwarded-for');
  if (!fwd) return null;
  const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const rawHops = Number(process.env.CADENCE_TRUSTED_PROXY_HOPS ?? '1');
  const hops = Number.isFinite(rawHops) && rawHops >= 1 ? Math.floor(rawHops) : 1;
  return (parts[Math.max(0, parts.length - hops)] ?? '').slice(0, 64) || null;
}

/** First value of a single-valued client-IP header, or null. */
function headerIp(req: Request, name: string): string | null {
  return req.headers.get(name)?.split(',')[0]?.trim().slice(0, 64) || null;
}

/**
 * Trusted client IP for rate limiting and audit hashing. Platform headers are honoured ONLY on the platform that
 * sets them — anywhere else a client could send `x-vercel-forwarded-for` / `cf-connecting-ip` / `fly-client-ip`
 * itself and rotate its rate-limit identity (MED-3):
 *
 *   - `CADENCE_CLIENT_IP_HEADER=<name>` (e.g. `cf-connecting-ip` behind Cloudflare): exactly that header;
 *     `x-forwarded-for` uses the rightmost trusted hop.
 *   - Vercel (`VERCEL=1`): `x-vercel-forwarded-for` → `x-real-ip` → rightmost `x-forwarded-for` hop.
 *   - Fly.io (`FLY_APP_NAME`): `fly-client-ip` → `x-real-ip` → rightmost `x-forwarded-for` hop.
 *   - Docker / Railway / bare Node / dev: rightmost `x-forwarded-for` hop (`CADENCE_TRUSTED_PROXY_HOPS`) → `x-real-ip`.
 *
 * Falls back to `'local'` when no usable header is present.
 */
export function clientIpOf(req: Request): string {
  const configured = process.env.CADENCE_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (configured) {
    if (configured === 'x-forwarded-for') return forwardedForHop(req) ?? 'local';
    return headerIp(req, configured) ?? 'local';
  }
  if (process.env.VERCEL === '1') {
    return headerIp(req, 'x-vercel-forwarded-for') ?? headerIp(req, 'x-real-ip') ?? forwardedForHop(req) ?? 'local';
  }
  if (process.env.FLY_APP_NAME) {
    return headerIp(req, 'fly-client-ip') ?? headerIp(req, 'x-real-ip') ?? forwardedForHop(req) ?? 'local';
  }
  return forwardedForHop(req) ?? headerIp(req, 'x-real-ip') ?? 'local';
}

/** `{ ok: false, error }` JSON envelope with the error's status and headers (`Retry-After`, `X-RateLimit-*`). */
export function errorResponse(err: unknown, extraHeaders: Record<string, string> = {}): Response {
  const e = toAppError(err);
  return new Response(JSON.stringify({ ok: false, error: e.toBody() }), {
    status: e.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders, ...e.responseHeaders() },
  });
}
