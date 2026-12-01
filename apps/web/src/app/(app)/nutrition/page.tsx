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
import { cx, EmptyState, LoadError, Meter, PageHeader, SectionHead, Segmented, Skeleton, SkeletonRows } from '../../../components/ui/kit';
import { useToast } from '../../../components/ui/Toast';

const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other'] as const;
type Completeness = 'complete' | 'partial' | 'skipped';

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
    <div>
      <PageHeader
        eyebrow={fmtDate(date, { year: date !== today })}
        title="Nutrition"
        lede="Daily log, macros, and micronutrient coverage."
        actions={
          <>
            <DateStepper date={date} today={today} onChange={(d) => setPicked(d === today ? null : d)} allowFuture />
            <button type="button" className="btn btn-ink" onClick={() => setBulk(true)}>
              <Layers size={15} aria-hidden /> Bulk add
            </button>
          </>
        }
      />

      <QuickLogBar context="nutrition" date={date} className="mb-5" />

      {/* ── Day totals */}
      <section aria-label="Day totals" className="panel px-4 py-5 sm:px-6">
        {day.error && !view ? (
          <LoadError error={day.error} what="this day's diary" onRetry={day.reload} />
        ) : (
          <dl className="grid grid-cols-2 gap-x-5 gap-y-5 sm:grid-cols-5 sm:gap-x-6">
            {HEADERS.map((h) => {
              const target = view?.targets?.[h.code] ?? null;
              const state = totalsState(view?.totals, h.code);
              const hero = h.code === 'energy_kcal';
              return (
                <div key={h.code} className={cx('min-w-0', hero && 'col-span-2 sm:col-span-1')}>
                  <dt className="eyebrow">{h.label}</dt>
                  <dd className="mt-1.5">
                    <p className={cx('font-medium leading-none text-ink', hero ? 'text-[36px] tracking-[-0.045em]' : 'text-[22px] tracking-[-0.03em]')}>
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

        <div className="mt-5 flex flex-col gap-2.5 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="eyebrow shrink-0">Day</span>
            <Segmented label="Logging completeness" value={completeness} onChange={(v) => void setCompleteness(v)} options={COMPLETENESS} tone="accent" size="sm" />
            {savingState ? <span className="text-[11.5px] text-ink-3">Saving…</span> : null}
          </div>
          <p className="text-[12px] text-ink-3">
            Coverage{' '}
            <Num value={view?.diary_coverage == null ? null : view.diary_coverage * 100} unit="%" estimated why="Estimated share of intake logged" unknownTip="Coverage unknown" />
          </p>
        </div>

        {view && view.warnings.length > 0 ? (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {view.warnings.map((w, i) => (
              <li key={i} className="chip !h-auto !whitespace-normal !py-1" data-tip={w.code} data-tip-align="left">
                {w.message}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-4 border-t border-line pt-4">
          <HydrationBar date={date} hydration={hydration} large />
        </div>
      </section>

      {/* ── Tools */}
      <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
        <button type="button" className="btn shrink-0" onClick={() => setBarcode(true)}>
          <ScanBarcode size={15} aria-hidden /> Scan label
        </button>
        <button type="button" className="btn shrink-0" onClick={() => setRecipe(true)}>
          <ChefHat size={15} aria-hidden /> Recipe
        </button>
        <button type="button" className="btn shrink-0" onClick={() => coach.compose('', 'nutritionist')}>
          <IconNutritionist size={17} /> Ask Nutritionist
        </button>
      </div>

      <div className="@container mt-8">
        <div className="grid gap-x-6 gap-y-8 @4xl:grid-cols-12">
          {/* ── Meals */}
          <section className="min-w-0 @4xl:col-span-7" aria-label="Meals">
            <SectionHead title="Meals" aside={<span className="num text-[11.5px] text-ink-3">{active.length} logged</span>} />
            {view ? (
              <div className="border-t border-line">
                {slots.map((slot) => {
                  const entries = bySlot.get(slot) ?? [];
                  return (
                    <div key={slot} className={cx(entries.length > 0 ? 'pb-4' : 'border-b border-line')}>
                      <div className="flex min-h-12 items-center justify-between gap-3">
                        <h3 className="flex min-w-0 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-ink">
                          <MealSlotIcon slot={slot} size={20} tone={entries.length > 0 ? 'terracotta' : 'ink'} active={entries.length > 0} className={entries.length > 0 ? undefined : 'text-ink-3'} />
                          <span className="truncate">{SLOT_LABEL[slot]}</span>
                        </h3>
                        <span className="flex shrink-0 items-center gap-2">
                          {entries.length === 0 ? <span className="text-[12.5px] text-ink-3">No items</span> : null}
                          <button type="button" className="btn btn-quiet btn-sm" onClick={() => coach.compose(`${slot.replace('_', ' ')}: `, 'quick')}>
                            <Plus size={13} aria-hidden /> Add
                          </button>
                        </span>
                      </div>
                      {entries.length > 0 ? (
                        <div className="space-y-3">
                          {entries.map((e) => (
                            <MealCard key={`${e.id}:${e.revision_number}`} entry={e} />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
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
              <SkeletonRows rows={4} />
            )}
          </section>

          {/* ── Micronutrients */}
          <section className="min-w-0 @4xl:col-span-5" aria-label="Micronutrient coverage">
            <SectionHead title="Micronutrients" />
            {view ? <MicroPanel day={view} /> : day.error ? <LoadError error={day.error} what="micronutrients" compact /> : <Skeleton className="h-96 w-full" />}
          </section>
        </div>
      </div>

      <BulkStudio open={bulk} onClose={() => setBulk(false)} date={date} />
      <RecipeBuilder open={recipe} onClose={() => setRecipe(false)} />
      <BarcodeModal open={barcode} onClose={() => setBarcode(false)} date={date} />
    </div>
  );
}
