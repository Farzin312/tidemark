'use client';

import { Check, Undo2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { api, isQueued, notifyDataChanged, type HydrationDay, type HydrationDayDto } from '../../lib/client/api';
import { toNumber } from '../../lib/client/format';
import { useOutbox, type ApiState } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { fluidDisplayToMl, fluidLabel, fluidName, fluidPours, fluidValue, formatFluid, useUnits, type Units } from '../../lib/client/units';
import { celebrateOnce } from '../ui/Celebrate';
import { IconHydrationDrop } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Meter, QueuedChip, Skeleton } from '../ui/kit';
import { useToast } from '../ui/Toast';

const TARGET_MIN_ML = 500;
const TARGET_MAX_ML = 10000;

export function useQueuedWater(date: string) {
  // Water still waiting in the offline outbox for this day. Read from the outbox itself, so it drops away the
  // moment those pours sync and the reloaded total takes over.
  return useOutbox().entries.reduce((sum, entry) => {
    if (entry.kind !== 'hydration') return sum;
    const body = entry.body as { date?: unknown; add_ml?: unknown } | null;
    return body?.date === date && typeof body.add_ml === 'number' ? sum + body.add_ml : sum;
  }, 0);
}

/** Folds a `POST /hydration` answer into the day the page already holds (electrolyte totals are left alone). */
export function mergeHydration(prev: HydrationDay | null, next: HydrationDayDto): HydrationDay | null {
  if (!prev || prev.date !== next.date) return prev;
  return { ...prev, total_ml: next.total_ml, target_ml: next.target_ml, entries: next.entries.map((e) => ({ id: e.id, amount_ml: e.ml, logged_at: e.at, kind: null })) };
}

/**
 * The acknowledgement for a pour. The droplet cue plays on the tap itself (inside the user's gesture, so Safari
 * lets it sound); the once-per-day milestone fires only after the server has confirmed the total crossed the
 * day's target, and stays silent so the tap's cue is never doubled.
 */
export function hydrationTap(): void {
  playSound('hydrate');
}

export function hydrationConfirmed(date: string, beforeMl: number | null, afterMl: number, targetMl: number | null, units: Units): void {
  if (targetMl === null || beforeMl === null || beforeMl >= targetMl || afterMl < targetMl) return;
  celebrateOnce(`hydrate-target:${date}`, { tone: 'hydrate', label: 'Hydration target hit!', detail: `${formatFluid(afterMl, units)} today`, sound: false });
}

/**
 * One-tap water for anything outside the strip itself (Today's action row, a Chronicle plan row). A direct
 * write, no Coach involved: the pour lands on the day the page already holds, and the receipt carries an Undo
 * that removes exactly that amount from whatever the day's total is by then. Queues offline like any pour.
 */
export function useWaterPour(date: string, hydration: ApiState<HydrationDay>): { pour: (ml: number) => Promise<void>; pouring: boolean } {
  const toast = useToast();
  const units = useUnits();
  const [pouring, setPouring] = useState(false);
  const setData = hydration.setData;
  const day = hydration.data?.date === date ? hydration.data : null;
  const before = day?.total_ml ?? null;

  const pour = useCallback(
    async (ml: number) => {
      setPouring(true);
      hydrationTap();
      try {
        const res = await api.hydration.update({ date, add_ml: ml });
        if (isQueued(res)) {
          toast.push({ title: `Water +${formatFluid(ml, units)} queued`, detail: 'Syncs when online', tone: 'attn' });
          return;
        }
        setData((prev) => mergeHydration(prev, res));
        hydrationConfirmed(date, before, res.total_ml, res.target_ml, units);
        toast.push({
          title: `Water +${formatFluid(ml, units)}`,
          detail: `${formatFluid(res.total_ml, units)} today`,
          tone: 'ok',
          undo: async () => {
            const now = await api.hydration.get(date);
            const back = await api.hydration.update({ date, set_total_ml: Math.max(0, Math.round(now.total_ml - ml)) });
            if (!isQueued(back)) setData((prev) => mergeHydration(prev, back));
            notifyDataChanged();
          },
        });
      } catch (error) {
        toast.fail("Water wasn't logged", error);
      } finally {
        setPouring(false);
      }
    },
    [date, setData, toast, units, before],
  );

  return { pour, pouring };
}

/**
 * The day's water on one line: total against target, a slim bar, two one-tap pours, an undo for the last pour
 * and an inline target edit, all in the user's fluid unit (`useUnits()`: ml, or fl oz shown as `oz`). Pours are
 * optimistic and queue offline; undo and target changes need the server. While the day (or the units) is still
 * loading it shows placeholders, never `0`, `no target` or a metric guess. Mount with `key={date}` so the undo
 * trail never crosses days.
 */
export function HydrationStrip({ date, hydration, pours = 2, className }: { date: string; hydration: ApiState<HydrationDay>; /** How many one-tap amounts to offer (1–3). */ pours?: number; className?: string }) {
  const toast = useToast();
  const units = useUnits();
  const [pendingMl, setPendingMl] = useState(0);
  const queuedMl = useQueuedWater(date);
  /** Pours confirmed by the server during this visit, newest last: what "undo" steps back through. */
  const [trail, setTrail] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [targetText, setTargetText] = useState<string | null>(null);

  const day = hydration.data?.date === date ? hydration.data : null;
  const failed = day === null && Boolean(hydration.error);
  const loading = (day === null && !failed) || !units.ready;
  const unit = fluidLabel(units);
  const text = (ml: number) => formatFluid(ml, units);
  const total = day ? Math.max(0, day.total_ml + pendingMl + queuedMl) : null;
  const target = day?.target_ml ?? null;
  const reached = target !== null && total !== null && total >= target;
  // The last pour made here; failing that, the day's newest entry when it is a plain positive pour.
  const serverLast = day?.entries[day.entries.length - 1]?.amount_ml ?? 0;
  const last = trail[trail.length - 1] ?? (serverLast > 0 ? serverLast : null);
  const canUndo = last !== null && day !== null && day.total_ml > 0 && pendingMl === 0 && !busy;

  const add = async (ml: number) => {
    const before = day ? day.total_ml : null;
    setPendingMl((p) => p + ml);
    hydrationTap();
    try {
      const res = await api.hydration.update({ date, add_ml: ml });
      if (isQueued(res)) {
        toast.push({ title: `+${text(ml)} queued`, detail: 'Syncs when online', tone: 'attn' });
      } else {
        hydration.setData((prev) => mergeHydration(prev, res));
        setTrail((t) => [...t, ml]);
        hydrationConfirmed(date, before, res.total_ml, res.target_ml, units);
      }
    } catch (error) {
      toast.fail("Water wasn't logged", error);
    } finally {
      setPendingMl((p) => Math.max(0, p - ml));
    }
  };

  const undo = async () => {
    if (!canUndo || last === null || !day) return;
    setBusy(true);
    try {
      const res = await api.hydration.update({ date, set_total_ml: Math.max(0, Math.round(day.total_ml - last)) });
      if (!isQueued(res)) hydration.setData((prev) => mergeHydration(prev, res));
      notifyDataChanged();
      setTrail((t) => t.slice(0, -1));
    } catch (error) {
      toast.fail('The last pour was not removed', error);
    } finally {
      setBusy(false);
    }
  };

  const typed = targetText !== null ? toNumber(targetText) : null;
  const typedMl = typed !== null ? fluidDisplayToMl(typed, units.fluid_unit) : null;
  const targetBad = targetText !== null && targetText.trim() !== '' && (typedMl === null || typedMl < TARGET_MIN_ML || typedMl > TARGET_MAX_ML);

  const saveTarget = async () => {
    if (typedMl === null || targetBad) return;
    if (typedMl === target) {
      setTargetText(null);
      return;
    }
    setBusy(true);
    try {
      const res = await api.hydration.update({ date, target_ml: typedMl });
      if (!isQueued(res)) hydration.setData((prev) => mergeHydration(prev, res));
      setTargetText(null);
      toast.push({ title: `Water target · ${text(typedMl)}`, tone: 'ok', ttlMs: 2200 });
    } catch (error) {
      toast.fail('The water target was not saved', error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Water" aria-busy={loading || undefined} className={className}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-cobalt/30 bg-cobalt-soft text-cobalt-ink">
            <IconHydrationDrop size={22} strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <p className="eyebrow flex items-center gap-1.5">
              Water
              {reached ? <span className="rounded-md bg-cobalt-soft px-1.5 py-0.5 text-[10px] font-bold tracking-[0.08em] text-cobalt-ink">Target hit</span> : null}
              {queuedMl > 0 ? <QueuedChip /> : null}
            </p>
            {loading ? (
              <div className="mt-2 flex items-center gap-2" role="status" aria-label="Loading water">
                <Skeleton className="h-6 w-20" />
                <Skeleton className="h-3.5 w-24" />
              </div>
            ) : (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] text-ink">
                  <Num value={failed ? null : fluidValue(total, units)} unit={unit} className="num-display" unknownTip="Couldn't load hydration" />
                </span>
                {failed ? null : targetText !== null ? (
                  <form
                    className="flex flex-wrap items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveTarget();
                    }}
                  >
                    <span className="text-[12px] text-ink-3">of</span>
                    <input
                      className="input input-sm input-num !w-[84px]"
                      inputMode="decimal"
                      autoFocus
                      aria-label={`Daily water target in ${fluidName(units)}`}
                      aria-invalid={targetBad}
                      value={targetText}
                      onChange={(e) => setTargetText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setTargetText(null);
                      }}
                    />
                    <span className="text-[12px] text-ink-3">{unit}</span>
                    <button type="submit" className="btn btn-sm tactile" disabled={busy || targetBad || typedMl === null}>
                      Save
                    </button>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => setTargetText(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[12px] text-ink-3">
                    {target !== null ? 'of' : 'No target.'}
                    <button
                      type="button"
                      className="link-target num rounded font-medium text-ink-2 underline decoration-dotted underline-offset-4 transition-colors hover:text-ink"
                      aria-label={target !== null ? `Daily target ${text(target)}. Edit` : 'Set a daily water target'}
                      onClick={() => setTargetText(target !== null ? String(Math.round(fluidValue(target, units) ?? 0)) : '')}
                    >
                      {target !== null ? text(target) : 'Set one'}
                    </button>
                    {reached ? <Check size={13} strokeWidth={2.6} className="text-ok" aria-label="Target reached" /> : null}
                  </span>
                )}
              </div>
            )}
            {targetBad ? (
              <p className="mt-1 text-[11.5px] text-err">
                Enter {text(TARGET_MIN_ML)}–{text(TARGET_MAX_ML)}.
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {fluidPours(units, pours).map((pour) => (
            <button key={pour.ml} type="button" className="pill num tactile min-h-11 sm:min-h-9" disabled={loading || !day} aria-label={`Add ${pour.amount} ${fluidName(units)} of water`} onClick={() => void add(pour.ml)}>
              {pour.label}
            </button>
          ))}
          <button
            type="button"
            className={cx('pill num min-h-11 sm:min-h-9', !canUndo && 'text-ink-3')}
            disabled={!canUndo}
            aria-label={last !== null ? `Undo the last pour of ${text(last)}` : 'Nothing to undo'}
            onClick={() => void undo()}
          >
            <Undo2 size={13} aria-hidden /> {last !== null && !loading ? `−${text(last)}` : 'Undo'}
          </button>
        </div>
      </div>

      <div className="mt-4">{loading ? <Skeleton className="h-2 w-full !rounded-full" /> : <Meter value={total} max={target} tone="cobalt" height={8} label="Water against the daily target" />}</div>
    </section>
  );
}
