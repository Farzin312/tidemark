'use client';

import { ChevronRight, ImagePlus, Loader2, Plus, ScanBarcode, ScanText, Trash2, Wand2, Zap } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import type { MealSlot, RecipeDto } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, runUndo, type FoodAliasDto, type FoodSearchResult } from '../../lib/client/api';
import { aliasGrams, foodDetailToResult, isEstimatedFood, recipeToResult } from '../../lib/client/foods';
import { fmt, fmtDate, SLOT_LABEL, toNumber, uuid } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { countFoodPhrases, macrosFor, stageFromText, sumMacros, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { energyValue, useUnits } from '../../lib/client/units';
import { VoiceRecorder } from '../coach/VoiceRecorder';
import { MealSlotIcon } from '../ui/CadenceIcons';
import { Num, TotalNum } from '../ui/Num';
import { cx, InlineError, LoadError, Sheet, SkeletonRows, ViewTabs } from '../ui/kit';
import { useToast } from '../ui/Toast';
import type { ScanTab } from './BarcodeModal';
import { FoodSearch, preferredGrams } from './FoodSearch';
import { SourceChip, StagingList } from './StagingList';

type AddTab = 'recent' | 'saved' | 'search' | 'quick' | 'scan';

const TABS: { value: AddTab; label: string }[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'saved', label: 'Saved' },
  { value: 'search', label: 'Search' },
  { value: 'quick', label: 'Quick add' },
  { value: 'scan', label: 'Scan & Photo' },
];

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];

interface Picked {
  id: string;
  food: FoodSearchResult;
  grams: number | null;
  gramsText: string;
}

interface PortionPreset {
  key: string;
  label: string;
  grams: number;
}

function presetsFor(food: FoodSearchResult): PortionPreset[] {
  const out: PortionPreset[] = [];
  const seen = new Set<number>();
  const addPreset = (key: string, label: string, raw: number | null | undefined) => {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return;
    const g = Math.round(raw);
    if (seen.has(g)) return;
    seen.add(g);
    out.push({ key, label, grams: g });
  };
  addPreset('typical', `Usually ${fmt(Math.round(food.history?.typical_grams ?? 0))} g`, food.history?.typical_grams);
  addPreset('last', `Last ${fmt(Math.round(food.history?.last_grams ?? 0))} g`, food.history?.last_grams);
  if (food.default_portion && food.default_portion.gram_weight > 0) {
    const g = Math.round(food.default_portion.gram_weight);
    addPreset('default', `${food.default_portion.label} · ${fmt(g)} g`, g);
  }
  addPreset('100g', '100 g', 100);
  return out;
}

/**
 * Add food to one meal slot. Five ways in, one open at a time: something eaten recently (boosted by meal slot),
 * a saved shortcut or recipe, a search (with personal history, source filters, barcode scan, live USDA/OFF
 * import, and inline custom food), a typed line, or a photo / barcode. Picks collect in one tray with live
 * macro recalculation and log as one meal.
 */
export function AddFoodSheet({
  open,
  onClose,
  date,
  slot,
  onScan,
  initialTab = 'recent',
}: {
  open: boolean;
  onClose: () => void;
  date: string;
  slot: MealSlot;
  /** Hand off to the Scan & Photo sheet on the chosen method, keeping the slot. */
  onScan: (tab: ScanTab, slot: MealSlot) => void;
  initialTab?: AddTab;
}) {
  // The body is keyed so each open starts clean on the requested slot and tab.
  return open ? <AddFoodBody key={`${slot}:${initialTab}`} date={date} slot={slot} onClose={onClose} onScan={onScan} initialTab={initialTab} /> : null;
}

function AddFoodBody({ date, slot: initialSlot, onClose, onScan, initialTab }: { date: string; slot: MealSlot; onClose: () => void; onScan: (tab: ScanTab, slot: MealSlot) => void; initialTab: AddTab }) {
  const toast = useToast();
  const units = useUnits();
  const [tab, setTab] = useState<AddTab>(initialTab);
  const [slot, setSlot] = useState<MealSlot>(initialSlot);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const counts = new Map<string, number>();
  for (const p of picked) counts.set(p.food.food_id, (counts.get(p.food.food_id) ?? 0) + 1);
  const loggable = picked.filter((p) => p.grams !== null && p.grams > 0);
  const sum = sumMacros(picked.map((p) => macrosFor(p.food.per_100g as MacroLine, p.grams)));

  const pick = (food: FoodSearchResult, grams?: number | null) => {
    setError(null);
    const g = grams !== undefined && grams !== null && grams > 0 ? Math.round(grams * 10) / 10 : preferredGrams(food);
    setPicked((list) => [...list, { id: uuid(), food, grams: g, gramsText: String(g) }]);
  };

  const setItemGrams = (id: string, grams: number | null, gramsText: string) => {
    setPicked((list) => list.map((x) => (x.id === id ? { ...x, grams, gramsText } : x)));
  };

  const log = async () => {
    if (loggable.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.meals.create({ logged_date: date, meal_slot: slot, items: loggable.map((p) => ({ food_id: p.food.food_id, quantity: p.grams ?? 0, unit: 'g' })) });
      playSound('log');
      if (isQueued(res)) toast.push({ title: 'Queued', detail: 'Syncs when online', tone: 'attn' });
      else {
        notifyDataChanged();
        toast.push({ title: `${SLOT_LABEL[slot]} logged`, detail: `${loggable.length} item${loggable.length === 1 ? '' : 's'} · ${fmtDate(date)}`, tone: 'ok', undo: res.undo ?? null });
      }
      onClose();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const picking = tab === 'recent' || tab === 'saved' || tab === 'search';

  return (
    <Sheet
      open
      onClose={onClose}
      eyebrow={fmtDate(date)}
      title={
        <span className="flex items-center gap-2">
          <MealSlotIcon slot={slot} size={20} tone="accent" active />
          Add to {SLOT_LABEL[slot]}
        </span>
      }
      width={620}
      footer={
        picking && picked.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3 pb-[env(safe-area-inset-bottom)] sm:flex-nowrap sm:pb-0">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-ink">
                <span className="num">{picked.length}</span> item{picked.length === 1 ? '' : 's'} ·{' '}
                <Num value={energyValue(sum.totals.energy_kcal, units)} unit={units.energy_unit} partial={{ known: sum.known.energy_kcal, total: sum.count }} />
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-[11.5px] text-ink-3">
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
            </div>
            <button type="button" className="btn btn-primary min-h-[44px] shrink-0" disabled={busy || loggable.length === 0} onClick={() => void log()}>
              {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Log to {SLOT_LABEL[slot]}
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="-mt-1 mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Meal slot">
        {SLOTS.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={slot === s} data-on={slot === s} data-tone="accent" className="pill min-h-[44px] shrink-0 px-3.5 sm:min-h-[30px] sm:px-3" onClick={() => setSlot(s)}>
            {SLOT_LABEL[s]}
          </button>
        ))}
      </div>
      <ViewTabs label="Ways to add food" value={tab} onChange={setTab} options={TABS} className="mb-4" />

      {tab === 'scan' ? (
        <div role="tabpanel" aria-label="Scan and photo">
          <ul className="divide-y divide-line border-y border-line">
            <ScanRow icon={<ImagePlus size={18} aria-hidden />} title="Meal photo" note="Photograph the plate; review the estimated items before logging." onClick={() => onScan('meal', slot)} />
            <ScanRow icon={<ScanText size={18} aria-hidden />} title="Label photo" note="Photograph a Nutrition Facts panel to pre-fill a custom food." onClick={() => onScan('label', slot)} />
            <ScanRow icon={<ScanBarcode size={18} aria-hidden />} title="Barcode" note="Scan with the camera or type the digits." onClick={() => onScan('barcode', slot)} />
          </ul>
        </div>
      ) : null}

      {picking ? (
        <div role="tabpanel" aria-label={tab === 'recent' ? 'Recent foods' : tab === 'saved' ? 'Saved shortcuts and recipes' : 'Search foods'}>
          {tab === 'saved' ? (
            <SavedPanel onPick={pick} picked={counts} onBrowse={() => setTab('search')} />
          ) : (
            /* Keyed so switching tabs resets the query but never the picked list. */
            <FoodSearch
              key={tab}
              onPick={pick}
              picked={counts}
              recentOnly={tab === 'recent'}
              recent={false}
              autoFocus={tab === 'search'}
              allowCreate={tab === 'search'}
              mealSlot={slot}
              onScanBarcode={() => onScan('barcode', slot)}
            />
          )}
          {picked.length > 0 ? (
            <div className="mt-5 border-t border-line pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="eyebrow">Staging tray · {picked.length}</p>
                <button type="button" className="btn btn-quiet btn-sm min-h-[44px] sm:min-h-[30px]" onClick={() => setPicked([])}>
                  Clear
                </button>
              </div>
              <ul className="mt-2 space-y-2.5">
                {picked.map((p) => {
                  const macros = macrosFor(p.food.per_100g as MacroLine, p.grams);
                  const est = isEstimatedFood(p.food);
                  const presets = presetsFor(p.food);
                  return (
                    <li key={p.id} className="rounded-2xl border border-line bg-surface/65 p-3">
                      <div className="flex items-start gap-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-[13.5px] font-semibold text-ink">
                            {p.food.name}
                            {p.food.brand ? <span className="ml-1.5 text-[12px] font-normal text-ink-3">{p.food.brand}</span> : null}
                          </p>
                          <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-3">
                            <span className="font-semibold text-ink">
                              <Num value={energyValue(macros.energy_kcal, units)} unit={units.energy_unit} estimated={est} why={est ? 'Your estimate — not lab-verified' : undefined} />
                            </span>
                            <span>
                              <span className="font-semibold text-accent-ink">P</span> <Num value={macros.protein_g} decimals={1} estimated={est} />
                            </span>
                            <span>
                              <span className="font-semibold text-coral-ink">C</span> <Num value={macros.carbohydrate_g} decimals={1} estimated={est} />
                            </span>
                            <span>
                              <span className="font-semibold text-gold-ink">F</span> <Num value={macros.fat_g} decimals={1} estimated={est} />
                            </span>
                            {est ? <SourceChip food={p.food} /> : null}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <input
                            className={cx('input input-sm input-num min-h-[44px] !w-[82px] sm:min-h-[34px] sm:!w-[76px]', (p.grams === null || p.grams <= 0) && '!border-gold')}
                            inputMode="decimal"
                            aria-label={`Grams of ${p.food.name}`}
                            value={p.gramsText}
                            onChange={(e) => setItemGrams(p.id, toNumber(e.target.value), e.target.value)}
                          />
                          <span className="text-[11.5px] text-ink-3">g</span>
                          <button
                            type="button"
                            className="btn btn-quiet btn-icon btn-sm min-h-[44px] min-w-[44px] shrink-0 sm:min-h-[32px] sm:min-w-[32px]"
                            aria-label={`Remove ${p.food.name}`}
                            onClick={() => setPicked((list) => list.filter((x) => x.id !== p.id))}
                          >
                            <Trash2 size={14} aria-hidden />
                          </button>
                        </div>
                      </div>
                      {presets.length > 1 ? (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={`Serving presets for ${p.food.name}`}>
                          {presets.map((preset) => {
                            const active = p.grams !== null && Math.abs(p.grams - preset.grams) < 0.5;
                            return (
                              <button
                                key={preset.key}
                                type="button"
                                data-on={active}
                                data-tone="quiet"
                                className="pill min-h-[44px] !px-2.5 !text-[11.5px] sm:min-h-[26px]"
                                onClick={() => setItemGrams(p.id, preset.grams, String(preset.grams))}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          {error ? (
            <div className="mt-3">
              <InlineError error={error} />
              <p className="mt-1 text-[11.5px] text-ink-3">Nothing was logged.</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'quick' ? (
        <div role="tabpanel" aria-label="Quick add">
          <QuickAdd date={date} slot={slot} />
        </div>
      ) : null}
    </Sheet>
  );
}

/**
 * Saved shortcuts and recipes, one tap each. A shortcut picks its food at the shortcut's default weight (the
 * food is fetched once so the tray shows real per-100 g values); a recipe adds one serving.
 */
function SavedPanel({
  onPick,
  picked,
  onBrowse,
}: {
  onPick: (food: FoodSearchResult, grams?: number | null) => void;
  picked: ReadonlyMap<string, number>;
  onBrowse: () => void;
}) {
  const toast = useToast();
  const aliases = useApi('foods:aliases', (s) => api.foods.aliases.list(s));
  const recipes = useApi('recipes', (s) => api.recipes.list(s));
  const cache = useRef(new Map<string, FoodSearchResult>());
  const [loadingId, setLoadingId] = useState<string | null>(null);

  const pickAlias = async (alias: FoodAliasDto) => {
    const cached = cache.current.get(alias.food_id);
    if (cached) {
      onPick(cached, aliasGrams(alias, cached));
      return;
    }
    setLoadingId(alias.id);
    try {
      const recipe = alias.recipe_id ? (recipes.data ?? []).find((r) => r.id === alias.recipe_id || r.food_id === alias.food_id) : undefined;
      const food = (recipe ? recipeToResult(recipe) : null) ?? foodDetailToResult(await api.foods.get(alias.food_id), { method: 'alias' });
      cache.current.set(alias.food_id, food);
      onPick(food, aliasGrams(alias, food));
    } catch (error) {
      toast.fail(`Couldn't add “${alias.alias_text}”`, error);
    } finally {
      setLoadingId(null);
    }
  };

  const aliasList = [...(aliases.data ?? [])].sort((a, b) => b.use_count - a.use_count || a.alias_text.localeCompare(b.alias_text));
  const recipeList = (recipes.data ?? []).filter((r): r is RecipeDto & { food_id: string } => r.food_id !== null);
  const empty = aliases.data !== null && recipes.data !== null && aliasList.length === 0 && recipeList.length === 0;

  if (aliases.initial || recipes.initial) return <SkeletonRows rows={3} />;
  if (empty) {
    return (
      <div className="border-y border-line py-6 text-center">
        <p className="text-[14px] font-semibold text-ink">Nothing saved yet</p>
        <p className="mx-auto mt-1 max-w-[42ch] text-[12.5px] leading-snug text-ink-3">
          Give a food a shortcut phrase (“my coffee”) when you create it, or under Nutrition → Recipes &amp; Shortcuts. Recipes you build appear here too.
        </p>
        <button type="button" className="btn btn-sm mt-3 min-h-[44px] sm:min-h-[32px]" onClick={onBrowse}>
          Search foods
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section aria-label="Shortcuts">
        <p className="eyebrow">Shortcuts</p>
        {aliases.error && !aliases.data ? (
          <div className="mt-2">
            <LoadError error={aliases.error} what="shortcuts" onRetry={aliases.reload} compact />
          </div>
        ) : aliasList.length === 0 ? (
          <p className="mt-1.5 text-[12.5px] text-ink-3">No shortcuts yet — add a phrase when you create a food.</p>
        ) : (
          <ul className="mt-1 divide-y divide-line border-y border-line">
            {aliasList.map((a) => {
              const count = picked.get(a.food_id) ?? 0;
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    className="group flex min-h-[52px] w-full items-center gap-3 py-2.5 text-left transition-colors active:bg-surface/60"
                    disabled={loadingId !== null}
                    onClick={() => void pickAlias(a)}
                    aria-label={`Add ${a.alias_text}: ${a.food_name}${a.default_grams ? `, ${fmt(a.default_grams)} grams` : ''}`}
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink">
                      <Zap size={14} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-semibold text-ink">“{a.alias_text}”</span>
                      <span className="block truncate text-[11.5px] text-ink-3">
                        {a.food_name}
                        {a.food_kind === 'recipe' ? ' · recipe' : ''}
                      </span>
                    </span>
                    <span className="num shrink-0 text-[12px] text-ink-2">{a.default_grams !== null ? `${fmt(a.default_grams)} g` : 'portion'}</span>
                    <span className={cx('btn btn-sm pointer-events-none min-h-[36px] shrink-0 px-2.5 sm:min-h-[30px]', count > 0 && 'btn-ink')}>
                      {loadingId === a.id ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Plus size={13} aria-hidden />}
                      {count > 0 ? <span className="num">{count}</span> : <span className="sr-only">Add</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Saved recipes">
        <p className="eyebrow">Recipes</p>
        {recipes.error && !recipes.data ? (
          <div className="mt-2">
            <LoadError error={recipes.error} what="recipes" onRetry={recipes.reload} compact />
          </div>
        ) : recipeList.length === 0 ? (
          <p className="mt-1.5 text-[12.5px] text-ink-3">No recipes yet — build one under Nutrition → Recipes &amp; Shortcuts.</p>
        ) : (
          <ul className="mt-1 divide-y divide-line border-y border-line">
            {recipeList.map((r) => {
              const food = recipeToResult(r);
              const count = picked.get(r.food_id) ?? 0;
              return (
                <li key={r.id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-ink">{r.name}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-[11.5px] text-ink-3">
                      <span className="font-medium text-ink">
                        <TotalNum totals={r.per_serving} code="energy_kcal" unit="kcal" />
                      </span>
                      <span>
                        <span className="font-semibold text-accent-ink">P</span> <TotalNum totals={r.per_serving} code="protein_g" decimals={0} />
                      </span>
                      <span>
                        <Num value={r.serving_grams} unit="g" unknownTip="No serving weight — 100 g is added; adjust in the tray" /> serving
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    className={cx('btn btn-sm min-h-[44px] shrink-0 px-3 sm:min-h-[32px]', count > 0 && 'btn-ink')}
                    disabled={!food}
                    onClick={() => (food ? onPick(food, r.serving_grams ?? 100) : undefined)}
                  >
                    <Plus size={13} aria-hidden /> 1 serving
                    {count > 0 ? <span className="num">· {count}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function ScanRow({ icon, title, note, onClick }: { icon: ReactNode; title: string; note: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="group flex min-h-[56px] w-full items-center gap-3 py-3.5 text-left transition-colors active:bg-surface/60">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-surface text-accent-ink transition-colors duration-150 group-hover:border-line-strong">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold tracking-[-0.01em] text-ink">{title}</span>
          <span className="block text-[12px] leading-snug text-ink-3">{note}</span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-ink-3 transition-colors duration-150 group-hover:text-ink" aria-hidden />
      </button>
    </li>
  );
}

/** Type (or dictate) a line; it becomes editable rows before anything is written. */
function QuickAdd({ date, slot }: { date: string; slot: MealSlot }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [staged, setStaged] = useState<{ key: string; rows: StagedRow[] } | null>(null);
  const phrases = text.trim() ? countFoodPhrases(text) : 0;

  return (
    <div className="space-y-4">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (phrases > 0) setStaged({ key: uuid(), rows: stageFromText(text, slot) });
        }}
      >
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="150g cooked chicken, 200g rice, 1 banana" aria-label="Foods to add" autoComplete="off" autoFocus />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="btn btn-primary" disabled={phrases === 0}>
            <Wand2 size={15} aria-hidden /> Review <span className="num">{phrases}</span> item{phrases === 1 ? '' : 's'}
          </button>
          <VoiceRecorder onTranscript={(t) => setText((prev) => (prev.trim() ? `${prev.trim()}, ${t.text}` : t.text))} label="Dictate" />
        </div>
      </form>
      {staged ? (
        staged.rows.length > 0 ? (
          <div className="border-t border-line pt-4">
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
      ) : (
        <p className="text-[12px] text-ink-3">
          Separate foods with commas. Rows open for review in <span className="font-medium text-ink-2">{SLOT_LABEL[slot]}</span> — nothing is logged until you confirm.
        </p>
      )}
    </div>
  );
}
