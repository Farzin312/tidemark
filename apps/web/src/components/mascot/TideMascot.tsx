'use client';

/**
 * Tide, the coastal otter: Tidemark's mascot, drawn as modular flat vector pieces on a 240 × 240 grid.
 *
 * Every piece is one solid fill (no colour ramps, no filters). Depth comes from stacked facets: a base tone, one
 * shade and one highlight. The fur, cream, coral, teal and gold tones are fixed so Tide looks the same on the
 * light and the dark canvas.
 *
 * Tide evolves through six stages by gear, posture and shoulder line. The waist never changes: progress reads
 * as stronger and better equipped, never as rounder. `strong_bulk` and the `lean_mass` stance are a proud
 * double-biceps flex with gold power chevrons.
 */
import type { MascotMood, MascotStage, TrainingStance } from '@cadence/domain';
import { useEffect, useId, useRef, useState, type JSX, type ReactNode } from 'react';
import { playSound } from '../../lib/client/sound';

export interface TideMascotProps {
  stage: MascotStage;
  mood?: MascotMood;
  stance?: TrainingStance;
  size?: number;
  interactive?: boolean;
  badgeMedals?: string[];
  className?: string;
  ariaLabel?: string;
}

const C = {
  fur: '#8E5B3A',
  furLight: '#AD7750',
  furDark: '#6F4329',
  furDeep: '#4B2C1B',
  cream: '#F7E8D0',
  creamShade: '#E4CCA5',
  whisker: '#C39468',
  ink: '#1E1411',
  white: '#FFFFFF',
  coral: '#E4572E',
  coralDark: '#B53D1E',
  coralLight: '#FF8D6B',
  teal: '#0D9488',
  tealDark: '#0A6B62',
  tealLight: '#2DD4BF',
  gold: '#E8A317',
  goldDark: '#B4690E',
  goldLight: '#FFD166',
  steel: '#34484D',
  steelLight: '#5E7A81',
  steelDark: '#1F2D30',
  cobalt: '#1D5FD6',
} as const;

const RANK: Record<MascotStage, number> = { rookie: 0, steady: 1, forged: 2, vanguard: 3, titan: 4, apex: 5 };

const STAGE_NAME: Record<MascotStage, string> = {
  rookie: 'Tide Rookie',
  steady: 'Steady Tide',
  forged: 'Iron Forged',
  vanguard: 'Tide Vanguard',
  titan: 'Tide Titan',
  apex: 'Apex Tide',
};

const MOOD_NAME: Record<MascotMood, string> = {
  idle: 'ready',
  celebrating: 'celebrating',
  training: 'training',
  fueling: 'fueling up',
  encouraging: 'cheering you on',
  strong_bulk: 'flexing',
};

/** Shoulder half-width `s`, waist half-width `w` and upper-arm thickness. The waist stays sleek at every stage. */
interface Build {
  s: number;
  w: number;
  arm: number;
}
const BUILD: Record<MascotStage, Build> = {
  rookie: { s: 29, w: 23, arm: 14 },
  steady: { s: 31, w: 23, arm: 15 },
  forged: { s: 35, w: 24, arm: 17 },
  vanguard: { s: 38, w: 24, arm: 18 },
  titan: { s: 41, w: 24, arm: 19.5 },
  apex: { s: 40, w: 24, arm: 19 },
};

type Pose = 'relaxed' | 'hip' | 'wave' | 'bottle' | 'curl' | 'flex' | 'cheer' | 'run';
type Prop = 'bottle' | 'dumbbell' | null;
type Pt = readonly [number, number];
type Face = 'open' | 'happy' | 'focused';

const SHOULDER_Y = 131;

/** Shoulder, elbow and hand for the arm on the viewer's right. The left arm mirrors these across x = 120. */
function armPoints(pose: Pose, b: Build): readonly [Pt, Pt, Pt] {
  const sx = 120 + b.s - 5;
  const sy = SHOULDER_Y;
  const S: Pt = [sx, sy];
  switch (pose) {
    case 'hip':
      return [S, [sx + 20, sy + 19], [120 + b.w + 8, sy + 41]];
    case 'wave':
      return [S, [sx + 20, sy - 3], [sx + 31, sy - 35]];
    case 'bottle':
      return [S, [sx + 11, sy + 23], [sx + 28, sy + 7]];
    case 'curl':
      return [S, [sx + 9, sy + 24], [sx + 25, sy - 1]];
    case 'flex':
      return [S, [sx + 30, sy - 7], [sx + 31, sy - 39]];
    case 'cheer':
      return [S, [sx + 20, sy - 16], [sx + 34, sy - 49]];
    case 'run':
      return [S, [sx + 5, sy + 22], [sx + 22, sy + 31]];
    case 'relaxed':
      return [S, [sx + 9, sy + 22], [sx + 6, sy + 44]];
  }
}

function resolvePose(stage: MascotStage, mood: MascotMood, strong: boolean, cheering: boolean): { left: Pose; right: Pose; prop: Prop } {
  if (cheering || mood === 'celebrating') return strong && !cheering ? { left: 'flex', right: 'flex', prop: null } : { left: 'cheer', right: 'cheer', prop: null };
  if (strong) return { left: 'flex', right: 'flex', prop: null };
  if (mood === 'training') return { left: 'hip', right: 'curl', prop: 'dumbbell' };
  if (mood === 'fueling') return { left: 'relaxed', right: 'bottle', prop: 'bottle' };
  if (mood === 'encouraging') return { left: 'hip', right: 'wave', prop: null };
  switch (stage) {
    case 'rookie':
      return { left: 'relaxed', right: 'wave', prop: null };
    case 'steady':
      return { left: 'run', right: 'bottle', prop: 'bottle' };
    case 'forged':
      return { left: 'hip', right: 'curl', prop: 'dumbbell' };
    case 'vanguard':
    case 'titan':
      return { left: 'hip', right: 'hip', prop: null };
    case 'apex':
      return { left: 'hip', right: 'cheer', prop: null };
  }
}

const mirror = (p: Pt): Pt => [240 - p[0], p[1]];
const at = (p: Pt) => `${p[0]},${p[1]}`;
const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Draws its children twice: once as given, once mirrored across the vertical centre line. */
function Mirrored({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <g transform="translate(240 0) scale(-1 1)">{children}</g>
    </>
  );
}

function star4(cx: number, cy: number, r: number): string {
  const k = r * 0.3;
  return `${cx},${cy - r} ${cx + k},${cy - k} ${cx + r},${cy} ${cx + k},${cy + k} ${cx},${cy + r} ${cx - k},${cy + k} ${cx - r},${cy} ${cx - k},${cy - k}`;
}

function burst(cx: number, cy: number, outer: number, inner: number, points: number, turn = 0): string {
  const out: string[] = [];
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI * i) / points + turn - Math.PI / 2;
    out.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
  }
  return out.join(' ');
}

function hexagon(cx: number, cy: number, r: number): string {
  return burst(cx, cy, r, r, 3);
}

// ─────────────────────────────────────────────────────────────── backdrops

function Backdrop({ stage, pop }: { stage: MascotStage; pop: boolean }) {
  if (stage === 'vanguard') {
    return (
      <g>
        <polygon points="120,14 206,92 206,122 120,44 34,122 34,92" fill={C.tealLight} fillOpacity={0.3} />
        <polygon points="120,62 206,140 206,170 120,92 34,170 34,140" fill={C.teal} fillOpacity={0.26} />
      </g>
    );
  }
  if (stage === 'titan') {
    return (
      <g>
        <polygon points="120,34 204,74 204,158 120,212 36,158 36,74" fill={C.teal} fillOpacity={0.16} />
        <polygon points="120,48 190,82 190,152 120,196 50,152 50,82" fill={C.tealLight} fillOpacity={0.14} />
        {/* Overhead barbell crest */}
        <rect x="44" y="23" width="152" height="6" rx="3" fill={C.steelLight} />
        <Mirrored>
          <rect x="50" y="9" width="10" height="34" rx="2.5" fill={C.steel} />
          <rect x="50" y="9" width="10" height="11" rx="2.5" fill={C.steelLight} />
          <rect x="62" y="13" width="7" height="26" rx="2" fill={C.gold} />
          <rect x="62" y="13" width="7" height="9" rx="2" fill={C.goldLight} />
          <rect x="38" y="20" width="10" height="12" rx="2" fill={C.steelDark} />
        </Mirrored>
      </g>
    );
  }
  if (stage === 'apex') {
    return (
      <g className={pop ? 'burst-pop' : undefined}>
        <polygon points={burst(120, 114, 114, 86, 12)} fill={C.gold} />
        <polygon points={burst(120, 114, 98, 76, 12, Math.PI / 12)} fill={C.goldLight} />
        <polygon points={burst(120, 114, 78, 66, 12)} fill="#FFE7A6" />
      </g>
    );
  }
  return null;
}

function StanceMarks({ stance }: { stance: TrainingStance }) {
  if (stance === 'endurance') {
    return (
      <g fill={C.tealLight}>
        <rect x="14" y="150" width="34" height="5" rx="2.5" fillOpacity={0.9} />
        <rect x="6" y="164" width="30" height="5" rx="2.5" fillOpacity={0.6} />
        <rect x="20" y="178" width="22" height="5" rx="2.5" fillOpacity={0.4} />
      </g>
    );
  }
  if (stance === 'consistency') {
    return (
      <g fill="none" stroke={C.tealLight} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round">
        <path d="M24 229 q8 -7 16 0 t16 0 t16 0" strokeOpacity={0.55} />
        <path d="M152 229 q8 -7 16 0 t16 0 t16 0" strokeOpacity={0.55} />
        <path d="M86 233 q8 -7 16 0 t16 0 t16 0 t16 0" />
      </g>
    );
  }
  return null;
}

// ─────────────────────────────────────────────────────────────── body

function torsoPath({ s, w }: Build): string {
  const l = 120 - s;
  const r = 120 + s;
  return `M${l},135 C${l},125 ${l + 7},120 ${l + 16},120 L${r - 16},120 C${r - 7},120 ${r},125 ${r},135 C${r - 2},156 ${120 + w},164 ${120 + w},180 C${120 + w},190 ${120 + w - 7},194 ${120 + w - 14},194 L${120 - w + 14},194 C${120 - w + 7},194 ${120 - w},190 ${120 - w},180 C${120 - w},164 ${l + 2},156 ${l},135 Z`;
}

function Tail() {
  return (
    <g>
      <path d="M106,184 C80,198 50,192 40,166 C36,154 48,150 53,160 C60,178 82,180 102,168 Z" fill={C.furDark} />
      <path d="M40,166 C36,154 48,150 53,160 C55,165 58,169 62,172 C54,173 46,171 40,166 Z" fill={C.furDeep} />
    </g>
  );
}

function Legs() {
  return (
    <g>
      <Mirrored>
        <path d="M108,188 L106,209" stroke={C.furDark} strokeWidth={17} strokeLinecap="round" />
        <path d="M89,215 q0,-9 11,-9 h9 q9,0 9,9 q0,5 -5,5 h-19 q-5,0 -5,-5 Z" fill={C.furDeep} />
        <path d="M95,220 v-5 M103,220 v-6 M111,220 v-5" stroke={C.furDark} strokeWidth={1.6} strokeLinecap="round" />
      </Mirrored>
    </g>
  );
}

function Torso({ stage, b }: { stage: MascotStage; b: Build }) {
  const rank = RANK[stage];
  const c = 15 + (b.s - 29) * 0.55;
  return (
    <g>
      <path d={torsoPath(b)} fill={C.fur} />
      {/* Cream chest: a tapered bib, wider at the shoulders for the stronger stages. */}
      <path d={`M${120 - c},121 L${120 + c},121 C${120 + c + 5},140 ${120 + c + 1},168 ${120 + c - 5},187 L${120 - c + 5},187 C${120 - c - 1},168 ${120 - c - 5},140 ${120 - c},121 Z`} fill={C.cream} />
      {rank >= 2 ? (
        <g fill="none" stroke={C.creamShade} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <path d={`M${120 - c + 2},146 Q${120 - c / 2},152 120,147 Q${120 + c / 2},152 ${120 + c - 2},146`} />
          <path d="M120,149 V181" />
          {rank >= 3 ? <path d="M112,160 Q116,163 120,160.5 Q124,163 128,160 M113,171 Q116.5,173.5 120,171.5 Q123.5,173.5 127,171" /> : null}
        </g>
      ) : null}
    </g>
  );
}

/** Strap or sash from the viewer's left shoulder to the right hip, and the lifting belt. */
function Gear({ stage, b, pins }: { stage: MascotStage; b: Build; pins: readonly string[] }) {
  const rank = RANK[stage];
  const l = 120 - b.s;
  const strapA: Pt = [l + 3, 129];
  const strapB: Pt = [l + 18, 120.5];
  const strapC: Pt = [120 + b.w, 166];
  const strapD: Pt = [120 + b.w - 1, 183];
  const strap = `${at(strapA)} ${at(strapB)} ${at(strapC)} ${at(strapD)}`;
  const mid = (t: number): Pt => lerp(lerp(strapA, strapB, 0.5), lerp(strapD, strapC, 0.5), t);
  const hasStrap = stage === 'steady' || stage === 'vanguard' || stage === 'apex';
  const strapFill = stage === 'steady' ? C.teal : stage === 'vanguard' ? C.coral : C.gold;
  const strapEdge = stage === 'steady' ? C.tealLight : stage === 'vanguard' ? C.goldLight : C.goldLight;
  const pinSpots: Pt[] = hasStrap ? [mid(0.3), mid(0.52), mid(0.74)] : [[108, 137], [120, 139], [132, 137]];
  return (
    <g>
      {hasStrap ? (
        <g>
          <polygon points={strap} fill={strapFill} />
          <path d={`M${at(lerp(strapA, strapB, 0.78))} L${at(lerp(strapD, strapC, 0.78))}`} stroke={strapEdge} strokeWidth={2.2} />
          {stage === 'apex' ? <path d={`M${at(lerp(strapA, strapB, 0.2))} L${at(lerp(strapD, strapC, 0.2))}`} stroke={C.teal} strokeWidth={2.4} /> : null}
          {stage === 'steady' ? <rect x={mid(0.46)[0] - 5} y={mid(0.46)[1] - 4} width="10" height="8" rx="2" fill={C.cream} stroke={C.tealDark} strokeWidth={1.4} transform={`rotate(32 ${mid(0.46)[0]} ${mid(0.46)[1]})`} /> : null}
        </g>
      ) : null}
      {stage === 'forged' || stage === 'titan' ? (
        <g>
          <path d={`M${120 - b.w - 1},170 Q120,177 ${120 + b.w + 1},170 L${120 + b.w + 1},182 Q120,189 ${120 - b.w - 1},182 Z`} fill={stage === 'titan' ? C.steel : C.tealDark} />
          <path d={`M${120 - b.w - 1},170 Q120,177 ${120 + b.w + 1},170`} fill="none" stroke={stage === 'titan' ? C.steelLight : C.teal} strokeWidth={2} />
          <rect x="112" y="172" width="16" height="12" rx="2.5" fill={C.gold} />
          <rect x="116" y="175.5" width="8" height="5" rx="1" fill={stage === 'titan' ? C.steel : C.tealDark} />
        </g>
      ) : null}
      {pins.slice(0, pinSpots.length).map((id, i) => {
        const p = pinSpots[i]!;
        const tone = pinTone(id);
        return (
          <g key={`${id}-${i}`}>
            <polygon points={hexagon(p[0], p[1], 5.6)} fill={C.furDeep} />
            <polygon points={hexagon(p[0], p[1], 4.4)} fill={tone} />
            <polygon points={star4(p[0], p[1], 2.4)} fill={C.white} fillOpacity={0.9} />
          </g>
        );
      })}
      {rank >= 5 ? (
        <g>
          <polygon points={`${120 + b.w - 6},176 ${120 + b.w + 4},172 ${120 + b.w + 8},192 ${120 + b.w + 1},188 ${120 + b.w - 6},194`} fill={C.goldDark} />
        </g>
      ) : null}
    </g>
  );
}

function pinTone(id: string): string {
  if (/iron|pr_|tonnage|split|volume/.test(id)) return C.coral;
  if (/fuel|protein|hydration|macro/.test(id)) return C.tealLight;
  if (/tide|scale|cardio|week|month|consisten/.test(id)) return C.cobalt;
  return C.gold;
}

function Arm({ side, pose, stage, b }: { side: 'left' | 'right'; pose: Pose; stage: MascotStage; b: Build }) {
  const rank = RANK[stage];
  const raw = armPoints(pose, b);
  const [S, E, H] = side === 'left' ? ([mirror(raw[0]), mirror(raw[1]), mirror(raw[2])] as const) : raw;
  const fore = b.arm - 2.5;
  const flexed = pose === 'flex';
  const upperMid = lerp(S, E, 0.52);
  const wrapA = lerp(E, H, 0.6);
  const wrapB = lerp(E, H, 0.84);
  const bandA = lerp(E, H, 0.34);
  const bandB = lerp(E, H, 0.5);
  return (
    <g>
      {/* Underside shade, then the lit arm on top. */}
      <path d={`M${S[0]},${S[1] + 3} L${E[0]},${E[1] + 3} L${H[0]},${H[1] + 3}`} fill="none" stroke={C.furDark} strokeWidth={b.arm} strokeLinecap="round" strokeLinejoin="round" />
      <path d={`M${at(S)} L${at(E)}`} stroke={C.fur} strokeWidth={b.arm} strokeLinecap="round" />
      <path d={`M${at(E)} L${at(H)}`} stroke={C.fur} strokeWidth={fore} strokeLinecap="round" />
      {rank >= 2 ? <circle cx={S[0]} cy={S[1] - 1} r={b.arm / 2 + 2.5} fill={C.fur} /> : null}
      {rank >= 2 ? <path d={`M${S[0] - b.arm / 2},${S[1] - 3} A${b.arm / 2 + 1},${b.arm / 2 + 1} 0 0 1 ${S[0] + b.arm / 2},${S[1] - 3}`} fill="none" stroke={C.furLight} strokeWidth={2.6} strokeLinecap="round" /> : null}
      {flexed ? (
        <g>
          <ellipse cx={upperMid[0]} cy={upperMid[1] - b.arm * 0.34} rx={b.arm * 0.7} ry={b.arm * 0.52} fill={C.fur} />
          <path d={`M${upperMid[0] - b.arm * 0.4},${upperMid[1] - b.arm * 0.5} Q${upperMid[0]},${upperMid[1] - b.arm * 0.86} ${upperMid[0] + b.arm * 0.4},${upperMid[1] - b.arm * 0.5}`} fill="none" stroke={C.furLight} strokeWidth={2.6} strokeLinecap="round" />
        </g>
      ) : null}
      {rank >= 2 ? <path d={`M${at(wrapA)} L${at(wrapB)}`} stroke={rank >= 4 ? C.gold : C.cream} strokeWidth={fore + 1.5} /> : null}
      {rank >= 2 && rank < 4 ? <path d={`M${at(lerp(wrapA, wrapB, 0.5))} L${at(lerp(wrapA, wrapB, 0.72))}`} stroke={C.coral} strokeWidth={fore + 1.5} /> : null}
      {rank >= 4 ? <path d={`M${at(bandA)} L${at(bandB)}`} stroke={C.tealLight} strokeWidth={fore + 1.5} /> : null}
      {/* Paw */}
      <circle cx={H[0]} cy={H[1]} r={fore / 2 + 2.6} fill={C.furDeep} />
      <path d={`M${H[0] - 3},${H[1] - fore / 2 - 0.4} q3,-2.4 6,0`} fill="none" stroke={C.furDark} strokeWidth={1.8} strokeLinecap="round" />
    </g>
  );
}

function HeldProp({ prop, hand, stage }: { prop: Prop; hand: Pt; stage: MascotStage }) {
  const [x, y] = hand;
  if (prop === 'bottle') {
    return (
      <g transform={`rotate(10 ${x} ${y})`}>
        <rect x={x - 7.5} y={y - 27} width="15" height="30" rx="4.5" fill={C.teal} />
        <rect x={x - 7.5} y={y - 27} width="5.5" height="30" rx="2.75" fill={C.tealLight} />
        <rect x={x - 5} y={y - 34} width="10" height="8" rx="2" fill={C.steel} />
        <rect x={x - 2.5} y={y - 38} width="5" height="5" rx="1.5" fill={C.steelLight} />
        <path d={`M${x - 6},${y - 13} q3,-3 6,0 t6,0`} fill="none" stroke={C.cream} strokeWidth={2} strokeLinecap="round" />
      </g>
    );
  }
  if (prop === 'dumbbell') {
    const big = RANK[stage] >= 2;
    const span = big ? 19 : 15;
    const plate = big ? 13 : 10;
    return (
      <g transform={`rotate(-8 ${x} ${y})`}>
        <rect x={x - span} y={y - 2.5} width={span * 2} height="5" rx="2.5" fill={C.steelLight} />
        {[-1, 1].map((dir) => (
          <g key={dir}>
            <rect x={dir === 1 ? x + span - 5 : x - span - 3} y={y - plate} width="8" height={plate * 2} rx="2.5" fill={C.steel} />
            <rect x={dir === 1 ? x + span - 5 : x - span - 3} y={y - plate} width="8" height={plate * 0.7} rx="2.5" fill={C.steelLight} />
            <rect x={dir === 1 ? x + span + 3 : x - span - 8} y={y - plate + 3.5} width="5" height={plate * 2 - 7} rx="2" fill={C.steelDark} />
          </g>
        ))}
      </g>
    );
  }
  return null;
}

// ─────────────────────────────────────────────────────────────── head

function Headband({ stage }: { stage: MascotStage }) {
  const rank = RANK[stage];
  const royal = rank >= 4;
  const band = 'M77,74 Q120,55 163,74 L161.5,62.5 Q120,43.5 78.5,62.5 Z';
  return (
    <g>
      {/* Knot and trailing ends (the cloth bands only). */}
      {!royal ? (
        <g>
          <polygon points="160,66 186,56 182,68 167,73" fill={C.coralDark} />
          <polygon points="160,70 181,80 174,87 162,77" fill={C.coral} />
          <polygon points="157,63 166,65 165,75 156,73" fill={C.coralDark} />
        </g>
      ) : null}
      <path d={band} fill={royal ? C.gold : C.coral} />
      <path d="M81,63.5 Q120,45.5 159,63.5" fill="none" stroke={royal ? C.goldLight : C.coralLight} strokeWidth={2.2} strokeLinecap="round" />
      {stage === 'steady' ? <path d="M79.5,69 Q120,50.5 160.5,69" fill="none" stroke={C.cream} strokeWidth={2} /> : null}
      {stage === 'forged' ? <polygon points="120,48 127,55.5 120,63 113,55.5" fill={C.gold} stroke={C.goldDark} strokeWidth={1.2} strokeLinejoin="round" /> : null}
      {stage === 'vanguard' ? (
        <g>
          <path d="M79.5,69.5 Q120,51 160.5,69.5" fill="none" stroke={C.gold} strokeWidth={2.4} />
          <polygon points="120,40 131,47 131,58 120,66 109,58 109,47" fill={C.gold} stroke={C.goldDark} strokeWidth={1.3} strokeLinejoin="round" />
          <path d="M114,56 L120,50 L126,56" fill="none" stroke={C.furDeep} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      ) : null}
      {stage === 'titan' ? (
        <g>
          {/* Laurel: short leaves lying along the band, sweeping in toward the centre gem. */}
          <Mirrored>
            {LAUREL.map(([x, y, turn], i) => (
              <path key={i} d="M0,1 C3.4,-3 3.4,-10 0,-14.5 C-3.4,-10 -3.4,-3 0,1 Z" transform={`translate(${x} ${y}) rotate(${turn})`} fill={i % 2 === 0 ? C.goldLight : C.gold} stroke={C.goldDark} strokeWidth={0.9} strokeLinejoin="round" />
            ))}
          </Mirrored>
          <polygon points="120,43 127,50.5 120,58 113,50.5" fill={C.tealLight} stroke={C.goldDark} strokeWidth={1.2} strokeLinejoin="round" />
        </g>
      ) : null}
      {stage === 'apex' ? (
        <g>
          <polygon points="88,58 86,34 100,47 110,26 120,44 130,26 140,47 154,34 152,58 120,49" fill={C.gold} stroke={C.goldDark} strokeWidth={2.4} strokeLinejoin="round" />
          <polygon points="88,58 86,34 100,47 104,52" fill={C.goldDark} />
          <polygon points="120,44 130,26 140,47 136,52 120,49" fill={C.goldLight} />
          <polygon points="120,49 126,55.5 120,62 114,55.5" fill={C.tealLight} stroke={C.goldDark} strokeWidth={1.2} strokeLinejoin="round" />
          <polygon points={star4(86, 31, 4)} fill={C.goldLight} />
          <polygon points={star4(110, 23, 4)} fill={C.goldLight} />
          <polygon points={star4(130, 23, 4)} fill={C.goldLight} />
          <polygon points={star4(154, 31, 4)} fill={C.goldLight} />
        </g>
      ) : null}
    </g>
  );
}

/** Leaf anchors on the band's upper edge (viewer's left half): x, y, clockwise turn in degrees. */
const LAUREL: readonly (readonly [number, number, number])[] = [
  [84.5, 61.5, 52],
  [93, 58, 44],
  [102, 55.5, 36],
  [111, 54, 28],
];

function Head({ stage, face, blink }: { stage: MascotStage; face: Face; blink: boolean }) {
  return (
    <g>
      {/* Ears */}
      <Mirrored>
        <path d="M74,62 C70,50 78,42 88,45 C94,47 97,53 96,60 Z" fill={C.furDark} />
        <path d="M79,59 C77,52 81,48 87,50 C90,52 91,55 90,59 Z" fill={C.coralLight} fillOpacity={0.85} />
      </Mirrored>
      {/* Skull */}
      <path d="M75,86 C75,57 95,42 120,42 C145,42 165,57 165,86 C165,108 147,119 120,119 C93,119 75,108 75,86 Z" fill={C.fur} />
      <path d="M165,86 C165,108 147,119 120,119 C142,114 157,103 160,80 C163,82 165,84 165,86 Z" fill={C.furDark} />
      <path d="M82,74 C86,56 102,46 120,46 C106,52 96,62 91,77 Z" fill={C.furLight} />
      {/* Muzzle and cheeks */}
      <path d="M92,100 C92,89 104,84.5 120,84.5 C136,84.5 148,89 148,100 C148,111 136,116.5 120,116.5 C104,116.5 92,111 92,100 Z" fill={C.cream} />
      <path d="M148,100 C148,111 136,116.5 120,116.5 C133,113.5 142,108 144,97 C147,98 148,99 148,100 Z" fill={C.creamShade} />
      <Mirrored>
        <path d="M96,99 L71,94 M96,103 L69,104 M97,107 L73,115" stroke={C.whisker} strokeWidth={1.7} strokeLinecap="round" fill="none" />
      </Mirrored>
      {/* Eyes */}
      {face === 'happy' ? (
        <Mirrored>
          <path d="M97,82 Q103.5,73 110,82" fill="none" stroke={C.ink} strokeWidth={3.4} strokeLinecap="round" />
        </Mirrored>
      ) : (
        <g className={blink ? 'tide-blink' : undefined}>
          <Mirrored>
            <ellipse cx="103.5" cy="80" rx="5.4" ry="6.8" fill={C.ink} />
          </Mirrored>
          <ellipse cx="101.6" cy="77.4" rx="1.9" ry="2.2" fill={C.white} />
          <ellipse cx="134.6" cy="77.4" rx="1.9" ry="2.2" fill={C.white} />
        </g>
      )}
      {face === 'focused' ? (
        <Mirrored>
          <path d="M95,70.5 L109,73.5" stroke={C.furDeep} strokeWidth={3} strokeLinecap="round" />
        </Mirrored>
      ) : null}
      {/* Nose and mouth */}
      <path d="M111.5,88 Q120,83.5 128.5,88 Q128.5,94.5 120,97.5 Q111.5,94.5 111.5,88 Z" fill={C.ink} />
      <path d="M115.5,88.4 q4.5,-2 8,-0.4" fill="none" stroke={C.white} strokeOpacity={0.4} strokeWidth={1.5} strokeLinecap="round" />
      {face === 'happy' ? (
        <g>
          <path d="M110,101 Q120,104 130,101 Q129,112 120,112 Q111,112 110,101 Z" fill={C.ink} />
          <path d="M114.5,108.5 Q120,105.5 125.5,108.5 Q123.5,112 120,112 Q116.5,112 114.5,108.5 Z" fill={C.coralLight} />
        </g>
      ) : (
        <path d="M120,97.5 V101 M120,101 Q115.5,107.5 109,103.5 M120,101 Q124.5,107.5 131,103.5" fill="none" stroke={C.ink} strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" />
      )}
      <Headband stage={stage} />
    </g>
  );
}

// ─────────────────────────────────────────────────────────────── effects

function PowerChevrons({ b }: { b: Build }) {
  const x = 120 + b.s + 53;
  const chevron = (cx: number, cy: number) => `${cx - 10},${cy + 5} ${cx},${cy - 5} ${cx + 10},${cy + 5} ${cx + 10},${cy + 11.5} ${cx},${cy + 1.5} ${cx - 10},${cy + 11.5}`;
  return (
    <g className="tide-flex">
      <Mirrored>
        <g stroke={C.goldDark} strokeWidth={1.3} strokeLinejoin="round">
          <polygon points={chevron(x, 104)} fill={C.gold} />
          <polygon points={chevron(x, 90)} fill={C.goldLight} />
          <polygon points={chevron(x, 76)} fill={C.gold} />
        </g>
      </Mirrored>
    </g>
  );
}

function Sparks() {
  const sparks: readonly [number, number, number, string][] = [
    [40, 58, 9, C.gold],
    [202, 44, 7, C.coral],
    [26, 112, 6, C.tealLight],
    [214, 104, 8, C.goldLight],
    [64, 22, 5, C.tealLight],
    [176, 16, 5, C.gold],
  ];
  return (
    <g>
      {sparks.map(([x, y, r, fill], i) => (
        <polygon key={i} className="burst-pop" style={{ animationDelay: `${i * 70}ms` }} points={star4(x, y, r)} fill={fill} />
      ))}
    </g>
  );
}

// ─────────────────────────────────────────────────────────────── public components

export function TideMascot({ stage, mood = 'idle', stance = 'balanced', size = 160, interactive = false, badgeMedals, className, ariaLabel }: TideMascotProps): JSX.Element {
  const [cheering, setCheering] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const b = BUILD[stage];
  const strong = mood === 'strong_bulk' || stance === 'lean_mass';
  const { left, right, prop } = resolvePose(stage, mood, strong, cheering);
  const joyful = cheering || mood === 'celebrating';
  const face: Face = joyful ? 'happy' : strong || mood === 'training' ? 'focused' : 'open';
  const rightHand = armPoints(right, b)[2];
  const pins = badgeMedals && badgeMedals.length > 0 ? badgeMedals : stage === 'apex' ? ['goal_crusher', 'first_iron', 'tide_rising'] : stage === 'vanguard' ? ['goal_crusher', 'first_iron'] : [];
  const label = ariaLabel ?? `Tide the otter, ${STAGE_NAME[stage]}, ${MOOD_NAME[mood]}`;

  const art = (
    <svg width={size} height={size} viewBox="0 0 240 240" fill="none" role={interactive ? undefined : 'img'} aria-label={interactive ? undefined : label} aria-hidden={interactive ? true : undefined} focusable="false" className={interactive ? 'block' : className} style={{ overflow: 'visible' }}>
      <Backdrop stage={stage} pop={cheering} />
      <StanceMarks stance={strong ? 'balanced' : stance} />
      <ellipse cx="120" cy="222" rx="50" ry="5" fill="currentColor" fillOpacity={0.12} />
      <g className={cheering ? 'tide-cheer' : undefined}>
        <Tail />
        <Legs />
        <g className="tide-breathe">
          <Torso stage={stage} b={b} />
          <Gear stage={stage} b={b} pins={pins} />
          <g className={strong ? 'tide-flex' : undefined}>
            <Arm side="left" pose={left} stage={stage} b={b} />
            <Arm side="right" pose={right} stage={stage} b={b} />
          </g>
          <HeldProp prop={prop} hand={rightHand} stage={stage} />
          <Head stage={stage} face={face} blink />
        </g>
      </g>
      {strong ? <PowerChevrons b={b} /> : null}
      {joyful ? <Sparks /> : null}
    </svg>
  );

  if (!interactive) return art;

  const cheer = () => {
    playSound('tap');
    setCheering(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCheering(false), 900);
  };
  return (
    <button type="button" onClick={cheer} aria-label={`${label}. Tap for a cheer.`} className={`tide-mascot-btn${className ? ` ${className}` : ''}`} style={{ width: size, height: size }}>
      {art}
    </button>
  );
}

/** Tide's portrait on a flat rounded tile: the compact avatar for navigation, cards and list rows. */
export function TideAvatar({ stage = 'rookie', mood = 'idle', size = 36, className }: { stage?: MascotStage; mood?: MascotMood; size?: number; className?: string }): JSX.Element {
  const clip = `tide-av-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const b = BUILD[stage];
  const face: Face = mood === 'celebrating' ? 'happy' : mood === 'training' || mood === 'strong_bulk' ? 'focused' : 'open';
  return (
    <svg width={size} height={size} viewBox="60 20 120 120" fill="none" aria-hidden focusable="false" className={className}>
      <defs>
        <clipPath id={clip}>
          <rect x="60" y="20" width="120" height="120" rx="34" />
        </clipPath>
      </defs>
      <rect x="60" y="20" width="120" height="120" rx="34" fill="var(--accent-soft)" />
      <g clipPath={`url(#${clip})`}>
        <path d="M60,140 L60,118 Q90,104 120,112 T180,106 L180,140 Z" fill="var(--accent)" fillOpacity={0.22} />
        <g transform="translate(0 4)">
          <Torso stage={stage} b={b} />
          <Head stage={stage} face={face} blink={false} />
        </g>
      </g>
      <rect x="60.75" y="20.75" width="118.5" height="118.5" rx="33.25" stroke="var(--line-strong)" strokeOpacity={0.7} strokeWidth={1.5} />
    </svg>
  );
}
