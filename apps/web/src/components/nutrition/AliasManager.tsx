'use client';

import { Loader2, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { useId, useState } from 'react';
import type { RecipeDto } from '@cadence/contracts';
import { api, notifyDataChanged, type FoodAliasDto, type FoodSearchResult } from '../../lib/client/api';
import { fmt, toNumber } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { cx, EmptyState, InlineError, LoadError, Segmented, Sheet, SkeletonRows } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { FoodSearch, preferredGrams } from './FoodSearch';

/** What a shortcut points at, as chosen in the editor. */
interface Target {
  food_id: string;
  name: string;
  kind: FoodAliasDto['food_kind'];
  /** Placeholder for the default weight: the food's portion or the recipe's serving. */
  suggestedGrams: number | null;
}

interface Draft {
  /** Set when editing; a renamed phrase replaces the old shortcut. */
  id: string | null;
  phrase: string;
  target: Target | null;
  grams: string;
}

const MAX_PHRASE = 80;

/**
 * Food shortcuts ("my coffee" → oat-milk latte, 350 g). Frameless list with use counts and one-tap delete
 * (with Undo); create and edit open a Sheet where the phrase points at any catalog food, custom food or recipe.
 */
export function AliasManager() {
  const toast = useToast();
  const aliases = useApi('foods:aliases', (s) => api.foods.aliases.list(s));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = async (alias: FoodAliasDto) => {
    setRemoving(alias.id);
    try {
      await api.foods.aliases.remove(alias.id);
      aliases.setData((list) => (list ? list.filter((a) => a.id !== alias.id) : list));
      notifyDataChanged();
      toast.push({
        title: `Shortcut “${alias.alias_text}” deleted`,
        tone: 'ok',
        undo: async () => {
          await api.foods.aliases.upsert({
            alias: alias.alias_text,
            food_id: alias.food_id,
            default_grams: alias.default_grams,
            default_preparation_state: alias.default_preparation_state,
          });
          notifyDataChanged();
        },
      });
    } catch (error) {
      toast.fail("Shortcut wasn't deleted", error);
    } finally {
      setRemoving(null);
    }
  };

  const list = [...(aliases.data ?? [])].sort((a, b) => a.alias_text.localeCompare(b.alias_text));

  return (
    <div>
      <div className="flex items-center justify-between gap-3 pb-3">
        <p className="min-w-0 text-[12.5px] leading-snug text-ink-3">Type or say a phrase — “my coffee” — and it logs the same food at the same weight.</p>
        <button type="button" className="btn btn-sm min-h-[44px] shrink-0 sm:min-h-[32px]" onClick={() => setDraft({ id: null, phrase: '', target: null, grams: '' })}>
          <Plus size={14} aria-hidden /> New shortcut
        </button>
      </div>

      {aliases.initial ? (
        <SkeletonRows rows={3} />
      ) : aliases.data === null ? (
        <LoadError error={aliases.error} what="your shortcuts" onRetry={aliases.reload} compact />
      ) : list.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState title="No shortcuts yet">Point a phrase at any food or recipe. Shortcuts appear under Saved when you add food, and the Quick-Log bar matches them first.</EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {list.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink">
                <Zap size={14} aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">“{a.alias_text}”</p>
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
                  <span className="min-w-0 truncate text-ink-2">
                    {a.food_name}
                    {a.food_kind === 'recipe' ? ' · recipe' : ''}
                  </span>
                  <span className="chip num">{a.default_grams !== null ? `${fmt(a.default_grams)} g` : 'portion'}</span>
                  <span className="chip chip-accent num" data-tip={a.last_used_at ? `Last used ${new Date(a.last_used_at).toLocaleDateString()}` : 'Not used yet'}>
                    used {fmt(a.use_count)}×
                  </span>
                </p>
              </div>
              <button
                type="button"
                className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
                aria-label={`Edit shortcut ${a.alias_text}`}
                title="Edit"
                onClick={() =>
                  setDraft({
                    id: a.id,
                    phrase: a.alias_text,
                    target: { food_id: a.food_id, name: a.food_name, kind: a.food_kind, suggestedGrams: null },
                    grams: a.default_grams !== null ? String(a.default_grams) : '',
                  })
                }
              >
                <Pencil size={14} aria-hidden />
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-icon !h-11 !min-h-11 !w-11 shrink-0 sm:!h-9 sm:!min-h-9 sm:!w-9"
                aria-label={`Delete shortcut ${a.alias_text}`}
                title="Delete"
                disabled={removing !== null}
                onClick={() => void remove(a)}
              >
                {removing === a.id ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Trash2 size={14} aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      )}

      {draft ? (
        <ShortcutEditor
          key={draft.id ?? 'new'}
          draft={draft}
          onClose={() => setDraft(null)}
          onSaved={(saved) => {
            aliases.setData((prev) => {
              const rest = (prev ?? []).filter((a) => a.id !== saved.id && a.id !== draft.id);
              return [...rest, saved];
            });
            setDraft(null);
          }}
        />
      ) : null}
    </div>
  );
}

function ShortcutEditor({ draft, onClose, onSaved }: { draft: Draft; onClose: () => void; onSaved: (alias: FoodAliasDto) => void }) {
  const toast = useToast();
  const uid = useId();
  const [phrase, setPhrase] = useState(draft.phrase);
  const [target, setTarget] = useState<Target | null>(draft.target);
  const [gramsText, setGramsText] = useState(draft.grams);
  const [source, setSource] = useState<'food' | 'recipe'>(draft.target?.kind === 'recipe' ? 'recipe' : 'food');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const recipes = useApi(source === 'recipe' ? 'recipes' : null, (s) => api.recipes.list(s));

  const grams = gramsText.trim() === '' ? null : toNumber(gramsText);
  const gramsInvalid = gramsText.trim() !== '' && (grams === null || !(grams > 0));
  const problem = !phrase.trim() ? 'Enter a phrase' : !target ? 'Choose a food or recipe' : gramsInvalid ? 'Default weight must be more than 0 g' : null;

  const chooseFood = (food: FoodSearchResult, pickedGrams?: number | null) => {
    const suggested = pickedGrams && pickedGrams > 0 ? pickedGrams : preferredGrams(food);
    setTarget({ food_id: food.food_id, name: food.brand ? `${food.name} · ${food.brand}` : food.name, kind: food.kind, suggestedGrams: suggested });
    if (gramsText.trim() === '' && suggested) setGramsText(String(Math.round(suggested)));
  };
  const chooseRecipe = (recipe: RecipeDto) => {
    if (!recipe.food_id) return;
    setTarget({ food_id: recipe.food_id, name: recipe.name, kind: 'recipe', suggestedGrams: recipe.serving_grams });
    if (gramsText.trim() === '' && recipe.serving_grams) setGramsText(String(Math.round(recipe.serving_grams)));
  };

  const save = async () => {
    if (problem || !target) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.foods.aliases.upsert({ alias: phrase.trim(), food_id: target.food_id, default_grams: grams });
      // Renaming creates the new phrase first, then retires the old one so there is never a gap.
      if (draft.id && res.alias.id !== draft.id) await api.foods.aliases.remove(draft.id).catch(() => undefined);
      playSound('log');
      notifyDataChanged();
      toast.push({ title: `Shortcut “${res.alias.alias_text}” saved`, detail: `→ ${res.alias.food_name}${grams ? ` · ${fmt(grams)} g` : ''}`, tone: 'ok' });
      onSaved(res.alias);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const recipeList = (recipes.data ?? []).filter((r) => r.food_id !== null);

  return (
    <Sheet
      open
      onClose={onClose}
      eyebrow="Recipes & Shortcuts"
      title={draft.id ? 'Edit shortcut' : 'New shortcut'}
      width={560}
      footer={
        <div className="flex flex-wrap items-center gap-3 pb-[env(safe-area-inset-bottom)] sm:pb-0">
          <p className="min-w-0 flex-1 text-[12px] text-gold-ink">{problem && (phrase.trim() || target) ? problem : ''}</p>
          <button type="button" className="btn btn-quiet min-h-[44px] sm:min-h-0" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary min-h-[44px] sm:min-h-0" disabled={problem !== null || busy} onClick={() => void save()}>
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null} Save shortcut
          </button>
        </div>
      }
    >
      <label className="block" htmlFor={`${uid}-phrase`}>
        <span className="label">Phrase</span>
        <input
          id={`${uid}-phrase`}
          className="input min-h-[44px] sm:min-h-0"
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          placeholder="morning coffee"
          maxLength={MAX_PHRASE}
          autoComplete="off"
          autoFocus
        />
        <span className="mt-1 block text-[11.5px] text-ink-3">What you would type or say. Matching ignores case.</span>
      </label>

      <div className="mt-5 border-t border-line pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="eyebrow">Points at</p>
          <Segmented
            size="sm"
            label="Shortcut target type"
            value={source}
            onChange={setSource}
            tone="accent"
            options={[
              { value: 'food', label: 'Food' },
              { value: 'recipe', label: 'Recipe' },
            ]}
          />
        </div>

        {target ? (
          <div className="mt-3 flex items-center gap-3 rounded-2xl border border-line border-l-[3px] border-l-accent bg-surface/65 p-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-semibold text-ink">{target.name}</p>
              <p className="text-[11.5px] text-ink-3">{target.kind === 'recipe' ? 'Recipe' : target.kind === 'user_custom' ? 'Your food' : target.kind === 'branded' ? 'Branded food' : 'Generic food'}</p>
            </div>
            <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[32px]" onClick={() => setTarget(null)}>
              Change
            </button>
          </div>
        ) : source === 'food' ? (
          <div className="mt-3">
            <FoodSearch onPick={chooseFood} actionLabel="Choose" placeholder="Search any food…" allowCreate createVerb="choose" />
          </div>
        ) : recipes.initial ? (
          <SkeletonRows rows={2} className="mt-3" />
        ) : recipes.data === null ? (
          <div className="mt-3">
            <LoadError error={recipes.error} what="your recipes" onRetry={recipes.reload} compact />
          </div>
        ) : recipeList.length === 0 ? (
          <p className="mt-3 text-[12.5px] text-ink-3">No recipes yet — build one in the Recipes list first.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {recipeList.map((r) => (
              <li key={r.id}>
                <button type="button" className="flex min-h-[48px] w-full items-center gap-3 py-2 text-left transition-colors active:bg-surface/60" onClick={() => chooseRecipe(r)}>
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">{r.name}</span>
                  <span className="num shrink-0 text-[12px] text-ink-3">{r.serving_grams !== null ? `${fmt(r.serving_grams)} g serving` : '— g serving'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <label className="block" htmlFor={`${uid}-grams`}>
          <span className="label">
            Default weight <span className="font-normal text-ink-3">· optional</span>
          </span>
          <span className="flex items-center gap-1.5">
            <input
              id={`${uid}-grams`}
              className={cx('input input-num min-h-[44px] !w-[110px] sm:min-h-0', gramsInvalid && '!border-gold')}
              inputMode="decimal"
              value={gramsText}
              onChange={(e) => setGramsText(e.target.value)}
              placeholder={target?.suggestedGrams ? fmt(target.suggestedGrams) : '—'}
            />
            <span className="text-[11.5px] text-ink-3">g</span>
          </span>
          <span className="mt-1 block text-[11.5px] text-ink-3">Blank uses the food’s own default portion.</span>
        </label>
      </div>

      {error ? (
        <div className="mt-4">
          <InlineError error={error} />
          <p className="mt-1 text-[11.5px] text-ink-3">Nothing was saved.</p>
        </div>
      ) : null}
    </Sheet>
  );
}
