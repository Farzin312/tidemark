'use client';

import { Check, Copy, Layers, Loader2 } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import type { MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type HydrationDay } from '../../lib/client/api';
import { fmt, SLOT_LABEL } from '../../lib/client/format';
import { arcLength, arcPath, polar } from '../../lib/client/geometry';
import type { ApiState } from '../../lib/client/hooks';
import { energyValue, fluidLabel, fluidName, fluidPours, fluidValue, formatFluid, kcalToDisplay, useUnits } from '../../lib/client/units';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import { IconDrop, IconElectrolyte, MealSlotIcon } from '../ui/CadenceIcons';
import { Num, TotalNum, totalsState, type CoreCode } from '../ui/Num';
import { cx, Meter, QueuedChip, Skeleton } from '../ui/kit';
import { useQueuedWater } from './HydrationStrip';
import { useToast } from '../ui/Toast';

type Nutrition = TodayDashboardDto['nutrition'];

const SWEEP = 270;
const START = 225;
const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
const SLOT_TINT: Record<string, number> = { breakfast: 0.92, lunch: 0.66, dinner: 0.42, snack: 0.24 };

/**
 * The hero fuel dial: a solid coral energy arc over a solid teal protein ring, set in a flat surface well, the
 * same two hues as Tide's Fuel and Protein rings. Every piece is one flat fill: no colour ramps, no glow. The
 * centre number rolls up in the condensed athletic face (`.kin`, Barlow Condensed).
 */
export function FuelDial({ nutrition, size = 260 }: { nutrition: Nutrition; size?: number }) {
  const units = useUnits();
  const energy = totalsState(nutrition.totals, 'energy_kcal');
  const protein = totalsState(nutrition.totals, 'protein_g');
  const target = nutrition.targets?.energy_kcal ?? null;
  const proteinTarget = nutrition.targets?.protein_g ?? null;
  const eaten = energy.value;
  const frac = target && eaten !== null ? Math.min(1, Math.max(0, eaten / target)) : 0;
  const over = target !== null && eaten !== null && eaten > target;
  const pFrac = proteinTarget && protein.value !== null ? Math.min(1, Math.max(0, protein.value / proteinTarget)) : 0;
  const remaining = nutrition.remaining.energy_kcal;
  const displayRemaining = energyValue(remaining, units);

  const c = 150;
  const rOuter = 128;
  const rInner = 107;
  const lenOuter = arcLength(rOuter, SWEEP);
  const lenInner = arcLength(rInner, SWEEP);
  const track = arcPath(c, c, rOuter, START, START + SWEEP);
  const innerTrack = arcPath(c, c, rInner, START, START + SWEEP);
  const capAt = polar(c, c, rOuter, START);

  return (
    <div className="relative mx-auto w-full" style={{ maxWidth: size }}>
      <svg
        viewBox="0 0 300 300"
        className="block w-full overflow-visible"
        role="img"
        aria-label={target !== null && eaten !== null ? `${fmt(kcalToDisplay(eaten, units.energy_unit))} of ${fmt(kcalToDisplay(target, units.energy_unit))} ${units.energy_unit === 'kJ' ? 'kilojoules' : 'kilocalories'} eaten` : 'Energy today'}
      >
        {/* Flat well: one solid surface disc with a hairline, then the tick ring of the dial face. */}
        <circle cx={c} cy={c} r={94} fill="var(--surface)" stroke="var(--line)" strokeWidth={1} />
        {Array.from({ length: 11 }, (_, i) => {
          const a = START + (SWEEP / 10) * i;
          const o = polar(c, c, 145, a);
          const n = polar(c, c, i % 5 === 0 ? 137 : 140, a);
          return <line key={i} x1={o.x} y1={o.y} x2={n.x} y2={n.y} stroke="var(--line-strong)" strokeWidth={i % 5 === 0 ? 2 : 1.25} strokeLinecap="round" />;
        })}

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
              stroke={over ? 'var(--coral-ink)' : 'var(--coral)'}
              strokeWidth={13}
              strokeLinecap="round"
              strokeDasharray={`${lenOuter} ${lenOuter}`}
              strokeDashoffset={lenOuter * (1 - frac)}
              opacity={frac === 0 ? 0 : 1}
              style={{ ['--len' as string]: lenOuter } as CSSProperties}
            />
            {frac > 0 ? (
              <g className="arc-cap" style={{ transform: `rotate(${SWEEP * frac}deg)`, transformOrigin: `${c}px ${c}px` }}>
                <rect x={capAt.x - 1.75} y={capAt.y - 4.5} width={3.5} height={9} rx={1} fill="var(--elevated)" transform={`rotate(${START} ${capAt.x} ${capAt.y})`} />
              </g>
            ) : null}
          </>
        )}

        {/* protein */}
        <path d={innerTrack} fill="none" stroke="var(--line)" strokeWidth={7} strokeLinecap="round" />
        <path
          className="arc-draw"
          d={innerTrack}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={`${lenInner} ${lenInner}`}
          strokeDashoffset={lenInner * (1 - pFrac)}
          opacity={pFrac === 0 ? 0 : 1}
          style={{ ['--len' as string]: lenInner, animationDelay: '160ms' } as CSSProperties}
        />
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-2 text-center">
        <p className="pointer-events-auto text-[58px] leading-[0.9] text-ink sm:text-[64px]">
          {target === null ? (
            <TotalNum totals={nutrition.totals} code="energy_kcal" className="kin" />
          ) : displayRemaining === null ? (
            <Num value={null} unknownTip="Energy not reported for logged items" />
          ) : (
            <AnimatedNumber value={Math.abs(displayRemaining)} className="kin" />
          )}
        </p>
        <p className="eyebrow mt-2">{target === null ? `${units.energy_unit} eaten` : over ? `${units.energy_unit} over` : `${units.energy_unit} left`}</p>
        <p className="pointer-events-auto mt-1.5 text-[12px] text-ink-3">
          {target === null ? (
            'No target'
          ) : (
            <>
              <TotalNum totals={nutrition.totals} code="energy_kcal" /> of <span className="num">{fmt(kcalToDisplay(target, units.energy_unit))}</span>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/** Three macro columns with flat meters. Protein's teal meter matches the dial's inner ring. */
export function MacroColumns({ nutrition }: { nutrition: Nutrition }) {
  const rows: { code: CoreCode; label: string; target: number | null }[] = [
    { code: 'protein_g', label: 'Protein', target: nutrition.targets?.protein_g ?? null },
    { code: 'carbohydrate_g', label: 'Carbs', target: nutrition.targets?.carbohydrate_g ?? null },
    { code: 'fat_g', label: 'Fat', target: nutrition.targets?.fat_g ?? null },
  ];
  return (
    <div className="grid grid-cols-3 gap-2 sm:gap-3">
      {rows.map((row) => {
        const state = totalsState(nutrition.totals, row.code);
        return (
          <div key={row.code} className="min-w-0 rounded-xl border border-line bg-surface px-3 py-2.5">
            <p className="eyebrow flex items-center gap-1.5">
              <span aria-hidden className={cx('h-[3px] w-2.5 shrink-0 rounded-[1px]', MACRO_BAR[row.code])} />
              <span className="truncate">{row.label}</span>
            </p>
            <p className="mt-1 text-[20px] font-medium leading-none tracking-[-0.03em] text-ink">
              <TotalNum totals={nutrition.totals} code={row.code} decimals={0} className="num-display" />
            </p>
            <p className="mb-1.5 mt-1 text-[11.5px] text-ink-3">
              of <Num value={row.target} unit="g" unknownTip="No target" />
            </p>
            <Meter value={state.value} max={row.target} tone={MACRO_TONE[row.code]} height={4} label={`${row.label} toward target`} />
          </div>
        );
      })}
    </div>
  );
}

/** Stacked Breakfast · Lunch · Dinner · Snack bar. A meal with unknown energy is drawn hatched, never as 0. */
export function MealSlotBar({ meals, target }: { meals: readonly MealEntryDto[]; target: number | null }) {
  const units = useUnits();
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
              {s.kcal > 0 ? <span className="h-full border-r border-bg" style={{ width: `${(s.kcal / denom) * 100}%`, background: 'var(--ink)', opacity: SLOT_TINT[slot], minWidth: 3 }} /> : null}
              {s.unknown > 0 ? <span className="hatch h-full w-4 border-r border-bg" title="Energy not reported" /> : null}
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
                  <Num value={s.kcal === 0 && s.unknown > 0 ? null : energyValue(s.kcal, units)} partial={s.unknown > 0 ? { known: s.count - s.unknown, total: s.count } : null} />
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

const MACRO_TONE: Partial<Record<CoreCode, 'accent' | 'gold' | 'cobalt'>> = { protein_g: 'accent', carbohydrate_g: 'gold', fat_g: 'cobalt' };
const MACRO_BAR: Partial<Record<CoreCode, string>> = { protein_g: 'bg-accent', carbohydrate_g: 'bg-gold', fat_g: 'bg-cobalt' };

const REFERENCE_ML = 2500;

/** Daily water total and quick pours in the user's fluid unit. */
export function HydrationBar({ date, hydration }: { date: string; hydration: ApiState<HydrationDay>; large?: boolean }) {
  const toast = useToast();
  const units = useUnits();
  const unit = fluidLabel(units);
  const [electrolyte, setElectrolyte] = useState(false);
  const [pendingMl, setPendingMl] = useState(0);
  const queuedMl = useQueuedWater(date);
  const day = hydration.data?.date === date ? hydration.data : null;
  const total = day ? day.total_ml + pendingMl + queuedMl : null;
  const goal = day?.target_ml ?? null;
  const denom = goal ?? REFERENCE_ML;
  const level = total !== null ? Math.min(1, total / denom) : 0;
  const reached = goal !== null && total !== null && total >= goal;
  const loading = !units.ready || (!day && !hydration.error);

  const add = async (ml: number) => {
    setPendingMl((p) => p + ml);
    try {
      const res = await api.hydration.add(date, ml, electrolyte ? 'electrolyte' : 'water');
      if (isQueued(res)) {
        toast.push({ title: `+${formatFluid(ml, units)} queued`, detail: 'Syncs when online', tone: 'attn' });
      } else {
        hydration.setData((prev) => (prev?.date === date ? { ...prev, total_ml: prev.total_ml + ml } : prev));
        notifyDataChanged();
      }
    } catch (error) {
      toast.fail("Water wasn't logged", error);
    } finally {
      setPendingMl((p) => Math.max(0, p - ml));
    }
  };

  return (
    <section aria-label="Water" aria-busy={loading} className="w-full rounded-2xl border border-line bg-elevated px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="eyebrow flex items-center gap-1.5"><IconDrop size={15} tone="cobalt" /> Water</h2>
          {loading ? <Skeleton className="mt-2 h-6 w-36" /> : (
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-[24px] font-semibold leading-none"><Num value={fluidValue(total, units)} unit={unit} unknownTip="Couldn't load water" /></span>
              {day && <span className="num text-[13px] text-ink-2">of {formatFluid(denom, units)}{goal === null && ' reference'}</span>}
              {total !== null && goal !== null && (
                <span className="chip num self-center border-cobalt/30 text-cobalt">
                  {reached && <Check size={12} aria-label="Target reached" />} {fmt(total / goal * 100)}%
                </span>
              )}
              {queuedMl > 0 && <QueuedChip />}
            </div>
          )}
        </div>
        {units.ready && <div className="flex flex-wrap items-center gap-1.5">
          {fluidPours(units).map((p) => (
            <button key={p.ml} type="button" className="pill num min-h-11 sm:min-h-9" disabled={loading}
              aria-label={`Add ${p.amount} ${fluidName(units)}`} onClick={() => void add(p.ml)}>{p.label}</button>
          ))}
          <button type="button" aria-pressed={electrolyte} className={cx('pill min-h-11 sm:min-h-9', electrolyte && '!border-cobalt !bg-cobalt/5 !text-cobalt')}
            onClick={() => setElectrolyte((v) => !v)}>
            <IconElectrolyte size={14} tone="cobalt" /> Electrolyte
          </button>
        </div>}
      </div>
      <div className={cx('relative mt-4 h-2.5 w-full overflow-hidden rounded-full bg-surface', total === null && 'hatch')} role="progressbar"
        aria-label={goal === null ? 'Water against reference' : 'Water against daily target'} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={total === null ? undefined : Math.round(level * 100)} aria-valuetext={total === null ? 'Unknown' : formatFluid(total, units)}>
        <div className="h-full origin-left rounded-full bg-cobalt transition-transform duration-500 motion-reduce:transition-none" style={{ transform: `scaleX(${level})` }} />
        {[25, 50, 75].map((percent) => <span key={percent} aria-hidden className="absolute inset-y-0 w-px bg-ink/20" style={{ left: `${percent}%` }} />)}
      </div>
    </section>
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
