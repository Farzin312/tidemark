/**
 * Food lookup + deterministic nutrient algebra shared by nutrition, recipes, the command engine and tools.
 *
 * Three-state algebra (07 §1): each item contributes `known`, `estimated` or `unknown` per nutrient via
 * `@cadence/domain` `aggregateNutrients`. NULL is never coerced to 0; totals with unknown items are lower bounds.
 */
import type { MealEntryDto, MealItemDto, NutrientCoverage, NutrientTotals, SourceRef } from '@cadence/contracts';
import { aggregateNutrients, resolvePortion, roundHalfUp, scaleNutrients, type NutrientItem } from '@cadence/domain';
import type { UserTx } from '@cadence/db';
import { Errors } from '../errors';
import { iso } from '../util/time';
import { round, toNum } from '../util/num';

export const ENGINE_VERSION = 'cadence-app@0.1.0';
export const CORE_CODES = [
  'energy_kcal', 'protein_g', 'fat_g', 'saturated_fat_g', 'trans_fat_g', 'carbohydrate_g', 'fiber_g', 'sugars_g',
  'added_sugars_g', 'sodium_mg', 'cholesterol_mg', 'potassium_mg', 'alcohol_g',
] as const;
export type CoreCode = (typeof CORE_CODES)[number];
export const MACRO_CODES = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g', 'fiber_g'] as const;
export type MacroCode = (typeof MACRO_CODES)[number];
export const CORE_UNITS: Readonly<Record<CoreCode, string>> = {
  energy_kcal: 'kcal', protein_g: 'g', fat_g: 'g', saturated_fat_g: 'g', trans_fat_g: 'g', carbohydrate_g: 'g', fiber_g: 'g', sugars_g: 'g',
  added_sugars_g: 'g', sodium_mg: 'mg', cholesterol_mg: 'mg', potassium_mg: 'mg', alcohol_g: 'g',
};

export type Per100 = Record<CoreCode, number | null>;
export type MacroValues = Record<MacroCode, number | null>;

export interface MicroValue {
  amount: number | null;
  unit: string;
  state?: string;
}

export interface FoodSourceInfo {
  sourceId: string;
  sourceType: SourceRef['source_type'];
  license: SourceRef['license'];
  externalId: string | null;
  sourceVersion: string;
  fetchedAt: Date | null;
  attribution: string;
  isUntrustedText: boolean;
}

export interface FoodRecord {
  id: string;
  userId: string | null;
  kind: 'generic' | 'branded' | 'recipe' | 'user_custom';
  name: string;
  brand: string | null;
  preparationState: string;
  cookingMethod: string | null;
  barcode: string | null;
  verification: string;
  recipeId: string | null;
  nutrientId: string;
  basis: 'per_100g' | 'per_100ml';
  density: number | null;
  per100: Per100;
  estimatedCodes: string[];
  micros: Record<string, MicroValue>;
  completeness: { core_known: number; core_total: number; core_pct?: number; missing: string[]; extended_missing?: string[] };
  completenessPct: number;
  derivation: string;
  energyDerivation: string | null;
  source: FoodSourceInfo;
}

export interface PortionRecord {
  id: string;
  foodId: string;
  label: string;
  unitKey: string;
  unitQuantity: number;
  gramWeight: number;
  preparationState: string;
  isDefault: boolean;
  source: 'usda' | 'open_food_facts' | 'label' | 'user' | 'derived';
}

interface FoodSqlRow {
  id: string;
  user_id: string | null;
  kind: FoodRecord['kind'];
  name: string;
  brand_name: string | null;
  preparation_state: string;
  cooking_method: string | null;
  barcode_gtin: string | null;
  verification: string;
  recipe_id: string | null;
  nutrient_id: string;
  basis: 'per_100g' | 'per_100ml';
  density_g_per_ml: string | null;
  estimated_core_codes: string[];
  micronutrients: Record<string, MicroValue>;
  completeness_json: FoodRecord['completeness'];
  completeness_core_pct: string;
  derivation: string;
  energy_derivation: string | null;
  source_id: string;
  source_type: SourceRef['source_type'];
  license: SourceRef['license'];
  external_id: string | null;
  source_version: string;
  fetched_at: Date | null;
  attribution_text: string;
  is_untrusted_text: boolean;
  [code: string]: unknown;
}

export const FOOD_SELECT = `
  SELECT f.id, f.user_id, f.kind, f.name, f.brand_name, f.preparation_state, f.cooking_method, f.barcode_gtin, f.verification, f.recipe_id,
         fn.id AS nutrient_id, fn.basis, fn.density_g_per_ml, ${CORE_CODES.map((c) => `fn.${c}`).join(', ')},
         fn.estimated_core_codes, fn.micronutrients, fn.completeness_json, fn.completeness_core_pct, fn.derivation, fn.energy_derivation,
         fs.id AS source_id, fs.source_type, fs.license, fs.external_id, fs.source_version, fs.fetched_at, fs.attribution_text, fs.is_untrusted_text
    FROM foods f
    JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current
    JOIN food_sources fs ON fs.id = fn.food_source_id`;

export function mapFoodRow(r: FoodSqlRow): FoodRecord {
  const per100 = {} as Per100;
  for (const c of CORE_CODES) per100[c] = toNum(r[c] as string | null);
  return {
    id: r.id,
    userId: r.user_id,
    kind: r.kind,
    name: r.name,
    brand: r.brand_name,
    preparationState: r.preparation_state,
    cookingMethod: r.cooking_method,
    barcode: r.barcode_gtin,
    verification: r.verification,
    recipeId: r.recipe_id,
    nutrientId: r.nutrient_id,
    basis: r.basis,
    density: toNum(r.density_g_per_ml),
    per100,
    estimatedCodes: r.estimated_core_codes ?? [],
    micros: r.micronutrients ?? {},
    completeness: r.completeness_json,
    completenessPct: Number(r.completeness_core_pct),
    derivation: r.derivation,
    energyDerivation: r.energy_derivation,
    source: {
      sourceId: r.source_id,
      sourceType: r.source_type,
      license: r.license,
      externalId: r.external_id,
      sourceVersion: r.source_version,
      fetchedAt: r.fetched_at,
      attribution: r.attribution_text,
      isUntrustedText: r.is_untrusted_text,
    },
  };
}

export async function loadFoods(tx: UserTx, ids: readonly string[], includeArchived = true): Promise<Map<string, FoodRecord>> {
  const out = new Map<string, FoodRecord>();
  const unique = [...new Set(ids)];
  if (!unique.length) return out;
  const { rows } = await tx.query<FoodSqlRow>(
    `${FOOD_SELECT} WHERE f.id = ANY($1::uuid[]) AND (f.user_id IS NULL OR f.user_id = $2) AND ($3::boolean OR f.archived_at IS NULL)`,
    [unique, tx.userId, includeArchived],
  );
  for (const r of rows) out.set(r.id, mapFoodRow(r));
  return out;
}

export async function loadFood(tx: UserTx, id: string): Promise<FoodRecord> {
  const f = (await loadFoods(tx, [id])).get(id);
  if (!f) throw Errors.notFound('Food');
  return f;
}

export async function loadPortions(tx: UserTx, foodIds: readonly string[]): Promise<Map<string, PortionRecord[]>> {
  const out = new Map<string, PortionRecord[]>();
  if (!foodIds.length) return out;
  const { rows } = await tx.query<{
    id: string; food_id: string; label: string; unit_key: string; unit_quantity: string; gram_weight: string; preparation_state: string;
    is_default: boolean; source: PortionRecord['source'];
  }>(
    `SELECT p.id, p.food_id, p.label, p.unit_key, p.unit_quantity, p.gram_weight, p.preparation_state, p.is_default, p.source
       FROM food_portions p JOIN foods f ON f.id = p.food_id
      WHERE p.food_id = ANY($1::uuid[]) AND (p.user_id IS NULL OR p.user_id = $2)
        AND (f.kind NOT IN ('user_custom', 'recipe') OR p.food_source_id IS NULL OR p.food_source_id = f.primary_source_id)
      ORDER BY p.sort_order, p.created_at`,
    [[...new Set(foodIds)], tx.userId],
  );
  for (const r of rows) {
    const list = out.get(r.food_id) ?? [];
    list.push({
      id: r.id, foodId: r.food_id, label: r.label, unitKey: r.unit_key, unitQuantity: Number(r.unit_quantity), gramWeight: Number(r.gram_weight),
      preparationState: r.preparation_state, isDefault: r.is_default, source: r.source,
    });
    out.set(r.food_id, list);
  }
  return out;
}

const MASS_UNITS: Readonly<Record<string, number>> = { g: 1, gram: 1, grams: 1, kg: 1000, oz: 28.349523125, lb: 453.59237, lbs: 453.59237 };
const COUNT_WORDS = new Set(['piece', 'pieces', 'whole', 'item', 'items', 'each', 'unit', 'units', 'x', '']);

function normalizeUnit(unit: string): string {
  const u = unit.trim().toLowerCase().replace(/\.$/, '');
  if (u.endsWith('es') && ['slices', 'pieces', 'scoopes'].includes(u)) return u.slice(0, -1);
  if (u.length > 3 && u.endsWith('s') && !u.endsWith('ss')) return u.slice(0, -1);
  return u;
}

/**
 * Quantity + unit → grams. Mass units convert exactly; household/portion units need a matching portion
 * (by unit key or label) or a measured density; counts fall back to the default portion.
 */
export function gramsFor(food: FoodRecord, portions: readonly PortionRecord[], quantity: number, unit: string): { grams: number; portionId: string | null } {
  const u = normalizeUnit(unit);
  if (MASS_UNITS[u] !== undefined) return { grams: round(quantity * MASS_UNITS[u]!, 2), portionId: null };
  const byKey = portions.filter((p) => p.unitKey === u);
  const candidates = byKey.length ? byKey : portions.filter((p) => p.label.toLowerCase().split(/[\s(]+/)[0] === u || p.label.toLowerCase() === u);
  const sameState = candidates.filter((p) => p.preparationState === food.preparationState);
  const pick = (sameState.length ? sameState : candidates)[0];
  if (pick) return { grams: round((quantity * pick.gramWeight) / (pick.unitQuantity || 1), 2), portionId: pick.id };
  try {
    const grams = resolvePortion(
      quantity,
      u,
      portions.map((p) => ({ unit: p.unitKey, gram_weight: p.gramWeight / (p.unitQuantity || 1), preparation_state: p.preparationState })),
      food.preparationState,
      food.density ?? undefined,
    );
    return { grams: round(grams, 2), portionId: null };
  } catch {
    /* fall through */
  }
  if (COUNT_WORDS.has(u) || u === 'serving' || u === 'portion' || u === 'default') {
    const def = portions.find((p) => p.isDefault) ?? portions[0];
    if (def) return { grams: round((quantity * def.gramWeight) / (def.unitQuantity || 1), 2), portionId: def.id };
  }
  throw Errors.unit(`No portion or density to convert "${unit}" for ${food.name}`, 'unit');
}

// ─────────────────────────────────────────── snapshots & item math

export interface NutrientSnapshot {
  per_100g: Per100;
  micronutrients_per_100g: Record<string, MicroValue>;
  estimated_core_codes: string[];
  source: {
    food_source_id: string;
    source_type: string;
    license: string;
    version: string;
    external_id?: string | null;
    attribution?: string;
  };
  food_nutrient_id: string;
  food_name: string;
  brand?: string | null;
  engine_version: string;
  completeness: Record<string, unknown>;
  density_g_per_ml?: number | null;
}

export function buildSnapshot(food: FoodRecord): NutrientSnapshot {
  return {
    per_100g: food.per100,
    micronutrients_per_100g: food.micros,
    estimated_core_codes: food.estimatedCodes,
    source: {
      food_source_id: food.source.sourceId,
      source_type: food.source.sourceType,
      license: food.source.license,
      version: food.source.sourceVersion,
      external_id: food.source.externalId,
      attribution: food.source.attribution,
    },
    food_nutrient_id: food.nutrientId,
    food_name: food.name,
    brand: food.brand,
    engine_version: ENGINE_VERSION,
    completeness: food.completeness,
    density_g_per_ml: food.density,
  };
}

/** Per-item macro columns (numeric(9,2) energy, numeric(9,3) macros) scaled from a snapshot. */
export function itemMacros(per100: Partial<Per100>, grams: number): MacroValues {
  const subset: Record<string, number | null> = {};
  for (const c of MACRO_CODES) subset[c] = per100[c] ?? null;
  const scaled = scaleNutrients(subset, round(grams, 4));
  const out = {} as MacroValues;
  for (const c of MACRO_CODES) {
    const v = scaled[c];
    out[c] = v === null || v === undefined ? null : roundHalfUp(v, c === 'energy_kcal' ? 2 : 3);
  }
  return out;
}

export interface NutrientContribution {
  values: Partial<Record<string, number | null>>;
  estimated: readonly string[];
}

/** Aggregates item contributions into `NutrientTotals` (known sums, separate estimated sums, coverage, unknown codes). */
export function aggregateTotals(items: readonly NutrientContribution[], codes: readonly string[] = MACRO_CODES): NutrientTotals {
  const coverage: Record<string, NutrientCoverage> = {};
  const estimatedTotals: Record<string, number | null> = {};
  const unknown: string[] = [];
  const known: Record<string, number | null> = {};
  for (const code of codes) {
    if (items.length === 0) {
      // Nothing resolved/logged: the sum over zero items is 0, but it is never "complete" coverage. The domain algebra
      // (`aggregateNutrients([])`) reports `unavailable` for an empty set; mirror it so an unresolved/empty meal
      // preview cannot claim complete 0 kcal (`unavailable` is the contract's "incomplete — no data" state).
      known[code] = 0;
      coverage[code] = { known_sum: null, estimated_sum: null, known_count: 0, estimated_count: 0, unknown_count: 0, total_count: 0, known_kcal_share: null, completeness_status: 'unavailable' };
      continue;
    }
    const list: NutrientItem[] = items.map((it) => {
      const v = it.values[code];
      const kcal = it.values.energy_kcal ?? null;
      if (v === null || v === undefined) return { state: 'unknown', value: null, kcal };
      return { state: it.estimated.includes(code) ? 'estimated' : 'known', value: v, kcal };
    });
    const agg = aggregateNutrients(list);
    const dp = code === 'energy_kcal' ? 1 : 2;
    known[code] = agg.knownSum === null ? null : round(agg.knownSum, dp);
    if (agg.estimatedSum !== null) estimatedTotals[code] = round(agg.estimatedSum, dp);
    if (agg.unknownCount > 0) unknown.push(code);
    coverage[code] = {
      known_sum: agg.knownSum === null ? null : round(agg.knownSum, dp),
      estimated_sum: agg.estimatedSum === null ? null : round(agg.estimatedSum, dp),
      known_count: agg.knownCount,
      estimated_count: agg.estimatedCount,
      unknown_count: agg.unknownCount,
      total_count: agg.totalCount,
      known_kcal_share: agg.knownKcalShare === null ? null : round(agg.knownKcalShare, 4),
      completeness_status: agg.completenessStatus,
    };
  }
  const hasEstimated = Object.keys(estimatedTotals).length > 0;
  return {
    energy_kcal: known.energy_kcal ?? null,
    protein_g: known.protein_g ?? null,
    carbohydrate_g: known.carbohydrate_g ?? null,
    fat_g: known.fat_g ?? null,
    fiber_g: known.fiber_g ?? null,
    ...(hasEstimated ? { estimated_totals: estimatedTotals } : {}),
    coverage,
    unknown,
  };
}

export function sourceRefFromSnapshot(snap: Partial<NutrientSnapshot> | null | undefined): SourceRef | null {
  const s = snap?.source;
  if (!s) return null;
  const known = ['usda_foundation', 'usda_sr_legacy', 'usda_fndds', 'usda_branded', 'open_food_facts', 'user_entry', 'label_ocr', 'recipe_calculation'];
  const sourceType = (known.includes(s.source_type) ? s.source_type : 'user_entry') as SourceRef['source_type'];
  const license = (['cc0', 'odbl', 'user'].includes(s.license) ? s.license : 'user') as SourceRef['license'];
  return {
    source_type: sourceType,
    external_id: s.external_id ?? null,
    license,
    source_version: s.version ?? 'unknown',
    ...(s.attribution ? { attribution: s.attribution } : {}),
  };
}

export function sourceRefFromFood(food: FoodRecord): SourceRef {
  return {
    source_type: food.source.sourceType,
    external_id: food.source.externalId,
    license: food.source.license,
    source_version: food.source.sourceVersion,
    ...(food.source.fetchedAt ? { fetched_at: food.source.fetchedAt.toISOString() } : {}),
    attribution: food.source.attribution,
  };
}

// ─────────────────────────────────────────── meal rows → DTOs

export interface MealItemRow {
  id: string;
  meal_entry_id: string;
  position: number;
  item_kind: 'food' | 'recipe';
  food_id: string | null;
  recipe_id: string | null;
  grams: string;
  quantity_original: string;
  unit_original: string;
  portion_id: string | null;
  preparation_state: string;
  resolution_method: MealItemDto['resolution_method'];
  resolution_confidence: string | null;
  nutrient_snapshot_json: Partial<NutrientSnapshot>;
  snapshot_food_nutrient_id: string | null;
  energy_kcal: string | null;
  protein_g: string | null;
  carbohydrate_g: string | null;
  fat_g: string | null;
  fiber_g: string | null;
  status: 'active' | 'removed';
  created_by_revision: number;
  updated_by_revision: number;
  food_name: string | null;
  brand_name: string | null;
}

export interface MealEntryRow {
  id: string;
  logged_date: string;
  logged_at: Date;
  user_timezone: string;
  meal_slot: MealEntryDto['meal_slot'];
  title: string | null;
  status: 'active' | 'deleted';
  current_revision_number: number;
  source_channel: MealEntryDto['source_channel'];
  notes: string | null;
  created_at: Date;
}

export const ITEM_SELECT = `
  SELECT i.id, i.meal_entry_id, i.position, i.item_kind, i.food_id, i.recipe_id, i.grams, i.quantity_original, i.unit_original, i.portion_id,
         i.preparation_state, i.resolution_method, i.resolution_confidence, i.nutrient_snapshot_json, i.snapshot_food_nutrient_id,
         i.energy_kcal, i.protein_g, i.carbohydrate_g, i.fat_g, i.fiber_g, i.status, i.created_by_revision, i.updated_by_revision,
         f.name AS food_name, f.brand_name
    FROM meal_entry_items i
    LEFT JOIN foods f ON f.id = i.food_id`;

export function itemContribution(row: Pick<MealItemRow, MacroCode | 'nutrient_snapshot_json'>): NutrientContribution {
  const values: Record<string, number | null> = {};
  for (const c of MACRO_CODES) values[c] = toNum(row[c]);
  return { values, estimated: row.nutrient_snapshot_json?.estimated_core_codes ?? [] };
}

export function toMealItemDto(row: MealItemRow): MealItemDto {
  const snap = row.nutrient_snapshot_json ?? {};
  const pct = snap.completeness && typeof (snap.completeness as { core_pct?: unknown }).core_pct === 'number'
    ? ((snap.completeness as { core_pct: number }).core_pct)
    : null;
  return {
    id: row.id,
    position: row.position,
    item_kind: row.item_kind,
    food_id: row.food_id,
    recipe_id: row.recipe_id,
    food_name: snap.food_name ?? row.food_name ?? 'Unknown food',
    brand: (snap.brand ?? row.brand_name ?? null) as string | null,
    grams: Number(row.grams),
    quantity_original: Number(row.quantity_original),
    unit_original: row.unit_original,
    preparation_state: row.preparation_state as MealItemDto['preparation_state'],
    resolution_method: row.resolution_method,
    nutrients: aggregateTotals([itemContribution(row)]),
    source: sourceRefFromSnapshot(snap),
    completeness_core_pct: pct,
  };
}

export function toMealEntryDto(entry: MealEntryRow, items: readonly MealItemRow[]): MealEntryDto {
  const active = items.filter((i) => i.status === 'active').sort((a, b) => a.position - b.position);
  return {
    id: entry.id,
    logged_date: entry.logged_date,
    logged_at: iso(entry.logged_at)!,
    meal_slot: entry.meal_slot,
    title: entry.title,
    status: entry.status,
    revision_number: entry.current_revision_number,
    source_channel: entry.source_channel,
    totals: aggregateTotals(active.map(itemContribution)),
    items: active.map(toMealItemDto),
  };
}

export async function loadMealEntries(
  tx: UserTx,
  opts: { from?: string; to?: string; ids?: readonly string[]; includeDeleted?: boolean; slot?: string },
): Promise<MealEntryDto[]> {
  const where: string[] = ['e.user_id = $1'];
  const params: unknown[] = [tx.userId];
  if (opts.from) {
    params.push(opts.from);
    where.push(`e.logged_date >= $${params.length}`);
  }
  if (opts.to) {
    params.push(opts.to);
    where.push(`e.logged_date <= $${params.length}`);
  }
  if (opts.ids) {
    params.push(opts.ids);
    where.push(`e.id = ANY($${params.length}::uuid[])`);
  }
  if (opts.slot) {
    params.push(opts.slot);
    where.push(`e.meal_slot = $${params.length}`);
  }
  if (!opts.includeDeleted) where.push(`e.status = 'active'`);
  const entries = await tx.query<MealEntryRow>(
    `SELECT e.id, e.logged_date, e.logged_at, e.user_timezone, e.meal_slot, e.title, e.status, e.current_revision_number, e.source_channel,
            e.notes, e.created_at
       FROM meal_entries e WHERE ${where.join(' AND ')} ORDER BY e.logged_date, e.logged_at, e.created_at`,
    params,
  );
  if (!entries.rows.length) return [];
  const items = await tx.query<MealItemRow>(`${ITEM_SELECT} WHERE i.user_id = $1 AND i.meal_entry_id = ANY($2::uuid[]) AND i.status = 'active'`, [
    tx.userId,
    entries.rows.map((e) => e.id),
  ]);
  const byEntry = new Map<string, MealItemRow[]>();
  for (const it of items.rows) {
    const list = byEntry.get(it.meal_entry_id) ?? [];
    list.push(it);
    byEntry.set(it.meal_entry_id, list);
  }
  return entries.rows.map((e) => toMealEntryDto(e, byEntry.get(e.id) ?? []));
}

/** All active items of active entries in a date range (for day totals / micronutrients / TDEE). */
export async function loadDayItems(tx: UserTx, from: string, to: string): Promise<(MealItemRow & { logged_date: string })[]> {
  const { rows } = await tx.query<MealItemRow & { logged_date: string }>(
    `${ITEM_SELECT.replace('FROM meal_entry_items i', 'FROM meal_entry_items i JOIN meal_entries e ON e.id = i.meal_entry_id').replace('SELECT i.id', 'SELECT e.logged_date, i.id')}
      WHERE i.user_id = $1 AND e.status = 'active' AND i.status = 'active' AND e.logged_date BETWEEN $2 AND $3`,
    [tx.userId, from, to],
  );
  return rows;
}

/**
 * Unicode-safe search normalisation: NFKD + strip combining marks (`café` → `cafe`, `crème brûlée` → `creme brulee`),
 * lower-case, `%` → ` pct `, and every run of non-letter/non-digit code points → one space. Letters from any script
 * (`yaourt`, `йогурт`, `豆腐`) are kept instead of being erased.
 */
export function normalizeFoodText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/%/g, ' pct ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Marks a preview/total as incomplete when some requested items could not be resolved: per-nutrient coverage that
 * would otherwise read `complete` is downgraded to `partial` (or `unavailable` when nothing resolved), because the
 * unresolved items' nutrients are unknown, so the known sums are lower bounds.
 */
export function markUnresolved(totals: NutrientTotals, unresolvedCount: number): NutrientTotals {
  if (unresolvedCount <= 0) return totals;
  const coverage: Record<string, NutrientCoverage> = {};
  for (const [code, c] of Object.entries(totals.coverage ?? {})) {
    coverage[code] = {
      ...c,
      unknown_count: c.unknown_count + unresolvedCount,
      total_count: c.total_count + unresolvedCount,
      completeness_status: c.known_count + c.estimated_count === 0 ? 'unavailable' : 'partial',
    };
  }
  const unknown = [...new Set([...(totals.unknown ?? []), ...Object.keys(coverage)])];
  return { ...totals, coverage, unknown };
}
