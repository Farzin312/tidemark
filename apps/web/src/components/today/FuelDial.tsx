'use client';

import { Check, Copy, Layers, Loader2 } from 'lucide-react';
import { useId, useState, type CSSProperties } from 'react';
import type { MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type HydrationDay } from '../../lib/client/api';
import { fmt, SLOT_LABEL } from '../../lib/client/format';
import { arcLength, arcPath, polar } from '../../lib/client/geometry';
import type { ApiState } from '../../lib/client/hooks';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import { IconDrop, IconElectrolyte, MealSlotIcon } from '../ui/CadenceIcons';
import { Num, TotalNum, totalsState, type CoreCode } from '../ui/Num';
import { cx, Meter, QueuedChip } from '../ui/kit';
import { useToast } from '../ui/Toast';

type Nutrition = TodayDashboardDto['nutrition'];

const SWEEP = 270;
const START = 225;
const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
const SLOT_TINT: Record<string, number> = { breakfast: 0.92, lunch: 0.66, dinner: 0.42, snack: 0.24 };

/**
 * The hero fuel dial: an energy arc with a glowing end-cap over a quiet protein ring, on a soft luminous
 * field. One hue (terracotta) plus ink; protein is told apart by position. The centre number rolls up.
 */
export function FuelDial({ nutrition, size = 260 }: { nutrition: Nutrition; size?: number }) {
  const gradId = useId();
  const energy = totalsState(nutrition.totals, 'energy_kcal');
  const protein = totalsState(nutrition.totals, 'protein_g');
  const target = nutrition.targets?.energy_kcal ?? null;
  const proteinTarget = nutrition.targets?.protein_g ?? null;
  const eaten = energy.value;
  const frac = target && eaten !== null ? Math.min(1, Math.max(0, eaten / target)) : 0;
  const over = target !== null && eaten !== null && eaten > target;
  const pFrac = proteinTarget && protein.value !== null ? Math.min(1, Math.max(0, protein.value / proteinTarget)) : 0;
  const remaining = nutrition.remaining.energy_kcal;

  const c = 150;
  const rOuter = 128;
  const rInner = 107;
  const lenOuter = arcLength(rOuter, SWEEP);
  const lenInner = arcLength(rInner, SWEEP);
  const track = arcPath(c, c, rOuter, START, START + SWEEP);
  const innerTrack = arcPath(c, c, rInner, START, START + SWEEP);
  const capAt = polar(c, c, rOuter, START);

  return (
    <div className="surface-luminous relative mx-auto w-full" style={{ maxWidth: size, ['--glow-inset' as string]: '-6%' } as CSSProperties}>
      <svg
        viewBox="0 0 300 300"
        className="block w-full overflow-visible"
        role="img"
        aria-label={target !== null && eaten !== null ? `${fmt(eaten)} of ${fmt(target)} kilocalories eaten` : 'Energy today'}
      >
        <defs>
          <linearGradient id={`${gradId}-arc`} gradientUnits="userSpaceOnUse" x1="40" y1="250" x2="260" y2="60">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.6" />
            <stop offset="1" stopColor="var(--accent)" />
          </linearGradient>
          <radialGradient id={`${gradId}-well`} cx="50%" cy="40%" r="62%">
            <stop offset="0" stopColor="var(--elevated)" />
            <stop offset="1" stopColor="var(--elevated)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx={c} cy={c} r={96} fill={`url(#${gradId}-well)`} />

        {/* energy */}
        {target === null ? (
          <path d={track} fill="none" stroke="var(--line-strong)" strokeWidth={13} strokeDasharray="2 7" />
        ) : (
          <>
            <path d={track} fill="none" stroke="var(--line)" strokeWidth={13} strokeLinecap="round" />
            <path
              className="arc-draw"
              d={track}
              fill="none"
              stroke={`url(#${gradId}-arc)`}
              strokeWidth={13}
              strokeLinecap="round"
              strokeDasharray={`${lenOuter} ${lenOuter}`}
              strokeDashoffset={lenOuter * (1 - frac)}
              opacity={frac === 0 ? 0 : 1}
              style={{ ['--len' as string]: lenOuter } as CSSProperties}
            />
            {frac > 0 ? (
              <g className="arc-cap" style={{ transform: `rotate(${SWEEP * frac}deg)`, transformOrigin: `${c}px ${c}px` }}>
                <circle cx={capAt.x} cy={capAt.y} r={12} fill="var(--accent)" opacity={0.2} />
                <circle cx={capAt.x} cy={capAt.y} r={4} fill="var(--elevated)" />
              </g>
            ) : null}
          </>
        )}

        {/* protein */}
        <path d={innerTrack} fill="none" stroke="var(--line)" strokeWidth={5} strokeLinecap="round" />
        <path
          className="arc-draw"
          d={innerTrack}
          fill="none"
          stroke="var(--ink)"
          strokeWidth={5}
          strokeLinecap="round"
          strokeDasharray={`${lenInner} ${lenInner}`}
          strokeDashoffset={lenInner * (1 - pFrac)}
          opacity={pFrac === 0 ? 0 : 1}
          style={{ ['--len' as string]: lenInner, animationDelay: '160ms' } as CSSProperties}
        />
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-2 text-center">
        <p className="pointer-events-auto text-[44px] font-medium leading-none tracking-[-0.05em] text-ink sm:text-[48px]">
          {target === null ? (
            <TotalNum totals={nutrition.totals} code="energy_kcal" />
          ) : remaining === null ? (
            <Num value={null} unknownTip="Energy not reported for logged items" />
          ) : (
            <AnimatedNumber value={Math.abs(remaining)} />
          )}
        </p>
        <p className="eyebrow mt-2">{target === null ? 'kcal eaten' : over ? 'kcal over' : 'kcal left'}</p>
        <p className="pointer-events-auto mt-1.5 text-[12px] text-ink-3">
          {target === null ? (
            'No target'
          ) : (
            <>
              <TotalNum totals={nutrition.totals} code="energy_kcal" /> of <span className="num">{fmt(target)}</span>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/** Three macro columns with thin meters. Protein's ink meter matches the dial's inner ring. */
export function MacroColumns({ nutrition }: { nutrition: Nutrition }) {
  const rows: { code: CoreCode; label: string; target: number | null }[] = [
    { code: 'protein_g', label: 'Protein', target: nutrition.targets?.protein_g ?? null },
    { code: 'carbohydrate_g', label: 'Carbs', target: nutrition.targets?.carbohydrate_g ?? null },
    { code: 'fat_g', label: 'Fat', target: nutrition.targets?.fat_g ?? null },
  ];
  return (
    <div className="grid grid-cols-3 gap-3 sm:gap-4">
      {rows.map((row) => {
        const state = totalsState(nutrition.totals, row.code);
        return (
          <div key={row.code} className="min-w-0">
            <p className="eyebrow">{row.label}</p>
            <p className="mt-1 text-[20px] font-medium leading-none tracking-[-0.03em] text-ink">
              <TotalNum totals={nutrition.totals} code={row.code} decimals={0} />
            </p>
            <p className="mb-1.5 mt-1 text-[11.5px] text-ink-3">
              of <Num value={row.target} unit="g" unknownTip="No target" />
            </p>
            <Meter value={state.value} max={row.target} tone={row.code === 'protein_g' ? 'ink' : 'accent'} label={`${row.label} toward target`} />
          </div>
        );
      })}
    </div>
  );
}

/** Stacked Breakfast · Lunch · Dinner · Snack bar. A meal with unknown energy is drawn hatched, never as 0. */
export function MealSlotBar({ meals, target }: { meals: readonly MealEntryDto[]; target: number | null }) {
  const active = meals.filter((m) => m.status === 'active');
  const bySlot = new Map<string, { kcal: number; unknown: number; count: number }>();
  for (const meal of active) {
    const key = (SLOT_ORDER as readonly string[]).includes(meal.meal_slot) ? meal.meal_slot : 'snack';
    const cur = bySlot.get(key) ?? { kcal: 0, unknown: 0, count: 0 };
    if (meal.totals.energy_kcal === null) cur.unknown++;
    else cur.kcal += meal.totals.energy_kcal;
    cur.count++;
    bySlot.set(key, cur);
  }
  const total = [...bySlot.values()].reduce((n, s) => n + s.kcal, 0);
  const denom = Math.max(target ?? 0, total, 1);
  return (
    <div className="@container">
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-line" role="img" aria-label="Energy by meal slot">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          if (!s) return null;
          return (
            <span key={slot} className="flex h-full">
              {s.kcal > 0 ? <span className="h-full border-r border-elevated" style={{ width: `${(s.kcal / denom) * 100}%`, background: 'var(--ink)', opacity: SLOT_TINT[slot], minWidth: 3 }} /> : null}
              {s.unknown > 0 ? <span className="hatch h-full w-4 border-r border-elevated" title="Energy not reported" /> : null}
            </span>
          );
        })}
      </div>
      <ul className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 @[240px]:grid-cols-2 @[384px]:grid-cols-4">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          return (
            <li key={slot} className="flex min-w-0 items-center justify-between gap-2 @[384px]:block">
              <p className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-ink-2">
                <MealSlotIcon slot={slot} size={14} tone="ink" className="shrink-0 text-ink-3" />
                <span className="truncate">{SLOT_LABEL[slot]}</span>
              </p>
              <p className="text-[13px] text-ink @[384px]:mt-0.5">
                {s ? (
                  <Num value={s.kcal === 0 && s.unknown > 0 ? null : s.kcal} partial={s.unknown > 0 ? { known: s.count - s.unknown, total: s.count } : null} />
                ) : (
                  <span className="num text-ink-3" aria-label="Nothing logged">
                    —
                  </span>
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const REFERENCE_ML = 2500;

/**
 * Hydration gauge: a slim architectural column whose level moves by `transform` only, with one sheen pass per
 * pour. Writes are optimistic and queue offline; a failed write drains back out and says so.
 */
export function HydrationBar({ date, hydration, large = false }: { date: string; hydration: ApiState<HydrationDay>; large?: boolean }) {
  const toast = useToast();
  const [electrolyte, setElectrolyte] = useState(false);
  const [pendingMl, setPendingMl] = useState(0);
  const [queuedMl, setQueuedMl] = useState(0);
  const [pour, setPour] = useState(0);
  const day = hydration.data;
  const total = day ? day.total_ml + pendingMl + queuedMl : null;
  const goal = day?.target_ml ?? null;
  const denom = goal ?? REFERENCE_ML;
  const level = total !== null ? Math.min(1, total / denom) : 0;
  const reached = goal !== null && total !== null && total >= goal;
  const electrolyteCount = day?.entries.filter((e) => e.kind === 'electrolyte').length ?? 0;

  const add = async (ml: number) => {
    setPendingMl((p) => p + ml);
    setPour((n) => n + 1);
    try {
      const res = await api.hydration.add(date, ml, electrolyte ? 'electrolyte' : 'water');
      if (isQueued(res)) {
        setQueuedMl((q) => q + ml);
        toast.push({ title: `+${ml} ml queued`, detail: 'Syncs when online', tone: 'attn' });
      } else {
        hydration.setData((prev) => (prev ? { ...prev, total_ml: prev.total_ml + ml } : prev));
        notifyDataChanged();
      }
    } catch (error) {
      toast.fail("Water wasn't logged", error);
    } finally {
      setPendingMl((p) => Math.max(0, p - ml));
    }
  };

  return (
    <div className="flex items-center gap-4">
      <div
        className={cx('relative shrink-0 overflow-hidden rounded-[14px] border border-line bg-surface', large ? 'h-[104px] w-[52px]' : 'h-[88px] w-[44px]')}
        role="img"
        aria-label={total !== null ? `${fmt(total)} millilitres of water${goal !== null ? ` of ${fmt(goal)}` : ''}` : 'Hydration unknown'}
      >
        <div
          className="gauge-fill absolute inset-0"
          style={{ transform: `translateY(${((1 - level) * 100).toFixed(2)}%)`, background: 'linear-gradient(180deg, color-mix(in oklab, var(--cobalt) 76%, white) 0%, var(--cobalt) 100%)' }}
        >
          <span className="absolute inset-x-0 top-0 h-px bg-white/60" aria-hidden />
        </div>
        {pour > 0 ? <span key={pour} className="sheen-once absolute inset-0 bg-gradient-to-t from-transparent via-white/40 to-transparent" aria-hidden /> : null}
        {[0.25, 0.5, 0.75].map((f) => (
          <span key={f} className="absolute right-1 h-px w-2 bg-ink/25" style={{ bottom: `${f * 100}%` }} aria-hidden />
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="eyebrow flex items-center gap-1.5">
            <IconDrop size={14} tone="cobalt" /> Water
          </p>
          {queuedMl > 0 ? <QueuedChip /> : null}
        </div>
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[20px] font-medium leading-none tracking-[-0.03em] text-ink">
          {hydration.error && !day ? <Num value={null} unknownTip="Couldn't load hydration" /> : <Num value={total} unit="ml" unknownTip="Loading" />}
          <span className="inline-flex items-center gap-1 text-[12px] font-normal tracking-normal text-ink-3">
            {goal !== null ? (
              <>
                of <span className="num">{fmt(goal)}</span> ml
                {reached ? <Check size={13} strokeWidth={2.6} className="text-ok" aria-label="Target reached" /> : null}
              </>
            ) : (
              'of 2.5 L ref'
            )}
          </span>
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {[250, 500, 750].map((ml) => (
            <button key={ml} type="button" className="pill num !min-h-9" disabled={!day && !hydration.error ? hydration.initial : false} onClick={() => void add(ml)}>
              +{ml}
            </button>
          ))}
          <button
            type="button"
            className={cx('pill !min-h-9', electrolyte && '!border-cobalt !text-cobalt')}
            aria-pressed={electrolyte}
            aria-label="Mark the next drink as an electrolyte drink"
            title="Next drink: electrolyte"
            onClick={() => setElectrolyte((v) => !v)}
          >
            <IconElectrolyte size={14} tone="cobalt" />
            {electrolyteCount > 0 ? <span className="num">{electrolyteCount}</span> : <span className="hidden sm:inline">Electrolyte</span>}
          </button>
        </div>
      </div>
    </div>
  );
}

export function FuelActions({ onBulkAdd, onRepeat, repeating }: { onBulkAdd: () => void; onRepeat: () => void; repeating: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn btn-ink" onClick={onBulkAdd}>
        <Layers size={15} aria-hidden /> Bulk add
      </button>
      <button type="button" className="btn" onClick={onRepeat} disabled={repeating}>
        {repeating ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Copy size={15} aria-hidden />} Repeat yesterday
      </button>
    </div>
  );
}
