'use client';

import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import type { PrepState } from '@cadence/contracts';
import { api, type FoodSearchResult } from '../../lib/client/api';
import { useApi, useDebounced } from '../../lib/client/hooks';
import { Num } from '../ui/Num';
import { cx, LoadError, Segmented } from '../ui/kit';
import { SourceChip } from './StagingList';

type PrepFilter = 'any' | 'cooked' | 'raw';

/** Live food search with the basis (cooked/raw) always visible on every result. */
export function FoodSearch({
  onPick,
  actionLabel = 'Add',
  placeholder = 'Search foods — chicken breast, oats, olive oil…',
  autoFocus = false,
  picked,
}: {
  onPick: (food: FoodSearchResult) => void;
  actionLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** food_ids already chosen, shown as counted. */
  picked?: ReadonlyMap<string, number>;
}) {
  const [text, setText] = useState('');
  const [prep, setPrep] = useState<PrepFilter>('any');
  const q = useDebounced(text.trim(), 260);
  const results = useApi(q.length >= 2 ? `foods:${q}:${prep}` : null, (s) =>
    api.foods.search({ query: q, limit: 12, ...(prep !== 'any' ? { preparation_state: prep as PrepState } : {}) }, s),
  );
  const list = q.length >= 2 ? (results.data ?? []) : [];

  return (
    <div>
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
      <div className="mt-2 flex items-center justify-between gap-2">
        <Segmented
          size="sm"
          label="Preparation basis filter"
          value={prep}
          onChange={setPrep}
          options={[
            { value: 'any', label: 'Any basis' },
            { value: 'cooked', label: 'Cooked' },
            { value: 'raw', label: 'Raw' },
          ]}
        />
        {results.loading && q.length >= 2 ? <span className="text-[11.5px] text-ink-3">Searching…</span> : null}
      </div>

      {q.length >= 2 && results.error && !results.data ? (
        <div className="mt-3">
          <LoadError error={results.error} what="food search" onRetry={results.reload} compact />
        </div>
      ) : null}

      {list.length > 0 ? (
        <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
          {list.map((food) => {
            const count = picked?.get(food.food_id) ?? 0;
            return (
              <li key={food.food_id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-semibold text-ink">
                    {food.name}
                    {food.brand ? <span className="ml-1.5 font-normal text-ink-3">{food.brand}</span> : null}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-ink-3">
                    <span className={cx('font-bold uppercase tracking-[0.08em]', food.preparation_state === 'unspecified' ? 'text-attn' : 'text-ink-2')}>
                      {food.preparation_state === 'unspecified' ? 'basis unknown' : food.preparation_state.replace('_', ' ')}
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
                <button type="button" className={cx('btn btn-sm shrink-0', count > 0 && 'btn-ink')} onClick={() => onPick(food)}>
                  <Plus size={13} /> {actionLabel}
                  {count > 0 ? <span className="num">· {count}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : q.length >= 2 && results.data && !results.loading ? (
        <p className="mt-3 rounded-xl border border-dashed border-line-strong px-3 py-3 text-[12.5px] text-ink-3">
          No match for “{q}”. Try fewer words, switch the basis filter, or create a custom label food from the barcode tool.
        </p>
      ) : null}
    </div>
  );
}
