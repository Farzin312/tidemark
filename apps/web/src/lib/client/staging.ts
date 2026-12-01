/**
 * Bulk-add staging: turns multi-line / semicolon / "and"-joined text into editable rows *instantly* on the
 * client, then lets the server match foods. All arithmetic goes through `@cadence/domain`, and unknown
 * nutrients stay `null` end to end (never 0).
 */
import { parseOfflineCommand, resolvePortion, scaleNutrients } from '@cadence/domain';
import type { MealSlot, PrepState } from '@cadence/contracts';
import type { FoodSearchResult, MealInput, VisionConfidence, VisionMealItem } from './api';
import { uuid } from './format';

export interface StagedRow {
  id: string;
  /** Food phrase as typed, without the quantity. */
  name: string;
  quantity: number | null;
  unit: string;
  prep: PrepState | null;
  slot: MealSlot;
  checked: boolean;
  /** Server candidates; null until matching has run. */
  candidates: FoodSearchResult[] | null;
  food_id: string | null;
  matching: boolean;
  match_error: string | null;
  /** A model's reading of a photo for this line. Shown with `~`; never logged as a measured value. */
  estimate?: RowEstimate | null;
}

/** Whole-line values estimated from a photo (not per 100 g). Unknown stays null. */
export interface RowEstimate {
  grams: number | null;
  macros: MacroLine;
  kcal_range: [number, number] | null;
  confidence: VisionConfidence;
}

const SLOT_PREFIX = /^(breakfast|lunch|dinner|snack|pre[- ]?workout|post[- ]?workout)\s*[:\-–—]\s*/i;
const UNIT = '(kg|g|oz|lb|ml|cups?|tbsp|tsp|scoops?|slices?|pieces?|servings?)';
const QTY_FIRST = new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*${UNIT}?\\s+(?:of\\s+)?(.+)$`, 'i');
const NAME_FIRST = new RegExp(`^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*${UNIT}?$`, 'i');

function normaliseUnit(unit: string | undefined): string {
  if (!unit) return 'serving';
  const u = unit.toLowerCase();
  return u.length > 2 && u.endsWith('s') ? u.slice(0, -1) : u;
}

function slotFromPrefix(prefix: string): MealSlot {
  const p = prefix.toLowerCase().replace(/[- ]/g, '_');
  if (p.startsWith('pre')) return 'pre_workout';
  if (p.startsWith('post')) return 'post_workout';
  return p as MealSlot;
}

function detectPrep(name: string): PrepState | null {
  const m = /\b(cooked|raw|dry)\b/i.exec(name);
  return m ? (m[1]!.toLowerCase() as PrepState) : null;
}

function row(name: string, quantity: number | null, unit: string, slot: MealSlot): StagedRow {
  const clean = name.trim().replace(/\s+/g, ' ');
  return {
    id: uuid(),
    name: clean,
    quantity,
    unit,
    prep: detectPrep(clean),
    slot,
    checked: true,
    candidates: null,
    food_id: null,
    matching: false,
    match_error: null,
  };
}

/** Number of independent food phrases in a prompt (used to decide whether to open a staging card). */
export function countFoodPhrases(text: string): number {
  return stageFromText(text, 'snack').length;
}

/**
 * `Breakfast: 80g oats, 250 ml milk; Lunch: 180g cooked rice and 150g chicken` →
 * four rows across two slots. A phrase with no readable quantity is kept with `quantity = null`
 * so the user can fill it in — it is never guessed.
 */
export function stageFromText(text: string, defaultSlot: MealSlot): StagedRow[] {
  const rows: StagedRow[] = [];
  for (const rawSegment of text.split(/\r?\n|;/)) {
    let segment = rawSegment.trim().replace(/[.]$/, '');
    if (!segment) continue;
    let slot = defaultSlot;
    const prefix = SLOT_PREFIX.exec(segment);
    if (prefix) {
      slot = slotFromPrefix(prefix[1]!);
      segment = segment.slice(prefix[0].length);
    }
    // Conversational lead-ins ("I just had", "grabbed", "also ate") carry no food; drop them before parsing.
    segment = segment.replace(/^(?:(?:i|we)\s+)?(?:just\s+|also\s+)?(?:log(?:ged)?|add(?:ed)?|ate|eaten|had|have had|drank|drink|grabbed|snacked on)\s+/i, '');

    // Fast path: the domain's deterministic grammar understands the whole segment.
    const parsed = parseOfflineCommand(segment);
    if (parsed?.kind === 'meal_log') {
      for (const item of parsed.parsed.items) rows.push(row(item.name, item.quantity, item.unit, slot));
      continue;
    }
    for (const part of segment.split(/\s*(?:,|\+|&|\band\b)\s*/i)) {
      const phrase = part.trim();
      if (!phrase) continue;
      const a = QTY_FIRST.exec(phrase);
      if (a) {
        rows.push(row(a[3]!, Number(a[1]!.replace(',', '.')), normaliseUnit(a[2]), slot));
        continue;
      }
      const b = NAME_FIRST.exec(phrase);
      if (b) {
        rows.push(row(b[1]!, Number(b[2]!.replace(',', '.')), normaliseUnit(b[3]), slot));
        continue;
      }
      rows.push(row(phrase, null, 'g', slot));
    }
  }
  return rows;
}

export function selectedFood(r: StagedRow): FoodSearchResult | null {
  if (!r.candidates || !r.food_id) return null;
  return r.candidates.find((c) => c.food_id === r.food_id) ?? null;
}

export interface GramsResult {
  grams: number | null;
  /** True when grams came from a default portion rather than a mass unit. */
  estimated: boolean;
  note: string | null;
}

const MASS_UNITS = new Set(['g', 'kg', 'oz', 'lb']);

export function gramsFor(quantity: number | null, unit: string, food: FoodSearchResult | null): GramsResult {
  if (quantity === null || !(quantity > 0)) return { grams: null, estimated: false, note: 'Enter a quantity' };
  const u = unit.toLowerCase();
  if (MASS_UNITS.has(u)) {
    try {
      return { grams: resolvePortion(quantity, u, [], 'unspecified'), estimated: false, note: null };
    } catch {
      return { grams: null, estimated: false, note: 'Quantity out of range' };
    }
  }
  const portion = food?.default_portion;
  if (portion && portion.gram_weight > 0) {
    return { grams: quantity * portion.gram_weight, estimated: true, note: `Using default portion "${portion.label}" = ${portion.gram_weight} g` };
  }
  return { grams: null, estimated: false, note: `The server resolves "${unit}" for this food on commit` };
}

export interface MacroLine {
  energy_kcal: number | null;
  protein_g: number | null;
  carbohydrate_g: number | null;
  fat_g: number | null;
}

export const EMPTY_MACROS: MacroLine = { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null };
export const MACRO_KEYS = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g'] as const;

/** amount = per_100g × grams / 100, by the domain engine. Unknown stays null. */
export function macrosFor(per100g: MacroLine | null | undefined, grams: number | null): MacroLine {
  if (!per100g || grams === null) return EMPTY_MACROS;
  try {
    const scaled = scaleNutrients({ ...per100g }, grams);
    return {
      energy_kcal: scaled.energy_kcal ?? null,
      protein_g: scaled.protein_g ?? null,
      carbohydrate_g: scaled.carbohydrate_g ?? null,
      fat_g: scaled.fat_g ?? null,
    };
  } catch {
    return EMPTY_MACROS;
  }
}

const finite = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Photo-recognised meal items → editable staging rows. Grams are preferred over household units because the
 * server can always resolve a mass; the model's macros ride along as an estimate until a food is matched.
 */
export function rowsFromVision(items: readonly VisionMealItem[], slot: MealSlot): StagedRow[] {
  return items
    .filter((item) => typeof item.name === 'string' && item.name.trim() !== '')
    .map((item) => {
      const grams = finite(item.estimated_grams);
      const quantity = grams !== null && grams > 0 ? Math.round(grams) : finite(item.quantity);
      const range = Array.isArray(item.kcal_range) && item.kcal_range.length === 2 ? item.kcal_range : null;
      const lo = range ? finite(range[0]) : null;
      const hi = range ? finite(range[1]) : null;
      return {
        ...row(item.name, quantity !== null && quantity > 0 ? quantity : null, grams !== null && grams > 0 ? 'g' : normaliseUnit(item.unit), slot),
        estimate: {
          grams: grams !== null && grams > 0 ? grams : null,
          macros: { energy_kcal: finite(item.kcal), protein_g: finite(item.protein_g), carbohydrate_g: finite(item.carbs_g), fat_g: finite(item.fat_g) },
          kcal_range: lo !== null && hi !== null ? [Math.min(lo, hi), Math.max(lo, hi)] : null,
          confidence: item.confidence === 'high' || item.confidence === 'low' ? item.confidence : 'medium',
        },
      };
    });
}

/**
 * The photo estimate for a row at its current quantity. Editing the grams scales the estimate linearly;
 * a non-mass unit leaves it as the model reported it.
 */
export function estimateFor(r: Pick<StagedRow, 'estimate' | 'quantity' | 'unit'>, grams: number | null): { macros: MacroLine; kcal_range: [number, number] | null } | null {
  const est = r.estimate;
  if (!est) return null;
  const factor = est.grams !== null && est.grams > 0 && grams !== null && grams > 0 ? grams / est.grams : 1;
  const scale = (v: number | null) => (v === null ? null : v * factor);
  return {
    macros: { energy_kcal: scale(est.macros.energy_kcal), protein_g: scale(est.macros.protein_g), carbohydrate_g: scale(est.macros.carbohydrate_g), fat_g: scale(est.macros.fat_g) },
    kcal_range: est.kcal_range ? [est.kcal_range[0] * factor, est.kcal_range[1] * factor] : null,
  };
}

export interface MacroSum {
  totals: MacroLine;
  /** Per nutrient: how many lines reported a value. */
  known: Record<(typeof MACRO_KEYS)[number], number>;
  count: number;
}

/** Sum with three-state algebra: a nutrient with zero known lines stays null; partial sums are lower bounds. */
export function sumMacros(lines: readonly MacroLine[]): MacroSum {
  const totals: MacroLine = { ...EMPTY_MACROS };
  const known = { energy_kcal: 0, protein_g: 0, carbohydrate_g: 0, fat_g: 0 };
  for (const line of lines) {
    for (const key of MACRO_KEYS) {
      const v = line[key];
      if (v === null) continue;
      totals[key] = (totals[key] ?? 0) + v;
      known[key]++;
    }
  }
  return { totals, known, count: lines.length };
}

/** Groups checked rows into one meal per slot for `POST /api/v1/meals/bulk`. */
export function rowsToMeals(rows: readonly StagedRow[], date: string): MealInput[] {
  const bySlot = new Map<MealSlot, MealInput>();
  for (const r of rows) {
    if (!r.checked || r.quantity === null || !(r.quantity > 0)) continue;
    let meal = bySlot.get(r.slot);
    if (!meal) {
      meal = { logged_date: date, meal_slot: r.slot, items: [] };
      bySlot.set(r.slot, meal);
    }
    meal.items.push({
      ...(r.food_id ? { food_id: r.food_id } : { text: r.name }),
      quantity: r.quantity,
      unit: r.unit,
      ...(r.prep ? { preparation_state: r.prep } : {}),
    });
  }
  return [...bySlot.values()];
}
