/**
 * Food helpers shared by the Add Food sheet, the inline custom/estimate form, shortcuts and diary rows.
 * Unknown nutrients stay `null` end to end, never coerced to 0.
 */
import type { FoodDetailDto, MealItemDto, RecipeDto, SourceRef, Verification } from '@cadence/contracts';
import type { FoodAliasDto, FoodSearchResult } from './api';

type Per100 = FoodSearchResult['per_100g'];
const MACRO_CODES = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g'] as const;
const ESTIMATED_ATTRIBUTION = /\bestimat/i;

export const ESTIMATED_TIP = 'Estimated values (not lab-verified)';

/**
 * A food detail (from `POST /foods` or `GET /foods/:id`) as a search result, so it can go straight into a
 * picked list. `fallback` fills a core value only when the detail omits that code entirely; a code the
 * server reports as unknown stays unknown.
 */
export function foodDetailToResult(
  detail: FoodDetailDto,
  opts: { method?: FoodSearchResult['match']['method']; fallback?: Partial<Per100>; portion?: { label: string; gram_weight: number } | null } = {},
): FoodSearchResult {
  const per_100g = { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null } as Per100;
  for (const code of MACRO_CODES) {
    const row = detail.core.find((n) => n.code === code);
    per_100g[code] = row ? (row.state === 'unknown' ? null : row.amount) : (opts.fallback?.[code] ?? null);
  }
  const portion = detail.portions.find((p) => p.is_default) ?? detail.portions[0] ?? null;
  return {
    food_id: detail.id,
    name: detail.name,
    brand: detail.brand,
    kind: detail.kind,
    preparation_state: detail.preparation_state,
    verification: detail.verification,
    source: detail.current_source,
    per_100g,
    completeness_core_pct: detail.completeness.core_pct,
    default_portion: portion && portion.gram_weight > 0 ? { label: portion.label, gram_weight: portion.gram_weight } : (opts.portion ?? null),
    match: { method: opts.method ?? 'alias', score: 1 },
  };
}

/** A saved recipe as a pickable result: one serving is `serving_grams` of the recipe's own food row. */
export function recipeToResult(recipe: RecipeDto): FoodSearchResult | null {
  if (!recipe.food_id) return null;
  const p = recipe.per_100g;
  const core = [p.energy_kcal, p.protein_g, p.carbohydrate_g, p.fat_g, p.fiber_g];
  return {
    food_id: recipe.food_id,
    name: recipe.name,
    brand: null,
    kind: 'recipe',
    preparation_state: 'prepared',
    verification: 'user',
    source: { source_type: 'recipe_calculation', license: 'user', source_version: `v${recipe.version}` },
    per_100g: { energy_kcal: p.energy_kcal, protein_g: p.protein_g, carbohydrate_g: p.carbohydrate_g, fat_g: p.fat_g },
    completeness_core_pct: (core.filter((v) => v !== null).length / core.length) * 100,
    default_portion: recipe.serving_grams !== null && recipe.serving_grams > 0 ? { label: '1 serving', gram_weight: recipe.serving_grams } : null,
    match: { method: 'alias', score: 1 },
  };
}

/** Grams to pre-fill when a shortcut is tapped: its own default, else the food's default portion, else 100 g. */
export function aliasGrams(alias: Pick<FoodAliasDto, 'default_grams'>, food: Pick<FoodSearchResult, 'default_portion'> | null): number {
  if (alias.default_grams !== null && alias.default_grams > 0) return alias.default_grams;
  const portion = food?.default_portion?.gram_weight;
  return portion && portion > 0 ? Math.round(portion) : 100;
}

/** Estimated (quick-estimate or otherwise unverified) values, as opposed to lab, label or user-verified ones. */
export function isEstimatedFood(food: { verification?: Verification | null; source?: SourceRef | null }): boolean {
  return food.verification === 'unverified' || ESTIMATED_ATTRIBUTION.test(food.source?.attribution ?? '');
}

/** A logged item whose values came from an estimate: unverified food, estimated attribution, or estimated totals. */
export function isEstimatedItem(item: MealItemDto): boolean {
  // `verification` is not part of every server's item shape yet; read it defensively.
  const verification = (item as MealItemDto & { verification?: Verification | null }).verification ?? null;
  if (isEstimatedFood({ verification, source: item.source })) return true;
  const est = item.nutrients.estimated_totals;
  return est ? Object.values(est).some((v) => typeof v === 'number') : false;
}

const NON_COOKABLE_PREP_STATES = new Set(['ready_to_eat', 'prepared', 'packaged', 'as_packaged']);

const NON_COOKABLE_FOOD =
  /\b(beverages?|coffee|espresso|latte|cappuccino|americano|tea|matcha|milk|milkfat|cream|half[- ]and[- ]half|yogurt|yoghurt|skyr|kefir|cheeses?|butter|ghee|margarine|breads?|bagels?|toast|buns?|rolls?|muffins?|tortillas?|wraps?|pita|crackers?|cereal|granola|juices?|water|sodas?|sparkling|seltzer|electrolytes?|smoothies?|shakes?|whey|casein|protein powders?|protein bars?|energy bars?|candy|chocolate|cookies?|cakes?|ice cream|jams?|jell(?:y|ies)|honey|syrups?|oils?|vinegar|sauces?|ketchup|mustard|mayo|mayonnaise|dressings?|salsa|hummus|guacamole|peanut butter|almond butter|nut butter|nuts?|almonds?|walnuts?|cashews?|peanuts?|seeds?|chia|flax)\b/i;

const COOKABLE_FOOD =
  /\b(chicken|turkey|beef|steak|pork|lamb|veal|bison|venison|duck|fish|salmon|tuna|cod|tilapia|trout|halibut|shrimp|prawns?|scallops?|crab|lobster|meat|ground|breast|thigh|tenderloin|sirloin|ribeye|filet|fillet|rice|oats?|oatmeal|pasta|spaghetti|macaroni|penne|noodles?|ramen|udon|quinoa|barley|farro|couscous|bulgur|millet|polenta|grits|lentils?|beans?|chickpeas?|garbanzo|black beans?|kidney beans?|edamame|peas?|potato(?:es)?|sweet potato(?:es)?|yams?|spinach|broccoli|kale|cabbage|mushrooms?|zucchini|squash|carrots?|cauliflower|asparagus|green beans?|tofu|tempeh|seitan|eggs?)\b/i;

/**
 * Whether a logged or staged food item should display the `Cooked | Raw` preparation toggle.
 * Items explicitly logged as `cooked` or `raw` always show it; packaged/ready-to-eat states,
 * beverages, dairy, breads, spreads, bars, condiments, and unknown packaged foods do not.
 */
export function supportsCookedRawToggle(
  item: Pick<MealItemDto, 'food_name'> & { preparation_state?: MealItemDto['preparation_state'] | (string & {}) | null },
): boolean {
  const state = item.preparation_state;
  if (state === 'cooked' || state === 'raw') return true;
  if (state && NON_COOKABLE_PREP_STATES.has(state)) return false;
  if (NON_COOKABLE_FOOD.test(item.food_name)) return false;
  return COOKABLE_FOOD.test(item.food_name);
}

export interface FormattedFoodName {
  title: string;
  subtitle: string | null;
  provisionalNote: string | null;
  raw: string;
}

const PROVISIONAL_PAREN_RE =
  /\b(?:est\.?|estimated|estimate|provisional|approx\.?|approximately|approx|usual|guess|guessed|per\s+slice|per\s+cup|per\s+serving|unverified)\b/i;

const SMALL_TITLE_WORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'from',
  'in',
  'of',
  'on',
  'or',
  'per',
  'the',
  'to',
  'with',
]);

const USDA_CATEGORIES = new Set([
  'beverages',
  'milk',
  'chicken',
  'turkey',
  'beef',
  'pork',
  'lamb',
  'rice',
  'oats',
  'eggs',
  'egg',
  'bread',
  'cheese',
  'yogurt',
  'yoghurt',
  'fish',
  'finfish',
  'vegetables',
  'fruits',
  'cereals',
  'pasta',
  'potatoes',
  'beans',
  'nuts',
  'seeds',
  'soups',
  'snacks',
]);

const USDA_WRAPPER_CATEGORIES = new Set(['beverages', 'fish', 'finfish', 'vegetables', 'fruits', 'cereals']);

const USDA_NOISE_RE =
  /^(?:fluid|prepared with (?:tap )?water|with tap water|broilers or fryers|all classes|meat only|separable lean only|trimmed to \d+(?:\.\d+)?"? fat|commercially prepared|all grades|regular|unenriched|not fortified|unprepared)$/i;

const MEAT_CATEGORIES = new Set(['chicken', 'turkey', 'beef', 'pork', 'lamb']);
const MEAT_CUTS = new Set([
  'breast',
  'thigh',
  'wing',
  'drumstick',
  'tenderloin',
  'sirloin',
  'ribeye',
  'loin',
  'chop',
  'roast',
  'steak',
  'fillet',
  'filet',
  'brisket',
  'flank',
  'shoulder',
]);

const PREP_STATES = new Set(['cooked', 'raw', 'dry', 'uncooked']);

const PREFIX_MODIFIERS = new Set([
  'whole',
  'skim',
  'nonfat',
  'non-fat',
  'lowfat',
  'low-fat',
  'low fat',
  'reduced fat',
  'reduced-fat',
  'fat free',
  'fat-free',
  'unsweetened',
  'sweetened',
  'plain',
  'vanilla',
  'chocolate',
  'strawberry',
  'greek',
  'icelandic',
  'ground',
  'white',
  'brown',
  'wild',
  'jasmine',
  'basmati',
  'long-grain',
  'short-grain',
  'medium-grain',
  'whole-wheat',
  'whole wheat',
  'sourdough',
  'rye',
  'multigrain',
  'cheddar',
  'mozzarella',
  'cottage',
  'parmesan',
  'swiss',
  'feta',
  'ricotta',
  'brie',
  'gouda',
  'provolone',
  'monterey',
  'american',
  'sharp',
  'mild',
  'aged',
  'part-skim',
  'atlantic',
  'pacific',
  'sockeye',
  'chinook',
  'coho',
  'pink',
  'albacore',
  'skipjack',
  'yellowfin',
  'baby',
  'sweet',
  'red',
  'green',
  'yellow',
  'tap',
  'sparkling',
  'iced',
  'hot',
  'instant',
  'decaffeinated',
  'decaf',
]);

function smartTitleWord(word: string, isEdge: boolean, allCapsSource: boolean): string {
  if (!word) return word;
  // Preserve numeric/unit tokens (20g, 2%, 3.25%, 0g) and symbolic joins (+, &, /).
  if (/^\d/.test(word) || /^[^a-zA-Z]+$/.test(word)) return word;

  if (word.includes('-')) {
    return word
      .split('-')
      .map((seg, idx) => smartTitleWord(seg, isEdge || idx === 0, allCapsSource))
      .join('-');
  }

  const lower = word.toLowerCase();
  if (!isEdge && SMALL_TITLE_WORDS.has(lower)) return lower;

  // Preserve mixed/internal capitalization (McDonald's, Oroweat, PB2, iPhone, USDA, BBQ) unless the whole string was ALL CAPS.
  if (!allCapsSource && /[A-Z]/.test(word.slice(1))) return word;
  if (!allCapsSource && word.length <= 4 && word === word.toUpperCase() && /^[A-Z0-9]+$/.test(word)) return word;

  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function smartTitleCase(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const letters = trimmed.replace(/[^a-zA-Z]/g, '');
  const allCapsSource = letters.length >= 4 && letters === letters.toUpperCase();
  const words = trimmed.split(' ');
  return words
    .map((w, idx) => {
      // Handle trailing punctuation attached to a word (e.g. "Breast,").
      const m = w.match(/^([^a-zA-Z0-9]*)([a-zA-Z0-9'’.-]+)([^a-zA-Z0-9]*)$/);
      if (!m) return w;
      const [, lead = '', core = '', trail = ''] = m;
      const isEdge = idx === 0 || idx === words.length - 1;
      return `${lead}${smartTitleWord(core, isEdge, allCapsSource)}${trail}`;
    })
    .join(' ');
}

function sentenceDetail(text: string): string {
  const cleaned = text.trim().replace(/\s+and\s+/gi, ' & ').replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function normalizeModifier(mod: string): string {
  const lower = mod.toLowerCase();
  if (lower === 'reduced fat') return 'Reduced-Fat';
  if (lower === 'lowfat' || lower === 'low fat') return 'Low-Fat';
  if (lower === 'fat free') return 'Fat-Free';
  if (lower === 'non fat') return 'Nonfat';
  if (lower === 'whole wheat') return 'Whole-Wheat';
  return smartTitleCase(mod);
}

function normalizeBrand(brand: string | null | undefined): string | null {
  if (!brand) return null;
  const cleaned = brand
    .trim()
    .replace(/,?\s*(?:LLC|Inc\.?|Corp\.?|Co\.?|Ltd\.?)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const letters = cleaned.replace(/[^a-zA-Z]/g, '');
  if (letters.length >= 4 && letters === letters.toUpperCase()) return smartTitleCase(cleaned);
  return cleaned;
}

function formatUsdaCommaSoup(parts: string[]): { title: string; details: string[] } {
  const firstRaw = parts[0] ?? '';
  const firstLower = firstRaw.toLowerCase();
  let mainItem = firstRaw;
  let rest = parts.slice(1);

  // Unwrap generic USDA umbrella categories ("Beverages, coffee, ..." -> "coffee").
  if (USDA_WRAPPER_CATEGORIES.has(firstLower) && rest.length > 0) {
    mainItem = rest[0] ?? firstRaw;
    rest = rest.slice(1);
  }

  const mainLower = mainItem.toLowerCase();
  const leadingNums: string[] = [];
  const prefixMods: string[] = [];
  const trailingItemWords: string[] = [];
  let prepState: string | null = null;
  const details: string[] = [];

  for (const rawSeg of rest) {
    const seg = rawSeg.trim();
    if (!seg || USDA_NOISE_RE.test(seg)) continue;
    const lower = seg.toLowerCase();

    // Fortification: "with added vitamin A and vitamin D" -> "Vitamin A & D"
    const vitPair = seg.match(/^with added vitamin\s+([a-z0-9]+)\s+and\s+(?:added\s+)?vitamin\s+([a-z0-9]+)$/i);
    if (vitPair) {
      details.push(`Vitamin ${(vitPair[1] ?? '').toUpperCase()} & ${(vitPair[2] ?? '').toUpperCase()}`);
      continue;
    }
    const vitSingle = seg.match(/^with added vitamin\s+([a-z0-9]+)$/i);
    if (vitSingle) {
      details.push(`Vitamin ${(vitSingle[1] ?? '').toUpperCase()}`);
      continue;
    }

    // Milkfat percentage: "2% milkfat" -> leading "2%"
    const milkfat = seg.match(/^(\d+(?:\.\d+)?%)\s*milkfat$/i);
    if (milkfat) {
      leadingNums.push(milkfat[1] ?? seg);
      continue;
    }

    // Lean meat ratio: "93% lean meat / 7% fat" -> leading "93% Lean"
    const lean = seg.match(/^(\d+(?:\.\d+)?%)\s*lean(?:\s+meat)?(?:\s*\/\s*\d+(?:\.\d+)?%\s*fat)?$/i);
    if (lean) {
      leadingNums.push(`${lean[1] ?? ''} Lean`.trim());
      continue;
    }

    // Brewed beverages: "brewed from grounds" -> prefix "Brewed", detail "From grounds"
    const brewed = seg.match(/^brewed(?:\s+(.+))?$/i);
    if (brewed) {
      prefixMods.push('Brewed');
      if (brewed[1]?.trim()) details.push(sentenceDetail(brewed[1]));
      continue;
    }

    // Eggs special case: "egg whole" / "egg white"
    if ((mainLower === 'eggs' || mainLower === 'egg') && /^egg\s+(whole|white|yolk)$/i.test(lower)) {
      const part = lower.split(/\s+/)[1] ?? '';
      if (part === 'whole') prefixMods.push('Whole');
      else trailingItemWords.push(smartTitleCase(part));
      continue;
    }

    // Primary prep state ("cooked", "raw", "dry")
    if (PREP_STATES.has(lower)) {
      if (!prepState) prepState = smartTitleCase(lower);
      continue;
    }

    // Meat cuts attach directly after the animal ("Chicken Breast")
    if (MEAT_CATEGORIES.has(mainLower) && MEAT_CUTS.has(lower)) {
      trailingItemWords.push(smartTitleCase(lower));
      continue;
    }

    // Recognized dish modifiers prefix the main item ("2% Reduced-Fat Milk", "Whole-Wheat Bread", "Atlantic Salmon")
    if (PREFIX_MODIFIERS.has(lower)) {
      prefixMods.push(normalizeModifier(seg));
      continue;
    }

    details.push(sentenceDetail(seg));
  }

  // For yogurt/cheese, keep style ("Greek", "Cheddar", "Cottage") closest to the noun.
  const styleWords = new Set(['Greek', 'Icelandic', 'Cheddar', 'Cottage', 'Mozzarella', 'Parmesan', 'Swiss', 'Feta', 'Ricotta', 'Provolone', 'Gouda', 'Brie']);
  const orderedPrefixes = [
    ...leadingNums,
    ...prefixMods.filter((m) => !styleWords.has(m)),
    ...prefixMods.filter((m) => styleWords.has(m)),
  ];

  const baseName = [...orderedPrefixes, smartTitleCase(mainItem), ...trailingItemWords].join(' ').trim();
  const title = prepState ? `${baseName}, ${prepState}` : baseName;
  return { title, details };
}

/**
 * Formats verbose USDA FDC comma-soup and provisional parenthetical tags into a clean human-readable title,
 * optional quiet subtitle (prep details / non-duplicate brand), and extracted provisional note.
 */
export function formatFoodDisplayName(rawName: string, brand?: string | null): FormattedFoodName {
  const raw = rawName;
  let working = rawName.trim().replace(/\s+—\s+/g, ', ').replace(/\s+/g, ' ');
  if (!working) return { title: '', subtitle: null, provisionalNote: null, raw };

  const provisionalNotes: string[] = [];
  working = working
    .replace(/\(([^()]+)\)/g, (full, inner: string) => {
      const cleaned = inner.trim();
      if (cleaned && PROVISIONAL_PAREN_RE.test(cleaned)) {
        provisionalNotes.push(cleaned);
        return '';
      }
      return full;
    })
    .replace(/\s+/g, ' ')
    .replace(/,\s*$/, '')
    .trim();

  const provisionalNote = provisionalNotes.length > 0 ? provisionalNotes.join(' · ') : null;
  const parts = working
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  let title: string;
  const details: string[] = [];

  if (parts.length >= 3 && USDA_CATEGORIES.has((parts[0] ?? '').toLowerCase())) {
    const parsed = formatUsdaCommaSoup(parts);
    title = parsed.title;
    details.push(...parsed.details);
  } else {
    title = smartTitleCase(working);
  }

  const cleanBrand = normalizeBrand(brand);
  if (cleanBrand && !title.toLowerCase().includes(cleanBrand.toLowerCase())) {
    details.unshift(cleanBrand);
  }

  const subtitle = details.length > 0 ? details.join(' · ') : null;
  return { title, subtitle, provisionalNote, raw };
}
