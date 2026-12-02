'use client';

import { Clock, Download, Globe, Loader2, Plus, ScanBarcode, Search, Zap } from 'lucide-react';
import { useState } from 'react';
import type { MealSlot, PrepState } from '@cadence/contracts';
import { api, notifyDataChanged, type ExternalFoodCandidateDto, type FoodSearchResult } from '../../lib/client/api';
import { foodDetailToResult, recipeToResult } from '../../lib/client/foods';
import { fmt, SLOT_LABEL } from '../../lib/client/format';
import { useApi, useDebounced } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { energyValue, useUnits } from '../../lib/client/units';
import { Num } from '../ui/Num';
import { cx, InlineError, LoadError, Segmented, SkeletonRows } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { QuickCustomFood } from './QuickCustomFood';
import { SourceChip } from './StagingList';

const MATCH_LABEL = { exact: 'Exact match', strong: 'Strong match', generic_fallback: 'Generic substitute', ambiguous: 'Possible match' };

type PrepFilter = 'any' | 'cooked' | 'raw';
type SourceFilter = 'all' | 'history' | 'custom' | 'usda' | 'recipes';

const SOURCE_OPTIONS: readonly { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'history', label: 'My History' },
  { value: 'custom', label: 'Custom' },
  { value: 'usda', label: 'USDA' },
  { value: 'recipes', label: 'Recipes' },
];

const RECENT_SOURCE_OPTIONS: readonly { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'custom', label: 'Custom' },
  { value: 'usda', label: 'USDA' },
  { value: 'recipes', label: 'Recipes' },
];

/** Preferred portion grams: personal typical/last logged grams first, else default portion, else 100 g. */
export function preferredGrams(food: FoodSearchResult): number {
  const typical = food.history?.typical_grams;
  if (typeof typical === 'number' && Number.isFinite(typical) && typical > 0) return Math.round(typical);
  const last = food.history?.last_grams;
  if (typeof last === 'number' && Number.isFinite(last) && last > 0) return Math.round(last);
  const def = food.default_portion?.gram_weight;
  if (typeof def === 'number' && Number.isFinite(def) && def > 0) return Math.round(def);
  return 100;
}

/** Compact relative recency label ("Today", "Yesterday", "2d ago", "3w ago") for personal history chips. */
export function formatRelativeDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const loggedStart = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
  const diffDays = Math.round((todayStart - loggedStart) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 14) return `${diffDays}d ago`;
  if (diffDays < 60) return `${Math.round(diffDays / 7)}w ago`;
  return `${Math.round(diffDays / 30)}mo ago`;
}

function matchesSourceFilter(food: FoodSearchResult, filter: SourceFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'history') return Boolean(food.history) || food.match.method === 'recent' || food.match.method === 'alias';
  if (filter === 'custom') return food.kind === 'user_custom' || food.source.source_type === 'user_entry' || food.source.source_type === 'label_ocr';
  if (filter === 'usda') return food.source.source_type.startsWith('usda');
  if (filter === 'recipes') return food.kind === 'recipe' || food.source.source_type === 'recipe_calculation';
  return true;
}

function apiSourcesFor(filter: SourceFilter): readonly ('user' | 'usda' | 'open_food_facts')[] | undefined {
  if (filter === 'custom' || filter === 'recipes') return ['user'];
  if (filter === 'usda') return ['usda'];
  return undefined;
}

/**
 * Live manual food search with meal-slot personal history boosting, source filter pills, barcode scanner
 * hand-off, inline custom / estimate creation, and live USDA FDC / Open Food Facts lookup + one-tap import.
 */
export function FoodSearch({
  onPick,
  actionLabel = 'Add',
  placeholder = 'Search foods, brands, or shortcuts…',
  autoFocus = false,
  picked,
  recent = true,
  recentOnly = false,
  allowCreate = false,
  createVerb,
  onCreated,
  mealSlot,
  onScanBarcode,
}: {
  onPick: (food: FoodSearchResult, grams?: number | null) => void;
  actionLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** food_ids already chosen, shown as counted. */
  picked?: ReadonlyMap<string, number>;
  /** Show recently logged foods while the query is empty. */
  recent?: boolean;
  /** Hide the search field and show only the recent list. */
  recentOnly?: boolean;
  /** Offer `+ Add "query" as custom / estimate` and open the inline form on a miss. */
  allowCreate?: boolean;
  /** Button verb inside the inline form (`Save estimate & add`). */
  createVerb?: string;
  /** Told about a food created inline, after `onPick` has already received it. */
  onCreated?: (food: FoodSearchResult, defaultGrams?: number) => void;
  /** Active meal slot — boosts personal meal-slot history in both search and recent lists. */
  mealSlot?: MealSlot;
  /** Opens BarcodeModal when tapped. */
  onScanBarcode?: () => void;
}) {
  const units = useUnits();
  const toast = useToast();
  const [text, setText] = useState('');
  const [creating, setCreating] = useState<{ name: string; key: number } | null>(null);
  const [prep, setPrep] = useState<PrepFilter>('any');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [externalOn, setExternalOn] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importError, setImportError] = useState<unknown>(null);

  const q = useDebounced(text.trim(), 260);
  const searching = !recentOnly && q.length >= 2;
  const apiSources = apiSourcesFor(sourceFilter);
  const wantsExternal = searching && externalOn && (sourceFilter === 'all' || sourceFilter === 'usda');

  const key = searching ? JSON.stringify([q, prep, mealSlot ?? null, sourceFilter, wantsExternal]) : null;
  const results = useApi(key, async (signal) => ({
    key,
    response: await api.foods.searchDetailed(
      {
        query: q,
        limit: sourceFilter === 'history' ? 20 : 12,
        ...(prep !== 'any' ? { preparation_state: prep as PrepState } : {}),
        ...(mealSlot ? { meal_slot: mealSlot } : {}),
        ...(apiSources ? { sources: apiSources } : {}),
        ...(wantsExternal ? { include_external: true } : {}),
      },
      signal,
    ),
  }));

  const response = text.trim() === q && results.data?.key === key ? results.data.response : null;

  // Non-searching lists: personal recent (boosted by meal_slot), or direct Custom / Recipes browse.
  const browsingCustom = !recentOnly && !searching && sourceFilter === 'custom';
  const browsingRecipes = !recentOnly && !searching && sourceFilter === 'recipes';
  const showRecent = !browsingCustom && !browsingRecipes && (recent || recentOnly || sourceFilter === 'history') && !searching && text.trim().length < 2;

  const recents = useApi(showRecent ? `foods:recent:${mealSlot ?? 'any'}` : null, (s) => api.foods.recent(20, s, mealSlot ? { meal_slot: mealSlot } : undefined));
  const customFoods = useApi(browsingCustom ? 'foods:custom' : null, (s) => api.foods.listCustom(s));
  const savedRecipes = useApi(browsingRecipes ? 'recipes' : null, (s) => api.recipes.list(s));

  const filterPrep = (f: FoodSearchResult) => prep === 'any' || f.preparation_state === prep;

  const list: FoodSearchResult[] = searching
    ? (response?.results ?? []).filter((f) => matchesSourceFilter(f, sourceFilter))
    : browsingCustom
      ? (customFoods.data ?? []).filter(filterPrep)
      : browsingRecipes
        ? (savedRecipes.data ?? []).map(recipeToResult).filter((f): f is FoodSearchResult => f !== null && filterPrep(f))
        : showRecent
          ? (recents.data ?? []).filter((f) => filterPrep(f) && matchesSourceFilter(f, sourceFilter))
          : [];

  const externalCandidates = searching ? (response?.external_candidates ?? []) : [];
  const noMatch = searching && response != null && !results.loading && list.length === 0;
  const canCreate = allowCreate && !recentOnly;
  const openCreate = () => setCreating({ name: text.trim(), key: Date.now() });

  const enableExternalSearch = () => {
    setImportError(null);
    if (sourceFilter !== 'all' && sourceFilter !== 'usda') setSourceFilter('all');
    setExternalOn(true);
  };

  const importCandidate = async (item: ExternalFoodCandidateDto) => {
    const idKey = `${item.source}:${item.external_id}`;
    if (importingId !== null) return;
    setImportingId(idKey);
    setImportError(null);
    try {
      const detail = await api.foods.importExternal({ source: item.source, external_id: item.external_id });
      const imported = foodDetailToResult(detail, { fallback: item.per_100g });
      playSound('log');
      notifyDataChanged();
      toast.push({
        title: `“${detail.name}” imported`,
        detail: `${item.source === 'usda' ? 'USDA FDC' : 'Open Food Facts'} · added to your meal`,
        tone: 'ok',
      });
      onPick(imported, preferredGrams(imported));
    } catch (cause) {
      setImportError(cause);
      toast.fail("Couldn't import food", cause);
    } finally {
      setImportingId(null);
    }
  };

  const sourceOptions = recentOnly ? RECENT_SOURCE_OPTIONS : SOURCE_OPTIONS;
  const browsingLoading = (browsingCustom && customFoods.initial) || (browsingRecipes && savedRecipes.initial) || (showRecent && recents.initial);
  const slotLabel = mealSlot ? SLOT_LABEL[mealSlot] : null;

  return (
    <div>
      {recentOnly ? null : (
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              className="input !pl-9"
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={placeholder}
              aria-label="Search foods"
              autoFocus={autoFocus}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          {onScanBarcode ? (
            <button
              type="button"
              className="btn min-h-[44px] shrink-0 px-3 sm:min-h-[42px]"
              onClick={onScanBarcode}
              aria-label="Scan barcode"
              title="Scan barcode"
            >
              <ScanBarcode size={17} className="text-accent-ink" aria-hidden />
              <span className="hidden sm:inline">Barcode</span>
            </button>
          ) : null}
        </div>
      )}

      {/* Source filter pills */}
      <div className={cx('no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5', !recentOnly && 'mt-2.5')} role="radiogroup" aria-label="Food source filter">
        {sourceOptions.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={sourceFilter === opt.value}
            data-on={sourceFilter === opt.value}
            data-tone="quiet"
            onClick={() => setSourceFilter(opt.value)}
            className="pill min-h-[44px] shrink-0 px-3 sm:min-h-[30px]"
          >
            {opt.label}
          </button>
        ))}
        {!recentOnly ? (
          <button
            type="button"
            aria-pressed={externalOn}
            data-on={externalOn}
            data-tone="accent"
            onClick={() => {
              if (!externalOn && sourceFilter !== 'all' && sourceFilter !== 'usda') setSourceFilter('all');
              setExternalOn((v) => !v);
            }}
            className="pill ml-auto min-h-[44px] shrink-0 px-3 sm:min-h-[30px]"
            title="Include live USDA FoodData Central & Open Food Facts lookup"
          >
            <Globe size={13} aria-hidden />
            <span>USDA / OFF</span>
          </button>
        ) : null}
      </div>

      {/* Prep filter + status */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <Segmented
          size="sm"
          label="Preparation basis filter"
          value={prep}
          onChange={setPrep}
          options={[
            { value: 'any', label: 'Any' },
            { value: 'cooked', label: 'Cooked' },
            { value: 'raw', label: 'Raw' },
          ]}
        />
        {results.loading && searching ? (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-3">
            <Loader2 size={12} className="animate-spin text-accent-ink" aria-hidden />
            {wantsExternal ? 'Searching local + online…' : 'Searching…'}
          </span>
        ) : showRecent && list.length > 0 ? (
          <span className="eyebrow !text-[10px]">{slotLabel ? `${slotLabel} history` : 'Personal history'}</span>
        ) : browsingCustom ? (
          <span className="eyebrow !text-[10px]">My custom foods</span>
        ) : browsingRecipes ? (
          <span className="eyebrow !text-[10px]">Saved recipes</span>
        ) : null}
      </div>

      {searching && results.error && !response ? (
        <div className="mt-3">
          <LoadError error={results.error} what="food search" onRetry={results.reload} compact />
        </div>
      ) : null}
      {showRecent && recentOnly && recents.error && !recents.data ? (
        <div className="mt-3">
          <LoadError error={recents.error} what="recent foods" onRetry={recents.reload} compact />
        </div>
      ) : null}
      {browsingCustom && customFoods.error && !customFoods.data ? (
        <div className="mt-3">
          <LoadError error={customFoods.error} what="custom foods" onRetry={customFoods.reload} compact />
        </div>
      ) : null}
      {browsingRecipes && savedRecipes.error && !savedRecipes.data ? (
        <div className="mt-3">
          <LoadError error={savedRecipes.error} what="recipes" onRetry={savedRecipes.reload} compact />
        </div>
      ) : null}

      {response?.match_quality === 'generic_fallback' || response?.match_quality === 'ambiguous' ? (
        <p role="status" className="mt-3 rounded-xl border border-line bg-surface/65 px-3 py-2 text-[12.5px] text-ink-2">
          {response.match_quality === 'generic_fallback' ? 'Only generic substitutes were found' : 'Several products could match'} for “{q}”.
        </p>
      ) : null}

      {canCreate ? (
        creating ? (
          <QuickCustomFood
            key={creating.key}
            className="mt-3.5"
            initialName={creating.name}
            submitVerb={createVerb}
            onCancel={() => setCreating(null)}
            onCreated={(food, grams) => {
              setCreating(null);
              setText('');
              onPick(food, grams);
              onCreated?.(food, grams ?? undefined);
            }}
          />
        ) : (
          <button
            type="button"
            className="mt-2.5 flex min-h-[44px] w-full items-center gap-2 border-b border-line py-2 text-left text-[12.5px] font-semibold text-accent-ink transition-colors hover:text-ink sm:min-h-[36px]"
            onClick={openCreate}
          >
            <Plus size={14} aria-hidden />
            <span className="min-w-0 break-words">{text.trim() ? <>Add “{text.trim()}” as custom / estimate</> : 'Create a custom food or quick estimate'}</span>
          </button>
        )
      ) : null}

      {list.length > 0 ? (
        <ul className="mt-2.5 divide-y divide-line border-y border-line">
          {list.map((food) => {
            const count = picked?.get(food.food_id) ?? 0;
            const match = searching ? response?.matches?.find((m) => m.food_id === food.food_id) : undefined;
            const hist = food.history ?? null;
            const relDate = formatRelativeDate(hist?.last_logged_at);
            const usualG = hist?.typical_grams && hist.typical_grams > 0 ? Math.round(hist.typical_grams) : hist?.last_grams && hist.last_grams > 0 ? Math.round(hist.last_grams) : null;
            const pickG = preferredGrams(food);
            return (
              <li key={food.food_id} className="flex items-start gap-3 py-3 sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-[14px] font-semibold leading-snug text-ink">
                    {food.name}
                    {food.brand ? <span className="ml-1.5 text-[12.5px] font-normal text-ink-3">{food.brand}</span> : null}
                  </p>

                  {/* Personal history & provenance chips */}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {hist && hist.use_count > 0 ? (
                      <span className="chip chip-accent" data-tip="Times you have logged this food">
                        <Clock size={10} aria-hidden />
                        Logged <span className="num">{fmt(hist.use_count)}×</span>
                      </span>
                    ) : null}
                    {relDate ? <span className="chip">{relDate}</span> : null}
                    {usualG !== null ? (
                      <span className="chip chip-cobalt" data-tip="Pre-filled portion from your logging history">
                        Usually <span className="num">{fmt(usualG)} g</span>
                      </span>
                    ) : null}
                    {food.match.method === 'alias' ? (
                      <span className="chip chip-gold">
                        <Zap size={10} aria-hidden /> Alias
                      </span>
                    ) : null}
                    <SourceChip food={food} />
                  </div>

                  {match ? (
                    <div className="mt-1.5 text-[12px] text-ink-2">
                      {match.match_quality === 'generic_fallback' || match.match_quality === 'ambiguous' ? (
                        <span className="chip chip-attn">{MATCH_LABEL[match.match_quality]}</span>
                      ) : null}
                      {match.substitute_reason || match.missing_brand_or_product ? (
                        <p className="mt-1 text-[11.5px] text-gold-ink">{match.substitute_reason ?? 'This food lacks the specified brand or product details.'}</p>
                      ) : null}
                    </div>
                  ) : searching && q.includes(' ') ? (
                    <p className="mt-1 text-[11.5px] text-ink-3">Check the name and brand before adding.</p>
                  ) : null}

                  <p className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-3">
                    <span className={cx('font-semibold uppercase tracking-[0.06em]', food.preparation_state === 'unspecified' ? 'text-gold-ink' : 'text-ink-2')}>
                      {food.preparation_state === 'unspecified' ? 'unspecified' : food.preparation_state.replace('_', ' ')}
                    </span>
                    <span className="font-medium text-ink">
                      <Num value={energyValue(food.per_100g.energy_kcal, units)} /> {units.energy_unit}
                    </span>
                    <span>
                      <span className="font-semibold text-accent-ink">P</span> <Num value={food.per_100g.protein_g} decimals={1} />
                    </span>
                    <span>
                      <span className="font-semibold text-coral-ink">C</span> <Num value={food.per_100g.carbohydrate_g} decimals={1} />
                    </span>
                    <span>
                      <span className="font-semibold text-gold-ink">F</span> <Num value={food.per_100g.fat_g} decimals={1} />
                    </span>
                    <span className="text-[11px]">/ 100 g</span>
                  </p>
                </div>

                <button
                  type="button"
                  className={cx('btn btn-sm min-h-[44px] shrink-0 px-3.5 sm:min-h-[34px] sm:px-3', count > 0 && 'btn-ink')}
                  onClick={() => onPick(food, pickG)}
                  aria-label={`${actionLabel} ${food.name} (${pickG} g)`}
                >
                  <Plus size={13} aria-hidden /> {actionLabel}
                  {count > 0 ? <span className="num">· {count}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : browsingLoading ? (
        <SkeletonRows rows={3} className="mt-3" />
      ) : noMatch ? (
        <div role="status" className="mt-3 rounded-2xl border border-line bg-surface/65 px-4 py-4">
          <p className="text-[13.5px] font-semibold text-ink">No local match for “{q}”</p>
          <p className="mt-1 text-[12.5px] text-ink-3">
            {sourceFilter !== 'all'
              ? `No results under ${SOURCE_OPTIONS.find((s) => s.value === sourceFilter)?.label ?? sourceFilter}. Switch back to All or search online catalogues.`
              : 'Search live USDA & Open Food Facts catalogues or save it as a quick custom food.'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {sourceFilter !== 'all' ? (
              <button type="button" className="btn btn-sm min-h-[44px] sm:min-h-[34px]" onClick={() => setSourceFilter('all')}>
                Show All sources
              </button>
            ) : null}
            {!wantsExternal ? (
              <button type="button" className="btn btn-primary btn-sm min-h-[44px] sm:min-h-[34px]" onClick={enableExternalSearch}>
                <Globe size={14} aria-hidden /> Search USDA &amp; Open Food Facts
              </button>
            ) : null}
            {canCreate && !creating ? (
              <button type="button" className="btn btn-sm min-h-[44px] sm:min-h-[34px]" onClick={openCreate}>
                <Plus size={14} aria-hidden /> Quick custom food
              </button>
            ) : null}
          </div>
        </div>
      ) : browsingCustom && customFoods.data?.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-ink-3">No custom foods saved yet. Tap “Create a custom food” above to add one.</p>
      ) : browsingRecipes && savedRecipes.data?.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-ink-3">No saved recipes yet. Build one under Nutrition → Recipes &amp; Shortcuts.</p>
      ) : showRecent && recents.data ? (
        <p className="mt-3 text-[12.5px] text-ink-3">
          {recents.data.length === 0
            ? 'Nothing logged yet — foods you log appear here.'
            : `No matching recent foods${prep !== 'any' ? ` (${prep})` : ''}.`}
        </p>
      ) : !searching && !recentOnly ? (
        <p className="mt-3 text-[12.5px] text-ink-3">Type at least 2 characters to search, or filter by My History, Custom, or Recipes above.</p>
      ) : null}

      {/* Prompt to expand into USDA / Open Food Facts when local results exist */}
      {searching && !wantsExternal && !noMatch && response != null && !results.loading ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-line bg-surface/55 px-3.5 py-2.5">
          <p className="min-w-0 text-[12.5px] text-ink-2">Not seeing the exact product? Search online databases.</p>
          <button type="button" className="btn btn-sm min-h-[44px] shrink-0 sm:min-h-[34px]" onClick={enableExternalSearch}>
            <Globe size={13} className="text-accent-ink" aria-hidden /> Search USDA &amp; Open Food Facts
          </button>
        </div>
      ) : null}

      {/* Online Catalogues (USDA FDC / Open Food Facts) section */}
      {searching && (externalCandidates.length > 0 || wantsExternal) ? (
        <section aria-label="Online Catalogues (USDA / Open Food Facts)" className="mt-4 rounded-2xl border border-line bg-surface/55 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Globe size={14} className="text-accent-ink" aria-hidden />
              <span>Online Catalogues (USDA / Open Food Facts)</span>
            </h3>
            {externalCandidates.length > 0 ? <span className="chip num">{externalCandidates.length} found</span> : null}
          </div>

          {importError ? (
            <div className="mt-2.5">
              <InlineError error={importError} />
            </div>
          ) : null}

          {results.loading && wantsExternal && externalCandidates.length === 0 ? (
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-3">
              <Loader2 size={14} className="animate-spin text-accent-ink" aria-hidden />
              Looking up “{q}” in USDA FoodData Central &amp; Open Food Facts…
            </div>
          ) : response?.offline ? (
            <p className="mt-2.5 text-[12.5px] text-gold-ink">Offline — online USDA and Open Food Facts lookup needs a connection.</p>
          ) : externalCandidates.length === 0 ? (
            <p className="mt-2.5 text-[12.5px] text-ink-3">No additional external matches found for “{q}”. Try another spelling or create a custom food.</p>
          ) : (
            <ul className="mt-2.5 divide-y divide-line border-t border-line">
              {externalCandidates.map((item) => {
                const idKey = `${item.source}:${item.external_id}`;
                const busy = importingId === idKey;
                const isUsda = item.source === 'usda';
                return (
                  <li key={idKey} className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-[13.5px] font-semibold leading-snug text-ink">
                        {item.name}
                        {item.brand ? <span className="ml-1.5 text-[12px] font-normal text-ink-3">{item.brand}</span> : null}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className={cx('chip', isUsda ? 'chip-accent' : 'chip-cobalt')}>
                          {isUsda ? 'USDA FDC' : 'Open Food Facts'}
                        </span>
                        {item.match_quality === 'generic_fallback' || item.match_quality === 'ambiguous' ? (
                          <span className="chip chip-attn">{MATCH_LABEL[item.match_quality]}</span>
                        ) : null}
                      </div>
                      {item.substitute_reason || item.missing_brand_or_product ? (
                        <p className="mt-1 text-[11.5px] text-gold-ink">{item.substitute_reason ?? 'Brand or product details differ.'}</p>
                      ) : null}
                      <p className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-3">
                        <span className="font-medium text-ink">
                          <Num value={energyValue(item.per_100g.energy_kcal, units)} /> {units.energy_unit}
                        </span>
                        <span>
                          <span className="font-semibold text-accent-ink">P</span> <Num value={item.per_100g.protein_g} decimals={1} />
                        </span>
                        <span>
                          <span className="font-semibold text-coral-ink">C</span> <Num value={item.per_100g.carbohydrate_g} decimals={1} />
                        </span>
                        <span>
                          <span className="font-semibold text-gold-ink">F</span> <Num value={item.per_100g.fat_g} decimals={1} />
                        </span>
                        <span className="text-[11px]">/ 100 g</span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-ink-3">{item.attribution}</p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm min-h-[44px] shrink-0 self-start px-3.5 sm:min-h-[34px] sm:self-center"
                      disabled={importingId !== null}
                      onClick={() => void importCandidate(item)}
                    >
                      {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Download size={13} aria-hidden />}
                      {busy ? 'Importing…' : 'Import & Add'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
