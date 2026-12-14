# AGENTS.md

<!-- waypost:begin -->
## Waypost Contract

- In this project only, choose flags from the brief and run `waypost prepare --apply` once before a new build, major phase, first UI or tooling change. Use `--ui on` for a planned interface, `--story` for narrative, `--episode slug` for video and `--ci` for new GitHub CI. Review tools, skills and checks with `waypost doctor`. Skip setup for routine fixes, questions and planning.
- Run `waypost context --changed` to orient and resume work.
- Use `waypost spec --component ID` and `waypost history` for contracts and their changes.
- Inspect architecture with `waypost graph` and reconcile policy with `waypost sync --apply`.
- Run `waypost verify` before reporting completion. Policy lives in `.waypost.yaml` and `.waypost.lock`.
<!-- waypost:end -->

## Project Identity & Agent Skills

- **Product Name:** **Tidemark** (selected over working codename *Cadence*). Internal npm workspace package scopes (`@cadence/*`), PostgreSQL roles/helpers (`cadence_*`), and environment keys (`CADENCE_*`) remain intentionally stable across code and deployments.
- **Project-Specific Agent Skills (`.agents/skills/`):** Read the matching skill before modifying its subsystem:
  - [`tidemark-architecture-waypost`](.agents/skills/tidemark-architecture-waypost/SKILL.md) — Monorepo boundaries, package entrypoints, Waypost gates, and model routing.
  - [`tidemark-domain-math`](.agents/skills/tidemark-domain-math/SKILL.md) — Pure deterministic nutrition, yield, Kalman/TDEE, load-mode, cardio math & `N1`–`B1` fixtures.
  - [`tidemark-ai-coach-mcp`](.agents/skills/tidemark-ai-coach-mcp/SKILL.md) — 24 MCP/agent tools, taint-based risk tiering, offline smart coach parity, OAuth 2.1, BYOM egress, and 22-case evals.
  - [`tidemark-ui-design-system`](.agents/skills/tidemark-ui-design-system/SKILL.md) — Professional `Geist` + `Geist Mono` + `Barlow Condensed` typography, Atelier/Chronicle/Kinetic modes, bespoke SVGs, honest `—`/`0`/`~`/`≥` grammar, bulk UI, PWA outbox.
  - [`tidemark-security-deploy`](.agents/skills/tidemark-security-deploy/SKILL.md) — Argon2id/JWE/B-01 crypto, Postgres distributed rate limiting, CSRF, multi-user RLS, Vercel + Supabase Postgres, Railway/Fly.io hybrid, and Docker + Ollama self-hosting.
- **UI contract:** `ui/contract.v1.yaml` (tokens from `apps/web/src/app/globals.css`, ShellFrame/root-layout shells, bespoke `art_slots`, `forbid_gradients`) is enforced by the required `ui-static` check (`waypost-ui static`, baseline `.waypost-ui.baseline.json`). Run `waypost-ui sync --apply` after adding a route or token.
- **Guard & skills policy:** `guard_policy` (ratchet, `.waypost.guard-baseline.json`) blocks new secrets, unsafe sinks, SQL interpolation, migration edits/destructive DDL, env-template drift, and modules over 700 lines; legacy entries may only shrink. `agents_policy` is `enforce`: register every new `.agents/skills/*` entry in `.waypost.yaml` and keep `waypost skills --check` clean.
