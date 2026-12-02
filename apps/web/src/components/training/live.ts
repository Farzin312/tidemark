/**
 * Shared types and pure helpers for the live session: the picked exercise, last-session cues, plan progress,
 * draft set rows and how a logged set reads in the lifter's load unit.
 */
import type { LoadMode, WorkoutSessionDto } from '@cadence/contracts';
import type { ExerciseSearchResult, PlannedExerciseDto, SetInput } from '../../lib/client/api';
import { fmtTrim, uuid } from '../../lib/client/format';
import { plannedName } from '../../lib/client/programs';
import { fromKg, rpeToRir, toKg, type DraftSet } from '../../lib/client/training-math';
import type { LoadUnit } from '../../lib/client/units';
import { readPlan } from './plan';

export type BlockDto = WorkoutSessionDto['blocks'][number];
export type SetDto = BlockDto['sets'][number];
export type SetKind = DraftSet['set_type'];
export type Side = 'both' | 'left' | 'right';

export const MODES: { value: LoadMode; label: string; short: string }[] = [
  { value: 'external', label: 'Weighted', short: 'Weighted' },
  { value: 'bodyweight_only', label: 'Bodyweight', short: 'BW' },
  { value: 'weighted_bodyweight', label: 'BW + Added', short: 'BW+' },
  { value: 'assisted_bodyweight', label: 'Assisted', short: 'Assisted' },
];

export const SET_TYPES: { value: SetKind; label: string }[] = [
  { value: 'working', label: 'Working' },
  { value: 'warmup', label: 'Warm-up' },
  { value: 'top', label: 'Top' },
  { value: 'backoff', label: 'Back-off' },
  { value: 'drop', label: 'Drop' },
];

export const TYPE_LABEL: Record<string, string> = {
  warmup: 'Warm-up',
  working: 'Working',
  top: 'Top',
  backoff: 'Back-off',
  drop: 'Drop',
  amrap: 'AMRAP',
  failure: 'Failure',
  rest_pause: 'Rest-pause',
  cluster: 'Cluster',
};

/** One-letter tag in the Set column for anything that is not a plain working set. */
export const TYPE_TAG: Record<string, string> = { warmup: 'W', top: 'T', backoff: 'B', drop: 'D', amrap: 'A', failure: 'F', rest_pause: 'R', cluster: 'C' };

export const RPES = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10] as const;

export function isLoadMode(v: unknown): v is LoadMode {
  return typeof v === 'string' && MODES.some((m) => m.value === v);
}

export function modeShort(mode: LoadMode): string {
  return MODES.find((m) => m.value === mode)?.short ?? 'Weighted';
}

// ─────────────────────────────────────────────────────────────── the exercise being logged

export interface Picked {
  id: string;
  planIndex?: number;
  blockIndex?: number;
  name: string;
  mode: LoadMode;
  /** Catalogue equipment; `null` when unknown (picked from the plan or a logged block until looked up). */
  equipment: string[] | null;
  /** The planned variant (e.g. Weighted Pull-Up), carried onto every set logged while it is picked. */
  variant_id?: string | null;
  variant_name?: string | null;
  /** Reps count per side, and each set can be tagged left or right. */
  unilateral: boolean;
}

export function toPicked(r: ExerciseSearchResult): Picked {
  return { id: r.exercise_id, name: r.name, mode: r.default_load_mode, equipment: r.equipment ?? null, unilateral: false };
}

const BAR_EQUIPMENT = ['barbell', 'ez_bar', 'trap_bar', 'smith_machine'];
const SINGLE_IMPLEMENT = ['dumbbell', 'kettlebell'];
const RAMP_EQUIPMENT = [...BAR_EQUIPMENT, ...SINGLE_IMPLEMENT];
const BAR_NAME = /\b(barbell|smith|trap[\s-]?bar|hex[\s-]?bar|ez[\s-]?bar|landmine)\b/i;

/** A lift loaded with plates on a bar: barbell, smith machine, trap bar or EZ bar. Cable, dumbbell, machine and bodyweight lifts are not. */
export function isBarLift(equipment: string[] | null, name: string): boolean {
  if (equipment && equipment.length > 0) return equipment.some((e) => BAR_EQUIPMENT.includes(e));
  return BAR_NAME.test(name);
}

/** Warm-up ramps make sense for a loaded implement; unknown equipment counts. */
export function isRampable(equipment: string[] | null): boolean {
  return equipment === null || equipment.length === 0 || equipment.some((e) => RAMP_EQUIPMENT.includes(e));
}

/** A dumbbell or kettlebell lift ramps from the smallest step, not from an empty bar. */
export function isSingleImplement(equipment: string[] | null): boolean {
  return equipment !== null && equipment.some((e) => SINGLE_IMPLEMENT.includes(e)) && !equipment.some((e) => BAR_EQUIPMENT.includes(e));
}

// ─────────────────────────────────────────────────────────────── previous performance

export interface PrevSet {
  set_index: number;
  weight_kg: number | null;
  reps: number | null;
  rpe: number | null;
  set_type: string;
}
export interface PrevEntry {
  session_id: string;
  local_date: string;
  sets: PrevSet[];
}
export interface Cue {
  date: string;
  sets: PrevSet[];
  top: PrevSet;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-11-24` → `Nov 24`. */
export function monthDay(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return m && d ? `${MONTHS[m - 1] ?? ''} ${d}` : date;
}

/** Last session's working sets for one exercise (warm-ups only when nothing else was logged), plus its heaviest set. */
export function cueFor(entry: PrevEntry | undefined, currentSessionId: string): Cue | null {
  if (!entry || entry.session_id === currentSessionId || entry.sets.length === 0) return null;
  const ordered = [...entry.sets].sort((a, b) => a.set_index - b.set_index);
  const work = ordered.filter((x) => x.set_type !== 'warmup');
  const sets = work.length > 0 ? work : ordered;
  let top: PrevSet | null = null;
  for (const x of sets) {
    if (!top) top = x;
    else if ((x.weight_kg ?? -1) !== (top.weight_kg ?? -1)) top = (x.weight_kg ?? -1) > (top.weight_kg ?? -1) ? x : top;
    else if ((x.reps ?? 0) > (top.reps ?? 0)) top = x;
  }
  return top ? { date: entry.local_date, sets, top } : null;
}

/** Kilograms as a number in the lifter's unit, at the precision a set is typed in. */
export function loadIn(kg: number, unit: LoadUnit): number {
  return Number(fromKg(kg, unit).toFixed(unit === 'kg' ? 2 : 1));
}

export function loadText(kg: number | null, unit: LoadUnit): string {
  return kg === null ? 'BW' : `${fmtTrim(loadIn(kg, unit), unit === 'kg' ? 2 : 1)} ${unit}`;
}

/** `140 lb × 10, 10, 9` when the load held; `140 lb × 10 · 145 lb × 8` when it moved. */
export function cueText(cue: Cue, unit: LoadUnit): string {
  const reps = (x: PrevSet) => (x.reps === null ? '—' : String(x.reps));
  const first = cue.sets[0];
  if (first && cue.sets.every((x) => x.weight_kg === first.weight_kg)) return `${loadText(first.weight_kg, unit)} × ${cue.sets.map(reps).join(', ')}`;
  return cue.sets.map((x) => `${loadText(x.weight_kg, unit)} × ${reps(x)}`).join(' · ');
}

// ─────────────────────────────────────────────────────────────── plan progress

export interface PlanItem {
  plan: PlannedExerciseDto;
  name: string;
  index: number;
  blocks: BlockDto[];
  done: number;
}

export function matchesPlan(p: PlannedExerciseDto, exerciseId: string, exerciseName: string): boolean {
  return p.exercise_id ? p.exercise_id === exerciseId : plannedName(p).toLowerCase() === exerciseName.toLowerCase();
}

type WorkSet = { set_type: string; notes?: string | null; is_completed?: boolean };

export function completedWork(sets: readonly WorkSet[]): number {
  const counts = { both: 0, left: 0, right: 0 };
  for (const set of sets) {
    if (set.set_type !== 'warmup' && set.is_completed !== false) counts[sideOf(set.notes) ?? 'both']++;
  }
  return counts.both + Math.min(counts.left, counts.right);
}

/** Allocate each logged block once. Older sessions used logging order rather than plan order. */
export function planProgress(plan: WorkoutSessionDto['plan'], blocks: readonly BlockDto[], swaps: Record<string, { id: string }> = {}): PlanItem[] {
  const items: PlanItem[] = readPlan(plan).map((p, index) => ({ plan: p, name: plannedName(p), index, blocks: [], done: 0 }));
  for (const block of blocks) {
    const candidates = items.filter((it) => matchesPlan(it.plan, block.exercise_id, block.exercise_name) || swaps[it.index]?.id === block.exercise_id);
    const exact = candidates.filter((it) => (swaps[it.index]?.id === block.exercise_id ? null : it.plan.variant_id ?? null) === (block.variant_id ?? null));
    const compatible = exact.length || block.variant_id ? exact : candidates;
    // A substitute or a slot displaced by a legacy block may occupy the next free band of plan indices.
    const owner = compatible.find((it) => it.index === block.block_index % items.length) ?? (compatible.length === 1 ? compatible[0] : undefined);
    if (owner) owner.blocks.push(block);
  }
  for (const it of items) it.done = completedWork(it.blocks.flatMap((b) => b.sets));
  return items;
}

export function draftKey(exercise: Picked): string {
  if (exercise.planIndex != null) return `plan:${exercise.planIndex}:${exercise.id}:${exercise.variant_id ?? ''}`;
  return `exercise:${exercise.id}:${exercise.variant_id ?? ''}:${exercise.blockIndex ?? ''}`;
}

/** Never mix two exercises/variants in a block: the server renders each block under one heading. */
export function loggingBlock(exercise: Picked, item: PlanItem | null, blocks: readonly BlockDto[], planLength: number): number {
  if (exercise.blockIndex != null) return exercise.blockIndex;
  const existing = (item?.blocks ?? blocks).find((b) => b.exercise_id === exercise.id && (b.variant_id ?? null) === (exercise.variant_id ?? null));
  if (existing) return existing.block_index;
  const occupied = new Set(blocks.map((b) => b.block_index));
  let index = item?.index ?? planLength;
  while (occupied.has(index)) index += item ? planLength : 1;
  return index;
}

// ─────────────────────────────────────────────────────────────── sets

const SIDE_NOTE: Record<Exclude<Side, 'both'>, string> = { left: 'Left side', right: 'Right side' };

/** The set API carries no side field, so a left/right tag rides in the set note. */
export function sideNote(side: Side): string | undefined {
  return side === 'both' ? undefined : SIDE_NOTE[side];
}

export function sideOf(notes: string | null | undefined): Exclude<Side, 'both'> | null {
  if (!notes) return null;
  const left = /\bleft[\s-]+side\b/i.test(notes);
  const right = /\bright[\s-]+side\b/i.test(notes);
  return left === right ? null : left ? 'left' : 'right';
}

/** A draft's load line in its own unit: `140 lb`, `BW`, `BW +10 kg`, `BW −20 kg`. */
export function draftLoadText(mode: LoadMode, load: number, unit: LoadUnit): string {
  if (mode === 'bodyweight_only') return 'BW';
  const body = `${fmtTrim(load, unit === 'kg' ? 2 : 1)} ${unit}`;
  if (mode === 'weighted_bodyweight') return `BW +${body}`;
  if (mode === 'assisted_bodyweight') return `BW −${body}`;
  return body;
}

export type LiveDraft = Omit<DraftSet, 'reps'> & { reps: number | null; duration_s?: number | null };

export function setQuantityText(set: { reps: number | null; duration_s?: number | null }): string {
  if (set.duration_s == null) return String(set.reps ?? '—');
  return set.reps == null ? `${set.duration_s}s` : `${set.reps} · ${set.duration_s}s`;
}

export function draftLabel(d: LiveDraft): string {
  return `${draftLoadText(d.load_mode, d.load, d.unit)} × ${setQuantityText(d)}`;
}

/** A logged set's load in the lifter's unit, whatever unit it was typed in. `null` when no load was recorded. */
export function setLoadValue(s: Pick<SetDto, 'input_load' | 'input_unit'>, unit: LoadUnit): number | null {
  if (s.input_load === null) return null;
  const from = s.input_unit ?? 'kg';
  return from === unit ? s.input_load : loadIn(toKg(s.input_load, from), unit);
}

/** `140 lb`, `BW`, `BW +10 lb`, or `—` for a weighted set with no load. */
export function setLoadText(s: Pick<SetDto, 'load_mode' | 'input_load' | 'input_unit'>, unit: LoadUnit): string {
  if (s.load_mode === 'bodyweight_only') return 'BW';
  const value = setLoadValue(s, unit);
  if (value === null) return s.load_mode === 'external' ? '—' : 'BW';
  return draftLoadText(s.load_mode, value, unit);
}

/** A stored kilogram figure (e1RM, effective load) in the lifter's unit: `~92.5 kg` · `~204 lb`. */
export function kgText(kg: number, unit: LoadUnit, decimals = 1): string {
  return `${fmtTrim(fromKg(kg, unit), decimals)} ${unit}`;
}

/** A logged set as an editable draft, in the lifter's unit. */
export function setToDraft(s: SetDto, fallback: { load: number; reps: number }, unit: LoadUnit): LiveDraft {
  const known = (['warmup', 'working', 'top', 'backoff', 'drop'] as const).find((t) => t === s.set_type);
  return {
    set_type: known ?? 'working',
    load_mode: s.load_mode,
    load: setLoadValue(s, unit) ?? fallback.load,
    unit,
    reps: s.reps ?? (s.duration_s == null ? fallback.reps : null),
    duration_s: s.duration_s,
    rpe: s.rir === null ? null : 10 - s.rir,
  };
}

export function toSetInput(exercise: Pick<Picked, 'id' | 'variant_id' | 'blockIndex'>, d: LiveDraft, side: Side = 'both'): SetInput {
  const rir = rpeToRir(d.rpe);
  const notes = sideNote(side);
  return {
    client_set_id: uuid(),
    exercise_id: exercise.id,
    ...(exercise.variant_id ? { variant_id: exercise.variant_id } : {}),
    ...(exercise.blockIndex != null ? { block_index: exercise.blockIndex } : {}),
    set_type: d.set_type,
    load_mode: d.load_mode,
    ...(d.load_mode === 'bodyweight_only' ? {} : { load: { value: d.load, unit: d.unit } }),
    ...(d.reps != null ? { reps: d.reps } : {}),
    ...(d.duration_s != null ? { duration_s: d.duration_s } : {}),
    ...(rir !== undefined ? { rir } : {}),
    ...(notes ? { notes } : {}),
  };
}

// ─────────────────────────────────────────────────────────────── pending rows of the set table

/** One not-yet-logged row. `null` fields follow the suggestion (last set, last session, the plan). */
export interface RowDraft {
  key: string;
  loadUnit?: LoadUnit;
  duration_s?: number | null;
  load: number | null;
  reps: number | null;
  rpe: number | null;
  type: SetKind | null;
  side: Side;
}

export function newRow(): RowDraft {
  return { key: uuid(), load: null, reps: null, rpe: null, type: null, side: 'both' };
}

export interface RowView {
  row: RowDraft;
  /** 1-based position among this exercise's sets (logged ones first). */
  number: number;
  load: number | null;
  reps: number | null;
  duration_s: number | null;
  type: SetKind;
  /** True when the load came from a suggestion the lifter has not confirmed by typing. */
  suggested: boolean;
}

/**
 * Fills each pending row from, in order: what was typed, the row above, the last set logged this session, the
 * matching set of the previous session, then the plan. A load stays `null` only when nothing is known.
 */
export function resolveRows(
  rows: readonly RowDraft[],
  ctx: {
    logged: readonly SetDto[];
    cue: Cue | null;
    plan: PlannedExerciseDto | null;
    unit: LoadUnit;
    defaultType: SetKind;
  },
): RowView[] {
  const working = ctx.logged.filter((s) => s.set_type !== 'warmup');
  const last = ctx.logged[ctx.logged.length - 1] ?? null;
  const target = ctx.plan?.target_load ? loadIn(toKg(ctx.plan.target_load.value, ctx.plan.target_load.unit), ctx.unit) : null;
  let carryLoad: number | null = last ? setLoadValue(last, ctx.unit) : null;
  let carryReps: number | null = last?.reps ?? null;
  const timed = ctx.plan ? ctx.plan.duration_s != null : last?.duration_s != null && last.reps == null;
  let carryDuration = last?.duration_s ?? null;
  return rows.map((row, i) => {
    const prev = ctx.cue?.sets[working.length + i] ?? null;
    const cueLoad = prev?.weight_kg != null ? loadIn(prev.weight_kg, ctx.unit) : ctx.cue?.top.weight_kg != null ? loadIn(ctx.cue.top.weight_kg, ctx.unit) : null;
    const typedLoad = row.load != null && row.loadUnit && row.loadUnit !== ctx.unit ? loadIn(toKg(row.load, row.loadUnit), ctx.unit) : row.load;
    const load = typedLoad ?? carryLoad ?? cueLoad ?? target;
    const duration_s = timed ? row.duration_s ?? carryDuration ?? ctx.plan?.duration_s ?? null : null;
    const reps = timed ? null : row.reps ?? ctx.plan?.reps ?? carryReps ?? prev?.reps ?? ctx.cue?.top.reps ?? ctx.plan?.reps_min ?? 8;
    if (typedLoad != null) carryLoad = typedLoad;
    if (duration_s != null) carryDuration = duration_s;
    if (row.reps !== null) carryReps = row.reps;
    return { row, number: ctx.logged.length + i + 1, load, reps, duration_s, type: row.type ?? ctx.defaultType, suggested: row.load === null && load !== null };
  });
}
