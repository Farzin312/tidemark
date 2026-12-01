/**
 * OAuth 2.1 authorization endpoint + consent screen (04 §2.4).
 * - GET validates the request (PKCE S256, registered redirect URI, RFC 8707 resource). No session → /login?next=….
 * - Prior consent covering the scopes auto-approves; otherwise a server-rendered consent form is shown. The client
 *   name is labelled "self-reported" and no logo is ever fetched.
 * - POST carries a double-submit CSRF token (SameSite=Strict cookie) and re-validates before deciding.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getContainer } from '../../../server/container';
import { currentSession } from '../../../server/http';

export const dynamic = 'force-dynamic';

const CSRF_COOKIE = 'cadence_oauth_csrf';
const PARAM_KEYS = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource'] as const;
type ParamKey = (typeof PARAM_KEYS)[number];
type AuthorizeParams = Partial<Record<ParamKey, string>>;

const SCOPE_LABELS: Record<string, string> = {
  'nutrition:read': 'Read your meals, foods and nutrition totals',
  'nutrition:write': 'Log and revise meals',
  'training:read': 'Read workouts, templates and cardio',
  'training:write': 'Log workouts, sets and cardio',
  'metrics:read': 'Read body measurements and biometric coaching context',
  'metrics:write': 'Log weight and body measurements',
  'goals:read': 'Read your goals',
  'goals:write': 'Propose goal changes (you approve them)',
  'profile:read': 'Read profile settings and coaching preferences',
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

function paramsFrom(src: URLSearchParams | FormData): AuthorizeParams {
  const out: AuthorizeParams = {};
  for (const k of PARAM_KEYS) {
    const v = src.get(k);
    if (typeof v === 'string' && v !== '') out[k] = v;
  }
  return out;
}

function html(body: string, status = 200, headers: Record<string, string> = {}, formActionOrigin?: string): Response {
  const formAction = formActionOrigin ? `'self' ${formActionOrigin}` : `'self'`;
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'`,
      ...headers,
    },
  });
}

function page(title: string, inner: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f7f5f0;--fg:#1d1b17;--muted:#6b665c;--card:#fff;--line:#e2ddd2;--accent:#2f5d50}
@media (prefers-color-scheme:dark){:root{--bg:#141311;--fg:#ece8df;--muted:#a39d90;--card:#1d1c19;--line:#34312b;--accent:#8cc2ae}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:480px;margin:0 auto;padding:32px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px}
h1{font-size:20px;margin:0 0 4px}.muted{color:var(--muted);font-size:13px}
ul{list-style:none;padding:0;margin:16px 0}li{padding:8px 0;border-top:1px solid var(--line)}
label{display:flex;gap:10px;align-items:flex-start}.row{display:flex;gap:10px;margin-top:16px}
button{flex:1;padding:10px 14px;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--fg);font:inherit;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--bg)}
.warn{font-size:13px;color:var(--muted);margin-top:12px}
</style></head><body><main>${inner}</main></body></html>`;
}

function errorPage(message: string, status = 400): Response {
  return html(page('Authorization error', `<div class="card"><h1>Can't authorize this app</h1><p>${esc(message)}</p></div>`), status);
}

export async function GET(req: NextRequest): Promise<Response> {
  const c = getContainer();
  const params = paramsFrom(req.nextUrl.searchParams);
  const session = await currentSession(req);
  if (!session) {
    const next = `/oauth/authorize?${req.nextUrl.searchParams.toString()}`;
    return Response.redirect(new URL(`/login?next=${encodeURIComponent(next)}`, c.config.publicUrl), 303);
  }
  const v = await c.oauth.validateAuthorizationRequest(params, { userId: session.user.id });
  if (!v.ok) return v.redirectTo ? Response.redirect(v.redirectTo, 303) : errorPage(v.error.description, v.error.status);
  if (v.autoApprove) {
    const { redirectTo } = await c.oauth.decideAuthorization({ request: v.request, userId: session.user.id, decision: 'auto' });
    return Response.redirect(redirectTo, 303);
  }
  const csrf = randomBytes(24).toString('base64url');
  const hidden = PARAM_KEYS.map((k) => (params[k] !== undefined ? `<input type="hidden" name="${k}" value="${esc(params[k] ?? '')}">` : '')).join('');
  const scopes = v.consent.requestedScopes
    .map(
      (s) =>
        `<li><label><input type="checkbox" name="grant_scope" value="${esc(s.scope)}"${s.defaultChecked ? ' checked' : ''}><span><strong>${esc(s.scope)}</strong> <span class="muted">(${s.kind})</span><br><span class="muted">${esc(SCOPE_LABELS[s.scope] ?? '')}</span></span></label></li>`,
    )
    .join('');
  const body = page(
    'Authorize app',
    `<div class="card">
<h1>${esc(v.consent.clientName)}</h1>
<div class="muted">Name self-reported by the app · redirects to ${esc(v.consent.redirectHost)}${v.consent.clientUri ? ` · ${esc(v.consent.clientUri)}` : ''}</div>
<p>wants to access your Tidemark data as <strong>${esc(session.user.username ?? session.user.email ?? session.user.id)}</strong>.</p>
<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${csrf}">
<ul>${scopes}</ul>
<p class="warn">${esc(v.consent.riskSummary)} Writes from this app are logged and can be undone; risky changes still need your approval in Tidemark.</p>
<div class="row"><button type="submit" name="decision" value="deny">Deny</button><button class="primary" type="submit" name="decision" value="approve">Allow</button></div>
</form></div>`,
  );
  const secure = c.auth.cookie.secure ? '; Secure' : '';
  const redirectOrigin = new URL(v.request.redirectUri).origin;
  return html(
    body,
    200,
    { 'set-cookie': `${CSRF_COOKIE}=${csrf}; Path=/oauth; HttpOnly; SameSite=Strict; Max-Age=600${secure}` },
    redirectOrigin,
  );
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function POST(req: NextRequest): Promise<Response> {
  const c = getContainer();
  const session = await currentSession(req);
  if (!session) return errorPage('Your session expired. Start the connection again from the app.', 401);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorPage('Malformed consent submission.');
  }
  const csrf = form.get('csrf');
  const cookie = req.cookies.get(CSRF_COOKIE)?.value;
  if (typeof csrf !== 'string' || !cookie || !sameToken(csrf, cookie)) return errorPage('The consent form expired. Please try again.', 403);
  const v = await c.oauth.validateAuthorizationRequest(paramsFrom(form), { userId: session.user.id });
  if (!v.ok) return v.redirectTo ? Response.redirect(v.redirectTo, 303) : errorPage(v.error.description, v.error.status);
  const decision = form.get('decision') === 'approve' ? 'approve' : 'deny';
  const granted = form.getAll('grant_scope').filter((s): s is string => typeof s === 'string');
  if (decision === 'approve' && granted.length === 0) return errorPage('Select at least one permission, or deny the request.', 400);
  const { redirectTo } = await c.oauth.decideAuthorization({ request: v.request, userId: session.user.id, decision, grantedScopes: granted });
  const res = Response.redirect(redirectTo, 303);
  const headers = new Headers(res.headers);
  const secure = c.auth.cookie.secure ? '; Secure' : '';
  headers.append('set-cookie', `${CSRF_COOKIE}=; Path=/oauth; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
  return new Response(null, { status: 303, headers });
}
