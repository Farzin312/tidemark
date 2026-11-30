'use client';

import { Check, ChefHat, Loader2, Plus, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MealSlot, PrepState } from '@cadence/contracts';
import { api, errorMessage, notifyDataChanged, type FoodSearchResult, type UndoAction } from '../../lib/client/api';
import { SLOT_LABEL, toNumber } from '../../lib/client/format';
import { gramsFor, macrosFor, rowsToMeals, selectedFood, sumMacros, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { Num } from '../ui/Num';
import { cx, InlineError } from '../ui/kit';

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];
const UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'cup', 'tbsp', 'tsp', 'slice', 'piece', 'scoop', 'serving'];

interface Committed {
  items: number;
  meals: number;
  undo: UndoAction;
}

/**
 * Editable bulk staging list: food match, grams, cooked/raw chip, slot, checkbox and a live
 * kcal/P/C/F subtotal, then one atomic "Commit All" (`POST /api/v1/meals/bulk`).
 * Used by the Coach's Bulk Staging Card and the Nutrition Bulk Add Studio.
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
  const [rows, setRows] = useState<StagedRow[]>(initialRows);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<Committed | null>(null);
  const [undone, setUndone] = useState(false);
  const started = useRef(new Set<string>());

  const patch = useCallback((id: string, change: Partial<StagedRow>) => {
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...change } : r)));
  }, []);

  const match = useCallback(
    async (target: Pick<StagedRow, 'id' | 'name' | 'prep'>) => {
      patch(target.id, { matching: true, match_error: null });
      try {
        const results = await api.foods.search({ query: target.name, limit: 6, ...(target.prep ? { preparation_state: target.prep } : {}) });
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
        return { row: r, food, grams: g, macros: macrosFor(food?.per_100g as MacroLine | undefined, g.grams) };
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
      const summary: Committed = { items: meals.reduce((n, m) => n + m.items.length, 0), meals: meals.length, undo: res?.undo ?? null };
      setDone(summary);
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
      <div className="pop rounded-2xl border border-ok/50 bg-surface px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-ok text-bg">
            <Check size={15} strokeWidth={3} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-semibold text-ink">
              {undone ? 'Undone' : 'Committed'} · <span className="num">{done.items}</span> item{done.items === 1 ? '' : 's'} in{' '}
              <span className="num">{done.meals}</span> meal{done.meals === 1 ? '' : 's'}
            </p>
            <p className="text-[12px] text-ink-3">One atomic write · {date}</p>
          </div>
          {done.undo && onUndo && !undone ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const ref = done.undo;
                if (ref) void onUndo(ref).then(() => setUndone(true));
              }}
            >
              <Undo2 size={13} /> Undo
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div>
      <ul className="divide-y divide-line border-y border-line">
        {computed.map(({ row: r, food, grams, macros }) => (
          <li key={r.id} className={cx('rise py-3', !r.checked && 'opacity-50')}>
            <div className="flex items-start gap-2.5">
              <input
                type="checkbox"
                checked={r.checked}
                onChange={(e) => patch(r.id, { checked: e.target.checked })}
                aria-label={`Include ${r.name}`}
                className="mt-1 h-[18px] w-[18px] shrink-0 accent-[var(--accent)]"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <input
                    className="min-w-0 flex-1 truncate bg-transparent text-[14px] font-semibold text-ink outline-none placeholder:text-ink-3"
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
                    {r.matching ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={13} />}
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet btn-icon btn-sm"
                    aria-label={`Remove ${r.name}`}
                    onClick={() => setRows((list) => list.filter((x) => x.id !== r.id))}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                {/* match line */}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
                  {r.matching ? (
                    <span>Matching against your foods &amp; USDA…</span>
                  ) : r.match_error ? (
                    <span className="text-attn">Match unavailable ({r.match_error}) — the server will resolve “{r.name}” on commit.</span>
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
                      <option value="">Let the server decide from the phrase</option>
                    </select>
                  ) : r.candidates ? (
                    <span>No match in the database yet — it will be sent as typed.</span>
                  ) : (
                    <span>Client preview · not matched yet</span>
                  )}
                  {food ? <SourceChip food={food} /> : null}
                </div>

                {/* controls */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <input
                    className={cx('input input-sm input-num !w-[76px]', r.quantity === null && '!border-attn')}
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
                  <PrepToggle
                    value={r.prep}
                    onChange={(prep) => {
                      patch(r.id, { prep });
                      void match({ id: r.id, name: r.name, prep });
                    }}
                  />
                  <select className="input input-sm !w-auto" value={r.slot} aria-label="Meal slot" onChange={(e) => patch(r.id, { slot: e.target.value as MealSlot })}>
                    {SLOTS.map((s) => (
                      <option key={s} value={s}>
                        {SLOT_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </div>

                {/* live line macros */}
                <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px]">
                  <span className="text-ink-3">
                    <Num value={grams.grams} decimals={0} unit="g" estimated={grams.estimated} why={grams.note ?? undefined} unknownTip={grams.note ?? undefined} />
                  </span>
                  <span className="font-semibold text-ink">
                    <Num value={macros.energy_kcal} unit="kcal" />
                  </span>
                  {!compact ? (
                    <>
                      <span className="text-ink-2">
                        P <Num value={macros.protein_g} decimals={1} />
                      </span>
                      <span className="text-ink-2">
                        C <Num value={macros.carbohydrate_g} decimals={1} />
                      </span>
                      <span className="text-ink-2">
                        F <Num value={macros.fat_g} decimals={1} />
                      </span>
                    </>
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
        <Plus size={13} /> Add row
      </button>

      {/* live subtotal */}
      <div className="panel-sunk mt-3 px-4 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="eyebrow">Live subtotal · {checked.length} selected</span>
          <span className="text-[22px] font-semibold text-ink">
            <Num value={sum.totals.energy_kcal} unit="kcal" partial={{ known: sum.known.energy_kcal, total: sum.count }} />
          </span>
        </div>
        <div className="mt-1.5 grid grid-cols-3 gap-3 text-[13px] text-ink-2">
          <span>
            <span className="eyebrow mr-1.5 !tracking-[0.08em]">P</span>
            <Num value={sum.totals.protein_g} decimals={1} unit="g" partial={{ known: sum.known.protein_g, total: sum.count }} />
          </span>
          <span>
            <span className="eyebrow mr-1.5 !tracking-[0.08em]">C</span>
            <Num value={sum.totals.carbohydrate_g} decimals={1} unit="g" partial={{ known: sum.known.carbohydrate_g, total: sum.count }} />
          </span>
          <span>
            <span className="eyebrow mr-1.5 !tracking-[0.08em]">F</span>
            <Num value={sum.totals.fat_g} decimals={1} unit="g" partial={{ known: sum.known.fat_g, total: sum.count }} />
          </span>
        </div>
        <p className="mt-2 text-[11.5px] text-ink-3">
          Preview computed on this device as per-100 g × grams ÷ 100. The server recomputes and snapshots nutrients on commit.
        </p>
      </div>

      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
          <p className="mt-1 text-[11.5px] text-ink-3">Nothing was changed.</p>
        </div>
      ) : null}

      <button type="button" className="btn btn-primary btn-lg mt-3 w-full" disabled={busy || committable.length === 0} onClick={() => void commit()}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : <ChefHat size={16} />}
        Commit All · <span className="num">{committable.length}</span> item{committable.length === 1 ? '' : 's'}
      </button>
      {checked.length > committable.length ? (
        <p className="mt-1.5 text-center text-[11.5px] text-attn">
          {checked.length - committable.length} selected row{checked.length - committable.length === 1 ? ' needs' : 's need'} a quantity before it can be logged.
        </p>
      ) : null}
    </div>
  );
}

/** Cooked ↔ Raw basis chip. Raw vs cooked is a 2–3× energy error, so the basis is always explicit. */
export function PrepToggle({ value, onChange, disabled }: { value: PrepState | null; onChange: (prep: PrepState) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Preparation basis" className="inline-flex overflow-hidden rounded-full border border-line-strong">
      {(['cooked', 'raw'] as const).map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          disabled={disabled}
          onClick={() => onChange(p)}
          className={cx(
            'h-[32px] px-2.5 text-[11.5px] font-bold uppercase tracking-[0.06em] transition-colors',
            value === p ? 'bg-ink text-bg' : 'text-ink-3 hover:text-ink',
          )}
        >
          {p}
        </button>
      ))}
    </div>
  );
}

export function SourceChip({ food }: { food: Pick<FoodSearchResult, 'source' | 'verification' | 'completeness_core_pct'> }) {
  const label =
    food.source.source_type === 'open_food_facts'
      ? 'Open Food Facts'
      : food.source.source_type.startsWith('usda')
        ? 'USDA'
        : food.source.source_type === 'recipe_calculation'
          ? 'Recipe'
          : 'Yours';
  return (
    <span className="chip" data-tip={`${food.source.source_type.replace(/_/g, ' ')} · ${food.verification} · core nutrients ${Math.round(food.completeness_core_pct)}% known`}>
      {label}
      <span className="num opacity-70">{Math.round(food.completeness_core_pct)}%</span>
    </span>
  );
}
