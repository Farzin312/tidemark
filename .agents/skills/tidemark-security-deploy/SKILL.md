---
name: tidemark-security-deploy
description: >-
  Protect and deploy Tidemark - auth, sessions, crypto, rate limits, tenant isolation, SQL
  migrations, Vercel, Supabase and Docker. Use when changing any of these, env templates or
  security headers, or when a deploy fails. Skip for UI, domain math and MCP tool contracts.
---

# Tidemark Security, Multi-User Isolation & Deployment

**Use when:** touching auth, sessions, crypto, rate limits, CSRF/headers, RLS or tenant isolation, migrations, env templates, Docker/Vercel/Fly deployment, or self-hosting docs.

**Skip when:** the change is UI, domain math, or MCP tool contracts with no auth, secret, tenancy, or deployment impact.

## Security Architecture
- **Auth & Sessions (`packages/app/src/auth.ts`, `packages/crypto`):** Argon2id (19 MiB, 2 iterations, 1 lane), timing-equalized dummy hash for unknown / disabled / locked / passwordless accounts, encrypted JWE `HttpOnly`/`SameSite=Lax` cookies (`__Host-` + `Secure` in HTTPS prod) tied to `users.session_epoch`. **Sign out all devices** bumps the epoch AND revokes every `mcp_tokens` row (`user_revoked`).
- **Brute force (MED-2 / LOW-2):** failures are counted per **(identifier, client IP)** in `auth:login_pair` (5 / 15 min, HMAC subject keyed from `CADENCE_SESSION_SECRET`, serialized with a per-pair advisory lock). The bucket is peeked BEFORE the account lookup, so real and unknown identifiers get the identical `429`; another IP is unaffected (no lockout DoS). Backstop: 25 failures from any IPs lock the account for 15 min, answered with the generic `401` (no lock oracle). `auth:login` (15 / 5 min per IP) still applies at the route.
- **Client IP (MED-3, `clientIpOf`):** platform headers are trusted only on their platform — `VERCEL=1` → `x-vercel-forwarded-for`; `FLY_APP_NAME` → `fly-client-ip`; else rightmost `x-forwarded-for` hop (`CADENCE_TRUSTED_PROXY_HOPS`) → `x-real-ip`. Behind Cloudflare / a custom proxy set `CADENCE_CLIENT_IP_HEADER` (e.g. `cf-connecting-ip`).
- **Invite-only perfection:** demo login defaults ON only in `development` (`CADENCE_DEMO_LOGIN`) and production ignores the setting: `loadConfig()` and `auth.ts` both refuse it there, so never add a flag that brings it back. Multi-user demo on staging also needs `CADENCE_ALLOW_MULTI_USER_DEMO=true`, and `demo@cadence.local` can never manage invites/users outside dev (seed makes it a `member` when an owner exists or on staging). First-owner setup (web + Google) requires `CADENCE_SETUP_TOKEN` outside `development`; `REPLACE_WITH_…` / `CHANGE_ME…` placeholders count as unset. Invite links carry the token in the fragment (`/setup#invite=…&email=…`); Google invited sign-up posts it to `POST /api/v1/auth/google` (same-origin form/JSON → sealed hash in the state cookie → 303). Only the owner can invite admins, sees every invite (`invited_by`) and can revoke any; admins see/revoke only their own.
- **Google linking (MED-1):** auto-link to an existing account only for `@gmail.com` / `@googlemail.com` AND when that account's email is verified or it has no password; otherwise `account_conflict`. Provision with `OWNER_EMAIL_VERIFIED=true` / `USER_EMAIL_VERIFIED=true` when you control the mailbox.
- **User management:** owner-only `GET /api/v1/auth/users` and `PATCH /api/v1/auth/users/:id` (`{ status: 'active' | 'disabled' }`; disabling bumps the epoch and revokes MCP tokens; never self / owner). CLI: `npm run auth:provision-owner` and `npm run auth:provision-user` (`USER_USERNAME`, `USER_EMAIL`, `USER_PASSWORD`, `USER_ROLE=member|admin`, …; env-only, never logs secrets; re-provisioning revokes sessions + MCP tokens).
- **Tenant Isolation:** `CADENCE_MODE=single_user` locks registration after owner setup; `CADENCE_MODE=multi_user` gates signup on single-use email-bound hashed invites, enforces composite owner foreign keys + `ScopedDb` tenant scoping + PostgreSQL RLS (`0008_rls_policies.sql`), and encrypts each user's BYOM API keys with B-01 AES-256-GCM AAD (`connectionId + userId`). In `multi_user` + `production`, `MandatoryRlsScopedDb` (`packages/app/src/container.ts`) sets the `cadence_app` role inside every user transaction. There is no startup probe and no cached failure; a role or privilege error answers `503`. Other environments probe on the first transaction. With `CADENCE_ALLOW_PRIVATE_MODEL_HOSTS=true`, only owner/admin may target private/LAN model hosts; members always get `strict_public` egress.
- **Supabase Data API (MED-6, `0012_harden_supabase_rls_and_grants.sql`):** RLS on `mcp_oauth_clients` (only a `cadence_app` SELECT policy for the caller's own authorised clients), and `anon` / `authenticated` lose all privileges on `public` + `ops` (guarded no-op on plain Postgres).
- **Migrations on a live database (`packages/db/migrations/`):** applied files never change. Set a short `lock_timeout` before `ALTER TABLE` on a table with rows, add a `CHECK` or `FOREIGN KEY` as `NOT VALID` and validate it in a second statement, and index each foreign key and each column an RLS policy filters on. A new view needs `security_invoker = true`, or it bypasses RLS.
- **Headers:** global CSP (`default-src 'self'`, `frame-ancestors 'none'`, `form-action 'self' https://accounts.google.com`; `/oauth/*` sends its own), HSTS in production builds, `Referrer-Policy: no-referrer` + `Cache-Control: no-store` on `/login` and `/setup`.
- **Distributed Postgres Rate Limiting (`ops.rate_limit_buckets`):** Atomic fixed-window rate limits in `packages/db/src/repos/rate-limit.ts` survive Vercel serverless cold starts and multi-container scale with zero Redis, returning `X-RateLimit-*` and `Retry-After` headers on `429`.
- **CSRF & Exports:** Browser cookie mutations validate same-origin `Origin` against `CADENCE_PUBLIC_URL` / `Host`. CSV exports neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`); JSON exports isolate ODbL Open Food Facts records from USDA CC0 / user data.

## Deployment Modes
1. **Vercel + Supabase Postgres (`vercel.json`, `/api/internal/cron`):**
   - Set `DATABASE_URL` to Supabase Transaction Pooler (`:6543`) and `DIRECT_URL` to Supabase direct Postgres (`:5432`) for `npm run db:migrate`.
   - `resolveSslConfig` auto-enables TLS on `.supabase.co`/`.supabase.com`; `0008_rls_policies.sql` safely skips superuser-only role creation on managed Postgres while `ops.rate_limit_buckets` persists limits across lambdas.
   - Keep `CADENCE_DEMO_LOGIN=false` on staging, set `CADENCE_SETUP_TOKEN` (or provision via CLI) and a strong `CRON_SECRET`. Note: Vercel serverless caps request runtime and cannot host stateful long-lived MCP SSE streams or local Ollama.
2. **Railway / Fly.io + Supabase Postgres (Persistent Node Hybrid):**
   - Uses your Supabase Postgres database alongside Tidemark's verified Node 22 Docker image (`Dockerfile`), enabling persistent streaming AI, stateful `/api/mcp` sessions, and continuous `scripts/worker.ts`.
3. **100% Private Self-Hosted Docker Compose:**
   - `docker compose --profile app up -d` (add `--profile local-ai` for `$0` private local Ollama), automated DB snapshots with `scripts/backup.sh` / `scripts/restore.sh`, and private HTTPS over Tailscale Serve / Caddy.

## Verification Commands
```sh
npm run db:migrate
npm run test:db
npx vitest run packages/crypto packages/food-sources packages/db/src/__tests__/schema.db.spec.ts packages/app/src/__tests__/app.db.spec.ts
docker compose --profile app --profile local-ai config --quiet
```
