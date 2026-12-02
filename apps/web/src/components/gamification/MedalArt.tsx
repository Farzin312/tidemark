/**
 * Medal artwork: flat, faceted vector medals for the 18 lifetime medals and the 5 monthly challenges.
 *
 * Each medal is a cut-gem construction on a 100 × 100 grid: a dark rim, a fan of bevel facets shaded by which
 * way each edge faces (light falls from the top left), a flat table, and one glyph. Every fill is a solid
 * colour. The outer silhouette tells the category apart without relying on colour:
 * strength = shield / octagon, nutrition = rounded hexagon / crest, consistency = compass star / tide crest,
 * mastery = crowned diamond with laurel, monthly challenge = scalloped seal with ribbon tails.
 */
import type { MedalTier } from '@cadence/domain';
import { useId, type JSX, type ReactNode } from 'react';

type Pt = readonly [number, number];

interface Tones {
  rim: string;
  light: string;
  base: string;
  dark: string;
  deep: string;
  table: string;
  inlay: string;
  glyph: string;
  accent: string;
  ribbon: string;
  ribbonDark: string;
}

/** `MonthlyChallengeTier` adds `platinum`; it shares the obsidian treatment's place at the top of the ladder. */
type AnyTier = MedalTier | 'platinum';

const TONES: Record<AnyTier, Tones> = {
  // Locked: a hueless pewter silhouette. No facet uses `--elevated`, so the shape never melts into the card it
  // sits on; an `--ink-3` rim and glyph keep the outline and the icon crisp in both themes while staying clearly
  // quieter than any earned tier.
  locked: {
    rim: 'var(--ink-3)',
    light: 'var(--surface)',
    base: 'var(--sunken)',
    dark: 'var(--line)',
    deep: 'var(--line-strong)',
    table: 'var(--surface)',
    inlay: 'var(--line-strong)',
    glyph: 'var(--ink-3)',
    accent: 'var(--surface)',
    ribbon: 'var(--line-strong)',
    ribbonDark: 'var(--ink-3)',
  },
  bronze: {
    rim: '#6B3613',
    light: '#F0B682',
    base: '#CF8447',
    dark: '#A9622B',
    deep: '#854719',
    table: '#DB9458',
    inlay: '#854719',
    glyph: '#4A230A',
    accent: '#FCE0C2',
    ribbon: '#0D7A6F',
    ribbonDark: '#095C54',
  },
  silver: {
    rim: '#47575F',
    light: '#F6FAFB',
    base: '#C5D2D8',
    dark: '#9AABB3',
    deep: '#74868F',
    table: '#DDE7EB',
    inlay: '#74868F',
    glyph: '#28363D',
    accent: '#FFFFFF',
    ribbon: '#1D5FD6',
    ribbonDark: '#1649A8',
  },
  gold: {
    rim: '#845004',
    light: '#FFE38F',
    base: '#F2B32B',
    dark: '#D08E0F',
    deep: '#A56905',
    table: '#F9C748',
    inlay: '#A56905',
    glyph: '#472B02',
    accent: '#FFF5CC',
    ribbon: '#D94E2A',
    ribbonDark: '#A83619',
  },
  obsidian: {
    rim: '#1F4A50',
    light: '#2E5E64',
    base: '#17393E',
    dark: '#0F292D',
    deep: '#091B1E',
    table: '#0D2327',
    inlay: '#2DD4BF',
    glyph: '#F5B731',
    accent: '#2DD4BF',
    ribbon: '#E8A317',
    ribbonDark: '#B4690E',
  },
  platinum: {
    rim: '#33474F',
    light: '#FFFFFF',
    base: '#D5E4E6',
    dark: '#A9C2C6',
    deep: '#7D9BA0',
    table: '#E9F3F3',
    inlay: '#0D7A6F',
    glyph: '#0A4A44',
    accent: '#2DD4BF',
    ribbon: '#0D7A6F',
    ribbonDark: '#095C54',
  },
};

// ─────────────────────────────────────────────────────────────── silhouettes

function ring(cx: number, cy: number, radii: readonly number[], points: number, turnDeg = 0): Pt[] {
  const out: Pt[] = [];
  const n = points * radii.length;
  for (let i = 0; i < n; i += 1) {
    const r = radii[i % radii.length]!;
    const a = (2 * Math.PI * i) / n + (turnDeg * Math.PI) / 180 - Math.PI / 2;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

const scale = (pts: readonly Pt[], cx: number, cy: number, k: number): Pt[] => pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
const str = (pts: readonly Pt[]) => pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');

type ShapeName = 'shield' | 'octagon' | 'hexagon' | 'crest' | 'compass' | 'tide' | 'diamond' | 'seal';

interface Shape {
  outer: Pt[];
  table: Pt[];
  cx: number;
  cy: number;
  /** Rounded corners (the nutrition family). */
  round: boolean;
  glyphScale: number;
}

const SHIELD: Pt[] = [[50, 4], [89, 15], [89, 50], [78, 77], [50, 96], [22, 77], [11, 50], [11, 15]];
const CREST: Pt[] = [[50, 5], [87, 21], [87, 58], [50, 95], [13, 58], [13, 21]];
const DIAMOND: Pt[] = [[45, 15], [55, 15], [89, 49], [89, 59], [55, 93], [45, 93], [11, 59], [11, 49]];

const SHAPES: Record<ShapeName, Shape> = {
  shield: { outer: SHIELD, table: scale(SHIELD, 50, 48, 0.6), cx: 50, cy: 47, round: false, glyphScale: 1 },
  octagon: { outer: ring(50, 50, [47], 8, 22.5), table: ring(50, 50, [29], 8, 22.5), cx: 50, cy: 50, round: false, glyphScale: 1 },
  hexagon: { outer: ring(50, 50, [46], 6, 30), table: ring(50, 50, [28], 6, 30), cx: 50, cy: 50, round: true, glyphScale: 0.96 },
  crest: { outer: CREST, table: scale(CREST, 50, 48, 0.6), cx: 50, cy: 46, round: true, glyphScale: 0.96 },
  compass: { outer: ring(50, 50, [48, 33], 8), table: ring(50, 50, [25], 8, 22.5), cx: 50, cy: 50, round: false, glyphScale: 0.84 },
  tide: { outer: ring(50, 50, [48, 31, 38, 31], 4), table: ring(50, 50, [25], 8, 22.5), cx: 50, cy: 50, round: false, glyphScale: 0.84 },
  diamond: { outer: DIAMOND, table: scale(DIAMOND, 50, 54, 0.6), cx: 50, cy: 54, round: false, glyphScale: 0.88 },
  seal: { outer: ring(50, 43, [41, 36.5], 12), table: ring(50, 43, [27], 12, 15), cx: 50, cy: 43, round: false, glyphScale: 0.94 },
};

const SHAPE_OF: Record<string, ShapeName> = {
  first_iron: 'shield',
  pr_breaker: 'octagon',
  tonnage_titan: 'shield',
  split_devotee: 'octagon',
  heavy_volume_day: 'octagon',
  fuel_architect: 'hexagon',
  protein_anchor: 'crest',
  hydration_wave: 'hexagon',
  macro_maestro: 'crest',
  tide_rising: 'compass',
  scale_clarity: 'tide',
  cardio_engine: 'tide',
  perfect_week: 'compass',
  consistent_month: 'compass',
  course_set: 'diamond',
  goal_crusher: 'diamond',
  monthly_champion: 'diamond',
  all_rounder: 'diamond',
  monthly_consistency: 'seal',
  monthly_iron: 'seal',
  monthly_protein: 'seal',
  monthly_pr_hunter: 'seal',
  monthly_perfect_weeks: 'seal',
};

/** Bevel facets: one triangle per outer edge, toned by how squarely the edge faces the top-left light. */
function facets(shape: Shape, t: Tones): ReactNode {
  const pts = scale(shape.outer, shape.cx, shape.cy, 0.9);
  // A star alternates long and short edges, so its centroid is the fan apex; other shapes use their visual centre.
  const cx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
  const cy = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
  return pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    // Outward edge normal (the points run clockwise on screen).
    const nx = b[1] - a[1];
    const ny = -(b[0] - a[0]);
    const len = Math.hypot(nx, ny) || 1;
    const lit = (nx / len) * -0.6 + (ny / len) * -0.8;
    const fill = lit > 0.55 ? t.light : lit > 0 ? t.base : lit > -0.55 ? t.dark : t.deep;
    return <polygon key={i} points={`${cx.toFixed(2)},${cy.toFixed(2)} ${a[0].toFixed(2)},${a[1].toFixed(2)} ${b[0].toFixed(2)},${b[1].toFixed(2)}`} fill={fill} stroke={fill} strokeWidth={0.4} strokeLinejoin="round" />;
  });
}

// ─────────────────────────────────────────────────────────────── glyphs (drawn about 0,0 inside ±18)

const star4 = (cx: number, cy: number, r: number) => {
  const k = r * 0.3;
  return `${cx},${cy - r} ${cx + k},${cy - k} ${cx + r},${cy} ${cx + k},${cy + k} ${cx},${cy + r} ${cx - k},${cy + k} ${cx - r},${cy} ${cx - k},${cy - k}`;
};
const chevron = (cx: number, cy: number) => `${cx - 12},${cy + 4} ${cx},${cy - 5} ${cx + 12},${cy + 4} ${cx + 12},${cy + 9.5} ${cx},${cy + 0.5} ${cx - 12},${cy + 9.5}`;

const GLYPHS: Record<string, (t: Tones) => ReactNode> = {
  first_iron: (t) => (
    <>
      <rect x="-9" y="-2.3" width="18" height="4.6" rx="1" fill={t.glyph} />
      <rect x="-14.5" y="-9.5" width="5.8" height="19" rx="1.7" fill={t.glyph} />
      <rect x="8.7" y="-9.5" width="5.8" height="19" rx="1.7" fill={t.glyph} />
      <rect x="-18.2" y="-5.5" width="3.6" height="11" rx="1.2" fill={t.glyph} />
      <rect x="14.6" y="-5.5" width="3.6" height="11" rx="1.2" fill={t.glyph} />
      <rect x="-13.1" y="-7.4" width="1.6" height="6.4" rx="0.8" fill={t.accent} />
      <rect x="10.1" y="-7.4" width="1.6" height="6.4" rx="0.8" fill={t.accent} />
    </>
  ),
  pr_breaker: (t) => (
    <>
      <rect x="-17" y="4" width="10" height="4.2" rx="1" fill={t.glyph} />
      <rect x="7" y="4" width="10" height="4.2" rx="1" fill={t.glyph} />
      <polygon points="0,-18 11.5,-5.5 4.6,-5.5 4.6,15 -4.6,15 -4.6,-5.5 -11.5,-5.5" fill={t.glyph} />
      <polygon points="0,-12.5 5,-7.2 1.6,-7.2 1.6,-2 -1.6,-2 -1.6,-7.2 -5,-7.2" fill={t.accent} />
      <polygon points={star4(-12.5, -8, 3)} fill={t.glyph} />
      <polygon points={star4(13, -10.5, 2.4)} fill={t.glyph} />
    </>
  ),
  tonnage_titan: (t) => (
    <>
      <path d="M-6.2,-8 a6.2,6.2 0 0 1 12.4,0" fill="none" stroke={t.glyph} strokeWidth={3.8} />
      <polygon points="-10.5,-8 10.5,-8 16.5,15 -16.5,15" fill={t.glyph} />
      <rect x="-7.5" y="-2.5" width="15" height="3.2" rx="0.8" fill={t.accent} />
      <rect x="-1.6" y="-2.5" width="3.2" height="12.5" rx="0.8" fill={t.accent} />
    </>
  ),
  split_devotee: (t) => (
    <>
      <rect x="-15" y="-15" width="13" height="13" rx="2.4" fill={t.glyph} />
      <rect x="2" y="2" width="13" height="13" rx="2.4" fill={t.glyph} />
      <rect x="3.3" y="-13.7" width="10.4" height="10.4" rx="1.8" fill={t.accent} stroke={t.glyph} strokeWidth={2.6} />
      <rect x="-13.7" y="3.3" width="10.4" height="10.4" rx="1.8" fill={t.accent} stroke={t.glyph} strokeWidth={2.6} />
    </>
  ),
  heavy_volume_day: (t) => (
    <>
      <rect x="-15.5" y="2" width="7.6" height="12" rx="1.2" fill={t.glyph} />
      <rect x="-3.8" y="-6.5" width="7.6" height="20.5" rx="1.2" fill={t.glyph} />
      <rect x="7.9" y="-16.5" width="7.6" height="30.5" rx="1.2" fill={t.glyph} />
      <rect x="9.6" y="-14.6" width="4.2" height="5.4" rx="0.8" fill={t.accent} />
      <rect x="-17.5" y="15.4" width="35" height="2.8" rx="1.4" fill={t.glyph} />
    </>
  ),
  fuel_architect: (t) => (
    <>
      <polygon points="1,-19 9,-8 12.5,3 8,13 -8,13 -12.5,3 -8.5,-5 -4.5,-1.5 -3,-11" fill={t.glyph} />
      <polygon points="0.5,-3.5 5.2,4 3.4,10.5 -3.4,10.5 -5.2,4" fill={t.accent} />
      <rect x="-14" y="15.2" width="28" height="2.8" rx="1.4" fill={t.glyph} />
    </>
  ),
  protein_anchor: (t) => (
    <>
      <circle cx="0" cy="-13.5" r="3.5" fill={t.accent} stroke={t.glyph} strokeWidth={2.9} />
      <rect x="-1.8" y="-10.5" width="3.6" height="25" rx="1" fill={t.glyph} />
      <rect x="-8" y="-6.4" width="16" height="3.4" rx="1.7" fill={t.glyph} />
      <path d="M-13.5,3.5 C-12.5,12 -6,16 0,16 C6,16 12.5,12 13.5,3.5" fill="none" stroke={t.glyph} strokeWidth={3.6} strokeLinecap="round" />
      <polygon points="-17.5,7 -13.5,-1.5 -8.5,6" fill={t.glyph} />
      <polygon points="17.5,7 13.5,-1.5 8.5,6" fill={t.glyph} />
    </>
  ),
  hydration_wave: (t) => (
    <>
      <path d="M0,-19 C7,-10 13.5,-2.5 13.5,4.5 A13.5,13.5 0 0 1 -13.5,4.5 C-13.5,-2.5 -7,-10 0,-19 Z" fill={t.glyph} />
      <path d="M-9,5 q4.5,-5.4 9,0 t9,0" fill="none" stroke={t.accent} strokeWidth={3} strokeLinecap="round" />
      <path d="M-6,11.5 q3,-3.4 6,0 t6,0" fill="none" stroke={t.accent} strokeWidth={2.2} strokeLinecap="round" strokeOpacity={0.7} />
    </>
  ),
  macro_maestro: (t) => (
    <g stroke={t.glyph} strokeWidth={2} strokeLinejoin="round">
      <polygon points="0,-17 14.7,-8.5 0,0 -14.7,-8.5" fill={t.accent} />
      <polygon points="-14.7,-8.5 0,0 0,17 -14.7,8.5" fill={t.glyph} />
      <polygon points="14.7,-8.5 14.7,8.5 0,17 0,0" fill={t.deep} />
    </g>
  ),
  tide_rising: (t) => (
    <>
      <polygon points="0,-19 9.5,-8.5 3.6,-8.5 3.6,1 -3.6,1 -3.6,-8.5 -9.5,-8.5" fill={t.glyph} />
      <path d="M-16,8 q4,-6 8,0 t8,0 t8,0 t8,0" fill="none" stroke={t.glyph} strokeWidth={3.6} strokeLinecap="round" strokeLinejoin="round" />
      <path d="M-12,15.5 q4,-5 8,0 t8,0 t8,0" fill="none" stroke={t.glyph} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  scale_clarity: (t) => (
    <>
      <rect x="-15.5" y="-14" width="31" height="28" rx="5.5" fill={t.glyph} />
      <path d="M-9.5,-0.5 A9.5,9.5 0 0 1 9.5,-0.5 Z" fill={t.accent} />
      <path d="M0,-1.2 L4.6,-7.2" stroke={t.glyph} strokeWidth={2.4} strokeLinecap="round" />
      <rect x="-8" y="5.4" width="16" height="2.6" rx="1.3" fill={t.accent} />
    </>
  ),
  cardio_engine: (t) => (
    <>
      <polygon points="0,17 -15.5,2 -15.5,-7 -9.5,-13.5 -3.5,-13.5 0,-9.5 3.5,-13.5 9.5,-13.5 15.5,-7 15.5,2" fill={t.glyph} />
      <polyline points="-12,-1 -5.5,-1 -2.5,-7.5 2,5.5 5,-1 12,-1" fill="none" stroke={t.accent} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  perfect_week: (t) => (
    <>
      <polyline points="-11.5,-5.5 -3.5,3 12.5,-14" fill="none" stroke={t.glyph} strokeWidth={5.4} strokeLinecap="round" strokeLinejoin="round" />
      {[-16.6, -11.4, -6.2, -1, 4.2, 9.4, 14.6].map((x) => (
        <rect key={x} x={x - 1.9} y="11" width="3.8" height="6" rx="1" fill={t.glyph} />
      ))}
    </>
  ),
  consistent_month: (t) => (
    <>
      <rect x="-14.5" y="-12.5" width="29" height="27.5" rx="3.6" fill={t.glyph} />
      <rect x="-8.4" y="-17.5" width="3.4" height="8" rx="1.7" fill={t.glyph} stroke={t.table} strokeWidth={1.2} />
      <rect x="5" y="-17.5" width="3.4" height="8" rx="1.7" fill={t.glyph} stroke={t.table} strokeWidth={1.2} />
      {[-10, -2.4, 5.2].map((x) =>
        [-3.6, 4.6].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="4.8" height="4.8" rx="1" fill={t.accent} />),
      )}
    </>
  ),
  course_set: (t) => (
    <>
      <circle cx="0" cy="0" r="16.5" fill="none" stroke={t.glyph} strokeWidth={2.6} />
      <g transform="rotate(38)">
        <polygon points="0,-14 5.8,0 -5.8,0" fill={t.glyph} />
        <polygon points="0,14 5.8,0 -5.8,0" fill={t.accent} stroke={t.glyph} strokeWidth={1.8} strokeLinejoin="round" />
      </g>
    </>
  ),
  goal_crusher: (t) => (
    <>
      <polygon points="-17.5,15.5 -4.5,-5.5 1.5,3 6,-2.5 17.5,15.5" fill={t.glyph} />
      <polygon points="-4.5,-5.5 -0.6,0 -3.6,1.6 -7.6,-0.4" fill={t.accent} />
      <rect x="-5.5" y="-18.5" width="2.4" height="14" rx="1.2" fill={t.glyph} />
      <polygon points="-3.2,-18 8.5,-14 -3.2,-10" fill={t.accent} stroke={t.glyph} strokeWidth={1.6} strokeLinejoin="round" />
    </>
  ),
  monthly_champion: (t) => (
    <>
      <path d="M-10.5,-12 h-4 a4.2,4.2 0 0 0 0,8.4 h4 M10.5,-12 h4 a4.2,4.2 0 0 1 0,8.4 h-4" fill="none" stroke={t.glyph} strokeWidth={2.8} />
      <path d="M-10.5,-16 H10.5 V-6 A10.5,10.5 0 0 1 -10.5,-6 Z" fill={t.glyph} />
      <rect x="-2.2" y="4" width="4.4" height="7" fill={t.glyph} />
      <rect x="-8.5" y="10.5" width="17" height="5" rx="1.6" fill={t.glyph} />
      <polygon points={star4(0, -7, 5)} fill={t.accent} />
    </>
  ),
  all_rounder: (t) => (
    <>
      <polygon points={star4(0, 0, 19)} fill={t.glyph} />
      <polygon points={star4(0, 0, 8.5)} fill={t.accent} />
      {([[-11.5, -11.5], [11.5, -11.5], [11.5, 11.5], [-11.5, 11.5]] as const).map(([x, y]) => (
        <polygon key={`${x}${y}`} points={`${x},${y - 3.4} ${x + 3.4},${y} ${x},${y + 3.4} ${x - 3.4},${y}`} fill={t.glyph} />
      ))}
    </>
  ),
  monthly_consistency: (t) => (
    <>
      <rect x="-14.5" y="-12.5" width="29" height="27.5" rx="3.6" fill={t.glyph} />
      <rect x="-8.4" y="-17.5" width="3.4" height="8" rx="1.7" fill={t.glyph} stroke={t.table} strokeWidth={1.2} />
      <rect x="5" y="-17.5" width="3.4" height="8" rx="1.7" fill={t.glyph} stroke={t.table} strokeWidth={1.2} />
      <rect x="-14.5" y="-6" width="29" height="2.2" fill={t.accent} />
      <path d="M-9,5.5 q4.5,-5.4 9,0 t9,0" fill="none" stroke={t.accent} strokeWidth={3} strokeLinecap="round" />
    </>
  ),
  monthly_iron: (t) => (
    <>
      <path d="M-7,-5 V-10 a7,7 0 0 1 14,0 V-5" fill="none" stroke={t.glyph} strokeWidth={3.8} />
      <polygon points="-9.5,-6 9.5,-6 15.5,3 13.5,13 7,17.5 -7,17.5 -13.5,13 -15.5,3" fill={t.glyph} />
      <polygon points="-8,-2.5 -2.5,-2.5 -8.5,7.5 -12,4" fill={t.accent} />
    </>
  ),
  monthly_protein: (t) => (
    <>
      <polygon points="-17,0 -8,-9.5 4,-9.5 11,-2.5 18,-9.5 18,9.5 11,2.5 4,9.5 -8,9.5" fill={t.glyph} />
      <polygon points="-3,-9.5 4,-16 6,-9.5" fill={t.glyph} />
      <polygon points="-10,-4.6 -7.6,-2.2 -10,0.2 -12.4,-2.2" fill={t.accent} />
      <path d="M-2,-6 q3.4,6 0,12" fill="none" stroke={t.accent} strokeWidth={2.2} strokeLinecap="round" />
    </>
  ),
  monthly_pr_hunter: (t) => (
    <>
      <polygon points="0,-18 18,0 0,18 -18,0" fill="none" stroke={t.glyph} strokeWidth={3} strokeLinejoin="round" />
      <polygon points="0,-10.5 8,-1.5 3,-1.5 3,9 -3,9 -3,-1.5 -8,-1.5" fill={t.glyph} />
      <polygon points="0,-5.6 3.4,-2.6 -3.4,-2.6" fill={t.accent} />
    </>
  ),
  monthly_perfect_weeks: (t) => (
    <>
      <polygon points={chevron(0, 9)} fill={t.glyph} />
      <polygon points={chevron(0, 0)} fill={t.glyph} />
      <polygon points={chevron(0, -9)} fill={t.accent} stroke={t.glyph} strokeWidth={1.8} strokeLinejoin="round" />
      <polygon points={star4(0, -17, 3.6)} fill={t.glyph} />
    </>
  ),
};

const FALLBACK_GLYPH = (t: Tones): ReactNode => <polygon points={star4(0, 0, 17)} fill={t.glyph} />;

// ─────────────────────────────────────────────────────────────── category dress

/** Mastery: a crown over the top point and a laurel sprig hugging each lower edge. */
function MasteryDress({ t }: { t: Tones }) {
  const leaves: readonly (readonly [number, number, number])[] = [
    [13, 71, -62],
    [20.5, 80.5, -50],
    [29.5, 88.5, -36],
    [40, 94.5, -20],
  ];
  const leaf = 'M0,1.5 C3.6,-2 3.6,-8.5 0,-12.5 C-3.6,-8.5 -3.6,-2 0,1.5 Z';
  return (
    <g>
      {leaves.map(([x, y, turn], i) => (
        <g key={i}>
          <path d={leaf} transform={`translate(${x} ${y}) rotate(${turn})`} fill={i % 2 === 0 ? t.base : t.light} stroke={t.rim} strokeWidth={1.3} strokeLinejoin="round" />
          <path d={leaf} transform={`translate(${100 - x} ${y}) rotate(${-turn})`} fill={i % 2 === 0 ? t.dark : t.base} stroke={t.rim} strokeWidth={1.3} strokeLinejoin="round" />
        </g>
      ))}
      <polygon points="33,21 30.5,5.5 41,12.5 50,2 59,12.5 69.5,5.5 67,21" fill={t.base} stroke={t.rim} strokeWidth={2.2} strokeLinejoin="round" />
      <polygon points="33,21 30.5,5.5 41,12.5 44,21" fill={t.light} />
      <polygon points="56,21 59,12.5 69.5,5.5 67,21" fill={t.dark} />
      <polygon points="50,9 53.4,13.4 50,17.8 46.6,13.4" fill={t.accent} stroke={t.rim} strokeWidth={1} strokeLinejoin="round" />
    </g>
  );
}

/** Monthly challenge: two ribbon tails behind the seal. */
function SealRibbon({ t }: { t: Tones }) {
  return (
    <g strokeLinejoin="round">
      <polygon points="31,66 47,72 40,98 33,90.5 23.5,94" fill={t.ribbon} stroke={t.ribbonDark} strokeWidth={1.4} />
      <polygon points="69,66 53,72 60,98 67,90.5 76.5,94" fill={t.ribbonDark} stroke={t.ribbonDark} strokeWidth={1.4} />
    </g>
  );
}

// ─────────────────────────────────────────────────────────────── component

export function MedalArt({ id, tier, size = 52, className }: { id: string; tier: MedalTier; size?: number; className?: string }): JSX.Element {
  const clip = `medal-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const t = TONES[(tier as AnyTier) in TONES ? (tier as AnyTier) : 'locked'];
  const name = SHAPE_OF[id] ?? 'octagon';
  const shape = SHAPES[name];
  const locked = tier === 'locked';
  const body = str(scale(shape.outer, shape.cx, shape.cy, 0.9));
  const glyph = (GLYPHS[id] ?? FALLBACK_GLYPH)(t);
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="none" aria-hidden focusable="false" className={`medal-art${className ? ` ${className}` : ''}`} data-tier={tier} data-shape={name}>
      <defs>
        <clipPath id={clip}>
          <polygon points={body} />
        </clipPath>
      </defs>
      {name === 'seal' ? <SealRibbon t={t} /> : null}
      {name === 'diamond' ? <MasteryDress t={t} /> : null}
      {/* Rim */}
      <polygon points={str(shape.outer)} fill={t.rim} stroke={t.rim} strokeWidth={shape.round ? 5 : 2.4} strokeLinejoin="round" strokeDasharray={locked ? '3.2 2.6' : undefined} fillOpacity={locked ? 0 : 1} />
      {/* Bevel facets */}
      {shape.round ? <polygon points={body} fill={t.base} stroke={t.base} strokeWidth={3} strokeLinejoin="round" /> : null}
      <g>{facets(shape, t)}</g>
      {/* Table */}
      <polygon points={str(shape.table)} fill={t.table} stroke={t.inlay} strokeWidth={tier === 'obsidian' ? 1.6 : 1.1} strokeLinejoin="round" />
      <g transform={`translate(${shape.cx} ${shape.cy}) scale(${shape.glyphScale})`} opacity={locked ? 0.5 : 1}>
        {glyph}
      </g>
      {/* One flat sheen band that crosses an earned medal once. */}
      {locked ? null : (
        <g clipPath={`url(#${clip})`}>
          <polygon className="medal-shine" points="-34,0 -16,0 14,100 -4,100" fill="#FFFFFF" fillOpacity={tier === 'obsidian' ? 0.16 : 0.38} />
        </g>
      )}
    </svg>
  );
}
