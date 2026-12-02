'use client';

import { Check, Copy, Layers, Loader2 } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import type { MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type HydrationDay } from '../../lib/client/api';
import { fmt, partialTip, SLOT_LABEL } from '../../lib/client/format';
import { arcLength, arcPath, polar } from '../../lib/client/geometry';
import type { ApiState } from '../../lib/client/hooks';
import { energyValue, fluidLabel, fluidName, fluidPours, fluidValue, formatFluid, kcalToDisplay, useUnits } from '../../lib/client/units';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import { IconDrop, IconElectrolyte, MealSlotIcon } from '../ui/CadenceIcons';
import { Num, totalsState, type CoreCode } from '../ui/Num';
import { cx, Meter, QueuedChip, Skeleton } from '../ui/kit';
import { useQueuedWater } from './HydrationStrip';
import { useToast } from '../ui/Toast';

type Nutrition = TodayDashboardDto['nutrition'];

const SWEEP = 270;
const START = 225;
const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
/** One solid fill per meal slot: Electric Cobalt, Tangerine, Sunburst Gold, then quiet ink for snacks. */
const SLOT_FILL: Record<(typeof SLOT_ORDER)[number], string> = { breakfast: 'var(--accent)', lunch: 'var(--coral)', dinner: 'var(--gold-bright)', snack: 'var(--ink-2)' };

/**
 * A total in the honest grammar without the inline `known/total` fraction: `~` for estimates, `≥` for a lower
 * bound, `—` for unknown. Coverage ("4/5 items reported") moves into the tooltip so headline numbers never
 * crowd or wrap. Energy reads in the athlete's unit (kcal or kJ).
 */
export function CleanTotal({ totals, code, decimals, unit, className, unknownTip }: { totals: Nutrition['totals']; code: CoreCode; decimals?: number; unit?: string; className?: string; unknownTip?: string }) {
  const units = useUnits();
  const state = totalsState(totals, code);
  const isEnergy = code === 'energy_kcal';
  const value = isEnergy ? energyValue(state.value, units) : state.value;
  const d = decimals ?? (isEnergy ? 0 : 1);
  const shownUnit = isEnergy && unit ? units.energy_unit : unit;
  if (value === null) return <Num value={null} unknownTip={unknownTip ?? 'Not reported for the logged items'} className={className} />;
  const coverage = state.partial ? partialTip(state.partial.known, state.partial.total) : null;
  const tip = [state.estimated ? (state.why ?? 'Includes estimates') : null, coverage].filter(Boolean).join(' · ');
  const label = `${state.partial ? 'at least ' : ''}${state.estimated ? 'about ' : ''}${fmt(value, d)}${shownUnit ? ` ${shownUnit}` : ''}${tip ? `. ${tip}` : ''}`;
  return (
    <span className={cx('num', state.estimated && 'num-est', className)} data-tip={tip || undefined} tabIndex={tip ? 0 : undefined} aria-label={label}>
      {state.partial ? (
        <span className="num-gte" aria-hidden>
          ≥
        </span>
      ) : null}
      {state.estimated ? (
        <span className="tilde" aria-hidden>
          ~
        </span>
      ) : null}
      <span aria-hidden>{fmt(value, d)}</span>
      {shownUnit ? (
        <span aria-hidden className="ml-[0.22em] text-[max(11px,0.74em)] font-medium tracking-normal text-ink-3">
          {shownUnit}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The hero fuel dial: a solid Tangerine energy arc over a solid Electric Cobalt protein ring, set in a flat
 * surface well, the same two hues as Tide's Fuel and Protein rings. Every piece is one flat fill: no colour
 * ramps, no glow. The centre numeral rolls up in the condensed athletic face (`.kin`, Barlow Condensed) and
 * counts known + estimated energy, so an estimated meal moves the dial too.
 */
export function FuelDial({ nutrition, size = 260 }: { nutrition: Nutrition; size?: number }) {
  const units = useUnits();
  const energy = totalsState(nutrition.totals, 'energy_kcal');
  const protein = totalsState(nutrition.totals, 'protein_g');
  const target = nutrition.targets?.energy_kcal ?? null;
  const proteinTarget = nutrition.targets?.protein_g ?? null;
  const eaten = energy.value;
  const frac = target && eaten !== null ? Math.min(1, Math.max(0, eaten / target)) : 0;
  // The server's remaining already counts known + estimated energy (and is null when items are unreported).
  const remaining = nutrition.remaining.energy_kcal;
  const over = target !== null && ((remaining !== null && remaining < 0) || (eaten !== null && eaten > target));
  const pFrac = proteinTarget && protein.value !== null ? Math.min(1, Math.max(0, protein.value / proteinTarget)) : 0;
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
        aria-label={target !== null && eaten !== null ? `${energy.estimated ? 'About ' : ''}${fmt(kcalToDisplay(eaten, units.energy_unit))} of ${fmt(kcalToDisplay(target, units.energy_unit))} ${units.energy_unit === 'kJ' ? 'kilojoules' : 'kilocalories'} eaten` : 'Energy today'}
      >
        {/* Flat well: one solid surface disc with a hairline, then the tick ring of the dial face. */}
        <circle cx={c} cy={c} r={94} fill="var(--surface)" stroke="var(--line)" strokeWidth={1} />
        {Array.from({ length: 11 }, (_, i) => {
          const a = START + (SWEEP / 10) * i;
          const o = polar(c, c, 145, a);
          const n = polar(c, c, i % 5 === 0 ? 137 : 140, a);
          return <line key={i} x1={o.x} y1={o.y} x2={n.x} y2={n.y} stroke="var(--line-strong)" strokeWidth={i % 5 === 0 ? 2 : 1.25} strokeLinecap="round" />;
        })}

        {/* energy: Vibrant Tangerine */}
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

        {/* protein: Electric Cobalt */}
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
            <CleanTotal totals={nutrition.totals} code="energy_kcal" className="kin" />
          ) : displayRemaining === null ? (
            <Num value={null} unknownTip="Energy not reported for logged items" />
          ) : (
            <span className="inline-flex items-baseline">
              {energy.estimated ? (
                <span className="kin text-[0.6em] text-ink-3" aria-hidden>
                  ~
                </span>
              ) : null}
              <AnimatedNumber value={Math.abs(displayRemaining)} className="kin" />
            </span>
          )}
        </p>
        <p className="eyebrow mt-2">{target === null ? `${units.energy_unit} eaten` : over ? `${units.energy_unit} over` : `${units.energy_unit} left`}</p>
        <p className="pointer-events-auto mt-1.5 text-[12.5px] text-ink-2">
          {target === null ? (
            'No target'
          ) : (
            <>
              <CleanTotal totals={nutrition.totals} code="energy_kcal" /> <span className="text-ink-3">of</span> <span className="num">{fmt(kcalToDisplay(target, units.energy_unit))}</span>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

const MACRO_ROWS: { code: CoreCode; label: string; bar: string; tone: 'accent' | 'coral' | 'gold'; key: 'protein_g' | 'carbohydrate_g' | 'fat_g' }[] = [
  { code: 'protein_g', key: 'protein_g', label: 'Protein', bar: 'bg-accent', tone: 'accent' },
  { code: 'carbohydrate_g', key: 'carbohydrate_g', label: 'Carbs', bar: 'bg-coral', tone: 'coral' },
  { code: 'fat_g', key: 'fat_g', label: 'Fat', bar: 'bg-gold', tone: 'gold' },
];

/**
 * Three full-width macro rows, open on the canvas (no framed mini-cards): the full label with its 3px swatch on
 * the left, `29 g / 150 g` on the right, a 6px flat meter below. Protein's Electric Cobalt matches the dial's
 * inner ring; carbs read Tangerine and fat Sunburst Gold. Coverage lives in the value's tooltip.
 */
export function MacroColumns({ nutrition }: { nutrition: Nutrition }) {
  return (
    <ul className="grid min-w-0 content-center gap-4" aria-label="Macros">
      {MACRO_ROWS.map((row) => {
        const state = totalsState(nutrition.totals, row.code);
        const target = nutrition.targets?.[row.key] ?? null;
        return (
          <li key={row.code} className="min-w-0">
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold text-ink">
                <span aria-hidden className={cx('h-[3px] w-3.5 shrink-0 rounded-[1px]', row.bar)} />
                {row.label}
              </span>
              <span className="shrink-0 whitespace-nowrap text-[14px] text-ink">
                <CleanTotal totals={nutrition.totals} code={row.code} decimals={0} unit="g" className="font-semibold" />
                <span className="text-ink-3"> / </span>
                <span className="text-ink-2">
                  <Num value={target} unit="g" unknownTip="No target set" />
                </span>
              </span>
            </div>
            <div className="mt-2">
              <Meter value={state.value} max={target} tone={row.tone} height={6} label={`${row.label} toward target`} />
            </div>
          </li>
        );
      })}
    </ul>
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
      <div className="flex h-2 w-full overflow-hidden rounded-[3px] bg-line" role="img" aria-label="Energy by meal slot">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          if (!s) return null;
          return (
            <span key={slot} className="flex h-full">
              {s.kcal > 0 ? <span className="h-full border-r-2 border-bg" style={{ width: `${(s.kcal / denom) * 100}%`, background: SLOT_FILL[slot], minWidth: 3 }} /> : null}
              {s.unknown > 0 ? <span className="hatch h-full w-4 border-r-2 border-bg" title="Energy not reported" /> : null}
            </span>
          );
        })}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 @[420px]:grid-cols-4">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          const lowerBound = s !== undefined && s.unknown > 0 && s.kcal > 0;
          return (
            <li key={slot} className="min-w-0">
              <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                <span aria-hidden className="h-[3px] w-2.5 shrink-0 rounded-[1px]" style={{ background: SLOT_FILL[slot] }} />
                <MealSlotIcon slot={slot} size={14} tone="ink" className="shrink-0 text-ink-3" />
                <span className="truncate">{SLOT_LABEL[slot]}</span>
              </p>
              <p className="mt-0.5 text-[14px] font-medium text-ink">
                {s ? (
                  lowerBound ? (
                    <span className="num" data-tip={partialTip(s.count - s.unknown, s.count)} tabIndex={0}>
                      <span className="num-gte" aria-label="at least">
                        ≥
                      </span>
                      {fmt(energyValue(s.kcal, units) ?? 0)}
                    </span>
                  ) : (
                    <Num value={s.kcal === 0 && s.unknown > 0 ? null : energyValue(s.kcal, units)} unknownTip="Energy not reported" />
                  )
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
                <span className="chip num self-center border-cobalt/35 bg-cobalt-soft text-cobalt-ink">
                  {reached && <Check size={12} className="text-accent-ink" aria-label="Target reached" />} {fmt(total / goal * 100)}%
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
          <button type="button" aria-pressed={electrolyte} className={cx('pill min-h-11 sm:min-h-9', electrolyte && '!border-cobalt !bg-cobalt-soft !text-cobalt-ink')}
            onClick={() => setElectrolyte((v) => !v)}>
            <IconElectrolyte size={14} tone="cobalt" /> Electrolyte
          </button>
        </div>}
      </div>
      <div className={cx('relative mt-4 h-2.5 w-full overflow-hidden rounded-[4px] bg-surface', total === null && 'hatch')} role="progressbar"
        aria-label={goal === null ? 'Water against reference' : 'Water against daily target'} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={total === null ? undefined : Math.round(level * 100)} aria-valuetext={total === null ? 'Unknown' : formatFluid(total, units)}>
        <div className={cx('h-full origin-left transition-transform duration-500 motion-reduce:transition-none', reached ? 'bg-accent' : 'bg-cobalt')} style={{ transform: `scaleX(${level})` }} />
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
