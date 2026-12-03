'use client';

import { ArrowLeft, ArrowRight, Bookmark, Calendar, CalendarClock, Check, CheckSquare, ChevronDown, ChevronRight, Copy, LayoutList, Loader2, Pencil, Play, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { useId, useMemo, useState, type CSSProperties } from 'react';
import type { LoadMode, SetType, WorkoutSessionDto, WorkoutSessionPatchInput } from '@cadence/contracts';
import { api, notifyDataChanged, type ExerciseSearchResult, type PlannedExerciseDto, type SetInput, type SetUpdateInput, type TrainingOverviewDto } from '../../lib/client/api';
import { addDays, daysBetween, fmtDate, fmtDuration, fmtTrim, localDate, splitWorkoutTitle, titleCase, toNumber, uuid } from '../../lib/client/format';
import { extent, linear, linePath } from '../../lib/client/geometry';
import { useApi } from '../../lib/client/hooks';
import { groupForKey, groupsForExercise, MUSCLE_LABEL, MUSCLES, muscleLoad, type Muscle } from '../../lib/client/muscles';
import { alternativesText, CUSTOM_EQUIPMENT, DRIFT_LABEL, LOAD_MODES, plannedName, plannedTitle, prescriptionExtras, SCHEDULE_LABEL, setsRepsText } from '../../lib/client/programs';
import { displayToKg, formatVolume, kgToDisplay, loadIncrements, loadValue, useUnits, type Units } from '../../lib/client/units';
import { pathLength, ScrubChart, useContainerWidth } from '../charts/Scrub';
import { useCoach } from '../coach/CoachProvider';
import { IconBarbell, IconCoach, IconTrophyCrest, PR_LABEL, PrMedal, type PrFlagKind } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { Card, ConfirmDialog, cx, EmptyState, InlineError, LoadError, Meter, Sheet, Skeleton, SkeletonRows } from '../ui/kit';
import { AdherenceSummary } from './Adherence';
import { CycleWheel } from './CycleWheel';
import { kgText, MODES, SET_TYPES, setLoadText, setLoadValue, setQuantityText } from './live';
import { MUSCLE_TIER_LABEL, muscleHeatTier, MuscleMap } from './MuscleMap';
import { planBadges, readPlan } from './plan';
import { ProgramBuilder, seedFromTemplate } from './ProgramBuilder';
import { SaveTemplateInline, useSavedTemplates, type SavedTemplateRef } from './SessionRecap';

/** A day's planned exercises with their flexibility fields, read defensively (server rows, legacy shapes, bare slugs). */
export function plannedOf(day: { planned_exercises: unknown[] }): PlannedExerciseDto[] {
  return readPlan(day.planned_exercises);
}

export function sessionStartDetail(session: WorkoutSessionDto): string {
  if (readPlan(session.plan).length > 0) return 'Your plan is loaded. Log the first set when you are ready.';
  if (session.blocks.length > 0) return 'Your exercises are loaded.';
  return 'Add an exercise to log your first set.';
}

/** Day-level deload flag, tolerant of older servers that never send it. */
export function isDeloadDay(day: object | null | undefined): boolean {
  return day !== null && day !== undefined && (day as { is_deload?: unknown }).is_deload === true;
}

/** A personal-record value in the lifter's load unit (records are stored in kilograms; rep records stay reps). */
function prDisplay(value: number, unit: string, units: Units): { value: number; unit: string } {
  return unit === 'kg' ? { value: kgToDisplay(value, units.load_unit), unit: units.load_unit } : { value, unit };
}

/**
 * The prescription table for one program day: `Pull-Up · Weighted Pull-Up`, `4 × 6–8 · RIR 2 · tempo 3-1-1-0 · 180s rest`,
 * notes, fallbacks (`Alt: …`), superset badges and the `Optional` / `Unilateral` / `Deload` flags.
 */
export function PlannedExerciseList({ planned, dense = false, dayDeload = false }: { planned: PlannedExerciseDto[]; dense?: boolean; dayDeload?: boolean }) {
  if (planned.length === 0) return <p className="text-[13px] text-ink-3">No planned exercises. Log freely.</p>;
  return (
    <ol className="divide-y divide-line">
      {planned.map((p, i) => {
        const extras = prescriptionExtras(p);
        const alt = alternativesText(p);
        const muscle = p.primary_muscles?.[0];
        const badges = planBadges(p, dayDeload);
        return (
          <li key={`${p.exercise_id ?? p.exercise_slug ?? p.exercise_name ?? 'x'}-${i}`} className={cx('grid grid-cols-[22px_minmax(0,1fr)_auto] items-baseline gap-x-2', dense ? 'py-1.5' : 'py-2')}>
            <span className="num text-[11.5px] text-ink-3">{i + 1}.</span>
            <span className="min-w-0">
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                {p.superset_group ? (
                  <span className="chip chip-accent num !h-[18px] shrink-0 !px-1.5 !text-[10px]" title={`Superset ${p.superset_group}`}>
                    {p.superset_group}
                  </span>
                ) : null}
                <span className={cx('min-w-0 truncate font-medium text-ink', dense ? 'text-[13.5px]' : 'text-[14px]')}>{plannedTitle(p)}</span>
                {muscle && !dense ? <span className="hidden truncate text-[11px] text-ink-3 sm:inline"> · {titleCase(muscle)}</span> : null}
                {badges.map((b) => (
                  <span key={b.key} className={cx('chip !h-[18px] shrink-0 !px-1.5 !text-[10px]', b.key === 'deload' && 'chip-attn')} title={b.tip}>
                    {b.label}
                  </span>
                ))}
              </span>
              {p.notes ? <span className="block truncate text-[11.5px] text-ink-3">{p.notes}</span> : null}
              {alt ? <span className="block truncate text-[11.5px] text-ink-3">{alt}</span> : null}
            </span>
            <span className="text-right">
              <span className="sr-only">: </span>
              <span className="num block text-[13.5px] text-ink">{setsRepsText(p)}</span>
              {extras ? (
                <>
                  <span className="sr-only"> · </span>
                  <span className="num block text-[11px] text-ink-3">{extras}</span>
                </>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// ─────────────────────────────────────────────────────────────── skip · defer · back

type TemplateRef = NonNullable<TrainingOverviewDto['template']>;

/**
 * Manual schedule moves, kept distinct. **Skip** drops the next session and moves the rotation on; **Back**
 * repeats the previous one; **Defer** keeps the same session next and only moves its date (by days, or by
 * re-anchoring the cycle to a date).
 */
export function ScheduleControls({ template, suggestedDate, className }: { template: TemplateRef; suggestedDate?: string | null; className?: string }) {
  const toast = useToast();
  const panelId = useId();
  const today = localDate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [anchor, setAnchor] = useState('');
  const weekly = template.schedule_mode === 'weekly_fixed';
  const steps = weekly ? [7, 14] : [1, 2, 3, 7];
  const stepLabel = (days: number) => (days % 7 === 0 ? `+${days / 7} week${days === 7 ? '' : 's'}` : `+${days} day${days === 1 ? '' : 's'}`);

  const act = async (key: string, patch: Parameters<typeof api.templates.update>[1], title: string, failed: string) => {
    setBusy(key);
    try {
      await api.templates.update(template.id, patch);
      notifyDataChanged();
      toast.push({ title, tone: 'ok' });
      setOpen(false);
    } catch (error) {
      toast.fail(failed, error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Move the schedule">
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} title="Repeat the previous session" onClick={() => void act('prev', { advance: 'previous' }, 'Moved back one session', 'The rotation was not changed')}>
          {busy === 'prev' ? <Loader2 size={14} className="animate-spin" /> : <ArrowLeft size={14} aria-hidden />} Back one
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} title="Skip this session without logging it. The rotation moves on." onClick={() => void act('next', { advance: 'next' }, 'Skipped ahead one session', 'The rotation was not changed')}>
          Skip one {busy === 'next' ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} aria-hidden />}
        </button>
        <button type="button" className="btn btn-quiet btn-sm" aria-expanded={open} aria-controls={panelId} title="Keep this session next and move its date later" onClick={() => setOpen(!open)}>
          <CalendarClock size={14} aria-hidden /> Defer <ChevronDown size={14} className={cx('transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
      </div>
      {open ? (
        <div id={panelId} className="rise mt-2 border-l-2 border-line pl-3">
          <p className="text-[12.5px] leading-snug text-ink-2">
            Defer keeps this session next and moves its date later. Skip drops it instead.
            {suggestedDate ? ` Currently due ${fmtDate(suggestedDate, { weekday: true })}.` : ''}
            {weekly ? ' A weekly schedule moves in whole weeks.' : ''}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Defer by">
            {steps.map((days) => (
              <button
                key={days}
                type="button"
                className="pill num"
                data-tone="quiet"
                disabled={busy !== null}
                onClick={() => void act(`defer:${days}`, { defer: { defer_days: days } }, `Deferred ${days % 7 === 0 ? `${days / 7} week${days === 7 ? '' : 's'}` : `${days} day${days === 1 ? '' : 's'}`}`, 'Nothing was deferred')}
              >
                {busy === `defer:${days}` ? <Loader2 size={13} className="animate-spin" /> : null} {stepLabel(days)}
              </button>
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="label">Or re-anchor the cycle to a date</span>
              <input type="date" className="input input-sm !w-[170px] text-[16px]" min={addDays(today, 1)} value={anchor} onChange={(e) => setAnchor(e.target.value)} />
            </label>
            <button type="button" className="btn btn-sm" disabled={busy !== null || !anchor} onClick={() => void act('anchor', { defer: { anchor_date: anchor } }, `Cycle re-anchored to ${fmtDate(anchor)}`, 'Nothing was deferred')}>
              {busy === 'anchor' ? <Loader2 size={14} className="animate-spin" /> : null} Apply
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── start

/** A program day's display title: the schedule prefix is dropped (`Week 1 Wednesday · Upper A` → `Upper A`), falling back to the raw name. */
function dayTitle(raw: string): string {
  return splitWorkoutTitle(raw).title || raw.trim();
}

/** `Week 1 Wednesday` → `Week 1 Wed`, so a split-day card's schedule line stays on one row. */
function shortSchedule(schedule: string): string {
  return schedule.replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday|s|rs)\b/gi, '$1');
}

/** Sum of the planned working sets for a day (0 when the plan leaves sets open). */
function plannedSetCount(planned: readonly PlannedExerciseDto[]): number {
  return planned.reduce((sum, p) => sum + (Number.isFinite(p.sets) && p.sets > 0 ? p.sets : 0), 0);
}

export function StartCard({
  overview,
  onStarted,
  onBrowsePrograms,
}: {
  overview: TrainingOverviewDto;
  onStarted: (sessionId: string) => void;
  /** Opens the Programs tab; offered when no program is running. */
  onBrowsePrograms?: () => void;
}) {
  const toast = useToast();
  const units = useUnits();
  const planId = useId();
  const steps = loadIncrements(units.load_unit);
  const today = localDate();
  const [workoutDate, setWorkoutDate] = useState(today);
  const [busy, setBusy] = useState<string | null>(null);
  /** Progressive overload on a clone, in the lifter's load unit (0 = same loads). */
  const [overload, setOverload] = useState<number | null>(null);
  /** The split day whose exercises fill "On the plan"; null follows the next planned day. */
  const [previewDayId, setPreviewDayId] = useState<string | null>(null);
  const next = overview.next_planned;
  const day = overview.template?.days.find((d) => d.id === next?.template_day_id) ?? null;
  const dayDeload = isDeloadDay(day);
  const lastDone = overview.recent_sessions.find((s) => s.status === 'completed') ?? null;
  const isBackdated = workoutDate !== today;
  const saved = useSavedTemplates(overview);
  const splitDays = [...(overview.template?.days ?? [])].sort((a, b) => a.cycle_position - b.cycle_position);
  const savedInput = (t: SavedTemplateRef): Parameters<typeof api.workouts.start>[0] | null =>
    t.template_day_id ? { template_day_id: t.template_day_id } : t.source_session_id ? { clone_session_id: t.source_session_id } : null;
  const bump = overload ?? steps.small;

  const parsed = next ? splitWorkoutTitle(next.day_name) : null;
  const nextTitle = next ? parsed?.title || next.day_name : null;
  const totalPlannedSets = plannedSetCount(day ? plannedOf(day) : []);

  const defaultDayId = next?.template_day_id ?? splitDays[0]?.id ?? null;
  const previewId = previewDayId !== null && splitDays.some((d) => d.id === previewDayId) ? previewDayId : defaultDayId;
  const previewDay = splitDays.find((d) => d.id === previewId) ?? null;
  const previewPlanned = previewDay ? plannedOf(previewDay) : [];
  const previewSets = plannedSetCount(previewPlanned);
  const previewIsNext = previewDay !== null && previewDay.id === next?.template_day_id;
  const previewTitle = previewDay ? dayTitle(previewDay.name) : null;
  const previewDeload = isDeloadDay(previewDay);

  const start = async (key: string, input: Parameters<typeof api.workouts.start>[0], title: string) => {
    setBusy(key);
    try {
      const payload: Parameters<typeof api.workouts.start>[0] = isBackdated ? { ...input, started_at: `${workoutDate}T12:00:00.000Z` } : input;
      const res = await api.workouts.start(payload);
      notifyDataChanged();
      const detail = sessionStartDetail(res.session);
      toast.push({ title, detail: isBackdated ? `Backdated to ${fmtDate(workoutDate)}. ${detail}` : detail, tone: 'ok' });
      onStarted(res.session.id);
    } catch (error) {
      toast.fail("Couldn't start the session", error);
    } finally {
      setBusy(null);
    }
  };

  if (!units.ready) return <Skeleton className="h-[300px] w-full rounded-2xl" />;

  const meta: { key: string; node: React.ReactNode }[] = next
    ? [
        ...(next.focus?.trim() ? [{ key: 'focus', node: next.focus.trim() }] : []),
        {
          key: 'exercises',
          node: (
            <>
              <span className="num">{next.planned_exercise_count}</span> exercise{next.planned_exercise_count === 1 ? '' : 's'}
            </>
          ),
        },
        ...(totalPlannedSets > 0
          ? [
              {
                key: 'sets',
                node: (
                  <>
                    <span className="num">{totalPlannedSets}</span> set{totalPlannedSets === 1 ? '' : 's'}
                  </>
                ),
              },
            ]
          : []),
        ...(next.estimated_duration_min ? [{ key: 'min', node: <span className="num">~{next.estimated_duration_min} min</span> }] : []),
        ...(next.suggested_date && next.suggested_date !== today ? [{ key: 'due', node: <>Due {fmtDate(next.suggested_date, { weekday: true })}</> }] : []),
      ]
    : [];

  return (
    <section className="@container/start border-y border-line text-ink" aria-label="Start a session">
      <div className="grid gap-y-5 py-5 @3xl/start:grid-cols-12 @3xl/start:gap-x-7">
        <div className="min-w-0 @3xl/start:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
              <IconBarbell size={18} tone="accent" />
              <p className="eyebrow">{next ? `Next up · Cycle ${next.cycle_number} · Session ${next.cycle_position}/${next.cycle_length}` : 'Next up'}</p>
              {parsed?.schedule ? <span className="chip border-transparent bg-accent-soft font-medium text-accent-ink">{parsed.schedule}</span> : null}
              {dayDeload ? (
                <span className="chip chip-attn" title="Reduced sets or load on purpose">
                  Deload
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5">
              <label className="pill relative min-h-11 cursor-pointer sm:min-h-9" data-tone="quiet" data-on={isBackdated}>
                <Calendar size={13} aria-hidden />
                <span className="sr-only">Workout date: </span>
                <span className="num">{isBackdated ? fmtDate(workoutDate) : 'Today'}</span>
                <input
                  type="date"
                  value={workoutDate}
                  max={today}
                  aria-label="Workout date"
                  onChange={(e) => {
                    if (e.target.value && e.target.value <= today) setWorkoutDate(e.target.value);
                  }}
                  className="absolute -inset-px h-[calc(100%+2px)] min-h-11 w-[calc(100%+2px)] cursor-pointer opacity-0 sm:min-h-9"
                />
              </label>
              {isBackdated ? (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => setWorkoutDate(today)}>
                  Reset
                </button>
              ) : null}
            </div>
          </div>

          <h2 className="display mt-2.5 text-[32px] font-bold leading-[1.05] tracking-[-0.03em] text-ink [overflow-wrap:anywhere] sm:text-[40px]">{nextTitle ?? 'Open session'}</h2>

          {next ? (
            <ul className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-2" aria-label="Session details">
              {meta.map((m, i) => (
                <li key={m.key} className="inline-flex items-center gap-x-2 whitespace-nowrap">
                  {i > 0 && meta[i - 1]?.key !== 'focus' ? (
                    <span className="text-ink-3" aria-hidden>
                      ·
                    </span>
                  ) : null}
                  {m.key === 'focus' ? <span className="chip border-transparent bg-accent-soft font-medium text-accent-ink">{m.node}</span> : <span>{m.node}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 max-w-[46ch] text-[14px] leading-snug text-ink-2">
              {overview.template ? 'Start an open session, or pick a day below.' : 'Start an open session, or pick a program to follow.'}
            </p>
          )}

          <div className="mt-5 flex flex-wrap gap-2">
            {next ? (
              <button type="button" className="btn btn-primary btn-lg tactile max-w-full" disabled={busy !== null} onClick={() => void start('next', { next_planned: true }, `${nextTitle} started`)}>
                {busy === 'next' ? <Loader2 size={18} className="shrink-0 animate-spin" /> : <Play size={17} fill="currentColor" className="shrink-0" aria-hidden />}
                <span className="truncate">Start {nextTitle}</span>
              </button>
            ) : null}
            <button type="button" className={cx('btn btn-lg tactile', !next && 'btn-primary')} disabled={busy !== null} onClick={() => void start('open', { ad_hoc_title: 'Open session' }, 'Open session started')}>
              {busy === 'open' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} aria-hidden />} Open session
            </button>
            {!overview.template && onBrowsePrograms ? (
              <button type="button" className="btn btn-quiet btn-lg tactile" onClick={onBrowsePrograms}>
                <LayoutList size={16} aria-hidden /> Browse programs
              </button>
            ) : null}
          </div>
          {next && overview.template ? <ScheduleControls template={overview.template} suggestedDate={next.suggested_date} className="mt-3" /> : null}

          {splitDays.length > 0 ? (
            <div className="mt-6 border-t border-line pt-4">
              <div className="mb-2.5 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                <p className="eyebrow">Program rotation</p>
                <p className="text-[12px] text-ink-3">Tap a day to preview it. Play starts it.</p>
              </div>
              <ul className="grid grid-cols-2 gap-2.5 @2xl/start:grid-cols-3" aria-label="Split days">
                {splitDays.map((d) => {
                  const pd = splitWorkoutTitle(d.name);
                  const title = pd.title || d.name;
                  const isNextDay = d.id === next?.template_day_id;
                  const selected = d.id === previewId;
                  const count = plannedOf(d).length;
                  return (
                    <li
                      key={d.id}
                      className={cx(
                        'group relative min-w-0 rounded-xl border bg-elevated transition-colors',
                        selected ? 'border-accent bg-accent-soft/40' : 'border-line hover:border-line-strong',
                      )}
                    >
                      <button
                        type="button"
                        aria-pressed={selected}
                        aria-controls={planId}
                        onClick={() => setPreviewDayId(d.id)}
                        className="block min-h-[44px] w-full rounded-xl p-2.5 text-left sm:p-3.5 sm:pr-14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className={cx(
                              'num grid h-6 min-w-6 shrink-0 place-items-center rounded-md px-1 text-[12px] font-bold',
                              isNextDay ? 'bg-accent text-on-accent' : 'bg-surface text-ink-2',
                            )}
                          >
                            {String(d.cycle_position).padStart(2, '0')}
                          </span>
                          {pd.schedule ? <span className="min-w-0 truncate text-[12px] text-ink-3">{shortSchedule(pd.schedule)}</span> : null}
                          {isNextDay ? <span className="chip chip-accent ml-auto shrink-0">Next</span> : null}
                        </span>
                        <span className="mt-2 block text-[13.5px] font-semibold leading-snug text-ink [overflow-wrap:anywhere]">{title}</span>
                        <span className="mt-1 flex min-h-11 items-center pr-12 text-[12px] text-ink-3 sm:block sm:min-h-0 sm:pr-0">
                          <span className="num">{count}</span>&nbsp;exercise{count === 1 ? '' : 's'}
                          {d.focus?.trim() ? <span className="sr-only">, {d.focus.trim()}</span> : null}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Start ${title}`}
                        title={`Start ${title}`}
                        disabled={busy !== null}
                        onClick={() => void start(`day:${d.id}`, { template_day_id: d.id }, `${title} started`)}
                        className="tactile absolute right-2.5 bottom-2.5 grid h-9 w-9 place-items-center rounded-lg bg-surface text-ink-2 transition-colors group-hover:bg-accent group-hover:text-on-accent hover:bg-accent hover:text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
                      >
                        {busy === `day:${d.id}` ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Play size={14} fill="currentColor" aria-hidden />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {saved.length > 0 ? (
            <div className={cx(splitDays.length > 0 ? 'mt-4' : 'mt-6 border-t border-line pt-4')}>
              <p className="eyebrow">Saved templates</p>
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Start a saved template">
                {saved.map((t) => {
                  const input = savedInput(t);
                  const name = splitWorkoutTitle(t.name).full || t.name;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className="pill tactile min-h-11 max-w-full whitespace-normal text-left [overflow-wrap:anywhere] sm:min-h-9"
                      data-tone="quiet"
                      disabled={busy !== null || input === null}
                      title={input === null ? 'This template has no session to start from yet' : `Start ${name}`}
                      onClick={() => input && void start(`tpl:${t.id}`, input, `${name} started`)}
                    >
                      {busy === `tpl:${t.id}` ? <Loader2 size={13} className="animate-spin" /> : <Bookmark size={13} aria-hidden />} {name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 @3xl/start:col-span-5">
          <div id={planId} className="flex h-full flex-col rounded-2xl border border-line bg-surface/40 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="eyebrow">On the plan</p>
                {previewTitle && !previewIsNext ? <p className="mt-1 truncate text-[14px] font-semibold text-ink">{previewTitle}</p> : null}
              </div>
              {previewPlanned.length > 0 ? (
                <span className="chip num shrink-0 bg-elevated">
                  {previewPlanned.length} exercise{previewPlanned.length === 1 ? '' : 's'}
                  {previewSets > 0 ? ` · ${previewSets} set${previewSets === 1 ? '' : 's'}` : ''}
                </span>
              ) : null}
            </div>

            {previewPlanned.length > 0 ? (
              <ol className="mt-3 divide-y divide-line">
                {previewPlanned.map((p, i) => {
                  const badges = planBadges(p, previewDeload);
                  const muscle = p.primary_muscles?.[0];
                  return (
                    <li key={`${plannedName(p)}-${i}`} className="flex items-start gap-3 py-2.5">
                      <span className="num grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent-soft text-[12px] font-bold text-accent-ink">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {p.superset_group ? (
                            <span className="chip chip-accent num shrink-0" title={`Superset ${p.superset_group}`}>
                              {p.superset_group}
                            </span>
                          ) : null}
                          <span className="min-w-0 truncate text-[14px] font-semibold text-ink">{plannedTitle(p)}</span>
                        </span>
                        {muscle || badges.length > 0 ? (
                          <span className="mt-1 flex flex-wrap gap-1">
                            <span className="sr-only">, </span>
                            {muscle ? <span className="chip">{titleCase(muscle)}</span> : null}
                            {badges.map((b) => (
                              <span key={b.key} className={cx('chip', b.key === 'deload' && 'chip-attn')} title={b.tip}>
                                {b.label}
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </span>
                      <span className="sr-only">: </span>
                      <span className="num shrink-0 rounded-md border border-line bg-elevated px-2 py-0.5 text-[12px] font-medium text-ink">
                        {setsRepsText(p)}
                        {p.target_rir != null ? <span className="text-ink-3"> · RIR {p.target_rir}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="mt-3 text-[13px] text-ink-3">No planned exercises. Log freely.</p>
            )}

            {previewDay && !previewIsNext ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="btn btn-sm tactile max-w-full"
                  disabled={busy !== null}
                  onClick={() => void start(`day:${previewDay.id}`, { template_day_id: previewDay.id }, `${previewTitle} started`)}
                >
                  {busy === `day:${previewDay.id}` ? <Loader2 size={13} className="shrink-0 animate-spin" /> : <Play size={13} fill="currentColor" className="shrink-0" aria-hidden />}
                  <span className="truncate">Start {previewTitle}</span>
                </button>
                {next ? (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setPreviewDayId(null)}>
                    Back to next up
                  </button>
                ) : null}
              </div>
            ) : null}

            {lastDone ? (
              <div className="mt-auto pt-4">
                <div className="border-t border-line pt-4">
                  <p className="eyebrow">Clone previous</p>
                  <p className="mt-1 truncate text-[13px] text-ink-2">
                    {splitWorkoutTitle(lastDone.title ?? 'Session').full || 'Session'} · {fmtDate(lastDone.local_date)} · <span className="num">{lastDone.set_count}</span> set{lastDone.set_count === 1 ? '' : 's'} ·{' '}
                    <span className="num">{formatVolume(lastDone.volume_kg, units)}</span>
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <div role="radiogroup" aria-label="Progressive overload" className="flex flex-wrap gap-1.5">
                      {[0, steps.small, steps.large].map((step) => (
                        <button key={step} type="button" role="radio" aria-checked={bump === step} data-on={bump === step} data-tone="quiet" className="pill num" onClick={() => setOverload(step)}>
                          {step === 0 ? 'Same' : `+${fmtTrim(step, 1)} ${steps.unit}`}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm tactile ml-auto"
                      disabled={busy !== null}
                      onClick={() =>
                        void start(
                          'clone',
                          { clone_session_id: lastDone.id, ...(bump > 0 ? { overload_kg: Number(displayToKg(bump, steps.unit).toFixed(4)) } : {}) },
                          `Cloned ${splitWorkoutTitle(lastDone.title ?? 'session').title || 'session'}${bump > 0 ? ` at +${fmtTrim(bump, 1)} ${steps.unit}` : ''}`,
                        )
                      }
                    >
                      {busy === 'clone' ? <Loader2 size={13} className="animate-spin" /> : <Copy size={13} />} Clone &amp; start
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────── muscle heatmap

interface Freshness {
  date: string;
  exercises: string[];
}

interface MuscleLoggedExercise {
  exercise_id: string;
  exercise_name: string;
  sets: number;
  volume_kg: number;
}

const TARGET_ZONES = [
  { sets: 6, label: 'Maintenance', short: 'Maint 6' },
  { sets: 12, label: 'Hypertrophy', short: 'Hyper 12' },
  { sets: 16, label: 'Peak', short: 'Peak 16' },
] as const;

const MUSCLE_SEARCH_TERMS: Record<Muscle, readonly string[]> = {
  chest: ['bench', 'chest', 'fly', 'dip'],
  back: ['row', 'pull', 'lat', 'shrug'],
  shoulders: ['overhead', 'shoulder', 'lateral', 'delt'],
  biceps: ['curl', 'chin'],
  triceps: ['tricep', 'pushdown', 'skull', 'dip'],
  quads: ['squat', 'leg press', 'leg extension', 'lunge'],
  hamstrings: ['deadlift', 'leg curl', 'nordic'],
  glutes: ['hip thrust', 'glute', 'deadlift', 'lunge'],
  calves: ['calf'],
  core: ['plank', 'crunch', 'ab', 'leg raise'],
};

const PRIMARY_MUSCLE_KEY: Record<Muscle, string> = {
  chest: 'chest',
  back: 'lats',
  shoulders: 'side_delts',
  biceps: 'biceps',
  triceps: 'triceps',
  quads: 'quadriceps',
  hamstrings: 'hamstrings',
  glutes: 'glutes',
  calves: 'calves',
  core: 'abs',
};

function isCustomExerciseSlug(slug?: string): boolean {
  return Boolean(slug && /-[0-9a-f]{32}$/i.test(slug));
}

function exerciseMatchesMuscle(ex: ExerciseSearchResult, muscle: Muscle): 'primary' | 'secondary' | null {
  const primaries = ex.primary_muscles ?? [];
  const secondaries = ex.secondary_muscles ?? [];
  if (primaries.some((m) => groupForKey(m) === muscle)) return 'primary';
  if (secondaries.some((m) => groupForKey(m) === muscle)) return 'secondary';
  if (primaries.length === 0 && secondaries.length === 0 && groupsForExercise(ex.name).includes(muscle)) return 'primary';
  return null;
}

function barFillClass(sets: number): string {
  const tier = muscleHeatTier(sets);
  if (tier === 'high') return 'bg-coral';
  if (tier === 'target') return 'bg-accent';
  if (tier === 'maintenance') return 'bg-accent/45';
  return 'bg-transparent';
}

function tierChipClass(sets: number): string {
  const tier = muscleHeatTier(sets);
  if (tier === 'high') return 'chip-coral';
  if (tier === 'target') return 'chip-accent';
  if (tier === 'maintenance') return 'border-accent/40 bg-accent-soft text-accent-ink';
  return '';
}

function recoveryState(daysSince: number | null): { label: string; chipClass: string } {
  if (daysSince === null || daysSince >= 4) return { label: 'Fresh', chipClass: 'bg-surface text-ink-2' };
  if (daysSince <= 1) return { label: 'Recovering', chipClass: 'chip-coral' };
  return { label: 'Ready', chipClass: 'chip-accent' };
}

export function MuscleSection({
  overview,
  selected,
  onSelect,
  onStarted,
}: {
  overview: TrainingOverviewDto;
  selected: Muscle | null;
  onSelect: (m: Muscle | null) => void;
  onStarted?: (sessionId: string) => void;
}) {
  const coach = useCoach();
  const units = useUnits();
  const [targetSets, setTargetSets] = useState<number>(12);
  const load = useMemo(() => muscleLoad(overview.weekly_sets_by_muscle, overview.muscle_volume_7d), [overview.weekly_sets_by_muscle, overview.muscle_volume_7d]);

  const enriched = useMemo(() => {
    const secondarySets = Object.fromEntries(MUSCLES.map((m) => [m, 0])) as Record<Muscle, number>;
    const lastTrainedDate = Object.fromEntries(MUSCLES.map((m) => [m, null])) as Record<Muscle, string | null>;
    const exerciseMaps = Object.fromEntries(MUSCLES.map((m) => [m, new Map<string, MuscleLoggedExercise>()])) as Record<Muscle, Map<string, MuscleLoggedExercise>>;
    let hasServerDates = false;

    for (const row of overview.muscle_volume_7d ?? []) {
      const group = groupForKey(row.muscle);
      if (!group) continue;
      secondarySets[group] += row.secondary_sets ?? 0;
      if (row.last_trained_date !== undefined) {
        hasServerDates = true;
        if (row.last_trained_date && (!lastTrainedDate[group] || row.last_trained_date > lastTrainedDate[group]!)) {
          lastTrainedDate[group] = row.last_trained_date;
        }
      }
      const exMap = exerciseMaps[group];
      for (const ex of row.exercises ?? []) {
        const prev = exMap.get(ex.exercise_id);
        if (prev) {
          prev.sets += ex.sets;
          prev.volume_kg += ex.volume_kg;
        } else {
          exMap.set(ex.exercise_id, { ...ex });
        }
      }
    }

    const loggedExercises = Object.fromEntries(
      MUSCLES.map((m) => [m, [...exerciseMaps[m].values()].sort((a, b) => b.sets - a.sets || b.volume_kg - a.volume_kg)]),
    ) as Record<Muscle, MuscleLoggedExercise[]>;

    return { secondarySets, lastTrainedDate, loggedExercises, hasServerDates };
  }, [overview.muscle_volume_7d]);

  // Backward-compatible freshness fallback only if the server omitted last_trained_date.
  const recentIds = useMemo(
    () => (enriched.hasServerDates ? [] : overview.recent_sessions.filter((s) => s.status === 'completed').slice(0, 5).map((s) => s.id)),
    [enriched.hasServerDates, overview.recent_sessions],
  );
  const detail = useApi(recentIds.length > 0 ? `training-recent:${recentIds.join(',')}` : null, () => Promise.all(recentIds.map((id) => api.workouts.get(id))));

  const fresh = useMemo(() => {
    const out = new Map<Muscle, Freshness>();
    for (const session of [...(detail.data ?? [])].sort((a, b) => b.local_date.localeCompare(a.local_date))) {
      for (const block of session.blocks) {
        for (const group of groupsForExercise(block.exercise_name)) {
          const entry = out.get(group);
          if (!entry) out.set(group, { date: session.local_date, exercises: [block.exercise_name] });
          else if (entry.date === session.local_date && !entry.exercises.includes(block.exercise_name)) entry.exercises.push(block.exercise_name);
        }
      }
    }
    return out;
  }, [detail.data]);

  const today = localDate();
  const maxDirect = Math.max(1, ...MUSCLES.map((m) => load.sets[m]));
  const barMax = Math.max(targetSets + 2, maxDirect, 16);
  const totalWeeklySets = overview.weekly_total_sets ?? MUSCLES.reduce((n, m) => n + load.sets[m], 0);
  const musclesHit = MUSCLES.filter((m) => load.sets[m] > 0).length;
  const inTargetZone = MUSCLES.filter((m) => load.sets[m] >= 6 && load.sets[m] <= 14).length;

  const sel = selected;
  const selDirect = sel ? load.sets[sel] : 0;
  const selIndirect = sel ? enriched.secondarySets[sel] : 0;
  const selLastDate = sel ? (enriched.lastTrainedDate[sel] ?? fresh.get(sel)?.date ?? null) : null;
  const selDaysSince = selLastDate ? daysBetween(selLastDate, today) : null;
  const selRecovery = recoveryState(selDaysSince);
  const selLogged = sel ? enriched.loggedExercises[sel] : [];

  return (
    <div className="space-y-6">
      {/* Top metrics & target-zone selector */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-y border-line py-3.5">
        <dl className="flex flex-wrap items-center gap-x-7 gap-y-2.5">
          <div>
            <dt className="eyebrow !text-[11px]">Weekly sets</dt>
            <dd className="num mt-0.5 text-[22px] font-semibold leading-none text-accent-ink">{totalWeeklySets}</dd>
          </div>
          <div>
            <dt className="eyebrow !text-[11px]">Muscles hit</dt>
            <dd className="num mt-0.5 text-[22px] font-semibold leading-none text-ink">
              {musclesHit}
              <span className="text-[13px] font-normal text-ink-3"> / {MUSCLES.length}</span>
            </dd>
          </div>
          <div>
            <dt className="eyebrow !text-[11px]">In target (6–14)</dt>
            <dd className="num mt-0.5 text-[22px] font-semibold leading-none text-ink">
              {inTargetZone}
              <span className="text-[13px] font-normal text-ink-3"> / {MUSCLES.length}</span>
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Weekly set target">
          <span className="mr-1 text-[12px] font-medium text-ink-3">Target:</span>
          {TARGET_ZONES.map((zone) => (
            <button
              key={zone.sets}
              type="button"
              role="radio"
              aria-checked={targetSets === zone.sets}
              data-on={targetSets === zone.sets}
              data-tone="quiet"
              className="pill num"
              title={`${zone.label}: ${zone.sets} direct sets per muscle / week`}
              onClick={() => setTargetSets(zone.sets)}
            >
              {zone.label} {zone.sets}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-12">
        <Card tone="sunken" className="self-start lg:col-span-5">
          <MuscleMap sets={load.sets} secondarySets={enriched.secondarySets} selected={selected} onSelect={onSelect} />
          <p className="mt-2.5 text-center text-[12px] text-ink-3">Tap any muscle group to inspect sets and exercises.</p>
        </Card>

        <div className="min-w-0 lg:col-span-7">
          {sel ? (
            <div className="animate-enter border-t border-line pt-5 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-1" key={sel}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="eyebrow">Muscle focus</p>
                    <span className={cx('chip', tierChipClass(selDirect))}>{MUSCLE_TIER_LABEL[muscleHeatTier(selDirect)]}</span>
                  </div>
                  <h3 className="display mt-1 text-[30px] leading-none sm:text-[34px]">{MUSCLE_LABEL[sel]}</h3>
                </div>
                <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" aria-label="Clear muscle selection" onClick={() => onSelect(null)}>
                  <X size={15} />
                </button>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-4 border-y border-line py-4 sm:grid-cols-4">
                <div className="min-w-0">
                  <dt className="eyebrow !text-[11px]">Direct · 7d</dt>
                  <dd className="num mt-1 text-[20px] font-semibold leading-none text-ink sm:text-[22px]">
                    {selDirect}
                    <span className="text-[12.5px] font-normal text-ink-3"> / {targetSets}</span>
                  </dd>
                  <div className="mt-2">
                    <Meter value={selDirect} max={targetSets} tone={selDirect >= 15 ? 'coral' : 'accent'} height={4} label={`${MUSCLE_LABEL[sel]} weekly sets`} />
                  </div>
                </div>
                <Stat label="Indirect · 7d">
                  <span className="num">
                    {selIndirect > 0 ? `+${selIndirect}` : '0'} <span className="text-[12.5px] font-normal text-ink-3">sets</span>
                  </span>
                </Stat>
                <Stat label="Tonnage · 7d">
                  <Num value={loadValue(load.volume[sel], units)} unit={units.load_unit} unknownTip="Primary mover volume not reported" />
                </Stat>
                <div className="min-w-0">
                  <dt className="eyebrow !text-[11px]">Recovery</dt>
                  <dd className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className={cx('chip', selRecovery.chipClass)}>{selRecovery.label}</span>
                  </dd>
                  <p className="num mt-1 text-[12px] text-ink-3">
                    {selLastDate ? fmtDate(selLastDate, { weekday: false }) : 'Not logged yet'}
                  </p>
                </div>
              </dl>

              {/* Logged this week */}
              <section className="mt-5" aria-label="Logged this week">
                <p className="eyebrow">Logged this week</p>
                {selLogged.length > 0 ? (
                  <ul className="mt-2 divide-y divide-line border-y border-line">
                    {selLogged.map((ex) => (
                      <li key={ex.exercise_id} className="flex items-baseline justify-between gap-3 py-2 text-[13.5px]">
                        <span className="min-w-0 truncate font-medium text-ink">{ex.exercise_name}</span>
                        <span className="num shrink-0 text-[12.5px] text-ink-2">
                          {ex.sets} set{ex.sets === 1 ? '' : 's'}
                          {ex.volume_kg > 0 ? <span className="text-ink-3"> · {formatVolume(ex.volume_kg, units)}</span> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-[13px] text-ink-3">No direct sets logged for {MUSCLE_LABEL[sel].toLowerCase()} in the last 7 days.</p>
                )}
              </section>

              {/* Target Exercise Explorer */}
              <MuscleExerciseExplorer
                muscle={sel}
                hasActiveSession={overview.active_session !== null}
                onStarted={onStarted}
              />

              {/* Coach actions */}
              <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
                <button
                  type="button"
                  className="btn btn-primary tactile"
                  onClick={() =>
                    coach.ask(
                      `My ${MUSCLE_LABEL[sel].toLowerCase()} had ${selDirect} direct sets${selIndirect > 0 ? ` and ${selIndirect} indirect sets` : ''}${load.volume[sel] !== null ? ` (${formatVolume(load.volume[sel] ?? 0, units)} volume)` : ''} in the last 7 days${selDaysSince !== null ? `, last trained ${selDaysSince} day${selDaysSince === 1 ? '' : 's'} ago` : ''}. Is that enough for my ${targetSets}-set target, and what should I add next session?`,
                      'strength',
                    )
                  }
                >
                  <IconCoach size={16} /> Ask Coach about {MUSCLE_LABEL[sel].toLowerCase()}
                </button>
                <button type="button" className="btn tactile" onClick={() => coach.runInstrument('finisher', sel)}>
                  Build {MUSCLE_LABEL[sel].toLowerCase()} finisher
                </button>
              </div>
            </div>
          ) : (
            <div>
              <ul className="space-y-1.5">
                {[...MUSCLES]
                  .sort((a, b) => load.sets[b] - load.sets[a] || enriched.secondarySets[b] - enriched.secondarySets[a])
                  .map((m) => {
                    const direct = load.sets[m];
                    const indirect = enriched.secondarySets[m];
                    const fillPct = Math.min(1, direct / barMax);
                    const tickPct = Math.min(98, (targetSets / barMax) * 100);
                    return (
                      <li key={m}>
                        <button
                          type="button"
                          className="tactile flex min-h-11 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-surface/70"
                          onClick={() => onSelect(m)}
                        >
                          <span className="w-[88px] shrink-0 text-[13.5px] font-medium text-ink sm:w-[96px]">{MUSCLE_LABEL[m]}</span>
                          <span className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-sunken">
                            <span
                              className={cx('absolute inset-0 origin-left rounded-full transition-transform duration-500 ease-out', barFillClass(direct))}
                              style={{ transform: `scaleX(${fillPct})` }}
                            />
                            <span
                              aria-hidden
                              className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-ink/55"
                              style={{ left: `${tickPct}%` }}
                              title={`Target: ${targetSets} sets`}
                            />
                          </span>
                          <span className="num flex w-[112px] shrink-0 items-baseline justify-end gap-1.5 text-right text-[13px] text-ink-2 sm:w-[126px]">
                            <span className="font-semibold text-ink">{direct}</span>
                            <span className="text-[12px] text-ink-3">sets</span>
                            {indirect > 0 ? <span className="text-[12px] text-ink-3">+{indirect} ind</span> : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
              <p className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[12px] leading-snug text-ink-3">
                <span>
                  <span className="num">{totalWeeklySets}</span> working sets · 7d
                  {load.other.length > 0 ? ` · ${load.other.map(([k, n]) => `${k.replace(/_/g, ' ')} ${n}`).join(', ')}` : ''}
                </span>
                <span className="num">Tick marks {targetSets}-set target</span>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MuscleExerciseExplorer({
  muscle,
  hasActiveSession,
  onStarted,
}: {
  muscle: Muscle;
  hasActiveSession: boolean;
  onStarted?: (sessionId: string) => void;
}) {
  const toast = useToast();
  const [filterText, setFilterText] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customEquip, setCustomEquip] = useState('');
  const [customMode, setCustomMode] = useState<LoadMode>('external');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [localCustom, setLocalCustom] = useState<ExerciseSearchResult[]>([]);
  const [archivedIds, setArchivedIds] = useState<Set<string>>(new Set());
  const [confirmArchive, setConfirmArchive] = useState<ExerciseSearchResult | null>(null);
  const [archiving, setArchiving] = useState(false);

  const trimmedQuery = filterText.trim();
  const searchKey = trimmedQuery ? `muscle-ex:${muscle}:q:${trimmedQuery.toLowerCase()}` : `muscle-ex:${muscle}:default`;
  const query = useApi(searchKey, async (signal) => {
    const terms = trimmedQuery ? [trimmedQuery] : MUSCLE_SEARCH_TERMS[muscle];
    const batches = await Promise.all(terms.map((t) => api.exercises.search(t, signal)));
    const seen = new Map<string, ExerciseSearchResult>();
    for (const batch of batches) {
      for (const item of batch) {
        if (!seen.has(item.exercise_id)) seen.set(item.exercise_id, item);
      }
    }
    const all = [...seen.values()];
    const matched = all
      .map((ex) => ({ ex, role: exerciseMatchesMuscle(ex, muscle) }))
      .filter((x): x is { ex: ExerciseSearchResult; role: 'primary' | 'secondary' } => x.role !== null)
      .sort((a, b) => (a.role === b.role ? a.ex.name.localeCompare(b.ex.name) : a.role === 'primary' ? -1 : 1));
    return matched.slice(0, 12).map((m) => m.ex);
  });

  const exercises = useMemo(() => {
    const map = new Map<string, ExerciseSearchResult>();
    for (const ex of localCustom) {
      if (!archivedIds.has(ex.exercise_id)) map.set(ex.exercise_id, ex);
    }
    for (const ex of query.data ?? []) {
      if (!archivedIds.has(ex.exercise_id) && !map.has(ex.exercise_id)) map.set(ex.exercise_id, ex);
    }
    const list = [...map.values()];
    if (!trimmedQuery) return list.slice(0, 12);
    const needle = trimmedQuery.toLowerCase();
    return list.filter((ex) => ex.name.toLowerCase().includes(needle)).slice(0, 12);
  }, [localCustom, query.data, archivedIds, trimmedQuery]);

  const handleCreate = async () => {
    const clean = customName.trim();
    if (clean.length < 2 || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const primary = PRIMARY_MUSCLE_KEY[muscle];
      const res = await api.exercises.create({
        name: clean,
        primary_muscle: primary,
        load_mode: customMode,
        ...(customEquip ? { equipment: customEquip } : {}),
      });
      const ex = res.exercise;
      const mode = LOAD_MODES.find((m) => m === ex.load_mode) ?? customMode;
      const synthetic: ExerciseSearchResult = {
        exercise_id: ex.id,
        name: ex.name,
        slug: `custom-${ex.id.replace(/-/g, '')}`,
        tracking_type: mode === 'bodyweight_only' ? 'reps_only' : 'load_reps',
        default_load_mode: mode,
        primary_muscles: [ex.primary_muscle || primary],
        secondary_muscles: [],
        equipment: ex.equipment ? [ex.equipment] : customEquip ? [customEquip] : [],
      };
      setLocalCustom((prev) => [synthetic, ...prev.filter((item) => item.exercise_id !== ex.id)]);
      setCustomName('');
      setCustomEquip('');
      setShowCreate(false);
      notifyDataChanged();
      toast.push({ title: `${ex.name} created`, detail: `Added to ${MUSCLE_LABEL[muscle]}`, tone: 'ok' });
    } catch (cause) {
      setCreateError(cause);
    } finally {
      setCreating(false);
    }
  };

  const handleArchive = async () => {
    if (!confirmArchive || archiving) return;
    setArchiving(true);
    try {
      await api.exercises.archive(confirmArchive.exercise_id);
      setArchivedIds((prev) => new Set(prev).add(confirmArchive.exercise_id));
      notifyDataChanged();
      toast.push({ title: `${confirmArchive.name} archived`, detail: 'Past sets remain in history.', tone: 'ok' });
      setConfirmArchive(null);
    } catch (cause) {
      toast.fail("Couldn't archive exercise", cause);
    } finally {
      setArchiving(false);
    }
  };

  const startExercise = async (ex: ExerciseSearchResult) => {
    if (hasActiveSession || startingId !== null) return;
    setStartingId(ex.exercise_id);
    try {
      const title = `${MUSCLE_LABEL[muscle]} · ${ex.name}`.slice(0, 120);
      const res = await api.workouts.start({ ad_hoc_title: title });
      notifyDataChanged();
      toast.push({ title: `${ex.name} session started`, detail: sessionStartDetail(res.session), tone: 'ok' });
      onStarted?.(res.session.id);
    } catch (cause) {
      toast.fail("Couldn't start session", cause);
    } finally {
      setStartingId(null);
    }
  };

  return (
    <section className="mt-5" aria-label={`Exercises targeting ${MUSCLE_LABEL[muscle]}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="eyebrow">Exercises targeting {MUSCLE_LABEL[muscle]}</p>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          aria-expanded={showCreate}
          onClick={() => {
            setShowCreate((v) => !v);
            setCreateError(null);
          }}
        >
          <Plus size={13} aria-hidden /> Custom exercise
        </button>
      </div>

      {showCreate ? (
        <div className="animate-enter mt-2.5 space-y-2.5 border-l-2 border-accent pl-3.5 py-1">
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="block sm:col-span-3">
              <span className="label">Exercise name</span>
              <input
                className="input input-sm"
                value={customName}
                maxLength={120}
                placeholder={`e.g. ${MUSCLE_LABEL[muscle]} machine press`}
                onChange={(e) => setCustomName(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="label">Equipment</span>
              <select className="input input-sm" value={customEquip} onChange={(e) => setCustomEquip(e.target.value)}>
                {CUSTOM_EQUIPMENT.map(([val, label]) => (
                  <option key={val || 'none'} value={val}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Load mode</span>
              <select className="input input-sm" value={customMode} onChange={(e) => setCustomMode(e.target.value as LoadMode)}>
                {MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end gap-1.5">
              <button type="button" className="btn btn-primary btn-sm tactile flex-1" disabled={creating || customName.trim().length < 2} onClick={() => void handleCreate()}>
                {creating ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Save
              </button>
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
            </div>
          </div>
          {createError ? <InlineError error={createError} /> : null}
        </div>
      ) : null}

      <div className="relative mt-2.5">
        <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
        <input
          type="search"
          className="input input-sm !pl-8"
          aria-label={`Filter ${MUSCLE_LABEL[muscle]} exercises`}
          placeholder={`Filter ${MUSCLE_LABEL[muscle].toLowerCase()} exercises…`}
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
      </div>

      {query.initial ? (
        <SkeletonRows rows={3} className="mt-3" />
      ) : exercises.length === 0 ? (
        <p className="mt-3 text-[13px] text-ink-3">No matching exercises found. Add a custom one above.</p>
      ) : (
        <ul className="mt-2.5 divide-y divide-line border-y border-line">
          {exercises.map((ex) => {
            const role = exerciseMatchesMuscle(ex, muscle) ?? 'primary';
            const isCustom = isCustomExerciseSlug(ex.slug) || localCustom.some((c) => c.exercise_id === ex.exercise_id);
            const eq = ex.equipment?.[0];
            return (
              <li key={ex.exercise_id} className="flex items-center justify-between gap-2.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-semibold text-ink">{ex.name}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <span className={cx('chip', role === 'primary' ? 'border-transparent bg-accent-soft text-accent-ink' : '')}>
                      {role === 'primary' ? 'Primary' : 'Secondary'}
                    </span>
                    {eq ? <span className="chip">{titleCase(eq)}</span> : null}
                    {isCustom ? <span className="chip chip-cobalt">Custom</span> : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="btn btn-sm tactile"
                    disabled={hasActiveSession || startingId !== null}
                    title={hasActiveSession ? 'Finish your active session first' : `Start a session with ${ex.name}`}
                    onClick={() => void startExercise(ex)}
                  >
                    {startingId === ex.exercise_id ? <Loader2 size={13} className="animate-spin" /> : <Play size={12} fill="currentColor" aria-hidden />}
                    Train
                  </button>
                  {isCustom ? (
                    <button
                      type="button"
                      className="btn btn-quiet btn-icon btn-sm"
                      aria-label={`Archive ${ex.name}`}
                      onClick={() => setConfirmArchive(ex)}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={confirmArchive !== null}
        title="Archive custom exercise?"
        description={
          confirmArchive
            ? `Archive "${confirmArchive.name}" from your exercise picker? Logged sets in past workouts stay intact.`
            : ''
        }
        confirmLabel="Archive"
        tone="danger"
        busy={archiving}
        onConfirm={handleArchive}
        onCancel={() => setConfirmArchive(null)}
      />
    </section>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow !text-[11px]">{label}</dt>
      <dd className="mt-1 text-[20px] font-semibold leading-none text-ink sm:text-[24px]">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── rotating cycle planner

export function CyclePlanner({
  overview,
  onStarted,
  embedded = false,
}: {
  overview: TrainingOverviewDto;
  onStarted: (sessionId: string) => void;
  /** Inside the Programs hub: the hub header owns the program name and the Edit action. */
  embedded?: boolean;
}) {
  const toast = useToast();
  const template = overview.template;
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [builder, setBuilder] = useState<'create' | 'edit' | null>(null);

  const day = template?.days.find((d) => d.cycle_position === (picked ?? template.next_cycle_position)) ?? null;
  const isNext = day !== null && template !== null && day.cycle_position === template.next_cycle_position;
  const planned = day ? plannedOf(day) : [];

  const act = async (key: string, fn: () => Promise<unknown>, title: string) => {
    setBusy(key);
    try {
      await fn();
      notifyDataChanged();
      toast.push({ title, tone: 'ok' });
      setPicked(null);
    } catch (error) {
      toast.fail('The rotation was not changed', error);
    } finally {
      setBusy(null);
    }
  };

  if (!template) {
    return (
      <>
        <EmptyState
          title="No program yet"
          action={
            <button type="button" className="btn btn-primary" onClick={() => setBuilder('create')}>
              <Plus size={15} /> Build a program
            </button>
          }
        >
          A sequence of training days with sets, reps, RIR and rest for every exercise. Advances on completion.
        </EmptyState>
        <ProgramBuilder open={builder !== null} mode="create" onClose={() => setBuilder(null)} />
      </>
    );
  }

  return (
    <div className="grid items-start gap-8 md:grid-cols-12">
      <div className="md:col-span-5">
        <CycleWheel
          days={template.days.map((d) => ({ position: d.cycle_position, name: d.name, focus: d.focus }))}
          next={template.next_cycle_position}
          picked={picked}
          onPick={(p) => setPicked(p === picked ? null : p)}
          size={240}
          center={
            <>
              <span className="num text-[30px] font-semibold leading-none text-ink">
                {template.cycle_length}
                <span className="text-ink-3">/{template.cycle_span_days}</span>
              </span>
              <span className="mt-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-ink-3">sessions / days</span>
            </>
          }
        />
        <p className="mt-2 text-center text-[11.5px] text-ink-3">Tap a segment to inspect.</p>
      </div>

      <div className="min-w-0 border-t border-line pt-6 md:col-span-7 md:border-l md:border-t-0 md:pl-8 md:pt-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <p className="eyebrow">
              {embedded ? 'Day' : template.name} · Cycle {template.cycle_number}
            </p>
            <h3 className="display mt-0.5 text-[28px] leading-none sm:text-[30px]">
              {day ? (
                <>
                  <span className="num text-ink-3">{day.cycle_position}.</span> {dayTitle(day.name)}
                </>
              ) : (
                'Rotation'
              )}
            </h3>
          </div>
          {embedded ? null : (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setBuilder('edit')}>
              <Pencil size={13} /> Edit program
            </button>
          )}
        </div>
        {day ? (
          <>
            <p className="mt-1.5 text-[13.5px] text-ink-2">
              {[day.focus?.trim() || null, day.estimated_duration_min ? `~${day.estimated_duration_min} min` : null, isNext ? 'Next' : day.cycle_position < template.next_cycle_position ? 'Done' : 'Upcoming']
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div className="mt-3 border-t border-line">
              <PlannedExerciseList planned={planned} dayDeload={isDeloadDay(day)} />
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              {overview.active_session ? null : (
                <button
                  type="button"
                  className="btn btn-primary tactile"
                  disabled={busy !== null}
                  onClick={() =>
                    void act(
                      'start',
                      async () => {
                        const res = await api.workouts.start(isNext ? { next_planned: true } : { template_day_id: day.id });
                        onStarted(res.session.id);
                      },
                      `${dayTitle(day.name)} started`,
                    )
                  }
                >
                  {busy === 'start' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} fill="currentColor" />} Start {dayTitle(day.name)}
                </button>
              )}
              {!isNext ? (
                <button type="button" className="btn tactile" disabled={busy !== null} onClick={() => void act('set', () => api.templates.update(template.id, { set_next_cycle_position: day.cycle_position }), `${dayTitle(day.name)} is now next`)}>
                  Make this next
                </button>
              ) : null}
            </div>
            <ScheduleControls template={template} suggestedDate={isNext ? (overview.next_planned?.suggested_date ?? null) : null} className="mt-2" />
          </>
        ) : null}
        <p className="mt-4 border-t border-line pt-3 text-[12px] text-ink-3">
          {SCHEDULE_LABEL[template.schedule_mode]} · {DRIFT_LABEL[template.drift_policy]}
        </p>
      </div>
      {embedded ? null : <ProgramBuilder open={builder !== null} mode={builder ?? 'edit'} seed={builder === 'edit' ? seedFromTemplate(template) : null} onClose={() => setBuilder(null)} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── PR trophy shelf

const FLAG_ORDER: PrFlagKind[] = ['e1rm', 'load', 'reps_at_load', 'volume'];

type PrGroup = { id: string; name: string; records: TrainingOverviewDto['personal_records']; latest: string };

export function TrophyShelf({
  overview,
  filter,
  onClearFilter,
  onStarted,
}: {
  overview: TrainingOverviewDto;
  filter: Muscle | null;
  onClearFilter?: () => void;
  onStarted?: (sessionId: string) => void;
}) {
  const units = useUnits();
  const [openId, setOpenId] = useState<string | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const groups = useMemo(() => {
    const byExercise = new Map<string, PrGroup>();
    for (const pr of overview.personal_records) {
      const entry = byExercise.get(pr.exercise_id) ?? { id: pr.exercise_id, name: pr.exercise_name, records: [], latest: pr.achieved_on };
      entry.records.push(pr);
      if (pr.achieved_on > entry.latest) entry.latest = pr.achieved_on;
      byExercise.set(pr.exercise_id, entry);
    }
    for (const trend of overview.e1rm_trends ?? []) {
      if (!byExercise.has(trend.exercise_id)) byExercise.set(trend.exercise_id, { id: trend.exercise_id, name: trend.exercise_name, records: [], latest: trend.points[trend.points.length - 1]?.date ?? '' });
    }
    return [...byExercise.values()].sort((a, b) => b.latest.localeCompare(a.latest));
  }, [overview.personal_records, overview.e1rm_trends]);

  const shown = filter ? groups.filter((g) => groupsForExercise(g.name).includes(filter)) : groups;
  if (groups.length === 0) return <EmptyState title="No personal records yet">Beat your best e1RM, load, reps, or volume to earn a mark.</EmptyState>;
  if (shown.length === 0) {
    return (
      <EmptyState
        title={`No records for ${filter ? MUSCLE_LABEL[filter].toLowerCase() : 'this filter'}`}
        action={
          onClearFilter ? (
            <button type="button" className="btn btn-sm" onClick={onClearFilter}>
              Show all records
            </button>
          ) : undefined
        }
      >
        Clear the muscle filter to view all trophies.
      </EmptyState>
    );
  }

  const openGroup = openId ? (groups.find((g) => g.id === openId) ?? null) : null;
  const inspectedSummary = inspectedId ? (overview.recent_sessions.find((s) => s.id === inspectedId) ?? null) : null;

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {shown.map((g) => {
        const trend = overview.e1rm_trends?.find((t) => t.exercise_id === g.id)?.points ?? [];
        const best = g.records.find((r) => r.flag === 'e1rm') ?? g.records[0];
        const bestShown = best ? prDisplay(best.value, best.unit, units) : null;
        return (
          <article key={g.id} className="card min-w-0 p-4">
            <button
              type="button"
              aria-haspopup="dialog"
              className="tactile -mx-2 block min-h-[44px] w-[calc(100%+1rem)] rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-surface/65"
              onClick={() => setOpenId(g.id)}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="block truncate text-[14.5px] font-semibold text-ink">{g.name}</span>
                  <span className="block text-[11.5px] text-ink-3">{g.latest ? `Latest ${fmtDate(g.latest)}` : 'No record yet'}</span>
                </span>
                <span className="flex shrink-0 -space-x-1">
                  {FLAG_ORDER.filter((flag) => g.records.some((r) => r.flag === flag)).map((flag) => (
                    <span key={flag} title={PR_LABEL[flag]}>
                      <PrMedal flag={flag} size={24} active />
                    </span>
                  ))}
                </span>
              </span>
              {best && bestShown ? (
                <span className="mt-2 block text-[26px] font-semibold leading-none text-ink">
                  <span className="num" title={best.flag === 'e1rm' ? 'Estimated one-rep max (Epley)' : undefined}>
                    {best.flag === 'e1rm' ? '~' : ''}
                    {fmtTrim(bestShown.value, bestShown.unit === 'reps' ? 0 : 1)} <span className="text-[13px] font-normal text-ink-3">{bestShown.unit}</span>
                  </span>{' '}
                  <span className="ml-1 text-[11px] font-medium uppercase tracking-[0.1em] text-ink-3">{PR_LABEL[best.flag]}</span>
                </span>
              ) : null}
              <span className="mt-1.5 inline-flex items-center gap-0.5 text-[11.5px] font-medium text-ink-3">
                Best sets &amp; history <ChevronRight size={12} aria-hidden />
              </span>
            </button>
            <E1rmSpark points={trend} name={g.name} units={units} />
            {g.records.length > 1 ? (
              <ul className="mt-2.5 flex flex-wrap gap-1.5">
                {g.records
                  .filter((r) => r !== best)
                  .map((r) => {
                    const shown = prDisplay(r.value, r.unit, units);
                    return (
                      <li key={`${r.flag}-${r.set_id}`} className="chip chip-gold num">
                        {PR_LABEL[r.flag]} {fmtTrim(shown.value, 1)} {shown.unit}
                      </li>
                    );
                  })}
              </ul>
            ) : null}
          </article>
        );
      })}
      <PrDetailSheet
        group={openGroup}
        overview={overview}
        units={units}
        onClose={() => setOpenId(null)}
        onOpenSession={(id) => {
          setOpenId(null);
          setInspectedId(id);
        }}
      />
      <SessionInspectorSheet
        sessionId={inspectedId}
        fallbackTitle={inspectedSummary?.title ?? 'Session'}
        fallbackDate={inspectedSummary?.local_date ?? null}
        hasActiveSession={overview.active_session !== null}
        onClose={() => setInspectedId(null)}
        onStarted={onStarted}
      />
    </div>
  );
}

type SessionSetDto = WorkoutSessionDto['blocks'][number]['sets'][number];

/** One exercise's records, each resolved to the set that earned it (weight × reps, e1RM, date) with a jump to its session. */
function PrDetailSheet({
  group,
  overview,
  units,
  onClose,
  onOpenSession,
}: {
  group: PrGroup | null;
  overview: TrainingOverviewDto;
  units: Units;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const records = group ? [...group.records].sort((a, b) => FLAG_ORDER.indexOf(a.flag) - FLAG_ORDER.indexOf(b.flag)) : [];
  const dates = new Set(records.map((r) => r.achieved_on));
  const ids = overview.recent_sessions.filter((s) => s.status === 'completed' && dates.has(s.local_date)).slice(0, 6).map((s) => s.id);
  const detail = useApi(group && ids.length > 0 ? `pr-sets:${ids.join(',')}` : null, (signal) => Promise.all(ids.map((id) => api.workouts.get(id, signal))));
  const bySet = useMemo(() => {
    const out = new Map<string, { session: WorkoutSessionDto; set: SessionSetDto }>();
    for (const session of detail.data ?? []) for (const block of session.blocks) for (const set of block.sets) out.set(set.id, { session, set });
    return out;
  }, [detail.data]);
  const trend = group ? (overview.e1rm_trends?.find((t) => t.exercise_id === group.id)?.points ?? []) : [];
  const history = [...trend].reverse().slice(0, 10);
  const best = records.find((r) => r.flag === 'e1rm') ?? records[0];
  const bestShown = best ? prDisplay(best.value, best.unit, units) : null;
  const unit = units.load_unit;

  return (
    <Sheet open={group !== null} onClose={onClose} eyebrow="Personal records" title={group?.name ?? 'Records'} width={540}>
      {group ? (
        <div className="space-y-6">
          {best && bestShown ? (
            <div className="border-y border-line py-4">
              <p className="eyebrow !text-[10px]">{PR_LABEL[best.flag]}</p>
              <p className="mt-1 text-[34px] font-semibold leading-none text-ink">
                <Num value={bestShown.value} decimals={bestShown.unit === 'reps' ? 0 : 1} unit={bestShown.unit} estimated={best.flag === 'e1rm'} why="Estimated one-rep max (Epley)" />
              </p>
              <p className="mt-1.5 text-[12px] text-ink-3">Set {fmtDate(best.achieved_on, { year: true })}</p>
            </div>
          ) : null}

          <section>
            <p className="eyebrow">Best sets</p>
            {records.length === 0 ? (
              <p className="mt-1.5 text-[13px] text-ink-3">No marks yet. The e1RM trend below comes from your logged sets.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line border-y border-line">
                {records.map((r) => {
                  const hit = bySet.get(r.set_id);
                  const shown = prDisplay(r.value, r.unit, units);
                  return (
                    <li key={`${r.flag}-${r.set_id}`} className="flex items-center gap-3 py-2.5">
                      <PrMedal flag={r.flag} size={22} active />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-[13.5px] font-semibold text-ink">{PR_LABEL[r.flag]}</span>
                          <span className="num text-[13.5px] text-ink">
                            {r.flag === 'e1rm' ? '~' : ''}
                            {fmtTrim(shown.value, shown.unit === 'reps' ? 0 : 1)} {shown.unit}
                          </span>
                          <span className="num text-[11.5px] text-ink-3">{fmtDate(r.achieved_on)}</span>
                        </span>
                        <span className="num block text-[12.5px] text-ink-2">
                          {hit ? (
                            <>
                              {setLoadText(hit.set, unit)} × {setQuantityText(hit.set)}
                              {hit.set.e1rm_kg !== null ? <span className="text-ink-3"> · e1RM ~{kgText(hit.set.e1rm_kg, unit)}</span> : null}
                            </>
                          ) : detail.loading ? (
                            <span className="text-ink-3">Loading the set…</span>
                          ) : (
                            <span className="text-ink-3" title="The set is in a session older than the recent list">Set details are older than the recent sessions</span>
                          )}
                        </span>
                      </span>
                      {hit ? (
                        <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => onOpenSession(hit.session.id)}>
                          Session <ChevronRight size={13} aria-hidden />
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section>
            <p className="eyebrow">e1RM history</p>
            {history.length === 0 ? (
              <p className="mt-1.5 text-[13px] text-ink-3">No e1RM history yet.</p>
            ) : (
              <ol className="mt-2 divide-y divide-line border-y border-line">
                {history.map((p, i) => {
                  const prev = history[i + 1];
                  const delta = prev ? kgToDisplay(p.e1rm_kg - prev.e1rm_kg, unit) : null;
                  return (
                    <li key={`${p.date}-${i}`} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
                      <span className="text-ink-2">{fmtDate(p.date, { year: true })}</span>
                      <span className="num flex items-baseline gap-3">
                        {delta !== null && Math.abs(delta) >= 0.05 ? (
                          <span className={cx('text-[11.5px]', delta > 0 ? 'text-ok' : 'text-ink-3')}>
                            {delta > 0 ? '+' : '−'}
                            {fmtTrim(Math.abs(delta), 1)}
                          </span>
                        ) : null}
                        <span className="font-semibold text-ink">~{kgText(p.e1rm_kg, unit)}</span>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>
      ) : null}
    </Sheet>
  );
}

function E1rmSpark({ points, name, units }: { points: readonly { date: string; e1rm_kg: number }[]; name: string; units: Units }) {
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(240);
  const W = Math.max(160, measuredW);
  const H = 56;
  if (points.length < 2) {
    return <p className="mt-3 border-t border-line pt-2 text-[11.5px] text-ink-3">{points.length === 1 ? 'Needs two sessions for a trend.' : 'No e1RM history yet.'}</p>;
  }
  const [lo, hi] = extent(points.map((p) => p.e1rm_kg), 0.18, 1);
  const x = linear([0, points.length - 1], [6, W - 6]);
  const y = linear([lo, hi], [H - 8, 8]);
  const pts = points.map((p, i) => ({ x: x(i), y: y(p.e1rm_kg) }));
  const line = linePath(pts);
  const area = `${line} L ${pts[pts.length - 1]!.x.toFixed(2)} ${(H - 4).toFixed(2)} L ${pts[0]!.x.toFixed(2)} ${(H - 4).toFixed(2)} Z`;
  const len = pathLength(pts);
  const first = points[0];
  const last = points[points.length - 1];
  return (
    <div ref={wrapRef} className="mt-3">
      <ScrubChart
        width={W}
        height={H}
        xs={pts.map((p) => p.x)}
        label={`${name} estimated one-rep max over ${points.length} sessions`}
        tipY={-38}
        tip={(i) => {
          const p = points[i];
          return p ? (
            <>
              {fmtDate(p.date)} · <span className="num font-semibold">~{kgText(p.e1rm_kg, units.load_unit)}</span>
            </>
          ) : null;
        }}
      >
        {(active) => (
          <>
            <path d={area} fill="var(--gold)" fillOpacity={0.12} />
            {active !== null && pts[active] ? <line x1={pts[active].x} x2={pts[active].x} y1={2} y2={H - 2} stroke="var(--ink-3)" strokeWidth={0.9} strokeDasharray="2 3" /> : null}
            <path
              className="arc-draw"
              d={line}
              fill="none"
              stroke="var(--gold)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={`${len} ${len}`}
              strokeDashoffset={0}
              style={{ ['--len' as string]: len } as CSSProperties}
            />
            {pts.map((p, i) => (
              <rect key={i} x={p.x - 2.5} y={p.y - 2.5} width={5} height={5} rx={1}
                fill={active === i ? 'var(--gold)' : 'var(--elevated)'} stroke="var(--gold)" strokeWidth={active === i ? 3 : 1.4} />
            ))}
          </>
        )}
      </ScrubChart>
      {first && last ? (
        <p className="mt-1 flex justify-between text-[10.5px] text-ink-3">
          <span>{fmtDate(first.date)}</span>
          <span className="num">
            {last.e1rm_kg >= first.e1rm_kg ? '+' : '−'}
            {kgText(Math.abs(last.e1rm_kg - first.e1rm_kg), units.load_unit)}
          </span>
          <span>{fmtDate(last.date)}</span>
        </p>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── recent sessions

const SET_TYPE_LABEL: Record<string, string> = {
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

function blockVolumeKg(block: WorkoutSessionDto['blocks'][number]): number {
  let sum = 0;
  for (const s of block.sets) {
    const load = s.effective_load_kg !== null ? Number(s.effective_load_kg) : NaN;
    if (Number.isFinite(load) && s.reps !== null) sum += load * s.reps;
  }
  return sum;
}

/** An abandoned session that never logged a set: an accidental start, hidden from Recent by default. */
export function isEmptyAbandoned(s: { status: string; set_count: number }): boolean {
  return s.status === 'abandoned' && s.set_count === 0;
}

type RecentFilter = 'all' | 'completed' | 'prs';

export function RecentSessions({ overview, onStarted }: { overview: TrainingOverviewDto; onStarted?: (sessionId: string) => void }) {
  const toast = useToast();
  const units = useUnits();
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RecentFilter>('all');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const inspectedSummary = inspectedId ? (overview.recent_sessions.find((s) => s.id === inspectedId) ?? null) : null;
  const emptyCount = overview.recent_sessions.filter(isEmptyAbandoned).length;
  const baseVisible = showEmpty ? overview.recent_sessions : overview.recent_sessions.filter((s) => !isEmptyAbandoned(s));
  const drafts = `${emptyCount} abandoned draft${emptyCount === 1 ? '' : 's'}`;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return baseVisible.filter((s) => {
      if (filter === 'completed' && s.status !== 'completed') return false;
      if (filter === 'prs' && s.pr_count <= 0) return false;
      if (!q) return true;
      const title = (s.title ?? 'Open session').toLowerCase();
      const dateStr = `${s.local_date} ${fmtDate(s.local_date)}`.toLowerCase();
      return title.includes(q) || dateStr.includes(q);
    });
  }, [baseVisible, filter, query]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setConfirmBulk(false);
  };

  const allVisibleSelected = visible.length > 0 && visible.every((s) => selectedIds.has(s.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visible.map((s) => s.id)));
    }
  };

  const handleBulkDelete = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0 || deleting) return;
    setDeleting(true);
    try {
      const res = await api.workouts.bulkRemove(ids);
      const count = res.count ?? ids.length;
      notifyDataChanged();
      toast.push({
        title: `${count} workout${count === 1 ? '' : 's'} deleted`,
        detail: 'Removed from history.',
        tone: 'ok',
      });
      exitSelectMode();
    } catch (cause) {
      toast.fail("Couldn't delete selected workouts", cause);
    } finally {
      setDeleting(false);
    }
  };

  if (overview.recent_sessions.length === 0) return <EmptyState title="No sessions yet">Finished sessions appear here.</EmptyState>;
  if (baseVisible.length === 0) {
    return (
      <EmptyState
        title="No completed workouts yet"
        action={
          <button type="button" className="btn btn-quiet btn-sm" aria-expanded={false} onClick={() => setShowEmpty(true)}>
            <ChevronDown size={14} aria-hidden /> Show {drafts}
          </button>
        }
      >
        Finished sessions appear here.
      </EmptyState>
    );
  }

  return (
    <>
      {/* Toolbar: search, filters, and bulk-select toggle */}
      <div className="mb-3 flex max-w-[920px] flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            type="search"
            className="input input-sm !pl-8"
            aria-label="Search recent sessions"
            placeholder="Search title or date…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Filter recent sessions">
          {(
            [
              { value: 'all', label: 'All' },
              { value: 'completed', label: 'Completed' },
              { value: 'prs', label: 'With PRs' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={filter === opt.value}
              data-on={filter === opt.value}
              data-tone="quiet"
              className="pill"
              onClick={() => setFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={cx('btn btn-sm', selectMode ? 'btn-primary' : 'btn-quiet')}
          aria-pressed={selectMode}
          onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
        >
          <CheckSquare size={14} aria-hidden /> {selectMode ? 'Done' : 'Select'}
        </button>
      </div>

      {/* Multi-select action bar */}
      {selectMode ? (
        <div className="animate-enter mb-3 flex max-w-[920px] flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface/65 px-3.5 py-2">
          <span className="num text-[13px] font-semibold text-ink">{selectedIds.size} selected</span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-quiet btn-sm" onClick={toggleSelectAll} disabled={visible.length === 0}>
              {allVisibleSelected ? 'Clear all' : 'Select all'}
            </button>
            <button
              type="button"
              className="btn btn-sm border-coral bg-coral-soft text-coral-ink hover:!border-coral-ink hover:!bg-coral-soft disabled:border-line disabled:bg-surface disabled:text-ink-3"
              disabled={selectedIds.size === 0 || deleting}
              onClick={() => setConfirmBulk(true)}
            >
              <Trash2 size={13} aria-hidden /> Delete selected
            </button>
          </div>
        </div>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState
          title="No matching workouts"
          action={
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
            >
              Reset filters
            </button>
          }
        >
          Try another search or filter.
        </EmptyState>
      ) : (
        <ul className="grid max-w-[920px] grid-cols-[auto_auto_auto_1fr_15px] gap-x-4 divide-y divide-line border-y border-line sm:grid-cols-[minmax(0,1fr)_auto_auto_auto_60px_15px] sm:gap-x-5">
          {visible.map((s) => {
            const completed = s.status === 'completed';
            const empty = isEmptyAbandoned(s);
            const parsed = splitWorkoutTitle(s.title ?? 'Open session');
            const checked = selectedIds.has(s.id);

            const content = (
              <>
                <div className="col-span-full flex min-w-0 items-center justify-between gap-3 sm:col-span-1 sm:justify-start sm:gap-4">
                  {selectMode ? (
                    <span
                      aria-hidden
                      className={cx(
                        'grid h-5 w-5 shrink-0 place-items-center rounded-[5px] border transition-colors',
                        checked ? 'border-accent bg-accent text-on-accent' : 'border-line-strong bg-elevated',
                      )}
                    >
                      {checked ? <Check size={13} strokeWidth={2.6} /> : null}
                    </span>
                  ) : null}
                  <span className="num order-2 shrink-0 text-[12px] text-ink-3 sm:order-1 sm:w-[88px] sm:text-[12.5px]">{fmtDate(s.local_date)}</span>
                  <span className={cx('order-1 min-w-0 flex-1 truncate text-[14.5px] sm:order-2', empty ? 'font-medium text-ink-3' : 'font-semibold text-ink')}>
                    {parsed.title || 'Open session'}
                    {parsed.schedule ? <span className="ml-2 text-[12px] font-normal text-ink-3">{parsed.schedule}</span> : null}
                    {!completed && !empty ? <span className="chip ml-2 align-middle">{titleCase(s.status.replace(/_/g, ' '))}</span> : null}
                  </span>
                </div>
                {empty ? (
                  <div className="col-span-5 text-[12.5px] text-ink-3 sm:col-span-5 sm:text-right">Abandoned · No sets logged</div>
                ) : (
                  <div className="col-span-5 grid grid-cols-subgrid items-center">
                    <span className="num text-[12.5px] text-ink-2 sm:text-[13px]">
                      {s.set_count} <span className="text-[12px] text-ink-3">sets</span>
                    </span>
                    <span className="num text-[12.5px] text-ink-2 sm:text-[13px]">
                      {formatVolume(s.volume_kg, units, { unit: false })} <span className="text-[12px] text-ink-3">{units.load_unit}</span>
                    </span>
                    <span className="num text-[12.5px] text-ink-2 sm:w-[62px] sm:text-right sm:text-[13px]">
                      {s.duration_s !== null ? fmtDuration(s.duration_s) : <Num value={null} unknownTip="No duration recorded" />}
                    </span>
                    <span className="flex min-w-0 sm:w-[60px] sm:justify-end">
                      {s.pr_count > 0 ? (
                        <span className="chip chip-gold num">
                          <IconTrophyCrest size={15} tone="gold" /> {s.pr_count}
                        </span>
                      ) : null}
                    </span>
                    {!selectMode ? <ChevronRight size={15} className="text-ink-3" aria-hidden /> : <span className="w-[15px]" aria-hidden />}
                  </div>
                )}
              </>
            );

            return (
              <li key={s.id} className="col-span-full grid grid-cols-subgrid">
                <button
                  type="button"
                  role={selectMode ? 'checkbox' : undefined}
                  aria-checked={selectMode ? checked : undefined}
                  onClick={() => (selectMode ? toggleSelect(s.id) : setInspectedId(s.id))}
                  className={cx(
                    'col-span-full grid grid-cols-subgrid items-center gap-y-1.5 rounded-xl py-3 text-left transition-colors sm:py-2.5',
                    selectMode && checked ? 'bg-accent-soft/45' : 'hover:bg-surface/65',
                  )}
                >
                  {content}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {emptyCount > 0 ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-3">
          {showEmpty ? null : (
            <span>
              <span className="num">{emptyCount}</span> empty abandoned session{emptyCount === 1 ? '' : 's'} hidden
            </span>
          )}
          <button type="button" className="link-target font-semibold text-ink-2 hover:text-ink" aria-expanded={showEmpty} onClick={() => setShowEmpty((v) => !v)}>
            {showEmpty ? `Hide ${drafts}` : 'Show'}
          </button>
        </p>
      ) : null}

      <ConfirmDialog
        open={confirmBulk}
        title={`Delete ${selectedIds.size} workout${selectedIds.size === 1 ? '' : 's'}?`}
        description="All sets, volume, and personal records from the selected sessions will be permanently removed."
        confirmLabel={`Delete ${selectedIds.size}`}
        tone="danger"
        busy={deleting}
        onConfirm={handleBulkDelete}
        onCancel={() => setConfirmBulk(false)}
      />

      <SessionInspectorSheet
        sessionId={inspectedId}
        fallbackTitle={inspectedSummary?.title ?? 'Session'}
        fallbackDate={inspectedSummary?.local_date ?? null}
        hasActiveSession={overview.active_session !== null}
        onClose={() => setInspectedId(null)}
        onStarted={onStarted}
      />
    </>
  );
}

interface SetEditDraft {
  setId: string;
  loadText: string;
  repsText: string;
  durationText: string;
  rirText: string;
  setType: string;
  isDuration: boolean;
  bodyweightOnly: boolean;
}

interface AddSetDraft {
  blockKey: string;
  exerciseId: string;
  variantId: string | null;
  loadMode: LoadMode;
  loadText: string;
  repsText: string;
  durationText: string;
  rirText: string;
  setType: SetType;
  isDuration: boolean;
}

function SessionInspectorSheet({
  sessionId,
  fallbackTitle,
  fallbackDate,
  hasActiveSession,
  onClose,
  onStarted,
}: {
  sessionId: string | null;
  fallbackTitle: string;
  fallbackDate: string | null;
  hasActiveSession: boolean;
  onClose: () => void;
  onStarted?: (sessionId: string) => void;
}) {
  const toast = useToast();
  const units = useUnits();
  const unit = units.load_unit;
  const steps = loadIncrements(unit);
  const detail = useApi(sessionId ? `workout-inspect:${sessionId}` : null, (signal) => api.workouts.get(sessionId!, signal));
  /** Progressive overload on the clone, in the lifter's load unit. */
  const [overload, setOverload] = useState(0);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<unknown>(null);

  // Metadata edit state
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaTitle, setMetaTitle] = useState('');
  const [metaDate, setMetaDate] = useState('');
  const [metaRpe, setMetaRpe] = useState('');
  const [metaNotes, setMetaNotes] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<unknown>(null);

  // Session reopen / delete state
  const [reopening, setReopening] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingSession, setDeletingSession] = useState(false);

  // Per-set edit / delete / add state
  const [editingSet, setEditingSet] = useState<SetEditDraft | null>(null);
  const [savingSet, setSavingSet] = useState(false);
  const [deletingSetId, setDeletingSetId] = useState<string | null>(null);
  const [addingBlock, setAddingBlock] = useState<AddSetDraft | null>(null);
  const [addingSet, setAddingSet] = useState(false);

  const session = detail.data && detail.data.id === sessionId ? detail.data : null;

  const handleClose = () => {
    setCloneError(null);
    setOverload(0);
    setEditingMeta(false);
    setMetaError(null);
    setEditingSet(null);
    setAddingBlock(null);
    setConfirmDelete(false);
    onClose();
  };

  const openMetaEditor = () => {
    if (!session) return;
    setMetaTitle(session.title ?? '');
    setMetaDate(session.local_date);
    setMetaRpe(session.session_rpe !== null ? String(session.session_rpe) : '');
    setMetaNotes(session.notes ?? '');
    setMetaError(null);
    setEditingMeta(true);
  };

  const saveMeta = async () => {
    if (!session || savingMeta) return;
    setSavingMeta(true);
    setMetaError(null);
    try {
      const rpeNum = toNumber(metaRpe);
      const patch: WorkoutSessionPatchInput = {
        title: metaTitle.trim() ? metaTitle.trim() : null,
        local_date: metaDate || session.local_date,
        session_rpe: rpeNum !== null ? Math.min(10, Math.max(1, rpeNum)) : null,
        notes: metaNotes.trim() ? metaNotes.trim() : null,
      };
      await api.workouts.update(session.id, patch);
      notifyDataChanged();
      detail.reload();
      setEditingMeta(false);
      toast.push({ title: 'Workout updated', tone: 'ok' });
    } catch (cause) {
      setMetaError(cause);
    } finally {
      setSavingMeta(false);
    }
  };

  const reopenSession = async () => {
    if (!session || reopening || hasActiveSession) return;
    setReopening(true);
    try {
      await api.workouts.finish(session.id, { action: 'reopen' });
      notifyDataChanged();
      toast.push({ title: 'Session reopened', detail: 'Continue logging sets live.', tone: 'ok' });
      handleClose();
      onStarted?.(session.id);
    } catch (cause) {
      toast.fail("Couldn't reopen session", cause);
    } finally {
      setReopening(false);
    }
  };

  const deleteSession = async () => {
    if (!session || deletingSession) return;
    setDeletingSession(true);
    try {
      await api.workouts.remove(session.id);
      notifyDataChanged();
      toast.push({ title: 'Workout deleted', tone: 'ok' });
      handleClose();
    } catch (cause) {
      toast.fail("Couldn't delete workout", cause);
    } finally {
      setDeletingSession(false);
    }
  };

  const beginEditSet = (set: SessionSetDto) => {
    const loadVal = setLoadValue(set, unit);
    setAddingBlock(null);
    setEditingSet({
      setId: set.id,
      loadText: loadVal !== null ? fmtTrim(loadVal, unit === 'kg' ? 2 : 1) : '',
      repsText: set.reps !== null ? String(set.reps) : '',
      durationText: set.duration_s !== null ? String(set.duration_s) : '',
      rirText: set.rir !== null ? fmtTrim(set.rir, 1) : '',
      setType: set.set_type,
      isDuration: set.duration_s !== null && set.reps === null,
      bodyweightOnly: set.load_mode === 'bodyweight_only',
    });
  };

  const saveEditedSet = async () => {
    if (!session || !editingSet || savingSet) return;
    setSavingSet(true);
    try {
      const loadNum = toNumber(editingSet.loadText);
      const repsNum = toNumber(editingSet.repsText);
      const rirNum = toNumber(editingSet.rirText);
      const rpeVal = rirNum === null ? null : Math.min(10, Math.max(0, Math.round((10 - rirNum) * 2) / 2));
      const patch: SetUpdateInput = {
        set_type: editingSet.setType,
        rpe: rpeVal,
      };
      if (!editingSet.bodyweightOnly) {
        if (loadNum !== null && loadNum >= 0) {
          patch.weight = loadNum;
          patch.load_unit = unit;
        } else {
          patch.weight = null;
        }
      }
      if (!editingSet.isDuration) {
        patch.reps = repsNum !== null ? Math.max(0, Math.round(repsNum)) : null;
      }
      await api.workouts.updateSet(session.id, editingSet.setId, patch);
      notifyDataChanged();
      detail.reload();
      setEditingSet(null);
      toast.push({ title: 'Set updated', tone: 'ok' });
    } catch (cause) {
      toast.fail("Couldn't update set", cause);
    } finally {
      setSavingSet(false);
    }
  };

  const removeSet = async (setId: string) => {
    if (!session || deletingSetId !== null) return;
    setDeletingSetId(setId);
    try {
      await api.workouts.deleteSet(session.id, setId);
      if (editingSet?.setId === setId) setEditingSet(null);
      notifyDataChanged();
      detail.reload();
      toast.push({ title: 'Set removed', tone: 'ok' });
    } catch (cause) {
      toast.fail("Couldn't remove set", cause);
    } finally {
      setDeletingSetId(null);
    }
  };

  const beginAddSet = (block: WorkoutSessionDto['blocks'][number], blockKey: string) => {
    const last = block.sets[block.sets.length - 1];
    const lastLoad = last ? setLoadValue(last, unit) : null;
    const isDuration = block.tracking_type === 'duration' || Boolean(last && last.duration_s !== null && last.reps === null);
    setEditingSet(null);
    setAddingBlock({
      blockKey,
      exerciseId: block.exercise_id,
      variantId: block.variant_id,
      loadMode: block.load_mode,
      loadText: lastLoad !== null ? fmtTrim(lastLoad, unit === 'kg' ? 2 : 1) : '',
      repsText: last?.reps != null ? String(last.reps) : isDuration ? '' : '8',
      durationText: last?.duration_s != null ? String(last.duration_s) : isDuration ? '45' : '',
      rirText: last?.rir != null ? fmtTrim(last.rir, 1) : '',
      setType: 'working',
      isDuration,
    });
  };

  const submitAddSet = async () => {
    if (!session || !addingBlock || addingSet) return;
    const loadNum = toNumber(addingBlock.loadText);
    const repsNum = toNumber(addingBlock.repsText);
    const durNum = toNumber(addingBlock.durationText);
    const rirNum = toNumber(addingBlock.rirText);

    if (!addingBlock.isDuration && (repsNum === null || repsNum < 1)) {
      toast.push({ title: 'Enter reps to add a set', tone: 'attn' });
      return;
    }
    if (addingBlock.isDuration && (durNum === null || durNum < 1)) {
      toast.push({ title: 'Enter duration in seconds to add a set', tone: 'attn' });
      return;
    }

    setAddingSet(true);
    try {
      const payload: SetInput = {
        client_set_id: uuid(),
        exercise_id: addingBlock.exerciseId,
        ...(addingBlock.variantId ? { variant_id: addingBlock.variantId } : {}),
        set_type: addingBlock.setType,
        load_mode: addingBlock.loadMode,
        ...(addingBlock.loadMode !== 'bodyweight_only' && loadNum !== null && loadNum >= 0 ? { load: { value: loadNum, unit } } : {}),
        ...(addingBlock.isDuration && durNum !== null ? { duration_s: Math.round(durNum) } : repsNum !== null ? { reps: Math.round(repsNum) } : {}),
        ...(rirNum !== null ? { rir: Math.min(10, Math.max(0, rirNum)) } : {}),
      };
      await api.workouts.addSets(session.id, [payload]);
      notifyDataChanged();
      detail.reload();
      setAddingBlock(null);
      toast.push({ title: 'Set added', tone: 'ok' });
    } catch (cause) {
      toast.fail("Couldn't add set", cause);
    } finally {
      setAddingSet(false);
    }
  };

  const cloneSession = async () => {
    if (!session || cloning || hasActiveSession) return;
    setCloning(true);
    setCloneError(null);
    try {
      const res = await api.workouts.start({
        clone_session_id: session.id,
        ...(overload > 0 ? { overload_kg: Number(displayToKg(overload, unit).toFixed(4)) } : {}),
      });
      notifyDataChanged();
      toast.push({
        title: `Cloned ${splitWorkoutTitle(session.title ?? 'session').title || 'session'}${overload > 0 ? ` at +${fmtTrim(overload, 1)} ${unit}` : ''}`,
        detail: sessionStartDetail(res.session),
        tone: 'ok',
      });
      handleClose();
      onStarted?.(res.session.id);
    } catch (cause) {
      setCloneError(cause);
      toast.fail("Couldn't clone the session", cause);
    } finally {
      setCloning(false);
    }
  };

  return (
    <>
      <Sheet
        open={sessionId !== null}
        onClose={handleClose}
        eyebrow={session ? fmtDate(session.local_date, { year: true }) : fallbackDate ? fmtDate(fallbackDate, { year: true }) : 'Completed session'}
        title={splitWorkoutTitle(session?.title ?? fallbackTitle).full || 'Session'}
        width={600}
        footer={
          session ? (
            <div className="space-y-2.5">
              {cloneError ? <InlineError error={cloneError} /> : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Progressive overload">
                  {[0, steps.small, steps.large].map((step) => (
                    <button key={step} type="button" role="radio" aria-checked={overload === step} data-on={overload === step} data-tone="quiet" className="pill num" onClick={() => setOverload(step)}>
                      {step === 0 ? 'Same' : `+${fmtTrim(step, 1)} ${unit}`}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-primary tactile"
                  disabled={cloning || hasActiveSession}
                  title={hasActiveSession ? 'Finish or abandon your active session first' : undefined}
                  onClick={() => void cloneSession()}
                >
                  {cloning ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />} Clone to new session
                </button>
              </div>
              {hasActiveSession ? <p className="text-[12px] text-ink-3">Finish your live session before cloning a new one.</p> : null}
            </div>
          ) : undefined
        }
      >
        {detail.initial || (detail.loading && !session) ? (
          <SkeletonRows rows={6} />
        ) : !session ? (
          <LoadError error={detail.error} what="this session" onRetry={detail.reload} />
        ) : (
          <div className="space-y-5">
            {/* Session management actions */}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => (editingMeta ? setEditingMeta(false) : openMetaEditor())}>
                <Pencil size={13} aria-hidden /> {editingMeta ? 'Cancel edit' : 'Edit details'}
              </button>
              {session.status === 'completed' && !hasActiveSession ? (
                <button type="button" className="btn btn-quiet btn-sm" disabled={reopening} onClick={() => void reopenSession()}>
                  {reopening ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} aria-hidden />} Reopen session
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-quiet btn-sm ml-auto text-coral-ink hover:bg-coral-soft"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={13} aria-hidden /> Delete
              </button>
            </div>

            {/* Inline metadata editor */}
            {editingMeta ? (
              <div className="animate-enter space-y-3 border-l-2 border-accent pl-3.5 py-1">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block sm:col-span-2">
                    <span className="label">Title</span>
                    <input className="input input-sm" value={metaTitle} maxLength={120} placeholder="Session title" onChange={(e) => setMetaTitle(e.target.value)} />
                  </label>
                  <label className="block">
                    <span className="label">Date</span>
                    <input type="date" className="input input-sm" max={localDate()} value={metaDate} onChange={(e) => setMetaDate(e.target.value)} />
                  </label>
                  <label className="block">
                    <span className="label">Session RPE (1–10)</span>
                    <input
                      className="input input-sm input-num"
                      inputMode="decimal"
                      placeholder="e.g. 8"
                      value={metaRpe}
                      onChange={(e) => setMetaRpe(e.target.value)}
                    />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className="label">Notes</span>
                    <input className="input input-sm" value={metaNotes} maxLength={2000} placeholder="How the session felt…" onChange={(e) => setMetaNotes(e.target.value)} />
                  </label>
                </div>
                {metaError ? <InlineError error={metaError} /> : null}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-primary btn-sm tactile" disabled={savingMeta} onClick={() => void saveMeta()}>
                    {savingMeta ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Save details
                  </button>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditingMeta(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            <dl className="grid grid-cols-2 gap-4 border-y border-line py-4 sm:grid-cols-4">
              <Stat label="Sets">
                <span className="num">{session.summary.set_count}</span>
              </Stat>
              <Stat label="Volume">
                <span className="num">
                  {formatVolume(session.summary.volume_kg, units, { unit: false })} <span className="text-[13px] font-normal text-ink-3">{unit}</span>
                </span>
              </Stat>
              <Stat label="Duration">
                <span className="num">
                  {session.summary.duration_s ? fmtDuration(session.summary.duration_s) : <Num value={null} unknownTip="No duration recorded" />}
                </span>
              </Stat>
              <Stat label="PRs">
                <span className={cx('num', session.summary.pr_count > 0 && 'text-gold-ink')}>{session.summary.pr_count}</span>
              </Stat>
            </dl>

            {!editingMeta && (session.session_rpe !== null || session.notes) ? (
              <div className="border-l-2 border-line-strong pl-3.5 text-[13px] leading-snug text-ink-2">
                {session.session_rpe !== null ? (
                  <p className="num text-[12px] font-semibold uppercase tracking-[0.08em] text-ink-3">Session RPE {fmtTrim(session.session_rpe, 1)}</p>
                ) : null}
                {session.notes ? <p className={session.session_rpe !== null ? 'mt-1' : undefined}>{session.notes}</p> : null}
              </div>
            ) : null}

            {session.adherence ? <AdherenceSummary adherence={session.adherence} plan={readPlan(session.plan)} /> : null}

            {session.status === 'completed' ? (
              <div>
                <SaveTemplateInline key={session.id} session={session} />
                <p className="mt-1.5 text-[12px] text-ink-3">Saved templates appear under Start.</p>
              </div>
            ) : null}

            {session.blocks.length === 0 ? (
              <EmptyState title="No sets logged">This session has no logged sets.</EmptyState>
            ) : (
              <div className="space-y-5">
                {session.blocks.map((block) => {
                  const vol = blockVolumeKg(block);
                  const blockKey = `${block.block_index}-${block.exercise_id}`;
                  const isAddingHere = addingBlock?.blockKey === blockKey;
                  const canEditSets = session.status === 'completed' || session.status === 'in_progress';

                  return (
                    <section key={blockKey}>
                      <header className="flex items-baseline justify-between gap-3 pb-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[15px] font-semibold text-ink">{block.exercise_name}</h3>
                          {block.variant_name ? <p className="truncate text-[12px] text-ink-3">{block.variant_name}</p> : null}
                        </div>
                        <span className="num shrink-0 text-[12px] text-ink-3">
                          {block.sets.length} set{block.sets.length === 1 ? '' : 's'}
                          {vol > 0 ? ` · ${formatVolume(vol, units)}` : ''}
                        </span>
                      </header>
                      <ol className="divide-y divide-line border-y border-line">
                        {block.sets.map((set, i) => {
                          const isEditingThis = editingSet?.setId === set.id;
                          return (
                            <li key={set.id} className="py-2.5">
                              {isEditingThis && editingSet ? (
                                <div className="animate-enter space-y-2.5 border-l-2 border-accent pl-3 py-0.5">
                                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                    {!editingSet.bodyweightOnly ? (
                                      <label className="block">
                                        <span className="label">Load ({unit})</span>
                                        <input
                                          className="input input-sm input-num"
                                          inputMode="decimal"
                                          value={editingSet.loadText}
                                          onChange={(e) => setEditingSet({ ...editingSet, loadText: e.target.value })}
                                        />
                                      </label>
                                    ) : null}
                                    {!editingSet.isDuration ? (
                                      <label className="block">
                                        <span className="label">Reps</span>
                                        <input
                                          className="input input-sm input-num"
                                          inputMode="numeric"
                                          value={editingSet.repsText}
                                          onChange={(e) => setEditingSet({ ...editingSet, repsText: e.target.value })}
                                        />
                                      </label>
                                    ) : null}
                                    <label className="block">
                                      <span className="label">RIR</span>
                                      <input
                                        className="input input-sm input-num"
                                        inputMode="decimal"
                                        placeholder="0–5"
                                        value={editingSet.rirText}
                                        onChange={(e) => setEditingSet({ ...editingSet, rirText: e.target.value })}
                                      />
                                    </label>
                                    <label className="block">
                                      <span className="label">Type</span>
                                      <select
                                        className="input input-sm"
                                        value={editingSet.setType}
                                        onChange={(e) => setEditingSet({ ...editingSet, setType: e.target.value })}
                                      >
                                        {SET_TYPES.map((st) => (
                                          <option key={st.value} value={st.value}>
                                            {st.label}
                                          </option>
                                        ))}
                                        {!SET_TYPES.some((st) => st.value === editingSet.setType) ? (
                                          <option value={editingSet.setType}>{SET_TYPE_LABEL[editingSet.setType] ?? editingSet.setType}</option>
                                        ) : null}
                                      </select>
                                    </label>
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    <button type="button" className="btn btn-primary btn-sm tactile" disabled={savingSet} onClick={() => void saveEditedSet()}>
                                      {savingSet ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Save
                                    </button>
                                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditingSet(null)}>
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <div className="flex items-center gap-2">
                                    <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
                                    <span className="num min-w-0 flex-1 text-[14px] font-semibold text-ink">
                                      {setLoadText(set, unit)} × {setQuantityText(set)}{' '}
                                      <span className="ml-1 text-[12px] font-normal text-ink-3">
                                        {SET_TYPE_LABEL[set.set_type] ?? set.set_type}
                                        {set.rir !== null ? ` · RIR ${fmtTrim(set.rir, 1)}` : ''}
                                      </span>
                                    </span>
                                    {set.pr_flags.map((flag) => (
                                      <span key={flag} title={`Personal record: ${PR_LABEL[flag]}`} className="shrink-0">
                                        <PrMedal flag={flag} size={16} />
                                      </span>
                                    ))}
                                    <span className="hidden shrink-0 text-[12px] text-ink-2 sm:inline">
                                      <Num value={loadValue(set.e1rm_kg, units)} decimals={1} unit={unit} estimated why="Estimated one-rep max (Epley)" unknownTip="No e1RM for this set" />
                                    </span>
                                    {canEditSets ? (
                                      <span className="flex shrink-0 items-center gap-0.5">
                                        <button
                                          type="button"
                                          className="btn btn-quiet btn-icon btn-sm"
                                          aria-label={`Edit set ${i + 1} of ${block.exercise_name}`}
                                          onClick={() => beginEditSet(set)}
                                        >
                                          <Pencil size={13} />
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn-quiet btn-icon btn-sm"
                                          aria-label={`Delete set ${i + 1} of ${block.exercise_name}`}
                                          disabled={deletingSetId === set.id}
                                          onClick={() => void removeSet(set.id)}
                                        >
                                          {deletingSetId === set.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                                        </button>
                                      </span>
                                    ) : null}
                                  </div>
                                  {set.notes ? <p className="mt-1 pl-7 text-[12px] text-ink-3">{set.notes}</p> : null}
                                </>
                              )}
                            </li>
                          );
                        })}
                      </ol>

                      {canEditSets ? (
                        isAddingHere && addingBlock ? (
                          <div className="animate-enter mt-2.5 space-y-2.5 border-l-2 border-accent pl-3 py-1">
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                              {addingBlock.loadMode !== 'bodyweight_only' ? (
                                <label className="block">
                                  <span className="label">Load ({unit})</span>
                                  <input
                                    className="input input-sm input-num"
                                    inputMode="decimal"
                                    value={addingBlock.loadText}
                                    onChange={(e) => setAddingBlock({ ...addingBlock, loadText: e.target.value })}
                                  />
                                </label>
                              ) : null}
                              {addingBlock.isDuration ? (
                                <label className="block">
                                  <span className="label">Seconds</span>
                                  <input
                                    className="input input-sm input-num"
                                    inputMode="numeric"
                                    value={addingBlock.durationText}
                                    onChange={(e) => setAddingBlock({ ...addingBlock, durationText: e.target.value })}
                                  />
                                </label>
                              ) : (
                                <label className="block">
                                  <span className="label">Reps</span>
                                  <input
                                    className="input input-sm input-num"
                                    inputMode="numeric"
                                    value={addingBlock.repsText}
                                    onChange={(e) => setAddingBlock({ ...addingBlock, repsText: e.target.value })}
                                  />
                                </label>
                              )}
                              <label className="block">
                                <span className="label">RIR</span>
                                <input
                                  className="input input-sm input-num"
                                  inputMode="decimal"
                                  placeholder="0–5"
                                  value={addingBlock.rirText}
                                  onChange={(e) => setAddingBlock({ ...addingBlock, rirText: e.target.value })}
                                />
                              </label>
                              <label className="block">
                                <span className="label">Type</span>
                                <select
                                  className="input input-sm"
                                  value={addingBlock.setType}
                                  onChange={(e) => setAddingBlock({ ...addingBlock, setType: e.target.value as SetType })}
                                >
                                  {SET_TYPES.map((st) => (
                                    <option key={st.value} value={st.value}>
                                      {st.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <button type="button" className="btn btn-primary btn-sm tactile" disabled={addingSet} onClick={() => void submitAddSet()}>
                                {addingSet ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Add set
                              </button>
                              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setAddingBlock(null)}>
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button type="button" className="btn btn-quiet btn-sm mt-2" onClick={() => beginAddSet(block, blockKey)}>
                            <Plus size={13} aria-hidden /> Add set
                          </button>
                        )
                      ) : null}
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Sheet>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this workout?"
        description="This permanently removes the session and all of its logged sets from your history."
        confirmLabel="Delete workout"
        tone="danger"
        busy={deletingSession}
        onConfirm={deleteSession}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
