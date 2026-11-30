# Tidemark *(formerly Cadence codename)* — AI-Native, Self-Hostable Fitness & Nutrition Platform

> **Milestone 0 Complete (Pre-Scaffold Review Gate).** All product specifications, system architecture, 33-table PostgreSQL 16 schema, 19 MCP/agent tool contracts, 3 interactive visual design concepts, deterministic domain-math fixtures, AI adversarial evaluation plan, and independent cross-family security/consistency review are complete and verified on disk before writing application code.

---

## Document Index

| Artifact | Purpose | Primary Focus |
|---|---|---|
| [`docs/00-master-prompt.md`](docs/00-master-prompt.md) | Master specification | Original mission, scope, non-negotiables, and creative charter |
| [`docs/00-research-notes.md`](docs/00-research-notes.md) | Verified research baseline | Competitor pain points (MFP/MacroFactor/Cronometer/Hevy/wger/SparkyFitness), USDA CC0 vs OFF ODbL, iOS Safari PWA constraints, MCP OAuth 2.1, Kalman/EWMA science |
| [`docs/01-prd.md`](docs/01-prd.md) | Product Requirements Document | Naming (*Tidemark* / *Sinew* / *Plumb* vs *Cadence*), personas, 13 non-negotiables, 154 tagged capabilities (`MVP`–`Phase 5`), testable UX benchmarks, 20 open decisions |
| [`docs/02-architecture-and-adrs.md`](docs/02-architecture-and-adrs.md) | System Architecture & ADRs | Modular monolith (Next.js + TS + Postgres 16 + pg-boss), BYOM Agent Gateway, iOS-safe voice pipeline, 5-layer security/SSRF/crypto controls, 7 ADRs |
| [`docs/03-data-model-and-erd.md`](docs/03-data-model-and-erd.md) | PostgreSQL 16 Schema & ERD | Full DDL for all **33 baseline tables**, composite owner FKs, immutable nutrient snapshots, append-only revisions, `diary_days`, RLS, multi-user isolation |
| [`docs/04-mcp-and-agent-contracts.md`](docs/04-mcp-and-agent-contracts.md) | MCP & Agent Tool Contracts | Streamable HTTP + OAuth 2.1 (PKCE S256, RFC 9728/8707), RFC 8252 stdio proxy, 9 scopes, 4 risk tiers, **19 strict JSON-Schema tools**, billing honesty |
| [`docs/05-design-concepts-and-ux.md`](docs/05-design-concepts-and-ux.md) | UX & 3 Design Concepts | **Atelier** (Editorial), **Chronicle** (Unified Stream IA challenge), **Kinetic** (Gym-Floor Tactile); mobile `390×844` & desktop `1440×900` specs; Figma tokens & contrast audit |
| [`docs/06-interaction-flows.md`](docs/06-interaction-flows.md) | Annotated Interaction Flows | Sequence/state specs for compound meal log + revision, 6/14 rotating workout + bodyweight/added/assisted loads, zero-AI offline/WASM barcode fallback, "Show your math" |
| [`docs/design-concepts-showcase.html`](docs/design-concepts-showcase.html) | Interactive Prototype Showcase | Self-contained HTML showcase comparing all 3 concepts across Mobile/Desktop, Dark/Light, and playable Command/Training flows |
| [`docs/07-domain-math-and-ai-eval-plan.md`](docs/07-domain-math-and-ai-eval-plan.md) | Domain Math & AI Eval Plan | Deterministic nutrition/yield/three-state algebra, EWMA + 2-state Kalman + Adaptive TDEE, training loads/e1RM, **5 hand-verified numeric fixtures**, **22-case adversarial AI eval suite** |
| [`docs/08-opportunities-and-discovery.md`](docs/08-opportunities-and-discovery.md) | Opportunities & Discovery Backlog | **16 Opportunities We Didn't Ask For**, 33 structured Discovery Backlog entries, and 15 deliberate anti-pattern exclusions |
| [`docs/09-implementation-backlog.md`](docs/09-implementation-backlog.md) | Ordered Delivery Roadmap | Pre-Scaffold Review Gate + Vertical Slices `0`–`7` (MVP) and `8+` (Phases 2–5) with exact files, migrations, acceptance criteria, and test gates |
| [`docs/10-independent-review-log.md`](docs/10-independent-review-log.md) | Cross-Family Audit Log | Independent Gemini 4 Neon security, math, schema, and cross-document audit — 4 Blockers, 7 Majors, 6 Minors confirmed and resolved |

---

## Core Architectural Pillars

- **Single Trusted Execution Spine:** PWA UI, Offline Outbox, In-App BYOM Agent, and External MCP Clients all route through one authenticated application-service layer (`CommandContext` → Idempotency / Risk Tier Policy / Audit → Pure Deterministic Domain Engine → `ScopedDb` / PostgreSQL 16). Models never perform math or query the database directly.
- **License & Provenance Integrity:** USDA Foundation & SR Legacy (`CC0`) form the seeded core; Open Food Facts (`ODbL` + `CC BY-SA`) stays isolated in a per-instance runtime cache with strict source lineage; meal items freeze immutable `nutrient_snapshot_json` records at log time while tracking `NULL` (unknown) separately from `0`.
- **No Forced AI or Cloud Lock-In:** 100% of MVP workflows work offline/manually (deterministic offline grammar, WASM Web Worker barcode scanning, 1-tap repeats, inline edits, JSON/CSV export) with zero paid external services required.
- **iOS Installed-PWA Honesty:** Explicitly engineered around WebKit realities (`zxing-wasm` Web Worker instead of unsupported `BarcodeDetector`, `MediaRecorder` + STT primary path avoiding `AVAudioSession` deadlocks, write-ahead IndexedDB queue defending against storage eviction, and clear documentation that HealthKit is unavailable to browser PWAs).

---

## Next Step: Pre-Scaffold Review Gate → Slice 0

Review the rendered design concepts showcase and confirm the three gate choices before scaffolding **Slice 0** (Next.js + TypeScript + Postgres 16 + Drizzle + Design Tokens + Interactive Dashboard Prototype):
1. **Design Concept:** **Atelier** shell + **Chronicle** stream receipts + **Kinetic** active-workout mode *(recommended default)*, or opt into pure Chronicle / Kinetic.
2. **Public Name & License:** Preferred public name (**Tidemark** / **Sinew** / **Plumb** over internal codename *Cadence*) and license (**AGPL-3.0-or-later** app + **Apache-2.0** SDK/schemas vs all-Apache-2.0).
3. **Slice 0 Kickoff Approval:** Proceed with repository scaffold, Docker Compose Postgres 16, design tokens, and interactive dashboard prototype.
