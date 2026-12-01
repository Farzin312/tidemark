'use client';

import { ChefHat, Layers, Plus, ScanBarcode } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MealEntryDto } from '@cadence/contracts';
import { api, notifyDataChanged } from '../../../lib/client/api';
import { fmtDate, localDate, SLOT_LABEL } from '../../../lib/client/format';
import { useApi, useMounted } from '../../../lib/client/hooks';
import { useCoach } from '../../../components/coach/CoachProvider';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { BarcodeModal } from '../../../components/nutrition/BarcodeModal';
import { BulkStudio } from '../../../components/nutrition/BulkStudio';
import { MealCard } from '../../../components/nutrition/MealCard';
import { MicroPanel } from '../../../components/nutrition/MicroPanel';
import { RecipeBuilder } from '../../../components/nutrition/RecipeBuilder';
import { DateStepper } from '../../../components/today/DateStepper';
import { HydrationBar } from '../../../components/today/FuelDial';
import { IconNutritionist, MealSlotIcon } from '../../../components/ui/CadenceIcons';
import { Num, TotalNum, totalsState, type CoreCode } from '../../../components/ui/Num';
import { cx, EmptyState, LoadError, Meter, PageHeader, Segmented, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';
import { useToast } from '../../../components/ui/Toast';

const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other'] as const;
type Completeness = 'complete' | 'partial' | 'skipped';
/** The two directed views under the Nutrition horizon. */
type NutritionView = 'diary' | 'micros';

const COMPLETENESS: { value: Completeness; label: string; tip: string }[] = [
  { value: 'complete', label: 'Complete', tip: 'Everything eaten is logged' },
  { value: 'partial', label: 'Partial', tip: 'Some meals missing — totals are lower bounds' },
  { value: 'skipped', label: 'Skipped', tip: 'Not tracking — excluded, not 0 kcal' },
];

const HEADERS: { code: CoreCode; label: string; unit: string }[] = [
  { code: 'energy_kcal', label: 'Energy', unit: 'kcal' },
  { code: 'protein_g', label: 'Protein', unit: 'g' },
  { code: 'carbohydrate_g', label: 'Carbs', unit: 'g' },
  { code: 'fat_g', label: 'Fat', unit: 'g' },
  { code: 'fiber_g', label: 'Fiber', unit: 'g' },
];

export default function NutritionPage() {
  const mounted = useMounted();
  const today = mounted ? localDate() : null;
  const [picked, setPicked] = useState<string | null>(null);
  const [bulk, setBulk] = useState(false);
  const [recipe, setRecipe] = useState(false);
  const [barcode, setBarcode] = useState(false);
  const [savingState, setSavingState] = useState<Completeness | null>(null);
  const [tab, setTab] = useState<NutritionView>('diary');
  const coach = useCoach();
  const toast = useToast();
  const date = picked ?? today;

  // Deep links: /nutrition?date=YYYY-MM-DD&bulk=1 (read in an effect so the route stays statically renderable).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const d = params.get('date');
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) setPicked(d);
    if (params.get('bulk') === '1') setBulk(true);
    if (params.get('scan') === '1') setBarcode(true);
  }, []);

  const day = useApi(date ? `nutrition:${date}` : null, (s) => api.nutrition.day(date ?? '', s));
  const hydration = useApi(date ? `hydration:${date}` : null, (s) => api.hydration.get(date ?? '', s));
  const view = day.data && day.data.date === date ? day.data : null;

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
  const slots = SLOT_ORDER.filter((s) => bySlot.has(s) || s === 'breakfast' || s === 'lunch' || s === 'dinner' || s === 'snack');
  const completeness = view && view.logging_completeness !== 'unlogged' ? view.logging_completeness : null;

  return (
    <div className="@container/nutrition">
      <PageHeader
        eyebrow={fmtDate(date, { year: date !== today })}
        title="Nutrition"
        lede="Daily log, macros, and micronutrient coverage."
        actions={<DateStepper date={date} today={today} onChange={(d) => setPicked(d === today ? null : d)} allowFuture />}
      />

      <QuickLogBar context="nutrition" date={date} className="mb-8" />

      {/* ── Nutrition horizon: the day's totals on the open canvas, bounded by hairlines only */}
      <section aria-label="Day totals">
        {day.error && !view ? (
          <LoadError error={day.error} what="this day's diary" onRetry={day.reload} />
        ) : (
          <dl className="grid grid-cols-2 gap-x-5 gap-y-5 @3xl/nutrition:grid-cols-[1.35fr_repeat(4,1fr)] @3xl/nutrition:gap-x-7">
            {HEADERS.map((h) => {
              const target = view?.targets?.[h.code] ?? null;
              const state = totalsState(view?.totals, h.code);
              const hero = h.code === 'energy_kcal';
              return (
                <div key={h.code} className={cx('flex min-w-0 flex-col', hero && 'col-span-2 @3xl/nutrition:col-span-1')}>
                  <dt className="eyebrow">{h.label}</dt>
                  <dd className="mt-auto pt-1.5">
                    <p className={cx('font-medium leading-none text-ink', hero ? 'text-[40px] tracking-[-0.045em]' : 'text-[22px] tracking-[-0.03em]')}>
                      {view ? <TotalNum totals={view.totals} code={h.code} decimals={0} /> : <Skeleton className="inline-block h-7 w-16" />}
                    </p>
                    <p className="mb-2 mt-1.5 text-[11.5px] text-ink-3">
                      of <Num value={target} unit={h.unit} unknownTip="No target" />
                    </p>
                    <Meter value={state.value} max={target} tone={hero ? 'accent' : 'ink'} label={`${h.label} toward target`} />
                  </dd>
                </div>
              );
            })}
          </dl>
        )}

        {view && view.warnings.length > 0 ? (
          <ul className="mt-5 flex flex-wrap gap-1.5">
            {view.warnings.map((w, i) => (
              <li key={i} className="chip !h-auto !whitespace-normal !py-1" data-tip={w.code} data-tip-align="left">
                {w.message}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="band mt-6 grid gap-y-5 @3xl/nutrition:grid-cols-[minmax(0,1.25fr)_1fr] @3xl/nutrition:gap-x-8">
          <div className="min-w-0">
            <HydrationBar date={date} hydration={hydration} />
          </div>
          <div className="min-w-0 border-t border-line pt-5 @3xl/nutrition:border-l @3xl/nutrition:border-t-0 @3xl/nutrition:pl-8 @3xl/nutrition:pt-0">
            <p className="eyebrow">Day status</p>
            <Segmented className="mt-2.5" label="Logging completeness" value={completeness} onChange={(v) => void setCompleteness(v)} options={COMPLETENESS} tone="accent" size="sm" />
            <p className="mt-2.5 text-[12px] text-ink-3">
              {savingState ? (
                'Saving…'
              ) : (
                <>
                  Coverage{' '}
                  <Num value={view?.diary_coverage == null ? null : view.diary_coverage * 100} unit="%" estimated why="Estimated share of intake logged" unknownTip="Coverage unknown" />
                </>
              )}
            </p>
          </div>
        </div>

        <div className="band grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <button type="button" className="btn btn-ink" onClick={() => setBulk(true)}>
            <Layers size={15} aria-hidden /> Bulk add
          </button>
          <button type="button" className="btn" onClick={() => setBarcode(true)}>
            <ScanBarcode size={15} aria-hidden /> Scan
          </button>
          <button type="button" className="btn" onClick={() => setRecipe(true)}>
            <ChefHat size={15} aria-hidden /> Recipe
          </button>
          <button type="button" className="btn" onClick={() => coach.compose('', 'nutritionist')} aria-label="Ask the Nutritionist coach">
            <IconNutritionist size={17} /> Coach
          </button>
        </div>
      </section>

      {/* ── Directed views */}
      <ViewTabs
        label="Nutrition views"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'diary', label: 'Diary', badge: view ? active.length : undefined },
          { value: 'micros', label: 'Micronutrients' },
        ]}
      />

      {tab === 'diary' ? (
        <div role="tabpanel" aria-label="Diary" className="animate-enter">
          {view ? (
            slots.map((slot) => {
              const entries = bySlot.get(slot) ?? [];
              const unknown = entries.filter((e) => e.totals.energy_kcal === null).length;
              const kcal = entries.reduce((sum, e) => sum + (e.totals.energy_kcal ?? 0), 0);
              return (
                <section key={slot} aria-label={SLOT_LABEL[slot]} className="border-b border-line">
                  <div className="flex min-h-[52px] items-center justify-between gap-3">
                    <h3 className="flex min-w-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-ink">
                      <MealSlotIcon slot={slot} size={20} tone={entries.length > 0 ? 'terracotta' : 'ink'} active={entries.length > 0} className={entries.length > 0 ? undefined : 'text-ink-3'} />
                      <span className="truncate">{SLOT_LABEL[slot]}</span>
                    </h3>
                    <span className="flex shrink-0 items-center gap-2">
                      {entries.length === 0 ? (
                        <span className="text-[12.5px] text-ink-3">No items</span>
                      ) : (
                        <span className="text-[13px] text-ink-2">
                          <Num value={kcal === 0 && unknown > 0 ? null : kcal} unit="kcal" partial={unknown > 0 ? { known: entries.length - unknown, total: entries.length } : null} unknownTip="Energy not reported" />
                        </span>
                      )}
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => coach.compose(`${slot.replace('_', ' ')}: `, 'quick')}>
                        <Plus size={13} aria-hidden /> Add
                      </button>
                    </span>
                  </div>
                  {entries.length > 0 ? (
                    <div className="space-y-2.5 pb-4">
                      {entries.map((e) => (
                        <MealCard key={`${e.id}:${e.revision_number}`} entry={e} />
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })
          ) : day.error ? (
            <EmptyState
              title="Diary unavailable"
              action={
                <button type="button" className="btn btn-sm" onClick={day.reload}>
                  Retry
                </button>
              }
            />
          ) : (
            <SkeletonRows rows={4} className="pt-4" />
          )}
        </div>
      ) : (
        <div role="tabpanel" aria-label="Micronutrient coverage" className="animate-enter">
          {view ? (
            <MicroPanel day={view} />
          ) : day.error ? (
            <div className="pt-5">
              <LoadError error={day.error} what="micronutrients" compact />
            </div>
          ) : (
            <SkeletonRows rows={5} className="pt-4" />
          )}
        </div>
      )}

      <BulkStudio open={bulk} onClose={() => setBulk(false)} date={date} />
      <RecipeBuilder open={recipe} onClose={() => setRecipe(false)} />
      <BarcodeModal open={barcode} onClose={() => setBarcode(false)} date={date} />
    </div>
  );
}
