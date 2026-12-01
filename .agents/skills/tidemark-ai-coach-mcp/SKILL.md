---
name: tidemark-ai-coach-mcp
description: >-
  Maintain and extend Tidemark's AI Coach command router, 20 MCP/agent tools,
  OAuth 2.1 security, BYOM provider adapters, taint-based risk gating, and 22-case eval suite.
---

# Tidemark AI Coach, Tool Contracts & MCP OAuth 2.1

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
5. **OAuth 2.1 Strictness:** PKCE `S256` only (`plain` rejected), RFC 8707 canonical `resource` audience binding at authorize/token/resource checks, single-use auth codes & refresh-token rotation with whole-family revocation on replay, RFC 9728 metadata, and session ownership binding (`404` on foreign session IDs). Omitted resources and the issuer URL bind to the canonical `/api/mcp` audience. Bearer challenges advertise all nine MCP scopes. Registration and authorization ignore `offline_access` and `openid`. Consent preselects requested MCP scopes and leaves inferred writes unchecked.

6. **Multimodal Vision & AI-Egress Consents:** `POST /api/v1/vision/analyze` (multipart `image` ≤ 5 MB JPEG/PNG/WebP verified by magic bytes, `kind` = `meal|label|scale|workout|auto`, optional `note`; rate limit `ai:vision` 6/min) → `VisionAnalyzeResultDto` (honest `caveats`, per-item `kcal_range`). Image bytes are never persisted (audit row = size/mime/model/egress only). Model choice: default `'vision'`-purpose connection, else the default chat model only when effective capabilities (probe + `capabilities_overrides_json`, editable via `PATCH /api/v1/models/:id`) say `vision: true`, else `422 NO_VISION_MODEL`. `ChatMessage` user turns carry optional `images` (OpenAI `image_url` data-URI parts / Anthropic base64 `image` blocks); `probeModelConnection` runs a red-PNG vision probe (rejection → `vision: false`, never a probe failure). Remote (non-local) STT and vision require `remote_stt` / `remote_vision` consent → otherwise `403 CONSENT_REQUIRED` with `details.{consent_type, connection_id}`. Consents are managed at `GET|POST /api/v1/consents` (global or per `model_connection`; a connection-scoped decision overrides the global one — `hasGrantedConsent`).

## Serverless sessions, shared models, and coaching context

- Initialization persists a session ID. Authenticated POSTs without initialization use a fresh JSON transport when no session ID was supplied or the persisted session is cold. Bearer, scope, and rate checks apply to both paths. Cold DELETE revokes the persisted session, and cold GET returns 405 when no SSE stream is available. Vercel uses JSON POST responses.
- MCP and OAuth registration, token, and revocation preflights check the allowlist. Allowed origins can read `Mcp-Session-Id` and `WWW-Authenticate`. `CADENCE_MCP_ALLOWED_ORIGINS` accepts comma-separated origins in addition to the instance, ChatGPT, and Claude. Discovery metadata is public. Tidemark’s authorization page uses double-submit CSRF and groups read and write permissions.
- Owners and admins manage `scope: 'instance'` connections. Shared secrets use the instance AAD and mutations leave instance-level audit events. Members can select and use shared models through the same provider egress controls.
- `progress_summary` accepts `profile` and `streaks` sections. Profile data requires `profile:read` and biometric fields also require `metrics:read`. Streaks require nutrition, training, metrics, and goals read scopes. The coach uses validated `coach_profile.*` preferences, and meal vision uses dietary notes as context while preserving the evidence in the photo.

- `training_program_manage` lists saved workout programs and starter presets, inspects a program, installs presets, creates and edits routines, activates programs, and advances the schedule cursor. Listing and inspection use `training:read`. Mutations use `training:write`, and archive requires Tier-2 confirmation. Template plans support exercise names, rep ranges, RIR, rest, timed work and supersets.

## Verification Commands
```sh
npx vitest run packages/contracts packages/agent packages/mcp
npm run eval:ai
```
Every change to tool schemas or planner rules must keep all **22/22** eval cases passing cleanly.
