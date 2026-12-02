'use client';

import { ArrowLeft, ArrowRight, Bookmark, Calendar, CalendarClock, ChevronDown, ChevronRight, Copy, LayoutList, Loader2, Pencil, Play, Plus, X } from 'lucide-react';
import { useId, useMemo, useState, type CSSProperties } from 'react';
import type { WorkoutSessionDto } from '@cadence/contracts';
import { api, notifyDataChanged, type PlannedExerciseDto, type TrainingOverviewDto } from '../../lib/client/api';
import { addDays, daysBetween, fmtDate, fmtDuration, fmtTrim, localDate, splitWorkoutTitle, titleCase } from '../../lib/client/format';
import { extent, linear, linePath } from '../../lib/client/geometry';
import { useApi } from '../../lib/client/hooks';
import { groupsForExercise, MUSCLE_LABEL, MUSCLES, muscleLoad, type Muscle } from '../../lib/client/muscles';
import { alternativesText, DRIFT_LABEL, plannedName, plannedTitle, prescriptionExtras, SCHEDULE_LABEL, setsRepsText } from '../../lib/client/programs';
import { displayToKg, formatVolume, kgToDisplay, loadIncrements, loadValue, useUnits, type Units } from '../../lib/client/units';
import { pathLength, ScrubChart, useContainerWidth } from '../charts/Scrub';
import { useCoach } from '../coach/CoachProvider';
import { IconBarbell, IconCoach, IconTrophyCrest, PR_LABEL, PrMedal, type PrFlagKind } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { Card, cx, EmptyState, InlineError, LoadError, Sheet, Skeleton, SkeletonRows } from '../ui/kit';
import { AdherenceSummary } from './Adherence';
import { CycleWheel } from './CycleWheel';
import { kgText, setLoadText, setQuantityText } from './live';
import { MuscleMap } from './MuscleMap';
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

export function MuscleSection({ overview, selected, onSelect }: { overview: TrainingOverviewDto; selected: Muscle | null; onSelect: (m: Muscle | null) => void }) {
  const coach = useCoach();
  const units = useUnits();
  const load = useMemo(() => muscleLoad(overview.weekly_sets_by_muscle, overview.muscle_volume_7d), [overview.weekly_sets_by_muscle, overview.muscle_volume_7d]);
  const recentIds = overview.recent_sessions.filter((s) => s.status === 'completed').slice(0, 5).map((s) => s.id);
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
  const max = Math.max(1, ...MUSCLES.map((m) => load.sets[m]));
  const total = MUSCLES.reduce((n, m) => n + load.sets[m], 0);
  const sel = selected;
  const f = sel ? fresh.get(sel) : undefined;
  const daysSince = f ? daysBetween(f.date, today) : null;

  return (
    <div className="grid gap-8 lg:grid-cols-12">
      <Card tone="sunken" className="self-start lg:col-span-5">
        <MuscleMap sets={load.sets} selected={selected} onSelect={onSelect} />
        <p className="mt-3 text-center text-[11.5px] text-ink-3">7-day working sets. Tap any group.</p>
      </Card>

      <div className="min-w-0 lg:col-span-7">
        {sel ? (
          <div className="animate-enter border-t border-line pt-5 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-1" key={sel}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="eyebrow">Inspecting</p>
                <h3 className="display mt-0.5 text-[30px] leading-none sm:text-[34px]">{MUSCLE_LABEL[sel]}</h3>
              </div>
              <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Clear the muscle filter" onClick={() => onSelect(null)}>
                <X size={15} />
              </button>
            </div>
            <dl className="mt-5 grid grid-cols-3 gap-4 border-y border-line py-4">
              <Stat label="Sets · 7d">
                <Num value={load.sets[sel]} />
              </Stat>
              <Stat label="Tonnage · 7d">
                <Num value={loadValue(load.volume[sel], units)} unit={units.load_unit} unknownTip="Primary mover volume not reported" />
              </Stat>
              <Stat label="Last trained">
                <Num value={daysSince} unit="d ago" estimated why="Matched from your last five sessions" unknownTip={detail.loading ? 'Loading…' : 'Not in last five sessions'} />
              </Stat>
            </dl>
            <p className="mt-4 text-[13px] leading-snug text-ink-2">
              {f ? (
                <>
                  {fmtDate(f.date)} · {f.exercises.join(', ')}.{' '}
                  {daysSince !== null && daysSince <= 1 ? 'Recovering.' : daysSince !== null && daysSince >= 4 ? 'Fresh.' : 'Likely ready.'}
                </>
              ) : detail.error ? (
                'Recent sessions unavailable.'
              ) : (
                'No matching exercise in last five sessions.'
              )}
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary tactile"
                onClick={() =>
                  coach.ask(
                    `My ${MUSCLE_LABEL[sel].toLowerCase()} had ${load.sets[sel]} working sets${load.volume[sel] !== null ? ` and ${formatVolume(load.volume[sel] ?? 0, units)} of volume` : ''} in the last 7 days${daysSince !== null ? `, last trained about ${daysSince} day${daysSince === 1 ? '' : 's'} ago` : ''}. Is that enough, and what should I add next session?`,
                    'strength',
                  )
                }
              >
                <IconCoach size={16} /> Ask Coach about {MUSCLE_LABEL[sel].toLowerCase()}
              </button>
              <button type="button" className="btn tactile" onClick={() => coach.runInstrument('finisher', sel)}>
                Build a {MUSCLE_LABEL[sel].toLowerCase()} finisher
              </button>
            </div>
          </div>
        ) : (
          <div>
            <ul className="space-y-1.5">
              {[...MUSCLES]
                .sort((a, b) => load.sets[b] - load.sets[a])
                .map((m) => (
                  <li key={m}>
                    <button type="button" className="tactile flex min-h-11 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-surface/70" onClick={() => onSelect(m)}>
                      <span className="w-[88px] shrink-0 text-[13.5px] font-medium sm:w-[92px]">{MUSCLE_LABEL[m]}</span>
                      <span className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-sunken">
                        <span
                          className="absolute inset-0 origin-left rounded-full bg-accent transition-transform duration-500 ease-out"
                          style={{ transform: `scaleX(${Math.min(1, load.sets[m] / max)})` }}
                        />
                      </span>
                      <span className="num w-[58px] shrink-0 text-right text-[13px] text-ink-2">
                        {load.sets[m]} <span className="text-[12px] text-ink-3">sets</span>
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
            <p className="mt-4 border-t border-line pt-3 text-[12px] leading-snug text-ink-3">
              <span className="num">{total}</span> working sets this week
              {load.other.length > 0 ? ` · ${load.other.map(([k, n]) => `${k.replace(/_/g, ' ')} ${n}`).join(', ')}` : ''}.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow !text-[10px]">{label}</dt>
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

export function RecentSessions({ overview, onStarted }: { overview: TrainingOverviewDto; onStarted?: (sessionId: string) => void }) {
  const units = useUnits();
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);
  const inspectedSummary = inspectedId ? (overview.recent_sessions.find((s) => s.id === inspectedId) ?? null) : null;
  const emptyCount = overview.recent_sessions.filter(isEmptyAbandoned).length;
  const visible = showEmpty ? overview.recent_sessions : overview.recent_sessions.filter((s) => !isEmptyAbandoned(s));
  const drafts = `${emptyCount} abandoned draft${emptyCount === 1 ? '' : 's'}`;

  if (overview.recent_sessions.length === 0) return <EmptyState title="No sessions yet">Finished sessions appear here.</EmptyState>;
  if (visible.length === 0) {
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
      <ul className="grid max-w-[920px] grid-cols-[auto_auto_auto_1fr_15px] gap-x-4 divide-y divide-line border-y border-line sm:grid-cols-[minmax(0,1fr)_auto_auto_auto_60px_15px] sm:gap-x-5">
        {visible.map((s) => {
          const completed = s.status === 'completed';
          const empty = isEmptyAbandoned(s);
          const parsed = splitWorkoutTitle(s.title ?? 'Open session');
          const content = (
            <>
              <div className="col-span-full flex min-w-0 items-baseline justify-between gap-3 sm:col-span-1 sm:items-center sm:justify-start sm:gap-5">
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
                  {completed ? <ChevronRight size={15} className="text-ink-3" aria-hidden /> : <span className="w-[15px]" aria-hidden />}
                </div>
              )}
            </>
          );

          return (
            <li key={s.id} className="col-span-full grid grid-cols-subgrid">
              {completed ? (
                <button
                  type="button"
                  onClick={() => setInspectedId(s.id)}
                  className="col-span-full grid grid-cols-subgrid items-center gap-y-1.5 rounded-xl py-3 text-left transition-colors hover:bg-surface/65 sm:py-2.5"
                >
                  {content}
                </button>
              ) : (
                <div className="col-span-full grid grid-cols-subgrid items-center gap-y-1.5 py-3 sm:py-2.5">{content}</div>
              )}
            </li>
          );
        })}
      </ul>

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

  const session = detail.data && detail.data.id === sessionId ? detail.data : null;

  const handleClose = () => {
    setCloneError(null);
    setOverload(0);
    onClose();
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
    <Sheet
      open={sessionId !== null}
      onClose={handleClose}
      eyebrow={session ? fmtDate(session.local_date, { year: true }) : fallbackDate ? fmtDate(fallbackDate, { year: true }) : 'Completed session'}
      title={splitWorkoutTitle(session?.title ?? fallbackTitle).full || 'Session'}
      width={580}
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
            {hasActiveSession ? <p className="text-[11.5px] text-ink-3">Finish or abandon your live session before cloning a new one.</p> : null}
          </div>
        ) : undefined
      }
    >
      {detail.initial || (detail.loading && !session) ? (
        <SkeletonRows rows={6} />
      ) : !session ? (
        <LoadError error={detail.error} what="this session" onRetry={detail.reload} />
      ) : (
        <div className="space-y-6">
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

          {session.session_rpe !== null || session.notes ? (
            <div className="border-l-2 border-line-strong pl-3.5 text-[13px] leading-snug text-ink-2">
              {session.session_rpe !== null ? (
                <p className="num text-[11.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">Session RPE {fmtTrim(session.session_rpe, 1)}</p>
              ) : null}
              {session.notes ? <p className={session.session_rpe !== null ? 'mt-1' : undefined}>{session.notes}</p> : null}
            </div>
          ) : null}

          {session.adherence ? <AdherenceSummary adherence={session.adherence} plan={readPlan(session.plan)} /> : null}

          {session.status === 'completed' ? (
            <div>
              <SaveTemplateInline key={session.id} session={session} />
              <p className="mt-1.5 text-[11.5px] text-ink-3">Saved templates appear in Quick start.</p>
            </div>
          ) : null}

          {session.blocks.length === 0 ? (
            <EmptyState title="No sets logged">This session has no completed sets.</EmptyState>
          ) : (
            <div className="space-y-5">
              {session.blocks.map((block) => {
                const vol = blockVolumeKg(block);
                return (
                  <section key={`${block.block_index}-${block.exercise_id}`}>
                    <header className="flex items-baseline justify-between gap-3 pb-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-[15px] font-semibold text-ink">{block.exercise_name}</h3>
                        {block.variant_name ? <p className="truncate text-[11.5px] text-ink-3">{block.variant_name}</p> : null}
                      </div>
                      <span className="num shrink-0 text-[12px] text-ink-3">
                        {block.sets.length} set{block.sets.length === 1 ? '' : 's'}
                        {vol > 0 ? ` · ${formatVolume(vol, units)}` : ''}
                      </span>
                    </header>
                    <ol className="divide-y divide-line border-y border-line">
                      {block.sets.map((set, i) => (
                        <li key={set.id} className="py-2.5">
                          <div className="flex items-center gap-2.5">
                            <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
                            <span className="num min-w-0 flex-1 text-[14px] font-semibold text-ink">
                              {setLoadText(set, unit)} × {setQuantityText(set)}{' '}
                              <span className="ml-1 text-[11.5px] font-normal text-ink-3">
                                {SET_TYPE_LABEL[set.set_type] ?? set.set_type}
                                {set.rir !== null ? ` · RPE ${fmtTrim(10 - set.rir, 1)}` : ''}
                              </span>
                            </span>
                            {set.pr_flags.map((flag) => (
                              <span key={flag} title={`Personal record: ${PR_LABEL[flag]}`} className="shrink-0">
                                <PrMedal flag={flag} size={16} />
                              </span>
                            ))}
                            <span className="shrink-0 text-[12px] text-ink-2">
                              <Num value={loadValue(set.e1rm_kg, units)} decimals={1} unit={unit} estimated why="Estimated one-rep max (Epley)" unknownTip="No e1RM for this set" />
                            </span>
                          </div>
                          {set.notes ? <p className="mt-1 pl-7 text-[12px] text-ink-3">{set.notes}</p> : null}
                        </li>
                      ))}
                    </ol>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
