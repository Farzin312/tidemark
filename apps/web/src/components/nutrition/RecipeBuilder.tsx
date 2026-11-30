'use client';

import { computeRecipeProfile } from '@cadence/domain';
import { Flame, Loader2, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, notifyDataChanged, type FoodSearchResult } from '../../lib/client/api';
import { clamp, fmt, toNumber, uuid } from '../../lib/client/format';
import { Num } from '../ui/Num';
import { Field, InlineError, SectionHead, Sheet } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { FoodSearch } from './FoodSearch';

interface Ingredient {
  id: string;
  food: FoodSearchResult;
  grams: number | null;
}

const KEYS = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g'] as const;

/**
 * Moisture-Loss Recipe Builder. Raw ingredient grams in, measured cooked weight out; the domain engine
 * redistributes the batch nutrients over the cooked weight, so per-100 g and per-serving update live.
 */
export function RecipeBuilder({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [servings, setServings] = useState<number | null>(4);
  const [items, setItems] = useState<Ingredient[]>([]);
  const [cooked, setCooked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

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
        ingredients: valid.map((i) => ({ grams: i.grams ?? 0, per100g: { ...i.food.per_100g } })),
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

  const reset = () => {
    setName('');
    setServings(4);
    setItems([]);
    setCooked(null);
    setError(null);
  };

  const save = async () => {
    if (!name.trim() || valid.length === 0 || !servings) return;
    setBusy(true);
    setError(null);
    try {
      await api.recipes.create({
        name: name.trim(),
        servings,
        yield_basis: basis,
        ...(cookedWeight !== null ? { total_cooked_weight_g: cookedWeight } : {}),
        ingredients: valid.map((i) => ({
          food_id: i.food.food_id,
          quantity: i.grams ?? 0,
          unit: 'g',
          ...(i.food.preparation_state !== 'unspecified' ? { preparation_state: i.food.preparation_state } : {}),
        })),
      });
      notifyDataChanged();
      toast.push({ title: `Recipe “${name.trim()}” saved`, detail: servingG ? `${fmt(servingG)} g per serving` : undefined, tone: 'ok' });
      reset();
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      eyebrow="Recipe Builder"
      title="Raw in, cooked out."
      width={640}
      footer={
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-[12px] text-ink-3">{valid.length} ingredient{valid.length === 1 ? '' : 's'} · saved as a reusable food</p>
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim() || valid.length === 0 || !servings} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : null} Save recipe
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
          <Field label="Recipe name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Turkey chili" />
          </Field>
          <Field label="Servings">
            <input className="input input-num" inputMode="decimal" defaultValue={4} onChange={(e) => setServings(toNumber(e.target.value))} />
          </Field>
        </div>

        <section>
          <SectionHead index="01" title="Raw ingredients" sub="Weigh each ingredient before cooking." />
          <FoodSearch onPick={(food) => setItems((list) => [...list, { id: uuid(), food, grams: food.default_portion ? Math.round(food.default_portion.gram_weight) : 100 }])} actionLabel="Add" placeholder="Add an ingredient…" />
          {items.length > 0 ? (
            <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
              {items.map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                  <p className="min-w-0 flex-1 truncate text-[13.5px] text-ink">
                    {i.food.name}
                    <span className="ml-2 text-[10.5px] font-bold uppercase tracking-[0.08em] text-ink-3">{i.food.preparation_state === 'unspecified' ? 'basis unknown' : i.food.preparation_state.replace('_', ' ')}</span>
                  </p>
                  <input
                    className="input input-sm input-num !w-[78px]"
                    inputMode="decimal"
                    aria-label={`Grams of ${i.food.name}`}
                    defaultValue={i.grams ?? ''}
                    onChange={(e) => {
                      const g = toNumber(e.target.value);
                      setItems((list) => list.map((x) => (x.id === i.id ? { ...x, grams: g } : x)));
                    }}
                  />
                  <span className="text-[11.5px] text-ink-3">g</span>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove ${i.food.name}`} onClick={() => setItems((list) => list.filter((x) => x.id !== i.id))}>
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section>
          <SectionHead index="02" title="Cooked yield" sub="Weigh the finished batch. Leave empty to assume no moisture change." />
          <div className="flex flex-wrap items-end gap-3">
            <label>
              <span className="label">Cooked weight</span>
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
                  Drag to match the scale · <span className="num">{fmt(effectiveCooked)}</span> g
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
              <Flame size={14} className="text-accent-ink" aria-hidden />
              {gained ? 'Water absorbed' : 'Moisture loss'}{' '}
              <span className="text-[17px] font-medium text-ink">
                <Num value={loss === null ? null : Math.abs(loss)} decimals={1} unit="%" unknownTip="Needs a measured cooked weight" />
              </span>
            </span>
            {rawKcal100 !== null && per100?.energy_kcal != null ? (
              <span>
                Energy density <span className="num">{fmt(rawKcal100)}</span> → <span className="num font-semibold text-ink">{fmt(per100.energy_kcal)}</span> kcal / 100 g
              </span>
            ) : null}
          </p>
          {cookedWeight === null && raw > 0 ? (
            <p className="mt-1.5 text-[11.5px] leading-snug text-attn">No cooked weight yet, so per-100 g values assume the batch weighs the same cooked as raw. That is usually wrong by 10–35% for meat and the other way for grains.</p>
          ) : null}
        </section>

        <section>
          <SectionHead index="03" title="Yield" />
          <div className="grid grid-cols-2 gap-3">
            <YieldCard title="Per 100 g cooked" values={per100} />
            <YieldCard title={servingG ? `Per serving · ${fmt(servingG)} g` : 'Per serving'} values={perServing} />
          </div>
        </section>
        {error ? <InlineError error={error} /> : null}
      </div>
    </Sheet>
  );
}

function WeightBar({ label, grams, max, lost = 0, assumed = false }: { label: string; grams: number; max: number; lost?: number; assumed?: boolean }) {
  const pct = max > 0 ? (grams / max) * 100 : 0;
  const lostPct = max > 0 ? (lost / max) * 100 : 0;
  return (
    <div className="grid grid-cols-[58px_1fr_78px] items-center gap-3">
      <span className="eyebrow !text-[10px]">{label}</span>
      <div className="flex h-5 overflow-hidden rounded-md bg-line">
        <div className="h-full transition-[width] duration-500 ease-spring" style={{ width: `${pct}%`, background: assumed ? 'var(--ink-3)' : 'var(--ink)' }} />
        {lostPct > 0 ? <div className="hatch h-full transition-[width] duration-500 ease-spring" style={{ width: `${lostPct}%` }} title={`${fmt(lost)} g lost as steam`} /> : null}
      </div>
      <span className="num text-right text-[12.5px] text-ink">{grams > 0 ? `${fmt(grams)} g` : '—'}</span>
    </div>
  );
}

function YieldCard({ title, values }: { title: string; values: Record<string, number | null> | null }) {
  const label: Record<(typeof KEYS)[number], string> = { energy_kcal: 'kcal', protein_g: 'Protein', carbohydrate_g: 'Carbs', fat_g: 'Fat' };
  return (
    <div className="panel-sunk px-3.5 py-3">
      <p className="eyebrow !text-[10px]">{title}</p>
      <dl className="mt-2 space-y-1.5">
        {KEYS.map((k) => (
          <div key={k} className="flex items-baseline justify-between gap-2 text-[13px]">
            <dt className="text-ink-2">{label[k]}</dt>
            <dd className={k === 'energy_kcal' ? 'text-[18px] font-medium text-ink' : 'text-ink'}>
              <Num value={values ? (values[k] ?? null) : null} decimals={k === 'energy_kcal' ? 0 : 1} unit={k === 'energy_kcal' ? undefined : 'g'} unknownTip={values ? undefined : 'Add ingredients to see the yield'} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
