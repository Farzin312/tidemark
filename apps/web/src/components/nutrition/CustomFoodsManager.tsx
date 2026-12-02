'use client';

import { Archive, Loader2, Pencil } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FoodDetailDto } from '@cadence/contracts';
import { api, notifyDataChanged, type CustomFoodInput, type FoodSearchResult } from '../../lib/client/api';
import { ESTIMATED_TIP, isEstimatedFood } from '../../lib/client/foods';
import { fmt, toNumber } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { macrosFor, type MacroLine } from '../../lib/client/staging';
import { energyValue, useUnits } from '../../lib/client/units';
import { Num } from '../ui/Num';
import { EmptyState, Field, InlineError, LoadError, Segmented, Sheet, SkeletonRows } from '../ui/kit';
import { useToast } from '../ui/Toast';

type Basis = 'per_serving' | 'per_100g';

const FIELDS = [
  { code: 'energy_kcal', label: 'Energy', unit: 'kcal' },
  { code: 'protein_g', label: 'Protein', unit: 'g' },
  { code: 'carbohydrate_g', label: 'Carbs', unit: 'g' },
  { code: 'fat_g', label: 'Fat', unit: 'g' },
  { code: 'fiber_g', label: 'Fiber', unit: 'g' },
  { code: 'sugars_g', label: 'Sugars', unit: 'g' },
  { code: 'sodium_mg', label: 'Sodium', unit: 'mg' },
] as const;
type FieldCode = (typeof FIELDS)[number]['code'];

/**
 * The user's own custom and estimated foods: a frameless list with provenance, serving and macros, an
 * Edit sheet (prefilled from the full food detail) and a two-tap Archive. Editing or archiving a food
 * never rewrites meals already logged — their nutrient snapshot is kept.
 */
export function CustomFoodsManager() {
  const toast = useToast();
  const units = useUnits();
  const foods = useApi('foods:custom', (s) => api.foods.listCustom(s));
  const [editing, setEditing] = useState<FoodSearchResult | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);

  // An armed Archive disarms itself after 4 s.
  useEffect(() => {
    if (!confirming) return;
    const t = window.setTimeout(() => setConfirming(null), 4000);
    return () => window.clearTimeout(t);
  }, [confirming]);

  const archive = async (food: FoodSearchResult) => {
    setArchiving(food.food_id);
    try {
      await api.foods.archive(food.food_id);
      foods.setData((list) => (list ? list.filter((f) => f.food_id !== food.food_id) : list));
      notifyDataChanged();
      toast.push({ title: `“${food.name}” archived`, detail: 'Past diary entries stay unchanged', tone: 'ok' });
    } catch (error) {
      toast.fail("Food wasn't archived", error);
    } finally {
      setArchiving(null);
      setConfirming(null);
    }
  };

  const list = [...(foods.data ?? [])].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div>
      <p className="pb-3 text-[12.5px] leading-snug text-ink-3">Foods you added yourself, including label entries and quick estimates. Fix a value once and every future log uses it.</p>

      {foods.initial ? (
        <SkeletonRows rows={3} />
      ) : foods.data === null ? (
        <LoadError error={foods.error} what="your custom foods" onRetry={foods.reload} compact />
      ) : list.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState title="No custom foods yet">When a search comes up empty, add the food as a custom entry or a quick estimate, and it shows up here.</EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {list.map((food) => {
            const estimated = isEstimatedFood(food);
            const portion = food.default_portion && food.default_portion.gram_weight > 0 ? food.default_portion : null;
            const m: MacroLine = portion ? macrosFor(food.per_100g as MacroLine, portion.gram_weight) : (food.per_100g as MacroLine);
            const armed = confirming === food.food_id;
            return (
              <li key={food.food_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3">
                <div className="min-w-0 flex-1 basis-[220px]">
                  <p className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">
                      {food.name}
                      {food.brand ? <span className="ml-1.5 text-[12.5px] font-normal text-ink-3">{food.brand}</span> : null}
                    </span>
                    {estimated ? (
                      <span className="chip chip-attn !h-[18px] shrink-0 !px-1.5 !text-[10px]" data-tip={ESTIMATED_TIP} tabIndex={0} aria-label={`Estimated. ${ESTIMATED_TIP}`}>
                        <span aria-hidden>~</span> Est.
                      </span>
                    ) : (
                      <span className="chip chip-coral !h-[18px] shrink-0 !px-1.5 !text-[10px]" data-tip="Your own entry">
                        My Food
                      </span>
                    )}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2.5 text-[12.5px] text-ink-2">
                    <span className="min-w-0 truncate text-ink-3">
                      {portion ? (
                        <>
                          {portion.label} · <span className="num">{fmt(portion.gram_weight, Number.isInteger(portion.gram_weight) ? 0 : 1)} g</span>
                        </>
                      ) : (
                        'per 100 g'
                      )}
                    </span>
                    <span className="font-semibold text-ink">
                      <Num value={energyValue(m.energy_kcal, units)} unit={units.energy_unit} estimated={estimated && m.energy_kcal !== null} why={ESTIMATED_TIP} />
                    </span>
                    <span>
                      <span className="font-semibold text-accent-ink">P</span> <Num value={m.protein_g} decimals={0} estimated={estimated && m.protein_g !== null} why={ESTIMATED_TIP} />
                    </span>
                    <span>
                      <span className="font-semibold text-coral-ink">C</span> <Num value={m.carbohydrate_g} decimals={0} estimated={estimated && m.carbohydrate_g !== null} why={ESTIMATED_TIP} />
                    </span>
                    <span>
                      <span className="font-semibold text-gold-ink">F</span> <Num value={m.fat_g} decimals={0} estimated={estimated && m.fat_g !== null} why={ESTIMATED_TIP} />
                    </span>
                  </p>
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
                    aria-label={`Edit ${food.name}`}
                    title="Edit"
                    onClick={() => setEditing(food)}
                  >
                    <Pencil size={14} aria-hidden />
                  </button>
                  {armed ? (
                    <button type="button" className="btn btn-ink btn-sm min-h-[44px] sm:min-h-[32px]" disabled={archiving !== null} onClick={() => void archive(food)}>
                      {archiving === food.food_id ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Tap to confirm
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
                      aria-label={`Archive ${food.name}`}
                      title="Archive"
                      disabled={archiving !== null}
                      onClick={() => setConfirming(food.food_id)}
                    >
                      <Archive size={14} aria-hidden />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {editing ? <CustomFoodEditor key={editing.food_id} food={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

interface FormState {
  name: string;
  brand: string;
  servingLabel: string;
  servingGrams: string;
  basis: Basis;
  estimated: boolean;
  values: Record<FieldCode, string>;
}

const blankValues = (): Record<FieldCode, string> => Object.fromEntries(FIELDS.map((f) => [f.code, ''])) as Record<FieldCode, string>;

/** Rounds for an input: up to 2 decimals, no trailing zeros. */
const asText = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '' : String(Math.round(v * 100) / 100));

function formFromDetail(detail: FoodDetailDto): FormState {
  const portion = detail.portions.find((p) => p.is_default) ?? detail.portions[0] ?? null;
  const estimated = detail.is_estimated ?? isEstimatedFood({ verification: detail.verification, source: detail.current_source });
  // Quick estimates were entered per serving; show them that way when a serving is known.
  const basis: Basis = estimated && portion && portion.gram_weight > 0 ? 'per_serving' : 'per_100g';
  const factor = basis === 'per_serving' && portion ? portion.gram_weight / 100 : 1;
  const values = blankValues();
  for (const f of FIELDS) {
    const row = detail.core.find((n) => n.code === f.code);
    values[f.code] = row && row.state !== 'unknown' && row.amount !== null ? asText(row.amount * factor) : '';
  }
  return {
    name: detail.name,
    brand: detail.brand ?? '',
    servingLabel: portion?.label ?? '',
    servingGrams: portion ? asText(portion.gram_weight) : '',
    basis,
    estimated,
    values,
  };
}

/** Edit sheet for one custom food: prefilled from `GET /foods/:id`, saved with `PATCH /foods/:id`. */
function CustomFoodEditor({ food, onClose }: { food: FoodSearchResult; onClose: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.foods
      .get(food.food_id)
      .then((detail) => {
        if (live) setForm(formFromDetail(detail));
      })
      .catch((cause: unknown) => {
        if (live) setLoadError(cause);
      });
    return () => {
      live = false;
    };
  }, [food.food_id]);

  const set = (patch: Partial<FormState>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const grams = form ? toNumber(form.servingGrams) : null;
  const hasServing = form !== null && form.servingLabel.trim() !== '' && grams !== null && grams > 0;
  const anyValue = form !== null && FIELDS.some((f) => toNumber(form.values[f.code]) !== null);
  const ready = form !== null && form.name.trim() !== '' && anyValue && (form.basis === 'per_100g' || hasServing);

  /** Switching basis converts the typed values so the food itself does not change. */
  const switchBasis = (next: Basis) => {
    if (!form || next === form.basis) return;
    if (!(grams !== null && grams > 0)) {
      set({ basis: next });
      return;
    }
    const factor = next === 'per_serving' ? grams / 100 : 100 / grams;
    const values = { ...form.values };
    for (const f of FIELDS) {
      const v = toNumber(values[f.code]);
      values[f.code] = v === null ? '' : asText(v * factor);
    }
    set({ basis: next, values });
  };

  const save = async () => {
    if (!form || !ready) return;
    setBusy(true);
    setError(null);
    // Blank fields are unknown (null), never 0.
    const nutrients: Record<string, number | null> = {};
    for (const f of FIELDS) nutrients[f.code] = toNumber(form.values[f.code]);
    const patch: Partial<CustomFoodInput> = {
      name: form.name.trim(),
      brand: form.brand.trim() === '' ? null : form.brand.trim(),
      basis: form.basis,
      nutrients,
      is_estimated: form.estimated,
      ...(hasServing && grams !== null ? { serving: { label: form.servingLabel.trim(), grams } } : {}),
    };
    try {
      await api.foods.update(food.food_id, patch);
      playSound('log');
      // Refreshes this list and every other reader of the food.
      notifyDataChanged();
      toast.push({ title: `“${patch.name}” updated`, detail: 'Past diary entries stay unchanged', tone: 'ok' });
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
      eyebrow={(form?.estimated ?? isEstimatedFood(food)) ? 'Estimated food' : 'Custom food'}
      title="Edit food"
      width={560}
      footer={
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-[12px] text-ink-3">Past diary entries stay unchanged.</p>
          <button type="button" className="btn btn-quiet min-h-[44px] sm:min-h-[36px]" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary min-h-[44px] sm:min-h-[36px]" disabled={busy || !ready} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Save changes
          </button>
        </div>
      }
    >
      {loadError ? (
        <LoadError error={loadError} what="this food" compact />
      ) : !form ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
            <Field label="Name">
              <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={300} aria-invalid={form.name.trim() === ''} />
            </Field>
            <Field label="Brand · optional">
              <input className="input" value={form.brand} onChange={(e) => set({ brand: e.target.value })} maxLength={200} />
            </Field>
          </div>

          <div className="grid grid-cols-[1fr_110px] gap-3">
            <Field label="Serving">
              <input className="input" value={form.servingLabel} onChange={(e) => set({ servingLabel: e.target.value })} placeholder="1 croissant" maxLength={120} />
            </Field>
            <Field label="Grams">
              <input className="input input-num" inputMode="decimal" value={form.servingGrams} onChange={(e) => set({ servingGrams: e.target.value })} placeholder="—" />
            </Field>
          </div>

          <section className="border-t border-line pt-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <p className="eyebrow">Values</p>
              <Segmented
                label="Values are"
                size="sm"
                value={form.basis}
                onChange={switchBasis}
                tone="accent"
                options={[
                  { value: 'per_serving', label: 'Per serving', tip: 'Values for one serving (needs its grams)' },
                  { value: 'per_100g', label: 'Per 100 g' },
                ]}
              />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {FIELDS.map((f) => (
                <Field key={f.code} label={`${f.label} · ${f.unit}`}>
                  <input
                    className="input input-num"
                    inputMode="decimal"
                    value={form.values[f.code]}
                    placeholder="—"
                    onChange={(e) => set({ values: { ...form.values, [f.code]: e.target.value } })}
                  />
                </Field>
              ))}
            </div>
            <p className="mt-2 text-[11.5px] text-ink-3">Leave a field blank when it isn&apos;t known. It stays “—”, never 0.</p>
            {form.basis === 'per_serving' && !hasServing ? <p className="mt-1 text-[11.5px] text-gold-ink">Per-serving values need a serving name and its grams.</p> : null}
          </section>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 border-t border-line pt-4 text-[13px] text-ink-2 sm:min-h-0">
            <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={form.estimated} onChange={(e) => set({ estimated: e.target.checked })} />
            <span>
              These values are an estimate
              <span className="block text-[11.5px] text-ink-3">Estimates show with “~” and an Est. tag everywhere they are used.</span>
            </span>
          </label>

          {error ? <InlineError error={error} /> : null}
        </div>
      )}
    </Sheet>
  );
}
