# 05 — Design Concepts & UX Specification

> **Track C deliverable for Cadence** (working codename). Companion files: [`06-interaction-flows.md`](./06-interaction-flows.md) (annotated flows) and [`design-concepts-showcase.html`](./design-concepts-showcase.html) (interactive prototype of all three concepts).
>
> **How claims are labelled in this document**
>
> | Label | Meaning |
> |---|---|
> | **Required Baseline** | Must ship in MVP. Comes from `00-master-prompt.md`. |
> | **Recommended Innovation** | Not asked for verbatim; we recommend shipping it in MVP because it lowers interaction cost or raises trust. |
> | **Experimental Exploration** | Ship behind a flag or as a prototype only. Needs a validation experiment before it becomes default. |
> | *Hypothesis* | A number or behavioural claim that has **not** been measured. Every tap count, latency and preference claim here is a hypothesis until the usability runs in §7 are done. |
>
> **Seed data.** Every screen uses one consistent fictional day (Mon 30 Nov 2026, week 2 of a 6-session rotation, 2,450 kcal target). Per-100 g food values are illustrative samples written in the style of USDA SR Legacy records; the FDC IDs shown are placeholders to be replaced by fixture-verified records (Track B owns nutrition fixtures).

---

## 1. Shared design principles

These hold for all three concepts. They are what makes Cadence feel like one instrument regardless of skin.

1. **Input first, never chat first.** The command surface is always on screen and always the same shape. Results appear as *receipts* attached to the data they changed, not as a transcript.
2. **Three questions before anything else.** Today answers *Where am I? Am I on track? What next?* in that order, each in one glance.
3. **One accent, earned.** The accent marks exactly two things: the primary action and the thing that just changed. Semantic colour (ok / attention / error) is separate and always paired with a glyph or line style.
4. **Unknown is not zero.** `—` (unknown), `0` (measured zero) and `~` (estimated) are three different things with three different visual encodings (§5.4). Totals that include unknowns say so.
5. **Every number can show its math.** Tapping a value opens provenance: source, basis, formula, revision history.
6. **Manual is a peer, not a fallback screen.** Every agent action has a manual path of bounded length that works offline and with no model configured.
7. **Reversible by default.** Additions auto-execute (if the user opted in) and show undo. Destructive or high-impact changes ask first.
8. **No shame mechanics.** No streak flames, no red "over" states, no missed-day guilt. Gaps are described as *data completeness*, which is true and useful.
9. **Accessible at the gym.** 44×44 px minimum targets, AA contrast for all text, AAA for primary numerals, full keyboard paths on desktop, and `prefers-reduced-motion` respected everywhere.

---

## 2. Three design concepts

The concepts differ in philosophy, typography, layout topology, information architecture and interaction cadence. They are not recolours of one layout. Open the showcase and use **Compare Side-by-Side** to see the same state rendered three ways.

### 2.1 Concept 1 — "Atelier" (editorial precision instrument)

**Status:** Required Baseline IA, original visual system.

| Dimension | Decision |
|---|---|
| **Philosophy** | A well-made measuring instrument presented like a printed page. Calm enough to open every morning for years. |
| **Surfaces** | Warm mineral alabaster (`#F4F1EA`) in light, deep obsidian (`#121110`) in dark. No pure white, no pure black. |
| **Accent** | Architectural terracotta: `#C84B31` light, `#E06348` dark. |
| **Typography** | Geometric/neo-grotesk sans for words (`Avenir Next` → `Segoe UI Variable` → system). Monospaced tabular numerals for every quantity (`ui-monospace`, `SF Mono`, `Cascadia Mono`). Uppercase 11 px tracked labels with a numbered index (`01`, `02`, `03`). |
| **Layout topology** | Single editorial column on mobile; sidebar + main column + context rail on desktop. Hairline rules divide sections. Cards are avoided; the only elevated objects are the Command Pill and its drawer. |
| **Information architecture** | The five baseline screens: `Today`, `Nutrition`, `Training`, `Progress`, `Activity`, with `Settings` secondary. Bottom tab bar on mobile, sidebar on desktop. |
| **Interaction cadence** | Slow read, quick act. One primary action per section. Depth comes from progressive-disclosure drawers that rise from the Command Pill or slide in from the desktop rail. |
| **Signature components** | Command Pill (floating, 52 px, persistent). Command receipt drawer. Numbered question sections. Revision badge (`rev 2`). |

**Strengths.** Most legible answer to the three questions. Lowest learning cost because the IA is conventional. Ages well.

**Risks.** Lower information density than MacroFactor or Cronometer; power users may want more per screen. The editorial whitespace costs one extra scroll on Nutrition when the day has six or more entries (*hypothesis*).

### 2.2 Concept 2 — "Chronicle" (command-first unified daily stream)

**Status:** Experimental Exploration. **This concept deliberately challenges the five-screen IA.**

| Dimension | Decision |
|---|---|
| **Philosophy** | A day is one thing. Food, training, weight and agent actions happen on the same timeline, so show one timeline. |
| **Surfaces** | Swiss gallery monochrome: `#FAF9F7` light, `#0D0E10` dark. |
| **Accent** | Signal cobalt: `#2563EB` light, `#60A5FA` dark. Calm sage and amber are reserved for the three status rings. |
| **Typography** | Tight bold grotesk (`Helvetica Neue` → `Arial Nova` → `Liberation Sans`) for words and numerals; small monospace for timestamps and metadata only. |
| **Layout topology** | Mobile: status rings, then a vertical time-spined stream, then a docked Command Workbench. Desktop: stream column, workbench column, lens column. There is no tab bar and no sidebar. |
| **Information architecture** | **One living stream + one persistent Command Workbench + four contextual Lenses** that slide over the stream: *Intake Lens*, *Active Session Console*, *Expenditure & Trend Lab*, *Audit / Activity Inspector*. |
| **Interaction cadence** | Fast and conversational without being a chat. The past sits above a cobalt "now" line; plans and suggestions sit below it as dashed nodes. Acting on a plan moves it above the line. |
| **Signature components** | Now line. Status rings that double as the three questions and as lens launchers. Slide-over lenses. Segmented completeness bar (solid / dashed / hatched). |

#### 2.2.1 Zero-lost-function map

Every capability of the five-screen baseline has exactly one home in Chronicle.

| Baseline screen → capability | Where it lives in Chronicle | How it is reached |
|---|---|---|
| **Today** → where am I / on track / what next | Status rings (top) and the first dashed node below the now line | Always visible |
| **Today** → planned workout, quick actions | Planned nodes below the now line, each with its own action button | Scroll 0 |
| **Today** → contextual insight | Insight node in the stream at the time it was generated | Stream |
| **Nutrition** → food diary | Meal events in the stream, expandable inline | Tap event |
| **Nutrition** → macro and micro summaries, completeness | **Intake Lens** | Ring 1, `I`, or lens bar |
| **Nutrition** → search, barcode, repeat, recipe | Workbench quick actions and Intake Lens toolbar | Workbench |
| **Training** → templates, rotation, start session | Planned session node; rotation view inside the Session Console when idle | Node / `S` |
| **Training** → live set logging, rest timer | **Active Session Console** (covers most of the mobile viewport while a session is active; the status rings stay visible) | Start |
| **Training** → history, PRs, progression | Session events in the stream; per-exercise history in the Trend Lab | Stream / `T` |
| **Progress** → weight trend, expenditure, strength trends | **Expenditure & Trend Lab** | Ring 2, `T` |
| **Progress** → body measurements | Trend Lab tab; weigh-ins are also stream events | `T` |
| **Activity** → command inbox, audit timeline, undo | **Audit / Activity Inspector**. Agent actions are also inline in the stream next to what they changed. | `A` |
| **Activity** → pending confirmations | Pinned above the now line as "needs you" nodes | Stream |
| **Settings** | Avatar menu in the top bar (desktop) or long-press on the date (mobile), plus `⌘,` | Secondary |
| **Past and future days** | Date scrubber. The stream is per-day; horizontal swipe or `‹ ›` changes day. | Top bar |

No baseline function is removed. Two things change shape: (1) there is no place called "Nutrition" to *go to*, only a lens to *open*; (2) cross-day analysis lives entirely in the Trend Lab because the stream is day-scoped.

#### 2.2.2 Trade-offs against the five-screen baseline

| | Five screens (Atelier / Kinetic) | Unified stream (Chronicle) |
|---|---|---|
| **Wayfinding** | Familiar. "Where is my food log?" has an obvious answer. | Must be learned. Lenses are discoverable only if the lens bar is noticed. |
| **Compound commands** | A command that touches food and training lands on two screens; the receipt has to link out. | Both results land in one stream, adjacent in time. Strong fit for an agentic product. |
| **Context switching** | A tab change replaces the whole view. | A lens overlays the day; dismissing it returns to the exact scroll position. |
| **Long days** | Each screen stays short. | A 12-event day needs scrolling or collapsing; "now" must stay anchored. |
| **Deep analysis** | Progress is a first-class destination. | Trend Lab is a lens; on mobile it feels modal. Weaker for long exploration sessions. |
| **Desktop** | Sidebar wastes width on navigation. | Three working columns use the width for content. Strongest desktop layout of the three. |
| **One-handed mid-set** | Training tab is one thumb tap. | Console auto-opens on Start, but dismissing it by accident costs a tap to return. |
| **Accessibility** | Landmarks map cleanly to screens. | Needs careful focus management for slide-overs and a "skip to now" control. |
| **Implementation** | Five routes, conventional. | One route with four overlay states and URL-synced lens state; more state to get right. |

*Hypothesis:* Chronicle reduces taps for compound and cross-domain tasks and increases time-to-first-success for first-week users. Both need measuring.

#### 2.2.3 Reversible experiment for the IA question

The IA choice is isolated behind one shell component so it can be tested without forking the product.

- **Mechanism.** A `shell` preference with values `tabs` (default) and `stream`. Both shells render the *same* routes, domain components, command surface and data layer. Lenses and screens are the same components mounted in different containers. Switching is instant and loses no data.
- **Design.** Within-subject crossover: each participant uses shell A for 7 days, then shell B for 7 days, order counterbalanced. Self-hosted single-user installs can opt in from Settings → Appearance → "Try the stream layout".
- **Primary metrics.** Interaction steps per logged entry; seconds from app open to first successful log; number of navigation actions per session; error/undo rate.
- **Secondary.** Task success in a scripted 8-task hallway test (§7), SUS score, free-text preference.
- **Decision rule (proposed).** Adopt `stream` as default only if it is at least 15 % better on steps-per-entry **and** not worse on first-week time-to-first-success, with at least 8 participants. Otherwise keep `tabs` and ship `stream` as an opt-in.
- **Privacy.** Metrics are computed locally and shown to the user. Nothing leaves the instance unless the user exports it.
- **Rollback.** Flip the preference. No migration.

### 2.3 Concept 3 — "Kinetic" (gym-floor and kitchen tactile ergonomics)

**Status:** Required Baseline IA, re-zoned for one-handed use. Recommended as the **active-session mode**.

| Dimension | Decision |
|---|---|
| **Philosophy** | Built for a sweaty thumb and a phone propped against a kettle. Read at the top, act at the bottom. |
| **Surfaces** | Matte chalk (`#EEECE6`) light, graphite (`#17181A`) dark. |
| **Accent** | Kinetic amber: `#D97706` light, `#F59E0B` dark. Used as a fill with dark ink on top, never as light-theme text. |
| **Typography** | Condensed industrial numerals and headers (`DIN Alternate` / `DIN Condensed` → `Bahnschrift` → `Roboto Condensed`), system sans for sentences. Uppercase tracked labels. Hero numerals up to 92 px. |
| **Layout topology** | Ruled grid. Two-pixel structural rules and one-pixel hairlines; square corners; zero rounded cards. The top ~55 % of the mobile screen is display, the bottom ~45 % is controls. |
| **Information architecture** | Same five screens as the baseline, as an uppercase text rail. Each screen is split into a read zone and a thumb zone. |
| **Interaction cadence** | Staccato. Every frequent action is one tap on a target at least 52 px tall. No typing is required mid-session. |
| **Signature components** | Quick-Tap Deck (six context-aware tiles; tile 1 is always "what next"). ± steppers. Zero-scroll active-set card. Full-width **Log set** bar. Rest ribbon that takes over the top edge and drains. |

**Strengths.** Best ergonomics for the two highest-frequency physical contexts. Highest contrast and largest targets. Works with gloves-off chalky fingers and at arm's length.

**Risks.** Visually loud for a quiet rest-day check-in. The condensed uppercase voice is less comfortable for long reading (insights, explanations). Dense rules can feel like a spreadsheet on desktop.

---

## 3. Comparison and recommended direction

### 3.1 Comparison matrix

| | **1 · Atelier** | **2 · Chronicle** | **3 · Kinetic** |
|---|---|---|---|
| Visual philosophy | Editorial print | Swiss information design | Industrial instrument panel |
| Words / numerals | Geometric sans / monospace | Bold grotesk / grotesk | System sans / condensed DIN |
| Corner radius | 10–26 px, pill command | 4–6 px, 14 px sheet | 0–3 px |
| Structure | Hairlines + whitespace | Time spine + overlays | Ruled grid |
| IA | 5 screens + Settings | 1 stream + 4 lenses | 5 screens, zoned |
| Navigation (mobile) | Icon tab bar | Lens bar, no tabs | Text rail |
| Navigation (desktop) | Sidebar | Top bar + hotkeys | Top tabs |
| Command surface | Floating pill + drawer | Docked workbench | Bar + Quick-Tap Deck |
| Density | Low–medium | Medium–high | High, large type |
| Best context | Morning/evening review | Desktop, compound commands | Mid-set, at the scale |
| Learning cost (*hyp.*) | Lowest | Highest | Low |
| Main risk | Under-dense for power users | Unfamiliar wayfinding | Loud when idle |
| Agentic fit | Good: receipt drawer | Best: results land in one stream | Good: voice + one-tap confirm |
| Accent AA as text (light) | No (4.1:1) → use `accent-ink` | Yes (4.9:1) | No (2.7:1) → fill only |

### 3.2 Recommended direction: Atelier shell, Chronicle grammar, Kinetic session mode

**Recommendation.** Ship **Atelier** as the default shell and visual system, and blend in the best structural idea from each of the other two.

| From | What we take | Where it shows up | Status |
|---|---|---|---|
| **Atelier** | Visual system, tokens, five-screen IA, Command Pill, receipt drawer | Whole product | Required Baseline |
| **Chronicle** | *Receipt-attached-to-data* grammar; the now line; planned items as dashed nodes; completeness bar | `Activity` is built as the Chronicle stream. `Today` → "What next" uses dashed planned rows. Desktop context rail shows the live stream. | Recommended Innovation |
| **Chronicle** | Full unified-stream shell | `shell = stream` preference, opt-in | Experimental Exploration (§2.2.3) |
| **Kinetic** | Thumb-zone split, ± steppers, Log-set bar, rest ribbon, Quick-Tap Deck | **Session mode**: entered automatically when a workout is active, and available as a "Large controls" density preference for Nutrition (kitchen use) | Recommended Innovation |

**Why this blend and not a single concept.**

1. **Agentic-first needs trust before speed.** Atelier's calm surfaces and visible receipts make auto-executed writes feel inspectable. That is the precondition for users opting in to auto-execute at all.
2. **The five-screen IA is the low-risk default.** It is what the master prompt specifies and what users of Hevy and MacroFactor already understand. Chronicle's stream may well be better, but that is an empirical claim, so it ships as a reversible experiment instead of a bet.
3. **Context changes ergonomics more than taste does.** Nobody wants editorial whitespace while holding a barbell, and nobody wants 92 px condensed numerals over coffee. Mode-switching by context (active session → Kinetic geometry) gives each context the right tool while keeping one token set.
4. **One token architecture, three geometries.** All three concepts use the same token *names* (§5). Session mode swaps radius, type and density tokens; it does not introduce a second design system.

**Blend rules (so the result does not look like three apps).**

- Colour, accent and semantic tokens never change between modes. Session mode keeps terracotta; it does not switch to amber.
- Session mode changes only: `radius-*` → 2–4 px, numerals → condensed display face, control height → 72 px, hairlines → structural rules.
- The Command Pill is present in every mode and screen. In session mode it docks full-width above the tab bar instead of floating.
- Entering and leaving session mode is a state change, not a navigation: the tab bar stays, and `Training` remains the selected tab.

---

## 4. High-fidelity screen specifications

Specified for the **recommended direction** (Atelier shell). Differences for the Chronicle and Kinetic variants are noted per screen. All measurements are CSS px.

### 4.1 Frames

**Mobile — 390×844, installed PWA (`display-mode: standalone`)**

| Zone | Height | Notes |
|---|---|---|
| Safe-area top | `env(safe-area-inset-top)` (47–59 px) | Status bar. No content. `viewport-fit=cover`. |
| Header | 78 | Eyebrow (11 px caps) + title (34 px). Right slot: sync badge or screen total. |
| Content | flexible (~560 at 844) | Scrolls. 26 px side gutters. Scroll content is padded so the last row clears the dock. |
| Command dock | 68 | Command Pill 52 px + 8 px padding. Suggestion chips and rest pill stack above it. |
| Tab bar | 49 | Five tabs, each ≥ 74×46 px. Icon 20 px + 10 px label. |
| Safe-area bottom | `env(safe-area-inset-bottom)` (34 px) | Home indicator. Background continues; no controls. |

The showcase draws simplified chrome (47 px top, 26 px bottom). Production uses the `env()` insets.

**Desktop — 1440×900**

| Zone | Size | Notes |
|---|---|---|
| Sidebar | 232 wide | Wordmark, five destinations, Settings, instance status. Collapses to a 64 px icon rail below 1180 px. |
| Main | fluid, 56 px padding, content max 840 | Header (eyebrow + 54 px title), then screen content. |
| Context rail | 368 wide | Command receipt, session plan, or live activity. Hidden below 1180 px (becomes a drawer). |
| Command Pill | 680×60, centred in Main, 26 px from bottom | `⌘K` focuses it from anywhere. `Esc` blurs and closes the receipt. |

**Breakpoints.** `< 600` mobile; `600–1179` tablet (tab bar becomes icon rail, rail becomes drawer); `≥ 1180` desktop.

### 4.2 Today

Answers the three questions, in order, without scrolling at 390×844.

**Mobile**

| # | Block | Content | Behaviour |
|---|---|---|---|
| H | Header | `MON 30 NOV · WEEK 2` / **Today** / sync badge | Tap date → day picker. Badge shows `Synced`, `Offline · 3 queued`, or `Syncing…`. |
| 01 | **Where am I** | Hero numeral: kcal remaining (58 px mono). 3 px meter. Three macro columns with 2 px bars. | Tap hero → Nutrition. Tap a macro → provenance drawer for that total. If any logged item has unknown energy, the hero shows `≥` and a dotted underline. |
| 02 | **Am I on track** | Status word + dot (`On track` / `Ahead` / `Behind pace` / `Not enough data`). One sentence. 132×62 sparkline: raw dots, trend line, confidence band. | Tap → Progress. Status is computed from trend rate vs goal rate with a tolerance band; it never turns red. |
| 03 | **What next** | Up to two rows. Row = title, one-line detail, one action button. First row has the filled accent button. | Deterministic ordering (below). Row tap = the action. |
| D | Dock | Command Pill. | Persistent. |

*"What next" ordering (deterministic, no LLM):* (1) a pending confirmation; (2) an unlogged meal whose usual time has passed; (3) today's planned session if not started; (4) a weigh-in if none today and the user usually weighs in; (5) next meal suggestion from repeat history. Show the top two.

**Desktop**

| Zone | Content |
|---|---|
| Main header | Eyebrow, **Today**, then a 30 px one-sentence lede that answers all three questions in words: "**1,182 kcal** left. Trend is **on pace**. **Pull** is next, at 18:00." |
| Main grid | Two columns: `01 Where am I` (1.2fr) and `02 Am I on track` (1fr, 300 px sparkline). `03 What next` spans both, its rows laid out two-up. |
| Context rail | Live Activity excerpt (last four events) with the Chronicle now line. |

**Variants.** *Chronicle:* the three answers are the three status rings; "what next" is the first dashed node. *Kinetic:* one hero cell (92 px), a two-up row (trend + sparkline), a "what next" cell, then the Quick-Tap Deck.

### 4.3 Nutrition

**Mobile**

| Block | Content | Behaviour |
|---|---|---|
| Header | **Nutrition** / `1,268 / 2,450 kcal` | Swipe horizontally or tap date to change day. |
| Macro strip | Protein, carbs, fat: value / target, 2 px bar | Tap → provenance for that total. |
| Diary | One block per meal: time (mono), name, kcal. Collapsed line lists items. Expanded shows item rows: name, grams, kcal. Revision badge when `rev > 1`. | Tap meal → expand. Tap item → provenance. Tap grams → inline numeric edit. Swipe left → delete (confirm). Long-press → move / duplicate. |
| Micronutrients | `14/22 known`. Four pinned nutrients. Legend line. | Tap → full micronutrient drawer (Flow 4). |
| Suggestion chips | Up to three: repeat meals, "Scan", last command | Above the pill. One tap logs a repeat with undo. |
| Command receipt | Rises from the pill after a command: transcript, parsed action summary, disambiguation chips, revision diff, optional oil prompt, Undo, Show math. | Non-modal. Auto-collapses to a toast after 8 s or on scroll. Stays if it contains a question. |

**Desktop**

| Zone | Content |
|---|---|
| Main | Two columns. Left: diary with items expanded by default. Right: macro strip and micronutrient panel. |
| Context rail | Command receipt (or an idle explanation). Provenance opens as a 480 px slide-over from the right edge. |
| Keyboard | `⌘K` command, `/` search foods, `R` repeat last meal, `E` edit focused item, `⌘Z` undo, arrow keys move between items. |

**Variants.** *Chronicle:* Intake Lens over the stream; meals stay visible above it. *Kinetic:* four-row macro table with 8 px bars, 44 px meal rows, receipt docked in the thumb zone, 1-tap repeat rows, SCAN tile next to the prompt.

### 4.4 Training

Two states: **idle** (plan) and **active** (session mode).

**Mobile — idle**

| Block | Content |
|---|---|
| Header | **Training** / cycle marks (six ticks, current in accent) |
| Next session | Name, "Session 4 of 6", exercise list with last-time summary, **Start** button |
| Rotation | Two-week grid: 14 cells, six sessions placed, completed ones struck through, today filled. The rotation advances by *sequence*, not by calendar: skipping a day never skips a session. |
| Library | Templates and exercises (search, create) |

**Mobile — active (session mode, Kinetic geometry with Atelier colour)**

| Zone | Height | Content | Behaviour |
|---|---|---|---|
| Rest ribbon | 46 | `SET 3 OF 4 · READY` + elapsed, or `REST 2:30` + `+30` + `Skip` with a draining bar | Timer is derived from an absolute end timestamp, so it survives backgrounding. |
| Exercise | ~90 | `1/5`, exercise name (44 px condensed) | Tap name → history and notes. Swipe horizontally → previous/next exercise. |
| Reference | flexible | Target (`4 × 6–8 at RIR 2`) and last session (`8 · 7 · 6 · 6 at BW +10`) | Read-only. Absorbs spare height so controls stay at the bottom. |
| Set strip | 54 | One pill per set: reps × load, ✓ when logged, accent underline on the active one | Tap a logged pill → un-log / edit. Tap an unlogged pill → make it active. |
| Load type | 44 | `Bodyweight` · `+ Added` · `− Assisted` | Explicit. Changes the stepper label and the effective-load line. |
| Load stepper | 74 | `−` · **+10.0 kg** · `+`, with `78.4 + 10 = 88.4 kg effective` | Step 2.5 kg (configurable per exercise). Long-press repeats. Tap the value → numeric keypad. |
| Reps stepper | 74 | `−` · **7** · `+`, with `last time 6` | Step 1. |
| RIR | 50 | `0 1 2 3 4+` | Optional; pre-filled from target. |
| **Log set** | 70 | Full-width accent bar: `LOG SET 3 · 7 × BW +10 · RIR 2` | One tap logs, starts rest, advances the active set. |
| Command | 56 | Docked bar + mic | "8 at plus 10, two in reserve" |
| Tab bar | 44 | | |

Everything from the set strip down fits in the bottom 60 % of the screen. **No scrolling is needed to log a set.** *(Implementation note: `design-concepts-showcase.html` demonstrates Atelier's table-based set rows in the mobile Training state for pure-Atelier contrast; in the shipped build per §4.8, active workout sessions adopt Kinetic's thumb-zone stepper geometry automatically.)*

**Desktop**

| Zone | Content |
|---|---|
| Main | Exercise header, load-type segmented control, set table (`#`, last time, load, reps, RIR, tick), RIR selector. `Space` logs the active set; `↑↓` change reps; `⇧↑↓` change load; `1–5` set RIR; `N` next exercise. |
| Context rail | Session plan (all exercises, progress), then history for the current exercise. |
| Dock | Rest pill above the Command Pill. |

**Cardio.** Same shell; the stepper zone is replaced by time, distance and derived pace fields with a start/stop control. Out of scope for the showcase.

### 4.5 Progress

Not prototyped in the showcase; fully specified here.

**Mobile**

| Block | Content | Behaviour |
|---|---|---|
| Header | **Progress** / range selector `2W · 6W · 3M · 1Y` | Range applies to all charts. |
| Weight | 342×180 chart: raw weigh-ins (dots), Kalman trend (2 px accent line), confidence band (accent at 16 %), goal-rate guide (dashed). Caption states rate and band width. | Drag to scrub: tooltip shows date, raw, trend, ±band. Tap → Flow 4 drawer. |
| Expenditure | `2,790 ± 110 kcal` with a one-line "how" and a **Show your math** link | Opens the TDEE inspection drawer. During cold start shows "Estimating from formula — 6 of 14 days observed". |
| Intake vs target | 14 bars; low-completeness days drawn hatched and excluded from the mean | Tap a bar → that day in Nutrition. |
| Strength | Per-exercise list: best recent set, estimated 1RM trend sparkline, PR badge when earned | Tap → exercise detail with full set history. |
| Completeness | "11 of 14 days fully logged" as a neutral fact | No streaks. No penalties. |
| Measurements | Optional. Latest value and delta per measurement. | |

**Desktop.** Main: weight chart (800×320) with expenditure panel beside it; below, intake bars and strength table. Rail: "Show your math" pinned open. Hover gives a crosshair and tooltip; arrow keys move the cursor one day; `Home/End` jump to range ends. Every chart has a "View as table" toggle.

**Variants.** *Chronicle:* this is the Expenditure & Trend Lab lens. *Kinetic:* stacked ruled panels, 46 px numerals, charts without fills.

### 4.6 Activity

The command inbox and audit timeline. **Not a chat transcript.** Built with Chronicle's stream grammar in every concept.

**Mobile**

| Block | Content | Behaviour |
|---|---|---|
| Header | **Activity** / filter chips: `All · Needs you · Agent · Manual · MCP · Sync` | |
| Needs you | Pinned section: pending confirmations, ambiguity questions, sync conflicts, (Phase 2) suggestions | Each has explicit choices. Empty state: "Nothing needs you." |
| Timeline | Reverse-chronological rows: time, actor glyph (voice / text / tap / MCP client / rule), plain-language summary, affected record, revision number | Tap → detail: original utterance, parsed tool calls, arguments, result, tokens and cost for agent rows, before/after diff. |
| Row actions | **Undo** while reversible; **Open record**; **Report a wrong parse** (saves a local eval fixture, opt-in) | Undo creates a compensating revision; history is never deleted. |
| Cost footer | "Today: 14 agent runs · 9.2k tokens · $0.004" or "Local model · no cost" | Tap → Settings → Model connection. |

**Desktop.** Main: timeline as a table with sortable columns (time, actor, action, record, status). Rail: selected row detail with the diff and raw tool invocation JSON (collapsed by default).

### 4.7 Settings (secondary)

Reached from the sidebar foot (desktop) or the avatar in the Today header (mobile). One column of plain rows, each drilling into a short page. No dense walls.

| Section | Contents |
|---|---|
| Profile & units | Name, units (kg/lb, kcal/kJ), timezone, week start |
| Goals | Weight goal and rate, calorie/macro targets (manual or adaptive), training rotation |
| Assistant | Model connection (hosted key or local endpoint), status and test button, autonomy level (ask always / auto-add low-risk / custom), token and cost view. **Explains plainly that consumer chat subscriptions are not API keys.** |
| Voice | STT adapter, microphone permission state, push-to-talk vs toggle |
| Food sources | USDA (on), Open Food Facts (opt-in runtime fetch, with licence note), source priority |
| Connected assistants (MCP) | Clients, scopes, last used, revoke |
| Data | Export (CSV/JSON), import, backup/restore, delete account, consent records |
| Notifications | Phase 2: per-category opt-in, quiet hours, frequency caps |
| Appearance | Theme (system/light/dark), density (comfortable / large controls), reduce motion, **layout shell (tabs / stream)** |
| About | Version, licence, known limitations |

### 4.8 Where to see each screen in the showcase

| Screen | Atelier | Chronicle | Kinetic |
|---|---|---|---|
| Today | mobile + desktop | mobile + desktop (with Trend Lab) | mobile + desktop (with rotation grid) |
| Nutrition + voice preview | mobile + desktop | mobile + desktop (Intake Lens) | mobile + desktop |
| Training (active set) | mobile + desktop | mobile + desktop (Session Console) | mobile + desktop |
| Progress, Activity, Settings | spec only (§4.5–4.7) | Trend Lab shown on desktop Today | spec only |

---

## 5. Design tokens (Figma-ready)

Token names are shared across concepts. The **Atelier** values are the recommended production set. Chronicle and Kinetic values are provided so the experiment shell and session mode can be themed from the same variables.

Suggested Figma structure: one collection `Cadence/Colour` with modes `Light` and `Dark`; one collection `Cadence/Geometry` with modes `Comfortable` and `Session`; text styles named as in §5.5.

### 5.1 Surfaces and ink

| Token | Role | Atelier L | Atelier D | Chronicle L | Chronicle D | Kinetic L | Kinetic D |
|---|---|---|---|---|---|---|---|
| `bg-canvas` | App background | `#F4F1EA` | `#121110` | `#FAF9F7` | `#0D0E10` | `#EEECE6` | `#17181A` |
| `bg-surface` | Rails, docked bars | `#FBF9F4` | `#1A1917` | `#FFFFFF` | `#15171A` | `#F6F4EF` | `#1E2023` |
| `bg-elevated` | Pill, drawers, sheets | `#FFFFFF` | `#24221F` | `#FFFFFF` | `#1C1F23` | `#FFFFFF` | `#26292D` |
| `bg-sunken` | Wells, active row, diff card | `#EAE6DC` | `#0B0A09` | `#F0EEEA` | `#08090A` | `#E2DFD7` | `#0F1011` |
| `text-primary` | Values, titles | `#1C1A17` | `#F2EEE6` | `#0D0E10` | `#F4F4F2` | `#16171A` | `#F3F1EA` |
| `text-secondary` | Body, details | `#55504A` | `#BDB6AA` | `#4A4D55` | `#B4B8C0` | `#474A50` | `#B9B6AD` |
| `text-muted` | Labels, timestamps, `—` | `#6A645A` | `#979083` | `#666A73` | `#8B909A` | `#5E6268` | `#93918A` |
| `border-hairline` | 1 px dividers | `#DCD6C9` | `#302D29` | `#E2E0DA` | `#282C32` | `#BDB9AE` | `#3B3E43` |
| `border-rule` | 2 px structural (Kinetic / session mode) | — | — | — | — | `#16171A` | `#F3F1EA` |

### 5.2 Accent and semantic states

| Token | Role | Atelier L | Atelier D | Chronicle L | Chronicle D | Kinetic L | Kinetic D |
|---|---|---|---|---|---|---|---|
| `accent` | Fills, chart trend, active indicator | `#C84B31` | `#E06348` | `#2563EB` | `#60A5FA` | `#D97706` | `#F59E0B` |
| `accent-ink` | Accent used as **text** or thin icon | `#A93A22` | `#EC8168` | `#1D4ED8` | `#60A5FA` | `#8F4A00` | `#F59E0B` |
| `on-accent` | Text on an accent fill | `#FFFFFF` | `#1A0B07` | `#FFFFFF` | `#0B1220` | `#16171A` | `#16171A` |
| `state-ok` | On track, logged, synced | `#3F6B4F` | `#8FB89A` | `#44705A` | `#86B79A` | `#2F6B45` | `#7FBF95` |
| `state-attention` | Needs a look; never "bad" | `#8A5A00` | `#D9A441` | `#96590A` | `#E0B252` | `#8F4A00` | `#F59E0B` |
| `state-error` | Failed write, tool failure | `#A3261B` | `#F08A7C` | `#B42318` | `#F28B82` | `#B3261E` | `#F28B82` |
| `state-offline` | Queued, not yet synced | `text-muted` + dashed outline | same | same | same | same | same |

Rules: semantic colour is never the only signal. `state-ok` pairs with a dot or ✓, `state-attention` with a ring or `!`, `state-error` with an icon and text, `state-offline` with a dashed outline and a count.

### 5.3 WCAG contrast pairings

Ratios computed with the WCAG 2.x relative-luminance formula from the hex values above. AA = 4.5:1 for normal text, 3:1 for large text and UI components. AAA = 7:1.

| Pair | Atelier L | Atelier D | Chronicle L | Chronicle D | Kinetic L | Kinetic D |
|---|---|---|---|---|---|---|
| `text-primary` on `bg-canvas` | 15.4 AAA | 16.3 AAA | 18.4 AAA | 17.5 AAA | 15.2 AAA | 15.7 AAA |
| `text-secondary` on `bg-canvas` | 7.1 AAA | 9.4 AAA | 8.0 AAA | 9.7 AAA | 7.5 AAA | 8.8 AAA |
| `text-muted` on `bg-canvas` | 5.2 AA | 6.0 AA | 5.2 AA | 6.0 AA | 5.2 AA | 5.6 AA |
| `text-muted` on `bg-sunken` | 4.7 AA | 6.3 AA | 4.7 AA | 6.2 AA | 4.6 AA | 6.0 AA |
| `text-muted` on `bg-elevated` | 5.9 AA | 5.0 AA | 5.4 AA | 5.2 AA | 6.1 AA | 4.6 AA |
| `accent` on `bg-canvas` | **4.1 — large/UI only** | 5.4 AA | 4.9 AA | 7.6 AAA | **2.7 — fill only** | 8.3 AAA |
| `accent-ink` on `bg-canvas` | 5.6 AA | 7.1 AAA | 6.4 AA | 7.6 AAA | 5.7 AA | 8.3 AAA |
| `accent-ink` on `bg-sunken` | 5.1 AA | 7.5 AAA | 5.8 AA | 7.8 AAA | 5.0 AA | 8.9 AAA |
| `on-accent` on `accent` | 4.7 AA | 5.5 AA | 5.2 AA | 7.4 AAA | 5.6 AA | 8.4 AAA |
| `state-ok` on `bg-canvas` | 5.4 AA | 8.5 AAA | 5.4 AA | 8.5 AAA | 5.4 AA | 8.3 AAA |
| `state-attention` on `bg-canvas` | 5.3 AA | 8.4 AAA | 5.4 AA | 9.8 AAA | 5.7 AA | 8.3 AAA |
| `state-error` on `bg-canvas` | 6.5 AA | 7.8 AAA | 6.3 AA | 8.1 AAA | 5.5 AA | 7.4 AAA |

Binding consequences:

- In Atelier light, `accent` (`#C84B31`) may be used for fills, bars, large numerals (≥ 24 px) and focus rings, **not** for body-size text. Use `accent-ink`.
- In Kinetic light, `accent` (`#D97706`) is a fill colour only. Text on it is `on-accent` (dark).
- `border-hairline` is decorative (about 1.3:1). Any boundary that conveys state or defines an input must also use `text-muted` or stronger for its border (≥ 3:1), as the Chronicle command input and Kinetic rules do.
- These ratios are computed, not audited in a browser with real fonts. An axe/Lighthouse pass on the built UI is still required (§9).

### 5.4 Data-state encoding: known, zero, estimated, unknown

| State | Token | Text | Bar / chart | Aria / tooltip | Arithmetic |
|---|---|---|---|---|---|
| **Known** | `data-known` | Plain `text-primary` numeral: `18 g` | Solid fill | value + unit | Summed |
| **Measured zero** | `data-zero` | `0 g` in `text-primary`, never dimmed | Empty track with a 2 px start tick | "0 grams, measured" | Summed as 0 |
| **Estimated** | `data-estimated` | `~` prefix, italic, 1 px **dashed** underline: `~9.2 mg` | Dashed outline, no fill | "about 9.2 milligrams, estimated from …" | Summed; total inherits `~` |
| **Unknown** | `data-unknown` | Em dash `—` in `text-muted` with 1 px **dotted** underline | 135° hatch (1.5 px line, 4 px pitch) | "Unknown in source. Not counted as zero." | **Excluded.** Total shows `≥` prefix and "n of m known". |
| **User-overridden** | `data-override` | Value + small `✎` | Solid | "Edited by you on …" | Summed |
| **Queued (offline)** | `data-queued` | Value + dashed outline chip `queued` | — | "Saved on this device, not yet synced" | Summed locally |

Three independent channels distinguish the states: **glyph** (`~`, `—`, `≥`, `✎`), **line style** (solid / dashed / dotted / hatch) and **weight/colour**. None relies on hue.

Completeness bar: one segment per tracked nutrient; solid = known, dashed outline = estimated, hatched = unknown; caption "14 known · 3 estimated · 5 unknown".

### 5.5 Type scale

All numerals use `font-variant-numeric: tabular-nums`. Atelier additionally sets numerals in the monospace stack. Sizes are mobile / desktop.

| Style | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|
| `display-hero` | 58 / 58 · 76 / 76 | 400 (mono) | −0.05em | Calories remaining |
| `display-title` | 34 / 36 · 54 / 56 | 500 | −0.025em | Screen title |
| `display-lede` | — · 30 / 37 | 400 | −0.02em | Desktop Today sentence |
| `heading` | 25 / 28 · 38 / 42 | 500 | −0.02em | Exercise name, status word |
| `title` | 16 / 21 · 18 / 24 | 600 | 0 | Meal name, row title |
| `body` | 15 / 20 · 16 / 22 | 400 | 0 | Sentences |
| `detail` | 13 / 18 · 14.5 / 20 | 400 | 0 | Secondary lines |
| `numeral-lg` | 19 / 22 · 23 / 26 | 500 (mono) | −0.03em | Macro values |
| `numeral` | 15 / 20 · 16 / 22 | 400–600 (mono) | 0 | Table values |
| `label` | 11 / 14 | 600, uppercase | +0.12em | Section labels, eyebrows |
| `micro` | 11.5 / 15 | 400 | 0 | Legends, timestamps |

Font stacks (system only; no web fonts are required or loaded):

- **Atelier sans:** `"Avenir Next", "Avenir", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`
- **Atelier numerals:** `ui-monospace, "SF Mono", "Cascadia Mono", "Roboto Mono", Menlo, Consolas, monospace`
- **Chronicle:** `"Helvetica Neue", Helvetica, "Arial Nova", Arial, "Liberation Sans", sans-serif`
- **Kinetic / session display:** `"DIN Condensed", "DIN Alternate", "Bahnschrift", "Roboto Condensed", "Arial Narrow", sans-serif`

Minimum text size is 11 px, used only for uppercase labels and legends. Body never drops below 13 px. Layout must survive 200 % text zoom and iOS Larger Text without clipping (*to verify*).

### 5.6 Spacing, radii, elevation, targets

| Token | Value |
|---|---|
| `space-1 … space-10` | 2, 4, 8, 12, 16, 20, 24, 32, 40, 56 |
| Mobile gutter | 26 (Atelier), 22 (Chronicle), 20 (Kinetic) |
| `radius-sm / md / lg / pill` | Comfortable: 10 / 16 / 22 / 999 · Session: 2 / 3 / 4 / 4 · Chronicle: 4 / 6 / 14 / 6 |
| `elevation-0` | none (default; structure comes from hairlines) |
| `elevation-1` | `0 8px 24px rgb(0 0 0 / .10)` — Command Pill only |
| `elevation-2` | `0 18px 44px rgb(0 0 0 / .18)` — drawers and sheets |
| `scrim` | `text-primary` at 32 % (light) / black at 55 % (dark) |
| `target-min` | 44×44 px hit area for every interactive element |
| `target-session` | 52 px minimum height; 72×74 px steppers; 70 px Log-set bar |
| `focus-ring` | 2 px `accent`, 2 px offset, on `:focus-visible` only |

Where a control is visually smaller than 44 px (a 28 px basis chip, a 36 px RIR button), padding or an invisible hit-slop extends the target to 44 px. The showcase draws visual sizes; production must enforce hit areas (*to verify with an automated target-size check*).

### 5.7 Chart tokens

| Token | Value | Use |
|---|---|---|
| `chart-trend` | `accent`, 2 px, round joins | Kalman / EWMA trend line |
| `chart-band` | `accent` at 16 % opacity | Confidence band |
| `chart-raw` | `text-muted`, r = 2.2–2.5 px dots, no connecting line | Raw observations |
| `chart-now` | `accent`, r = 3.5 px with 2 px `bg-canvas` halo | Latest trend point |
| `chart-target` | `text-secondary`, 1 px, dash 4 4 | Goal rate / target line |
| `chart-grid` | `border-hairline`, 1 px | At most three horizontal gridlines |
| `chart-axis-label` | `micro`, `text-muted`, tabular | |
| `chart-bar` | `text-primary` | Intake bars |
| `chart-bar-partial` | `data-unknown` hatch | Low-completeness days |
| `chart-estimate` | dashed stroke, no fill | Projections, estimated values |

Charts use one hue (the accent) plus ink. Macros are distinguished by position and label, not by three colours. Raw observations and estimates are always drawn differently (dots vs line + band), and every chart caption says which is which. Every chart exposes a text summary via `aria-label` and a "View as table" alternative.

### 5.8 Motion and `prefers-reduced-motion`

| Token | Value | Use |
|---|---|---|
| `motion-micro` | 120 ms, ease-out | Button press, colour change |
| `motion-enter` | 220 ms, `cubic-bezier(.2,.8,.2,1)` | Receipt rise, new row |
| `motion-sheet` | 320 ms, same curve | Drawers, lenses |
| `motion-exit` | 160 ms, ease-in | Dismissal |

Rules:

- Motion explains causality (this row is new; this drawer came from the pill). It never decorates.
- An element animates **once**, when it first appears. Re-rendering after an edit does not replay the entrance.
- Under `prefers-reduced-motion: reduce`: all translate/scale animations are removed; appearance is instant or a ≤ 100 ms opacity change; the rest ribbon updates its width in discrete one-second steps with no easing; sparklines do not draw on; the compound-command demo skips the intermediate step and shows the final state.
- No parallax, no looping animation, no auto-playing motion longer than 5 s.
- Haptics: treat as unavailable on iOS PWAs and never rely on them (*to verify per platform*).

---

## 6. State matrix

Rows are states; columns are surfaces. Each cell is what the user sees and can still do.

| State | Today | Nutrition | Training | Progress | Activity | Command surface |
|---|---|---|---|---|---|---|
| **Zero-data onboarding** | Three questions become three setup rows: "Set a target", "Log a first weigh-in", "Pick a rotation" — each skippable. Hero shows `—`, not `0`. | Empty diary with three example chips and a Scan tile. Macro strip shows targets only. | "No rotation yet": one-tap starter templates or blank session. | Chart frame with axes and the sentence "Trends appear after 3 weigh-ins." No fake data. | "Nothing yet. Everything you or the assistant changes will be listed here, with undo." | Placeholder cycles real examples. First command shows a full preview before executing regardless of autonomy setting. |
| **Offline (queued sync)** | Badge: `Offline · 3 queued`. All values computed from local cache + queue. | Logging works for cached and recent foods. New items carry a dashed `queued` chip. Catalogue search limited to cache, and says so. | Fully functional. Each set is written to the local queue on tick. | Charts render from cache with "as of 12:40". Expenditure is not recomputed offline. | Queued rows listed with dashed outline and "will sync". | Agent unavailable if the model is remote: pill shows "Offline — manual entry and repeats still work" and switches to the manual grammar (Flow 3). |
| **Loading skeleton** | Hairline-ruled skeleton matching final layout: hero block, three bars, two rows. No shimmer under reduced motion. | Macro strip and three diary row skeletons. | Exercise header and four set-row skeletons. Steppers appear immediately with last-known values. | Chart frame with axes first, then data. | Six row skeletons. | Usable immediately; never blocked by data loading. |
| **Missing / incomplete nutrient (`—` vs `0`)** | Hero and macros show `≥` if any item lacks that value; tap explains which item. | Item rows show `—` with dotted underline; totals show `≥` and "n of m known"; completeness bar hatches unknown segments. | n/a | Intake bars for low-completeness days are hatched and excluded from the expenditure mean, with a count. | Provenance detail lists which nutrients were unknown at log time. | Receipt states "protein unknown for 1 item" and offers "Add a value" or "Pick another source". |
| **No-AI-key manual mode** | Identical. "What next" still works (it is deterministic). | Identical. Search, scan, repeat, inline edit all work. | Identical. | Identical. | Shows manual actions only; no agent rows. | Pill becomes structured quick-add: placeholder "Search foods or type `rice 250`", mic hidden. One small "Connect a model" link, shown once, then only in Settings. No nagging. |
| **Error / tool failure** | Affected section shows last good value with "Couldn't refresh · Retry". Other sections unaffected. | Failed write: the row stays with an error outline and "Not saved · Retry · Edit · Discard". The typed text is never lost. | Failed set write falls back to the offline queue automatically and shows `queued`; the session never blocks. | Chart shows last good data with a timestamp and Retry. | Failed agent run row: which tool failed, why, what was and was not written. "Retry", "Do it manually" (opens a pre-filled manual form). | Receipt turns into an error receipt: plain-language cause (timeout, schema mismatch, source unavailable), guarantee line "Nothing was changed" or "1 of 2 steps saved", and the two recovery actions. |

Additional states specified in `06-interaction-flows.md`: microphone permission denied, camera permission denied, barcode not found, sync conflict, model rate-limited, food source unavailable.

---

## 7. Click-count and latency benchmarks (hypotheses to verify)

Nothing in this table has been measured. "Conventional manual" is our estimate of a typical search-select-quantity-confirm flow; it must be re-counted against real competitor builds during the usability runs before any comparative claim is published.

**Counting rule.** One step = one tap, one key chord, or one utterance. Typing a string counts as one step plus its keystrokes, reported separately. Time runs from surface-ready to the record being visible.

| # | Task | Conventional manual (est.) | Cadence — agent path | Cadence — manual path | Target time (P50) | Verify with |
|---|---|---|---|---|---|---|
| B1 | Log a two-item meal with gram weights | 10–14 taps + ~12 keys | **2 steps** (mic, speak) + 0–1 chip | 8 taps + ~8 keys (search ×2, grams ×2) | ≤ 8 s agent · ≤ 25 s manual | Scripted task, n ≥ 8 |
| B2 | Same, then correct one quantity | +4–6 taps | **0 extra** (same utterance) or 2 steps (follow-up) | 2 taps + 3 keys (inline grams) | ≤ 4 s for the correction | Scripted |
| B3 | Repeat a recent meal | 3–5 taps | 2 steps ("same lunch as Thursday") | **1 tap** (repeat chip) | ≤ 2 s | Scripted |
| B4 | Log a packaged food by barcode | 3 taps + scan | n/a | 2 taps + scan + 1 confirm | ≤ 6 s incl. decode | Device test, iOS PWA |
| B5 | Start today's planned workout | 2–3 taps | 2 steps ("start today's workout") | **1 tap** (Today → Start) | ≤ 1 s | Scripted |
| B6 | Log a set identical to the prefill | 1–2 taps | 2 steps | **1 tap** (Log set) | ≤ 300 ms to visible ✓ | Instrumented |
| B7 | Log a set with changed reps and load | 4–8 taps incl. keypad | 2 steps ("8 at plus 12.5") | 3 taps (±, ±, Log set) | ≤ 3 s | Instrumented |
| B8 | Log three sets after the fact | 6–12 taps | **2 steps** (one batch utterance) | 3 taps | ≤ 6 s | Scripted |
| B9 | Log body weight | 3–4 taps + 4 keys | 2 steps ("weight 78.9") | 2 taps + 4 keys | ≤ 5 s | Scripted |
| B10 | Undo the last action | 2–4 taps (find, delete, confirm) | — | **1 tap** (toast) or `⌘Z` | ≤ 300 ms | Instrumented |
| B11 | Find where a number came from | Often impossible | — | **1 tap** on the value | ≤ 400 ms to drawer | Scripted |
| B12 | Desktop keyboard-only meal add | n/a | `⌘K` + sentence + `↵` | `⌘K`, `rice 250`, `↵` (2 chords + 8 keys) | ≤ 6 s | Keyboard-only run |

**Latency budgets (targets, to be measured).**

| Interaction | Budget | Notes |
|---|---|---|
| Tap → visual acknowledgement | ≤ 100 ms | Always local and optimistic |
| Manual write → row visible | ≤ 150 ms | Optimistic; server confirm reconciles |
| Set tick → ✓ and timer start | ≤ 100 ms | Local queue first |
| Mic tap → recording indicator | ≤ 200 ms | After permission is granted |
| End of speech → transcript visible | ≤ 1.5 s hosted STT · ≤ 3 s local | Depends on adapter and hardware |
| Command submit → parsed preview | ≤ 2 s hosted · ≤ 6 s local model | Show progress state after 400 ms |
| Preview → committed (auto-execute) | ≤ 500 ms after tool result | |
| Barcode in frame → decoded | ≤ 1.5 s median | zxing-wasm in a Worker, 150–300 ms cadence |
| Provenance drawer open | ≤ 400 ms | Data already local |
| Offline write | ≤ 50 ms | IndexedDB append |
| Cold PWA launch → Today interactive | ≤ 2.5 s on a mid-range phone | Cached shell + cached day |

**Method.** (1) Automated step counting with Playwright scripts for every row, run in CI so regressions are visible. (2) Hallway usability: 8 participants, think-aloud, the 12 tasks above on an iPhone PWA and a desktop browser. (3) The same tasks on at least two conventional apps, counted with the same rule, before any "fewer steps than X" statement is made. (4) Report medians and ranges; publish the scripts.

---

## 8. Opportunities we didn't ask for (design scope)

| Idea | User problem | Status | Validation |
|---|---|---|---|
| **Session mode geometry** (Kinetic controls inside the Atelier shell) | Editorial UI is wrong for mid-set use | Recommended Innovation | B6/B7 timing with and without |
| **`≥` totals** when unknowns are present | Totals silently under-report when data is missing | Recommended Innovation | Comprehension check: do users read `≥ 113 g` correctly? |
| **Basis toggle on the receipt** (cooked ↔ raw shows the kcal swing live) | Raw/cooked mistakes are 2–3× errors and invisible | Recommended Innovation | Error-injection test in Flow 1 |
| **Sequence-based rotation** | Calendar-based plans punish a missed day | Recommended Innovation | Interview: does "next in cycle" match mental model? |
| **Scale mode** (Kinetic density on Nutrition: huge gram stepper, one food at a time, "next ingredient" bar) | Weighing ingredients one-handed while cooking | Experimental Exploration | Kitchen contextual inquiry, 5 users |
| **"Report a wrong parse"** → local eval fixture | Model regressions are invisible to maintainers | Experimental Exploration | Count of fixtures contributed; privacy review |
| **Day lede sentence** on desktop Today | Numbers need a sentence to become a status | Recommended Innovation | Preference test vs numbers-only |
| **Stream shell** (Chronicle) | Five silos fragment a compound command | Experimental Exploration | §2.2.3 crossover |
| **Large-text "arm's length" view** for the rest timer when the phone is on the floor | Timer unreadable from a bench | Experimental Exploration | Gym test at 1.5 m |
| **Receipt cost line** (tokens and cents per command) | Cost transparency is a nonnegotiable but usually buried | Recommended Innovation | Does visibility change autonomy opt-in? |

---

## 9. Open items and unverified claims

- All tap counts, timings and preference claims are hypotheses (§7).
- Contrast ratios are computed from token hex values, not measured on rendered text. Run axe and a manual pass on the built UI, including Dynamic Type / 200 % zoom.
- 44 px targets are specified; the showcase draws some controls at their visual size (28–40 px) without the production hit-slop.
- The showcase prototypes Today, Nutrition and Training in three concepts and two viewports. Progress, Activity and Settings are specified here only.
- Illustrative per-100 g values and FDC IDs must be replaced by fixture-verified records.
- Tool, field and enum names used in the flows (`load_mode`, `bodyweight_snapshot`, tool names) are proposals pending alignment with the schema and MCP contract tracks.
- iOS behaviours relied on (safe-area insets, camera resume, lack of haptics, timer suspension in background) come from `00-research-notes.md` or are flagged *to verify* where they do not.
