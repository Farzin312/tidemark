'use client';

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronUp, Copy, Loader2, Minus, Plus, Search, Trash2, X } from 'lucide-react';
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
import { titleCase, uuid } from '../../lib/client/format';
import { useApi, useDebounced } from '../../lib/client/hooks';
import {
  BODYWEIGHT_EQUIPMENT,
  CUSTOM_EQUIPMENT,
  CUSTOM_MUSCLES,
  DRIFT_LABEL,
  plannedExercisesOf,
  plannedName,
  plannedTitle,
  prescriptionText,
  SCHEDULE_LABEL,
  WEEKDAYS,
} from '../../lib/client/programs';
import { LOAD_MODE_LABEL } from '../../lib/client/training-math';
import { useToast } from '../ui/Toast';
import { cx, Field, InlineError, LoadError, Sheet } from '../ui/kit';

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
  days: { name: string; focus: string | null; day_offset: number | null; estimated_duration_min: number | null; planned_exercises: unknown[] }[];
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
      .map((d) => ({ name: d.name, focus: d.focus ?? null, day_offset: d.day_offset ?? null, estimated_duration_min: d.estimated_duration_min ?? null, planned_exercises: d.planned_exercises })),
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
    days: p.days.map((d) => ({ name: d.name, focus: d.focus, day_offset: d.day_offset, estimated_duration_min: d.estimated_duration_min, planned_exercises: d.planned_exercises })),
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
  /** Comma-separated fallbacks as typed; split on save. */
  alternatives: string;
}

const MAX_ALTERNATIVES = 5;
const splitAlternatives = (text: string) =>
  text
    .split(',')
    .map((a) => a.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, MAX_ALTERNATIVES);

interface EditDay {
  key: string;
  name: string;
  focus: string;
  day_offset: number | null;
  estimated_duration_min: number | null;
  exercises: EditExercise[];
}

const MAX_DAYS = 28;
const MAX_EXERCISES = 30;
const MAX_SPAN = 56;
const RIR_OPTIONS = [null, 0, 1, 2, 3, 4] as const;
const REST_OPTIONS = [null, 60, 90, 120, 180] as const;
const SUPERSETS = [null, 'A', 'B', 'C'] as const;
const SCHEDULES: ScheduleMode[] = ['rotating_cycle', 'weekly_fixed', 'unscheduled'];
const DRIFTS: DriftPolicy[] = ['sequence_preserving', 'calendar_locked', 'catch_up_window'];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const intOf = (text: string, fallback: number) => {
  const n = Number(text.replace(/[^\d]/g, ''));
  return text.trim() === '' || !Number.isFinite(n) ? fallback : n;
};

function toEditExercise(p: PlannedExerciseDto): EditExercise {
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
    alternatives: (p.alternatives ?? []).join(', '),
  };
}

function toEditDays(seed: ProgramSeed): EditDay[] {
  const days = seed.days.length > 0 ? seed.days : FRESH.days;
  return days.map((d) => ({
    key: uuid(),
    name: d.name,
    focus: d.focus ?? '',
    day_offset: d.day_offset,
    estimated_duration_min: d.estimated_duration_min,
    exercises: plannedExercisesOf(d.planned_exercises).map(toEditExercise),
  }));
}

function toPlanned(e: EditExercise): PlannedExerciseDto {
  return {
    ...(e.exercise_id ? { exercise_id: e.exercise_id } : {}),
    ...(e.exercise_slug ? { exercise_slug: e.exercise_slug } : {}),
    exercise_name: e.exercise_name,
    ...(e.primary_muscles.length > 0 ? { primary_muscles: e.primary_muscles } : {}),
    variant_id: e.variant_id,
    ...(e.variant_id && e.variant_name ? { variant_name: e.variant_name } : {}),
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
    ...(splitAlternatives(e.alternatives).length > 0 ? { alternatives: splitAlternatives(e.alternatives) } : {}),
  };
}

function newExercise(base: { id?: string; name: string; muscles?: string[]; load_mode?: LoadMode; variants?: ExerciseVariant[] }): EditExercise {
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
    alternatives: '',
  };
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
  const base = seed ?? FRESH;
  const isEdit = mode === 'edit' && Boolean(base.id);
  const [name, setName] = useState(mode === 'preset' && seed?.id ? `${base.name} (copy)` : base.name);
  const [description, setDescription] = useState(base.description ?? '');
  const [schedule, setSchedule] = useState<ScheduleMode>(base.schedule_mode);
  const [span, setSpan] = useState(base.schedule_mode === 'weekly_fixed' ? 7 : clamp(base.cycle_span_days, 1, MAX_SPAN));
  const [drift, setDrift] = useState<DriftPolicy>(base.drift_policy);
  const [catchUp, setCatchUp] = useState(clamp(base.catch_up_window_days ?? 2, 1, 7));
  const [activate, setActivate] = useState(true);
  const [days, setDays] = useState<EditDay[]>(() => toEditDays(base));
  const [activeKey, setActiveKey] = useState<string>(() => days[0]?.key ?? '');
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tried, setTried] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);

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
      setDays((list) => list.slice(0, 7).map((d, i) => ({ ...d, day_offset: d.day_offset != null && d.day_offset <= 6 ? d.day_offset : (offsets[i] ?? 0) })));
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
    const fresh: EditDay = { key: uuid(), name: `Day ${days.length + 1}`, focus: '', day_offset: freeOffset, estimated_duration_min: null, exercises: [] };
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
    }));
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
      setError(cause);
    } finally {
      setBusy(false);
    }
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
      <div className="flex items-center gap-2">
        {!isEdit ? (
          <label className="flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 pr-1 text-[12.5px] text-ink-2">
            <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
            Make active
          </label>
        ) : null}
        <button type="button" className="btn btn-quiet min-h-[44px] shrink-0" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary tactile min-h-[44px] flex-1" disabled={busy || (tried && !valid)} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : null} {isEdit ? 'Save changes' : mode === 'preset' ? 'Save my copy' : 'Save program'}
        </button>
      </div>
    </div>
  );

  return (
    <Sheet open onClose={onClose} eyebrow="Programs" title={title} width={720} footer={footer}>
      <div className="space-y-6">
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
                <button key={s} type="button" role="radio" aria-checked={schedule === s} data-on={schedule === s} className="pill min-h-[44px] shrink-0 sm:min-h-[36px]" onClick={() => changeSchedule(s)}>
                  {SCHEDULE_LABEL[s]}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 min-[460px]:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <span className="label">Progression</span>
              <div role="radiogroup" aria-label="Drift policy" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
                {DRIFTS.map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={drift === p} data-on={drift === p} className="pill min-h-[44px] shrink-0 sm:min-h-[36px]" onClick={() => setDrift(p)}>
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
          <div ref={stripRef} role="tablist" aria-label="Program days" className="-mx-5 mt-2 flex gap-1.5 overflow-x-auto px-5 pb-1 sm:-mx-7 sm:px-7" onKeyDown={onStripKey}>
            {days.map((d, i) => (
              <button
                key={d.key}
                type="button"
                role="tab"
                data-day={d.key}
                aria-selected={d.key === day?.key}
                tabIndex={d.key === day?.key ? 0 : -1}
                data-on={d.key === day?.key}
                className="pill min-h-[44px] shrink-0 sm:min-h-[36px]"
                onClick={() => setActiveKey(d.key)}
              >
                <span className="num opacity-60">{schedule === 'weekly_fixed' && d.day_offset != null ? WEEKDAYS[d.day_offset] : `${i + 1}.`}</span> {d.name.trim() || `Day ${i + 1}`}
                {d.exercises.length > 0 ? <span className="num text-[10.5px] opacity-60">{d.exercises.length}</span> : null}
              </button>
            ))}
            <button type="button" className="pill min-h-[44px] shrink-0 border-dashed sm:min-h-[36px]" disabled={days.length >= maxDays} onClick={addDay}>
              <Plus size={13} aria-hidden /> Add day
            </button>
          </div>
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
                          className={cx('pill min-h-[44px] min-w-[44px] shrink-0 justify-center !px-2 sm:min-h-[36px]', takenBy && 'opacity-40')}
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
            </div>

            <ExerciseList
              day={day}
              openRow={openRow}
              onToggleRow={(k) => setOpenRow((cur) => (cur === k ? null : k))}
              onPatch={(exKey, change) => patchExercise(day.key, exKey, change)}
              onMove={(from, to) => patchDay(day.key, { exercises: move(day.exercises, from, to) })}
              onRemove={(exKey) => patchDay(day.key, { exercises: day.exercises.filter((e) => e.key !== exKey) })}
            />

            {day.exercises.length < MAX_EXERCISES ? (
              <ExerciseAdder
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
    <button type="button" className="btn btn-quiet btn-icon btn-sm !h-11 !min-h-[44px] !w-11 sm:!h-9 sm:!min-h-[36px] sm:!w-9" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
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
        {hint ? <span className="ml-1 font-normal normal-case tracking-normal text-ink-3">· {hint}</span> : null}
      </span>
      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-icon btn-sm !h-11 !min-h-[44px] !w-11 sm:!h-9 sm:!min-h-[36px] sm:!w-9" aria-label={`Decrease ${label.toLowerCase()}`} disabled={value != null && value <= min} onClick={() => bump(-step)}>
          <Minus size={14} />
        </button>
        <input
          className="input input-sm input-num !h-11 w-[64px] text-center sm:!h-9"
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
        <button type="button" className="btn btn-icon btn-sm !h-11 !min-h-[44px] !w-11 sm:!h-9 sm:!min-h-[36px] sm:!w-9" aria-label={`Increase ${label.toLowerCase()}`} disabled={value != null && value >= max} onClick={() => bump(step)}>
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
          <button key={String(o)} type="button" role="radio" aria-checked={value === o} data-on={value === o} className="pill num min-h-[44px] min-w-[44px] shrink-0 justify-center !px-2.5 sm:min-h-[34px]" onClick={() => onChange(o)}>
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
  openRow,
  onToggleRow,
  onPatch,
  onMove,
  onRemove,
}: {
  day: EditDay;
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
              <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
              <button type="button" className="flex min-h-[44px] min-w-0 flex-1 flex-col items-start justify-center rounded-md px-1 text-left hover:bg-surface/60" aria-expanded={open} onClick={() => onToggleRow(e.key)}>
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  {e.superset_group ? <span className="chip chip-accent num !h-5 shrink-0 !px-1.5 !text-[10.5px]">{e.superset_group}</span> : null}
                  <span className="truncate text-[14px] font-semibold">{plannedTitle(toPlanned(e))}</span>
                  {muscle ? <span className="chip hidden shrink-0 !h-5 !text-[10.5px] min-[420px]:inline-flex">{titleCase(muscle)}</span> : null}
                </span>
                <span className="num truncate text-[12px] text-ink-3">{prescriptionText(toPlanned(e))}</span>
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
    <div className="animate-enter mt-2 space-y-3 border-l-2 border-accent/60 pb-1 pl-3 sm:ml-6">
      {variants.length > 0 || (e.variant_id && e.variant_name) ? (
        <div className="min-w-0">
          <span className="label">Variant</span>
          <div role="radiogroup" aria-label="Variant" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5">
            <button type="button" role="radio" aria-checked={e.variant_id === null} data-on={e.variant_id === null} className="pill min-h-[44px] shrink-0 sm:min-h-[34px]" onClick={() => pickVariant(null)}>
              Standard
            </button>
            {variants.map((v) => (
              <button
                key={v.variant_id}
                type="button"
                role="radio"
                aria-checked={e.variant_id === v.variant_id}
                data-on={e.variant_id === v.variant_id}
                className="pill min-h-[44px] shrink-0 sm:min-h-[34px]"
                title={v.load_mode_override ? `Load: ${LOAD_MODE_LABEL[v.load_mode_override]}` : undefined}
                onClick={() => pickVariant(v)}
              >
                {v.name}
              </button>
            ))}
            {e.variant_id && e.variant_name && !variants.some((v) => v.variant_id === e.variant_id) ? (
              <button type="button" role="radio" aria-checked data-on className="pill min-h-[44px] shrink-0 sm:min-h-[34px]">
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
            <button key={m.value} type="button" role="radio" aria-checked={e.load_mode === m.value} data-on={e.load_mode === m.value} className="pill min-h-[44px] shrink-0 sm:min-h-[34px]" onClick={() => onPatch({ load_mode: m.value })}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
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
          <input className="input min-h-[44px] sm:min-h-[36px]" value={e.notes} maxLength={200} placeholder="Pause at the bottom, elbows tucked…" onChange={(ev) => onPatch({ notes: ev.target.value })} />
        </label>
      </div>
      <div className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-[140px_minmax(0,1fr)]">
        <label className="block min-w-0">
          <span className="label">Tempo</span>
          <input className="input input-num min-h-[44px] sm:min-h-[36px]" value={e.tempo} maxLength={24} placeholder="e.g. 3-1-1-0" onChange={(ev) => onPatch({ tempo: ev.target.value })} />
        </label>
        <label className="block min-w-0">
          <span className="label">
            Alternatives <span className="ml-1 font-normal normal-case tracking-normal text-ink-3">· comma-separated fallbacks, up to {MAX_ALTERNATIVES}</span>
          </span>
          <input className="input min-h-[44px] sm:min-h-[36px]" value={e.alternatives} maxLength={600} placeholder="Lat pulldown, Assisted pull-up" onChange={(ev) => onPatch({ alternatives: ev.target.value })} />
        </label>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── exercise picker + custom create

function ExerciseAdder({ onAdd }: { onAdd: (e: EditExercise) => void }) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<string | null>(null);
  const q = useDebounced(query.trim(), 180);
  const results = useApi(q.length >= 2 ? `program-ex:${q}` : null, (signal) => api.exercises.search(q, signal));
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (r: ExerciseSearchResult) => {
    onAdd(newExercise({ id: r.exercise_id, name: r.name, muscles: r.primary_muscles, load_mode: r.default_load_mode, variants: r.variants ?? [] }));
    setQuery('');
    inputRef.current?.focus();
  };

  if (creating !== null) {
    return (
      <CreateCustomExercise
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
        <input ref={inputRef} className="input !h-12 !pl-10" placeholder="Add exercise — search bench, squat, row…" aria-label="Search exercises to add" value={query} onChange={(e) => setQuery(e.target.value)} />
        {query ? (
          <button type="button" className="btn btn-quiet btn-icon btn-sm absolute right-1 top-1/2 !h-10 !min-h-[40px] !w-10 -translate-y-1/2" aria-label="Clear search" onClick={() => setQuery('')}>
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
                  <Plus size={15} className="shrink-0 text-accent" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <button type="button" className="btn btn-quiet btn-sm mt-1 min-h-[44px] !px-1.5 sm:min-h-[34px]" onClick={() => setCreating(query.trim())}>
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

function CreateCustomExercise({ initialName, onCreated, onCancel }: { initialName: string; onCreated: (e: EditExercise) => void; onCancel: () => void }) {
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
      onCreated(newExercise({ id: ex.id, name: ex.name, muscles: [ex.primary_muscle || muscle], load_mode: lm, variants: [] }));
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="animate-enter border-l-2 border-accent pl-3"
      aria-label="Create a custom exercise"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow !text-accent">Custom exercise</p>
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
            <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} data-on={mode === m.value} className="pill min-h-[44px] shrink-0 sm:min-h-[34px]" onClick={() => setMode(m.value)} title={LOAD_MODE_LABEL[m.value]}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary btn-sm tactile min-h-[44px] sm:min-h-[38px]" disabled={!valid || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Create &amp; add
        </button>
        <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[38px]" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
