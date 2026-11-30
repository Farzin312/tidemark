'use client';

import { ClipboardPaste, CopyPlus, Layers, Loader2, ShoppingBasket, Trash2, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MealSlot, PrepState } from '@cadence/contracts';
import { api, notifyDataChanged, runUndo, type FoodSearchResult, type MealInput } from '../../lib/client/api';
import { addDays, fmtDate, SLOT_LABEL, slotForHour, toNumber, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { copyDay, mealsFromEntries } from '../../lib/client/repeat';
import { countFoodPhrases, gramsFor, macrosFor, stageFromText, sumMacros, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { VoiceRecorder } from '../coach/VoiceRecorder';
import { Num } from '../ui/Num';
import { cx, InlineError, SectionHead, Segmented, Sheet } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { FoodSearch } from './FoodSearch';
import { PrepSplit } from './PrepSplit';
import { PrepToggle, StagingList } from './StagingList';

type Tab = 'paste' | 'cart' | 'copy';
const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];
const CART_UNITS = ['g', 'oz', 'cup', 'serving'] as const;

const SAMPLE = `breakfast: 80g oats, 250ml milk, 1 banana
lunch: 180g cooked rice; 150g cooked chicken breast; 10g olive oil
snack: 200g greek yogurt`;

/** Bulk Add Studio — three ways to log many things in one atomic write. */
export function BulkStudio({ open, onClose, date }: { open: boolean; onClose: () => void; date: string }) {
  const [tab, setTab] = useState<Tab>('paste');
  return (
    <Sheet open={open} onClose={onClose} eyebrow={`Bulk Add Studio · ${fmtDate(date)}`} title="Log a lot, in one go." width={640}>
      <div role="tablist" aria-label="Bulk add method" className="-mx-1 mb-5 grid grid-cols-3 gap-1 rounded-2xl bg-surface p-1">
        {(
          [
            { id: 'paste', label: 'Smart Paste / Voice', icon: ClipboardPaste },
            { id: 'cart', label: 'Pantry Cart', icon: ShoppingBasket },
            { id: 'copy', label: 'Copy & Batch Prep', icon: CopyPlus },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cx(
              'flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[11.5px] font-bold leading-tight transition-colors sm:flex-row sm:gap-2 sm:text-[12.5px]',
              tab === t.id ? 'bg-bg text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
            )}
          >
            <t.icon size={15} className={tab === t.id ? 'text-accent-ink' : ''} aria-hidden />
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
      <p className="text-[13px] leading-relaxed text-ink-2">
        Paste or dictate a whole day. One food per line, or split with semicolons and commas. Start a line with <span className="num">lunch:</span> to set its slot. Nothing is written until you commit.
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
          <Wand2 size={15} /> Stage <span className="num">{phrases}</span> item{phrases === 1 ? '' : 's'}
        </button>
        <VoiceRecorder onTranscript={(t) => setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${t.text}` : t.text))} label="Dictate" />
        {text === '' ? (
          <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={() => setText(SAMPLE)}>
            Use example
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
            <SectionHead index="→" title="Staging" sub="Check the match, grams and basis for each row. Unmatched rows are resolved by the server on commit." />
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
                  toast.fail("Couldn't undo that", error);
                  throw error;
                }
              }}
            />
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-line-strong px-3 py-3 text-[12.5px] text-ink-3">Couldn&apos;t find a food and quantity in that text. Try “180g cooked rice”.</p>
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
  const [cart, setCart] = useState<CartRow[]>([]);
  const [slot, setSlot] = useState<MealSlot>(() => slotForHour(new Date().getHours()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const patch = (id: string, change: Partial<CartRow>) => setCart((list) => list.map((r) => (r.id === id ? { ...r, ...change } : r)));
  const add = (food: FoodSearchResult) =>
    setCart((list) => [
      ...list,
      {
        id: uuid(),
        food,
        quantity: food.default_portion ? Math.round(food.default_portion.gram_weight) : 100,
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
      notifyDataChanged();
      toast.push({ title: `Logged ${ready.length} item${ready.length === 1 ? '' : 's'} in ${meals.length} meal${meals.length === 1 ? '' : 's'}`, detail: 'One atomic write', tone: 'ok', undo: res?.undo ?? null });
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
        <span className="label !mb-0">New items go to</span>
        <Segmented size="sm" label="Default slot" value={slot} onChange={setSlot} options={SLOTS.slice(0, 4).map((s) => ({ value: s, label: SLOT_LABEL[s] ?? s }))} />
      </div>
      <FoodSearch onPick={add} picked={picked} actionLabel="Add" />

      <div className="border-t border-line pt-4">
        <SectionHead
          index={String(cart.length).padStart(2, '0')}
          title="Cart"
          aside={
            cart.length > 0 ? (
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCart([])}>
                Empty
              </button>
            ) : null
          }
        />
        {cart.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line-strong px-3 py-4 text-center text-[12.5px] text-ink-3">Search above and tap Add — pick as many as you like, then set amounts here.</p>
        ) : (
          <ul className="space-y-2.5">
            {computed.map(({ row, grams, macros }) => {
              const basisMismatch = row.prep !== 'unspecified' && row.food.preparation_state !== 'unspecified' && row.prep !== row.food.preparation_state;
              return (
                <li key={row.id} className="rounded-2xl border border-line px-3 py-3">
                  <div className="flex items-start gap-2">
                    <p className="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug text-ink">
                      {row.food.name}
                      {row.food.brand ? <span className="ml-1.5 font-normal text-ink-3">{row.food.brand}</span> : null}
                    </p>
                    <button type="button" className="btn btn-quiet btn-icon btn-sm -mr-1 -mt-1" aria-label={`Remove ${row.food.name}`} onClick={() => setCart((list) => list.filter((r) => r.id !== row.id))}>
                      <Trash2 size={14} />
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
                    <div role="radiogroup" aria-label="Unit" className="inline-flex overflow-hidden rounded-full border border-line-strong">
                      {CART_UNITS.map((u) => (
                        <button
                          key={u}
                          type="button"
                          role="radio"
                          aria-checked={row.unit === u}
                          onClick={() => patch(row.id, { unit: u })}
                          className={cx('num h-[32px] px-2.5 text-[11.5px] font-semibold transition-colors', row.unit === u ? 'bg-ink text-bg' : 'text-ink-3 hover:text-ink')}
                        >
                          {u}
                        </button>
                      ))}
                    </div>
                    <PrepToggle value={row.prep === 'unspecified' ? null : row.prep} onChange={(p) => patch(row.id, { prep: p })} />
                    <select className="input input-sm !w-auto" aria-label="Meal slot" value={row.slot} onChange={(e) => patch(row.id, { slot: e.target.value as MealSlot })}>
                      {SLOTS.map((s) => (
                        <option key={s} value={s}>
                          {SLOT_LABEL[s]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-2">
                    <span>
                      <Num value={grams.grams} unit="g" estimated={grams.estimated} why={grams.note ?? undefined} unknownTip={grams.note ?? 'Enter a quantity'} />
                    </span>
                    <span>
                      <Num value={macros.energy_kcal} unit="kcal" />
                    </span>
                    <span>
                      P <Num value={macros.protein_g} decimals={1} />
                    </span>
                    <span>
                      C <Num value={macros.carbohydrate_g} decimals={1} />
                    </span>
                    <span>
                      F <Num value={macros.fat_g} decimals={1} />
                    </span>
                  </p>
                  {basisMismatch ? (
                    <p className="mt-1.5 text-[11.5px] leading-snug text-attn">
                      This entry is a {row.food.preparation_state} food but you marked the portion {row.prep}. The server will look for the {row.prep} equivalent on commit; the preview above still uses the {row.food.preparation_state} values.
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {cart.length > 0 ? (
        <div className="sticky bottom-0 -mx-5 border-t border-line bg-elevated px-5 py-3 sm:-mx-7 sm:px-7">
          <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px] text-ink-2">
            <span className="text-[19px] font-medium tracking-[-0.02em] text-ink">
              <Num value={sum.totals.energy_kcal} unit="kcal" partial={{ known: sum.known.energy_kcal, total: sum.count }} />
            </span>
            <span>
              P <Num value={sum.totals.protein_g} decimals={0} unit="g" partial={{ known: sum.known.protein_g, total: sum.count }} />
            </span>
            <span>
              C <Num value={sum.totals.carbohydrate_g} decimals={0} unit="g" partial={{ known: sum.known.carbohydrate_g, total: sum.count }} />
            </span>
            <span>
              F <Num value={sum.totals.fat_g} decimals={0} unit="g" partial={{ known: sum.known.fat_g, total: sum.count }} />
            </span>
          </p>
          {error ? (
            <div className="mt-2">
              <InlineError error={error} />
            </div>
          ) : null}
          <button type="button" className="btn btn-primary btn-lg mt-2.5 w-full" disabled={busy || ready.length === 0} onClick={() => void commit()}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Layers size={16} />} Commit All · <span className="num">{ready.length}</span>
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
      if (res.meals === 0) toast.push({ title: 'Nothing to copy', detail: `${fmtDate(from)} has no matching meals.`, tone: 'attn' });
      else {
        notifyDataChanged();
        toast.push({ title: `Copied ${res.meals} meal${res.meals === 1 ? '' : 's'} · ${res.items} items`, detail: `${fmtDate(from)} → ${fmtDate(date)}`, tone: 'ok', undo: res.undo });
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
        <SectionHead index="A" title="Copy a day or a slot" sub="Repeats take a fresh nutrient snapshot at the moment you copy." />
        <div className="flex flex-wrap items-end gap-3">
          <label>
            <span className="label">From</span>
            <input className="input num !w-auto" type="date" value={from} max={addDays(date, 365)} onChange={(e) => (e.target.value ? setFrom(e.target.value) : undefined)} />
          </label>
          <div className="flex gap-1.5 pb-1">
            <button type="button" className="pill" data-on={from === addDays(date, -1)} onClick={() => setFrom(addDays(date, -1))}>
              Day before
            </button>
            <button type="button" className="pill" data-on={from === addDays(date, -7)} onClick={() => setFrom(addDays(date, -7))}>
              Same weekday
            </button>
          </div>
        </div>
        <div className="mt-3">
          <Segmented
            size="sm"
            label="Which meals"
            value={slot}
            onChange={setSlot}
            options={[{ value: 'all' as const, label: 'Whole day' }, ...SLOTS.slice(0, 4).map((s) => ({ value: s, label: SLOT_LABEL[s] ?? s }))]}
          />
        </div>
        <p className="mt-3 text-[12.5px] text-ink-2">
          {source.error && !source.data ? (
            <span className="text-attn">Couldn&apos;t read {fmtDate(from)} to preview it.</span>
          ) : source.initial ? (
            'Reading that day…'
          ) : (
            <>
              <span className="num font-semibold text-ink">{preview.length}</span> meal{preview.length === 1 ? '' : 's'} · <span className="num font-semibold text-ink">{items}</span> item{items === 1 ? '' : 's'} on {fmtDate(from)}
            </>
          )}
        </p>
        <button type="button" className="btn btn-primary mt-3" disabled={busy || (source.data !== null && preview.length === 0)} onClick={() => void run()}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <CopyPlus size={15} />} Copy to {fmtDate(date)}
        </button>
      </section>

      <section className="border-t border-line pt-5">
        <SectionHead index="B" title="Batch prep split" sub="One cooked batch → the same slot on several days." />
        <PrepSplit startDate={date} />
      </section>
    </div>
  );
}
