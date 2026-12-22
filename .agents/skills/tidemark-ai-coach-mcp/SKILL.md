---
name: tidemark-ai-coach-mcp
description: >-
  Tidemark AI Coach router, 24 MCP/agent tool contracts, 9 OAuth scopes, risk tiers, OAuth 2.1,
  BYOM egress, vision consents, offline parity, and the 22-case eval suite. Use when editing contracts,
  agent, mcp packages or agent-evals fixtures. Skip when styling Coach screens or changing domain math.
---

# Tidemark AI Coach, Tool Contracts & MCP OAuth 2.1

**Use when:** editing `packages/contracts/**`, `packages/agent/**`, `packages/mcp/**`, the MCP ports or Coach command router in `packages/app/**`, or `fixtures/agent-evals/**`.

**Skip when:** the change is Coach UI styling only (`tidemark-ui-design-system`), pure domain math (`tidemark-domain-math`), or auth/deploy hardening outside MCP OAuth (`tidemark-security-deploy`).

Tidemark supports seamless AI logging and analysis across **all** fitness domains (meals, bulk meals, revisions, hydration, strength sets/routines, cardio, body metrics, goals) whether a BYOM LLM is connected or the user is running zero-key via the offline deterministic smart coach.

## Key Packages & Files
- Tool schemas & risk tier policy: `packages/contracts/src/{tools,policy,scopes,api-dtos}.ts`
- Pure offline command grammar: `packages/domain/src/parser/offline-grammar.ts`
- BYOM gateway, breaker, cost ledger, planner, voice adapters: `packages/agent/src/**`
- OAuth 2.1 AS/RS, Streamable HTTP MCP server & stdio bridge: `packages/mcp/src/**`
- Postgres-backed MCP ports & hybrid AI Coach command router: `packages/app/src/{mcp/ports.ts,services/...}`
- Evaluation corpus & harness: `fixtures/agent-evals/{schema.json,mock-sandbox.ts,mock-cases.ts,cases/E01..E22.json}`, `scripts/eval-ai.ts`

## Safety & Protocol Invariants
1. **Risk Tiers & Untrusted Taint (B-02):** `effectiveTier` evaluates tool risk plus contextual signals (ambiguous food/exercise resolution or untrusted external food text). Tier 2 forces explicit confirmation (`confirm_token`); Tier 3 creates an inbox/goal proposal.
2. **Goal Calorie Safety Floor:** Goal writes enforce a strict **800 kcal/day** minimum (`422 GOAL_FLOOR_VIOLATION`) whether invoked from UI, AI Coach, or MCP.
3. **SSRF-Checked Model Egress:** Every BYOM LLM/STT HTTP request (`packages/app/src/services/models.ts`) MUST pass through `safeFetch` from `@cadence/food-sources` (`strict_public` or opt-in `model_provider`, `maxRedirects: 0`) so cloud metadata (`169.254.169.254`, `fd00:ec2::254`) and link-local hosts stay blocked.
4. **Honest Token Cost Ledger:** Unknown model pricing records `costUsdMicros: null` with `costBasis: 'unknown'` (local zero-cost models record `'local_zero'`). Never fabricate dollar costs.
5. **OAuth 2.1 Strictness:** PKCE `S256` only (`plain` rejected), RFC 8707 canonical `resource` audience binding at authorize/token/resource checks, single-use auth codes & refresh-token rotation with whole-family revocation on replay, RFC 9728 metadata, and session ownership binding (`404` on foreign session IDs). Omitted resources and the issuer URL bind to the canonical `/api/mcp` audience. Vercel rewrites `127.0.0.1` in a redirect URI, so the authorization page restores it (`apps/web/src/app/oauth/authorize/loopback.ts`); without that, desktop clients cannot sign in. Bearer challenges advertise all nine MCP scopes. Registration and authorization ignore `offline_access` and `openid`. Consent preselects requested MCP scopes and leaves inferred writes unchecked.

6. **Multimodal Vision & AI-Egress Consents:** `POST /api/v1/vision/analyze` (multipart `image` ≤ 5 MB JPEG/PNG/WebP verified by magic bytes, `kind` = `meal|label|scale|workout|auto`, optional `note`; rate limit `ai:vision` 6/min) → `VisionAnalyzeResultDto` (honest `caveats`, per-item `kcal_range`). Image bytes are never persisted (audit row = size/mime/model/egress only). Model choice: default `'vision'`-purpose connection, else the default chat model only when effective capabilities (probe + `capabilities_overrides_json`, editable via `PATCH /api/v1/models/:id`) say `vision: true`, else `422 NO_VISION_MODEL`. `ChatMessage` user turns carry optional `images` (OpenAI `image_url` data-URI parts / Anthropic base64 `image` blocks); `probeModelConnection` runs a red-PNG vision probe (rejection → `vision: false`, never a probe failure). Remote (non-local) STT and vision require `remote_stt` / `remote_vision` consent → otherwise `403 CONSENT_REQUIRED` with `details.{consent_type, connection_id}`. Consents are managed at `GET|POST /api/v1/consents` (global or per `model_connection`; a connection-scoped decision overrides the global one — `hasGrantedConsent`).

## Serverless sessions, shared models, and coaching context

- Initialization persists a session ID. Authenticated POSTs without initialization use a fresh JSON transport when no session ID was supplied or the persisted session is cold. Bearer, scope, and rate checks apply to both paths. Cold DELETE revokes the persisted session. Vercel uses JSON POST responses and answers every GET with 405: the server never pushes messages, and an idle stream holds a function until it times out. If a tool ever needs to push, revisit both.
- Every agent session starts its own stdio bridge. Run the bundle from `npm run build:bridge` with plain `node`; `tsx` doubles the memory. Rebuild it after changing `packages/mcp/src/cli/**`. All bridges share one sign-in file, and replaying a used refresh token revokes everyone's access. Read and replace it only inside `FileStateStore.withLock`, save a client and its tokens as one pair, and `close()` the store before exiting. Never give the SDK transport an `authProvider`; `createSignedInFetch` replaces it.
- MCP and OAuth registration, token, and revocation preflights check the allowlist. Allowed origins can read `Mcp-Session-Id` and `WWW-Authenticate`. `CADENCE_MCP_ALLOWED_ORIGINS` accepts comma-separated origins in addition to the instance, ChatGPT, and Claude. Discovery metadata is public. Tidemark’s authorization page uses double-submit CSRF and groups read and write permissions.
- Owners and admins manage `scope: 'instance'` connections. Shared secrets use the instance AAD and mutations leave instance-level audit events. Members can select and use shared models through the same provider egress controls.
- `progress_summary` accepts `profile` and `streaks` sections. Profile data requires `profile:read` and biometric fields also require `metrics:read`. Streaks require nutrition, training, metrics, and goals read scopes. The coach uses validated `coach_profile.*` preferences, and meal vision uses dietary notes as context while preserving the evidence in the photo.

- `training_program_manage` lists saved workout programs and starter presets, inspects a program, installs presets, creates and edits routines, activates programs, and advances the schedule cursor. Listing and inspection use `training:read`. Mutations use `training:write`, and archive requires Tier-2 confirmation. Template plans support exercise names, rep ranges, RIR, rest, timed work and supersets.

## Scopes (`packages/contracts/src/scopes.ts`)
Nine least-privilege scopes: `nutrition:read`, `nutrition:write`, `training:read`, `training:write`, `metrics:read`, `metrics:write`, `goals:read`, `goals:write`, `profile:read`. A PWA session holds all nine (`ALL_SCOPES`); MCP clients hold what the user approved on the consent page, and bearer challenges advertise all nine. Write tools state the exact scope they need; `preferences_manage` `update_profile` computes the exact write scopes from the fields present (body stats need `metrics:write`, load/distance units need `training:write`, fluid unit and nutrition display need `nutrition:write`).

## Tool Catalogue (24 tools, `packages/contracts/src/tools.ts`, `packages/mcp/src/tools/catalog.ts`)

| Domain | Tools |
| --- | --- |
| Food catalogue | `foods_search`, `food_inspect`, `foods_manage`, `recipes_manage` |
| Meals | `meals_preview_log`, `meals_commit_log`, `meals_revise`, `meals_undo`, `meals_query` |
| Body metrics | `body_metrics_log`, `body_metrics_trends` |
| Strength | `exercises_search`, `exercises_manage`, `workouts_query`, `workout_start`, `workout_log_sets`, `workout_finish`, `training_program_manage` |
| Cardio | `cardio_log`, `cardio_query` |
| Progress and goals | `progress_summary`, `goals_get`, `goals_propose_update` |
| Preferences and food aliases | `preferences_manage` |

### Wave 0 upgrades (catalogue still exactly 24 tools, 9 scopes)
- **`preferences_manage` `action: 'log_hydration'`** logs a water increment, an absolute daily total or electrolytes. Tier 1, `nutrition:write`, requires `idempotency_key`.
- **Batch `exercises_search`** accepts one `query` or up to 20 strings in `queries`, each at most 120 characters. Batches apply shared filters and a per-query limit, and return `results_by_query` and deduplicated `results`. Matches preserve movement, subtype, equipment, angle and posture.
- **`meals_commit_log` day totals** include `day_totals`, nullable `day_targets` and `day_remaining` for the diary date.
- **`foods_search` macro-suffix stripping:** quantity and macro annotations in the query (`200 g`, `30g protein`, `250 kcal`, `12 oz`, `(…)` left empty after stripping) are removed before normalisation, so `greek yogurt 20g protein` searches `greek yogurt`.
- **Auto-log quick toggle:** `agent.auto_execute_tier1` (UI-only, never settable over MCP) is a one-tap `AutoLogToggle` in the `/coach` and `CoachDrawer` headers and a switch in Setup Studio step 4 (`/?setup=1&step=3`) and Settings → Coaching. On: Tier-1 meals, sets and weigh-ins execute at once with Undo. Off: the Coach asks first. Goals and deletions (Tier 2/3) always ask either way.

### Onboarding & profile over MCP (`preferences_manage`)
- Actions: `get`, `list_aliases`, `set`, `update_profile`, `propose_alias`, `log_hydration`.
- **`update_profile`** sets the same fields first-time setup writes: `profile` (`display_name`, `timezone`, `locale`, `unit_system`, `body_weight_unit`, `load_unit`, `length_unit`, `distance_unit`, `energy_unit`, **`fluid_unit` (`ml | fl oz`, stored as `units.fluid_unit`)**, `week_start`, `day_boundary_minutes`, birth year, sex for energy equations, height, activity level) and `coach_profile` (`goal_focus`, `dietary_preferences`, `dietary_notes`, `training_equipment`, `training_days_per_week`, `injuries_or_notes` → `coach_profile.*` preferences). It is Tier 2: the first call returns a preview and `confirm_token`; resend identical arguments with the token after the user agrees.
- **`set`** supports Tier-1 nutrition display and Tide customization keys with `nutrition:write`. Tide preferences are `mascot.gender`, `mascot.kit`, `mascot.accessory`, `mascot.aura` and `mascot.title`. Settings and tool writes validate gear unlock levels. Setting a null title clears it. Tier-2 keys include `hydration.target_ml`, `training.rest_timer_default_s`, `units.fluid_unit` and `coach_profile.*`. UI-only namespaces `agent.*`, `notifications.*`, `security.*` and `ui.*` are excluded.
- **`propose_alias`** (MCP): requires `alias`, `food_id`, `idempotency_key`; previews the shortcut phrase, the assistant asks the user, then saves with `confirm_token` (Tier 2). The in-app agent saves it at Tier 1 after an explicit "remember that…".

### Goals: propose → activate, approve / reject (`goals_propose_update`)
- `action` defaults to `propose` (`kind`, `changes`, `rationale` required). In-app, a proposal is Tier 3: a `proposed` goal plus an Inbox item (`review_goal_proposal`) and `approve_url`; nothing changes until the owner approves in Tidemark. Over MCP the two-call confirm (`confirm_token`) activates immediately after explicit user approval and audits `confirmed_via: 'mcp_second_call'`.
- `action: 'approve' | 'reject'` with `proposal_id` decides an existing pending proposal (two-call confirm over MCP; `changes` is not allowed). The response carries `comparison` (current vs proposed, plus an `implied_weekly_rate_kg` estimate from the TDEE) and `safety_notes`.
- The 800 kcal/day floor is non-bypassable (`energy_kcal` must be `> 800`); 801–1200 kcal/day or > 1 % body weight per week attaches a caution note.

### Progress & gamification (`progress_summary`)
- `progress_summary` defaults to all seven sections: `nutrition`, `body`, `training`, `goals`, `profile`, `streaks` and `gamification`. The `gamification` section matches `GET /api/v1/gamification` and provides level, lifetime XP, Tide state, four rings, five daily quests, daily combo status, the streak multiplier, eight monthly challenges, 24 lifetime medals and gear unlock progress.
- A one-day `nutrition` section includes water and electrolyte totals. With BYOM, Coach sends hydration writes through `log_hydration` and hydration questions through `progress_summary`. The offline grammar handles hydration when no model is connected.

### Food search (`foods_search`, `foods_manage`)
- Exactly one of `query` or `barcode` (8–14 digits). Results report `method` (`alias | recent | barcode | fulltext | trigram`), match quality and `missing_brand_or_product` / `substitute_reason`.
- Ranking blends full-text and trigram scores with guarded typo tolerance (`yogrt` → `yogurt`, no false swaps on short words) and a bounded personal-history boost (`[0, 0.26]`, frequency + recency of non-deleted meal history).
- On a local miss, `external_candidates` lists read-only USDA FoodData Central / Open Food Facts suggestions (no `food_id`, never auto-logged). Importing one is an explicit write (`POST /api/v1/foods/import`) before it can be logged.

### Other tool notes
- `foods_manage` uses `nutrition:read` for recent and custom foods. Creation uses `nutrition:write` at Tier 1. Updates and archives require Tier 2 confirmation. Use `is_estimated` and `source_note` for estimates and omit unknown nutrient values. Updates create new nutrient profiles and preserve existing meal snapshots.
- `recipes_manage` uses `nutrition:read` for listing and inspection, and `nutrition:write` for creation, updates and archives. Archives require Tier 2 confirmation. A recipe can define an alias for one serving and can be passed as `recipe_id` to `meals_preview_log`.
- `exercises_manage` uses `training:read` for inspection and `training:write` for creating custom exercises, adding variants and updating owned exercises. Updates require Tier 2 confirmation. Resolve the athlete's exact exercise or alias before logging.
- `workouts_query` uses `training:read` at Tier 0 for listing sessions, reading session details, finding the active workout and retrieving exercise set history. `training_program_manage` supports duplication and optional per-exercise tempo and alternatives.
- Treat planned and hypothetical food statements as conversation. Preview meals and commit only when the user reports consumption or explicitly asks to record it.

## In-app parity
- The Coach UI (`apps/web/src/components/coach/**`) renders Tier-2 confirmations (`PendingChange`) and Tier-3 proposals (`ProposalCard`) inline with a before → after `ChangeTable`, Approve / Decline, and Undo; Activity → Inbox shows the same proposals with the goal comparison. Approving chimes `goal` (goals) or `log`; declining chimes `tap`.
- With no model connected the Coach still works: Quick Log parses offline (`offline_only: true`), the 11 local instruments run at $0, and every engine chip falls back to the manual screen that answers it.

## Verification Commands
```sh
npx vitest run packages/contracts packages/agent packages/mcp packages/app
npm run eval:ai
```
Every change to tool schemas or planner rules must keep all **22/22** eval cases passing cleanly.
