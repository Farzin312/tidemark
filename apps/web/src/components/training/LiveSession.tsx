'use client';

import { Check, ClipboardList, Flag, Plus, Scale, Smartphone, Sparkles, Wrench } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { LoadMode } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, runUndo, type WorkoutFinishedDto } from '../../lib/client/api';
import { fmtClock, splitWorkoutTitle } from '../../lib/client/format';
import { useApi, useLocalState, useMounted, useNow } from '../../lib/client/hooks';
import { prescriptionExtras, setsRepsText } from '../../lib/client/programs';
import type { QuickAction } from '../../lib/client/quicklog';
import { BARS, defaultBar, fromKg, PLATE_STEP, toKg, warmupRamp, type BarKind, type DraftSet } from '../../lib/client/training-math';
import { formatVolume, useUnits, type LoadUnit } from '../../lib/client/units';
import { useCoach } from '../coach/CoachProvider';
import { IconBarbell, IconLiveBars, IconTrophyCrest } from '../ui/CadenceIcons';
import { celebrate } from '../ui/Celebrate';
import { useToast } from '../ui/Toast';
import { cx, LoadError, Meter, Sheet, Skeleton, ViewTabs } from '../ui/kit';
import {
  completedWork,
  cueFor,
  draftKey,
  loggingBlock,
  sideNote,
  draftLabel,
  isBarLift,
  isLoadMode,
  isRampable,
  isSingleImplement,
  kgText,
  loadIn,
  matchesPlan,
  newRow,
  planProgress,
  resolveRows,
  setToDraft,
  sideOf,
  toSetInput,
  type BlockDto,
  type Picked,
  type PlanItem,
  type RowDraft,
  type SetDto,
} from './live';
import { BulkSets, ExercisePicker, FinishPanel } from './LiveTools';
import { planBadges, planDayMeta } from './plan';
import { PlateLoader } from './PlateLoader';
import { REST_AUTO_KEY, REST_MUTED_KEY, RestAlert, RestBar, RestPill, type RestState } from './RestTimer';
import { SessionLog, type EditingSet } from './SessionLog';
import { acknowledgeSets } from './setFeedback';
import { SetLogger, type LogRequest } from './SetLogger';

const WAKE_LOCK_KEY = 'cadence.wake-lock.v1';
/** `null` follows the lifter's load unit (45 lb bar for pounds, 20 kg for kilograms). */
const BAR_KEY = 'cadence.bar.v2';
const SWAPS_KEY = 'cadence.live-swaps.v1';

type LiveView = 'log' | 'session';

/** An exercise logged in place of a planned movement, so its sets still count toward that movement here. */
interface Substitute {
  id: string;
  name: string;
  mode: LoadMode;
}
interface StoredSwaps {
  sessionId: string;
  subs: Record<string, Substitute>;
}

type OpenSheet =
  | { kind: 'finish' }
  | { kind: 'bulk' }
  | { kind: 'plates'; exerciseId: string | null; rowKey: string | null; kg: number | null }
  | { kind: 'add'; create: boolean; swapIndex: number | null };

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

// ─────────────────────────────────────────────────────────────── helpers

/** Untouched pending rows: stable keys, so nothing needs seeding until the lifter edits or logs one. */
function seedRows(count: number): RowDraft[] {
  return Array.from({ length: count }, (_, i) => ({ key: `seed-${i}`, load: null, reps: null, rpe: null, type: null, side: 'both' as const }));
}

function seedCount(item: PlanItem | null): number {
  return item ? Math.max(item.plan.sets - item.done, 0) : 1;
}

/** The plan's own settings win over the catalogue defaults: load mode, variant and per-side counting. */
function withPlan(found: Picked, item: PlanItem): Picked {
  const p = item.plan;
  return {
    ...found,
    planIndex: item.index,
    mode: isLoadMode(p.load_mode) ? p.load_mode : found.mode,
    unilateral: p.is_unilateral === true,
    ...(p.variant_id ? { variant_id: p.variant_id, variant_name: p.variant_name ?? null } : {}),
  };
}

/** A planned movement as a loggable exercise, when its id is known without a catalogue search. */
function pickedFromPlan(item: PlanItem, sub: Substitute | undefined): Picked | null {
  const p = item.plan;
  if (sub) return { planIndex: item.index, id: sub.id, name: sub.name, mode: sub.mode, equipment: null, unilateral: p.is_unilateral === true };
  const block = item.blocks.find((b) => matchesPlan(p, b.exercise_id, b.exercise_name));
  const id = p.exercise_id ?? block?.exercise_id;
  if (!id) return null;
  return withPlan({ id, name: block?.exercise_name ?? item.name, mode: block?.load_mode ?? 'external', equipment: null, unilateral: false }, item);
}

function pickedFromBlock(block: BlockDto): Picked {
  return { blockIndex: block.block_index, id: block.exercise_id, name: block.exercise_name, mode: block.load_mode, equipment: null, variant_id: block.variant_id, variant_name: block.variant_name, unilateral: block.sets.some((s) => sideOf(s.notes) !== null) };
}

interface LooseSet {
  name: string;
  load: number;
  unit: LoadUnit | null;
  reps: number;
  rpe: number | null;
}

/** "Bench 185 x 8" / "85kg x 8 rpe 8": the looser shapes people type for one set. */
function parseLoose(text: string): LooseSet | null {
  const m = /^(.*?)(\d+(?:[.,]\d+)?)\s*(kg|lbs?)?\s*(?:x|×|for)\s*(\d{1,3})(?:\s*(?:reps?))?(?:.*?\brpe\s*(\d+(?:\.\d+)?))?/i.exec(text.trim());
  if (!m) return null;
  const load = Number((m[2] ?? '').replace(',', '.'));
  const reps = Number(m[4]);
  const rpe = m[5] ? Number(m[5]) : null;
  if (!Number.isFinite(load) || !Number.isFinite(reps) || reps < 1) return null;
  return {
    name: (m[1] ?? '').replace(/[@:,-]\s*$/, '').trim(),
    load,
    unit: m[3] ? (m[3].toLowerCase().startsWith('lb') ? 'lb' : 'kg') : null,
    reps,
    rpe: rpe !== null && rpe >= 6 && rpe <= 10 ? rpe : null,
  };
}

// ─────────────────────────────────────────────────────────────── live session

/**
 * One live session on the gym floor. A compact sticky header carries the clock, the session totals, the rest
 * timer and Finish; under it, the plan strip and the active set table sit above the fold, with everything
 * logged so far alongside (a second view on phones). Plates, bulk entry and AI help open on demand.
 */
export function LiveSession({ sessionId, onFinished, onReopened }: { sessionId: string; onReopened: (id: string) => void; onFinished: (result: WorkoutFinishedDto, action: 'finish' | 'abandon') => void }) {
  const toast = useToast();
  const coach = useCoach();
  const units = useUnits();
  const unit = units.load_unit;
  const restId = useId();
  const session = useApi(`workout:${sessionId}`, (signal) => api.workouts.get(sessionId, signal));
  const data = session.data;

  const [picked, setPicked] = useState<Picked | null>(null);
  const [autoPicked, setAutoPicked] = useState(false);
  const [rowsBy, setRowsBy] = useState<Record<string, RowDraft[]>>({});
  const [restFor, setRestFor] = useState<Record<string, number>>({});
  const [storedBar, setStoredBar] = useLocalState<BarKind | null>(BAR_KEY, null);
  const [storedSwaps, setStoredSwaps] = useLocalState<StoredSwaps>(SWAPS_KEY, { sessionId: '', subs: {} });
  const [rest, setRest] = useLocalState<RestState>('cadence.rest.v1', { endsAt: null, totalS: 90 });
  const [preset, setPreset] = useLocalState<number>('cadence.rest-preset.v1', 90);
  const [muted, setMuted] = useLocalState<boolean>(REST_MUTED_KEY, false);
  const [autoRest, setAutoRest] = useLocalState<boolean>(REST_AUTO_KEY, true);
  const [keepAwake, setKeepAwake] = useLocalState<boolean>(WAKE_LOCK_KEY, false);
  const [restOpen, setRestOpen] = useState(false);
  const [restExpanded, setRestExpanded] = useState(false);
  const [editing, setEditing] = useState<EditingSet | null>(null);
  const [view, setView] = useState<LiveView>('log');
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [queued, setQueued] = useState(0);
  const [flash, setFlash] = useState<Set<string>>(() => new Set());

  const bar = storedBar ?? defaultBar(unit);
  const subs = storedSwaps.sessionId === sessionId ? storedSwaps.subs : {};
  const blocks = data?.blocks ?? [];
  const live = data?.status === 'in_progress';
  const wake = useWakeLock(keepAwake && live);

  // The plan matched against what is logged; a substitute's sets count toward the movement it replaced.
  const items = planProgress(data?.plan ?? null, blocks, subs);
  const subOf = (index: number): Substitute | undefined => subs[String(index)];
  const fromCatalog = (exercise: Picked): Picked => {
    const candidates = items.filter((it) => matchesPlan(it.plan, exercise.id, exercise.name) && (!subOf(it.index) || subOf(it.index)?.id === exercise.id));
    const item = candidates.find((it) => it.done < it.plan.sets) ?? candidates[0];
    return item ? withPlan(exercise, item) : exercise;
  };
  const fromBlock = (block: BlockDto): Picked => {
    const exercise = pickedFromBlock(block);
    const item = items.find((it) => it.blocks.includes(block));
    return item ? { ...exercise, planIndex: item.index, unilateral: exercise.unilateral || !!item.plan.is_unilateral } : exercise;
  };

  // First paint with data: put the first unfinished planned movement (else the last logged one) in the logger.
  if (data && !autoPicked) {
    setAutoPicked(true);
    const open = items.findIndex((it) => it.done < it.plan.sets && !it.plan.optional);
    const index = open >= 0 ? open : items.findIndex((it) => it.done < it.plan.sets);
    const item = index >= 0 ? items[index] : undefined;
    const lastBlock = blocks[blocks.length - 1];
    const first = item ? pickedFromPlan(item, subOf(index)) : lastBlock ? fromBlock(lastBlock) : null;
    if (first) setPicked(first);
  }

  // Last-session cues for the plan, the logged blocks and the active exercise, in one stable request.
  const cueIds = [...new Set([...items.flatMap((it) => (it.plan.exercise_id ? [it.plan.exercise_id] : [])), ...blocks.map((b) => b.exercise_id), ...(picked ? [picked.id] : [])])].sort();
  const cueKey = cueIds.join(',');
  const previous = useApi(cueKey ? `prev-sets:${cueKey}` : null, (signal) => api.workouts.previousSets(cueKey.split(','), signal));

  // Catalogue equipment for an exercise picked from the plan or the log: decides whether plates apply.
  const lookupName = picked && picked.equipment === null ? picked.name : null;
  const lookup = useApi(lookupName ? `ex-equipment:${lookupName}` : null, (signal) => api.exercises.search(lookupName ?? '', signal));
  const equipment = picked ? (picked.equipment ?? lookup.data?.find((r) => r.exercise_id === picked.id)?.equipment ?? null) : null;

  const activeIndex = picked?.planIndex ?? -1;
  const activeKey = picked ? draftKey(picked) : '';
  const activeItem = activeIndex >= 0 ? (items[activeIndex] ?? null) : null;
  const offPlan = blocks.filter((b) => !items.some((it) => it.blocks.includes(b)));
  const activeBlocks = picked ? (activeItem?.blocks ?? offPlan).filter((b) =>
    picked.blockIndex != null ? b.block_index === picked.blockIndex :
      b.exercise_id === picked.id && ((b.variant_id ?? null) === (picked.variant_id ?? null) || (!b.variant_id && !!activeItem)),
  ) : [];
  const activeSets: SetDto[] = activeBlocks.flatMap((b) => b.sets);
  const activeRows: RowDraft[] = picked ? (rowsBy[activeKey] ?? seedRows(seedCount(activeItem))) : [];
  const activeCue = picked ? cueFor(previous.data?.by_exercise[picked.id], sessionId) : null;
  const restLength = (picked ? restFor[activeKey] : undefined) ?? activeItem?.plan.rest_s ?? preset;
  const restVisible = rest.endsAt !== null || restOpen;

  const startRest = (seconds: number) => {
    setRest({ endsAt: Date.now() + seconds * 1000, totalS: seconds });
  };
  const chooseRest = (seconds: number) => {
    setPreset(seconds);
    if (picked) setRestFor({ ...restFor, [activeKey]: seconds });
    if (rest.endsAt !== null) startRest(seconds);
  };
  const nudgeRest = (delta: number) => {
    if (rest.endsAt === null) {
      const next = Math.max(15, restLength + delta);
      if (picked) setRestFor({ ...restFor, [activeKey]: next });
      else setPreset(next);
      return;
    }
    const base = Math.max(Date.now(), rest.endsAt);
    const nextEnd = Math.max(Date.now() + 1000, base + delta * 1000);
    setRest({ endsAt: nextEnd, totalS: Math.max(rest.totalS + delta, Math.ceil((nextEnd - Date.now()) / 1000)) });
  };
  const toggleMute = () => {
    setMuted(!muted);
  };

  const select = (p: Picked) => {
    setPicked(p);
    setView('log');
    setEditing(null);
    setError(null);
  };

  const find = async (name: string): Promise<Picked | null> => {
    try {
      const results = await api.exercises.search(name);
      const found = results.find((r) => r.name.toLowerCase() === name.toLowerCase()) ?? results[0];
      if (!found) {
        toast.push({ title: `No exercise matches “${name}”`, detail: 'Use Add exercise to search, or create it as a custom exercise.', tone: 'attn' });
        return null;
      }
      return { id: found.exercise_id, name: found.name, mode: found.default_load_mode, equipment: found.equipment ?? [], unilateral: false };
    } catch (cause) {
      toast.fail("Couldn't search exercises", cause);
      return null;
    }
  };

  const pickPlanned = (index: number) => {
    const item = items[index];
    if (!item) return;
    const direct = pickedFromPlan(item, subOf(index));
    if (direct) {
      select(direct);
      return;
    }
    void find(item.name).then((found) => {
      if (found) select(withPlan(found, item));
    });
  };

  /** Log `p` in place of the active planned movement (or simply switch to it when nothing planned is active). */
  const swapTo = (p: Picked, index: number) => {
    const item = items[index];
    if (!item) {
      select(p);
      return;
    }
    const next = { ...subs };
    if (item.plan.exercise_id === p.id) delete next[String(index)];
    else next[String(index)] = { id: p.id, name: p.name, mode: p.mode };
    setStoredSwaps({ sessionId, subs: next });
    select(item.plan.exercise_id === p.id ? withPlan(p, item) : { ...p, planIndex: index, unilateral: item.plan.is_unilateral === true || p.unilateral });
  };

  const logSets = async (requests: LogRequest[], exercise: Picked | null = picked): Promise<boolean> => {
    if (!exercise || requests.length === 0 || busy) return false;
    const item = items[exercise.planIndex ?? -1] ?? null;
    const key = draftKey(exercise);
    const blockIndex = loggingBlock(exercise, item, blocks, items.length);
    const length = restFor[key] ?? item?.plan.rest_s ?? preset;
    const worked = requests.filter((r) => r.draft.set_type !== 'warmup').length;
    const restsAfter = autoRest && worked > 0;
    setBusy(true);
    setError(null);
    try {
      const res = await api.workouts.addSets(
        sessionId,
        requests.map((r) => toSetInput({ ...exercise, blockIndex }, r.draft, r.side)),
      );
      const first = requests[0];
      const title = requests.length === 1 && first ? `${exercise.name} · ${draftLabel(first.draft)}` : `${exercise.name} · ${requests.length} sets`;
      if (isQueued(res)) {
        acknowledgeSets(0);
        setQueued((n) => n + requests.length);
        toast.push({ title: 'Saved on this device', detail: `${title}: syncs when you reconnect`, tone: 'attn' });
      } else {
        if (res.session) session.setData(res.session);
        const logged = res.sets ?? [];
        const prIds = logged.filter((s) => s.pr_flags.length > 0).map((s) => s.set_id);
        const e1rmPr = logged.find((s) => s.pr_flags.includes('e1rm'));
        if (prIds.length > 0) {
          setFlash(new Set(prIds));
          window.setTimeout(() => setFlash(new Set()), 4200);
        }
        acknowledgeSets(prIds.length, e1rmPr?.e1rm_kg != null ? `${exercise.name} · e1RM ~${kgText(e1rmPr.e1rm_kg, unit)}` : exercise.name);
        const detail = [prIds.length > 0 ? `${prIds.length} personal record${prIds.length === 1 ? '' : 's'}` : null, restsAfter ? `rest ${fmtClock(length)} started` : null].filter(Boolean).join(' · ');
        toast.push({ title, detail: detail ? detail.charAt(0).toUpperCase() + detail.slice(1) : undefined, tone: 'ok', undo: res.undo ?? null });
        notifyDataChanged();
      }
      // Logged rows leave the table; the next row appears on its own until the plan (if any) is complete.
      const keys = requests.flatMap((r) => (r.rowKey ? [r.rowKey] : []));
      if (keys.length > 0) {
        const done = item ? completedWork([
          ...item.blocks.flatMap((b) => b.sets),
          ...requests.map((r) => ({ set_type: r.draft.set_type, notes: sideNote(r.side) })),
        ]) : 0;
        setRowsBy((m) => {
          const remaining = (m[key] ?? seedRows(seedCount(item))).filter((r) => !keys.includes(r.key));
          return { ...m, [key]: !remaining.length && (!item || done < item.plan.sets) ? [newRow()] : remaining };
        });
      }
      if (restsAfter) startRest(length);
      return true;
    } catch (cause) {
      setError(cause);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const removeSet = async (set: SetDto, exercise: { id: string; name: string; variant_id?: string | null }): Promise<boolean> => {
    // Undo re-adds the set exactly as it was typed, in its own unit.
    const draft = setToDraft(set, { load: 0, reps: 1 }, set.input_unit ?? unit);
    const originalBlock = blocks.find((b) => b.block_index === set.block_index);
    try {
      const after = await api.workouts.deleteSet(sessionId, set.id);
      session.setData(after);
      setEditing((cur) => (cur?.id === set.id ? null : cur));
      notifyDataChanged();
      toast.push({
        title: 'Set removed',
        detail: `${exercise.name} · ${draftLabel(draft)}`,
        tone: 'ok',
        undo: async () => {
          const restored = {
            ...toSetInput({ ...exercise, variant_id: originalBlock ? originalBlock.variant_id : exercise.variant_id, blockIndex: set.block_index }, draft),
            set_type: set.set_type,
            reps: set.reps ?? undefined,
            load: set.input_load != null ? { value: set.input_load, unit: set.input_unit ?? 'kg' as const } : undefined,
            notes: set.notes ?? undefined,
            ...(set.distance_m != null ? { distance: { value: set.distance_m, unit: 'm' as const } } : {}),
            completed: set.is_completed,
          };
          await api.workouts.addSets(sessionId, [restored]);
          notifyDataChanged();
        },
      });
      return true;
    } catch (cause) {
      toast.fail('Nothing was removed', cause);
      return false;
    }
  };

  /** Write one change onto the first `count` pending rows of an exercise, adding rows as needed. */
  const fillRows = (exerciseId: string, fallback: RowDraft[], count: number, change: Partial<RowDraft>) =>
    setRowsBy((m) => {
      const rows = [...(m[exerciseId] ?? fallback)];
      while (rows.length < count) rows.push(newRow());
      return { ...m, [exerciseId]: rows.map((r, i) => (i < count ? { ...r, ...change } : r)) };
    });

  /** Optional AI pre-fill: reads a typed set ("185 x 8 rpe 8", "Bench 4x8 @ 185 lb") into the open rows. */
  const prefill = (actions: QuickAction[], text: string): boolean => {
    const line = actions.find((a): a is QuickAction & { kind: 'sets' } => a.kind === 'sets')?.lines[0];
    const loose = parseLoose(text);
    const convert = (value: number, from: LoadUnit | null) => (from && from !== unit ? loadIn(toKg(value, from), unit) : value);
    let name: string;
    let count: number;
    let change: Partial<RowDraft>;
    let mode: LoadMode | null = null;
    if (line?.ok && line.reps >= 1) {
      name = line.exercise;
      count = Math.max(1, Math.min(line.sets, 12));
      mode = line.load_mode;
      change = { reps: line.reps, ...(line.load_mode && line.load_mode !== 'bodyweight_only' && line.load > 0 ? { load: convert(line.load, line.unit) } : {}) };
    } else if (loose) {
      name = loose.name;
      count = 1;
      change = { reps: loose.reps, load: convert(loose.load, loose.unit), ...(loose.rpe !== null ? { rpe: loose.rpe } : {}) };
    } else return false;

    const apply = (target: Picked, fallback: RowDraft[]) => {
      if (mode && mode !== target.mode) setPicked({ ...target, mode });
      fillRows(draftKey(target), fallback, count, { ...change, ...(change.load != null ? { loadUnit: unit } : {}) });
    };
    if (name && (!picked || name.toLowerCase() !== picked.name.toLowerCase())) {
      void find(name).then((found) => {
        if (!found) return;
        const target = fromCatalog(found);
        const item = items[target.planIndex ?? -1] ?? null;
        select(target);
        apply(target, seedRows(seedCount(item)));
      });
      return true;
    }
    if (!picked) return false;
    apply(picked, activeRows);
    return true;
  };

  if (session.initial || !units.ready) return <Skeleton className="h-[420px] w-full rounded-2xl" />;
  if (!data) return <LoadError error={session.error} what="this session" onRetry={session.reload} />;

  const rawTitle = data.title ?? data.cycle?.day_name ?? 'Workout';
  // The raw `Week 1 Wednesday` + `Upper A` title shows as `Upper A` in the header, the schedule as a quiet badge beside the cycle label.
  const parsedTitle = splitWorkoutTitle(rawTitle);
  const title = parsedTitle.title || rawTitle;
  const cycleLabel = [data.cycle?.cycle_number != null ? `Cycle ${data.cycle.cycle_number}` : null, data.cycle?.cycle_position ? `Day ${data.cycle.cycle_position}` : null].filter(Boolean).join(' · ');
  const summary = data.summary;
  const dayDeload = planDayMeta(data.plan).is_deload;
  const planDone = items.filter((it) => it.done >= it.plan.sets).length;
  const plannedSets = items.reduce((sum, item) => sum + item.plan.sets, 0);
  const finishedSets = items.reduce((sum, item) => sum + Math.min(item.done, item.plan.sets), 0);

  const nextIndex = items.findIndex((it, i) => i !== activeIndex && it.done < it.plan.sets);
  const nextItem = nextIndex >= 0 ? (items[nextIndex] ?? null) : null;
  const barLift = picked !== null && picked.mode === 'external' && isBarLift(equipment, picked.name);
  const firstView = picked ? (resolveRows(activeRows, { logged: activeSets, cue: activeCue, plan: activeItem?.plan ?? null, unit, defaultType: 'working' })[0] ?? null) : null;

  const rampFor = (top: number): DraftSet[] | null => {
    if (!picked || picked.mode !== 'external' || activeSets.length > 0 || !isRampable(equipment)) return null;
    const step = PLATE_STEP[unit];
    const floor = isSingleImplement(equipment) ? step : Number(fromKg(BARS[bar].kg, unit).toFixed(1));
    return top >= floor * 1.5 ? warmupRamp(top, unit, step, floor) : null;
  };

  const openPlates = (rowKey: string | null, kg: number | null) => setSheet({ kind: 'plates', exerciseId: rowKey && picked ? activeKey : null, rowKey, kg: kg ?? BARS[bar].kg });

  const finish = (result: WorkoutFinishedDto, action: 'finish' | 'abandon') => {
    setSheet(null);
    setRest({ endsAt: null, totalS: preset });
    notifyDataChanged();
    const undo = result.undo ? async () => {
      await runUndo(result.undo);
      onReopened(sessionId);
    } : null;
    if (action === 'finish') {
      celebrate({ tone: 'workout', label: 'Workout complete!' });
      const s = result.session.summary;
      toast.push({
        title: `${splitWorkoutTitle(result.session.title ?? 'Workout').title || 'Workout'} finished`,
        detail: `${s.set_count} set${s.set_count === 1 ? '' : 's'} · ${formatVolume(s.volume_kg, units)}${result.next_planned ? ` · next up: ${result.next_planned.day_name}` : ''}`,
        tone: 'ok',
        undo,
        ttlMs: 9000,
      });
    } else toast.push({ title: 'Session abandoned', detail: 'Logged sets are kept. The cycle did not advance.', tone: 'attn', undo });
    onFinished(result, action);
  };

  const sheetTitle = !sheet ? '' : sheet.kind === 'finish' ? 'Finish the session' : sheet.kind === 'bulk' ? 'Bulk / paste sets' : sheet.kind === 'plates' ? 'Plate calculator' : sheet.swapIndex !== null ? 'Swap exercise' : sheet.create ? 'Create custom exercise' : 'Add exercise';

  // The tools sheet portals outside the HUD and needs the same gym-floor touch targets.
  const controlSizes = '[&_button]:min-h-11 [&_button]:min-w-11 [&_input]:min-h-11 [&_select]:min-h-11';
  return (
    <div className={cx('relative', controlSizes)}>
      <RestAlert rest={rest} muted={muted} />

      {/* ── sticky session header: title, clock, totals, rest pill, keep awake, tools, Finish */}
      <header className="sticky top-[calc(env(safe-area-inset-top)+3.5rem+1px)] z-20 rounded-xl border-t-[3px] border-coral bg-elevated px-3 shadow-[var(--shadow-lip)] sm:px-5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3">
          <div className="min-w-0 flex-1 basis-[250px]">
            <p className="eyebrow flex items-center gap-1.5 !text-[10px]">
              <span className={cx('inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5', live ? 'border-coral/35 bg-coral-soft text-coral-ink' : 'border-line bg-surface text-ink-2')}>
                {live ? <IconLiveBars size={16} tone="coral" /> : <IconBarbell size={16} tone="ink" />}
                {live ? 'Live session' : data.status}
              </span>
              {cycleLabel}
              {parsedTitle.schedule ? <span className="chip border-transparent bg-accent-soft font-medium normal-case tracking-normal text-accent-ink">{parsedTitle.schedule}</span> : null}
            </p>
            <div className="mt-1.5 flex items-baseline justify-between gap-3">
              <h2 className="display min-w-0 truncate text-[24px] font-bold leading-[1.1] tracking-[-0.03em] text-ink">{title}</h2>
              <ElapsedClock startedAt={data.started_at} endedAt={data.ended_at} live={live} />
            </div>
            <p className="num mt-1 truncate text-[12.5px] text-ink-2">
              <span>
                {summary.set_count} set{summary.set_count === 1 ? '' : 's'}
              </span>
              {' · '}
              <span>{formatVolume(summary.volume_kg, units)}</span>
              {' · '}
              <span className={cx(summary.pr_count > 0 && 'font-semibold text-gold-ink')}>
                {summary.pr_count > 0 && <IconTrophyCrest size={14} className="mr-1 inline align-text-bottom" />}
                {summary.pr_count} PR{summary.pr_count === 1 ? '' : 's'}
              </span>
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
            <RestPill rest={rest} preset={restLength} open={restOpen} controls={restId} onToggle={() => setRestOpen(!restOpen)} />
            {wake.supported && live ? (
              <button
                type="button"
                role="switch"
                aria-checked={keepAwake}
                aria-label="Keep the screen awake"
                data-on={keepAwake}
                data-tone="quiet"
                className="pill shrink-0"
                title={keepAwake ? (wake.active ? 'The screen stays on while this session is live. Tap to allow sleep.' : 'Waiting for the screen lock. Tap to turn off.') : 'Keep the screen on between sets'}
                onClick={() => setKeepAwake(!keepAwake)}
              >
                <Smartphone size={14} aria-hidden />
                <span className="hidden min-[430px]:inline">Keep awake</span>
              </button>
            ) : null}
            <ToolsMenu
              onPlates={() => openPlates(barLift ? (firstView?.row.key ?? null) : null, barLift && firstView?.load != null ? toKg(firstView.load, unit) : null)}
              onBulk={() => setSheet({ kind: 'bulk' })}
              onAi={() => coach.compose('', 'quick')}
            />
            <button type="button" className="btn btn-primary btn-sm tactile ml-auto shrink-0 sm:ml-1" onClick={() => setSheet({ kind: 'finish' })}>
              <Flag size={14} aria-hidden /> Finish
            </button>
          </div>
        </div>
        {restVisible ? (
          <RestBar
            id={restId}
            rest={rest}
            preset={restLength}
            expanded={restExpanded}
            muted={muted}
            autoStart={autoRest}
            onStart={() => startRest(restLength)}
            onStop={() => {
              setRest({ endsAt: null, totalS: restLength });
              setRestOpen(false);
            }}
            onNudge={nudgeRest}
            onPreset={chooseRest}
            onToggleMute={toggleMute}
            onAutoStart={setAutoRest}
            onToggleExpanded={() => setRestExpanded(!restExpanded)}
          />
        ) : null}
      </header>

      <div className="@container/live pt-4">
        {/* phones and narrow columns: one view at a time */}
        <div className="mb-4 @3xl/live:hidden">
          <ViewTabs
            label="Live session views"
            value={view}
            onChange={setView}
            options={[
              { value: 'log', label: 'Log' },
              { value: 'session', label: 'Session', badge: summary.set_count > 0 ? summary.set_count : undefined },
            ]}
          />
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-6 @3xl/live:grid-cols-12">
          {/* ── left: plan strip + active set logger */}
          <div className={cx('min-w-0 @3xl/live:col-span-7 @3xl/live:block', view !== 'log' && 'hidden')}>
            <nav aria-label="Session plan">
              <p className="eyebrow flex flex-wrap items-center gap-x-2 gap-y-1">
                {items.length > 0 ? `Plan · ${planDone}/${items.length} done` : 'Exercises'}
                {dayDeload ? (
                  <span className="chip chip-attn normal-case tracking-normal" title="Reduced sets or load on purpose">
                    Deload day
                  </span>
                ) : null}
              </p>
              {plannedSets > 0 && (
                <div className="mt-2 flex items-center gap-3">
                  <Meter value={finishedSets} max={plannedSets} height={5} tone="accent" label="Planned sets completed" />
                  <span className="num shrink-0 text-xs text-ink-2">{finishedSets}/{plannedSets} sets</span>
                </div>
              )}
              <ul className="relative -mx-4 mt-2 flex gap-1.5 no-scrollbar overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 sm:flex-wrap sm:overflow-visible">
                {items.map((it, i) => {
                  const complete = it.done >= it.plan.sets;
                  const active = i === activeIndex;
                  const sub = subOf(i);
                  const extras = prescriptionExtras(it.plan);
                  const badges = planBadges(it.plan);
                  return (
                    <li key={`${it.plan.exercise_id ?? it.name}-${i}`} className="shrink-0">
                      <button
                        type="button"
                        aria-pressed={active}
                        className={cx(
                          'tactile flex min-h-[48px] max-w-[260px] flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left transition-colors',
                          active ? 'border-accent bg-accent-soft' : 'border-line hover:border-ink-3',
                        )}
                        title={[it.plan.notes, complete ? 'All planned sets logged' : 'Tap to log this exercise'].filter(Boolean).join(' · ')}
                        onClick={() => pickPlanned(i)}
                      >
                        <span className={cx('flex max-w-full items-center gap-1 text-[13px] font-semibold', complete && !active ? 'text-ink-2' : 'text-ink')}>
                          {complete ? <Check size={13} strokeWidth={3} className="shrink-0 text-accent-ink" aria-hidden /> : null}
                          <span className="num shrink-0 font-medium text-ink-3">{i + 1}.</span>
                          <span className="truncate">{sub ? sub.name : it.plan.variant_name ?? it.name}</span>
                          <span className="shrink-0 font-medium text-ink-3" aria-hidden>
                            ·
                          </span>
                          <span className={cx('num shrink-0 font-medium', complete ? 'text-accent-ink' : 'text-ink-2')}>
                            {it.done}/{it.plan.sets}
                          </span>
                        </span>
                        <span className="sr-only"> · </span>
                        <span className="num max-w-full truncate text-[11.5px] text-ink-3">
                          {[setsRepsText(it.plan), extras, sub ? `for ${it.name}` : null, ...badges.map((b) => b.label)].filter(Boolean).join(' · ')}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {offPlan.map((b) => (
                  <li key={`off-${b.block_index}-${b.exercise_id}`} className="shrink-0">
                    <button
                      type="button"
                      aria-pressed={activeBlocks.includes(b)}
                      className={cx(
                        'tactile flex min-h-[48px] max-w-[240px] flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left transition-colors',
                        activeBlocks.includes(b) ? 'border-accent bg-accent-soft' : 'border-line hover:border-ink-3',
                      )}
                      onClick={() => select(fromBlock(b))}
                    >
                      <span className="max-w-full truncate text-[13px] font-semibold text-ink">{b.exercise_name}</span>
                      <span className="sr-only"> · </span>
                      <span className="num text-[11.5px] text-ink-3">
                        {b.sets.length} set{b.sets.length === 1 ? '' : 's'}
                        {items.length > 0 ? ' · off plan' : ''}
                      </span>
                    </button>
                  </li>
                ))}
                {picked && activeIndex < 0 && activeBlocks.length === 0 ? (
                  <li className="shrink-0">
                    <span className="flex min-h-[48px] max-w-[240px] flex-col items-start justify-center rounded-xl border border-accent bg-accent-soft px-3 py-1.5">
                      <span className="max-w-full truncate text-[13px] font-semibold text-ink">{picked.name}</span>
                      <span className="sr-only"> · </span>
                      <span className="text-[11.5px] text-ink-3">No sets yet</span>
                    </span>
                  </li>
                ) : null}
              </ul>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button type="button" className="btn btn-sm" onClick={() => setSheet({ kind: 'add', create: false, swapIndex: null })}>
                  <Plus size={14} aria-hidden /> Add exercise
                </button>
                {picked && (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setSheet({ kind: 'add', create: true, swapIndex: null })}>
                    Create custom exercise
                  </button>
                )}
              </div>
            </nav>

            <div className="band mt-4">
              {picked ? (
                <SetLogger
                  key={activeKey}
                  sessionId={sessionId}
                  exercise={picked}
                  planItem={activeItem}
                  dayDeload={dayDeload}
                  sets={activeSets}
                  cue={activeCue}
                  cueLoading={previous.loading}
                  unit={unit}
                  bodyweightKg={data.bodyweight_ref_kg}
                  rows={activeRows}
                  onRows={(rows) => setRowsBy((m) => ({ ...m, [activeKey]: rows }))}
                  busy={busy}
                  error={error}
                  queued={queued}
                  flash={flash}
                  editing={editing}
                  onEditing={setEditing}
                  onLog={(requests) => logSets(requests)}
                  onRemoveSet={(s) => removeSet(s, picked)}
                  onMode={(mode) => setPicked({ ...picked, mode })}
                  onUnilateral={(unilateral) => setPicked({ ...picked, unilateral })}
                  onSwap={(name) =>
                    void find(name).then((found) => {
                      if (found) swapTo(found, activeIndex);
                    })
                  }
                  onSearchSwap={() => setSheet({ kind: 'add', create: false, swapIndex: activeIndex >= 0 ? activeIndex : null })}
                  onRamp={rampFor}
                  barLift={barLift}
                  onPlates={openPlates}
                  onPrefill={prefill}
                  next={nextItem ? { name: subOf(nextIndex)?.name ?? nextItem.name } : null}
                  onNext={() => pickPlanned(nextIndex)}
                />
              ) : (
                <div>
                  <p className="eyebrow">Start logging</p>
                  <h3 className="display mt-1 text-[22px] text-ink">Pick an exercise</h3>
                  <p className="mb-3 mt-1 text-[13.5px] leading-snug text-ink-3">{items.length > 0 ? 'Tap a planned movement above, or search for anything else.' : 'Search the catalogue, or create your own.'}</p>
                  <ExercisePicker onPick={select} />
                </div>
              )}
            </div>
          </div>

          {/* ── right: everything logged so far */}
          <aside className={cx('min-w-0 @3xl/live:col-span-5 @3xl/live:block', view !== 'session' && 'hidden')} aria-label="Logged exercises and sets">
            <p className="eyebrow mb-2">
              Logged · {summary.set_count} set{summary.set_count === 1 ? '' : 's'}
            </p>
            <SessionLog
              sessionId={sessionId}
              blocks={blocks}
              unit={unit}
              activeBlocks={activeBlocks}
              flash={flash}
              editing={editing}
              onEditing={setEditing}
              onSelect={(block) => select(fromBlock(block))}
              onRemove={(s, block) => removeSet(s, { id: block.exercise_id, name: block.exercise_name, variant_id: block.variant_id })}
            />
          </aside>
        </div>
      </div>

      {/* ── on-demand tools (outside the container-query scope: a sheet is viewport-fixed) */}
      <Sheet open={sheet !== null} onClose={() => setSheet(null)} title={sheetTitle} eyebrow={sheet?.kind === 'finish' ? title : sheet?.kind === 'plates' && picked && sheet.rowKey ? picked.name : undefined}>
        <div className={controlSizes}>
          {sheet?.kind === 'finish' ? <FinishPanel session={data} units={units} onDone={finish} /> : null}
          {sheet?.kind === 'bulk' ? (
            <BulkSets
              picked={picked}
              seed={{ load: firstView?.load ?? null, reps: firstView?.reps ?? null, duration_s: firstView?.duration_s ?? activeItem?.plan.duration_s ?? null }}
              unit={unit}
              bar={bar}
              sessionId={sessionId}
              busy={busy}
              onLog={(drafts) => logSets(drafts.map((draft) => ({ draft, side: 'both' as const })))}
              onClose={() => setSheet(null)}
            />
          ) : null}
          {sheet?.kind === 'plates' ? (
            <div>
              <PlateLoader
                loadKg={sheet.kg}
                onLoadKg={(kg) => {
                  setSheet({ ...sheet, kg });
                  if (sheet.exerciseId && sheet.rowKey) {
                    const { exerciseId, rowKey } = sheet;
                    const load = loadIn(kg, unit);
                    setRowsBy((m) => ({ ...m, [exerciseId]: (m[exerciseId] ?? activeRows).map((r) => (r.key === rowKey ? { ...r, load, loadUnit: unit } : r)) }));
                  }
                }}
                bar={bar}
                onBar={setStoredBar}
                unit={unit}
                reps={sheet.rowKey ? (firstView?.reps ?? null) : null}
              />
              <p className="mt-4 text-[12.5px] leading-snug text-ink-3">{sheet.exerciseId && sheet.rowKey ? 'Changes here set the load of your next set.' : 'A standalone calculator. Open it from a barbell lift to set that lift’s next load.'}</p>
              <button type="button" className="btn btn-primary tactile mt-4 w-full" onClick={() => setSheet(null)}>
                Done
              </button>
            </div>
          ) : null}
          {sheet?.kind === 'add' ? (
            <ExercisePicker
              key={`${sheet.create}-${sheet.swapIndex}`}
              startCreating={sheet.create}
              onPick={(p) => {
                const { swapIndex } = sheet;
                setSheet(null);
                if (swapIndex !== null) {
                  swapTo(p, swapIndex);
                  return;
                }
                select(fromCatalog(p));
              }}
            />
          ) : null}
        </div>
      </Sheet>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── header pieces

/** Ticks on its own so the session tree does not re-render every second. */
function ElapsedClock({ startedAt, endedAt, live }: { startedAt: string | null; endedAt: string | null; live: boolean }) {
  const now = useNow(1000, live);
  const elapsed = startedAt ? Math.max(0, Math.round(((endedAt ? new Date(endedAt).getTime() : now) - new Date(startedAt).getTime()) / 1000)) : null;
  return (
    <p className="num kin shrink-0 text-[26px] leading-none text-ink" role="timer" aria-label={elapsed === null ? 'Elapsed time unknown' : `Elapsed ${fmtClock(elapsed)}`}>
      {elapsed === null ? '—' : fmtClock(elapsed)}
    </p>
  );
}

/** Plate calculator, bulk entry and the optional AI quick-log: one quiet menu, opened on demand. */
function ToolsMenu({ onPlates, onBulk, onAi }: { onPlates: () => void; onBulk: () => void; onAi: () => void }) {
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  const item = 'flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 text-left text-[14px] font-medium text-ink hover:bg-surface';
  return (
    <div ref={rootRef} className="relative shrink-0">
      <button type="button" className="pill" data-tone="quiet" data-on={open} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen(!open)}>
        <Wrench size={14} aria-hidden /> Tools
      </button>
      {open ? (
        <div id={menuId} role="menu" aria-label="Session tools" className="rise absolute left-1/2 -translate-x-1/2 top-full z-30 mt-1.5 w-[248px] max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-elevated p-1.5 shadow-[var(--shadow-sheet)] sm:left-auto sm:right-0 sm:translate-x-0">
          <button type="button" role="menuitem" className={item} onClick={run(onPlates)}>
            <Scale size={16} className="shrink-0 text-ink-3" aria-hidden /> Plate calculator
          </button>
          <button type="button" role="menuitem" className={item} onClick={run(onBulk)}>
            <ClipboardList size={16} className="shrink-0 text-ink-3" aria-hidden /> Bulk / Paste sets
          </button>
          <button type="button" role="menuitem" className={item} onClick={run(onAi)}>
            <Sparkles size={16} className="shrink-0 text-ink-3" aria-hidden />
            <span>
              AI quick-log / pre-fill <span className="text-ink-3">· optional</span>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
