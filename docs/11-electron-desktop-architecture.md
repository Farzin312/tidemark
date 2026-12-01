# 11 — Desktop Architecture (Electron): Companion, Standalone, and Hybrid

> **Status:** Proposed ADR (Wave 5.1). Nothing in `apps/desktop` exists yet; this document fixes the shape before code.
> **Date:** 2026-11-30
> **Scope:** How Tidemark ships on macOS / Windows / Linux desktops without weakening the single trusted execution
> spine (`@cadence/app` → `ScopedDb` → PostgreSQL 16) or the Waypost boundaries in [`.waypost.yaml`](../.waypost.yaml).

---

## 1. Decision summary

Tidemark will offer **three desktop modes from one Electron shell** (`apps/desktop`), selected at first run and
switchable in Settings:

| Mode | What runs locally | Where data lives | Who it is for |
|---|---|---|---|
| **A — Thin Companion** | A hardened `BrowserWindow` pointed at a Tidemark URL + native conveniences | Remote server (Vercel + Supabase, or self-hosted) | Most users; phone + web + desktop share one account |
| **B — Standalone (zero Docker)** | Next.js standalone server + embedded Postgres + migrations | A local data directory on this machine | Privacy-first single user, offline-first, no server at all |
| **C — Hybrid** | Mode A window **plus** a local daemon bridging local Ollama and a local stdio MCP server | Cloud (sync across devices); inference and MCP stay local | Users who want cloud sync *and* private local AI / IDE agents |

The Electron main process **never** contains domain logic, SQL, or secret handling of its own. In Mode A/C it is a
browser with native affordances; in Mode B it supervises the same Next.js server that ships in the Docker image. All
business rules keep flowing through `@cadence/app`.

---

## 2. Mode A — Thin Desktop Companion

A native window around an existing Tidemark origin (e.g. `https://tidemark.example.com` or a Tailscale/self-hosted URL).

### 2.1 Window hardening (non-negotiable)

```ts
new BrowserWindow({
  webPreferences: {
    contextIsolation: true,      // preload runs in an isolated world
    sandbox: true,               // renderer is an OS-sandboxed Chromium process
    nodeIntegration: false,      // no `require` in web content
    nodeIntegrationInWorker: false,
    webviewTag: false,
    spellcheck: true,
    preload: path.join(__dirname, 'preload.cjs'),
  },
});
```

- **Origin pinning:** `will-navigate` / `setWindowOpenHandler` allow only the configured origin (exact
  `scheme://host:port`). Everything else opens in the system browser via `shell.openExternal` after an allow-list
  check (`https:` only, plus `accounts.google.com` handled specially — see §2.4).
- **Permissions:** `session.setPermissionRequestHandler` grants `media` (voice logging) and `notifications` only to the
  pinned origin; all other permission requests are denied.
- **CSP:** the web app's own headers apply (`next.config.ts`); the shell adds nothing that loosens them.
- **No remote module, no `eval` in the preload**, `app.enableSandbox()` before `ready`.

### 2.2 Native conveniences

| Feature | Implementation |
|---|---|
| **Global quick-log launcher (`⌘⇧K` / `Ctrl+Shift+K`)** | `globalShortcut.register` opens a small frameless always-on-top window at `/?quicklog=1` (the existing command bar → `POST /api/v1/command`). Same session cookie, same CSRF and rate limits. |
| **Rest-timer & reminder notifications** | Renderer asks the preload `notify({ title, body, at })`; main schedules a native `Notification`. Timers survive the window being hidden (tray). |
| **Offline indicator** | `net.isOnline()` + `online`/`offline` events surfaced to the renderer; the PWA's IndexedDB outbox (`cadence-offline-v1`) still owns queued writes. |
| **Tray / menu bar** | Today summary (fetched from `/api/v1/today` by the renderer, never by main) and quick actions. |
| **Credential storage** | Only the *server URL* and UI preferences are stored, encrypted with `safeStorage` (macOS Keychain / Windows DPAPI / libsecret). The session itself stays an HttpOnly cookie in the Electron session partition — the shell never reads it. |

### 2.3 IPC surface (preload → main), complete list

```ts
// preload.cjs — exposed via contextBridge.exposeInMainWorld('tidemarkDesktop', …)
interface TidemarkDesktopBridge {
  version(): Promise<string>;
  notify(n: { title: string; body: string; at?: string /* ISO */ }): Promise<void>;
  cancelNotification(id: string): Promise<void>;
  onConnectivity(cb: (online: boolean) => void): () => void;
  openExternal(url: string): Promise<void>;         // allow-listed https only
  getMode(): Promise<'companion' | 'standalone' | 'hybrid'>;
  localAi?: { status(): Promise<{ ollama: boolean; models: string[] }> };  // Mode C only
}
```

Every handler validates its arguments with zod in main, checks `event.senderFrame.url` against the pinned origin, and
rejects anything else. No generic `invoke(channel, …)` passthrough.

### 2.4 Sign-in inside Electron

- Username/email + password: works in-window (same cookies).
- **Google sign-in:** Google disallows OAuth in embedded webviews. The companion opens
  `GET /api/v1/auth/google?next=/desktop/handoff` in the **system browser**; after the callback sets the session there,
  `/desktop/handoff` mints a one-time, 60-second, single-use handoff code (server-side table in a future migration,
  hashed like invites) and redirects to `tidemark://auth?code=…`. The shell exchanges it over HTTPS for a session cookie
  set in its own partition. Until that endpoint exists, Mode A users sign in with password or use the Mode C local MCP.

---

## 3. Mode B — Zero-Docker Standalone Desktop App

Ship `.dmg` (macOS, notarized), `.exe`/NSIS (Windows, Authenticode), and `.AppImage`/`.deb` (Linux) that run the full
stack locally with no Docker.

### 3.1 Runtime composition

```
Electron main (supervisor)
 ├─ spawns: embedded PostgreSQL 16 (bundled binaries per OS/arch) on 127.0.0.1:<random port>
 │          data dir: <userData>/postgres   (initdb on first run, scram-sha-256 auth, random superuser password in safeStorage)
 ├─ runs:   npm-equivalent of `db:migrate` (packages/db/migrations 0000–00NN, checksum-verified) and `db:seed:catalog`
 ├─ spawns: Next.js `output: 'standalone'` server (node server.js) on 127.0.0.1:<random port>
 │          env: CADENCE_ENV=development, CADENCE_MODE=single_user, CADENCE_PUBLIC_URL=http://127.0.0.1:<port>,
 │               DATABASE_URL=…, CADENCE_SESSION_SECRET / CADENCE_MASTER_KEY generated once → safeStorage
 └─ BrowserWindow → http://127.0.0.1:<port>   (same hardening as Mode A)
```

- **Why embedded Postgres, not SQLite/PGlite by default:** the schema relies on PostgreSQL 16 features (RLS, `citext`,
  `pg_trgm`, `btree_gist` exclusion constraints, advisory locks, `NULLS NOT DISTINCT`). Bundled native Postgres keeps
  100% parity with production. **PGlite** (WASM Postgres) is tracked as an experiment for a smaller download once it
  supports the required extensions; the adapter seam is `createPool()` in `@cadence/db`.
- **Owner bootstrap:** the first launch runs the `auth:provision-owner` logic in-process (username + password typed
  into a native first-run dialog) — never the web `/setup` flow — so there is no unauthenticated setup window.
- **Ports:** loopback only, random high ports, `Host` header validated; nothing listens on `0.0.0.0`.
- **Backups:** `pg_dump` to `<userData>/backups/` on a schedule + "Export everything" (existing JSON/CSV exports).

### 3.2 Updates

`electron-updater` with signed artifacts from GitHub Releases (`publish: github`). On update: stop Next.js → run
pending migrations (forward-only, checksum-verified; a mismatch aborts and keeps the old version) → restart. The
Postgres major version is pinned per release; a major upgrade ships an explicit `pg_upgrade` step.

### 3.3 Prerequisite code change

`apps/web/next.config.ts` gains `output: 'standalone'` (also benefits the Docker image). This is the only change
Mode B needs in the existing web app.

---

## 4. Mode C — Hybrid: Vercel + Supabase cloud **plus** a local desktop daemon

Best of both: one cloud account synced across phone, web, and desktop (Vercel + Supabase, see
[12-environments-dev-staging-prod.md](12-environments-dev-staging-prod.md)), while **private inference and MCP stay on
the user's machine** and localhost is never exposed to the internet.

```
┌──────────────── user's machine ───────────────────────────────┐        ┌──────────── cloud ─────────────┐
│ Electron window ── HTTPS ───────────────────────────────────────────▶ │ Vercel (Next.js, @cadence/app) │
│                                                                │        │      │                         │
│ Local daemon (Electron utility process)                        │        │ Supabase Postgres (RLS)        │
│  ├─ Ollama bridge → http://127.0.0.1:11434 (never proxied out) │        └────────────────────────────────┘
│  └─ stdio MCP: `cadence-mcp --server https://tidemark…`  ──── OAuth 2.1 + PKCE (RFC 8252 loopback) ──▶ /api/mcp
│        ▲ spawned by Claude Desktop / Cursor / T3 Code                                                 │
└────────────────────────────────────────────────────────────────┘
```

### 4.1 Local AI (Ollama) without exposing localhost

Vercel functions cannot reach `127.0.0.1:11434` — and must not. In Mode C, **inference runs client-side**:

1. The renderer requests a *plan* from the server (`POST /api/v1/command` in "stage only" mode — the existing
   `bulk_stage_only` path), receiving structured staged items with no model call.
2. For free-text interpretation, the daemon calls the user's local Ollama (`/api/chat` on loopback) with the same tool
   schemas from `@cadence/contracts`, then submits the resulting **tool calls** to the server, which validates them
   through the normal risk-tier gate (`decideInvocation`, taint rules, confirmation for Tier 2/3).
3. The server never learns the Ollama address; model output is treated as untrusted input exactly like any BYOM
   provider (taint propagation unchanged).

The daemon only talks to `127.0.0.1` / `::1` for Ollama and refuses redirects (mirrors the egress guard in
`@cadence/food-sources`).

### 4.2 Local stdio MCP for Claude Desktop / Cursor / T3 Code

Tidemark already ships `cadence-mcp` (`packages/mcp/src/cli/stdio-bridge.ts`): a stdio ⇄ Streamable-HTTP proxy that
performs OAuth 2.1 with PKCE S256 and an RFC 8252 loopback redirect. Mode C:

- installs a per-user launcher (`~/Library/Application Support/Tidemark/bin/tidemark-mcp`, Windows/Linux equivalents)
  and offers one-click registration in Claude Desktop / Cursor / T3 Code config files (with a diff preview);
- stores MCP refresh tokens with `safeStorage` instead of the current `0600` file fallback;
- keeps a single enforcement path: every tool call still lands on `/api/mcp` → `@cadence/app`, with scopes, RFC 8707
  audience binding, refresh-reuse detection and the confirmation gates unchanged.

No inbound port is opened, nothing is tunneled, and the cloud never connects to the desktop.

---

## 5. Proposed `apps/desktop` layout

```
apps/desktop/
├─ package.json                 # "@cadence/desktop", electron, electron-builder, electron-updater, zod
├─ electron-builder.yml
├─ src/
│  ├─ main/
│  │  ├─ index.ts               # app lifecycle, single-instance lock, sandbox, protocol `tidemark://`
│  │  ├─ window.ts              # hardened BrowserWindow factory + origin pinning
│  │  ├─ ipc.ts                 # zod-validated handlers (the §2.3 list, nothing else)
│  │  ├─ quicklog.ts            # global shortcut + quick-log window
│  │  ├─ notifications.ts       # scheduled native notifications
│  │  ├─ secure-store.ts        # safeStorage wrapper (server URL, generated keys, MCP tokens)
│  │  ├─ standalone/            # Mode B: postgres.ts (initdb/start/stop), server.ts (spawn standalone), migrate.ts
│  │  └─ hybrid/                # Mode C: ollama-bridge.ts (loopback-only), mcp-install.ts
│  ├─ preload/index.cts         # contextBridge → window.tidemarkDesktop
│  └─ shared/ipc-contract.ts    # zod schemas shared by main + preload
├─ resources/                   # icons, entitlements.mac.plist, postgres binaries (Mode B, per-arch)
└─ test/                        # IPC contract tests, origin-pinning tests, Playwright-Electron smoke
```

**Waypost:** add a `cadence-desktop` component (`apps/desktop/**`) that may depend on `cadence-contracts` only, with
`deny_depends_on: [cadence-db, cadence-crypto, cadence-app]` — Mode B launches the *built* standalone server as a
child process instead of importing server packages into Electron main.

### 5.1 `electron-builder.yml` outline

```yaml
appId: app.tidemark.desktop
productName: Tidemark
directories: { output: dist, buildResources: resources }
files: ["out/**", "package.json"]
extraResources:
  - { from: "../web/.next/standalone", to: "server", filter: ["**/*"] }   # Mode B
  - { from: "resources/postgres/${os}-${arch}", to: "postgres" }           # Mode B
asar: true
mac:
  target: [dmg, zip]
  hardenedRuntime: true
  gatekeeperAssess: false
  entitlements: resources/entitlements.mac.plist
  notarize: true
win:
  target: [nsis]
  signtoolOptions: { publisherName: "Tidemark" }
linux:
  target: [AppImage, deb]
  category: Utility
protocols: [{ name: Tidemark, schemes: [tidemark] }]
publish: { provider: github, releaseType: release }
```

---

## 6. Security checklist (release gate)

- [ ] `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webviewTag: false` on **every** window.
- [ ] Navigation + `window.open` pinned to the configured origin; external links via allow-listed `openExternal`.
- [ ] IPC: fixed channel list, zod-validated payloads, sender-frame origin check, no generic passthrough.
- [ ] Permission handler grants only `media` + `notifications` to the pinned origin.
- [ ] Secrets only via `safeStorage`; never in `localStorage`, logs, or crash reports.
- [ ] Mode B listens on loopback only with random ports; Postgres uses scram auth and a generated password.
- [ ] Mode C Ollama bridge is loopback-only, no redirects; MCP stays OAuth 2.1 + PKCE with server-side enforcement.
- [ ] Code signing + notarization (macOS), Authenticode (Windows); `electron-updater` verifies signatures.
- [ ] Electron kept within the supported release window; `@electron/fuses` disable `RunAsNode`, enable
      `EnableCookieEncryption`, `OnlyLoadAppFromAsar`.
- [ ] Automated tests: origin pinning, IPC contract fuzzing, Playwright-Electron smoke for all three modes.

---

## 7. Phased roadmap

| Phase | Deliverable | Exit criteria |
|---|---|---|
| **D0** | `apps/desktop` scaffold, Waypost component + boundary rules, CI build for 3 OSes (unsigned) | `waypost verify` green; window loads a configured URL |
| **D1** | Mode A: hardening, quick-log shortcut, notifications, tray, offline indicator, safeStorage | Security checklist items 1–5 pass automated tests |
| **D2** | Signing, notarization, `electron-updater`, crash reporting without PII | Signed auto-update round-trip on all OSes |
| **D3** | Mode C: Ollama loopback bridge + one-click `cadence-mcp` registration; desktop handoff for Google sign-in | Claude Desktop/Cursor/T3 Code call tools through `/api/mcp`; no inbound ports |
| **D4** | Mode B: `output: 'standalone'`, embedded Postgres lifecycle, migrations + catalog seed, native owner provisioning, backups | Fresh install → logged in, offline, in < 60 s; upgrade migrates cleanly |
| **D5** | PGlite experiment behind a flag; size/perf comparison | Decision recorded as an amendment to this ADR |
