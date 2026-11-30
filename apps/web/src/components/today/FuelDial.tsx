'use client';

import { Copy, Layers, Loader2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { MealEntryDto, TodayDashboardDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type HydrationDay } from '../../lib/client/api';
import { fmt, SLOT_LABEL } from '../../lib/client/format';
import { arcLength, arcPath } from '../../lib/client/geometry';
import type { ApiState } from '../../lib/client/hooks';
import { Num, TotalNum, totalsState, type CoreCode } from '../ui/Num';
import { cx, Meter, QueuedChip } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { IconDrop, IconElectrolyte, MealSlotIcon } from '../ui/CadenceIcons';
import { celebrateFrom } from '../ui/Celebrate';

type Nutrition = TodayDashboardDto['nutrition'];

const SWEEP = 270;
const START = 225;
const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
const SLOT_TINT: Record<string, number> = { breakfast: 0.92, lunch: 0.66, dinner: 0.42, snack: 0.24 };

/**
 * Hero Fuel & Hydration Dial: a layered calorie arc, a protein-first inner ring, the meal-slot bar
 * and the quick hydration gauge. One hue (terracotta) plus ink; protein is told apart by position and label.
 */
export function FuelDial({
  nutrition,
  size = 288,
}: {
  nutrition: Nutrition;
  size?: number;
}) {
  const energy = totalsState(nutrition.totals, 'energy_kcal');
  const protein = totalsState(nutrition.totals, 'protein_g');
  const target = nutrition.targets?.energy_kcal ?? null;
  const proteinTarget = nutrition.targets?.protein_g ?? null;
  const eaten = energy.value;
  const frac = target && eaten !== null ? Math.min(1, eaten / target) : 0;
  const over = target !== null && eaten !== null && eaten > target;
  const pFrac = proteinTarget && protein.value !== null ? Math.min(1, protein.value / proteinTarget) : 0;
  const remaining = nutrition.remaining.energy_kcal;

  const c = 150;
  const rOuter = 124;
  const rInner = 101;
  const lenOuter = arcLength(rOuter, SWEEP);
  const lenInner = arcLength(rInner, SWEEP);
  const lowerBound = energy.partial !== null;

  return (
    <div className="relative mx-auto" style={{ width: size, maxWidth: '100%' }}>
      <svg viewBox="0 0 300 300" className="block w-full" role="img" aria-label={target !== null && eaten !== null ? `${fmt(eaten)} of ${fmt(target)} kilocalories eaten` : 'Energy today'}>
        {/* tick marks every 10 % */}
        {Array.from({ length: 11 }, (_, i) => {
          const a = ((START + (SWEEP * i) / 10 - 90) * Math.PI) / 180;
          const r1 = rOuter + 13;
          const r2 = rOuter + (i % 5 === 0 ? 20 : 17);
          return <line key={i} x1={c + r1 * Math.cos(a)} y1={c + r1 * Math.sin(a)} x2={c + r2 * Math.cos(a)} y2={c + r2 * Math.sin(a)} stroke="var(--line-strong)" strokeWidth={i % 5 === 0 ? 1.4 : 1} />;
        })}
        {/* calorie arc */}
        <path d={arcPath(c, c, rOuter, START, START + SWEEP)} fill="none" stroke="var(--line)" strokeWidth={15} strokeLinecap="round" />
        {target === null ? (
          <path d={arcPath(c, c, rOuter, START, START + SWEEP)} fill="none" stroke="var(--line-strong)" strokeWidth={15} strokeDasharray="2 7" />
        ) : (
          <path
            className="arc"
            d={arcPath(c, c, rOuter, START, START + SWEEP)}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={15}
            strokeLinecap="round"
            strokeDasharray={`${lenOuter} ${lenOuter}`}
            strokeDashoffset={lenOuter * (1 - frac)}
            opacity={frac === 0 ? 0 : 1}
          />
        )}
        {lowerBound && frac > 0 ? (
          // dotted cap: the true total is at least this
          <path d={arcPath(c, c, rOuter, START + SWEEP * frac, Math.min(START + SWEEP, START + SWEEP * frac + 16))} fill="none" stroke="var(--accent)" strokeWidth={3} strokeDasharray="1.5 5" strokeLinecap="round" />
        ) : null}
        {/* protein-first inner ring */}
        <path d={arcPath(c, c, rInner, START, START + SWEEP)} fill="none" stroke="var(--line)" strokeWidth={7} strokeLinecap="round" />
        <path
          className="arc"
          d={arcPath(c, c, rInner, START, START + SWEEP)}
          fill="none"
          stroke="var(--ink)"
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={`${lenInner} ${lenInner}`}
          strokeDashoffset={lenInner * (1 - pFrac)}
          opacity={pFrac === 0 ? 0 : 1}
        />
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-3 text-center">
        <p className="eyebrow">{target === null ? 'kcal eaten' : over ? 'kcal past target' : 'kcal left'}</p>
        <p className="pointer-events-auto mt-1 text-[54px] font-medium leading-none tracking-[-0.05em] text-ink">
          {target === null ? (
            <TotalNum totals={nutrition.totals} code="energy_kcal" />
          ) : (
            <Num value={remaining === null ? null : Math.abs(remaining)} unknownTip="Energy is unknown for what is logged so far" />
          )}
        </p>
        <p className="pointer-events-auto mt-2 text-[12.5px] text-ink-3">
          {target === null ? (
            'No energy target set'
          ) : (
            <>
              <TotalNum totals={nutrition.totals} code="energy_kcal" /> of <span className="num">{fmt(target)}</span>
            </>
          )}
        </p>
        <p className="pointer-events-auto mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[11.5px] font-semibold text-ink-2">
          <span className="h-1.5 w-3 rounded-full bg-ink" aria-hidden /> Protein <TotalNum totals={nutrition.totals} code="protein_g" decimals={0} />
          <span className="text-ink-3">/</span>
          <Num value={proteinTarget} unit="g" unknownTip="No protein target set" />
        </p>
      </div>
    </div>
  );
}

/** Three macro columns with thin meters. Tap targets are the whole column on small screens. */
export function MacroColumns({ nutrition }: { nutrition: Nutrition }) {
  const rows: { code: CoreCode; label: string; target: number | null }[] = [
    { code: 'protein_g', label: 'Protein', target: nutrition.targets?.protein_g ?? null },
    { code: 'carbohydrate_g', label: 'Carbs', target: nutrition.targets?.carbohydrate_g ?? null },
    { code: 'fat_g', label: 'Fat', target: nutrition.targets?.fat_g ?? null },
  ];
  return (
    <div className="grid grid-cols-3 gap-4">
      {rows.map((row) => {
        const state = totalsState(nutrition.totals, row.code);
        return (
          <div key={row.code}>
            <p className="eyebrow">{row.label}</p>
            <p className="mt-1 text-[21px] font-medium leading-none tracking-[-0.03em] text-ink">
              <TotalNum totals={nutrition.totals} code={row.code} decimals={0} />
            </p>
            <p className="mb-1.5 mt-1 text-[11.5px] text-ink-3">
              of <Num value={row.target} unit="g" unknownTip="No target set" />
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
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-line" role="img" aria-label="Energy by meal slot">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          if (!s) return null;
          return (
            <span key={slot} className="flex h-full">
              {s.kcal > 0 ? <span className="h-full border-r border-bg transition-[width] duration-700 ease-spring" style={{ width: `${(s.kcal / denom) * 100}%`, background: 'var(--ink)', opacity: SLOT_TINT[slot], minWidth: 3 }} /> : null}
              {s.unknown > 0 ? <span className="hatch h-full w-4 border-r border-bg" title="Energy unknown for a meal in this slot" /> : null}
            </span>
          );
        })}
      </div>
      <ul className="mt-2.5 grid grid-cols-4 gap-2">
        {SLOT_ORDER.map((slot) => {
          const s = bySlot.get(slot);
          return (
            <li key={slot} className="min-w-0">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-2">
                <MealSlotIcon slot={slot} size={15} className="text-ink-2" />
                <span className="truncate">{SLOT_LABEL[slot]}</span>
                <span className="h-1.5 w-1.5 shrink-0 rounded-[2px]" style={{ background: 'var(--ink)', opacity: SLOT_TINT[slot] }} aria-hidden />
              </p>
              <p className="mt-0.5 text-[13px] text-ink">
                {s ? <Num value={s.kcal === 0 && s.unknown > 0 ? null : s.kcal} partial={s.unknown > 0 ? { known: s.count - s.unknown, total: s.count } : null} /> : <span className="text-[12px] text-ink-3">not logged</span>}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const REFERENCE_ML = 2500;
const VESSEL = { top: 9, bottom: 98, path: 'M9 5H63L58 91.5Q57.4 99.5 49.5 99.5H22.5Q14.6 99.5 14 91.5Z' };

/**
 * Liquid Hydration Vessel. The glass fills on a spring, a drop falls in and the surface sloshes on every pour.
 * Writes are optimistic and queue offline; a failed write drains back out and says so.
 */
export function HydrationBar({ date, hydration, large = false }: { date: string; hydration: ApiState<HydrationDay>; large?: boolean }) {
  const toast = useToast();
  const vesselRef = useRef<HTMLDivElement>(null);
  const clipId = useId();
  const [electrolyte, setElectrolyte] = useState(false);
  const [pendingMl, setPendingMl] = useState(0);
  const [queuedMl, setQueuedMl] = useState(0);
  const [pour, setPour] = useState(0);
  const [sloshing, setSloshing] = useState(false);
  const day = hydration.data;
  const total = day ? day.total_ml + pendingMl + queuedMl : null;
  const goal = day?.target_ml ?? null;
  const denom = goal ?? REFERENCE_ML;
  const level = total !== null ? Math.min(1, total / denom) : 0;
  const electrolyteCount = day?.entries.filter((e) => e.kind === 'electrolyte').length ?? 0;
  const span = VESSEL.bottom - VESSEL.top;
  const surfaceY = VESSEL.bottom - level * span;

  useEffect(() => {
    if (pour === 0) return;
    setSloshing(true);
    const t = window.setTimeout(() => setSloshing(false), 1150);
    return () => window.clearTimeout(t);
  }, [pour]);

  const add = async (ml: number) => {
    const before = total ?? 0;
    setPendingMl((p) => p + ml);
    setPour((n) => n + 1);
    try {
      const res = await api.hydration.add(date, ml, electrolyte ? 'electrolyte' : 'water');
      if (isQueued(res)) {
        setQueuedMl((q) => q + ml);
        toast.push({ title: `+${ml} ml saved on this device`, detail: 'Will sync when you reconnect', tone: 'attn' });
      } else {
        hydration.setData((prev) => (prev ? { ...prev, total_ml: prev.total_ml + ml } : prev));
        notifyDataChanged();
      }
      if (goal !== null && before < goal && before + ml >= goal) celebrateFrom(vesselRef.current, { tone: 'cobalt', label: 'Hydration target reached' });
    } catch (error) {
      toast.fail("Water wasn't logged", error);
    } finally {
      setPendingMl((p) => Math.max(0, p - ml));
    }
  };

  return (
    <div className="flex items-stretch gap-4">
      <div ref={vesselRef} className={cx('relative shrink-0', large ? 'w-[92px]' : 'w-[72px]')} role="img" aria-label={total !== null ? `${fmt(total)} millilitres of water${goal !== null ? ` of ${fmt(goal)}` : ''}` : 'Hydration unknown'}>
        <svg viewBox="0 0 72 104" className="block w-full overflow-visible">
          <defs>
            <clipPath id={clipId}>
              <path d={VESSEL.path} />
            </clipPath>
          </defs>
          <path d={VESSEL.path} fill="var(--surface)" />
          <g clipPath={`url(#${clipId})`}>
            <g className="vessel-slosh" data-slosh={sloshing}>
              <g className="vessel-liquid" style={{ transform: `translateY(${surfaceY}px)` }}>
                <g className="wave-slow" style={{ transformBox: 'view-box' }}>
                  <path d="M-72 0q9-4.4 18 0t18 0 18 0 18 0 18 0 18 0 18 0 18 0 18 0 18 0V130H-72Z" fill="var(--cobalt)" opacity={0.42} transform="translate(9 -1.5)" />
                </g>
                <g className="wave" style={{ transformBox: 'view-box' }}>
                  <path d="M-72 0q9 3.6 18 0t18 0 18 0 18 0 18 0 18 0 18 0 18 0 18 0 18 0V130H-72Z" fill="var(--cobalt)" opacity={0.88} />
                </g>
              </g>
              {level > 0.08
                ? [20, 36, 50].map((x, i) => <circle key={x} className="vessel-bubble" cx={x} cy={VESSEL.bottom - 5} r={1.3 + (i % 2) * 0.5} fill="var(--bg)" opacity={0} style={{ animationDelay: `${i * 0.9}s` }} />)
                : null}
            </g>
            {pour > 0 ? <ellipse key={pour} className="vessel-drop" cx={36} cy={0} rx={2.6} ry={3.8} fill="var(--cobalt)" style={{ ['--fall' as string]: `${Math.max(12, surfaceY)}px` }} /> : null}
          </g>
          {/* glass */}
          <path d={VESSEL.path} fill="none" stroke="var(--line-strong)" strokeWidth={1.6} strokeLinejoin="round" />
          <path d="M17 12 20.4 84" stroke="var(--bg)" strokeWidth={2.4} strokeLinecap="round" opacity={0.5} />
          {[0.25, 0.5, 0.75].map((f) => {
            const y = VESSEL.bottom - f * span;
            const edge = 63 - (5 * (y - 5)) / 86.5;
            return <path key={f} d={`M${(edge - 6.5).toFixed(1)} ${y.toFixed(1)}h4.5`} stroke="var(--ink-3)" strokeWidth={1} strokeLinecap="round" opacity={0.7} />;
          })}
          {goal !== null ? <path d={`M7 ${VESSEL.top}h58`} stroke="var(--cobalt)" strokeWidth={1.2} strokeDasharray="2 3" /> : null}
        </svg>
      </div>
      <div className="min-w-0 flex-1 self-center">
        <div className="flex items-baseline justify-between gap-2">
          <p className="eyebrow flex items-center gap-1.5">
            <IconDrop size={14} /> Hydration
          </p>
          {queuedMl > 0 ? <QueuedChip /> : null}
        </div>
        <p className="mt-1 text-[22px] font-medium leading-none tracking-[-0.03em] text-ink">
          {hydration.error && !day ? <Num value={null} unknownTip="Hydration could not be loaded" /> : <Num value={total} unit="ml" unknownTip="Loading" />}
          <span className="ml-2 text-[12px] font-normal tracking-normal text-ink-3">
            {goal !== null ? (
              <>
                of <span className="num">{fmt(goal)}</span> ml
              </>
            ) : (
              <span data-tip="No hydration target is set. The glass is drawn against a 2,500 ml reference, not a goal." tabIndex={0} className="border-b border-dotted border-ink-3">
                glass = 2.5 L reference
              </span>
            )}
          </span>
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {[250, 500, 750].map((ml) => (
            <button key={ml} type="button" className="pill num !border-line-strong" disabled={!day && !hydration.error ? hydration.initial : false} onClick={() => void add(ml)}>
              +{ml}ml
            </button>
          ))}
          <button
            type="button"
            className={cx('pill', electrolyte && '!border-cobalt !text-cobalt')}
            aria-pressed={electrolyte}
            onClick={() => setElectrolyte((v) => !v)}
            title="Mark the next drink as an electrolyte drink"
          >
            <IconElectrolyte size={14} /> Electrolytes{electrolyteCount > 0 ? <span className="num">· {electrolyteCount}</span> : null}
          </button>
        </div>
      </div>
    </div>
  );
}

export function FuelActions({ onBulkAdd, onRepeat, repeating }: { onBulkAdd: () => void; onRepeat: () => void; repeating: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn btn-primary" onClick={onBulkAdd}>
        <Layers size={15} /> Bulk Add
      </button>
      <button type="button" className="btn" onClick={onRepeat} disabled={repeating}>
        {repeating ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />} Repeat Yesterday
      </button>
    </div>
  );
}
