# AGENTS.md

<!-- waypost:begin -->
## Waypost Contract

- In this project only, infer flags from the brief and run `waypost prepare --apply` before a new build, major phase, first UI, tooling change or requested episode. Repeat when the first manifest or test scripts arrive. Use `--ui on` for a planned interface, `--story` for narrative, `--episode slug` for video and `--ci` for new GitHub CI. Run `waypost doctor` before implementation. Skip setup for routine fixes and discussion-only requests.
- Resume with `waypost context --changed`. Before edits, run `waypost skills route --brief PATH...` for relevant skills and past failures. When uncertain, consult current primary sources using public terms, then test the claim locally.
- Use `waypost spec --component ID` and `waypost history` for contracts and their changes.
- Inspect architecture with `waypost graph` and reconcile policy with `waypost sync --apply`.
- On consequential multi-option forks (architecture, UX, story, strategy), weigh independent perspectives before committing and record rejected options.
- Run `waypost review` before reporting completion; skip when tier is none, otherwise follow its project-adaptive review loop (reproduce findings, fix confirmed issues, re-verify, max 2 passes).
- Run `waypost verify` before reporting completion. Policy lives in `.waypost.yaml` and `.waypost.lock`.
<!-- waypost:end -->

## Project Identity & Agent Skills

- **Product Name:** **Tidemark** (selected over working codename *Cadence*). Internal npm workspace package scopes (`@cadence/*`), PostgreSQL roles/helpers (`cadence_*`), and environment keys (`CADENCE_*`) remain intentionally stable across code and deployments.
- **Project-Specific Agent Skills (`.agents/skills/`, linked from `.claude/skills/` for Claude Code):** Read the matching skill before modifying its subsystem:
  - [`tidemark-architecture-waypost`](.agents/skills/tidemark-architecture-waypost/SKILL.md) — Monorepo boundaries, package entrypoints and Waypost gates.
  - [`tidemark-domain-math`](.agents/skills/tidemark-domain-math/SKILL.md) — Pure deterministic nutrition, yield, Kalman/TDEE, load-mode, cardio math & `N1`–`B1` fixtures.
  - [`tidemark-ai-coach-mcp`](.agents/skills/tidemark-ai-coach-mcp/SKILL.md) — 24 MCP/agent tools, taint-based risk tiering, offline smart coach parity, OAuth 2.1, BYOM egress, and 22-case evals.
  - [`tidemark-ui-design-system`](.agents/skills/tidemark-ui-design-system/SKILL.md) — Professional `Geist` + `Geist Mono` + `Barlow Condensed` typography, Atelier/Chronicle/Kinetic modes, bespoke SVGs, honest `—`/`0`/`~`/`≥` grammar, bulk UI, PWA outbox.
  - [`tidemark-security-deploy`](.agents/skills/tidemark-security-deploy/SKILL.md) — Argon2id/JWE/B-01 crypto, Postgres distributed rate limiting, CSRF, multi-user RLS, Vercel + Supabase Postgres, Railway/Fly.io hybrid, and Docker + Ollama self-hosting.
- **UI contract:** `ui/contract.v1.yaml` (tokens from `apps/web/src/app/globals.css`, ShellFrame/root-layout shells, bespoke `art_slots`, `forbid_gradients`) is enforced by the required `ui-static` check (`waypost-ui static`, baseline `.waypost-ui.baseline.json`). Run `waypost-ui sync --apply` after adding a route or token.
- **Guard & skills policy:** `guard_policy` (ratchet, `.waypost.guard-baseline.json`) blocks new secrets, unsafe sinks, SQL interpolation, migration edits/destructive DDL, env-template drift, and modules over 700 lines; legacy entries may only shrink. `agents_policy` is `enforce`: register every new `.agents/skills/*` entry in `.waypost.yaml` and keep `waypost skills --check` clean.
