/**
 * Recipes: CRUD with an exact recipe profile from `@cadence/domain` `computeRecipeProfile`.
 * Yield = measured cooked weight (moisture loss = (raw − cooked) / raw) or the sum of raw ingredients.
 * Each recipe is mirrored as a user-owned `foods` row (kind=recipe) so it can be logged and searched;
 * edits bump `version` and write a new current `food_nutrients` row (old snapshots in meals stay immutable).
 */
import { z } from 'zod/v4';
import type { NutrientTotals, PrepState, RecipeDto } from '@cadence/contracts';
import { RecipeIngredientInput, RecipeInput, RecipePatchInput } from '@cadence/contracts';
import { computeRecipeProfile } from '@cadence/domain';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit, uuidv7 } from '../core';
import { Errors } from '../errors';
import { round, toNum } from '../util/num';
import {
  aggregateTotals,
  CORE_CODES,
  gramsFor,
  itemMacros,
  loadFoods,
  loadPortions,
  MACRO_CODES,
  normalizeFoodText,
  type FoodRecord,
  type MicroValue,
} from './food-core';
import { resolveFoodText, upsertFoodAlias, writeUserFoodServing } from './foods';

export { RecipeIngredientInput, RecipeInput, RecipePatchInput };
export type RecipeInput = z.infer<typeof RecipeInput>;
export type RecipePatchInput = z.infer<typeof RecipePatchInput>;

interface ResolvedIngredient {
  food: FoodRecord;
  grams: number;
  quantity: number;
  unit: string;
  portionId: string | null;
  note: string | null;
}

async function lockRecipeGraph(tx: UserTx): Promise<void> {
  // A parent and child may be edited in separate requests. Serialize graph changes for their owner.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`recipe_graph:${tx.userId}`]);
}

async function resolveIngredients(tx: UserTx, list: RecipeInput['ingredients'], excludeRecipeId?: string): Promise<ResolvedIngredient[]> {
  const ids = list.flatMap((i) => (i.food_id ? [i.food_id] : []));
  const foods = await loadFoods(tx, ids);
  const out: ResolvedIngredient[] = [];
  for (const [index, ing] of list.entries()) {
    let food = ing.food_id ? foods.get(ing.food_id) : undefined;
    if (!food && ing.text) {
      const r = await resolveFoodText(tx, ing.text, ing.preparation_state ?? null);
      if (!r) throw Errors.validation(`No food matches "${ing.text}"`, `ingredients.${index}.text`);
      if (r.ambiguous) {
        throw Errors.ambiguous(`"${ing.text}" is ambiguous`, {
          item_index: index,
          candidates: r.candidates.slice(0, 5).map((c) => ({ food_id: c.food.id, name: c.food.name, preparation_state: c.food.preparationState })),
        });
      }
      food = r.food;
    }
    if (!food) throw Errors.notFound(`Food ${ing.food_id ?? ing.text ?? ''}`);
    if (excludeRecipeId && food.recipeId === excludeRecipeId) {
      throw Errors.validation('A recipe cannot contain itself', `ingredients.${index}`);
    }
    const portions = (await loadPortions(tx, [food.id])).get(food.id) ?? [];
    const { grams, portionId } = gramsFor(food, portions, ing.quantity, ing.unit);
    out.push({ food, grams, quantity: ing.quantity, unit: ing.unit, portionId, note: ing.note ?? null });
  }
  const subRecipes = out.flatMap(({ food }) => food.recipeId ? [food.recipeId] : []);
  if (subRecipes.length) {
    const { rows } = await tx.query<{ recipe_id: string }>(
      `SELECT ri.recipe_id FROM recipe_ingredients ri JOIN foods f ON f.id = ri.food_id
        WHERE ri.recipe_id = ANY($1::uuid[]) AND ri.user_id = $2 AND f.kind = 'recipe' LIMIT 1`,
      [subRecipes, tx.userId],
    );
    if (rows[0]) {
      const index = out.findIndex(({ food }) => food.recipeId === rows[0]!.recipe_id);
      throw Errors.validation('Nested presets are limited to one level so nutrition stays unambiguous', `ingredients.${index}`);
    }
    if (excludeRecipeId) {
      const parent = await tx.query(
        `SELECT 1 FROM recipe_ingredients ri JOIN recipes r ON r.food_id = ri.food_id AND r.user_id = ri.user_id
          WHERE r.id = $1 AND ri.user_id = $2 LIMIT 1`,
        [excludeRecipeId, tx.userId],
      );
      if (parent.rows.length) {
        throw Errors.validation('Cannot add a preset inside a preset that is already used inside another meal preset', 'ingredients');
      }
    }
  }
  return out;
}

interface ComputedRecipe {
  rawWeightG: number;
  yieldG: number;
  lossPct: number | null;
  per100: Record<string, number | null>;
  micros: Record<string, MicroValue>;
  estimated: string[];
  completeness: { core_known: number; core_total: number; core_pct: number; missing: string[] };
}

function computeRecipe(ings: readonly ResolvedIngredient[], cookedWeight: number | null): ComputedRecipe {
  const rawWeightG = round(ings.reduce((s, i) => s + i.grams, 0), 2);
  const yieldG = cookedWeight ?? rawWeightG;
  const profile = computeRecipeProfile({
    ingredients: ings.map((i) => ({
      grams: i.grams,
      per100g: Object.fromEntries(CORE_CODES.map((c) => [c, i.food.per100[c]])),
      estimatedNutrients: i.food.estimatedCodes,
    })),
    cookedTotalWeightG: yieldG,
    yieldBasis: cookedWeight ? 'measured_cooked_weight' : 'sum_of_ingredients',
  });
  const per100: Record<string, number | null> = {};
  for (const c of CORE_CODES) {
    const v = profile.per100g[c];
    per100[c] = v === null || v === undefined ? null : round(v, 4);
  }
  const microSum: Record<string, { amount: number | null; unit: string }> = {};
  for (const i of ings) {
    for (const [code, m] of Object.entries(i.food.micros)) {
      const prev = microSum[code];
      if (m.amount === null || m.amount === undefined || (prev && prev.amount === null)) {
        microSum[code] = { amount: null, unit: m.unit };
        continue;
      }
      microSum[code] = { amount: (prev?.amount ?? 0) + (m.amount * i.grams) / 100, unit: m.unit };
    }
  }
  const micros: Record<string, MicroValue> = {};
  for (const [code, m] of Object.entries(microSum)) micros[code] = { amount: m.amount === null ? null : round((m.amount * 100) / yieldG, 4), unit: m.unit };
  const estimated = [...new Set(ings.flatMap((i) => i.food.estimatedCodes))].filter((c) => per100[c] !== null);
  const missing = CORE_CODES.filter((c) => per100[c] === null);
  return {
    rawWeightG,
    yieldG,
    lossPct: cookedWeight ? round(profile.lossPct, 2) : null,
    per100,
    micros,
    estimated,
    completeness: { core_known: CORE_CODES.length - missing.length, core_total: CORE_CODES.length, core_pct: round(((CORE_CODES.length - missing.length) / CORE_CODES.length) * 100, 2), missing },
  };
}

async function writeNutrients(tx: UserTx, foodId: string, recipeId: string, version: number, c: ComputedRecipe): Promise<string> {
  const sourceId = uuidv7();
  await tx.query(`UPDATE food_sources SET status = 'superseded' WHERE food_id = $1 AND status = 'active' AND user_id = $2`, [foodId, tx.userId]);
  await tx.query(
    `INSERT INTO food_sources (id, food_id, user_id, source_type, license, source_version, fetched_at, attribution_text, raw_payload)
     VALUES ($1, $2, $3, 'recipe_calculation', 'user', $4, now(), 'Calculated from recipe ingredients', $5::jsonb)`,
    [sourceId, foodId, tx.userId, `recipe@v${version}`, JSON.stringify({ recipe_id: recipeId, raw_total_g: c.rawWeightG, yield_g: c.yieldG })],
  );
  await tx.query(`UPDATE food_nutrients SET is_current = false WHERE food_id = $1 AND is_current`, [foodId]);
  await tx.query(
    `INSERT INTO food_nutrients (food_id, food_source_id, basis, ${CORE_CODES.join(', ')}, energy_derivation, estimated_core_codes, micronutrients,
                                 completeness_json, completeness_core_pct, derivation)
     VALUES ($1, $2, 'per_100g', ${CORE_CODES.map((_, i) => `$${i + 3}`).join(', ')}, $${CORE_CODES.length + 3}, $${CORE_CODES.length + 4}::text[],
             $${CORE_CODES.length + 5}::jsonb, $${CORE_CODES.length + 6}::jsonb, $${CORE_CODES.length + 7}, 'recipe')`,
    [
      foodId,
      sourceId,
      ...CORE_CODES.map((k) => c.per100[k]),
      c.per100.energy_kcal === null ? null : 'calculated',
      c.estimated,
      JSON.stringify(c.micros),
      JSON.stringify(c.completeness),
      c.completeness.core_pct,
    ],
  );
  await tx.query(`UPDATE foods SET primary_source_id = $2 WHERE id = $1`, [foodId, sourceId]);
  return sourceId;
}

async function writeIngredients(tx: UserTx, recipeId: string, ings: readonly ResolvedIngredient[]): Promise<void> {
  await tx.query(`DELETE FROM recipe_ingredients WHERE recipe_id = $1 AND user_id = $2`, [recipeId, tx.userId]);
  for (const [i, ing] of ings.entries()) {
    await tx.query(
      `INSERT INTO recipe_ingredients (recipe_id, user_id, position, food_id, grams, quantity_original, unit_original, portion_id, preparation_state, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [recipeId, tx.userId, i, ing.food.id, ing.grams, round(ing.quantity, 3), ing.unit, ing.portionId, ing.food.preparationState, ing.note],
    );
  }
}

export async function createRecipe(tx: UserTx, ctx: ActorContext, input: RecipeInput): Promise<RecipeDto> {
  await lockRecipeGraph(tx);
  const ings = await resolveIngredients(tx, input.ingredients);
  const cooked = input.total_cooked_weight_g ?? null;
  const c = computeRecipe(ings, cooked);
  const recipeId = uuidv7();
  const foodId = uuidv7();
  const state: PrepState = cooked ? 'cooked' : 'prepared';
  await tx.query(
    `INSERT INTO recipes (id, user_id, name, description, servings, total_cooked_weight_g, yield_basis, food_id, source_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [recipeId, tx.userId, input.name, input.description ?? null, input.servings, cooked, cooked ? 'measured_cooked_weight' : 'sum_of_ingredients', foodId, ctx.actor === 'user' ? 'manual' : 'agent'],
  );
  await tx.query(
    `INSERT INTO foods (id, user_id, kind, name, search_text, preparation_state, verification, recipe_id) VALUES ($1, $2, 'recipe', $3, $4, $5, 'user', $6)`,
    [foodId, tx.userId, input.name, normalizeFoodText(input.name), state, recipeId],
  );
  const sourceId = await writeNutrients(tx, foodId, recipeId, 1, c);
  const servingGrams = round(c.yieldG / input.servings, 2);
  await writeUserFoodServing(tx, foodId, sourceId, { label: input.serving_label ?? '1 serving', unit_key: 'serving', grams: servingGrams }, state);
  if (input.alias) await upsertFoodAlias(tx, ctx, { alias: input.alias, food_id: foodId, default_grams: servingGrams, default_preparation_state: state });
  await writeIngredients(tx, recipeId, ings);
  await audit(tx, ctx, { action: 'recipe.create', entityType: 'recipe', entityId: recipeId, metadata: { name: input.name, servings: input.servings, yield_g: c.yieldG } });
  return getRecipe(tx, recipeId);
}

export async function updateRecipe(tx: UserTx, ctx: ActorContext, recipeId: string, patch: RecipePatchInput): Promise<RecipeDto> {
  await lockRecipeGraph(tx);
  const { rows } = await tx.query<{ id: string; name: string; description: string | null; servings: string; total_cooked_weight_g: string | null; food_id: string | null; version: number }>(
    `SELECT id, name, description, servings, total_cooked_weight_g, food_id, version FROM recipes WHERE id = $1 AND user_id = $2 AND archived_at IS NULL FOR UPDATE`,
    [recipeId, tx.userId],
  );
  const r = rows[0];
  if (!r) throw Errors.notFound('Recipe');
  if (patch.expected_version !== undefined && patch.expected_version !== r.version) {
    throw Errors.conflict('REVISION_CONFLICT', `Recipe is at version ${r.version}`, { current_version: r.version });
  }
  const current = await getRecipe(tx, recipeId);
  const ingredients =
    patch.ingredients ??
    current.ingredients.map((i) => ({ food_id: i.food_id, quantity: i.quantity_original, unit: i.unit_original, note: i.note }));
  const ings = await resolveIngredients(tx, ingredients, recipeId);
  const cooked = patch.total_cooked_weight_g === undefined ? toNum(r.total_cooked_weight_g) : patch.total_cooked_weight_g;
  const servings = patch.servings ?? Number(r.servings);
  const name = patch.name ?? r.name;
  const c = computeRecipe(ings, cooked);
  const version = r.version + 1;
  const state: PrepState = cooked ? 'cooked' : 'prepared';
  await tx.query(
    `UPDATE recipes SET name = $3, description = $4, servings = $5, total_cooked_weight_g = $6, yield_basis = $7, version = $8 WHERE id = $1 AND user_id = $2`,
    [recipeId, tx.userId, name, patch.description === undefined ? r.description : patch.description, servings, cooked, cooked ? 'measured_cooked_weight' : 'sum_of_ingredients', version],
  );
  if (r.food_id) {
    await tx.query(`UPDATE foods SET name = $2, search_text = $3, preparation_state = $4 WHERE id = $1 AND user_id = $5`, [r.food_id, name, normalizeFoodText(name), state, tx.userId]);
    const servingLabel = patch.serving_label ?? (await loadPortions(tx, [r.food_id])).get(r.food_id)?.find((portion) => portion.isDefault)?.label;
    const sourceId = await writeNutrients(tx, r.food_id, recipeId, version, c);
    const servingGrams = round(c.yieldG / servings, 2);
    await writeUserFoodServing(tx, r.food_id, sourceId, { label: servingLabel ?? '1 serving', unit_key: 'serving', grams: servingGrams }, state);
    if (patch.alias) await upsertFoodAlias(tx, ctx, { alias: patch.alias, food_id: r.food_id, default_grams: servingGrams, default_preparation_state: state });
  }
  await writeIngredients(tx, recipeId, ings);
  await audit(tx, ctx, { action: 'recipe.update', entityType: 'recipe', entityId: recipeId, metadata: { version, yield_g: c.yieldG } });
  return getRecipe(tx, recipeId);
}

export async function archiveRecipe(tx: UserTx, ctx: ActorContext, recipeId: string): Promise<{ id: string; archived: true }> {
  const res = await tx.query(`UPDATE recipes SET archived_at = now() WHERE id = $1 AND user_id = $2 AND archived_at IS NULL`, [recipeId, tx.userId]);
  if (!res.rowCount) throw Errors.notFound('Recipe');
  await tx.query(`UPDATE foods SET archived_at = now() WHERE recipe_id = $1 AND user_id = $2`, [recipeId, tx.userId]);
  await audit(tx, ctx, { action: 'recipe.archive', entityType: 'recipe', entityId: recipeId });
  return { id: recipeId, archived: true };
}

function totalsFrom(values: Record<string, number | null>, estimated: readonly string[]): NutrientTotals {
  const v: Record<string, number | null> = {};
  for (const c of MACRO_CODES) v[c] = values[c] ?? null;
  return aggregateTotals([{ values: v, estimated }]);
}

export async function getRecipe(tx: UserTx, recipeId: string): Promise<RecipeDto> {
  const { rows } = await tx.query<{
    id: string;
    name: string;
    description: string | null;
    servings: string;
    yield_basis: RecipeDto['yield_basis'];
    total_cooked_weight_g: string | null;
    food_id: string | null;
    version: number;
    updated_at: Date;
  }>(
    `SELECT id, name, description, servings, yield_basis, total_cooked_weight_g, food_id, version, updated_at FROM recipes WHERE id = $1 AND user_id = $2`,
    [recipeId, tx.userId],
  );
  const r = rows[0];
  if (!r) throw Errors.notFound('Recipe');
  const ingRows = await tx.query<{ id: string; position: number; food_id: string; grams: string; quantity_original: string; unit_original: string; preparation_state: PrepState; note: string | null }>(
    `SELECT id, position, food_id, grams, quantity_original, unit_original, preparation_state, note FROM recipe_ingredients WHERE recipe_id = $1 AND user_id = $2 ORDER BY position`,
    [recipeId, tx.userId],
  );
  const foods = await loadFoods(tx, ingRows.rows.map((i) => i.food_id));
  const ingredients = ingRows.rows.map((i) => {
    const f = foods.get(i.food_id);
    const grams = Number(i.grams);
    const macros = f ? itemMacros(f.per100, grams) : { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null, fiber_g: null };
    return {
      id: i.id,
      position: i.position,
      food_id: i.food_id,
      food_name: f?.name ?? 'Unknown food',
      grams,
      quantity_original: Number(i.quantity_original),
      unit_original: i.unit_original,
      preparation_state: i.preparation_state,
      note: i.note,
      nutrients: aggregateTotals([{ values: macros, estimated: f?.estimatedCodes ?? [] }]),
      _macros: macros,
      _estimated: f?.estimatedCodes ?? [],
    };
  });
  const rawWeight = round(ingredients.reduce((s, i) => s + i.grams, 0), 2);
  const cooked = toNum(r.total_cooked_weight_g);
  const yieldG = cooked ?? rawWeight;
  const servings = Number(r.servings);
  const batch = aggregateTotals(ingredients.map((i) => ({ values: i._macros, estimated: i._estimated })));
  const recipeFood = r.food_id ? (await loadFoods(tx, [r.food_id])).get(r.food_id) : undefined;
  const per100Values: Record<string, number | null> = recipeFood
    ? { ...recipeFood.per100 }
    : Object.fromEntries(MACRO_CODES.map((c) => [c, batch[c] === null || batch[c] === undefined ? null : round(((batch[c] as number) * 100) / yieldG, 4)]));
  const estimated = recipeFood?.estimatedCodes ?? [];
  const servingGrams = round(yieldG / servings, 2);
  const perServing: Record<string, number | null> = {};
  for (const c of MACRO_CODES) {
    const v = per100Values[c];
    perServing[c] = v === null || v === undefined ? null : round((v * servingGrams) / 100, c === 'energy_kcal' ? 1 : 2);
  }
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    servings,
    yield_basis: r.yield_basis,
    total_raw_weight_g: rawWeight,
    total_cooked_weight_g: cooked,
    moisture_loss_pct: cooked ? round(((rawWeight - cooked) / rawWeight) * 100, 2) : null,
    serving_grams: servingGrams,
    food_id: r.food_id,
    version: r.version,
    ingredients: ingredients.map(({ _macros: _m, _estimated: _e, ...rest }) => rest),
    totals: batch,
    per_100g: totalsFrom(per100Values, estimated),
    per_serving: totalsFrom(perServing, estimated),
    updated_at: r.updated_at.toISOString(),
  };
}

export async function listRecipes(tx: UserTx): Promise<RecipeDto[]> {
  const { rows } = await tx.query<{ id: string }>(`SELECT id FROM recipes WHERE user_id = $1 AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 200`, [tx.userId]);
  const out: RecipeDto[] = [];
  for (const r of rows) out.push(await getRecipe(tx, r.id));
  return out;
}
