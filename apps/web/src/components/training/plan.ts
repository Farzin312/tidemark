/**
 * Training-studio plan helpers. `plannedExercisesOf` (lib/client/programs) reads the core prescription off any
 * wire shape; the readers here keep the flexibility fields beside it (optional, unilateral, deload, progression
 * rule, target load, resolution status), which the Live Session, the Start card and the Program Builder all show.
 */
import { ApiError, type PlannedExerciseDto, type WorkoutAdherenceMovementDto } from '../../lib/client/api';
import { plannedExercisesOf } from '../../lib/client/programs';

export type ProgressionType = NonNullable<PlannedExerciseDto['progression_rule']>['type'];

export const PROGRESSION_TYPES: readonly ProgressionType[] = ['double_progression', 'linear_load', 'rpe_cap', 'manual'];

export const PROGRESSION_LABEL: Record<ProgressionType, string> = {
  double_progression: 'Double progression',
  linear_load: 'Linear load',
  rpe_cap: 'RPE cap',
  manual: 'Manual',
};

export const PROGRESSION_HINT: Record<ProgressionType, string> = {
  double_progression: 'Add reps until every set reaches the top of the range, then add load.',
  linear_load: 'Add a fixed load step each time every set is completed.',
  rpe_cap: 'Raise the load only while sets stay at or under the RPE cap.',
  manual: 'You decide when to progress. No automatic cue.',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Flattens a plan the same way `plannedExercisesOf` walks it: direct entries, or legacy `[{ exercises: [...] }]`. */
function planEntries(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  const out: unknown[] = [];
  for (const item of raw) {
    const nested = isRecord(item) ? item.exercises : undefined;
    if (Array.isArray(nested)) out.push(...nested);
    else out.push(item);
  }
  return out;
}

function loadTarget(value: unknown): { value: number; unit: 'kg' | 'lb' } | undefined {
  if (!isRecord(value) || typeof value.value !== 'number' || !Number.isFinite(value.value)) return undefined;
  return { value: value.value, unit: value.unit === 'lb' ? 'lb' : 'kg' };
}

function fractions(value: unknown): { set_fraction?: number; load_fraction?: number } | undefined {
  if (!isRecord(value)) return undefined;
  const out: { set_fraction?: number; load_fraction?: number } = {};
  if (typeof value.set_fraction === 'number') out.set_fraction = value.set_fraction;
  if (typeof value.load_fraction === 'number') out.load_fraction = value.load_fraction;
  return Object.keys(out).length > 0 ? out : undefined;
}

function progressionRule(value: unknown): PlannedExerciseDto['progression_rule'] {
  if (!isRecord(value)) return undefined;
  const type = PROGRESSION_TYPES.find((t) => t === value.type);
  if (!type) return undefined;
  const increment = loadTarget(value.increment);
  return {
    type,
    ...(typeof value.notes === 'string' && value.notes.trim() ? { notes: value.notes.trim() } : {}),
    ...(increment ? { increment } : {}),
    ...(typeof value.rpe_cap === 'number' ? { rpe_cap: value.rpe_cap } : {}),
  };
}

function resolutionIssue(value: unknown): PlannedExerciseDto['resolution_issue'] {
  if (!isRecord(value)) return undefined;
  const reason = (['unknown_exercise', 'ambiguous_exercise', 'unknown_variant', 'ambiguous_variant'] as const).find((r) => r === value.reason);
  if (!reason) return undefined;
  return { reason, candidates: candidatesOf(value.candidates) };
}

/**
 * Planned exercises with their flexibility fields. Same input tolerance as `plannedExercisesOf` (server rows,
 * legacy nesting, bare slugs; markers such as `{ kind: 'day_metadata' }` are skipped).
 */
export function readPlan(raw: unknown): PlannedExerciseDto[] {
  const out: PlannedExerciseDto[] = [];
  for (const entry of planEntries(raw)) {
    const base = plannedExercisesOf([entry])[0];
    if (!base) continue;
    if (!isRecord(entry)) {
      out.push(base);
      continue;
    }
    const target = loadTarget(entry.target_load);
    const deload = fractions(entry.deload);
    const rule = progressionRule(entry.progression_rule);
    const issue = resolutionIssue(entry.resolution_issue);
    const status = (['resolved', 'custom', 'unresolved'] as const).find((s) => s === entry.resolution_status);
    out.push({
      ...base,
      ...(entry.optional === true ? { optional: true } : {}),
      ...(entry.is_unilateral === true ? { is_unilateral: true } : {}),
      ...(entry.is_deload === true ? { is_deload: true } : {}),
      ...(target ? { target_load: target } : {}),
      ...(deload ? { deload } : {}),
      ...(rule ? { progression_rule: rule } : {}),
      ...(status ? { resolution_status: status } : {}),
      ...(issue ? { resolution_issue: issue } : {}),
    });
  }
  return out;
}

/** Day-level flags carried on a session plan as a `{ kind: 'day_metadata' }` marker (or on a template day). */
export function planDayMeta(raw: unknown): { is_deload: boolean } {
  if (!Array.isArray(raw)) return { is_deload: false };
  for (const item of raw) {
    if (isRecord(item) && item.kind === 'day_metadata') return { is_deload: item.is_deload === true };
  }
  return { is_deload: false };
}

export interface PlanBadge {
  key: 'optional' | 'unilateral' | 'deload';
  label: string;
  tip: string;
}

/** `Optional` / `Unilateral` / `Deload` for one planned movement (`dayDeload` marks the whole day). */
export function planBadges(p: PlannedExerciseDto, dayDeload = false): PlanBadge[] {
  const out: PlanBadge[] = [];
  if (p.optional) out.push({ key: 'optional', label: 'Optional', tip: 'Skipping it does not lower adherence' });
  if (p.is_unilateral) out.push({ key: 'unilateral', label: 'Unilateral', tip: 'Sets and reps are per side' });
  if (p.is_deload || dayDeload) out.push({ key: 'deload', label: 'Deload', tip: 'Reduced sets or load on purpose' });
  return out;
}

// ─────────────────────────────────────────────────────────────── unresolved exercises (AMBIGUOUS_INPUT)

export interface ExerciseCandidate {
  exercise_id: string;
  exercise_name: string;
  variant_id?: string;
  variant_name?: string;
}

export interface UnresolvedExercise {
  /** Position in the submitted payload, when the server reports a `days.N.planned_exercises.M` path. */
  dayIndex: number | null;
  exerciseIndex: number | null;
  /** Whether the exercise itself or only its variant failed to match. */
  field: 'exercise' | 'variant';
  day: string | null;
  exercise_name: string;
  variant_name: string | null;
  reason: string | null;
  candidates: ExerciseCandidate[];
}

function candidatesOf(value: unknown): ExerciseCandidate[] {
  if (!Array.isArray(value)) return [];
  const out: ExerciseCandidate[] = [];
  for (const c of value) {
    if (!isRecord(c) || typeof c.exercise_id !== 'string') continue;
    const name = typeof c.exercise_name === 'string' ? c.exercise_name : typeof c.name === 'string' ? c.name : null;
    if (!name) continue;
    out.push({
      exercise_id: c.exercise_id,
      exercise_name: name,
      ...(typeof c.variant_id === 'string' ? { variant_id: c.variant_id } : {}),
      ...(typeof c.variant_name === 'string' ? { variant_name: c.variant_name } : {}),
    });
  }
  return out;
}

const PATH = /days\.(\d+)\.planned_exercises\.(\d+)(?:\.(variant_id|variant_name))?/;

/**
 * Reads the structured list off an `AMBIGUOUS_INPUT` response (`details.unresolved` from the REST routes,
 * `details.unresolved_exercises` from the tool surface). Empty for any other error.
 */
export function unresolvedFromError(error: unknown): UnresolvedExercise[] {
  if (!(error instanceof ApiError) || error.code !== 'AMBIGUOUS_INPUT') return [];
  const raw = error.details?.unresolved ?? error.details?.unresolved_exercises;
  if (!Array.isArray(raw)) return [];
  const out: UnresolvedExercise[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const path = typeof item.path === 'string' ? PATH.exec(item.path) : null;
    const reason = typeof item.reason === 'string' ? item.reason : null;
    out.push({
      dayIndex: path ? Number(path[1]) : null,
      exerciseIndex: path ? Number(path[2]) : null,
      field: path?.[3] || (reason?.includes('variant') ?? false) ? 'variant' : 'exercise',
      day: typeof item.day === 'string' ? item.day : typeof item.day_name === 'string' ? item.day_name : null,
      exercise_name: typeof item.exercise_name === 'string' ? item.exercise_name : 'Exercise',
      variant_name: typeof item.variant_name === 'string' ? item.variant_name : null,
      reason,
      candidates: candidatesOf(item.candidates),
    });
  }
  return out;
}

export const UNRESOLVED_REASON: Record<string, string> = {
  unknown_exercise: 'Not in the catalogue',
  ambiguous_exercise: 'More than one exercise matches',
  unknown_variant: 'Variant not in the catalogue',
  ambiguous_variant: 'More than one variant matches',
};

// ─────────────────────────────────────────────────────────────── adherence

export const ADHERENCE_LABEL: Record<WorkoutAdherenceMovementDto['status'], string> = {
  met: 'Met',
  off_target: 'Off target',
  incomplete: 'Incomplete',
  unresolved: 'Unmatched',
};

export const ADHERENCE_CHIP: Record<WorkoutAdherenceMovementDto['status'], string> = {
  met: 'chip chip-ok',
  off_target: 'chip chip-attn',
  incomplete: 'chip',
  unresolved: 'chip',
};
