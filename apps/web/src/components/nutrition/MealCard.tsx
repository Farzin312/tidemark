'use client';

import { ArrowRight, Check, CopyPlus, Loader2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { MealEntryDto, MealItemDto, MealReviseChange, UndoRef } from '@cadence/contracts';
import { api, notifyDataChanged, type FoodSearchResult } from '../../lib/client/api';
import { ESTIMATED_TIP, isEstimatedItem } from '../../lib/client/foods';
import { fmt, fmtTime, SLOT_LABEL, toNumber } from '../../lib/client/format';
import { mealsFromEntries } from '../../lib/client/repeat';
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

/**
 * Logged meal with inline, reversible edits. Every edit creates a new immutable revision server-side.
 * A quiet tonal block with hairline rows — no shadow, and nothing boxed inside it.
 *
 * Pass the day on screen (`date`) and the server's `today`: on any other day the header offers
 * "Copy to today", which re-logs the meal today with a fresh nutrient snapshot.
 */
export function MealCard({ entry, date, today }: { entry: MealEntryDto; date?: string; today?: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const canCopy = date !== undefined && today !== undefined && date !== today && entry.items.length > 0;

  const copyToToday = async () => {
    if (!today) return;
    const meals = mealsFromEntries([entry], today);
    if (meals.length === 0) return;
    setBusy('copy');
    try {
      const res = await api.meals.bulk(meals);
      notifyDataChanged();
      toast.push({
        title: `${entry.title ?? SLOT_LABEL[entry.meal_slot] ?? 'Meal'} copied to today`,
        detail: `${entry.items.length} item${entry.items.length === 1 ? '' : 's'} · fresh nutrient snapshot`,
        tone: res.unresolved.length > 0 ? 'attn' : 'ok',
        undo: res.undo,
      });
    } catch (error) {
      toast.fail("Meal wasn't copied", error);
    } finally {
      setBusy(null);
    }
  };

  const revise = async (key: string, changes: MealReviseChange[], title: string) => {
    setBusy(key);
    try {
      const res = await api.meals.revise(entry.id, entry.revision_number, changes);
      const ref = undoFrom(res);
      const nextRev = entry.revision_number + 1;
      notifyDataChanged();
      toast.push({
        title,
        detail: `Rev #${nextRev}`,
        tone: 'ok',
        undo:
          ref ??
          (async () => {
            await api.meals.undo(entry.id, nextRev);
          }),
      });
      return true;
    } catch (error) {
      toast.fail("Change wasn't saved", error);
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
        detail: 'Kept in history',
        tone: 'ok',
        undo:
          undoFrom(res) ??
          (async () => {
            await api.meals.undo(entry.id, entry.revision_number + 1);
          }),
      });
    } catch (error) {
      toast.fail("Meal wasn't deleted", error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className="overflow-hidden rounded-xl border border-line/80 bg-elevated/70">
      <header className="flex items-center gap-3 border-b border-line/70 py-2.5 pl-4 pr-2 sm:pl-5 sm:pr-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{entry.title ?? SLOT_LABEL[entry.meal_slot] ?? 'Meal'}</span>
            <span className="num text-[11.5px] text-ink-3">{fmtTime(entry.logged_at)}</span>
            <ChannelBadge channel={entry.source_channel} />
            {entry.revision_number > 1 ? <span className="chip num" data-tip="Edited — earlier revisions are kept">Rev #{entry.revision_number}</span> : null}
          </p>
          <p className="mt-1 text-[12px] text-ink-3 sm:hidden">
            P <TotalNum totals={entry.totals} code="protein_g" decimals={0} /> · C <TotalNum totals={entry.totals} code="carbohydrate_g" decimals={0} /> · F{' '}
            <TotalNum totals={entry.totals} code="fat_g" decimals={0} />
          </p>
        </div>
        <p className="flex shrink-0 items-baseline gap-3 text-[12.5px] text-ink-2">
          <span className="text-[17px] font-medium tracking-[-0.02em] text-ink">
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
        {canCopy ? (
          <button type="button" className="btn btn-quiet btn-sm min-h-[44px] min-w-[44px] shrink-0 !px-2 sm:min-h-[32px] sm:min-w-0" aria-label="Copy this meal to today" title="Copy to today" disabled={busy !== null} onClick={() => void copyToToday()}>
            {busy === 'copy' ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CopyPlus size={14} aria-hidden />}
            <span className="hidden sm:inline">Copy to today</span>
          </button>
        ) : null}
        <button type="button" className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9" aria-label="Delete this meal" disabled={busy !== null} onClick={() => void removeEntry()}>
          {busy === 'entry' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Trash2 size={15} aria-hidden />}
        </button>
      </header>
      <ul className="divide-y divide-line/70">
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
  const estimated = isEstimatedItem(item);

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
    <li className="py-3 pl-4 pr-2 sm:pl-5 sm:pr-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[14px] font-medium text-ink">
              {item.food_name}
              {item.brand ? <span className="ml-1.5 text-[12.5px] font-normal text-ink-3">{item.brand}</span> : null}
            </span>
            {estimated ? (
              <span className="chip chip-attn !h-[18px] shrink-0 !px-1.5 !text-[10px]" data-tip={ESTIMATED_TIP} tabIndex={0} aria-label={`Estimated. ${ESTIMATED_TIP}`}>
                <span aria-hidden>~</span> Est.
              </span>
            ) : null}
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
              <span className="num-frac !ml-0" data-tip="Share of core nutrients reported" data-tip-align="left" tabIndex={0}>
                {Math.round(item.completeness_core_pct)}% known
              </span>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2">
          <PrepToggle value={prep} onChange={(p) => void startSwap(p as 'cooked' | 'raw')} disabled={rowBusy} />
          <label className="flex items-center gap-1.5">
            <span className="sr-only">Grams of {item.food_name}</span>
            <input
              className={cx('input input-sm input-num min-h-[44px] !w-[84px] sm:min-h-[34px] sm:!w-[78px]', dirty && '!border-accent')}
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
            className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
            aria-label={`Remove ${item.food_name}`}
            disabled={busy !== null || single}
            title={single ? 'Last item — delete the meal instead' : undefined}
            onClick={() => void onRevise(item.id, [{ op: 'remove_item', item_id: item.id }], `Removed ${item.food_name}`)}
          >
            {rowBusy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <X size={15} aria-hidden />}
          </button>
        </div>
      </div>

      {/* Revision preview: before → after, nothing saved yet */}
      {dirty && grams !== null ? (
        <div className="animate-enter mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 border-l-2 border-accent pl-3">
          <span className="eyebrow !text-accent-ink">Preview · Rev #{nextRevision}</span>
          <span className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <span className="num line-through decoration-ink-3">{fmt(item.grams)} g</span>
            <ArrowRight size={12} aria-hidden />
            <span className="num font-semibold text-ink">{fmt(grams)} g</span>
          </span>
          <span className="text-[12.5px] text-ink-2">
            <Num value={scaled(item.nutrients.energy_kcal)} unit="kcal" estimated why="Preview — recomputed on save" /> (
            <Delta value={item.nutrients.energy_kcal === null ? null : (scaled(item.nutrients.energy_kcal) ?? 0) - item.nutrients.energy_kcal} />)
          </span>
          <span className="ml-auto flex gap-1.5">
            <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[32px]" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm min-h-[44px] sm:min-h-[32px]" onClick={() => void save()} disabled={rowBusy}>
              {rowBusy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Check size={13} aria-hidden />} Save
            </button>
          </span>
        </div>
      ) : null}

      {/* Cooked ↔ Raw swap */}
      {swap ? (
        <div className="animate-enter mt-2.5 border-l-2 border-line-strong pl-3">
          <div className="flex items-center justify-between gap-2">
            <p className="eyebrow">
              Switch to {swap.target} · <span className="num">{fmt(item.grams)} g</span>
            </p>
            <button type="button" className="btn btn-quiet btn-icon btn-sm min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px]" aria-label="Close" onClick={() => setSwap(null)}>
              <X size={14} />
            </button>
          </div>
          {swap.loading ? (
            <p className="mt-1.5 text-[12.5px] text-ink-3">Searching…</p>
          ) : swap.error ? (
            <p className="mt-1.5 text-[12.5px] text-err">{swap.error}. Nothing was changed.</p>
          ) : swap.options.length === 0 ? (
            <p className="mt-1.5 text-[12.5px] text-ink-3">No {swap.target} entry found.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-line/70">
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
                      className="btn btn-sm min-h-[44px] px-3.5 sm:min-h-[32px] sm:px-3"
                      disabled={busy !== null}
                      onClick={() =>
                        void onRevise(item.id, [{ op: 'swap_food', item_id: item.id, food_id: opt.food_id }], `${item.food_name} → ${swap.target}`).then((ok) => {
                          if (ok) setSwap(null);
                        })
                      }
                    >
                      Use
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
