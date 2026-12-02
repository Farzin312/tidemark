'use client';

import { ArrowRight, BookmarkPlus, Check, CopyPlus, Info, Loader2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { MealEntryDto, MealItemDto, MealReviseChange, UndoRef } from '@cadence/contracts';
import { api, notifyDataChanged, type FoodAliasDto, type FoodSearchResult, type RecipeInput } from '../../lib/client/api';
import { ESTIMATED_TIP, formatFoodDisplayName, isEstimatedItem, supportsCookedRawToggle } from '../../lib/client/foods';
import { fmt, fmtTime, SLOT_LABEL, toNumber } from '../../lib/client/format';
import { mealsFromEntries } from '../../lib/client/repeat';
import { playSound } from '../../lib/client/sound';
import { macrosFor, type MacroLine } from '../../lib/client/staging';
import { energyValue, useUnits } from '../../lib/client/units';
import { ChannelBadge } from '../activity/Receipts';
import { Delta, Num, TotalNum, totalsState } from '../ui/Num';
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

function macroDecimals(value: number | null): number {
  if (value === null || !Number.isFinite(value)) return 0;
  return Math.abs(value - Math.round(value)) < 0.05 ? 0 : 1;
}

/**
 * Logged meal with inline, reversible edits. Every edit creates a new immutable revision server-side.
 * A flat Cobalt & Tangerine Pop tactile card with hairline item rows, solid tones, and crisp typography.
 *
 * Pass the day on screen (`date`) and the server's `today`: on any other day the header offers
 * "Copy to today", which re-logs the meal today with a fresh nutrient snapshot.
 *
 * "Save preset" turns the meal into a 1-serving recipe (optionally with a shortcut phrase). Pass the user's
 * shortcuts (`aliases`, fetched once by the page) and a grams correction on an item a shortcut points at
 * offers to update that shortcut's default, never silently.
 */
export function MealCard({ entry, date, today, aliases }: { entry: MealEntryDto; date?: string; today?: string; aliases?: readonly FoodAliasDto[] | null }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [presetOpen, setPresetOpen] = useState(false);
  const [learn, setLearn] = useState<{ alias: FoodAliasDto; grams: number } | null>(null);
  const canCopy = date !== undefined && today !== undefined && date !== today && entry.items.length > 0;
  const canPreset = entry.items.some((i) => i.food_id !== null && i.grams > 0);
  const mealName = entry.title ?? SLOT_LABEL[entry.meal_slot] ?? 'Meal';

  // Flat 3px macro energy proportion strip (Cobalt = Protein, Tangerine = Carbs, Gold = Fat).
  const proteinVal = Math.max(0, totalsState(entry.totals, 'protein_g').value ?? 0);
  const carbsVal = Math.max(0, totalsState(entry.totals, 'carbohydrate_g').value ?? 0);
  const fatVal = Math.max(0, totalsState(entry.totals, 'fat_g').value ?? 0);
  const pKcal = proteinVal * 4;
  const cKcal = carbsVal * 4;
  const fKcal = fatVal * 9;
  const macroKcal = pKcal + cKcal + fKcal;
  const pPct = macroKcal > 0 ? (pKcal / macroKcal) * 100 : 0;
  const cPct = macroKcal > 0 ? (cKcal / macroKcal) * 100 : 0;
  const fPct = macroKcal > 0 ? (fKcal / macroKcal) * 100 : 0;

  /** A grams correction on an item a shortcut points at: offer to make the new weight its default. */
  const onCorrected = (item: MealItemDto, grams: number) => {
    if (!aliases || !item.food_id) return;
    const alias = aliases.find((a) => a.food_id === item.food_id && (a.default_grams === null || Math.abs(a.default_grams - grams) >= 0.5));
    if (alias) setLearn({ alias, grams });
  };

  const applyLearn = async () => {
    if (!learn) return;
    const { alias, grams } = learn;
    setBusy('learn');
    try {
      await api.foods.aliases.upsert({ alias: alias.alias_text, food_id: alias.food_id, default_grams: grams, default_preparation_state: alias.default_preparation_state });
      playSound('log');
      notifyDataChanged();
      toast.push({ title: `“${alias.alias_text}” now defaults to ${fmt(grams)} g`, detail: 'Next time the shortcut logs this weight', tone: 'ok' });
      setLearn(null);
    } catch (error) {
      toast.fail("Shortcut wasn't updated", error);
    } finally {
      setBusy(null);
    }
  };

  const copyToToday = async () => {
    if (!today) return;
    const meals = mealsFromEntries([entry], today);
    if (meals.length === 0) return;
    setBusy('copy');
    try {
      const res = await api.meals.bulk(meals);
      playSound('log');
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
      setLearn(null);
      const ref = undoFrom(res);
      const nextRev = entry.revision_number + 1;
      playSound('log');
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
    <article className="card overflow-hidden">
      <header className="flex items-center gap-2.5 bg-surface/45 py-2.5 pl-4 pr-2 sm:gap-3 sm:pl-5 sm:pr-3">
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 break-words text-[15px] font-semibold leading-snug tracking-[-0.015em] text-ink" title={mealName}>
            {mealName}
          </p>
          <p className="mt-1 flex min-h-[22px] flex-wrap items-center gap-x-2 gap-y-1">
            <span className="num text-[12px] text-ink-3">{fmtTime(entry.logged_at)}</span>
            <ChannelBadge channel={entry.source_channel} />
            {entry.revision_number > 1 ? (
              <span className="chip num" data-tip="Edited (earlier revisions are kept)">
                Rev #{entry.revision_number}
              </span>
            ) : null}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 text-[12.5px] text-ink-2 sm:hidden">
            <span>
              <span className="font-semibold text-accent-ink">P</span> <TotalNum totals={entry.totals} code="protein_g" decimals={0} unit="g" compact />
            </span>
            <span>
              <span className="font-semibold text-coral-ink">C</span> <TotalNum totals={entry.totals} code="carbohydrate_g" decimals={0} unit="g" compact />
            </span>
            <span>
              <span className="font-semibold text-gold-ink">F</span> <TotalNum totals={entry.totals} code="fat_g" decimals={0} unit="g" compact />
            </span>
          </p>
        </div>
        <div className="flex shrink-0 items-baseline gap-2.5 text-[13px] text-ink-2 sm:gap-3">
          <span className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
            <TotalNum totals={entry.totals} code="energy_kcal" unit="kcal" compact />
          </span>
          <span className="hidden items-center gap-2 sm:inline-flex">
            <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[12px] text-ink-2">
              <span className="font-semibold text-accent-ink">P</span> <TotalNum totals={entry.totals} code="protein_g" decimals={0} unit="g" compact />
            </span>
            <span className="rounded-md bg-coral-soft px-1.5 py-0.5 text-[12px] text-ink-2">
              <span className="font-semibold text-coral-ink">C</span> <TotalNum totals={entry.totals} code="carbohydrate_g" decimals={0} unit="g" compact />
            </span>
            <span className="rounded-md bg-gold-soft px-1.5 py-0.5 text-[12px] text-ink-2">
              <span className="font-semibold text-gold-ink">F</span> <TotalNum totals={entry.totals} code="fat_g" decimals={0} unit="g" compact />
            </span>
          </span>
        </div>
        {canPreset ? (
          <button
            type="button"
            className={cx('btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9', presetOpen && '!text-accent-ink')}
            aria-label="Save this meal as a preset"
            aria-expanded={presetOpen}
            title="Save preset"
            disabled={busy !== null}
            onClick={() => setPresetOpen((v) => !v)}
          >
            <BookmarkPlus size={15} aria-hidden />
          </button>
        ) : null}
        {canCopy ? (
          <button
            type="button"
            className="btn btn-quiet btn-sm min-h-[44px] min-w-[44px] shrink-0 !px-2 sm:min-h-[32px] sm:min-w-0"
            aria-label="Copy this meal to today"
            title="Copy to today"
            disabled={busy !== null}
            onClick={() => void copyToToday()}
          >
            {busy === 'copy' ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CopyPlus size={14} aria-hidden />}
            <span className="hidden sm:inline">Copy to today</span>
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
          aria-label="Delete this meal"
          disabled={busy !== null}
          onClick={() => void removeEntry()}
        >
          {busy === 'entry' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Trash2 size={15} aria-hidden />}
        </button>
      </header>
      {macroKcal > 0 ? (
        <div
          className="flex h-[3px] w-full bg-surface"
          role="img"
          aria-label={`Macro energy split: ${Math.round(pPct)}% protein, ${Math.round(cPct)}% carbs, ${Math.round(fPct)}% fat`}
        >
          {pPct > 0 ? <span className="h-full bg-accent" style={{ width: `${pPct}%` }} /> : null}
          {cPct > 0 ? <span className="h-full bg-coral" style={{ width: `${cPct}%` }} /> : null}
          {fPct > 0 ? <span className="h-full bg-gold" style={{ width: `${fPct}%` }} /> : null}
        </div>
      ) : (
        <div className="border-b border-line" />
      )}
      {presetOpen ? <SavePreset entry={entry} defaultName={mealName} onDone={() => setPresetOpen(false)} /> : null}
      <ul className="divide-y divide-line">
        {entry.items.map((item) => (
          <ItemRow key={item.id} item={item} busy={busy} nextRevision={entry.revision_number + 1} onRevise={revise} onCorrected={onCorrected} single={entry.items.length === 1} />
        ))}
      </ul>
      {learn ? (
        <div role="status" className="animate-enter flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line bg-accent-soft/50 py-2.5 pl-4 pr-2 sm:pl-5 sm:pr-3">
          <p className="min-w-0 flex-1 basis-[220px] text-[12.5px] text-ink-2">
            Update shortcut <span className="font-semibold text-ink">“{learn.alias.alias_text}”</span> default to <span className="num font-semibold text-ink">{fmt(learn.grams)} g</span>?
            {learn.alias.default_grams !== null ? (
              <span className="text-ink-3">
                {' '}
                (now <span className="num">{fmt(learn.alias.default_grams)} g</span>)
              </span>
            ) : null}
          </p>
          <span className="flex shrink-0 gap-1.5">
            <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[32px]" onClick={() => setLearn(null)} disabled={busy === 'learn'}>
              Dismiss
            </button>
            <button type="button" className="btn btn-primary btn-sm min-h-[44px] sm:min-h-[32px]" onClick={() => void applyLearn()} disabled={busy !== null}>
              {busy === 'learn' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Check size={13} aria-hidden />} Update default
            </button>
          </span>
        </div>
      ) : null}
    </article>
  );
}

/** Inline "Save preset" row: the meal becomes a 1-serving recipe, optionally with a shortcut phrase. */
function SavePreset({ entry, defaultName, onDone }: { entry: MealEntryDto; defaultName: string; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(defaultName);
  const [alias, setAlias] = useState('');
  const [busy, setBusy] = useState(false);
  const ingredients = entry.items
    .filter((i): i is MealItemDto & { food_id: string } => i.food_id !== null && i.grams > 0)
    .map((i) => ({ food_id: i.food_id, quantity: i.grams, unit: 'g', ...(i.preparation_state !== 'unspecified' ? { preparation_state: i.preparation_state } : {}) }));
  const skipped = entry.items.length - ingredients.length;
  const ready = name.trim() !== '' && ingredients.length > 0;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    const phrase = alias.trim();
    const input: RecipeInput = { name: name.trim(), servings: 1, yield_basis: 'sum_of_ingredients', ...(phrase ? { alias: phrase } : {}), ingredients };
    try {
      await api.recipes.create(input);
      playSound('log');
      notifyDataChanged();
      toast.push({
        title: `Preset “${input.name}” saved`,
        detail: phrase ? `Say “${phrase}” to log it` : `${ingredients.length} item${ingredients.length === 1 ? '' : 's'} · Recipes & Foods`,
        tone: 'ok',
      });
      onDone();
    } catch (error) {
      toast.fail("Preset wasn't saved", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="animate-enter flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line bg-surface/55 py-3 pl-4 pr-2 sm:pl-5 sm:pr-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex min-w-0 flex-1 basis-full flex-wrap items-end gap-x-3 gap-y-2 border-l-2 border-accent pl-3 sm:basis-auto">
        <label className="min-w-0 flex-1 basis-[160px]">
          <span className="label">Preset name</span>
          <input className="input input-sm min-h-[44px] sm:min-h-[34px]" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={120} aria-invalid={name.trim() === ''} />
        </label>
        <label className="min-w-0 flex-1 basis-[160px]">
          <span className="label">Shortcut phrase · optional</span>
          <input className="input input-sm min-h-[44px] sm:min-h-[34px]" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="usual breakfast" maxLength={80} />
        </label>
        <span className="flex shrink-0 gap-1.5">
          <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[34px]" onClick={onDone} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary btn-sm min-h-[44px] sm:min-h-[34px]" disabled={busy || !ready}>
            {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Check size={13} aria-hidden />} Save preset
          </button>
        </span>
        {skipped > 0 ? (
          <p className="basis-full text-[12px] text-ink-3">
            {skipped} item{skipped === 1 ? '' : 's'} without a saved food {skipped === 1 ? 'is' : 'are'} left out.
          </p>
        ) : null}
      </div>
    </form>
  );
}

function ItemRow({
  item,
  busy,
  nextRevision,
  onRevise,
  onCorrected,
  single,
}: {
  item: MealItemDto;
  busy: string | null;
  nextRevision: number;
  onRevise: (key: string, changes: MealReviseChange[], title: string) => Promise<boolean>;
  onCorrected?: (item: MealItemDto, grams: number) => void;
  single: boolean;
}) {
  const units = useUnits();
  const [draft, setDraft] = useState<string | null>(null);
  const [editingGrams, setEditingGrams] = useState(false);
  const [swap, setSwap] = useState<{ target: 'cooked' | 'raw'; loading: boolean; options: FoodSearchResult[]; error: string | null } | null>(null);
  const grams = draft === null ? null : toNumber(draft);
  const dirty = grams !== null && grams > 0 && Math.abs(grams - item.grams) > 0.0001;
  const ratio = dirty && item.grams > 0 ? grams / item.grams : null;
  const scaled = (v: number | null) => (v === null || ratio === null ? null : v * ratio);
  const prep = item.preparation_state === 'cooked' || item.preparation_state === 'raw' ? item.preparation_state : null;
  const showPrepToggle = supportsCookedRawToggle(item);
  const rowBusy = busy === item.id;
  const estimated = isEstimatedItem(item);
  const formatted = formatFoodDisplayName(item.food_name, item.brand);
  const completenessPct = item.completeness_core_pct !== null ? Math.round(item.completeness_core_pct) : null;

  // Verified + estimated energy, so scaling an estimated item previews a real number instead of "—".
  const energy = totalsState(item.nutrients, 'energy_kcal');
  const proteinState = totalsState(item.nutrients, 'protein_g');
  const carbsState = totalsState(item.nutrients, 'carbohydrate_g');
  const fatState = totalsState(item.nutrients, 'fat_g');

  const estTip = [
    ESTIMATED_TIP,
    formatted.provisionalNote,
    completenessPct !== null && completenessPct < 100 ? `${completenessPct}% of core nutrients reported` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const completenessTip = completenessPct !== null && completenessPct < 100 ? `${completenessPct}% of core nutrients reported` : undefined;
  const showLowCoverageIcon = !estimated && completenessPct !== null && completenessPct < 50;

  const save = async () => {
    if (!dirty || grams === null) {
      setDraft(null);
      setEditingGrams(false);
      return;
    }
    const ok = await onRevise(
      item.id,
      [{ op: 'set_quantity', item_id: item.id, quantity: grams, unit: 'g' }],
      `${formatted.title}: ${fmt(item.grams)} g → ${fmt(grams)} g`,
    );
    if (ok) {
      setDraft(null);
      setEditingGrams(false);
      onCorrected?.(item, grams);
    }
  };

  const cancelGramsEdit = () => {
    setDraft(null);
    setEditingGrams(false);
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

  const formattedGrams = fmt(item.grams, Number.isInteger(item.grams) ? 0 : 1);

  return (
    <li className="py-2.5 pl-4 pr-2 sm:py-3 sm:pl-5 sm:pr-3">
      <div className="flex flex-row items-center justify-between gap-2.5 sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="line-clamp-2 break-words text-[14px] font-medium leading-snug text-ink sm:truncate" title={item.food_name}>
              {formatted.title}
            </span>
            {formatted.subtitle ? <span className="truncate text-[12px] text-ink-3">{formatted.subtitle}</span> : null}
            {estimated ? (
              <span
                className="inline-flex shrink-0 items-center rounded-md bg-gold-soft px-1.5 py-0.5 text-[12px] font-medium leading-none text-gold-ink"
                data-tip={estTip}
                tabIndex={0}
                aria-label={`Estimated. ${estTip}`}
              >
                Est.
              </span>
            ) : null}
          </div>
          <p
            className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-ink-2"
            title={completenessTip}
          >
            <span className="font-medium text-ink">
              <TotalNum totals={item.nutrients} code="energy_kcal" unit="kcal" compact />
            </span>
            <span className="text-ink-3" aria-hidden>
              ·
            </span>
            <span>
              <span className="font-semibold text-accent-ink">P</span>{' '}
              <TotalNum totals={item.nutrients} code="protein_g" decimals={macroDecimals(proteinState.value)} unit="g" compact />
            </span>
            <span className="text-ink-3" aria-hidden>
              ·
            </span>
            <span>
              <span className="font-semibold text-coral-ink">C</span>{' '}
              <TotalNum totals={item.nutrients} code="carbohydrate_g" decimals={macroDecimals(carbsState.value)} unit="g" compact />
            </span>
            <span className="text-ink-3" aria-hidden>
              ·
            </span>
            <span>
              <span className="font-semibold text-gold-ink">F</span>{' '}
              <TotalNum totals={item.nutrients} code="fat_g" decimals={macroDecimals(fatState.value)} unit="g" compact />
            </span>
            {showLowCoverageIcon && completenessTip ? (
              <span
                className="inline-flex cursor-help items-center text-ink-3"
                data-tip={completenessTip}
                data-tip-align="left"
                tabIndex={0}
                aria-label={completenessTip}
              >
                <Info size={13} aria-hidden />
              </span>
            ) : null}
          </p>
          {showPrepToggle ? (
            <div className="mt-1.5 sm:hidden">
              <PrepToggle value={prep} onChange={(p) => void startSwap(p as 'cooked' | 'raw')} disabled={rowBusy} />
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {showPrepToggle ? (
            <div className="hidden sm:block">
              <PrepToggle value={prep} onChange={(p) => void startSwap(p as 'cooked' | 'raw')} disabled={rowBusy} />
            </div>
          ) : null}
          {editingGrams || dirty ? (
            <label className="flex items-center gap-1">
              <span className="sr-only">Edit grams of {formatted.title}</span>
              <input
                className={cx('input input-sm input-num min-h-[44px] !w-[76px] sm:min-h-[32px] sm:!w-[72px]', dirty && '!border-accent')}
                aria-label={`Edit grams of ${formatted.title}`}
                inputMode="decimal"
                autoFocus
                value={draft ?? formattedGrams.replace(/,/g, '')}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  if (!dirty) cancelGramsEdit();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void save();
                  if (e.key === 'Escape') cancelGramsEdit();
                }}
                disabled={rowBusy}
              />
              <span className="text-[12px] font-medium text-ink-3">g</span>
            </label>
          ) : (
            <button
              type="button"
              className="num inline-flex min-h-[44px] shrink-0 cursor-text items-center gap-1 whitespace-nowrap rounded-lg border border-line/70 bg-surface px-2 py-1 sm:px-2.5 text-[13px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-accent-soft hover:text-accent-ink sm:min-h-[32px]"
              aria-label={`Edit grams of ${formatted.title}`}
              title="Click to edit portion weight"
              disabled={rowBusy}
              onClick={() => {
                setDraft(formattedGrams.replace(/,/g, ''));
                setEditingGrams(true);
              }}
            >
              <span>{formattedGrams}</span>
              <span className="text-[12px] font-normal text-ink-3">g</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
            aria-label={`Remove ${formatted.title}`}
            disabled={busy !== null || single}
            title={single ? 'Last item. Delete the meal instead.' : undefined}
            onClick={() => void onRevise(item.id, [{ op: 'remove_item', item_id: item.id }], `Removed ${formatted.title}`)}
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
            <Num value={energyValue(scaled(energy.value), units)} unit={units.energy_unit} estimated why="Preview (recomputed on save)" compact /> (
            <Delta value={energy.value === null ? null : energyValue((scaled(energy.value) ?? 0) - energy.value, units)} />)
          </span>
          <span className="ml-auto flex gap-1.5">
            <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[32px]" onClick={cancelGramsEdit}>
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
              <X size={14} aria-hidden />
            </button>
          </div>
          {swap.loading ? (
            <p className="mt-1.5 text-[12.5px] text-ink-3">Searching…</p>
          ) : swap.error ? (
            <p className="mt-1.5 text-[12.5px] text-err">{swap.error}. Nothing was changed.</p>
          ) : swap.options.length === 0 ? (
            <p className="mt-1.5 text-[12.5px] text-ink-3">No {swap.target} entry found.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-line">
              {swap.options.map((opt) => {
                const m = macrosFor(opt.per_100g as MacroLine, item.grams);
                const delta = m.energy_kcal === null || energy.value === null ? null : m.energy_kcal - energy.value;
                const optFormatted = formatFoodDisplayName(opt.name, opt.brand);
                return (
                  <li key={opt.food_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
                    <span className="min-w-0 flex-1 basis-[160px] truncate text-[13px] text-ink" title={opt.name}>
                      {optFormatted.title}
                    </span>
                    <SourceChip food={opt} />
                    <span className="text-[12.5px] text-ink-2">
                      <Num value={energyValue(m.energy_kcal, units)} unit={units.energy_unit} compact /> (<Delta value={energyValue(delta, units)} />)
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm min-h-[44px] px-3.5 sm:min-h-[32px] sm:px-3"
                      disabled={busy !== null}
                      onClick={() =>
                        void onRevise(item.id, [{ op: 'swap_food', item_id: item.id, food_id: opt.food_id }], `${formatted.title} → ${swap.target}`).then((ok) => {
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
