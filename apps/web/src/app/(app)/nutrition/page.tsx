'use client';

import { ArrowRight, Layers, Loader2, Plus, Repeat, ScanLine } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { MealEntryDto, MealSlot } from '@cadence/contracts';
import { api, notifyDataChanged } from '../../../lib/client/api';
import { useDayRoute } from '../../../lib/client/calendar';
import { addDays, fmt, fmtDate, SLOT_LABEL, slotForHour } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { mealsFromEntries } from '../../../lib/client/repeat';
import { energyValue, useUnits } from '../../../lib/client/units';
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
import { IconNutritionist, MealSlotIcon } from '../../../components/ui/CadenceIcons';
import { Num, TotalNum, totalsState, type CoreCode } from '../../../components/ui/Num';
import { cx, EmptyState, LoadError, Meter, PageHeader, Segmented, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';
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
  { value: 'partial', label: 'Partial', tip: 'Some meals missing — totals are lower bounds' },
  { value: 'skipped', label: 'Skipped', tip: 'Exclude this day from energy tracking' },
];

const MACROS: { code: CoreCode; label: string; short: string; unit: string }[] = [
  { code: 'protein_g', label: 'Protein', short: 'Protein', unit: 'g' },
  { code: 'carbohydrate_g', label: 'Carbs', short: 'Carbs', unit: 'g' },
  { code: 'fat_g', label: 'Fat', short: 'Fat', unit: 'g' },
  { code: 'fiber_g', label: 'Fiber', short: 'Fiber', unit: 'g' },
];

const TARGET_ROWS: { code: CoreCode; label: string; unit: string }[] = [{ code: 'energy_kcal', label: 'Energy', unit: 'kcal' }, ...MACROS.map((m) => ({ code: m.code, label: m.label, unit: m.unit }))];

function mealSlotNow() {
  const now = new Date();
  return slotForHour(now.getHours() + now.getMinutes() / 60);
}

export default function NutritionPage() {
  const { date, today, setDate, markersByDate, onMonthChange } = useDayRoute();
  const units = useUnits();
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

  if (!date || !today) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="mt-4 h-12 w-1/2" />
        <Skeleton className="mt-8 h-12 w-full !rounded-2xl" />
        <Skeleton className="mt-5 h-40 w-full" />
      </div>
    );
  }

  const setCompleteness = async (value: Completeness) => {
    setSavingState(value);
    try {
      await api.nutrition.setDay(date, value);
      day.setData((prev) => (prev ? { ...prev, logging_completeness: value, diary_day_source: 'user' } : prev));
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
  const energyTarget = view?.targets?.energy_kcal ?? null;
  const energy = totalsState(view?.totals, 'energy_kcal');
  const energyLeft = energyTarget !== null && energy.value !== null ? energyTarget - energy.value : null;
  const energyEst = view?.totals.estimated_totals?.energy_kcal ?? null;
  const energyKnown = view?.totals.energy_kcal ?? null;
  const displayEnergyTarget = energyValue(energyTarget, units);
  const displayEnergyLeft = energyValue(energyLeft, units);
  const displayEnergyEst = energyValue(energyEst, units);
  const displayEnergyKnown = energyValue(energyKnown, units);
  const yesterdayEntries = yesterdayDate && yesterday.data && yesterday.data.date === yesterdayDate ? yesterday.data.entries.filter((e) => e.status === 'active' && e.items.length > 0) : [];
  const repeatable = view ? empty.filter((slot) => yesterdayEntries.some((e) => e.meal_slot === slot)) : [];

  const repeatYesterday = async (slot: MealSlot) => {
    if (!yesterdayDate) return;
    const meals = mealsFromEntries(yesterdayEntries, today, slot);
    if (meals.length === 0) return;
    setRepeating(slot);
    try {
      const res = await api.meals.bulk(meals);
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

  return (
    <div className="@container/nutrition">
      <PageHeader
        eyebrow={fmtDate(date, { year: date !== today })}
        title="Nutrition"
        lede="Daily log, targets, recipes and shortcuts."
        actions={<DateStepper date={date} today={today} onChange={setDate} markersByDate={markersByDate} onMonthChange={onMonthChange} maxDate={null} />}
      />

      <ViewTabs
        label="Nutrition views"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'log', label: 'Log', badge: view ? active.length : undefined },
          { value: 'targets', label: 'Targets' },
          { value: 'recipes', label: 'Recipes & Shortcuts' },
        ]}
      />

      {tab === 'log' ? (
        <div role="tabpanel" aria-label="Log" className="animate-enter pb-4 pt-5">
          {/* ── Horizon: energy and macros in one compact band, so the meals start on the first screen */}
          <section aria-label="Day totals">
            {day.error && !view ? (
              <LoadError error={day.error} what="this day's diary" onRetry={day.reload} />
            ) : (
              <div className="grid gap-x-8 gap-y-4 @3xl/nutrition:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] @3xl/nutrition:items-end">
                <div className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="eyebrow">Energy</p>
                    {displayEnergyLeft !== null ? (
                      <p className={cx('text-[11.5px] font-medium', displayEnergyLeft < 0 ? 'text-attn' : 'text-ink-3')}>
                        <span className="num">{Math.abs(Math.round(displayEnergyLeft)).toLocaleString('en-US')}</span> {displayEnergyLeft < 0 ? 'over' : 'left'}
                      </p>
                    ) : null}
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <div className="text-[34px] font-medium leading-none tracking-[-0.045em] text-ink @3xl/nutrition:text-[40px]">
                      {view ? <TotalNum totals={view.totals} code="energy_kcal" decimals={0} /> : <Skeleton className="inline-block h-8 w-24" />}
                    </div>
                    <span className="text-[12.5px] text-ink-3">
                      of <Num value={displayEnergyTarget} unit={units.energy_unit} unknownTip="No target" />
                    </span>
                  </div>
                  <div className="mt-2.5">
                    <Meter value={energy.value} max={energyTarget} tone="accent" label="Energy toward target" />
                  </div>
                  {displayEnergyEst !== null && displayEnergyEst > 0 && displayEnergyKnown !== null && displayEnergyKnown > 0 ? (
                    <p className="mt-1.5 text-[11.5px] text-ink-3">
                      <span className="num">{fmt(displayEnergyKnown, 0)}</span> verified + <span className="num">~{fmt(displayEnergyEst, 0)}</span> est.
                    </p>
                  ) : null}
                </div>
                <dl className="grid min-w-0 grid-cols-4 gap-x-2.5 sm:gap-x-4 @3xl/nutrition:gap-x-6">
                  {MACROS.map((m) => {
                    const target = view?.targets?.[m.code] ?? null;
                    const state = totalsState(view?.totals, m.code);
                    const left = target !== null && state.value !== null ? target - state.value : null;
                    return (
                      <div key={m.code} className="flex min-w-0 flex-col">
                        <dt className="eyebrow truncate !text-[10px]">{m.short}</dt>
                        <dd className="mt-auto pt-1">
                          <div className="truncate text-[17px] font-medium leading-none tracking-[-0.03em] text-ink @3xl/nutrition:text-[22px]">
                            {view ? <TotalNum totals={view.totals} code={m.code} decimals={0} /> : <Skeleton className="inline-block h-5 w-10" />}
                          </div>
                          <p className="mb-1.5 mt-1 truncate text-[11px] text-ink-3">
                            of <Num value={target} unit={m.unit} unknownTip="No target" />
                          </p>
                          <Meter value={state.value} max={target} tone="ink" label={`${m.label} toward target`} />
                          {left !== null ? (
                            <p className={cx('mt-1 truncate text-[10.5px] leading-tight', left < 0 ? 'text-attn' : 'text-ink-3')}>
                              <span className="num">{Math.abs(Math.round(left))}</span>
                              {m.unit} {left < 0 ? 'over' : 'left'}
                            </p>
                          ) : null}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            )}

            {view && view.warnings.length > 0 ? (
              <ul className="mt-4 flex flex-wrap gap-1.5">
                {view.warnings.map((w, i) => (
                  <li key={i} className="chip !h-auto !whitespace-normal !py-1" data-tip={w.code} data-tip-align="left">
                    {w.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          {/* ── Meal actions wrap on narrow screens */}
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="btn btn-ink min-h-[44px] shrink-0 sm:min-h-[40px]" onClick={() => setAdding(nowSlot)}>
              <Plus size={15} aria-hidden /> Add food
            </button>
            <button type="button" className="btn min-h-[44px] shrink-0 sm:min-h-[40px]" onClick={() => setScan({ tab: 'meal' })}>
              <ScanLine size={15} aria-hidden /> Scan &amp; Photo
            </button>
            <button type="button" className="btn min-h-[44px] shrink-0 sm:min-h-[40px]" onClick={() => setBulk(true)}>
              <Layers size={15} aria-hidden /> Bulk add
            </button>
            <button type="button" className="btn min-h-[44px] shrink-0 sm:min-h-[40px]" onClick={() => { setTypeMeal(true); setAdding(nowSlot); }}>
              <IconNutritionist size={17} /> Type / speak meal
            </button>
          </div>

          {/* ── Meals: logged slots as sections; every empty slot folds into one quick-add line */}
          <section aria-label="Meals" className="mt-5 border-t border-line">
            {view ? (
              <>
                {filled.map((slot) => {
                  const entries = bySlot.get(slot) ?? [];
                  const states = entries.map((e) => totalsState(e.totals, 'energy_kcal'));
                  const unknown = states.filter((st) => st.value === null).length;
                  const kcal = states.reduce((sum, st) => sum + (st.value ?? 0), 0);
                  const slotEstimated = states.some((st) => st.estimated);
                  return (
                    <section key={slot} aria-label={SLOT_LABEL[slot]} className="border-b border-line">
                      <div className="flex min-h-[52px] items-center justify-between gap-3">
                        <h3 className="flex min-w-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-ink">
                          <MealSlotIcon slot={slot} size={20} tone="terracotta" active />
                          <span className="truncate">{SLOT_LABEL[slot]}</span>
                        </h3>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="text-[13px] text-ink-2">
                            <Num
                              value={kcal === 0 && unknown > 0 ? null : energyValue(kcal, units)}
                              unit={units.energy_unit}
                              estimated={slotEstimated}
                              why={slotEstimated ? 'Includes estimated values — not lab-verified' : undefined}
                              partial={unknown > 0 ? { known: entries.length - unknown, total: entries.length } : null}
                              unknownTip="Energy not reported"
                            />
                          </span>
                          <button type="button" className="btn btn-quiet btn-sm min-h-[44px] px-3 sm:min-h-[32px] sm:px-2.5" onClick={() => setAdding(slot === 'other' ? nowSlot : slot)} aria-label={`Add to ${SLOT_LABEL[slot]}`}>
                            <Plus size={13} aria-hidden /> Add
                          </button>
                        </span>
                      </div>
                      <div className="space-y-2.5 pb-4">
                        {entries.map((e) => (
                          <MealCard key={e.id} entry={e} date={date} today={today} aliases={aliases.data} />
                        ))}
                      </div>
                    </section>
                  );
                })}

                {empty.length > 0 ? (
                  <div className="flex min-h-[52px] flex-wrap items-center gap-x-1 border-b border-line" role="group" aria-label="Add to an empty meal">
                    <span className="shrink-0 pr-1.5 text-[12.5px] font-medium text-ink-3">Add:</span>
                    {empty.map((slot, i) => (
                      <span key={slot} className="flex shrink-0 items-center gap-x-1">
                        {i > 0 ? (
                          <span className="text-ink-3" aria-hidden>
                            ·
                          </span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setAdding(slot)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2.5 text-[13.5px] font-semibold text-ink-2 transition-colors duration-150 hover:bg-surface hover:text-ink sm:min-h-9 sm:px-2"
                        >
                          <MealSlotIcon slot={slot} size={16} tone="ink" className="text-ink-3" />
                          {SLOT_LABEL[slot]}
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}

                {repeatable.length > 0 ? (
                  <div className="flex min-h-[52px] flex-wrap items-center gap-x-1 border-b border-line" role="group" aria-label="Repeat a meal from yesterday">
                    <span className="flex shrink-0 items-center gap-1.5 pr-1.5 text-[12.5px] font-medium text-ink-3">
                      <Repeat size={13} aria-hidden /> Repeat yesterday:
                    </span>
                    {repeatable.map((slot, i) => {
                      const source = yesterdayEntries.filter((e) => e.meal_slot === slot);
                      const items = source.reduce((n, e) => n + e.items.length, 0);
                      const st = source.map((e) => totalsState(e.totals, 'energy_kcal'));
                      const kcal = st.every((x) => x.value === null) ? null : st.reduce((n, x) => n + (x.value ?? 0), 0);
                      return (
                        <span key={slot} className="flex shrink-0 items-center gap-x-1">
                          {i > 0 ? (
                            <span className="text-ink-3" aria-hidden>
                              ·
                            </span>
                          ) : null}
                          <button
                            type="button"
                            disabled={repeating !== null}
                            onClick={() => void repeatYesterday(slot)}
                            aria-label={`Repeat yesterday's ${SLOT_LABEL[slot]}: ${items} item${items === 1 ? '' : 's'}`}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2.5 text-[13.5px] font-semibold text-ink-2 transition-colors duration-150 hover:bg-surface hover:text-ink disabled:opacity-60 sm:min-h-9 sm:px-2"
                          >
                            {repeating === slot ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <MealSlotIcon slot={slot} size={16} tone="ink" className="text-ink-3" />}
                            {SLOT_LABEL[slot]}
                            <span className="text-[12px] font-normal text-ink-3">
                              <Num value={energyValue(kcal, units)} unit={units.energy_unit} estimated={st.some((x) => x.estimated)} unknownTip="Energy not reported" />
                            </span>
                          </button>
                        </span>
                      );
                    })}
                  </div>
                ) : null}

                {filled.length === 0 ? <p className="py-3 text-[12.5px] text-ink-3">Nothing logged {date === today ? 'yet' : 'on this day'}. Type a meal above, snap a photo, or pick a slot.</p> : null}
              </>
            ) : day.error ? (
              <EmptyState
                title="Diary unavailable"
                action={
                  <button type="button" className="btn btn-sm min-h-[44px] sm:min-h-[32px]" onClick={day.reload}>
                    Retry
                  </button>
                }
              />
            ) : (
              <SkeletonRows rows={3} className="pt-4" />
            )}
          </section>

          {/* ── Water sits under the meals: it is the second question, not the first */}
          <div className="pt-5 max-sm:[&_.pill]:min-h-11">
            <HydrationBar key={date} date={date} hydration={hydration} />
          </div>
        </div>
      ) : null}

      {tab === 'targets' ? (
        <div role="tabpanel" aria-label="Targets" className="animate-enter pb-4 pt-5">
          {view ? (
            <>
              <section aria-label="Macro targets">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="eyebrow">Today against target</p>
                  <Link href="/goals" className="inline-flex min-h-[44px] items-center gap-1 text-[12.5px] font-semibold text-ink-2 transition-colors hover:text-ink sm:min-h-9">
                    {view.targets ? 'Adjust targets' : 'Set targets'} <ArrowRight size={13} aria-hidden />
                  </Link>
                </div>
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
                      <div key={row.code} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-3 @2xl/nutrition:grid-cols-[120px_minmax(0,1fr)_auto]">
                        <dt className="text-[13.5px] font-medium text-ink">{row.label}</dt>
                        <dd className="col-span-2 row-start-2 @2xl/nutrition:col-span-1 @2xl/nutrition:row-start-auto">
                          <Meter value={state.value} max={target} tone={row.code === 'energy_kcal' ? 'accent' : 'ink'} height={4} label={`${row.label} toward target`} />
                        </dd>
                        <dd className="text-right text-[13px] text-ink-2">
                          <span className="font-semibold text-ink">
                            <TotalNum totals={view.totals} code={row.code} decimals={0} />
                          </span>{' '}
                          / <Num value={displayTarget} unit={displayUnit} unknownTip="No target" />
                          {left !== null ? (
                            <span className={cx('ml-2 text-[11.5px]', left < 0 ? 'text-attn' : 'text-ink-3')}>
                              <span className="num">{Math.abs(Math.round(left)).toLocaleString('en-US')}</span> {left < 0 ? 'over' : 'left'}
                            </span>
                          ) : null}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
                {!view.targets ? <p className="mt-2 text-[12.5px] text-ink-3">No nutrition target is active, so nothing here is measured against one.</p> : null}
              </section>

              <section aria-label="Day status" className="band mt-6">
                <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium text-ink">Day status</p>
                    <p className="mt-0.5 text-[12px] text-ink-3">
                      {savingState ? (
                        'Saving…'
                      ) : (
                        <>
                          Coverage{' '}
                          <Num value={view.diary_coverage == null ? null : view.diary_coverage * 100} unit="%" estimated why="Estimated share of intake logged" unknownTip="Coverage unknown" />
                        </>
                      )}
                    </p>
                  </div>
                  <Segmented label="Logging completeness" value={completeness} onChange={(v) => void setCompleteness(v)} options={COMPLETENESS} tone="accent" size="sm" />
                </div>
              </section>

              <section aria-label="Micronutrient coverage" className="border-t border-line">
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
        <div role="tabpanel" aria-label="Recipes and shortcuts" className="animate-enter">
          <section aria-label="Recipes">
            <h2 className="eyebrow !text-ink-2 pt-5">Recipes</h2>
            <RecipeLibrary date={date} slot={nowSlot} />
          </section>
          <section aria-label="Food shortcuts" className="mt-8 border-t border-line pt-5">
            <h2 className="eyebrow !text-ink-2">Shortcuts</h2>
            <AliasManager />
          </section>
          <section aria-label="Custom and estimated foods" className="mt-8 border-t border-line pt-5">
            <h2 className="eyebrow !text-ink-2">Custom &amp; estimated foods</h2>
            <CustomFoodsManager />
          </section>
        </div>
      ) : null}

      <BulkStudio open={bulk} onClose={() => setBulk(false)} date={date} />
      <AddFoodSheet
        open={adding !== null}
        initialTab={typeMeal ? 'quick' : 'recent'}
        onClose={() => { setAdding(null); setTypeMeal(false); }}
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
