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
import { EmptyState, LoadError, Meter, PageHeader, SectionHead, Segmented, Skeleton, SkeletonRows } from '../../../components/ui/kit';
import { useToast } from '../../../components/ui/Toast';

const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other'] as const;
type Completeness = 'complete' | 'partial' | 'skipped';

const COMPLETENESS: { value: Completeness; label: string; tip: string }[] = [
  { value: 'complete', label: 'Complete', tip: 'Everything eaten is logged — this day counts fully toward expenditure maths' },
  { value: 'partial', label: 'Partial', tip: 'Some meals are missing — totals are lower bounds and the day is down-weighted' },
  { value: 'skipped', label: 'Skipped', tip: "Not tracking today — the day is excluded, never read as 0 kcal" },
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
        <Skeleton className="mt-4 h-14 w-1/2" />
        <Skeleton className="mt-10 h-28 w-full" />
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
      toast.fail("The day's status wasn't changed", error);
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
        eyebrow="Nutrition"
        title={
          <>
            The <span className="display-italic">diary</span>.
          </>
        }
        lede="Every number here is either measured, marked as an estimate, or admitted as unknown. Edit anything inline — each change is a new revision you can undo."
        actions={
          <>
            <DateStepper date={date} today={today} onChange={(d) => setPicked(d === today ? null : d)} allowFuture />
            <button type="button" className="btn btn-primary" onClick={() => setBulk(true)}>
              <Layers size={15} /> Bulk Add
            </button>
          </>
        }
      />

      <QuickLogBar context="nutrition" date={date} className="-mt-1 mb-5" />

      {/* ── Day status + macro headers */}
      <section aria-label="Day totals" className="panel px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="eyebrow">This day is</span>
            <Segmented label="Logging completeness" value={completeness} onChange={(v) => void setCompleteness(v)} options={COMPLETENESS} tone="accent" size="sm" />
            {savingState ? <span className="text-[11.5px] text-ink-3">Saving…</span> : null}
            {view && view.logging_completeness === 'unlogged' ? <span className="text-[11.5px] text-ink-3">not marked yet</span> : null}
          </div>
          <p className="text-[12px] text-ink-3">
            Diary coverage{' '}
            <Num
              value={view?.diary_coverage == null ? null : view.diary_coverage * 100}
              unit="%"
              estimated
              why="Share of this day's intake the diary is believed to capture. Days under 70% are left out of expenditure maths."
              unknownTip="Coverage isn't known for this day"
            />
          </p>
        </div>

        {day.error && !view ? (
          <div className="mt-4">
            <LoadError error={day.error} what="this day's diary" onRetry={day.reload} />
          </div>
        ) : (
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-5">
            {HEADERS.map((h) => {
              const target = view?.targets?.[h.code] ?? null;
              const state = totalsState(view?.totals, h.code);
              return (
                <div key={h.code} className={h.code === 'energy_kcal' ? 'col-span-2 sm:col-span-1' : ''}>
                  <dt className="eyebrow">{h.label}</dt>
                  <dd className="mt-1.5">
                    <p className={h.code === 'energy_kcal' ? 'text-[34px] font-medium leading-none tracking-[-0.04em] text-ink' : 'text-[24px] font-medium leading-none tracking-[-0.03em] text-ink'}>
                      {view ? <TotalNum totals={view.totals} code={h.code} decimals={0} /> : <Skeleton className="inline-block h-7 w-16" />}
                    </p>
                    <p className="mb-2 mt-1.5 text-[11.5px] text-ink-3">
                      of <Num value={target} unit={h.unit} unknownTip="No target set for this" />
                    </p>
                    <Meter value={state.value} max={target} tone={h.code === 'energy_kcal' ? 'accent' : 'ink'} label={`${h.label} toward target`} />
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
        {view && view.warnings.length > 0 ? (
          <ul className="mt-4 flex flex-wrap gap-1.5 border-t border-line pt-3">
            {view.warnings.map((w, i) => (
              <li key={i} className="chip chip-dashed !h-auto !whitespace-normal !py-1" data-tip={w.code}>
                {w.message}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-5 border-t border-line pt-4">
          <HydrationBar date={date} hydration={hydration} large />
        </div>
      </section>

      {/* ── Tools */}
      <div className="no-scrollbar -mx-4 mt-5 flex gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
        <button type="button" className="btn shrink-0" onClick={() => setBulk(true)}>
          <Layers size={15} /> Bulk Add Studio
        </button>
        <button type="button" className="btn shrink-0" onClick={() => setBarcode(true)}>
          <ScanBarcode size={15} /> Scan barcode / label
        </button>
        <button type="button" className="btn shrink-0" onClick={() => setRecipe(true)}>
          <ChefHat size={15} /> Recipe Builder
        </button>
        <button type="button" className="btn shrink-0" onClick={() => coach.compose('', 'nutritionist')}>
          <IconNutritionist size={17} /> Ask the Nutritionist
        </button>
      </div>

      <div className="mt-10 grid gap-x-8 gap-y-10 lg:grid-cols-12">
        {/* ── Meals */}
        <section className="lg:col-span-7" aria-label="Meals">
          <SectionHead index="01" title={`Meals · ${fmtDate(date)}`} aside={<span className="num text-[11.5px] text-ink-3">{active.length} logged</span>} />
          {view ? (
            <div className="space-y-6">
              {slots.map((slot) => {
                const entries = bySlot.get(slot) ?? [];
                return (
                  <div key={slot}>
                    <div className="mb-2 flex items-center justify-between">
                      <h3 className="display flex items-center gap-2.5 text-[22px] text-ink">
                        <MealSlotIcon slot={slot} size={22} live={entries.length > 0} />
                        {SLOT_LABEL[slot]}
                      </h3>
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => coach.compose(`${slot.replace('_', ' ')}: `, 'quick')}>
                        <Plus size={13} /> Add
                      </button>
                    </div>
                    {entries.length > 0 ? (
                      <div className="space-y-3">
                        {entries.map((e) => (
                          <MealCard key={`${e.id}:${e.revision_number}`} entry={e} />
                        ))}
                      </div>
                    ) : (
                      <p className="rounded-2xl border border-dashed border-line px-4 py-3 text-[12.5px] text-ink-3">
                        Not logged{view.logging_completeness === 'complete' ? ' — and the day is marked complete, so nothing was eaten here.' : '. Unlogged is unknown, not zero.'}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          ) : day.error ? (
            <EmptyState title="Diary unavailable" action={<button type="button" className="btn btn-sm" onClick={day.reload}>Retry</button>}>
              The bulk studio, recipe builder and barcode tools above still open, but they can&apos;t save until the diary loads.
            </EmptyState>
          ) : (
            <SkeletonRows rows={4} />
          )}
        </section>

        {/* ── Micronutrients */}
        <section className="lg:col-span-5" aria-label="Micronutrient coverage">
          <SectionHead index="02" title="Micronutrient coverage" sub="Amount known vs. how much of the diary reports it." />
          {view ? <MicroPanel day={view} /> : day.error ? <LoadError error={day.error} what="micronutrients" compact /> : <Skeleton className="h-96 w-full" />}
        </section>
      </div>

      <BulkStudio open={bulk} onClose={() => setBulk(false)} date={date} />
      <RecipeBuilder open={recipe} onClose={() => setRecipe(false)} />
      <BarcodeModal open={barcode} onClose={() => setBarcode(false)} date={date} />
    </div>
  );
}
