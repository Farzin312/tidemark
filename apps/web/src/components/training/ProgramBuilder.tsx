'use client';

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, ChevronUp, Copy, Loader2, Minus, Plus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { LoadMode } from '@cadence/contracts';
import {
  api,
  notifyDataChanged,
  type DriftPolicy,
  type ExerciseSearchResult,
  type PlannedExerciseDto,
  type ProgramPresetDto,
  type ScheduleMode,
  type WorkoutTemplateDayInput,
  type WorkoutTemplateSummaryDto,
} from '../../lib/client/api';
import { fmtTrim, titleCase, toNumber, uuid } from '../../lib/client/format';
import { useApi, useDebounced } from '../../lib/client/hooks';
import {
  BODYWEIGHT_EQUIPMENT,
  CUSTOM_EQUIPMENT,
  CUSTOM_MUSCLES,
  DRIFT_LABEL,
  plannedName,
  plannedTitle,
  prescriptionText,
  SCHEDULE_LABEL,
  WEEKDAYS,
} from '../../lib/client/programs';
import { fromKg, LOAD_MODE_LABEL, toKg } from '../../lib/client/training-math';
import { useUnits, type LoadUnit } from '../../lib/client/units';
import { useCoach } from '../coach/CoachProvider';
import { IconCoach } from '../ui/CadenceIcons';
import { useToast } from '../ui/Toast';
import { cx, Field, InlineError, LoadError, Sheet } from '../ui/kit';
import { PROGRESSION_HINT, PROGRESSION_LABEL, PROGRESSION_TYPES, readPlan, UNRESOLVED_REASON, unresolvedFromError, type ExerciseCandidate, type ProgressionType, type UnresolvedExercise } from './plan';

// ─────────────────────────────────────────────────────────────── seeds

/** Anything shaped like a program: a saved template, the overview's active template, or a starter preset. */
export interface ProgramSeed {
  id?: string;
  name: string;
  description?: string | null;
  schedule_mode: ScheduleMode;
  cycle_span_days: number;
  drift_policy: DriftPolicy;
  catch_up_window_days?: number | null;
  days: ProgramSeedDay[];
}

export interface ProgramSeedDay {
  name: string;
  focus: string | null;
  day_offset: number | null;
  estimated_duration_min: number | null;
  planned_exercises: unknown[];
  /** A planned lighter day: reduced sets or load on purpose. */
  is_deload?: boolean;
  deload?: { set_fraction?: number; load_fraction?: number };
}

/** Day-level deload fields, read off any day shape (older servers never send them). */
function deloadOf(day: object): Pick<ProgramSeedDay, 'is_deload' | 'deload'> {
  const d = day as { is_deload?: unknown; deload?: ProgramSeedDay['deload'] };
  return { ...(d.is_deload === true ? { is_deload: true } : {}), ...(d.deload && typeof d.deload === 'object' ? { deload: d.deload } : {}) };
}

export type ProgramBuilderMode = 'create' | 'edit' | 'preset';

export function seedFromTemplate(t: ProgramSeed | WorkoutTemplateSummaryDto): ProgramSeed {
  return {
    id: t.id,
    name: t.name,
    // The overview's template carries no description: leave it `undefined` so an edit never blanks it.
    description: 'description' in t ? (t.description ?? null) : undefined,
    schedule_mode: t.schedule_mode,
    cycle_span_days: t.cycle_span_days,
    drift_policy: t.drift_policy,
    catch_up_window_days: t.catch_up_window_days ?? null,
    days: [...t.days]
      .sort((a, b) => ('cycle_position' in a && 'cycle_position' in b ? Number(a.cycle_position) - Number(b.cycle_position) : 0))
      .map((d) => ({ name: d.name, focus: d.focus ?? null, day_offset: d.day_offset ?? null, estimated_duration_min: d.estimated_duration_min ?? null, planned_exercises: d.planned_exercises, ...deloadOf(d) })),
  };
}

export function seedFromPreset(p: ProgramPresetDto): ProgramSeed {
  return {
    name: p.name,
    description: p.description,
    schedule_mode: p.schedule_mode,
    cycle_span_days: p.cycle_span_days,
    drift_policy: p.drift_policy,
    catch_up_window_days: null,
    days: p.days.map((d) => ({ name: d.name, focus: d.focus, day_offset: d.day_offset, estimated_duration_min: d.estimated_duration_min, planned_exercises: d.planned_exercises, ...deloadOf(d) })),
  };
}

const FRESH: ProgramSeed = {
  name: '',
  schedule_mode: 'rotating_cycle',
  cycle_span_days: 7,
  drift_policy: 'sequence_preserving',
  days: [
    { name: 'Push', focus: 'Chest, shoulders, triceps', day_offset: null, estimated_duration_min: null, planned_exercises: [] },
    { name: 'Pull', focus: 'Back, biceps', day_offset: null, estimated_duration_min: null, planned_exercises: [] },
    { name: 'Legs', focus: 'Quads, hamstrings, glutes', day_offset: null, estimated_duration_min: null, planned_exercises: [] },
  ],
};

// ─────────────────────────────────────────────────────────────── editor state

type RepMode = 'range' | 'fixed' | 'timed';
type ExerciseVariant = NonNullable<ExerciseSearchResult['variants']>[number];

interface EditExercise {
  key: string;
  exercise_id?: string;
  exercise_slug?: string;
  exercise_name: string;
  primary_muscles: string[];
  variant_id: string | null;
  variant_name: string | null;
  /** The catalogue's variants for this exercise; `undefined` until looked up (existing routines load on expand). */
  variants?: ExerciseVariant[];
  /** The exercise's own load mode, restored when "Standard" is picked again. */
  default_load_mode?: LoadMode;
  load_mode?: LoadMode;
  sets: number;
  repMode: RepMode;
  reps: number;
  reps_min: number;
  reps_max: number;
  duration_s: number;
  target_rir: number | null;
  rest_s: number | null;
  superset_group: string | null;
  notes: string;
  tempo: string;
  /** Fallback exercises when the prescribed one is unavailable (names, up to five). */
  alternatives: string[];
  /** May be skipped without lowering adherence. Distinct from `alternatives`, which swap the movement. */
  optional: boolean;
  /** Sets and reps count per side. */
  is_unilateral: boolean;
  /** Exercise-level deload, carried through untouched (the day toggle is the control). */
  is_deload: boolean;
  progression: ProgressionType | null;
  /** Load step for the rule, in `increment_unit`; `null` leaves the step open. */
  increment: number | null;
  increment_unit: LoadUnit;
  rpe_cap: number | null;
  progression_notes: string;
  target_load?: PlannedExerciseDto['target_load'];
  deload?: PlannedExerciseDto['deload'];
  /** Save the name as typed even though the catalogue has no match for it. */
  keep_unresolved: boolean;
  /** Anatomy for a custom lift the server creates with the program. */
  custom_exercise?: { primary_muscle: string; equipment: string[]; movement_pattern: string; load_mode: LoadMode };
}

const MAX_ALTERNATIVES = 5;

interface EditDay {
  key: string;
  name: string;
  focus: string;
  day_offset: number | null;
  estimated_duration_min: number | null;
  is_deload: boolean;
  deload?: ProgramSeedDay['deload'];
  exercises: EditExercise[];
}

const MAX_DAYS = 28;
const MAX_EXERCISES = 30;
const MAX_SPAN = 56;
const RIR_OPTIONS = [null, 0, 1, 2, 3, 4] as const;
const REST_OPTIONS = [null, 60, 90, 120, 180] as const;
const SUPERSETS = [null, 'A', 'B', 'C'] as const;
const PROGRESSION_OPTIONS: readonly (ProgressionType | null)[] = [null, ...PROGRESSION_TYPES];
const RPE_CAPS = [7, 7.5, 8, 8.5, 9, 9.5, 10] as const;
const SCHEDULES: ScheduleMode[] = ['rotating_cycle', 'weekly_fixed', 'unscheduled'];
const DRIFTS: DriftPolicy[] = ['sequence_preserving', 'calendar_locked', 'catch_up_window'];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const intOf = (text: string, fallback: number) => {
  const n = Number(text.replace(/[^\d]/g, ''));
  return text.trim() === '' || !Number.isFinite(n) ? fallback : n;
};

function toEditExercise(p: PlannedExerciseDto, unit: LoadUnit): EditExercise {
  const repMode: RepMode = p.reps != null ? 'fixed' : p.duration_s != null && p.reps_min == null && p.reps_max == null ? 'timed' : 'range';
  const lo = p.reps_min ?? p.reps ?? 8;
  return {
    key: uuid(),
    exercise_id: p.exercise_id,
    exercise_slug: p.exercise_slug,
    exercise_name: plannedName(p),
    primary_muscles: p.primary_muscles ?? [],
    variant_id: p.variant_id ?? null,
    variant_name: p.variant_name ?? null,
    load_mode: p.load_mode,
    sets: clamp(p.sets, 1, 20),
    repMode,
    reps: p.reps ?? lo,
    reps_min: lo,
    reps_max: Math.max(lo, p.reps_max ?? lo + 4),
    duration_s: p.duration_s ?? 45,
    target_rir: p.target_rir ?? null,
    rest_s: p.rest_s ?? null,
    superset_group: p.superset_group ?? null,
    notes: p.notes ?? '',
    tempo: p.tempo ?? '',
    alternatives: (p.alternatives ?? []).map((a) => a.trim()).filter(Boolean).slice(0, MAX_ALTERNATIVES),
    optional: p.optional === true,
    is_unilateral: p.is_unilateral === true,
    is_deload: p.is_deload === true,
    progression: p.progression_rule?.type ?? null,
    increment: p.progression_rule?.increment?.value ?? null,
    increment_unit: p.progression_rule?.increment?.unit ?? unit,
    rpe_cap: p.progression_rule?.rpe_cap ?? null,
    progression_notes: p.progression_rule?.notes ?? '',
    ...(p.target_load ? { target_load: p.target_load } : {}),
    ...(p.deload ? { deload: p.deload } : {}),
    // A name the server already stored unmatched stays as typed on the next save.
    keep_unresolved: p.resolution_status === 'unresolved',
  };
}

function toEditDays(seed: ProgramSeed, unit: LoadUnit): EditDay[] {
  const days = seed.days.length > 0 ? seed.days : FRESH.days;
  return days.map((d) => ({
    key: uuid(),
    name: d.name,
    focus: d.focus ?? '',
    day_offset: d.day_offset,
    estimated_duration_min: d.estimated_duration_min,
    is_deload: d.is_deload === true,
    ...(d.deload ? { deload: d.deload } : {}),
    exercises: readPlan(d.planned_exercises).map((p) => toEditExercise(p, unit)),
  }));
}

function progressionOf(e: EditExercise): PlannedExerciseDto['progression_rule'] {
  if (!e.progression) return undefined;
  const stepped = e.progression === 'double_progression' || e.progression === 'linear_load';
  return {
    type: e.progression,
    ...(e.progression_notes.trim() ? { notes: e.progression_notes.trim().slice(0, 300) } : {}),
    ...(stepped && e.increment !== null && e.increment > 0 ? { increment: { value: e.increment, unit: e.increment_unit } } : {}),
    ...(e.progression === 'rpe_cap' && e.rpe_cap !== null ? { rpe_cap: e.rpe_cap } : {}),
  };
}

function toPlanned(e: EditExercise): PlannedExerciseDto {
  // Custom anatomy travels with a bare name: the server creates the lift, so no catalogue or variant ids go with it.
  const custom = e.custom_exercise && !e.exercise_id ? e.custom_exercise : null;
  const rule = progressionOf(e);
  return {
    ...(!custom && e.exercise_id ? { exercise_id: e.exercise_id } : {}),
    ...(!custom && e.exercise_slug ? { exercise_slug: e.exercise_slug } : {}),
    exercise_name: e.exercise_name,
    ...(e.primary_muscles.length > 0 ? { primary_muscles: e.primary_muscles } : {}),
    ...(custom ? {} : { variant_id: e.variant_id }),
    ...(!custom && e.variant_id && e.variant_name ? { variant_name: e.variant_name } : {}),
    ...(e.load_mode ? { load_mode: e.load_mode } : {}),
    sets: e.sets,
    reps: e.repMode === 'fixed' ? e.reps : null,
    reps_min: e.repMode === 'range' ? e.reps_min : null,
    reps_max: e.repMode === 'range' ? e.reps_max : null,
    duration_s: e.repMode === 'timed' ? e.duration_s : null,
    target_rir: e.target_rir,
    rest_s: e.rest_s,
    superset_group: e.superset_group,
    notes: e.notes.trim() || null,
    tempo: e.tempo.trim().slice(0, 24) || null,
    ...(e.alternatives.length > 0 ? { alternatives: e.alternatives.slice(0, MAX_ALTERNATIVES) } : {}),
    ...(e.optional ? { optional: true } : {}),
    ...(e.is_unilateral ? { is_unilateral: true } : {}),
    ...(e.is_deload ? { is_deload: true } : {}),
    ...(e.target_load ? { target_load: e.target_load } : {}),
    ...(e.deload ? { deload: e.deload } : {}),
    ...(rule ? { progression_rule: rule } : {}),
    ...(custom ? { custom_exercise: custom } : e.keep_unresolved && !e.exercise_id && !e.exercise_slug ? { resolution_mode: 'preserve_unresolved' as const } : {}),
  };
}

function newExercise(base: { id?: string; name: string; muscles?: string[]; load_mode?: LoadMode; variants?: ExerciseVariant[] }, unit: LoadUnit): EditExercise {
  return {
    key: uuid(),
    exercise_id: base.id,
    exercise_name: base.name,
    primary_muscles: base.muscles ?? [],
    variant_id: null,
    variant_name: null,
    variants: base.variants,
    default_load_mode: base.load_mode,
    load_mode: base.load_mode,
    sets: 3,
    repMode: 'range',
    reps: 8,
    reps_min: 8,
    reps_max: 12,
    duration_s: 45,
    target_rir: 2,
    rest_s: 90,
    superset_group: null,
    notes: '',
    tempo: '',
    alternatives: [],
    optional: false,
    is_unilateral: false,
    is_deload: false,
    progression: null,
    increment: null,
    increment_unit: unit,
    rpe_cap: null,
    progression_notes: '',
    keep_unresolved: false,
  };
}

/** The exercise an unresolved report points at: by its place in the submitted payload, else by name. */
function locate(days: EditDay[], submitted: string[][], item: UnresolvedExercise): { dayKey: string; exKey: string } | null {
  const key = item.dayIndex !== null && item.exerciseIndex !== null ? submitted[item.dayIndex]?.[item.exerciseIndex] : undefined;
  for (const d of days) {
    const hit = key ? d.exercises.find((e) => e.key === key) : d.exercises.find((e) => !e.exercise_id && e.exercise_name.toLowerCase() === item.exercise_name.toLowerCase());
    if (hit) return { dayKey: d.key, exKey: hit.key };
  }
  return null;
}

interface PendingMatch {
  id: string;
  item: UnresolvedExercise;
  dayKey: string | null;
  exKey: string | null;
}

/** Spread `n` sessions over a Mon–Sun week: 3 → Mon, Wed, Fri. */
function spreadOffsets(n: number): number[] {
  return Array.from({ length: n }, (_, i) => clamp(Math.round((i * 7) / Math.max(1, n)), 0, 6));
}

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

/** About 2.5 minutes per working set including rest, rounded to 5. */
function estimateMinutes(day: EditDay): number | null {
  const sets = day.exercises.reduce((n, e) => n + e.sets, 0);
  if (sets === 0) return null;
  const restS = day.exercises.reduce((n, e) => n + e.sets * ((e.rest_s ?? 90) + (e.repMode === 'timed' ? e.duration_s : 40)), 0);
  return Math.max(10, Math.round(restS / 60 / 5) * 5);
}

// ─────────────────────────────────────────────────────────────── builder

export interface ProgramBuilderProps {
  open: boolean;
  onClose: () => void;
  mode: ProgramBuilderMode;
  /** `edit` needs a seed with `id`; `preset` copies the seed into a new program; `create` may omit it. */
  seed?: ProgramSeed | null;
  onSaved?: (template: WorkoutTemplateSummaryDto | null) => void;
}

/** Multi-day program builder: metadata, a day strip, and a per-day exercise prescription editor in one Sheet. */
export function ProgramBuilder(props: ProgramBuilderProps) {
  if (!props.open) return null;
  return <BuilderSheet key={`${props.mode}:${props.seed?.id ?? props.seed?.name ?? 'fresh'}`} {...props} />;
}

function BuilderSheet({ onClose, mode, seed, onSaved }: ProgramBuilderProps) {
  const toast = useToast();
  const coach = useCoach();
  const unit = useUnits().load_unit;
  const base = seed ?? FRESH;
  const isEdit = mode === 'edit' && Boolean(base.id);
  const [name, setName] = useState(mode === 'preset' && seed?.id ? `${base.name} (copy)` : base.name);
  const [description, setDescription] = useState(base.description ?? '');
  const [schedule, setSchedule] = useState<ScheduleMode>(base.schedule_mode);
  const [span, setSpan] = useState(base.schedule_mode === 'weekly_fixed' ? 7 : clamp(base.cycle_span_days, 1, MAX_SPAN));
  const [drift, setDrift] = useState<DriftPolicy>(base.drift_policy);
  const [catchUp, setCatchUp] = useState(clamp(base.catch_up_window_days ?? 2, 1, 7));
  const [activate, setActivate] = useState(true);
  const [days, setDays] = useState<EditDay[]>(() => toEditDays(base, unit));
  const [initialDays] = useState(days);
  const [activeKey, setActiveKey] = useState<string>(() => days[0]?.key ?? '');
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState<PendingMatch[]>([]);
  const [matched, setMatched] = useState(false);
  const [coachArmed, setCoachArmed] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<HTMLElement>(null);

  const activeIndex = Math.max(0, days.findIndex((d) => d.key === activeKey));
  const day = days[activeIndex] ?? null;

  const patchDay = (key: string, change: Partial<EditDay>) => setDays((list) => list.map((d) => (d.key === key ? { ...d, ...change } : d)));
  const patchExercise = (dayKey: string, exKey: string, change: Partial<EditExercise>) =>
    setDays((list) => list.map((d) => (d.key === dayKey ? { ...d, exercises: d.exercises.map((e) => (e.key === exKey ? { ...e, ...change } : e)) } : d)));

  const maxDays = schedule === 'weekly_fixed' ? 7 : MAX_DAYS;

  const changeSchedule = (next: ScheduleMode) => {
    setSchedule(next);
    if (next === 'weekly_fixed') {
      setSpan(7);
      const offsets = spreadOffsets(Math.min(days.length, 7));
      setDays((list) => list.map((d, i) => ({ ...d, day_offset: d.day_offset != null && d.day_offset <= 6 ? d.day_offset : (offsets[i] ?? null) })));
      if (drift === 'sequence_preserving') setDrift('calendar_locked');
    } else {
      setSpan((s) => Math.max(s, days.length));
      if (next === 'rotating_cycle' && drift === 'calendar_locked') setDrift('sequence_preserving');
    }
  };

  const addDay = () => {
    if (days.length >= maxDays) return;
    const taken = new Set(days.map((d) => d.day_offset));
    const freeOffset = schedule === 'weekly_fixed' ? (WEEKDAYS.map((_, i) => i).find((i) => !taken.has(i)) ?? null) : null;
    const fresh: EditDay = { key: uuid(), name: `Day ${days.length + 1}`, focus: '', day_offset: freeOffset, estimated_duration_min: null, is_deload: false, exercises: [] };
    setDays((list) => [...list, fresh]);
    if (schedule !== 'weekly_fixed') setSpan((s) => Math.min(MAX_SPAN, Math.max(s, days.length + 1)));
    setActiveKey(fresh.key);
  };

  const duplicateDay = () => {
    if (!day || days.length >= maxDays) return;
    const copy: EditDay = { ...day, key: uuid(), name: `${day.name} (copy)`.slice(0, 80), day_offset: schedule === 'weekly_fixed' ? null : day.day_offset, exercises: day.exercises.map((e) => ({ ...e, key: uuid() })) };
    setDays((list) => [...list.slice(0, activeIndex + 1), copy, ...list.slice(activeIndex + 1)]);
    if (schedule !== 'weekly_fixed') setSpan((s) => Math.min(MAX_SPAN, Math.max(s, days.length + 1)));
    setActiveKey(copy.key);
  };

  const deleteDay = () => {
    if (!day || days.length <= 1) return;
    const next = days.filter((d) => d.key !== day.key);
    setDays(next);
    setActiveKey(next[Math.max(0, activeIndex - 1)]?.key ?? '');
  };

  const onStripKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const jump = event.key === 'Home' ? 0 : event.key === 'End' ? days.length - 1 : null;
    if (delta === 0 && jump === null) return;
    event.preventDefault();
    const target = days[jump ?? clamp(activeIndex + delta, 0, days.length - 1)];
    if (!target) return;
    setActiveKey(target.key);
    stripRef.current?.querySelector<HTMLButtonElement>(`[data-day="${target.key}"]`)?.focus();
  };

  // ── validation
  const issues: string[] = [];
  if (!name.trim()) issues.push('Give the program a name.');
  if (days.length === 0) issues.push('Add at least one day.');
  if (days.length > maxDays) issues.push(`At most ${maxDays} days for this schedule.`);
  if (schedule === 'rotating_cycle' && days.length > span) issues.push('A rotation cannot have more sessions than days in its span.');
  days.forEach((d, i) => {
    const label = d.name.trim() || `Day ${i + 1}`;
    if (!d.name.trim()) issues.push(`Day ${i + 1} needs a name.`);
    if (d.exercises.length > MAX_EXERCISES) issues.push(`${label}: at most ${MAX_EXERCISES} exercises.`);
    if (schedule === 'weekly_fixed' && d.day_offset == null) issues.push(`${label}: pick a weekday.`);
    for (const e of d.exercises) {
      if (e.repMode === 'range' && e.reps_min > e.reps_max) issues.push(`${label} · ${e.exercise_name}: the rep range is reversed.`);
    }
  });
  if (schedule === 'weekly_fixed') {
    const offsets = days.map((d) => d.day_offset).filter((o): o is number => o != null);
    if (new Set(offsets).size !== offsets.length) issues.push('Two days share a weekday.');
  }
  const valid = issues.length === 0;

  const save = async () => {
    setTried(true);
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const payloadDays: WorkoutTemplateDayInput[] = days.map((d) => ({
      name: d.name.trim().slice(0, 80),
      focus: d.focus.trim() || null,
      day_offset: schedule === 'weekly_fixed' ? d.day_offset : schedule === 'rotating_cycle' ? (d.day_offset != null && d.day_offset < span ? d.day_offset : null) : null,
      estimated_duration_min: d.estimated_duration_min ?? estimateMinutes(d),
      planned_exercises: d.exercises.map(toPlanned),
      ...(d.is_deload ? { is_deload: true } : {}),
      ...(d.deload ? { deload: d.deload } : {}),
    }));
    const submitted = days.map((d) => d.exercises.map((e) => e.key));
    const meta = {
      name: name.trim().slice(0, 120),
      ...(description.trim() || base.description !== undefined ? { description: description.trim() || null } : {}),
      schedule_mode: schedule,
      cycle_span_days: schedule === 'weekly_fixed' ? 7 : clamp(Math.max(span, days.length), 1, MAX_SPAN),
      drift_policy: drift,
      catch_up_window_days: drift === 'catch_up_window' ? catchUp : null,
    };
    try {
      const saved = isEdit && base.id ? await api.templates.update(base.id, { ...meta, days: payloadDays }) : await api.templates.create({ ...meta, activate, days: payloadDays });
      notifyDataChanged();
      const exCount = payloadDays.reduce((n, d) => n + d.planned_exercises.length, 0);
      toast.push({
        title: isEdit ? `${meta.name} updated` : `${meta.name} saved`,
        detail: `${payloadDays.length} day${payloadDays.length === 1 ? '' : 's'} · ${exCount} exercise${exCount === 1 ? '' : 's'}${!isEdit && activate ? ' · now active' : ''}`,
        tone: 'ok',
      });
      onSaved?.(saved ?? null);
      onClose();
    } catch (cause) {
      // Unmatched exercises come back as a structured list: each one is resolved inline, nothing fails silently.
      const unresolved = unresolvedFromError(cause);
      if (unresolved.length > 0) {
        setPending(unresolved.map((item) => ({ id: uuid(), item, ...(locate(days, submitted, item) ?? { dayKey: null, exKey: null }) })));
        setMatched(false);
        setError(null);
        window.requestAnimationFrame(() => pendingRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      } else setError(cause);
    } finally {
      setBusy(false);
    }
  };

  /** Apply a fix to the exercise an unresolved report points at, then drop the report. */
  const resolvePending = (p: PendingMatch, change: Partial<EditExercise>) => {
    if (p.dayKey && p.exKey) patchExercise(p.dayKey, p.exKey, change);
    const next = pending.filter((x) => x.id !== p.id);
    setPending(next);
    if (next.length === 0) setMatched(true);
  };
  const pickCandidate = (p: PendingMatch, c: ExerciseCandidate) =>
    resolvePending(p, {
      exercise_id: c.exercise_id,
      exercise_slug: undefined,
      exercise_name: c.exercise_name,
      variant_id: c.variant_id ?? null,
      variant_name: c.variant_id ? (c.variant_name ?? null) : null,
      variants: undefined,
      keep_unresolved: false,
      custom_exercise: undefined,
    });
  const pendingKeys = new Set(pending.flatMap((p) => (p.exKey ? [p.exKey] : [])));

  /**
   * Optional hand-off: the Coach gets the program as a draft prompt. Never required to build or save.
   * The Coach opens in place of the builder, so with work on the page the first tap only arms it.
   */
  const hasWork = isEdit || mode === 'preset' || days !== initialDays || days.some((d) => d.exercises.length > 0)
    || name !== base.name || description !== (base.description ?? '') || schedule !== base.schedule_mode
    || span !== base.cycle_span_days || drift !== base.drift_policy || catchUp !== (base.catch_up_window_days ?? 2) || !activate;
  const askCoach = () => {
    if (hasWork && !coachArmed) {
      setCoachArmed(true);
      return;
    }
    const brief = days
      .map((d, i) => `${i + 1}. ${d.name.trim() || `Day ${i + 1}`}${d.is_deload ? ' (deload)' : ''}: ${d.exercises.map((e) => `${plannedTitle(toPlanned(e))} ${prescriptionText(toPlanned(e))}`).join('; ') || 'no exercises yet'}`)
      .join('\n');
    const label = name.trim() ? ` “${name.trim()}”` : '';
    const text = isEdit
      ? `Review my program${label} (${SCHEDULE_LABEL[schedule]}) and suggest improvements. Change it with training_program_manage only after I confirm.\n${brief}`
      : `Draft a workout program${label} for me (${SCHEDULE_LABEL[schedule]}, ${days.length} day${days.length === 1 ? '' : 's'}). This is what I have so far; fill the gaps and save it with training_program_manage after I confirm.\n${brief}`;
    onClose();
    coach.compose([text, description.trim()].filter(Boolean).join('\n\n'), 'strength');
  };

  const title = isEdit ? 'Edit program' : mode === 'preset' ? 'Customize program' : 'Build a program';
  const footer = (
    <div className="space-y-2">
      {tried && !valid ? (
        <ul className="border-l-2 border-attn pl-3 text-[12.5px] text-ink-2" aria-live="polite">
          {issues.slice(0, 3).map((m) => (
            <li key={m}>{m}</li>
          ))}
          {issues.length > 3 ? <li className="text-ink-3">+{issues.length - 3} more</li> : null}
        </ul>
      ) : null}
      {error ? <InlineError error={error} /> : null}
      {pending.length > 0 ? (
        <p className="border-l-2 border-attn pl-3 text-[12.5px] text-ink-2" aria-live="polite">
          {pending.length} exercise{pending.length === 1 ? ' needs' : 's need'} a match before this can save. Nothing was saved yet.
        </p>
      ) : matched ? (
        <p className="flex items-center gap-1.5 text-[12.5px] text-ok" aria-live="polite">
          <Check size={14} strokeWidth={3} aria-hidden /> Matches applied. Save to finish.
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {!isEdit ? (
          <label className="flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 pr-1 text-[12.5px] text-ink-2">
            <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
            Make active
          </label>
        ) : null}
        <button type="button" className="btn btn-quiet shrink-0" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary tactile flex-1" disabled={busy || (tried && !valid) || pending.length > 0} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : null} {isEdit ? 'Save changes' : mode === 'preset' ? 'Save my copy' : 'Save program'}
        </button>
      </div>
    </div>
  );

  return (
    <Sheet open onClose={onClose} eyebrow="Programs" title={title} width={720} footer={footer}>
      <div className="space-y-6">
        {pending.length > 0 ? (
          <UnresolvedPanel
            panelRef={pendingRef}
            pending={pending}
            dayName={(p) => days.find((d) => d.key === p.dayKey)?.name.trim() || p.item.day}
            onPick={pickCandidate}
            onKeep={(p) => resolvePending(p, p.item.field === 'variant' ? { variant_id: null, variant_name: null } : { keep_unresolved: true, exercise_id: undefined, exercise_slug: undefined, variant_id: null, variant_name: null, variants: [], custom_exercise: undefined })}
            onCustom={(p, anatomy) => resolvePending(p, { exercise_id: undefined, exercise_slug: undefined, variant_id: null, variant_name: null, keep_unresolved: false, custom_exercise: anatomy, load_mode: anatomy.load_mode, primary_muscles: [anatomy.primary_muscle] })}
          />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line pb-3">
          <p className="min-w-0 flex-1 basis-[220px] text-[12.5px] leading-snug text-ink-3" aria-live="polite">
            {coachArmed ? 'Coach opens in place of this builder. Your draft travels in the prompt; unsaved edits here are not kept.' : 'Build it by hand below. AI help is optional.'}
          </p>
          <div className="flex shrink-0 gap-1.5">
            {coachArmed ? (
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCoachArmed(false)}>
                Keep editing
              </button>
            ) : null}
            <button type="button" className="btn btn-quiet btn-sm" title="Opens Coach with this program as a draft prompt" onClick={askCoach}>
              <IconCoach size={15} /> {coachArmed ? 'Open Coach' : isEdit ? 'Ask Coach' : 'Draft with AI'}
            </button>
          </div>
        </div>

        {/* ── program metadata */}
        <section aria-label="Program details" className="space-y-3">
          <Field label="Program name">
            <input className="input" value={name} maxLength={120} placeholder="e.g. Upper / Lower 4-day" autoFocus={!isEdit} onChange={(e) => setName(e.target.value)} aria-invalid={tried && !name.trim()} />
          </Field>
          <Field label="Description" hint="Optional">
            <textarea className="input min-h-[64px] resize-y py-2" value={description} maxLength={2000} rows={2} placeholder="Goal, progression notes, who it's for…" onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div>
            <span className="label">Schedule</span>
            <div role="radiogroup" aria-label="Schedule mode" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
              {SCHEDULES.map((s) => (
                <button key={s} type="button" role="radio" aria-checked={schedule === s} data-on={schedule === s} data-tone="quiet" className="pill shrink-0" onClick={() => changeSchedule(s)}>
                  {SCHEDULE_LABEL[s]}
                </button>
              ))}
            </div>
          </div>
          {schedule === 'weekly_fixed' && days.length > 7 ? (
            <p role="status" className="border-l-2 border-attn pl-3 text-[13px] text-ink-2">
              Your draft has {days.length} days. Choose up to seven to keep and remove the others before saving a weekly schedule.
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-3 min-[460px]:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <span className="label">Progression</span>
              <div role="radiogroup" aria-label="Drift policy" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
                {DRIFTS.map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={drift === p} data-on={drift === p} data-tone="quiet" className="pill shrink-0" onClick={() => setDrift(p)}>
                    {DRIFT_LABEL[p]}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex gap-3">
              {schedule !== 'weekly_fixed' ? (
                <NumberStepper label="Span (days)" value={span} min={Math.max(1, schedule === 'rotating_cycle' ? days.length : 1)} max={MAX_SPAN} onChange={setSpan} />
              ) : (
                <div>
                  <span className="label">Span</span>
                  <p className="num flex min-h-[44px] items-center text-[14px] text-ink-2">7 days</p>
                </div>
              )}
              {drift === 'catch_up_window' ? <NumberStepper label="Window (days)" value={catchUp} min={1} max={7} onChange={setCatchUp} /> : null}
            </div>
          </div>
        </section>

        {/* ── day strip */}
        <section aria-label="Program days" className="border-t border-line pt-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="label !mb-0">
              Days · <span className="num">{days.length}</span>
              {schedule !== 'weekly_fixed' ? (
                <>
                  {' '}
                  / <span className="num">{span}</span>
                </>
              ) : null}
            </span>
          </div>
          <div className="mt-2 flex items-start gap-2">
            <div ref={stripRef} role="tablist" aria-label="Program days" className="-ml-5 flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-1 pl-5 pr-1 sm:-ml-7 sm:pl-7" onKeyDown={onStripKey}>
              {days.map((d, i) => (
                <button
                  key={d.key}
                  type="button"
                  role="tab"
                  data-day={d.key}
                  aria-selected={d.key === day?.key}
                  tabIndex={d.key === day?.key ? 0 : -1}
                  data-on={d.key === day?.key}
                  className="pill shrink-0"
                  onClick={() => setActiveKey(d.key)}
                >
                  <span className="num">{schedule === 'weekly_fixed' && d.day_offset != null ? WEEKDAYS[d.day_offset] : `${i + 1}.`}</span> {d.name.trim() || `Day ${i + 1}`}
                  {d.is_deload ? <span className="text-[10.5px] font-medium"> · Deload</span> : null}
                  {d.exercises.length > 0 ? <span className="num text-[10.5px]"> · {d.exercises.length}</span> : null}
                </button>
              ))}
            </div>
            {/* Pinned outside the scroller, so it can never be clipped at the right edge. */}
            <button type="button" className="btn btn-sm shrink-0" disabled={days.length >= maxDays} onClick={addDay}>
              <Plus size={14} aria-hidden /> Add day
            </button>
          </div>
          {schedule === 'rotating_cycle' ? <SpanMap days={days} span={span} /> : null}
        </section>

        {/* ── active day */}
        {day ? (
          <section role="tabpanel" aria-label={`${day.name || 'Day'} editor`} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="eyebrow">
                Day <span className="num">{activeIndex + 1}</span> of <span className="num">{days.length}</span>
              </p>
              <div className="flex items-center gap-0.5">
                <IconBtn label="Move day earlier" disabled={activeIndex === 0} onClick={() => setDays((l) => move(l, activeIndex, activeIndex - 1))}>
                  <ArrowLeft size={15} />
                </IconBtn>
                <IconBtn label="Move day later" disabled={activeIndex >= days.length - 1} onClick={() => setDays((l) => move(l, activeIndex, activeIndex + 1))}>
                  <ArrowRight size={15} />
                </IconBtn>
                <IconBtn label="Duplicate day" disabled={days.length >= maxDays} onClick={duplicateDay}>
                  <Copy size={14} />
                </IconBtn>
                <IconBtn label="Delete day" disabled={days.length <= 1} onClick={deleteDay}>
                  <Trash2 size={14} />
                </IconBtn>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 min-[460px]:grid-cols-2">
              <Field label="Day name">
                <input className="input" value={day.name} maxLength={80} placeholder="Upper A" onChange={(e) => patchDay(day.key, { name: e.target.value })} aria-invalid={tried && !day.name.trim()} />
              </Field>
              <Field label="Focus / split">
                <input className="input" value={day.focus} maxLength={120} placeholder="Chest, back, arms" onChange={(e) => patchDay(day.key, { focus: e.target.value })} />
              </Field>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <NumberStepper
                label="Duration (min)"
                value={day.estimated_duration_min}
                placeholder={estimateMinutes(day) ?? undefined}
                min={5}
                max={600}
                step={5}
                onChange={(v) => patchDay(day.key, { estimated_duration_min: v })}
                onClear={() => patchDay(day.key, { estimated_duration_min: null })}
              />
              {schedule === 'weekly_fixed' ? (
                <div className="min-w-0 flex-1">
                  <span className="label">Weekday</span>
                  <div role="radiogroup" aria-label="Weekday" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5">
                    {WEEKDAYS.map((w, i) => {
                      const takenBy = days.find((d) => d.key !== day.key && d.day_offset === i);
                      return (
                        <button
                          key={w}
                          type="button"
                          role="radio"
                          aria-checked={day.day_offset === i}
                          data-on={day.day_offset === i}
                          data-tone="quiet"
                          className={cx('pill min-w-[44px] shrink-0 justify-center !px-2', takenBy && 'opacity-40')}
                          title={takenBy ? `${w} is ${takenBy.name}` : undefined}
                          disabled={Boolean(takenBy)}
                          onClick={() => patchDay(day.key, { day_offset: i })}
                        >
                          {w}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : schedule === 'rotating_cycle' ? (
                <NumberStepper
                  label="Day offset"
                  value={day.day_offset == null ? null : day.day_offset + 1}
                  min={1}
                  max={span}
                  onChange={(v) => patchDay(day.key, { day_offset: v - 1 })}
                  onClear={() => patchDay(day.key, { day_offset: null })}
                  hint="Optional · day of span"
                />
              ) : null}
              <div className="shrink-0">
                <span className="label">Deload</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={day.is_deload}
                  data-on={day.is_deload}
                  data-tone="quiet"
                  className="pill"
                  title="A planned lighter day: reduced sets or load on purpose"
                  onClick={() => patchDay(day.key, { is_deload: !day.is_deload })}
                >
                  Deload day {day.is_deload ? 'on' : 'off'}
                </button>
              </div>
            </div>
            {schedule === 'rotating_cycle' ? (
              <p className="text-[12px] leading-snug text-ink-3">
                Day offset places this session inside the {span}-day span. Leave gaps between offsets for rest days (for example 1, 2, 4, 5), or leave it empty to run sessions in order.
              </p>
            ) : null}

            <ExerciseList
              day={day}
              flagged={pendingKeys}
              openRow={openRow}
              onToggleRow={(k) => setOpenRow((cur) => (cur === k ? null : k))}
              onPatch={(exKey, change) => patchExercise(day.key, exKey, change)}
              onMove={(from, to) => patchDay(day.key, { exercises: move(day.exercises, from, to) })}
              onRemove={(exKey) => patchDay(day.key, { exercises: day.exercises.filter((e) => e.key !== exKey) })}
            />

            {day.exercises.length < MAX_EXERCISES ? (
              <ExerciseAdder
                unit={unit}
                onAdd={(e) => {
                  patchDay(day.key, { exercises: [...day.exercises, e] });
                  setOpenRow(e.key);
                }}
              />
            ) : (
              <p className="text-[12px] text-ink-3">This day holds the maximum of {MAX_EXERCISES} exercises.</p>
            )}
          </section>
        ) : null}
      </div>
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────────── small controls

function IconBtn({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function NumberStepper({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  placeholder,
  onClear,
  hint,
}: {
  label: string;
  value: number | null;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  placeholder?: number;
  /** When set, an emptied field clears the value instead of snapping back. */
  onClear?: () => void;
  hint?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value == null ? '' : String(value));
  const commit = (raw: string) => {
    setText(null);
    if (raw.trim() === '') {
      onClear?.();
      return;
    }
    onChange(clamp(intOf(raw, value ?? min), min, max));
  };
  const bump = (delta: number) => onChange(clamp((value ?? placeholder ?? min) + delta, min, max));
  return (
    <div className="shrink-0">
      <span className="label">
        {label}
        {hint ? <span className="font-normal normal-case tracking-normal text-ink-3"> · {hint}</span> : null}
      </span>
      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-icon btn-sm" aria-label={`Decrease ${label.toLowerCase()}`} disabled={value != null && value <= min} onClick={() => bump(-step)}>
          <Minus size={14} />
        </button>
        <input
          className="input input-sm input-num w-[64px] !px-1 text-center text-[16px] sm:text-[14px]"
          inputMode="numeric"
          aria-label={label}
          value={shown}
          placeholder={placeholder != null ? `~${placeholder}` : '—'}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(e.currentTarget.value);
          }}
        />
        <button type="button" className="btn btn-icon btn-sm" aria-label={`Increase ${label.toLowerCase()}`} disabled={value != null && value >= max} onClick={() => bump(step)}>
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}

function OptionPills<T extends string | number | null>({ label, value, options, render, onChange }: { label: string; value: T; options: readonly T[]; render: (v: T) => string; onChange: (v: T) => void }) {
  return (
    <div className="min-w-0">
      <span className="label">{label}</span>
      <div role="radiogroup" aria-label={label} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5">
        {options.map((o) => (
          <button key={String(o)} type="button" role="radio" aria-checked={value === o} data-on={value === o} data-tone="quiet" className="pill num min-w-[44px] shrink-0 justify-center !px-2.5" onClick={() => onChange(o)}>
            {render(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── exercise prescription rows

function ExerciseList({
  day,
  flagged,
  openRow,
  onToggleRow,
  onPatch,
  onMove,
  onRemove,
}: {
  day: EditDay;
  /** Exercises the server could not match on the last save. */
  flagged: ReadonlySet<string>;
  openRow: string | null;
  onToggleRow: (key: string) => void;
  onPatch: (key: string, change: Partial<EditExercise>) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (key: string) => void;
}) {
  if (day.exercises.length === 0) {
    return <p className="border-t border-line pt-3 text-[13px] text-ink-3">No exercises yet. Search below to add the first movement for {day.name.trim() || 'this day'}.</p>;
  }
  return (
    <ol className="divide-y divide-line border-y border-line" aria-label={`${day.name || 'Day'} exercises`}>
      {day.exercises.map((e, i) => {
        const open = openRow === e.key;
        const muscle = e.primary_muscles[0];
        return (
          <li key={e.key} className="py-2">
            <div className="flex items-center gap-1">
              <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}.</span>
              <button type="button" className="flex min-h-[44px] min-w-0 flex-1 flex-col items-start justify-center rounded-md px-1 text-left hover:bg-surface/60" aria-expanded={open} onClick={() => onToggleRow(e.key)}>
                <span className="flex w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  {e.superset_group ? <span className="chip chip-accent num !h-5 shrink-0 !px-1.5 !text-[10.5px]">{e.superset_group}</span> : null}
                  <span className="min-w-0 truncate text-[14px] font-semibold text-ink">{plannedTitle(toPlanned(e))}</span>
                  {muscle ? <span className="chip hidden !h-5 shrink-0 !text-[10.5px] min-[420px]:inline-flex">{titleCase(muscle)}</span> : null}
                  {e.optional ? <span className="chip !h-5 shrink-0 !text-[10.5px]">Optional</span> : null}
                  {e.is_unilateral ? <span className="chip !h-5 shrink-0 !text-[10.5px]">Unilateral</span> : null}
                  {flagged.has(e.key) ? (
                    <span className="chip chip-attn !h-5 shrink-0 !text-[10.5px]">Needs a match</span>
                  ) : e.custom_exercise && !e.exercise_id ? (
                    <span className="chip !h-5 shrink-0 !text-[10.5px]">Custom</span>
                  ) : e.keep_unresolved && !e.exercise_id ? (
                    <span className="chip !h-5 shrink-0 !text-[10.5px]" title="Saved as typed; not linked to the catalogue">
                      As typed
                    </span>
                  ) : null}
                </span>
                <span className="sr-only"> — </span>
                <span className="num max-w-full truncate text-[12px] text-ink-3">
                  {prescriptionText(toPlanned(e))}
                  {e.progression ? ` · ${PROGRESSION_LABEL[e.progression]}` : ''}
                </span>
              </button>
              <IconBtn label={open ? 'Collapse' : 'Edit prescription'} onClick={() => onToggleRow(e.key)}>
                {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </IconBtn>
              <IconBtn label="Move up" disabled={i === 0} onClick={() => onMove(i, i - 1)}>
                <ArrowUp size={14} />
              </IconBtn>
              <IconBtn label="Move down" disabled={i === day.exercises.length - 1} onClick={() => onMove(i, i + 1)}>
                <ArrowDown size={14} />
              </IconBtn>
              <IconBtn label={`Remove ${e.exercise_name}`} onClick={() => onRemove(e.key)}>
                <Trash2 size={14} />
              </IconBtn>
            </div>
            {open ? <PrescriptionEditor e={e} onPatch={(change) => onPatch(e.key, change)} /> : null}
          </li>
        );
      })}
    </ol>
  );
}

function PrescriptionEditor({ e, onPatch }: { e: EditExercise; onPatch: (change: Partial<EditExercise>) => void }) {
  const unit = useUnits().load_unit;
  const patchRef = useRef(onPatch);
  useEffect(() => {
    patchRef.current = onPatch;
  });
  // Saved routines carry no variant list: look the exercise up once when its row opens.
  const needsVariants = e.variants === undefined;
  const lookupName = e.exercise_name;
  const lookupId = e.exercise_id;
  useEffect(() => {
    if (!needsVariants || lookupName.trim().length < 2) return;
    const controller = new AbortController();
    api.exercises
      .search(lookupName, controller.signal)
      .then((results) => {
        if (controller.signal.aborted) return;
        const match = results.find((r) => (lookupId ? r.exercise_id === lookupId : r.name.toLowerCase() === lookupName.toLowerCase())) ?? null;
        patchRef.current({ variants: match?.variants ?? [], ...(match ? { default_load_mode: match.default_load_mode } : {}) });
      })
      .catch(() => {
        if (!controller.signal.aborted) patchRef.current({ variants: [] });
      });
    return () => controller.abort();
  }, [needsVariants, lookupName, lookupId]);

  const variants = e.variants ?? [];
  const pickVariant = (v: ExerciseVariant | null) => {
    if (!v) onPatch({ variant_id: null, variant_name: null, ...(e.default_load_mode ? { load_mode: e.default_load_mode } : {}) });
    else onPatch({ variant_id: v.variant_id, variant_name: v.name, ...(v.load_mode_override ? { load_mode: v.load_mode_override } : {}) });
  };

  return (
    <div className="animate-enter mt-2 space-y-3 border-l-2 border-line-strong pb-1 pl-3 sm:ml-6">
      {variants.length > 0 || (e.variant_id && e.variant_name) ? (
        <div className="min-w-0">
          <span className="label">Variant</span>
          <div role="radiogroup" aria-label="Variant" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5">
            <button type="button" role="radio" aria-checked={e.variant_id === null} data-on={e.variant_id === null} data-tone="quiet" className="pill shrink-0" onClick={() => pickVariant(null)}>
              Standard
            </button>
            {variants.map((v) => (
              <button
                key={v.variant_id}
                type="button"
                role="radio"
                aria-checked={e.variant_id === v.variant_id}
                data-on={e.variant_id === v.variant_id}
                data-tone="quiet"
                className="pill shrink-0"
                title={v.load_mode_override ? `Load: ${LOAD_MODE_LABEL[v.load_mode_override]}` : undefined}
                onClick={() => pickVariant(v)}
              >
                {v.name}
              </button>
            ))}
            {e.variant_id && e.variant_name && !variants.some((v) => v.variant_id === e.variant_id) ? (
              <button type="button" role="radio" aria-checked data-on data-tone="quiet" className="pill shrink-0">
                {e.variant_name}
              </button>
            ) : null}
          </div>
        </div>
      ) : needsVariants && lookupName.trim().length >= 2 ? (
        <p className="text-[11.5px] text-ink-3">Looking up variants…</p>
      ) : null}
      <div className="min-w-0">
        <span className="label">Load mode</span>
        <div role="radiogroup" aria-label="Load mode" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5">
          {LOAD_MODES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={e.load_mode === m.value} data-on={e.load_mode === m.value} data-tone="quiet" className="pill shrink-0" onClick={() => onPatch({ load_mode: m.value })}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <DecimalField
          key={unit}
          label={`Target load (${unit})`}
          hint="Optional"
          value={e.target_load ? (e.target_load.unit === unit ? e.target_load.value : fromKg(toKg(e.target_load.value, e.target_load.unit), unit)) : null}
          max={2000}
          allowZero
          onChange={(value) => onPatch({ target_load: value == null ? undefined : { value, unit } })}
        />
        <NumberStepper label="Sets" value={e.sets} min={1} max={20} onChange={(sets) => onPatch({ sets })} />
        <OptionPills<RepMode>
          label="Target"
          value={e.repMode}
          options={['range', 'fixed', 'timed']}
          render={(m) => (m === 'range' ? 'Range' : m === 'fixed' ? 'Fixed' : 'Timed')}
          onChange={(repMode) => onPatch({ repMode })}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {e.repMode === 'range' ? (
          <>
            <NumberStepper label="Reps min" value={e.reps_min} min={1} max={100} onChange={(reps_min) => onPatch({ reps_min, reps_max: Math.max(reps_min, e.reps_max) })} />
            <NumberStepper label="Reps max" value={e.reps_max} min={1} max={100} onChange={(reps_max) => onPatch({ reps_max, reps_min: Math.min(reps_max, e.reps_min) })} />
          </>
        ) : e.repMode === 'fixed' ? (
          <NumberStepper label="Reps" value={e.reps} min={1} max={100} onChange={(reps) => onPatch({ reps })} />
        ) : (
          <NumberStepper label="Seconds" value={e.duration_s} min={5} max={7200} step={5} onChange={(duration_s) => onPatch({ duration_s })} />
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-2">
        <OptionPills<number | null> label="Target RIR" value={e.target_rir} options={RIR_OPTIONS} render={(v) => (v == null ? '—' : String(v))} onChange={(target_rir) => onPatch({ target_rir })} />
        <OptionPills<number | null> label="Rest" value={e.rest_s} options={REST_OPTIONS} render={(v) => (v == null ? '—' : `${v}s`)} onChange={(rest_s) => onPatch({ rest_s })} />
      </div>
      <div className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-[auto_minmax(0,1fr)]">
        <OptionPills<string | null> label="Superset" value={e.superset_group} options={SUPERSETS} render={(v) => v ?? 'None'} onChange={(superset_group) => onPatch({ superset_group })} />
        <label className="block min-w-0">
          <span className="label">Notes</span>
          <input className="input min-h-[44px] text-[16px] sm:text-[14px]" value={e.notes} maxLength={200} placeholder="Pause at the bottom, elbows tucked…" onChange={(ev) => onPatch({ notes: ev.target.value })} />
        </label>
      </div>
      <label className="block max-w-[180px]">
        <span className="label">Tempo</span>
        <input className="input input-num min-h-[44px] text-[16px] sm:text-[14px]" value={e.tempo} maxLength={24} placeholder="e.g. 3-1-1-0" onChange={(ev) => onPatch({ tempo: ev.target.value })} />
      </label>

      {/* ── flexibility: optional, per side, progression */}
      <div>
        <span className="label">Flexibility</span>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" role="switch" aria-checked={e.optional} data-on={e.optional} data-tone="quiet" className="pill" title="Skipping an optional movement does not lower adherence" onClick={() => onPatch({ optional: !e.optional })}>
            Optional {e.optional ? 'on' : 'off'}
          </button>
          <button type="button" role="switch" aria-checked={e.is_unilateral} data-on={e.is_unilateral} data-tone="quiet" className="pill" title="Sets and reps count per side" onClick={() => onPatch({ is_unilateral: !e.is_unilateral })}>
            Unilateral {e.is_unilateral ? 'on' : 'off'}
          </button>
        </div>
        <p className="mt-1 text-[12px] leading-snug text-ink-3">Optional means it may be skipped. Alternatives, below, are swaps for when the movement is unavailable.</p>
      </div>
      <div>
        <OptionPills<ProgressionType | null> label="Progression rule" value={e.progression} options={PROGRESSION_OPTIONS} render={(v) => (v ? PROGRESSION_LABEL[v] : 'None')} onChange={(progression) => onPatch({ progression })} />
        {e.progression ? <p className="mt-1 text-[12px] leading-snug text-ink-3">{PROGRESSION_HINT[e.progression]}</p> : null}
        {e.progression === 'double_progression' || e.progression === 'linear_load' ? (
          <div className="mt-2">
            <DecimalField label={`Load step (${e.increment_unit})`} hint="Optional" value={e.increment} max={2000} onChange={(increment) => onPatch({ increment })} />
          </div>
        ) : null}
        {e.progression === 'rpe_cap' ? (
          <div className="mt-2">
            <OptionPills<number | null> label="RPE cap" value={e.rpe_cap} options={[null, ...RPE_CAPS]} render={(v) => (v == null ? '—' : fmtTrim(v, 1))} onChange={(rpe_cap) => onPatch({ rpe_cap })} />
          </div>
        ) : null}
      </div>
      <AlternativesPicker value={e.alternatives} exclude={e.exercise_name} onChange={(alternatives) => onPatch({ alternatives })} />
    </div>
  );
}

function DecimalField({ label, hint, value, max, allowZero = false, onChange }: { allowZero?: boolean; label: string; hint?: string; value: number | null; max: number; onChange: (value: number | null) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="block">
      <span className="label">
        {label}
        {hint ? <span className="font-normal normal-case tracking-normal text-ink-3"> · {hint}</span> : null}
      </span>
      <input
        className="input input-sm input-num !w-[104px] text-[16px] sm:text-[14px]"
        inputMode="decimal"
        placeholder="—"
        value={text ?? (value === null ? '' : fmtTrim(value, 2))}
        onChange={(ev) => {
          setText(ev.target.value);
          const n = toNumber(ev.target.value);
          if (!ev.target.value.trim()) onChange(null);
          else if (n !== null && (allowZero ? n >= 0 : n > 0) && n <= max) onChange(n);
        }}
        onBlur={() => setText(null)}
      />
    </label>
  );
}

/** Fallback exercises as removable chips, added from a catalogue search (or as typed). Never more than five. */
function AlternativesPicker({ value, exclude, onChange }: { value: string[]; exclude: string; onChange: (next: string[]) => void }) {
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 180);
  const full = value.length >= MAX_ALTERNATIVES;
  const results = useApi(!full && q.length >= 2 ? `program-alt:${q}` : null, (signal) => api.exercises.search(q, signal));
  const has = (name: string) => value.some((v) => v.toLowerCase() === name.toLowerCase());
  const add = (name: string) => {
    const clean = name.trim().slice(0, 120);
    if (!clean || full || has(clean)) return;
    onChange([...value, clean]);
    setQuery('');
  };
  const matches = (results.data ?? []).filter((r) => !has(r.name) && r.name.toLowerCase() !== exclude.toLowerCase()).slice(0, 6);
  return (
    <div className="min-w-0">
      <span className="label">
        Alternatives
        <span className="font-normal normal-case tracking-normal text-ink-3">
          {' '}
          · swaps when unavailable · {value.length}/{MAX_ALTERNATIVES}
        </span>
      </span>
      {value.length > 0 ? (
        <ul className="mb-1.5 flex flex-wrap gap-1.5" aria-label="Chosen alternatives">
          {value.map((name) => (
            <li key={name}>
              <button type="button" className="pill" data-tone="quiet" data-on aria-label={`Remove ${name} from the alternatives`} onClick={() => onChange(value.filter((v) => v !== name))}>
                {name} <X size={13} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {full ? (
        <p className="text-[12px] text-ink-3">Five alternatives is the limit. Remove one to add another.</p>
      ) : (
        <>
          <div className="relative">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              className="input min-h-[44px] !pl-9 text-[16px] sm:text-[14px]"
              placeholder="Search an alternative: lat pulldown, assisted pull-up…"
              aria-label="Search exercises to add as an alternative"
              value={query}
              maxLength={120}
              onChange={(ev) => setQuery(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key !== 'Enter') return;
                ev.preventDefault();
                add(matches[0]?.name ?? query);
              }}
            />
          </div>
          {q.length >= 2 ? (
            <div className="mt-1.5 flex flex-wrap gap-1.5" aria-live="polite">
              {results.loading && !results.data ? <span className="py-1 text-[12.5px] text-ink-3">Searching…</span> : null}
              {matches.map((r) => (
                <button key={r.exercise_id} type="button" className="pill" data-tone="quiet" onClick={() => add(r.name)}>
                  <Plus size={13} aria-hidden /> {r.name}
                </button>
              ))}
              {!has(q) && !matches.some((r) => r.name.toLowerCase() === q.toLowerCase()) ? (
                <button type="button" className="pill" data-tone="quiet" title="Add this name as typed" onClick={() => add(q)}>
                  <Plus size={13} aria-hidden /> Add “{q}”
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Where the rotation's sessions fall inside its span: filled days train, the rest are rest days. */
function SpanMap({ days, span }: { days: EditDay[]; span: number }) {
  const placed = days.filter((d) => d.day_offset != null && d.day_offset < span);
  if (placed.length === 0) {
    return (
      <p className="mt-2 text-[12px] leading-snug text-ink-3">
        <span className="num">{days.length}</span> session{days.length === 1 ? '' : 's'} run in order across a <span className="num">{span}</span>-day cycle. Set a day offset to pin sessions to days and leave rest gaps.
      </p>
    );
  }
  const taken = new Map(placed.map((d) => [d.day_offset as number, d.name.trim() || 'Session']));
  const rest = span - taken.size;
  return (
    <div className="mt-2">
      <ol className="flex flex-wrap gap-1" aria-label={`Cycle of ${span} days`}>
        {Array.from({ length: span }, (_, i) => {
          const name = taken.get(i);
          return (
            <li
              key={i}
              className={cx('num flex h-6 min-w-6 items-center justify-center rounded-md border px-1 text-[10.5px] font-semibold', name ? 'border-accent/45 bg-accent-soft text-accent-ink' : 'border-dashed border-line-strong text-ink-3')}
              title={name ? `Day ${i + 1}: ${name}` : `Day ${i + 1}: rest`}
            >
              {i + 1}
              <span className="sr-only">{name ? `: ${name}. ` : ': rest. '}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-1 text-[12px] text-ink-3">
        <span className="num">{taken.size}</span> pinned session{taken.size === 1 ? '' : 's'} · <span className="num">{rest}</span> rest day{rest === 1 ? '' : 's'} in a <span className="num">{span}</span>-day cycle
        {placed.length < days.length ? ` · ${days.length - placed.length} unpinned` : ''}
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── unresolved exercises

type CustomAnatomy = NonNullable<EditExercise['custom_exercise']>;

/**
 * Exercises the server could not match when saving. Each one lists its candidates to pick from, and can instead
 * be kept as typed or described as a custom exercise. Nothing is saved until every item is settled.
 */
function UnresolvedPanel({
  panelRef,
  pending,
  dayName,
  onPick,
  onKeep,
  onCustom,
}: {
  panelRef: React.RefObject<HTMLElement | null>;
  pending: PendingMatch[];
  dayName: (p: PendingMatch) => string | null;
  onPick: (p: PendingMatch, candidate: ExerciseCandidate) => void;
  onKeep: (p: PendingMatch) => void;
  onCustom: (p: PendingMatch, anatomy: CustomAnatomy) => void;
}) {
  const [customFor, setCustomFor] = useState<string | null>(null);
  return (
    <section ref={panelRef} role="alert" aria-label="Exercises that need a match" className="scroll-mt-4 border-l-2 border-attn pl-3.5">
      <p className="eyebrow !text-attn">
        Needs a match · {pending.length}
      </p>
      <p className="mt-1 text-[13px] leading-snug text-ink-2">The program was not saved yet. Pick the exact catalogue exercise for each item, keep the name as typed, or describe it as a custom exercise.</p>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {pending.map((p) => {
          const day = dayName(p);
          const variantIssue = p.item.field === 'variant';
          return (
            <li key={p.id} className="py-3">
              <p className="text-[14px] font-semibold text-ink">
                {p.item.exercise_name}
                {p.item.variant_name ? <span className="font-medium text-ink-2"> · {p.item.variant_name}</span> : null}
              </p>
              <p className="text-[12px] text-ink-3">{[day, (p.item.reason && UNRESOLVED_REASON[p.item.reason]) ?? 'No exact match'].filter(Boolean).join(' · ')}</p>
              {p.item.candidates.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={`Matches for ${p.item.exercise_name}`}>
                  {p.item.candidates.map((c) => (
                    <button key={`${c.exercise_id}-${c.variant_id ?? ''}`} type="button" className="pill" data-tone="quiet" onClick={() => onPick(p, c)}>
                      {c.exercise_name}
                      {c.variant_name && c.variant_name.toLowerCase() !== c.exercise_name.toLowerCase() ? ` · ${c.variant_name}` : ''}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mt-1.5 text-[12.5px] text-ink-3">The catalogue has no suggestion for this one.</p>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => onKeep(p)}>
                  {variantIssue ? 'Use the standard exercise' : 'Keep as typed'}
                </button>
                {!variantIssue ? (
                  <button type="button" className="btn btn-quiet btn-sm" aria-expanded={customFor === p.id} onClick={() => setCustomFor(customFor === p.id ? null : p.id)}>
                    Custom exercise…
                  </button>
                ) : null}
              </div>
              {customFor === p.id ? <CustomAnatomyForm name={p.item.exercise_name} onCancel={() => setCustomFor(null)} onUse={(anatomy) => onCustom(p, anatomy)} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function CustomAnatomyForm({ name, onUse, onCancel }: { name: string; onUse: (anatomy: CustomAnatomy) => void; onCancel: () => void }) {
  const [muscle, setMuscle] = useState('chest');
  const [equipment, setEquipment] = useState('');
  const [mode, setMode] = useState<LoadMode>('external');
  return (
    <div className="rise mt-2 border-l-2 border-line pl-3">
      <p className="text-[12.5px] text-ink-2">
        “{name}” is created as your own exercise when the program saves.
      </p>
      <div className="mt-2 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2">
        <label className="block">
          <span className="label">Primary muscle</span>
          <select className="input min-h-[44px]" value={muscle} onChange={(e) => setMuscle(e.target.value)}>
            {CUSTOM_MUSCLES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Equipment</span>
          <select
            className="input min-h-[44px]"
            value={equipment}
            onChange={(e) => {
              const next = e.target.value;
              setEquipment(next);
              if (BODYWEIGHT_EQUIPMENT.includes(next) && mode === 'external') setMode('bodyweight_only');
              else if (next && !BODYWEIGHT_EQUIPMENT.includes(next) && mode === 'bodyweight_only') setMode('external');
            }}
          >
            {CUSTOM_EQUIPMENT.map(([v, l]) => (
              <option key={v || 'none'} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2.5">
        <span className="label">Load mode</span>
        <div role="radiogroup" aria-label="Load mode" className="flex flex-wrap gap-1.5">
          {LOAD_MODES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} data-on={mode === m.value} data-tone="quiet" className="pill" onClick={() => setMode(m.value)} title={LOAD_MODE_LABEL[m.value]}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" onClick={() => onUse({ primary_muscle: muscle, equipment: equipment ? [equipment] : [], movement_pattern: 'other', load_mode: mode })}>
          Use as a custom exercise
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── exercise picker + custom create

function ExerciseAdder({ unit, onAdd }: { unit: LoadUnit; onAdd: (e: EditExercise) => void }) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<string | null>(null);
  const q = useDebounced(query.trim(), 180);
  const results = useApi(q.length >= 2 ? `program-ex:${q}` : null, (signal) => api.exercises.search(q, signal));
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (r: ExerciseSearchResult) => {
    onAdd(newExercise({ id: r.exercise_id, name: r.name, muscles: r.primary_muscles, load_mode: r.default_load_mode, variants: r.variants ?? [] }, unit));
    setQuery('');
    inputRef.current?.focus();
  };

  if (creating !== null) {
    return (
      <CreateCustomExercise
        unit={unit}
        initialName={creating}
        onCancel={() => setCreating(null)}
        onCreated={(e) => {
          setCreating(null);
          setQuery('');
          onAdd(e);
        }}
      />
    );
  }

  return (
    <div>
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
        <input ref={inputRef} className="input !h-12 !pl-10 text-[16px] sm:text-[14px]" placeholder="Add exercise: search bench, squat, row…" aria-label="Search exercises to add" value={query} onChange={(e) => setQuery(e.target.value)} />
        {query ? (
          <button type="button" className="btn btn-quiet btn-icon btn-sm absolute right-0.5 top-1/2 -translate-y-1/2" aria-label="Clear search" onClick={() => setQuery('')}>
            <X size={14} />
          </button>
        ) : null}
      </div>
      {q.length >= 2 ? (
        <div className="mt-1.5 max-h-[260px] overflow-y-auto border-b border-line" aria-live="polite">
          {results.initial || (results.loading && !results.data) ? <p className="px-1 py-2.5 text-[13px] text-ink-3">Searching…</p> : null}
          {results.error && !results.data ? <LoadError error={results.error} what="exercises" onRetry={results.reload} compact /> : null}
          {results.data && results.data.length === 0 && !results.loading ? <p className="px-1 py-2.5 text-[13px] text-ink-3">No exercise matches “{q}”.</p> : null}
          <ul className="divide-y divide-line">
            {(results.data ?? []).slice(0, 12).map((r) => (
              <li key={r.exercise_id}>
                <button type="button" className="flex min-h-[44px] w-full items-center justify-between gap-3 px-1 py-2 text-left hover:bg-surface/60" onClick={() => add(r)}>
                  <span className="min-w-0">
                    <span className="block truncate text-[14px] font-semibold">{r.name}</span>
                    <span className="block truncate text-[11.5px] text-ink-3">{[...(r.primary_muscles ?? []), ...(r.equipment ?? [])].map((x) => x.replace(/_/g, ' ')).join(' · ') || LOAD_MODE_LABEL[r.default_load_mode]}</span>
                  </span>
                  <Plus size={15} className="shrink-0 text-ink-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <button type="button" className="btn btn-quiet btn-sm mt-1 !px-1.5" onClick={() => setCreating(query.trim())}>
        <Plus size={13} aria-hidden /> {q.length >= 2 ? `Create “${q}” as a custom exercise` : 'Create custom exercise'}
      </button>
    </div>
  );
}

const LOAD_MODES: { value: LoadMode; label: string }[] = [
  { value: 'external', label: 'Weighted' },
  { value: 'bodyweight_only', label: 'Bodyweight' },
  { value: 'weighted_bodyweight', label: 'BW + Added' },
  { value: 'assisted_bodyweight', label: 'Assisted' },
];

function CreateCustomExercise({ unit, initialName, onCreated, onCancel }: { unit: LoadUnit; initialName: string; onCreated: (e: EditExercise) => void; onCancel: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(initialName ? titleCase(initialName) : '');
  const [muscle, setMuscle] = useState('chest');
  const [equipment, setEquipment] = useState('');
  const [mode, setMode] = useState<LoadMode>('external');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = name.trim().length >= 2 && name.trim().length <= 120;

  const create = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.exercises.create({ name: name.trim(), primary_muscle: muscle, load_mode: mode, ...(equipment ? { equipment } : {}) });
      const ex = res.exercise;
      const lm = LOAD_MODES.find((m) => m.value === ex.load_mode)?.value ?? mode;
      toast.push({ title: `${ex.name} created`, detail: 'Custom exercise · added to this day', tone: 'ok' });
      notifyDataChanged();
      onCreated(newExercise({ id: ex.id, name: ex.name, muscles: [ex.primary_muscle || muscle], load_mode: lm, variants: [] }, unit));
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="animate-enter border-l-2 border-line-strong pl-3"
      aria-label="Create a custom exercise"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow">Custom exercise</p>
        <IconBtn label="Cancel creating an exercise" onClick={onCancel}>
          <X size={15} />
        </IconBtn>
      </div>
      <label className="mt-1 block">
        <span className="label">Name</span>
        <input className="input min-h-[44px]" value={name} maxLength={120} placeholder="e.g. Landmine press" autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="mt-2.5 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2">
        <label className="block">
          <span className="label">Primary muscle</span>
          <select className="input min-h-[44px]" value={muscle} onChange={(e) => setMuscle(e.target.value)}>
            {CUSTOM_MUSCLES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Equipment</span>
          <select
            className="input min-h-[44px]"
            value={equipment}
            onChange={(e) => {
              const next = e.target.value;
              setEquipment(next);
              if (BODYWEIGHT_EQUIPMENT.includes(next) && mode === 'external') setMode('bodyweight_only');
              else if (next && !BODYWEIGHT_EQUIPMENT.includes(next) && mode === 'bodyweight_only') setMode('external');
            }}
          >
            {CUSTOM_EQUIPMENT.map(([v, l]) => (
              <option key={v || 'none'} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2.5">
        <span className="label">Load mode</span>
        <div role="radiogroup" aria-label="Load mode" className="flex gap-1.5 overflow-x-auto pb-0.5">
          {LOAD_MODES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} data-on={mode === m.value} data-tone="quiet" className="pill shrink-0" onClick={() => setMode(m.value)} title={LOAD_MODE_LABEL[m.value]}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" className="btn btn-sm tactile" disabled={!valid || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Create &amp; add
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
