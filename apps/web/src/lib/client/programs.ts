/**
 * Pure helpers for workout programs: reading planned exercises off any wire shape and
 * rendering a prescription (`4 × 6–8 · RIR 2 · 180s rest`) with honest `—` for unknowns.
 */
import type { LoadMode } from '@cadence/contracts';
import type { DriftPolicy, PlannedExerciseDto, ProgramCategory, ProgramLevel, ScheduleMode } from './api';
import { titleCase } from './format';

export const SCHEDULE_LABEL: Record<ScheduleMode, string> = {
  rotating_cycle: 'Rotating cycle',
  weekly_fixed: 'Weekly fixed (7d)',
  unscheduled: 'Flexible (unscheduled)',
};

export const DRIFT_LABEL: Record<DriftPolicy, string> = {
  sequence_preserving: 'Advances on completion',
  calendar_locked: 'Calendar locked',
  catch_up_window: 'Catch-up window',
};

export const CATEGORY_LABEL: Record<ProgramCategory, string> = {
  hypertrophy: 'Hypertrophy',
  strength: 'Strength',
  glutes_lower: 'Glutes & Lower',
  home_dumbbell: 'Home / Dumbbell',
  bootcamp: 'Bootcamp',
};

export const LEVEL_LABEL: Record<ProgramLevel, string> = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
};

/** `day_offset` 0–6 for weekly-fixed programs, Monday first. */
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const LOAD_MODES: readonly LoadMode[] = ['external', 'bodyweight_only', 'weighted_bodyweight', 'assisted_bodyweight'];

export function isLoadMode(v: unknown): v is LoadMode {
  return typeof v === 'string' && (LOAD_MODES as readonly string[]).includes(v);
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

function toPlanned(entry: unknown): PlannedExerciseDto | null {
  if (typeof entry === 'string') return entry.trim() ? { exercise_slug: entry.trim(), sets: 3 } : null;
  if (typeof entry !== 'object' || entry === null) return null;
  const r = entry as Record<string, unknown>;
  const exercise_id = str(r.exercise_id) ?? undefined;
  const exercise_slug = str(r.exercise_slug) ?? undefined;
  const exercise_name = str(r.exercise_name) ?? str(r.name) ?? undefined;
  if (!exercise_id && !exercise_slug && !exercise_name) return null;
  const load_mode = isLoadMode(r.load_mode) ? r.load_mode : undefined;
  const alternatives = Array.isArray(r.alternatives) ? r.alternatives.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim()) : [];
  return {
    exercise_id,
    exercise_slug,
    exercise_name,
    primary_muscles: Array.isArray(r.primary_muscles) ? r.primary_muscles.filter((m): m is string => typeof m === 'string') : undefined,
    variant_id: str(r.variant_id),
    variant_name: str(r.variant_name),
    sets: Math.max(1, Math.round(num(r.sets) ?? 3)),
    reps: num(r.reps),
    reps_min: num(r.reps_min),
    reps_max: num(r.reps_max),
    duration_s: num(r.duration_s),
    target_rir: num(r.target_rir),
    rest_s: num(r.rest_s),
    superset_group: str(r.superset_group),
    notes: str(r.notes),
    load_mode,
    tempo: str(r.tempo),
    ...(alternatives.length > 0 ? { alternatives } : {}),
  };
}

/**
 * Planned exercises from a template day or a session `plan`. Accepts the direct
 * `PlannedExercise[]` the server stores, the legacy nested `[{ exercises: [...] }]`,
 * and bare slugs; anything else (a clone marker, `null`) yields nothing.
 */
export function plannedExercisesOf(raw: unknown): PlannedExerciseDto[] {
  if (!Array.isArray(raw)) return [];
  const out: PlannedExerciseDto[] = [];
  for (const item of raw) {
    const nested = typeof item === 'object' && item !== null ? (item as { exercises?: unknown }).exercises : undefined;
    if (Array.isArray(nested)) {
      for (const e of nested) {
        const p = toPlanned(e);
        if (p) out.push(p);
      }
      continue;
    }
    const p = toPlanned(item);
    if (p) out.push(p);
  }
  return out;
}

export function plannedName(p: PlannedExerciseDto): string {
  if (p.exercise_name) return p.exercise_name;
  if (p.exercise_slug) return titleCase(p.exercise_slug.replace(/-/g, ' '));
  return 'Exercise';
}

/** `Pull-Up · Weighted Pull-Up` when a variant is chosen (and differs from the base name), else the name. */
export function plannedTitle(p: PlannedExerciseDto): string {
  const name = plannedName(p);
  const variant = p.variant_name?.trim();
  return variant && variant.toLowerCase() !== name.toLowerCase() ? `${name} · ${variant}` : name;
}

/** `Alt: Lat Pulldown, Assisted Pull-Up`, or null with no fallbacks. */
export function alternativesText(p: PlannedExerciseDto): string | null {
  const list = (p.alternatives ?? []).filter((a) => a.trim().length > 0);
  return list.length > 0 ? `Alt: ${list.join(', ')}` : null;
}

/** `8`, `6–8`, `≥ 6`, `45s`, or `—` when the plan names no target. */
export function repsText(p: PlannedExerciseDto): string {
  if (p.reps != null) return String(p.reps);
  if (p.reps_min != null && p.reps_max != null) return p.reps_min === p.reps_max ? String(p.reps_min) : `${p.reps_min}–${p.reps_max}`;
  if (p.reps_min != null) return `≥ ${p.reps_min}`;
  if (p.reps_max != null) return `≤ ${p.reps_max}`;
  if (p.duration_s != null) return p.duration_s >= 60 && p.duration_s % 60 === 0 ? `${p.duration_s / 60} min` : `${p.duration_s}s`;
  return '—';
}

/** `4 × 6–8` */
export function setsRepsText(p: PlannedExerciseDto): string {
  return `${p.sets} × ${repsText(p)}`;
}

/** `RIR 2 · tempo 3-1-1-0 · 180s rest`, omitting what the plan leaves open. */
export function prescriptionExtras(p: PlannedExerciseDto): string {
  return [p.target_rir != null ? `RIR ${p.target_rir}` : null, p.tempo ? `tempo ${p.tempo}` : null, p.rest_s != null ? `${p.rest_s}s rest` : null].filter(Boolean).join(' · ');
}

/** `4 × 6–8 · RIR 2 · tempo 3-1-1-0 · 180s rest` */
export function prescriptionText(p: PlannedExerciseDto): string {
  const extras = prescriptionExtras(p);
  return extras ? `${setsRepsText(p)} · ${extras}` : setsRepsText(p);
}

/** Total working sets on a day: the quick "volume" read beside a program. */
export function plannedSetCount(list: PlannedExerciseDto[]): number {
  return list.reduce((n, p) => n + p.sets, 0);
}

// ─────────────────────────────────────────────────────────────── custom exercise options

/** Primary-muscle choices for a custom exercise (`POST /exercises`). */
export const CUSTOM_MUSCLES: [string, string][] = [
  ['chest', 'Chest'],
  ['upper_chest', 'Upper chest'],
  ['lats', 'Lats'],
  ['upper_back', 'Upper back'],
  ['traps', 'Traps'],
  ['lower_back', 'Lower back'],
  ['front_delts', 'Front delts'],
  ['side_delts', 'Side delts'],
  ['rear_delts', 'Rear delts'],
  ['biceps', 'Biceps'],
  ['triceps', 'Triceps'],
  ['forearms', 'Forearms'],
  ['quadriceps', 'Quads'],
  ['hamstrings', 'Hamstrings'],
  ['glutes', 'Glutes'],
  ['calves', 'Calves'],
  ['abs', 'Abs'],
  ['hip_flexors', 'Hip flexors'],
  ['full_body', 'Full body'],
];

export const CUSTOM_EQUIPMENT: [string, string][] = [
  ['', 'None / other'],
  ['barbell', 'Barbell'],
  ['dumbbell', 'Dumbbell'],
  ['machine', 'Machine'],
  ['cable', 'Cable'],
  ['bodyweight', 'Bodyweight'],
  ['pull_up_bar', 'Pull-up bar'],
  ['kettlebell', 'Kettlebell'],
  ['ez_bar', 'EZ bar'],
  ['trap_bar', 'Trap bar'],
  ['smith_machine', 'Smith machine'],
  ['band', 'Band'],
];

export const BODYWEIGHT_EQUIPMENT = ['bodyweight', 'pull_up_bar'];
