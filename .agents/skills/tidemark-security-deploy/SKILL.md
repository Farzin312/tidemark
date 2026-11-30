---
name: tidemark-security-deploy
description: >-
  Configure, verify, or deploy Tidemark securely across self-hosted Docker Compose,
  local Ollama, Vercel Serverless, and managed Supabase PostgreSQL instances.
---

# Tidemark Security, Multi-User Isolation & Deployment

## Security Architecture
- **Auth & Sessions (`packages/app/src/auth.ts`, `packages/crypto`):** Argon2id (19 MiB, 2 iterations, 1 lane), timing-equalized dummy hash on unknown emails, 5-failure / 15-minute lockout, encrypted JWE `HttpOnly`/`SameSite=Lax` cookies (`__Host-` + `Secure` in HTTPS prod) tied to `users.session_epoch` for instant **Sign out all devices**.
- **Tenant Isolation:** `CADENCE_MODE=single_user` locks registration after owner setup; `CADENCE_MODE=multi_user` gates signup on single-use email-bound hashed invites (`/setup?invite=...&email=...`), enforces composite owner foreign keys + `ScopedDb` tenant scoping + PostgreSQL RLS (`0008_rls_policies.sql`), and encrypts each user's BYOM API keys with B-01 AES-256-GCM AAD (`connectionId + userId`).
- **Distributed Postgres Rate Limiting (`ops.rate_limit_buckets`):** Atomic fixed-window rate limits in `packages/db/src/repos/rate-limit.ts` survive Vercel serverless cold starts and multi-container scale with zero Redis, returning `X-RateLimit-*` and `Retry-After` headers on `429`.
- **CSRF & Exports:** Browser cookie mutations validate same-origin `Origin` against `CADENCE_PUBLIC_URL` / `Host`. CSV exports neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`); JSON exports isolate ODbL Open Food Facts records from USDA CC0 / user data.

## Deployment Modes
1. **Vercel + Supabase Postgres (`vercel.json`, `/api/internal/cron`):**
   - Set `DATABASE_URL` to Supabase Transaction Pooler (`:6543`) and `DIRECT_URL` to Supabase direct Postgres (`:5432`) for `npm run db:migrate`.
   - `resolveSslConfig` auto-enables TLS on `.supabase.co`/`.supabase.com`; `0008_rls_policies.sql` safely skips superuser-only role creation on managed Postgres while `ops.rate_limit_buckets` persists limits across lambdas.
   - Set `CADENCE_DEMO_LOGIN=false` and a strong `CRON_SECRET` in production. Note: Vercel serverless caps request runtime and cannot host stateful long-lived MCP SSE streams or local Ollama.
2. **Railway / Fly.io + Supabase Postgres (Persistent Node Hybrid):**
   - Uses your Supabase Postgres database alongside Tidemark's verified Node 22 Docker image (`Dockerfile`), enabling persistent streaming AI, stateful `/api/mcp` sessions, and continuous `scripts/worker.ts`.
3. **100% Private Self-Hosted Docker Compose:**
   - `docker compose --profile app up -d` (add `--profile local-ai` for `$0` private local Ollama), automated DB snapshots with `scripts/backup.sh` / `scripts/restore.sh`, and private HTTPS over Tailscale Serve / Caddy.

## Verification Commands
```sh
npm run db:migrate
npm run test:db
npx vitest run packages/crypto packages/food-sources
docker compose --profile app --profile local-ai config --quiet
```
