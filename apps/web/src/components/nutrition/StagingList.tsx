'use client';

import { Check, ChefHat, Loader2, PencilLine, Plus, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MealSlot, PrepState } from '@cadence/contracts';
import { api, errorMessage, notifyDataChanged, type FoodSearchResult, type UndoAction } from '../../lib/client/api';
import { ESTIMATED_TIP, isEstimatedFood, supportsCookedRawToggle } from '../../lib/client/foods';
import { fmt, SLOT_LABEL, toNumber } from '../../lib/client/format';
import { playSound } from '../../lib/client/sound';
import { estimateFor, gramsFor, macrosFor, rowsToMeals, selectedFood, sumMacros, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { energyValue, kcalToDisplay, useUnits } from '../../lib/client/units';
import { CONFIDENCE_CHIP, CONFIDENCE_LABEL } from '../../lib/client/vision';
import { Num } from '../ui/Num';
import { cx, InlineError } from '../ui/kit';
import { QuickCustomFood } from './QuickCustomFood';

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];
const UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'cup', 'tbsp', 'tsp', 'slice', 'piece', 'scoop', 'serving'];
const MASS_TO_G: Record<string, number> = { g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237 };

/** "2 mini croissants" / "1 cup oat milk" — the typed portion, as a starting label for an estimate. */
function portionLabel(r: Pick<StagedRow, 'name' | 'quantity' | 'unit'>): string | undefined {
  if (r.quantity === null || r.unit in MASS_TO_G) return undefined;
  const unit = r.unit === 'piece' || r.unit === 'serving' ? '' : ` ${r.unit}`;
  return `${fmt(r.quantity, Number.isInteger(r.quantity) ? 0 : 1)}${unit} ${r.name}`.trim();
}

interface Committed {
  items: number;
  meals: number;
  undo: UndoAction;
  /** Phrases the server could not match to a food; they were not logged. */
  unresolved: string[];
}

/**
 * Editable bulk staging list: food match, grams, cooked/raw, slot, checkbox and a live kcal/P/C/F subtotal,
 * then one atomic commit (`POST /api/v1/meals/bulk`). Used by the Coach's staging card, Bulk add and photo
 * scans. Rows read from a photo carry the model's estimate: shown with `~`, a calorie range and a confidence
 * badge until a database food is matched, at which point the matched food's values are what gets logged.
 */
export function StagingList({
  initialRows,
  date,
  onCommitted,
  onUndo,
  compact = false,
  autoMatch = true,
}: {
  initialRows: StagedRow[];
  date: string;
  onCommitted?: (summary: Committed) => void;
  onUndo?: (ref: UndoAction) => Promise<void>;
  compact?: boolean;
  autoMatch?: boolean;
}) {
  const units = useUnits();
  const [rows, setRows] = useState<StagedRow[]>(initialRows);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<Committed | null>(null);
  const [undone, setUndone] = useState(false);
  /** Row whose inline custom / estimate form is open. */
  const [creating, setCreating] = useState<string | null>(null);
  const started = useRef(new Set<string>());

  const patch = useCallback((id: string, change: Partial<StagedRow>) => {
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...change } : r)));
  }, []);

  const match = useCallback(
    async (target: Pick<StagedRow, 'id' | 'name' | 'prep' | 'slot'>) => {
      patch(target.id, { matching: true, match_error: null });
      try {
        const results = await api.foods.search({
          query: target.name,
          limit: 6,
          ...(target.slot ? { meal_slot: target.slot } : {}),
          ...(target.prep ? { preparation_state: target.prep } : {}),
        });
        patch(target.id, { matching: false, candidates: results, food_id: results[0]?.food_id ?? null });
      } catch (cause) {
        patch(target.id, { matching: false, candidates: [], food_id: null, match_error: errorMessage(cause) });
      }
    },
    [patch],
  );

  // Server matching runs once per row; the instant client preview is already on screen.
  useEffect(() => {
    if (!autoMatch) return;
    for (const r of rows) {
      if (r.candidates !== null || started.current.has(r.id) || !r.name) continue;
      started.current.add(r.id);
      void match(r);
    }
  }, [rows, match, autoMatch]);

  const computed = useMemo(
    () =>
      rows.map((r) => {
        const food = selectedFood(r);
        const g = gramsFor(r.quantity, r.unit, food);
        const matched = macrosFor(food?.per_100g as MacroLine | undefined, g.grams);
        const photo = estimateFor(r, g.grams);
        // The matched food's numbers are what the server logs; the photo estimate only fills in until then.
        const fromPhoto = photo !== null && matched.energy_kcal === null;
        return { row: r, food, grams: g, macros: fromPhoto ? photo.macros : matched, photo, fromPhoto };
      }),
    [rows],
  );
  const checked = computed.filter((c) => c.row.checked);
  const sum = useMemo(() => sumMacros(checked.map((c) => c.macros)), [checked]);
  const committable = checked.filter((c) => c.row.quantity !== null && c.row.quantity > 0);

  const commit = async () => {
    const meals = rowsToMeals(rows, date);
    if (meals.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.meals.bulk(meals);
      const unresolved = (res?.unresolved ?? []).map((u) => u.text ?? 'an item').slice(0, 8);
      const summary: Committed = { items: Math.max(0, meals.reduce((n, m) => n + m.items.length, 0) - unresolved.length), meals: meals.length, undo: res?.undo ?? null, unresolved };
      setDone(summary);
      playSound('log');
      notifyDataChanged();
      onCommitted?.(summary);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="animate-enter border-l-2 border-accent bg-surface/55 py-3 pl-4 pr-3">
        <div className="flex items-center gap-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-accent/35 bg-accent-soft text-accent-ink">
            <Check size={16} strokeWidth={2.75} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-semibold text-ink">
              {undone ? 'Undone' : 'Logged'} · <span className="num">{done.items}</span> item{done.items === 1 ? '' : 's'} in{' '}
              <span className="num">{done.meals}</span> meal{done.meals === 1 ? '' : 's'}
            </p>
            <p className="num text-[12px] text-ink-3">{date}</p>
            {done.unresolved.length > 0 && !undone ? (
              <p className="mt-1 text-[12px] leading-snug text-gold-ink">
                Not logged — no food match for {done.unresolved.join(', ')}. Search for {done.unresolved.length === 1 ? 'it' : 'them'} by name.
              </p>
            ) : null}
          </div>
          {done.undo && onUndo && !undone ? (
            <button
              type="button"
              className="btn btn-sm min-h-[44px] sm:min-h-[32px]"
              onClick={() => {
                const ref = done.undo;
                if (ref) void onUndo(ref).then(() => setUndone(true));
              }}
            >
              <Undo2 size={13} aria-hidden /> Undo
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div>
      <ul className="divide-y divide-line border-y border-line">
        {computed.map(({ row: r, food, grams, macros, photo, fromPhoto }) => (
          <li key={r.id} className="py-3">
            <div className="flex items-start gap-2.5">
              <input
                type="checkbox"
                checked={r.checked}
                onChange={(e) => patch(r.id, { checked: e.target.checked })}
                aria-label={`Include ${r.name}`}
                className="mt-2 h-5 w-5 shrink-0 accent-[var(--accent)]"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1">
                  <input
                    className="min-h-[44px] min-w-0 flex-1 truncate bg-transparent text-[14.5px] font-semibold text-ink outline-none placeholder:text-ink-3 focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-accent sm:min-h-9"
                    value={r.name}
                    aria-label="Food phrase"
                    onChange={(e) => patch(r.id, { name: e.target.value })}
                    onBlur={() => {
                      if (r.name.trim() && r.candidates === null) void match(r);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void match(r);
                    }}
                  />
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Re-match food" title="Re-match" onClick={() => void match(r)}>
                    {r.matching ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RefreshCw size={13} aria-hidden />}
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet btn-icon btn-sm"
                    aria-label={`Remove ${r.name}`}
                    onClick={() => setRows((list) => list.filter((x) => x.id !== r.id))}
                  >
                    <Trash2 size={13} aria-hidden />
                  </button>
                </div>

                {/* match line */}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
                  {r.matching ? (
                    <span>Matching…</span>
                  ) : r.match_error ? (
                    <span className="text-gold-ink">Match unavailable — resolved on commit.</span>
                  ) : r.candidates && r.candidates.length > 0 ? (
                    <select
                      className="input input-sm !w-auto max-w-full !py-0 !text-[12px]"
                      value={r.food_id ?? ''}
                      aria-label="Matched food"
                      onChange={(e) => patch(r.id, { food_id: e.target.value || null })}
                    >
                      {r.candidates.map((c) => (
                        <option key={c.food_id} value={c.food_id}>
                          {c.name}
                          {c.brand ? ` · ${c.brand}` : ''} ({c.preparation_state.replace('_', ' ')})
                        </option>
                      ))}
                      <option value="">Resolve on commit</option>
                    </select>
                  ) : r.candidates ? (
                    <>
                      <span>No match.</span>
                      {creating !== r.id ? (
                        <button
                          type="button"
                          className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-accent-ink hover:underline sm:min-h-0"
                          onClick={() => setCreating(r.id)}
                        >
                          <PencilLine size={12} aria-hidden /> Add as estimate
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <span>Not matched yet</span>
                  )}
                  {food ? <SourceChip food={food} /> : null}
                  {r.estimate ? (
                    <span className={cx('chip', CONFIDENCE_CHIP[r.estimate.confidence])} data-tip="How sure the model is about this item in the photo">
                      {CONFIDENCE_LABEL[r.estimate.confidence]}
                    </span>
                  ) : null}
                </div>

                {creating === r.id ? (
                  <QuickCustomFood
                    className="mt-3"
                    initialName={r.name}
                    initialServingLabel={portionLabel(r)}
                    initialGrams={r.quantity !== null && r.unit in MASS_TO_G ? Math.round(r.quantity * (MASS_TO_G[r.unit] ?? 1)) : null}
                    submitVerb="use"
                    onCancel={() => setCreating(null)}
                    onCreated={(created, servingGrams) => {
                      setCreating(null);
                      // A mass quantity stays as typed; a count ("2 croissants") becomes the portion weight just entered.
                      const keepMass = r.quantity !== null && r.unit in MASS_TO_G;
                      started.current.add(r.id);
                      patch(r.id, {
                        candidates: [created],
                        food_id: created.food_id,
                        match_error: null,
                        ...(keepMass ? {} : { quantity: servingGrams ?? created.default_portion?.gram_weight ?? null, unit: 'g' }),
                      });
                    }}
                  />
                ) : null}

                {/* controls */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <input
                    className={cx('input input-sm input-num !w-[76px]', r.quantity === null && '!border-gold')}
                    inputMode="decimal"
                    aria-label="Quantity"
                    placeholder="qty"
                    defaultValue={r.quantity ?? ''}
                    onChange={(e) => patch(r.id, { quantity: toNumber(e.target.value) })}
                  />
                  <select className="input input-sm !w-auto" value={r.unit} aria-label="Unit" onChange={(e) => patch(r.id, { unit: e.target.value })}>
                    {(UNITS.includes(r.unit) ? UNITS : [r.unit, ...UNITS]).map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                  {supportsCookedRawToggle({
                    food_name: food?.name ?? r.name,
                    preparation_state: r.prep ?? food?.preparation_state ?? 'unspecified',
                  }) ? (
                    <PrepToggle
                      value={r.prep}
                      onChange={(prep) => {
                        patch(r.id, { prep });
                        void match({ id: r.id, name: r.name, prep, slot: r.slot });
                      }}
                    />
                  ) : null}
                  <select className="input input-sm !w-auto" value={r.slot} aria-label="Meal slot" onChange={(e) => patch(r.id, { slot: e.target.value as MealSlot })}>
                    {SLOTS.map((s) => (
                      <option key={s} value={s}>
                        {SLOT_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </div>

                {/* live line macros */}
                <div className="mt-2 flex flex-wrap items-baseline gap-x-3.5 gap-y-1 text-[12.5px]">
                  <span className="text-ink-3">
                    <Num value={grams.grams} decimals={0} unit="g" estimated={grams.estimated} why={grams.note ?? undefined} unknownTip={grams.note ?? undefined} />
                  </span>
                  <span className="font-semibold text-ink">
                    <Num value={energyValue(macros.energy_kcal, units)} unit={units.energy_unit} estimated={fromPhoto} why={fromPhoto ? 'Estimated from the photo — recomputed from the matched food on commit' : undefined} />
                  </span>
                  {!compact ? (
                    <>
                      <span className="text-ink-2">
                        <span className="font-semibold text-accent-ink">P</span> <Num value={macros.protein_g} decimals={1} estimated={fromPhoto} />
                      </span>
                      <span className="text-ink-2">
                        <span className="font-semibold text-coral-ink">C</span> <Num value={macros.carbohydrate_g} decimals={1} estimated={fromPhoto} />
                      </span>
                      <span className="text-ink-2">
                        <span className="font-semibold text-gold-ink">F</span> <Num value={macros.fat_g} decimals={1} estimated={fromPhoto} />
                      </span>
                    </>
                  ) : null}
                  {photo?.kcal_range ? (
                    <span className="text-ink-3" data-tip="The model's plausible range for this item">
                      photo <span className="num">~{fmt(kcalToDisplay(photo.kcal_range[0], units.energy_unit))}–{fmt(kcalToDisplay(photo.kcal_range[1], units.energy_unit))}</span> {units.energy_unit}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>

      <button
        type="button"
        className="btn btn-quiet btn-sm mt-2"
        onClick={() =>
          setRows((list) => [
            ...list,
            {
              id: `new-${Date.now()}`,
              name: '',
              quantity: null,
              unit: 'g',
              prep: null,
              slot: list[list.length - 1]?.slot ?? 'snack',
              checked: true,
              candidates: null,
              food_id: null,
              matching: false,
              match_error: null,
            },
          ])
        }
      >
        <Plus size={13} aria-hidden /> Add row
      </button>

      {/* live subtotal */}
      <div className="mt-3 border-y border-line bg-surface/50 px-3.5 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="eyebrow">Subtotal · {checked.length} selected</span>
          <span className="text-[22px] font-semibold tracking-[-0.02em] text-ink">
            <Num value={energyValue(sum.totals.energy_kcal, units)} unit={units.energy_unit} partial={{ known: sum.known.energy_kcal, total: sum.count }} />
          </span>
        </div>
        <div className="mt-2 grid grid-cols-3 gap-3 text-[13px] text-ink-2">
          <span className="flex items-center gap-1.5">
            <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-accent" aria-hidden />
            <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-accent-ink">P</span>
            <Num value={sum.totals.protein_g} decimals={1} unit="g" partial={{ known: sum.known.protein_g, total: sum.count }} />
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-coral" aria-hidden />
            <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-coral-ink">C</span>
            <Num value={sum.totals.carbohydrate_g} decimals={1} unit="g" partial={{ known: sum.known.carbohydrate_g, total: sum.count }} />
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-gold" aria-hidden />
            <span className="text-[11.5px] font-bold uppercase tracking-[0.08em] text-gold-ink">F</span>
            <Num value={sum.totals.fat_g} decimals={1} unit="g" partial={{ known: sum.known.fat_g, total: sum.count }} />
          </span>
        </div>
      </div>

      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
          <p className="mt-1 text-[11.5px] text-ink-3">Nothing was logged.</p>
        </div>
      ) : null}

      <button type="button" className="btn btn-primary btn-lg mt-3 w-full" disabled={busy || committable.length === 0} onClick={() => void commit()}>
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <ChefHat size={16} aria-hidden />}
        Log <span className="num">{committable.length}</span> item{committable.length === 1 ? '' : 's'}
      </button>
      {checked.length > committable.length ? (
        <p className="mt-1.5 text-center text-[11.5px] text-gold-ink">
          {checked.length - committable.length} row{checked.length - committable.length === 1 ? ' needs' : 's need'} a quantity.
        </p>
      ) : null}
    </div>
  );
}

/** Cooked ↔ Raw basis toggle. Raw vs cooked is a 2–3× energy error, so the basis is always explicit. */
export function PrepToggle({ value, onChange, disabled }: { value: PrepState | null; onChange: (prep: PrepState) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Preparation basis" className="seg shrink-0" data-size="sm">
      {(['cooked', 'raw'] as const).map((p) => (
        <button key={p} type="button" role="radio" aria-checked={value === p} data-on={value === p} disabled={disabled} onClick={() => onChange(p)} className="seg-opt capitalize">
          {p}
        </button>
      ))}
    </div>
  );
}

const VERIFICATION_LABEL: Record<FoodSearchResult['verification'], string> = {
  authoritative: 'Lab-verified',
  label_verified: 'Label-verified',
  community: 'Community data',
  user: 'Entered by you',
  unverified: 'Unverified',
};

/**
 * Where a food's numbers come from: `USDA`, `OFF` (Open Food Facts), `Label`, `Recipe`, `My Food` (yours), or
 * `~ Est.` for an estimate / unverified entry — tinted with crisp flat semantic chips, never bare dots.
 */
export function SourceChip({ food }: { food: Pick<FoodSearchResult, 'source' | 'verification' | 'completeness_core_pct'> }) {
  const pct = Math.round(food.completeness_core_pct);
  const coverage = `${pct}% of core nutrients reported`;
  if (isEstimatedFood(food)) {
    return (
      <span className="chip chip-attn" data-tip={`${ESTIMATED_TIP} · ${coverage}`} tabIndex={0} aria-label={`Estimated. ${ESTIMATED_TIP}`}>
        <span aria-hidden>~</span> Est.
      </span>
    );
  }
  const type = food.source.source_type;
  const meta =
    type === 'open_food_facts'
      ? { label: 'OFF', full: 'Open Food Facts', tone: 'chip-cobalt' }
      : type.startsWith('usda')
        ? { label: 'USDA', full: 'USDA FoodData Central', tone: 'chip-accent' }
        : type === 'recipe_calculation'
          ? { label: 'Recipe', full: 'Saved recipe', tone: 'chip-gold' }
          : type === 'label_ocr' || food.verification === 'label_verified'
            ? { label: 'Label', full: 'Nutrition label', tone: '' }
            : { label: 'My Food', full: 'Custom food', tone: 'chip-coral' };
  return (
    <span className={cx('chip', meta.tone)} data-tip={`${meta.full} · ${VERIFICATION_LABEL[food.verification]} · ${coverage}`}>
      {meta.label}
      <span className="num">{pct}%</span>
    </span>
  );
}
