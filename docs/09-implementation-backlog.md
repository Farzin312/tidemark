# Cadence: Ordered Implementation Backlog (Vertical Slices)

> **Track B deliverable** · Status: **Proposed (pre-scaffold)** · Date: 2026-11-30
> Companions: [`02-architecture-and-adrs.md`](./02-architecture-and-adrs.md) · [`03-data-model-and-erd.md`](./03-data-model-and-erd.md) · [`04-mcp-and-agent-contracts.md`](./04-mcp-and-agent-contracts.md)
> Tags: **[V]** verified · **[H]** hypothesis to measure · **[U]** re-check at slice start.

## 0. Working rules for every slice

1. **Vertical and real.** Each slice ships real persistence, migrations, tests and usable UI. Mocked flows are labelled `PROTOTYPE`; the only one is the Slice 0 dashboard, and it is never reported as complete.
2. **Definition of Ready** for a slice:
   - its dependencies are merged
   - every `[U]` item listed for the slice is re-verified
   - fixtures with provenance are prepared
3. **Definition of Done** for a slice:
   - Every acceptance criterion passes.
   - Every verification command is green in CI: `lint`, `typecheck`, `depcruise`, `test`, `test:db`, `e2e` (desktop + mobile WebKit project), `a11y`.
   - Docs updated (README section, API/MCP reference, changelog).
   - A **milestone report** that says what runs, how to verify it, what remains, and the known trade-offs.
   - **Opportunities We Didn't Ask For** and **Discovery Backlog** entries added (see master prompt).
4. **Scope tiers in every slice:**
   - **Required Baseline** blocks the slice.
   - **Recommended Innovations** ship behind a flag if they're ready.
   - **Experimental Explorations** only get a spike document.
5. **Standard verification command set.** These are defined in Slice 0. Every later slice reuses them and adds targeted filters.

```bash
corepack enable && corepack prepare pnpm@<pinned> --activate   # [U] Node 24 ships Corepack; else: npm i -g pnpm@<pinned>
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm depcruise                  # style, types, layer rules (02 §2.3)
pnpm test                                                      # Vitest unit (domain/contracts/app with fakes)
docker compose -f docker/compose.test.yml up -d --wait         # ephemeral Postgres 16 for integration
pnpm test:db                                                   # Vitest integration: migrations, constraints, repos, services
pnpm e2e                                                       # Playwright: chromium-desktop + webkit-iphone projects
pnpm a11y                                                      # Playwright + @axe-core/playwright on key routes
```

---

## 1. Pre-Scaffold Review Gate (blocks Slice 0)

**Purpose:** confirm the plan before any code exists, so that expensive-to-reverse decisions are explicit.
**Owner:** the project owner, plus one **independent cross-family reviewer** (a different model family from the author) for the security and architecture items.

| # | Gate item | Evidence required | Default if not decided |
|---|---|---|---|
| G1 | Cross-track consistency | Track A (PRD), B (Arch/Schema/MCP/Backlog), C (UX/Showcase) and D (Math/Eval) docs agree on the **33 table names**, **19 tool names**, **9 scopes**, **4 tiers**, `source_channel` values (`manual`/`agent`/`mcp`), `load_mode` values, and project name **Cadence** | Track B vocabulary wins. Discrepancies are logged as issues. |
| G2 | **Licence sign-off** (ADR-007) | Owner confirms split AGPL-3.0-or-later + Apache-2.0, or the all-Apache alternative, **before the first public commit** | Do not publish the repository until confirmed |
| G3 | Stack pinning | Latest stable majors recorded for Next.js, React, Tailwind, Drizzle (+kit), pg-boss, `@modelcontextprotocol/sdk`, Base UI/Radix, Vitest, Playwright, plus the Node 24.x patch and pnpm version | Latest stable at gate date |
| G4 | MCP spec revision | Target revision chosen. Features available in it confirmed (Client ID Metadata Documents, elicitation, `outputSchema`, step-up). TS SDK transport and auth APIs confirmed. | Latest stable; negotiate down to 2025-06-18 |
| G5 | Threat model review | 02 §7 reviewed by the independent reviewer. Findings triaged. | Must pass; no default |
| G6 | Design direction chosen | Track C design concepts compared; one direction selected with tokens drafted | Track C recommendation |
| G7 | Data-licence check | USDA FDC download URLs and dataset versions recorded. OFF User-Agent contact decided. **No ODbL data in the repo**. Exercise seed is Cadence-authored, or the third-party licence is verified. | Cadence-authored minimal exercise seed |
| G8 | Fixture plan | Nutrition, body and training fixture files listed with provenance. The 22 AI-compat cases are referenced from the AI compatibility test plan. | — |
| G9 | Open-decision register | 02 §13 items D1–D10 each have a decision or an accepted default | Defaults in 02 §13 |
| G10 | Name check | "Cadence" is a codename. Trademark, npm and domain availability checked before any public release. | Keep the codename internal |

**Gate output:** `docs/adr/accepted/*.md` with ADR status flipped to *Accepted* and the pinned-versions table. Slice 0 starts only once every row is green or explicitly deferred with an owner.

---

## 2. Dependency graph

```mermaid
flowchart LR
    GATE["Pre-Scaffold<br/>Review Gate"] --> S0
    S0["Slice 0<br/>Scaffold · Compose · Migrations<br/>Design system · Dashboard PROTOTYPE"] --> S1
    S1["Slice 1<br/>Auth (single/multi) · Profiles<br/>Prefs · Consent · Export/Delete"] --> S2
    S1 --> S4
    S1 --> S3
    S2["Slice 2<br/>Nutrition core · USDA + OFF<br/>Snapshots · Revisions · Barcode"] --> S3
    S3["Slice 3<br/>Body metrics · EWMA + Kalman<br/>Adaptive TDEE"] --> S5
    S4["Slice 4<br/>Training core · cycles<br/>load modes · PRs"] --> S5
    S2 --> S5
    S3 -. "bodyweight ref (soft)" .-> S4
    S5["Slice 5<br/>Agent Gateway · Voice<br/>Tiers · Activity/Inbox · 22-case evals"] --> S6
    S6["Slice 6<br/>External MCP · OAuth 2.1<br/>Streamable HTTP · stdio"] --> S7
    S2 --> S7
    S3 --> S7
    S4 --> S7
    S7["Slice 7<br/>Offline PWA polish · iOS hardening<br/>a11y · benchmarks · release = MVP"] --> P2
    P2["Slice 8 / Phase 2<br/>Proactive assistant · push"] --> P3
    P3["Slice 9 / Phase 3<br/>Multimodal · OCR · URL import"] --> P4
    P4["Slice 10 / Phase 4<br/>Connected fitness · bridge"] --> P5
    P5["Slice 11 / Phase 5<br/>Plugin SDK · experiments"]
```

**Parallelism:** after Slice 1, **S2 and S4 can run in parallel**. S4's bodyweight reference falls back to a manual or profile value until S3 lands. S3 needs S2 for TDEE intake but can start on weigh-ins and trends early.

---

## 3. Slices

### Slice 0: Monorepo scaffold, Docker Compose, migration runner, design system, interactive dashboard prototype

**Goals**
- A reproducible monorepo whose layer rules are enforced from the first commit.
- `docker compose up -d` brings up Postgres 16, runs migrations, and serves the app with a health check.
- The migration runner applies `0000_extensions_and_functions.sql`. No domain tables exist yet beyond what the runner itself needs.
- Design tokens and accessible primitives, with Storybook-style component examples.
- An **interactive dashboard PROTOTYPE** (Today / Nutrition / Training / Progress / Assistant-Activity shells plus the global command composer) running on **realistic seed fixtures in memory**. It is clearly banner-labelled **"Prototype: data not saved"**, so UX can be validated before the backend is built.

**Files / modules to create**

```
package.json, pnpm-workspace.yaml, .nvmrc (24), .npmrc, turbo-free scripts
tooling/tsconfig/{base,next,lib}.json   tooling/eslint/index.js   .dependency-cruiser.cjs
apps/web/  next.config.ts, app/layout.tsx, app/(app)/{today,nutrition,training,progress,assistant}/page.tsx,
           app/api/health/route.ts, app/api/health/ready/route.ts, public/manifest.webmanifest,
           src/client/prototype-store.ts (in-memory fixtures; PROTOTYPE)
apps/worker/src/index.ts                 # pg-boss bootstrap (no jobs yet), graceful shutdown
packages/domain/src/index.ts             # empty barrel + units.ts (mass/volume conversions) + tests
packages/contracts/src/index.ts          # zod → JSON Schema build script, Ajv check
packages/db/{drizzle.config.ts, src/client.ts, src/scoped-db.ts (skeleton), migrations/custom/0000_extensions_and_functions.sql, scripts/migrate.ts}
packages/ui/src/tokens/{color,typography,space,radius,elevation,motion}.ts, tailwind-preset.ts,
            primitives/{Button,IconButton,Input,NumberStepper,Sheet,Dialog,Toast(undo),Tabs,Combobox,Skeleton,EmptyState,Chart/*}.tsx
docker/{Dockerfile (multi-stage, standalone), compose.yml, compose.test.yml, Caddyfile.example, init-secrets.sh}
e2e/{playwright.config.ts (projects: chromium-desktop, webkit-iphone-15), prototype.spec.ts, a11y.spec.ts}
fixtures/prototype/{today.json, nutrition-week.json, training-cycle.json, weight-series.json}
.github/workflows/ci.yml                 # lint, typecheck, depcruise, test, test:db, e2e, a11y, bundle-secret-grep
LICENSE* (per G2), CONTRIBUTING.md (DCO), SECURITY.md, .env.example
```

**DB migrations:** `0000_extensions_and_functions.sql` (pgcrypto, citext, pg_trgm, btree_gist, `cadence_uuid_v7`, `cadence_touch_updated_at`, `cadence_forbid_mutation`, timezone helpers).

**Acceptance criteria**
1. On a clean clone, `docker compose -f docker/compose.yml up -d --wait` makes `GET /api/health/ready` return `200 {db:"ok", migrations:"current", queue:"ok"}` within 120 s on a laptop **[H]**.
2. `cadence_uuid_v7()` returns UUIDs with version nibble `7` and the RFC variant. 10,000 sequential calls are monotonically non-decreasing in their timestamp prefix.
3. `depcruise` fails CI when `packages/domain` imports `drizzle-orm` or `next`. This is demonstrated by a deliberately failing fixture test.
4. The prototype renders all five screens and the composer at 390×844 (iPhone) and 1440×900, in light and dark themes and with reduced motion. It shows the **PROTOTYPE** banner.
5. axe reports **zero serious or critical** violations on prototype routes. Primitives meet WCAG 2.2 AA contrast, and body text targets AAA (7:1) where the palette allows.
6. The CI bundle grep finds no `CADENCE_MASTER_KEY`, `sk-` patterns or `packages/crypto` in `.next/static`.

**Verification commands**

```bash
pnpm lint && pnpm typecheck && pnpm depcruise
pnpm test --filter @cadence/domain --filter @cadence/contracts
docker compose -f docker/compose.test.yml up -d --wait && pnpm test:db --filter @cadence/db -- migrations
pnpm e2e -- e2e/prototype.spec.ts && pnpm a11y
docker compose -f docker/compose.yml up -d --wait && curl -fsS http://localhost:3000/api/health/ready
```

**Dependencies:** Pre-Scaffold Review Gate.

---

### Slice 1: Auth (single-user + multi-user), profiles, preferences, consent, export/delete

**Goals**
- First-run setup wizard (setup token) creates the owner. Sign-in and sign-out use sealed cookies with `session_epoch` revocation.
- Both `single_user` and `multi_user` modes (invite links, admin role). RLS policies are available and enabled in `multi_user`.
- Profile (units, timezone, day boundary), preferences registry, consent ledger and privacy policy acceptance.
- `ScopedDb`, the `CommandContext` builder, idempotency service, audit writer and rate limiter. These form the foundation every later slice uses.
- JSON + CSV **export** (formula-escaped) and **account deletion** (7-day grace, then purge).

**Files / modules**

```
packages/db/src/schema/{users,profiles,preferences,consent_records,goals,audit_events,sync_idempotency_keys,user_invitations}.ts
packages/db/migrations/0001_identity.sql (+ custom triggers/EXCLUDE), packages/db/migrations/custom/rls_*.sql
packages/db/src/scoped-db.ts (complete), src/repos/{users,profiles,preferences,consent,goals,audit,idempotency}.ts
packages/crypto/src/{argon2.ts, seal.ts (cookie), hash.ts}
packages/app/src/{context.ts, idempotency.ts, audit.ts, rate-limit.ts, policy/scopes.ts}
packages/app/src/usecases/{auth/*, profile/*, preferences/*, consent/*, goals/{get,set-manual}.ts, export/*, account/delete.ts}
packages/app/src/export/csv.ts (formula escaping), json.ts, odbl-segregation.ts (stub until S2)
apps/web/app/(auth)/{setup,sign-in,invite/[token]}/page.tsx, app/(app)/settings/{profile,privacy,data,members}/page.tsx
apps/web/src/server/{session.ts, csrf.ts, container.ts}, middleware/proxy for auth gate [U: Next version naming]
apps/worker/src/jobs/{idempotency-prune.ts, user-purge.ts, export-build.ts}
e2e/{auth.spec.ts, multi-user-isolation.spec.ts, export-delete.spec.ts}
```

**DB migrations:** `0001_identity.sql`: `users`, `profiles`, `preferences`, `consent_records`, `goals`, `audit_events`, `sync_idempotency_keys`, `user_invitations`. Optional `rls_identity.sql`.

**Acceptance criteria**
1. A fresh instance refuses to create the owner without the setup token, and the token is single-use. After setup, registration is closed in `single_user` mode.
2. A password change or "sign out everywhere" invalidates every existing cookie (epoch bump), which an E2E test verifies.
3. **INV-1/INV-4:** the generated two-user isolation tests pass for every repository, and cross-user IDs return `NOT_FOUND`.
4. In `multi_user` mode with RLS on, a raw query without `cadence.user_id` set returns 0 rows (`rls.spec.ts`).
5. Append-only: UPDATE or DELETE on `consent_records` and `audit_events` fails, while purge with `cadence.allow_purge` succeeds.
6. The CSV export escapes `=`, `+`, `-`, `@`, tab-led and CR-led **string** cells and leaves numeric negatives untouched (fixture `fixtures/export/formula-injection.csv`).
7. Deletion: an account marked `pending_deletion` can be restored within 7 days. After that, `user.purge` removes all owned rows and writes a tombstone audit row with `user_id NULL`.
8. Timezone validation rejects an invalid IANA timezone at both the app and DB layers.
9. Login rate limiting and lockout work, verified by an integration test.

**Verification commands**

```bash
pnpm test --filter @cadence/app --filter @cadence/crypto
pnpm test:db -- identity isolation append-only rls local-date
pnpm e2e -- e2e/auth.spec.ts e2e/multi-user-isolation.spec.ts e2e/export-delete.spec.ts
CADENCE_MODE=multi_user pnpm test:db -- rls
```

**Dependencies:** Slice 0.

---

### Slice 2: Nutrition core

Covers USDA CC0 ingestion, the OFF runtime cache, deterministic per-100g math, recipes, meal entries with immutable snapshots and revisions, manual search, repeat meals and the barcode WASM scanner.

**Goals**
- `usda.ingest` loads Foundation + SR Legacy (CC0) into `foods`, `food_sources`, `food_nutrients` and `food_portions` with lineage and completeness. Branded foods come on demand through the FDC API.
- OFF adapter:
  - runtime fetch by barcode and limited search
  - mandatory custom `User-Agent`
  - per-instance cache with TTL
  - `license='odbl'`
  - sanitisation and the untrusted-text flag
  - never bundled
- Nutrition engine: scaling, portion resolution, state compatibility, recipe yield, completeness, energy cross-check and display rounding.
- Meal diary with the full revision protocol (expected revision, before/after snapshots, undo as a new revision). Repeat a meal in one tap. Inline edit. A keyboard-first quick-add. "Show source" inspector.
- Barcode scanner:
  - `BarcodeDetector` where present, otherwise a `zxing-wasm`-class ponyfill **in a Web Worker**
  - ROI crop, sampled every 150–300 ms
  - track teardown on `visibilitychange`
  - manual digits fallback
- Recipes with ingredients and yield, materialised as `foods(kind='recipe')`.
- User food aliases (manual creation in UI).

**Files / modules**

```
packages/domain/src/nutrition/{registry.ts, scale.ts, portions.ts, state.ts, recipe.ts, completeness.ts, energy-check.ts, rounding.ts, snapshot.ts}
packages/food-sources/src/{usda/{bulk-ingest.ts, api-client.ts, map.ts}, off/{client.ts, map.ts, ratelimit.ts}, sanitize.ts, egress.ts}
packages/db/src/schema/{foods,food_sources,food_nutrients,food_portions,recipes,recipe_ingredients,user_food_aliases,meal_entries,meal_entry_items,meal_entry_revisions,diary_days}.ts
packages/db/migrations/{0002_nutrition_catalog.sql, 0003_meals.sql} + custom/{visibility_triggers.sql, snapshot_guard.sql}
packages/domain/src/parser/offline-grammar.ts (OPP-13 deterministic no-AI command fast-path for food/weight/repeat)
packages/app/src/usecases/foods/{search.ts, inspect.ts, barcode-lookup.ts}, meals/{preview-log.ts, commit-log.ts, revise.ts, undo.ts, query.ts, repeat.ts, diary-day.ts}, recipes/*, aliases/*
packages/contracts/src/tools/{foods_search,food_inspect,meals_preview_log,meals_commit_log,meals_revise,meals_undo,meals_query}.ts
apps/web/app/(app)/nutrition/{page.tsx, search/, entry/[id]/, recipes/}, src/client/barcode/{worker.ts, scanner.tsx}
apps/web/app/api/v1/{foods,meals,recipes}/**/route.ts
apps/worker/src/jobs/{usda-ingest.ts, off-refresh.ts}
fixtures/nutrition/{rice-cooked-vs-dry.json, chicken-raw-vs-roasted.json, same-gtin-two-labels.json, missing-micros.json,
                    recipe-yield-measured.json, recipe-yield-sum.json, hidden-oil-note.json, unit-malformed.json, compound-rice-chicken.json}
e2e/{nutrition-manual.spec.ts, nutrition-repeat-undo.spec.ts, barcode-manual-fallback.spec.ts, offline-source-unavailable.spec.ts}
```

**DB migrations:**
- `0002_nutrition_catalog.sql`: `foods`, `food_sources`, `food_nutrients`, `food_portions`, `recipes`, `recipe_ingredients`, `user_food_aliases`, plus deferred FKs and visibility triggers.
- `0003_meals.sql`: `meal_entries`, `meal_entry_items`, `meal_entry_revisions`, `diary_days`, plus the snapshot guard.

**Acceptance criteria**
1. **Calculation fixtures:** every `fixtures/nutrition/*.json` case matches expected values to full stored precision, with recorded provenance (source type, version, external ID).
2. **Unknown ≠ zero:** a food missing `added_sugars_g` yields `NULL` in item totals and lists the code in `unknown[]`, and the UI shows "—" with an "incomplete" badge.
3. **Raw/dry vs cooked:** logging "1 cup dry rice" against a cooked-rice food returns `STATE_MISMATCH`, and search surfaces both states when they're ambiguous.
4. **Snapshot immutability:** after an upstream re-ingest that changes per-100g values, historical diary totals are unchanged (an integration test), and the inspector shows "source updated since logging".
5. **Revisions:** an edit creates revision n+1 with correct before/after snapshots. Undo appends a revision. `REVISION_CONFLICT` fires on a stale `expected_revision`.
6. **Licence isolation:** the export puts OFF-derived items under `odbl/` with attribution. No OFF data exists in the repo or image (a CI check greps for OFF payload signatures in `fixtures/`, except for fixtures explicitly marked as synthetic).
7. **OFF unavailable:** search returns USDA and user results with a `SOURCE_UNAVAILABLE` warning, and the UI offers manual entry.
8. **Barcode:** on WebKit-iPhone emulation, the scanner worker starts, falls back to manual digits when the camera is denied, and stops all tracks on `visibilitychange`. Real-device iOS check **[H]**: scan → result in ≤ 2 s at 720p.
9. **Repeat meal:** repeating a meal takes **≤ 2 taps** from Today and creates a new entry with fresh snapshots taken at repeat time, while preserving `repeat_of_meal_entry_id`.
10. Searching the 10k-food seed returns p95 < 150 ms locally **[H]** (trigram + FTS).
11. **Day completeness & offline grammar:** `diary_days` persists `complete | partial | skipped | unlogged` statuses (`OPP-16`), and the deterministic offline grammar (`OPP-13`) parses unambiguous local quantity/food/repeat/weight commands with zero LLM calls.

**Verification commands**

```bash
pnpm test --filter @cadence/domain -- nutrition
pnpm test:db -- nutrition meals snapshot revisions visibility
pnpm --filter @cadence/food-sources run ingest:usda -- --dataset sr_legacy --dry-run
pnpm e2e -- e2e/nutrition-*.spec.ts e2e/barcode-manual-fallback.spec.ts e2e/offline-source-unavailable.spec.ts
pnpm a11y -- --route /nutrition
```

**Dependencies:** Slice 1.

---

### Slice 3: Body metrics (weigh-ins, measurements, irregular EWMA + 2-state Kalman trends, transparent adaptive TDEE)

**Goals**
- Fast weigh-in logging: one tap from Today plus a numeric keypad, in any unit, with canonical kg storage.
- Optional circumference measurements with side support.
- Body engine: irregular-interval EWMA, a 2-state Kalman filter with a confidence band, and rate per week.
- Adaptive TDEE: Mifflin-St Jeor cold start, blended toward energy balance, excluding low-completeness intake days.
- A **"Show your math"** panel.
- Observations are visually distinct from estimates (dots vs line plus band). Outliers can be excluded from the trend, and a reason is required.

**Files / modules**

```
packages/domain/src/body/{ewma.ts, kalman.ts, tdee.ts, mifflin.ts, logging-adequacy.ts, units.ts}
packages/db/src/schema/body_measurements.ts, migrations/0004_body.sql
packages/app/src/usecases/body/{log.ts, void.ts, trends.ts, tdee.ts}
packages/contracts/src/tools/{body_metrics_log, body_metrics_trends}.ts
apps/web/app/(app)/progress/{page.tsx, weight/, measurements/, tdee-math/}
packages/ui/src/charts/{TrendBand.tsx, ObservationDots.tsx}  (accessible: data table alternative)
fixtures/body/{regular-daily.json, sparse-irregular.json, outlier-spike.json, travel-timezone.json, cold-start-14d.json, underlogged-days.json}
e2e/{weigh-in.spec.ts, trend-math.spec.ts}
```

**DB migrations:** `0004_body.sql`: `body_measurements`.

**Acceptance criteria**
1. The golden-series fixtures reproduce the expected trend and CI values within ±0.01 kg, and expected TDEE within ±1 kcal. The parameters (τ, Q, R) are recorded in `engine_version`.
2. Sparse data **widens** the confidence band. A unit test asserts that CI width grows with the gap.
3. Days below the intake-adequacy threshold are excluded from TDEE and **listed** in "show your math".
4. Logging a weight takes **≤ 3 taps** from Today: tap, type, save **[H]**, measured in Slice 7.
5. Charts have a keyboard-navigable data-table alternative, and axe is clean.
6. No estimate is written into `body_measurements`. A static test asserts that no repository write path exists for trend values.

**Verification commands**

```bash
pnpm test --filter @cadence/domain -- body
pnpm test:db -- body
pnpm e2e -- e2e/weigh-in.spec.ts e2e/trend-math.spec.ts && pnpm a11y -- --route /progress
```

**Dependencies:** Slice 1 (weigh-ins). Slice 2 (TDEE intake).

---

### Slice 4: Training core

Covers the exercise catalogue and variants, templates, the rotating 6-session / 2-week schedule, the live workout logger, bodyweight/added/assisted load math, the rest timer and PRs.

**Goals**
- A Cadence-authored seed exercise catalogue (around 120 movements **[H]**), plus custom exercises and variants.
- Templates with an explicit N-session cycle (`cycle_length`, `cycle_span_days`, `day_offset`, `drift_policy`), including the canonical **6 sessions over 14 days**.
- A live logger:
  - start the planned session in one tap
  - log a set with prefilled values from last time
  - rest timer (respects reduced motion; optional vibration where supported)
  - supersets
  - set types
  - RIR in 0.5 steps
- Load modes `external`, `bodyweight_only`, `weighted_bodyweight` and `assisted_bodyweight`, with `input_load`/`input_unit` preserved, `canonical_load_kg`, a bodyweight reference snapshot and `effective_load_kg`.
- e1RM, PR detection and a cardio activities log with time, distance and pace.

**Files / modules**

```
packages/domain/src/training/{load.ts, e1rm.ts, prs.ts, scheduler.ts (drift policies), volume.ts}
packages/db/src/schema/{exercises,exercise_variants,workout_templates,workout_template_days,workout_sessions,exercise_sets,cardio_activities}.ts
packages/db/migrations/0005_training.sql + custom/{variant_owner.sql, template_day_bounds.sql}
packages/db/seeds/exercises.cadence.json (Cadence-authored; licence header)
packages/app/src/usecases/training/{templates/*, start.ts, log-sets.ts, finish.ts, cardio/*, prs-recompute.ts}
packages/contracts/src/tools/{exercises_search, workout_start, workout_log_sets, workout_finish, cardio_log, cardio_query}.ts
apps/web/app/(app)/training/{page.tsx, session/[id]/, templates/, exercises/}, src/client/rest-timer.ts
apps/worker/src/jobs/{training-recompute-prs.ts, active-session-auto-close.ts}
fixtures/training/{load-modes.json, e1rm.json, cycle-6-over-14-sequence.json, cycle-calendar-locked.json, cycle-catch-up.json, unit-lb-kg.json}
e2e/{training-live-logger.spec.ts, training-cycle.spec.ts, training-bodyweight-modes.spec.ts}
```

**DB migrations:** `0005_training.sql`: `exercises`, `exercise_variants`, `workout_templates`, `workout_template_days`, `workout_sessions`, `exercise_sets`, `cardio_activities`.

**Acceptance criteria**
1. **Load fixtures**, assuming f = 1.0 for pull-ups at 80 kg bodyweight:
   - weighted pull-up +20 kg gives an effective 100 kg
   - assisted −30 kg gives 50 kg
   - bodyweight-only gives 80 kg
   - 225 lb external gives `102.05828325 kg` stored at full 12-decimal precision
   - the original `input_load` and `input_unit` (`225`, `lb`) are preserved on display/replay
2. **Cycle fixtures:** for the 6/14 template:
   - `sequence_preserving` slides on a missed day
   - `calendar_locked` marks the session skipped and follows the calendar
   - `catch_up_window` (2 d) accepts a late session without shifting later ones
   - DST weeks are covered
3. Only one `in_progress` session per user is allowed (DB-enforced). `workout_start` on a conflict returns the existing session.
4. **PRs:** a fixture history produces the expected e1RM, load and reps-at-load flags. Editing a past set triggers a recompute.
5. Starting the planned workout takes **1 tap** from Today. Logging a set that repeats the prefilled previous values takes **1 tap** **[H]**, measured in Slice 7.
6. The rest timer is accessible: it is announced through a live region and is pausable and adjustable.

**Verification commands**

```bash
pnpm test --filter @cadence/domain -- training
pnpm test:db -- training
pnpm e2e -- e2e/training-*.spec.ts && pnpm a11y -- --route /training
```

**Dependencies:** Slice 1. A soft dependency on Slice 3 for the trend bodyweight reference; it falls back to the latest weigh-in, then a manual value, then the profile.

---

### Slice 5: Agent Gateway & voice

Covers BYOM providers, `MediaRecorder` STT plus fallback, 4-tier preview/confirm/undo, compound command and revision resolution, the Activity/Inbox timeline and the 22-case AI compatibility eval harness.

**Goals**
- `model_connections` UI with:
  - envelope-encrypted secrets
  - a capability probe
  - a compatibility tier badge
  - pricing entry
  - consent for remote egress
- Provider adapters `openai_compatible` and `anthropic_messages`, with timeouts, retries, a circuit breaker and the token/cost ledger.
- A planner loop over the tool registry (the same contracts as MCP) with the risk-tier policy, same-run self-correction, a validation-repair turn and step limits.
- A persistent global command composer (text plus mic) with a parsed-action summary, uncertainty chips and a confirm card.
- The **Activity timeline** and **Inbox** (proposals, sync conflicts, undo-available), as opposed to a chat transcript.
- Voice:
  - `MediaRecorder` → STT adapter as the primary path
  - `webkitSpeechRecognition` as an optional fallback
  - TTS off by default
  - the iOS `AVAudioSession` mitigations (02 §5.6)
- The **22-case AI compatibility eval harness**, which grades models as supported, limited or experimental. STT quality is graded separately from inference.

**Files / modules**

```
packages/crypto/src/envelope.ts (AES-256-GCM, HKDF KEK per key_version), rotate.ts
packages/agent/src/providers/{types.ts, openai-compatible.ts, anthropic-messages.ts, probe.ts, breaker.ts, retry.ts, ledger.ts}
packages/agent/src/stt/{types.ts, openai-transcriptions.ts}, tts/{types.ts, openai-speech.ts}
packages/agent/src/{planner.ts, registry.ts, policy-tier.ts, prompt/system@1.0.0.md, repair.ts, taint.ts}
packages/db/src/schema/{model_connections,agent_runs,tool_invocations,notifications}.ts, migrations/0006_agent_and_notifications.sql
packages/app/src/usecases/{agent/run.ts, agent/confirm.ts, agent/clarify.ts, inbox/*, models/*}
packages/contracts/src/tools/{progress_summary, goals_get, goals_propose_update, preferences_manage, ask_clarification, present_summary}.ts
apps/web/src/components/composer/{Composer.tsx, MicButton.tsx (MediaRecorder + teardown), ParsedActionCard.tsx, ConfirmCard.tsx}
apps/web/app/(app)/assistant/{page.tsx (Activity), inbox/}, app/(app)/settings/models/, app/api/v1/{agent,voice}/**/route.ts
apps/worker/src/jobs/{preview-expire.ts, model-probe.ts, agent-prune.ts}
fixtures/agent-evals/{cases/*.json (22 canonical cases, JSON Schema 2020-12 per 07), transcripts/*.txt, graders/*.ts}, scripts/eval-ai.ts
e2e/{agent-compound-meal.spec.ts, agent-no-key.spec.ts, agent-confirm-undo.spec.ts, voice-permission-denied.spec.ts}
```

**DB migrations:** `0006_agent_and_notifications.sql`: `model_connections`, `agent_runs`, `tool_invocations`, `notifications`, plus deferred FKs (`meal_entries.agent_run_id`, `workout_sessions.agent_run_id`, `goals.proposal_tool_invocation_id`).

**Acceptance criteria**
1. **Compound scenario** (04 §7) through the in-app agent, using a recorded-fixture provider (deterministic replay):
   - exactly **one** `meal_entry_id`
   - **`revision_number: 2`**
   - rice at 250 g
   - totals 572.5 kcal with the fixture values
   - one Activity card with undo
   - no duplicate entry on a forced retry
2. **No AI key:** the composer shows "No model connected" with a link to Settings, and every manual flow still works (E2E).
3. **Failed tool call:** invalid arguments get one repair turn. If it fails again, the run fails cleanly and a prefilled manual form is shown.
4. **Secrets:** an API key is never present in any API response, log line or client bundle. The DB stores only ciphertext, and rotation re-wraps without changing ciphertexts.
5. **Tier policy:**
   - Tier 2 always previews (apart from same-run self-correction).
   - Tier 3 always creates a proposal plus an Inbox item.
   - Untrusted-content taint disables Tier-1 auto-execute.
   - The `effectiveTier` unit table covers every branch.
6. **Ledger:**
   - Token counts are recorded for each run.
   - Cost is shown only when the price basis is known.
   - Local connections show `local_zero`.
   - When the price is unknown, cost is shown as "—".
7. **Voice:**
   - Microphone permission denied shows the explanation plus the text path.
   - STT unavailable falls back to the browser recogniser where detected, or text.
   - On a **real iPhone (installed PWA)**, ten alternating record→playback cycles with TTS enabled do not deadlock the microphone **[H: device test, record the iOS version]**.
8. **Eval harness:** `pnpm eval:ai --connection <id>` runs the 22 cases and writes `reports/compat/<model>@<date>.json`. The tier is computed from thresholds defined in `07-domain-math-and-ai-eval-plan.md`, and the badge appears in the connection UI.

**Verification commands**

```bash
pnpm test --filter @cadence/agent --filter @cadence/crypto
pnpm test:db -- agent tool-invocations notifications
pnpm e2e -- e2e/agent-*.spec.ts e2e/voice-permission-denied.spec.ts
pnpm eval:ai -- --provider fixture-replay --cases fixtures/agent-evals/cases   # deterministic CI run
pnpm eval:ai -- --connection <local-ollama-id>                                   # manual, real model
```

**Dependencies:** Slices 2, 3 and 4 (their tools). Slice 1 (consent, prefs).

---

### Slice 6: External MCP server

Covers the OAuth 2.1 Resource Server and embedded Authorization Server, Streamable HTTP, the stdio adapter, scoped tools and client docs.

**Goals**
- `/api/mcp` Streamable HTTP endpoint exposing the 19 tools with annotations, `outputSchema` and `structuredContent`.
- Embedded AS:
  - PRM (RFC 9728) and AS metadata (RFC 8414)
  - DCR with mandatory consent
  - PKCE S256 only
  - RFC 8707 audience binding
  - opaque hashed tokens
  - refresh rotation with reuse detection
  - `(user_id, client_id)`-bound MCP sessions
  - Origin and protocol-version checks
- Connected-apps UI with per-client revoke.
- The `cadence-mcp` stdio bridge, which uses a loopback OAuth redirect and keychain storage.
- Client configuration docs with honest notes on billing and networking.

**Files / modules**

```
packages/mcp/src/{server.ts, transport-next.ts, tools/*.ts (adapters → app services), annotations.ts, errors.ts}
packages/mcp/src/oauth/{metadata.ts, authorize.ts, consent.ts, token.ts, register.ts, revoke.ts, pkce.ts, resource.ts, session.ts, cimd.ts}
packages/db/src/schema/{mcp_oauth_clients,mcp_tokens}.ts, migrations/0007_mcp_oauth.sql
apps/web/app/api/mcp/route.ts, app/oauth/{authorize,token,register,revoke}/route.ts + consent page,
apps/web/app/.well-known/{oauth-protected-resource,oauth-authorization-server}/route.ts
apps/web/app/(app)/settings/connected-apps/page.tsx
packages/mcp-stdio/{bin/cadence-mcp.ts, src/{proxy.ts, oauth-loopback.ts, keychain.ts}}, README.md
docs/mcp/{reference.md (generated from contracts), clients.md}
apps/worker/src/jobs/mcp-cleanup.ts
e2e/{mcp-oauth-flow.spec.ts, mcp-compound-meal.spec.ts, mcp-scope-denial.spec.ts, mcp-session-binding.spec.ts}
```

**DB migrations:** `0007_mcp_oauth.sql`: `mcp_oauth_clients`, `mcp_tokens`, plus deferred FKs from `tool_invocations`. Integration test: **33 tables total** exist after this migration (`migrations.spec.ts`).

**Acceptance criteria**
1. **Discovery:** an unauthenticated `POST /api/mcp` returns `401` with `WWW-Authenticate` naming `resource_metadata`, and the PRM document validates.
2. **PKCE:** `plain` is rejected and S256 is required. A replayed authorization code is rejected **and** revokes the family.
3. **Audience:** a token minted for a different `resource` is rejected, as is a token from another Cadence instance.
4. **No passthrough:** a static check shows no outbound request includes an inbound bearer, and an integration test intercepts every outbound fetch to confirm it.
5. **Consent:**
   - A new client always sees the consent screen.
   - A changed redirect URI or broader scopes trigger re-consent.
   - Write scopes are unchecked by default.
   - The client name is labelled "self-reported".
6. **Session binding:** reusing user A's `Mcp-Session-Id` with user B's token returns `404`, and an audit event is written.
7. **Scope denial:** `meals_commit_log` with only `nutrition:read` returns `403 insufficient_scope` (or `INSUFFICIENT_SCOPE`), and **nothing is written**.
8. **Compound scenario over MCP** (04 §7): one entry, `revision_number: 2`, with the exact persisted-state table reproduced.
9. **Tier 3 over MCP:** `goals_propose_update` returns `proposal_created` plus `approve_url`. The goal is unchanged until approved in the UI.
10. **stdio bridge:** it connects through loopback OAuth, lists tools and runs `meals_query` against a local instance. It contains no DB credentials, verified by a packaging check.
11. **SDK interop:** the official TypeScript SDK client completes the full flow in CI **[U: SDK version]**.

**Verification commands**

```bash
pnpm test --filter @cadence/mcp --filter @cadence/mcp-stdio
pnpm test:db -- mcp oauth migrations
pnpm e2e -- e2e/mcp-*.spec.ts
pnpm --filter @cadence/mcp-stdio run smoke -- --server http://localhost:3000
```

**Dependencies:** Slice 5 (registry, tier policy, tool_invocations). Slice 1 (consent, auth).

**Review:** an independent cross-family security review of the AS/RS is required before merge (G5/D10).

---

### Slice 7: Offline PWA polish, iOS Safari hardening, accessibility, benchmarks, self-host release (MVP complete)

**Goals**
- Service worker:
  - app shell
  - cached static assets
  - an IndexedDB **outbox**: idempotent replay, FIFO per entity, conflict cards
  - a disposable read cache
- `navigator.storage.persist()` request and a pending-changes badge.
- iOS hardening:
  - installed-PWA checks
  - camera and microphone teardown on background
  - safe-area insets
  - 44 pt touch targets
  - a "reopen app" recovery hint
  - Background Sync used as an enhancement only
- Accessibility audit to WCAG 2.2 AA across all screens, with AAA contrast for body text where feasible. Covers screen-reader flows for logging, reduced motion, and keyboard-first quick add.
- **Click-count and latency benchmarking** of core journeys against a conventional manual-entry baseline (the same app's manual form path). The goal is to **benchmark, not assert superiority**.
- Self-host release:
  - multi-arch images
  - `docker compose up -d` one-command install with secret init
  - Caddy, Tailscale and Cloudflare Tunnel guides
  - backup and restore
  - an instance health page
  - README, environment sample, contributor guide, roadmap and known limitations

**Files / modules**

```
apps/web/src/client/sync/{outbox.ts (idb), replay.ts, conflicts.ts, persist.ts}, public/sw.ts (built), src/client/ios/{media-teardown.ts, standalone.ts}
apps/web/app/(app)/settings/system/page.tsx (instance health), app/api/v1/sync/route.ts (batch replay)
apps/worker/src/jobs/{backup-dump.ts, crypto-rewrap.ts}
docker/{compose.yml (profiles: caddy), Caddyfile, init-secrets.sh, backup/restore scripts}, .github/workflows/release.yml (multi-arch)
bench/{journeys.spec.ts (Playwright step counter + timings), baseline-manual.spec.ts, report.ts}
e2e/{offline-outbox.spec.ts, offline-conflict.spec.ts, eviction-recovery.spec.ts, ios-standalone.spec.ts, a11y-full.spec.ts}
docs/{README.md, self-hosting.md, privacy.md, known-limitations.md, roadmap.md, CONTRIBUTING.md}
```

**DB migrations:** none planned. Index tuning may come from benchmark findings as `0008_*`.

**Acceptance criteria**
1. **Offline:**
   - In airplane-mode emulation, log a meal, a weight and three sets, then reconnect. Everything is persisted exactly once (idempotency) with the correct `logged_date` in the user's timezone.
   - A stale edit produces a conflict card, and **no write is silently lost**.
2. **Eviction:** after clearing IndexedDB with N pending items, the client warns before clearing when possible, the server state stays intact, and the read cache rebuilds. The documentation states the residual risk honestly: pending, unsynced writes can be lost if iOS evicts storage before reconnect, which the pending badge mitigates.
3. **iOS:** the WebKit-iPhone Playwright project is green. A manual device checklist (installed PWA; camera, microphone, push permission states; background/resume) is completed and recorded with the iOS version **[H]**.
4. **Accessibility:**
   - axe reports zero serious or critical issues on all routes.
   - Manual screen-reader passes (VoiceOver iOS and macOS, NVDA) for: log a meal, log a set, undo, confirm card.
   - Every action is reachable by keyboard.
5. **Benchmarks:**
   - `bench/report.ts` publishes taps, keystrokes and p50/p95 seconds for: repeat meal, log weight, start planned workout, log a set, search-and-log a food, voice-log a compound meal, and undo, each compared with the manual baseline.
   - Targets are **hypotheses** **[H]**: repeat meal ≤ 2 taps, weigh-in ≤ 3, start workout 1, undo 1, and compound voice log ≤ 3 interactions including confirm.
   - Regressions over 20% fail CI.
6. **Self-host:**
   - A fresh VM gets a working app from `git clone && docker compose up -d` with no paid services.
   - The setup token is printed.
   - `backup.dump` produces a restorable dump, verified by a restore test in CI.
7. **Definition of Done (master prompt):** every item is checked, including the error-handling matrix: no AI key, no microphone permission, food source unavailable, offline, failed sync, missing nutrients, failed tool call.

**Verification commands**

```bash
pnpm e2e -- e2e/offline-*.spec.ts e2e/eviction-recovery.spec.ts e2e/ios-standalone.spec.ts
pnpm a11y -- --all-routes
pnpm bench && pnpm bench:report
docker buildx bake release --set *.platform=linux/amd64,linux/arm64
./docker/backup/restore-test.sh
```

**Dependencies:** Slices 2–6.

**Milestone:** **MVP release candidate**, which needs an owner sign-off and a security review summary.

---

### Slices 8+: Phases 2–5

The format is the same as above, but at lower resolution. Each phase is re-planned in full (with files and migrations) at its own planning gate, using measured MVP behaviour.

#### Slice 8 / Phase 2: Proactive assistant & push
- **Goals:**
  - deterministic triggers (missed-log *questions*, goal progress, daily/weekly digest, workout reminders, suggestion inbox)
  - per-category opt-in, quiet hours, frequency caps, explain-why, snooze and disable
  - Web Push for installed iOS PWAs (16.4+, gesture-initiated permission) **[V]**, best-effort under the EU DMA caveat
  - LLM called selectively, for digest wording only, with numbers taken from engines
- **Files:** `apps/worker/src/jobs/notify/*`, `packages/app/src/usecases/notifications/*`, `apps/web/src/client/push/*`, `public/sw.ts` push handler.
- **Migrations:** *proposed schema amendment* `push_subscriptions` (a 32nd table: endpoint, keys, user-agent, created and revoked timestamps). Optionally `auth_sessions` and `webauthn_credentials` for passkeys and a device list (ADR-002 follow-up).
- **Acceptance:**
  - The system never invents meals or changes goals.
  - Every notification has `explain_why`.
  - Frequency caps are enforced (property test).
  - Quiet hours are respected across DST.
  - Push degrades gracefully to the Inbox.
- **Verify:** `pnpm test:db -- notifications` and `pnpm e2e -- e2e/push-*.spec.ts`, plus an iOS device checklist.
- **Depends on:** Slice 7.

#### Slice 9 / Phase 3: Multimodal & planning
- **Goals:**
  - photo ingredient identification with explicit uncertainty (never exact grams or hidden oils)
  - label OCR with user verification (creates `food_sources` with `source_type='label_ocr'`)
  - **recipe URL import through the SSRF egress guard** (02 §7.3) with provenance
  - pantry and grocery lists, meal plans
  - optional TTS replies
  - local or browser STT options
- **Migrations:** candidate tables for meal plans and grocery lists, raised as schema ADRs.
- **Acceptance:**
  - The SSRF test matrix passes: private, link-local, loopback, metadata IP, DNS rebinding, redirect to a private address, oversize payload, slow-loris timeout.
  - Imported text is flagged as untrusted and taints the run.
  - OCR values need confirmation before commit.
- **Depends on:** Slice 8. Slice 5 for the agent paths.

#### Slice 10 / Phase 4: Connected fitness
- **Goals:**
  - wearable and health sync through supported vendor APIs, or a **native bridge or Shortcuts companion**. The docs state plainly that the PWA has **no direct HealthKit access** **[V]**.
  - running programs, advanced strength analytics, sleep and recovery insights
  - correlation is kept explicitly separate from causation, and health information from medical advice
- **Schema:** uses existing `external_source` and `external_id` on `body_measurements` and `cardio_activities` for de-duplication.
- **Acceptance:** idempotent import, de-duplication, provenance shown, the user can revoke a connector.
- **Depends on:** Slice 9 (or Slice 7 directly for basic imports).

#### Slice 11 / Phase 5: Open ecosystem & experiments
- **Goals:**
  - plugin and adapter SDK (Apache-2.0 per ADR-007) for food sources, STT providers and exporters
  - a public model compatibility harness and leaderboard (the user's own runs only)
  - shareable workout templates (export without personal data)
  - optional end-to-end-encrypted backups
  - longitudinal AI memory **with cited evidence**
  - controlled self-experiments on routines (A/B by period, with honest statistics)
- **Acceptance:** each plugin runs under capability-scoped interfaces with no DB access, and memory items cite their stored records.
- **Depends on:** Slice 10.

---

## 4. Cross-slice test & quality matrix

| Concern | Where enforced | First slice |
|---|---|---|
| Layer rules (no DB in agent/MCP/domain) | `depcruise` in CI | 0 |
| Exactly 33 domain tables | `migrations.spec.ts` | 6 (final count) |
| Ownership invariants INV-1..INV-10 (03 §4.1) | `isolation`, `constraints`, `append-only` and `local-date` specs | 1 → 6 |
| Nutrition calculation fixtures with provenance | `packages/domain` tests + `fixtures/nutrition` | 2 |
| Agent tool contract tests | `packages/contracts` + `packages/mcp` golden fixtures | 2 (schemas) → 6 |
| AI compatibility (22 cases; inference and STT graded separately) | `pnpm eval:ai` | 5 |
| E2E core flows (desktop + mobile WebKit) | Playwright | 0 → 7 |
| Accessibility | axe + manual screen-reader passes | 0 → 7 |
| Security | OAuth, SSRF, CSV injection, secret-bundle grep, prompt-injection fixtures | 1 → 7 |
| Performance and click counts | `bench/` | 7 |

---

## 5. Required Baseline vs Recommended Innovations vs Experimental Explorations

| Slice | Required Baseline | Recommended Innovations (flagged) | Experimental (spike only) |
|---|---|---|---|
| 0 | Scaffold, compose, migrations, tokens, prototype | Component gallery page; visual regression snapshots | — |
| 1 | Auth modes, profile, prefs, consent, export/delete, ScopedDb | RLS in single-user mode; `day_boundary_minutes` | Passkeys (needs tables) |
| 2 | USDA + OFF lineage, snapshots, revisions, barcode, repeat | Energy cross-check badge; provenance receipts | On-device fuzzy alias embeddings |
| 3 | EWMA + Kalman + TDEE with show-math | Confidence-band "panic dampener" copy | Bayesian body-composition model |
| 4 | Cycles, load modes, PRs, rest timer | RIR-adjusted e1RM toggle | Velocity-based training inputs |
| 5 | BYOM, tiers, ledger, voice, Activity/Inbox, evals | Taint-aware auto-execute; cost preview in composer | In-browser WebGPU Whisper |
| 6 | OAuth 2.1 RS/AS, Streamable HTTP, stdio, scopes | Client ID Metadata Documents; elicitation confirm | External IdP as AS |
| 7 | Offline outbox, iOS hardening, a11y, benchmarks, release | Instance health page; Postgres rate limiter | CRDT sync for templates |

---

## 6. Opportunities We Didn't Ask For (delivery lens)

1. **Deterministic agent replay fixtures as a contributor magnet:** recorded provider transcripts make agent bugs reproducible in CI without API keys or cost.
2. **A "first 5 minutes" self-host smoke script** (`scripts/doctor.sh`) that checks Docker, ports, TLS mode, master-key backup and phone reachability. It targets the self-hosting friction observed in peer projects **[V]**.
3. **Benchmark-as-documentation:** publish the click-count and latency report with each release, so claims stay grounded in measurements.
4. **Schema-amendment ADR template:** the 33-table baseline is fixed, so every proposed table (`push_subscriptions`, `auth_sessions`, `webauthn_credentials`, `workout_template_exercises`) goes through a lightweight ADR. That keeps growth deliberate.

---

## 7. Status of this plan

- **Executed in this track:** documents only. No code, migrations or containers were run.
- **Unverified items** are tagged **[U]** throughout and collected in 02 §13 and Gate items G3, G4 and G7. They must be confirmed before or at the slice that depends on them.
- **Hypotheses [H]** (benchmarks, iOS device behaviour, performance targets) are measured in the slice indicated and reported in milestone reports. They are never asserted ahead of measurement.
