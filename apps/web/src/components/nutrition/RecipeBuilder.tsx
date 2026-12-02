'use client';

import { computeRecipeProfile } from '@cadence/domain';
import { Archive, BookOpen, Flame, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MealSlot, PrepState, RecipeDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type FoodSearchResult, type RecipeInput } from '../../lib/client/api';
import { clamp, fmt, fmtDate, SLOT_LABEL, slotForHour, toNumber, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { energyValue, kcalToDisplay, useUnits } from '../../lib/client/units';
import { Num, TotalNum, totalsState } from '../ui/Num';
import { cx, EmptyState, Field, InlineError, LoadError, SectionHead, Sheet, SkeletonRows } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { FoodSearch, preferredGrams } from './FoodSearch';

interface Ingredient {
  id: string;
  food_id: string;
  name: string;
  prep: PrepState;
  /** Unknown nutrients stay null — they are never read as 0. */
  per100g: Record<string, number | null>;
  grams: number | null;
  /** Set when this ingredient is another saved recipe (a one-level preset). */
  recipe?: boolean;
}

const KEYS = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g'] as const;
const LOG_SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];

function fromFood(food: FoodSearchResult, grams?: number | null): Ingredient {
  return {
    id: uuid(),
    food_id: food.food_id,
    name: food.name,
    prep: food.preparation_state,
    per100g: { ...food.per_100g },
    grams: grams !== undefined && grams !== null && grams > 0 ? Math.round(grams) : preferredGrams(food),
  };
}

/**
 * Another saved recipe as an ingredient, one serving by default. Its per-100 g values include any estimated
 * part, so the live preview matches what the server will compute.
 */
function fromRecipe(r: RecipeDto): Ingredient | null {
  if (!r.food_id) return null;
  const per = (code: 'energy_kcal' | 'protein_g' | 'carbohydrate_g' | 'fat_g' | 'fiber_g') => totalsState(r.per_100g, code).value;
  return {
    id: uuid(),
    food_id: r.food_id,
    name: r.name,
    prep: 'unspecified',
    per100g: { energy_kcal: per('energy_kcal'), protein_g: per('protein_g'), carbohydrate_g: per('carbohydrate_g'), fat_g: per('fat_g'), fiber_g: per('fiber_g') },
    grams: r.serving_grams !== null && r.serving_grams > 0 ? Math.round(r.serving_grams) : 100,
    recipe: true,
  };
}

/** A saved ingredient reports its nutrients for its grams; the live preview needs them per 100 g. */
function fromSaved(ingredient: RecipeDto['ingredients'][number]): Ingredient {
  const per = (v: number | null) => (v === null || !(ingredient.grams > 0) ? null : (v * 100) / ingredient.grams);
  const n = ingredient.nutrients;
  return {
    id: ingredient.id,
    food_id: ingredient.food_id,
    name: ingredient.food_name,
    prep: ingredient.preparation_state,
    per100g: { energy_kcal: per(n.energy_kcal), protein_g: per(n.protein_g), carbohydrate_g: per(n.carbohydrate_g), fat_g: per(n.fat_g), fiber_g: per(n.fiber_g) },
    grams: ingredient.grams,
  };
}

/**
 * Recipe builder. Raw ingredient grams in, measured cooked weight out; the domain engine redistributes the
 * batch nutrients over the cooked weight, so per-100 g and per-serving update live. Pass `recipe` to edit a
 * saved one: saving creates a new version, and meals already logged keep the values they were logged with.
 */
export function RecipeBuilder({ open, onClose, recipe = null }: { open: boolean; onClose: () => void; recipe?: RecipeDto | null }) {
  // The form lives in a child so each open starts from the recipe (or a blank slate), never stale edits.
  return open ? <RecipeForm key={recipe?.id ?? 'new'} recipe={recipe} onClose={onClose} /> : null;
}

function RecipeForm({ recipe, onClose }: { recipe: RecipeDto | null; onClose: () => void }) {
  const toast = useToast();
  const units = useUnits();
  const editing = recipe !== null;
  const library = useApi('recipes', (signal) => api.recipes.list(signal));
  const [alias, setAlias] = useState('');
  const [pickRecipe, setPickRecipe] = useState(false);
  // Presets nest one level only: a recipe that already contains recipes cannot go inside another, and a
  // recipe that is itself used inside another one cannot take recipes.
  const recipeFoodIds = new Set((library.data ?? []).map((r) => r.food_id).filter((id): id is string => id !== null));
  const containsRecipe = (r: RecipeDto) => r.ingredients.some((i) => recipeFoodIds.has(i.food_id));
  const usedInside = recipe?.food_id ? (library.data ?? []).some((r) => r.id !== recipe.id && r.ingredients.some((i) => i.food_id === recipe.food_id)) : false;
  const pickable = (library.data ?? []).filter((r) => r.id !== recipe?.id && r.food_id !== null && !containsRecipe(r));
  const [name, setName] = useState(recipe?.name ?? '');
  const [servingsText, setServingsText] = useState(String(recipe?.servings ?? 4));
  const [items, setItems] = useState<Ingredient[]>(() => (recipe ? recipe.ingredients.map(fromSaved) : []));
  const [cooked, setCooked] = useState<number | null>(recipe && recipe.yield_basis === 'measured_cooked_weight' ? recipe.total_cooked_weight_g : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const servings = toNumber(servingsText);
  const valid = items.filter((i) => i.grams !== null && i.grams > 0);
  const raw = valid.reduce((s, i) => s + (i.grams ?? 0), 0);
  const cookedWeight = cooked !== null && cooked > 0 ? cooked : null;
  const basis = cookedWeight !== null ? 'measured_cooked_weight' : 'sum_of_ingredients';
  const effectiveCooked = cookedWeight ?? raw;
  const servingG = servings && servings > 0 && effectiveCooked > 0 ? effectiveCooked / servings : null;

  const profile = useMemo(() => {
    if (valid.length === 0 || !(effectiveCooked > 0)) return null;
    try {
      return computeRecipeProfile({
        ingredients: valid.map((i) => ({ grams: i.grams ?? 0, per100g: { ...i.per100g } })),
        cookedTotalWeightG: effectiveCooked,
        yieldBasis: basis,
      });
    } catch {
      return null;
    }
  }, [valid, effectiveCooked, basis]);

  const per100 = profile?.per100g ?? null;
  const perServing = profile && servingG ? profile.serving(servingG) : null;
  const loss = cookedWeight !== null && raw > 0 ? ((raw - cookedWeight) / raw) * 100 : null;
  const gained = loss !== null && loss < 0;
  const rawKcal100 = raw > 0 && profile?.batch.energy_kcal != null ? (profile.batch.energy_kcal / raw) * 100 : null;
  const ready = name.trim() !== '' && valid.length > 0 && servings !== null && servings > 0;

  const save = async () => {
    if (!ready || servings === null) return;
    setBusy(true);
    setError(null);
    const input: RecipeInput = {
      name: name.trim(),
      servings,
      yield_basis: basis,
      ...(cookedWeight !== null ? { total_cooked_weight_g: cookedWeight } : {}),
      ...(!recipe && alias.trim() ? { alias: alias.trim() } : {}),
      ingredients: valid.map((i) => ({
        food_id: i.food_id,
        quantity: i.grams ?? 0,
        unit: 'g',
        ...(i.prep !== 'unspecified' ? { preparation_state: i.prep } : {}),
      })),
    };
    try {
      const phrase = alias.trim();
      let aliasNote: string | null = input.alias ? `Say “${input.alias}” to log it` : null;
      if (recipe) {
        const saved = await api.recipes.update(recipe.id, input);
        // Editing: the shortcut goes through the shortcuts endpoint, pointing at the recipe's food row.
        const foodId = saved?.food_id ?? recipe.food_id;
        if (phrase && foodId) {
          try {
            await api.foods.aliases.upsert({ alias: phrase, food_id: foodId, default_grams: saved?.serving_grams ?? servingG ?? null });
            aliasNote = `Say “${phrase}” to log it`;
          } catch (cause) {
            toast.fail("Shortcut wasn't saved", cause);
          }
        }
      } else await api.recipes.create(input);
      playSound('log');
      notifyDataChanged();
      toast.push({ title: `Recipe “${input.name}” ${recipe ? 'updated' : 'saved'}`, detail: aliasNote ?? (servingG ? `${fmt(servingG)} g per serving` : undefined), tone: 'ok' });
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      eyebrow="Recipe"
      title={editing ? 'Edit recipe' : 'New recipe'}
      width={640}
      footer={
        <div className="flex items-center gap-3">
          <p className="num min-w-0 flex-1 text-[12px] text-ink-3">
            {valid.length} ingredient{valid.length === 1 ? '' : 's'}
            {editing ? ` · v${recipe.version} → v${recipe.version + 1}` : ''}
          </p>
          <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} {editing ? 'Save changes' : 'Save recipe'}
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div className="grid grid-cols-[1fr_96px] gap-3 sm:grid-cols-[1fr_120px]">
          <Field label="Name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Turkey chili" />
          </Field>
          <Field label="Servings">
            <input className="input input-num" inputMode="decimal" value={servingsText} onChange={(e) => setServingsText(e.target.value)} aria-invalid={servings === null || servings <= 0} />
          </Field>
        </div>
        <Field label="Shortcut phrase · optional" hint="Type or say it in the Quick-Log bar or to the Coach to log one serving.">
          <input className="input" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder={name.trim() ? name.trim().toLowerCase() : 'usual breakfast'} maxLength={80} />
        </Field>

        <section>
          <SectionHead title="Raw ingredients" />
          <FoodSearch onPick={(food, grams) => setItems((list) => [...list, fromFood(food, grams)])} actionLabel="Add" placeholder="Add ingredient…" allowCreate />
          {pickable.length > 0 && !usedInside ? (
            <div className="mt-2">
              <button
                type="button"
                className={cx('inline-flex min-h-[44px] items-center gap-1.5 text-[12.5px] font-semibold text-ink-2 transition-colors hover:text-ink sm:min-h-8', pickRecipe && 'text-accent-ink')}
                aria-expanded={pickRecipe}
                onClick={() => setPickRecipe((v) => !v)}
              >
                <BookOpen size={13} aria-hidden /> Add saved recipe
              </button>
              {pickRecipe ? (
                <div className="animate-enter no-scrollbar -mx-1 mt-1 flex gap-1.5 overflow-x-auto border-l-2 border-accent pl-3 pr-1" role="group" aria-label="Saved recipes">
                  {pickable.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className="btn btn-sm min-h-[44px] shrink-0 sm:min-h-[32px]"
                      onClick={() => {
                        const ing = fromRecipe(r);
                        if (ing) setItems((list) => [...list, ing]);
                        setPickRecipe(false);
                      }}
                    >
                      <Plus size={12} aria-hidden /> {r.name}
                      <span className="text-[11.5px] font-normal text-ink-3">
                        <TotalNum totals={r.per_serving} code="energy_kcal" unit="kcal" />
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : usedInside && pickable.length > 0 ? (
            <p className="mt-2 text-[11.5px] text-ink-3">This recipe is used inside another one, so it can&apos;t contain recipes itself.</p>
          ) : null}
          {items.length > 0 ? (
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {items.map((i) => (
                <li key={i.id} className="flex items-center gap-2 py-2">
                  <p className="min-w-0 flex-1 truncate text-[13.5px] text-ink">
                    {i.name}
                    {i.prep !== 'unspecified' ? <span className="ml-2 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-ink-3">{i.prep.replace('_', ' ')}</span> : null}
                    {i.recipe || recipeFoodIds.has(i.food_id) ? <span className="chip chip-gold ml-2 !h-[18px] !px-1.5 !text-[10px]">Recipe</span> : null}
                  </p>
                  <input
                    className="input input-sm input-num !w-[78px]"
                    inputMode="decimal"
                    aria-label={`Grams of ${i.name}`}
                    defaultValue={i.grams ?? ''}
                    onChange={(e) => {
                      const g = toNumber(e.target.value);
                      setItems((list) => list.map((x) => (x.id === i.id ? { ...x, grams: g } : x)));
                    }}
                  />
                  <span className="text-[11.5px] text-ink-3">g</span>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" aria-label={`Remove ${i.name}`} onClick={() => setItems((list) => list.filter((x) => x.id !== i.id))}>
                    <Trash2 size={14} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section>
          <SectionHead title="Cooked weight" />
          <div className="flex flex-wrap items-end gap-3">
            <label>
              <span className="label">Finished batch</span>
              <span className="flex items-center gap-1.5">
                <input
                  className="input input-num !w-[110px]"
                  inputMode="decimal"
                  value={cooked ?? ''}
                  placeholder={raw > 0 ? String(Math.round(raw)) : '—'}
                  onChange={(e) => setCooked(toNumber(e.target.value))}
                />
                <span className="text-[12px] text-ink-3">g</span>
              </span>
            </label>
            {raw > 0 ? (
              <label className="min-w-[180px] flex-1">
                <span className="label">
                  Adjust · <span className="num">{fmt(effectiveCooked)}</span> g
                </span>
                <input
                  className="range"
                  type="range"
                  min={Math.round(raw * 0.4)}
                  max={Math.round(raw * 1.3)}
                  step={5}
                  value={clamp(Math.round(effectiveCooked), Math.round(raw * 0.4), Math.round(raw * 1.3))}
                  onChange={(e) => setCooked(Number(e.target.value))}
                  style={{ ['--fill' as string]: `${((clamp(effectiveCooked, raw * 0.4, raw * 1.3) - raw * 0.4) / (raw * 0.9)) * 100}%` }}
                  aria-label="Cooked weight"
                />
              </label>
            ) : null}
          </div>

          {/* raw vs cooked visual */}
          <div className="mt-4 space-y-2">
            <WeightBar label="Raw" grams={raw} max={Math.max(raw, effectiveCooked)} />
            <WeightBar label="Cooked" grams={raw > 0 ? effectiveCooked : 0} max={Math.max(raw, effectiveCooked)} lost={loss !== null && !gained ? raw - effectiveCooked : 0} assumed={cookedWeight === null} />
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-2">
            <span className="flex items-center gap-1.5">
              <Flame size={14} className="text-coral-ink" aria-hidden />
              {gained ? 'Water absorbed' : 'Moisture loss'}{' '}
              <span className="text-[17px] font-semibold text-ink">
                <Num value={loss === null ? null : Math.abs(loss)} decimals={1} unit="%" unknownTip="Needs a cooked weight" />
              </span>
            </span>
            {rawKcal100 !== null && per100?.energy_kcal != null ? (
              <span>
                <span className="num">{fmt(kcalToDisplay(rawKcal100, units.energy_unit))}</span> → <span className="num font-semibold text-ink">{fmt(kcalToDisplay(per100.energy_kcal, units.energy_unit))}</span> {units.energy_unit}/100 g
              </span>
            ) : null}
          </p>
          {cookedWeight === null && raw > 0 ? (
            <p className="mt-1.5 text-[11.5px] leading-snug text-gold-ink">No cooked weight entered — assuming 1:1 yield.</p>
          ) : null}
        </section>

        <section>
          <SectionHead title="Nutrition" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <YieldCard title="Per 100 g cooked" values={per100} />
            <YieldCard title={servingG ? `Per serving · ${fmt(servingG)} g` : 'Per serving'} values={perServing} highlight />
          </div>
        </section>
        {error ? <InlineError error={error} /> : null}
      </div>
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────────── recipe library

/**
 * Saved recipes as hairline rows: log one to a meal, edit it, or archive it. Archiving hides the recipe from
 * search and this list; meals already logged from it keep their values.
 */
export function RecipeLibrary({ date, slot }: { date: string; slot?: MealSlot }) {
  const toast = useToast();
  const recipes = useApi('recipes', (signal) => api.recipes.list(signal));
  const [builder, setBuilder] = useState<{ recipe: RecipeDto | null } | null>(null);
  const [logging, setLogging] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);

  const archive = async (recipe: RecipeDto) => {
    setArchiving(recipe.id);
    try {
      await api.recipes.remove(recipe.id);
      notifyDataChanged();
      toast.push({ title: `“${recipe.name}” archived`, detail: 'Logged meals keep their values', tone: 'ok' });
    } catch (error) {
      toast.fail("Recipe wasn't archived", error);
    } finally {
      setArchiving(null);
      setConfirming(null);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-3 pb-3">
        <p className="min-w-0 text-[12.5px] leading-snug text-ink-3">Batch-cook once, log a serving in one tap.</p>
        <button type="button" className="btn btn-primary btn-sm shrink-0" onClick={() => setBuilder({ recipe: null })}>
          <Plus size={14} aria-hidden /> New recipe
        </button>
      </div>

      {recipes.initial ? (
        <SkeletonRows rows={3} />
      ) : recipes.data === null ? (
        <LoadError error={recipes.error} what="your recipes" onRetry={recipes.reload} compact />
      ) : recipes.data.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState title="No recipes yet">Add raw ingredients and the cooked weight; per-serving nutrition is worked out for you.</EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {recipes.data.map((recipe) => (
            <li key={recipe.id} className="py-3.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-[200px]">
                  <p className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{recipe.name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-3">
                    <span>
                      <span className="num">{fmt(recipe.servings, Number.isInteger(recipe.servings) ? 0 : 1)}</span> serving{recipe.servings === 1 ? '' : 's'}
                    </span>
                    <span>
                      <Num value={recipe.serving_grams} unit="g" unknownTip="No serving weight" /> each
                    </span>
                    <span className="font-semibold text-ink">
                      <TotalNum totals={recipe.per_serving} code="energy_kcal" unit="kcal" />
                    </span>
                    <span>
                      <span className="font-semibold text-accent-ink">P</span> <TotalNum totals={recipe.per_serving} code="protein_g" decimals={0} />
                    </span>
                    <span>
                      <span className="font-semibold text-coral-ink">C</span> <TotalNum totals={recipe.per_serving} code="carbohydrate_g" decimals={0} />
                    </span>
                    <span>
                      <span className="font-semibold text-gold-ink">F</span> <TotalNum totals={recipe.per_serving} code="fat_g" decimals={0} />
                    </span>
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button type="button" className={logging === recipe.id ? 'btn btn-ink btn-sm' : 'btn btn-sm'} aria-expanded={logging === recipe.id} onClick={() => setLogging((id) => (id === recipe.id ? null : recipe.id))}>
                    Log
                  </button>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Edit ${recipe.name}`} title="Edit" onClick={() => setBuilder({ recipe })}>
                    <Pencil size={13} aria-hidden />
                  </button>
                  {confirming === recipe.id ? (
                    <>
                      <button type="button" className="btn btn-ink btn-sm" disabled={archiving !== null} onClick={() => void archive(recipe)}>
                        {archiving === recipe.id ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Archive
                      </button>
                      <button type="button" className="btn btn-quiet btn-sm" disabled={archiving !== null} onClick={() => setConfirming(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Archive ${recipe.name}`} title="Archive" onClick={() => setConfirming(recipe.id)}>
                      <Archive size={13} aria-hidden />
                    </button>
                  )}
                </div>
              </div>
              {logging === recipe.id ? <LogRecipe recipe={recipe} date={date} slot={slot} onDone={() => setLogging(null)} /> : null}
            </li>
          ))}
        </ul>
      )}

      <RecipeBuilder open={builder !== null} recipe={builder?.recipe ?? null} onClose={() => setBuilder(null)} />
    </div>
  );
}

/** Log N servings of a recipe to one meal slot on the day the page is showing. */
function LogRecipe({ recipe, date, slot: defaultSlot, onDone }: { recipe: RecipeDto; date: string; slot?: MealSlot; onDone: () => void }) {
  const toast = useToast();
  const units = useUnits();
  const [servingsText, setServingsText] = useState('1');
  const [slot, setSlot] = useState<MealSlot>(() => defaultSlot ?? slotForHour(new Date().getHours() + new Date().getMinutes() / 60));
  const [busy, setBusy] = useState(false);
  const servings = toNumber(servingsText);
  const ok = servings !== null && servings > 0;
  const grams = ok && recipe.serving_grams !== null && recipe.serving_grams > 0 ? servings * recipe.serving_grams : null;
  const kcal = ok && recipe.per_serving.energy_kcal !== null ? recipe.per_serving.energy_kcal * servings : null;

  const log = async () => {
    if (!ok || servings === null) return;
    setBusy(true);
    try {
      // Grams when the serving weight is known (always resolvable); otherwise let the server resolve "serving".
      const res = await api.meals.create({
        logged_date: date,
        meal_slot: slot,
        title: recipe.name,
        items: [grams !== null ? { recipe_id: recipe.id, quantity: Math.round(grams * 10) / 10, unit: 'g' } : { recipe_id: recipe.id, quantity: servings, unit: 'serving' }],
      });
      playSound('log');
      if (isQueued(res)) toast.push({ title: 'Queued', detail: 'Syncs when online', tone: 'attn' });
      else {
        notifyDataChanged();
        toast.push({ title: `${recipe.name} logged`, detail: `${fmt(servings, Number.isInteger(servings) ? 0 : 2)} serving${servings === 1 ? '' : 's'} · ${SLOT_LABEL[slot]} · ${fmtDate(date)}`, tone: 'ok', undo: res.undo ?? null });
      }
      onDone();
    } catch (error) {
      toast.fail("Recipe wasn't logged", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="animate-enter mt-3 flex flex-wrap items-end gap-x-3 gap-y-2 border-l-2 border-accent pl-3"
      onSubmit={(e) => {
        e.preventDefault();
        void log();
      }}
    >
      <label>
        <span className="label">Servings</span>
        <input className="input input-sm input-num !w-[72px]" inputMode="decimal" value={servingsText} onChange={(e) => setServingsText(e.target.value)} aria-invalid={!ok} autoFocus />
      </label>
      <label>
        <span className="label">Meal</span>
        <select className="input input-sm !w-auto" value={slot} onChange={(e) => setSlot(e.target.value as MealSlot)}>
          {LOG_SLOTS.map((s) => (
            <option key={s} value={s}>
              {SLOT_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <p className="min-w-0 flex-1 pb-1.5 text-[12.5px] text-ink-2">
        <Num value={energyValue(kcal, units)} unit={units.energy_unit} unknownTip="Energy not reported for this recipe" />
        {grams !== null ? (
          <span className="text-ink-3">
            {' '}
            · <span className="num">{fmt(grams)}</span> g
          </span>
        ) : null}
      </p>
      <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !ok}>
        {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Log to {fmtDate(date, { weekday: false })}
      </button>
    </form>
  );
}

function WeightBar({ label, grams, max, lost = 0, assumed = false }: { label: string; grams: number; max: number; lost?: number; assumed?: boolean }) {
  const pct = max > 0 ? (grams / max) * 100 : 0;
  const lostPct = max > 0 ? (lost / max) * 100 : 0;
  return (
    <div className="grid grid-cols-[52px_1fr_64px] items-center gap-2.5 sm:grid-cols-[58px_1fr_78px] sm:gap-3">
      <span className="eyebrow !text-[10px]">{label}</span>
      <div className="relative h-4 overflow-hidden rounded-md bg-sunken">
        <div
          className="absolute inset-0 origin-left transition-transform duration-500 ease-out"
          style={{ transform: `scaleX(${(Math.min(100, Math.max(0, pct)) / 100).toFixed(4)})`, background: assumed ? 'var(--ink-3)' : 'var(--accent)' }}
        />
        {lostPct > 0 ? <div className="hatch absolute inset-y-0 border-l border-bg" style={{ left: `${pct}%`, width: `${lostPct}%` }} title={`${fmt(lost)} g lost`} /> : null}
      </div>
      <span className="num text-right text-[12.5px] font-medium text-ink">{grams > 0 ? `${fmt(grams)} g` : '—'}</span>
    </div>
  );
}

function YieldCard({ title, values, highlight = false }: { title: string; values: Record<string, number | null> | null; highlight?: boolean }) {
  const units = useUnits();
  const label: Record<(typeof KEYS)[number], { name: string; tone: string }> = {
    energy_kcal: { name: units.energy_unit, tone: 'text-ink-2' },
    protein_g: { name: 'Protein', tone: 'text-accent-ink font-semibold' },
    carbohydrate_g: { name: 'Carbs', tone: 'text-coral-ink font-semibold' },
    fat_g: { name: 'Fat', tone: 'text-gold-ink font-semibold' },
  };
  return (
    <div className={cx('min-w-0 border-l-2 py-3 pl-3.5 pr-3', highlight ? 'border-accent bg-accent-soft/55' : 'border-line-strong bg-surface/45')}>
      <p className={cx('eyebrow !text-[10px]', highlight && '!text-accent-ink')}>{title}</p>
      <dl className="mt-2 space-y-1.5">
        {KEYS.map((k) => (
          <div key={k} className="flex items-baseline justify-between gap-2 text-[13px]">
            <dt className={label[k].tone}>{label[k].name}</dt>
            <dd className={k === 'energy_kcal' ? 'text-[18px] font-semibold text-ink' : 'font-medium text-ink'}>
              <Num value={values ? (k === 'energy_kcal' ? energyValue(values[k] ?? null, units) : (values[k] ?? null)) : null} decimals={k === 'energy_kcal' ? 0 : 1} unit={k === 'energy_kcal' ? undefined : 'g'} unknownTip={values ? undefined : 'Add ingredients first'} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
