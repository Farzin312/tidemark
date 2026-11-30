'use client';

import { CalendarRange, Check, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MealSlot, RecipeDto } from '@cadence/contracts';
import { api, notifyDataChanged, type MealInput } from '../../lib/client/api';
import { addDays, fmtDate, SLOT_LABEL, toNumber, weekdayShort } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { TotalNum, Num } from '../ui/Num';
import { cx, EmptyState, InlineError, LoadError, Segmented, Skeleton } from '../ui/kit';

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack'];

/**
 * Split any recipe across several target dates and one slot (e.g. Mon–Fri lunches).
 * Yield math comes from the recipe itself: one portion = cooked batch ÷ servings, nutrients per serving.
 */
export function PrepSplit({ startDate, onCommitted }: { startDate: string; onCommitted?: (count: number) => void }) {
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
    return <EmptyState title="No recipes yet">Build one in the Recipe Builder — raw grams in, cooked weight out — then split it across the week here.</EmptyState>;
  }
  if (done !== null) {
    return (
      <div className="pop flex items-center gap-2.5 rounded-2xl border border-ok/50 bg-surface px-4 py-3.5">
        <span className="grid h-7 w-7 place-items-center rounded-full bg-ok text-bg">
          <Check size={15} strokeWidth={3} />
        </span>
        <p className="text-[14px] font-semibold text-ink">
          {recipe.name} planned into <span className="num">{done}</span> {SLOT_LABEL[slot]?.toLowerCase()} slot{done === 1 ? '' : 's'}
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

      <div className="panel-sunk grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 text-[13px] sm:grid-cols-4">
        <Stat label="Raw weight" value={<Num value={recipe.total_raw_weight_g} unit="g" />} />
        <Stat label="Cooked yield" value={<Num value={recipe.total_cooked_weight_g} unit="g" unknownTip="No cooked weight was measured for this recipe" />} />
        <Stat
          label="Moisture loss"
          value={<Num value={recipe.moisture_loss_pct} decimals={1} unit="%" unknownTip="Needs a measured cooked weight" />}
        />
        <Stat label="One serving" value={<Num value={recipe.serving_grams} unit="g" unknownTip="Servings-only recipe: no gram weight per serving" />} />
        <Stat label="kcal / serving" value={<TotalNum totals={recipe.per_serving} code="energy_kcal" />} />
        <Stat label="Protein" value={<TotalNum totals={recipe.per_serving} code="protein_g" unit="g" />} />
        <Stat label="Carbs" value={<TotalNum totals={recipe.per_serving} code="carbohydrate_g" unit="g" />} />
        <Stat label="Fat" value={<TotalNum totals={recipe.per_serving} code="fat_g" unit="g" />} />
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="label !mb-0">Target dates</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={weekdays}>
            <CalendarRange size={13} /> Next 5 weekdays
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
                className={cx(
                  'rounded-xl border px-1 py-2 text-center transition-colors',
                  on ? 'border-accent bg-accent text-on-accent' : 'border-line text-ink-2 hover:border-ink-3',
                )}
              >
                <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-80">{weekdayShort(d)}</span>
                <span className="num block text-[14px] font-semibold">{fmtDate(d, { weekday: false })}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div>
          <span className="label">Slot</span>
          <Segmented label="Meal slot" value={slot} onChange={setSlot} options={SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] ?? s }))} size="sm" />
        </div>
        <label>
          <span className="label">Servings per meal</span>
          <input className="input input-sm input-num !w-[80px]" inputMode="decimal" defaultValue={1} onChange={(e) => setPortions(Math.max(0.25, toNumber(e.target.value) ?? 1))} />
        </label>
      </div>

      <p className="text-[12.5px] text-ink-2">
        <span className="num font-semibold text-ink">{picked.size}</span> meals × <span className="num">{portions}</span> ={' '}
        <span className="num font-semibold text-ink">{needed}</span> of <span className="num">{recipe.servings}</span> servings ·{' '}
        {leftover === null ? null : leftover >= 0 ? (
          <span>
            <span className="num">{leftover}</span> left over
          </span>
        ) : (
          <span className="font-semibold text-attn">
            <span className="num">{Math.abs(leftover)}</span> more than one batch makes
          </span>
        )}
      </p>

      {error ? <InlineError error={error} /> : null}
      <button type="button" className="btn btn-primary btn-lg w-full" disabled={busy || picked.size === 0} onClick={() => void commit()}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : null}
        Split into <span className="num">{picked.size}</span> {SLOT_LABEL[slot]?.toLowerCase()} entr{picked.size === 1 ? 'y' : 'ies'}
      </button>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="eyebrow !text-[10px]">{label}</p>
      <p className="mt-0.5 text-[15px] font-semibold text-ink">{value}</p>
    </div>
  );
}
