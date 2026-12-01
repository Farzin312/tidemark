'use client';

import { Check, ChevronDown, Flag, Flame, Layers, Loader2, Minus, Pencil, Play, Plus, Repeat2, Search, SkipForward, Sun, Timer, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { LoadMode, WorkoutSessionDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type ExerciseSearchResult, type PlannedExerciseDto, type SetInput, type WorkoutFinishedDto } from '../../lib/client/api';
import { fmt, fmtClock, fmtDate, fmtTrim, titleCase, toNumber, uuid } from '../../lib/client/format';
import { alternativesText, BODYWEIGHT_EQUIPMENT, CUSTOM_EQUIPMENT, CUSTOM_MUSCLES, plannedExercisesOf, plannedName, prescriptionExtras, setsRepsText } from '../../lib/client/programs';
import { useApi, useDebounced, useLocalState, useMounted, useNow } from '../../lib/client/hooks';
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
import { playRestChime, primeRestAudio, REST_AUTO_KEY, REST_MUTED_KEY, REST_PRESETS, RestTimer, type RestState } from './RestTimer';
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
  /** Catalogue equipment when known (search / custom create); `null` when picked from a logged block. */
  equipment?: string[] | null;
  /** The planned variant (e.g. Weighted Pull-Up), carried onto every set logged while it is picked. */
  variant_id?: string | null;
  variant_name?: string | null;
}

const WAKE_LOCK_KEY = 'cadence.wake-lock.v1';
/** Equipment that warms up by ramping a loaded implement. Unknown equipment (null) also qualifies for external loads. */
const RAMP_EQUIPMENT = ['barbell', 'dumbbell', 'ez_bar', 'trap_bar', 'kettlebell', 'smith_machine'];
const SINGLE_IMPLEMENT = ['dumbbell', 'kettlebell'];
const BAR_IMPLEMENT = ['barbell', 'ez_bar', 'trap_bar', 'smith_machine'];

// ─────────────────────────────────────────────────────────────── previous performance

interface PrevSet {
  set_index: number;
  weight_kg: number | null;
  reps: number | null;
  rpe: number | null;
  set_type: string;
}
interface PrevEntry {
  session_id: string;
  local_date: string;
  sets: PrevSet[];
}
interface Cue {
  date: string;
  sets: PrevSet[];
  top: PrevSet;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-11-24` → `Nov 24`. */
function monthDay(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return m && d ? `${MONTHS[m - 1] ?? ''} ${d}` : date;
}

/** Last session's working sets for one exercise (warm-ups only when nothing else was logged), plus its heaviest set. */
function cueFor(entry: PrevEntry | undefined, currentSessionId: string): Cue | null {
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

function loadIn(kg: number, unit: 'kg' | 'lb'): number {
  return Number(fromKg(kg, unit).toFixed(unit === 'kg' ? 2 : 1));
}

function loadText(kg: number | null, unit: 'kg' | 'lb'): string {
  return kg === null ? 'BW' : `${fmtTrim(loadIn(kg, unit), unit === 'kg' ? 2 : 1)} ${unit}`;
}

/** `80 kg × 8, 8, 7` when the load held; `80 kg × 8 · 85 kg × 5` when it moved. */
function cueText(cue: Cue, unit: 'kg' | 'lb'): string {
  const reps = (x: PrevSet) => (x.reps === null ? '—' : String(x.reps));
  const first = cue.sets[0];
  if (first && cue.sets.every((x) => x.weight_kg === first.weight_kg)) return `${loadText(first.weight_kg, unit)} × ${cue.sets.map(reps).join(', ')}`;
  return cue.sets.map((x) => `${loadText(x.weight_kg, unit)} × ${reps(x)}`).join(' · ');
}

// ─────────────────────────────────────────────────────────────── screen wake lock

/** Holds a `screen` wake lock while enabled; re-acquires after the tab returns, releases on disable/unmount. */
function useWakeLock(enabled: boolean): { supported: boolean; active: boolean } {
  const mounted = useMounted();
  const supported = mounted && typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (!enabled || !supported) return;
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible' || sentinel) return;
      try {
        const next = await navigator.wakeLock?.request('screen');
        if (!next) return;
        if (cancelled) {
          void next.release().catch(() => undefined);
          return;
        }
        sentinel = next;
        setHeld(true);
        next.addEventListener('release', () => {
          if (sentinel === next) sentinel = null;
          setHeld(false);
        });
      } catch {
        setHeld(false);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      const current = sentinel;
      sentinel = null;
      if (current) void current.release().catch(() => undefined);
    };
  }, [enabled, supported]);

  return { supported, active: enabled && supported && held };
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
  return { id: r.exercise_id, name: r.name, mode: r.default_load_mode, last, equipment: r.equipment ?? null };
}

interface PlanItem {
  plan: PlannedExerciseDto;
  name: string;
  /** Sets already logged against this exercise in the session (warm-ups excluded). */
  done: number;
}

/** The session's plan matched against what has been logged so far, by exercise id first and then by name. */
function planProgress(plan: WorkoutSessionDto['plan'], blocks: WorkoutSessionDto['blocks']): PlanItem[] {
  return plannedExercisesOf(plan).map((p) => {
    const name = plannedName(p);
    const block = blocks.find((b) => (p.exercise_id ? b.exercise_id === p.exercise_id : false) || b.exercise_name.toLowerCase() === name.toLowerCase());
    return { plan: p, name, done: block ? block.sets.filter((s) => s.set_type !== 'warmup').length : 0 };
  });
}

function draftLabel(d: DraftSet): string {
  return `${describeLoad(d.load_mode, d.load_mode === 'bodyweight_only' ? null : d.load, d.unit)} × ${d.reps}`;
}

/** The Kinetic HUD: one live session, logged a set at a time or in bulk, with a rest ring and a clickable bar. */
export function LiveSession({ sessionId, onFinished }: { sessionId: string; onFinished: (result: WorkoutFinishedDto, action: 'finish' | 'abandon') => void }) {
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
  const [autoRest, setAutoRest] = useLocalState<boolean>(REST_AUTO_KEY, true);
  const [keepAwake, setKeepAwake] = useLocalState<boolean>(WAKE_LOCK_KEY, false);
  const [editing, setEditing] = useState<string | null>(null);
  const [liveTab, setLiveTab] = useState<LiveTab>('log');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [queued, setQueued] = useState(0);
  const [flash, setFlash] = useState<Set<string>>(() => new Set());
  const [panel, setPanel] = useState<'none' | 'bulk' | 'finish'>('none');
  const loggerRef = useRef<HTMLDivElement>(null);
  const chimeFiredRef = useRef<number | null>(null);

  // Previous-performance cues for every exercise in this session plus the one being logged.
  const blockKey = (data?.blocks ?? []).map((b) => b.exercise_id).join(',');
  const pickedId = picked?.id ?? null;
  const cueIds = useMemo(() => [...new Set([...(blockKey ? blockKey.split(',') : []), ...(pickedId ? [pickedId] : [])])].sort(), [blockKey, pickedId]);
  const previous = useApi(cueIds.length > 0 ? `prev-sets:${cueIds.join(',')}` : null, (signal) => api.workouts.previousSets(cueIds, signal));
  const cueOf = (exerciseId: string): Cue | null => cueFor(previous.data?.by_exercise[exerciseId], sessionId);

  const wake = useWakeLock(keepAwake && data?.status === 'in_progress');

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

  const choosePreset = (seconds: number) => {
    setPreset(seconds);
    if (rest.endsAt !== null) {
      if (!muted) primeRestAudio();
      setRest({ endsAt: Date.now() + seconds * 1000, totalS: seconds });
    }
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

  /** Pick a planned exercise and pre-fill its prescription: reps (or the range floor), RPE from target RIR, rest length. */
  const pickPlanned = (item: PlanItem) => {
    const p = item.plan;
    const variant = p.variant_id ? { variant_id: p.variant_id, variant_name: p.variant_name ?? null } : {};
    const apply = () => {
      // The plan's load mode (e.g. `weighted_bodyweight` for Weighted Pull-Up) wins over the exercise default.
      const planMode = isLoadMode(p.load_mode) ? p.load_mode : null;
      setDraft((d) => {
        const reps = p.reps ?? p.reps_min ?? null;
        const rpe = p.target_rir != null ? Math.min(10, Math.max(6, 10 - p.target_rir)) : null;
        return { ...d, set_type: 'working', ...(planMode ? { load_mode: planMode } : {}), ...(reps !== null && reps >= 1 ? { reps } : {}), ...(rpe !== null ? { rpe } : {}) };
      });
      if (p.variant_id) setPicked((cur) => (cur ? { ...cur, ...variant } : cur));
      if (p.rest_s != null && (REST_PRESETS as readonly number[]).includes(p.rest_s) && rest.endsAt === null) setPreset(p.rest_s);
    };
    const block = data?.blocks.find((b) => (p.exercise_id ? b.exercise_id === p.exercise_id : false) || b.exercise_name.toLowerCase() === item.name.toLowerCase());
    const id = p.exercise_id ?? block?.exercise_id;
    if (id) {
      pick({ id, name: block?.exercise_name ?? item.name, mode: p.load_mode ?? block?.load_mode ?? 'external', last: null, equipment: null, ...variant });
      apply();
      return;
    }
    void pickByName(item.name, apply);
  };

  const logSets = async (drafts: DraftSet[], exercise: Picked | null = picked) => {
    if (!exercise || drafts.length === 0 || busy) return false;
    const sets: SetInput[] = drafts.map((d) => {
      const rir = rpeToRir(d.rpe);
      return {
        client_set_id: uuid(),
        exercise_id: exercise.id,
        ...(exercise.variant_id ? { variant_id: exercise.variant_id } : {}),
        set_type: d.set_type,
        load_mode: d.load_mode,
        ...(d.load_mode === 'bodyweight_only' ? {} : { load: { value: d.load, unit: d.unit } }),
        reps: d.reps,
        ...(rir !== undefined ? { rir } : {}),
      };
    });
    const restsAfter = autoRest && drafts.some((d) => d.set_type !== 'warmup');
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
        const detail = [prIds.length > 0 ? `${prIds.length} personal record${prIds.length === 1 ? '' : 's'}` : null, restsAfter ? 'rest timer started' : null].filter(Boolean).join(' · ');
        toast.push({
          title,
          detail: detail ? detail.charAt(0).toUpperCase() + detail.slice(1) : undefined,
          tone: 'ok',
          undo: res.undo ?? null,
        });
        notifyDataChanged();
      }
      if (restsAfter) {
        if (!muted) primeRestAudio();
        setRest({ endsAt: Date.now() + preset * 1000, totalS: preset });
      }
      return true;
    } catch (cause) {
      setError(cause);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const removeSet = async (setId: string, redo: { exercise: Picked; draft: DraftSet }): Promise<boolean> => {
    try {
      await api.workouts.deleteSet(sessionId, setId);
      setEditing((id) => (id === setId ? null : id));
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
              ...(redo.exercise.variant_id ? { variant_id: redo.exercise.variant_id } : {}),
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
      return true;
    } catch (cause) {
      toast.fail('Nothing was removed', cause);
      return false;
    }
  };

  const applyCue = (cue: Cue, bump: number) =>
    setDraft((d) => {
      const next: DraftSet = { ...d, set_type: 'working', reps: cue.top.reps ?? d.reps };
      if (d.load_mode === 'external' && cue.top.weight_kg !== null) next.load = Number((loadIn(cue.top.weight_kg, d.unit) + bump).toFixed(2));
      return next;
    });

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
  const planItems = planProgress(data.plan, data.blocks);
  const offPlanBlocks = data.blocks.filter((b) => !planItems.some((it) => (it.plan.exercise_id ? it.plan.exercise_id === b.exercise_id : false) || it.name.toLowerCase() === b.exercise_name.toLowerCase()));
  const planDone = planItems.filter((it) => it.done >= it.plan.sets).length;
  const canLog = picked !== null && draft.reps >= 1 && (draft.load_mode === 'bodyweight_only' || draft.load > 0);
  const loadKg = draft.load_mode === 'external' ? toKg(draft.load, draft.unit) : null;
  const step = draft.unit === 'kg' ? 2.5 : 5;
  const pickedCue = picked ? cueOf(picked.id) : null;
  const equipment = picked?.equipment ?? null;
  const rampable = draft.load_mode === 'external' && (equipment === null || equipment.some((e) => RAMP_EQUIPMENT.includes(e)));
  const singleImplement = equipment !== null && equipment.some((e) => SINGLE_IMPLEMENT.includes(e)) && !equipment.some((e) => BAR_IMPLEMENT.includes(e));
  const rampFloor = singleImplement ? step : Number(fromKg(BARS[bar].kg, draft.unit).toFixed(1));
  const ramp = picked && rampable && draft.load >= rampFloor * 1.5 ? warmupRamp(draft.load, draft.unit, step, rampFloor) : null;

  return (
    <div className="kinetic relative overflow-hidden rounded-lg border border-line bg-bg text-ink">
      {/* ── HUD header */}
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-line px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="eyebrow !text-accent">
              Live session
              {data.cycle?.cycle_position ? (
                <span className="num ml-2 text-ink-3">
                  cycle {data.cycle.cycle_number ?? '—'} · day {data.cycle.cycle_position}
                </span>
              ) : null}
            </p>
            {wake.supported && data.status === 'in_progress' ? (
              <button
                type="button"
                role="switch"
                aria-checked={keepAwake}
                data-on={keepAwake}
                className="pill min-h-[44px] !text-[12.5px] lg:min-h-[30px]"
                title={keepAwake ? 'The screen stays on while this session is live. Tap to allow sleep.' : 'Keep the screen on between sets'}
                onClick={() => setKeepAwake(!keepAwake)}
              >
                <Sun size={13} aria-hidden /> {keepAwake ? (wake.active ? 'Screen awake' : 'Keep awake · waiting') : 'Keep screen awake'}
              </button>
            ) : null}
          </div>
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

          {planItems.length > 0 ? (
            <div className="mt-3">
              <p className="eyebrow !text-[10px]">
                On the plan <span className="num ml-1 text-ink-3">{planDone}/{planItems.length} done</span>
              </p>
              <ul className="-mx-4 mt-1.5 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-wrap lg:px-0" aria-label="Planned exercises">
                {planItems.map((it, i) => {
                  const complete = it.done >= it.plan.sets;
                  const active = picked !== null && ((it.plan.exercise_id ? picked.id === it.plan.exercise_id : false) || picked.name.toLowerCase() === it.name.toLowerCase());
                  const extras = prescriptionExtras(it.plan);
                  const alt = alternativesText(it.plan);
                  return (
                    <li key={`${it.plan.exercise_id ?? it.name}-${i}`} className="shrink-0">
                      <button
                        type="button"
                        aria-pressed={active}
                        className={cx(
                          'tactile flex min-h-[44px] flex-col items-start justify-center rounded-[3px] border px-2.5 py-1 text-left transition-colors',
                          active ? 'border-accent bg-surface' : complete ? 'border-line text-ink-3' : 'border-dashed border-line-strong hover:border-ink-3',
                        )}
                        title={[it.plan.notes, alt, complete ? 'All planned sets logged' : 'Tap to log this exercise'].filter(Boolean).join(' · ')}
                        onClick={() => pickPlanned(it)}
                      >
                        <span className="flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold">
                          {complete ? <Check size={13} className="text-ok" aria-hidden /> : null}
                          {it.plan.superset_group ? <span className="num text-[10.5px] text-accent">{it.plan.superset_group}</span> : null}
                          {it.name}
                          {it.plan.variant_name && it.plan.variant_name.toLowerCase() !== it.name.toLowerCase() ? <span className="font-medium text-ink-2">· {it.plan.variant_name}</span> : null}
                          <span className={cx('num text-[11.5px] font-medium', complete ? 'text-ok' : it.done > 0 ? 'text-accent' : 'text-ink-3')}>
                            {it.done}/{it.plan.sets}
                          </span>
                        </span>
                        <span className="num whitespace-nowrap text-[11px] text-ink-3">
                          {setsRepsText(it.plan)}
                          {extras ? ` · ${extras}` : ''}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {!picked && offPlanBlocks.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {offPlanBlocks.map((b) => (
                <button key={b.exercise_id} type="button" className="pill min-h-[44px] lg:min-h-[30px]" onClick={() => pick({ id: b.exercise_id, name: b.exercise_name, mode: b.load_mode, last: null })}>
                  {b.exercise_name}
                </button>
              ))}
            </div>
          ) : null}

          {picked && pickedCue ? (
            <div className="mt-2.5 border-l-2 border-accent/70 pl-3">
              <p className="num text-[13px] leading-snug text-ink-2">
                <span className="text-ink-3">Last ({monthDay(pickedCue.date)}):</span> <span className="font-semibold text-ink">{cueText(pickedCue, draft.unit)}</span>
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button type="button" className="btn btn-sm tactile min-h-[44px] lg:min-h-[38px]" onClick={() => applyCue(pickedCue, 0)} title="Fill the top set from last time">
                  <Repeat2 size={14} aria-hidden /> Match last
                </button>
                {draft.load_mode === 'external' && pickedCue.top.weight_kg !== null ? (
                  <button type="button" className="btn btn-sm tactile num min-h-[44px] lg:min-h-[38px]" onClick={() => applyCue(pickedCue, step)} title={`Last top set plus ${step} ${draft.unit}`}>
                    +{fmtTrim(step, 1)} {draft.unit}
                  </button>
                ) : null}
              </div>
            </div>
          ) : picked?.last && (picked.last.kg !== null || picked.last.reps !== null) ? (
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

          {ramp ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                className="btn btn-quiet btn-sm tactile min-h-[44px] !px-2 lg:min-h-[38px]"
                disabled={busy}
                onClick={() => void logSets(ramp)}
                title={`Log three warm-up sets toward ${fmtTrim(draft.load, 2)} ${draft.unit}: 50% × 5, 70% × 3, 85% × 1`}
              >
                <Flame size={14} aria-hidden /> Warm-up ramp
              </button>
              <span className="num text-[12px] text-ink-3">
                {ramp.map((d) => `${fmtTrim(d.load, 2)}×${d.reps}`).join(' · ')} {draft.unit}
              </span>
            </div>
          ) : null}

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
          <RestTimer rest={rest} onChange={setRest} preset={preset} onPreset={setPreset} muted={muted} onToggleMute={toggleMute} suppressAlert autoStart={autoRest} onAutoStart={setAutoRest} />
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
              onFinished(result, action);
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
          <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
            {data.blocks.map((block) => {
              const exercise: Picked = { id: block.exercise_id, name: block.exercise_name, mode: block.load_mode, last: null };
              const blockCue = cueOf(block.exercise_id);
              return (
                <section key={`${block.block_index}-${block.exercise_id}`} className="min-w-0 border-t border-line">
                  <header className="flex items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[14.5px] font-semibold">{block.exercise_name}</p>
                      {block.variant_name ? <p className="truncate text-[11.5px] text-ink-3">{block.variant_name}</p> : null}
                      {blockCue ? (
                        <p className="num truncate text-[11.5px] text-ink-3">
                          Last ({monthDay(blockCue.date)}): {cueText(blockCue, block.sets[block.sets.length - 1]?.input_unit ?? draft.unit)}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="btn btn-quiet btn-sm min-h-[44px] shrink-0 lg:min-h-[38px]"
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
                  <ol className="divide-y divide-line border-t border-line">
                    {block.sets.map((s, i) => {
                      const asDraft = setToDraft(s, draft);
                      const pr = flash.has(s.id);
                      const open = editing === s.id;
                      return (
                        <li key={s.id} className={cx(pr && 'animate-enter border-l-2 border-gold bg-gold/12', open && 'bg-surface/50')}>
                          <div className="flex items-center gap-1.5 pl-1">
                            <button
                              type="button"
                              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left"
                              aria-expanded={open}
                              title={open ? 'Close the editor' : 'Edit this set'}
                              onClick={() => setEditing(open ? null : s.id)}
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
                              <span className="num shrink-0 text-[12px] text-ink-2" title={s.e1rm_kg !== null ? 'Estimated one-rep max (Epley)' : 'No e1RM for this set'}>
                                {s.e1rm_kg !== null ? `~${fmtTrim(s.e1rm_kg, 1)}` : '—'}
                              </span>
                              <Pencil size={12} className={cx('shrink-0', open ? 'text-accent' : 'text-ink-3 opacity-60')} aria-hidden />
                              <span className="sr-only">{open ? 'Close editor' : 'Edit set'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-quiet btn-icon btn-sm !h-11 !min-h-[44px] !w-11 shrink-0 lg:!h-9 lg:!min-h-[36px] lg:!w-9"
                              aria-label={`Remove set ${i + 1} of ${block.exercise_name}`}
                              onClick={() => void removeSet(s.id, { exercise, draft: asDraft })}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                          {open ? (
                            <SetEditor
                              key={s.id}
                              sessionId={sessionId}
                              set={s}
                              exerciseName={block.exercise_name}
                              fallback={draft}
                              onClose={() => setEditing(null)}
                              onDelete={() => removeSet(s.id, { exercise, draft: asDraft })}
                            />
                          ) : null}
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
          onPreset={choosePreset}
          autoStart={autoRest}
          onAutoStart={setAutoRest}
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
  onPreset,
  autoStart,
  onAutoStart,
}: {
  rest: RestState;
  restNow: number;
  preset: number;
  muted: boolean;
  onStart: () => void;
  onNudge: (delta: number) => void;
  onSkip: () => void;
  onToggleMute: () => void;
  onPreset: (seconds: number) => void;
  autoStart: boolean;
  onAutoStart: (next: boolean) => void;
}) {
  const trayId = useId();
  const [tray, setTray] = useState(false);
  const running = rest.endsAt !== null;
  const remainingMs = rest.endsAt === null ? 0 : Math.max(0, rest.endsAt - restNow);
  const remaining = running ? Math.ceil(remainingMs / 1000) : preset;
  const done = running && remainingMs === 0;
  const frac = running && rest.totalS > 0 ? Math.min(1, Math.max(0, remainingMs / (rest.totalS * 1000))) : 0;

  return (
    <div className="relative border-b border-line px-3 py-1.5 sm:px-6 lg:hidden" role="timer" aria-label={running ? `Rest: ${fmtClock(remaining)} remaining` : `Rest timer ready (${fmtClock(preset)})`}>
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
        <button
          type="button"
          className="flex min-h-[44px] min-w-0 items-center gap-2 rounded-[3px] pr-1.5 text-left"
          aria-expanded={tray}
          aria-controls={trayId}
          title="Rest length & auto-start"
          onClick={() => setTray(!tray)}
        >
          <Timer size={15} className={cx('shrink-0', done ? 'text-ok' : running ? 'text-accent' : 'text-ink-3')} aria-hidden />
          <span className={cx('eyebrow !text-[10px]', done ? '!text-ok' : running ? '!text-accent' : undefined)}>{done ? 'Go' : 'Rest'}</span>
          <span className={cx('kin text-[26px] leading-none', done ? 'text-ok' : running ? 'text-ink' : 'text-ink-2')} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {fmtClock(remaining)}
          </span>
          {autoStart ? <span className="chip !h-5 !px-1.5 !text-[9.5px] font-bold uppercase tracking-[0.08em]">Auto</span> : null}
          <ChevronDown size={14} className={cx('shrink-0 text-ink-3 transition-transform', tray && 'rotate-180')} aria-hidden />
          <span className="sr-only">Rest length and auto-start options</span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" className="btn btn-sm num !min-h-[44px] !px-2.5" onClick={() => onNudge(15)} aria-label="Add 15 seconds to rest timer">
            +15s
          </button>
          {running ? (
            <button type="button" className="btn btn-quiet btn-sm !min-h-[44px] !px-2.5" onClick={onSkip} aria-label={done ? 'Reset rest timer' : 'Skip rest timer'}>
              <SkipForward size={13} aria-hidden /> {done ? 'Reset' : 'Skip'}
            </button>
          ) : (
            <button type="button" className="btn btn-sm !min-h-[44px] !px-2.5" onClick={onStart} aria-label={`Start ${preset} second rest timer`}>
              <Play size={12} aria-hidden /> Start
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet btn-icon btn-sm !h-11 !min-h-[44px] !w-11"
            aria-label={muted ? 'Unmute rest chime' : 'Mute rest chime'}
            aria-pressed={muted}
            onClick={onToggleMute}
          >
            {muted ? <VolumeX size={14} className="text-ink-3" /> : <Volume2 size={14} />}
          </button>
        </div>
      </div>
      {tray ? (
        <div id={trayId} className="-mx-3 flex items-center gap-1.5 overflow-x-auto px-3 pb-1 pt-1 sm:-mx-6 sm:px-6">
          <div role="radiogroup" aria-label="Rest length" className="flex shrink-0 gap-1.5">
            {REST_PRESETS.map((sec) => (
              <button key={sec} type="button" role="radio" aria-checked={preset === sec} data-on={preset === sec} className="pill num min-h-[44px] shrink-0" onClick={() => onPreset(sec)}>
                {sec}s
              </button>
            ))}
          </div>
          <span className="mx-0.5 h-6 w-px shrink-0 bg-line" aria-hidden />
          <button
            type="button"
            role="switch"
            aria-checked={autoStart}
            data-on={autoStart}
            className="pill min-h-[44px] shrink-0 whitespace-nowrap"
            onClick={() => {
              if (!autoStart && !muted) primeRestAudio();
              onAutoStart(!autoStart);
            }}
          >
            Auto-start rest
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── inline set editor

type SetDto = WorkoutSessionDto['blocks'][number]['sets'][number];
interface SetPatch {
  weight?: number | null;
  load_unit?: 'kg' | 'lb';
  reps?: number | null;
  rpe?: number | null;
  set_type?: string;
}

/** Only the fields that changed, so unknown set types (AMRAP, cluster…) are never overwritten by an edit to reps. */
function setPatch(from: DraftSet, to: DraftSet): SetPatch {
  const out: SetPatch = {};
  if (to.load_mode !== 'bodyweight_only' && (to.load !== from.load || to.unit !== from.unit)) {
    out.weight = to.load;
    out.load_unit = to.unit;
  }
  if (to.reps !== from.reps) out.reps = to.reps;
  if (to.rpe !== from.rpe) out.rpe = to.rpe;
  if (to.set_type !== from.set_type) out.set_type = to.set_type;
  return out;
}

function SetEditor({
  sessionId,
  set,
  exerciseName,
  fallback,
  onClose,
  onDelete,
}: {
  sessionId: string;
  set: SetDto;
  exerciseName: string;
  fallback: DraftSet;
  onClose: () => void;
  onDelete: () => Promise<boolean>;
}) {
  const toast = useToast();
  const [initial] = useState(() => setToDraft(set, fallback));
  const [d, setD] = useState<DraftSet>(initial);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const change = setPatch(initial, d);
  const dirty = Object.keys(change).length > 0;
  const weighted = d.load_mode !== 'bodyweight_only';
  const step = d.unit === 'kg' ? 2.5 : 5;
  const patchD = (next: Partial<DraftSet>) => {
    setD((x) => ({ ...x, ...next }));
    setError(null);
  };

  const save = async () => {
    if (!dirty || busy) return;
    setBusy('save');
    setError(null);
    try {
      await api.workouts.updateSet(sessionId, set.id, change);
      const revert = setPatch(d, initial);
      notifyDataChanged();
      toast.push({
        title: 'Set updated',
        detail: `${exerciseName} · ${draftLabel(d)}`,
        tone: 'ok',
        undo: async () => {
          await api.workouts.updateSet(sessionId, set.id, revert);
          notifyDataChanged();
        },
      });
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="animate-enter mb-3 ml-2 mt-1 border-l-2 border-accent pl-3"
      aria-label={`Edit ${exerciseName} set`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        {weighted ? (
          <InlineStepper label={`Load (${d.unit})`} value={d.load} step={step} min={0} onChange={(load) => patchD({ load })} />
        ) : (
          <div>
            <span className="label">Load</span>
            <p className="kin flex h-11 items-center text-[26px] leading-none text-ink-2">BW</p>
          </div>
        )}
        <InlineStepper label="Reps" value={d.reps} step={1} min={1} integer onChange={(reps) => patchD({ reps })} />
        {weighted ? (
          <Segmented
            label="Unit"
            size="sm"
            value={d.unit}
            onChange={(unit) => patchD({ unit, load: Number(roundLoad(fromKg(toKg(d.load, d.unit), unit), unit === 'kg' ? 2.5 : 5).toFixed(2)) })}
            options={[
              { value: 'kg', label: 'kg' },
              { value: 'lb', label: 'lb' },
            ]}
          />
        ) : null}
      </div>
      <div className="mt-3">
        <span className="label">Set type</span>
        <div role="radiogroup" aria-label="Set type" className="flex gap-1.5 overflow-x-auto pb-0.5">
          {SET_TYPES.map((t) => (
            <button key={t.value} type="button" role="radio" aria-checked={d.set_type === t.value} data-on={d.set_type === t.value} className="pill min-h-[44px] shrink-0 lg:min-h-[34px]" onClick={() => patchD({ set_type: t.value })}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3">
        <span className="label">RPE · tap again to clear</span>
        <div role="radiogroup" aria-label="Rate of perceived exertion" className="flex gap-1.5 overflow-x-auto pb-0.5">
          {RPES.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={d.rpe === r} data-on={d.rpe === r} className="pill num min-h-[44px] shrink-0 lg:min-h-[34px]" onClick={() => patchD({ rpe: d.rpe === r ? null : r })}>
              {fmtTrim(r, 1)}
            </button>
          ))}
        </div>
      </div>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary btn-sm tactile min-h-[44px] lg:min-h-[38px]" disabled={!dirty || busy !== null}>
          {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} strokeWidth={3} />} Save
        </button>
        <button type="button" className="btn btn-quiet btn-sm min-h-[44px] lg:min-h-[38px]" disabled={busy !== null} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-sm ml-auto min-h-[44px] !text-err lg:min-h-[38px]"
          disabled={busy !== null}
          onClick={() => {
            setBusy('delete');
            void onDelete().finally(() => setBusy(null));
          }}
        >
          {busy === 'delete' ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Delete set
        </button>
      </div>
    </form>
  );
}

function InlineStepper({ label, value, step, min, integer = false, onChange }: { label: string; value: number; step: number; min: number; integer?: boolean; onChange: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const bump = (delta: number) => onChange(Math.max(min, Number((value + delta).toFixed(2))));
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-icon tactile !h-11 !min-h-[44px] !w-11 shrink-0" aria-label={`${label}: decrease by ${step}`} onClick={() => bump(-step)}>
          <Minus size={15} />
        </button>
        <input
          className="input input-num !h-11 !w-[76px] text-center text-[16px]"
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
          <Plus size={15} />
        </button>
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
  const [creating, setCreating] = useState<string | null>(null);
  const q = useDebounced(query.trim(), 180);
  const results = useApi(open && q.length >= 2 ? `ex:${q}` : null, (signal) => api.exercises.search(q, signal));

  if (picked) {
    return (
      <div className="flex items-center gap-2 rounded-[4px] border border-accent/60 bg-surface px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="eyebrow !text-[10px] !text-accent">Exercise</p>
          <p className="truncate text-[17px] font-semibold">
            {picked.name}
            {picked.variant_name && picked.variant_name.toLowerCase() !== picked.name.toLowerCase() ? <span className="font-medium text-ink-2"> · {picked.variant_name}</span> : null}
          </p>
        </div>
        <button type="button" className="btn btn-quiet btn-sm min-h-[44px] shrink-0 lg:min-h-[38px]" onClick={onClear}>
          Change <ChevronDown size={13} />
        </button>
      </div>
    );
  }
  const startCreate = (name: string) => {
    setCreating(name);
    setOpen(false);
  };
  return (
    <div>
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
          <div className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-[300px] overflow-auto rounded-[4px] border border-line bg-elevated p-1.5 shadow-[var(--shadow-sheet)]">
            {results.initial || results.loading ? <p className="px-3 py-2.5 text-[13px] text-ink-3">Searching…</p> : null}
            {results.error && !results.data ? <LoadError error={results.error} what="exercises" onRetry={results.reload} compact /> : null}
            {results.data && results.data.length === 0 && !results.loading ? <p className="px-3 py-2.5 text-[13px] text-ink-3">No exercise matches “{q}”.</p> : null}
            {(results.data ?? []).map((r) => (
              <button
                key={r.exercise_id}
                type="button"
                className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface"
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
            {!results.initial && !results.loading ? (
              <button type="button" className="mt-1 flex min-h-[44px] w-full items-center gap-2 rounded-xl border-t border-line px-3 py-2 text-left text-[13px] font-semibold text-accent hover:bg-surface" onClick={() => startCreate(q)}>
                <Plus size={14} aria-hidden /> Create “{q}” as a custom exercise
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {creating !== null ? (
        <CreateExercise
          key={creating}
          initialName={creating}
          onCancel={() => setCreating(null)}
          onCreated={(p) => {
            setCreating(null);
            setQuery('');
            onPick(p);
          }}
        />
      ) : (
        <button type="button" className="btn btn-quiet btn-sm mt-1 min-h-[44px] !px-1.5 lg:min-h-[34px]" onClick={() => startCreate(query.trim())}>
          <Plus size={13} aria-hidden /> Create custom exercise
        </button>
      )}
    </div>
  );
}


function isLoadMode(v: unknown): v is LoadMode {
  return typeof v === 'string' && MODES.some((m) => m.value === v);
}

/** Inline "+ Create custom exercise": name, primary muscle, equipment, load mode → created and picked for logging. */
function CreateExercise({ initialName, onCreated, onCancel }: { initialName: string; onCreated: (p: Picked) => void; onCancel: () => void }) {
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
      const eq = ex.equipment ?? (equipment || null);
      toast.push({ title: `${ex.name} created`, detail: 'Custom exercise · ready to log', tone: 'ok' });
      notifyDataChanged();
      onCreated({ id: ex.id, name: ex.name, mode: isLoadMode(ex.load_mode) ? ex.load_mode : mode, last: null, equipment: eq ? [eq] : null });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="animate-enter mt-3 border-l-2 border-accent pl-3"
      aria-label="Create a custom exercise"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow !text-accent">Custom exercise</p>
        <button type="button" className="btn btn-quiet btn-icon btn-sm !h-11 !min-h-[44px] !w-11 lg:!h-9 lg:!min-h-[36px] lg:!w-9" aria-label="Cancel creating an exercise" onClick={onCancel}>
          <X size={15} />
        </button>
      </div>
      <label className="mt-2 block">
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
          {MODES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} data-on={mode === m.value} className="pill min-h-[44px] shrink-0 lg:min-h-[34px]" onClick={() => setMode(m.value)} title={LOAD_MODE_LABEL[m.value]}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      {error ? <InlineError error={error} /> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary btn-sm tactile min-h-[44px] lg:min-h-[38px]" disabled={!valid || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Create &amp; log
        </button>
        <button type="button" className="btn btn-quiet btn-sm min-h-[44px] lg:min-h-[38px]" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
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
