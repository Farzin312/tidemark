'use client';

import { Check, Loader2, X } from 'lucide-react';
import { useId, useState } from 'react';
import type { PrepState } from '@cadence/contracts';
import { api, notifyDataChanged, type CustomFoodInput, type FoodSearchResult } from '../../lib/client/api';
import { foodDetailToResult } from '../../lib/client/foods';
import { fmt, toNumber } from '../../lib/client/format';
import { playSound } from '../../lib/client/sound';
import { kcalToDisplay, useUnits } from '../../lib/client/units';
import { cx, InlineError, Segmented } from '../ui/kit';
import { useToast } from '../ui/Toast';

type Mode = 'estimate' | 'label';
type Basis = 'per_serving' | 'per_100g';
type Prep = Extract<PrepState, 'as_packaged' | 'cooked' | 'raw'>;

interface NutrientField {
  code: string;
  label: string;
  unit: string;
  /** Shown only in Label / Exact mode. */
  exact?: boolean;
}

const FIELDS: readonly NutrientField[] = [
  { code: 'energy_kcal', label: 'Calories', unit: 'kcal' },
  { code: 'protein_g', label: 'Protein', unit: 'g' },
  { code: 'carbohydrate_g', label: 'Carbs', unit: 'g' },
  { code: 'fat_g', label: 'Fat', unit: 'g' },
  { code: 'fiber_g', label: 'Fiber', unit: 'g', exact: true },
  { code: 'sugars_g', label: 'Sugars', unit: 'g', exact: true },
  { code: 'sodium_mg', label: 'Sodium', unit: 'mg', exact: true },
];

/** Empty → null (unknown, never 0); anything that isn't a finite number ≥ 0 is invalid. */
function readAmount(text: string): { value: number | null; invalid: boolean } {
  if (text.trim() === '') return { value: null, invalid: false };
  const n = toNumber(text);
  return n === null || !Number.isFinite(n) || n < 0 ? { value: null, invalid: true } : { value: n, invalid: false };
}

/**
 * Create a food without leaving the meal you are building. *Quick estimate* is for something you can't find
 * (a bakery item, a café drink): name, what one portion is and weighs, and the calories you believe — any
 * blank stays unknown and the food is stored as unverified, so it shows `~ Est.` wherever it appears.
 * *Label / Exact* takes values from a Nutrition Facts panel, per serving or per 100 g.
 *
 * On save the new food is handed back as a search result with the portion weight, ready to pick.
 */
export function QuickCustomFood({
  initialName = '',
  initialServingLabel,
  initialGrams,
  initialMode = 'estimate',
  submitVerb = 'add',
  onCreated,
  onCancel,
  className,
}: {
  initialName?: string;
  initialServingLabel?: string;
  initialGrams?: number | null;
  initialMode?: Mode;
  /** What happens after saving, for the button: `Save estimate & add`. */
  submitVerb?: string;
  onCreated: (food: FoodSearchResult, servingGrams: number | null) => void;
  onCancel?: () => void;
  className?: string;
}) {
  const toast = useToast();
  const units = useUnits();
  const uid = useId();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [basis, setBasis] = useState<Basis>('per_serving');
  const [prep, setPrep] = useState<Prep>('as_packaged');
  const [name, setName] = useState(initialName);
  const [brand, setBrand] = useState('');
  const [servingLabel, setServingLabel] = useState(initialServingLabel ?? '1 serving');
  const [gramsText, setGramsText] = useState(initialGrams && initialGrams > 0 ? String(initialGrams) : '100');
  const [values, setValues] = useState<Record<string, string>>({});
  const [alias, setAlias] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const estimate = mode === 'estimate';
  const fields = FIELDS.filter((f) => !f.exact || !estimate);
  const amounts = Object.fromEntries(fields.map((f) => [f.code, readAmount(values[f.code] ?? '')]));
  const invalidCodes = fields.filter((f) => amounts[f.code]?.invalid).map((f) => f.code);
  const knownCount = fields.filter((f) => amounts[f.code]?.value !== null && amounts[f.code]?.value !== undefined).length;
  const grams = readAmount(gramsText);
  // A per-serving entry needs the portion weight to scale; a per-100 g entry treats it as the default portion.
  const gramsNeeded = estimate || basis === 'per_serving';
  const gramsOk = grams.value !== null && grams.value > 0;
  const problem = !name.trim()
    ? 'Name the food'
    : gramsNeeded && !gramsOk
      ? 'Enter the portion weight in grams'
      : !gramsNeeded && grams.invalid
        ? 'Portion weight must be a positive number'
        : invalidCodes.length > 0
          ? 'Values must be numbers ≥ 0'
          : knownCount === 0
            ? 'Enter at least calories or one macro'
            : null;

  const enteredKcal = amounts.energy_kcal?.value ?? null;

  const save = async () => {
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    const servingGrams = gramsOk ? grams.value : null;
    const effectiveBasis: Basis = estimate ? 'per_serving' : basis;
    const nutrients: Record<string, number | null> = {};
    for (const f of fields) nutrients[f.code] = amounts[f.code]?.value ?? null;
    const label = servingLabel.trim() || '1 serving';
    const input: CustomFoodInput = {
      name: name.trim(),
      ...(brand.trim() ? { brand: brand.trim() } : {}),
      preparation_state: prep,
      basis: effectiveBasis,
      nutrients,
      ...(servingGrams !== null ? { serving: { label, grams: servingGrams } } : {}),
      is_estimated: estimate,
      ...(note.trim() ? { source_note: note.trim() } : {}),
      ...(alias.trim() ? { alias: alias.trim() } : {}),
    };
    // Local per-100 g view, used only for codes the server's detail leaves out entirely.
    const scale = effectiveBasis === 'per_serving' && servingGrams ? 100 / servingGrams : 1;
    const fallback = {
      energy_kcal: nutrients.energy_kcal === null || nutrients.energy_kcal === undefined ? null : nutrients.energy_kcal * scale,
      protein_g: nutrients.protein_g === null || nutrients.protein_g === undefined ? null : nutrients.protein_g * scale,
      carbohydrate_g: nutrients.carbohydrate_g === null || nutrients.carbohydrate_g === undefined ? null : nutrients.carbohydrate_g * scale,
      fat_g: nutrients.fat_g === null || nutrients.fat_g === undefined ? null : nutrients.fat_g * scale,
    };
    try {
      const detail = await api.foods.create(input);
      const food = foodDetailToResult(detail, { method: 'alias', fallback, portion: servingGrams !== null ? { label, gram_weight: servingGrams } : null });
      playSound('log');
      notifyDataChanged();
      toast.push({
        title: `“${detail.name}” ${estimate ? 'saved as an estimate' : 'saved'}`,
        detail: alias.trim() ? `Shortcut “${alias.trim()}” matches it next time` : estimate ? 'Shown with ~ until you replace the values' : 'Find it under Custom',
        tone: 'ok',
      });
      onCreated(food, servingGrams ?? food.default_portion?.gram_weight ?? null);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const id = (key: string) => `${uid}-${key}`;

  return (
    <form
      className={cx('animate-enter border-l-2 border-accent bg-surface/45 py-3.5 pl-4 pr-3', className)}
      aria-label={estimate ? 'Quick estimate' : 'Custom food from label'}
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void save();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <Segmented
          size="sm"
          label="How you know the values"
          value={mode}
          onChange={setMode}
          tone="accent"
          options={[
            { value: 'estimate', label: 'Quick estimate' },
            { value: 'label', label: 'Label / Exact' },
          ]}
        />
        {onCancel ? (
          <button type="button" className="btn btn-quiet btn-icon btn-sm min-h-[44px] min-w-[44px] shrink-0 sm:min-h-[32px] sm:min-w-[32px]" aria-label="Close custom food" onClick={onCancel}>
            <X size={14} aria-hidden />
          </button>
        ) : null}
      </div>
      <p className="mt-1.5 text-[12px] leading-snug text-ink-3">
        {estimate ? 'Your best guess for one portion. Leave anything you don’t know blank — it stays unknown, not 0.' : 'Copy from the Nutrition Facts panel. Blank fields stay unknown.'}
      </p>

      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-[1.4fr_1fr]">
        <label className="block" htmlFor={id('name')}>
          <span className="label">Name</span>
          <input id={id('name')} className="input min-h-[44px] sm:min-h-0" value={name} onChange={(e) => setName(e.target.value)} placeholder="Mini croissants" autoComplete="off" required />
        </label>
        <label className="block" htmlFor={id('brand')}>
          <span className="label">
            Brand <span className="font-normal text-ink-3">· optional</span>
          </span>
          <input id={id('brand')} className="input min-h-[44px] sm:min-h-0" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Store or maker" autoComplete="off" />
        </label>
      </div>

      {!estimate ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="eyebrow">Values are</span>
          <Segmented
            size="sm"
            label="Nutrient basis"
            value={basis}
            onChange={setBasis}
            options={[
              { value: 'per_serving', label: 'Per serving' },
              { value: 'per_100g', label: 'Per 100 g' },
            ]}
          />
        </div>
      ) : null}

      <div className="mt-3 grid grid-cols-[1fr_auto] gap-2.5">
        <label className="block" htmlFor={id('serving')}>
          <span className="label">{estimate || basis === 'per_serving' ? 'One portion is' : 'Default portion'}</span>
          <input id={id('serving')} className="input min-h-[44px] sm:min-h-0" value={servingLabel} onChange={(e) => setServingLabel(e.target.value)} placeholder="2 mini croissants" autoComplete="off" />
        </label>
        <label className="block" htmlFor={id('grams')}>
          <span className="label">
            Weighs{!gramsNeeded ? <span className="font-normal text-ink-3"> · optional</span> : null}
          </span>
          <span className="flex items-center gap-1.5">
            <input
              id={id('grams')}
              className={cx('input input-num min-h-[44px] !w-[92px] sm:min-h-0', ((gramsNeeded && !gramsOk) || grams.invalid) && '!border-gold')}
              inputMode="decimal"
              value={gramsText}
              onChange={(e) => setGramsText(e.target.value)}
              aria-label="Portion weight in grams"
            />
            <span className="text-[11.5px] text-ink-3">g</span>
          </span>
        </label>
      </div>

      <fieldset className="mt-3">
        <legend className="label">
          {estimate ? 'Estimated for that portion' : basis === 'per_serving' ? 'Per serving' : 'Per 100 g'}
          {units.energy_unit === 'kJ' && enteredKcal !== null ? (
            <span className="num ml-2 font-normal text-ink-3">≈ {fmt(kcalToDisplay(enteredKcal, 'kJ'))} kJ</span>
          ) : null}
        </legend>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {fields.map((f) => {
            const invalid = amounts[f.code]?.invalid ?? false;
            const labelTone =
              f.code === 'protein_g'
                ? 'text-accent-ink'
                : f.code === 'carbohydrate_g'
                  ? 'text-coral-ink'
                  : f.code === 'fat_g'
                    ? 'text-gold-ink'
                    : f.code === 'fiber_g'
                      ? 'text-cobalt-ink'
                      : 'text-ink-2';
            return (
              <label key={f.code} className="block" htmlFor={id(f.code)}>
                <span className={cx('mb-1 block text-[11.5px] font-semibold', labelTone)}>
                  {f.label} <span className="font-normal text-ink-3">{f.unit}</span>
                </span>
                <input
                  id={id(f.code)}
                  className={cx('input input-num min-h-[44px] sm:min-h-0', invalid && '!border-gold')}
                  inputMode="decimal"
                  placeholder="—"
                  value={values[f.code] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.code]: e.target.value }))}
                  aria-invalid={invalid || undefined}
                />
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="eyebrow">Basis</span>
        <Segmented
          size="sm"
          label="Preparation basis"
          value={prep}
          onChange={setPrep}
          options={[
            { value: 'as_packaged', label: 'Ready to eat' },
            { value: 'cooked', label: 'Cooked' },
            { value: 'raw', label: 'Raw' },
          ]}
        />
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="block" htmlFor={id('alias')}>
          <span className="label">
            Shortcut phrase <span className="font-normal text-ink-3">· optional</span>
          </span>
          <input id={id('alias')} className="input min-h-[44px] sm:min-h-0" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="my croissants" autoComplete="off" maxLength={80} />
        </label>
        <label className="block" htmlFor={id('note')}>
          <span className="label">
            Note <span className="font-normal text-ink-3">· optional</span>
          </span>
          <input id={id('note')} className="input min-h-[44px] sm:min-h-0" value={note} onChange={(e) => setNote(e.target.value)} placeholder={estimate ? 'Package estimate' : 'From the label'} autoComplete="off" maxLength={200} />
        </label>
      </div>

      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
          <p className="mt-1 text-[11.5px] text-ink-3">Nothing was saved.</p>
        </div>
      ) : null}

      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary min-h-[44px] sm:min-h-0" disabled={problem !== null || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Check size={14} aria-hidden />}
          {estimate ? 'Save estimate' : 'Save food'} &amp; {submitVerb}
        </button>
        {onCancel ? (
          <button type="button" className="btn btn-quiet min-h-[44px] sm:min-h-0" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        ) : null}
        {problem && name.trim() ? <span className="text-[12px] font-medium text-gold-ink">{problem}</span> : null}
      </div>
    </form>
  );
}
