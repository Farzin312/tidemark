'use client';

import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import type { PrepState } from '@cadence/contracts';
import { api, type FoodSearchResult } from '../../lib/client/api';
import { useApi, useDebounced } from '../../lib/client/hooks';
import { Num } from '../ui/Num';
import { cx, LoadError, Segmented, SkeletonRows } from '../ui/kit';
import { SourceChip } from './StagingList';

type PrepFilter = 'any' | 'cooked' | 'raw';

/**
 * Live food search with the basis (cooked/raw) always visible on every result. With nothing typed it lists
 * the foods logged most recently, so the common case — eating the same thing again — needs no typing.
 */
export function FoodSearch({
  onPick,
  actionLabel = 'Add',
  placeholder = 'Search foods…',
  autoFocus = false,
  picked,
  recent = true,
  recentOnly = false,
}: {
  onPick: (food: FoodSearchResult) => void;
  actionLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** food_ids already chosen, shown as counted. */
  picked?: ReadonlyMap<string, number>;
  /** Show recently logged foods while the query is empty. */
  recent?: boolean;
  /** Hide the search field and show only the recent list. */
  recentOnly?: boolean;
}) {
  const [text, setText] = useState('');
  const [prep, setPrep] = useState<PrepFilter>('any');
  const q = useDebounced(text.trim(), 260);
  const searching = !recentOnly && q.length >= 2;
  const results = useApi(searching ? `foods:${q}:${prep}` : null, (s) =>
    api.foods.search({ query: q, limit: 12, ...(prep !== 'any' ? { preparation_state: prep as PrepState } : {}) }, s),
  );
  const showRecent = (recent || recentOnly) && !searching && text.trim().length < 2;
  const recents = useApi(showRecent ? 'foods:recent' : null, (s) => api.foods.recent(20, s));
  const recentList = (recents.data ?? []).filter((f) => prep === 'any' || f.preparation_state === prep);
  const list = searching ? (results.data ?? []) : showRecent ? recentList : [];

  return (
    <div>
      {recentOnly ? null : (
        <div className="relative">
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
      )}
      <div className={cx('flex items-center justify-between gap-2', !recentOnly && 'mt-2')}>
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
        {results.loading && searching ? <span className="text-[11.5px] text-ink-3">Searching…</span> : showRecent && list.length > 0 ? <span className="eyebrow !text-[10px]">Recent</span> : null}
      </div>

      {searching && results.error && !results.data ? (
        <div className="mt-3">
          <LoadError error={results.error} what="food search" onRetry={results.reload} compact />
        </div>
      ) : null}
      {/* A server without the recents endpoint just shows the search field: recents are a shortcut, not a dependency. */}
      {showRecent && recentOnly && recents.error && !recents.data ? (
        <div className="mt-3">
          <LoadError error={recents.error} what="recent foods" onRetry={recents.reload} compact />
        </div>
      ) : null}

      {list.length > 0 ? (
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {list.map((food) => {
            const count = picked?.get(food.food_id) ?? 0;
            return (
              <li key={food.food_id} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-semibold text-ink">
                    {food.name}
                    {food.brand ? <span className="ml-1.5 font-normal text-ink-3">{food.brand}</span> : null}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-ink-3">
                    <span className={cx('font-semibold uppercase tracking-[0.06em]', food.preparation_state === 'unspecified' ? 'text-attn' : 'text-ink-2')}>
                      {food.preparation_state === 'unspecified' ? 'unspecified' : food.preparation_state.replace('_', ' ')}
                    </span>
                    <span>
                      <Num value={food.per_100g.energy_kcal} /> kcal
                    </span>
                    <span>
                      P <Num value={food.per_100g.protein_g} decimals={1} />
                    </span>
                    <span>
                      C <Num value={food.per_100g.carbohydrate_g} decimals={1} />
                    </span>
                    <span>
                      F <Num value={food.per_100g.fat_g} decimals={1} />
                    </span>
                    <span className="text-[10.5px]">/ 100 g</span>
                    <SourceChip food={food} />
                  </p>
                </div>
                <button type="button" className={cx('btn btn-sm min-h-[44px] shrink-0 px-3.5 sm:min-h-[32px] sm:px-3', count > 0 && 'btn-ink')} onClick={() => onPick(food)}>
                  <Plus size={13} aria-hidden /> {actionLabel}
                  {count > 0 ? <span className="num">· {count}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : searching && results.data && !results.loading ? (
        <p className="mt-3 text-[12.5px] text-ink-3">No match for “{q}”.</p>
      ) : showRecent && recents.initial ? (
        <SkeletonRows rows={3} className="mt-3" />
      ) : showRecent && recents.data ? (
        <p className="mt-3 text-[12.5px] text-ink-3">{recents.data.length === 0 ? 'Nothing logged yet — foods you log appear here.' : `No recent ${prep} foods.`}</p>
      ) : null}
    </div>
  );
}
