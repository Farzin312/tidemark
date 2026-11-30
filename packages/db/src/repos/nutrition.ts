/** Nutrition catalogue repositories: foods, food_sources, food_nutrients, food_portions, recipes, recipe_ingredients, user_food_aliases. */
import type { SystemTx, UserTx } from '../scoped-db';
import type {
  FoodNutrientsRow,
  FoodPortionRow,
  FoodRow,
  FoodSourceRow,
  RecipeIngredientRow,
  RecipeRow,
  UserFoodAliasRow,
} from './types';

/** Visibility predicate: global catalogue rows (user_id NULL) plus the caller's own rows. */
const VISIBLE = '(f.user_id IS NULL OR f.user_id = $1)';

export interface FoodSearchHit extends FoodRow {
  score: number;
  energy_kcal: string | null;
  protein_g: string | null;
  completeness_core_pct: string | null;
  license: FoodSourceRow['license'] | null;
}

/** Trigram + tsvector search over visible, non-archived foods. */
export async function searchFoods(
  tx: UserTx,
  query: string,
  opts: { limit?: number; kinds?: FoodRow['kind'][] } = {},
): Promise<FoodSearchHit[]> {
  const q = query.trim().toLowerCase();
  const { rows } = await tx.query<FoodSearchHit>(
    `SELECT f.*, greatest(similarity(f.search_text, $2), word_similarity($2, f.search_text)) AS score,
            n.energy_kcal, n.protein_g, n.completeness_core_pct, s.license
       FROM foods f
       LEFT JOIN food_nutrients n ON n.food_id = f.id AND n.is_current
       LEFT JOIN food_sources s ON s.id = f.primary_source_id
      WHERE ${VISIBLE} AND f.archived_at IS NULL AND f.merged_into_food_id IS NULL
        AND ($4::text[] IS NULL OR f.kind = ANY($4))
        AND (f.search_text % $2 OR f.search_text ILIKE '%' || $2 || '%' OR f.search_tsv @@ plainto_tsquery('simple', $2))
      ORDER BY (f.user_id IS NOT NULL) DESC, score DESC, f.name
      LIMIT $3`,
    [tx.userId, q, Math.min(opts.limit ?? 10, 50), opts.kinds ?? null],
  );
  return rows;
}

export async function findFoodByBarcode(tx: UserTx, gtin: string): Promise<FoodRow | null> {
  const { rows } = await tx.query<FoodRow>(
    `SELECT f.* FROM foods f WHERE ${VISIBLE} AND f.barcode_gtin = $2 AND f.archived_at IS NULL
     ORDER BY (f.user_id IS NOT NULL) DESC LIMIT 1`,
    [tx.userId, gtin],
  );
  return rows[0] ?? null;
}

export async function getFood(tx: UserTx, foodId: string): Promise<FoodRow | null> {
  const { rows } = await tx.query<FoodRow>(`SELECT f.* FROM foods f WHERE f.id = $2 AND ${VISIBLE}`, [tx.userId, foodId]);
  return rows[0] ?? null;
}

export interface FoodDetailRecord {
  food: FoodRow;
  nutrients: FoodNutrientsRow | null;
  source: FoodSourceRow | null;
  portions: FoodPortionRow[];
}

export async function getFoodDetail(tx: UserTx, foodId: string): Promise<FoodDetailRecord | null> {
  const food = await getFood(tx, foodId);
  if (!food) return null;
  const [n, s, p] = await Promise.all([
    tx.query<FoodNutrientsRow>('SELECT * FROM food_nutrients WHERE food_id = $1 AND is_current', [foodId]),
    tx.query<FoodSourceRow>('SELECT * FROM food_sources WHERE id = $1', [food.primary_source_id]),
    tx.query<FoodPortionRow>(
      `SELECT * FROM food_portions WHERE food_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY sort_order, label`,
      [foodId, tx.userId],
    ),
  ]);
  return { food, nutrients: n.rows[0] ?? null, source: s.rows[0] ?? null, portions: p.rows };
}

export async function getCurrentNutrients(tx: UserTx, foodIds: readonly string[]): Promise<Map<string, FoodNutrientsRow>> {
  if (foodIds.length === 0) return new Map();
  const { rows } = await tx.query<FoodNutrientsRow>(
    `SELECT n.* FROM food_nutrients n JOIN foods f ON f.id = n.food_id
      WHERE n.food_id = ANY($2::uuid[]) AND n.is_current AND ${VISIBLE}`,
    [tx.userId, [...foodIds]],
  );
  return new Map(rows.map((r) => [r.food_id, r]));
}

export async function listPortions(tx: UserTx, foodId: string): Promise<FoodPortionRow[]> {
  const { rows } = await tx.query<FoodPortionRow>(
    `SELECT * FROM food_portions WHERE food_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY sort_order, label`,
    [foodId, tx.userId],
  );
  return rows;
}

/** Recently logged foods for "recent" quick-add (distinct by food, newest first). */
export async function recentFoods(tx: UserTx, limit = 20): Promise<{ food_id: string; name: string; last_grams: string; last_logged_at: Date }[]> {
  const { rows } = await tx.query<{ food_id: string; name: string; last_grams: string; last_logged_at: Date }>(
    `SELECT DISTINCT ON (i.food_id) i.food_id, f.name, i.grams AS last_grams, i.created_at AS last_logged_at
       FROM meal_entry_items i JOIN foods f ON f.id = i.food_id
      WHERE i.user_id = $1 AND i.status = 'active' AND i.food_id IS NOT NULL
      ORDER BY i.food_id, i.created_at DESC`,
    [tx.userId],
  );
  return rows.sort((a, b) => b.last_logged_at.getTime() - a.last_logged_at.getTime()).slice(0, limit);
}

// ─────────────────────────────────────────── user-custom foods

export interface CustomFoodInput {
  name: string;
  brandName?: string | null;
  searchText: string;
  preparationState?: FoodRow['preparation_state'];
  barcodeGtin?: string | null;
  sourceType: 'user_entry' | 'label_ocr';
  nutrients: Omit<Partial<FoodNutrientsRow>, 'id' | 'food_id' | 'food_source_id'> & {
    completeness_json: FoodNutrientsRow['completeness_json'];
    completeness_core_pct: number | string;
    derivation: string;
  };
}

/** Creates a user_custom food with its 'user' source and current nutrient row in one transaction. */
export async function createCustomFood(tx: UserTx, input: CustomFoodInput): Promise<FoodRow> {
  const food = (
    await tx.query<FoodRow>(
      `INSERT INTO foods (user_id, kind, name, brand_name, search_text, preparation_state, barcode_gtin, verification)
       VALUES ($1, 'user_custom', $2, $3, $4, $5, $6, 'user') RETURNING *`,
      [tx.userId, input.name, input.brandName ?? null, input.searchText, input.preparationState ?? 'unspecified', input.barcodeGtin ?? null],
    )
  ).rows[0]!;
  const source = (
    await tx.query<{ id: string }>(
      `INSERT INTO food_sources (food_id, user_id, source_type, license, source_version, fetched_at, attribution_text)
       VALUES ($1, $2, $3, 'user', 'user@' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"'), now(), 'Entered by user')
       RETURNING id`,
      [food.id, tx.userId, input.sourceType],
    )
  ).rows[0]!;
  const n = input.nutrients;
  await tx.query(
    `INSERT INTO food_nutrients (food_id, food_source_id, basis, density_g_per_ml, energy_kcal, energy_derivation, protein_g, fat_g,
       saturated_fat_g, trans_fat_g, carbohydrate_g, fiber_g, sugars_g, added_sugars_g, sodium_mg, cholesterol_mg, potassium_mg,
       alcohol_g, estimated_core_codes, micronutrients, completeness_json, completeness_core_pct, derivation)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21::jsonb,$22,$23)`,
    [
      food.id, source.id, n.basis ?? 'per_100g', n.density_g_per_ml ?? null, n.energy_kcal ?? null, n.energy_derivation ?? null,
      n.protein_g ?? null, n.fat_g ?? null, n.saturated_fat_g ?? null, n.trans_fat_g ?? null, n.carbohydrate_g ?? null,
      n.fiber_g ?? null, n.sugars_g ?? null, n.added_sugars_g ?? null, n.sodium_mg ?? null, n.cholesterol_mg ?? null,
      n.potassium_mg ?? null, n.alcohol_g ?? null, n.estimated_core_codes ?? [], JSON.stringify(n.micronutrients ?? {}),
      JSON.stringify(n.completeness_json), n.completeness_core_pct, n.derivation,
    ],
  );
  const updated = await tx.query<FoodRow>('UPDATE foods SET primary_source_id = $2 WHERE id = $1 RETURNING *', [food.id, source.id]);
  return updated.rows[0]!;
}

export async function archiveFood(tx: UserTx, foodId: string): Promise<boolean> {
  const res = await tx.query('UPDATE foods SET archived_at = now() WHERE id = $1 AND user_id = $2 AND archived_at IS NULL', [foodId, tx.userId]);
  return (res.rowCount ?? 0) > 0;
}

// ─────────────────────────────────────────── global catalogue ingestion (system scope)

export async function findSourceByExternalId(
  tx: SystemTx,
  sourceType: string,
  externalId: string,
  sourceVersion?: string,
): Promise<FoodSourceRow | null> {
  const { rows } = await tx.query<FoodSourceRow>(
    `SELECT * FROM food_sources WHERE source_type = $1 AND external_id = $2 AND ($3::text IS NULL OR source_version = $3)
     ORDER BY fetched_at DESC LIMIT 1`,
    [sourceType, externalId, sourceVersion ?? null],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────── recipes

export async function listRecipes(tx: UserTx, opts: { includeArchived?: boolean } = {}): Promise<RecipeRow[]> {
  const { rows } = await tx.query<RecipeRow>(
    `SELECT * FROM recipes WHERE user_id = $1 AND ($2::boolean OR archived_at IS NULL) ORDER BY name`,
    [tx.userId, opts.includeArchived ?? false],
  );
  return rows;
}

export async function getRecipe(tx: UserTx, recipeId: string): Promise<{ recipe: RecipeRow; ingredients: (RecipeIngredientRow & { food_name: string })[] } | null> {
  const r = await tx.query<RecipeRow>('SELECT * FROM recipes WHERE id = $1 AND user_id = $2', [recipeId, tx.userId]);
  const recipe = r.rows[0];
  if (!recipe) return null;
  const { rows } = await tx.query<RecipeIngredientRow & { food_name: string }>(
    `SELECT ri.*, f.name AS food_name FROM recipe_ingredients ri JOIN foods f ON f.id = ri.food_id
      WHERE ri.recipe_id = $1 AND ri.user_id = $2 ORDER BY ri.position`,
    [recipeId, tx.userId],
  );
  return { recipe, ingredients: rows };
}

export async function findRecipeByName(tx: UserTx, name: string): Promise<RecipeRow | null> {
  const { rows } = await tx.query<RecipeRow>(
    `SELECT * FROM recipes WHERE user_id = $1 AND archived_at IS NULL AND lower(name) = lower($2) LIMIT 1`,
    [tx.userId, name],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────── aliases

export async function listAliases(tx: UserTx): Promise<(UserFoodAliasRow & { food_name: string })[]> {
  const { rows } = await tx.query<UserFoodAliasRow & { food_name: string }>(
    `SELECT a.*, f.name AS food_name FROM user_food_aliases a JOIN foods f ON f.id = a.food_id
      WHERE a.user_id = $1 ORDER BY a.use_count DESC, a.alias_normalized`,
    [tx.userId],
  );
  return rows;
}

/** Exact alias first; otherwise trigram neighbours (for "did you mean"). */
export async function resolveAlias(tx: UserTx, normalized: string): Promise<{ exact: UserFoodAliasRow | null; similar: UserFoodAliasRow[] }> {
  const exact = await tx.query<UserFoodAliasRow>('SELECT * FROM user_food_aliases WHERE user_id = $1 AND alias_normalized = $2', [
    tx.userId,
    normalized,
  ]);
  if (exact.rows[0]) return { exact: exact.rows[0], similar: [] };
  const { rows } = await tx.query<UserFoodAliasRow>(
    `SELECT * FROM user_food_aliases WHERE user_id = $1 AND alias_normalized % $2
     ORDER BY similarity(alias_normalized, $2) DESC LIMIT 5`,
    [tx.userId, normalized],
  );
  return { exact: null, similar: rows };
}

export async function upsertAlias(
  tx: UserTx,
  input: {
    aliasText: string;
    aliasNormalized: string;
    foodId: string;
    origin: UserFoodAliasRow['origin'];
    defaultGrams?: number | null;
    defaultPortionId?: string | null;
    defaultPreparationState?: string | null;
  },
): Promise<UserFoodAliasRow> {
  const { rows } = await tx.query<UserFoodAliasRow>(
    `INSERT INTO user_food_aliases (user_id, alias_text, alias_normalized, food_id, default_grams, default_portion_id,
       default_preparation_state, origin, confirmed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
     ON CONFLICT (user_id, alias_normalized) DO UPDATE SET alias_text = EXCLUDED.alias_text, food_id = EXCLUDED.food_id,
       default_grams = EXCLUDED.default_grams, default_portion_id = EXCLUDED.default_portion_id,
       default_preparation_state = EXCLUDED.default_preparation_state, origin = EXCLUDED.origin, confirmed_at = now()
     RETURNING *`,
    [
      tx.userId, input.aliasText, input.aliasNormalized, input.foodId, input.defaultGrams ?? null, input.defaultPortionId ?? null,
      input.defaultPreparationState ?? null, input.origin,
    ],
  );
  return rows[0]!;
}

export async function touchAlias(tx: UserTx, aliasId: string): Promise<void> {
  await tx.query('UPDATE user_food_aliases SET use_count = use_count + 1, last_used_at = now() WHERE id = $1 AND user_id = $2', [
    aliasId,
    tx.userId,
  ]);
}

export async function deleteAlias(tx: UserTx, aliasId: string): Promise<boolean> {
  const res = await tx.query('DELETE FROM user_food_aliases WHERE id = $1 AND user_id = $2', [aliasId, tx.userId]);
  return (res.rowCount ?? 0) > 0;
}
