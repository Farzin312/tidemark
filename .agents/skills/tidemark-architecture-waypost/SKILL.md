---
name: tidemark-architecture-waypost
description: >-
  Work inside the Tidemark monorepo while preserving strict Waypost architecture
  boundaries, package entrypoints, database schema isolation, and brand/internal naming conventions.
---

# Tidemark Architecture & Waypost Governance

**Use when:** adding a package, cross-package import, top-level file, or Waypost policy change, or orienting in the monorepo before a multi-package change.

**Skip when:** the change stays inside one component and its existing imports; the `boundaries:` rules in `.waypost.yaml` and `waypost verify` already enforce the rest.

## Identity & Naming
- **Product Name:** **Tidemark** (used in UI copy, metadata, PWA manifest, root `package.json`, and deployment docs).
- **Internal Workspace Scope:** `@cadence/*` package names (`packages/*`), `cadence_*` DB helpers/roles, and `CADENCE_*` environment variables are retained intentionally so package imports and self-hosted environments stay stable. Do not rename `@cadence/*` package scopes casually.

## Single Trusted Execution Spine
Every client path — Next.js UI, offline IndexedDB outbox, in-app BYOM Agent, and external MCP clients — routes through `@cadence/app` (`CommandContext` → distributed Postgres rate limiting / idempotency / risk-tier gate / audit → pure deterministic `@cadence/domain` → `ScopedDb` / PostgreSQL 16).

## Strict Waypost Component Boundaries (`.waypost.yaml`)
- **`cadence-domain`** (`packages/domain/**`): Pure TypeScript ONLY. Zero I/O, zero `fetch`, zero DB/crypto imports. Includes the deterministic gamification engine (`src/gamification/`); `@cadence/app` (`services/gamification.ts`) gathers rows and calls it, and web/MCP only read its DTO.
- **`cadence-contracts`** (`packages/contracts/**`): Shared Zod schemas, 24 MCP/agent tool contracts, 9 OAuth scopes, tier policy, REST DTOs (including `GamificationSummaryDto`). Must ONLY be imported via its barrel (`@cadence/contracts`).
- **`cadence-crypto`** (`packages/crypto/**`): Server-only Argon2id, AES-256-GCM B-01 envelope encryption, and JWE session cookies. Must ONLY be imported via its barrel (`@cadence/crypto`), NEVER by `cadence-web`, `cadence-agent`, or `cadence-mcp`.
- **`cadence-db`** (`packages/db/**`): PostgreSQL 16 migrations (`0000`–`0009+`), `ScopedDb`, repos. Exactly **33 `BASE TABLE` tables in `public`**; operational state (`_cadence_migrations`, `rate_limit_buckets`) lives in `ops` schema. NEVER imported by `cadence-web`, `cadence-agent`, or `cadence-mcp`.
- **`cadence-web`** (`apps/web/**`): Next.js App Router PWA & route handlers. Calls `@cadence/app`, `@cadence/contracts`, `@cadence/domain`, and `@cadence/mcp` — NEVER imports `@cadence/db` or `@cadence/crypto`.
- **Gamification adds no tables.** XP, rings, challenges, medals and the mascot are derived on read from existing meals, workouts, cardio, body, hydration and goal rows; `ui.sound_effects` and `ui.mascot_enabled` are rows in the existing preferences table. The **33 `BASE TABLE`** invariant still holds — a new table needs a migration, `.waypost` review and an update to that count.

## Mandatory Workflow & Verification
1. Inspect impacted components first:
   ```sh
   waypost context --changed
   waypost graph --check-boundaries
   ```
2. If you add new top-level files or change cross-component imports in `scripts/`, map them in `.waypost.yaml` (`fail_closed_on_unmapped: true` is active) and update `.waypost.lock`:
   ```sh
   waypost sync --apply
   ```
3. Before finishing any change:
   ```sh
   waypost verify --all
   ```

## Recommended Model & Effort Routing
- **Domain math, SQL/CLI scripts, eval fixtures:** `codex:gpt-6.2-astra` (`reasoningEffort: high`).
- **Backend security, APIs, DB repos, OAuth/MCP:** `claudeAgent:claude-opus-5-5` (`effort: high`).
- **UI/UX & interactive SVG visualizations:** `claudeAgent:claude-fable-5-2` (`effort: high`).
- **Cross-family independent review:** `antigravity:gemini-4-neon` (`thought_level: high`).
