/**
 * Tidemark's own icon and motif set. 24 px grid, 1.5 px monoline strokes with round joins, and one
 * accent-filled shape per glyph. Geometry is built from arcs and straight runs so the set reads as one
 * architectural family next to Geist. Every fill is a solid colour.
 *
 * The `terracotta` tone name is kept for older call sites; it resolves to the theme accent. `coral` is the
 * warm brand tone.
 *
 * The set is static art, with one exception: `IconLiveBars`, the three-bar equaliser that marks a live
 * session (still under reduced motion). `active` deepens the soft accent fill (0.2 → 0.35, 180 ms) to mark the
 * selected destination.
 */
import type { ComponentType, ReactNode, SVGProps } from 'react';

export type IconTone = 'terracotta' | 'accent' | 'coral' | 'cobalt' | 'amber' | 'gold' | 'ok' | 'ink';

const TONE: Record<IconTone, string> = {
  terracotta: 'var(--accent)',
  accent: 'var(--accent)',
  coral: 'var(--coral)',
  cobalt: 'var(--cobalt)',
  amber: 'var(--amber)',
  gold: 'var(--gold)',
  ok: 'var(--ok)',
  ink: 'currentColor',
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'ref' | 'children'> {
  size?: number;
  tone?: IconTone;
  strokeWidth?: number;
  /** Selected state: deepens the soft accent fill. */
  active?: boolean;
  /** @deprecated Icons no longer animate. Accepted and ignored so older call sites keep compiling. */
  live?: boolean;
  /** Accessible name. Without it the icon is decorative. */
  title?: string;
}

export type CadenceIcon = ComponentType<IconProps>;

const SOLID = { fill: 'var(--ci)', stroke: 'none' } as const;
const SOFT = { fill: 'var(--ci)', fillOpacity: 0.2 } as const;
const LINE = { stroke: 'var(--ci)' } as const;

function Base({ size = 20, tone = 'terracotta', strokeWidth = 1.5, active = false, live: _live, title, className, style, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ci${active ? ' ci-active' : ''}${className ? ` ${className}` : ''}`}
      style={{ ['--ci' as string]: TONE[tone], ...style }}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────── brand

/** Brand constants for the emblem: fixed so the mark reads identically in every theme. */
const BRAND_COBALT = '#2563EB';
const BRAND_TANGERINE = '#FF4F28';

/**
 * The Tidemark emblem: Tide's geometric fox head (two pointed ears, a tapered muzzle) rising out of the
 * water, with the Electric Cobalt high-water crest drawn across the chin and, below, the Vibrant Tangerine
 * datum tick the tide has reached. Three flat pieces: the head in `currentColor`, the crest in cobalt, the
 * tick in tangerine. Inner ears, the cheek-mask line, eyes, nose and the crest channel are cut in `--bg`, so place the
 * mark on the page canvas.
 */
export function TidemarkMark({ size = 22, className, title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`ci${className ? ` ${className}` : ''}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {/* Pointed ears, flared cheek ruff and tapered muzzle: one flat shape */}
      <path d="M4 1.4L9.3 5.8H14.7L20 1.4L20.6 8.9L21.8 10.6L16.8 13.6L12 17L7.2 13.6L2.2 10.6L3.4 8.9Z" fill="currentColor" stroke="currentColor" strokeWidth={0.9} strokeLinejoin="round" />
      {/* Inner ears, cheek-mask line, eyes and nose: negative space */}
      <path d="M5.3 3.8L8.1 6.2L4.9 8Z M18.7 3.8L15.9 6.2L19.1 8Z" fill="var(--bg)" stroke="var(--bg)" strokeWidth={0.5} strokeLinejoin="round" />
      <path d="M3.4 10.3L8.8 11.3L12 13.6L15.2 11.3L20.6 10.3" stroke="var(--bg)" strokeWidth={0.65} strokeLinecap="round" strokeLinejoin="round" />
      <ellipse cx="9" cy="9.2" rx="1" ry="1.35" transform="rotate(-14 9 9.2)" fill="var(--bg)" />
      <ellipse cx="15" cy="9.2" rx="1" ry="1.35" transform="rotate(14 15 9.2)" fill="var(--bg)" />
      <path d="M11 14.6h2L12 15.8Z" fill="var(--bg)" stroke="var(--bg)" strokeWidth={0.55} strokeLinejoin="round" />
      {/* High-water crest: a clear channel, then the cobalt wave */}
      <path d="M1.6 19c1.75-1.8 3.45-1.8 5.2 0s3.45 1.8 5.2 0 3.45-1.8 5.2 0 3.45 1.8 5.2 0" stroke="var(--bg)" strokeWidth={4.4} strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2 19c1.7-1.75 3.3-1.75 5 0s3.3 1.75 5 0 3.3-1.75 5 0 3.3 1.75 5 0" stroke={BRAND_COBALT} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
      {/* Datum tick: the mark the tide has reached */}
      <path d="M8 22.6h8" stroke={BRAND_TANGERINE} strokeWidth={1.8} strokeLinecap="round" />
    </svg>
  );
}

/** @deprecated Use `TidemarkMark`. Kept so older imports keep compiling; `live` is accepted and ignored. */
export function CadenceMark({ size = 22, className, title }: { size?: number; /** @deprecated ignored */ live?: boolean; className?: string; title?: string }) {
  return <TidemarkMark size={size} className={className} title={title} />;
}

// ─────────────────────────────────────────────────────────────── navigation

export function IconToday(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M6.2 16.5a5.8 5.8 0 0 1 11.6 0Z" {...SOFT} stroke="none" />
      <path d="M6.2 16.5a5.8 5.8 0 0 1 11.6 0" />
      <path d="M2.8 16.5h18.4M7.5 20h9" />
      <path d="M12 4.2v2.3M5.2 8.3l1.7 1.6M18.8 8.3l-1.7 1.6" {...LINE} />
    </Base>
  );
}

export function IconFuel(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3.5 11.5h17a8.5 8.5 0 0 1-17 0Z" {...SOFT} />
      <path d="M9 20.5h6" />
      <path d="M12.2 8.6c-.2-2.9 1.6-5 4.9-5.3.3 3-1.6 5.1-4.9 5.3Z" {...SOLID} />
    </Base>
  );
}

export function IconTrain(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M1.8 12h1.3M8.6 12h6.8M20.9 12h1.3" />
      <rect x="5.6" y="6" width="3" height="12" rx="1.1" {...SOLID} />
      <rect x="15.4" y="6" width="3" height="12" rx="1.1" {...SOLID} />
      <rect x="3.1" y="8.6" width="2.5" height="6.8" rx="0.9" />
      <rect x="18.4" y="8.6" width="2.5" height="6.8" rx="0.9" />
    </Base>
  );
}

export function IconCardio(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="2.8" y="6.2" width="18.4" height="11.6" rx="5.8" />
      <rect x="6.2" y="9.6" width="11.6" height="4.8" rx="2.4" {...SOFT} />
      <circle cx="17.4" cy="6.4" r="2" {...SOLID} />
    </Base>
  );
}

export function IconProgress(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 3.8V20h16.6" />
      <circle cx="8" cy="12.4" r="0.9" />
      <circle cx="12.6" cy="14.6" r="0.9" />
      <circle cx="15.4" cy="7.6" r="0.9" />
      <path d="M6.8 16c2.6-.3 3.9-2.2 5.6-3.8 1.7-1.6 3.2-3.5 6-4.5" {...LINE} />
      <circle cx="19" cy="7.4" r="1.9" {...SOLID} />
    </Base>
  );
}

export function IconGoals(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M2.8 20 9.4 9.2l3.3 5.2 2.1-3.1L21.2 20Z" {...SOFT} />
      <path d="M9.4 9.2v-6" />
      <path d="M9.4 3.4l5.2 1.7-5.2 1.9Z" fill="var(--ci)" stroke="var(--ci)" />
    </Base>
  );
}

export function IconReceipts(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M6 3.2h12v17.6l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5Z" />
      <path d="M9 8h6M9 11.5h2.6" />
      <circle cx="14.6" cy="14.4" r="2.7" {...SOLID} />
      <path d="M13.5 14.4l.8.8 1.5-1.6" stroke="var(--bg)" strokeWidth={1.2} />
    </Base>
  );
}

export function IconSettings(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 7.5h8.8M17.6 7.5H20M4 16.5h2.4M11.2 16.5H20" />
      <circle cx="15.2" cy="7.5" r="2.3" {...SOLID} />
      <circle cx="8.8" cy="16.5" r="2.3" />
    </Base>
  );
}

// ─────────────────────────────────────────────────────────────── coach

/** The Coach's own glyph: a core with a precessing orbit. */
export function IconCoach(p: IconProps) {
  return (
    <Base {...p}>
      <g>
        <ellipse cx="12" cy="12" rx="9.2" ry="4.2" transform="rotate(-28 12 12)" />
        <circle cx="20.1" cy="7.7" r="1.5" fill="currentColor" stroke="none" />
      </g>
      <circle cx="12" cy="12" r="3.3" {...SOLID} />
      <path d="M5 2.6l.6 1.7 1.7.6-1.7.6L5 7.2l-.6-1.7-1.7-.6 1.7-.6Z" fill="currentColor" stroke="none" />
    </Base>
  );
}

export function IconSpark(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M10.6 3.2l1.8 5.2 5.2 1.8-5.2 1.8-1.8 5.2-1.8-5.2-5.2-1.8 5.2-1.8Z" {...SOFT} />
      <path d="M18.2 14.4l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8Z" {...SOLID} />
    </Base>
  );
}

export function IconQuick(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4.5 6.8l5.2 5.2-5.2 5.2" />
      <path d="M12.6 17.2h7" stroke="var(--ci)" strokeWidth={2.2} />
    </Base>
  );
}

export function IconNutritionist(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4.6 19.4C4.2 10.6 9.4 5 19.4 4.6c.4 9.4-5 14.6-14.8 14.8Z" {...SOFT} />
      <path d="M4.6 19.4l9-9M9.4 14.6v-3.8M9.4 14.6h3.8" />
      <circle cx="16.4" cy="7.6" r="1.4" {...SOLID} />
    </Base>
  );
}

export function IconStrength(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M8.6 9.2a3.6 3.6 0 1 1 6.8 0" />
      <path d="M7.2 9.2h9.6c1.6 1.6 2.6 3.6 2.6 5.6a5.4 5.4 0 0 1-5.4 5.7h-4a5.4 5.4 0 0 1-5.4-5.7c0-2 1-4 2.6-5.6Z" {...SOFT} />
      <path d="M9.6 15.2h4.8" stroke="var(--ci)" strokeWidth={2.2} />
    </Base>
  );
}

export function IconTdee(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M12 2.8c.7 3.6 5.4 5.4 5.4 10.6a5.4 5.4 0 0 1-10.8 0c0-2.2 1-3.6 2.2-4.6.2 1.7.9 2.6 1.9 2.9-.5-3.2 0-6.5 1.3-8.9Z" />
      <path d="M12 18.2a2.3 2.3 0 0 1-2.3-2.3c0-1.3 1.3-2.1 2.3-3.5 1 1.4 2.3 2.2 2.3 3.5a2.3 2.3 0 0 1-2.3 2.3Z" {...SOLID} />
      <path d="M8 21.4h8" />
    </Base>
  );
}

export function IconPrep(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="4" y="13.5" width="16" height="6.7" rx="1.6" {...SOFT} />
      <rect x="5.6" y="7.4" width="12.8" height="6.1" rx="1.5" />
      <path d="M8.6 4.4h6.8M9.6 16.9h4.8" />
      <path d="M10 10.5h4" stroke="var(--ci)" strokeWidth={2.2} />
    </Base>
  );
}

// ─────────────────────────────────────────────────────────────── meal slots

export function IconBreakfast(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4.5 9.5H16v5a5 5 0 0 1-5 5H9.5a5 5 0 0 1-5-5Z" {...SOFT} />
      <path d="M16 11h1.4a2.6 2.6 0 0 1 0 5.2h-1.7" />
      <path d="M8 3.4c-.9 1 .9 2.1 0 3.2M11.8 3.4c-.9 1 .9 2.1 0 3.2" {...LINE} />
    </Base>
  );
}

export function IconLunch(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3.5 12h17a8.5 8.5 0 0 1-17 0Z" {...SOFT} />
      <path d="M9 20.6h6" />
      <path d="M10 3.2l3.2 8.8M14.8 3.6l-1.2 8.4" {...LINE} />
    </Base>
  );
}

export function IconDinner(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 16.4a8 8 0 0 1 16 0Z" {...SOFT} />
      <path d="M2.8 19.4h18.4" />
      <circle cx="12" cy="6.6" r="1.4" {...SOLID} />
      <path d="M7.8 13.4a4.6 4.6 0 0 1 3-3" {...LINE} />
    </Base>
  );
}

export function IconSnack(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M20.2 12.6A8.3 8.3 0 1 1 11.4 3.8a3.2 3.2 0 0 0 3.7 3.8 3.2 3.2 0 0 0 3.8 3.4 2.6 2.6 0 0 0 1.3 1.6Z" {...SOFT} />
      <circle cx="8.6" cy="10.4" r="1.1" {...SOLID} />
      <circle cx="12.6" cy="14.8" r="1.1" {...SOLID} />
      <circle cx="8.2" cy="15.4" r="1.1" {...SOLID} />
    </Base>
  );
}

export function IconPreWorkout(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M13.2 2.8 5.6 13.4h5.2l-1 7.8 8.6-11.2H13Z" fill="var(--ci)" fillOpacity={0.9} />
    </Base>
  );
}

export function IconPostWorkout(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M8.5 14h7l-.45 6.4H8.95Z" {...SOLID} />
      <path d="M8 8h8l-.9 12.4H8.9ZM7.4 5h9.2v3H7.4ZM10.6 5V3.4h2.8V5" />
    </Base>
  );
}

export function IconMeal(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="12" cy="12.4" r="5.4" {...SOFT} />
      <path d="M3.4 4v4.6a1.6 1.6 0 0 0 3.2 0V4M5 10.2V20M20.4 4c-1.6 1.6-2.2 4.2-2.2 7.2h2.2ZM20.4 11.2V20" />
    </Base>
  );
}

const SLOT_ICON: Record<string, CadenceIcon> = {
  breakfast: IconBreakfast,
  lunch: IconLunch,
  dinner: IconDinner,
  snack: IconSnack,
  pre_workout: IconPreWorkout,
  post_workout: IconPostWorkout,
};

export function MealSlotIcon({ slot, ...p }: IconProps & { slot: string }) {
  const Icon = SLOT_ICON[slot] ?? IconMeal;
  return <Icon {...p} />;
}

// ─────────────────────────────────────────────────────────────── cardio modalities

function IconRun(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M2.8 16.4v-5.6l2.9-.6 2.4 1.9 2.7-4.5 2.9 3.6 4.9 2c1.7.7 2.6 1.5 2.6 3.2Z" {...SOFT} />
      <path d="M10.3 9.6l1.3 1M11.9 12.2l1.2-.9" />
      <path d="M2.8 19.6h18.4" stroke="var(--ci)" strokeWidth={2.2} strokeDasharray="5 3" />
    </Base>
  );
}
function IconWalk(p: IconProps) {
  return (
    <Base {...p}>
      <ellipse cx="8.4" cy="8.4" rx="2.4" ry="3.8" transform="rotate(-12 8.4 8.4)" {...SOFT} />
      <circle cx="9" cy="14.4" r="1.4" />
      <ellipse cx="15.6" cy="12" rx="2.4" ry="3.8" transform="rotate(12 15.6 12)" {...SOLID} />
      <circle cx="15" cy="18.2" r="1.4" {...SOLID} />
    </Base>
  );
}
function IconHike(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M2.8 19.6 9 8.4l3.4 5.6 2-2.8 6.8 8.4Z" {...SOFT} />
      <path d="M9 8.4l-1.5 3.6 1.7-.6 1.2 1.4" />
      <circle cx="17.6" cy="5.4" r="1.9" {...SOLID} />
    </Base>
  );
}
function IconCycle(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="6" cy="16" r="3.8" />
      <circle cx="18" cy="16" r="3.8" />
      <path d="M6 16l4.2-7.2h5.2L18 16M10.2 8.8l3.2 7.2H6M14.4 6.2h2.4" />
      <circle cx="13.4" cy="16" r="1.4" {...SOLID} />
    </Base>
  );
}
function IconIndoorCycle(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="8" cy="15.2" r="4.6" {...SOFT} />
      <path d="M8 15.2 12.6 8h4.2M12.6 8l3.4 8.6M3.4 20.6h17.2M16 16.6v4M11.6 5.6h2.6" />
      <circle cx="8" cy="15.2" r="1.4" {...SOLID} />
    </Base>
  );
}
function IconRow(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M5 4.6l11.6 11.6" />
      <circle cx="5" cy="4.6" r="1.3" />
      <path d="M16.6 16.2l3.6 1.2-1.2-3.6Z" fill="var(--ci)" stroke="var(--ci)" />
      <path d="M2.8 20c1.5-1.2 3-1.2 4.5 0s3 1.2 4.5 0 3-1.2 4.5 0 3 1.2 4.5 0" {...LINE} />
    </Base>
  );
}
function IconSwim(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="16.4" cy="7" r="1.9" {...SOLID} />
      <path d="M4.4 12.4 9 9l3.2 2.2 3-1.2" />
      <path d="M2.8 15.8c1.5-1.2 3-1.2 4.5 0s3 1.2 4.5 0 3-1.2 4.5 0 3 1.2 4.5 0" {...LINE} />
      <path d="M2.8 19.6c1.5-1.2 3-1.2 4.5 0s3 1.2 4.5 0 3-1.2 4.5 0 3 1.2 4.5 0" />
    </Base>
  );
}
function IconElliptical(p: IconProps) {
  return (
    <Base {...p}>
      <ellipse cx="12" cy="15.6" rx="8.6" ry="3.6" {...SOFT} />
      <path d="M8 15.6 10.4 5M16 15.6 13.6 5M9.2 5h2.4M12.4 5h2.4" />
      <circle cx="8" cy="15.6" r="1.4" {...SOLID} />
      <circle cx="16" cy="15.6" r="1.4" {...SOLID} />
    </Base>
  );
}
function IconStair(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3 20.4h4.6v-4.6h4.6v-4.6h4.6V6.6H21" />
      <path d="M4.4 11.4l5-5M9.4 6.4H6.2M9.4 6.4v3.2" {...LINE} />
    </Base>
  );
}
function IconStopwatch(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="12" cy="13" r="7.6" {...SOFT} />
      <path d="M12 8.4V13l3 2M10 2.8h4M12 2.8v2.6" />
      <circle cx="12" cy="13" r="1.3" {...SOLID} />
    </Base>
  );
}

const CARDIO_ICON: Record<string, CadenceIcon> = {
  run: IconRun,
  walk: IconWalk,
  hike: IconHike,
  cycle: IconCycle,
  indoor_cycle: IconIndoorCycle,
  row: IconRow,
  swim: IconSwim,
  elliptical: IconElliptical,
  stair: IconStair,
};

export function CardioIcon({ type, ...p }: IconProps & { type: string }) {
  const Icon = CARDIO_ICON[type] ?? IconStopwatch;
  return <Icon {...p} />;
}

// ─────────────────────────────────────────────────────────────── motifs

/** Recovery shield: a rest day that keeps momentum intact. */
export function IconShield(p: IconProps) {
  return (
    <Base tone="ok" {...p}>
      <path d="M12 2.9l7.4 2.7v5.5c0 4.6-2.9 8.2-7.4 9.9-4.5-1.7-7.4-5.3-7.4-9.9V5.6Z" {...SOFT} />
      <path d="M13.9 8.3a3.7 3.7 0 1 0 1.9 5.9 3.2 3.2 0 0 1-1.9-5.9Z" {...SOLID} />
    </Base>
  );
}

export function IconDrop(p: IconProps) {
  return (
    <Base tone="cobalt" {...p}>
      <path d="M12 3.2c3 3.6 5.6 6.6 5.6 10a5.6 5.6 0 0 1-11.2 0c0-3.4 2.6-6.4 5.6-10Z" {...SOFT} />
      <path d="M9.4 13.6a2.7 2.7 0 0 0 2.2 2.6" {...LINE} />
    </Base>
  );
}

export function IconElectrolyte(p: IconProps) {
  return (
    <Base tone="cobalt" {...p}>
      <path d="M12 3.2c3 3.6 5.6 6.6 5.6 10a5.6 5.6 0 0 1-11.2 0c0-3.4 2.6-6.4 5.6-10Z" />
      <path d="M12.6 9.4l-2.4 3.8h3.2l-2 3.8" {...LINE} />
    </Base>
  );
}

export function IconScale(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="3.6" y="4.4" width="16.8" height="15.6" rx="3.6" {...SOFT} />
      <path d="M8 9.4a5.6 5.6 0 0 1 8 0" />
      <path d="M12 11.4l1.6-2.6" stroke="var(--ci)" strokeWidth={2} />
    </Base>
  );
}

export function IconPlates(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="12" cy="12" r="8.6" {...SOFT} />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.6" {...SOLID} />
    </Base>
  );
}

// ─────────────────────────────────────────────────────────────── semantic minis

/** Energy and fuel: a faceted flame over a base rule. */
export function IconFuelFlame(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M12.4 2.8l4 5.2 1.7 5.1-2.3 4.6H8.2l-2.3-4.6 1.9-3.9 2 1.7.8-4.7Z" {...SOFT} />
      <path d="M12.1 11.2l2.3 3.5-.9 3H10.5l-.9-3Z" {...SOLID} />
      <path d="M6.5 21h11" />
    </Base>
  );
}

/** Strength: a loaded bar with hex-cut plates. */
export function IconBarbell(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M1.8 12h2M9 12h6M20.2 12h2" />
      <path d="M5.8 6.2h2.4l.9 1.5v8.6l-.9 1.5H5.8l-.9-1.5V7.7Z" {...SOLID} />
      <path d="M15.8 6.2h2.4l.9 1.5v8.6l-.9 1.5h-2.4l-.9-1.5V7.7Z" {...SOLID} />
      <path d="M3.3 9.2v5.6M20.7 9.2v5.6" />
    </Base>
  );
}

/** Body weight and trend: a scale whose readout is a wave. */
export function IconScaleWave(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="3.4" y="4" width="17.2" height="16" rx="3.8" {...SOFT} />
      <path d="M8.2 8.4h7.6" />
      <path d="M6.8 14.2c1.3-1.5 2.6-1.5 3.9 0s2.6 1.5 3.9 0 2.6-1.5 3.9 0" {...LINE} strokeWidth={2} />
    </Base>
  );
}

/** Hydration: a drop carrying a tide line. */
export function IconHydrationDrop(p: IconProps) {
  return (
    <Base tone="cobalt" {...p}>
      <path d="M12 2.8c3.2 3.8 6 7 6 10.6a6 6 0 0 1-12 0c0-3.6 2.8-6.8 6-10.6Z" {...SOFT} />
      <path d="M8.4 14.2c1.2-1.4 2.4-1.4 3.6 0s2.4 1.4 3.6 0" {...LINE} strokeWidth={2} />
    </Base>
  );
}

/**
 * Live session: a three-bar equaliser. The bars rise and fall out of step (`tide-wave-bar`); under reduced
 * motion they hold three different heights, so the glyph still reads as "live".
 */
export function IconLiveBars({ size = 20, tone = 'coral', title, className, style, strokeWidth: _strokeWidth, active: _active, live: _live, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`ci${className ? ` ${className}` : ''}`}
      style={{ ['--ci' as string]: TONE[tone], ...style }}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
      {...rest}
    >
      <g fill="var(--ci)">
        <rect className="tide-wave-bar" x="4" y="4" width="4.2" height="16" rx="1.4" />
        <rect className="tide-wave-bar" x="9.9" y="4" width="4.2" height="16" rx="1.4" />
        <rect className="tide-wave-bar" x="15.8" y="4" width="4.2" height="16" rx="1.4" />
      </g>
    </svg>
  );
}

/** Achievements: a trophy cup set on a crest. */
export function IconTrophyCrest(p: IconProps) {
  return (
    <Base tone="gold" {...p}>
      <path d="M7.2 3.6h9.6v5.2a4.8 4.8 0 0 1-9.6 0Z" {...SOFT} />
      <path d="M7.2 5.4H4.6v1.4a2.9 2.9 0 0 0 2.9 2.9M16.8 5.4h2.6v1.4a2.9 2.9 0 0 1-2.9 2.9M12 13.6v3.2" />
      <path d="M7.8 20.6l1.3-3.8h5.8l1.3 3.8Z" {...SOLID} />
      <path d="M12 5.6l.8 1.7 1.7.3-1.25 1.3.3 1.8L12 9.9l-1.55.8.3-1.8L9.5 7.6l1.7-.3Z" {...SOLID} />
    </Base>
  );
}

/** Logged by hand: a pointing hand tapping a field. */
export function IconManualHand(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M9.2 11.6V5.4a1.6 1.6 0 0 1 3.2 0v5.2l4.5.9a2.4 2.4 0 0 1 1.9 2.7l-.6 3.7a2.8 2.8 0 0 1-2.8 2.3h-3.7a3.6 3.6 0 0 1-2.9-1.5l-3.3-4.5a1.5 1.5 0 0 1 2.2-2Z" {...SOFT} />
      <path d="M5.4 4.6L4 3.2M9.2 2.8V1.2M3.4 8.4H1.8" {...LINE} />
    </Base>
  );
}

/** Written through a connected app (MCP): a plug meeting its socket. */
export function IconMcpPlug(p: IconProps) {
  return (
    <Base tone="cobalt" {...p}>
      <path d="M8.2 3v4.2M15.8 3v4.2" />
      <path d="M5.6 7.2h12.8v3.6a6.4 6.4 0 0 1-12.8 0Z" {...SOFT} />
      <path d="M12 17.2V21" />
      <path d="M10 11.4l1.5 1.5 2.7-2.9" {...LINE} strokeWidth={1.8} />
    </Base>
  );
}

/** Done by the system (a scheduled job, a sync, a migration): a hex-nut gear. */
export function IconSystemGear(p: IconProps) {
  return (
    <Base tone="ink" {...p}>
      <path d="M12 2.6l2.3 1.8 2.9-.4 1.1 2.7 2.7 1.1-.4 2.9 1.8 2.3-1.8 2.3.4 2.9-2.7 1.1-1.1 2.7-2.9-.4-2.3 1.8-2.3-1.8-2.9.4-1.1-2.7-2.7-1.1.4-2.9L1.6 13l1.8-2.3-.4-2.9 2.7-1.1 1.1-2.7 2.9.4Z" {...SOFT} transform="translate(0 -1)" />
      <path d="M12 8.6l3 1.7v3.4l-3 1.7-3-1.7v-3.4Z" fill="var(--accent)" stroke="var(--accent)" />
    </Base>
  );
}

export type PrFlagKind = 'e1rm' | 'load' | 'reps_at_load' | 'volume';

/** PR Trophy Medal. The disc glyph tells the record type apart without relying on colour. */
export function PrMedal({ flag, tone = 'gold', ...p }: IconProps & { flag: PrFlagKind }) {
  return (
    <Base tone={tone} {...p}>
      <path d="M7.6 2.6l2.7 5.6M16.4 2.6l-2.7 5.6M10.4 2.6l1.6 3.3 1.6-3.3" />
      <circle cx="12" cy="14.6" r="6.3" {...SOFT} />
      {flag === 'e1rm' ? (
        <path d="M10.9 13.2l1.4-1v5M10.7 17.2h3.1" stroke="var(--ci)" strokeWidth={1.7} />
      ) : flag === 'load' ? (
        <>
          <circle cx="12" cy="14.6" r="2.7" {...SOLID} />
          <circle cx="12" cy="14.6" r="0.8" fill="var(--bg)" stroke="none" />
        </>
      ) : flag === 'reps_at_load' ? (
        <path d="M10 12.6l4 4M14 12.6l-4 4" stroke="var(--ci)" strokeWidth={1.7} />
      ) : (
        <path d="M9.7 17v-2M12 17v-4.6M14.3 17v-3.2" stroke="var(--ci)" strokeWidth={1.9} />
      )}
    </Base>
  );
}

export const PR_LABEL: Record<PrFlagKind, string> = {
  e1rm: 'Estimated 1RM',
  load: 'Heaviest load',
  reps_at_load: 'Most reps at a load',
  volume: 'Session volume',
};
