# Tidemark

**Open-source, self-hostable, AI-native fitness, nutrition, lifting, cardio, body-trend, and MCP OAuth 2.1 platform.** Built for deterministic math, offline reliability in the gym, animated companion progression, and zero cloud lock-in. *(Internal workspace package scopes `@cadence/*`, PostgreSQL roles `cadence_*`, and `CADENCE_*` environment prefixes remain intentionally stable across code and deployments.)*

[![Waypost](https://github.com/Farzin312/tidemark/actions/workflows/waypost.yml/badge.svg)](https://github.com/Farzin312/tidemark/actions/workflows/waypost.yml)
[![Docker](https://github.com/Farzin312/tidemark/actions/workflows/docker.yml/badge.svg)](https://github.com/Farzin312/tidemark/actions/workflows/docker.yml)
![License: MIT](https://img.shields.io/badge/License-MIT-2563EB.svg)
![Node 22](https://img.shields.io/badge/Node-22-0B1020.svg)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-2563EB.svg)
![MCP: 24 Tools · 9 Scopes](https://img.shields.io/badge/MCP-24%20Tools%20%C2%B7%209%20Scopes-FF4F28.svg)

---

## Inside Tidemark

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/today-light.png" alt="Tidemark Today dashboard in Light Mode showing animated Boy Tide, Daily Quests, Fuel Dial, Next-Up Workout, and Body Trend" />
      <p align="center"><strong>Today Command Center (Light)</strong><br />Playable Daily Quests, animated Boy Tide companion, live Fuel Dial, and pull-through workout cadence.</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/today-dark.png" alt="Tidemark Today dashboard in Dark Mode with Cobalt and Tangerine Pop contrast and animated WebP companion portrait" />
      <p align="center"><strong>Today Command Center (Dark)</strong><br />High-contrast Cobalt &amp; Tangerine Pop palette with animated companion portraits and instant macro clarity.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/awards-wardrobe.png" alt="Tidemark Companion Studio in Dark Mode previewing Boy Tide in Iron Vanguard armor across 6 costumes and 7 poses" />
      <p align="center"><strong>Companion Studio &amp; Wardrobe</strong><br />Animated Boy &amp; Girl Tide companions across 6 full costumes, 7 preview poses, kits, emblems, and zero-shift try-on.</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/training-muscles.png" alt="Tidemark Training 10-group anatomical Muscle Heatmap with Chest selected, weekly volume tonnage, recovery status, and target exercise explorer" />
      <p align="center"><strong>10-Zone Muscle Heatmap &amp; Explorer</strong><br />4-tier weekly set heatmap, direct vs. indirect volume, freshness status, and target exercise launchpads.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/coach-voice.png" alt="Tidemark AI Coach auto-launching local Warm-up Ramp alongside the opt-in Live Voice Call modal" />
      <p align="center"><strong>Auto-Tool AI Coach &amp; Opt-In Voice Call</strong><br />11 automatic local instruments with zero-cost Browser Voice default and explicit consent for provider audio.</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/login-showcase.png" alt="Tidemark Sign-In experience featuring Midnight Navy split panel with animated Boy Tide running across a Cobalt baseline track" />
      <p align="center"><strong>Kinetic Sign-In &amp; Demo Access</strong><br />Uncluttered split-screen entrance with live moving Boy Tide choreography and one-click Demo Athlete preview.</p>
    </td>
  </tr>
</table>

---

## Why Tidemark?

Most fitness trackers trap health history in closed SaaS silos, silently turn unmeasured nutrients into `0`, hide predictions behind black-box models, or break the moment gym Wi-Fi drops. Tidemark unifies verified nutrition math, strength &amp; cardio programming, companion progression, and open MCP automation behind a single audited TypeScript execution spine:

- **Honest Three-State Nutrition &amp; Recipe Yield Math:** Scales nutrients deterministically in TypeScript (`packages/domain`), preserves `NULL` (unmeasured) vs. `0` (verified zero) honesty across USDA CC0 datasets and isolated Open Food Facts caches, flags estimated rows quietly on hover/focus without noisy visual clutter, freezes immutable `nutrient_snapshot_json` receipts at log time, and tracks raw-to-cooked moisture yield.
- **2-State Joseph-Form Kalman &amp; EWMA Body Trends + Adaptive TDEE:** Separates daily scale noise from true body-mass velocity and computes damped adaptive energy expenditure ("Explain" math breakdowns) directly in your unit system (`useUnits()`).
- **Strength, Muscle Intelligence &amp; 5-Zone Cardio:**
  - **Weekly Training Pulse &amp; Anatomical Heatmap:** Track 7-day working sets, sessions, total tonnage, and hit muscles on front/rear SVG heatmaps across 10 muscle groups (`Chest`, `Shoulders`, `Triceps`, `Back`, `Biceps`, `Quads`, `Hamstrings`, `Glutes`, `Calves`, `Core`) with a Target Exercise Explorer and custom exercise management.
  - **Full Program, Workout &amp; Cardio Editing:** Supports 4 load modes (including 12-decimal `lb` ↔ `kg` fidelity), 6-day / 14-day rotating schedules, barbell plate calculator, multi-select bulk actions, past session editing, and 5-zone cardio interval builders.
- **Animated Boy &amp; Girl Tide Companions &amp; 4-Tab Awards:**
  - **Real Animated Companions &amp; Portraits:** Distinct Boy Tide and Girl Tide WebP loop animations across **9 full-body poses** (`standing`, `idle`, `training`, `running`, `fueling`, `coaching`, `celebrating`, `flex`, `lost`), **animated portrait avatars** in navigation and Coach threads, and **6 wardrobe outfits** (Starter Kit + 5 full animated costumes: `streetwear`, `track_pro`, `iron_knight`, `dojo_master`, `apex_champion`) unlocked through **Levels OR Medals**.
  - **Zero-Bloat Today &amp; Queued Celebrations:** Compact playable Daily Quests strip on Today linking straight to the action (`Log meal`, `Log protein`, `Start workout`, `Log water`, `Log weight`), 4 deep-linked Awards tabs (`Quests & Path`, `Wardrobe`, `Monthly Challenges`, `Trophy Cabinet`), fixed-height Companion Studio try-on, 24 tiered medals, 8 monthly challenges, and automatic queued celebration banners with Web Audio cues.
- **Auto-Routing BYOM AI Coach, Opt-In Voice Call &amp; Offline Parity:**
  - Bring your own OpenAI-compatible, Anthropic Messages, or **$0 local Ollama** model with automatic visual routing across **11 interactive instruments** (`macro_gap`, `yield_check`, `micro_audit`, `warmup_ramp`, `overload`, `cycle_insight`, `tdee_math`, `spike_filter`, `prep_split`, `finisher`, `week_recap`), taint-based confirmation tiers (`B-02`), and 100% deterministic offline command parsing.
  - **Opt-In Live Voice Call:** Defaults to **$0 Free Browser Voice** (Web Speech API) on-device with explicit consent toggles and usage notices before sending audio to connected cloud Whisper/TTS providers.
- **Linked Household Profiles (Multi-Person, RLS-Isolated):** One Owner browser session can create and switch cleanly between isolated household member profiles (each backed by its own `users.id` and PostgreSQL Row-Level Security so logs and AI context never bleed across people), enforced via `hh`/`hhEpoch` JWE claim binding, immediate member revocation, and optional read-only AI model sharing.
- **MCP OAuth 2.1 Server (24 Tools · 9 Scopes):** Exposes **24 strict Zod-validated tools across 9 OAuth scopes** over Streamable HTTP (`/api/mcp`) and stdio (`packages/mcp/bin/cadence-mcp.ts`) with full OAuth 2.1 AS/RS (PKCE S256, RFC 9728 protected-resource metadata, RFC 8707 audience binding, and refresh-token reuse family revocation).
- **Cobalt &amp; Tangerine Pop PWA &amp; Self-Hosting Hardening:** Built with `Geist`, `Geist Mono`, and `Barlow Condensed` typography, WCAG 2.2 AA contrast in light &amp; dark modes, `zxing-wasm` Web Worker barcode scanning, IndexedDB write-ahead offline outbox, immutable `/mascot/*` asset caching, Argon2id + AES-256-GCM rolling JWE cookies (`__Host-`), B-01 DEK envelope encryption, DNS-pinning SSRF egress guards, and Postgres distributed rate limiting.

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

Available OAuth scopes: `nutrition:read`, `nutrition:write`, `training:read`, `training:write`, `metrics:read`, `metrics:write`, `goals:read`, `goals:write`, and `profile:read`.

---

## Architecture & Waypost Governance

All UI mutations, offline outbox replays, BYOM agent runs, and MCP tool calls execute through a single trusted spine, never letting models or client components issue SQL queries or handle raw credentials:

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
| Domain Engine | `@cadence/domain` (`packages/domain`) | Pure nutrition scaling, yield math, Kalman/EWMA trends, adaptive TDEE, load modes, cardio pace, gamification engine, offline grammar |
| Contracts | `@cadence/contracts` (`packages/contracts`) | Shared Zod schemas, **24 MCP/agent tool contracts**, taint & confirmation risk policy, REST DTOs |
| Crypto | `@cadence/crypto` (`packages/crypto`) | Server-only Argon2id, rolling AES-256-GCM JWE sessions (`hh`/`hhEpoch`), B-01 HKDF-SHA256 DEK envelope encryption |
| Food Sources | `@cadence/food-sources` (`packages/food-sources`) | USDA CC0 & OFF ODbL normalizers, sanitization, two-profile DNS-pinning SSRF egress guard |
| Database | `@cadence/db` (`packages/db`) | **14 checksummed Postgres 16 migrations** (33 `public` tables + `ops`), `ScopedDb`, RLS, seeds |
| Agent Gateway | `@cadence/agent` (`packages/agent`) | BYOM OpenAI-compatible & Anthropic adapters, taint-aware planner (`B-02`), STT/TTS adapters |
| MCP Server | `@cadence/mcp` (`packages/mcp`) | Streamable HTTP `/api/mcp`, OAuth 2.1 AS/RS (PKCE S256, RFC 9728/8707/8252), stdio CLI bridge |
| Application Services | `@cadence/app` (`packages/app`) | Authenticated domain orchestration, household profile switching, distributed Postgres rate limiter, CSRF, export, audit |
| Web PWA | `@cadence/web` (`apps/web`) | Next.js App Router PWA, Cobalt & Tangerine Pop design system, 60 animated/static mascot assets, HTTP/OAuth/MCP routes |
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

- [`tidemark-architecture-waypost`](.agents/skills/tidemark-architecture-waypost/SKILL.md): Monorepo boundaries, package entrypoints, Waypost gates, and naming stability
- [`tidemark-domain-math`](.agents/skills/tidemark-domain-math/SKILL.md): Deterministic nutrition, yield, Kalman/TDEE, load-mode, cardio math, gamification engine & `N1`–`B1` fixtures
- [`tidemark-ai-coach-mcp`](.agents/skills/tidemark-ai-coach-mcp/SKILL.md): 24 MCP/agent tools, 9 OAuth scopes, taint-based risk tiering, offline coach parity, BYOM egress & 22-case evals
- [`tidemark-ui-design-system`](.agents/skills/tidemark-ui-design-system/SKILL.md): `Geist` + `Geist Mono` + `Barlow Condensed` typography, Cobalt & Tangerine Pop palette, Boy/Girl Tide companions, bespoke SVGs & PWA outbox
- [`tidemark-security-deploy`](.agents/skills/tidemark-security-deploy/SKILL.md): Argon2id/JWE/B-01 crypto, household isolation, Postgres rate limiting, CSRF, RLS, Vercel + Supabase & Docker + Ollama deployments

---

## Security, Data Licensing & Documentation

- **Code License:** [MIT License](LICENSE)
- **Food Data Provenance:** Seeded core relies on USDA FoodData Central SR Legacy & Foundation datasets (**CC0** public domain). Optional runtime Open Food Facts lookups (**ODbL** / **CC BY-SA**) remain strictly isolated by source provenance.
- **Security Policy:** See [SECURITY.md](SECURITY.md) for responsible disclosure, encryption specs, SSRF controls, and OAuth/export guarantees.
- **Additional Docs:** [SELF_HOSTING.md](SELF_HOSTING.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) · [`docs/`](docs/) (architecture blueprint, ADRs, schema ERD, MCP contracts, math & AI eval specs, independent review log)
