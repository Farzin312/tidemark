'use client';

import { ArrowRight, Check, Layers, Loader2, Plus, Repeat, ScanLine } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { MealEntryDto, MealSlot } from '@cadence/contracts';
import { api, notifyDataChanged } from '../../../lib/client/api';
import { useDayRoute } from '../../../lib/client/calendar';
import { addDays, fmt, fmtDate, SLOT_LABEL, slotForHour } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { mealsFromEntries } from '../../../lib/client/repeat';
import { playSound } from '../../../lib/client/sound';
import { energyValue, useSharedSettings, useUnits } from '../../../lib/client/units';
import { TideMascot } from '../../../components/mascot/TideMascot';
import { AddFoodSheet } from '../../../components/nutrition/AddFoodSheet';
import { AliasManager } from '../../../components/nutrition/AliasManager';
import { BarcodeModal, type ScanTab } from '../../../components/nutrition/BarcodeModal';
import { BulkStudio } from '../../../components/nutrition/BulkStudio';
import { CustomFoodsManager } from '../../../components/nutrition/CustomFoodsManager';
import { MealCard } from '../../../components/nutrition/MealCard';
import { MicroPanel } from '../../../components/nutrition/MicroPanel';
import { RecipeLibrary } from '../../../components/nutrition/RecipeBuilder';
import { DateStepper } from '../../../components/today/DateStepper';
import { HydrationBar } from '../../../components/today/FuelDial';
import { IconFuelFlame, IconNutritionist, MealSlotIcon } from '../../../components/ui/CadenceIcons';
import { celebrateOnce } from '../../../components/ui/Celebrate';
import { Num, TotalNum, totalsState, type CoreCode } from '../../../components/ui/Num';
import { cx, EmptyState, LoadError, Meter, PageHeader, SectionHead, Segmented, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';
import { useToast } from '../../../components/ui/Toast';

const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other'] as const;
/** The slots always offered for a new entry; the others appear once something is logged in them. */
const QUICK_SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack'];
type Completeness = 'complete' | 'partial' | 'skipped';
/** The three directed views of Nutrition. One is open at a time. */
type NutritionView = 'log' | 'targets' | 'recipes';
const VIEWS: readonly NutritionView[] = ['log', 'targets', 'recipes'];

const COMPLETENESS: { value: Completeness; label: string; tip: string }[] = [
  { value: 'complete', label: 'Complete', tip: 'Everything eaten is logged' },
  { value: 'partial', label: 'Partial', tip: 'Some meals missing: totals are lower bounds' },
  { value: 'skipped', label: 'Skipped', tip: 'Exclude this day from energy tracking' },
];

const COMPLETENESS_CHIP: Record<Completeness, { label: string; tone: string }> = {
  complete: { label: 'Diary complete', tone: 'chip-ok' },
  partial: { label: 'Partial log', tone: 'chip-attn' },
  skipped: { label: 'Day skipped', tone: 'chip-coral' },
};

const MACROS: {
  code: CoreCode;
  label: string;
  unit: string;
  meterTone: 'accent' | 'coral' | 'gold' | 'ink';
  swatch: string;
  inkTone: string;
}[] = [
  { code: 'protein_g', label: 'Protein', unit: 'g', meterTone: 'accent', swatch: 'bg-accent', inkTone: 'text-accent-ink' },
  { code: 'carbohydrate_g', label: 'Carbs', unit: 'g', meterTone: 'coral', swatch: 'bg-coral', inkTone: 'text-coral-ink' },
  { code: 'fat_g', label: 'Fat', unit: 'g', meterTone: 'gold', swatch: 'bg-gold', inkTone: 'text-gold-ink' },
  { code: 'fiber_g', label: 'Fiber', unit: 'g', meterTone: 'ink', swatch: 'bg-ink-2', inkTone: 'text-ink-2' },
];

const TARGET_ROWS: { code: CoreCode; label: string; unit: string; meterTone: 'accent' | 'coral' | 'gold' | 'ink'; swatch: string; inkTone: string }[] = [
  { code: 'energy_kcal', label: 'Energy', unit: 'kcal', meterTone: 'accent', swatch: 'bg-accent', inkTone: 'text-accent-ink' },
  ...MACROS.map((m) => ({ code: m.code, label: m.label, unit: m.unit, meterTone: m.meterTone, swatch: m.swatch, inkTone: m.inkTone })),
];

function mealSlotNow() {
  const now = new Date();
  return slotForHour(now.getHours() + now.getMinutes() / 60);
}

export default function NutritionPage() {
  const { date, today, setDate, markersByDate, onMonthChange } = useDayRoute();
  const units = useUnits();
  const mascotOn = useSharedSettings()?.data?.preferences['ui.mascot_enabled'] !== false;
  const [bulk, setBulk] = useState(false);
  const [scan, setScan] = useState<{ tab: ScanTab; slot?: MealSlot } | null>(null);
  const [adding, setAdding] = useState<MealSlot | null>(null);
  const [savingState, setSavingState] = useState<Completeness | null>(null);
  const [tab, setTab] = useState<NutritionView>('log');
  const [repeating, setRepeating] = useState<MealSlot | null>(null);
  const [typeMeal, setTypeMeal] = useState(false);
  const toast = useToast();

  // Deep links: /nutrition?date=YYYY-MM-DD&bulk=1 · &scan=1 · &view=recipes (read in an effect so the route
  // stays statically renderable). `date` itself is owned by `useDayRoute`.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('bulk') === '1') setBulk(true);
    else if (params.get('add') === '1') setAdding(mealSlotNow());
    else if (params.get('scan') === '1') setScan({ tab: 'meal' });
    const view = params.get('view');
    if (view && (VIEWS as readonly string[]).includes(view)) setTab(view as NutritionView);
  }, []);

  const day = useApi(date ? `nutrition:${date}` : null, (s) => api.nutrition.day(date ?? '', s));
  const hydration = useApi(date ? `hydration:${date}` : null, (s) => api.hydration.get(date ?? '', s));
  const view = day.data && day.data.date === date ? day.data : null;
  // "Repeat yesterday" is offered on today only, and only as an explicit tap — never auto-logged.
  const yesterdayDate = date && today && date === today ? addDays(today, -1) : null;
  const yesterday = useApi(yesterdayDate ? `nutrition:${yesterdayDate}` : null, (s) => api.nutrition.day(yesterdayDate ?? '', s));
  // Shortcuts, fetched once here so every MealCard can offer "update the shortcut's default" without its own request.
  const aliases = useApi('foods:aliases', (s) => api.foods.aliases.list(s));

  // Track previous totals on today so crossing Protein or Fuel targets after a meal triggers `celebrateOnce` cleanly.
  const prevTotalsRef = useRef<{ date: string; protein: number; energy: number } | null>(null);
  const energyState = totalsState(view?.totals, 'energy_kcal');
  const proteinState = totalsState(view?.totals, 'protein_g');
  const energyTarget = view?.targets?.energy_kcal ?? null;
  const proteinTarget = view?.targets?.protein_g ?? null;

  useEffect(() => {
    if (!view || !date || !today || date !== today) return;
    const currProtein = proteinState.value ?? 0;
    const currEnergy = energyState.value ?? 0;
    const prev = prevTotalsRef.current;
    if (prev && prev.date === date) {
      if (proteinTarget !== null && proteinTarget > 0 && prev.protein < proteinTarget && currProtein >= proteinTarget) {
        celebrateOnce(`nutrition.protein.${date}`, {
          tone: 'goal',
          label: 'Protein target closed!',
          detail: `${fmt(currProtein, 0)} g of ${fmt(proteinTarget, 0)} g today`,
        });
      } else if (
        energyTarget !== null &&
        energyTarget > 0 &&
        prev.energy < energyTarget * 0.95 &&
        currEnergy >= energyTarget * 0.95 &&
        currEnergy <= energyTarget * 1.15
      ) {
        const displayEnergy = energyValue(currEnergy, units) ?? currEnergy;
        celebrateOnce(`nutrition.fuel.${date}`, {
          tone: 'goal',
          label: 'Fuel target closed!',
          detail: `${fmt(displayEnergy, 0)} ${units.energy_unit} logged today`,
        });
      }
    }
    prevTotalsRef.current = { date, protein: currProtein, energy: currEnergy };
  }, [view, date, today, proteinState.value, energyState.value, proteinTarget, energyTarget, units]);

  if (!date || !today) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="mt-4 h-12 w-1/2" />
        <Skeleton className="mt-6 h-48 w-full !rounded-2xl" />
        <Skeleton className="mt-5 h-40 w-full !rounded-2xl" />
      </div>
    );
  }

  const setCompleteness = async (value: Completeness) => {
    setSavingState(value);
    try {
      await api.nutrition.setDay(date, value);
      day.setData((prev) => (prev ? { ...prev, logging_completeness: value, diary_day_source: 'user' } : prev));
      playSound('tap');
      notifyDataChanged();
    } catch (error) {
      toast.fail("Day status wasn't changed", error);
    } finally {
      setSavingState(null);
    }
  };

  const active = (view?.entries ?? []).filter((e) => e.status === 'active');
  const bySlot = new Map<string, MealEntryDto[]>();
  for (const e of active) bySlot.set(e.meal_slot, [...(bySlot.get(e.meal_slot) ?? []), e]);
  const filled = SLOT_ORDER.filter((s) => bySlot.has(s));
  const empty = QUICK_SLOTS.filter((s) => !bySlot.has(s));
  const completeness = view && view.logging_completeness !== 'unlogged' ? view.logging_completeness : null;
  const nowSlot = mealSlotNow();
  const energyLeft = energyTarget !== null && energyState.value !== null ? energyTarget - energyState.value : null;
  const energyOver = energyLeft !== null && energyLeft < 0;
  const energyPct = energyTarget && energyState.value !== null ? Math.round((energyState.value / energyTarget) * 100) : null;
  const energyEst = view?.totals.estimated_totals?.energy_kcal ?? null;
  const energyKnown = view?.totals.energy_kcal ?? null;
  const displayEnergyTarget = energyValue(energyTarget, units);
  const displayEnergyLeft = energyValue(energyLeft, units);
  const displayEnergyEst = energyValue(energyEst, units);
  const displayEnergyKnown = energyValue(energyKnown, units);
  const yesterdayEntries =
    yesterdayDate && yesterday.data && yesterday.data.date === yesterdayDate
      ? yesterday.data.entries.filter((e) => e.status === 'active' && e.items.length > 0)
      : [];
  const repeatable = view ? empty.filter((slot) => yesterdayEntries.some((e) => e.meal_slot === slot)) : [];

  const repeatYesterday = async (slot: MealSlot) => {
    if (!yesterdayDate) return;
    const meals = mealsFromEntries(yesterdayEntries, today, slot);
    if (meals.length === 0) return;
    setRepeating(slot);
    try {
      const res = await api.meals.bulk(meals);
      playSound('log');
      notifyDataChanged();
      const items = meals.reduce((n, m) => n + m.items.length, 0);
      toast.push({
        title: `${SLOT_LABEL[slot]} repeated from yesterday`,
        detail: `${items} item${items === 1 ? '' : 's'} · fresh nutrient snapshot`,
        tone: res.unresolved.length > 0 ? 'attn' : 'ok',
        undo: res.undo,
      });
    } catch (error) {
      toast.fail("Yesterday's meal wasn't repeated", error);
    } finally {
      setRepeating(null);
    }
  };

  // Slot energy summary for the companion rail.
  const slotTotals = QUICK_SLOTS.map((slot) => {
    const entries = bySlot.get(slot) ?? [];
    const states = entries.map((e) => totalsState(e.totals, 'energy_kcal'));
    const unknown = states.filter((st) => st.value === null).length;
    const kcal = states.reduce((sum, st) => sum + (st.value ?? 0), 0);
    return {
      slot,
      count: entries.length,
      kcal: entries.length === 0 ? null : kcal === 0 && unknown > 0 ? null : kcal,
      estimated: states.some((st) => st.estimated),
      unknown,
    };
  });
  const slotDenom = Math.max(energyTarget ?? 0, energyState.value ?? 0, 1);

  return (
    <div className="@container/nutrition">
      <PageHeader
        eyebrow={fmtDate(date, { year: date !== today })}
        title="Nutrition"
        lede="Daily fuel, macros, personal food search, recipes and shortcuts."
        actions={<DateStepper date={date} today={today} onChange={setDate} markersByDate={markersByDate} onMonthChange={onMonthChange} maxDate={null} />}
      />

      <ViewTabs
        label="Nutrition views"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'log', label: 'Diary', badge: view ? active.length : undefined },
          { value: 'targets', label: 'Targets & Micros' },
          { value: 'recipes', label: 'Recipes & Foods' },
        ]}
      />

      {tab === 'log' ? (
        <div role="tabpanel" aria-label="Diary" className="animate-enter space-y-6 pb-4 pt-5">
          {/* ── Frameless Fuel & Macro Horizon (open on canvas — zero card-in-card nesting) */}
          <section aria-label="Fuel and macros">
            {day.error && !view ? (
              <LoadError error={day.error} what="this day's diary" onRetry={day.reload} />
            ) : (
              <div>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="eyebrow flex items-center gap-1.5 !text-ink-2">
                        <IconFuelFlame size={15} tone={energyOver ? 'coral' : 'accent'} />
                        Daily fuel
                      </span>
                      {completeness ? (
                        <button
                          type="button"
                          onClick={() => setTab('targets')}
                          className="-my-2 inline-flex min-h-11 items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:my-0 sm:min-h-0"
                          title="Manage day completeness under Targets & Micros"
                        >
                          <span className={cx('chip', COMPLETENESS_CHIP[completeness].tone)}>
                            {completeness === 'complete' ? <Check size={11} aria-hidden /> : null}
                            {COMPLETENESS_CHIP[completeness].label}
                          </span>
                        </button>
                      ) : view ? (
                        <button type="button" onClick={() => void setCompleteness('complete')} disabled={savingState !== null} className="group link-target" title="Mark this day complete">
                          <span className="chip h-7 px-2.5 text-[11.5px] group-hover:border-ink-3 group-hover:text-ink">Mark complete</span>
                        </button>
                      ) : null}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <div className="text-[44px] leading-[0.95] text-ink sm:text-[52px]">
                        {view ? <TotalNum totals={view.totals} code="energy_kcal" decimals={0} className="kin" /> : <Skeleton className="inline-block h-11 w-28" />}
                      </div>
                      <span className="text-[13.5px] font-medium text-ink-3">
                        of <Num value={displayEnergyTarget} unit={units.energy_unit} unknownTip="No target" />
                      </span>
                      {displayEnergyLeft !== null ? (
                        <span className={cx('chip num', energyOver ? 'chip-coral' : 'chip-accent')}>
                          {Math.abs(Math.round(displayEnergyLeft)).toLocaleString('en-US')} {units.energy_unit} {energyOver ? 'over' : 'left'}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" className="btn btn-primary min-h-[44px] sm:min-h-[40px]" onClick={() => setAdding(nowSlot)}>
                      <Plus size={15} aria-hidden /> Add food
                    </button>
                  </div>
                </div>

                {/* Energy progress meter */}
                <div className="mt-3.5">
                  <Meter value={energyState.value} max={energyTarget} tone={energyOver ? 'coral' : 'accent'} height={8} label="Energy toward target" />
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-3">
                    <span>
                      {displayEnergyEst !== null && displayEnergyEst > 0 && displayEnergyKnown !== null && displayEnergyKnown > 0 ? (
                        <>
                          <span className="num text-ink-2">{fmt(displayEnergyKnown, 0)}</span> verified + <span className="num text-ink-2">~{fmt(displayEnergyEst, 0)}</span> est.
                        </>
                      ) : energyPct !== null ? (
                        <span className="num">{energyPct}% of daily fuel target</span>
                      ) : (
                        'Set a daily target under Goals to track remaining fuel'
                      )}
                    </span>
                    {view && view.diary_coverage != null ? (
                      <span className="num">
                        Coverage <Num value={view.diary_coverage * 100} unit="%" estimated why="Estimated share of intake logged" />
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Open Cobalt / Tangerine / Gold / Ocean Sky Macro Strip */}
                <dl className="mt-5 grid grid-cols-2 gap-x-5 gap-y-4 border-t border-line pt-4 sm:grid-cols-4 sm:gap-x-6">
                  {MACROS.map((m) => {
                    const target = view?.targets?.[m.code] ?? null;
                    const state = totalsState(view?.totals, m.code);
                    const left = target !== null && state.value !== null ? target - state.value : null;
                    const reached = target !== null && state.value !== null && state.value >= target;
                    return (
                      <div key={m.code} className="flex min-w-0 flex-col">
                        <dt className={cx('flex items-center justify-between gap-1.5 text-[11px] font-bold uppercase tracking-[0.1em]', m.inkTone)}>
                          <span className="flex min-w-0 items-center gap-1.5 truncate">
                            <span className={cx('h-[3px] w-3.5 shrink-0 rounded-[1px]', m.swatch)} aria-hidden />
                            <span className="truncate">{m.label}</span>
                          </span>
                          {reached ? <Check size={13} className="shrink-0" aria-label={`${m.label} target reached`} /> : null}
                        </dt>
                        <dd className="mt-2">
                          <div className="flex items-baseline gap-1.5">
                            <span className="truncate text-[24px] font-semibold leading-none tracking-[-0.03em] text-ink sm:text-[26px]">
                              {view ? <TotalNum totals={view.totals} code={m.code} decimals={0} className="num-display" /> : <Skeleton className="inline-block h-6 w-12" />}
                            </span>
                            <span className="truncate text-[12px] text-ink-3">
                              / <Num value={target} unit={m.unit} unknownTip="No target" />
                            </span>
                          </div>
                          <div className="mt-2">
                            <Meter value={state.value} max={target} tone={m.meterTone} height={5} label={`${m.label} toward target`} />
                          </div>
                          {left !== null ? (
                            <p className={cx('mt-1.5 truncate text-[12px] font-medium leading-tight', left < 0 ? 'text-coral-ink' : 'text-ink-2')}>
                              <span className="num">{Math.abs(Math.round(left))}</span>
                              {m.unit} {left < 0 ? 'over' : 'left'}
                            </p>
                          ) : null}
                        </dd>
                      </div>
                    );
                  })}
                </dl>

                {view && view.warnings.length > 0 ? (
                  <ul className="mt-4 flex flex-wrap gap-1.5 border-t border-line pt-3">
                    {view.warnings.map((w, i) => (
                      <li key={i} className="chip chip-attn !h-auto !whitespace-normal !py-1" data-tip={w.code} data-tip-align="left">
                        {w.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
          </section>

          {/* ── Quick logging actions */}
          <div className="flex flex-wrap gap-2 border-y border-line py-3.5">
            <button type="button" className="btn min-h-[44px] shrink-0 sm:min-h-[40px]" onClick={() => setScan({ tab: 'barcode' })}>
              <ScanLine size={15} className="text-accent-ink" aria-hidden /> Scan &amp; Photo
            </button>
            <button type="button" className="btn min-h-[44px] shrink-0 sm:min-h-[40px]" onClick={() => setBulk(true)}>
              <Layers size={15} className="text-coral-ink" aria-hidden /> Bulk add
            </button>
            <button
              type="button"
              className="btn min-h-[44px] shrink-0 sm:min-h-[40px]"
              onClick={() => {
                setTypeMeal(true);
                setAdding(nowSlot);
              }}
            >
              <IconNutritionist size={17} tone="accent" /> Type / speak meal
            </button>
          </div>

          {/* ── Balanced Desktop 2-column grid / crisp single-column Mobile flow */}
          <div className="grid grid-cols-1 gap-8 @3xl/nutrition:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] @3xl/nutrition:items-start">
            {/* Primary column: logged meal slots + collapsed empty slots + repeat yesterday */}
            <section aria-label="Meals" className="min-w-0 space-y-5">
              {view ? (
                <>
                  {filled.map((slot) => {
                    const entries = bySlot.get(slot) ?? [];
                    const states = entries.map((e) => totalsState(e.totals, 'energy_kcal'));
                    const unknown = states.filter((st) => st.value === null).length;
                    const kcal = states.reduce((sum, st) => sum + (st.value ?? 0), 0);
                    const slotEstimated = states.some((st) => st.estimated);
                    return (
                      <section key={slot} aria-label={SLOT_LABEL[slot]} className="space-y-3">
                        <div className="flex min-h-[44px] items-center justify-between gap-3 border-b border-line pb-2">
                          <h3 className="flex min-w-0 items-center gap-2.5 text-[15.5px] font-semibold tracking-[-0.015em] text-ink">
                            <MealSlotIcon slot={slot} size={20} tone="accent" active />
                            <span className="truncate">{SLOT_LABEL[slot]}</span>
                          </h3>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className="text-[13px] font-semibold text-ink-2">
                              <Num
                                value={kcal === 0 && unknown > 0 ? null : energyValue(kcal, units)}
                                unit={units.energy_unit}
                                estimated={slotEstimated}
                                why={slotEstimated ? 'Includes estimated values (not lab-verified)' : undefined}
                                partial={unknown > 0 ? { known: entries.length - unknown, total: entries.length } : null}
                                unknownTip="Energy not reported"
                              />
                            </span>
                            <button
                              type="button"
                              className="btn btn-quiet btn-sm min-h-[44px] px-3 sm:min-h-[32px] sm:px-2.5"
                              onClick={() => setAdding(slot === 'other' ? nowSlot : slot)}
                              aria-label={`Add to ${SLOT_LABEL[slot]}`}
                            >
                              <Plus size={13} aria-hidden /> Add
                            </button>
                          </span>
                        </div>
                        <div className="space-y-3">
                          {entries.map((e) => (
                            <MealCard key={e.id} entry={e} date={date} today={today} aliases={aliases.data} />
                          ))}
                        </div>
                      </section>
                    );
                  })}

                  {empty.length > 0 ? (
                    <div className="flex min-h-[52px] flex-wrap items-center gap-2 border-y border-line py-2.5" role="group" aria-label="Add to an empty meal">
                      <span className="eyebrow shrink-0 pr-1">Quick add</span>
                      {empty.map((slot) => (
                        <button key={slot} type="button" onClick={() => setAdding(slot)} className="pill min-h-[44px] shrink-0 px-3 sm:min-h-[34px]">
                          <MealSlotIcon slot={slot} size={15} tone="accent" />
                          {SLOT_LABEL[slot]}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {repeatable.length > 0 ? (
                    <div className="flex min-h-[52px] flex-wrap items-center gap-2 border-b border-line pb-3" role="group" aria-label="Repeat a meal from yesterday">
                      <span className="eyebrow flex shrink-0 items-center gap-1.5 pr-1">
                        <Repeat size={12} className="text-accent-ink" aria-hidden /> Repeat yesterday
                      </span>
                      {repeatable.map((slot) => {
                        const source = yesterdayEntries.filter((e) => e.meal_slot === slot);
                        const items = source.reduce((n, e) => n + e.items.length, 0);
                        const st = source.map((e) => totalsState(e.totals, 'energy_kcal'));
                        const kcal = st.every((x) => x.value === null) ? null : st.reduce((n, x) => n + (x.value ?? 0), 0);
                        return (
                          <button
                            key={slot}
                            type="button"
                            disabled={repeating !== null}
                            onClick={() => void repeatYesterday(slot)}
                            aria-label={`Repeat yesterday's ${SLOT_LABEL[slot]}: ${items} item${items === 1 ? '' : 's'}`}
                            className="pill min-h-[44px] shrink-0 px-3 disabled:opacity-60 sm:min-h-[34px]"
                          >
                            {repeating === slot ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <MealSlotIcon slot={slot} size={15} tone="coral" />}
                            <span>{SLOT_LABEL[slot]}</span>
                            <span className="text-[12px] font-normal text-ink-3">
                              <Num value={energyValue(kcal, units)} unit={units.energy_unit} estimated={st.some((x) => x.estimated)} unknownTip="Energy not reported" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {filled.length === 0 ? (
                    <EmptyState
                      art={mascotOn ? <TideMascot stage="steady" mood="fueling" size={92} ariaLabel="Tide, your training companion, fueling up" /> : undefined}
                      title={`Nothing logged ${date === today ? 'yet' : 'on this day'}`}
                      action={
                        <button type="button" className="btn btn-primary min-h-[44px] sm:min-h-[36px]" onClick={() => setAdding(nowSlot)}>
                          <Plus size={15} aria-hidden /> Log {(SLOT_LABEL[nowSlot] ?? 'meal').toLowerCase()}
                        </button>
                      }
                    >
                      Search your personal history, scan a barcode or plate, or pick a meal slot above.
                    </EmptyState>
                  ) : null}
                </>
              ) : day.error ? (
                <EmptyState
                  art={mascotOn ? <TideMascot stage="steady" mood="fueling" size={92} ariaLabel="Tide, your training companion, fueling up" /> : undefined}
                  title="Diary unavailable"
                  action={
                    <button type="button" className="btn btn-sm min-h-[44px] sm:min-h-[32px]" onClick={day.reload}>
                      Retry
                    </button>
                  }
                />
              ) : (
                <SkeletonRows rows={3} />
              )}
            </section>

            {/* Companion rail: Water + frameless Meal Split & Day Status bands */}
            <aside aria-label="Hydration and day summary" className="min-w-0 space-y-5">
              <div className="max-sm:[&_.pill]:min-h-11">
                <HydrationBar key={date} date={date} hydration={hydration} />
              </div>

              {view ? (
                <>
                  <section aria-label="Meal split" className="band !pb-0">
                    <div className="mb-3 flex items-baseline justify-between gap-2">
                      <h2 className="eyebrow !text-ink-2">Meal split</h2>
                      <button type="button" className="link-target items-center gap-1 text-[12.5px] font-semibold text-accent-ink hover:text-ink" onClick={() => setTab('targets')}>
                        Micros <ArrowRight size={13} aria-hidden />
                      </button>
                    </div>
                    <ul className="space-y-3">
                      {slotTotals.map((s) => (
                        <li key={s.slot} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[13px]">
                            <span className="flex min-w-0 items-center gap-2 font-semibold text-ink-2">
                              <MealSlotIcon slot={s.slot} size={15} tone={s.count > 0 ? 'accent' : 'ink'} />
                              <span className="truncate">{SLOT_LABEL[s.slot]}</span>
                            </span>
                            <span className="shrink-0 font-semibold text-ink">
                              {s.count > 0 ? (
                                <Num
                                  value={energyValue(s.kcal, units)}
                                  unit={units.energy_unit}
                                  estimated={s.estimated}
                                  partial={s.unknown > 0 ? { known: s.count - s.unknown, total: s.count } : null}
                                  unknownTip="Energy not reported"
                                />
                              ) : (
                                <span className="num font-normal text-ink-3">—</span>
                              )}
                            </span>
                          </div>
                          <Meter value={s.kcal ?? 0} max={slotDenom} tone={s.count > 0 ? 'accent' : 'muted'} height={5} label={`${SLOT_LABEL[s.slot]} share of daily fuel`} />
                        </li>
                      ))}
                    </ul>
                  </section>

                  <section aria-label="Day status" className="band !pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="eyebrow">Day status</p>
                      {savingState ? <span className="text-[12px] text-ink-3">Saving…</span> : null}
                    </div>
                    <div className="mt-2.5">
                      <Segmented label="Logging completeness" value={completeness} onChange={(v) => void setCompleteness(v)} options={COMPLETENESS} tone="accent" size="sm" />
                    </div>
                  </section>
                </>
              ) : null}
            </aside>
          </div>
        </div>
      ) : null}

      {tab === 'targets' ? (
        <div role="tabpanel" aria-label="Targets & Micros" className="animate-enter space-y-6 pb-4 pt-5">
          {view ? (
            <>
              <div className="grid grid-cols-1 gap-8 @3xl/nutrition:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] @3xl/nutrition:items-start">
                <section aria-label="Today against target" className="min-w-0">
                  <SectionHead
                    title="Today against target"
                    aside={
                      <Link href="/goals" className="link-target text-[12.5px] font-semibold text-accent-ink transition-colors hover:text-ink">
                        {view.targets ? 'Adjust targets' : 'Set targets'} <ArrowRight size={13} aria-hidden />
                      </Link>
                    }
                  />
                  <dl className="divide-y divide-line border-y border-line">
                    {TARGET_ROWS.map((row) => {
                      const target = view.targets?.[row.code] ?? null;
                      const state = totalsState(view.totals, row.code);
                      const rawLeft = target !== null && state.value !== null ? target - state.value : null;
                      const isEnergyRow = row.code === 'energy_kcal';
                      const displayTarget = isEnergyRow ? energyValue(target, units) : target;
                      const left = isEnergyRow ? energyValue(rawLeft, units) : rawLeft;
                      const displayUnit = isEnergyRow ? units.energy_unit : row.unit;
                      return (
                        <div key={row.code} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3.5 @2xl/nutrition:grid-cols-[120px_minmax(0,1fr)_auto]">
                          <dt className="flex items-center gap-2 text-[13.5px] font-semibold text-ink">
                            <span className={cx('h-[3px] w-3.5 shrink-0 rounded-[1px]', row.swatch)} aria-hidden />
                            <span>{row.label}</span>
                          </dt>
                          <dd className="col-span-2 row-start-2 @2xl/nutrition:col-span-1 @2xl/nutrition:row-start-auto">
                            <Meter value={state.value} max={target} tone={row.meterTone} height={6} label={`${row.label} toward target`} />
                          </dd>
                          <dd className="text-right text-[13px] text-ink-2">
                            <span className="font-semibold text-ink">
                              <TotalNum totals={view.totals} code={row.code} decimals={0} />
                            </span>{' '}
                            / <Num value={displayTarget} unit={displayUnit} unknownTip="No target" />
                            {left !== null ? (
                              <span className={cx('ml-2 text-[12px] font-medium', left < 0 ? 'text-coral-ink' : 'text-ink-3')}>
                                <span className="num">{Math.abs(Math.round(left)).toLocaleString('en-US')}</span> {left < 0 ? 'over' : 'left'}
                              </span>
                            ) : null}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                  {!view.targets ? <p className="mt-3 text-[12.5px] text-ink-3">No nutrition target is active, so nothing here is measured against one.</p> : null}
                </section>

                <section aria-label="Day status" className="min-w-0 border-t border-line pt-5 @3xl/nutrition:border-l @3xl/nutrition:border-t-0 @3xl/nutrition:pl-6 @3xl/nutrition:pt-0">
                  <SectionHead title="Day status" />
                  <p className="text-[13px] text-ink-3">
                    {savingState ? (
                      'Saving…'
                    ) : (
                      <>
                        Estimated coverage:{' '}
                        <span className="font-semibold text-ink">
                          <Num value={view.diary_coverage == null ? null : view.diary_coverage * 100} unit="%" estimated why="Estimated share of intake logged" unknownTip="Coverage unknown" />
                        </span>
                      </>
                    )}
                  </p>
                  <div className="mt-3">
                    <Segmented label="Logging completeness" value={completeness} onChange={(v) => void setCompleteness(v)} options={COMPLETENESS} tone="accent" size="sm" />
                  </div>
                  <p className="mt-3 text-[12.5px] leading-snug text-ink-3">
                    Mark a day <span className="font-medium text-ink-2">Complete</span> when all meals are logged so adaptive TDEE uses it cleanly.
                  </p>
                </section>
              </div>

              <section aria-label="Micronutrient coverage" className="band">
                <SectionHead title="Micronutrient coverage" />
                <MicroPanel day={view} />
              </section>
            </>
          ) : day.error ? (
            <LoadError error={day.error} what="this day's targets" onRetry={day.reload} compact />
          ) : (
            <SkeletonRows rows={5} />
          )}
        </div>
      ) : null}

      {tab === 'recipes' ? (
        <div role="tabpanel" aria-label="Recipes & Foods" className="animate-enter space-y-6 pb-4 pt-5">
          <section aria-label="Recipes">
            <SectionHead title="Recipes" />
            <RecipeLibrary date={date} slot={nowSlot} />
          </section>
          <div className="band grid grid-cols-1 gap-8 @3xl/nutrition:grid-cols-2 @3xl/nutrition:items-start">
            <section aria-label="Food shortcuts" className="min-w-0">
              <SectionHead title="Shortcuts" />
              <AliasManager />
            </section>
            <section aria-label="Custom and estimated foods" className="min-w-0 border-t border-line pt-6 @3xl/nutrition:border-l @3xl/nutrition:border-t-0 @3xl/nutrition:pl-8 @3xl/nutrition:pt-0">
              <SectionHead title="Custom & estimated foods" />
              <CustomFoodsManager />
            </section>
          </div>
        </div>
      ) : null}

      <BulkStudio open={bulk} onClose={() => setBulk(false)} date={date} />
      <AddFoodSheet
        open={adding !== null}
        initialTab={typeMeal ? 'quick' : 'recent'}
        onClose={() => {
          setAdding(null);
          setTypeMeal(false);
        }}
        date={date}
        slot={adding ?? nowSlot}
        onScan={(scanTab, slot) => {
          setAdding(null);
          setTypeMeal(false);
          setScan({ tab: scanTab, slot });
        }}
      />
      <BarcodeModal open={scan !== null} onClose={() => setScan(null)} date={date} slot={scan?.slot} initialTab={scan?.tab ?? 'meal'} />
    </div>
  );
}
