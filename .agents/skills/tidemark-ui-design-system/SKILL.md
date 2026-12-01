---
name: tidemark-ui-design-system
description: >-
  Follow Tidemark's professional Geist UI typography, Directed UX and seamless canvas blending
  (one horizon per route, ViewTabs, frameless bands), Atelier/Chronicle/Kinetic modes,
  bespoke CadenceIcons SVG language, honest data grammar, bulk workflows, and PWA offline outbox.
---

# Tidemark UI, Typography & Interaction System

## Professional Typography System (`apps/web/src/app/layout.tsx` & `globals.css`)
- **Primary Display & UI (`--font-display`, `--font-sans`):** `Geist` (crisp neo-grotesque precision with tight `-0.03em` display tracking — never use playful serifs or cursive/wonky italics).
- **Precision Telemetry (`--font-mono`):** `Geist Mono` with strict `font-variant-numeric: tabular-nums` across all calories, macro grams, weights, e1RM, paces, HR BPM, token counts, and costs.
- **Kinetic Workout HUD (`--font-kinetic`):** `Barlow Condensed` (600/700) reserved for high-visibility rest timers, barbell plate totals, and active gym-floor readouts.

## Directed UX & Seamless Canvas Blending
Every route guides the eye to one thing, then discloses the rest on request. Content sits on the open canvas (`--bg`); frames are the exception.

- **One primary horizon per route.** The top of the page answers the route's main question with open typography and instruments, split at most once by a single hairline (`content | hairline | content`, stacking on narrow containers). Today: `FuelDial` + `MacroColumns` beside Next Up + Momentum. Nutrition: Energy + macros, then hydration and day status. Never open a route with a grid of cards.
- **`ViewTabs` for progressive disclosure (`components/ui/kit.tsx`).** Secondary content lives under an underline tab bar, one view open at a time: Today `Fuel & water | Body & trend | Activity`, Nutrition `Diary | Micronutrients`, Settings `General | Coach & AI | Data | Account | Team & invites | About`. `ViewTabs` renders `role="tablist"` / `role="tab"` / `aria-selected` with arrow-key, Home and End navigation and an optional `badge` (`badgeTone: 'attn'` when something waits on the user). Wrap each view in `<div role="tabpanel" aria-label=…>`. The bar scrolls sideways on phones and never wraps. Settings mirrors the same tabs as a sticky left rail on desktop and syncs the open category to the URL hash (legacy section hashes such as `#models` resolve to their category).
- **`Sheet` for builders.** Multi-field creation and editing (Bulk add, Recipe, Scan, Connect a model) opens in a `Sheet`, not an inline form that pushes the page around.
- **Frameless `.band` over nested cards.** A section is a `.band`: one hairline above, no border box, no fill, no shadow. Lists are `divide-y divide-line` rows. Inline detail (a revision preview, a probe result, a one-time invite link) hangs off a `border-l-2` rule rather than sitting in a tinted box.
- **`.panel` is reserved.** Use it only for a deliberate focal surface that must read as an object. Never put a `.panel`, or any `rounded-* border` box, inside another one. A logged meal is the one tonal block in the Diary (`rounded-xl border border-line/80 bg-elevated/70`, no shadow) and holds only hairline rows.
- **Empty and error states are open type.** `EmptyState` is frameless typography so it can sit inside any band without drawing a box.
- **No numbered sections.** `SectionHead` still accepts `index` so older call sites compile, but never renders it. Do not add `01`..`11` prefixes anywhere.
- **Calm chrome (`components/shell/ShellFrame.tsx`).** Tinted sidebar (`bg-surface/40`), soft hairlines (`border-line/65`–`/70`), content capped at `max-w-[1080px]`.
- **Container queries over viewport breakpoints for page layout.** The Coach can dock and narrow the page, so route layouts use a named container (`@container/today`, `@3xl/today:grid-cols-[…]`) instead of `lg:`.
- **One crisp focus ring.** Element resets, including the global `:focus-visible` outline, live in `@layer base`, so component rules win: a focused `.input` shows an accent border plus one soft 3px halo, never an outline stacked on a border. Do not add unlayered element selectors to `globals.css`, and do not add `outline-none` to a control without giving it another visible focus state.
- **No personal handles in UI.** Placeholders and sample copy are generic (`Email or username`, `username`, `name@example.com`, `Your name`). Never ship a real person's name, handle or email in `apps/web/src/**`.
- **Invite tokens stay out of URLs that reach a server.** Invite links use the fragment form `/setup#invite=…&email=…`; `/setup` lifts the token into state and scrubs the address bar with `history.replaceState`. Redeeming an invite through Google posts the token in a form body (`POST /api/v1/auth/google`), never a query string. `/setup` shows no create/invite toggle: `registration_mode` decides the path.

## Visual Architecture & Modes
- **Atelier (Default Shell):** Warm Alabaster light / Warm Obsidian dark with crisp `1px` hairlines (`--line`), warm elevated surfaces (`--elevated`), and Terracotta (`#C84B31` / `#E06348`) accents. Today is a hero horizon plus directed `ViewTabs`, not a card dashboard.
- **Chronicle (Unified Stream Toggle):** Converts Today (`/`) into a Swiss vertical chronological day log with a Cobalt (`#2563EB` / `#60A5FA`) `NOW` line, expandable receipts, dashed-rule future sessions, and `All / Fuel / Train / Body` lenses, beside a hairline-separated summary rail (no cards on the spine or in the rail).
- **Kinetic (Gym-Floor Console):** Chalk-on-graphite ruled panels with Amber (`#D97706` / `#F59E0B`) accents on `/training` during active sets.
- **Bespoke Iconography (`apps/web/src/components/ui/CadenceIcons.tsx`):** Maintain architectural `1.5px` stroke duotone SVG motifs rather than generic icon packs for domain concepts (navigation, Tidemark brand mark, Coach Orb, meal slots, cardio modalities, recovery shields, PR medals).

## Honest Data & Tactile Workflows
- **Unknown vs Zero vs Estimated:** Render `null` micronutrients as `—` (dim hairline + explanation tooltip), true `0` as `0`, Kalman/TDEE/e1RM estimates with `~`, and incomplete sums with `≥`.
- **AI Everywhere + Bulk Power:** Every logging screen (`Today`, `Nutrition`, `Training`, `Cardio`, `Progress`, `Goals`) exposes an inline AI Quick-Log Bar (voice mic + contextual chips + instant Undo receipt) alongside Bulk Staging tables, interactive Barbell Plate Loader, clickable Muscle Heatmap, and sloshing Hydration gauge.
- **PWA Offline Parity:** Queueable mutations route through `apps/web/src/lib/client/outbox.ts` (`IndexedDB`) when offline and replay safely using idempotency keys on reconnect.

## Verification Commands
```sh
npm run typecheck
npm run lint
npm run build && npm run check:secrets
```
Keep `eslint src --max-warnings=0` at zero warnings and ensure `NEXT_PUBLIC_*` and client bundles never contain private keys or secret markers.
