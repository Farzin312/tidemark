'use client';

import { Check, Copy, Layers, Loader2 } from 'lucide-react';
import { Fragment, useState, type CSSProperties } from 'react';
import type { MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type HydrationDay } from '../../lib/client/api';
import { fmt, SLOT_LABEL } from '../../lib/client/format';
import { arcLength, arcPath, polar } from '../../lib/client/geometry';
import type { ApiState } from '../../lib/client/hooks';
import { energyValue, fluidLabel, fluidName, fluidPours, fluidValue, formatFluid, kcalToDisplay, useUnits } from '../../lib/client/units';
import { AnimatedNumber } from '../ui/AnimatedNumber';
import { IconDrop, IconElectrolyte, MealSlotIcon } from '../ui/CadenceIcons';
import { Num, NUM_ESTIMATE_CLASS, TotalNum, totalsState, type CoreCode } from '../ui/Num';
import { cx, Meter, QueuedChip, Skeleton } from '../ui/kit';
import { useQueuedWater } from './HydrationStrip';
import { useToast } from '../ui/Toast';

type Nutrition = TodayDashboardDto['nutrition'];

const SWEEP = 270;
const START = 225;
const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
/** One solid fill per meal slot: Electric Cobalt, Tangerine, Sunburst Gold, then quiet ink for snacks. */
const SLOT_FILL: Record<(typeof SLOT_ORDER)[number], string> = { breakfast: 'var(--accent)', lunch: 'var(--coral)', dinner: 'var(--gold-bright)', snack: 'var(--ink-2)' };

/** A compact total with reporting details on hover and focus. */
export function CleanTotal({ totals, code, decimals, unit, className, unknownTip = 'Not reported for the logged items' }: { totals: Nutrition['totals']; code: CoreCode; decimals?: number; unit?: string; className?: string; unknownTip?: string }) {
  return <TotalNum totals={totals} code={code} decimals={decimals} unit={unit} className={className} unknownTip={unknownTip} />;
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
  const remainingTip = energy.estimated ? `Remaining energy includes estimated intake. ${energy.why ?? ''}`.trim() : undefined;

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
        aria-label={target !== null && eaten !== null ? `${energy.partial ? (energy.estimated ? 'Partial total including estimates: ' : 'At least ') : energy.estimated ? 'About ' : ''}${fmt(kcalToDisplay(eaten, units.energy_unit))} of ${fmt(kcalToDisplay(target, units.energy_unit))} ${units.energy_unit === 'kJ' ? 'kilojoules' : 'kilocalories'} eaten` : 'Energy today'}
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
            <span
              className={cx('inline-flex items-baseline', remainingTip && NUM_ESTIMATE_CLASS)}
              data-tip={remainingTip}
              tabIndex={remainingTip ? 0 : undefined}
              aria-label={remainingTip ? `About ${fmt(Math.abs(displayRemaining))} ${units.energy_unit} ${over ? 'over target' : 'left'}. ${remainingTip}` : undefined}
            >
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

/** Stacked Breakfast · Lunch · Dinner · Snack bar, with a dashed marker for unreported energy. */
export function MealSlotBar({ meals, target }: { meals: readonly MealEntryDto[]; target: number | null }) {
  const units = useUnits();
  const bySlot = new Map<string, { kcal: number; verified: number | null; estimated: boolean; incomplete: number; unreported: number; count: number }>();
  for (const meal of meals) {
    if (meal.status !== 'active') continue;
    const key = (SLOT_ORDER as readonly string[]).includes(meal.meal_slot) ? meal.meal_slot : 'snack';
    const slot = bySlot.get(key) ?? { kcal: 0, verified: null, estimated: false, incomplete: 0, unreported: 0, count: 0 };
    const energy = totalsState(meal.totals, 'energy_kcal');
    slot.count++;
    if (energy.value === null) slot.unreported++;
    if (energy.value === null || energy.partial) slot.incomplete++;
    slot.kcal += energy.value ?? 0;
    if (energy.known !== null) slot.verified = (slot.verified ?? 0) + energy.known;
    slot.estimated ||= energy.estimated;
    bySlot.set(key, slot);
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
            <Fragment key={slot}>
              {s.kcal > 0 ? <span className="h-full min-w-[3px] border-r-2 border-bg" style={{ width: `${(s.kcal / denom) * 100}%`, background: SLOT_FILL[slot] }} /> : null}
              {s.incomplete > 0 ? <span className="h-full w-4 shrink-0 border border-dashed border-ink-3" title="Some energy is unreported" /> : null}
            </Fragment>
          );
        })}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 @[420px]:grid-cols-4">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          const estimate = s?.estimated ? fmt(kcalToDisplay(s.kcal - (s.verified ?? 0), units.energy_unit)) : null;
          const breakdown = estimate !== null
            ? s?.verified != null ? `${fmt(kcalToDisplay(s.verified, units.energy_unit))} verified + ${estimate} estimated` : `${estimate} estimated (no verified values)`
            : null;
          const coverage = s?.incomplete ? `${s.count - s.incomplete} of ${s.count} meals have complete energy information` : null;
          return (
            <li key={slot} className="min-w-0">
              <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                <span aria-hidden className="h-[3px] w-2.5 shrink-0 rounded-[1px]" style={{ background: SLOT_FILL[slot] }} />
                <MealSlotIcon slot={slot} size={14} tone="ink" className="shrink-0 text-ink-3" />
                <span className="truncate">{SLOT_LABEL[slot]}</span>
              </p>
              <p className="mt-0.5 text-[14px] font-medium text-ink">
                <Num
                  value={s && s.unreported < s.count ? energyValue(s.kcal, units) : null}
                  estimated={s?.estimated}
                  partial={coverage ? { known: 0, total: 0 } : null}
                  why={[breakdown, coverage].filter(Boolean).join('. ') || undefined}
                  unknownTip={s ? 'Energy not reported' : 'Nothing logged'}
                />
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
