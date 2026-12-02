/**
 * Client-side training previews. Unit conversion and e1RM come from the pure `@cadence/domain` engine,
 * so what the HUD previews is what the server will compute.
 */
import { calculateSet, estimatedOneRepMax, kilograms, type LoadMode } from '@cadence/domain';

// ─────────────────────────────────────────────────────────────── barbell plate loader

export type PlateUnit = 'kg' | 'lb';

const KG_PER_LB = 0.45359237;

export interface Plate {
  /** Mass in kilograms (the exact conversion for a pound plate). */
  kg: number;
  /** Face value in the plate's own unit: 25 (kg) or 45 (lb). */
  value: number;
  unit: PlateUnit;
  name: string;
  color: string;
  ink: string;
  /** Relative drawn diameter and thickness. */
  h: number;
  w: number;
}

/**
 * Calibrated matte studio finishes: desaturated ceramic and iron tones, each carrying its numeral at 5.09:1 or
 * better. A kilogram plate and its pound counterpart share one finish, so the rack reads the same in either unit.
 */
const FINISH = {
  oxide: { name: 'Red', color: '#9e3729', ink: '#ffffff' },
  slate: { name: 'Blue', color: '#2f5387', ink: '#ffffff' },
  ochre: { name: 'Ochre', color: '#8d681c', ink: '#ffffff' },
  moss: { name: 'Green', color: '#34644b', ink: '#ffffff' },
  bone: { name: 'Bone', color: '#e5e0d4', ink: '#181715' },
  iron: { name: 'Iron', color: '#2c2a27', ink: '#f4f1ea' },
  steel: { name: 'Steel', color: '#9a958b', ink: '#181715' },
} as const;

/** Standard kilogram set: 25, 20, 15, 10, 5, 2.5, 1.25. */
export const PLATES_KG: readonly Plate[] = [
  { kg: 25, value: 25, unit: 'kg', ...FINISH.oxide, h: 1, w: 18 },
  { kg: 20, value: 20, unit: 'kg', ...FINISH.slate, h: 1, w: 16 },
  { kg: 15, value: 15, unit: 'kg', ...FINISH.ochre, h: 0.9, w: 14 },
  { kg: 10, value: 10, unit: 'kg', ...FINISH.moss, h: 0.78, w: 12 },
  { kg: 5, value: 5, unit: 'kg', ...FINISH.bone, h: 0.6, w: 10 },
  { kg: 2.5, value: 2.5, unit: 'kg', ...FINISH.iron, h: 0.48, w: 8 },
  { kg: 1.25, value: 1.25, unit: 'kg', ...FINISH.steel, h: 0.38, w: 6 },
];

/** Standard pound set: 45, 35, 25, 10, 5, 2.5. */
export const PLATES_LB: readonly Plate[] = [
  { kg: 45 * KG_PER_LB, value: 45, unit: 'lb', ...FINISH.oxide, h: 1, w: 18 },
  { kg: 35 * KG_PER_LB, value: 35, unit: 'lb', ...FINISH.slate, h: 0.94, w: 16 },
  { kg: 25 * KG_PER_LB, value: 25, unit: 'lb', ...FINISH.ochre, h: 0.86, w: 14 },
  { kg: 10 * KG_PER_LB, value: 10, unit: 'lb', ...FINISH.bone, h: 0.62, w: 10 },
  { kg: 5 * KG_PER_LB, value: 5, unit: 'lb', ...FINISH.iron, h: 0.48, w: 8 },
  { kg: 2.5 * KG_PER_LB, value: 2.5, unit: 'lb', ...FINISH.steel, h: 0.38, w: 6 },
];

export const PLATE_SETS: Record<PlateUnit, readonly Plate[]> = { kg: PLATES_KG, lb: PLATES_LB };

/** The kilogram set. Kept under its original name for call sites that predate the pound set. */
export const PLATES: readonly Plate[] = PLATES_KG;

export function platesFor(unit: PlateUnit): readonly Plate[] {
  return PLATE_SETS[unit];
}

/** Smallest change one pair of plates makes to the bar: 2.5 kg or 5 lb. */
export const PLATE_STEP: Record<PlateUnit, number> = { kg: 2.5, lb: 5 };

/** `25` · `2.5` · `1.25`: the numeral printed on a plate. */
export function plateLabel(plate: Plate): string {
  return String(plate.value);
}

export type BarKind = '20kg' | '15kg' | '45lb';

export const BARS: Record<BarKind, { label: string; kg: number }> = {
  '20kg': { label: '20 kg', kg: 20 },
  '15kg': { label: '15 kg', kg: 15 },
  '45lb': { label: '45 lb', kg: kilograms(45, 'lb') },
};

/** The bar a lifter most likely has for their load unit. */
export function defaultBar(unit: PlateUnit): BarKind {
  return unit === 'lb' ? '45lb' : '20kg';
}

export interface PlateLoad {
  barKg: number;
  perSide: Plate[];
  achievedKg: number;
  /** Target − achieved; non-zero when the target is not loadable with the set's smallest plate. */
  remainderKg: number;
  belowBar: boolean;
}

/**
 * Greedy plate math for one side of the bar. `unit` picks the plate set (kilogram by default); the subtraction
 * runs in thousandths of that unit, so 225 lb on a 45 lb bar is exactly two 45s a side with no rounding drift.
 */
export function loadPlates(targetKg: number, bar: BarKind, unit: PlateUnit = 'kg'): PlateLoad {
  const barKg = BARS[bar].kg;
  if (!Number.isFinite(targetKg) || targetKg < barKg - 1e-9) {
    return { barKg, perSide: [], achievedKg: barKg, remainderKg: Number.isFinite(targetKg) ? targetKg - barKg : 0, belowBar: true };
  }
  const perUnit = unit === 'kg' ? 1 : KG_PER_LB;
  let side = Math.round(((targetKg - barKg) / perUnit / 2) * 1000);
  const perSide: Plate[] = [];
  for (const plate of PLATE_SETS[unit]) {
    const each = Math.round(plate.value * 1000);
    while (side >= each) {
      perSide.push(plate);
      side -= each;
    }
  }
  const achievedKg = barKg + 2 * perSide.reduce((sum, p) => sum + p.kg, 0);
  const remainder = targetKg - achievedKg;
  return { barKg, perSide, achievedKg, remainderKg: Math.abs(remainder) < 1e-6 ? 0 : remainder, belowBar: false };
}

export function toKg(value: number, unit: 'kg' | 'lb'): number {
  return unit === 'kg' ? value : kilograms(value, 'lb');
}

export function fromKg(kg: number, unit: 'kg' | 'lb'): number {
  return unit === 'kg' ? kg : kg / kilograms(1, 'lb');
}

/** Rounds to the nearest loadable increment (2.5 kg / 5 lb by default). */
export function roundLoad(value: number, step = 2.5): number {
  return Math.round(value / step) * step;
}

// ─────────────────────────────────────────────────────────────── set previews

export interface DraftSet {
  set_type: 'warmup' | 'working' | 'top' | 'backoff' | 'drop';
  load_mode: LoadMode;
  load: number;
  unit: 'kg' | 'lb';
  reps: number;
  /** RPE 6–10 as shown in the UI; the wire field is RIR = 10 − RPE. */
  rpe: number | null;
}

export function rpeToRir(rpe: number | null): number | undefined {
  if (rpe === null) return undefined;
  return Math.max(0, Math.min(10, Math.round((10 - rpe) * 2) / 2));
}

export interface SetPreview {
  effectiveKg: number | null;
  e1rmKg: number | null;
  volumeKg: number | null;
  note: string | null;
}

/** Deterministic preview via the domain engine; never throws into the UI. */
export function previewSet(draft: DraftSet, bodyweightKg: number | null): SetPreview {
  try {
    const result = calculateSet({
      load_mode: draft.load_mode,
      inputLoad: draft.load_mode === 'bodyweight_only' ? 0 : draft.load,
      inputUnit: draft.unit,
      reps: draft.reps,
      bodyweightKg,
    });
    const needsBw = draft.load_mode !== 'external' && bodyweightKg === null;
    return {
      effectiveKg: result.effectiveKg,
      e1rmKg: result.epleyKg,
      volumeKg: result.volumeKgRep,
      note: needsBw ? 'No bodyweight reference yet — effective load unknown' : result.confidence === 'low_confidence' ? 'e1RM not estimated above 12 reps' : null,
    };
  } catch (error) {
    return { effectiveKg: null, e1rmKg: null, volumeKg: null, note: error instanceof Error ? error.message : 'Invalid set' };
  }
}

export function e1rm(loadKg: number | null, reps: number): number | null {
  if (loadKg === null || !Number.isInteger(reps) || reps < 1) return null;
  return estimatedOneRepMax(loadKg, reps).epleyKg;
}

// ─────────────────────────────────────────────────────────────── bulk generators

export function matrixSets(count: number, reps: number, load: number, base: Omit<DraftSet, 'reps' | 'load' | 'set_type'>): DraftSet[] {
  return Array.from({ length: Math.max(0, Math.min(20, count)) }, () => ({ ...base, set_type: 'working' as const, reps, load }));
}

/** 50 % × 5, 70 % × 3, 85 % × 1, rounded to the loadable step, never below an empty bar. */
export function warmupRamp(topLoad: number, unit: 'kg' | 'lb', step: number, floor: number): DraftSet[] {
  const stages: [number, number][] = [
    [0.5, 5],
    [0.7, 3],
    [0.85, 1],
  ];
  return stages.map(([fraction, reps]) => ({
    set_type: 'warmup' as const,
    load_mode: 'external' as const,
    load: Math.max(floor, roundLoad(topLoad * fraction, step)),
    unit,
    reps,
    rpe: null,
  }));
}

/** One top set, then N back-off sets at −10 %. */
export function topSetWithBackoffs(topLoad: number, topReps: number, backoffs: number, backoffReps: number, unit: 'kg' | 'lb', step: number): DraftSet[] {
  const back = roundLoad(topLoad * 0.9, step);
  return [
    { set_type: 'top', load_mode: 'external', load: topLoad, unit, reps: topReps, rpe: null },
    ...Array.from({ length: Math.max(0, Math.min(10, backoffs)) }, () => ({
      set_type: 'backoff' as const,
      load_mode: 'external' as const,
      load: back,
      unit,
      reps: backoffReps,
      rpe: null,
    })),
  ];
}

// ─────────────────────────────────────────────────────────────── paste-a-routine parser

export interface RoutineLine {
  raw: string;
  ok: boolean;
  exercise: string;
  sets: number;
  reps: number;
  load_mode: LoadMode | null;
  load: number;
  unit: 'kg' | 'lb';
  problem: string | null;
}

/**
 * `Bench 4x8 @ 85kg` · `Pull-ups 3x8 BW+10kg` · `Dips 3x12 BW` · `Chin-up 3x6 BW-20kg` · `Row 3x10 @ 135 lb`.
 * The load type is never inferred from a bare exercise name: a line with no load is flagged, not guessed.
 */
export function parseRoutine(text: string): RoutineLine[] {
  return text
    .split(/\r?\n|;/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map(parseRoutineLine);
}

function parseRoutineLine(raw: string): RoutineLine {
  const fail = (problem: string): RoutineLine => ({ raw, ok: false, exercise: raw, sets: 0, reps: 0, load_mode: null, load: 0, unit: 'kg', problem });
  const cleaned = raw.replace(/^[-*•\d.)\s]+(?=[A-Za-z])/, '').replace(/[×✕]/g, 'x').replace(/−/g, '-');
  const head = /^(.+?)\s+(\d{1,2})\s*x\s*(\d{1,3})\s*(.*)$/i.exec(cleaned);
  if (!head) return fail('Expected "Exercise SETSxREPS @ load"');
  const exercise = (head[1] ?? '').replace(/[:,-]\s*$/, '').trim();
  const sets = Number(head[2]);
  const reps = Number(head[3]);
  const tail = (head[4] ?? '').replace(/^@\s*/, '').trim().toLowerCase();
  if (sets < 1 || sets > 20 || reps < 1) return fail('Sets must be 1–20 and reps at least 1');
  const base = { raw, exercise, sets, reps };

  if (!tail) return { ...base, ok: false, load_mode: null, load: 0, unit: 'kg', problem: 'No load given — pick a load type' };
  const bw = /^(?:bw|bodyweight)\s*(?:([+-])\s*(\d+(?:\.\d+)?)\s*(kg|lbs?)?)?$/.exec(tail);
  if (bw) {
    if (!bw[1]) return { ...base, ok: true, load_mode: 'bodyweight_only', load: 0, unit: 'kg', problem: null };
    return {
      ...base,
      ok: true,
      load_mode: bw[1] === '+' ? 'weighted_bodyweight' : 'assisted_bodyweight',
      load: Number(bw[2]),
      unit: bw[3]?.startsWith('lb') ? 'lb' : 'kg',
      problem: null,
    };
  }
  const assisted = /^assist(?:ed)?\s*(\d+(?:\.\d+)?)\s*(kg|lbs?)?$/.exec(tail);
  if (assisted) return { ...base, ok: true, load_mode: 'assisted_bodyweight', load: Number(assisted[1]), unit: assisted[2]?.startsWith('lb') ? 'lb' : 'kg', problem: null };
  const added = /^\+\s*(\d+(?:\.\d+)?)\s*(kg|lbs?)?$/.exec(tail);
  if (added) return { ...base, ok: true, load_mode: 'weighted_bodyweight', load: Number(added[1]), unit: added[2]?.startsWith('lb') ? 'lb' : 'kg', problem: null };
  const external = /^(\d+(?:\.\d+)?)\s*(kg|lbs?)?$/.exec(tail);
  if (external) return { ...base, ok: true, load_mode: 'external', load: Number(external[1]), unit: external[2]?.startsWith('lb') ? 'lb' : 'kg', problem: null };
  return { ...base, ok: false, load_mode: null, load: 0, unit: 'kg', problem: `Couldn't read the load "${tail}"` };
}

export const LOAD_MODE_LABEL: Record<LoadMode, string> = {
  external: 'Weighted',
  bodyweight_only: 'Bodyweight',
  weighted_bodyweight: 'BW + Added',
  assisted_bodyweight: 'Assisted',
};

export function describeLoad(mode: LoadMode, load: number | null, unit: string | null): string {
  const u = unit ?? 'kg';
  if (mode === 'bodyweight_only') return 'BW';
  if (load === null) return mode === 'external' ? '—' : 'BW';
  if (mode === 'weighted_bodyweight') return `BW +${load} ${u}`;
  if (mode === 'assisted_bodyweight') return `BW −${load} ${u}`;
  return `${load} ${u}`;
}
