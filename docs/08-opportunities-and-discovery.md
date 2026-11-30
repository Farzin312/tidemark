# Cadence — Opportunities, Discovery Backlog & Deliberate Exclusions

> **Track A deliverable** · Status: **Draft v0.1** · Date: 2026-11-30 · Working name: *Cadence* (reversible; see `docs/01-prd.md` §3)
> Inputs: `docs/00-master-prompt.md`, `docs/00-research-notes.md` · Companion: `docs/01-prd.md` (feature IDs `F-*`, non-negotiables `NN-*`, decisions `D-*`, golden scenarios `GS-*`)

This document fulfils the master prompt's *Creative autonomy and ongoing discovery* requirements: an **Opportunities We Didn't Ask For** section, a living **Discovery Backlog** with every required field, and an explicit list of what we **deliberately exclude**. It is revisited at every phase boundary (§4).

**Evidence labels:** **[Verified]** = in `docs/00-research-notes.md` (2026-11-30) · **[Hypothesis]** = a bet to test · **[Unverified]** = general knowledge not checked in this pass. No competitive-superiority claim in this document is a measured result.

**ID convention:** each opportunity `OPP-NN` is catalogued as Discovery Backlog entry `DB-NN` (same number). `DB-17` onward are additional backlog ideas. Feature IDs (`F-*`) refer to the PRD feature matrix.

### Contents
1. [Opportunities We Didn't Ask For](#opportunities-we-didnt-ask-for)
2. [Discovery Backlog](#discovery-backlog)
3. [What We Deliberately Exclude](#what-we-deliberately-exclude)
4. [Discovery Operating Cadence](#4-discovery-operating-cadence)

---

## Opportunities We Didn't Ask For

Selection bar: each opportunity must (a) remove a real, recurring friction or trust failure, (b) be grounded in deterministic data the product already owns, (c) respect every non-negotiable (NN-01…NN-13), and (d) carry a cheap validation experiment. Gimmicks (badges, mascots, AI "coaching personalities") did not make the cut.

### Map at a glance

| ID | Opportunity | Primary persona | Phase | Classification | PRD feature |
|---|---|---|---|---|---|
| OPP-01 | Transparent "Show Your Math" Open-Source Adaptive TDEE Engine | P1, P4 | MVP (Slice 3) | Recommended Innovation | F-BODY-07 |
| OPP-02 | Personal Context Memory Graph with strict user editability | All | MVP (aliases) → Phase 2 (graph) | Recommended Innovation | F-NUT-19, F-AGT-16 |
| OPP-03 | Moisture-Loss Cooked-Yield Recipe Engine (MVP) & Batch-Pot Ledger (Phase 2) | P2 | MVP (yield) → Phase 2 (pot ledger) | Recommended Innovation | F-NUT-08, F-NUT-09 |
| OPP-04 | Guilt-Free Adherence Bands & Uncertainty Ranges | P4, P2 | Phase 2 | Recommended Innovation | F-NUT-24 |
| OPP-05 | Elastic N-Day Rotating Workout Cycles | P1 | MVP | Recommended Innovation | F-TRN-05 |
| OPP-06 | Smart Plate-Loading & Warm-Up Ramp Calculator | P1 | Phase 2 | Recommended Innovation | F-TRN-14 |
| OPP-07 | Cronometer-Grade Micronutrient Gap Radar with Calm Progressive Disclosure | P2 | Phase 2 | Recommended Innovation | F-NUT-23 |
| OPP-08 | Time-of-Day Staple Chips & 1-Tap Meal Templates | P2, P5 | MVP | Recommended Innovation | F-NUT-14 |
| OPP-09 | Unified Training + Nutrition Correlation Ledger (correlation ≠ causation) | P1 | Phase 4 | Recommended Innovation | F-P4-07 |
| OPP-10 | Portable Encrypted Life-Ledger Backup & Local-First JSON/CSV Bundle | P3, P5 | Phase 2 | Recommended Innovation | F-ID-12 |
| OPP-11 | Smart Grocery Consolidation from Saved Meal Rotation | P2 | Phase 3 | Recommended Innovation | F-P3-05 |
| OPP-12 | Meal-Timing & Pre-Workout Fueling Heuristics | P1 | Phase 3 | Experimental Exploration | F-P3-09 |
| OPP-13 | Deterministic Offline Command Grammar (AI-optional fast path) | P5, all | MVP | Recommended Innovation | F-AGT-15 |
| OPP-14 | Cumulative ("Tare-Free") Kitchen-Scale Mode | P2 | Phase 2 | Recommended Innovation | F-NUT-21 |
| OPP-15 | Gym-Floor Mode (sweaty hands, one thumb, glanceable) | P1 | MVP | Recommended Innovation | F-TRN-15 |
| OPP-16 | Honest Day-Completeness Markers | P4, P1 | MVP | Recommended Innovation | F-NUT-22 |

---

### OPP-01 — Transparent "Show Your Math" Open-Source Adaptive TDEE Engine
- **Problem.** Adaptive expenditure estimation is valued **[Verified — MacroFactor strength]**, but users can't inspect why the number moved; rigid coaching frustrates people who want to adjust manually **[Verified pain point]**.
- **Concept.** An open, versioned estimator whose every output is tappable into a plain-language derivation:
  1. *Intake side:* mean logged energy over the window, **only from days marked complete** (OPP-16); partial days excluded or down-weighted with the exclusion shown.
  2. *Weight side:* trend slope from the time-decay EWMA or Kalman trend (research notes §5) — not raw scale deltas.
  3. *Energy balance:* `TDEE ≈ mean intake − (Δtrend weight / Δt × energy density)` with the density constant shown and editable (default ~7,700 kcal/kg, labelled an approximation).
  4. *Cold start:* equation-based estimate (e.g., Mifflin-St Jeor × activity factor) for the first 7–14 days, blending toward observed values; the blend weight is displayed.
  5. *Uncertainty:* a range, not a point, widening with sparse weigh-ins or few complete days.
- **Why it's better [Hypothesis].** Trust through inspectability; users who disagree can see *which input* to fix (e.g., "4 of 14 days were partial").
- **Guardrails.** Suggestions only — targets change only after explicit user approval (never silently, NN-12, D-15). Estimator version stored with each weekly snapshot so history is reproducible (NN-04).
- **Data.** `meal_entries`, `body_measurements`, `goals`, `preferences`; derived snapshots stored with method/version.
- **Validation.** Fixture suite with synthetic ground truth (known TDEE + noise + missing days) to measure estimator error; Slice 0 trust interview: "Do you believe this number?" with and without the math panel.

### OPP-02 — Personal Context Memory Graph with strict user editability
- **Problem.** People refer to their own world: "my usual rice", "my protein scoop", "the big bowl", "my home gym barbell". Generic databases and model memory can't resolve these reliably, and hidden AI memory is creepy and unauditable.
- **Concept.** A typed, user-owned graph of personal references stored as ordinary records:
  - *Food aliases* → `user_food_aliases` (alias text → food + default quantity + preparation state), e.g., "my scoop" → 31 g of a specific whey.
  - *Containers/vessels* (bowl tare weight, mug volume).
  - *Equipment* (available plates, bar weight, machine increments) used by OPP-06.
  - *Routines & staples* (OPP-08) and preferences ("I always mean cooked rice").
  - Each node shows **where it came from** (user-created, accepted agent suggestion), **when last used**, and has edit/delete. The agent may *propose* a new alias after repeated patterns ("You've logged 31 g of X as 'scoop' 5 times — save as alias?"); it never creates one silently.
- **Why it's better [Hypothesis].** Removes the most common clarification questions; makes manual search smarter too (aliases rank first) — benefits P5 without AI.
- **Guardrails.** No free-text "memories" in MVP; only typed records. Included in export; deletable; MCP access requires a read scope.
- **Validation.** Count clarification prompts per 100 commands before/after aliases in a 2-week diary study.

### OPP-03 — Moisture-Loss Cooked-Yield Recipe Engine & Batch-Pot Ledger
- **Problem.** Home cooks lose accuracy when converting raw ingredient weights to cooked portions; water loss/gain (rice absorbs, meat loses) makes "per serving" guesses wrong. Raw vs cooked confusion can swing energy 2–3× **[Verified data risk]**.
- **Concept.**
  1. Enter ingredients by raw/dry weight (as weighed while cooking).
  2. Weigh the finished dish once (pot tare remembered via OPP-02). Yield factor = cooked weight ÷ raw weight; nutrients per cooked gram = total nutrients ÷ cooked weight (water change carries no energy).
  3. **Batch-pot ledger:** the dish becomes a depleting inventory: each portion logged by grams decrements "remaining"; leftovers on day 3 still compute correctly; "finish the pot" logs the remainder.
  4. Optional: reuse a recipe's *typical* yield next time with a "weigh again?" nudge.
- **Why it's better [Hypothesis].** Turns the hardest accurate-logging task into "weigh twice". Deterministic and AI-free.
- **Guardrails.** Show the yield factor and its origin (user-weighed vs. documented factor); never infer cooked weight from a photo.
- **Data.** `recipes`, `recipe_ingredients` (+ yield weight, batch remaining), `meal_entry_items`.
- **Validation.** Kitchen test: 5 participants cook a known recipe; compare logged per-portion energy vs. lab-style calculation; measure taps vs. recipe-per-serving entry.

### OPP-04 — Guilt-Free Adherence Bands & Uncertainty Ranges
- **Problem.** Restaurants, travel, and social meals make precise logging impossible; users either skip logging (losing data) or enter fake precision (corrupting trends).
- **Concept.** Log an *honest range*: "restaurant pasta, 700–1,000 kcal, protein 25–40 g". The day's total becomes a band; the target is shown as an **adherence band** (e.g., ±10%) rather than a single red line. Analytics (OPP-01) use the midpoint with widened uncertainty or exclude per user choice. Quick presets for common situations ("restaurant main", "party snacks") that the user owns and edits.
- **Why it's better [Hypothesis].** Keeps data flowing on the days most likely to be skipped, without moral language.
- **Guardrails.** Ranges always visibly marked as estimates (NN-11); never presented as measured; presets are user data, not "official" values.
- **Validation.** A/B in a 4-week diary study: logging rate on eating-out days with vs. without ranges; trend-estimator stability.

### OPP-05 — Elastic N-Day Rotating Workout Cycles
- **Problem.** Calendar-bound programs ("Monday = Push") break the moment life happens; a missed Monday cascades into a rebuilt week or a pile of "missed" red marks. The master prompt specifically requires a 6-session cycle across 2 weeks.
- **Concept.** A program is an ordered ring of sessions with a *target frequency* (e.g., 6 per 14 days). The planner always shows **next due session** = the one after the last completed. A projected calendar is derived (and redraws) from the target frequency and the user's preferred training days. Options: "skip this session" (advance ring), "swap order", "double-up day". Drift is shown as calm information ("cycle 3 is running ~2 days longer than planned") never as failure.
- **Why it's better [Hypothesis].** Removes the most common reason people abandon a program mid-cycle.
- **Data.** `workout_templates`, `workout_template_days` (sequence index), `workout_sessions` (template-day reference).
- **Validation.** GS-7 fixture; diary study comparing program adherence over 6 weeks with elastic vs. weekday-bound scheduling.

### OPP-06 — Smart Plate-Loading & Warm-Up Ramp Calculator
- **Problem.** Mid-workout mental arithmetic (per-side plates, kg↔lb gyms, odd bars) and ad-hoc warm-ups slow sessions and cause loading errors.
- **Concept.** From the working weight and the user's **equipment profile** (OPP-02: bar weight, available plates in kg and/or lb, collars, machine stack increments), show per-side plates with the fewest changes between sets, and generate a warm-up ramp (e.g., bar × 10, 40% × 5, 60% × 3, 80% × 1, rounded to loadable increments). Supports bodyweight-plus-added (belt) and assisted machines. Loadable-weight rounding is shown when the progression target isn't exactly achievable.
- **Why it's better.** Pure deterministic utility, works offline, zero cost.
- **Validation.** Fixture tests on plate combinatorics; in-gym usability: time from "next set" to "bar loaded".

### OPP-07 — Cronometer-Grade Micronutrient Gap Radar with Calm Progressive Disclosure
- **Problem.** Micronutrient depth is valued **[Verified — Cronometer]**, but dense clinical UIs overwhelm everyday users **[Verified pain point]**, and gaps often reflect *missing data* rather than *missing nutrients*.
- **Concept.** A collapsed-by-default "radar" that surfaces at most a few nutrients consistently below reference intake over rolling 7/28 days, **each with a coverage score**. If coverage is low, the radar says "not enough data to tell" instead of flagging a deficiency. Tapping a nutrient shows top contributing foods and the foods with unknown values. References cited (D-12); framed as information, not medical advice (NN-12).
- **Why it's better [Hypothesis].** Depth without density; fewer false alarms than naïve sums over incomplete data.
- **Validation.** Fixture: diary with 40% unknown iron must produce "insufficient data", not "low iron". Usability: comprehension test of coverage labels.

### OPP-08 — Time-of-Day Staple Chips & 1-Tap Meal Templates
- **Problem.** Most people eat a small set of repeated meals; conventional flows still make them search or copy-from-date every time.
- **Concept.** On `Today` and in the composer, show 3–5 chips ranked deterministically by frequency × recency × time-window match (e.g., 6–10 am → "Usual oats", "Coffee + milk"). One tap logs the full template with a visible undo. Long-press to adjust quantities before logging. Users can pin/unpin and rename. No model required.
- **Why it's better [Hypothesis].** The fastest possible path for the most common action (W3 target: 1 tap).
- **Guardrails.** Chips are suggestions; nothing auto-logs. Ranking formula documented and inspectable.
- **Validation.** Local signal: share of meals logged via chips; W3 benchmark.

### OPP-09 — Unified Training + Nutrition Correlation Ledger (correlation ≠ causation)
- **Problem.** Lifters wonder whether protein, sleep, or carbs relate to performance, but data lives in separate apps **[Verified fragmentation]**; when products do surface patterns, they rarely separate correlation from causation.
- **Concept.** A ledger of *pre-declared, simple* associations computed from the user's own data (e.g., top-set e1RM vs. prior-day carbohydrate; session RIR vs. sleep duration when synced). Each card shows effect size, sample size, confidence interval, confounders the system cannot see, and a standard caption: "Association in your data, not proof of cause." Users can turn any association into a structured self-experiment (DB-31, Phase 5).
- **Guardrails.** Minimum sample thresholds; no multiple-comparison fishing (fixed, small set of pre-declared pairs; show the count of comparisons made); no medical claims (NN-12).
- **Validation.** Statistical fixtures with injected and null effects; comprehension test of the caption.

### OPP-10 — Portable Encrypted Life-Ledger Backup & Local-First JSON/CSV Bundle
- **Problem.** Users fear lock-in and data loss; self-hosters need painless off-site backups; iOS can evict local storage **[Verified]**.
- **Concept.** One action produces a versioned bundle: JSON (complete, with provenance and revisions) + CSVs (human-friendly) + a manifest with schema version and checksums, optionally **passphrase-encrypted** with a widely available open format. Import into any Cadence instance restores everything. Scheduled bundle to a user-chosen location (local path or user-configured storage) in Phase 2; multi-device sync in Phase 5.
- **Guardrails.** ODbL-licensed OFF content in exports retains attribution and is separable; encryption passphrase never stored server-side unless user opts in.
- **Validation.** Round-trip tests (export → wipe → import → byte-identical derived totals); restore drill in docs.

### OPP-11 — Smart Grocery Consolidation from Saved Meal Rotation
- **Problem.** People who repeat meals still build grocery lists by hand.
- **Concept.** Select a week of saved meals/recipes (or "my last 7 days"); the system multiplies quantities, converts cooked→raw purchase weights using recipe yields (OPP-03), consolidates by food, subtracts pantry stock (Phase 3), and groups by aisle category. Output is an editable list and plain-text export.
- **Guardrails.** Purely deterministic; no store integrations or affiliate links.
- **Validation.** Diary-study participants plan one week; compare time and list accuracy vs. manual.

### OPP-12 — Meal-Timing & Pre-Workout Fueling Heuristics *(Experimental)*
- **Problem.** Lifters often train under-fueled or eat heavy meals right before sessions; generic advice ignores the user's actual plan.
- **Concept.** Given the next planned session time and today's logged intake, show *informational* heuristics ("Your last meal was 5 h before training; protein so far 40 g of 150 g target"). Rules are documented, cited, user-toggleable, and never framed as prescriptions.
- **Why experimental.** Evidence for meal timing effects is nuanced; risk of overstated advice. Must pass content review for NN-12.
- **Validation.** Qualitative test for perceived usefulness vs. nagging; opt-in only.

### OPP-13 — Deterministic Offline Command Grammar (AI-optional fast path)
- **Problem.** Sending "w 81.4" or "oats 60g" to an LLM costs money, latency, and privacy for no benefit; and AI-free users (P5) deserve the composer too.
- **Concept.** A small, documented grammar parsed locally (in-browser and server) before any model call: quantities + units + food/alias references, set notation ("3x8 @ 80kg rir 2"), weigh-ins ("w 81.4"), repeat ("usual breakfast"). If the parse is unambiguous, the action is previewed immediately offline; only unparsed or ambiguous input is offered to the model (if configured).
- **Why it's better [Hypothesis].** Faster than any model call, works offline, costs nothing, and produces training data for the eval harness (with consent).
- **Validation.** Coverage of real commands from the diary study (% parsed deterministically); W6/W5 command-path benchmarks.

### OPP-14 — Cumulative ("Tare-Free") Kitchen-Scale Mode
- **Problem.** Weighing each component of a plate requires taring between items — fiddly with wet hands and easy to forget.
- **Concept.** Put the plate on the scale and add foods one by one, entering the **running reading** each time (e.g., 412 → 562 → 610). The system computes per-item deltas, subtracts a remembered plate tare (OPP-02), and flags implausible deltas (negative or wildly off). Works with the composer ("plate 412, rice 562, chicken 710").
- **Why it's better [Hypothesis].** Fewer scale interactions; fewer arithmetic mistakes.
- **Validation.** Kitchen test: error rate and time vs. tare-each-item.

### OPP-15 — Gym-Floor Mode (sweaty hands, one thumb, glanceable)
- **Problem.** Gym logging happens one-handed, with chalk or sweat, between heavy sets, often in bright or dim light.
- **Concept.** A session layout with oversized hit targets in the thumb zone, "done as planned" as the primary action, RIR chips, a glanceable rest timer, screen wake-lock where supported, high-contrast option, and no accidental-destructive gestures (undo everywhere). Timer survives app backgrounding via wall-clock timestamps.
- **Validation.** W5 benchmark; in-gym observation; error taps per session. Device verification of wake-lock behaviour on installed iOS PWAs **[Unverified]**.

### OPP-16 — Honest Day-Completeness Markers
- **Problem.** Adaptive algorithms and averages are silently corrupted by half-logged days; users have no way to say "I didn't log everything" without deleting data.
- **Concept.** Each day carries a status: *complete*, *partial*, *skipped*, or *unlogged* (default inferred, user-confirmable in one tap at day end or next morning). Analytics (OPP-01, OPP-07, OPP-09) use it explicitly and say so. Copy is neutral ("Partial day — excluded from expenditure estimate").
- **Why it's better [Hypothesis].** Better estimator accuracy and less guilt than streak mechanics.
- **Validation.** Estimator fixtures with injected partial days; diary study measuring how often users mark partial vs. abandon logging.

---

## Discovery Backlog

The backlog is the living catalog of ideas beyond the baseline. Classification here is always **Recommended Innovation** or **Experimental Exploration** (baseline items live in the PRD feature matrix). Every entry carries all fields required by the master prompt: **ID, Idea, User Problem, Expected Value, Key Assumptions, Technical Feasibility, Privacy/Cost Implications, Validation Experiment, Classification, Recommended Phase.**

Scales: **Expected Value** and **Technical Feasibility** are rated High / Medium / Low with a one-line justification. Privacy/cost notes state data leaving the instance and recurring cost; "none" means fully local and zero recurring cost.

### Summary table (all fields, abbreviated — full detail in the catalog below)

| ID | Idea | User Problem | Expected Value | Key Assumptions | Technical Feasibility | Privacy/Cost | Validation Experiment | Classification | Phase |
|---|---|---|---|---|---|---|---|---|---|
| DB-01 | Show-Your-Math adaptive TDEE | Black-box expenditure numbers | High — trust + core cut/bulk utility | Inspectability raises trust; enough complete days | High — deterministic math on owned data | Local; none | Synthetic-truth fixtures + trust interviews | Recommended Innovation | MVP (Slice 3) |
| DB-02 | Personal context memory graph | "My usual rice" unresolvable | High — fewer clarifications | Users accept proposed aliases | High — typed tables | Local; MCP read needs scope | Clarifications per 100 cmds before/after | Recommended Innovation | MVP→Phase 2 |
| DB-03 | Cooked-yield engine + batch pot | Home-cooked portions inaccurate | High — accuracy for P2 | Users will weigh the pot once | High — arithmetic + UI | Local; none | Kitchen accuracy + taps test | Recommended Innovation | MVP (yield) → Phase 2 (pot) |
| DB-04 | Adherence bands & ranges | Dining-out days skipped or faked | Medium-High — data continuity | Ranges preferred over skipping | High — interval math | Local; none | 4-week A/B on eat-out logging | Recommended Innovation | Phase 2 |
| DB-05 | Elastic N-day cycles | Missed day breaks program | High — adherence for P1 | Ring model fits most programs | High — scheduling logic | Local; none | GS-7 + 6-week adherence study | Recommended Innovation | MVP |
| DB-06 | Plate-loading & warm-up ramp | Mid-set arithmetic/errors | Medium — speed + fewer errors | Users maintain equipment profile | High — combinatorics | Local; none | Load-time in gym | Recommended Innovation | Phase 2 |
| DB-07 | Micronutrient gap radar | Clinical density; false gaps | High for P2 | Coverage labels understood | Medium-High — needs reference data | Local; none | Low-coverage fixture + comprehension | Recommended Innovation | Phase 2 |
| DB-08 | Time-of-day staple chips | Repeat meals still searched | High — fastest common path | Eating is habitual | High — ranking query | Local; none | Chip share + W3 benchmark | Recommended Innovation | MVP |
| DB-09 | Correlation ledger | Siloed data; causal overclaims | Medium — insight for P1 | Enough samples per user | Medium — stats + careful UX | Local; none | Injected/null-effect fixtures | Recommended Innovation | Phase 4 |
| DB-10 | Encrypted life-ledger bundle | Lock-in & data-loss fear | High for P3/P5 | Open encryption format usable | High — export + crypto lib | Local; optional user storage | Round-trip + restore drill | Recommended Innovation | Phase 2 |
| DB-11 | Grocery consolidation | Lists built by hand | Medium | Users plan from repeats | High — aggregation | Local; none | Planning time vs manual | Recommended Innovation | Phase 3 |
| DB-12 | Fueling heuristics | Under-fueled sessions | Low-Medium; risk of nagging | Heuristics are helpful not preachy | High technically | Local; none | Usefulness vs nag survey | Experimental Exploration | Phase 3 |
| DB-13 | Deterministic command grammar | LLM cost/latency for trivial input | High — speed, offline, $0 | Most commands are simple | High — parser | Local; reduces model cost | % parsed in diary corpus | Recommended Innovation | MVP |
| DB-14 | Cumulative scale mode | Taring between items | Medium | Users have a kitchen scale | High | Local; none | Kitchen error/time test | Recommended Innovation | MVP |
| DB-15 | Gym-floor mode | One-handed sweaty logging | Medium-High for P1 | Wake-lock works in iOS PWA | Medium — device quirks | Local; none | W5 + mis-tap rate | Recommended Innovation | MVP |
| DB-16 | Day-completeness markers | Half-logged days corrupt stats | High — analytics integrity | Users will mark days | High | Local; none | Estimator fixtures + diary | Recommended Innovation | MVP |
| DB-17 | Competitor data importers | Switching cost; history lost | High for adoption | Export formats obtainable/stable | Medium — format churn | Local file parse; none | Import 3 real exports | Recommended Innovation | Phase 2 |
| DB-18 | "Calm numbers" mode | Numbers trigger anxiety | Medium-High for vulnerable users | Non-numeric views still useful | High — view layer | Local; none | Qualitative study w/ advisors | Recommended Innovation | Phase 2 |
| DB-19 | Per-command cost & privacy meter | Hidden AI cost/data flow | High for P3 trust | Providers return token usage | High — gateway metadata | Shows data flow; none | Comprehension + budget adherence | Recommended Innovation | MVP |
| DB-20 | Hands-free voice gym logging | Hands busy mid-set | Medium | STT reliable in gym noise | Low-Medium — WebKit audio bugs | Audio to STT (consent) | Noisy-gym STT accuracy test | Experimental Exploration | Phase 3 |
| DB-21 | Deload & fatigue nudges | Grinding through fatigue | Medium | RIR drift is a usable signal | Medium | Local; none | Retrospective fixture on logs | Recommended Innovation | Phase 4 |
| DB-22 | MCP dry-run/diff writes | External agents write blindly | High — safety | Clients surface previews | Medium — two-step protocol | Local; none | Contract tests + client trials | Recommended Innovation | MVP |
| DB-23 | Cycle-aware weight annotations | Unexplained weight swings | Medium for some users | Users want this & consent | High technically | Highly sensitive; local only | Opt-in qualitative study | Experimental Exploration | Phase 4 |
| DB-24 | Passkeys | Password friction | Medium | Passkeys work in target browsers | Medium-High | Local; none | Sign-in success/time | Recommended Innovation | Phase 2 |
| DB-25 | Travel-safe day boundaries | Days split wrongly on travel/night shift | Medium-High for P4 | Users accept rollover setting | High — tz handling | Local; none | Travel fixtures | Recommended Innovation | MVP |
| DB-26 | Supplement stack staple | Daily supplements tedious | Medium | Supplements fit food model | High | Local; none | Chip usage | Recommended Innovation | Phase 2 |
| DB-27 | Hydration quick action | No lightweight water log | Low-Medium | Users want hydration at all | High | Local; none | Usage after 4 weeks | Recommended Innovation | Phase 2 |
| DB-28 | Weekly check-in ritual | No calm review moment | Medium-High | Weekly cadence fits users | High | Local; optional model phrasing | Retention of check-ins | Recommended Innovation | Phase 2 |
| DB-29 | *Chronicle* single-timeline IA | Tab silos fragment the day | Potentially High | Timeline beats tabs for daily use | Medium — new nav model | Local; none | Slice 0 head-to-head benchmark | Experimental Exploration | MVP (prototype) |
| DB-30 | Household recipe/pantry sharing | Families duplicate recipes | Medium | Explicit sharing is enough | Medium — authz complexity | Cross-user exposure | Household pilot | Recommended Innovation | Phase 3 |
| DB-31 | Pre-registered N-of-1 experiments | Anecdotal routine changes | Medium | Users tolerate structure | Medium — design + stats | Local; none | Pilot 3 experiments | Experimental Exploration | Phase 5 |
| DB-32 | Scoped coach/clinician share link | Sharing via screenshots | Medium | Read-only links are safe enough | Medium — tokens + expiry | Data leaves instance by link | Pilot with 3 coaches | Experimental Exploration | Phase 5 |
| DB-33 | Upstream OFF correction contributions | Fixes stay local | Low-Medium (community) | Users opt in; OFF accepts edits | Medium — API + licensing | Shares product data to OFF | Contribution acceptance rate | Experimental Exploration | Phase 5 |

### Catalog (full entries)

#### DB-01 — Show-Your-Math Adaptive TDEE Engine *(OPP-01)*
- **Idea:** Open, versioned expenditure estimator with tappable derivation and uncertainty range.
- **User Problem:** Expenditure numbers in existing apps are opaque; users can't tell whether a change reflects reality or bad data.
- **Expected Value:** **High** — core utility for cutting/bulking (P1) and a key trust differentiator.
- **Key Assumptions:** Inspectability increases trust **[Hypothesis — research notes §5]**; users log enough complete days (≥ ~10 of 14) for useful estimates.
- **Technical Feasibility:** **High** — pure functions over owned data; depends on trend engine (F-BODY-04/05) and DB-16.
- **Privacy/Cost Implications:** Fully local; zero recurring cost; optional model phrasing must not add numbers.
- **Validation Experiment:** Synthetic datasets with known true TDEE, noise, and missing days → estimator error within documented bounds; 6–8 participant trust interview comparing math-panel vs. no-panel.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-02 — Personal Context Memory Graph *(OPP-02)*
- **Idea:** Typed, user-editable records for aliases, vessels, equipment, staples, and standing preferences.
- **User Problem:** Personal references ("my scoop") can't be resolved; hidden AI memory is untrustworthy.
- **Expected Value:** **High** — removes frequent clarifications; improves manual search ranking too.
- **Key Assumptions:** Users accept proposed aliases; typed records cover most references.
- **Technical Feasibility:** **High** — `user_food_aliases` exists in MVP; graph extension adds a few typed tables.
- **Privacy/Cost Implications:** Local; included in export; MCP read access only with explicit scope; reduces model tokens (shorter clarifications).
- **Validation Experiment:** 2-week diary study measuring clarification prompts per 100 commands before/after alias suggestions.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (aliases) → Phase 2 (graph)

#### DB-03 — Moisture-Loss Cooked-Yield Recipe Engine & Batch-Pot Ledger *(OPP-03)*
- **Idea:** Weigh raw ingredients and the finished dish; compute per-cooked-gram nutrients; track remaining batch across days.
- **User Problem:** Home-cooked portions are inaccurate; raw/cooked confusion swings energy 2–3× **[Verified risk]**.
- **Expected Value:** **High** — accuracy for P2/P5, whose diets are largely home-cooked.
- **Key Assumptions:** Users will weigh the pot once; pot tare can be remembered.
- **Technical Feasibility:** **High** — arithmetic plus a focused UI; integrates with recipes and portions.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** 5 participants cook a known recipe; compare logged per-portion values to a controlled calculation; measure taps vs. per-serving recipe entry.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (moisture-loss cooked-yield math) → Phase 2 (batch-pot depleting inventory ledger)

#### DB-04 — Guilt-Free Adherence Bands & Uncertainty Ranges *(OPP-04)*
- **Idea:** Log ranges for unmeasurable meals; display targets as bands; analytics honor uncertainty.
- **User Problem:** Eating-out days are skipped or filled with fake precision.
- **Expected Value:** **Medium-High** — more continuous data; lower guilt.
- **Key Assumptions:** Users prefer ranges over skipping; ranges don't become an excuse for imprecision on normal days.
- **Technical Feasibility:** **High** — interval arithmetic; UI for bands.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** 4-week A/B diary study: logging rate on eat-out days and estimator stability with vs. without ranges.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-05 — Elastic N-Day Rotating Workout Cycles *(OPP-05)*
- **Idea:** Programs as ordered rings with target frequency; "next due" logic; projected calendar that redraws.
- **User Problem:** Weekday-bound programs break after one missed day.
- **Expected Value:** **High** for P1; directly serves the required 6-session/2-week cycle.
- **Key Assumptions:** Most programs can be expressed as rings + target frequency; some users still want fixed weekdays (supported as a constraint).
- **Technical Feasibility:** **High** — scheduling logic on existing template tables.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** GS-7 fixture; 6-week adherence comparison (elastic vs. weekday-bound) in a small cohort.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-06 — Smart Plate-Loading & Warm-Up Ramp Calculator *(OPP-06)*
- **Idea:** Per-side plate solutions and warm-up ramps from the user's equipment profile.
- **User Problem:** Mid-workout arithmetic and loading mistakes, especially in mixed kg/lb gyms.
- **Expected Value:** **Medium** — saves seconds every set; reduces errors.
- **Key Assumptions:** Users will set up an equipment profile once (defaults provided).
- **Technical Feasibility:** **High** — bounded combinatorics.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Fixture tests for plate solutions; in-gym timing from set end to bar loaded.
- **Classification:** Recommended Innovation · **Recommended Phase:** Phase 2

#### DB-07 — Micronutrient Gap Radar with Calm Progressive Disclosure *(OPP-07)*
- **Idea:** Collapsed radar of persistent, coverage-aware shortfalls with contributing and unknown foods.
- **User Problem:** Clinical density overwhelms; naive sums over incomplete data create false deficiencies.
- **Expected Value:** **High** for P2.
- **Key Assumptions:** Users understand coverage labels; public reference intakes are acceptable defaults (D-12).
- **Technical Feasibility:** **Medium-High** — aggregation is simple; reference data curation and copy need care.
- **Privacy/Cost Implications:** Local; none. Health-information framing (NN-12).
- **Validation Experiment:** Low-coverage fixture must yield "insufficient data"; comprehension test (5–8 participants) of radar labels.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-08 — Time-of-Day Staple Chips & 1-Tap Meal Templates *(OPP-08)*
- **Idea:** Deterministically ranked chips for habitual meals at the right time of day; one tap logs with undo.
- **User Problem:** Repeat meals still require search or copy-from-date flows.
- **Expected Value:** **High** — fastest path for the most common action.
- **Key Assumptions:** A small set of meals covers much of a user's intake **[Hypothesis]**.
- **Technical Feasibility:** **High** — frequency × recency × time-window query.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** W3 benchmark; local signal: share of meals logged via chips after 2 weeks.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-09 — Unified Training + Nutrition Correlation Ledger *(OPP-09)*
- **Idea:** Small set of pre-declared associations with effect sizes, intervals, and an explicit "not causation" caption.
- **User Problem:** Siloed data prevents insight; insight elsewhere overclaims causality.
- **Expected Value:** **Medium** — engaging for P1; must avoid false confidence.
- **Key Assumptions:** Individual users accumulate enough paired observations; users read caveats.
- **Technical Feasibility:** **Medium** — statistics are simple; honest UX and thresholds are the hard part.
- **Privacy/Cost Implications:** Local; none; optional model phrasing must not add numbers.
- **Validation Experiment:** Fixtures with injected effects (must detect) and null effects (must not over-report); caption comprehension test.
- **Classification:** Recommended Innovation · **Recommended Phase:** Phase 4

#### DB-10 — Portable Encrypted Life-Ledger Backup & Local-First Bundle *(OPP-10)*
- **Idea:** Versioned JSON+CSV+manifest bundle, optionally passphrase-encrypted; scheduled backups; import anywhere.
- **User Problem:** Lock-in fear; data loss; iOS storage eviction **[Verified]**.
- **Expected Value:** **High** for P3/P5; strengthens the open-source promise.
- **Key Assumptions:** An open, well-maintained encryption format/library is suitable **[Unverified — select in architecture ADR]**.
- **Technical Feasibility:** **High** — builds on the MVP export (F-ID-09).
- **Privacy/Cost Implications:** Local by default; optional user-chosen storage target; passphrase not stored server-side by default.
- **Validation Experiment:** Export → wipe → import round-trip produces identical derived totals; documented restore drill timed by testers.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-11 — Smart Grocery Consolidation from Saved Meal Rotation *(OPP-11)*
- **Idea:** Aggregate planned meals into a consolidated list using raw purchase weights and pantry subtraction.
- **User Problem:** Manual grocery lists for repeated meals.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Users plan from repeats; aisle categories can be derived from food groups.
- **Technical Feasibility:** **High** — deterministic aggregation; depends on recipes/yields and pantry (F-P3-04).
- **Privacy/Cost Implications:** Local; none; no store integrations or affiliate links.
- **Validation Experiment:** Participants plan a week; compare time and list accuracy vs. manual.
- **Classification:** Recommended Innovation · **Recommended Phase:** Phase 3

#### DB-12 — Meal-Timing & Pre-Workout Fueling Heuristics *(OPP-12)*
- **Idea:** Informational, cited heuristics relating today's intake to the next planned session.
- **User Problem:** Training under-fueled or over-full; generic advice ignores the actual plan.
- **Expected Value:** **Low-Medium**; risk of perceived nagging.
- **Key Assumptions:** Heuristics are useful without being prescriptive; evidence base is adequate for informational framing **[Unverified — content review required]**.
- **Technical Feasibility:** **High** technically (rules over owned data).
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Opt-in qualitative study rating usefulness vs. nagging; NN-12 content review.
- **Classification:** Experimental Exploration · **Recommended Phase:** Phase 3

#### DB-13 — Deterministic Offline Command Grammar *(OPP-13)*
- **Idea:** Local parser for quantities, aliases, sets, weigh-ins, and repeats before any model call.
- **User Problem:** Model calls add cost, latency, and privacy exposure to trivial input; AI-free users lose the composer.
- **Expected Value:** **High** — speed, offline, $0, parity for P5.
- **Key Assumptions:** A large share of real commands are simple enough to parse **[Hypothesis]**.
- **Technical Feasibility:** **High** — small grammar shared by client and server; fixture-tested.
- **Privacy/Cost Implications:** Reduces data sent to providers and model spend.
- **Validation Experiment:** Collect consented command corpus in the diary study; measure % parsed deterministically and parse error rate.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-14 — Cumulative ("Tare-Free") Kitchen-Scale Mode *(OPP-14)*
- **Idea:** Enter running scale readings; compute per-item deltas with remembered plate tare.
- **User Problem:** Taring between each item is fiddly and error-prone.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Target users weigh food with a kitchen scale.
- **Technical Feasibility:** **High**.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Kitchen test comparing error rate and time vs. tare-each-item.
- **Classification:** Recommended Innovation · **Recommended Phase:** Phase 2

#### DB-15 — Gym-Floor Mode *(OPP-15)*
- **Idea:** One-thumb, high-contrast session UI with "done as planned", RIR chips, wake-lock, robust timer.
- **User Problem:** Logging with sweaty hands between heavy sets.
- **Expected Value:** **Medium-High** for P1.
- **Key Assumptions:** Screen wake-lock and timers behave acceptably in installed iOS PWAs **[Unverified]**.
- **Technical Feasibility:** **Medium** — device quirks require testing.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** W5 benchmark; mis-tap rate during observed sessions.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-16 — Honest Day-Completeness Markers *(OPP-16)*
- **Idea:** Day status (complete/partial/skipped/unlogged) used explicitly by analytics.
- **User Problem:** Half-logged days silently corrupt averages and expenditure estimates.
- **Expected Value:** **High** — analytics integrity; lower guilt.
- **Key Assumptions:** Users will confirm status with one tap when prompted gently.
- **Technical Feasibility:** **High**.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Estimator fixtures with injected partial days; diary-study marking rate.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-17 — Competitor Data Importers
- **Idea:** Import histories from popular trackers' user exports (food diaries, workout logs, weigh-ins) with provenance "imported from …".
- **User Problem:** Switching means losing years of history.
- **Expected Value:** **High** for adoption by P1/P2.
- **Key Assumptions:** Users can obtain exports; formats are documented or stable enough **[Unverified — PRD §11.3]**.
- **Technical Feasibility:** **Medium** — format churn; food matching of imported items may need user review.
- **Privacy/Cost Implications:** Local file parsing; none. Imported nutrient values carry "imported, unverified" provenance.
- **Validation Experiment:** Import three real exports from volunteers; measure unmatched-item rate and review time.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-18 — "Calm Numbers" Mode
- **Idea:** Hide calorie numbers and weight values on chosen surfaces; emphasize consistency, protein, plants, and training.
- **User Problem:** Numbers can trigger anxiety or disordered patterns for some users.
- **Expected Value:** **Medium-High** for vulnerable users; signals values.
- **Key Assumptions:** Non-numeric views remain useful; this is not a treatment tool (NN-12).
- **Technical Feasibility:** **High** — view-layer setting.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Qualitative study, ideally with input from qualified advisors; copy review.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-19 — Per-Command Cost & Privacy Meter
- **Idea:** Each agent run shows provider, model, tokens, estimated cost, and which data fields were sent.
- **User Problem:** Hidden AI spend and data flows erode trust.
- **Expected Value:** **High** for P3; reinforces NN-06/NN-08.
- **Key Assumptions:** Providers return usage metadata; pricing tables are user-maintainable.
- **Technical Feasibility:** **High** — gateway already tracks tokens (F-AGT-02).
- **Privacy/Cost Implications:** Increases transparency; no added cost.
- **Validation Experiment:** Comprehension test; check users can set and stay within a monthly budget.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-20 — Hands-Free Voice Gym Logging
- **Idea:** "Same again, RIR 2" while resting, with audible/visual confirmation.
- **User Problem:** Hands busy or chalky mid-session.
- **Expected Value:** **Medium**.
- **Key Assumptions:** STT is accurate in noisy gyms; users are comfortable speaking in public.
- **Technical Feasibility:** **Low-Medium** — verified WebKit audio-session issues; background audio constraints.
- **Privacy/Cost Implications:** Audio sent to STT adapter (consent; local STT preferred); possible per-minute cost on hosted STT.
- **Validation Experiment:** Record gym-noise samples; measure STT word error on set grammar; field trial with 5 lifters.
- **Classification:** Experimental Exploration · **Recommended Phase:** Phase 3

#### DB-21 — Deload & Fatigue Nudges
- **Idea:** Suggestion-inbox item when RIR drifts downward at stable loads or performance stalls across sessions.
- **User Problem:** Users grind through accumulated fatigue without noticing trends.
- **Expected Value:** **Medium**.
- **Key Assumptions:** RIR self-reports are consistent enough to be a signal **[Hypothesis]**.
- **Technical Feasibility:** **Medium** — rules simple; thresholds need tuning.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Retrospective analysis on volunteer logs: would nudges have coincided with self-reported fatigue?
- **Classification:** Recommended Innovation · **Recommended Phase:** Phase 4

#### DB-22 — MCP Dry-Run / Diff Writes
- **Idea:** MCP write tools return a structured preview and a short-lived confirmation token; commit is a second call (policy configurable per scope).
- **User Problem:** External assistants may write blindly or duplicate entries.
- **Expected Value:** **High** — safety and parity with in-app preview semantics.
- **Key Assumptions:** External clients surface tool results to users well enough for confirmation **[Unverified per client]**.
- **Technical Feasibility:** **Medium** — two-phase protocol, token expiry, idempotency.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Contract tests (expired token, replay, scope mismatch); trials with two MCP-capable clients.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-23 — Cycle-Aware Weight Annotations
- **Idea:** Optional menstrual-cycle annotations to contextualize weight fluctuations on the trend chart.
- **User Problem:** Unexplained cyclical weight swings cause anxiety.
- **Expected Value:** **Medium** for users who opt in.
- **Key Assumptions:** Users want this inside a fitness tool; separate explicit consent is acceptable.
- **Technical Feasibility:** **High** technically.
- **Privacy/Cost Implications:** **Highly sensitive** — local only, excluded from any AI/MCP access unless separately consented, excluded from shared exports by default.
- **Validation Experiment:** Opt-in qualitative study on usefulness and comfort.
- **Classification:** Experimental Exploration · **Recommended Phase:** Phase 4

#### DB-24 — Passkeys (WebAuthn)
- **Idea:** Passwordless sign-in alongside password auth.
- **User Problem:** Password friction on phones; credential reuse risk.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Passkeys work in installed PWAs on target platforms with self-hosted domains.
- **Technical Feasibility:** **Medium-High** — mature libraries; relying-party domain configuration for self-hosters.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Sign-in success and time on iOS/Android/desktop test matrix.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-25 — Travel-Safe Day Boundaries & Night-Owl Rollover
- **Idea:** UTC instant + IANA zone per entry; configurable day-rollover hour; travel days rendered correctly.
- **User Problem:** Late-night snacks land on the wrong day; travel splits days.
- **Expected Value:** **Medium-High** for P4.
- **Key Assumptions:** A single rollover hour satisfies most users.
- **Technical Feasibility:** **High** — careful timezone handling and fixtures.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Fixtures for DST, eastward/westward travel, and post-midnight entries.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP

#### DB-26 — Supplement Stack as a 1-Tap Staple
- **Idea:** Supplements modeled as foods with nutrients; daily stack as a staple chip (never auto-logged).
- **User Problem:** Logging daily supplements is tedious; their micronutrients are often missing from totals.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Supplement labels map to the food/nutrient model.
- **Technical Feasibility:** **High**.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Chip usage over 4 weeks; micronutrient coverage change.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-27 — Hydration Quick Action
- **Idea:** Lightweight water logging via quick action/grammar ("water 500").
- **User Problem:** No low-friction way to track fluid intake.
- **Expected Value:** **Low-Medium**.
- **Key Assumptions:** Enough users care about hydration to justify UI space.
- **Technical Feasibility:** **High**.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Feature-flagged usage over 4 weeks; remove if unused.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-28 — Weekly Check-In Ritual
- **Idea:** A calm weekly summary: trend, intake band adherence, training completed, TDEE estimate; optional user-approved target change.
- **User Problem:** No structured, non-judgmental moment to reflect and adjust.
- **Expected Value:** **Medium-High**.
- **Key Assumptions:** Weekly cadence fits most users.
- **Technical Feasibility:** **High** — composes existing analytics.
- **Privacy/Cost Implications:** Local; optional model phrasing (consent, cost shown).
- **Validation Experiment:** Check-in completion rate and target-change acceptance over 6 weeks.
- **Classification:** Recommended Innovation · **Recommended Phase:** MVP (Slice 3)

#### DB-29 — *Chronicle* Single-Timeline IA (Track C Concept 2)
- **Idea:** Replace the 5-tab silo with one time-ordered ledger of meals, sets, weigh-ins, and agent actions, filtered by lenses.
- **User Problem:** Tabs fragment the day; cross-domain context ("trained, then ate") is invisible.
- **Expected Value:** **Potentially High** — could simplify navigation and strengthen the unified-ledger thesis.
- **Key Assumptions:** A timeline is faster to scan and act on than tabs for daily use **[Hypothesis]**.
- **Technical Feasibility:** **Medium** — new navigation model; virtualization and filtering performance.
- **Privacy/Cost Implications:** Local; none.
- **Validation Experiment:** Slice 0 head-to-head usability test (5-tab vs. Chronicle) on W1–W6 plus "find what you ate before Tuesday's workout".
- **Classification:** Experimental Exploration · **Recommended Phase:** MVP (prototype only; decision D-05)

#### DB-30 — Household Recipe & Pantry Sharing
- **Idea:** In multi-user mode, explicitly share specific recipes, staples, or a pantry list with another user.
- **User Problem:** Families duplicate recipe entry and grocery lists.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Explicit per-item sharing is sufficient (no shared diaries).
- **Technical Feasibility:** **Medium** — authorization model and data-isolation tests.
- **Privacy/Cost Implications:** Cross-user exposure — explicit, revocable, audited.
- **Validation Experiment:** Household pilot (2–3 households) for 4 weeks.
- **Classification:** Recommended Innovation · **Recommended Phase:** Phase 3

#### DB-31 — Pre-Registered N-of-1 Routine Experiments
- **Idea:** Design structure for the Phase 5 "controlled experiments on routines" capability (F-P5-06): pre-registered hypothesis, alternating blocks, washout, fixed outcome metric, and an honest result card.
- **User Problem:** Routine changes are judged by anecdote.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Users tolerate the structure; outcomes measurable within weeks.
- **Technical Feasibility:** **Medium** — design and statistics; UX for adherence.
- **Privacy/Cost Implications:** Local; none; explicitly non-clinical.
- **Validation Experiment:** Pilot three experiment templates with volunteers; completion rate and comprehension.
- **Classification:** Experimental Exploration · **Recommended Phase:** Phase 5

#### DB-32 — Scoped Coach/Clinician Share Link
- **Idea:** Time-boxed, read-only, scope-limited link (e.g., last 4 weeks of training only).
- **User Problem:** Sharing progress via screenshots loses context.
- **Expected Value:** **Medium**.
- **Key Assumptions:** Read-only links with expiry are acceptably safe; self-hosted instance reachable by recipient.
- **Technical Feasibility:** **Medium** — tokens, expiry, revocation, audit.
- **Privacy/Cost Implications:** Data leaves the instance via link; explicit consent, audit, and revocation required.
- **Validation Experiment:** Pilot with three coaches; measure usefulness and any confusion about scope.
- **Classification:** Experimental Exploration · **Recommended Phase:** Phase 5

#### DB-33 — Upstream Open Food Facts Correction Contributions
- **Idea:** With explicit consent, submit user-verified label corrections back to Open Food Facts.
- **User Problem:** Local fixes don't help the community; the same errors recur.
- **Expected Value:** **Low-Medium** for the individual; positive for the commons.
- **Key Assumptions:** Contribution API and licensing terms allow it **[Unverified]**; users opt in.
- **Technical Feasibility:** **Medium** — API integration, attribution, moderation expectations.
- **Privacy/Cost Implications:** Shares product data (never personal intake) with OFF; requires contributor account handling.
- **Validation Experiment:** Small consented pilot; acceptance rate of submissions.
- **Classification:** Experimental Exploration · **Recommended Phase:** Phase 5

---

## What We Deliberately Exclude

Exclusions are product decisions, not omissions. Each comes with what we do instead. Re-opening any of these requires a written proposal against the non-negotiables in `docs/01-prd.md` §5.

| Excluded | Why | What Cadence does instead |
|---|---|---|
| **Streak shaming & loss-aversion mechanics** (broken-streak alerts, red "missed" walls, "don't lose your streak!") | Punishes normal life; encourages fake logging that corrupts data; contradicts the calm-instrument principle. Hevy/MacroFactor tone contrast informs this **[Verified: MacroFactor's non-punitive tone is valued]**. | Day-completeness markers (OPP-16), elastic cycles (OPP-05), neutral copy, welcome-back states after gaps. |
| **Guilt notifications & manipulative copy** (confirmshaming, "you'll regret it", fake urgency) | Dark patterns erode trust and wellbeing. | Phase 2 notifications are opt-in per category with quiet hours, caps, explain-why, snooze, and disable. Missed-log *questions*, never accusations. |
| **Social comparison feeds, leaderboards, follower counts, public profiles** | Adds noise to a private diary **[Verified — Hevy pain point]**; comparison can harm vulnerable users; privacy risk. | Private by default. Phase 5: user-initiated, scoped sharing of templates or read-only links (DB-32). |
| **Forced cloud lock-in / mandatory accounts with a vendor** | Contradicts self-hosting, privacy, and longevity. | Self-hosted, zero mandatory paid/cloud dependencies (NN-07); full export/import (OPP-10). |
| **Opaque AI guesses presented as facts** (photo calories as exact numbers, invented nutrients, silent auto-logging) | Violates deterministic-math and provenance principles; overconfidence about hidden oils and portions. | Models parse intent only; values come from sourced records; photo features show ranges and require confirmation (F-P3-01); every number has "show your math". |
| **Silent goal changes or auto-adjusting targets without consent** | Removes user agency; a known frustration with rigid coaching **[Verified — MacroFactor pain point]**. | Suggestions with derivation; changes only on explicit approval; goals are versioned (F-ID-06). |
| **Unknown nutrients displayed as zero** | Creates false deficiencies and false confidence. | `NULL` unknown with coverage labels (NN-02). |
| **Ads, data brokering, affiliate product placement** | Misaligned incentives; privacy harm **[Verified: ad-heavy tiers are a pain point]**. | No ads; no third-party analytics by default; grocery lists have no affiliate links. |
| **Default-on telemetry** | Self-hosters expect zero phone-home; privacy promise. | Local-only success signals; opt-in anonymized benchmark export for studies (PRD §8). |
| **Paywalling basics behind "Pro"** (barcode, trend charts, export) | Core frustration with incumbents **[Verified — MFP barcode, Cronometer Gold]**. | All baseline features are free and open-source. |
| **Gamified restriction badges / before-after body-shaming imagery** | Can reinforce disordered patterns; off-brand. | Calm numbers mode (DB-18); progress photos private and never used for AI without per-photo consent. |
| **AI "coach persona" with simulated empathy** | Anthropomorphic manipulation; trust risk; costs tokens for no task value. | A clear, honest command surface and an activity timeline of what was actually done. |
| **Medical claims or diagnosis** | Not a medical device; liability and harm risk. | Health-information framing, correlation ≠ causation (OPP-09), cautious copy (NN-12). |
| **Bundling merged Open Food Facts data into distributed seed databases** | ODbL share-alike obligations **[Verified]**. | Runtime per-instance cache with attribution (F-NUT-03). |
| **Microservices / gratuitous multi-agent orchestration in v1** | Operational burden for self-hosters; harder correctness. | Modular monolith with one agent loop and typed tools. |

---

## 4. Discovery Operating Cadence

1. **Intake.** Any contributor may propose a backlog entry; it must include every field above. Ideas without a validation experiment are parked, not prioritized.
2. **Triage at each phase boundary.** Re-score Expected Value and Feasibility using measured signals (PRD §8), usability results (PRD §7), and fresh research. Re-verify any **[Unverified]** assumption before an item enters a build slice.
3. **Promotion rule.** An item moves from Experimental Exploration → Recommended Innovation only after its validation experiment passes; Recommended Innovation → build only when it does not threaten a Required Baseline deliverable in the same phase.
4. **Kill rule.** Items whose experiments fail are archived with the result (we keep negative results).
5. **Every major planning milestone** produces a fresh **Opportunities We Didn't Ask For** section (master prompt requirement); this document holds the MVP/Slice 0 edition.

### Research to do before relying on specific items (not verified in this pass)
- iOS installed-PWA behaviour for screen wake-lock and background timers (DB-15, F-TRN-10).
- Competitor export formats (DB-17).
- Open Food Facts contribution API and terms (DB-33).
- Selection of an open encryption format/library for bundles (DB-10) — architecture ADR.
- Reference-intake datasets and licensing for the gap radar (DB-07, D-12).
- Evidence review for fueling heuristics content (DB-12).

---

### Change log
- **v0.1 (2026-11-30):** Initial edition — 16 opportunities, 33 backlog entries, exclusions list, discovery operating cadence.
