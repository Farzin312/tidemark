'use client';

import { ArrowRight, Check, Loader2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { MealEntryDto, MealItemDto, MealReviseChange, UndoRef } from '@cadence/contracts';
import { api, notifyDataChanged, type FoodSearchResult } from '../../lib/client/api';
import { fmt, fmtTime, SLOT_LABEL, toNumber } from '../../lib/client/format';
import { macrosFor, type MacroLine } from '../../lib/client/staging';
import { ChannelBadge } from '../activity/Receipts';
import { Delta, Num, TotalNum } from '../ui/Num';
import { cx } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { PrepToggle, SourceChip } from './StagingList';

function undoFrom(res: unknown): UndoRef | null {
  if (typeof res === 'object' && res !== null && 'undo' in res) {
    const u = (res as { undo?: UndoRef | null }).undo;
    return u ?? null;
  }
  return null;
}

/** Logged meal with inline, reversible revisions. Every edit creates a new immutable revision server-side. */
export function MealCard({ entry }: { entry: MealEntryDto }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const revise = async (key: string, changes: MealReviseChange[], title: string) => {
    setBusy(key);
    try {
      const res = await api.meals.revise(entry.id, entry.revision_number, changes);
      const ref = undoFrom(res);
      const nextRev = entry.revision_number + 1;
      notifyDataChanged();
      toast.push({
        title,
        detail: `Revision #${nextRev} · the previous version is kept`,
        tone: 'ok',
        undo:
          ref ??
          (async () => {
            await api.meals.undo(entry.id, nextRev);
          }),
      });
      return true;
    } catch (error) {
      toast.fail('Nothing was changed', error);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const removeEntry = async () => {
    setBusy('entry');
    try {
      const res = await api.meals.remove(entry.id, entry.revision_number);
      notifyDataChanged();
      toast.push({
        title: `${SLOT_LABEL[entry.meal_slot] ?? 'Meal'} deleted`,
        detail: 'Kept in history — restore any time',
        tone: 'ok',
        undo:
          undoFrom(res) ??
          (async () => {
            await api.meals.undo(entry.id, entry.revision_number + 1);
          }),
      });
    } catch (error) {
      toast.fail('Nothing was deleted', error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className="panel overflow-hidden">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-3 sm:px-5">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-bold tracking-[-0.01em] text-ink">{entry.title ?? SLOT_LABEL[entry.meal_slot] ?? 'Meal'}</span>
            <span className="num text-[11.5px] text-ink-3">{fmtTime(entry.logged_at)}</span>
            <ChannelBadge channel={entry.source_channel} />
            {entry.revision_number > 1 ? (
              <span className="chip chip-dashed" data-tip="This entry has been edited. Every earlier revision is preserved.">
                <span className="num">Revision #{entry.revision_number}</span>
              </span>
            ) : null}
          </p>
        </div>
        <p className="flex items-baseline gap-3 text-[12.5px] text-ink-2">
          <span className="text-[18px] font-medium tracking-[-0.02em] text-ink">
            <TotalNum totals={entry.totals} code="energy_kcal" unit="kcal" />
          </span>
          <span className="hidden sm:inline">
            P <TotalNum totals={entry.totals} code="protein_g" decimals={0} />
          </span>
          <span className="hidden sm:inline">
            C <TotalNum totals={entry.totals} code="carbohydrate_g" decimals={0} />
          </span>
          <span className="hidden sm:inline">
            F <TotalNum totals={entry.totals} code="fat_g" decimals={0} />
          </span>
        </p>
        <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Delete this meal" disabled={busy !== null} onClick={() => void removeEntry()}>
          {busy === 'entry' ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
        </button>
      </header>
      <ul className="divide-y divide-line">
        {entry.items.map((item) => (
          <ItemRow key={item.id} item={item} busy={busy} nextRevision={entry.revision_number + 1} onRevise={revise} single={entry.items.length === 1} />
        ))}
      </ul>
    </article>
  );
}

function ItemRow({
  item,
  busy,
  nextRevision,
  onRevise,
  single,
}: {
  item: MealItemDto;
  busy: string | null;
  nextRevision: number;
  onRevise: (key: string, changes: MealReviseChange[], title: string) => Promise<boolean>;
  single: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [swap, setSwap] = useState<{ target: 'cooked' | 'raw'; loading: boolean; options: FoodSearchResult[]; error: string | null } | null>(null);
  const grams = draft === null ? null : toNumber(draft);
  const dirty = grams !== null && grams > 0 && Math.abs(grams - item.grams) > 0.0001;
  const ratio = dirty && item.grams > 0 ? grams / item.grams : null;
  const scaled = (v: number | null) => (v === null || ratio === null ? null : v * ratio);
  const prep = item.preparation_state === 'cooked' || item.preparation_state === 'raw' ? item.preparation_state : null;
  const rowBusy = busy === item.id;

  const save = async () => {
    if (!dirty || grams === null) {
      setDraft(null);
      return;
    }
    const ok = await onRevise(item.id, [{ op: 'set_quantity', item_id: item.id, quantity: grams, unit: 'g' }], `${item.food_name}: ${fmt(item.grams)} g → ${fmt(grams)} g`);
    if (ok) setDraft(null);
  };

  const startSwap = async (target: 'cooked' | 'raw') => {
    if (target === prep) return;
    setSwap({ target, loading: true, options: [], error: null });
    try {
      const base = item.food_name.replace(/\b(cooked|raw|boiled|grilled|roasted|baked|dry|uncooked)\b,?/gi, ' ').replace(/\s+/g, ' ').trim();
      const options = await api.foods.search({ query: base || item.food_name, preparation_state: target, limit: 5 });
      setSwap({ target, loading: false, options: options.filter((o) => o.food_id !== item.food_id), error: null });
    } catch (error) {
      setSwap({ target, loading: false, options: [], error: error instanceof Error ? error.message : 'Search failed' });
    }
  };

  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-[180px]">
          <p className="truncate text-[14px] font-medium text-ink">
            {item.food_name}
            {item.brand ? <span className="ml-1.5 text-[12.5px] font-normal text-ink-3">{item.brand}</span> : null}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[12px] text-ink-3">
            <span>
              <Num value={item.nutrients.energy_kcal} unit="kcal" />
            </span>
            <span>
              P <Num value={item.nutrients.protein_g} decimals={1} />
            </span>
            <span>
              C <Num value={item.nutrients.carbohydrate_g} decimals={1} />
            </span>
            <span>
              F <Num value={item.nutrients.fat_g} decimals={1} />
            </span>
            {item.completeness_core_pct !== null && item.completeness_core_pct < 100 ? (
              <span className="num-frac !ml-0" data-tip="Share of core nutrients this food's source reports. The rest are unknown, not zero." tabIndex={0}>
                {Math.round(item.completeness_core_pct)}% known
              </span>
            ) : null}
          </p>
        </div>
        <PrepToggle value={prep} onChange={(p) => void startSwap(p as 'cooked' | 'raw')} disabled={rowBusy} />
        <label className="flex items-center gap-1.5">
          <span className="sr-only">Grams of {item.food_name}</span>
          <input
            className={cx('input input-sm input-num !w-[78px]', dirty && '!border-accent')}
            inputMode="decimal"
            value={draft ?? fmt(item.grams, Number.isInteger(item.grams) ? 0 : 1).replace(/,/g, '')}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
              if (e.key === 'Escape') setDraft(null);
            }}
            disabled={rowBusy}
          />
          <span className="text-[11.5px] text-ink-3">g</span>
        </label>
        <button
          type="button"
          className="btn btn-quiet btn-icon btn-sm"
          aria-label={`Remove ${item.food_name}`}
          disabled={busy !== null || single}
          title={single ? 'Last item — delete the meal instead' : undefined}
          onClick={() => void onRevise(item.id, [{ op: 'remove_item', item_id: item.id }], `Removed ${item.food_name}`)}
        >
          {rowBusy ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />}
        </button>
      </div>

      {/* Revision preview: before → after, nothing saved yet */}
      {dirty && grams !== null ? (
        <div className="pop mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-dashed border-accent/60 bg-accent-soft px-3 py-2">
          <span className="eyebrow !text-accent-ink">Revision #{nextRevision} preview</span>
          <span className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <span className="num line-through decoration-ink-3">{fmt(item.grams)} g</span>
            <ArrowRight size={12} aria-hidden />
            <span className="num font-semibold text-ink">{fmt(grams)} g</span>
          </span>
          <span className="text-[12.5px] text-ink-2">
            <Num value={scaled(item.nutrients.energy_kcal)} unit="kcal" estimated why="Linear preview from this item's snapshot; the server recomputes exactly on save" /> (
            <Delta value={item.nutrients.energy_kcal === null ? null : (scaled(item.nutrients.energy_kcal) ?? 0) - item.nutrients.energy_kcal} />)
          </span>
          <span className="ml-auto flex gap-1.5">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={rowBusy}>
              {rowBusy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Save revision
            </button>
          </span>
        </div>
      ) : null}

      {/* Cooked ↔ Raw swap */}
      {swap ? (
        <div className="pop mt-2.5 rounded-xl border border-dashed border-line-strong px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="eyebrow">
              Switch basis to {swap.target} · same <span className="num">{fmt(item.grams)} g</span>
            </p>
            <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Close" onClick={() => setSwap(null)}>
              <X size={13} />
            </button>
          </div>
          {swap.loading ? (
            <p className="mt-1.5 text-[12.5px] text-ink-3">Finding the {swap.target} equivalent…</p>
          ) : swap.error ? (
            <p className="mt-1.5 text-[12.5px] text-err">{swap.error}. Nothing was changed.</p>
          ) : swap.options.length === 0 ? (
            <p className="mt-1.5 text-[12.5px] text-ink-3">No {swap.target} entry found for this food. The current basis stays.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-line">
              {swap.options.map((opt) => {
                const m = macrosFor(opt.per_100g as MacroLine, item.grams);
                const delta = m.energy_kcal === null || item.nutrients.energy_kcal === null ? null : m.energy_kcal - item.nutrients.energy_kcal;
                return (
                  <li key={opt.food_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
                    <span className="min-w-0 flex-1 basis-[160px] truncate text-[13px] text-ink">{opt.name}</span>
                    <SourceChip food={opt} />
                    <span className="text-[12.5px] text-ink-2">
                      <Num value={m.energy_kcal} unit="kcal" /> (<Delta value={delta} />)
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void onRevise(item.id, [{ op: 'swap_food', item_id: item.id, food_id: opt.food_id }], `${item.food_name} → ${swap.target}`).then((ok) => {
                          if (ok) setSwap(null);
                        })
                      }
                    >
                      Use this
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </li>
  );
}
