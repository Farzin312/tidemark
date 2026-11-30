---
name: tidemark-ai-coach-mcp
description: >-
  Maintain and extend Tidemark's AI Coach command router, 19 MCP/agent tools,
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
5. **OAuth 2.1 Strictness:** PKCE `S256` only (`plain` rejected), RFC 8707 canonical `resource` audience binding at authorize/token/resource checks, single-use auth codes & refresh-token rotation with whole-family revocation on replay, RFC 9728 metadata, and session ownership binding (`404` on foreign session IDs).

## Verification Commands
```sh
npx vitest run packages/contracts packages/agent packages/mcp
npm run eval:ai
```
Every change to tool schemas or planner rules must keep all **22/22** eval cases passing cleanly.
