'use client';

import { useEffect } from 'react';

/**
 * Root error boundary: it replaces the root layout, so `globals.css`, fonts and the theme boot script may all be
 * missing. Everything it needs is inline here: the Cobalt & Tangerine Pop tokens (light, and dark by system
 * preference), system fonts, Tide with the map, `Try again` and a hard `Reload home`. Flat fills only.
 */
const CSS = `
:root { color-scheme: light dark; --bg:#f5f7fc; --elevated:#ffffff; --line:#d7e0f0; --line-strong:#b5c4df; --ink:#0f172a; --ink-2:#334155; --ink-3:#5b6b82; --accent:#2563eb; --accent-lip:#1d4ed8; --on-accent:#ffffff; --coral:#ff4f28; --coral-ink:#c23616; --coral-soft:#fff0ec; }
@media (prefers-color-scheme: dark) { :root { --bg:#0b0e18; --elevated:#131828; --line:#26314d; --line-strong:#3a4970; --ink:#f4f7ff; --ink-2:#bac6df; --ink-3:#8394b8; --accent:#4f8bff; --accent-lip:#2563eb; --on-accent:#071022; --coral:#ff6b47; --coral-ink:#ff957a; --coral-soft:#311712; } }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100dvh; background: var(--bg); color: var(--ink); font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
.ge { display: grid; place-items: center; min-height: 100dvh; padding: 48px 16px; }
.ge-box { display: flex; flex-direction: column; align-items: center; max-width: 440px; text-align: center; }
.ge-img { display: block; width: 176px; height: auto; user-select: none; }
.ge-badge { margin-top: 16px; display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--coral); background: var(--coral-soft); color: var(--coral-ink); font-size: 11.5px; font-weight: 700; letter-spacing: 0.02em; }
.ge h1 { margin: 12px 0 0; font-size: 26px; line-height: 1.1; letter-spacing: -0.03em; font-weight: 650; }
.ge p { margin: 8px 0 0; font-size: 14.5px; line-height: 1.45; color: var(--ink-2); }
.ge-code { font-size: 12px !important; color: var(--ink-3) !important; font-variant-numeric: tabular-nums; }
.ge-actions { margin-top: 24px; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.ge-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 20px; border-radius: 999px; border: 1px solid var(--line-strong); background: var(--elevated); color: var(--ink); box-shadow: 0 2px 0 var(--line-strong); font: inherit; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; }
.ge-btn:active { transform: translateY(2px); box-shadow: none; }
.ge-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); box-shadow: 0 2px 0 var(--accent-lip); }
.ge-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
`;

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <head>
        <title>Hit a snag · Tidemark</title>
        <style>{CSS}</style>
      </head>
      <body>
        <main className="ge" role="alert">
          <div className="ge-box">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="ge-img" src="/mascot/tide-lost.png" width={176} height={176} alt="Tide, your training companion, studying a trail map" draggable={false} />
            <span className="ge-badge">Hit a snag</span>
            <h1>Tidemark tripped up</h1>
            <p>Something went wrong before the app could load. Everything you&apos;ve logged is safe.</p>
            {error.digest ? <p className="ge-code">Error code {error.digest}</p> : null}
            <div className="ge-actions">
              <button type="button" className="ge-btn ge-primary" onClick={() => reset()}>
                Try again
              </button>
              {/* A hard navigation on purpose: the client router may be the thing that broke. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a className="ge-btn" href="/">
                Reload home
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
