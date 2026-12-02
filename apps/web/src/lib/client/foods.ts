/**
 * Food helpers shared by the Add Food sheet, the inline custom/estimate form, shortcuts and diary rows.
 * Unknown nutrients stay `null` end to end — never coerced to 0.
 */
import type { FoodDetailDto, MealItemDto, RecipeDto, SourceRef, Verification } from '@cadence/contracts';
import type { FoodAliasDto, FoodSearchResult } from './api';

type Per100 = FoodSearchResult['per_100g'];
const MACRO_CODES = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g'] as const;
const ESTIMATED_ATTRIBUTION = /\bestimat/i;

export const ESTIMATED_TIP = 'Estimated values — not lab-verified';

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
