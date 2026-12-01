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
