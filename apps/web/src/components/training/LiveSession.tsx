'use client';

import { Check, ChevronDown, Flag, Layers, Loader2, Minus, Play, Plus, Repeat2, Search, SkipForward, Timer, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LoadMode, WorkoutSessionDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type ExerciseSearchResult, type SetInput, type WorkoutFinishedDto } from '../../lib/client/api';
import { fmt, fmtClock, fmtDate, fmtTrim, titleCase, toNumber, uuid } from '../../lib/client/format';
import { useApi, useDebounced, useLocalState, useNow } from '../../lib/client/hooks';
import type { QuickAction } from '../../lib/client/quicklog';
import {
  BARS,
  describeLoad,
  fromKg,
  LOAD_MODE_LABEL,
  matrixSets,
  parseRoutine,
  previewSet,
  roundLoad,
  rpeToRir,
  toKg,
  topSetWithBackoffs,
  warmupRamp,
  type BarKind,
  type DraftSet,
  type RoutineLine,
} from '../../lib/client/training-math';
import { AiPrefill } from '../coach/QuickLogBar';
import { PR_LABEL, PrMedal } from '../ui/CadenceIcons';
import { celebrate } from '../ui/Celebrate';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { cx, InlineError, LoadError, QueuedChip, Segmented, Skeleton, ViewTabs } from '../ui/kit';
import { PlateLoader } from './PlateLoader';
import { playRestChime, primeRestAudio, REST_MUTED_KEY, RestTimer, type RestState } from './RestTimer';
import { SetStaging } from './SetStaging';

type LiveTab = 'log' | 'session' | 'plates';

const MODES: { value: LoadMode; label: string }[] = [
  { value: 'external', label: 'Weighted' },
  { value: 'bodyweight_only', label: 'Bodyweight' },
  { value: 'weighted_bodyweight', label: 'BW + Added' },
  { value: 'assisted_bodyweight', label: 'Assisted' },
];
const SET_TYPES: { value: DraftSet['set_type']; label: string }[] = [
  { value: 'warmup', label: 'Warm-up' },
  { value: 'working', label: 'Working' },
  { value: 'top', label: 'Top' },
  { value: 'backoff', label: 'Back-off' },
  { value: 'drop', label: 'Drop' },
];
const RPES = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const TYPE_LABEL: Record<string, string> = { warmup: 'Warm-up', working: 'Working', top: 'Top', backoff: 'Back-off', drop: 'Drop', amrap: 'AMRAP', failure: 'Failure', rest_pause: 'Rest-pause', cluster: 'Cluster' };

interface Picked {
  id: string;
  name: string;
  mode: LoadMode;
  last: { date: string | null; kg: number | null; reps: number | null } | null;
}

function toPicked(r: ExerciseSearchResult): Picked {
  const lp = r.last_performed ?? null;
  const last = lp
    ? {
        date: typeof lp.local_date === 'string' ? lp.local_date : null,
        kg: typeof lp.effective_load_kg === 'number' ? lp.effective_load_kg : null,
        reps: typeof lp.reps === 'number' ? lp.reps : null,
      }
    : null;
  return { id: r.exercise_id, name: r.name, mode: r.default_load_mode, last };
}

function plannedNames(plan: WorkoutSessionDto['plan']): string[] {
  const out: string[] = [];
  for (const item of plan ?? []) {
    if (typeof item !== 'object' || item === null) continue;
    const list = (item as { exercises?: unknown }).exercises;
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const slug = typeof entry === 'string' ? entry : typeof entry === 'object' && entry !== null && typeof (entry as { exercise_slug?: unknown }).exercise_slug === 'string' ? (entry as { exercise_slug: string }).exercise_slug : null;
      if (slug) out.push(titleCase(slug.replace(/-/g, ' ')));
    }
  }
  return [...new Set(out)];
}

function draftLabel(d: DraftSet): string {
  return `${describeLoad(d.load_mode, d.load_mode === 'bodyweight_only' ? null : d.load, d.unit)} × ${d.reps}`;
}

/** The Kinetic HUD: one live session, logged a set at a time or in bulk, with a rest ring and a clickable bar. */
export function LiveSession({ sessionId, onFinished }: { sessionId: string; onFinished: (result: WorkoutFinishedDto) => void }) {
  const toast = useToast();
  const session = useApi(`workout:${sessionId}`, (signal) => api.workouts.get(sessionId, signal));
  const data = session.data;
  const now = useNow(1000, data?.status === 'in_progress');

  const [picked, setPicked] = useState<Picked | null>(null);
  const [draft, setDraft] = useState<DraftSet>({ set_type: 'working', load_mode: 'external', load: 60, unit: 'kg', reps: 8, rpe: null });
  const [bar, setBar] = useLocalState<BarKind>('cadence.bar.v1', '20kg');
  const [rest, setRest] = useLocalState<RestState>('cadence.rest.v1', { endsAt: null, totalS: 90 });
  const [preset, setPreset] = useLocalState<number>('cadence.rest-preset.v1', 90);
  const [muted, setMuted] = useLocalState<boolean>(REST_MUTED_KEY, false);
  const [liveTab, setLiveTab] = useState<LiveTab>('log');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [queued, setQueued] = useState(0);
  const [flash, setFlash] = useState<Set<string>>(() => new Set());
  const [panel, setPanel] = useState<'none' | 'bulk' | 'finish'>('none');
  const loggerRef = useRef<HTMLDivElement>(null);
  const chimeFiredRef = useRef<number | null>(null);

  const restRunning = rest.endsAt !== null;
  const restNow = useNow(250, restRunning);
  const restDone = restRunning && rest.endsAt !== null && restNow >= rest.endsAt;

  useEffect(() => {
    if (!restDone || rest.endsAt === null || chimeFiredRef.current === rest.endsAt) return;
    chimeFiredRef.current = rest.endsAt;
    try {
      navigator.vibrate?.([120, 60, 120]);
    } catch {
      /* vibration is optional */
    }
    if (!muted) playRestChime();
  }, [restDone, rest.endsAt, muted]);

  const toggleMute = () => {
    if (muted) primeRestAudio();
    setMuted(!muted);
  };

  const nudgeRest = (delta: number) => {
    if (!muted) primeRestAudio();
    if (rest.endsAt === null) {
      setPreset(Math.max(15, preset + delta));
      return;
    }
    const base = Math.max(Date.now(), rest.endsAt);
    const nextEnd = Math.max(Date.now() + 1000, base + delta * 1000);
    setRest({ endsAt: nextEnd, totalS: Math.max(rest.totalS + delta, Math.ceil((nextEnd - Date.now()) / 1000)) });
  };

  const bodyweightKg = data?.bodyweight_ref_kg ?? null;
  const preview = previewSet(draft, bodyweightKg);
  const patch = (change: Partial<DraftSet>) => setDraft((d) => ({ ...d, ...change }));

  const pick = (p: Picked) => {
    setPicked(p);
    setDraft((d) => {
      const next: DraftSet = { ...d, load_mode: p.mode };
      if (p.mode === 'external' && p.last?.kg) next.load = Number(fromKg(p.last.kg, d.unit).toFixed(d.unit === 'kg' ? 2 : 1));
      if (p.last?.reps) next.reps = p.last.reps;
      return next;
    });
  };

  const pickByName = async (name: string, then?: (p: Picked) => void) => {
    try {
      const results = await api.exercises.search(name);
      const first = results[0];
      if (!first) {
        toast.push({ title: `No exercise matches “${name}”`, detail: 'Search for it below, or log it by name from the Quick-Log bar.', tone: 'attn' });
        return;
      }
      const p = toPicked(first);
      pick(p);
      then?.(p);
    } catch (cause) {
      toast.fail("Couldn't search exercises", cause);
    }
  };

  const logSets = async (drafts: DraftSet[], exercise: Picked | null = picked) => {
    if (!exercise || drafts.length === 0 || busy) return false;
    const sets: SetInput[] = drafts.map((d) => {
      const rir = rpeToRir(d.rpe);
      return {
        client_set_id: uuid(),
        exercise_id: exercise.id,
        set_type: d.set_type,
        load_mode: d.load_mode,
        ...(d.load_mode === 'bodyweight_only' ? {} : { load: { value: d.load, unit: d.unit } }),
        reps: d.reps,
        ...(rir !== undefined ? { rir } : {}),
      };
    });
    setBusy(true);
    setError(null);
    try {
      const res = await api.workouts.addSets(sessionId, sets);
      const first = drafts[0];
      const title = drafts.length === 1 && first ? `${exercise.name} · ${draftLabel(first)}` : `${exercise.name} · ${drafts.length} sets`;
      if (isQueued(res)) {
        setQueued((n) => n + sets.length);
        toast.push({ title: 'Saved on this device', detail: `${title} — syncs when you reconnect`, tone: 'attn' });
      } else {
        if (res.session) session.setData(res.session);
        const logged = res.sets ?? [];
        const prIds = logged.filter((s) => s.pr_flags.length > 0).map((s) => s.set_id);
        const e1rmPr = logged.find((s) => s.pr_flags.includes('e1rm'));
        if (prIds.length > 0) {
          setFlash(new Set(prIds));
          window.setTimeout(() => setFlash(new Set()), 4200);
        }
        if (e1rmPr) celebrate({ tone: 'gold', label: `New e1RM PR · ${e1rmPr.e1rm_kg !== null ? `${fmtTrim(e1rmPr.e1rm_kg, 1)} kg` : exercise.name}` });
        toast.push({
          title,
          detail: prIds.length > 0 ? `${prIds.length} personal record${prIds.length === 1 ? '' : 's'} · rest timer started` : 'Rest timer started',
          tone: 'ok',
          undo: res.undo ?? null,
        });
        notifyDataChanged();
      }
      if (!muted) primeRestAudio();
      setRest({ endsAt: Date.now() + preset * 1000, totalS: preset });
      return true;
    } catch (cause) {
      setError(cause);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const removeSet = async (setId: string, redo: { exercise: Picked; draft: DraftSet }) => {
    try {
      const next = await api.workouts.removeSet(sessionId, setId);
      session.setData(next);
      notifyDataChanged();
      toast.push({
        title: 'Set removed',
        detail: `${redo.exercise.name} · ${draftLabel(redo.draft)}`,
        tone: 'ok',
        undo: async () => {
          await api.workouts.addSets(sessionId, [
            {
              client_set_id: uuid(),
              exercise_id: redo.exercise.id,
              set_type: redo.draft.set_type,
              load_mode: redo.draft.load_mode,
              ...(redo.draft.load_mode === 'bodyweight_only' ? {} : { load: { value: redo.draft.load, unit: redo.draft.unit } }),
              reps: redo.draft.reps,
              ...(rpeToRir(redo.draft.rpe) !== undefined ? { rir: rpeToRir(redo.draft.rpe) as number } : {}),
            },
          ]);
          notifyDataChanged();
        },
      });
    } catch (cause) {
      toast.fail('Nothing was removed', cause);
    }
  };

  const prefill = (actions: QuickAction[]): boolean => {
    const line = actions.find((a): a is QuickAction & { kind: 'sets' } => a.kind === 'sets')?.lines[0];
    if (!line) return false;
    const apply = () =>
      setDraft((d) => ({
        ...d,
        reps: line.reps || d.reps,
        ...(line.load_mode ? { load_mode: line.load_mode } : {}),
        ...(line.load_mode && line.load_mode !== 'bodyweight_only' ? { load: line.load, unit: line.unit } : {}),
      }));
    void pickByName(line.exercise, apply);
    return true;
  };

  if (session.initial) return <Skeleton className="h-[420px] w-full rounded-lg" />;
  if (!data) return <LoadError error={session.error} what="this session" onRetry={session.reload} />;

  const elapsed = data.started_at ? Math.max(0, Math.round(((data.ended_at ? new Date(data.ended_at).getTime() : now) - new Date(data.started_at).getTime()) / 1000)) : null;
  const planned = plannedNames(data.plan).filter((name) => !data.blocks.some((b) => b.exercise_name.toLowerCase() === name.toLowerCase()));
  const canLog = picked !== null && draft.reps >= 1 && (draft.load_mode === 'bodyweight_only' || draft.load > 0);
  const loadKg = draft.load_mode === 'external' ? toKg(draft.load, draft.unit) : null;
  const step = draft.unit === 'kg' ? 2.5 : 5;

  return (
    <div className="kinetic relative overflow-hidden rounded-lg border border-line bg-bg text-ink">
      {/* ── HUD header */}
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-line px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <p className="eyebrow !text-accent">
            Live session
            {data.cycle?.cycle_position ? (
              <span className="num ml-2 text-ink-3">
                cycle {data.cycle.cycle_number ?? '—'} · day {data.cycle.cycle_position}
              </span>
            ) : null}
          </p>
          <h2 className="kin mt-1 truncate text-[38px] leading-[0.92] sm:text-[54px]">{data.title ?? data.cycle?.day_name ?? 'Workout'}</h2>
        </div>
        <dl className="grid w-full grid-cols-4 gap-2 sm:flex sm:w-auto sm:items-end sm:gap-7">
          <HudStat label="Elapsed" value={elapsed === null ? '—' : fmtClock(elapsed)} />
          <HudStat label="Sets" value={String(data.summary.set_count)} />
          <HudStat label="Volume" value={`${fmt(data.summary.volume_kg)}`} unit="kg" />
          <HudStat label="PRs" value={String(data.summary.pr_count)} gold={data.summary.pr_count > 0} />
        </dl>
      </header>

      {/* ── mobile/tablet section tabs (<lg): keep set logging inside one viewport */}
      <div className="border-b border-line px-4 sm:px-6 lg:hidden">
        <ViewTabs
          label="Live workout sections"
          value={liveTab}
          onChange={setLiveTab}
          className="!shadow-none"
          options={[
            { value: 'log', label: 'Log' },
            { value: 'session', label: 'Session', badge: data.summary.set_count > 0 ? data.summary.set_count : undefined },
            { value: 'plates', label: 'Plates' },
          ]}
        />
      </div>

      <div className={cx('grid gap-px bg-line lg:grid-cols-12', liveTab === 'session' && 'hidden lg:grid')}>
        {/* ── set logger */}
        <div ref={loggerRef} className={cx('bg-bg px-4 py-5 sm:px-6 lg:col-span-5', liveTab !== 'log' && 'hidden lg:block')}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="eyebrow">Log a set</p>
            <AiPrefill example="Bench 85kg x 8" label="Let AI pre-fill" onPlan={(actions, text) => prefill(actions) || prefillLoose(text, pickByName, setDraft)} />
          </div>

          <ExercisePicker picked={picked} onPick={pick} onClear={() => setPicked(null)} />

          {!picked && (planned.length > 0 || data.blocks.length > 0) ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {data.blocks.map((b) => (
                <button key={b.exercise_id} type="button" className="pill" onClick={() => pick({ id: b.exercise_id, name: b.exercise_name, mode: b.load_mode, last: null })}>
                  {b.exercise_name}
                </button>
              ))}
              {planned.map((name) => (
                <button key={name} type="button" className="pill border-dashed" onClick={() => void pickByName(name)} title="Planned for today">
                  {name}
                </button>
              ))}
            </div>
          ) : null}

          {picked?.last && (picked.last.kg !== null || picked.last.reps !== null) ? (
            <p className="mt-2 text-[12px] text-ink-3">
              Last time{picked.last.date ? ` (${fmtDate(picked.last.date)})` : ''}: <Num value={picked.last.kg} decimals={1} unit="kg" unknownTip="No load recorded" /> × <Num value={picked.last.reps} unknownTip="No reps recorded" />
            </p>
          ) : null}

          <div className="mt-4">
            <span className="label">Load type</span>
            <div role="radiogroup" aria-label="Load type" className="flex flex-wrap gap-1.5">
              {MODES.map((m) => (
                <button key={m.value} type="button" role="radio" aria-checked={draft.load_mode === m.value} data-on={draft.load_mode === m.value} className="pill" onClick={() => patch({ load_mode: m.value })} title={LOAD_MODE_LABEL[m.value]}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            {draft.load_mode === 'bodyweight_only' ? (
              <div className="rounded-[4px] border border-dashed border-line px-3 py-3">
                <p className="eyebrow !text-[10px]">Load</p>
                <p className="kin mt-1 text-[34px] leading-none">BW</p>
                <p className="mt-1 text-[11.5px] text-ink-3">
                  ref <Num value={bodyweightKg} decimals={1} unit="kg" unknownTip="Log a weigh-in for bodyweight ref" />
                </p>
              </div>
            ) : (
              <BigStepper
                label={draft.load_mode === 'external' ? 'Load' : draft.load_mode === 'weighted_bodyweight' ? 'Added load' : 'Assistance'}
                value={draft.load}
                step={step}
                min={0}
                onChange={(load) => patch({ load })}
                aside={
                  <Segmented
                    label="Unit"
                    size="sm"
                    value={draft.unit}
                    onChange={(unit) => patch({ unit, load: Number(roundLoad(fromKg(toKg(draft.load, draft.unit), unit), unit === 'kg' ? 2.5 : 5).toFixed(2)) })}
                    options={[
                      { value: 'kg', label: 'kg' },
                      { value: 'lb', label: 'lb' },
                    ]}
                  />
                }
              />
            )}
            <BigStepper label="Reps" value={draft.reps} step={1} min={1} integer onChange={(reps) => patch({ reps })} />
          </div>

          <div className="mt-4">
            <span className="label">Set type</span>
            <div role="radiogroup" aria-label="Set type" className="flex flex-wrap gap-1.5">
              {SET_TYPES.map((t) => (
                <button key={t.value} type="button" role="radio" aria-checked={draft.set_type === t.value} data-on={draft.set_type === t.value} className="pill" onClick={() => patch({ set_type: t.value })}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4">
            <span className="label">
              RPE{' '}
              <span className="font-normal normal-case tracking-normal text-ink-3">
                {draft.rpe === null ? '· optional' : `· ${fmtTrim(10 - draft.rpe, 1)} rep${10 - draft.rpe === 1 ? '' : 's'} in reserve`}
              </span>
            </span>
            <div role="radiogroup" aria-label="Rate of perceived exertion" className="flex flex-wrap gap-1.5">
              {RPES.map((r) => (
                <button key={r} type="button" role="radio" aria-checked={draft.rpe === r} data-on={draft.rpe === r} className="pill num" onClick={() => patch({ rpe: draft.rpe === r ? null : r })}>
                  {fmtTrim(r, 1)}
                </button>
              ))}
            </div>
          </div>

          <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-[12.5px] text-ink-2">
            <span>
              Effective <Num value={preview.effectiveKg} decimals={1} unit="kg" unknownTip={preview.note ?? 'Needs a bodyweight reference'} />
            </span>
            <span>
              e1RM <Num value={preview.e1rmKg} decimals={1} unit="kg" estimated why="Epley estimate from load × reps. Not computed above 12 reps." unknownTip={preview.note ?? 'Not estimated for this set'} />
            </span>
            {queued > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <QueuedChip /> <span className="num text-[11.5px] text-ink-3">{queued}</span>
              </span>
            ) : null}
          </p>
          {error ? <InlineError error={error} /> : null}
        </div>

        {/* ── rest ring (desktop multi-column; mobile uses the sticky bottom rest bar) */}
        <div className="hidden items-center justify-center bg-bg px-4 py-5 lg:col-span-3 lg:flex">
          <RestTimer rest={rest} onChange={setRest} preset={preset} onPreset={setPreset} muted={muted} onToggleMute={toggleMute} suppressAlert />
        </div>

        {/* ── plate loader */}
        <div className={cx('bg-bg px-4 py-5 sm:px-6 lg:col-span-4', liveTab !== 'plates' && 'hidden lg:block')}>
          {draft.load_mode === 'external' ? (
            <PlateLoader loadKg={loadKg} onLoadKg={(kg) => patch({ load: Number(fromKg(kg, draft.unit).toFixed(draft.unit === 'kg' ? 2 : 1)) })} bar={bar} onBar={setBar} reps={draft.reps} />
          ) : (
            <div className="flex h-full flex-col justify-center">
              <p className="eyebrow">Bodyweight movement</p>
              <p className="kin mt-1 text-[44px] leading-[0.95]">
                {draft.load_mode === 'bodyweight_only' ? 'BW' : draft.load_mode === 'weighted_bodyweight' ? `BW + ${fmtTrim(draft.load, 2)}` : `BW − ${fmtTrim(draft.load, 2)}`}
                {draft.load_mode !== 'bodyweight_only' ? <span className="ml-1.5 text-[20px] text-ink-3">{draft.unit}</span> : null}
              </p>
              <p className="mt-2 text-[12.5px] leading-snug text-ink-2">
                Uses <Num value={bodyweightKg} decimals={1} unit="kg" unknownTip="No bodyweight ref" /> bodyweight ref. Switch to Weighted to load the bar.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* ── expanding panels */}
      {panel === 'bulk' ? (
        <div className="rise border-t border-line px-4 py-5 sm:px-6">
          <BulkSets picked={picked} draft={draft} bar={bar} sessionId={sessionId} busy={busy} onLog={(drafts) => logSets(drafts)} onClose={() => setPanel('none')} />
        </div>
      ) : null}
      {panel === 'finish' ? (
        <div className="rise border-t border-line px-4 py-5 sm:px-6">
          <FinishPanel
            session={data}
            onClose={() => setPanel('none')}
            onDone={(result, action) => {
              setRest({ endsAt: null, totalS: preset });
              notifyDataChanged();
              if (action === 'finish') {
                celebrate({ tone: 'accent', label: 'Workout finished' });
                toast.push({
                  title: `${result.session.title ?? 'Workout'} finished`,
                  detail: `${result.session.summary.set_count} sets · ${fmt(result.session.summary.volume_kg)} kg${result.next_planned ? ` · next up: ${result.next_planned.day_name}` : ''}`,
                  tone: 'ok',
                  undo: result.undo,
                  ttlMs: 9000,
                });
              } else toast.push({ title: 'Session abandoned', detail: 'Logged sets are kept. The cycle did not advance.', tone: 'attn', undo: result.undo });
              onFinished(result);
            }}
          />
        </div>
      ) : null}

      {/* ── session log */}
      <div className={cx('px-4 py-5 sm:px-6 lg:border-t lg:border-line', liveTab !== 'session' && 'hidden lg:block')}>
        <p className="eyebrow mb-3">This session</p>
        {data.blocks.length === 0 ? (
          <p className="rounded-[4px] border border-dashed border-line px-4 py-6 text-center text-[13.5px] text-ink-3">No sets yet. Pick an exercise above to log your first set.</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {data.blocks.map((block) => {
              const exercise: Picked = { id: block.exercise_id, name: block.exercise_name, mode: block.load_mode, last: null };
              return (
                <section key={`${block.block_index}-${block.exercise_id}`} className="rounded-[4px] border border-line">
                  <header className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[14.5px] font-semibold">{block.exercise_name}</p>
                      {block.variant_name ? <p className="truncate text-[11.5px] text-ink-3">{block.variant_name}</p> : null}
                    </div>
                    <button
                      type="button"
                      className="btn btn-quiet btn-sm shrink-0"
                      onClick={() => {
                        const lastSet = block.sets[block.sets.length - 1];
                        setPicked(exercise);
                        if (lastSet) setDraft(setToDraft(lastSet, draft));
                        setLiveTab('log');
                        loggerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                      }}
                    >
                      <Repeat2 size={13} /> Repeat
                    </button>
                  </header>
                  <ol>
                    {block.sets.map((s, i) => {
                      const asDraft = setToDraft(s, draft);
                      const pr = flash.has(s.id);
                      return (
                        <li
                          key={s.id}
                          className={cx(
                            'flex items-center gap-2.5 border-b border-line px-3.5 py-2 last:border-b-0',
                            pr && 'animate-enter border-l-2 border-gold bg-gold/12',
                          )}
                        >
                          <span className="num w-5 shrink-0 text-[12px] text-ink-3">{i + 1}</span>
                          <span className="num min-w-0 flex-1 truncate text-[14.5px] font-semibold">
                            {describeLoad(s.load_mode, s.input_load, s.input_unit)} × {s.reps ?? '—'}
                            <span className={cx('ml-2 text-[11px] font-medium', pr ? 'opacity-80' : 'text-ink-3')}>
                              {TYPE_LABEL[s.set_type] ?? s.set_type}
                              {s.rir !== null ? ` · RPE ${fmtTrim(10 - s.rir, 1)}` : ''}
                            </span>
                          </span>
                          {s.pr_flags.map((f) => (
                            <span key={f} title={`Personal record: ${PR_LABEL[f]}`} className="shrink-0">
                              <PrMedal flag={f} size={18} />
                            </span>
                          ))}
                          <span className="shrink-0 text-[12px] text-ink-2">
                            <Num value={s.e1rm_kg} decimals={1} estimated why="Estimated one-rep max (Epley)" unknownTip="No e1RM for this set" />
                          </span>
                          <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" aria-label={`Remove set ${i + 1} of ${block.exercise_name}`} onClick={() => void removeSet(s.id, { exercise, draft: asDraft })}>
                            <Trash2 size={13} />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              );
            })}
          </div>
        )}
      </div>

      {/* ── bottom action deck: pinned cleanly above mobile tab bar (and above CoachOrb z-45 so Finish is never blocked) */}
      <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+58px)] z-[46] border-t border-line bg-bg/95 backdrop-blur md:bottom-0 md:z-20">
        <MobileRestBar
          rest={rest}
          restNow={restNow}
          preset={preset}
          muted={muted}
          onStart={() => {
            if (!muted) primeRestAudio();
            setRest({ endsAt: Date.now() + preset * 1000, totalS: preset });
          }}
          onNudge={nudgeRest}
          onSkip={() => setRest({ endsAt: null, totalS: preset })}
          onToggleMute={toggleMute}
        />
        <div className="flex items-stretch gap-2 px-3 py-2.5 sm:px-6">
          <button type="button" className="btn btn-primary tactile min-h-[48px] min-w-0 flex-[2.2] !text-[16px]" disabled={!canLog || busy} onClick={() => void logSets([draft])}>
            {busy ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} strokeWidth={3} />}
            <span className="truncate">{picked ? `Log ${draftLabel(draft)}` : 'Pick an exercise'}</span>
          </button>
          <button
            type="button"
            className="btn tactile hidden min-h-[48px] flex-1 lg:inline-flex"
            onClick={() => {
              if (rest.endsAt === null && !muted) primeRestAudio();
              setRest(rest.endsAt === null ? { endsAt: Date.now() + preset * 1000, totalS: preset } : { endsAt: null, totalS: preset });
            }}
            aria-label={rest.endsAt === null ? `Start a ${preset} second rest` : 'Stop the rest timer'}
          >
            <Timer size={17} /> <DeckClock rest={rest} preset={preset} />
          </button>
          <button type="button" className="btn tactile min-h-[48px] min-w-[44px] flex-1" aria-label="Bulk set tools" aria-expanded={panel === 'bulk'} onClick={() => setPanel(panel === 'bulk' ? 'none' : 'bulk')}>
            <Layers size={17} /> <span className="hidden sm:inline">Bulk</span>
          </button>
          <button type="button" className="btn tactile min-h-[48px] min-w-[44px] flex-1" aria-label="Finish workout" aria-expanded={panel === 'finish'} onClick={() => setPanel(panel === 'finish' ? 'none' : 'finish')}>
            <Flag size={17} /> <span className="hidden sm:inline">Finish</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function setToDraft(s: WorkoutSessionDto['blocks'][number]['sets'][number], fallback: DraftSet): DraftSet {
  const known = (['warmup', 'working', 'top', 'backoff', 'drop'] as const).find((t) => t === s.set_type);
  return {
    set_type: known ?? 'working',
    load_mode: s.load_mode,
    load: s.input_load ?? fallback.load,
    unit: s.input_unit ?? fallback.unit,
    reps: s.reps ?? fallback.reps,
    rpe: s.rir === null ? null : 10 - s.rir,
  };
}

/** "Bench 85kg x 8" / "85x8 rpe 8" — the looser shapes people type into a single-set form. */
function prefillLoose(text: string, pickByName: (name: string, then?: () => void) => Promise<void>, setDraft: React.Dispatch<React.SetStateAction<DraftSet>>): boolean {
  const m = /^(.*?)(\d+(?:[.,]\d+)?)\s*(kg|lbs?)?\s*(?:x|×|for)\s*(\d{1,3})(?:\s*(?:reps?))?(?:.*?\brpe\s*(\d+(?:\.\d+)?))?/i.exec(text.trim());
  if (!m) return false;
  const name = (m[1] ?? '').replace(/[@:,-]\s*$/, '').trim();
  const load = Number((m[2] ?? '').replace(',', '.'));
  const reps = Number(m[4]);
  const rpe = m[5] ? Number(m[5]) : null;
  if (!Number.isFinite(load) || !Number.isFinite(reps) || reps < 1) return false;
  const apply = () => setDraft((d) => ({ ...d, load_mode: 'external', load, unit: m[3]?.toLowerCase().startsWith('lb') ? 'lb' : m[3] ? 'kg' : d.unit, reps, rpe: rpe !== null && rpe >= 6 && rpe <= 10 ? rpe : d.rpe }));
  if (name) void pickByName(name, apply);
  else apply();
  return true;
}

function HudStat({ label, value, unit, gold }: { label: string; value: string; unit?: string; gold?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className={cx('kin mt-0.5 truncate text-[24px] leading-none sm:text-[34px]', gold && 'text-gold')} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {value}
        {unit ? <span className="ml-1 text-[12px] text-ink-3 sm:text-[13px]">{unit}</span> : null}
      </dd>
    </div>
  );
}

function DeckClock({ rest, preset }: { rest: RestState; preset: number }) {
  const running = rest.endsAt !== null;
  const now = useNow(250, running);
  const remaining = rest.endsAt === null ? preset : Math.max(0, Math.ceil((rest.endsAt - now) / 1000));
  return <span className="num text-[15px] font-semibold">{fmtClock(remaining)}</span>;
}

function MobileRestBar({
  rest,
  restNow,
  preset,
  muted,
  onStart,
  onNudge,
  onSkip,
  onToggleMute,
}: {
  rest: RestState;
  restNow: number;
  preset: number;
  muted: boolean;
  onStart: () => void;
  onNudge: (delta: number) => void;
  onSkip: () => void;
  onToggleMute: () => void;
}) {
  const running = rest.endsAt !== null;
  const remainingMs = rest.endsAt === null ? 0 : Math.max(0, rest.endsAt - restNow);
  const remaining = running ? Math.ceil(remainingMs / 1000) : preset;
  const done = running && remainingMs === 0;
  const frac = running && rest.totalS > 0 ? Math.min(1, Math.max(0, remainingMs / (rest.totalS * 1000))) : 0;

  return (
    <div className="relative border-b border-line px-3 py-2 sm:px-6 lg:hidden" role="timer" aria-label={running ? `Rest: ${fmtClock(remaining)} remaining` : `Rest timer ready (${fmtClock(preset)})`}>
      {running ? (
        <span
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] origin-left transition-transform duration-200 linear"
          style={{
            background: done ? 'var(--ok)' : 'var(--accent)',
            transform: `scaleX(${done ? 1 : frac})`,
          }}
          aria-hidden
        />
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Timer size={15} className={cx('shrink-0', done ? 'text-ok' : running ? 'text-accent' : 'text-ink-3')} aria-hidden />
          <span className={cx('eyebrow !text-[10px]', done ? '!text-ok' : running ? '!text-accent' : undefined)}>{done ? 'Go' : 'Rest'}</span>
          <span className={cx('kin text-[26px] leading-none', done ? 'text-ok' : running ? 'text-ink' : 'text-ink-2')} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {fmtClock(remaining)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" className="btn btn-sm !min-h-[34px] !px-2.5 num" onClick={() => onNudge(15)} aria-label="Add 15 seconds to rest timer">
            +15s
          </button>
          {running ? (
            <button type="button" className="btn btn-quiet btn-sm !min-h-[34px] !px-2.5" onClick={onSkip} aria-label={done ? 'Reset rest timer' : 'Skip rest timer'}>
              <SkipForward size={13} aria-hidden /> {done ? 'Reset' : 'Skip'}
            </button>
          ) : (
            <button type="button" className="btn btn-sm !min-h-[34px] !px-2.5" onClick={onStart} aria-label={`Start ${preset} second rest timer`}>
              <Play size={12} aria-hidden /> Start
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet btn-icon btn-sm !h-[34px] !min-h-[34px] !w-[34px]"
            aria-label={muted ? 'Unmute rest chime' : 'Mute rest chime'}
            aria-pressed={muted}
            onClick={onToggleMute}
          >
            {muted ? <VolumeX size={14} className="text-ink-3" /> : <Volume2 size={14} />}
          </button>
        </div>
      </div>
    </div>
  );
}

function BigStepper({ label, value, step, min, integer = false, onChange, aside }: { label: string; value: number; step: number; min: number; integer?: boolean; onChange: (value: number) => void; aside?: React.ReactNode }) {
  const [text, setText] = useState<string | null>(null);
  const bump = (delta: number) => onChange(Math.max(min, Number((value + delta).toFixed(2))));
  return (
    <div className="rounded-[4px] border border-line px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow !text-[10px]">{label}</p>
        {aside}
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <button type="button" className="btn btn-icon tactile !h-11 !min-h-[44px] !w-11 shrink-0" aria-label={`${label}: decrease by ${step}`} onClick={() => bump(-step)}>
          <Minus size={16} />
        </button>
        <input
          className="kin w-full min-w-0 bg-transparent text-center text-[34px] leading-none text-ink outline-none sm:text-[40px]"
          style={{ fontVariantNumeric: 'tabular-nums' }}
          inputMode={integer ? 'numeric' : 'decimal'}
          aria-label={label}
          value={text ?? fmtTrim(value, 2)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setText(e.target.value);
            const n = toNumber(e.target.value);
            if (n !== null && n >= min) onChange(integer ? Math.round(n) : n);
          }}
          onBlur={() => setText(null)}
        />
        <button type="button" className="btn btn-icon tactile !h-11 !min-h-[44px] !w-11 shrink-0" aria-label={`${label}: increase by ${step}`} onClick={() => bump(step)}>
          <Plus size={16} />
        </button>
      </div>
    </div>
  );
}

function ExercisePicker({ picked, onPick, onClear }: { picked: Picked | null; onPick: (p: Picked) => void; onClear: () => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const q = useDebounced(query.trim(), 180);
  const results = useApi(open && q.length >= 2 ? `ex:${q}` : null, (signal) => api.exercises.search(q, signal));

  if (picked) {
    return (
      <div className="flex items-center gap-2 rounded-[4px] border border-accent/60 bg-surface px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="eyebrow !text-[10px] !text-accent">Exercise</p>
          <p className="truncate text-[17px] font-semibold">{picked.name}</p>
        </div>
        <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={onClear}>
          Change <ChevronDown size={13} />
        </button>
      </div>
    );
  }
  return (
    <div className="relative">
      <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
      <input
        className="input !h-12 !pl-10 text-[15px]"
        placeholder="Search exercises — bench, squat, pull-up…"
        aria-label="Search exercises"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
      />
      {open && q.length >= 2 ? (
        <div className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-[280px] overflow-auto rounded-[4px] border border-line bg-elevated p-1.5 shadow-[var(--shadow-sheet)]">
          {results.initial || results.loading ? <p className="px-3 py-2.5 text-[13px] text-ink-3">Searching…</p> : null}
          {results.error && !results.data ? <LoadError error={results.error} what="exercises" onRetry={results.reload} compact /> : null}
          {results.data && results.data.length === 0 && !results.loading ? <p className="px-3 py-2.5 text-[13px] text-ink-3">No exercise matches “{q}”.</p> : null}
          {(results.data ?? []).map((r) => (
            <button
              key={r.exercise_id}
              type="button"
              className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface"
              onClick={() => {
                onPick(toPicked(r));
                setQuery('');
                setOpen(false);
              }}
            >
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-semibold">{r.name}</span>
                <span className="block truncate text-[11.5px] text-ink-3">{[...(r.primary_muscles ?? []), ...(r.equipment ?? [])].map((x) => x.replace(/_/g, ' ')).join(' · ') || LOAD_MODE_LABEL[r.default_load_mode]}</span>
              </span>
              <span className="chip shrink-0">{LOAD_MODE_LABEL[r.default_load_mode]}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── bulk tools

type BulkTab = 'matrix' | 'ramp' | 'top' | 'paste';

function BulkSets({
  picked,
  draft,
  bar,
  sessionId,
  busy,
  onLog,
  onClose,
}: {
  picked: Picked | null;
  draft: DraftSet;
  bar: BarKind;
  sessionId: string;
  busy: boolean;
  onLog: (drafts: DraftSet[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<BulkTab>('matrix');
  const [count, setCount] = useState(4);
  const [reps, setReps] = useState(draft.reps);
  const [load, setLoad] = useState(draft.load);
  const [topReps, setTopReps] = useState(5);
  const [backoffs, setBackoffs] = useState(2);
  const [backReps, setBackReps] = useState(8);
  const [paste, setPaste] = useState('');
  const [lines, setLines] = useState<{ key: string; lines: RoutineLine[] } | null>(null);
  const step = draft.unit === 'kg' ? 2.5 : 5;
  const floor = Number(fromKg(BARS[bar].kg, draft.unit).toFixed(1));

  const drafts = useMemo<DraftSet[]>(() => {
    if (tab === 'matrix') return matrixSets(count, reps, load, { load_mode: draft.load_mode, unit: draft.unit, rpe: null });
    if (tab === 'ramp') return warmupRamp(load, draft.unit, step, floor);
    if (tab === 'top') return topSetWithBackoffs(load, topReps, backoffs, backReps, draft.unit, step);
    return [];
  }, [tab, count, reps, load, topReps, backoffs, backReps, draft.load_mode, draft.unit, step, floor]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Bulk tool"
          value={tab}
          onChange={setTab}
          size="sm"
          options={[
            { value: 'matrix', label: 'Quick Matrix' },
            { value: 'ramp', label: 'Warm-up Ramp' },
            { value: 'top', label: 'Top + Back-offs' },
            { value: 'paste', label: 'Paste Routine' },
          ]}
        />
        <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Close bulk tools" onClick={onClose}>
          <X size={15} />
        </button>
      </div>

      {tab === 'paste' ? (
        <div>
          <textarea
            className="input min-h-[104px] font-mono text-[13px]"
            placeholder={'Bench 4x8 @ 85kg\nPull-ups 3x8 BW+10kg\nDips 3x12 BW'}
            aria-label="Paste a text routine"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={!paste.trim()} onClick={() => setLines({ key: uuid(), lines: parseRoutine(paste) })}>
              Stage {parseRoutine(paste).length || ''} line{parseRoutine(paste).length === 1 ? '' : 's'}
            </button>
            <AiPrefill
              example="Bench 4x8 @ 85kg, Pull-ups 3x8 BW"
              onPlan={(actions) => {
                const text = actions.flatMap((a) => (a.kind === 'sets' ? [a.text] : [])).join('\n');
                if (!text) return false;
                setPaste(text);
                setLines({ key: uuid(), lines: parseRoutine(text) });
                return true;
              }}
            />
          </div>
          {lines ? (
            <div className="mt-3">
              <SetStaging key={lines.key} initialLines={lines.lines} sessionId={sessionId} onCommitted={() => notifyDataChanged()} />
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {!picked ? <p className="mb-3 rounded-[4px] border border-dashed border-line px-3 py-2 text-[12.5px] text-ink-3">Pick an exercise above first.</p> : null}
          <div className="flex flex-wrap items-end gap-3">
            {tab === 'matrix' ? <MiniField label="Sets" value={count} onChange={setCount} min={1} max={20} integer /> : null}
            {tab === 'matrix' ? <MiniField label="Reps" value={reps} onChange={setReps} min={1} max={100} integer /> : null}
            <MiniField label={tab === 'matrix' ? `Load (${draft.unit})` : `Top load (${draft.unit})`} value={load} onChange={setLoad} min={0} max={1000} />
            {tab === 'top' ? <MiniField label="Top reps" value={topReps} onChange={setTopReps} min={1} max={30} integer /> : null}
            {tab === 'top' ? <MiniField label="Back-offs" value={backoffs} onChange={setBackoffs} min={0} max={10} integer /> : null}
            {tab === 'top' ? <MiniField label="Back-off reps" value={backReps} onChange={setBackReps} min={1} max={30} integer /> : null}
          </div>
          <p className="mt-2 text-[11.5px] text-ink-3">
            {tab === 'matrix'
              ? 'Identical working sets in one write.'
              : tab === 'ramp'
                ? `50% × 5 → 70% × 3 → 85% × 1 (min ${BARS[bar].label} bar).`
                : `Top set + back-offs at −10%.`}
          </p>
          <ol className="mt-3 flex flex-wrap gap-1.5">
            {drafts.map((d, i) => (
              <li key={i} className="chip num !h-auto !py-1">
                <span className="font-sans text-[10px] font-bold uppercase tracking-[0.08em] opacity-70">{TYPE_LABEL[d.set_type]}</span> {draftLabel(d)}
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="btn btn-primary tactile mt-3 w-full"
            disabled={!picked || drafts.length === 0 || busy || (draft.load_mode !== 'bodyweight_only' && load <= 0)}
            onClick={() => void onLog(drafts).then((ok) => (ok ? onClose() : undefined))}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Layers size={15} />} Log {drafts.length} set{drafts.length === 1 ? '' : 's'}
            {picked ? ` of ${picked.name}` : ''}
          </button>
        </>
      )}
    </div>
  );
}

function MiniField({ label, value, onChange, min, max, integer = false }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; integer?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input
        className="input input-sm input-num !w-[92px]"
        inputMode={integer ? 'numeric' : 'decimal'}
        value={text ?? fmtTrim(value, 2)}
        onChange={(e) => {
          setText(e.target.value);
          const n = toNumber(e.target.value);
          if (n !== null && n >= min && n <= max) onChange(integer ? Math.round(n) : n);
        }}
        onBlur={() => setText(null)}
      />
    </label>
  );
}

// ─────────────────────────────────────────────────────────────── finish

function FinishPanel({ session, onClose, onDone }: { session: WorkoutSessionDto; onClose: () => void; onDone: (result: WorkoutFinishedDto, action: 'finish' | 'abandon') => void }) {
  const [rpe, setRpe] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<'finish' | 'abandon' | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => setError(null), [rpe, notes]);

  const run = async (action: 'finish' | 'abandon') => {
    setBusy(action);
    setError(null);
    try {
      const result = await api.workouts.finish(session.id, { action, ...(rpe !== null ? { session_rpe: rpe } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) });
      onDone(result, action);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="kin text-[30px] leading-none">Finish the session</p>
        <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Close" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <p className="text-[13px] text-ink-2">
        <span className="num text-ink">{session.summary.set_count}</span> sets · <span className="num text-ink">{fmt(session.summary.volume_kg)}</span> kg ·{' '}
        <span className="num text-ink">{session.summary.pr_count}</span> PR{session.summary.pr_count === 1 ? '' : 's'}. Finishing advances your cycle.
      </p>
      <div className="mt-3">
        <span className="label">Session RPE · optional</span>
        <div role="radiogroup" aria-label="Session RPE" className="flex flex-wrap gap-1.5">
          {[5, 6, 7, 8, 9, 10].map((r) => (
            <button key={r} type="button" role="radio" aria-checked={rpe === r} data-on={rpe === r} className="pill num" onClick={() => setRpe(rpe === r ? null : r)}>
              {r}
            </button>
          ))}
        </div>
      </div>
      <label className="mt-3 block">
        <span className="label">Notes · optional</span>
        <input className="input" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="Felt strong, left shoulder tight on dips…" />
      </label>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary tactile flex-1" disabled={busy !== null || session.summary.set_count === 0} onClick={() => void run('finish')}>
          {busy === 'finish' ? <Loader2 size={15} className="animate-spin" /> : <Flag size={15} />} Finish workout
        </button>
        <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void run('abandon')} title="End without advancing the rotation. Logged sets are kept.">
          {busy === 'abandon' ? <Loader2 size={15} className="animate-spin" /> : null} Abandon
        </button>
      </div>
      {session.summary.set_count === 0 ? <p className="mt-2 text-[11.5px] text-ink-3">Log at least one set to finish, or abandon the session.</p> : null}
    </div>
  );
}
