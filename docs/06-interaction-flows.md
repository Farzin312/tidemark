# 06 — Annotated Interaction Flows

> **Track C deliverable for Cadence.** Companion to [`05-design-concepts-and-ux.md`](./05-design-concepts-and-ux.md) and the playable prototype [`design-concepts-showcase.html`](./design-concepts-showcase.html).
>
> **Conventions**
>
> - Screens are described for the recommended direction (Atelier shell, Kinetic session mode). The flows are concept-independent: the same states exist in all three concepts.
> - **Step** = one tap, one key chord, or one utterance. Typed characters are counted separately as *keys*.
> - Every count and latency figure is a **target or hypothesis**, not a measurement. They become acceptance criteria for the usability and Playwright runs described in `05` §7.
> - Tool names, field names and enums (`log_meal`, `revise_meal_item`, `load_mode`, …) are **illustrative** UI shorthand; canonical mappings to [`03-data-model-and-erd.md`](./03-data-model-and-erd.md) & [`04-mcp-and-agent-contracts.md`](./04-mcp-and-agent-contracts.md): `log_meal` → `meals_preview_log` / `meals_commit_log`; `revise_meal_item` → `meals_revise`; `bodyweight` / `added` / `assisted` → `bodyweight_only` / `weighted_bodyweight` / `assisted_bodyweight`; `external_load` → `external`; `bodyweight_snapshot` → `bodyweight_ref_kg`.
> - Food values are illustrative per-100 g samples. Calculations follow the binding rule: `amount = per_100g_value × grams / 100`, computed by the domain layer, never by the model.

**Flows**

1. [Compound meal logging with inline correction](#flow-1--compound-meal-logging-with-inline-correction)
2. [Rotating workout launch and live set logging](#flow-2--rotating-workout-launch-and-live-set-logging)
3. [Zero-AI manual fallback](#flow-3--zero-ai-manual-fallback)
4. [Micronutrient completeness, "Show your math", and adaptive TDEE](#flow-4--micronutrient-completeness-show-your-math-and-adaptive-tdee)

---

## Flow 1 — Compound meal logging with inline correction

**Utterance:** "Log 180g cooked rice and 150g chicken, then change rice to 250g"

**Required outcome (Required Baseline):** exactly **one** `meal_entry`. Its current rice quantity is 250 g. Its history shows revision 1 (180 g) and revision 2 (250 g). No second meal exists. Retrying the same command creates nothing new.

**Preconditions for the happy path:** a model is connected; the user opted in to auto-execute low-risk additions; a saved food preference maps "chicken" to *chicken breast, roasted, skinless*.

### 1.1 Sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant P as Command Pill
    participant S as STT adapter
    participant G as Agent gateway
    participant M as Model
    participant D as Nutrition domain
    participant A as Audit log

    U->>P: Tap mic and speak
    P->>S: Audio from MediaRecorder
    S-->>P: Transcript
    P->>G: Command text with run id as idempotency key
    G->>M: Text plus tool schemas and saved preferences
    M-->>G: Tool call search foods for rice cooked and chicken
    G->>D: Resolve candidates
    D-->>G: Rice cooked matched, chicken matched by preference
    M-->>G: Tool call log meal with rice 180 g and chicken 150 g
    G->>D: Validate and compute from per 100 g sources
    D->>A: meal_entry created at revision 1
    M-->>G: Tool call revise meal item rice to 250 g
    G->>D: Validate target is the entry created in this run
    D->>A: Revision 2 appended to the same meal_entry
    G-->>P: Structured result with both steps
    P-->>U: Receipt drawer, diary row, undo toast
    opt Hidden oil prompt
        U->>P: Tap plus 5 g
        P->>D: Add olive oil 5 g as revision 3
    end
    opt Inspect
        U->>P: Tap Show math
        P-->>U: Provenance drawer
    end
```

### 1.2 Screen states, step by step

| # | Trigger | Screen state | Steps so far | Budget |
|---|---|---|---|---|
| S0 | — | **Idle.** Pill placeholder "Log, ask, or correct…". Suggestion chips above it. | 0 | — |
| S1 | Tap mic | **Listening.** Pill expands; live level meter; text "Listening… tap to finish". Mic button becomes Stop. | 1 | ≤ 200 ms to indicator |
| S2 | Speak; silence 1.2 s or tap Stop | **Transcribing.** Transcript streams into the pill in `text-primary`. Editable: tapping it cancels auto-submit and opens the keyboard. | 2 | ≤ 1.5 s hosted STT |
| S3 | Auto-submit after 600 ms grace | **Parsing.** Pill shows the transcript; a thin progress line under the pill; "Working out what to log…". After 400 ms a Cancel affordance appears. | 2 | preview ≤ 2 s hosted, ≤ 6 s local |
| S4 | First tool result | **Parsed action summary** in the receipt drawer: `PARSED · 1 meal_entry · Lunch 12:55`, two item rows with resolved food, grams and kcal. Rice row shows a **basis chip** `cooked ✓ / raw`. Chicken row shows a **cut chip** `breast, skinless ▾` marked "from your preferences". The diary gains a Lunch row (482 kcal) with an entrance animation. | 2 | commit ≤ 500 ms after tool result |
| S5 | Second tool result | **Revision diff card** appears inside the same receipt: "Revision #2 of the same meal · rice 180 → 250 g · +91 kcal". The rice row shows ~~180~~ 250 g. Diary Lunch row updates to 573 kcal with a `rev 2` badge. Day totals update. | 2 | — |
| S6 | — | **Undo toast** (6 s): "Lunch logged · 573 kcal · **Undo**". Receipt footer: **Undo** and **Show math**. Optional line: "Cooked in oil? `No` `+5 g` `+10 g`". | 2 | — |
| S7 | 8 s idle or scroll | Receipt collapses. The Lunch row keeps its `rev 2` badge; the full record lives in Activity. | 2 | — |

**Total, happy path: 2 steps, 0 keys.** Text path: 1 step to focus (tap or `⌘K`), ~66 keys, 1 step to submit (`↵`).

### 1.3 Worked numbers (illustrative seed values)

| Item | Per 100 g | Rev 1 | Rev 2 |
|---|---|---|---|
| White rice, cooked | 130 kcal · 2.69 P · 28.17 C · 0.28 F | 180 g → 234.0 kcal | 250 g → 325.0 kcal |
| Chicken breast, roasted | 165 kcal · 31.02 P · 0 C · 3.57 F | 150 g → 247.5 kcal | 150 g → 247.5 kcal |
| **Meal** | | **481.5 → 482 kcal** | **572.5 → 573 kcal** (+91) |

Rounding is applied once, at display, to the unrounded sum. The receipt and the diary must show the same rounded value.

### 1.4 Disambiguation, ambiguity and risk rules

| Situation | Behaviour | Why |
|---|---|---|
| Basis stated ("cooked rice") | Auto-resolve. Show the basis chip pre-selected so a mis-hearing is one tap to fix. | Raw vs cooked is a 2–3× energy error. |
| Basis **not** stated ("180 g rice") | **Ask before writing.** Receipt shows both options with their kcal: `cooked · 234` / `raw · 657`. Nothing is logged until one is tapped. A choice can be saved as a preference. | Meaningful ambiguity. |
| Food resolved from a saved preference | Auto-resolve; chip labelled "from your preferences"; tap to change. | The user already decided. |
| Several candidates, no preference | If the candidates' energy for the stated grams differs by more than **15 % or 50 kcal** (proposed threshold), ask. Otherwise pick the top match and show the chip. | Ask only when the answer matters. |
| Low-risk addition, user opted in | Auto-execute, then show receipt and undo. | Master prompt interaction contract. |
| Low-risk addition, user **not** opted in | Show the parsed summary as a **preview** with one primary button "Log lunch". +1 step. | Default for new users. |
| The correction targets an entry **not** created in this run | Preview with before/after and require confirmation. | Editing prior data is consequential. |
| Delete, bulk edit, goal change | Always confirm, with a plain statement of what will change. | Destructive / high impact. |

**Hidden cooking oil prompt (Recommended Innovation).** Shown only when the meal contains a food usually cooked with fat and no fat source was logged. It is optional, non-blocking, never pre-selected, and capped at once per meal. "Don't ask for this food" is in the chip's overflow. The assistant never adds oil on its own.

### 1.5 Undo and provenance

- **Toast Undo** reverts the whole command (both tool calls are one undo group tied to the run id). The result is a compensating revision; nothing is hard-deleted. A second toast confirms: "Lunch removed · **Redo**".
- **Receipt Undo** steps back one revision at a time, newest first, and says what it will undo ("Undo rice → 250 g"). The showcase prototype implements this step-wise behaviour.
- `⌘Z` on desktop is the same as the toast.
- **Tap-to-inspect:** tapping any item, value or the `rev 2` badge opens the provenance drawer: formula with the actual numbers, source and record ID, basis, snapshot date, nutrient completeness, and the revision list with actor (voice / text / manual / MCP client) and time. See Flow 4.

### 1.6 Failure, edge and offline branches

```mermaid
flowchart TD
    A["Command submitted"] --> B{"Model reachable?"}
    B -- "No, offline" --> O["Keep text in pill. Offer: Add manually now, or Run when online"]
    B -- "No model configured" --> N["Manual grammar parses 'rice 180'. See Flow 3"]
    B -- "Yes" --> C{"Tool calls valid?"}
    C -- "Schema error or timeout" --> E["Error receipt: cause, 'Nothing was changed', Retry or Do it manually"]
    C -- "Valid" --> F{"Ambiguity above threshold?"}
    F -- "Yes" --> Q["Question receipt with choices. Nothing written yet"]
    F -- "No" --> G["Step 1 write: create meal_entry"]
    G --> H{"Step 2 write ok?"}
    H -- "Yes" --> I["Receipt with revision diff and undo toast"]
    H -- "No" --> P["Partial receipt: '1 of 2 steps saved. Rice is still 180 g.' Retry change or Edit"]
    Q --> G
    O --> R["Queued command appears in Activity > Needs you with a preview before it runs"]
```

| Branch | What the user sees | Recovery | Data guarantee |
|---|---|---|---|
| Microphone permission denied | Pill: "Microphone is off for this app. Type instead, or enable it in Settings." Mic button shows a slashed state. | Typing works immediately. Link to instructions. | Nothing recorded. |
| No STT adapter configured | Mic button hidden. | Text. | — |
| STT returns low-confidence or empty text | Transcript shown with "Did I hear that right?" and stays editable; no auto-submit. | Edit, then `↵`. | Nothing written. |
| Transcript has a malformed unit ("180 grams cook rice") | Parsed anyway if unambiguous; otherwise the question receipt. | Tap a choice. | — |
| Model timeout / rate limit | Error receipt after the budget elapses: "The assistant didn't answer in time. Nothing was changed." | **Retry** · **Do it manually** (opens manual add pre-filled with the foods it could parse). | No write. |
| Tool call fails validation | Error receipt naming the step in plain language. | Same. | No write. |
| Step 1 succeeds, step 2 fails | Partial receipt. Lunch row exists at 180 g with an attention outline. | **Retry change** (re-sends only step 2) · **Edit** (inline grams). | Meal at revision 1; no duplicate on retry. |
| Duplicate submit (double tap, network retry) | Second submit resolves to the same run id. | — | Idempotent: one meal. |
| Food source unavailable | "Couldn't reach the food database. Using your saved foods only." | Pick from cache or create a custom food. | — |
| Offline, remote model | Text is preserved. Two buttons: **Add manually now** / **Run when online**. | Deferred commands never execute silently: on reconnect they surface in *Activity → Needs you* with a preview. | Nothing written until confirmed. |
| Unknown nutrient in a matched food | Receipt line: "Protein unknown for 1 item". Totals show `≥`. | **Add a value** · **Pick another source**. | Unknown stays `NULL`, never 0. |

**Accessibility.** The receipt is an `aria-live="polite"` region: "Logged lunch, 573 kilocalories. Rice changed from 180 to 250 grams. Undo available." Focus stays in the pill; `Tab` moves into the receipt. The basis chips are a labelled toggle group. The toast does not steal focus and its Undo is reachable by `⌘Z` after it disappears.

---

## Flow 2 — Rotating workout launch and live set logging

**Scenario:** a 6-session cycle spread across 2 weeks. Today is week 2, Monday: **Pull, session 4 of 6**. First exercise: weighted pull-up, target 4 × 6–8 at RIR 2.

### 2.1 Rotation model the UI assumes

| Concept | UI behaviour |
|---|---|
| Cycle | Six ordered session templates. The grid shows 14 day cells with sessions placed on preferred days. |
| Pointer | The rotation advances by **sequence**. If Monday is skipped, Tuesday still offers session 4. No "missed" state, no penalty. |
| Launch | Today's "What next" row, the Training tab, a Quick-Tap tile, or "start today's workout" all open the same session. |
| Prefill | Each set is pre-filled from the last time this exercise variant was performed, adjusted by the template's progression rule. Prefills are shown as *last time* and are never recorded until logged. |

### 2.2 Session state machine

```mermaid
stateDiagram-v2
    [*] --> Planned
    Planned --> Active: Start (1 tap)
    Active --> SetReady: First exercise loaded
    SetReady --> SetReady: Adjust load, reps, RIR or load type
    SetReady --> Resting: Log set (1 tap or voice)
    Resting --> SetReady: Timer ends, Skip, or next set tapped
    Resting --> Resting: Plus 30 seconds
    SetReady --> ExerciseDone: Last set logged
    ExerciseDone --> SetReady: Next exercise
    ExerciseDone --> Review: Last exercise done
    Active --> Paused: App backgrounded or Pause
    Paused --> Active: Resume
    Review --> Completed: Finish
    Active --> Abandoned: End early (confirm)
    Abandoned --> Active: Resume within the day
    Completed --> [*]
```

`Paused` and `Abandoned` are resumable and keep every logged set. A session left open overnight is closed automatically by the scheduled `active_session.auto_close` worker job (`02` §6 / `09` Slice 4) at local midnight + 4 h with what was logged, and says so in Activity.

### 2.3 Launch and first set — screen states

| # | Trigger | Screen state | Steps | Budget |
|---|---|---|---|---|
| T0 | — | **Today.** "What next": "Pull · Session 4 of 6 · 5 exercises · ~55 min" with **Start**. | 0 | — |
| T1 | Tap Start | **Session mode** (Kinetic geometry). Ribbon: `SET 1 OF 4 · READY`. Exercise name. Reference block: target and last session. Set strip with four pills. Load type `+ Added` selected. Steppers pre-filled `+10.0 kg` and `8`. RIR `2`. Log-set bar: `LOG SET 1 · 8 × BW +10 · RIR 2`. | 1 | ≤ 300 ms |
| T2 | Tap **Log set** | Pill 1 gets ✓ and fills. Ribbon turns accent: `REST 2:30` with `+30` and `Skip`; the bar drains. Active set advances to 2 with its own prefill. | 2 | ✓ visible ≤ 100 ms |
| T3 | Rest ends | Ribbon returns to `SET 2 OF 4 · READY`. A single chime plays only if sound is enabled. Screen reader: "Rest over. Set 2 of 4." | 2 | — |
| T4 | `−` on reps, then **Log set** | Reps 8 → 7. Logged as 7. | 4 | — |
| T5 | Last set logged | Bar becomes `NEXT · BARBELL ROW`. One tap loads it. | — | — |

**Zero scroll:** every control used in T1–T5 is on screen at 390×844. The set strip, load type, both steppers, RIR and the Log-set bar occupy the lower ~60 % of the viewport.

### 2.4 Bodyweight, added and assisted load

The load type is always explicit. It is never inferred from a number.

| Load type | Stepper label | Stored (proposed) | Effective load shown |
|---|---|---|---|
| **Bodyweight** | "Bodyweight" (stepper disabled) | `load_mode = bodyweight`, `external_load = null`, `bodyweight_snapshot = 78.4 kg` | `78.4 kg body` |
| **+ Added** | "Added load" | `load_mode = added`, `external_load = +10 kg` | `78.4 + 10 = 88.4 kg effective` |
| **− Assisted** | "Assist" | `load_mode = assisted`, `external_load = 10 kg` | `78.4 − 10 = 68.4 kg effective` |
| External (barbell, machine) | "Load" | `load_mode = external`, `external_load = 70 kg` | `70 kg` |

- `bodyweight_snapshot` is the trend weight on the session date, stored with its provenance, so later weigh-ins do not rewrite training history.
- Units are preserved as entered (kg or lb) per exercise; conversion happens only for display.
- Switching load type mid-exercise affects the active and later sets only. Logged sets keep theirs.
- PRs and progression compare **effective** load for bodyweight movements and say so in the "Show your math" drawer.

### 2.5 Three ways to log a set

| Path | Example | Steps | Notes |
|---|---|---|---|
| **One tap** | Tap **Log set** (prefill is right) | 1 | Most common case (*hypothesis*). |
| **Steppers** | `+` load, `−` reps, **Log set** | 3 | Long-press a stepper to repeat. |
| **Keypad** | Tap the value → numeric keypad → Done → **Log set** | 3 + keys | For large jumps. Keypad has `+2.5`, `+5`, `BW` shortcuts. |
| **Voice, single** | "8 at plus 10, two in reserve" | 2 | Fills and logs the active set. |
| **Voice / text batch** | "pull-ups 8, 7, 7 at plus 10, last one RIR 1" | 2 | Logs three sets as one undo group. Shows a receipt listing each set. |
| **Desktop keys** | `Space` log · `↑↓` reps · `⇧↑↓` load · `1–5` RIR · `N` next | 1 | Keyboard-only complete. |

Batch commands that would **overwrite** already-logged sets show a before/after preview and need confirmation. Batch commands that only add sets auto-execute if the user opted in.

**RIR selector.** Five targets (`0 1 2 3 4+`), pre-selected from the template target, optional. Selecting the same value again clears it. RIR is stored per set.

**Rest timer.** Starts on log. Duration comes from the template (per exercise), adjustable with `+30` and remembered for that exercise. The timer is computed from an absolute end timestamp, so backgrounding the PWA or locking the phone does not drift it; on return it shows the true remaining time or "Rest over 0:40 ago". A reliable alert while the PWA is backgrounded cannot be promised on iOS; the UI says "Timer keeps time in the background; alerts need the app open" the first time a timer is started. (*To verify per iOS version.*)

### 2.6 Offline persistence mid-set

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant UI as Session UI
    participant Q as Local queue (IndexedDB)
    participant API as Server API
    participant DB as Database

    U->>UI: Tap Log set 3
    UI->>Q: Append mutation with idempotency key
    UI-->>U: Tick shown and rest timer started
    UI->>API: Send mutation
    API--xUI: Network error
    UI-->>U: Badge shows Offline 1 queued, set marked queued
    U->>UI: Tap Log set 4
    UI->>Q: Append mutation
    UI-->>U: Tick shown, badge shows 2 queued
    Note over UI,API: Connection returns
    UI->>API: Replay queue in order
    API->>DB: Upsert by idempotency key
    DB-->>API: Stored or already present
    API-->>UI: Acknowledged
    UI->>Q: Remove acknowledged mutations
    UI-->>U: Badge shows Synced
```

| Rule | Behaviour |
|---|---|
| Write order | Local queue first, network second. The UI never waits for the network to show a ✓. |
| Idempotency | Key = session id + exercise id + set index + client mutation id. Replays and duplicate taps cannot create duplicate sets. |
| Visual | Queued sets carry a dashed outline and a `queued` chip. The header badge reads `Offline · n queued`. |
| App killed mid-session | On relaunch: "Resume Pull — 3 of 4 sets logged, 2 not yet synced." One tap resumes at the right set. |
| Conflict | If the server copy of the same set was changed elsewhere (another device, an MCP client), both versions are kept as revisions and the item appears in *Activity → Needs you* with a side-by-side choice. No silent overwrite. |
| Storage risk | Browser storage can be evicted (see research notes). If anything has been unsynced for 24 h, a persistent banner offers **Sync now** and **Export unsynced**. The queue is a write-ahead log, not the source of truth. |
| Voice while offline | If the model is remote: "Voice needs a connection. Steppers and Log set still work." No dead mic. |

### 2.7 Other failure branches

| Branch | Behaviour |
|---|---|
| Wrong set logged | Tap its pill → **Edit** or **Un-log**. Un-logging stops the timer. Toast Undo also works. |
| Wrong exercise variant | Tap the exercise name → **Swap variant**. Logged sets move with it only after confirmation. |
| Skipped an exercise | Swipe to the next; skipped exercises are listed in Review as "not done", with no judgement. |
| Voice mis-hears "8" as "18" | Reps beyond 2× the previous set trigger a one-tap confirm: "18 reps? `Yes` `8`". |
| Session started on the wrong day | **End early** → "Move to another day" keeps the sets. |

---

## Flow 3 — Zero-AI manual fallback

Everything here works with **no model configured** and, except the remote barcode lookup, **offline**. Required Baseline.

### 3.1 How the command surface changes with no AI key

| Element | With a model | No model configured |
|---|---|---|
| Placeholder | "Log, ask, or correct…" | "Search foods or type `rice 250`" |
| Mic | Shown if an STT adapter exists | Hidden |
| Input grammar | Natural language | Structured quick-add: `<food> <grams>[g]`, `w 78.9` (weight), `r` (repeat last), `/` (search) |
| Result | Receipt with parsed summary | Inline autocomplete list; `↵` logs the highlighted row |
| Upsell | — | One dismissible line, once: "Connect a model in Settings to log by sentence." Never repeated. |

### 3.2 Barcode scanning in the installed iOS PWA

iOS Safari has no native `BarcodeDetector`, so decoding runs in a `zxing-wasm` Web Worker.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Requesting: Tap Scan
    Requesting --> Denied: Permission refused
    Requesting --> Starting: Permission granted
    Starting --> Scanning: Video track live
    Starting --> CameraError: No camera or track failed
    Scanning --> Decoded: Valid EAN or UPC checksum
    Scanning --> Hint: 8 seconds without a decode
    Hint --> Scanning: Keep trying
    Hint --> ManualCode: Enter code instead
    Scanning --> Suspended: App backgrounded
    Suspended --> Starting: App foregrounded, stream re-acquired
    Denied --> ManualCode: Type the code
    CameraError --> ManualCode: Type the code
    ManualCode --> Lookup: Valid code entered
    Decoded --> Lookup: Stop tracks
    Lookup --> Product: Found in cache or source
    Lookup --> NotFound: No record
    Lookup --> OfflineMiss: Offline and not cached
    NotFound --> CustomFood: Create from label
    OfflineMiss --> CustomFood: Create now
    OfflineMiss --> Idle: Save code to look up later
    Product --> Logged: Confirm serving (1 tap)
    CustomFood --> Logged: Save and log
    Logged --> [*]
```

**Screen states**

| # | State | Screen | Steps |
|---|---|---|---|
| B0 | Idle | Nutrition with a **Scan** tile or chip. | 0 |
| B1 | Requesting | Triggered directly by the tap (a user gesture). A one-line pre-prompt explains why the camera is needed before the system dialog. | 1 |
| B2 | Scanning | Full-height sheet. Live video with a central region-of-interest frame; only that region is decoded. Text: "Hold the barcode inside the frame". Buttons: **Enter code**, **Close**. A torch toggle is shown only if the device exposes it. | 1 |
| B3 | Decoded | Frame flashes `state-ok`; code shown in mono. Camera tracks are stopped immediately. | 1 |
| B4 | Product | Product sheet: name, brand, source badge (`Open Food Facts · fetched today` or `USDA Branded`), per-100 g and per-serving values with `—` for unknown nutrients, completeness line. Serving stepper pre-filled with the last amount used for this product, else one serving. Primary: **Log 1 serving · 212 kcal**. | 1 |
| B5 | Logged | Sheet closes. Diary row appears. Undo toast. | 2 |

**Total: 2 taps + the scan.** Manual code entry adds 1 tap and 8–13 digits.

**Engineering constraints the UI depends on** (from `00-research-notes.md`)

| Constraint | UI consequence |
|---|---|
| Decode in a Worker every 150–300 ms on a cropped region | The frame the user sees is exactly what is decoded. No full-frame scanning. |
| Camera at 1280×720, rear-facing, continuous focus where supported | If focus fails on a multi-lens phone, the 8-second hint says "Move back a little" before offering manual entry. |
| iOS PWAs can return a black video after backgrounding | On `visibilitychange` all tracks are stopped; on return the sheet shows "Restarting camera…" and re-acquires. If that fails twice, it falls to manual code entry automatically. |
| Open Food Facts search is rate-limited and crowd-sourced | Lookups are by exact code only, cached per instance. The product sheet shows the source and fetch date, and flags low completeness. Product text is rendered as plain text. |
| Missing nutrients are `NULL` | The sheet shows `—`, and the confirm button states what will be unknown: "Log · protein unknown". |

**Failure branches**

| Branch | What the user sees | Recovery |
|---|---|---|
| Camera permission denied | "Camera is off for this app." The numeric field is focused automatically. | Type the code; link to enable. |
| No decode in 8 s | Hint with tips; scanning continues. | **Enter code**. |
| Checksum fails on manual entry | Inline: "That doesn't look like a complete barcode (12 or 13 digits)." | Correct it. |
| Product not found | "No record for 5 012345 678900." | **Create from label** (name + four fields minimum, the rest optional and left unknown) or **Search by name**. |
| Offline, not cached | "You're offline and this product isn't saved yet." | **Create now** or **Save code to look up later** (appears in Activity → Needs you). |
| Source unavailable | "The product database didn't respond." | Retry, create, or search saved foods. |
| Two records for one code | Both shown with source and completeness; the more complete is pre-selected. | Pick one; choice is remembered. |

### 3.3 One-tap repeat meal

| # | Screen | Steps |
|---|---|---|
| R0 | Suggestion chips above the pill: `↻ Usual oats · 512`, `↻ Salmon bowl · ~640`. Ordered by time-of-day match, then recency. | 0 |
| R1 | Tap a chip. The meal is logged with **today's** timestamp and a **fresh nutrient snapshot captured at repeat time** from the current source record (preserving `repeat_of_meal_entry_id`; offline repeats fall back to the original entry's cached snapshot). Diary row appears; undo toast. | **1** |
| R2 | (Optional) Tap the new row to adjust grams inline. | +2 and keys |

- A `~` on a chip means at least one item is estimated; a `≥` means at least one value is unknown.
- Long-press a chip → preview, edit before logging, or remove it from suggestions.
- Works offline. Works with no model.
- If a source record changed upstream since the previous entry, the repeat still takes a fresh snapshot at repeat time (matching `09` Slice 2 AC #9) and surfaces a subtle **"Source updated since last log · Compare"** badge in the provenance drawer.

### 3.4 Desktop `⌘K` keyboard-only quick add

| # | Keys | Screen state |
|---|---|---|
| K0 | `⌘K` (or `/`) | Pill focused. Recent and frequent foods listed. `aria-activedescendant` on the first row. |
| K1 | `rice 250` | List filters as you type. The trailing number is parsed as grams and shown in each row: "White rice, cooked · 250 g · 325 kcal". Rows show basis (`cooked` / `raw`) explicitly. |
| K2 | `↓` (if the first row is not the one) | Highlight moves. |
| K3 | `↵` | Logged to the meal inferred from time of day. Toast with Undo. The pill stays focused and empty, ready for the next item. |
| K4 | `Tab` before `↵` (optional) | Cycles the target meal: Breakfast → Lunch → Dinner → Snack. |
| K5 | `⌘Z` | Undo. |

**Typical cost: 2 chords + 8 keys** (`⌘K`, `rice 250`, `↵`). Logging a second item costs 1 chord + its keys.

| Shortcut | Action |
|---|---|
| `⌘K` or `/` | Focus command / search |
| `r` then `↵` | Repeat the most recent meal for this time of day |
| `w 78.9` `↵` | Log body weight |
| `g t` / `g n` / `g w` / `g p` / `g a` | Go to Today / Nutrition / Training (workout) / Progress / Activity |
| `e` | Edit focused entry inline |
| `⌘Z` / `⇧⌘Z` | Undo / redo |
| `?` | Shortcut sheet |
| `Esc` | Close drawer, blur pill |

All shortcuts are single-key only when focus is not in a text field, and can be turned off in Settings (WCAG 2.1.4).

---

## Flow 4 — Micronutrient completeness, "Show your math", and adaptive TDEE

Two inspection drawers share one grammar: **claim → formula with real numbers → sources → what is uncertain → history**.

### 4.1 Entry points

| From | Tap | Opens |
|---|---|---|
| Nutrition | Any item, value, or `rev n` badge | Item provenance |
| Nutrition | "14/22 known" micronutrient row | Day micronutrient drawer |
| Today / Nutrition | Any total with `≥` or `~` | Total provenance, listing the items that caused the marker |
| Progress / Today | Expenditure value or weight chart | Adaptive TDEE drawer |
| Activity | Any row | Action detail (same grammar, plus tool calls and cost) |

Mobile: bottom sheet, ~60 % height, drag to full. Desktop: 480 px slide-over from the right. One tap in, `Esc` or swipe down out. Focus is trapped while open and returned to the trigger on close.

### 4.2 Sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant V as Value on screen
    participant W as Drawer
    participant C as Local cache
    participant D as Domain services

    U->>V: Tap value
    V->>W: Open with record reference
    W->>C: Read entry, revisions, source snapshot
    C-->>W: Data already on device
    W-->>U: Formula, sources, completeness
    opt Trend or expenditure
        W->>D: Request series with confidence band and inputs
        D-->>W: Raw points, trend, band, excluded days
        W-->>U: Chart and equation with numbers
    end
    opt Fix a gap
        U->>W: Tap Add a value on an unknown nutrient
        W->>D: User override stored as a new revision
        D-->>W: Recomputed totals
    end
```

### 4.3 Day micronutrient drawer — anatomy

| Block | Content |
|---|---|
| Header | "Micronutrients · Mon 30 Nov" and "14 known · 3 estimated · 5 unknown" |
| Completeness bar | 22 segments: solid = known, dashed outline = estimated, hatched = unknown |
| Table | One row per nutrient: name, amount, % of target, a thin bar, data state |
| Row tap | Expands to per-food contributions and which foods lacked the value |
| Footer | "Unknown values are left out, not counted as zero. Totals marked `≥` are lower bounds." |

**How the four data states read in the table** (example rows)

| Nutrient | Display | State | Meaning | In the total |
|---|---|---|---|---|
| Fiber | `18 g` | Known | Every contributing food has a measured value | Summed |
| Added sugar | `0 g` | Measured zero | Sources report zero | Summed as 0; shown in full-strength ink |
| Iron | `~9.2 mg` (italic, dashed underline) | Estimated | At least one value derived (e.g. from a recipe or a generic equivalent) | Summed; total inherits `~` |
| Vitamin D | `—` (muted, dotted underline) | Unknown | No contributing food has a value | Not summed |
| Calcium | `≥ 410 mg` | Partial | Two of three foods have a value | Lower bound; "2 of 3 foods" shown |

`—` and `0` are never interchangeable. A nutrient shows `0` only when every contributing source reports zero. If even one source is silent, the best the UI can say is `≥`.

**Actions on an unknown:** **Add a value** (user override, stored as a revision with the user as source), **Pick another source** (shows alternates with their completeness), **Hide this nutrient**. The assistant never fills unknowns with guesses.

### 4.4 Item provenance drawer — "Show your math"

Example: White rice, cooked · 250 g (after Flow 1).

```text
250 g × 130 kcal / 100 g      = 325.0 kcal
250 g × 2.69 g protein / 100 g =   6.7 g
250 g × 28.17 g carbs / 100 g  =  70.4 g
250 g × 0.28 g fat / 100 g     =   0.7 g
```

| Field | Value shown |
|---|---|
| Source | Dataset and record ID, tappable to the cached record |
| Basis | `cooked`, per 100 g |
| Snapshot | Date the values were captured. "Your log keeps these values even if the source changes." |
| Nutrients | "17 of 22 known · Vitamin D — unknown, not 0" |
| Revisions | `#1 180 g → #2 250 g`, each with actor (voice) and time. Tap a revision to see it; **Restore** creates a new revision. |
| Note | "Energy from macros (4·P + 4·C + 9·F) is 315 kcal. Labels and databases often differ from this; we show the source's energy value." |

### 4.5 Adaptive TDEE inspection drawer

| Block | Content |
|---|---|
| Claim | **Estimated expenditure 2,790 ± 110 kcal/day** · "Adaptive · 14-day window" |
| Chart | Raw weigh-ins as dots. Kalman trend as a 2 px accent line. Confidence band as a 16 % accent fill that visibly **widens across skipped days**. Latest trend point ringed. Dashed line for the goal rate. |
| Chart caption | "Dots are what the scale said. The line is the estimated true weight. The band is how sure we are; it widens when weigh-ins are missing or jumpy." |
| Equation | See below, with the user's real numbers |
| Inputs | Window, number of weigh-ins, number of complete intake days, excluded days with reasons |
| Confidence | Plain words plus the number: "Fairly confident (± 110). More weigh-ins this week would narrow it." |
| Controls | Window `14 d / 28 d`. Toggle "Include partial days". **Use this as my target basis** (explicit; never automatic). |
| Footer | "This is an estimate from your own logs, not a measurement, and not medical advice." |

**Equation as displayed** (seed numbers)

```text
Mean intake, 11 complete days of 14        2,450 kcal/day
Trend change   78.98 → 78.40 kg over 13 d  −0.31 kg/week (unrounded −0.0446 kg/day)
Energy from tissue  0.0446 × 7,700         +344 kcal/day
────────────────────────────────────────────────────────
Estimated expenditure                      2,794 → 2,790 ± 110 kcal/day
```

- `7,700 kcal/kg` is labelled "approximation" with a one-line explanation on tap.
- The three excluded days are listed: "Sat 21 — only breakfast logged", and so on. Excluding them is the default so under-logged days do not drag the estimate down; the toggle shows what the number would be with them included.
- `±` is derived from the trend's confidence band and the spread of intake; the drawer states that it is a model output.

**States**

| State | Display |
|---|---|
| Cold start (fewer than 14 observed days) | "Estimating from formula: 2,640 kcal (Mifflin-St Jeor × activity). Adapting — 6 of 14 days observed." Progress shown as a 14-segment bar. No `±` shown until adaptation starts. |
| Sparse weigh-ins | Band is wide; text: "Only 3 weigh-ins in 14 days. The estimate is loose." |
| Low intake completeness | "Only 5 complete days. Expenditure is not updated this week." The last good value is shown with its date. |
| Outlier weigh-in | The dot is drawn hollow and labelled "treated as an outlier"; tap to include or correct it. |
| Offline | Chart from cache with "as of 12:40"; no recomputation. |
| Goal rate vs trend | Status word (`On track` / `Ahead` / `Behind pace`) with the two rates side by side. Never red; never a streak. |

### 4.6 Accessibility of the inspection drawers

- The chart has a text summary ("14-day trend from 79.0 to 78.4 kg, falling 0.31 kg per week; 12 weigh-ins; band ± 0.18 kg") and a **View as table** toggle with date, raw, trend and band columns.
- Data states are announced: "Vitamin D, unknown, not counted as zero"; "Iron, about 9.2 milligrams, estimated".
- The completeness bar exposes `role="img"` with the three counts.
- Equations are real text in a monospace block, not an image; each line is a row readable in order.
- With `prefers-reduced-motion`, the drawer appears without sliding and the chart does not animate.

### 4.7 Failure branches

| Branch | Behaviour |
|---|---|
| Source record no longer available upstream | Drawer shows the stored snapshot and says "Source record retired; your snapshot is kept." |
| Revision restore conflicts with a newer edit | Preview both, confirm, create a new revision. |
| Trend service error | Last good chart with timestamp and Retry. Raw weigh-ins are always shown from local data. |
| User overrides a nutrient | Value shows `✎`; provenance lists "Edited by you" with the previous value retained. |

---

## Cross-flow summary

| Flow | Agent path (steps) | Manual path (steps) | Works offline | Works with no model |
|---|---|---|---|---|
| 1 · Compound meal + correction | 2 | 8 taps + ~8 keys, then 2 taps + 3 keys to correct | Manual path only | Manual path only |
| 2 · Start workout + log a set | 2 + 2 | **1 + 1** | Yes | Yes |
| 2 · Batch three sets | 2 | 3 | Manual path only | Manual path only |
| 3 · Barcode | — | 2 + scan | Cached products only | Yes |
| 3 · Repeat meal | 2 | **1** | Yes | Yes |
| 3 · Desktop quick add | 2 chords + sentence | 2 chords + ~8 keys | Cached foods | Yes |
| 4 · Inspect a number | — | **1** | Yes (cached) | Yes |

All figures are design targets to be verified, per `05` §7.

## Unverified and open

- No flow has been run with users or instrumented. Step counts are derived from the specified layouts.
- Whether the compound command should record two revisions (as specified) or collapse to a single write at 250 g is a product decision with a contract-test consequence; this document specifies two revisions because it preserves what was said and makes the diff inspectable.
- The 15 % / 50 kcal ambiguity threshold, 1.2 s silence timeout, 8 s scan hint and 6 s toast are starting values to tune.
- iOS background-timer and camera-resume behaviour must be re-tested on current iOS versions in an installed PWA.
- Field, enum and tool names are proposals pending the schema and MCP contract documents.
