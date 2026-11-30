# Tidemark

> **Open-source, self-hostable, AI-native fitness, nutrition, lifting, cardio, body-trend, and MCP OAuth 2.1 platform** — built for precision, offline reliability, and zero cloud lock-in. *(Internal workspace package scopes `@cadence/*`, database roles `cadence_*`, and `CADENCE_*` environment prefixes remain intentionally stable across code and deployments.)*

[![Waypost](https://github.com/Farzin312/tidemark/actions/workflows/waypost.yml/badge.svg)](https://github.com/Farzin312/tidemark/actions/workflows/waypost.yml)
[![Docker](https://github.com/Farzin312/tidemark/actions/workflows/docker.yml/badge.svg)](https://github.com/Farzin312/tidemark/actions/workflows/docker.yml)
![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)
![Node 22](https://img.shields.io/badge/Node-22-339933.svg)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-336791.svg)

---

## Why Tidemark?

Most fitness apps trap health history in closed SaaS silos, conflate unmeasured nutrients with `0`, run opaque "AI" black boxes without deterministic math, or fall apart offline in the gym. **Tidemark** gives athletes, lifters, and self-hosters a single verifiable execution spine:

- **Deterministic Nutrition & Recipe Yield Math:** Scales nutrients strictly in TypeScript (`packages/domain`), preserves explicit `NULL` (unknown) vs `0` (measured zero) honesty across USDA CC0 core data and isolated Open Food Facts ODbL runtime caches, freezes immutable `nutrient_snapshot_json` receipts at log time, and computes cooked/moisture-loss recipe yields.
- **Strength Training, Lifting & 5-Zone Cardio:** Supports 4 load modes (including 12-decimal `lb` ↔ `kg` storage precision), rotating 6-day / 14-day schedules, an interactive Barbell Plate Loader, a clickable Muscle Heatmap, and 5-zone heart-rate Cardio tracking with template segment builders.
- **2-State Joseph-Form Kalman & EWMA Body Trends + Adaptive TDEE:** Tracks raw scale weigh-ins alongside smoothed trend estimates and damped adaptive expenditure ("Show Your Math" inspection cards), separating fluid fluctuations from true mass trends.
- **Persistent 5-Mode AI Coach & Deterministic Offline Fallback:** Bring your own model (**BYOM** OpenAI-compatible, Anthropic Messages, or **$0 local Ollama**) with inline AI Quick-Log Bars, browser voice capture (`MediaRecorder` + STT), taint-aware confirmation tiers (`B-02`), and a deterministic offline command grammar so 100% of core logging works with zero AI keys or connectivity.
- **MCP OAuth 2.1 Server & Desktop Bridge:** Exposes **19 strict Zod-validated tools** over Streamable HTTP (`/api/mcp`) and stdio (`packages/mcp/bin/cadence-mcp.ts`) with full OAuth 2.1 AS/RS (PKCE S256, RFC 9728 protected-resource metadata, RFC 8707 audience binding, and refresh-token reuse family revocation).
- **Professional Geist PWA UI:** Crafted with `Geist`, `Geist Mono`, and `Barlow Condensed` typography, live switchable **Atelier / Chronicle / Kinetic** visual modes, sloshing hydration tracking, bulk add workflows, `zxing-wasm` Web Worker barcode scanning, and an IndexedDB write-ahead offline outbox.
- **Self-Hostable & Multi-User Hardened:** Argon2id password hashing + AES-256-GCM rolling JWE sessions (`__Host-` cookies), B-01 versioned DEK envelope encryption for BYOM keys, two-profile DNS-pinning SSRF egress guard (`strict_public` vs opt-in `model_provider`), distributed Postgres rate limiting, same-origin CSRF enforcement, and Postgres row-level security (`cadence_app`) for invite-only family/team instances.

---

## Quick Start

### 1. Local Development

Requires **Node.js 22+**, **npm**, and **Docker with Compose v2** (plus optional [`waypost`](https://github.com/Farzin312/waypost) CLI).

```sh
git clone https://github.com/Farzin312/tidemark.git
cd tidemark
npm ci
cp -n .env.example .env
# Generate fresh secrets in .env (CADENCE_MASTER_KEY, CADENCE_SESSION_SECRET, CADENCE_SETUP_TOKEN)
docker compose up -d --wait db
npm run db:migrate
npm run db:seed    # optional: loads 14-day synthetic demo history
npm run dev
```

Visit `http://localhost:3000` (or `/setup` with your `CADENCE_SETUP_TOKEN` to create the owner account).

### 2. Self-Hosted Docker Compose (with Optional `$0` Ollama AI)

Generate a private `.env` with strong random secrets (`openssl rand -base64 32` for `CADENCE_MASTER_KEY` and `CADENCE_SESSION_SECRET`), set `CADENCE_PUBLIC_URL`, and start the stack:

```sh
# Pull the prebuilt container image or build locally:
docker pull ghcr.io/farzin312/tidemark:0.1.0
docker compose --profile app up -d --build --wait
```

To enable **$0 local AI via Ollama**, set `CADENCE_ALLOW_PRIVATE_MODEL_HOSTS=true` in `.env` and start both profiles:

```sh
docker compose --profile app --profile local-ai up -d --build --wait
docker compose exec ollama ollama pull qwen3:4b
```

See [SELF_HOSTING.md](SELF_HOSTING.md) for Tailscale Serve / Caddy HTTPS setup, multi-user invites, encrypted database backups (`scripts/backup.sh` / `scripts/restore.sh`), streaming USDA FDC imports (`scripts/import-usda.ts`), and the background maintenance worker (`scripts/worker.ts`).

### 3. Cloud Deployment: Vercel + Supabase Postgres (or Railway / Fly.io)

Deploy the web app to Vercel connected to a managed **Supabase PostgreSQL 16** database:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFarzin312%2Ftidemark&root-directory=apps%2Fweb)

1. Run `npm ci && npm run db:migrate` from a trusted host against your Supabase `DIRECT_URL` (port `5432`).
2. Import the repository into Vercel with **Root Directory** set to `apps/web` (the included `apps/web/vercel.json` builds from the monorepo root and registers the daily `/api/internal/cron` sweep) or deploy from the root (`vercel.json`).
3. Set required environment variables in Vercel (`DATABASE_URL` transaction pooler `:6543`, `DIRECT_URL`, `CADENCE_DB_SSL=require`, `CADENCE_PUBLIC_URL`, `CADENCE_MODE`, `CADENCE_MASTER_KEY`, `CADENCE_SESSION_SECRET`, `CADENCE_SETUP_TOKEN`, `CRON_SECRET`, `CADENCE_DEMO_LOGIN=false`).

For persistent long-lived MCP SSE streams and an always-on maintenance worker, deploy the Docker image on **Railway** or **Fly.io** backed by Supabase Postgres. Full step-by-step instructions live in [SELF_HOSTING.md](SELF_HOSTING.md).

---

## MCP OAuth 2.1 Client Setup

Connect Claude Code, Codex CLI, or Cursor to your HTTPS Tidemark origin:

```sh
# Claude Code (Streamable HTTP + OAuth 2.1 PKCE)
claude mcp add --transport http tidemark https://YOUR-HOST/api/mcp

# Codex CLI
codex mcp add tidemark --url https://YOUR-HOST/api/mcp
codex mcp login tidemark
```

Cursor remote configuration:

```json
{
  "mcpServers": {
    "tidemark": {
      "url": "https://YOUR-HOST/api/mcp"
    }
  }
}
```

Or use the local stdio-to-HTTP OAuth bridge (RFC 8252 loopback callback) from a local checkout:

```json
{
  "mcpServers": {
    "tidemark": {
      "command": "/absolute/path/to/tidemark/node_modules/.bin/tsx",
      "args": [
        "/absolute/path/to/tidemark/packages/mcp/bin/cadence-mcp.ts",
        "--server", "https://YOUR-HOST",
        "--scope", "nutrition:read"
      ]
    }
  }
}
```

---

## Architecture & Waypost Governance

All UI mutations, offline outbox replays, BYOM agent runs, and MCP tool calls execute through a single trusted spine — **never** letting models or client components issue SQL queries or handle raw credentials:

```
PWA UI / Offline Outbox / In-App BYOM Agent / MCP OAuth 2.1 Clients
                                │
                                ▼
        @cadence/app (CommandContext · Idempotency · Risk Tiers · Rate Limit · Audit)
                                │
          ┌─────────────────────┼─────────────────────┐
          ▼                     ▼                     ▼
   @cadence/domain       @cadence/crypto        @cadence/db
 (Pure TS Math & Eval)  (Argon2id/JWE/B-01)  (Postgres 16 · 33 Tables · RLS)
```

| Workspace / Component | Package / Path | Responsibility |
|---|---|---|
| Domain Engine | `@cadence/domain` (`packages/domain`) | Pure nutrition scaling, yield math, Kalman/EWMA trends, adaptive TDEE, load modes, cardio pace, offline grammar |
| Contracts | `@cadence/contracts` (`packages/contracts`) | Shared Zod schemas, 19 MCP/agent tool contracts, taint & confirmation risk policy, REST DTOs |
| Crypto | `@cadence/crypto` (`packages/crypto`) | Server-only Argon2id, rolling AES-256-GCM JWE sessions, B-01 HKDF-SHA256 DEK envelope encryption |
| Food Sources | `@cadence/food-sources` (`packages/food-sources`) | USDA CC0 & OFF ODbL normalizers, sanitization, two-profile DNS-pinning SSRF egress guard |
| Database | `@cadence/db` (`packages/db`) | 10 checksummed Postgres 16 migrations (33 `public` tables + `ops`), `ScopedDb`, RLS, seeds |
| Agent Gateway | `@cadence/agent` (`packages/agent`) | BYOM OpenAI-compatible & Anthropic adapters, taint-aware planner (`B-02`), STT/TTS adapters |
| MCP Server | `@cadence/mcp` (`packages/mcp`) | Streamable HTTP `/api/mcp`, OAuth 2.1 AS/RS (PKCE S256, RFC 9728/8707/8252), stdio CLI bridge |
| Application Services | `@cadence/app` (`packages/app`) | Authenticated domain orchestration, distributed Postgres rate limiter, CSRF, export, audit |
| Web PWA | `@cadence/web` (`apps/web`) | Next.js App Router PWA, 10 screens, Geist UI + SVG visualizations, HTTP/OAuth/MCP routes |
| Tooling & Fixtures | `scripts/`, `fixtures/` | Maintenance worker, streaming USDA importer, encrypted backup/restore, 22-case AI evals, `N1`–`B1` fixtures |

Structural boundaries (`no_cycles`, pure domain, no `@cadence/db` or `@cadence/crypto` imports in agent/MCP/web) and verification gates are enforced by **Waypost 0.3.0** (`.waypost.yaml`, `.waypost.lock`):

```sh
waypost graph --check-boundaries
waypost verify --all
```

`waypost verify --all` runs all 9 policy gates: `waypost-boundaries`, `ts-typecheck`, `ts-typecheck-2`, `lint`, `lint-2`, `ts-test`, `db-integration`, `ai-eval-mock`, and `web-build-and-secrets`.

---

## Project Agent Skills

Contributors and coding agents automatically get subsystem guardrails documented in [AGENTS.md](AGENTS.md) and `.agents/skills/`:

- [`tidemark-architecture-waypost`](.agents/skills/tidemark-architecture-waypost/SKILL.md) — Monorepo boundaries, package entrypoints, Waypost gates, and naming stability
- [`tidemark-domain-math`](.agents/skills/tidemark-domain-math/SKILL.md) — Deterministic nutrition, yield, Kalman/TDEE, load-mode, cardio math & `N1`–`B1` fixtures
- [`tidemark-ai-coach-mcp`](.agents/skills/tidemark-ai-coach-mcp/SKILL.md) — 19 MCP/agent tools, taint-based risk tiering, offline coach parity, OAuth 2.1, BYOM egress & 22-case evals
- [`tidemark-ui-design-system`](.agents/skills/tidemark-ui-design-system/SKILL.md) — `Geist` + `Geist Mono` + `Barlow Condensed` typography, Atelier/Chronicle/Kinetic modes, SVG grammar & PWA outbox
- [`tidemark-security-deploy`](.agents/skills/tidemark-security-deploy/SKILL.md) — Argon2id/JWE/B-01 crypto, Postgres rate limiting, CSRF, RLS, Vercel + Supabase & Docker + Ollama deployments

---

## Security, Data Licensing & Documentation

- **Code License:** [MIT License](LICENSE)
- **Food Data Provenance:** Seeded core relies on USDA FoodData Central SR Legacy & Foundation datasets (**CC0** public domain). Optional runtime Open Food Facts lookups (**ODbL** / **CC BY-SA**) remain strictly isolated by source provenance.
- **Security Policy:** See [SECURITY.md](SECURITY.md) for responsible disclosure, encryption specs, SSRF controls, and OAuth/export guarantees.
- **Additional Docs:** [SELF_HOSTING.md](SELF_HOSTING.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) · [`docs/`](docs/) (architecture blueprint, ADRs, schema ERD, MCP contracts, design showcase, math & AI eval specs, independent review log)
