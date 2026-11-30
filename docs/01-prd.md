# Cadence — Product Requirements Document (PRD)

> **Track A deliverable** · Status: **Draft v0.1 for review** · Date: 2026-11-30
> Working project name: ***Cadence*** (reversible decision; see [§3](#3-project-naming-evaluation))
> Inputs (read-only): `docs/00-master-prompt.md` (product + implementation spec), `docs/00-research-notes.md` (verified research baseline dated 2026-11-30)
> Companion: `docs/08-opportunities-and-discovery.md` (**Opportunities We Didn't Ask For**, **Discovery Backlog**, **What We Deliberately Exclude**)
> Sibling tracks: architecture/schema/MCP contracts, UX & design concepts (Track C, including Concept 2 *Chronicle*), and implementation backlog/test planning are owned by other tracks. This PRD defines *what* and *why*; it references the shared canonical tables only to anchor requirements, not to fix schema details.

---

## How to read this document

**Evidence labels** (used throughout; required by the master prompt's "distinguish verified findings from hypotheses" rule):

| Label | Meaning |
|---|---|
| **[Verified]** | Documented in `docs/00-research-notes.md` (primary web research, 2026-11-30). Prices and quotas are point-in-time and must be re-checked before any public comparison. |
| **[Hypothesis]** | A product/UX/engineering bet we intend to test. Never presented to users as fact. |
| **[Unverified]** | From general background knowledge; *not* checked during the 2026-11-30 research pass. Must be confirmed before it drives a public claim or an irreversible decision. |

**Classification labels** (master prompt: "separate required baseline, recommended innovations, and experimental explorations"):

- **Required Baseline** — needed to satisfy the master prompt's MVP or phase scope; dependable core.
- **Recommended Innovation** — not explicitly demanded, but evidence-backed and recommended; must not destabilize the core.
- **Experimental Exploration** — speculative; gated behind a validation experiment and/or a feature flag; may be dropped.

**Phases:** `MVP`, `Phase 2` (Proactive assistant), `Phase 3` (Multimodal & planning), `Phase 4` (Connected fitness), `Phase 5` (Open ecosystem).

**Requirement keywords:** MUST / SHOULD / MAY in the RFC 2119 sense.

### Contents
1. [Executive Vision](#1-executive-vision)
2. [Why Existing Apps Fail](#2-why-existing-apps-fail)
3. [Project Naming Evaluation](#3-project-naming-evaluation)
4. [Target Personas & Jobs-to-be-Done](#4-target-personas--jobs-to-be-done)
5. [Product Principles & Hard Non-Negotiables](#5-product-principles--hard-non-negotiables)
6. [Feature Matrix: MVP vs Phases 2–5](#6-feature-matrix-mvp-vs-phases-25)
7. [Measurable UX Benchmarks & Journey Targets](#7-measurable-ux-benchmarks--journey-targets)
8. [Product Success Signals (privacy-preserving)](#8-product-success-signals-privacy-preserving)
9. [Scope Boundaries & Non-Goals](#9-scope-boundaries--non-goals)
10. [Unresolved Product Decisions](#10-unresolved-product-decisions)
11. [Assumptions, Dependencies & Items to Verify](#11-assumptions-dependencies--items-to-verify)
12. [Glossary](#12-glossary)

---

## 1. Executive Vision

### 1.1 One sentence
**Cadence is a private, self-hostable instrument for eating and training: say what you did in one sentence (or tap once), and every number it shows you can be traced back to a source, a gram, and a formula.**

### 1.2 The bet
Most fitness software optimizes for *one* of three properties. Cadence's bet is that a single open-source product can hold all three at once without becoming a cluttered "everything app":

| Property | What it means in practice | Why it is hard today |
|---|---|---|
| **Unified** | Nutrition, body metrics, and training share one timeline, one identity, one export, and one context (e.g., "I trained legs today" can inform a fueling heuristic). | Users stitch together separate apps with separate subscriptions and zero shared context **[Verified]**. |
| **Honest** | Deterministic math; per-record provenance; unknown nutrients stay unknown; estimates are visibly estimates; the AI never invents authoritative values. | Crowdsourced databases are polluted **[Verified — MFP]**; adaptive coaching is often a black box **[Hypothesis — trust effect untested]**. |
| **Low-friction** | A persistent command composer ("180 g cooked rice, 150 g chicken") *and* first-class manual/offline paths that are equally fast for repeat behaviour. | Conventional logging is a multi-screen funnel per food **[Hypothesis — to be benchmarked, §7]**. |

### 1.3 What "AI-native" means here (and what it does not)
- **Means:** the model interprets intent, resolves references ("my usual rice", "same as Tuesday"), selects typed tools, and proposes a *previewable* action. Domain services do the math and the writes. Every write is audited, reversible, and idempotent.
- **Does not mean:** a chat screen as the home page, a persona that pretends to care, or AI-estimated nutrition presented as fact. The product MUST be fully usable with **no model configured** (NN-05).
- **Optimization target:** *fewer user decisions and interactions*, not maximum AI involvement (master prompt). A deterministic quick-add grammar that never calls a model is a feature, not a fallback (see OPP-13 in `08-opportunities-and-discovery.md`).

### 1.4 Where we want to be after MVP + Phase 2 (target state, not a claim)
- A lifter can replace a nutrition tracker + adaptive expenditure coach + lifting log with one self-hosted install **[Hypothesis]**.
- Daily logging of a typical day (3 meals, 1 snack, 1 weigh-in, 1 workout) takes materially fewer taps than a conventional manual flow — measured, not asserted (§7).
- A self-hoster can connect an MCP-capable external assistant to their own data with scoped OAuth 2.1 tokens and revoke it in one click.
- A user can export their entire history (with provenance) as JSON/CSV in under a minute and re-import it into a fresh instance.

### 1.5 Baseline information architecture
Baseline five primary screens (mobile bottom nav / desktop sidebar): **`Today`**, **`Nutrition`**, **`Training`**, **`Progress`**, **`Activity`**, plus secondary **`Settings`**. A persistent **global command composer** is available on every screen (input-first, not chat-screen-first).

> **Challenge noted:** Track C's Concept 2 (*Chronicle*) deliberately challenges the 5-tab silo with a single time-ordered ledger where meals, sets, weigh-ins, and agent actions live on one spine. This PRD treats the 5-tab IA as the **reversible default** and the Chronicle IA as an **Experimental Exploration** to be compared in Slice 0 usability tests (decision **D-05**). Requirements below are written to be IA-agnostic (they name capabilities, not tabs) wherever possible.

---

## 2. Why Existing Apps Fail

### 2.1 Competitive teardown

All strengths/pain points below are **[Verified]** per `docs/00-research-notes.md` §1 unless marked otherwise. Prices are approximate, point-in-time (2026-11-30), and MUST NOT be used in public marketing without re-verification.

| Product | Verified strengths | Verified pain points | What Cadence borrows (pattern, not pixels) | Where Cadence deliberately differs |
|---|---|---|---|---|
| **MyFitnessPal** | Massive crowdsourced database, strong restaurant-chain coverage, broad recognition. | Aggressive monetization (ad-heavy free tier; restricted/paywalled barcode scanning); ~US$79.99+/yr; severe database pollution (duplicates, misspellings, wrong macros) forcing users to hunt for "verified" items. | Breadth expectations: users expect *something* to come back for almost any query. | Source-tiered catalog (USDA Foundation/SR Legacy core → branded/label → OFF runtime cache → user foods) with visible provenance and completeness; no ads; barcode is a free baseline capability. |
| **MacroFactor** | Adaptive TDEE/expenditure estimation from scale weight vs. intake; weekly macro adjustments; non-punitive tone around adherence blips. | Rigid algorithmic coaching philosophy (awkward for manual micro-adjustment or intuitive cycles); no free tier (~US$72/yr); rudimentary lifting tracking. | Trend-over-noise weight display; adaptive expenditure; non-punitive tone. | "Show Your Math" open estimator (OPP-01) with inputs, formulas, and confidence visible; user can override or ignore recommendations; Hevy-grade training log in the same product. |
| **Cronometer** | Clinical-grade data integrity (USDA/NCCDB curated); 84+ micronutrients, amino acids. | Dense, clinical UI with steep learning curve for calorie/protein-only users; deeper charts and custom framing paywalled (Gold ~US$59.99/yr). | Micronutrient depth and data integrity as a north star. | Calm progressive disclosure (OPP-07): calories/protein first, micronutrient "gap radar" on demand, with completeness shown so gaps are not confused with missing data. |
| **Hevy** | Best-in-class workout entry ergonomics, clean rest timers, intuitive routines, watch support. | Blind to nutrition; social-feed framing (followers/likes) adds noise for private-diary users. | Set-entry ergonomics: "last time" inline, prefilled sets, fast confirm, rest timer. | Private-by-default (no social feed); RIR and load mode (bodyweight/added/assisted) as first-class fields; elastic N-day rotations (OPP-05); training sits next to fueling context. |
| **wger** (FOSS) | 100% free, **AGPL-3.0**, clean REST API, "Gym Mode" single-tap logging. | Sparse community food database; dated/basic UI polish. | Proof that a FOSS self-hosted fitness tool is viable; REST-first integration posture. | Premium-feeling design system; USDA-seeded canonical food core; agent + MCP surface. |
| **SparkyFitness** (source-available) | Comprehensive Docker-hosted all-in-one (nutrition, barcode, AI vision/label scanning, workouts, hydration, sleep, fasting, wearable sync). | **Non-commercial license — not OSI-approved FOSS**; high setup barrier (Docker + reverse proxy + HTTPS/SSL for mobile companion sync). | Breadth signal: self-hosters want an all-in-one. | OSI-approved license (D-02); one-command self-host with a documented HTTPS path; PWA (no native companion required in v1); scope discipline over breadth. |

### 2.2 Cross-cutting failure patterns (synthesis)

These are **analysis**, built on the verified findings above. Where a pattern extends beyond the evidence it is marked.

1. **Fragmentation tax.** Multiple apps, multiple subscriptions (~US$60–80/yr each), isolated data **[Verified]**. Consequence: no product can say "you trained legs and under-ate protein three days in a row" **[Analysis]**.
2. **Trust deficit in numbers.** Polluted crowdsourced entries **[Verified — MFP]** and algorithm-driven coaching that users cannot inspect **[Hypothesis — inspectability increases trust; research notes §5 hypothesis]**.
3. **Monetization misaligned with the user.** Ads and paywalls on basics such as barcode scanning or trend charts **[Verified — MFP, Cronometer Gold]**. An open-source, self-hosted product removes the incentive to gate basics **[Analysis]**.
4. **Silent handling of unknowns.** *How* each competitor aggregates missing micronutrient fields has **not** been verified **[Unverified]**; we do not claim competitors coerce unknown → 0. We *do* verify that FDC Branded/OFF records have missing fields **[Verified]**, so Cadence must handle them explicitly (NN-02).
5. **Raw vs cooked ambiguity.** Querying "rice" or "chicken breast" without state can miscalculate energy 2–3× **[Verified — research notes §2 data risks]**. Few flows force or remember this choice ergonomically **[Hypothesis]**.
6. **Self-host gap.** The FOSS option (wger) lacks a strong food DB and modern UX; the all-in-one option (SparkyFitness) is not OSI-licensed and is hard to set up **[Verified]**.
7. **AI hype without guardrails.** Products that "estimate calories from a photo" invite overconfidence about hidden oils and exact grams **[Analysis; master prompt mandates never claiming exact grams from images]**.

### 2.3 Verified vs hypothesis register (claims this PRD relies on)

| # | Claim | Status | Source | Used for |
|---|---|---|---|---|
| R1 | Users stitch together 2–3 apps with separate subscriptions and siloed data | Verified | Research notes §1 | Unified-ledger positioning |
| R2 | MFP database pollution and paywalled barcode | Verified | Research notes §1 | Source tiering; free barcode |
| R3 | MacroFactor adaptive TDEE is valued; coaching rigid; weak lifting | Verified | Research notes §1 | OPP-01, training parity |
| R4 | Cronometer micronutrient depth; dense UI; paywalled charts | Verified | Research notes §1 | OPP-07 progressive disclosure |
| R5 | Hevy ergonomics are strong; no nutrition; social framing | Verified | Research notes §1 | Training UX reference; no feeds |
| R6 | wger AGPL-3.0; SparkyFitness non-OSI + setup barrier | Verified | Research notes §1 | License decision D-02; one-command self-host |
| R7 | USDA FDC CC0; OFF ODbL share-alike; quotas and User-Agent rules | Verified | Research notes §2 | Source isolation, adapters |
| R8 | iOS PWA push only when installed (16.4+); EU caveat | Verified | Research notes §3 | Phase 2 push as best-effort |
| R9 | No `BarcodeDetector` in WebKit; WASM ponyfill required | Verified | Research notes §3 | Barcode baseline |
| R10 | IndexedDB eviction on iOS | Verified | Research notes §3 | Offline queue ≠ source of truth |
| R11 | No HealthKit from browser PWAs | Verified | Research notes §3 | Phase 4 bridge requirement |
| R12 | MCP Streamable HTTP + OAuth 2.1/PKCE/RFC 9728/RFC 8707 | Verified | Research notes §4 | MCP baseline |
| R13 | Consumer chat subscriptions ≠ API keys | Verified | Research notes §4 | NN-06 honest BYOM docs |
| R14 | Time-decay EWMA / Kalman for irregular weigh-ins | Verified (method) | Research notes §5 | Trend engine |
| R15 | Unified NL command + manual parity reduces taps and seconds | **Hypothesis** | Research notes §1 hypotheses | §7 benchmarks |
| R16 | No social feed → calmer, higher-trust instrument | **Hypothesis** | Research notes §1 hypotheses | Exclusions list |
| R17 | "Show Your Math" + confidence bands reduce diet-panic | **Hypothesis** | Research notes §5 hypotheses | OPP-01, OPP-04 |
| R18 | Name collisions for *Cadence* and alternatives | **Unverified** | General knowledge | §3; clearance search required |

---

## 3. Project Naming Evaluation

**Status:** reversible decision **D-01**. *Cadence* remains the working codename. Code MUST NOT hard-code the brand outside a single configuration constant / i18n string table, and package scopes SHOULD use a neutral internal namespace until clearance is complete.

> ⚠️ **No trademark, domain, GitHub-org, npm-scope, or app-store clearance search was performed in this pass.** All collision notes below are **[Unverified]** preliminary observations from general knowledge and must be confirmed (USPTO and EUIPO searches in Nice classes 9, 42, and 44 at minimum; GitHub/npm/PyPI/Docker Hub namespace checks; domain availability; common-law web search) before any public announcement.

### 3.1 Candidates

| Name | Meaning / fit | Strengths | Risks & collision notes (preliminary, **[Unverified]**) | OSS positioning |
|---|---|---|---|---|
| **Cadence** (working) | Rhythm; repeated cycles; steady pace. Fits rotating training cycles and daily logging rhythm. | Warm, short, easy to say; fits a calm "habit rhythm" brand. | (1) **Cadence Design Systems** is a large, long-established software company — significant confusion risk in software classes. (2) **In-product semantic collision:** "cadence" is a standard running metric (steps/min); Phase 4 running analytics will literally display a field named *cadence*. (3) Crowded app namespace (many products use the word). | Weak distinctiveness for a GitHub org / npm scope; likely needs a qualifier (e.g., "Cadence Fitness"), which dilutes it. |
| **Tidemark** | The line a tide leaves: the *trend* that remains after waves of noise. Maps directly to the product's core idea (trend over daily scale noise; Chronicle timeline). | Distinctive metaphor; calm tone; supports a strong visual identity (a single drawn line); no in-product metric collision. | A former enterprise planning software brand named *Tidemark* existed (acquired; current status unknown) — check for live registrations in class 9/42. Two syllables, easy internationally. | Good GitHub/CLI ergonomics (`tidemark`); evokes "honest long-term record". |
| **Plumb** | "Plumb" = exactly true, as a plumb line; "to plumb" = to examine deeply. Encodes the *Show Your Math* and provenance principles. | Very short; strong integrity connotation; good CLI name (`plumb`). | Ambiguity with "plumbing" (also a positive engineering connotation for a self-host audience); unknown existing software marks; short words are often taken as domains/orgs. | Appeals to the technical/self-host community; positions the product as a precision instrument. |
| **Sinew** | Connective tissue — the thing that joins muscle to bone; metaphor for joining nutrition, body, and training into one ledger. | Body-native, memorable, distinct from generic "fit/track" names; strong story for the unified-ledger thesis. | Slightly visceral for some audiences; unknown existing marks in fitness apps; spelling is unambiguous. | Distinctive org/package name; fits a "connected, not bloated" positioning. |

*Honorable mention (not shortlisted):* **Repast** (meal + "rep") — clever dual meaning, but there is a well-known open-source agent-based-modelling toolkit of the same name **[Unverified]**, which creates OSS namespace confusion.

### 3.2 Preliminary scoring (1 = poor, 5 = strong; trademark/namespace columns are placeholders until clearance)

| Criterion | Cadence | Tidemark | Plumb | Sinew |
|---|---|---|---|---|
| Meaning fit (unified, honest, calm) | 4 | 5 | 4 | 4 |
| Distinctiveness | 2 | 4 | 3 | 4 |
| In-product ambiguity (lower risk = higher score) | 2 | 5 | 4 | 5 |
| Trademark risk (prelim, unverified) | 1 | 3 | 3 | 3 |
| OSS namespace availability (prelim, unverified) | 2 | 3 | 2 | 3 |
| Pronunciation / i18n | 5 | 4 | 4 | 4 |
| **Total (of 30)** | **16** | **24** | **20** | **23** |

### 3.3 Recommendation (reversible)
1. **Keep *Cadence* as the internal codename through Slice 0** — renaming costs nothing while the brand lives in one constant.
2. **Do not ship 1.0 publicly as bare "Cadence"** unless clearance unexpectedly comes back clean, because of the major software-mark holder and the in-product running-metric collision.
3. **Preferred public name, pending clearance: *Tidemark*; runner-up: *Sinew*; third: *Plumb*.**
4. **Decision gate:** before the first of (a) public repository announcement, (b) domain purchase, (c) publishing any npm/Docker package under a brand scope. This gate requires explicit owner confirmation (brand choice is effectively irreversible once communities form).

---

## 4. Target Personas & Jobs-to-be-Done

Personas are archetypes for design decisions, not market sizing. Names are illustrative.

### P1 — "Lifter-Tracker" (Rin) · *primary*
- **Context:** trains 4–6×/week on a rotating program (e.g., 6 sessions across 2 weeks), runs a cut or lean bulk twice a year. Today uses a lifting log + a separate adaptive nutrition app.
- **Pain:** double entry, two subscriptions, the nutrition app's lifting features are weak and the lifting app is blind to food; a missed Monday breaks the calendar-bound program.
- **Jobs-to-be-Done:**
  - *When* I'm between sets, *I want to* confirm the planned set in one tap and tag RIR, *so I can* keep rest periods honest and progression data clean.
  - *When* my weekly weight trend stalls, *I want to* see my estimated expenditure *with the math*, *so I can* decide myself whether to adjust intake.
  - *When* I skip a day, *I want* my rotation to simply shift to the next due session, *so I don't* have to rebuild the plan or feel behind.
- **Must-haves:** RIR, load modes (bodyweight/added/assisted), PRs, rest timer, rotating cycles, protein-first nutrition view, weight trend.

### P2 — "Nutrient-Conscious Everyday" (Sam) · *primary*
- **Context:** not a gym-goer necessarily; wants calories and protein to be easy, and occasionally checks iron, B12, fibre (e.g., vegetarian diet). Eats a lot of home-cooked food and repeats meals.
- **Pain:** clinical UIs overwhelm; crowdsourced entries are untrustworthy; home-cooked recipes are tedious and wrong because cooked vs raw weights are confusing.
- **JTBD:**
  - *When* I cook a pot of chili, *I want to* weigh the pot once and log portions by weight, *so I can* get accurate numbers without re-entering the recipe.
  - *When* I eat the same breakfast most days, *I want* it one tap away at breakfast time, *so* logging doesn't feel like work.
  - *When* I'm curious about micronutrients, *I want* to see which nutrients are low *and* which are simply unknown, *so I don't* chase false deficits.
- **Must-haves:** fast repeat, recipe yields, calm progressive disclosure, data provenance on tap, kJ/kcal choice.

### P3 — "Self-Hoster / MCP Power User" (Alex) · *primary for open-source adoption*
- **Context:** runs a homelab (Docker), cares about owning data, uses an MCP-capable desktop assistant, may connect a local OpenAI-compatible model.
- **Pain:** SaaS lock-in, opaque data handling, apps that "support AI" only via the vendor's paid cloud; hard self-host setups.
- **JTBD:**
  - *When* I'm working in my desktop assistant, *I want to* ask "what did I eat this week and how's my squat trending?" via MCP with read-only scope, *so I can* reason about my data where I already work.
  - *When* I set up the app, *I want* one command and a clear HTTPS story, *so* the iPhone PWA can install and sync.
  - *When* I connect a model, *I want* to know exactly what data leaves my server and what it costs, *so I can* choose local vs hosted.
- **Must-haves:** docker compose, OAuth 2.1 MCP, scoped tokens + revocation, BYOM gateway with cost meter, full export, API docs.

### P4 — "Irregular Logger" (Jordan) · *secondary*
- **Context:** busy caregiver/shift worker; logs in bursts, often forgets lunch, travels across timezones occasionally.
- **Pain:** streak-shaming, guilt notifications, and adaptive algorithms that are corrupted by half-logged days.
- **JTBD:**
  - *When* I forgot to log half a day, *I want to* mark the day as "partial" or log a rough range, *so* my trends stay honest without me pretending to precision.
  - *When* I come back after two weeks off, *I want* the app to welcome me back without a wall of red, *so I* actually return.
- **Must-haves:** day completeness markers (OPP-16), adherence bands (OPP-04), timezone-safe days, non-punitive copy, gentle opt-in reminders (Phase 2).

### P5 — "AI-Skeptic, Manual-First" (Morgan) · *guardrail persona*
- **Context:** wants a great tracker; does not want any data sent to an AI provider; may never configure a model.
- **Pain:** "AI apps" that degrade or nag without AI.
- **JTBD:** *When* I log food or sets, *I want* keyboard-fast manual entry and repeat, offline, *so* the product is excellent without AI.
- **Why this persona exists:** it enforces NN-05 (manual/offline parity) and keeps AI an amplifier, not a crutch.

### Anti-personas (explicitly not designed for in v1)
- Clinical or medical use (insulin dosing, eating-disorder treatment, prescribed diets requiring a regulated medical device). The product provides health information, not medical advice (NN-12).
- Influencer/social-competition use cases (public leaderboards, follower feeds).
- Enterprise gym/coach SaaS management (possible later via Phase 5 sharing, not a v1 target).

### 4.1 Persona × capability priority

| Capability cluster | P1 Lifter | P2 Nutrient | P3 Self-host | P4 Irregular | P5 Manual |
|---|---|---|---|---|---|
| Fast manual logging + repeat | High | **Critical** | Medium | High | **Critical** |
| Command composer (NL) | High | High | High | High | — (off) |
| Training log (RIR, load modes, rotations) | **Critical** | Low | Medium | Low | Medium |
| Recipe yields / cooked weights | Medium | **Critical** | Medium | Medium | High |
| Micronutrients with completeness | Low | **Critical** | Medium | Low | Medium |
| Weight trend + adaptive TDEE | **Critical** | Medium | Medium | High | Medium |
| MCP / BYOM / export | Medium | Low | **Critical** | Low | High (export) |
| Non-punitive tone / partial days | Medium | Medium | Low | **Critical** | Medium |

---

## 5. Product Principles & Hard Non-Negotiables

### 5.1 Hard Non-Negotiables (release-blocking)

Any violation is a release blocker for the phase in which the affected capability ships.

| ID | Non-negotiable | Concrete requirement | How it is verified |
|---|---|---|---|
| **NN-01** | **Deterministic math** | All persisted or displayed nutrition totals, recipe yields, unit conversions, weight trends, TDEE estimates, e1RM/PRs, and progression suggestions are computed by pure, versioned domain functions. Models MAY parse intent and choose tools; models MUST NOT supply authoritative numbers (nutrient values, grams derived from photos, workout records, calculations). Energy computed from macros MAY differ from label energy; both are shown when they diverge beyond a documented threshold (D-07). | Calculation fixtures with expected values and provenance; property tests (e.g., sum of items = meal total); contract tests asserting tool inputs cannot carry nutrient values. Calculation function version stored with derived records where relevant. |
| **NN-02** | **`NULL` unknown ≠ `0`** | Missing nutrient values remain `NULL` in `food_nutrients`; aggregates report *known sum* plus *coverage* (e.g., "Iron ≥ 6.1 mg · data for 3 of 5 items"). Completeness percentages are stored per food and computed per day. UI never renders an unknown as "0". | Schema constraint (nullable, no default 0); aggregation fixtures with mixed-null inputs; UI snapshot tests for "unknown" rendering; adversarial eval case "missing micronutrients". |
| **NN-03** | **Raw / cooked / dry preservation** | Preparation state (e.g., raw, cooked, dry, drained) is a first-class attribute of a food and of each logged item. The system MUST NOT silently substitute one state for another; conversions use source-documented yield factors or a user-weighed recipe yield (OPP-03). Ambiguous state → clarification (agent) or explicit selector (manual). | Fixtures: "180 g cooked rice" ≠ "180 g dry rice"; agent eval adversarial case "cooked vs dry rice"; UI requires state where the food has multiple states. |
| **NN-04** | **Provenance & immutable revisions** | Every food carries `food_sources` lineage (source, source ID, dataset/version, fetched-at, license). Logged items snapshot the nutrient basis used at log time, so upstream changes never silently alter history. User-affecting edits append to `meal_entry_revisions` (and equivalent revision/audit trails for other records); `audit_events` records actor (user, agent run, MCP client), tool, and before/after. "Tap to inspect source" is available on any number. | Migration/schema tests; fixture: upstream source update leaves past diary totals unchanged; audit coverage test for every write path. |
| **NN-05** | **Manual & offline parity without AI** | Every agent/MCP write capability has a manual UI path. Search, log, repeat, edit, undo, workouts, weigh-ins work with **no model configured** and **offline** (queued writes with `sync_idempotency_keys`). IndexedDB is a write-ahead queue + read cache, never the sole source of truth **[Verified constraint — iOS eviction]**. | E2E suite runs with AI disabled; offline E2E (airplane mode) for log → reconnect → sync with no duplicates; parity checklist mapping each tool to a UI path. |
| **NN-06** | **Honest BYOM vs consumer AI subscription docs** | Docs and in-app copy state plainly: consumer chat subscriptions do not provide API keys for Cadence's internal agent gateway; supported paths are (a) hosted API keys, (b) local OpenAI-compatible endpoints, (c) external MCP-capable assistants connecting *into* Cadence where that client supports it. No client is described as universally compatible. Model support is published as tiers (supported/limited/experimental) from repeatable eval fixtures. | Docs review checklist; compatibility matrix generated from the eval harness; no tier claims without fixture results. |
| **NN-07** | **Zero mandatory paid or cloud dependencies** | A fresh self-host runs end-to-end (auth, nutrition with seeded USDA core, training, body metrics, dashboard, MCP) with no paid service, no external AI, and no required third-party cloud. FDC API key (free) and OFF are optional enrichments. Push, STT, TTS, wearables are optional adapters. | "Air-gapped smoke test" CI job: start stack with networking to external hosts blocked; core E2E passes. |
| **NN-08** | **Privacy, consent & exportability** | Explicit opt-in (`consent_records`) before any data is sent to an external AI provider, STT service, or external food API; per-connection disclosure of what fields are sent. No telemetry by default. Full JSON + CSV export with schema version and provenance; account delete with documented semantics; backup/restore documented and tested. Secrets (provider keys) are server-side only, encrypted at rest where feasible, never in the client bundle. | Export/import round-trip test; delete test verifying PII removal; bundle scan for secrets; consent gate tests on adapters. |
| **NN-09** | **Reversibility & safe writes** | Undo for every user-facing write; preview/confirm for ambiguous or consequential writes; confirmation for destructive/high-impact actions (risk tiers §5.3); idempotency keys on all writes (agent, MCP, offline sync) so retries never duplicate. | Contract tests: duplicate retry → single write; unauthorized delete → refused; undo restores prior revision. |
| **NN-10** | **Agent least privilege & untrusted content** | Agents act only through authenticated application services with the user's context and scoped permissions; no direct DB access; rate limits; transaction boundaries. Retrieved labels, OFF text, recipe pages, and OCR output are treated as untrusted data (sanitized; never executed as instructions). | Security review; prompt-injection fixtures (e.g., ingredient text containing instructions); scope-enforcement tests for MCP tokens. |
| **NN-11** | **Observations vs estimates** | The UI and data model distinguish *observed* values (a weigh-in, a logged set, a label value) from *estimated/derived* values (trend weight, TDEE, e1RM, photo-based ranges, yield-converted values). Estimates carry method and, where meaningful, uncertainty. | UI review checklist; schema fields/flags for derivation method; fixtures for confidence bands. |
| **NN-12** | **Health information ≠ medical advice** | Copy, insights, and agent answers avoid diagnosis and treatment advice; aggressive targets trigger a non-judgmental caution; correlation is never presented as causation (Phase 4 correlation ledger). | Content guidelines; agent eval fixtures for medical-advice refusal/redirect; copy review. |
| **NN-13** | **Accessibility** | WCAG 2.2 AA target: contrast, focus order, screen-reader labels for numeric data and charts (with tabular alternatives), touch targets, reduced-motion support, light/dark themes. Voice is never the only input. | Automated a11y checks in CI + manual screen-reader passes on core flows; mobile viewport tests. |

### 5.2 Product principles (judgment guides, not gates)

1. **Fewer decisions beat more AI.** Prefer remembering ("my usual rice") and pre-filling ("last time: 3×8 @ 80 kg") over asking. Ask only when ambiguity is *meaningful* (it changes a number by more than a documented tolerance or the action is destructive).
2. **A calm instrument, not a slot machine.** No streak shaming, no guilt notifications, no social comparison. Missing a day is data, not failure (see exclusions in `08-opportunities-and-discovery.md`).
3. **Show your math.** Any number can be tapped to reveal its inputs, source, formula, and version. If we can't explain a number, we don't show it.
4. **Time is the spine.** Everything is a timestamped event in the user's timezone; meal slots and screens are *views* over that timeline (keeps the Chronicle IA option open).
5. **Personal context belongs to the user.** Aliases, staples, and preferences the agent "remembers" are visible, editable, and deletable records — never hidden model memory.
6. **Progressive disclosure.** Calories/protein and today's plan first; micronutrients, source details, and analytics one deliberate step away.
7. **Explicit beats clever.** When in doubt, preview. Auto-execution is opt-in and limited to low-risk, unambiguous additions.
8. **Boring, durable technology.** Modular monolith (Next.js App Router + React + TypeScript strict + Tailwind + Base UI/Radix; PostgreSQL 16 + Drizzle ORM; pg-boss workers; `@modelcontextprotocol/sdk` over Streamable HTTP with OAuth 2.1, plus stdio). No microservices or gratuitous multi-agent orchestration (final stack decisions live in the architecture track's ADRs).
9. **Cost transparency.** Every model call shows provider, tokens, and estimated cost; budgets and caps are user-set.
10. **Open by construction.** Documented API and MCP contracts, export formats, and adapter interfaces so the community can extend without forking.

### 5.3 Agent action risk tiers (applies to in-app agent and external MCP)

| Tier | Examples | Default policy |
|---|---|---|
| **R0 — Read-only** | "What's my protein today?", "Show squat trend" | Execute; answer grounded in stored records with record references; never fabricate. |
| **R1 — Low-risk additive, unambiguous** | "Log 150 g Greek yogurt (plain, 2%)" when a single high-confidence match and state exist | Preview by default; **auto-execute only if user opted in** (D-04); always show result + one-tap undo. |
| **R2 — Ambiguous or editing** | "Log rice" (state/quantity unknown); "change rice to 250 g"; "same lunch as Tuesday" with two candidates; removing an unsaved set in an open workout | Clarify meaningful ambiguity (raw/cooked, quantity, which entry); edits show a before/after diff and create revisions. Single-step `meals_undo` of the latest revision remains R1/reversible. |
| **R3 — Destructive or high-impact** | Delete committed meal entries or completed workout sessions (`delete_entry`), bulk edits, change goals/targets, revoke tokens, data export to a third party, account deletion | Explicit in-app UI confirmation (`status='proposal_created'` + Inbox proposal when requested via agent/MCP); never auto-executed or silently mutated. |

---

## 6. Feature Matrix: MVP vs Phases 2–5

Every capability is tagged with **Phase** and **Classification**. IDs are stable for cross-referencing by the implementation backlog. `OPP-NN` / `DB-NN` refer to entries in `docs/08-opportunities-and-discovery.md`. Canonical tables are listed where they anchor the requirement (schema specifics belong to the architecture track).

### 6.1 MVP Pillar 1 — Identity, profiles, goals, consent, data ownership

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-ID-01 | Single-user mode: first-run owner bootstrap with no email server required | MVP | Required Baseline | `users`, `profiles` |
| F-ID-02 | Optional multi-user mode with strict per-user data isolation (service-layer ownership checks; DB-level defense-in-depth per architecture ADR) | MVP | Required Baseline | all user-owned tables carry owner FK |
| F-ID-03 | Local credential auth (strong password hashing) with secure http-only sessions; admin invite/disable in multi-user mode | MVP | Required Baseline | `users` |
| F-ID-04 | Passkeys (WebAuthn) as an additional sign-in method | Phase 2 | Recommended Innovation | DB-24 |
| F-ID-05 | Profile: per-dimension units (mass, energy kcal/kJ, distance, length, volume), IANA timezone, optional DOB/sex/height with "why we ask" explanation | MVP | Required Baseline | `profiles`, `preferences` |
| F-ID-06 | Goals with effective-dated versions: energy/macro targets, weight target and rate, training frequency; never silently changed | MVP | Required Baseline | `goals` |
| F-ID-07 | Preferences: auto-execute opt-in, rounding/display, week start, day-rollover hour, meal-slot labels | MVP | Required Baseline | `preferences` |
| F-ID-08 | Consent records for external AI, STT, external food APIs, push; per-connection data disclosure | MVP | Required Baseline | `consent_records`, `model_connections` |
| F-ID-09 | Full JSON + CSV export bundle with schema version, provenance, and revision history | MVP | Required Baseline | all user tables |
| F-ID-10 | Account and data deletion with confirmation, documented grace window, audit entry | MVP | Required Baseline | `audit_events` |
| F-ID-11 | Backup/restore: documented database backup + in-app import of own export bundle into a fresh instance | MVP | Required Baseline | — |
| F-ID-12 | Passphrase-encrypted portable export bundle | Phase 2 | Recommended Innovation | OPP-10 / DB-10 |
| F-ID-13 | Travel-safe day boundaries: entries store UTC instant + IANA zone; configurable day-rollover hour for night owls | MVP | Recommended Innovation | DB-25 |
| F-ID-14 | "Calm numbers" mode: hide calorie numbers, emphasize consistency/protein/plants (ED-sensitivity) | Phase 2 | Recommended Innovation | DB-18 |

### 6.2 MVP Pillar 2 — Nutrition

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-NUT-01 | Canonical food catalog with fast search (full-text + fuzzy), source-tier ranking, and dedup-aware results | MVP | Required Baseline | `foods`, `food_sources` |
| F-NUT-02 | USDA FDC adapter: seeded Foundation + SR Legacy core (CC0); on-demand Branded lookup with optional free API key; quota-aware, batch endpoint, 429 backoff | MVP | Required Baseline | `food_sources` (dataset, version, fetched-at) |
| F-NUT-03 | Optional Open Food Facts adapter: runtime per-instance cache, mandatory custom User-Agent, throttled, ODbL attribution and license isolation (never bundled/redistributed in merged form) | MVP | Required Baseline | `food_sources` (license field) |
| F-NUT-04 | Exact branded label entries with verification status (unverified / user-verified / source-verified) | MVP | Required Baseline | `foods`, `food_sources` |
| F-NUT-05 | Preparation state (raw/cooked/dry/drained, etc.) as first-class attribute; no silent substitution; documented yield conversions | MVP | Required Baseline | NN-03 |
| F-NUT-06 | Per-100 g nutrient storage; nullable values; per-food completeness percentage | MVP | Required Baseline | `food_nutrients`; NN-02 |
| F-NUT-07 | Serving sizes / portions with gram weights and source (label, USDA portion, user-defined) | MVP | Required Baseline | `food_portions` |
| F-NUT-08 | Recipes: ingredients, total raw weight, cooked yield weight, servings; log by serving or by grams of finished dish (moisture-loss cooked-yield math) | MVP | Required Baseline | `recipes`, `recipe_ingredients` |
| F-NUT-09 | Batch-pot inventory ledger (weigh pot once; portions deplete remaining leftover weight) | Phase 2 | Recommended Innovation | OPP-03 / DB-03 (extension) |
| F-NUT-10 | Food diary: timestamped meal entries with items; meal slots as derived/editable labels | MVP | Required Baseline | `meal_entries`, `meal_entry_items` |
| F-NUT-11 | Nutrient snapshot at log time; diary history stable under upstream source changes | MVP | Required Baseline | `meal_entry_items` snapshot; NN-04 |
| F-NUT-12 | Immutable revision history for meal edits (quantity, food, time) with undo | MVP | Required Baseline | `meal_entry_revisions` |
| F-NUT-13 | Quick repeat: copy previous meal/day, saved meals, recent foods | MVP | Required Baseline | `meal_entries` |
| F-NUT-14 | Time-of-day staple chips & 1-tap meal templates (deterministic frequency × time-window ranking) | MVP | Recommended Innovation | OPP-08 / DB-08 |
| F-NUT-15 | Macro summary (energy, protein, carbs, fat, fibre) + available micronutrient summaries with coverage labels | MVP | Required Baseline | NN-02 |
| F-NUT-16 | Energy display policy: label energy vs macro-derived (Atwater) energy, discrepancy flag beyond threshold | MVP | Required Baseline | D-07 |
| F-NUT-17 | Barcode entry: camera scan via WASM decoder in a Web Worker (no `BarcodeDetector` on WebKit), ROI crop, throttled frames, stream teardown on background; manual numeric fallback | MVP | Required Baseline | research notes §3 |
| F-NUT-18 | Custom/user foods and user corrections with version history; "report problem" on any food | MVP | Required Baseline | `foods`, `food_sources` (user source) |
| F-NUT-19 | Saved food preferences & personal aliases ("my protein scoop", "my usual rice") — visible, editable, deletable | MVP | Required Baseline | `user_food_aliases`; OPP-02 / DB-02 (graph extension) |
| F-NUT-20 | Uncertainty and source-quality labels on foods and totals (tier badge, completeness, verification) | MVP | Required Baseline | — |
| F-NUT-21 | Cumulative ("tare-free") kitchen-scale mode: enter running scale readings, system computes per-item deltas | Phase 2 | Recommended Innovation | OPP-14 / DB-14 |
| F-NUT-22 | Day completeness marker (complete / partial / skipped / unlogged) feeding analytics honestly | MVP | Recommended Innovation | OPP-16 / DB-16 |
| F-NUT-23 | Micronutrient gap radar with calm progressive disclosure (rolling 7/28-day vs reference intakes, coverage-aware) | Phase 2 | Recommended Innovation | OPP-07 / DB-07 |
| F-NUT-24 | Adherence bands & uncertainty ranges for dining out/travel ("600–900 kcal, protein ~35–50 g") | Phase 2 | Recommended Innovation | OPP-04 / DB-04 |
| F-NUT-25 | Supplement stack as a recurring 1-tap staple (supplements modelled as foods with nutrients) | Phase 2 | Recommended Innovation | DB-26 |
| F-NUT-26 | Importers for competitor exports (CSV/JSON where formats are documented) | Phase 2 | Recommended Innovation | DB-17 |
| F-NUT-27 | Hydration logging as a lightweight quick action | Phase 2 | Recommended Innovation | DB-27 |

### 6.3 MVP Pillar 3 — Body metrics

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-BODY-01 | Weigh-ins with timestamp, unit-as-entered, source (manual/import), note | MVP | Required Baseline | `body_measurements` |
| F-BODY-02 | Optional measurements (waist, hips, chest, arm, thigh, body-fat % with method) | MVP | Required Baseline | `body_measurements` |
| F-BODY-03 | Targets (weight, rate, measurement goals) | MVP | Required Baseline | `goals` |
| F-BODY-04 | Moving-average trend (time-decay EWMA robust to irregular weigh-ins) and charts with raw points | MVP | Required Baseline | NN-01, NN-11 |
| F-BODY-05 | Kalman trend with confidence band that widens with sparse data | MVP | Recommended Innovation | research notes §5; D-08 |
| F-BODY-06 | Observation vs estimate distinction in UI, exports, and agent answers | MVP | Required Baseline | NN-11 |
| F-BODY-07 | "Show Your Math" adaptive TDEE engine (cold start from equation, blends to observed; guards low-completeness days via `diary_days`) | MVP | Recommended Innovation | OPP-01 / DB-01 (Slice 3) |
| F-BODY-08 | Weekly check-in ritual: calm review of trend, intake, training, with optional user-approved target change | Phase 2 | Recommended Innovation | DB-28 |
| F-BODY-09 | Private progress photos (local storage, never sent to AI without explicit per-photo consent) | Phase 3 | Recommended Innovation | — |
| F-BODY-10 | Cycle-aware weight annotations (sensitive-data consent, local-only analytics) | Phase 4 | Experimental Exploration | DB-23 |

### 6.4 MVP Pillar 4 — Training

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-TRN-01 | Custom exercise catalog with variants (equipment, grip, stance, angle, unilateral) | MVP | Required Baseline | `exercises`, `exercise_variants` |
| F-TRN-02 | Original, license-clean seed exercise library (authored in-repo) | MVP | Required Baseline | D-13 |
| F-TRN-03 | Workout templates with ordered days, exercises, target sets/reps/load/RIR | MVP | Required Baseline | `workout_templates`, `workout_template_days` |
| F-TRN-04 | Rotating schedules not bound to weekdays, including a 6-session cycle spread across 2 weeks | MVP | Required Baseline | `workout_template_days` (sequence) |
| F-TRN-05 | Elastic N-day cycles: "next due session" drifts cleanly after missed days; no punishment, no rebuild | MVP | Recommended Innovation | OPP-05 / DB-05 |
| F-TRN-06 | Sessions: start planned workout in one tap; log sets/reps/load/RIR; set types (warm-up, working, drop, AMRAP, failure) | MVP | Required Baseline | `workout_sessions`, `exercise_sets` |
| F-TRN-07 | Load modes modelled explicitly: bodyweight, bodyweight + added, assisted (negative), external load; bodyweight snapshot for effective-load math | MVP | Required Baseline | `exercise_sets` |
| F-TRN-08 | Units preserved as entered per set (kg/lb), with deterministic conversion for display | MVP | Required Baseline | NN-01 |
| F-TRN-09 | Cardio: modality, time, distance, pace/speed, optional HR avg; manual entry | MVP | Required Baseline | `cardio_activities` |
| F-TRN-10 | Rest timer based on wall-clock timestamps (survives backgrounding), configurable per exercise | MVP | Required Baseline | — |
| F-TRN-11 | "Last time" inline and prefilled targets from previous performance | MVP | Required Baseline | — |
| F-TRN-12 | Deterministic progression suggestions (e.g., double progression, RIR-based load nudges) — suggestions only, user confirms | MVP | Required Baseline | NN-01 |
| F-TRN-13 | PRs: e1RM (formula shown), rep PRs at load, best volume; recomputed deterministically on edit | MVP | Required Baseline | D-14 |
| F-TRN-14 | Smart plate-loading & warm-up ramp calculator (user's available plates/bar, kg/lb) | Phase 2 | Recommended Innovation | OPP-06 / DB-06 |
| F-TRN-15 | Gym-floor mode: large targets, one-handed reach, glanceable timer, wake-lock where supported | MVP | Recommended Innovation | OPP-15 / DB-15 |
| F-TRN-16 | Supersets/circuits grouping | Phase 2 | Required Baseline | — |
| F-TRN-17 | Deload & fatigue nudges from RIR drift and performance trend (suggestion inbox only) | Phase 4 | Recommended Innovation | DB-21 |
| F-TRN-18 | Running programs (structured plans, intervals) | Phase 4 | Required Baseline | master prompt Phase 4 |
| F-TRN-19 | Advanced strength analytics (per-muscle volume, e1RM trends, intensity distribution) | Phase 4 | Required Baseline | master prompt Phase 4 |
| F-TRN-20 | Hands-free voice gym logging ("same again, RIR 2") | Phase 3 | Experimental Exploration | DB-20 |

### 6.5 MVP Pillar 5 — Agent (in-app)

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-AGT-01 | Persistent global command composer on every screen (text, quick actions, keyboard shortcut) | MVP | Required Baseline | — |
| F-AGT-02 | Agent gateway: provider adapters (OpenAI-compatible hosted + local endpoints), capability discovery, timeouts/retries, token & cost tracking | MVP | Required Baseline | `model_connections`, `agent_runs` |
| F-AGT-03 | Structured tool calls with JSON-schema contracts to validated domain services (never direct DB) | MVP | Required Baseline | `tool_invocations`; NN-10 |
| F-AGT-04 | Parsed action summary with uncertainty, source candidates, and result display | MVP | Required Baseline | — |
| F-AGT-05 | Risk-tiered execution policy (R0–R3): opt-in auto-execute for R1; clarify R2; confirm R3 | MVP | Required Baseline | §5.3 |
| F-AGT-06 | Undo and history for every agent action; activity timeline (not a chat transcript) | MVP | Required Baseline | `audit_events`, `agent_runs` |
| F-AGT-07 | Batch / compound commands in one utterance producing one coherent set of writes | MVP | Required Baseline | idempotency keys |
| F-AGT-08 | Correction semantics for prior entries ("change rice to 250 g") producing revisions, not duplicates | MVP | Required Baseline | `meal_entry_revisions`; §6.10 GS-1 |
| F-AGT-09 | Grounded read-only queries citing stored records; refuses to guess absent data | MVP | Required Baseline | NN-01 |
| F-AGT-10 | Use of saved preferences/aliases in resolution ("my usual") with visible attribution | MVP | Required Baseline | `user_food_aliases` |
| F-AGT-11 | Command inbox for pending clarifications/confirmations across devices | MVP | Required Baseline | `notifications` or dedicated queue (architecture track) |
| F-AGT-12 | Optional voice: `MediaRecorder` → pluggable STT adapter (primary); browser speech as optional fallback with documented iOS caveats; typing always works | MVP | Required Baseline | research notes §3 |
| F-AGT-13 | Model capability tiers (supported/limited/experimental) from repeatable eval fixtures, incl. adversarial cases | MVP | Required Baseline | NN-06 |
| F-AGT-14 | Per-command cost & privacy meter (provider, tokens, estimated cost, fields sent) | MVP | Recommended Innovation | DB-19 |
| F-AGT-15 | Deterministic offline command grammar fast-path (no model) for quantities/foods/sets/weight | MVP | Recommended Innovation | OPP-13 / DB-13 |
| F-AGT-16 | Personal context memory graph (aliases, staples, equipment, routines as editable typed records) | Phase 2 | Recommended Innovation | OPP-02 / DB-02 |
| F-AGT-17 | Longitudinal AI memory with evidence (each memory cites source records; user-editable) | Phase 5 | Required Baseline | master prompt Phase 5 |

### 6.6 MVP Pillar 6 — External MCP

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-MCP-01 | Remote MCP over Streamable HTTP; OAuth 2.1 Authorization Code + PKCE (S256); RFC 9728 protected resource metadata; RFC 8707 resource-bound tokens; no token passthrough | MVP | Required Baseline | `mcp_oauth_clients`, `mcp_tokens` |
| F-MCP-02 | Local stdio transport (`cadence-mcp`) as a thin proxy using OAuth 2.1 loopback redirect (RFC 8252) with OS keychain token storage and zero DB credentials | MVP | Required Baseline | `mcp_tokens` |
| F-MCP-03 | Scoped tools for foods, meals, body metrics, workouts, progress, goals (read vs write scopes per domain) | MVP | Required Baseline | NN-10 |
| F-MCP-04 | Per-client consent screen (client identity + scopes), client list, one-click revocation; session bound to (user, session) | MVP | Required Baseline | research notes §4 |
| F-MCP-05 | Same risk tiers, idempotency, revisions, and audit for MCP writes as in-app agent | MVP | Required Baseline | `audit_events` |
| F-MCP-06 | Dry-run/diff semantics for MCP writes: tool returns a preview token; commit requires confirm (configurable per scope) | MVP | Recommended Innovation | DB-22 |
| F-MCP-07 | Example client configuration docs with explicit compatibility caveats | MVP | Required Baseline | NN-06 |
| F-MCP-08 | MCP resources/prompts (e.g., "today summary", "weekly review" templates) | Phase 2 | Recommended Innovation | — |

### 6.7 MVP Pillar 7 — Dashboard & screens

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-DASH-01 | `Today` answers three questions: where am I, am I on track, what next? | MVP | Required Baseline | master prompt |
| F-DASH-02 | Today's energy/macros vs targets with coverage indicators | MVP | Required Baseline | NN-02 |
| F-DASH-03 | Weight trend snapshot (trend + latest observation) | MVP | Required Baseline | NN-11 |
| F-DASH-04 | Planned workout card with one-tap start; next-due session from rotation | MVP | Required Baseline | F-TRN-04 |
| F-DASH-05 | Activity: unified timeline of entries and agent/MCP actions with undo | MVP | Required Baseline | `audit_events` |
| F-DASH-06 | Contextual insights generated by deterministic rules from stored records; optional model phrasing never adds numbers | MVP | Required Baseline | NN-01 |
| F-DASH-07 | Zero-data, offline, loading (skeleton), error, and incomplete-data states for every screen | MVP | Required Baseline | master prompt DoD |
| F-DASH-08 | `Progress`: weight, measurements, intake, training charts with tabular a11y alternatives | MVP | Required Baseline | NN-13 |
| F-DASH-09 | Design tokens, light/dark themes, reduced motion, component examples | MVP | Required Baseline | design track |
| F-DASH-10 | *Chronicle* single-timeline IA prototype for comparison against 5-tab IA | MVP | Experimental Exploration | Track C Concept 2; D-05; DB-29 |

### 6.8 MVP Pillar 8 — Manual fallback, offline, platform

| ID | Capability | Phase | Classification | Anchoring tables / notes |
|---|---|---|---|---|
| F-MAN-01 | Food and exercise search with no LLM | MVP | Required Baseline | NN-05 |
| F-MAN-02 | One-tap repeat (meal, day, workout) | MVP | Required Baseline | — |
| F-MAN-03 | Inline edit of any entry with revision history | MVP | Required Baseline | NN-04 |
| F-MAN-04 | Undo (toast + Activity) for every write | MVP | Required Baseline | NN-09 |
| F-MAN-05 | Keyboard-first quick add (desktop shortcuts, command palette, tab-through numeric entry) | MVP | Required Baseline | — |
| F-MAN-06 | Installable mobile-first PWA (manifest, service worker, offline app shell) | MVP | Required Baseline | no native iOS app in v1 |
| F-MAN-07 | Offline write queue with idempotent sync, conflict-resolution strategy, visible sync status | MVP | Required Baseline | `sync_idempotency_keys` |
| F-MAN-08 | One-command self-host (container compose: app + Postgres + worker) with HTTPS guidance | MVP | Required Baseline | NN-07 |
| F-MAN-09 | Audit log for all writes; per-user rate limits | MVP | Required Baseline | `audit_events` |
| F-MAN-10 | Locale-aware number/date formatting and externalized strings (i18n-ready) | MVP | Required Baseline | — |
| F-MAN-11 | Community translations | Phase 5 | Recommended Innovation | — |

### 6.9 Phases 2–5

#### Phase 2 — Proactive assistant

| ID | Capability | Phase | Classification | Notes |
|---|---|---|---|---|
| F-P2-01 | Event-driven rules + scheduled checks on background workers (deterministic triggers) | Phase 2 | Required Baseline | pg-boss |
| F-P2-02 | Missed-log *questions* ("Did you have lunch?") — never invented meals | Phase 2 | Required Baseline | NN-01 |
| F-P2-03 | Goal progress notices and daily/weekly digest | Phase 2 | Required Baseline | `notifications` |
| F-P2-04 | Workout reminders from rotation's next-due session | Phase 2 | Required Baseline | F-TRN-05 |
| F-P2-05 | Suggestion inbox (accept/dismiss/snooze; explain-why on every item) | Phase 2 | Required Baseline | — |
| F-P2-06 | Per-category opt-in, quiet hours, frequency caps, snooze, disable | Phase 2 | Required Baseline | `preferences` |
| F-P2-07 | Web Push for installed PWAs (iOS 16.4+ home-screen only, permission in user gesture; EU caveats) with in-app inbox fallback | Phase 2 | Required Baseline | research notes §3 |
| F-P2-08 | Selective LLM calls with per-user budgets and caps; no continuous model polling | Phase 2 | Required Baseline | cost transparency |
| F-P2-09 | Adaptive TDEE "Show Your Math" (see F-BODY-07) | Phase 2 | Recommended Innovation | OPP-01 |
| F-P2-10 | Adherence bands (see F-NUT-24) and micronutrient gap radar (see F-NUT-23) | Phase 2 | Recommended Innovation | OPP-04, OPP-07 |
| F-P2-11 | Rest-timer completion alerts via push where reliable | Phase 2 | Experimental Exploration | iOS reliability unverified |

#### Phase 3 — Multimodal & planning

| ID | Capability | Phase | Classification | Notes |
|---|---|---|---|---|
| F-P3-01 | Meal photos → ingredient identification with explicit uncertainty ranges; never claims exact grams or hidden oils; user confirms quantities | Phase 3 | Required Baseline | NN-01, NN-11 |
| F-P3-02 | Nutrition-label OCR with side-by-side user verification before save | Phase 3 | Required Baseline | NN-10 untrusted |
| F-P3-03 | Recipe URL import with provenance; parsed content treated as untrusted | Phase 3 | Required Baseline | NN-10 |
| F-P3-04 | Pantry and grocery lists | Phase 3 | Required Baseline | — |
| F-P3-05 | Smart grocery consolidation from saved meal rotation | Phase 3 | Recommended Innovation | OPP-11 / DB-11 |
| F-P3-06 | Meal plans (draft plans; logging stays an explicit act) | Phase 3 | Required Baseline | — |
| F-P3-07 | Optional TTS replies (off by default) | Phase 3 | Required Baseline | research notes §3 |
| F-P3-08 | Browser or local speech recognition options (e.g., local Whisper-class STT); typing always works | Phase 3 | Required Baseline | — |
| F-P3-09 | Meal-timing & pre-workout fueling heuristics (information, not prescriptions) | Phase 3 | Experimental Exploration | OPP-12 / DB-12 |
| F-P3-10 | Household sharing of recipes/pantry in multi-user mode (explicit per-item sharing) | Phase 3 | Recommended Innovation | DB-30 |

#### Phase 4 — Connected fitness

| ID | Capability | Phase | Classification | Notes |
|---|---|---|---|---|
| F-P4-01 | Wearable/health/scale sync via supported vendor APIs (terms verified per vendor) | Phase 4 | Required Baseline | adapters |
| F-P4-02 | Apple Health via native bridge or shortcut-based companion (PWA has no HealthKit access) | Phase 4 | Required Baseline | research notes §3 |
| F-P4-03 | Running programs (see F-TRN-18) | Phase 4 | Required Baseline | — |
| F-P4-04 | Advanced strength analytics (see F-TRN-19) | Phase 4 | Required Baseline | — |
| F-P4-05 | Sleep/recovery insights (from synced data; observation vs estimate labelled) | Phase 4 | Required Baseline | NN-11 |
| F-P4-06 | Flexible goal adaptation (always user-approved) | Phase 4 | Required Baseline | never silent |
| F-P4-07 | Unified Training+Nutrition Correlation Ledger with explicit correlation ≠ causation framing | Phase 4 | Recommended Innovation | OPP-09 / DB-09 |
| F-P4-08 | Health-information vs medical-advice guardrails for all insight surfaces | Phase 4 | Required Baseline | NN-12 |

#### Phase 5 — Open ecosystem

| ID | Capability | Phase | Classification | Notes |
|---|---|---|---|---|
| F-P5-01 | Plugin/adapter SDK (food sources, wearables, STT/TTS, model providers) | Phase 5 | Required Baseline | stable interfaces |
| F-P5-02 | Public model compatibility harness and published tier results | Phase 5 | Required Baseline | NN-06 |
| F-P5-03 | Shareable workout templates (open, versioned format) | Phase 5 | Required Baseline | — |
| F-P5-04 | Optional multi-device data sync and encrypted backups | Phase 5 | Required Baseline | OPP-10 extends |
| F-P5-05 | Longitudinal AI memory with evidence (see F-AGT-17) | Phase 5 | Required Baseline | — |
| F-P5-06 | Controlled N-of-1 experiments on routines (pre-registered, explicitly non-clinical) | Phase 5 | Required Baseline | DB-31 (design explored) |
| F-P5-07 | Time-boxed, scoped read-only share link for a coach or clinician | Phase 5 | Experimental Exploration | DB-32 |
| F-P5-08 | Consent-based upstream contribution of corrections to Open Food Facts | Phase 5 | Experimental Exploration | DB-33 |

### 6.10 MVP golden acceptance scenarios (cross-pillar)

| ID | Scenario | Must result in |
|---|---|---|
| **GS-1** | Command: "Log 180 g cooked rice and 150 g chicken, then change rice to 250 g" | Exactly **one** `meal_entries` row with **two** `meal_entry_items`; rice resolved to a *cooked* rice food (or a clarification if ambiguous — never dry); rice item quantity = 250 g; one `meal_entry_revisions` row recording 180 g → 250 g; totals recomputed deterministically from the snapshotted per-100 g basis × 250/100; `audit_events` for create + revise; retrying the same request with the same idempotency key produces no duplicates; undo restores 180 g. |
| **GS-2** | Offline: log a meal and three sets in airplane mode, reconnect | Writes appear immediately locally, sync once on reconnect, zero duplicates, server is source of truth, sync status visible. |
| **GS-3** | Food with unknown iron in a day where other foods have iron | Day iron shows known sum and coverage ("data for N of M items"); never "0 mg" for unknown. |
| **GS-4** | External MCP client with read-only scope attempts delete | Refused with a scope error; audit event recorded; nothing changed. |
| **GS-5** | No model configured | All MVP manual flows (search, log, repeat, edit, undo, workouts, weigh-in, export) pass E2E. |
| **GS-6** | Upstream USDA/OFF record changes after logging | Historical diary totals unchanged; food detail shows newer source version available. |
| **GS-7** | Rotation: user misses two days in a 6-session/2-week cycle | Next due session is the one after the last completed; no "missed" penalty state; calendar projection shifts. |
| **GS-8** | Bodyweight pull-up with +10 kg and assisted pull-up with −20 kg | Load mode stored explicitly; effective load computed from bodyweight snapshot; PRs tracked per mode/variant. |

### 6.11 Pillar coverage check

| Master-prompt MVP pillar | Covered by |
|---|---|
| 1. Auth, profiles, units, timezone, goals, preferences, consent, export/delete, single/multi-user | F-ID-01…F-ID-11, F-ID-13 |
| 2. Nutrition (catalog, FDC, OFF, branded labels, raw/cooked, per-100 g, servings, recipes, diary, repeat, macro/micro summaries, barcode, source IDs/versions/dates, completeness, unknown≠0, uncertainty labels) | F-NUT-01…F-NUT-22 |
| 3. Body metrics (weigh-ins, measurements, targets, moving-average trends/charts, observations vs estimates) | F-BODY-01…F-BODY-06 |
| 4. Training (catalog, templates, rotations incl. 6-in-2-weeks, sessions, sets/reps/load/RIR, cardio, rest timer, progression, PRs, bodyweight vs added/assisted, units, variations) | F-TRN-01…F-TRN-15 |
| 5. Agent (chat input, voice adapter, tool calls, preview/confirm, undo/history, batch, corrections, read-only queries, saved preferences, rice example) | F-AGT-01…F-AGT-15, GS-1 |
| 6. External MCP (authenticated, scoped tools, client config docs, honest compatibility) | F-MCP-01…F-MCP-07 |
| 7. Dashboard (calories/macros, weight trend, planned workout, activity, insights, zero/offline/loading/error/incomplete states) | F-DASH-01…F-DASH-09 |
| 8. Manual fallback (search, repeat, inline edit, undo, keyboard-first quick add, no LLM) | F-MAN-01…F-MAN-10 |
| Phase 2–5 master-prompt items | §6.9 (F-P2-*, F-P3-*, F-P4-*, F-P5-*), plus F-ID-04, F-TRN-16…20, F-AGT-16/17 |

---

## 7. Measurable UX Benchmarks & Journey Targets

> ### ⚠️ These are **Testable Benchmark Hypotheses**, not results.
> No measurement has been performed. The "conventional reference" columns are **analytical walkthrough estimates** of a typical manual-entry pattern (diary → slot → search → pick → serving → quantity → save), not measured counts of any named competitor. Nothing in this section may be used as a public claim of superiority. Targets are to be **verified empirically in Slice 0 (clickable prototype) and MVP usability tests**, and revised in the open if they fail.

### 7.1 Counting rules (so results are reproducible)
- **Start state:** app already open and foregrounded on `Today` (or the user's default home), signed in, network online unless the workflow says otherwise.
- **Tap / click:** any discrete pointer activation or Enter/Space key-press that triggers UI action. Scrolling and camera aiming are not taps but count toward time.
- **Keystrokes:** counted separately (text and numerals); voice counted as one "utterance".
- **End state:** the persisted result is visible on screen (confirmed row, toast, or updated total). For the agent path, end = result visible after any required confirm.
- **Time:** wall-clock from first interaction to end state; model latency is **included** for command paths and reported separately (p50/p95).
- **Success:** correct data persisted (right food, state, quantity, meal) with no correction needed. Errors are logged separately; a fast-but-wrong log is a failure.

### 7.2 Six core daily workflows

| # | Workflow | Conventional reference (walkthrough estimate) | Cadence target — manual path | Cadence target — command path | Correctness criteria |
|---|---|---|---|---|---|
| **W1** | **Single food log** — "150 g plain Greek yogurt" | ~8 taps + ~15 keystrokes; ~30–45 s (open diary, choose slot, add, search, choose among duplicates, open serving picker, choose grams, enter quantity, save) | **≤ 3 taps** + query keystrokes; **≤ 12 s** (composer → type "greek yog 150" → select top result with quantity prefilled; slot inferred by time, editable) | **≤ 2 taps** (send + confirm; **1** if R1 auto-execute opted in); **≤ 10 s** incl. model latency (p50 model ≤ 3 s target) | Correct food variant (plain, fat %), 150 g, correct slot/time |
| **W2** | **Compound meal + quantity revision** — "180 g cooked rice and 150 g chicken, then change rice to 250 g" | ~19 taps + ~30 keystrokes; ~70–100 s (two full single-log flows + find entry, open, edit quantity, save) | **≤ 9 taps** + keystrokes; **≤ 35 s** (two quick-adds with remembered "my usual rice" alias + inline quantity edit) | **≤ 4 taps** (send, resolve any raw/cooked clarification, confirm, send correction); **≤ 30 s** incl. model latency | GS-1 satisfied: one meal, two items, rice = 250 g with revision record, no duplicates |
| **W3** | **1-tap repeat meal** — "same breakfast as usual" | ~5 taps; ~15 s (open diary → meal menu → copy from date → pick date → confirm) | **1 tap** on a time-of-day staple chip (+ optional undo); **≤ 3 s** | **≤ 2 taps** ("usual breakfast" → send; confirm if not auto-execute); **≤ 8 s** | Exact item set and quantities of the referenced meal; new timestamp; source meal untouched |
| **W4** | **Barcode scan** — packaged item, 1 serving | ~6 taps; ~20–30 s (diary, add, barcode icon, aim, confirm serving, add) — assuming scanning is available without paywall | **≤ 3 taps**; **≤ 12 s** for a cached/known code; **≤ 20 s** first-time remote lookup (scan button → aim → confirm quantity → add). Manual numeric fallback ≤ 15 keystrokes | n/a (scan is the fast path); command "scan" quick action counts as the first tap | Correct product, label verification status shown, serving grams correct; unknown nutrients shown as unknown |
| **W5** | **Log 3 working sets + RIR** for a planned exercise, hitting planned numbers | ~12–15 taps; ~45–60 s active input excluding rest (per set: weight, reps, confirm; RIR often absent or an extra field) — note: dedicated lifting apps are already strong here | **≤ 6 taps**; **≤ 25 s** active input excluding rest (per set: 1 tap "done as planned" + 1 tap RIR chip; prefilled from plan/last time; rest timer auto-starts) | Optional: "3×8 at 80, RIR 2,2,1" → **≤ 2 taps**, **≤ 15 s** incl. latency (or via deterministic grammar, no model) | Load mode and unit correct; RIR per set; PR/progression recomputed; rest timer correct after backgrounding |
| **W6** | **Weight check-in** — "81.4 kg this morning" | ~4–5 taps + ~4 keystrokes; ~15 s (navigate to progress/weight, add, type, save) | **≤ 2 taps** + ~4 keystrokes; **≤ 8 s** (Today "Log weight" → numeric keypad focused with last value hint → save) | **1 tap** ("w 81.4" → send) via deterministic grammar; **≤ 6 s** | Observation stored with unit-as-entered and timestamp; trend updates; never overwrites an existing same-day reading without asking |

**Aggregate hypothesis H-UX-1:** across W1–W6, median taps on the fastest Cadence path are **≤ 50%** of the conventional reference, with **no increase in error rate**. **H-UX-2:** manual-path medians alone (no AI) achieve **≤ 70%** of reference taps — this guards NN-05 and persona P5. **H-UX-3:** for W5 the target is **parity-plus-RIR** with the best dedicated lifting UX, not superiority.

### 7.3 Measurement protocol (Slice 0 → MVP)
1. **Baseline estimation (before Slice 0):** keystroke-level model (KLM-style) walkthroughs of the conventional pattern for W1–W6, by two people independently; reconcile differences. Optionally record observational walkthroughs of competitor apps for *internal* calibration only.
2. **Slice 0 prototype test:** clickable prototype with realistic seed data; 5–8 participants spread across P1, P2, P4 (and P5 for manual-only path); think-aloud; instrumented locally (no third-party analytics).
3. **MVP usability test:** working build on real phones (installed iOS PWA + Android) and desktop; same tasks; measure taps, keystrokes, time, errors, SUS-style satisfaction, and a trust question ("Do you believe this number?").
4. **Reporting:** publish medians, p75, error counts, and failures in the repo; if a hypothesis fails, record it and the design response. Benchmarks are re-run when the affected flow changes.
5. **Pass gates for MVP release (proposed):** W1, W3, W6 manual-path targets met at median; GS-1 correctness 100% on the eval fixtures for "supported"-tier models; no workflow with error rate above the conventional reference.

---

## 8. Product Success Signals (privacy-preserving)

Cadence ships **no telemetry by default** (NN-08). Signals are computed **locally per instance** and shown to the owner in an optional "Your usage" panel; usability-study participants may opt in to export an anonymized benchmark bundle.

| Signal | Definition | Why it matters | Target direction |
|---|---|---|---|
| Logging consistency | Days per week marked *complete* or *partial* (OPP-16) | Core habit health without streak pressure | ↑ (no streak counters shown) |
| Median time-to-log | Per workflow W1–W6 from local instrumentation (opt-in) | Validates §7 hypotheses | ↓ |
| Correction rate | Revisions within 10 min of creation ÷ entries | Proxy for parsing/selection quality | ↓ |
| Agent acceptance rate | Previewed actions confirmed without edit ÷ previews | Agent usefulness | ↑ |
| Undo rate after auto-execute | Undos ÷ auto-executed R1 actions | Safety of auto-execute policy | ↓ (gate: if > threshold, auto-execute suggests reverting to preview) |
| Duplicate-write incidents | Writes with same idempotency key or detected duplicate meal items | NN-09 | **= 0** |
| No-AI completion | % of logs made without any model call | Parity health (P5) | Informational |
| Source quality mix | Share of logged grams from verified/curated sources | Data trust | ↑ |
| Self-host setup time | Time from clone to first logged meal (measured in community testing) | Adoption for P3 | ↓ |

---

## 9. Scope Boundaries & Non-Goals

**In v1 (MVP) we will not:**
- Build a native iOS/Android app (installable PWA only; master prompt).
- Claim direct Apple HealthKit access from the PWA (verified impossible) — Phase 4 bridge.
- Provide medical advice, diagnosis, clinical nutrition therapy, or eating-disorder treatment features.
- Include social feeds, public profiles, leaderboards, or follower mechanics (see exclusions in `08-opportunities-and-discovery.md`).
- Redistribute merged Open Food Facts data in bundled seed databases (ODbL isolation).
- Run microservices or multi-agent orchestration where a modular monolith and one agent loop suffice.
- Depend on any paid service, vendor cloud, or specific AI provider.
- Estimate exact grams or hidden oils from photos (Phase 3 provides *ranges* with user confirmation).
- Silently change goals, invent meals, or auto-log anything the user did not express.

---

## 10. Unresolved Product Decisions

Defaults are applied now so work can proceed; each is reversible unless marked. Items marked **⛔ confirm** require explicit owner confirmation before being made irreversible.

| ID | Decision | Reversible default (proceed with) | Alternatives considered | Rationale | Revisit trigger |
|---|---|---|---|---|---|
| **D-01** | Public project name | *Cadence* as internal codename; brand in one config constant; neutral package scopes | Tidemark (preferred if clear), Sinew, Plumb | Major software-mark collision and in-product running-"cadence" ambiguity (§3) | ⛔ confirm before public announcement / domain / package publication |
| **D-02** | License | **AGPL-3.0-or-later** for the server/app; **Apache-2.0** (or MIT) for the plugin SDK, MCP tool schemas, and export-format specs; DCO sign-off for contributions | MIT/Apache for everything (max adoption, allows closed SaaS forks); MPL-2.0 (file-level copyleft); source-available non-commercial (rejected: not OSI) | Protects the self-hosted commons from closed SaaS capture (wger precedent is AGPL-3.0) while keeping the ecosystem layer permissive | ⛔ confirm before first external contribution — relicensing becomes hard afterwards |
| **D-03** | Default tenancy | Single-user mode by default; multi-user toggle at setup | Multi-user by default | Personal use first; less auth surface for most self-hosters | Community demand for households |
| **D-04** | Agent auto-execute default | **Off** (preview everything); user may opt in to auto-execute R1 actions | On by default for R1 | Trust is earned; preview cost is one tap; undo-rate signal can later justify defaults | Undo rate data from opt-in users |
| **D-05** | Information architecture | 5 primary screens (`Today`, `Nutrition`, `Training`, `Progress`, `Activity`) + `Settings`; requirements written IA-agnostic | *Chronicle* single timeline (Track C Concept 2); command-canvas home | Familiar, low-risk baseline; Chronicle tested head-to-head in Slice 0 | Slice 0 benchmark results (§7) |
| **D-06** | Food source defaults | USDA Foundation + SR Legacy seeded locally; FDC Branded on with free key if provided; OFF **opt-in at setup** with license notice; lookup order: user foods → local cache → FDC → OFF | OFF on by default; bundle OFF dump | Keeps zero-key install working; respects ODbL isolation; reduces network/PII exposure | Barcode hit-rate data; user feedback |
| **D-07** | Energy value policy | Use the source's stated energy for a food when present; compute Atwater from macros for recipes/custom foods lacking energy; flag discrepancies beyond a documented threshold (initial candidate 10%, fixture-validated) | Always Atwater; always label | Labels are what users compare against; Atwater gives consistency; showing both is honest | Fixture outcomes; user confusion in tests |
| **D-08** | Weight-trend algorithm default | Time-decay EWMA as default trend (simple, explainable); Kalman trend + confidence band available as Recommended Innovation and becomes default if fixture tests show better behaviour on sparse data | Kalman default from day one; simple 7-day moving average | Derived data is recomputable — switching is cheap; explainability first | Fixture comparison on irregular weigh-in datasets |
| **D-09** | Day boundary & timezones | Store UTC instant + IANA zone per entry; "day" = user's local day at entry time; configurable rollover hour (default 00:00, options to 04:00) | Fixed UTC days; device-local only | Travel and night-shift correctness (P4) | Bug reports around travel |
| **D-10** | Voice input default | Off by default; when enabled, `MediaRecorder` → configured STT adapter; browser speech recognition optional with iOS caveats documented | Browser speech first | Verified WebKit audio-session issues make browser speech unreliable in installed PWAs | STT adapter availability; WebKit fixes |
| **D-11** | Telemetry | None by default; local-only signals (§8); opt-in anonymized benchmark export for studies | Opt-out telemetry | Privacy is a core promise; self-hosters expect zero phone-home | Never auto-enabled |
| **D-12** | Micronutrient reference intakes | Use publicly documented dietary reference intakes with source citation; user-adjustable targets; framed as information | Region-specific sets at launch | Keeps Phase 2 gap radar grounded; avoids medical framing | Internationalization demand |
| **D-13** | Exercise seed data | Author an original, license-clean seed library in-repo (~150 common exercises) | Import an existing open exercise DB (license compatibility must be verified **[Unverified]**) | Avoids license contamination; quality control | License review of external sets |
| **D-14** | e1RM formula | Epley by default, formula visible; user-selectable alternatives (e.g., Brzycki); RIR-adjusted variant as option | Single fixed formula | Transparency; different formulas suit different rep ranges | Strength-analytics phase |
| **D-15** | Aggressive-target safety | Hard non-bypassable policy/schema floor at `<= 800 kcal/day` (`energy_kcal > 800`); non-judgmental caution requiring acknowledgement for `801–1200 kcal/day` or targets implying rapid loss (> 1% bodyweight/week); "Calm numbers" mode available (F-ID-14) | Pure warnings with no floor; strict medical gating | Prevents extreme starvation goals while preserving agency above the hard floor | Expert review; user feedback |
| **D-16** | Unit preferences | Per-dimension units (mass, energy, distance, length, volume) rather than a single metric/imperial toggle; values stored as entered + canonical | Global toggle | Real users mix (kg in gym, lb for body, kcal vs kJ) | Usability tests |
| **D-17** | Meal slots | Entries are timestamped; slots (Breakfast/Lunch/Dinner/Snacks) are derived, renameable labels | Fixed mandatory slots | Supports Chronicle, flexible eating patterns, fasting windows | IA decision D-05 |
| **D-18** | Reference self-host target | Container compose (app + Postgres + worker) on any Linux host; hosting/vendor choice deferred to architecture ADRs | Commit to a PaaS | Master prompt: no vendor commitment before requirements | Architecture ADR |
| **D-19** | Household data sharing | No cross-user sharing in MVP; explicit per-item sharing considered in Phase 3 (F-P3-10) | Shared recipes from day one | Data-isolation correctness first | Multi-user adoption |
| **D-20** | Model tier publication | Publish tiers only for models run against the eval fixtures; unlisted = "untested", while evaluated models scoring `<60%` or failing any mandatory safety gate are marked **`"unsupported"`** (execution disabled) | Vendor-claimed capabilities | NN-06 honesty | Each release |

---

## 11. Assumptions, Dependencies & Items to Verify

### 11.1 Assumptions
- A1: Most primary users can run a container stack or use a one-click deploy; non-technical users are a later audience.
- A2: Users accept one deliberate tap of confirmation in exchange for trustworthy writes (tested via D-04 signals).
- A3: USDA Foundation + SR Legacy cover the majority of whole-food logging for US-centric users; international coverage relies on OFF and user foods **[Hypothesis]**.
- A4: OpenAI-compatible tool calling is the most broadly available interface across hosted and local models **[Hypothesis — eval harness will confirm per model]**.
- A5: Installed-PWA ergonomics on iOS are sufficient for gym use (wake lock, timers, camera) **[Hypothesis — wake-lock and background behaviour to be verified on devices]**.

### 11.2 Dependencies on other tracks
- Architecture track: final ERD keys/constraints, offline conflict strategy, auth/session design, MCP contracts and scopes, ADRs for stack and hosting.
- UX/design track (Track C): three design concepts incl. *Chronicle*; screen specs; interaction flows for voice/text meal and workout logging; benchmark prototype.
- Backlog/test track: ordered slices, acceptance criteria referencing F-* and GS-* IDs, eval fixtures for NN-01…NN-03.

### 11.3 Items to verify (not verified in this pass)
| Item | Why it matters | How to verify |
|---|---|---|
| Trademark/namespace status for Cadence, Tidemark, Sinew, Plumb | D-01 | USPTO/EUIPO searches; GitHub/npm/Docker Hub/domain checks |
| License of any third-party exercise dataset | D-13 | Read dataset license; legal review |
| Competitor export formats (for importers) | F-NUT-26 / DB-17 | Obtain sample exports; document fields |
| Competitor handling of missing micronutrients | Avoid unsupported claims (§2.2 #4) | Hands-on test; do not claim until verified |
| iOS installed-PWA wake lock, vibration, and background timer behaviour | F-TRN-10, F-TRN-15 | Device testing on current iOS |
| Current competitor pricing | Any public comparison | Re-check at time of publication |
| Wearable vendor API terms (rate limits, permitted use, self-host compatibility) | Phase 4 | Per-vendor developer terms review |

---

## 12. Glossary

| Term | Meaning |
|---|---|
| **BYOM** | Bring Your Own Model — user-supplied hosted API key or local OpenAI-compatible endpoint. |
| **Completeness / coverage** | Share of nutrient fields (per food) or items (per aggregate) with known values; unknowns are `NULL`, never 0. |
| **e1RM** | Estimated one-rep max from a submaximal set using a documented formula. |
| **EWMA** | Exponentially weighted moving average; time-decay variant handles irregular weigh-in gaps. |
| **Kalman trend** | State-space smoother tracking true weight and rate with explicit uncertainty. |
| **MCP** | Model Context Protocol; Cadence exposes an authenticated server (Streamable HTTP + OAuth 2.1, and stdio). |
| **ODbL** | Open Database License (Open Food Facts); share-alike obligations on derivative databases. |
| **RIR** | Reps in Reserve — estimated reps left before failure. |
| **TDEE** | Total Daily Energy Expenditure; estimated from intake and weight-trend change. |
| **Yield factor** | Ratio of cooked to raw weight used to convert between preparation states. |

---

### Change log
- **v0.1 (2026-11-30):** Initial Track A draft — vision, competitive analysis with evidence labels, naming evaluation, personas/JTBD, non-negotiables, complete phased feature matrix, benchmark hypotheses, decisions register.
