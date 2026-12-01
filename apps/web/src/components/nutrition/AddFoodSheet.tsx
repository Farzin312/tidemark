'use client';

import { ChevronRight, ImagePlus, Loader2, ScanBarcode, ScanText, Trash2, Wand2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { MealSlot } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, runUndo, type FoodSearchResult } from '../../lib/client/api';
import { fmtDate, SLOT_LABEL, toNumber, uuid } from '../../lib/client/format';
import { countFoodPhrases, macrosFor, stageFromText, sumMacros, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { VoiceRecorder } from '../coach/VoiceRecorder';
import { MealSlotIcon } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, InlineError, Sheet, ViewTabs } from '../ui/kit';
import { useToast } from '../ui/Toast';
import type { ScanTab } from './BarcodeModal';
import { FoodSearch } from './FoodSearch';
import { StagingList } from './StagingList';

type AddTab = 'scan' | 'recent' | 'search' | 'quick';

const TABS: { value: AddTab; label: string }[] = [
  { value: 'scan', label: 'Scan & Photo' },
  { value: 'recent', label: 'Recent' },
  { value: 'search', label: 'Search' },
  { value: 'quick', label: 'Quick add' },
];

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];

interface Picked {
  id: string;
  food: FoodSearchResult;
  grams: number | null;
}

/**
 * Add food to one meal slot. Four ways in, one open at a time: a photo or barcode, something eaten recently,
 * a search, or a typed line. Picks from Recent and Search collect in one list and are logged as a single meal.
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
  const [tab, setTab] = useState<AddTab>(initialTab);
  const [slot, setSlot] = useState<MealSlot>(initialSlot);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const counts = new Map<string, number>();
  for (const p of picked) counts.set(p.food.food_id, (counts.get(p.food.food_id) ?? 0) + 1);
  const loggable = picked.filter((p) => p.grams !== null && p.grams > 0);
  const sum = sumMacros(picked.map((p) => macrosFor(p.food.per_100g as MacroLine, p.grams)));

  const pick = (food: FoodSearchResult) => {
    setError(null);
    setPicked((list) => [...list, { id: uuid(), food, grams: food.default_portion ? Math.round(food.default_portion.gram_weight) : 100 }]);
  };

  const log = async () => {
    if (loggable.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.meals.create({ logged_date: date, meal_slot: slot, items: loggable.map((p) => ({ food_id: p.food.food_id, quantity: p.grams ?? 0, unit: 'g' })) });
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

  const picking = tab === 'recent' || tab === 'search';

  return (
    <Sheet
      open
      onClose={onClose}
      eyebrow={fmtDate(date)}
      title={
        <span className="flex items-center gap-2">
          <MealSlotIcon slot={slot} size={20} tone="terracotta" active />
          Add to {SLOT_LABEL[slot]}
        </span>
      }
      width={600}
      footer={
        picking && picked.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3 pb-[env(safe-area-inset-bottom)] sm:flex-nowrap sm:pb-0">
            <p className="min-w-0 flex-1 text-[12.5px] text-ink-2">
              <span className="num font-semibold text-ink">{picked.length}</span> item{picked.length === 1 ? '' : 's'} ·{' '}
              <Num value={sum.totals.energy_kcal} unit="kcal" partial={{ known: sum.known.energy_kcal, total: sum.count }} />
            </p>
            <button type="button" className="btn btn-primary tactile min-h-[44px] shrink-0" disabled={busy || loggable.length === 0} onClick={() => void log()}>
              {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Log to {SLOT_LABEL[slot]}
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="no-scrollbar -mx-1 -mt-1 mb-3 flex gap-1.5 overflow-x-auto px-1" role="radiogroup" aria-label="Meal slot">
        {SLOTS.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={slot === s} data-on={slot === s} className="pill min-h-[44px] shrink-0 px-3.5 sm:min-h-[30px] sm:px-3" onClick={() => setSlot(s)}>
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
        <div role="tabpanel" aria-label={tab === 'recent' ? 'Recent foods' : 'Search foods'}>
          {/* Keyed so switching tabs resets the query but never the picked list. */}
          <FoodSearch key={tab} onPick={pick} picked={counts} recentOnly={tab === 'recent'} recent={false} autoFocus={tab === 'search'} />
          {picked.length > 0 ? (
            <div className="mt-5 border-t border-line pt-4">
              <p className="eyebrow">Adding</p>
              <ul className="mt-1 divide-y divide-line">
                {picked.map((p) => {
                  const macros = macrosFor(p.food.per_100g as MacroLine, p.grams);
                  return (
                    <li key={p.id} className="flex items-center gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-ink">{p.food.name}</p>
                        <p className="text-[11.5px] text-ink-3">
                          <Num value={macros.energy_kcal} unit="kcal" /> · P <Num value={macros.protein_g} decimals={1} />
                        </p>
                      </div>
                      <input
                        className={cx('input input-sm input-num min-h-[44px] !w-[82px] sm:min-h-[34px] sm:!w-[76px]', (p.grams === null || p.grams <= 0) && '!border-attn')}
                        inputMode="decimal"
                        aria-label={`Grams of ${p.food.name}`}
                        defaultValue={p.grams ?? ''}
                        onChange={(e) => {
                          const g = toNumber(e.target.value);
                          setPicked((list) => list.map((x) => (x.id === p.id ? { ...x, grams: g } : x)));
                        }}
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

function ScanRow({ icon, title, note, onClick }: { icon: ReactNode; title: string; note: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="group flex min-h-[56px] w-full items-center gap-3 py-3.5 text-left transition-colors active:bg-surface/60">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-ink-2 transition-colors duration-150 group-hover:text-ink">{icon}</span>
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
