---
name: tidemark-ui-design-system
description: >-
  Follow Tidemark's professional Geist UI typography, Atelier/Chronicle/Kinetic modes,
  bespoke CadenceIcons SVG language, honest data grammar, bulk workflows, and PWA offline outbox.
---

# Tidemark UI, Typography & Interaction System

## Professional Typography System (`apps/web/src/app/layout.tsx` & `globals.css`)
- **Primary Display & UI (`--font-display`, `--font-sans`):** `Geist` (crisp neo-grotesque precision with tight `-0.03em` display tracking — never use playful serifs or cursive/wonky italics).
- **Precision Telemetry (`--font-mono`):** `Geist Mono` with strict `font-variant-numeric: tabular-nums` across all calories, macro grams, weights, e1RM, paces, HR BPM, token counts, and costs.
- **Kinetic Workout HUD (`--font-kinetic`):** `Barlow Condensed` (600/700) reserved for high-visibility rest timers, barbell plate totals, and active gym-floor readouts.

## Visual Architecture & Modes
- **Atelier (Default Shell):** Warm Alabaster light / Warm Obsidian dark with crisp `1px` hairlines (`--line`), warm elevated surfaces (`--elevated`), and Terracotta (`#C84B31` / `#E06348`) accents.
- **Chronicle (Unified Stream Toggle):** Converts Today (`/`) into a Swiss vertical chronological day log with a Cobalt (`#2563EB` / `#60A5FA`) `NOW` line, expandable receipts, dashed future sessions, and `All / Fuel / Train / Body` lenses.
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
