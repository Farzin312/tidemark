# AI-Native Fitness Platform — Master Build Prompt

You are a principal engineer, product designer, data architect, and AI-agent systems engineer. Build an open-source, self-hostable, AI-native fitness platform. Treat this document as a product and implementation specification, not a request for a generic demo. Produce production-quality code incrementally, with tests, migrations, docs, and working vertical slices.

## Mission and nonnegotiables
- AI-first user experience: user speaks or types natural language, agent safely performs most data entry and organization; dashboard visualizes results. Manual controls remain first-class, fast, and available offline.
- Personal use first; open-source and multi-user/self-hosting capable later. No forced cloud AI, subscriptions, or Apple developer membership.
- Installable, mobile-first responsive PWA; elegant on iPhone, tablet, desktop. Do not create a native iOS app in v1.
- Bring your own model (hosted API or local OpenAI-compatible endpoint); external assistants through MCP. Existing consumer AI subscriptions are not interchangeable with API billing; explain supported paths.
- Deterministic, audited domain calculations; models interpret intent and select tools but NEVER invent authoritative nutrition values, workout records, or calculations.
- Privacy, consent, reversibility, accessibility, provenance, and cost transparency by default.
- Avoid gratuitous multi-agent complexity, microservices, and unnecessary UI clicks.

## Product scope
### MVP (implement as complete vertical slices)
1. Authentication and profiles, user units, timezone, goals, preferences, consent and data export/delete. Single-user mode and optional multi-user mode.
2. Nutrition: searchable canonical food catalog; USDA FoodData Central adapter; optional Open Food Facts adapter; exact branded food labels where verified; raw/cooked state; per-100g nutrients; serving sizes; recipe ingredients/yields; food diary; quick repeat meals; macro and available micronutrient summaries; barcode entry where data exists. Store source IDs, versions, dates, and nutrient completeness. Do not assume missing nutrient = zero. Label uncertainty.
3. Body metrics: weigh-ins, optional measurements, targets, moving-average trends and charts; distinguish observations from estimates.
4. Training: custom exercise catalog; templates, rotating schedules (including a 6-session cycle spread across 2 weeks), sessions, sets/reps/load/RIR, cardio time/distance/pace, rest timer, progression and PRs. Model bodyweight vs added/assisted weight explicitly. Preserve units and exercise variation.
5. Agent: chat input, optional voice transcription adapter, structured tool calls, preview/confirm for ambiguous or consequential writes, undo and history, batch commands, correction of prior entries, read-only queries, saved food preferences. A sample: “Log 180g cooked rice and 150g chicken, then change rice to 250g” must result in one meal with a correct updated quantity.
6. External MCP: authenticated, scoped tools for foods, meals, body metrics, workouts, progress and goals. Document example client configurations without implying any client or consumer subscription is universally compatible.
7. Dashboard: today's calories/macros, weight trend, planned workout, activity and contextual AI insights. Zero-data, offline, loading, error, and incomplete-data states.
8. Manual fallback: food and exercise search, one-tap repeat, inline edit, undo, keyboard-first quick add; no LLM required.

### Phase 2 — Proactive assistant
- Event-driven rules and scheduled checks: missed-log *questions*, goal progress, daily/weekly digest, workout reminders, suggestion inbox.
- Per-category opt-in, quiet hours, frequency caps, explain-why, snooze and disable. Never silently invent meals or change goals.
- iOS installed PWA push notifications subject to browser/device support and user permission.
- Background workers use deterministic triggers; call LLM selectively, not continuously.

### Phase 3 — Multimodal and planning
- Photos with ingredient identification and uncertainty; never claim visual estimates reveal exact grams or hidden oils.
- Label OCR with user verification, recipe URL import with provenance, pantry/grocery lists, meal plans, optional TTS/voice replies.
- Browser or local speech recognition options; typing always works.

### Phase 4 — Connected fitness
- Wearables and health sync through supported APIs or native bridge where necessary; do not claim browser PWA has direct Apple HealthKit access.
- Running programs, advanced strength analytics, sleep/recovery insights and flexible goal adaptation.
- Explicitly separate correlation from causation and health information from medical advice.

### Phase 5 — Open ecosystem
- Plugin/adapter SDK, model compatibility harness, shareable workout templates, optional data sync and encrypted backups, longitudinal AI memory with evidence, controlled experiments on routines.

## UX/design direction
Reference patterns, do not clone:
- Hevy: clean workout entry, routines, progression (https://screenrove.com/hevy).
- MacroFactor: data-dense nutrition tracking and trend exploration (https://www.marvlous.com/ios/macrofactor).
- Cronometer: nutrient detail (https://screensdesign.com/showcase/calorie-counter-cronometer).
- Apple HIG: focused hierarchy, progressive disclosure, clear feedback, accessible touch targets and reversible actions (https://developer.apple.com/design/human-interface-guidelines/design-principles).

Design an original premium-feeling system: restrained neutral surfaces, one distinctive accent, exceptional typography, subtle depth, intentional whitespace, crisp charts, accessible contrast, light/dark themes, reduced-motion support. Avoid generic neon AI gradients, excessive cards, clutter, gimmicky chatbots, and dense settings screens.

**Interaction contract**
- Persistent global command composer with keyboard, microphone (if configured), and quick actions. Input-first, not chat-screen-first.
- Home screen prioritizes 3 questions: where am I, am I on track, what next?
- One-tap repeat meals, start planned workout, log weight, undo. Inline editable entries; tap to inspect data source.
- On speech/text command, show parsed action summary, uncertainty and result. Auto-execute low-risk unambiguous additions if user has opted in; ask for clarification on meaningful ambiguity; confirmation for destructive changes and high-impact actions.
- Design a useful command inbox and activity timeline, not just a chat transcript.
- Define 5 polished screens: Today, Nutrition, Training, Progress, Assistant/Activity; settings accessible but secondary. Mobile bottom nav and desktop sidebar.
- Build Figma-like design tokens and reusable UI primitives. Use skeletons, helpful empty states, realistic seed data and storybook/component examples.
- Test user journeys against click counts and completion time: common logging actions should require fewer steps than conventional manual entry. Benchmark rather than asserting superiority.

## Architecture
- Start with modular monolith. Suggested stack: Next.js/React/TypeScript/Tailwind + accessible component primitives, Postgres + ORM/migrations, backend domain modules and REST/typed APIs, worker/cron, MCP server adapter. Select hosting/deployment based on documented trade-offs; avoid committing to vendor before requirements.
- Separate interfaces: PWA / MCP / optional AI chat -> authenticated application services -> validated domain operations -> database.
- Agent gateway: provider adapters (OpenAI-compatible APIs, hosted models, local models), capability discovery, JSON schema tool contracts, model timeouts/retries, observability and token/cost tracking. Distinct STT and optional TTS adapters.
- All AI tool actions run with authenticated user context, least-privilege scopes, rate limits, idempotency keys, transaction boundaries, and audit logs. No direct database access by agent. Treat retrieved labels/web content as untrusted.
- Domain calculations: calories from selected per-100g source × measured grams/100; preserve raw/cooked basis, serving conversion, rounding rules, recipe yield; compute macros from source records rather than fabricating. Energy from macros may differ from labels. Weight trend and training metrics calculated deterministically.
- Canonical records with source lineage and snapshots. Keep user logs stable if upstream source changes. Support user corrections and version history.
- Timezone-safe dates and workouts; offline queue and conflict resolution strategy. Secure storage of provider keys; server-side secrets, encrypted at rest where feasible. No credentials in client bundle.
- User-owned data: CSV/JSON export, delete, backup/restore, clear privacy policy and explicit opt-in for external AI data transmission.

## Model capability standard
Test models by outcomes, not parameter count:
- Tool selection, schema compliance, quantity parsing, ambiguity handling, correct correction semantics, no duplicate writes, grounded answers, permission respect, multilingual and speech-transcript tolerance.
- Publish supported / limited / experimental tiers from repeatable evaluation fixtures; separate model inference tests from STT quality.
- Include adversarial cases: cooked vs dry rice; same product different label; hidden oil; user corrections; malformed units; duplicate retry; unauthorized delete; missing micronutrients.

## Data model (initial)
users, profiles, goals, foods, food_sources, food_nutrients, recipes, recipe_ingredients, meal_entries, meal_entry_revisions, body_measurements, exercises, exercise_variants, workout_templates, workout_template_days, workout_sessions, exercise_sets, cardio_activities, agent_runs, tool_invocations, audit_events, notifications, preferences, model_connections, consent_records. Define exact keys, constraints, timestamps, indices and ownership boundaries before coding. Prefer immutable revision history for user-affecting edits.

## Definition of done
- Working locally from documented commands; one-command self-host option; no mandatory paid services.
- Full schema and migration tests, API tests, agent-tool contract tests, end-to-end tests for core flows, accessibility checks, mobile viewport testing.
- Nutritional calculation fixtures with expected values and provenance.
- Explicit error handling for no AI key, no microphone permission, unavailable food source, offline network, failed sync, missing nutrients, and failed model tool call.
- No fabricated metrics or model claims. All analytics grounded in stored records.
- Security review of auth, MCP access, data isolation, secrets and prompt injection.
- Docs: README, architecture decision records, environment sample, API/MCP reference, contributor guide, license decision, roadmap and known limitations.

## Execution instructions
1. First inspect the repository and existing conventions; don't overwrite work.
2. Produce: concise PRD, feature matrix (MVP vs phases), screen-by-screen UX spec, architecture decision records, ERD/schema, MCP tool contracts, AI compatibility test plan, implementation backlog with dependencies and acceptance criteria.
3. Surface unresolved decisions with defaults and rationale, but proceed with reversible defaults unless blocked.
4. Build the design system and a realistic interactive dashboard prototype before implementing all backend features.
5. Implement in vertical slices, each with real persistence, tests and usable UI. Do not present mocked flows as complete.
6. At each milestone report what actually runs, how to verify it, what remains, and known trade-offs.
7. Prioritize correctness and ergonomics over quantity of generated code. Treat this as a serious open-source product.

## Creative autonomy and ongoing discovery — essential instruction
This specification is a **floor, not a ceiling**. Do not interpret the enumerated features, technologies, screens, workflows, or visual references as an exhaustive list or a mandate to copy existing products.

- Act as an inventive product partner, not merely a task executor. Independently propose new capabilities, novel interaction models, and unconventional but practical approaches that could make the product substantially more useful.
- Research current design patterns, accessibility standards, open-source projects, technical capabilities, and competing fitness products when browsing is available. Distinguish verified findings from hypotheses, provide sources, and respect licensing. If browsing is unavailable, explicitly mark unverified ideas for later research.
- Explore multiple **distinct** design directions before choosing one. Include at least three concepts, their visual principles, sample key screens, interaction trade-offs, and why the recommended direction best serves an agentic-first experience. References are inspiration, not templates.
- Challenge the initial information architecture. If a command-first canvas, adaptive dashboard, ambient assistant, timeline, or another pattern works better than the specified five screens, propose and prototype it.
- Look beyond named features: proactively identify overlooked pain points, accessibility needs, edge cases, workflows, integrations, automation opportunities, and delightful shortcuts. Include a section titled **Opportunities We Didn't Ask For** in every major planning milestone.
- Maintain a **Discovery Backlog** with idea, user problem, expected value, assumptions, technical feasibility, privacy/cost implications, validation experiment, and recommended phase.
- Suggest thoughtful improvements to the architecture, stack, and sequencing where evidence supports them. Explain trade-offs and compatibility implications rather than blindly following defaults.
- Optimize for **fewer user decisions and interactions**, not maximum AI involvement. Consider anticipatory suggestions, reusable personal context, one-shot compound commands, context-aware quick actions, and progressive disclosure.
- Offer imaginative optional features, but never quietly add recurring costs, unnecessary dependencies, data sharing, destructive actions, or opaque autonomous behavior.
- Creativity must remain grounded: label speculative features, test critical assumptions, preserve data accuracy, and obtain confirmation before major irreversible architectural decisions.
- Do not stop ideating after the MVP. Revisit product opportunities and contemporary design inspiration at each phase, incorporating feedback and measured user behavior.
- When presenting work, separate **required baseline**, **recommended innovations**, and **experimental explorations** so creative expansion does not derail a dependable core.
- If a stronger solution contradicts this prompt, explicitly propose the alternative with evidence, trade-offs, migration path, and a reversible experiment. Do not treat this prompt as unquestionable.

## First task right now
Generate the full PRD and architecture, at least three original design concepts with high-fidelity mobile and desktop screen specifications, an annotated interaction flow for voice/text meal logging and workout logging, an Opportunities We Didn't Ask For section, a Discovery Backlog, and an ordered implementation backlog. Then scaffold the first working vertical slice only after reviewing those artifacts.
