'use client';

import { ArrowLeft, ArrowRight, Bookmark, Calendar, ChevronRight, Copy, Loader2, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { useId, useMemo, useState, type CSSProperties } from 'react';
import type { WorkoutSessionDto } from '@cadence/contracts';
import { api, notifyDataChanged, type TrainingOverviewDto } from '../../lib/client/api';
import { daysBetween, fmt, fmtDate, fmtDuration, fmtTrim, localDate, titleCase } from '../../lib/client/format';
import { extent, linear, linePath } from '../../lib/client/geometry';
import { useApi } from '../../lib/client/hooks';
import { groupsForExercise, MUSCLE_LABEL, MUSCLES, muscleLoad, type Muscle } from '../../lib/client/muscles';
import { describeLoad } from '../../lib/client/training-math';
import { pathLength, ScrubChart, useContainerWidth } from '../charts/Scrub';
import { useCoach } from '../coach/CoachProvider';
import { IconCoach, PR_LABEL, PrMedal, type PrFlagKind } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { cx, EmptyState, Field, InlineError, LoadError, Sheet, SkeletonRows } from '../ui/kit';
import { CycleWheel } from './CycleWheel';
import { MuscleMap } from './MuscleMap';
import { SaveTemplateInline, useSavedTemplates, type SavedTemplateRef } from './SessionRecap';

type Template = NonNullable<TrainingOverviewDto['template']>;
type TemplateDay = Template['days'][number];

interface Planned {
  name: string;
  sets: number | null;
  reps: number | null;
}

function plannedOf(day: TemplateDay): Planned[] {
  return day.planned_exercises.flatMap((p) => {
    if (typeof p !== 'object' || p === null) return [];
    const rec = p as { exercise_slug?: unknown; sets?: unknown; reps?: unknown };
    if (typeof rec.exercise_slug !== 'string') return [];
    return [{ name: titleCase(rec.exercise_slug.replace(/-/g, ' ')), sets: typeof rec.sets === 'number' ? rec.sets : null, reps: typeof rec.reps === 'number' ? rec.reps : null }];
  });
}

// ─────────────────────────────────────────────────────────────── start

export function StartCard({ overview, onStarted }: { overview: TrainingOverviewDto; onStarted: (sessionId: string) => void }) {
  const toast = useToast();
  const today = localDate();
  const [workoutDate, setWorkoutDate] = useState(today);
  const [busy, setBusy] = useState<string | null>(null);
  const [overload, setOverload] = useState(2.5);
  const next = overview.next_planned;
  const day = overview.template?.days.find((d) => d.id === next?.template_day_id) ?? null;
  const planned = day ? plannedOf(day) : [];
  const lastDone = overview.recent_sessions.find((s) => s.status === 'completed') ?? null;
  const isBackdated = workoutDate !== today;
  const saved = useSavedTemplates(overview);
  const splitDays = (overview.template?.days ?? []).filter((d) => d.id !== next?.template_day_id).sort((a, b) => a.cycle_position - b.cycle_position);
  const savedInput = (t: SavedTemplateRef): Parameters<typeof api.workouts.start>[0] | null =>
    t.template_day_id ? { template_day_id: t.template_day_id } : t.source_session_id ? { clone_session_id: t.source_session_id } : null;

  const start = async (key: string, input: Parameters<typeof api.workouts.start>[0], title: string) => {
    setBusy(key);
    try {
      const payload: Parameters<typeof api.workouts.start>[0] = isBackdated
        ? { ...input, started_at: `${workoutDate}T12:00:00.000Z` }
        : input;
      const res = await api.workouts.start(payload);
      notifyDataChanged();
      toast.push({
        title,
        detail: isBackdated ? `Backdated to ${fmtDate(workoutDate)}` : 'Rest timer and plate loader are ready',
        tone: 'ok',
      });
      onStarted(res.session.id);
    } catch (error) {
      toast.fail("Couldn't start the session", error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="kinetic overflow-hidden rounded-lg border border-line bg-bg text-ink">
      <div className="grid gap-px bg-line md:grid-cols-12">
        <div className="min-w-0 bg-bg px-5 py-6 sm:px-7 md:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="eyebrow !text-accent">
              Next up
              {next ? (
                <span className="num ml-2 text-ink-3">
                  cycle {next.cycle_number} · session {next.cycle_position}/{next.cycle_length}
                </span>
              ) : null}
            </p>
            <div className="flex items-center gap-1.5">
              <label className="relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink">
                <Calendar size={12} className={isBackdated ? 'text-accent' : 'text-ink-3'} aria-hidden />
                <span className="sr-only">Workout date</span>
                <span className={cx('num font-medium', isBackdated && 'text-accent')}>{isBackdated ? fmtDate(workoutDate) : 'Today'}</span>
                <input
                  type="date"
                  value={workoutDate}
                  max={today}
                  aria-label="Workout date"
                  onChange={(e) => {
                    if (e.target.value && e.target.value <= today) setWorkoutDate(e.target.value);
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </label>
              {isBackdated ? (
                <button type="button" className="btn btn-quiet btn-sm !min-h-[32px] !px-2 !text-[11.5px]" onClick={() => setWorkoutDate(today)}>
                  Today
                </button>
              ) : null}
            </div>
          </div>
          <h2 className="kin mt-1 break-words text-[42px] leading-[0.9] sm:text-[64px] md:text-[74px]">{next?.day_name ?? 'Open session'}</h2>
          <p className="mt-2 max-w-[46ch] text-[14px] leading-snug text-ink-2">
            {next
              ? `${next.focus ?? 'No focus set'} · ${next.planned_exercise_count} exercise${next.planned_exercise_count === 1 ? '' : 's'}${next.estimated_duration_min ? ` · ~${next.estimated_duration_min} min` : ''}`
              : 'Start an open session, or build a rotation below.'}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            {next ? (
              <button type="button" className="btn btn-primary tactile h-13 px-6 !text-[16px]" disabled={busy !== null} onClick={() => void start('next', { next_planned: true }, `${next.day_name} started`)}>
                {busy === 'next' ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} fill="currentColor" />} Start {next.day_name}
              </button>
            ) : null}
            <button type="button" className={cx('btn tactile h-13 px-5', !next && 'btn-primary')} disabled={busy !== null} onClick={() => void start('open', { ad_hoc_title: 'Open session' }, 'Open session started')}>
              {busy === 'open' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} Open session
            </button>
          </div>

          {splitDays.length > 0 || saved.length > 0 ? (
            <div className="mt-5 border-t border-line pt-4">
              <p className="eyebrow !text-[10px]">Quick start</p>
              <div className="-mx-5 mt-2 flex gap-1.5 overflow-x-auto px-5 pb-1 sm:-mx-7 sm:px-7" role="group" aria-label="Quick start a split day or saved template">
                {splitDays.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="pill tactile min-h-[44px] shrink-0 whitespace-nowrap"
                    disabled={busy !== null}
                    title={`${overview.template?.name ?? 'Rotation'} · ${d.focus ?? 'No focus set'}`}
                    onClick={() => void start(`day:${d.id}`, { template_day_id: d.id }, `${d.name} started`)}
                  >
                    {busy === `day:${d.id}` ? <Loader2 size={13} className="animate-spin" /> : <span className="num opacity-60">{d.cycle_position}</span>} {d.name}
                  </button>
                ))}
                {splitDays.length > 0 && saved.length > 0 ? <span className="mx-1 h-6 w-px shrink-0 self-center bg-line" aria-hidden /> : null}
                {saved.map((t) => {
                  const input = savedInput(t);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className="pill tactile min-h-[44px] shrink-0 whitespace-nowrap border-dashed"
                      disabled={busy !== null || input === null}
                      title={input === null ? 'This template has no session to start from yet' : `Start “${t.name}”`}
                      onClick={() => input && void start(`tpl:${t.id}`, input, `${t.name} started`)}
                    >
                      {busy === `tpl:${t.id}` ? <Loader2 size={13} className="animate-spin" /> : <Bookmark size={13} aria-hidden />} {t.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="min-w-0 bg-bg px-5 py-6 sm:px-7 md:col-span-5">
          {planned.length > 0 ? (
            <>
              <p className="eyebrow">On the plan</p>
              <ol className="mt-2 space-y-1.5">
                {planned.map((p, i) => (
                  <li key={`${p.name}-${i}`} className="flex items-baseline justify-between gap-3 border-b border-line pb-1.5 text-[14px] last:border-b-0">
                    <span className="min-w-0 truncate">{p.name}</span>
                    <span className="num shrink-0 text-ink-2">
                      {p.sets ?? '—'} × {p.reps ?? '—'}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p className="text-[13px] text-ink-3">No planned exercises — log freely.</p>
          )}
          {lastDone ? (
            <div className="mt-4 border-t border-line pt-4">
              <p className="eyebrow !text-[10px]">Clone previous</p>
              <p className="mt-1 truncate text-[13px] text-ink-2">
                {lastDone.title ?? 'Session'} · {fmtDate(lastDone.local_date)} · <span className="num">{lastDone.set_count}</span> sets
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {[0, 2.5, 5].map((kg) => (
                  <button key={kg} type="button" data-on={overload === kg} className="pill num" onClick={() => setOverload(kg)}>
                    {kg === 0 ? 'same' : `+${kg} kg`}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-sm tactile ml-auto"
                  disabled={busy !== null}
                  onClick={() => void start('clone', { clone_session_id: lastDone.id, overload_kg: overload }, `Cloned ${lastDone.title ?? 'session'}${overload ? ` at +${overload} kg` : ''}`)}
                >
                  {busy === 'clone' ? <Loader2 size={13} className="animate-spin" /> : <Copy size={13} />} Clone &amp; start
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── muscle heatmap

interface Freshness {
  date: string;
  exercises: string[];
}

export function MuscleSection({ overview, selected, onSelect }: { overview: TrainingOverviewDto; selected: Muscle | null; onSelect: (m: Muscle | null) => void }) {
  const coach = useCoach();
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
      <div className="rounded-2xl bg-surface/50 p-5 lg:col-span-5">
        <MuscleMap sets={load.sets} selected={selected} onSelect={onSelect} />
        <p className="mt-3 text-center text-[11.5px] text-ink-3">7-day working sets. Tap any group.</p>
      </div>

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
                <Num value={load.volume[sel]} unit="kg" unknownTip="Primary mover volume not reported" />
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
                    `My ${MUSCLE_LABEL[sel].toLowerCase()} had ${load.sets[sel]} working sets${load.volume[sel] !== null ? ` and ${fmt(load.volume[sel] ?? 0)} kg of volume` : ''} in the last 7 days${daysSince !== null ? `, last trained about ${daysSince} day${daysSince === 1 ? '' : 's'} ago` : ''}. Is that enough, and what should I add next session?`,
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
                    <button type="button" className="tactile flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-surface/70" onClick={() => onSelect(m)}>
                      <span className="w-[88px] shrink-0 text-[13.5px] font-medium sm:w-[92px]">{MUSCLE_LABEL[m]}</span>
                      <span className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-sunken">
                        <span
                          className="absolute inset-0 origin-left rounded-full bg-accent transition-transform duration-500 ease-out"
                          style={{ transform: `scaleX(${Math.min(1, load.sets[m] / max)})` }}
                        />
                      </span>
                      <span className="num w-[58px] shrink-0 text-right text-[13px] text-ink-2">
                        {load.sets[m]} <span className="text-[10.5px] text-ink-3">sets</span>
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

interface EditDay {
  name: string;
  focus: string;
  source: TemplateDay | null;
}

export function CyclePlanner({ overview, onStarted }: { overview: TrainingOverviewDto; onStarted: (sessionId: string) => void }) {
  const toast = useToast();
  const template = overview.template;
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const day = template?.days.find((d) => d.cycle_position === (picked ?? template.next_cycle_position)) ?? null;
  const isNext = day !== null && template !== null && day.cycle_position === template.next_cycle_position;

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
          title="No rotation yet"
          action={
            <button type="button" className="btn btn-primary" onClick={() => setEditing(true)}>
              <Plus size={15} /> Build a rotation
            </button>
          }
        >
          A sequence of sessions over a span of days. Advances on completion.
        </EmptyState>
        <RotationEditor open={editing} onClose={() => setEditing(false)} template={null} />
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
              {template.name} · cycle <span className="num">{template.cycle_number}</span>
            </p>
            <h3 className="display mt-0.5 text-[28px] leading-none sm:text-[30px]">
              {day ? (
                <>
                  <span className="num text-ink-3">{day.cycle_position}.</span> {day.name}
                </>
              ) : (
                'Rotation'
              )}
            </h3>
          </div>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(true)}>
            <Pencil size={13} /> Edit rotation
          </button>
        </div>
        {day ? (
          <>
            <p className="mt-1.5 text-[13.5px] text-ink-2">
              {day.focus ?? 'No focus set'}
              {day.estimated_duration_min ? ` · ~${day.estimated_duration_min} min` : ''}
              {isNext ? ' · next' : day.cycle_position < template.next_cycle_position ? ' · done' : ' · upcoming'}
            </p>
            {plannedOf(day).length > 0 ? (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {plannedOf(day).map((p, i) => (
                  <li key={`${p.name}-${i}`} className="chip !h-auto !py-1">
                    {p.name}{' '}
                    <span className="num opacity-70">
                      {p.sets ?? '—'}×{p.reps ?? '—'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              {overview.active_session ? null : (
                <button
                  type="button"
                  className="btn btn-ink tactile"
                  disabled={busy !== null}
                  onClick={() =>
                    void act(
                      'start',
                      async () => {
                        const res = await api.workouts.start(isNext ? { next_planned: true } : { template_day_id: day.id });
                        onStarted(res.session.id);
                      },
                      `${day.name} started`,
                    )
                  }
                >
                  {busy === 'start' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} fill="currentColor" />} Start {day.name}
                </button>
              )}
              {!isNext ? (
                <button type="button" className="btn tactile" disabled={busy !== null} onClick={() => void act('set', () => api.templates.update(template.id, { set_next_cycle_position: day.cycle_position }), `${day.name} is now next`)}>
                  Make this next
                </button>
              ) : null}
              <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void act('prev', () => api.templates.update(template.id, { advance: 'previous' }), 'Moved back one session')} title="Repeat the previous session">
                <ArrowLeft size={14} /> Back one
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void act('next', () => api.templates.update(template.id, { advance: 'next' }), 'Skipped ahead one session')} title="Skip this session without logging it">
                Skip one <ArrowRight size={14} />
              </button>
            </div>
          </>
        ) : null}
        <p className="mt-4 border-t border-line pt-3 text-[12px] text-ink-3">
          {template.drift_policy === 'sequence_preserving'
            ? 'Advances on completion.'
            : template.drift_policy === 'calendar_locked'
              ? 'Calendar-locked schedule.'
              : 'Catch-up window enabled.'}
        </p>
      </div>
      <RotationEditor open={editing} onClose={() => setEditing(false)} template={template} />
    </div>
  );
}

function RotationEditor({ open, onClose, template }: { open: boolean; onClose: () => void; template: Template | null }) {
  return (
    <Sheet open={open} onClose={onClose} eyebrow="Rotating cycle planner" title={template ? 'Edit the rotation' : 'Build a rotation'} width={560}>
      {open ? <RotationForm template={template} onClose={onClose} /> : null}
    </Sheet>
  );
}

const STARTER: [string, string][] = [
  ['Upper A', 'Horizontal push / pull'],
  ['Lower A', 'Squat pattern'],
  ['Push', 'Chest, shoulders, triceps'],
  ['Pull', 'Back and biceps'],
  ['Lower B', 'Hinge pattern'],
  ['Upper B', 'Vertical push / pull'],
];

function RotationForm({ template, onClose }: { template: Template | null; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(template?.name ?? '6-in-14 rotation');
  const [span, setSpan] = useState(template?.cycle_span_days ?? 14);
  const [days, setDays] = useState<EditDay[]>(() => (template ? template.days.map((d) => ({ name: d.name, focus: d.focus ?? '', source: d })) : STARTER.map(([n, f]) => ({ name: n, focus: f, source: null }))));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = name.trim().length > 0 && days.length > 0 && days.length <= span && days.every((d) => d.name.trim().length > 0);

  const save = async () => {
    setBusy(true);
    setError(null);
    const payloadDays = days.map((d) => ({
      name: d.name.trim(),
      focus: d.focus.trim() || null,
      ...(d.source ? { planned_exercises: d.source.planned_exercises, estimated_duration_min: d.source.estimated_duration_min, day_offset: d.source.day_offset } : {}),
    }));
    try {
      if (template) await api.templates.update(template.id, { name: name.trim(), days: payloadDays });
      else await api.templates.create({ name: name.trim(), schedule_mode: 'rotating_cycle', cycle_span_days: span, days: payloadDays });
      notifyDataChanged();
      toast.push({ title: template ? 'Rotation updated' : 'Rotation created', detail: `${days.length} sessions over ${span} days`, tone: 'ok' });
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2">
          <Field label="Name">
            <input className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Field label="Span (days)" hint={template ? 'Fixed' : undefined}>
          <input className="input input-num" inputMode="numeric" value={span} disabled={template !== null} onChange={(e) => setSpan(Math.max(1, Math.min(56, Number(e.target.value.replace(/\D/g, '')) || 1)))} />
        </Field>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="label !mb-0">
            Sessions · <span className="num">{days.length}</span> / <span className="num">{span}</span> days
          </span>
          <button type="button" className="btn btn-quiet btn-sm" disabled={days.length >= Math.min(28, span)} onClick={() => setDays((list) => [...list, { name: `Session ${list.length + 1}`, focus: '', source: null }])}>
            <Plus size={13} /> Add session
          </button>
        </div>
        <ol className="space-y-2.5 sm:space-y-2">
          {days.map((d, i) => (
            <li key={i} className="grid grid-cols-[20px_1fr_auto] items-start gap-2 sm:flex sm:items-center">
              <span className="num pt-2 text-[12px] text-ink-3 sm:w-5 sm:shrink-0 sm:pt-0">{i + 1}</span>
              <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5 sm:grid-cols-[36%_1fr] sm:gap-2">
                <input
                  className="input input-sm"
                  aria-label={`Session ${i + 1} name`}
                  placeholder="Session name"
                  value={d.name}
                  maxLength={80}
                  onChange={(e) => setDays((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                />
                <input
                  className="input input-sm min-w-0"
                  aria-label={`Session ${i + 1} focus`}
                  placeholder="Focus"
                  value={d.focus}
                  maxLength={120}
                  onChange={(e) => setDays((list) => list.map((x, j) => (j === i ? { ...x, focus: e.target.value } : x)))}
                />
              </div>
              <button
                type="button"
                className="btn btn-quiet btn-icon btn-sm shrink-0"
                aria-label={`Remove session ${i + 1}`}
                disabled={days.length <= 1}
                onClick={() => setDays((list) => list.filter((_, j) => j !== i))}
              >
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ol>
        {days.length > span ? <p className="mt-2 text-[12px] text-attn">Sessions cannot exceed days in span.</p> : null}
      </div>
      {error ? <InlineError error={error} /> : null}
      <button type="button" className="btn btn-primary btn-lg w-full" disabled={!valid || busy} onClick={() => void save()}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : null} {template ? 'Save rotation' : 'Create rotation'}
      </button>
      <p className="text-[12px] text-ink-3">Existing planned exercises stay intact.</p>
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
    <div className="grid gap-x-8 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
      {shown.map((g) => {
        const trend = overview.e1rm_trends?.find((t) => t.exercise_id === g.id)?.points ?? [];
        const best = g.records.find((r) => r.flag === 'e1rm') ?? g.records[0];
        return (
          <article key={g.id} className="min-w-0 border-t border-line pt-2.5">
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
              {best ? (
                <span className="mt-2 block text-[26px] font-semibold leading-none text-ink">
                  <span className="num" title={best.flag === 'e1rm' ? 'Estimated one-rep max (Epley)' : undefined}>
                    {best.flag === 'e1rm' ? '~' : ''}
                    {fmtTrim(best.value, best.unit === 'reps' ? 0 : 1)}
                    <span className="ml-1 text-[13px] font-normal text-ink-3">{best.unit}</span>
                  </span>
                  <span className="ml-2 text-[11px] font-medium uppercase tracking-[0.1em] text-ink-3">{PR_LABEL[best.flag]}</span>
                </span>
              ) : null}
              <span className="mt-1.5 inline-flex items-center gap-0.5 text-[11.5px] font-medium text-ink-3">
                Best sets &amp; history <ChevronRight size={12} aria-hidden />
              </span>
            </button>
            <E1rmSpark points={trend} name={g.name} />
            {g.records.length > 1 ? (
              <ul className="mt-2.5 flex flex-wrap gap-1.5">
                {g.records
                  .filter((r) => r !== best)
                  .map((r) => (
                    <li key={`${r.flag}-${r.set_id}`} className="chip chip-gold num">
                      {PR_LABEL[r.flag]} {fmtTrim(r.value, 1)} {r.unit}
                    </li>
                  ))}
              </ul>
            ) : null}
          </article>
        );
      })}
      <PrDetailSheet
        group={openGroup}
        overview={overview}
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
  onClose,
  onOpenSession,
}: {
  group: PrGroup | null;
  overview: TrainingOverviewDto;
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

  return (
    <Sheet open={group !== null} onClose={onClose} eyebrow="Personal records" title={group?.name ?? 'Records'} width={540}>
      {group ? (
        <div className="space-y-6">
          {best ? (
            <div className="border-y border-line py-4">
              <p className="eyebrow !text-[10px]">{PR_LABEL[best.flag]}</p>
              <p className="mt-1 text-[34px] font-semibold leading-none text-ink">
                <Num value={best.value} decimals={best.unit === 'reps' ? 0 : 1} unit={best.unit} estimated={best.flag === 'e1rm'} why="Estimated one-rep max (Epley)" />
              </p>
              <p className="mt-1.5 text-[12px] text-ink-3">Set {fmtDate(best.achieved_on, { year: true })}</p>
            </div>
          ) : null}

          <section>
            <p className="eyebrow">Best sets</p>
            {records.length === 0 ? (
              <p className="mt-1.5 text-[13px] text-ink-3">No marks yet — the e1RM trend below comes from your logged sets.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line border-y border-line">
                {records.map((r) => {
                  const hit = bySet.get(r.set_id);
                  return (
                    <li key={`${r.flag}-${r.set_id}`} className="flex items-center gap-3 py-2.5">
                      <PrMedal flag={r.flag} size={22} active />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-[13.5px] font-semibold text-ink">{PR_LABEL[r.flag]}</span>
                          <span className="num text-[13.5px] text-ink">
                            {r.flag === 'e1rm' ? '~' : ''}
                            {fmtTrim(r.value, r.unit === 'reps' ? 0 : 1)} {r.unit}
                          </span>
                          <span className="num text-[11.5px] text-ink-3">{fmtDate(r.achieved_on)}</span>
                        </span>
                        <span className="num block text-[12.5px] text-ink-2">
                          {hit ? (
                            <>
                              {describeLoad(hit.set.load_mode, hit.set.input_load, hit.set.input_unit)} × {hit.set.reps ?? '—'}
                              {hit.set.e1rm_kg !== null ? <span className="text-ink-3"> · e1RM ~{fmtTrim(hit.set.e1rm_kg, 1)} kg</span> : null}
                            </>
                          ) : detail.loading ? (
                            <span className="text-ink-3">Loading the set…</span>
                          ) : (
                            <span className="text-ink-3" title="The set is in a session older than the recent list">— set details not in recent sessions</span>
                          )}
                        </span>
                      </span>
                      {hit ? (
                        <button type="button" className="btn btn-quiet btn-sm min-h-[44px] shrink-0" onClick={() => onOpenSession(hit.session.id)}>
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
                  const delta = prev ? p.e1rm_kg - prev.e1rm_kg : null;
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
                        <span className="font-semibold text-ink">~{fmtTrim(p.e1rm_kg, 1)} kg</span>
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

function E1rmSpark({ points, name }: { points: readonly { date: string; e1rm_kg: number }[]; name: string }) {
  const gradId = useId();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(240);
  const W = Math.max(160, measuredW);
  const H = 56;
  if (points.length < 2) {
    return <p className="mt-3 border-t border-dashed border-line pt-2 text-[11.5px] text-ink-3">{points.length === 1 ? 'Needs two sessions for a trend.' : 'No e1RM history yet.'}</p>;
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
              <span className="opacity-70">{fmtDate(p.date)}</span> · <span className="num font-semibold">~{fmtTrim(p.e1rm_kg, 1)} kg</span>
            </>
          ) : null;
        }}
      >
        {(active) => (
          <>
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.2" />
                <stop offset="100%" stopColor="var(--gold)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={area} fill={`url(#${gradId})`} />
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
              <circle key={i} cx={p.x} cy={p.y} r={2.4} fill="var(--bg)" stroke="var(--gold)" strokeWidth={1.4} />
            ))}
            {active !== null && pts[active] ? (
              <g>
                <circle cx={pts[active].x} cy={pts[active].y} r={8} fill="var(--gold)" opacity={0.22} />
                <circle cx={pts[active].x} cy={pts[active].y} r={3.8} fill="var(--gold)" stroke="var(--bg)" strokeWidth={1.5} />
              </g>
            ) : null}
          </>
        )}
      </ScrubChart>
      {first && last ? (
        <p className="mt-1 flex justify-between text-[10.5px] text-ink-3">
          <span>{fmtDate(first.date)}</span>
          <span className="num">
            {last.e1rm_kg >= first.e1rm_kg ? '+' : '−'}
            {fmtTrim(Math.abs(last.e1rm_kg - first.e1rm_kg), 1)} kg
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

export function RecentSessions({ overview, onStarted }: { overview: TrainingOverviewDto; onStarted?: (sessionId: string) => void }) {
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const inspectedSummary = inspectedId ? (overview.recent_sessions.find((s) => s.id === inspectedId) ?? null) : null;

  if (overview.recent_sessions.length === 0) return <EmptyState title="No sessions yet">Finished sessions appear here.</EmptyState>;
  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {overview.recent_sessions.map((s) => {
          const completed = s.status === 'completed';
          const content = (
            <>
              <div className="flex min-w-0 flex-1 items-baseline justify-between gap-3 sm:items-center sm:justify-start sm:gap-5">
                <span className="num order-2 shrink-0 text-[12px] text-ink-3 sm:order-1 sm:w-[88px] sm:text-[12.5px]">{fmtDate(s.local_date)}</span>
                <span className="order-1 min-w-0 flex-1 truncate text-[14.5px] font-semibold text-ink sm:order-2">
                  {s.title ?? 'Session'}
                  {!completed ? <span className="chip chip-dashed ml-2 align-middle">{s.status.replace(/_/g, ' ')}</span> : null}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:shrink-0 sm:gap-x-5">
                <span className="num text-[12.5px] text-ink-2 sm:text-[13px]">
                  {s.set_count} <span className="text-[10.5px] text-ink-3">sets</span>
                </span>
                <span className="num text-[12.5px] text-ink-2 sm:text-[13px]">
                  {fmt(s.volume_kg)} <span className="text-[10.5px] text-ink-3">kg</span>
                </span>
                <span className="num text-[12.5px] text-ink-2 sm:w-[62px] sm:text-right sm:text-[13px]">
                  {s.duration_s ? fmtDuration(s.duration_s) : <Num value={null} unknownTip="No duration recorded" />}
                </span>
                {s.pr_count > 0 ? (
                  <span className="chip chip-gold num">
                    <PrMedal flag="e1rm" size={13} /> {s.pr_count}
                  </span>
                ) : (
                  <span className="hidden sm:inline-block sm:w-[46px]" aria-hidden />
                )}
                {completed ? <ChevronRight size={15} className="ml-auto shrink-0 text-ink-3 sm:ml-0" aria-hidden /> : null}
              </div>
            </>
          );

          return (
            <li key={s.id}>
              {completed ? (
                <button
                  type="button"
                  onClick={() => setInspectedId(s.id)}
                  className="-mx-2 flex w-[calc(100%+1rem)] flex-col gap-1.5 rounded-xl px-2 py-3 text-left transition-colors hover:bg-surface/65 sm:flex-row sm:items-center sm:gap-x-5 sm:py-2.5"
                >
                  {content}
                </button>
              ) : (
                <div className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:gap-x-5 sm:py-2.5">{content}</div>
              )}
            </li>
          );
        })}
      </ul>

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
  const detail = useApi(sessionId ? `workout-inspect:${sessionId}` : null, (signal) => api.workouts.get(sessionId!, signal));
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
        ...(overload > 0 ? { overload_kg: overload } : {}),
      });
      notifyDataChanged();
      toast.push({
        title: `Cloned ${session.title ?? 'session'}${overload > 0 ? ` at +${overload} kg` : ''}`,
        detail: 'Rest timer and plate loader are ready',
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
      title={session?.title ?? fallbackTitle}
      width={580}
      footer={
        session ? (
          <div className="space-y-2.5">
            {cloneError ? <InlineError error={cloneError} /> : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Progressive overload">
                {[0, 2.5, 5].map((kg) => (
                  <button
                    key={kg}
                    type="button"
                    role="radio"
                    aria-checked={overload === kg}
                    data-on={overload === kg}
                    className="pill num !min-h-[34px] !px-2.5 !text-[12px]"
                    onClick={() => setOverload(kg)}
                  >
                    {kg === 0 ? 'Same load' : `+${kg} kg`}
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
                {fmt(session.summary.volume_kg)} <span className="text-[13px] font-normal text-ink-3">kg</span>
              </span>
            </Stat>
            <Stat label="Duration">
              <span className="num">
                {session.summary.duration_s ? fmtDuration(session.summary.duration_s) : <Num value={null} unknownTip="No duration recorded" />}
              </span>
            </Stat>
            <Stat label="PRs">
              <span className={cx('num', session.summary.pr_count > 0 && 'text-gold')}>{session.summary.pr_count}</span>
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
                        {vol > 0 ? ` · ${fmt(vol)} kg` : ''}
                      </span>
                    </header>
                    <ol className="divide-y divide-line border-y border-line">
                      {block.sets.map((set, i) => (
                        <li key={set.id} className="py-2.5">
                          <div className="flex items-center gap-2.5">
                            <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
                            <span className="num min-w-0 flex-1 text-[14px] font-semibold text-ink">
                              {describeLoad(set.load_mode, set.input_load, set.input_unit)} × {set.reps ?? '—'}
                              <span className="ml-2 text-[11.5px] font-normal text-ink-3">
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
                              <Num value={set.e1rm_kg} decimals={1} unit="kg" estimated why="Estimated one-rep max (Epley)" unknownTip="No e1RM for this set" />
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
