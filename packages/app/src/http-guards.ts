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

/** Extract trusted client IP: platform headers (`x-vercel-forwarded-for`, `cf-connecting-ip`, `fly-client-ip`), else `x-real-ip`, else rightmost trusted hop in `x-forwarded-for`. */
export function clientIpOf(req: Request): string {
  for (const h of ['x-vercel-forwarded-for', 'cf-connecting-ip', 'fly-client-ip', 'x-real-ip']) {
    const val = req.headers.get(h)?.split(',')[0]?.trim();
    if (val) return val.slice(0, 64);
  }
  const fwd = req.headers.get('x-forwarded-for');
  if (!fwd) return 'local';
  const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return 'local';
  const rawHops = Number(process.env.CADENCE_TRUSTED_PROXY_HOPS ?? '1');
  const hops = Number.isFinite(rawHops) && rawHops >= 1 ? Math.floor(rawHops) : 1;
  return (parts[Math.max(0, parts.length - hops)] ?? 'local').slice(0, 64);
}

/** `{ ok: false, error }` JSON envelope with the error's status and headers (`Retry-After`, `X-RateLimit-*`). */
export function errorResponse(err: unknown, extraHeaders: Record<string, string> = {}): Response {
  const e = toAppError(err);
  return new Response(JSON.stringify({ ok: false, error: e.toBody() }), {
    status: e.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders, ...e.responseHeaders() },
  });
}
