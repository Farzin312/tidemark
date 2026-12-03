---
name: tidemark-ui-design-system
description: >-
  Tidemark web UI system: Geist typography, Cobalt/Tangerine tokens, Directed UX bands, ViewTabs,
  shells, CadenceIcons, Tide mascot, gamification, sound, units, honest data grammar, PWA outbox.
  Use when building routes, components, tokens or art in apps/web. Skip when changing server routes, SQL, or MCP contracts.
---

# Tidemark UI, Typography & Interaction System

**Use when:** adding or restyling a route, component, token, icon, mascot pose, chart, or interaction under `apps/web/src/**`, `apps/web/public/**`, or `ui/contract.v1.yaml`.

**Skip when:** the change is server-only (`apps/web/src/server/**`, API route handlers), pure domain math (`tidemark-domain-math`), or MCP/agent contracts (`tidemark-ai-coach-mcp`).

The machine-checked half of this system lives in `ui/contract.v1.yaml` and is enforced by `waypost-ui static` (the `ui-static` Waypost check). This skill carries the judgement the contract cannot encode; the detailed tables and per-surface rules live in `references/`.

## Core invariants (read first)

1. **Tokens only.** Every colour, radius, shadow and font comes from a CSS custom property in `apps/web/src/app/globals.css` (`--bg`, `--elevated`, `--ink*`, `--line*`, `--accent`, `--coral`, `--gold`, `--cobalt`, `--violet`, `--ok/--attn/--err`, `--zone-1..5`). Text in a brand hue uses its `-ink` token. `--ink-3` is the text floor. Success and "active" states are Electric Cobalt; the palette has no green or teal.
2. **Flat, solid depth.** Depth comes from solid facets, a hairline and the 2px `--shadow-lip`. Gradients (CSS or SVG), blur glows and fade overlays are out of the language.
3. **Meaningful glyphs, not dots.** States, legends, channels and live/thinking indicators use a Lucide or `CadenceIcons` glyph (`IconLiveBars`, `IconSpark`, `IconManualHand`, `IconMcpPlug`, `IconSystemGear`), not small coloured circles.
4. **Un-nested Directed UX.** One primary horizon per route, secondary content under `ViewTabs`, sections as frameless `.band`s, lists as `divide-y` hairline rows, builders in a `Sheet`. A bordered box sits inside another bordered box nowhere.
5. **Typography.** `Geist` for UI and display, `Geist Mono` + tabular numerals (`.num`) for telemetry, `Barlow Condensed` (`.num kin`) only for hero instrument numerals. One text node per number; zeros are plain; text is at least 12px.
6. **Honest data grammar.** Unknown is `—`, true zero is `0`, estimates carry `~`, incomplete sums carry `≥`. Loading is a `Skeleton`, not a fake value. Totals go through `totalsState` / `TotalNum`.
7. **Units through `useUnits()`.** Storage is metric; format with the `format*` / `*ToDisplay` helpers, so components carry no hardcoded unit suffixes.
8. **Manual-first, optional AI.** Every write is reachable by taps and typed fields with no model configured and offline (outbox in `lib/client/outbox.ts`). One Quick-Log bar per screen; AI is a faster path beside the manual one.
9. **Targets and focus.** Desktop controls are at least 24×24, touch at least 44×44 (enforced in the `globals.css` component layer). Element resets live in `@layer base`; every control keeps a visible focus state.
10. **Tide is a Fox/Shiba**, body-positive across six stages; respect `ui.mascot_enabled`. Motion is CSS-only and still under `prefers-reduced-motion`.

## Shells and expressive art

- **Atelier** is the default shell (`components/shell/ShellFrame.tsx`, content capped at 1080px); **Chronicle** turns Today into a chronological spine; `.kinetic` only raises control heights on the gym floor and shares the one palette.
- Expressive slots are allowed to break the token grid only in their own files: `CadenceIcons.tsx` (24px monoline glyphs), `TidemarkMark`, `TideMascot` / `TideAvatar`, barbell plates (`lib/client/training-math.ts`), HR zones (`lib/client/cardio-math.ts`), Tide Rings, `FuelDial`, and the PNG/WebP art in `public/`. They are registered as `art_slots` in the UI contract.

## Reference map

Load only the file for the surface you are touching:

| Surface | Reference |
| --- | --- |
| Font stacks, the full light/dark token table, `-soft`/`-ink` variants, zones, plates, cards, target sizes | [references/tokens-typography.md](references/tokens-typography.md) |
| SSR auth gate, Directed UX, Settings categories, Coach workspace/thread/composer, Setup Studio, route states, PWA icons, safe areas, service worker | [references/shell-routes-pwa.md](references/shell-routes-pwa.md) |
| `useUnits()`, food logging (custom foods, Saved, shortcuts, presets), Activity/Inbox, Programs Hub/ProgramBuilder/LiveSession, honest totals and provenance, photo drafts, consent | [references/logging-workflows.md](references/logging-workflows.md) |
| Atelier/Chronicle/Kinetic modes, CadenceIcons, brand mark, favicons/OG/robots, Tide mascot and Tide Duo, gamification UI, Web Audio sound cues | [references/brand-art-motion.md](references/brand-art-motion.md) |

## Workflow

1. Read the matching reference section and the component it names before editing.
2. Add a new colour, radius or font as a token in `globals.css` and in `ui/contract.v1.yaml`, then use it; a literal in a component fails `ui-static`.
3. A new signed-in route goes into `PROTECTED_PATHS`, `APP_PATHS`, the `robots.ts` disallow list when personal, and the contract (`waypost-ui sync --apply`).
4. Run the verification below before reporting completion.

## Verification

```sh
npm run typecheck
npm run lint            # eslint src --max-warnings=0
npm run build && npm run check:secrets
waypost-ui static --dir . --contract ui/contract.v1.yaml
waypost-ui sync --check
# zero gradients and zero otter references in UI code (expect no output)
grep -rniE "(linear|radial|conic)-gradient|<linearGradient|<radialGradient" apps/web/src
grep -rni "otter" apps/web/src
```

`NEXT_PUBLIC_*` values and client bundles must never contain private keys, secret markers or operator identifiers (`scripts/check-bundle-secrets.mjs`). `waypost verify` runs `ui-static` automatically on UI changes.
