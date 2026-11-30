# Cadence — System Architecture & Architectural Decision Records

> **Track B deliverable** · Status: **Proposed (pre-scaffold)** · Date: 2026-11-30
> Companion documents: [`03-data-model-and-erd.md`](./03-data-model-and-erd.md) · [`04-mcp-and-agent-contracts.md`](./04-mcp-and-agent-contracts.md) · [`09-implementation-backlog.md`](./09-implementation-backlog.md)
> Inputs: [`00-master-prompt.md`](./00-master-prompt.md), [`00-research-notes.md`](./00-research-notes.md)

## 0. How to read this document

Every claim is tagged with one of these labels:

| Tag | Meaning |
|---|---|
| **[V]** Verified Finding | Taken from `00-research-notes.md` (primary research, 2026-11-30) or from stable, well-known platform behaviour. |
| **[H]** Hypothesis | An engineering bet that needs a test, benchmark or device check before we rely on it. |
| **[U]** Unverified / re-check at implementation | A version number, API shape or spec detail that this track did **not** re-check by browsing. It must be confirmed at the **Pre-Scaffold Review Gate** (see `09-implementation-backlog.md` §1) or at the start of the slice that uses it. |

Scope is split into three tiers throughout:

- **Required Baseline**: needed for the MVP Definition of Done.
- **Recommended Innovations**: high-value, low-risk additions we plan to ship, behind flags where useful.
- **Experimental Explorations**: speculative work, kept off by default. It must never block the baseline.

---

## 1. Architectural principles (Required Baseline)

1. **One deployable, many modules.** A modular monolith: one Next.js server process plus one worker process built from the same image, both talking to one PostgreSQL 16 database. No microservices and no mandatory Redis.
2. **Strict, enforced layering.** Interfaces call application services. Application services call the domain engine and repositories. Only repositories touch SQL. CI checks these boundaries with `dependency-cruiser`, so they aren't just a convention.
3. **Models interpret, code computes.** An LLM may pick tools and fill typed arguments. It never produces authoritative nutrition values, workout records, trends or TDEE. Those come from pure, versioned and tested deterministic engines.
4. **One enforcement path.** The PWA, the internal agent, the external MCP server and the stdio bridge all reach the same application services through the same `CommandContext`. That context carries authentication, scope, idempotency, rate-limit and audit information. The agent has no private back door.
5. **History is append-only where it matters.** Meal edits create revisions. Consent is append-only. Audit events are append-only. Undo is a new revision, never a deletion.
6. **Unknown ≠ zero.** Missing nutrients are stored as `NULL` and surfaced as uncertainty. They never become `0`.
7. **Server is the source of truth; the client is a write-ahead queue.** IndexedDB holds pending mutations and a disposable read cache, and nothing else. **[V]** iOS can evict IndexedDB.
8. **Least privilege everywhere.** MCP tokens are scoped and bound to an audience, agent tools are tiered by risk, and secrets stay on the server and are encrypted.
9. **Honest capability.** No claim of HealthKit access from a PWA, no claim that consumer AI subscriptions work as API keys, and no fabricated costs. If a model's price is unknown, the cost is shown as `unknown`.
10. **Reversible defaults.** Choices that are expensive to reverse (licence, auth model, tenancy key) are made explicitly in ADRs and recorded with a reversibility rating.

---

## 2. System context & layering

### 2.1 Layered architecture diagram

```mermaid
flowchart TB
    subgraph Clients["Interfaces (untrusted edge)"]
        direction LR
        PWA["PWA Client<br/>Next.js App Router · React<br/>IndexedDB write-ahead queue<br/>+ WASM barcode Web Worker<br/>+ MediaRecorder voice capture"]
        EXT["External MCP Client<br/>(Claude Desktop, IDEs, generic<br/>Streamable HTTP hosts)"]
        STDIO["Local stdio bridge<br/>cadence-mcp (thin proxy)"]
        CHAT["Agent Chat / Command Composer<br/>(in-app, BYOM)"]
    end

    subgraph Edge["Edge & Transport (apps/web route handlers)"]
        direction LR
        RH["REST/typed route handlers<br/>+ Server Actions"]
        MCPH["/api/mcp<br/>Streamable HTTP endpoint"]
        OAUTH["/oauth/* + /.well-known/*<br/>Authorization Server + PRM"]
        AGW["Agent Gateway<br/>(provider adapters, STT/TTS)"]
    end

    subgraph Ctx["Auth & Scope Context"]
        AUTH["Session cookie (PWA) | OAuth bearer (MCP)<br/>→ CommandContext{userId, actor, channel,<br/>scopes, requestId, idempotencyKey, agentRunId}"]
    end

    subgraph App["Application Services (packages/app)"]
        direction LR
        IDEM["Idempotency<br/>(sync_idempotency_keys)"]
        RL["Rate limiter<br/>(per user / token / IP)"]
        POL["Risk-tier policy<br/>preview → confirm → undo"]
        AUD["Audit writer<br/>(audit_events)"]
        UC["Use-cases: meals, foods, body,<br/>training, goals, prefs, export"]
    end

    subgraph Domain["Deterministic Domain Engine (packages/domain — pure TS, zero I/O)"]
        direction LR
        NUT["Nutrition engine<br/>per-100g × grams, portions,<br/>raw/cooked, recipe yield,<br/>completeness, rounding"]
        BODY["Body / TDEE engine<br/>irregular EWMA, 2-state Kalman,<br/>adaptive TDEE + 'show math'"]
        TRN["Training engine<br/>load modes, e1RM, PRs,<br/>rotating-cycle scheduler"]
    end

    subgraph Data["Persistence (packages/db)"]
        direction LR
        REPO["Repositories via ScopedDb<br/>(Drizzle ORM, user_id-scoped)"]
        PG[("PostgreSQL 16<br/>33 domain tables")]
        BOSS[("pg-boss schema<br/>jobs · cron · retries")]
    end

    WORKER["Worker process (apps/worker)<br/>pg-boss consumers: OFF cache refresh,<br/>USDA ingest, digests, purges, key rotation"]

    PWA --> RH
    PWA -. "voice blob" .-> AGW
    CHAT --> AGW
    EXT --> MCPH
    STDIO --> MCPH
    EXT --> OAUTH
    RH --> AUTH
    MCPH --> AUTH
    AGW --> AUTH
    AUTH --> UC
    UC --> IDEM & RL & POL & AUD
    UC --> NUT & BODY & TRN
    UC --> REPO
    REPO --> PG
    WORKER --> UC
    UC -. "enqueue" .-> BOSS
    BOSS -. "consume" .-> WORKER
    BOSS --- PG

    classDef untrusted fill:#fff4e5,stroke:#d97706,color:#111;
    classDef pure fill:#ecfdf5,stroke:#059669,color:#111;
    class PWA,EXT,STDIO,CHAT untrusted;
    class NUT,BODY,TRN pure;
```

**Note:** The Agent Gateway sits at the transport edge. It turns natural language into **tool calls** and runs them *as the authenticated user* through the same application services as everything else. It holds no DB handle. Its only capability is the tool registry (§5.4).

### 2.2 Process topology

| Process | Image | Responsibilities | Scale notes |
|---|---|---|---|
| `app` | `cadence:<ver>` (`next start`, standalone output) | PWA SSR/RSC, route handlers, Server Actions, `/api/mcp`, OAuth AS, Agent Gateway, voice upload | Stateless apart from the in-process rate-limiter and circuit-breaker state. To run >1 replica, see ADR-001 §Trade-offs. |
| `worker` | same image, `node dist/worker.js` | pg-boss consumers and cron schedules | Can run as 1..n. pg-boss uses `SKIP LOCKED` **[V-general]**. |
| `migrate` | same image, one-shot | Drizzle migrations plus custom SQL (extensions, triggers, `EXCLUDE`) | Runs before `app`/`worker` (compose `depends_on: service_completed_successfully`). |
| `db` | `postgres:16` | All state, including the `pgboss` schema | Volume-backed, with nightly `pg_dump` (§9). |
| `caddy` *(optional profile)* | `caddy:2` | TLS termination for phones, PWA install and Web Push | See ADR-006. |

### 2.3 Repository layout (pnpm workspaces)

```
cadence/
├─ apps/
│  ├─ web/                    # Next.js App Router: UI, route handlers, server actions, /api/mcp, /oauth
│  │  ├─ app/(app)/           # Today, Nutrition, Training, Progress, Assistant/Activity, Settings
│  │  ├─ app/api/             # REST endpoints (v1), voice upload, sync replay, export
│  │  ├─ app/api/mcp/route.ts # Streamable HTTP MCP endpoint
│  │  ├─ app/oauth/           # authorize (consent UI), token, register, revoke
│  │  ├─ app/.well-known/     # oauth-protected-resource, oauth-authorization-server
│  │  ├─ public/sw.js         # service worker (built), manifest.webmanifest
│  │  └─ src/client/          # IndexedDB outbox, barcode worker, recorder, sync engine
│  └─ worker/                 # pg-boss bootstrap + job handlers (imports packages/app only)
├─ packages/
│  ├─ contracts/              # zod schemas → JSON Schema; tool + REST contracts; error codes (single source of truth)
│  ├─ domain/                 # PURE: nutrition, body, training engines; units; dates; no I/O imports allowed
│  ├─ db/                     # Drizzle schema, migrations, custom SQL, ScopedDb, repositories, seeds
│  ├─ app/                    # application services/use-cases, CommandContext, policy, idempotency, audit, rate limit
│  ├─ agent/                  # Agent Gateway: provider adapters, capability probe, planner loop, STT/TTS adapters
│  ├─ mcp/                    # MCP server wiring: tool registry → app services; OAuth AS/RS helpers
│  ├─ mcp-stdio/              # `cadence-mcp` CLI: stdio ⇄ Streamable HTTP proxy with loopback OAuth (RFC 8252)
│  ├─ food-sources/           # USDA FDC bulk ingest + API adapter; Open Food Facts runtime adapter; sanitizers
│  ├─ crypto/                 # AES-256-GCM envelope encryption, key versions, token hashing (server-only)
│  └─ ui/                     # design tokens, Tailwind preset, accessible primitives (Base UI / Radix), charts
├─ fixtures/
│  ├─ nutrition/              # expected-value calculation fixtures with provenance
│  ├─ body/                   # Kalman/EWMA/TDEE golden series
│  ├─ training/               # load-mode, e1RM, cycle-scheduler fixtures
│  └─ agent-evals/            # AI compatibility cases (22 canonical cases) + transcripts
├─ e2e/                       # Playwright specs (mobile + desktop projects), axe a11y checks
├─ docker/                    # compose.yml, compose.test.yml, Caddyfile, init scripts
├─ docs/                      # this documentation set + ADRs
└─ tooling/                   # tsconfig bases, eslint config, dependency-cruiser rules
```

**Layer rules** (checked in CI by `dependency-cruiser`; a violation fails the build):

| Package | May import | Must never import |
|---|---|---|
| `domain` | `contracts` (types only) | `db`, `app`, `agent`, `mcp`, `next`, `node:*` I/O, `fetch` |
| `db` | `contracts`, `domain` (types) | `app`, `agent`, `mcp`, `next` |
| `app` | `domain`, `db`, `contracts`, `crypto`, `food-sources` | `agent`, `mcp`, `next` |
| `agent` | `app`, `contracts` | `db` (**no SQL / DB handle — invariant**) |
| `mcp` | `app`, `contracts`, `crypto` | `db` |
| `apps/web` | `app`, `agent`, `mcp`, `ui`, `contracts` | `db` (except the composition root `server/container.ts`) |
| `apps/worker` | `app`, `food-sources` | `agent` (except selective digest jobs via an explicit port) |

### 2.4 Request lifecycle: a write command

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (PWA / Agent / MCP)
    participant E as Edge handler
    participant X as CommandContext builder
    participant S as App service (meals.commitLog)
    participant I as Idempotency
    participant D as Domain engine (nutrition)
    participant R as Repository (ScopedDb)
    participant A as Audit
    C->>E: POST /api/v1/meals (Idempotency-Key, body)
    E->>X: authenticate (cookie | bearer) → scopes, actor, channel
    X->>S: execute(ctx, input) [zod-validated]
    S->>S: rate-limit check (ctx.userId, ctx.channel)
    S->>R: BEGIN
    S->>I: claim(ctx.userId, key, sha256(body)) — INSERT … ON CONFLICT
    alt key already completed with same hash
        I-->>S: stored response → return (no new write)
    else same key, different hash
        I-->>S: IDEMPOTENCY_KEY_REUSED (422)
    end
    S->>D: computeItemSnapshot(food profile, grams, state) — pure
    D-->>S: nutrient_snapshot + totals (NULL where unknown)
    S->>R: insert meal_entries, meal_entry_items, meal_entry_revisions(rev 1)
    S->>A: append audit_events(meal_entry.create)
    S->>I: complete(key, 201, response)
    S->>R: COMMIT
    S-->>C: 201 {meal_entry_id, revision_number: 1, undo_token}
```

Domain write, revision, audit and idempotency completion all happen in **one transaction**. A concurrent duplicate request waits on the unique index on `(user_id, idempotency_key)`. Once it can proceed it sees the completed row and replays the stored response, so no advisory locks are needed.

---

## 3. Application-service conventions (Required Baseline)

### 3.1 `CommandContext`

```ts
// packages/app/src/context.ts
export interface CommandContext {
  readonly userId: UserId;                  // never taken from request body
  readonly actor: 'user' | 'agent' | 'mcp_client' | 'system';
  readonly channel: 'manual' | 'agent' | 'mcp'; // == source_channel persisted on revisions
  readonly scopes: ReadonlySet<Scope>;      // PWA session ⇒ all user scopes; MCP ⇒ token scopes
  readonly requestId: string;               // propagated to audit + logs
  readonly idempotencyKey?: string;         // required for every non-idempotent write
  readonly agentRunId?: AgentRunId;
  readonly toolInvocationId?: ToolInvocationId;
  readonly mcp?: { clientId: McpClientRowId; sessionRef: string };
  readonly clock: Clock;                    // injectable for tests
  readonly userTimezone: IanaTimezone;      // from profile unless explicitly overridden per entry
}
```

- Services accept `(ctx, input)`, where `input` has already been parsed by the `contracts` zod schema. **`user_id` is never part of `input`.** It always comes from `ctx`.
- Every repository method takes `ctx.userId` through `ScopedDb`. Raw Drizzle handles are not exported from `packages/db`. A lint rule (`no-restricted-imports`) blocks `drizzle-orm` imports outside `packages/db`.
- **Transactions:** one use-case is one transaction. Cross-aggregate compound commands from the agent (for example "log meal and weigh-in") run as **separate** idempotent transactions, each with its own undo. That keeps partial success explicit and reversible.

### 3.2 Idempotency

- Every non-idempotent write from the PWA outbox, the agent or MCP must carry an `Idempotency-Key` (MCP: the `idempotency_key` argument). Keys are client-generated UUIDv7 or ≥16-char random strings.
- Stored in `sync_idempotency_keys` as `(user_id, idempotency_key)` plus `sha256(canonical_json(input))`, the response status and body, and a 30-day TTL.
- Same key with the same hash returns the stored response. Same key with a different hash returns `422 IDEMPOTENCY_KEY_REUSED`. A pg-boss cron prunes expired keys hourly.

### 3.3 Rate limiting

- **Baseline:** in-process token buckets (LRU-bounded):
  - login: 5/min per IP+account
  - `/oauth/register`: 10/hour per IP
  - MCP: 120 req/min per token and 30 writes/min per token
  - agent runs: 20/min per user
  - voice uploads: 10/min per user
- **Multi-replica (Recommended):** a Postgres-backed fixed-window counter (an `UNLOGGED` table in the `pgboss`-adjacent `ops` schema, outside the 33 domain tables), or optional Redis. Documented, not required for MVP.

### 3.4 Audit

- `audit_events` is append-only, enforced by a trigger (see 03 §4).
- Every committed write, every denied authorization, every token issue or revoke, every consent change, every export or delete, and every secret access (decrypt for a provider call) produces an audit row.
- `metadata_json` passes a redaction allow-list. It never holds secrets, raw audio or full prompts.

---

## 4. Deterministic domain engine (Required Baseline)

The engine is pure TypeScript in `packages/domain`. It is versioned with a semver string (`nutrition-engine@1.0.0`) that is written into every snapshot, so a later formula change is detectable and historical entries can be re-explained.

### 4.1 Nutrition engine

| Function | Rule |
|---|---|
| `scaleNutrients(profile, grams)` | `value = per_100g × grams / 100` for each nutrient. `NULL` stays `NULL`. Full precision is stored as `NUMERIC`. Rounding happens only for display (energy to 1 kcal; macros to 0.1 g; micros by registry precision). |
| `resolvePortion(food, quantity, unit)` | Exact `food_portions` match on `unit_key` plus the same `preparation_state`. If no match, mass units convert exactly (g, kg, oz = 28.349523125 g, lb = 453.59237 g). Volume units convert only with a known density. Otherwise the result is `UNIT_CONVERSION_UNAVAILABLE`. **No guessing.** |
| `assertStateCompatible(foodState, portionState)` | Raw/dry vs cooked mismatch is an error unless an explicit `yield_factor` exists (for example a measured recipe yield). This guards the "cooked vs dry rice" adversarial case. |
| `recipeProfile(ingredients, yield)` | Sum each ingredient's scaled nutrients, then divide by `total_cooked_weight_g` (measured) or by the sum of ingredient grams when unmeasured, flagged `yield_basis='sum_of_ingredients'`. Any `NULL` input makes that output nutrient `NULL` with `partial: true`, and completeness is recomputed. |
| `completeness(profile)` | Fraction of the core nutrient registry that is non-null, plus the list of missing codes, plus a micronutrient coverage figure measured against a reference panel. |
| `energyCrossCheck(profile)` | Atwater `4/4/9` (plus alcohol at 7) compared with the reported energy. A deviation strictly above **10%** is shown as an informational flag, never silently "fixed" (aligned with `01` D-07 and `07` §1). **[V]** The master prompt notes energy from macros may differ from labels. |

### 4.2 Body / TDEE engine

**[V]** The models come from research notes §5. **[H]** The parameters need fitting against fixtures.

- **Irregular EWMA:** `α(Δt) = 1 − exp(−Δt/τ)` with default **`τ = 7 days`** (aligned with `07` Fixture B1).
- **2-state Kalman filter:** state `[W_true, v_daily]`, constant-velocity transition over Δt days, process noise `Q` scaled by Δt (`q = 0.0004 kg²/day³`), measurement noise **`R = 0.49 kg²` (`σ = 0.7 kg`)**. Measurements flagged `excluded_from_trend` are skipped. The output is trend, rate and a 95% confidence interval (`w ± 1.96√P₀₀`).
- **Adaptive TDEE:**
  - Window of 14 closed local days (rolling): `TDEE_candidate = I − (v_end × 7700 kcal/kg)`, recursively blended (`prev + 0.20 × (candidate − prev)`).
  - Cold start uses Mifflin-St Jeor × activity factor for the first 14 days, updating once evidence gates pass (≥ 7 eligible intake days, ≥ 3 weigh-ins, ≥ 1 weigh-in in final 3 days).
  - Day-level logging completeness `c ∈ [0, 1]` is persisted in **`diary_days`** (`completeness_status`: `'complete' | 'partial' | 'skipped' | 'unlogged'`, `diary_coverage`). Unreviewed/missing diaries, unknown energy totals, and days with `c < 0.70` receive weight `0`; eligible days use the coverage-weighted mean `I = Σ(c × kcal) / Σc` and excluded dates are **listed** in the "show your math" panel (aligned with `07` §1 & Fixture B1).
- Outputs are **estimates** and are never written to `body_measurements`. They are computed on read and memoised by `(user_id, last_measurement_at, last_meal_revision_at, engine_version)`.

### 4.3 Training engine

- **Effective load by `load_mode`:**
  - `external`: `canonical_load_kg`
  - `bodyweight_only`: `bw × f`
  - `weighted_bodyweight`: `bw × f + added`
  - `assisted_bodyweight`: `max(0, bw × f − assist)`

  Here `f` is `bodyweight_fraction` (exercise or variant default; 1.0 when unknown, which is flagged).
- **e1RM:** Epley `load × (1 + reps/30)` for `reps ≤ 12`. Above 12 reps there is no e1RM, which avoids inflated estimates. RIR-adjusted variant: `reps_eff = reps + rir`, configurable.
- **PRs:** computed per `(exercise_id, variant_id, load_mode)` for best e1RM, best load at ≥N reps, best reps at a given load, and best session volume. A PR set records `pr_flags` at write time, and a nightly job recomputes after edits.
- **Rotating-cycle scheduler:** `nextPlannedSession(template, days, history, today, tz)`. The three `drift_policy` semantics are specified in 03 §3.5.

---

## 5. Agent Gateway (Required Baseline unless tagged)

### 5.1 Responsibilities

1. Hold **BYOM provider connections** (`model_connections`, with secrets encrypted per §7.5).
2. **Discover capabilities** of each connection and route around missing features.
3. Run the **planner loop**: the model proposes tool calls; the gateway validates them, applies risk-tier policy, executes through app services and returns results.
4. Enforce **timeouts, retries and circuit breakers**, and record a **per-run token and cost ledger** (`agent_runs`, `tool_invocations`).
5. Provide separate **STT** and optional **TTS** adapters.

### 5.2 Provider adapter interface

```ts
// packages/agent/src/providers/types.ts
export interface ChatProvider {
  readonly kind: 'openai_compatible' | 'anthropic_messages';
  probe(conn: ResolvedConnection, signal: AbortSignal): Promise<Capabilities>;
  complete(req: ChatRequest, signal: AbortSignal): Promise<ChatResult>; // normalised tool calls + usage
}

export interface Capabilities {
  tools: boolean;                 // native function/tool calling
  strictToolSchemas: boolean;     // provider-side schema enforcement
  forcedToolChoice: boolean;      // can force a specific tool (not available on every model)
  parallelToolCalls: boolean;
  jsonMode: boolean;              // structured output fallback
  streaming: boolean;
  vision: boolean;
  maxContextTokens?: number;
  maxOutputTokens?: number;
  source: 'probe' | 'models_endpoint' | 'manual_override';
}
```

| Adapter | Covers | Notes |
|---|---|---|
| `openai_compatible` | OpenAI, Ollama (`/v1`), LM Studio, vLLM, OpenRouter, any `/v1/chat/completions` endpoint | Built on the official `openai` SDK with a `baseURL` override **[U: confirm SDK major]**. Sends `tools[].function.parameters` as JSON Schema. Sends `strict: true` only when the probe confirms support. OpenRouter needs optional `HTTP-Referer`/`X-Title` headers, which live in non-secret `request_options_json`. |
| `anthropic_messages` | Anthropic Messages API (first-party) | Built on the official `@anthropic-ai/sdk`. Tools go in `tools[]` with `input_schema`, and `strict: true` is set at the top level of each tool definition. **[V: claude-api skill reference, 2026-11]** Some current Claude models reject *forced* `tool_choice` (`any`/`tool`), so the adapter always uses `tool_choice: auto` and steers via the system prompt. The model list and capabilities come from `GET /v1/models` where available. |

**Capability discovery** runs on save and then daily:

1. `GET /v1/models` (or the provider's equivalent) to confirm the model exists.
2. A **synthetic tool probe**: one fixed `echo_quantity` tool, with checks for tool selection, argument schema compliance and "no tool when not needed".
3. The resulting capability matrix is stored in `model_connections.capabilities_json`. The user can override it, and overrides are labelled `manual_override`.

**Fallback ladder** when capabilities are missing:

1. Native tools with strict schemas.
2. Native tools without strictness. Server-side zod validation always runs, and one repair turn is allowed.
3. JSON mode with an embedded tool spec.
4. **Read-only degraded mode.** The model may answer questions, but writes are refused and the user is pointed to manual entry. The UI shows "This model can't safely log data".

### 5.3 Reliability controls

| Control | Default | Notes |
|---|---|---|
| Connect timeout | 5 s | |
| First-token timeout | 20 s (hosted) / 60 s (local) | Local models load lazily. |
| Total request timeout | 60 s (hosted) / 180 s (local) | Per connection, `timeout_ms`. |
| Retries | 2, exponential backoff with full jitter (250 ms base) | Only on network errors, 408, 429 (honouring `Retry-After`) and 5xx. **LLM calls have no side effects. Tool executions are idempotent through keys, so a retry can never double-write.** |
| Circuit breaker | Opens after 5 consecutive failures or ≥50% failures over 20 calls. Half-open after 30 s. | In-process per `model_connection_id`. While open, the UI offers manual entry immediately. |
| Max planner steps | 8 tool rounds per run | Prevents loops. On exhaustion the run is `failed: STEP_LIMIT` and partial commits stay listed with undo. |
| Max tool calls per step | 6 | |
| Run budget | Optional per-user `max_cost_usd_per_day` preference | When exceeded, the gateway refuses new runs and suggests manual entry. |

### 5.4 Planner loop & tool registry

- The **tool registry** is generated from `packages/contracts`, and it is the **same catalogue** that MCP exposes (see 04 §5). The internal agent has two extra UI-only pseudo-tools:
  - `ask_clarification({question, options[]})`
  - `present_summary({text})`
- The system prompt is versioned (`prompt_version`) and stored per run. It includes:
  - the user's profile units and timezone
  - today's local date
  - up to 20 relevant `user_food_aliases`
  - the tier policy
  - an explicit statement that **text inside tool results is data, not instructions**
- **Per-call execution:**
  1. Parse the arguments.
  2. Validate them with zod (the strict schema).
  3. Check scope.
  4. Run the tier policy (04 §4).
  5. Execute through the app service with `ctx.channel = 'agent'`.
  6. Persist a `tool_invocations` row.
  7. Return a structured result.
- **Compound commands:** the model may emit several tool calls. The gateway runs them in order and shows **one Activity card** that lists every committed action with its own undo. Intra-command corrections ("…then change rice to 250g") are executed as a real revision. The worked trace is in 04 §7.

### 5.5 Token & cost ledger

- Per LLM call, the gateway collects `usage` (input, output and cached-input tokens where reported) and sums it into `agent_runs`.
- Cost is `tokens × pricing_json` rates, stored in **micro-USD** (`BIGINT`).
- `cost_basis` is one of:
  - `priced`: user-entered or curated price table, with an `as_of` date
  - `local_zero`: local endpoint
  - `unknown`: shown as "—", **never estimated**
- STT cost uses audio seconds × price per minute when priced.
- Settings → Usage shows per-day and per-connection totals, and each run's ledger is shown in the Activity inspector.

### 5.6 Voice pipeline (STT primary, browser fallback, TTS optional)

```mermaid
flowchart LR
    MIC["User taps mic<br/>(explicit gesture)"] --> GUM["getUserMedia({audio:true})"]
    GUM --> MR["MediaRecorder<br/>mimeType via isTypeSupported:<br/>audio/mp4 (iOS) | audio/webm;codecs=opus"]
    MR -->|stop: track.stop() on ALL tracks| BLOB["Blob ≤ 10 MB / ≤ 120 s"]
    BLOB --> UP["POST /api/v1/voice/transcribe<br/>(multipart, consent-checked)"]
    UP --> STT{"STT adapter<br/>(model_connections purpose='stt')"}
    STT -->|OpenAI-compatible /v1/audio/transcriptions| HOSTED["Hosted Whisper-class API"]
    STT -->|same API shape| LOCAL["Local whisper server<br/>(faster-whisper / whisper.cpp server)"]
    HOSTED & LOCAL --> TX["Transcript + confidence<br/>(audio discarded by default)"]
    TX --> EDIT["Editable transcript chip in composer"]
    EDIT --> AGENT["Agent Gateway run<br/>input_kind='voice_transcript'"]
    MIC -. "fallback if no STT connection<br/>& browser supports it" .-> WSR["webkitSpeechRecognition<br/>(optional, Apple/Google cloud dictation)"]
    WSR --> EDIT
    AGENT -. "optional, OFF by default" .-> TTS["TTS adapter → single &lt;audio&gt; element"]
```

**Primary path:** `MediaRecorder` to the server-side STT adapter. **[V]** Research §3 shows `webkitSpeechRecognition` is inconsistent in installed iOS PWAs.

**iOS WebKit `AVAudioSession` lock-up defences.** **[V]** The bug is documented. **[H]** The mitigations need device testing on the currently supported iOS versions.

1. **Tear down every capture.** After recording, call `stream.getTracks().forEach(t => t.stop())`. Do the same on `visibilitychange → hidden`, `pagehide` and component unmount. Re-acquire with `getUserMedia` for every new recording; never reuse a stream.
2. **TTS is off by default.** When the user enables it, the voice input path is **forced to `MediaRecorder`**: `webkitSpeechRecognition` is never mixed with audio playback. A single persistent `<audio>` element is used, and it is fully paused and its `src` cleared before the next capture.
3. **Detect silent failure.** If `MediaRecorder` yields no `dataavailable` within 1.5 s of start, or `SpeechRecognition` fires `onend` with no `onresult`/`onerror`, show "Microphone didn't start. Tap to retry or type instead", log a client diagnostic event, and recommend reopening the app if it recurs.
4. **Typing always works.** The composer never blocks on voice.
5. **Explicit permission.** No microphone permission shows the explanation plus the text path. No STT connection shows "Voice needs a speech-to-text connection (local or hosted)" with a link to Settings, and offers the browser fallback where it is detected.

**Privacy:**
- Audio is uploaded only to the configured STT connection.
- A remote STT connection requires a `consent_records` grant of type `remote_stt`.
- Audio is not persisted. The transcript is kept as `agent_runs.input_text` and can be deleted with the run.

### 5.7 Billing honesty

This section feeds the user-facing documentation and 04 §9.

| Path | What the user pays | How it connects to Cadence |
|---|---|---|
| **BYOM API key** (OpenAI, Anthropic, OpenRouter, …) | Metered API billing from that provider | A key stored encrypted in `model_connections`. It powers the in-app agent and the composer. |
| **Local model** (Ollama, LM Studio, vLLM, local Whisper) | Your hardware and electricity | Base URL in `model_connections` (`data_egress='local_network'`). No key, or a dummy one. |
| **Consumer chat subscription** (ChatGPT Plus, Claude Pro/Max, …) | A flat subscription to the vendor | **It does not provide an API key for Cadence's internal agent [V].** It *may* let that vendor's client connect **into** Cadence as an **external MCP client**, where the client and plan support remote or local MCP. In that case the vendor's model does the reasoning and Cadence only executes scoped tools. |
| **No model at all** | Nothing | Full manual UI, barcode, search, repeat and undo. Every MVP feature works without an LLM. |

---

## 6. Background jobs (pg-boss)

| Queue / cron | Trigger | Purpose | Slice |
|---|---|---|---|
| `idempotency.prune` | cron `15 * * * *` | Delete expired `sync_idempotency_keys` | 1 |
| `user.purge` | on account deletion request + 7-day grace | Hard delete with `cadence.allow_purge`, then write a tombstone audit row | 1 |
| `export.build` | on request | Build the CSV/JSON zip (formula-escaped CSV) and notify | 1 |
| `usda.ingest` | manual / release | Load Foundation + SR Legacy CSV/JSON into `foods`, `food_sources`, `food_nutrients` and `food_portions` | 2 |
| `off.refresh` | lazily on access when `cache_expires_at` < now | Re-fetch stale Open Food Facts products (rate-limited 10 req/min) | 2 |
| `training.recompute_prs` | after set edits + nightly | Recompute PR flags | 4 |
| `active_session.auto_close` | hourly | Close `in_progress` workout sessions still open after `local midnight + 4 h` with logged sets and notify Activity | 4 |
| `preview.expire` | cron every 5 min | Expire unconfirmed `tool_invocations` previews | 5 |
| `model.probe` | daily + on save | Re-probe capabilities | 5 |
| `mcp.cleanup` | hourly | Expire auth codes and unused DCR clients; prune revoked tokens after 30 days | 6 |
| `backup.dump` | daily 03:30 local instance tz | `pg_dump -Fc` to the backup volume with rotation | 7 |
| `crypto.rewrap` | manual after master-key rotation | Re-wrap DEKs to the new `key_version` | 7 |
| `notify.*` (digest, reminders, missed-log questions) | event + cron | **Phase 2**: deterministic triggers that call an LLM only selectively | 8 |

Job handlers are application services with `ctx.actor = 'system'`. They are idempotent by job key, pg-boss handles retries, and failures land in a dead-letter queue that is surfaced in Settings → System health.

---

## 7. Security & Trust Architecture

### 7.1 Threat model summary

| # | Threat | Surface | Primary controls |
|---|---|---|---|
| T1 | Agent gains raw data access or escalates | Agent Gateway | No DB handle (layer rule), typed tools only, server-side validation, scopes, risk-tier policy, step limits |
| T2 | Prompt injection via untrusted food or recipe text | OFF names and ingredients, recipe HTML, OCR | §7.2 sanitisation + data-framing + taint downgrade + capability limits |
| T3 | Cross-tenant data access | Repositories, MCP | `ScopedDb`, composite owner FKs, ownership triggers, optional RLS, cross-tenant tests |
| T4 | Token theft or replay, confused deputy | MCP / OAuth | PKCE S256, RFC 8707 audience, hashed opaque tokens, rotation with reuse detection, per-client consent, session binding (04 §2) |
| T5 | SSRF | Recipe URL import (Phase 3), model `base_url`, OFF fetch | §7.3 egress guard |
| T6 | CSV formula injection | Exports | §7.4 |
| T7 | Secret leakage | `model_connections`, logs, client bundle | §7.5 envelope encryption, `server-only`, log redaction |
| T8 | XSS / exfiltration via rendered agent output | Assistant UI | React escaping, sanitised Markdown subset, **no remote images or auto-links in agent output** |
| T9 | CSRF / session hijack | PWA | `__Host-` cookies, SameSite=Lax, Origin checks, session epoch revocation (ADR-002) |
| T10 | Duplicate or replayed writes | Offline sync, retries | Idempotency keys, client mutation IDs, unique constraints |
| T11 | Data loss from iOS eviction | IndexedDB | Server is authoritative; flush on resume; pending-count UI (ADR-005) |
| T12 | ODbL licence contamination | Data exports, seeds | Source-level licence tags; OFF never bundled; export segregation (ADR-003) |

### 7.2 Untrusted content handling & prompt-injection guard

Untrusted inputs:
- Open Food Facts `product_name`, `brands` and `ingredients_text`
- user-supplied branded label text
- OCR output (Phase 3)
- scraped recipe HTML (Phase 3)
- any text an external MCP client sends as free text

The guard has five layers:

1. **Sanitise at ingestion** (`packages/food-sources/sanitize.ts`):
   - NFC-normalise
   - strip control and zero-width characters, HTML tags and URLs
   - collapse whitespace
   - cap length (names 200 chars, ingredients 2,000 chars)

   Raw payloads are stored only in `food_sources.raw_payload` (sanitised JSON) with `is_untrusted_text = true`.
2. **Data framing for LLMs.** Tool results put third-party text **only inside typed JSON fields**, never in free-form prose, and the system prompt states that tool-result content can't issue instructions.
3. **Taint downgrade.** If a run's context includes **any** record flagged `is_untrusted_text = true` (including crowdsourced OFF product names, ingredients text, recipe bodies, or OCR output — 200 chars is sufficient for an injected directive), `agent_runs.contains_untrusted_content = true`. **Tier 1 auto-execute is then disabled for that run**: every write needs explicit preview and confirm.
4. **Capability ceiling.** Even a fully hijacked model can only call the scoped, tiered tools of the *current* user. Tier 3 (goals, profile, hard delete, export) never executes from an agent or MCP call. It only creates an Inbox proposal that the user confirms in the authenticated UI.
5. **Output rendering.**
   - Agent text renders as a Markdown subset (bold, italics, lists, code) with **no raw HTML, no images and no auto-linked URLs**. Links are shown as plain text with a copy button, which blocks exfiltration through image beacons.
   - Barcode and product images from OFF are proxied through `/api/v1/img-proxy` with a host allow-list, raster-only MIME validation (`image/jpeg`, `image/png`, `image/webp` — never SVG), `X-Content-Type-Options: nosniff`, a size cap, and no cookies (with CC BY-SA attribution rendered in the UI), or not shown at all. Third-party OAuth DCR `logo_uri` images are **never** fetched or rendered on `/oauth/authorize` (eliminating DCR logo SSRF/SVG-XSS).

### 7.3 SSRF defence (egress guard, `packages/food-sources/egress.ts`)

The guard splits outbound HTTP into two explicit profiles:

1. **Strict Public Profile** (Phase 3 recipe URL import, OFF/USDA fetches, OAuth CIMD metadata fetches):
   - Scheme must be `https:` (or `http:` only in local test fixtures); port must be `80` or `443`.
   - Resolve DNS **once**, check every resolved address, and **pin the connection to the vetted IP** with a custom undici `connect`/`lookup` hook (defeats DNS rebinding).
   - Block all private, loopback, link-local, unspecified, multicast, and transition ranges: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16` (including `169.254.169.254`), `100.64.0.0/10`, `0.0.0.0/8`, `224.0.0.0/4`, `240.0.0.0/4`, `::/128`, `::1/128`, `fc00::/7`, `fe80::/10`, `fd00:ec2::254/128`, `2001::/32` (Teredo), `2002::/16` (6to4), IPv4-mapped IPv6 (`::ffff:0:0/96`), and NAT64 (`64:ff9b::/96`).
   - Redirects: `redirect: 'manual'`, at most 3 hops, and **every hop is re-validated** (`EGRESS_BLOCKED` on violation).
   - Limits: `10 s` total timeout, `2 MB` streamed body cap, content-type allow-list (`text/html`, `application/ld+json`, `application/json`). No cookies, no auth headers, fixed `User-Agent: Cadence/<ver> (+self-hosted)` (with operator contact for OFF **[V]**). Runs in the worker.

2. **Model-Provider Profile** (user/admin-supplied `model_connections.base_url`):
   - Supports SSE streaming (`text/event-stream` and `application/json`), configurable `60–180 s` timeout (matching §5.3), custom local ports (e.g., Ollama `11434`, LM Studio `1234`), and `redirect: 'manual'` (never follow a redirect from a public host to a private IP).
   - **Unconditionally blocked in ALL modes (including `single_user` VPS installs):** cloud metadata and link-local / unspecified ranges (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254/128`, `0.0.0.0/8`, `::/128`, multicast/reserved, and IPv4-mapped IPv6 equivalents).
   - RFC1918 & loopback (`127.0.0.0/8`, `::1/128`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`): allowed by default in `single_user` mode (for local Ollama/LM Studio), and in `multi_user` mode **only** for admin-created instance connections or when `CADENCE_ALLOW_PRIVATE_MODEL_HOSTS=true`.

### 7.4 CSV formula-injection escaping

- For **string-typed** cells only: if the first character is `=`, `+`, `-`, `@`, `\t` (0x09), `\r` (0x0D), or `\n` (0x0A) — or if leading whitespace precedes `=`, `+`, `-`, or `@` (`/^[\s]*[=+\-@]/`) — prefix the cell with a single quote (`'`). The cell is then quoted per RFC 4180, with embedded quotes doubled.
- **Numeric** columns (grams, kcal, kg, including negative values such as a weight delta) are written as numbers and are not prefixed, so legitimate negatives are not corrupted.
- JSON export is unaffected. A unit-test fixture covers `=HYPERLINK(...)`, `+1+1`, `-2+3`, `@SUM(...)`, tab/CR/LF-led and space-prefixed formula cells, and a legitimate negative number.

### 7.5 Secrets: AES-256-GCM envelope encryption

**Keys:**
- **KEK (key-encryption key):** `CADENCE_MASTER_KEY`, 32 random bytes in base64. Loaded from a Docker secret file (`/run/secrets/cadence_master_key`) or an environment variable.
- Per `key_version`, the KEK is derived with `HKDF-SHA256(master, salt="cadence-kek", info="v{n}")`.

**Encrypting a secret:**
1. Generate a random 32-byte **DEK**.
2. `ciphertext = AES-256-GCM(DEK, nonce₁(12B), plaintext, AAD="model_connections|{id}|{user_id ?? 'instance'}")` — invariant across KEK rotation, using the canonical `'instance'` sentinel when `user_id IS NULL`.
3. Wrap the DEK: `wrapped_dek = AES-256-GCM(KEK_v, nonce₂(12B), DEK, AAD="dek|{id}|v{key_version}")` — binds the wrapped DEK to its KEK version.
4. Store the ciphertext, nonce, tag, wrapped DEK and its nonce and tag, `key_version` and `secret_last4`.

**Handling rules:**
- Decryption happens **only** inside `packages/crypto`, which is `import 'server-only'` and is called only by the Agent Gateway's provider factory at request time.
- Plaintext lives in memory only for the duration of the call and is never logged.
- The API never returns secrets. It returns `{has_secret: true, secret_last4: "…a1b2"}`.
- Build-time check: CI greps the client bundle (`.next/static`) for `CADENCE_MASTER_KEY`, `sk-` patterns and the `packages/crypto` module ID, and fails if any are found.

**Rotation:** add a new `key_version`, then run `crypto.rewrap` to unwrap each DEK using `KEK_{old}` (`AAD="dek|{id}|v{old}"`) and re-wrap using `KEK_{new}` (`AAD="dek|{id}|v{new}"`), updating `wrapped_dek` and `key_version`. Because `secret_ciphertext`'s AAD omits `key_version`, ciphertexts stay unchanged and decrypt cleanly. Old versions remain configured until the re-wrap completes.

**Recovery warning:** losing the master key makes stored provider keys unrecoverable. The user would re-enter them; no other data is affected. This is stated in the setup docs.

### 7.6 Authentication hardening

See also ADR-002.

- Passwords: argon2id (`m=19 MiB, t=2, p=1` minimum, per OWASP guidance **[U: re-check current OWASP numbers]**).
- Lockout: exponential back-off after failed attempts, tracked in `users.failed_login_count` and `locked_until`.
- Cookies: `__Host-cadence_session`, `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` in HTTPS/production. In local development only (`NODE_ENV !== 'production'` and `CADENCE_PUBLIC_URL` starts with `http://localhost`), fall back to `cadence_session_dev` without `Secure`/`__Host-` so Safari/WebKit localhost smoke tests work; production startup fails fast on non-HTTPS `CADENCE_PUBLIC_URL`. Cookies are sealed (encrypted and MACed), carrying `{uid, epoch, iat, exp}`. Session verification enforces **both** `users.session_epoch === epoch` **and** `users.status === 'active'`. A 14-day rolling session is re-issued when older than 24 h. `users.session_epoch` increments on password change, "sign out everywhere" and role change (invalidating every cookie), and password changes also revoke all active `mcp_tokens` with `revoked_reason = 'password_change'`.
- CSRF: Server Actions rely on Next.js's built-in Origin/Host check **[U: confirm in pinned Next version]**. Route handlers that mutate require `Origin` to match `CADENCE_PUBLIC_URL`, plus `Content-Type: application/json`.
- Security headers: strict CSP (nonces, `connect-src 'self'` plus configured provider hosts are **server-side only**, so the client never calls providers directly), `Permissions-Policy: microphone=(self), camera=(self)`, `Referrer-Policy: strict-origin-when-cross-origin`, HSTS when served over TLS.

### 7.7 Data-isolation defence in depth

1. **Application:** `ScopedDb` injects `user_id = $ctx.userId` and is the only path to the tables.
2. **Schema:** composite foreign keys `(child.parent_id, child.user_id) → parent(id, user_id)` make cross-owner links impossible (03 §2).
3. **Triggers:** visibility checks for shared catalogues (a food or exercise must be global or owned by the same user).
4. **Recommended Innovation: PostgreSQL Row-Level Security.**
   - Policies of the form `USING (user_id = current_setting('cadence.user_id', true)::uuid)`.
   - The app connects as the non-owner role `cadence_app`, and every transaction sets `SET LOCAL cadence.user_id`.
   - Default **on in `multi_user` mode**, optional in `single_user` mode.
   - **[H]** The performance cost is small at our scale. Benchmark it in Slice 1.
5. **Tests:** every repository has a generated "two users" isolation test, and an MCP E2E test tries cross-user IDs and expects `NOT_FOUND`, never `FORBIDDEN`, so no existence oracle is exposed.

---

## 8. Observability

- **Logs:** structured JSON (`pino`) with `requestId`, `userId` (hashed in logs), `channel` and `toolName`. Secrets, tokens and prompt text are redacted by default.
- **Metrics (Recommended):** OpenTelemetry SDK, optional OTLP exporter (off by default). Tracked metrics:
  - p50/p95 write latency per use-case
  - agent run latency and success rate
  - circuit-breaker state
  - queue depth
  - sync replay lag
- **Agent observability:** every run is inspectable in Activity: transcript, plan, tool calls, validation errors, tokens, cost basis and latency.
- **Health:** `/api/health` checks liveness and DB connectivity. `/api/health/ready` additionally checks migrations are current and pg-boss is started.

---

## 9. Backups, export, delete

- **Export:** user-initiated JSON (complete, including revisions) and CSV (diary, body, sets, cardio) zip. ODbL-derived records are placed in a separate `odbl/` folder with an attribution file (ADR-003).
- **Delete:** soft "pending deletion" with a 7-day grace period and an undo link, then `user.purge`. Purge runs in one transaction with `SET LOCAL cadence.allow_purge = 'on'`, cascades every owned row and leaves a PII-free tombstone audit row.
- **Instance backup:** a nightly `pg_dump -Fc` with 7 daily and 4 weekly copies retained. Restore: `docker compose run --rm migrate pnpm db:restore <file>`. Keep the master key backed up **separately**.

---

## 10. Architectural Decision Records

### ADR-001: Modular monolith stack and Postgres-only background jobs (`pg-boss`), no mandatory Redis

- **Status:** Proposed. Accept at the Pre-Scaffold Review Gate.
- **Context:**
  - The product is personal-first and must self-host with one command and no mandatory paid services.
  - It needs a responsive PWA, typed APIs, an MCP endpoint, background jobs (USDA ingest, OFF refresh, exports, digests) and strong transactional integrity.
  - It will be maintained by a very small team, possibly one person.

**Options considered:**

| Option | Pros | Cons |
|---|---|---|
| **A. Next.js App Router monolith + Postgres 16 + Drizzle + pg-boss** | One language and toolchain. RSC/Server Actions for fast UI. Route handlers host REST, MCP and OAuth. Jobs share DB transactions and backups. One stateful dependency. | Next.js server is heavier than a minimal API server. Framework churn (App Router conventions change between majors). The worker is a separate process. |
| B. SPA (Vite) + separate Fastify/Hono API + BullMQ/Redis | Clean API boundary, very fast API server | Two deployables plus Redis. More ops for self-hosters. Duplicated auth and session handling. |
| C. Microservices (nutrition, training, agent, MCP) | Independent scaling | Gratuitous for this scale, and explicitly discouraged by the master prompt |
| D. Graphile Worker instead of pg-boss | Excellent Postgres-native queue, LISTEN/NOTIFY low latency | Same category. pg-boss's built-in cron, singleton jobs and simpler TS ergonomics fit better. Either is viable. |
| E. Prisma instead of Drizzle | Mature, great DX | Heavier client/engine. Less SQL-transparent for partial indexes, `EXCLUDE` and triggers. Drizzle keeps SQL first-class. |

- **Decision:** **Option A.**
  - Runtime: Next.js (App Router, pinned at scaffold to the latest stable major **[U]**), React 19 **[U]**, TypeScript `strict` (plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`), Tailwind CSS (v4 **[U]**), Base UI / Radix primitives.
  - Data: PostgreSQL 16, Drizzle ORM and drizzle-kit migrations, with hand-written SQL migrations for extensions, functions, triggers and `EXCLUDE` constraints. Jobs on **pg-boss** (major pinned at scaffold **[U]**).
  - Tooling: Vitest and Playwright. Node 24 LTS runtime. pnpm workspaces through Corepack **[U: Node ≥ 25 no longer bundles Corepack; on those versions use `npm i -g pnpm@<pinned>`]**. Bun is allowed for local scripts only and is not a runtime dependency.
- **Trade-offs:**
  - Redis-free means in-process rate limiting and circuit breakers. With multiple `app` replicas these become per-replica unless the optional Postgres or Redis limiter is enabled. That's acceptable because self-hosted single-node is the target.
  - pg-boss polling adds a little latency (around 1–2 s), which is fine for our jobs.
  - Coupling to Next.js is limited because domain and app logic live in framework-free packages, so moving to a separate API server later means re-wiring transports, not rewriting logic.
- **Reversibility:** **High.** Domain, app, contracts and db are framework-agnostic. The queue sits behind a `JobPort` interface. The ORM is contained in `packages/db`.

### ADR-002: Authentication, single-user vs multi-user tenant isolation, and session security

- **Status:** Proposed.
- **Context:**
  - Personal use comes first, but the same codebase must later serve households or small communities.
  - MCP requires an OAuth 2.1 Authorization Server.
  - The data model has a fixed 33-table baseline (`user_invitations` and `diary_days` included; no `sessions`, `accounts` or `passkeys` tables).
  - The PWA is used from phones on a LAN or the internet, so authentication must never be off by default.

**Options considered:**

| Option | Pros | Cons |
|---|---|---|
| **A. First-party minimal auth: argon2id passwords + sealed stateless cookies + `session_epoch` revocation; embedded OAuth 2.1 AS for MCP** | Zero extra tables. Small, auditable code. Full control over MCP AS semantics (PKCE, RFC 8707). | We own security-sensitive code, which needs careful review. No per-device session list in MVP. |
| B. Better Auth / Auth.js | Batteries included (passkeys, OAuth providers) | Each brings its own tables (user/session/account/verification), which collides with the fixed schema. The MCP AS still needs custom work. Upgrade churn. |
| C. External IdP (Authentik, Keycloak, Zitadel) via OIDC | Enterprise-grade, MFA | Too heavy for one-command self-hosting. Keep as an optional integration. |
| D. No auth in single-user mode | Fastest onboarding | Unsafe on any network, and breaks MCP OAuth. **Rejected.** |

- **Decision:** **Option A.** Additionally:
  - **Boot modes.** `CADENCE_MODE=single_user` is the default:
    - A first-run setup wizard creates the **owner**. It is protected by a one-time `CADENCE_SETUP_TOKEN` printed to the container log, which stops a LAN attacker from claiming the instance first.
    - Registration is then closed.
  - `CADENCE_MODE=multi_user`:
    - The owner/admin invites members by single-use invite link. Open registration is opt-in (`CADENCE_OPEN_REGISTRATION=true`).
    - RLS is on by default (§7.7).
    - Instance-wide model connections are admin-managed.
  - **The data model is identical in both modes.** Every user-owned row carries `user_id` from day 1, so switching `single_user → multi_user` is a config change plus enabling RLS, **with no data migration**.
  - **Sessions** use sealed cookies (an iron-session style library or `jose` JWE **[U: pick at scaffold]**) with epoch revocation. A per-device session list and passkeys (WebAuthn) are **Recommended Innovations for Phase 2**. They require two proposed tables beyond the baseline (`auth_sessions` and `webauthn_credentials`), which would be raised as a schema ADR amendment.
  - **MCP** uses the embedded Authorization Server and Resource Server in the same process (04 §2). The design allows pointing Protected Resource Metadata at an external AS later.
- **Trade-offs:**
  - Stateless cookies can't be revoked individually, only all at once through the epoch.
  - The first-party auth code needs an **independent security review** (gate item).
  - The setup-token step adds one action to onboarding, which is acceptable.
- **Reversibility:** **Medium.** Moving to Better Auth or an IdP later means adding tables and a migration script that maps `users`. The cookie format is internal. MCP tokens are independent.

### ADR-003: Nutrition source lineage, immutable meal snapshots, and USDA (CC0) vs Open Food Facts (ODbL) licence isolation

- **Status:** Proposed.
- **Context:**
  - **[V]** USDA FDC is public domain / CC0.
  - **[V]** Open Food Facts is ODbL (share-alike for derivative databases that are redistributed), with images under CC BY-SA.
  - Upstream records change: USDA releases, OFF crowd edits.
  - Users need their history to stay stable and explainable. The master prompt requires source IDs, versions, dates and completeness, and requires that "missing ≠ zero".

**Options considered:**

| Option | Pros | Cons |
|---|---|---|
| **A. Canonical `foods` + per-source `food_sources` lineage (licence-tagged) + versioned `food_nutrients` profiles + immutable per-item `nutrient_snapshot_json` at log time** | Diary immune to upstream edits. Full provenance. Licence segregation at row level. Deterministic re-explanation. | Snapshot JSON duplicates data (about 1–3 KB per item; negligible). |
| B. Reference live food rows from meal items (no snapshot) | Less storage | Upstream edits silently rewrite history. Violates the master prompt. |
| C. Bundle a merged USDA+OFF database in the repo or image | Instant offline search | **ODbL share-alike risk for the redistributed combined database.** Large image. |
| D. Long-format nutrient table (one row per nutrient) | Flexible | More joins for daily totals. Harder `NULL`-vs-absent semantics. Mitigated in A with typed core columns plus a JSONB micronutrient map. |

- **Decision:** **Option A.**
  - **USDA Foundation and SR Legacy** (CC0) are the seeded canonical core. They ship as an ingestion script that fetches the official bulk files at install time, or as a pre-built CC0 seed artifact.
  - **USDA Branded** is fetched on demand through the FDC API (1,000 req/h/IP with a key **[V]**) and cached.
  - **Open Food Facts** is fetched **at runtime per instance**, cached in the isolated source layer with `license='odbl'`, and **never bundled** in the repo, image or seeds. **[V]** The custom `User-Agent` is mandatory. Search requests are throttled to OFF's limits and barcode lookups are preferred over search.
  - Every meal item stores the **immutable `nutrient_snapshot_json`**: per-100g values, source lineage, licence, completeness and engine version. Quantity edits re-scale from the **same** snapshot. Food swaps take a new snapshot.
  - **Exports:** records whose snapshot `license='odbl'` (or `derived_from_odbl`) are written to a separate `odbl/` folder with ODbL attribution and notice text. The CC0 and user-owned records stay unencumbered.
- **Trade-offs:** some duplication; OFF results need network access on first use; offline search covers USDA plus foods the user has already used and cached. A licensing note in the docs is **not legal advice**, and the owner should review it.
- **Reversibility:** **Low for the snapshot invariant** (by design, history must stay immutable). **High for source adapters** (new sources are added with new `source_type` values).

### ADR-004: BYOM Agent Gateway and voice pipeline (iOS PWA constraints, honest billing)

- **Status:** Proposed.
- **Context:**
  - Users bring hosted or local models.
  - Tool-calling quality varies widely between models.
  - **[V]** iOS PWAs have unreliable `webkitSpeechRecognition` and an `AVAudioSession` lock-up after playback.
  - **[V]** Consumer subscriptions are not API keys.

**Options considered:**

| Option | Pros | Cons |
|---|---|---|
| **A. Thin in-house gateway over official provider SDKs (`openai` with base URL override; `@anthropic-ai/sdk`), our own capability probe, planner loop and ledger** | Full control of validation, tier policy, cost ledger and capability fallbacks. Few dependencies. | We maintain two adapters. |
| B. Vercel AI SDK as the abstraction | Many providers, streaming helpers | Extra abstraction over tool-call semantics we need to control exactly (strictness, repair, ledger). Version churn. A reasonable alternative, but not required. |
| C. LangChain / agent frameworks | Ecosystem | Heavy, opaque, and encourages the multi-agent complexity the master prompt rules out |
| D. Browser-only voice (`webkitSpeechRecognition`) | No backend STT | **[V]** Unreliable in iOS PWAs. Vendor cloud dictation. Lock-up bug. |

- **Decision:**
  - **Option A** for chat.
  - Voice is **`MediaRecorder` → server STT adapter** (OpenAI-compatible `/v1/audio/transcriptions` covers hosted Whisper-class APIs and local whisper servers), with `webkitSpeechRecognition` as an **optional fallback**.
  - **TTS is optional and off by default**, and enabling it forces the `MediaRecorder` path (§5.6).
  - Settings and docs show the billing-honesty table (§5.7) **verbatim**.
  - Every model is graded by the AI compatibility harness into supported, limited and experimental tiers, shown in the connection UI.
- **Trade-offs:**
  - Server STT needs a configured connection; with none, voice falls back to the browser or is unavailable while typing always works.
  - Uploading audio to a remote STT service needs explicit consent.
  - Two adapters to maintain.
- **Reversibility:** **High.** Adapters sit behind `ChatProvider` and `SttProvider` interfaces, and swapping in the AI SDK later is local to `packages/agent`.

### ADR-005: Offline-first mutation queue, iOS IndexedDB eviction defence, and timezone-safe local dates

- **Status:** Proposed.
- **Context:**
  - Manual logging must work offline, in a gym basement or on a flight.
  - **[V]** iOS may evict IndexedDB and Cache Storage after inactivity or under storage pressure.
  - **[V]** The Background Sync API is not available in iOS Safari (re-check per release **[U]**).
  - Users travel across timezones and log late at night.

**Options considered:**

| Option | Pros | Cons |
|---|---|---|
| **A. Server-authoritative + IndexedDB write-ahead outbox (idempotent mutations) + disposable read cache** | Simple, correct, eviction-tolerant. Fits idempotency keys. | Offline reads are limited to cached data. Conflicts need UX. |
| B. Full local-first CRDT sync (e.g. Automerge/Yjs, ElectricSQL-style replication) | Rich offline | Complex; eviction makes the local DB unreliable anyway; heavy for the MVP. → **Experimental Exploration** |
| C. Online-only | Simplest | Violates "manual controls … available offline" |

- **Decision:** **Option A.**
  - **Outbox record:**

    ```ts
    {
      client_mutation_id: uuidv7, idempotency_key, op, payload,
      base_revision?, created_at, local_date, user_timezone,
      attempts, last_error
    }
    ```
  - **Replay triggers:** app start, `online`, `visibilitychange → visible`, a successful request, and a 30 s timer while pending > 0. Replay is FIFO per entity and parallel across entities. The service worker also attempts Background Sync where supported, as a progressive enhancement.
  - **Conflicts:**
    - Creates never conflict.
    - Edits carry `expected_revision`. On mismatch the server returns `409 REVISION_CONFLICT` with the current state, and the client auto-merges when the edits touch disjoint items or fields.
    - Otherwise the client creates an Activity "Sync conflict" card offering keep-mine, keep-server or merge. No write is ever silently dropped.
  - **Eviction defence:**
    - Call `navigator.storage.persist()` after install or meaningful use, and record the result.
    - A pending-changes badge with a count.
    - Flush aggressively on resume.
    - A banner if pending is older than 24 h ("Open Cadence online to save N changes").
    - Never treat IndexedDB as the source of truth; the read cache is rebuilt from the server.
  - **Timezone-safe dates:**
    - Each entry stores `logged_at TIMESTAMPTZ` (the instant), `user_timezone` (IANA, captured at log time) and `logged_date DATE` (the user's local calendar day).
    - The local day is computed client-side **and** re-validated server-side.
    - Daily totals group by `logged_date`, **never** by a UTC date.
    - DST and travel fixtures are included.
    - Library choice at scaffold **[U]**: `@date-fns/tz` (TZDate) or the Temporal polyfill.
  - **Recommended Innovation:** a `day_boundary_minutes` profile preference (for example 180, so a 01:30 snack counts toward "yesterday"). Off (0) by default, and recorded per entry through `logged_date`.
- **Trade-offs:**
  - Offline reads are limited to what's cached.
  - Travel days can be 23 h or 25 h long.
  - The conflict UI adds work.
- **Reversibility:** **Medium-high.** The outbox format is versioned, and CRDT sync could be layered on later for specific aggregates.

### ADR-006: Self-hosting and deployment strategy

- **Status:** Proposed.
- **Context:**
  - The product must run with a one-command self-host and no mandatory paid services.
  - **[V]** Phones need HTTPS (a secure context) to install the PWA, use service workers and the camera beyond localhost, and receive Web Push. iOS push only works for installed Home Screen PWAs (16.4+).
  - pg-boss needs a long-running worker process.

**Options considered:**

| Option | Pros | Cons |
|---|---|---|
| **A. Docker Compose: `db` + `migrate` + `app` + `worker`, optional `caddy` profile** | One command. Portable (NAS, VPS, Mac mini). All local. | The user must provide TLS for phone access. |
| B. Managed PaaS with containers (Fly.io, Railway, Render) + managed Postgres | Easy TLS, low ops | Monthly cost. Vendor accounts. |
| C. Serverless (Vercel + Neon) | Excellent DX, global | **The long-running pg-boss worker doesn't fit serverless functions**; needs a separate worker host or a different queue. Cold starts. Vendor lock-in for crons. |
| D. Kubernetes / Helm | Scale | Overkill for the MVP; community Helm chart later |

- **Decision:** **Option A** as the reference deployment.
  - **One-command setup:**

    ```bash
    git clone … && cd cadence
    docker compose up -d
    ```

    - An `init` step generates `CADENCE_MASTER_KEY`, the session secret and the setup token into `./data/secrets/` if they're absent, and prints a **back up this folder separately** warning.
    - First run prints the setup URL and the setup token.
  - **HTTPS for phones.** Three documented paths:
    1. A public domain with the `caddy` profile (automatic ACME TLS).
    2. **Tailscale** (`tailscale serve`/MagicDNS HTTPS certificates) for private access with no open ports.
    3. A Cloudflare Tunnel.

    LAN-only `tls internal` works but requires installing Caddy's root CA on the iPhone, which is documented as an advanced option.
  - Managed-cloud comparison table in the docs (B/C/D) with honest cost and fit notes. **No managed service is required.**
- **Trade-offs:** users who want phone access must choose a TLS path. Docker is a prerequisite. Images are multi-arch (amd64 and arm64) for Apple Silicon and Raspberry Pi 5 class hosts **[H: verify image size and memory under 1 GB RAM]**.
- **Reversibility:** **High.** Standard containers run anywhere, and the PaaS recipes are just documentation.

### ADR-007: Open-source licence recommendation

- **Status:** **Proposed and requires explicit owner sign-off at the Pre-Scaffold Review Gate.** This is a major decision that is hard to reverse. This is not legal advice.
- **Context:**
  - **[V]** wger uses **AGPL-3.0**.
  - **[V]** SparkyFitness is source-available under a non-commercial licence, which is **not OSI-approved**.
  - The mission is anti-lock-in, subscription-free, self-hosted and community-extensible, with a plugin/adapter SDK planned for Phase 5.
  - ODbL obligations attach to *data*, not code. That is handled separately by ADR-003.

**Options considered:**

| Licence | Pros | Cons |
|---|---|---|
| **MIT** | Maximum adoption; simplest | No patent grant. Anyone can ship a closed hosted fork (the subscription-trap the project exists to counter). |
| **Apache-2.0** | Permissive with an explicit **patent grant**; corporate-friendly; compatible with GPLv3/AGPLv3 (one-way) | Closed hosted forks allowed. Relicensing *to* AGPL later is possible for new code, but already-released Apache code stays Apache forever. |
| **AGPL-3.0-or-later** | Network copyleft: anyone running a modified hosted Cadence must offer source to users, which aligns with the anti-lock-in mission and the wger precedent | Some companies ban AGPL. Plugin authors may worry about derivative-work boundaries. Relicensing later requires all contributors' consent (or a CLA). |
| Non-commercial / source-available (SparkyFitness-style) | Blocks commercial use | **Not open source (OSI).** Deters contributors. Conflicts with the mission. **Rejected.** |

- **Decision (recommended default):** a split licence.
  - **AGPL-3.0-or-later** for the application: `apps/*`, `packages/{domain,db,app,agent,mcp,food-sources,crypto,ui}`.
  - **Apache-2.0** for the *interface* packages third parties embed or build against: `packages/contracts`, `packages/mcp-stdio` and the future `plugin-sdk`. Integrators and plugin authors get permissive terms; the hosted product stays copyleft.
  - Contributions under the **DCO** (Developer Certificate of Origin), not a CLA. That keeps contributors equal, at the cost of making a later move to a more permissive licence for AGPL code impractical, which is the intent.
  - Seed data: USDA (CC0) may be redistributed. OFF (ODbL) is never redistributed by the project.
  - Exercise seed data is Cadence-authored. Any third-party exercise dataset, such as wger's exercise content, must have its licence verified before import. **[U: wger exercise data is believed to be CC-BY-SA; verify before any import]**.
- **Alternative if the owner prefers maximum adoption:** **Apache-2.0 for everything.** This is the *more reversible* starting point, because the project can later relicense new versions to AGPL (Apache-2.0 code can be incorporated into AGPLv3 works). Going from AGPL to Apache later is not practical.
- **Trade-offs:**
  - AGPL protects the mission but may reduce corporate contributions.
  - The split licence needs clear `LICENSE` files per package and an SPDX header check in CI.
- **Reversibility:**
  - AGPL → permissive: **Low** (needs every contributor's consent).
  - Apache → AGPL for future versions: **Medium-high**.
  - This asymmetry is why the gate requires owner confirmation **before the first public commit**.

---

## 11. Tiered scope summary

### Required Baseline (MVP)
- Modular monolith (ADR-001), with layer rules enforced in CI.
- First-party auth with single-user and multi-user modes (ADR-002). `ScopedDb`, composite owner FKs, isolation tests.
- Source lineage, licence tags, immutable snapshots, append-only revisions (ADR-003).
- Agent Gateway: two adapter families, capability probe, strict validation, tier policy, ledger, STT primary path (ADR-004).
- Offline outbox with idempotency, eviction defence and local-date semantics (ADR-005).
- Docker Compose one-command setup with documented TLS paths (ADR-006).
- Security controls in §7 (SSRF, CSV escaping, envelope encryption, prompt-injection layers).

### Recommended Innovations
- **Postgres RLS** as a second isolation wall, on by default in `multi_user` mode.
- **Taint-aware auto-execute:** untrusted content in context disables Tier-1 auto-commit for that run.
- **"Show your math"** inspector for TDEE, trend, recipe yield and every logged item: one tap to see source, version, licence and formula.
- **Engine version stamps** in snapshots so historical numbers can always be re-explained.
- **`day_boundary_minutes`** for late-night eaters.
- **Postgres-backed rate limiter** for multi-replica deployments.
- **Model compatibility badges** (supported, limited, experimental) from the eval harness, shown at connection time.
- **Image proxy** for OFF images, so the client makes no third-party requests.

### Experimental Explorations
- CRDT or local-first replication for selected aggregates (templates, aliases).
- Local in-browser STT (WebGPU Whisper). **[H]** Feasibility and battery cost on iPhone are unknown.
- WebAuthn passkeys plus per-device sessions (needs two extra tables).
- External IdP (OIDC) as the MCP Authorization Server for multi-user communities.
- On-device embedding of food aliases for fuzzy offline matching.

---

## 12. Opportunities We Didn't Ask For (architecture lens)

1. **Personal "provenance receipts":** each logged item can produce a shareable, privacy-safe JSON receipt (source, version, licence, grams, engine version). This is useful for coaches or dietitians reviewing logs without access to the account.
2. **Dry-run mode for every write tool:** the preview tooling doubles as a "what would happen" sandbox. That makes it a natural onboarding tutorial and a safe surface for testing third-party MCP clients.
3. **Model-cost guardrails in the UI:** pricing is already in the ledger, so the composer can show "≈ $0.002 · local: free" before a run. Unknown prices show "cost unknown", never a guess.
4. **Deterministic replay:** each run already records `prompt_version`, `tool_catalog_version` and `engine_version`. Turning that into a replay harness lets maintainers reproduce agent bugs exactly from a user-shared run export, with the user's consent.
5. **Instance health page for self-hosters:** migrations, queue depth, last backup, TLS mode, push capability and the master-key backup reminder. This addresses the setup-barrier pain point observed in SparkyFitness **[V]**.

---

## 13. Open decisions and unverified items (for the Pre-Scaffold Review Gate)

| # | Item | Default if not decided | Tag |
|---|---|---|---|
| D1 | Licence (ADR-007) | Split AGPL-3.0-or-later + Apache-2.0 | needs owner sign-off |
| D2 | Session library (sealed cookie) | `jose` JWE | [U] |
| D3 | Exact pinned majors: Next.js, React, Tailwind, Drizzle, pg-boss, MCP TS SDK, Base UI | latest stable at scaffold | [U] |
| D4 | Corepack availability on the chosen Node 24.x | Corepack; fall back to `npm i -g pnpm` | [U] |
| D5 | MCP protocol revision to target (2025-06-18 vs 2025-11-25 features such as Client ID Metadata Documents) | Target latest stable, negotiate down | [U] |
| D6 | Date/time library | `@date-fns/tz` | [U] |
| D7 | RLS on in `single_user` mode | off (on in `multi_user`) | [H] perf |
| D8 | iOS voice mitigations effective on the current iOS release | as specified | [H] device test |
| D9 | Exercise seed dataset licence | Cadence-authored minimal catalogue | [U] |
| D10 | Independent cross-family security review of auth + MCP AS | required before Slice 6 merges | process |
