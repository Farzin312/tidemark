# 12 — Environments: Development, Staging, Production

> **Status:** Accepted (Wave 5.1). **Date:** 2026-11-30
> Companion files: [`.env.example`](../.env.example), [`.env.staging.example`](../.env.staging.example),
> [`.env.production.example`](../.env.production.example).

Tidemark runs the same code in three tiers. The tier is resolved once at startup (`packages/app/src/config.ts`) and
drives the fail-closed defaults below.

```
CADENCE_ENV (development|dev, staging|preview, production|prod)
  → else VERCEL_ENV (production → production, preview → staging, development → development)
  → else NODE_ENV === 'production' ? production : development
```

`GET /api/health` and `GET /api/v1/auth/status` both report the resolved `env`.

---

## 1. Environment matrix

| | **Development** | **Staging** | **Production** |
|---|---|---|---|
| Where | Laptop: `npm run dev` + Docker Postgres | Vercel **Preview** (stable alias, e.g. `staging.tidemark.example.com`) | Vercel **Production** (`tidemark.example.com`) or self-hosted Docker |
| `CADENCE_ENV` | `development` | `staging` | `production` |
| `CADENCE_MODE` | `single_user` (default) | `multi_user` | `multi_user` (or `single_user` for a personal instance) |
| Database | Docker Postgres 16 (`127.0.0.1:5432`) | **Separate** Supabase project | **Separate** Supabase project |
| `DATABASE_URL` | local | Supavisor transaction pooler `:6543` | Supavisor transaction pooler `:6543` |
| `DIRECT_URL` (migrations/CLIs) | — (falls back to `DATABASE_URL`) | session/direct `:5432` | session/direct `:5432` |
| `CADENCE_DB_SSL` | — | `require` | `require` |
| Demo login (`CADENCE_DEMO_LOGIN`) | `true` (default) | `true` allowed for QA | **`false`** (default when unset) |
| Seed | `npm run db:seed` (demo owner + history) | `db:seed` or `db:seed:catalog` | **`npm run db:seed:catalog` only** |
| First owner | `/setup` (setup token optional) | `/setup` with `CADENCE_SETUP_TOKEN` | **`npm run auth:provision-owner`** (web `/setup` fails closed without a token) |
| Google OAuth client | dev client | staging client | production client |
| Search indexing | n/a | `X-Robots-Tag: noindex, nofollow` (automatic) | indexable |
| Session cookie | `cadence_session_dev` (HTTP localhost) | `__Host-cadence_session` (HTTPS) | `__Host-cadence_session` (HTTPS) |
| Cron (`CRON_SECRET`) | unset (endpoint inert) | staging secret | production secret |

Hard rule: **no key, secret, database, or OAuth client is ever shared between tiers.** A leaked staging secret must not
unlock production data, and production cookies must not validate on staging.

---

## 2. Where configuration lives

| File / store | Tracked? | Loaded automatically? | Purpose |
|---|---|---|---|
| `.env.example`, `.env.staging.example`, `.env.production.example` | ✅ committed (`!.env*.example`) | never | Templates with placeholders only — no real values, ever |
| `.env` | ❌ ignored | yes — local dev, CLIs, tests | Shared local defaults (Docker Postgres, dev keys) |
| `.env.local` | ❌ ignored | yes — local dev/CLI only; **skipped** when `NODE_ENV=production`, `VERCEL=1`, or under tests | Personal dev overrides (e.g. your dev Google client) |
| `.env.staging.local` | ❌ ignored | **never** | Operator copy of staging values for one-off CLI runs |
| `.env.production.local` | ❌ ignored | **never** | Operator copy of production values for one-off CLI runs |
| Vercel env → *Preview* | dashboard / `vercel env` | injected by the platform | Staging runtime |
| Vercel env → *Production* | dashboard / `vercel env` | injected by the platform | Production runtime |

Loading rules (`loadRootEnv()` in `packages/db/src/client.ts`):

1. Values already in `process.env` **always win, per key**. A preset `DATABASE_URL` no longer prevents a missing
   `CADENCE_SESSION_SECRET` from loading.
2. Then `.env.local` (dev only), then `.env`.
3. `.env.staging.local` / `.env.production.local` are never read implicitly. To run a CLI against a hosted tier, source
   the file explicitly in a subshell so nothing lingers:

   ```sh
   ( set -a; . ./.env.production.local; set +a; npm run db:migrate && npm run db:seed:catalog )
   ```

4. The database pool fails fast after `CADENCE_DB_CONNECT_TIMEOUT_MS` (default 8 s), so `/api/v1/auth/status` returns a
   fail-closed answer during an outage instead of hanging.

Generating secrets (per tier, never reused): `openssl rand -base64 32` for `CADENCE_MASTER_KEY`,
`CADENCE_SESSION_SECRET`, `CADENCE_SETUP_TOKEN`, and `CRON_SECRET`.

> Rotating `CADENCE_SESSION_SECRET` signs everyone out (sessions and in-flight Google sign-ins). Rotating
> `CADENCE_MASTER_KEY` requires re-wrapping stored BYOM keys — do not rotate it casually.

---

## 3. Sign in with Google (OAuth 2.0 + PKCE + OIDC)

Tidemark is its own OpenID Connect relying party (no third-party auth service, no new npm dependencies — `jose` in
`@cadence/crypto`). Flow: `GET /api/v1/auth/google` seals `state` + `nonce` + PKCE `code_verifier` into a 10-minute
HttpOnly SameSite=Lax cookie and redirects to Google with `code_challenge_method=S256` and scope `openid email profile`.
`GET /api/v1/auth/google/callback` checks `state`, exchanges the code server-side, verifies the ID token (RS256 against
Google's JWKS, issuer, audience, `azp`, nonce, `email_verified === true`), then resolves the account:

1. known `google_sub` → sign in (account must be active);
2. known verified email → link `google_sub`, sign in;
3. empty instance in dev/staging without a setup token → create the owner;
4. `multi_user` + pending invitation for that email → consume it, create the account with the invited role;
5. `multi_user` + `CADENCE_GOOGLE_OPEN_SIGNUP=true` → create a `member`;
6. otherwise redirect to `/login?oauth_error=invite_required | registration_closed | account_disabled | …`.

### 3.1 Google Cloud Console setup (repeat per environment)

1. Create (or pick) a Google Cloud project **per tier** — or at least a separate OAuth client per tier.
2. **APIs & Services → OAuth consent screen:** user type *External*; app name *Tidemark*; add your support email;
   scopes `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. Keep staging in *Testing* with test users;
   publish production.
3. **Credentials → Create credentials → OAuth client ID → Web application.**
4. **Authorized JavaScript origins** and **Authorized redirect URIs** — exactly:

   | Tier | Authorized JavaScript origin | Authorized redirect URI |
   |---|---|---|
   | Development | `http://localhost:3000` | `http://localhost:3000/api/v1/auth/google/callback` |
   | Staging | `https://staging.tidemark.example.com` | `https://staging.tidemark.example.com/api/v1/auth/google/callback` |
   | Production | `https://tidemark.example.com` | `https://tidemark.example.com/api/v1/auth/google/callback` |

   The redirect URI is always `${CADENCE_PUBLIC_URL}/api/v1/auth/google/callback`. Per-commit Vercel preview URLs are
   not registrable — set `CADENCE_PUBLIC_URL` on Preview to the **stable staging alias**.
5. Put the client ID/secret in that tier only:

   ```sh
   GOOGLE_CLIENT_ID=…apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=…
   CADENCE_GOOGLE_OPEN_SIGNUP=false   # true = any verified Google account may join a multi_user instance as member
   ```

   Google sign-in turns on only when **both** ID and secret are set (`auth/status → google_auth_enabled`).

---

## 4. Production database bootstrap

```sh
( set -a; . ./.env.production.local; set +a
  npm run db:migrate            # uses DIRECT_URL (:5432) — DDL + session advisory lock
  npm run db:seed:catalog       # global USDA foods + exercise catalogue, ZERO users, idempotent
)
```

- `db:seed:catalog` runs in one transaction under `pg_advisory_xact_lock(72361002)`, matches pre-existing rows by stable
  provenance, and inserts nothing on re-runs. **Never run `npm run db:seed` against production** — it creates the demo
  owner with a published password. If it ever ran on a hosted database, disable or re-provision that account
  (re-provisioning bumps `session_epoch`, signing out every device).

### 4.1 Owner provisioning

```sh
( set -a; . ./.env.production.local; set +a
  read -rs OWNER_PASSWORD && export OWNER_PASSWORD     # typed, not stored in shell history
  OWNER_USERNAME=yourname OWNER_EMAIL=you@example.com \
  OWNER_DISPLAY_NAME="Your Name" OWNER_TIMEZONE=America/New_York \
  npm run auth:provision-owner
)
# → owner ready: username=yourname, role=owner, action=created
```

- Reads only `OWNER_*` environment variables; never logs the password or hash.
- Takes the same bootstrap lock (`pg_advisory_xact_lock(72361001)`) as web registration and Google sign-up.
- Re-running updates the existing owner (username, email, password, re-activates, clears lockout, bumps
  `session_epoch`) — the supported way to rotate the owner password or recover a locked account.
- Refuses to take a username/email that belongs to another account.

---

## 5. Promotion checklist

**Development → Staging**

- [ ] `npm run typecheck && npm run lint && npm test && npm run test:db` green; `waypost verify` green in CI.
- [ ] New migrations are additive and forward-only (never edit an applied `00NN_*.sql` — checksums are enforced).
- [ ] Staging Vercel *Preview* env has its own `DATABASE_URL`/`DIRECT_URL`, keys, `CRON_SECRET`, Google client.
- [ ] `db:migrate` against staging; `db:seed:catalog` (and optionally `db:seed` for QA data).
- [ ] Smoke: `/api/health` (`env: "staging"`), `/api/v1/auth/status`, password + username login, Google sign-in,
      invite → Google sign-up, MCP OAuth connect, response carries `X-Robots-Tag: noindex, nofollow`.

**Staging → Production**

- [ ] Same commit SHA that passed staging.
- [ ] Production env vars reviewed: `CADENCE_ENV=production`, `CADENCE_DEMO_LOGIN=false` (or unset),
      `CADENCE_DB_SSL=require`, `CRON_SECRET` set, production Google client, `CADENCE_PUBLIC_URL` = canonical HTTPS origin.
- [ ] Take a Supabase backup / PITR marker.
- [ ] `db:migrate` (via `DIRECT_URL`), then `db:seed:catalog` (idempotent).
- [ ] Owner exists (`auth:provision-owner`); `/api/v1/auth/status` shows `has_owner: true`,
      `registration_mode: "invite_only"` (multi_user) or `"closed"` (single_user), `demo_login_enabled: false`.
- [ ] Smoke: health, login, Google sign-in for the owner (links by verified email), cron (`Authorization: Bearer`).
- [ ] Confirm no demo account exists in production (`SELECT count(*) FROM users WHERE email = 'demo@cadence.local'` → 0).

**Rollback:** redeploy the previous Vercel deployment. Migrations are forward-only and additive, so the previous build
runs against the newer schema; never "down-migrate".
