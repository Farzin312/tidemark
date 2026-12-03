/*
 * Tidemark service worker — installed-PWA shell.
 *
 * Deliberately conservative:
 *  - API calls (/api/, /oauth/, /.well-known/) are NEVER intercepted or cached. The server is authoritative
 *    and offline writes go through the IndexedDB outbox (cadence-offline-v1), not this cache.
 *  - Hashed build assets are cached on first use (immutable by name).
 *  - Navigations are network-first; when the network is gone the last cached copy of that page is served,
 *    and if there is none, a small offline page.
 *  - Auth / setup / OAuth navigations (/login, /setup, /oauth/) and API routes are never cached, and no response
 *    carrying `Cache-Control: no-store` (or a redirect) is ever written to the cache.
 *  - Bumping VERSION purges every older cache on activate (v1 could hold auth-page HTML).
 */
const VERSION = 'cadence-shell-v7';
const NEVER_CACHE_PREFIXES = ['/api/', '/oauth/', '/.well-known/', '/login', '/setup'];

function isNeverCached(pathname) {
  return NEVER_CACHE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`) || (p.endsWith('/') && pathname === p.slice(0, -1)));
}

function isCacheable(response) {
  if (!response || !response.ok || response.redirected || response.type === 'opaqueredirect') return false;
  const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
  return !/(^|,)\s*no-store\s*(,|$)/.test(cc);
}
const STATIC = [
  '/manifest.json',
  '/favicon.ico',
  '/favicon-32x32.png',
  '/og-image.png',
  '/icon.svg',
  '/icon-maskable.svg',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/mascot/boy-standing.png?v=3',
  '/mascot/girl-standing.png?v=3',
  '/mascot/boy-avatar.png?v=3',
  '/mascot/girl-avatar.png?v=3',
  '/mascot/boy-avatar.webp?v=3',
  '/mascot/girl-avatar.webp?v=3',
];

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Offline · Tidemark</title><style>html{background:#F5F7FC;color:#0F172A;font-family:ui-sans-serif,system-ui,sans-serif}@media(prefers-color-scheme:dark){html{background:#0B0E18;color:#F4F7FF}}main{max-width:34rem;margin:22vh auto 0;padding:0 1.5rem}h1{font-weight:700;font-size:2.2rem;letter-spacing:-.025em;margin:0 0 .75rem}p{line-height:1.55;opacity:.85}button{margin-top:1rem;height:44px;padding:0 1.25rem;border-radius:999px;border:0;background:#2563EB;color:#fff;font-weight:600;font-size:15px;cursor:pointer}</style></head><body><main><h1>You're offline.</h1><p>This page hasn't been opened on this device before, so there is no saved copy to show. Anything you logged while offline is safe in the device outbox and will sync when you reconnect.</p><button onclick="location.reload()">Try again</button></main></body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) =>
        Promise.all(
          STATIC.map((url) =>
            fetch(url, { cache: 'reload' }).then((res) => (isCacheable(res) ? cache.put(url, res) : undefined)),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/')) return;
  // Auth and setup pages always go straight to the network (never cached, never served stale).
  if (isNeverCached(url.pathname)) return;

  // Immutable, content-hashed build output and versioned mascot assets.
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/mascot/') || STATIC.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (isCacheable(response)) {
              const copy = response.clone();
              caches.open(VERSION).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (isCacheable(response)) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((hit) => hit || new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })),
        ),
    );
  }
});
