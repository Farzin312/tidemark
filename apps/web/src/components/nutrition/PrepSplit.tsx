'use client';

import { CalendarRange, Check, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MealSlot, RecipeDto } from '@cadence/contracts';
import { api, notifyDataChanged, type MealInput } from '../../lib/client/api';
import { addDays, fmtDate, SLOT_LABEL, toNumber, weekdayShort } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { useUnits } from '../../lib/client/units';
import { TotalNum, Num } from '../ui/Num';
import { cx, EmptyState, InlineError, LoadError, Segmented, Skeleton } from '../ui/kit';

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack'];

/**
 * Split a recipe across several dates and one slot (e.g. Mon–Fri lunches). Yield math comes from the
 * recipe itself: one portion = cooked batch ÷ servings.
 */
export function PrepSplit({ startDate, onCommitted }: { startDate: string; onCommitted?: (count: number) => void }) {
  const units = useUnits();
  const recipes = useApi('recipes', (signal) => api.recipes.list(signal));
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const [slot, setSlot] = useState<MealSlot>('lunch');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [portions, setPortions] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<number | null>(null);

  const days = useMemo(() => Array.from({ length: 10 }, (_, i) => addDays(startDate, i)), [startDate]);
  const recipe: RecipeDto | null = recipes.data?.find((r) => r.id === recipeId) ?? recipes.data?.[0] ?? null;

  const weekdays = () => setPicked(new Set(days.filter((d) => !['Sat', 'Sun'].includes(weekdayShort(d))).slice(0, 5)));
  const toggle = (d: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(d)) next.delete(d);
      else next.add(d);
      return next;
    });

  const needed = picked.size * portions;
  const leftover = recipe ? recipe.servings - needed : null;

  const commit = async () => {
    if (!recipe || picked.size === 0) return;
    const item =
      recipe.food_id && recipe.serving_grams
        ? { food_id: recipe.food_id, quantity: recipe.serving_grams * portions, unit: 'g' }
        : recipe.food_id
          ? { food_id: recipe.food_id, quantity: portions, unit: 'serving' }
          : { text: recipe.name, quantity: portions, unit: 'serving' };
    const meals: MealInput[] = [...picked].sort().map((d) => ({ logged_date: d, meal_slot: slot, title: recipe.name, items: [item] }));
    setBusy(true);
    setError(null);
    try {
      await api.meals.bulk(meals);
      playSound('log');
      setDone(meals.length);
      notifyDataChanged();
      onCommitted?.(meals.length);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  if (recipes.initial) return <Skeleton className="h-28 w-full" />;
  if (recipes.error && !recipes.data) return <LoadError error={recipes.error} what="your recipes" onRetry={recipes.reload} compact />;
  if (!recipes.data || recipes.data.length === 0 || !recipe) {
    return <EmptyState title="No recipes yet">Create one under Recipes &amp; Foods, then split it across days here.</EmptyState>;
  }
  if (done !== null) {
    return (
      <div className="animate-enter flex items-center gap-3 border-l-2 border-accent bg-surface/55 py-3 pl-4 pr-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-accent/35 bg-accent-soft text-accent-ink">
          <Check size={16} strokeWidth={2.75} aria-hidden />
        </span>
        <p className="text-[14px] font-semibold text-ink">
          {recipe.name} added to <span className="num">{done}</span> day{done === 1 ? '' : 's'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <label className="block">
        <span className="label">Recipe</span>
        <select className="input" value={recipe.id} onChange={(e) => setRecipeId(e.target.value)}>
          {recipes.data.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} · {r.servings} servings
            </option>
          ))}
        </select>
      </label>

      <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-y border-line py-3.5 text-[13px] sm:grid-cols-4">
        <Stat label="Raw" value={<Num value={recipe.total_raw_weight_g} unit="g" />} />
        <Stat label="Cooked" value={<Num value={recipe.total_cooked_weight_g} unit="g" unknownTip="No cooked weight measured" />} />
        <Stat label="Loss" value={<Num value={recipe.moisture_loss_pct} decimals={1} unit="%" unknownTip="Needs a cooked weight" />} />
        <Stat label="Serving" value={<Num value={recipe.serving_grams} unit="g" unknownTip="No gram weight per serving" />} />
        <Stat label={units.energy_unit} value={<TotalNum totals={recipe.per_serving} code="energy_kcal" />} />
        <Stat label="Protein" labelTone="text-accent-ink" value={<TotalNum totals={recipe.per_serving} code="protein_g" unit="g" />} />
        <Stat label="Carbs" labelTone="text-coral-ink" value={<TotalNum totals={recipe.per_serving} code="carbohydrate_g" unit="g" />} />
        <Stat label="Fat" labelTone="text-gold-ink" value={<TotalNum totals={recipe.per_serving} code="fat_g" unit="g" />} />
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="label !mb-0">Days</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={weekdays}>
            <CalendarRange size={13} aria-hidden /> Weekdays
          </button>
        </div>
        <div className="grid grid-cols-5 gap-1.5">
          {days.map((d) => {
            const on = picked.has(d);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(d)}
                aria-label={fmtDate(d)}
                className={cx(
                  'min-h-[52px] min-w-0 rounded-xl border px-1 py-1.5 text-center transition-colors duration-150',
                  on
                    ? 'border-accent bg-accent text-on-accent shadow-[0_2px_0_var(--accent-lip)]'
                    : 'border-line bg-elevated text-ink-2 hover:border-line-strong hover:text-ink',
                )}
              >
                <span className={cx('block text-[10px] font-semibold uppercase tracking-[0.08em]', on ? 'text-on-accent' : 'text-ink-3')}>{weekdayShort(d)}</span>
                <span className="num block text-[16px] font-semibold leading-tight">{Number(d.slice(8))}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div>
          <span className="label">Slot</span>
          <Segmented label="Meal slot" value={slot} onChange={setSlot} tone="accent" options={SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] ?? s }))} size="sm" />
        </div>
        <label>
          <span className="label">Servings each</span>
          <input className="input input-sm input-num !w-[80px]" inputMode="decimal" defaultValue={1} onChange={(e) => setPortions(Math.max(0.25, toNumber(e.target.value) ?? 1))} />
        </label>
      </div>

      <p className="text-[12.5px] text-ink-2">
        <span className="num font-semibold text-ink">{needed}</span> of <span className="num">{recipe.servings}</span> servings ·{' '}
        {leftover === null ? null : leftover >= 0 ? (
          <span>
            <span className="num">{leftover}</span> left
          </span>
        ) : (
          <span className="font-semibold text-gold-ink">
            <span className="num">{Math.abs(leftover)}</span> over one batch
          </span>
        )}
      </p>

      {error ? <InlineError error={error} /> : null}
      <button type="button" className="btn btn-primary btn-lg w-full" disabled={busy || picked.size === 0} onClick={() => void commit()}>
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        Add to <span className="num">{picked.size}</span> day{picked.size === 1 ? '' : 's'}
      </button>
    </div>
  );
}

function Stat({ label, value, labelTone }: { label: string; value: React.ReactNode; labelTone?: string }) {
  return (
    <div>
      <p className={cx('eyebrow !text-[10px]', labelTone)}>{label}</p>
      <p className="mt-0.5 text-[15px] font-semibold text-ink">{value}</p>
    </div>
  );
}
