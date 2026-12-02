'use client';

import { ClipboardPaste, CopyPlus, Layers, Loader2, ShoppingBasket, Trash2, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MealSlot, PrepState } from '@cadence/contracts';
import { api, notifyDataChanged, runUndo, type FoodSearchResult, type MealInput } from '../../lib/client/api';
import { supportsCookedRawToggle } from '../../lib/client/foods';
import { addDays, fmtDate, SLOT_LABEL, slotForHour, toNumber, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { copyDay, mealsFromEntries } from '../../lib/client/repeat';
import { playSound } from '../../lib/client/sound';
import { countFoodPhrases, gramsFor, macrosFor, stageFromText, sumMacros, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { energyValue, useUnits } from '../../lib/client/units';
import { VoiceRecorder } from '../coach/VoiceRecorder';
import { Num } from '../ui/Num';
import { cx, InlineError, SectionHead, Segmented, Sheet } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { FoodSearch, preferredGrams } from './FoodSearch';
import { PrepSplit } from './PrepSplit';
import { PrepToggle, StagingList } from './StagingList';

type Tab = 'paste' | 'cart' | 'copy';
const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];
const CART_UNITS = ['g', 'oz', 'cup', 'serving'] as const;

const SAMPLE = `breakfast: 80g oats, 250ml milk, 1 banana
lunch: 180g cooked rice; 150g cooked chicken breast; 10g olive oil
snack: 200g greek yogurt`;

/** Bulk add — three ways to log many things in one atomic write. */
export function BulkStudio({ open, onClose, date }: { open: boolean; onClose: () => void; date: string }) {
  const [tab, setTab] = useState<Tab>('paste');
  return (
    <Sheet open={open} onClose={onClose} eyebrow={fmtDate(date)} title="Bulk add" width={640}>
      <div role="tablist" aria-label="Bulk add method" className="seg mb-5 !flex w-full !flex-nowrap">
        {(
          [
            { id: 'paste', label: 'Paste', icon: ClipboardPaste },
            { id: 'cart', label: 'Search', icon: ShoppingBasket },
            { id: 'copy', label: 'Copy', icon: CopyPlus },
          ] as const
        ).map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} data-on={tab === t.id} onClick={() => setTab(t.id)} className="seg-opt min-w-0 flex-1">
            <t.icon size={15} className={cx('shrink-0', tab === t.id && 'text-accent-ink')} aria-hidden />
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'paste' ? <PasteTab date={date} /> : tab === 'cart' ? <CartTab date={date} /> : <CopyTab date={date} />}
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────────── 1 · Smart Bulk Paste / Voice

function PasteTab({ date }: { date: string }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [staged, setStaged] = useState<{ key: string; rows: StagedRow[] } | null>(null);
  const phrases = text.trim() ? countFoodPhrases(text) : 0;

  const stage = () => {
    const now = new Date();
    const rows = stageFromText(text, slotForHour(now.getHours() + now.getMinutes() / 60));
    setStaged({ key: uuid(), rows });
  };

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-ink-3">
        One item per line, or prefix with <span className="num font-semibold text-ink-2">lunch:</span>.
      </p>
      <textarea
        className="input num !min-h-[150px] !text-[13px]"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={SAMPLE}
        aria-label="Meals to stage"
        spellCheck={false}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={stage} disabled={phrases === 0}>
          <Wand2 size={15} aria-hidden /> Review <span className="num">{phrases}</span> item{phrases === 1 ? '' : 's'}
        </button>
        <VoiceRecorder onTranscript={(t) => setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${t.text}` : t.text))} label="Dictate" />
        {text === '' ? (
          <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={() => setText(SAMPLE)}>
            Example
          </button>
        ) : (
          <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={() => { setText(''); setStaged(null); }}>
            Clear
          </button>
        )}
      </div>
      {staged ? (
        staged.rows.length > 0 ? (
          <div className="border-t border-line pt-4">
            <SectionHead title="Review" />
            <StagingList
              key={staged.key}
              initialRows={staged.rows}
              date={date}
              onCommitted={() => setText('')}
              onUndo={async (ref) => {
                try {
                  await runUndo(ref);
                  notifyDataChanged();
                } catch (error) {
                  toast.fail("Couldn't undo", error);
                  throw error;
                }
              }}
            />
          </div>
        ) : (
          <p className="border-t border-line pt-3 text-[12.5px] text-ink-3">No food and quantity found. Try “180g cooked rice”.</p>
        )
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 2 · Multi-Select Pantry Cart

interface CartRow {
  id: string;
  food: FoodSearchResult;
  quantity: number | null;
  unit: (typeof CART_UNITS)[number];
  prep: PrepState;
  slot: MealSlot;
}

function CartTab({ date }: { date: string }) {
  const toast = useToast();
  const units = useUnits();
  const [cart, setCart] = useState<CartRow[]>([]);
  const [slot, setSlot] = useState<MealSlot>(() => slotForHour(new Date().getHours()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const patch = (id: string, change: Partial<CartRow>) => setCart((list) => list.map((r) => (r.id === id ? { ...r, ...change } : r)));
  const add = (food: FoodSearchResult, grams?: number | null) =>
    setCart((list) => [
      ...list,
      {
        id: uuid(),
        food,
        quantity: grams !== undefined && grams !== null && grams > 0 ? Math.round(grams) : preferredGrams(food),
        unit: 'g',
        prep: food.preparation_state === 'cooked' || food.preparation_state === 'raw' ? food.preparation_state : 'unspecified',
        slot,
      },
    ]);

  const computed = useMemo(
    () =>
      cart.map((row) => {
        const g = gramsFor(row.quantity, row.unit, row.food);
        return { row, grams: g, macros: macrosFor(row.food.per_100g as MacroLine, g.grams) };
      }),
    [cart],
  );
  const sum = useMemo(() => sumMacros(computed.map((c) => c.macros)), [computed]);
  const picked = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of cart) m.set(r.food.food_id, (m.get(r.food.food_id) ?? 0) + 1);
    return m;
  }, [cart]);
  const ready = cart.filter((r) => r.quantity !== null && r.quantity > 0);

  const commit = async () => {
    const bySlot = new Map<MealSlot, MealInput>();
    for (const r of ready) {
      const meal = bySlot.get(r.slot) ?? { logged_date: date, meal_slot: r.slot, items: [] };
      meal.items.push({ food_id: r.food.food_id, quantity: r.quantity ?? 0, unit: r.unit, ...(r.prep !== 'unspecified' ? { preparation_state: r.prep } : {}) });
      bySlot.set(r.slot, meal);
    }
    const meals = [...bySlot.values()];
    if (meals.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.meals.bulk(meals);
      playSound('log');
      notifyDataChanged();
      toast.push({ title: `Logged ${ready.length} item${ready.length === 1 ? '' : 's'} in ${meals.length} meal${meals.length === 1 ? '' : 's'}`, tone: 'ok', undo: res?.undo ?? null });
      setCart([]);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="label !mb-0">Add to</span>
        <Segmented size="sm" label="Default slot" value={slot} onChange={setSlot} tone="accent" options={SLOTS.slice(0, 4).map((s) => ({ value: s, label: SLOT_LABEL[s] ?? s }))} />
      </div>
      <FoodSearch onPick={add} picked={picked} actionLabel="Add" mealSlot={slot} allowCreate />

      <div className="border-t border-line pt-4">
        <SectionHead
          title={
            <>
              Cart · <span className="num">{cart.length}</span>
            </>
          }
          aside={
            cart.length > 0 ? (
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCart([])}>
                Empty
              </button>
            ) : null
          }
        />
        {cart.length === 0 ? (
          <p className="py-2 text-[12.5px] text-ink-3">Search and tap Add to stage items across slots.</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {computed.map(({ row, grams, macros }) => {
              const basisMismatch = row.prep !== 'unspecified' && row.food.preparation_state !== 'unspecified' && row.prep !== row.food.preparation_state;
              const showPrep = supportsCookedRawToggle({
                food_name: row.food.name,
                preparation_state: row.prep !== 'unspecified' ? row.prep : row.food.preparation_state,
              });
              return (
                <li key={row.id} className="py-3.5">
                  <div className="flex items-start gap-2">
                    <p className="min-w-0 flex-1 text-[14px] font-semibold leading-snug text-ink">
                      {row.food.name}
                      {row.food.brand ? <span className="ml-1.5 font-normal text-ink-3">{row.food.brand}</span> : null}
                    </p>
                    <button type="button" className="btn btn-quiet btn-icon btn-sm -mr-1 -mt-1 shrink-0" aria-label={`Remove ${row.food.name}`} onClick={() => setCart((list) => list.filter((r) => r.id !== row.id))}>
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      className="input input-sm input-num !w-[76px]"
                      inputMode="decimal"
                      aria-label="Quantity"
                      defaultValue={row.quantity ?? ''}
                      onChange={(e) => patch(row.id, { quantity: toNumber(e.target.value) })}
                    />
                    <div role="radiogroup" aria-label="Unit" className="seg" data-size="sm">
                      {CART_UNITS.map((u) => (
                        <button key={u} type="button" role="radio" aria-checked={row.unit === u} data-on={row.unit === u} onClick={() => patch(row.id, { unit: u })} className="seg-opt num">
                          {u}
                        </button>
                      ))}
                    </div>
                    {showPrep ? <PrepToggle value={row.prep === 'unspecified' ? null : row.prep} onChange={(p) => patch(row.id, { prep: p })} /> : null}
                    <select className="input input-sm !w-auto" aria-label="Meal slot" value={row.slot} onChange={(e) => patch(row.id, { slot: e.target.value as MealSlot })}>
                      {SLOTS.map((s) => (
                        <option key={s} value={s}>
                          {SLOT_LABEL[s]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
                    <span className="text-ink-3">
                      <Num value={grams.grams} unit="g" estimated={grams.estimated} why={grams.note ?? undefined} unknownTip={grams.note ?? 'Enter a quantity'} />
                    </span>
                    <span className="font-semibold text-ink">
                      <Num value={energyValue(macros.energy_kcal, units)} unit={units.energy_unit} />
                    </span>
                    <span>
                      <span className="font-semibold text-accent-ink">P</span> <Num value={macros.protein_g} decimals={1} />
                    </span>
                    <span>
                      <span className="font-semibold text-coral-ink">C</span> <Num value={macros.carbohydrate_g} decimals={1} />
                    </span>
                    <span>
                      <span className="font-semibold text-gold-ink">F</span> <Num value={macros.fat_g} decimals={1} />
                    </span>
                  </p>
                  {basisMismatch ? (
                    <p className="mt-1.5 text-[11.5px] leading-snug text-gold-ink">
                      Marked {row.prep}; database entry is {row.food.preparation_state.replace('_', ' ')} (resolved on commit).
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {cart.length > 0 ? (
        <div className="sticky bottom-0 -mx-5 -mb-5 border-t border-line bg-elevated px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:-mx-7 sm:px-7">
          <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px] text-ink-2">
            <span className="text-[19px] font-semibold tracking-[-0.02em] text-ink">
              <Num value={energyValue(sum.totals.energy_kcal, units)} unit={units.energy_unit} partial={{ known: sum.known.energy_kcal, total: sum.count }} />
            </span>
            <span>
              <span className="font-semibold text-accent-ink">P</span> <Num value={sum.totals.protein_g} decimals={0} unit="g" partial={{ known: sum.known.protein_g, total: sum.count }} />
            </span>
            <span>
              <span className="font-semibold text-coral-ink">C</span> <Num value={sum.totals.carbohydrate_g} decimals={0} unit="g" partial={{ known: sum.known.carbohydrate_g, total: sum.count }} />
            </span>
            <span>
              <span className="font-semibold text-gold-ink">F</span> <Num value={sum.totals.fat_g} decimals={0} unit="g" partial={{ known: sum.known.fat_g, total: sum.count }} />
            </span>
          </p>
          {error ? (
            <div className="mt-2">
              <InlineError error={error} />
            </div>
          ) : null}
          <button type="button" className="btn btn-primary btn-lg mt-2.5 w-full" disabled={busy || ready.length === 0} onClick={() => void commit()}>
            {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Layers size={16} aria-hidden />} Log <span className="num">{ready.length}</span> item{ready.length === 1 ? '' : 's'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 3 · Copy & Batch Prep

function CopyTab({ date }: { date: string }) {
  const toast = useToast();
  const [from, setFrom] = useState(() => addDays(date, -1));
  const [slot, setSlot] = useState<MealSlot | 'all'>('all');
  const [busy, setBusy] = useState(false);
  const source = useApi(`nutrition:${from}`, (s) => api.nutrition.day(from, s));
  const preview = source.data ? mealsFromEntries(source.data.entries, date, slot === 'all' ? undefined : slot) : [];
  const items = preview.reduce((n, m) => n + m.items.length, 0);

  const run = async () => {
    setBusy(true);
    try {
      const res = await copyDay(from, date, slot === 'all' ? undefined : slot);
      if (res.meals === 0) toast.push({ title: 'Nothing to copy', detail: `No meals on ${fmtDate(from)}`, tone: 'attn' });
      else {
        playSound('log');
        notifyDataChanged();
        toast.push({ title: `Copied ${res.meals} meal${res.meals === 1 ? '' : 's'}`, detail: `${fmtDate(from)} → ${fmtDate(date)}`, tone: 'ok', undo: res.undo });
      }
    } catch (error) {
      toast.fail('Nothing was copied', error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-7">
      <section>
        <SectionHead title="Copy meals" />
        <div className="flex flex-wrap items-end gap-3">
          <label>
            <span className="label">From</span>
            <input className="input num !w-auto" type="date" value={from} max={addDays(date, 365)} onChange={(e) => (e.target.value ? setFrom(e.target.value) : undefined)} />
          </label>
          <div className="flex flex-wrap gap-1.5 pb-1">
            <button type="button" className="pill" data-on={from === addDays(date, -1)} data-tone="accent" onClick={() => setFrom(addDays(date, -1))}>
              Day before
            </button>
            <button type="button" className="pill" data-on={from === addDays(date, -7)} data-tone="accent" onClick={() => setFrom(addDays(date, -7))}>
              Week before
            </button>
          </div>
        </div>
        <div className="mt-3">
          <Segmented
            size="sm"
            label="Which meals"
            value={slot}
            onChange={setSlot}
            tone="accent"
            options={[{ value: 'all' as const, label: 'Whole day' }, ...SLOTS.slice(0, 4).map((s) => ({ value: s, label: SLOT_LABEL[s] ?? s }))]}
          />
        </div>
        <p className="mt-3 text-[12.5px] text-ink-2">
          {source.error && !source.data ? (
            <span className="text-gold-ink">Couldn&apos;t load {fmtDate(from)}.</span>
          ) : source.initial ? (
            'Loading…'
          ) : (
            <>
              <span className="num font-semibold text-ink">{preview.length}</span> meal{preview.length === 1 ? '' : 's'} · <span className="num font-semibold text-ink">{items}</span> item{items === 1 ? '' : 's'} on {fmtDate(from)}
            </>
          )}
        </p>
        <button type="button" className="btn btn-primary mt-3" disabled={busy || (source.data !== null && preview.length === 0)} onClick={() => void run()}>
          {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <CopyPlus size={15} aria-hidden />} Copy to {fmtDate(date)}
        </button>
      </section>

      <section className="border-t border-line pt-5">
        <SectionHead title="Batch prep" />
        <PrepSplit startDate={date} />
      </section>
    </div>
  );
}
