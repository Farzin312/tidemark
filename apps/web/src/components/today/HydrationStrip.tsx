'use client';

import { Check, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { api, isQueued, type HydrationDay, type HydrationDayDto } from '../../lib/client/api';
import { fmt, toNumber } from '../../lib/client/format';
import { useOutbox, type ApiState } from '../../lib/client/hooks';
import { IconDrop } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Meter, QueuedChip } from '../ui/kit';
import { useToast } from '../ui/Toast';

const ML_PER_OZ = 29.5735;
const TARGET_MIN_ML = 500;
const TARGET_MAX_ML = 10000;

/** One-tap amounts. Imperial pours are whole fluid ounces, stored as the nearest millilitre. */
const POURS = {
  metric: [
    { ml: 250, label: '+250 ml' },
    { ml: 500, label: '+500 ml' },
  ],
  imperial: [
    { ml: Math.round(8 * ML_PER_OZ), label: '+8 oz' },
    { ml: Math.round(16 * ML_PER_OZ), label: '+16 oz' },
  ],
} as const;

/** Folds a `POST /hydration` answer into the day the page already holds (electrolyte totals are left alone). */
function merge(prev: HydrationDay | null, next: HydrationDayDto): HydrationDay | null {
  if (!prev) return prev;
  return { ...prev, total_ml: next.total_ml, target_ml: next.target_ml, entries: next.entries.map((e) => ({ id: e.id, amount_ml: e.ml, logged_at: e.at, kind: null })) };
}

/**
 * The day's water on one line: total against target, a slim bar, two one-tap pours, an undo for the last pour
 * and an inline target edit. Pours are optimistic and queue offline; undo and target changes need the server.
 * Mount with `key={date}` so the undo trail never crosses days.
 */
export function HydrationStrip({ date, hydration, imperial = false, className }: { date: string; hydration: ApiState<HydrationDay>; imperial?: boolean; className?: string }) {
  const toast = useToast();
  const [pendingMl, setPendingMl] = useState(0);
  // Water still waiting in the offline outbox for this day. Read from the outbox itself, so it drops away the
  // moment those pours sync and the reloaded total takes over.
  const queuedMl = useOutbox().entries.reduce((sum, entry) => {
    if (entry.kind !== 'hydration') return sum;
    const body = entry.body as { date?: unknown; add_ml?: unknown } | null;
    return body?.date === date && typeof body.add_ml === 'number' ? sum + body.add_ml : sum;
  }, 0);
  /** Pours confirmed by the server during this visit, newest last: what "undo" steps back through. */
  const [trail, setTrail] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [targetText, setTargetText] = useState<string | null>(null);

  const day = hydration.data;
  const unit = imperial ? 'oz' : 'ml';
  const show = (ml: number) => (imperial ? ml / ML_PER_OZ : ml);
  const total = day ? Math.max(0, day.total_ml + pendingMl + queuedMl) : null;
  const target = day?.target_ml ?? null;
  const reached = target !== null && total !== null && total >= target;
  // The last pour made here; failing that, the day's newest entry when it is a plain positive pour.
  const serverLast = day?.entries[day.entries.length - 1]?.amount_ml ?? 0;
  const last = trail[trail.length - 1] ?? (serverLast > 0 ? serverLast : null);
  const canUndo = last !== null && day !== null && day.total_ml > 0 && pendingMl === 0 && !busy;

  const add = async (ml: number) => {
    setPendingMl((p) => p + ml);
    try {
      const res = await api.hydration.update({ date, add_ml: ml });
      if (isQueued(res)) {
        toast.push({ title: `+${fmt(show(ml))} ${unit} queued`, detail: 'Syncs when online', tone: 'attn' });
      } else {
        hydration.setData((prev) => merge(prev, res));
        setTrail((t) => [...t, ml]);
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
      if (!isQueued(res)) hydration.setData((prev) => merge(prev, res));
      setTrail((t) => t.slice(0, -1));
    } catch (error) {
      toast.fail('The last pour was not removed', error);
    } finally {
      setBusy(false);
    }
  };

  const typed = targetText !== null ? toNumber(targetText) : null;
  const typedMl = typed !== null ? Math.round(imperial ? typed * ML_PER_OZ : typed) : null;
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
      if (!isQueued(res)) hydration.setData((prev) => merge(prev, res));
      setTargetText(null);
      toast.push({ title: `Water target · ${fmt(show(typedMl))} ${unit}`, tone: 'ok', ttlMs: 2200 });
    } catch (error) {
      toast.fail('The water target was not saved', error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Water" className={className}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <p className="eyebrow flex items-center gap-1.5">
            <IconDrop size={14} tone="cobalt" /> Water
            {queuedMl > 0 ? <QueuedChip /> : null}
          </p>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1.5">
            <span className="text-[22px] font-medium leading-none tracking-[-0.03em] text-ink">
              {hydration.error && !day ? <Num value={null} unknownTip="Couldn't load hydration" /> : <Num value={total !== null ? show(total) : null} unit={unit} unknownTip="Loading" />}
            </span>
            {targetText !== null ? (
              <form
                className="flex items-center gap-1.5"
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
                  aria-label={`Daily water target in ${imperial ? 'fluid ounces' : 'millilitres'}`}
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
                {target !== null ? 'of' : 'no target'}
                <button
                  type="button"
                  className="num min-h-7 rounded font-medium text-ink-2 underline decoration-dotted underline-offset-4 transition-colors hover:text-ink disabled:no-underline"
                  disabled={!day}
                  aria-label={target !== null ? `Daily target ${fmt(show(target))} ${unit}. Edit` : 'Set a daily water target'}
                  onClick={() => setTargetText(target !== null ? String(Math.round(show(target))) : '')}
                >
                  {target !== null ? `${fmt(show(target))} ${unit}` : 'Set one'}
                </button>
                {reached ? <Check size={13} strokeWidth={2.6} className="text-ok" aria-label="Target reached" /> : null}
              </span>
            )}
          </div>
          {targetBad ? (
            <p className="mt-1 text-[11.5px] text-err">
              Enter {fmt(show(TARGET_MIN_ML))}–{fmt(show(TARGET_MAX_ML))} {unit}.
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {POURS[imperial ? 'imperial' : 'metric'].map((pour) => (
            <button key={pour.ml} type="button" className="pill num tactile !min-h-9" disabled={!day} onClick={() => void add(pour.ml)}>
              {pour.label}
            </button>
          ))}
          <button
            type="button"
            className={cx('pill num !min-h-9', !canUndo && 'opacity-45')}
            disabled={!canUndo}
            aria-label={last !== null ? `Undo the last pour of ${fmt(show(last))} ${unit}` : 'Nothing to undo'}
            onClick={() => void undo()}
          >
            <Undo2 size={13} aria-hidden /> {last !== null ? `−${fmt(show(last))} ${unit}` : 'Undo'}
          </button>
        </div>
      </div>

      <div className="mt-3">
        <Meter value={total} max={target} tone="cobalt" height={4} label="Water against the daily target" />
      </div>
    </section>
  );
}
