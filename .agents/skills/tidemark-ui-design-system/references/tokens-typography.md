# Tokens, Typography, Surfaces & Target Sizes

Reference for the `tidemark-ui-design-system` skill: Typography, the Cobalt & Tangerine Pop token table, ink/zone/plate tokens, tactile cards, and touch target sizes.

## Professional Typography System (`apps/web/src/app/layout.tsx` & `globals.css`)
- **Primary Display & UI (`--font-display`, `--font-sans`):** `Geist` (crisp neo-grotesque precision with tight `-0.03em` display tracking — never use playful serifs or cursive/wonky italics).
- **Precision Telemetry (`--font-mono`, `.num`):** `Geist Mono` with `font-variant-numeric: tabular-nums` across all calories, macro grams, weights, e1RM, paces, HR BPM, token counts, and costs. **Zeros are plain, never slashed** (no `slashed-zero`, no `"zero" 1`). `.num-display` is the tabular `Geist` sans cut for mid-size figures (macro values, streak and trend numerals).
- **Hero telemetry (`--font-kinetic`, `.kin`):** `Barlow Condensed` (600/700), tabular, for the few large instrument numerals: Today's Fuel Dial centre, rest timers, barbell plate totals, active gym-floor readouts. Write `className="num kin"` (`.kin` is declared after `.num`, so it wins).
- **One text node per number.** `AnimatedNumber` renders only the rolling value; while it rolls it carries `role="img"` + `aria-label` with the final value. Never stack a visible number and an `sr-only` copy.

## Colour: Cobalt & Tangerine Pop, WCAG 2.2 AA (`globals.css`)
- **Tokens only, never a literal colour in a component.** Two themes on `:root` / `:root[data-theme="dark"]`. **ZERO green or teal anywhere** — success, `ok`, "saved" and "active" states are Electric Cobalt.

  | Token | Light | Dark | Use |
  | --- | --- | --- | --- |
  | `--bg` | `#F5F7FC` | `#0B0E18` | page canvas |
  | `--elevated` | `#FFFFFF` | `#131828` | tiles, sheets, composer |
  | `--surface` / `--sunken` | `#ECF1FA` / `#E1E8F5` | `#1A2136` / `#0E1220` | wells, tracks, hover |
  | `--ink` / `--ink-2` / `--ink-3` | `#0F172A` / `#334155` / `#5B6B82` | `#F4F7FF` / `#BAC6DF` / `#8394B8` | text |
  | `--line` / `--line-strong` | `#D7E0F0` / `#B5C4DF` | `#26314D` / `#3A4970` | hairlines |
  | `--accent` (Electric Cobalt) | `#2563EB` | `#4F8BFF` | primary action, Tide, AI Coach, switches |
  | `--coral` (Vibrant Tangerine) | `#FF4F28` | `#FF6B47` | warm brand moments, training, manual logs |
  | `--gold` (Sunburst Gold) | `#D97706` | `#FBBF24` | medals, PRs, rewards |
  | `--cobalt` (Ocean Sky) | `#0284C7` | `#38BDF8` | hydration, MCP, data |
  | `--violet` (Berry Violet) | `#7C3AED` | `#A78BFA` | system, secondary series |
  | `--ok` / `--attn` / `--err` | `#2563EB` / `#9A4E04` / `#DC2626` | `#4F8BFF` / `#FBBF24` / `#F87171` | status (`ok` = Electric Cobalt) |

  Each brand hue has `-soft` (tinted fill) and `-ink` (AA text) variants. **Text in a brand colour always uses the ink token**: `text-accent-ink`, `text-coral-ink`, `text-gold-ink`, `text-cobalt-ink`, `text-violet-ink` — never `text-gold` / `text-coral` on the canvas. `--on-accent` / `--on-gold` sit on solid fills. `--accent-lip` / `--ink-lip` are the 2px lips under solid buttons. `terracotta` remains an `IconTone` alias of the accent for old call sites; `--amber` aliases `--attn`.
- **`--ink-3` is the floor for text.** It passes 4.5:1 on `--bg`, `--surface` and `--elevated` in both themes. Never thin hint, label or placeholder text with `/70`, `/80` or `opacity` — pick `text-ink-3` or `text-ink-2`. Opacity modifiers stay fine on borders and fills.
- **ZERO gradients.** No `linear-gradient`, `radial-gradient`, `conic-gradient`, gradient masks or fade-out overlays anywhere in `apps/web/src/**`, SVG `<linearGradient>` included. Depth comes from solid facets, a hairline and a solid 2px lip (`--shadow-lip`). A sticky footer separates from content with `border-t border-line bg-bg`, never a fade (the Coach composer is the reference).
- **ZERO lazy circle dots.** Never mark a state, a legend entry, a list bullet, a channel or "recording/thinking" with a small coloured `rounded-full` dot (`h-1.5 w-1.5`, `h-2 w-2`…). Use a meaning-bearing glyph instead: Lucide `Check` / `Minus` / `HelpCircle` / `ShieldCheck` / `AlertTriangle` / `ChevronRight`, or a bespoke `CadenceIcons` glyph (`IconLiveBars` for live / thinking / recording, `IconSpark` for AI, `IconManualHand` / `IconMcpPlug` / `IconSystemGear` for channels). Small status badges holding a glyph are `rounded-[5px]` squares. Switch thumbs, avatar tiles and count badges are not dots and may stay round.
- **No second theme.** `.kinetic` inherits the page palette and only loosens control heights on the gym floor. Do not re-introduce a per-route palette.
- **Heart-rate zones:** `--zone-1`…`--zone-5` with `--zone-ink` for text on a zone fill (`ZONES[].color` / `ZONES[].ink` / `ZONE_INK` in `lib/client/cardio-math.ts`). Never `text-white` on a zone.
- **Barbell plates are matte** (`lib/client/training-math.ts`), each with its own `ink`. `PLATES_KG` (25/20/15/10/5/2.5/1.25) and `PLATES_LB` (45/35/25/10/5/2.5) via `platesFor(unit)`.
- **Disabled primary buttons stay readable:** `.btn-primary:disabled` / `.btn-ink:disabled` use `--surface` + `--line` + `--ink-3` at `opacity: 1`.

## Tactile elevated cards (`.card`, `Card`, `StatCard` in `components/ui/kit.tsx`)
- **`.card`** is a flat `--elevated` tile: 1px `--line`, 18px radius, a solid 2px lip (`--shadow-lip`), no blur shadow. `data-tone="accent|coral|gold|cobalt|sunken"` tints it for a brand moment; `.card-press` lifts on hover and presses 1px on `:active`. `.tactile` gives buttons the same press.
- **Use cards for objects, bands for sections — un-nested Directed UX.** A card holds one thing that must read as an object: a stat, the Tide companion, a medal. Sections, lists and groups are frameless `.band`s on the canvas. **Never a bordered box inside a bordered box**: inside any frame use hairline rows (`divide-y divide-line`), a borderless tinted well (`rounded-xl bg-surface`) or a `border-l-2` rule. Text is never smaller than 12px (no `text-[10px]`/`text-[11px]` clutter).
- **Reference layouts.** Settings: every `Group` is a frameless `.band` (hairline above, `pt-6`), so theme tiles, step buttons and wells inside it are never card-in-card; the canonical MCP URL hangs off a `border-l-2 border-accent` rule and authorized clients are `divide-y` rows. Activity: a frameless *Channel mix* band (`border-y`, segmented bar + four icon tiles that filter by channel), then one open section per day (`border-b border-line-strong` date header, hairline `ReceiptRow`s, receipt details on a `border-l-2` rule), and the Inbox as hairline `InboxRow card` rows (the `card` prop now means *roomier row*, not a box; a deep-linked target gets `border-l-2 border-accent bg-accent-soft/40`). Coach empty state: tactile engine chips (`rounded-xl border bg-elevated` + `--shadow-lip`, `active:translate-y-px`) over a frameless `border-y` instrument grid.

## Target sizes (`globals.css`)
- **Desktop ≥ 24×24, touch ≥ 44×44.** Under `@media (pointer: coarse), (max-width: 767px)` the component layer forces 44px on `.btn`, `.btn-sm`, `.btn-icon`, interactive `.pill`, `.seg-opt`, `button`/`a` `.chip`, `.input-sm` and `.link-target` (with `!important`, so a `min-h-9` utility cannot shrink them).
- **Inline text links that act as controls take `.link-target`** (`inline-flex`, 32px desktop, 44px touch): `More →`, `Edit`, `Set target`, `Cardio →`.
- **`.pill[data-tone="quiet"]`** is the neutral toggle for chart series and filters (ink on `--surface` when on), so the accent stays reserved for the primary action.
