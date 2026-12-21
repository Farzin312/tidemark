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
import { restoreVercelLoopbackRedirectUri } from './loopback';

export const dynamic = 'force-dynamic';

const CSRF_COOKIE = 'cadence_oauth_csrf';
const PARAM_KEYS = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource'] as const;
type ParamKey = (typeof PARAM_KEYS)[number];
type AuthorizeParams = Partial<Record<ParamKey, string>>;

const SCOPE_LABELS: Record<string, string> = {
  'nutrition:read': 'Meals, foods, and nutrition totals',
  'nutrition:write': 'Log and revise meals',
  'training:read': 'Workouts, templates, and cardio',
  'training:write': 'Log workouts, sets, and cardio',
  'metrics:read': 'Weight, body measurements, and biometric coaching data',
  'metrics:write': 'Log weight and body measurements',
  'goals:read': 'Fitness and nutrition goals',
  'goals:write': 'Propose goal changes for your approval',
  'profile:read': 'Profile settings and coaching preferences',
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
  const restored = restoreVercelLoopbackRedirectUri(out.redirect_uri);
  if (restored !== undefined) out.redirect_uri = restored;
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

const WORDMARK = `<div class="brand">
<svg width="36" height="36" viewBox="0 0 512 512" fill="none" aria-hidden="true" focusable="false">
  <defs>
    <mask id="tidemark-stem-cutout">
      <rect width="512" height="512" fill="white"/>
      <path d="M 88 334 C 166 334, 206 266, 286 254 C 344 245, 378 232, 424 204"
        stroke="black" stroke-width="62" stroke-linecap="round"/>
    </mask>
  </defs>
  <rect width="512" height="512" rx="116" fill="#161513"/>
  <g fill="#f6f3ec" mask="url(#tidemark-stem-cutout)">
    <rect x="100" y="114" width="234" height="56" rx="10"/>
    <rect x="223" y="148" width="66" height="252" rx="10"/>
  </g>
  <rect x="354" y="114" width="58" height="56" rx="10" fill="#c84b31"/>
  <path d="M 104 330 C 178 330, 212 264, 290 252 C 342 244, 376 232, 408 208"
    stroke="#c84b31" stroke-width="34" stroke-linecap="round"/>
</svg>
<span>Tidemark</span>
</div>`;

function page(title: string, inner: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Tidemark</title>
<style>
:root{color-scheme:light dark;--bg:#f7f5f0;--fg:#1d1b17;--muted:#625e55;--card:#fffcf7;--line:#ded8cc;--accent:#c84b31;--focus:#a13a26}
@media (prefers-color-scheme:dark){:root{--bg:#141311;--fg:#f6f3ec;--muted:#b2aa9d;--card:#1e1c18;--line:#3b362f;--focus:#ea785d}}
body{margin:0;background:var(--bg);color:var(--fg);font:1rem/1.5 Geist,system-ui,sans-serif}
main{max-width:37rem;margin:auto;padding:clamp(1.5rem,5vw,3rem) clamp(1rem,4vw,2rem)}
.brand{display:flex;align-items:center;gap:.65rem;margin-bottom:clamp(1.5rem,5vw,2.5rem);font-size:1.2rem;font-weight:700;letter-spacing:-.035em}
h1{font-size:clamp(1.875rem,5vw,2.5rem);font-weight:650;line-height:1.08;letter-spacing:-.035em;margin:0}
.intro{color:var(--muted);margin:.65rem 0 1.25rem}
.details{margin:0 0 1.25rem;padding:.3rem 1rem;border:1px solid var(--line);border-radius:.75rem;background:var(--card)}
.details div{display:grid;grid-template-columns:7rem minmax(0,1fr);gap:.75rem;padding:.55rem 0}
.details div+div{border-top:1px solid var(--line)}
dt{color:var(--muted);font-size:.875rem;align-self:baseline}
dd{margin:0;font-weight:600;overflow-wrap:anywhere}
dd small{display:block;color:var(--muted);font-weight:400}
.permissions{display:grid;gap:1rem}
fieldset{min-inline-size:0;margin:0;padding:0;border:0}
legend{padding:0;font-weight:650;letter-spacing:-.02em}
ul{list-style:none;margin:.4rem 0 0;padding:0}
li{border-top:1px solid var(--line)}
label{display:flex;gap:.65rem;align-items:center;min-height:44px;padding:.25rem 0;font-size:.875rem;cursor:pointer}
input[type=checkbox]{flex:none;width:1rem;height:1rem;margin:0;accent-color:var(--accent);cursor:pointer}
.note{color:var(--muted);font-size:.875rem;margin:.9rem 0 0}
.actions{display:flex;justify-content:flex-end;gap:.65rem;margin-top:1.25rem;padding-top:1rem;border-top:1px solid var(--line)}
button,a.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:.5rem 1rem;border:1px solid var(--line);border-radius:.5rem;background:transparent;color:var(--fg);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button:hover,a.btn:hover{background:var(--card)}
button.primary:hover{background:#ad3e29;border-color:#ad3e29}
:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
@media (min-width:36rem){.permissions{grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:1.5rem}}
@media (max-width:24rem){.details div{grid-template-columns:1fr;gap:.125rem}.actions button,.actions a.btn{flex:1}}
</style></head>
<body><main>${WORDMARK}${inner}</main></body></html>`;
}

function errorPage(message: string, status = 400): Response {
  return html(
    page(
      'Authorization error',
      `<h1>Can’t authorize this app</h1><p class="intro">${esc(message)}</p><p class="note">Return to the app you started from and try connecting again.</p><div class="actions"><a class="btn" href="/">Open Tidemark</a></div>`,
    ),
    status,
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  const c = getContainer();
  const params = paramsFrom(req.nextUrl.searchParams);
  const session = await currentSession(req);
  if (!session) {
    const nextParams = new URLSearchParams(req.nextUrl.searchParams);
    if (params.redirect_uri) nextParams.set('redirect_uri', params.redirect_uri);
    const next = `/oauth/authorize?${nextParams.toString()}`;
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
  const permissions = (kind: 'read' | 'write', legend: string) => {
    const items = v.consent.requestedScopes.filter((s) => s.kind === kind).map((s) =>
      `<li><label><input type="checkbox" name="grant_scope" value="${esc(s.scope)}"${s.defaultChecked ? ' checked' : ''}>${esc(SCOPE_LABELS[s.scope] ?? s.scope)}</label></li>`,
    ).join('');
    return items ? `<fieldset><legend>${legend}</legend><ul>${items}</ul></fieldset>` : '';
  };
  const read = permissions('read', 'Read your data');
  const write = permissions('write', 'Log &amp; modify on your behalf');
  const account = session.user.username ? `@${session.user.username}` : session.user.email ?? 'Tidemark account';
  const body = page('Connect an app', `
<h1>Connect an app</h1>
<p class="intro">Choose what this app can access in your Tidemark account.</p>
<dl class="details">
  <div><dt>Signed in as</dt><dd dir="auto">${esc(account)}</dd></div>
  <div><dt>Requesting app</dt><dd><bdi>${esc(v.consent.clientName)}</bdi><small>Name provided by the app</small></dd></div>
  <div><dt>Redirects to</dt><dd>${esc(v.consent.redirectHost)}</dd></div>
</dl>
<form method="post" action="/oauth/authorize">
  ${hidden}<input type="hidden" name="csrf" value="${csrf}">
  <div class="permissions">${read}${write}</div>
  ${write ? `<p class="note">${esc(v.consent.riskSummary)}</p>` : ''}
  <div class="actions">
    <button type="submit" name="decision" value="deny">Deny</button>
    <button class="primary" type="submit" name="decision" value="approve">Allow access</button>
  </div>
</form>`);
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
