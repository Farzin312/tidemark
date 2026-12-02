/**
 * Meal logging engine: single create, immutable revisions (#2+), soft delete + Undo, bulk modes
 * (items / copy_day / copy_meal / split_recipe), day completeness, the Nutrition day DTO and hydration.
 *
 * Item rows are never mutated except for removal/reactivation: every quantity/food/state change removes the
 * old row and inserts a new one carrying the (immutable) nutrient snapshot. Undo therefore only flips which
 * item rows are active and restores entry fields, and every step appends a `meal_entry_revisions` row.
 */
import { z } from 'zod/v4';
import type { MacroRemainingDto, MacroTargetsDto, MealEntryDto, MealSlot, NutrientTotals, NutritionDayDto, PrepState, UndoRef, Warning } from '@cadence/contracts';
import { MEAL_SLOTS, PREP_STATES } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit, getPreferenceValue, getProfileInfo, makeUndo, todayFor, withIdempotency, withSavepoint, type ProfileInfo } from '../core';
import { AppError, Errors } from '../errors';
import { round, toNum } from '../util/num';
import { addDays, calendarDateIn, localDate, localHour, localTimeOfDay, SLOT_DEFAULT_TIME, zonedInstant } from '../util/time';
import {
  aggregateTotals,
  buildSnapshot,
  gramsFor,
  ITEM_SELECT,
  itemContribution,
  itemMacros,
  loadDayItems,
  loadFoods,
  loadMealEntries,
  loadPortions,
  MACRO_CODES,
  markUnresolved,
  type FoodRecord,
  type MacroValues,
  type MealItemRow,
  type NutrientSnapshot,
  type Per100,
} from './food-core';
import { getHydrationDay, type HydrationDay } from './hydration';
import { findStateSibling, resolveFoodText, type MatchInfo, type MatchQuality } from './foods';

// ─────────────────────────────────────────── input schemas

const Uuid = z.uuid();
const LocalDateS = z.iso.date();
const InstantS = z.iso.datetime({ offset: true });
const Slot = z.enum(MEAL_SLOTS);
const Prep = z.enum(PREP_STATES);
const IdemKey = z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/);

export const MealItemSpec = z
  .object({
    food_id: Uuid.optional(),
    recipe_id: Uuid.optional(),
    text: z.string().trim().min(1).max(120).optional(),
    quantity: z.number().gt(0).max(100000),
    unit: z.string().trim().min(1).max(32).default('g'),
    preparation_state: Prep.optional(),
  })
  .refine((v) => [v.food_id, v.recipe_id, v.text].filter((x) => x !== undefined).length === 1, {
    message: 'exactly one of food_id, recipe_id, text is required',
  });
export type MealItemSpec = z.infer<typeof MealItemSpec>;

export const MealCreateInput = z.object({
  logged_date: LocalDateS.optional(),
  logged_at: InstantS.optional(),
  meal_slot: Slot.optional(),
  title: z.string().trim().max(120).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  items: z.array(MealItemSpec).min(1).max(30),
  idempotency_key: IdemKey.optional(),
});
export type MealCreateInput = z.infer<typeof MealCreateInput>;

export const MealChange = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_quantity'), item_id: Uuid, quantity: z.number().gt(0).max(100000), unit: z.string().min(1).max(32) }),
  z.object({ op: z.literal('remove_item'), item_id: Uuid }),
  z.object({ op: z.literal('add_item'), food_id: Uuid, quantity: z.number().gt(0).max(100000), unit: z.string().min(1).max(32) }),
  z.object({ op: z.literal('swap_food'), item_id: Uuid, food_id: Uuid }),
  z.object({ op: z.literal('swap_state'), item_id: Uuid, preparation_state: Prep }),
  z.object({ op: z.literal('set_meal_slot'), meal_slot: Slot }),
  z.object({ op: z.literal('set_logged_at'), logged_at: InstantS }),
  z.object({ op: z.literal('set_title'), title: z.string().max(120).nullable() }),
  z.object({ op: z.literal('delete_entry') }),
]);
export type MealChange = z.infer<typeof MealChange>;

export const MealReviseInput = z.object({
  expected_revision: z.number().int().min(1),
  reason: z.string().max(500).optional(),
  changes: z.array(MealChange).min(1).max(20),
  idempotency_key: IdemKey.optional(),
});
export type MealReviseInput = z.infer<typeof MealReviseInput>;

export const MealUndoInput = z.object({ revision_number: z.number().int().min(1).optional() });

export const BulkMealInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('items'), entries: z.array(MealCreateInput.omit({ idempotency_key: true })).min(1).max(20), dry_run: z.boolean().default(false), idempotency_key: IdemKey.optional() }),
  z.object({
    mode: z.literal('copy_day'),
    from_date: LocalDateS,
    to_date: LocalDateS,
    meal_slots: z.array(Slot).optional(),
    dry_run: z.boolean().default(false),
    idempotency_key: IdemKey.optional(),
  }),
  z.object({
    mode: z.literal('copy_meal'),
    meal_entry_id: Uuid,
    to_date: LocalDateS.optional(),
    meal_slot: Slot.optional(),
    scale: z.number().gt(0).max(20).default(1),
    dry_run: z.boolean().default(false),
    idempotency_key: IdemKey.optional(),
  }),
  z.object({
    mode: z.literal('split_recipe'),
    recipe_id: Uuid,
    portions: z
      .array(z.object({ logged_date: LocalDateS.optional(), meal_slot: Slot, servings: z.number().gt(0).max(100).optional(), grams: z.number().gt(0).max(5000).optional() }))
      .min(1)
      .max(28),
    dry_run: z.boolean().default(false),
    idempotency_key: IdemKey.optional(),
  }),
]);
export type BulkMealInput = z.infer<typeof BulkMealInput>;

export const DayCompletenessInput = z.object({
  date: LocalDateS,
  status: z.enum(['complete', 'partial', 'skipped', 'unlogged']),
  diary_coverage: z.number().min(0).max(1).nullable().optional(),
  notes: z.string().max(300).nullable().optional(),
});
export type DayCompletenessInput = z.infer<typeof DayCompletenessInput>;

// ─────────────────────────────────────────── prepared items

export type ResolutionMethod = MealItemRow['resolution_method'];

export interface PreparedItem {
  itemKind: 'food' | 'recipe';
  foodId: string;
  recipeId: string | null;
  foodName: string;
  grams: number;
  quantity: number;
  unit: string;
  portionId: string | null;
  preparationState: PrepState;
  method: ResolutionMethod;
  confidence: number | null;
  snapshot: Partial<NutrientSnapshot> & { per_100g: Partial<Per100> };
  snapshotNutrientId: string | null;
  macros: MacroValues;
  assumptions: string[];
  /** How the food was matched: explicit picks/aliases are `exact`; text resolution is `exact`/`strong` (never a substitute). */
  matchQuality?: MatchInfo['match_quality'];
  missingBrandOrProduct?: boolean;
  substituteReason?: string;
}

function asPrep(s: string): PrepState {
  return (PREP_STATES as readonly string[]).includes(s) ? (s as PrepState) : 'unspecified';
}

export function prepareFromFood(
  food: FoodRecord,
  portions: Parameters<typeof gramsFor>[1],
  quantity: number,
  unit: string,
  method: ResolutionMethod,
  confidence: number | null,
): PreparedItem {
  const { grams, portionId } = gramsFor(food, portions, quantity, unit);
  if (!(grams > 0) || grams > 5000) throw Errors.validation(`Item weight ${grams} g is outside 0–5000 g`, 'quantity');
  const snapshot = buildSnapshot(food);
  const isRecipe = food.kind === 'recipe' && food.recipeId !== null;
  return {
    itemKind: isRecipe ? 'recipe' : 'food',
    foodId: food.id,
    recipeId: isRecipe ? food.recipeId : null,
    foodName: food.name,
    grams,
    quantity,
    unit,
    portionId,
    preparationState: asPrep(food.preparationState),
    method: isRecipe && method === 'manual_pick' ? 'recipe' : method,
    confidence,
    snapshot,
    snapshotNutrientId: food.nutrientId,
    macros: itemMacros(food.per100, grams),
    assumptions: [],
  };
}

/** Re-use an existing item's immutable snapshot at a new weight (copy/repeat/quantity change). */
export function prepareFromRow(row: MealItemRow, grams: number, quantity: number, unit: string, method: ResolutionMethod): PreparedItem {
  const snap = row.nutrient_snapshot_json as PreparedItem['snapshot'];
  return {
    itemKind: row.item_kind,
    foodId: row.food_id!,
    recipeId: row.recipe_id,
    foodName: snap.food_name ?? row.food_name ?? 'Unknown food',
    grams: round(grams, 2),
    quantity,
    unit,
    portionId: row.portion_id,
    preparationState: asPrep(row.preparation_state),
    method,
    confidence: toNum(row.resolution_confidence),
    snapshot: snap,
    snapshotNutrientId: row.snapshot_food_nutrient_id,
    macros: itemMacros(snap.per_100g ?? {}, grams),
    assumptions: [],
  };
}

export interface UnresolvedItem {
  item_index: number;
  text: string;
  reason: 'ambiguous' | 'unresolved';
  candidates: {
    food_id: string;
    name: string;
    preparation_state: PrepState;
    score: number;
    match_quality?: MatchInfo['match_quality'];
    missing_brand_or_product?: boolean;
    substitute_reason?: string;
  }[];
  /** Best available match for the text (`unresolved` when the catalogue has nothing related). */
  match_quality: MatchQuality;
  /** True when the user named a brand / product / flavour that the best candidate lacks (generic substitute only). */
  missing_brand_or_product: boolean;
  substitute_reason?: string;
}

/** Resolve item specs to prepared items. Ambiguous text items are reported instead of guessed. */
export async function prepareSpecs(
  tx: UserTx,
  specs: readonly MealItemSpec[],
): Promise<{ items: PreparedItem[]; unresolved: UnresolvedItem[] }> {
  const items: PreparedItem[] = [];
  const unresolved: UnresolvedItem[] = [];
  const directIds = specs.flatMap((s) => (s.food_id ? [s.food_id] : []));
  const recipeIds = specs.flatMap((s) => (s.recipe_id ? [s.recipe_id] : []));
  const recipeFood = new Map<string, string>();
  if (recipeIds.length) {
    const { rows } = await tx.query<{ id: string; food_id: string | null }>(
      `SELECT id, food_id FROM recipes WHERE user_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL`,
      [tx.userId, recipeIds],
    );
    for (const r of rows) if (r.food_id) recipeFood.set(r.id, r.food_id);
  }
  const foods = await loadFoods(tx, [...directIds, ...recipeFood.values()], false);
  for (const [index, spec] of specs.entries()) {
    let food: FoodRecord | undefined;
    let method: ResolutionMethod = 'manual_pick';
    let confidence: number | null = null;
    let quantity = spec.quantity;
    let unit = spec.unit;
    const assumptions: string[] = [];
    let match: MatchInfo = { match_quality: 'exact', missing_brand_or_product: false };
    if (spec.food_id) {
      food = foods.get(spec.food_id);
      if (!food) throw Errors.notFound(`Food ${spec.food_id}`);
    } else if (spec.recipe_id) {
      const fid = recipeFood.get(spec.recipe_id);
      food = fid ? foods.get(fid) : undefined;
      if (!food) throw Errors.notFound(`Recipe ${spec.recipe_id}`);
      method = 'recipe';
    } else {
      const resolved = await resolveFoodText(tx, spec.text!, spec.preparation_state ?? null);
      if (!resolved) {
        // Never invent a custom food for a missing brand/item: leave it explicitly unresolved for the user/agent.
        unresolved.push({
          item_index: index, text: spec.text!, reason: 'unresolved', candidates: [], match_quality: 'unresolved', missing_brand_or_product: true,
          substitute_reason: 'No matching food in the catalogue; pick a food or create one explicitly',
        });
        continue;
      }
      if (resolved.ambiguous) {
        unresolved.push({
          item_index: index,
          text: spec.text!,
          reason: 'ambiguous',
          candidates: resolved.candidates.slice(0, 5).map((c) => ({
            food_id: c.food.id, name: c.food.name, preparation_state: asPrep(c.food.preparationState), score: c.score,
            ...(c.match ? {
              match_quality: c.match.match_quality, missing_brand_or_product: c.match.missing_brand_or_product,
              ...(c.match.substitute_reason ? { substitute_reason: c.match.substitute_reason } : {}),
            } : {}),
          })),
          match_quality: resolved.matchQuality,
          missing_brand_or_product: resolved.missingBrandOrProduct,
          ...(resolved.substituteReason ? { substitute_reason: resolved.substituteReason } : {}),
        });
        continue;
      }
      food = resolved.food;
      method = resolved.method;
      confidence = resolved.confidence;
      match = {
        match_quality: resolved.matchQuality, missing_brand_or_product: resolved.missingBrandOrProduct,
        ...(resolved.substituteReason ? { substitute_reason: resolved.substituteReason } : {}),
      };
      if (resolved.method === 'user_alias' && resolved.aliasDefaultGrams !== null && ['serving', 'default', 'portion', 'x', 'usual', ''].includes(unit.toLowerCase())) {
        quantity = round(spec.quantity * resolved.aliasDefaultGrams, 2);
        unit = 'g';
        assumptions.push(`Used your saved portion for "${spec.text}" (${resolved.aliasDefaultGrams} g)`);
      }
      if (food.preparationState !== 'unspecified' && !spec.preparation_state && method !== 'user_alias') {
        assumptions.push(`Assumed ${food.preparationState} weight for ${food.name}`);
      }
    }
    if (spec.preparation_state && food.preparationState !== spec.preparation_state && food.kind !== 'recipe') {
      const sib = await findStateSibling(tx, food, spec.preparation_state);
      if (sib) food = sib;
      else assumptions.push(`No ${spec.preparation_state} entry for ${food.name}; used ${food.preparationState}`);
    }
    const portions = (await loadPortions(tx, [food.id])).get(food.id) ?? [];
    const prepared = prepareFromFood(food, portions, quantity, unit, method, confidence);
    prepared.quantity = spec.quantity;
    prepared.unit = spec.unit;
    prepared.assumptions.push(...assumptions);
    prepared.matchQuality = match.match_quality;
    prepared.missingBrandOrProduct = match.missing_brand_or_product;
    if (match.substitute_reason) prepared.substituteReason = match.substitute_reason;
    items.push(prepared);
  }
  return { items, unresolved };
}

/**
 * Totals for prepared (not yet committed) items. `unresolvedCount` items that could not be resolved are counted as
 * unknown contributions, so a partial preview never reports `complete` coverage (and an empty one is `unavailable`).
 */
export function preparedTotals(items: readonly PreparedItem[], unresolvedCount = 0): NutrientTotals {
  return markUnresolved(aggregateTotals(items.map((i) => ({ values: i.macros, estimated: i.snapshot.estimated_core_codes ?? [] }))), unresolvedCount);
}

// ─────────────────────────────────────────── slot / time inference

export async function inferMealSlot(tx: UserTx, profile: ProfileInfo, at: Date): Promise<MealSlot> {
  const map =
    (await getPreferenceValue<Record<string, string>>(tx, 'nutrition', 'default_meal_slot_by_hour')) ??
    { '5': 'breakfast', '11': 'lunch', '15': 'snack', '18': 'dinner' };
  const hour = localHour(profile.timezone, at);
  const keys = Object.keys(map)
    .map(Number)
    .filter((n) => Number.isInteger(n))
    .sort((a, b) => a - b);
  let chosen: string | undefined;
  for (const k of keys) if (k <= hour) chosen = map[String(k)];
  if (chosen === undefined && keys.length) chosen = map[String(keys[keys.length - 1])];
  return (MEAL_SLOTS as readonly string[]).includes(chosen ?? '') ? (chosen as MealSlot) : 'other';
}

export interface ResolvedWhen {
  loggedDate: string;
  loggedAt: Date;
  slot: MealSlot;
}

export async function resolveWhen(
  tx: UserTx,
  profile: ProfileInfo,
  now: Date,
  input: { logged_date?: string | undefined; logged_at?: string | undefined; meal_slot?: MealSlot | undefined },
): Promise<ResolvedWhen> {
  const today = todayFor(profile, now);
  let loggedAt: Date;
  let loggedDate: string;
  if (input.logged_at) {
    loggedAt = new Date(input.logged_at);
    loggedDate = input.logged_date ?? localDate(profile.timezone, loggedAt, profile.dayBoundaryMinutes);
  } else if (input.logged_date && input.logged_date !== today) {
    loggedDate = input.logged_date;
    const slot = input.meal_slot ?? 'other';
    loggedAt = zonedInstant(loggedDate, SLOT_DEFAULT_TIME[slot] ?? '12:00', profile.timezone);
  } else {
    loggedAt = now;
    loggedDate = input.logged_date ?? today;
  }
  const cal = calendarDateIn(profile.timezone, loggedAt);
  if (loggedDate !== cal && loggedDate !== addDays(cal, -1)) {
    throw Errors.validation(`logged_date ${loggedDate} does not match logged_at (${cal} local)`, 'logged_date');
  }
  const slot = input.meal_slot ?? (await inferMealSlot(tx, profile, loggedAt));
  return { loggedDate, loggedAt, slot };
}

// ─────────────────────────────────────────── persistence helpers

function actorType(ctx: ActorContext): 'user' | 'agent' | 'mcp_client' {
  return ctx.actor;
}

async function insertItems(tx: UserTx, entryId: string, items: readonly PreparedItem[], revision: number, positions: readonly number[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, it] of items.entries()) {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO meal_entry_items (user_id, meal_entry_id, position, item_kind, food_id, recipe_id, grams, quantity_original, unit_original,
                                     portion_id, preparation_state, resolution_method, resolution_confidence, nutrient_snapshot_json,
                                     snapshot_food_nutrient_id, energy_kcal, protein_g, carbohydrate_g, fat_g, fiber_g,
                                     created_by_revision, updated_by_revision)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18, $19, $20, $21, $21)
       RETURNING id`,
      [
        tx.userId,
        entryId,
        positions[i]!,
        it.itemKind,
        it.foodId,
        it.recipeId,
        it.grams,
        round(it.quantity, 3),
        it.unit.slice(0, 32),
        it.portionId,
        it.preparationState,
        it.method,
        it.confidence === null ? null : round(it.confidence, 3),
        JSON.stringify(it.snapshot),
        it.snapshotNutrientId,
        it.macros.energy_kcal,
        it.macros.protein_g,
        it.macros.carbohydrate_g,
        it.macros.fat_g,
        it.macros.fiber_g,
        revision,
      ],
    );
    ids.push(rows[0]!.id);
  }
  return ids;
}

export interface EntrySnapshot {
  status: 'active' | 'deleted';
  meal_slot: MealSlot;
  logged_date: string;
  logged_at: string;
  title: string | null;
  items: {
    item_id: string;
    position: number;
    food_id: string | null;
    recipe_id: string | null;
    food_name: string;
    grams: number;
    quantity_original: number;
    unit_original: string;
    preparation_state: string;
    energy_kcal: number | null;
  }[];
}

interface LockedEntry {
  id: string;
  status: 'active' | 'deleted';
  meal_slot: MealSlot;
  logged_date: string;
  logged_at: Date;
  user_timezone: string;
  title: string | null;
  current_revision_number: number;
  source_channel: string;
}

async function lockEntry(tx: UserTx, entryId: string): Promise<LockedEntry> {
  const { rows } = await tx.query<LockedEntry>(
    `SELECT id, status, meal_slot, logged_date, logged_at, user_timezone, title, current_revision_number, source_channel
       FROM meal_entries WHERE id = $1 AND user_id = $2 FOR UPDATE`,
    [entryId, tx.userId],
  );
  const e = rows[0];
  if (!e) throw Errors.notFound('Meal entry');
  return e;
}

async function activeItemRows(tx: UserTx, entryId: string): Promise<MealItemRow[]> {
  const { rows } = await tx.query<MealItemRow>(`${ITEM_SELECT} WHERE i.user_id = $1 AND i.meal_entry_id = $2 AND i.status = 'active' ORDER BY i.position`, [
    tx.userId,
    entryId,
  ]);
  return rows;
}

export async function entrySnapshot(tx: UserTx, entryId: string): Promise<EntrySnapshot> {
  const { rows } = await tx.query<LockedEntry>(
    `SELECT id, status, meal_slot, logged_date, logged_at, user_timezone, title, current_revision_number, source_channel FROM meal_entries WHERE id = $1 AND user_id = $2`,
    [entryId, tx.userId],
  );
  const e = rows[0];
  if (!e) throw Errors.notFound('Meal entry');
  const items = await activeItemRows(tx, entryId);
  return {
    status: e.status,
    meal_slot: e.meal_slot,
    logged_date: e.logged_date,
    logged_at: e.logged_at.toISOString(),
    title: e.title,
    items: items.map((r) => ({
      item_id: r.id,
      position: r.position,
      food_id: r.food_id,
      recipe_id: r.recipe_id,
      food_name: r.nutrient_snapshot_json?.food_name ?? r.food_name ?? 'Unknown food',
      grams: Number(r.grams),
      quantity_original: Number(r.quantity_original),
      unit_original: r.unit_original,
      preparation_state: r.preparation_state,
      energy_kcal: toNum(r.energy_kcal),
    })),
  };
}

export interface DiffEntry {
  path: string;
  before: unknown;
  after: unknown;
  label?: string;
}

export function diffSnapshots(before: EntrySnapshot | null, after: EntrySnapshot): DiffEntry[] {
  if (!before) return [];
  const diff: DiffEntry[] = [];
  for (const k of ['status', 'meal_slot', 'logged_date', 'logged_at', 'title'] as const) {
    if (before[k] !== after[k]) diff.push({ path: k, before: before[k], after: after[k], label: k.replace('_', ' ') });
  }
  const bPos = new Map(before.items.map((i) => [i.position, i]));
  const aPos = new Map(after.items.map((i) => [i.position, i]));
  const positions = [...new Set([...bPos.keys(), ...aPos.keys()])].sort((a, b) => a - b);
  for (const p of positions) {
    const b = bPos.get(p);
    const a = aPos.get(p);
    if (b && !a) diff.push({ path: `items[${p}]`, before: { food_name: b.food_name, grams: b.grams }, after: null, label: `Removed ${b.food_name}` });
    else if (!b && a) diff.push({ path: `items[${p}]`, before: null, after: { food_name: a.food_name, grams: a.grams }, label: `Added ${a.food_name} ${a.grams} g` });
    else if (a && b) {
      if (a.food_id !== b.food_id) diff.push({ path: `items[${p}].food`, before: b.food_name, after: a.food_name, label: `${b.food_name} → ${a.food_name}` });
      if (a.grams !== b.grams) diff.push({ path: `items[${p}].grams`, before: b.grams, after: a.grams, label: `${a.food_name}: ${b.grams} g → ${a.grams} g` });
      if (a.energy_kcal !== b.energy_kcal) diff.push({ path: `items[${p}].energy_kcal`, before: b.energy_kcal, after: a.energy_kcal });
    }
  }
  return diff;
}

async function insertRevision(
  tx: UserTx,
  ctx: ActorContext,
  r: {
    entryId: string;
    revision: number;
    op: 'create' | 'update' | 'delete' | 'restore' | 'undo';
    before: EntrySnapshot | null;
    after: EntrySnapshot;
    diff: DiffEntry[];
    reason?: string | null | undefined;
    undoOf?: number | null;
    idempotencyKey?: string | null | undefined;
    toolInvocationId?: string | null;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO meal_entry_revisions (user_id, meal_entry_id, revision_number, operation, before_snapshot, after_snapshot, diff_json, reason,
                                       source_channel, actor_type, undo_of_revision_number, idempotency_key, agent_run_id, tool_invocation_id, mcp_client_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      tx.userId,
      r.entryId,
      r.revision,
      r.op,
      r.before === null ? null : JSON.stringify(r.before),
      JSON.stringify(r.after),
      JSON.stringify(r.diff),
      r.reason ?? null,
      ctx.channel,
      actorType(ctx),
      r.undoOf ?? null,
      r.idempotencyKey ?? null,
      ctx.agentRunId ?? null,
      r.toolInvocationId ?? null,
      ctx.mcpClientRowId ?? null,
    ],
  );
}

async function dayTotals(tx: UserTx, date: string): Promise<NutrientTotals> {
  const items = await loadDayItems(tx, date, date);
  return aggregateTotals(items.map(itemContribution));
}

async function oneEntry(tx: UserTx, id: string, includeDeleted = true): Promise<MealEntryDto> {
  const [e] = await loadMealEntries(tx, { ids: [id], includeDeleted });
  if (!e) throw Errors.notFound('Meal entry');
  return e;
}

/** Mark the diary day as touched (system source) unless the user already classified it. */
async function touchDiaryDay(tx: UserTx, date: string): Promise<void> {
  await tx.query(
    `INSERT INTO diary_days (user_id, logged_date, completeness_status, source)
     VALUES ($1, $2, 'partial', 'system')
     ON CONFLICT (user_id, logged_date) DO UPDATE SET completeness_status = CASE WHEN diary_days.source = 'system' AND diary_days.completeness_status = 'unlogged' THEN 'partial' ELSE diary_days.completeness_status END`,
    [tx.userId, date],
  );
}

// ─────────────────────────────────────────── create

export interface MealWriteResult {
  entry: MealEntryDto;
  revision_number: number;
  day_totals: NutrientTotals;
  undo: UndoRef;
  warnings: Warning[];
  assumptions: string[];
}

export async function createMealFromPrepared(
  tx: UserTx,
  ctx: ActorContext,
  profile: ProfileInfo,
  now: Date,
  when: ResolvedWhen,
  items: readonly PreparedItem[],
  extra: { title?: string | null | undefined; notes?: string | null | undefined; repeatOf?: string | null; idempotencyKey?: string | null | undefined; toolInvocationId?: string | null } = {},
): Promise<MealWriteResult> {
  if (!items.length) throw Errors.validation('A meal needs at least one item', 'items');
  // entry + items + revision #1 + diary day + audit are all-or-nothing, even if a caller catches the error and continues.
  return withSavepoint(tx, () => insertMealFromPrepared(tx, ctx, profile, now, when, items, extra));
}

async function insertMealFromPrepared(
  tx: UserTx,
  ctx: ActorContext,
  profile: ProfileInfo,
  now: Date,
  when: ResolvedWhen,
  items: readonly PreparedItem[],
  extra: { title?: string | null | undefined; notes?: string | null | undefined; repeatOf?: string | null; idempotencyKey?: string | null | undefined; toolInvocationId?: string | null },
): Promise<MealWriteResult> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO meal_entries (user_id, logged_date, logged_at, user_timezone, meal_slot, title, source_channel, repeat_of_meal_entry_id, agent_run_id, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [tx.userId, when.loggedDate, when.loggedAt, profile.timezone, when.slot, extra.title ?? null, ctx.channel, extra.repeatOf ?? null, ctx.agentRunId ?? null, extra.notes ?? null],
  );
  const entryId = rows[0]!.id;
  await insertItems(tx, entryId, items, 1, items.map((_, i) => i));
  const after = await entrySnapshot(tx, entryId);
  await insertRevision(tx, ctx, { entryId, revision: 1, op: 'create', before: null, after, diff: [], idempotencyKey: extra.idempotencyKey, toolInvocationId: extra.toolInvocationId ?? null });
  await touchDiaryDay(tx, when.loggedDate);
  const undo = makeUndo('meals_undo', { meal_entry_id: entryId, revision_number: 1 }, now);
  await audit(tx, ctx, {
    action: 'meal_entry.create',
    entityType: 'meal_entry',
    entityId: entryId,
    metadata: { meal_slot: when.slot, logged_date: when.loggedDate, item_count: items.length, energy_kcal: preparedTotals(items).energy_kcal, undo },
    toolInvocationId: extra.toolInvocationId ?? null,
  });
  const entry = await oneEntry(tx, entryId);
  const warnings: Warning[] = [];
  if (entry.totals.unknown?.length) {
    warnings.push({ code: 'NUTRIENT_DATA_INCOMPLETE', message: `Unknown for some items: ${entry.totals.unknown.join(', ')} (totals are lower bounds).` });
  }
  const assumptions = items.flatMap((i) => i.assumptions);
  if (assumptions.length) warnings.push({ code: 'ASSUMPTION_APPLIED', message: assumptions.join('; ') });
  return { entry, revision_number: 1, day_totals: await dayTotals(tx, when.loggedDate), undo, warnings, assumptions };
}

/** Request payload minus its idempotency key (the key itself is the dedupe handle, not part of the request hash). */
function withoutKey<T extends { idempotency_key?: string | undefined }>(input: T): Omit<T, 'idempotency_key'> {
  const { idempotency_key: _k, ...rest } = input;
  return rest;
}

/**
 * Creates a meal atomically: every item must resolve (exact/strong) or nothing is written. With an
 * `idempotency_key`, a retry (including a concurrent duplicate) replays the first response instead of logging twice.
 */
export async function createMeal(tx: UserTx, ctx: ActorContext, now: Date, input: MealCreateInput): Promise<MealWriteResult> {
  return withIdempotency(tx, ctx, input.idempotency_key, 'meals.create', withoutKey(input), async () => {
    const profile = await getProfileInfo(tx);
    const { items, unresolved } = await prepareSpecs(tx, input.items);
    if (unresolved.length) {
      throw Errors.ambiguous('Some items need a food choice before they can be logged', { unresolved });
    }
    const when = await resolveWhen(tx, profile, now, input);
    return createMealFromPrepared(tx, ctx, profile, now, when, items, { title: input.title, notes: input.notes, idempotencyKey: input.idempotency_key });
  });
}

// ─────────────────────────────────────────── revise

export interface ReviseResult {
  entry: MealEntryDto;
  revision_number: number;
  diff: DiffEntry[];
  before_totals: NutrientTotals;
  after_totals: NutrientTotals;
  undo: UndoRef;
}

export async function reviseMeal(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  entryId: string,
  input: MealReviseInput,
  opts: { toolInvocationId?: string | null } = {},
): Promise<ReviseResult> {
  return withIdempotency(tx, ctx, input.idempotency_key, 'meals.revise', { meal_entry_id: entryId, ...withoutKey(input) }, () =>
    withSavepoint(tx, () => reviseMealOnce(tx, ctx, now, entryId, input, opts)));
}

async function reviseMealOnce(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  entryId: string,
  input: MealReviseInput,
  opts: { toolInvocationId?: string | null },
): Promise<ReviseResult> {
  const entry = await lockEntry(tx, entryId);
  if (entry.current_revision_number !== input.expected_revision) {
    throw new AppError('REVISION_CONFLICT', `Meal is at revision ${entry.current_revision_number}, not ${input.expected_revision}`, 409, {
      details: { current_revision: entry.current_revision_number },
    });
  }
  const isDelete = input.changes.some((c) => c.op === 'delete_entry');
  if (isDelete && input.changes.length > 1) throw Errors.validation('delete_entry must be the only change', 'changes');
  if (entry.status === 'deleted') throw Errors.conflict('STATE_MISMATCH', 'This meal is deleted; undo the deletion first');
  const before = await entrySnapshot(tx, entryId);
  const beforeDto = await oneEntry(tx, entryId);
  const rev = entry.current_revision_number + 1;
  const profile = await getProfileInfo(tx);

  if (isDelete) {
    await tx.query(`UPDATE meal_entries SET status = 'deleted', deleted_at = now(), current_revision_number = $3 WHERE id = $1 AND user_id = $2`, [entryId, tx.userId, rev]);
  } else {
    const rows = await activeItemRows(tx, entryId);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const touched = new Set<string>();
    const removals: string[] = [];
    const replacements: { row: MealItemRow; item: PreparedItem }[] = [];
    const additions: PreparedItem[] = [];
    let slot: MealSlot = entry.meal_slot;
    let loggedAt: Date = entry.logged_at;
    let title: string | null = entry.title;
    let loggedDate = entry.logged_date;
    const needRow = (id: string): MealItemRow => {
      const r = byId.get(id);
      if (!r) throw Errors.notFound(`Meal item ${id}`);
      if (touched.has(id)) throw Errors.validation(`Item ${id} is changed more than once`, 'changes');
      touched.add(id);
      return r;
    };
    for (const c of input.changes) {
      switch (c.op) {
        case 'remove_item':
          needRow(c.item_id);
          removals.push(c.item_id);
          break;
        case 'set_quantity': {
          const row = needRow(c.item_id);
          const foodId = row.food_id!;
          const food = (await loadFoods(tx, [foodId])).get(foodId);
          const portions = (await loadPortions(tx, [foodId])).get(foodId) ?? [];
          let grams: number;
          if (food) grams = gramsFor(food, portions, c.quantity, c.unit).grams;
          else if (['g', 'gram', 'grams'].includes(c.unit.toLowerCase())) grams = c.quantity;
          else throw Errors.unit(`Cannot convert ${c.unit} for this item`, 'unit');
          replacements.push({ row, item: prepareFromRow(row, grams, c.quantity, c.unit, row.resolution_method) });
          break;
        }
        case 'swap_food': {
          const row = needRow(c.item_id);
          const food = (await loadFoods(tx, [c.food_id])).get(c.food_id);
          if (!food) throw Errors.notFound(`Food ${c.food_id}`);
          const item = prepareFromFood(food, [], Number(row.grams), 'g', 'manual_pick', null);
          item.quantity = Number(row.grams);
          item.unit = 'g';
          replacements.push({ row, item });
          break;
        }
        case 'swap_state': {
          const row = needRow(c.item_id);
          const current = (await loadFoods(tx, [row.food_id!])).get(row.food_id!);
          if (!current) throw Errors.notFound('Food');
          const sibling = await findStateSibling(tx, current, c.preparation_state);
          if (!sibling) throw Errors.ambiguous(`No ${c.preparation_state} version of ${current.name} was found`, { item_id: c.item_id });
          const item = prepareFromFood(sibling, [], Number(row.grams), 'g', 'agent_search', 0.9);
          item.quantity = Number(row.quantity_original);
          item.unit = row.unit_original;
          if (!['g', 'gram', 'grams'].includes(row.unit_original.toLowerCase())) {
            item.quantity = Number(row.grams);
            item.unit = 'g';
          }
          item.assumptions.push(`Kept ${row.grams} g; switched to ${sibling.preparationState} nutrient values`);
          replacements.push({ row, item });
          break;
        }
        case 'add_item': {
          const food = (await loadFoods(tx, [c.food_id])).get(c.food_id);
          if (!food) throw Errors.notFound(`Food ${c.food_id}`);
          const portions = (await loadPortions(tx, [c.food_id])).get(c.food_id) ?? [];
          additions.push(prepareFromFood(food, portions, c.quantity, c.unit, 'manual_pick', null));
          break;
        }
        case 'set_meal_slot':
          slot = c.meal_slot;
          break;
        case 'set_logged_at':
          loggedAt = new Date(c.logged_at);
          loggedDate = localDate(entry.user_timezone, loggedAt, profile.dayBoundaryMinutes);
          break;
        case 'set_title':
          title = c.title;
          break;
        case 'delete_entry':
          break;
      }
    }
    const removeIds = [...removals, ...replacements.map((r) => r.row.id)];
    if (removeIds.length) {
      await tx.query(
        `UPDATE meal_entry_items SET status = 'removed', removed_at = now(), updated_by_revision = $3 WHERE user_id = $1 AND id = ANY($2::uuid[])`,
        [tx.userId, removeIds, rev],
      );
    }
    for (const r of replacements) await insertItems(tx, entryId, [r.item], rev, [r.row.position]);
    if (additions.length) {
      const { rows: mx } = await tx.query<{ max: number | null }>(`SELECT max(position)::int AS max FROM meal_entry_items WHERE meal_entry_id = $1 AND user_id = $2`, [entryId, tx.userId]);
      const start = (mx[0]?.max ?? -1) + 1;
      await insertItems(tx, entryId, additions, rev, additions.map((_, i) => start + i));
    }
    const remaining = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM meal_entry_items WHERE meal_entry_id = $1 AND user_id = $2 AND status = 'active'`, [entryId, tx.userId]);
    if ((remaining.rows[0]?.n ?? 0) === 0) throw Errors.validation('A meal must keep at least one item; use delete_entry instead', 'changes');
    await tx.query(
      `UPDATE meal_entries SET meal_slot = $3, logged_at = $4, logged_date = $5, title = $6, current_revision_number = $7 WHERE id = $1 AND user_id = $2`,
      [entryId, tx.userId, slot, loggedAt, loggedDate, title, rev],
    );
    if (loggedDate !== entry.logged_date) await touchDiaryDay(tx, loggedDate);
  }
  const after = await entrySnapshot(tx, entryId);
  const diff = diffSnapshots(before, after);
  await insertRevision(tx, ctx, {
    entryId,
    revision: rev,
    op: isDelete ? 'delete' : 'update',
    before,
    after,
    diff,
    reason: input.reason,
    idempotencyKey: input.idempotency_key,
    toolInvocationId: opts.toolInvocationId ?? null,
  });
  const undo = makeUndo('meals_undo', { meal_entry_id: entryId, revision_number: rev }, now);
  await audit(tx, ctx, {
    action: isDelete ? 'meal_entry.delete' : 'meal_entry.revise',
    entityType: 'meal_entry',
    entityId: entryId,
    metadata: { revision_number: rev, changes: input.changes.map((c) => c.op), diff: diff.slice(0, 20), undo },
    toolInvocationId: opts.toolInvocationId ?? null,
  });
  const afterDto = await oneEntry(tx, entryId);
  return {
    entry: afterDto,
    revision_number: rev,
    diff,
    before_totals: beforeDto.totals,
    after_totals: isDelete ? aggregateTotals([]) : afterDto.totals,
    undo,
  };
}

/** Run `fn` inside a savepoint and roll it back (Tier-2 previews, dry runs). */
export async function dryRun<T>(tx: UserTx, fn: () => Promise<T>): Promise<T> {
  const name = `sp_${Math.random().toString(36).slice(2, 10)}`;
  await tx.query(`SAVEPOINT ${name}`);
  try {
    return await fn();
  } finally {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`);
    await tx.query(`RELEASE SAVEPOINT ${name}`);
  }
}

export async function deleteMeal(tx: UserTx, ctx: ActorContext, now: Date, entryId: string, expectedRevision?: number): Promise<ReviseResult> {
  const entry = await lockEntry(tx, entryId);
  return reviseMeal(tx, ctx, now, entryId, { expected_revision: expectedRevision ?? entry.current_revision_number, changes: [{ op: 'delete_entry' }] });
}

// ─────────────────────────────────────────── undo

export interface UndoResult {
  entry: MealEntryDto;
  revision_number: number;
  undid_revision: number;
  entry_status: 'active' | 'deleted';
  redo: UndoRef;
}

export async function undoMeal(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  entryId: string,
  revisionNumber?: number,
  opts: { idempotencyKey?: string | undefined; toolInvocationId?: string | null } = {},
): Promise<UndoResult> {
  return withIdempotency(tx, ctx, opts.idempotencyKey, 'meals.undo', { meal_entry_id: entryId, revision_number: revisionNumber ?? null }, () =>
    withSavepoint(tx, () => undoMealOnce(tx, ctx, now, entryId, revisionNumber, opts)));
}

async function undoMealOnce(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  entryId: string,
  revisionNumber: number | undefined,
  opts: { idempotencyKey?: string | undefined; toolInvocationId?: string | null },
): Promise<UndoResult> {
  const entry = await lockEntry(tx, entryId);
  const target = revisionNumber ?? entry.current_revision_number;
  if (target !== entry.current_revision_number) {
    throw new AppError('UNDO_NOT_AVAILABLE', `Only the latest revision (#${entry.current_revision_number}) can be undone`, 409, {
      details: { current_revision: entry.current_revision_number },
    });
  }
  const { rows } = await tx.query<{ before_snapshot: EntrySnapshot | null; operation: string }>(
    `SELECT before_snapshot, operation FROM meal_entry_revisions WHERE meal_entry_id = $1 AND user_id = $2 AND revision_number = $3`,
    [entryId, tx.userId, target],
  );
  const revRow = rows[0];
  if (!revRow) throw new AppError('UNDO_NOT_AVAILABLE', 'Revision not found', 409);
  const before = await entrySnapshot(tx, entryId);
  const rev = entry.current_revision_number + 1;
  if (revRow.before_snapshot === null) {
    // Undo of the creation → soft delete (history kept).
    await tx.query(`UPDATE meal_entries SET status = 'deleted', deleted_at = now(), current_revision_number = $3 WHERE id = $1 AND user_id = $2`, [entryId, tx.userId, rev]);
  } else {
    const t = revRow.before_snapshot;
    const targetIds = t.items.map((i) => i.item_id);
    await tx.query(
      `UPDATE meal_entry_items SET status = 'removed', removed_at = now(), updated_by_revision = $3
        WHERE user_id = $1 AND meal_entry_id = $2 AND status = 'active' AND NOT (id = ANY($4::uuid[]))`,
      [tx.userId, entryId, rev, targetIds],
    );
    if (targetIds.length) {
      await tx.query(
        `UPDATE meal_entry_items SET status = 'active', removed_at = NULL, updated_by_revision = $3
          WHERE user_id = $1 AND meal_entry_id = $2 AND status = 'removed' AND id = ANY($4::uuid[])`,
        [tx.userId, entryId, rev, targetIds],
      );
    }
    await tx.query(
      `UPDATE meal_entries SET status = $3, deleted_at = CASE WHEN $3 = 'deleted' THEN COALESCE(deleted_at, now()) ELSE NULL END,
              meal_slot = $4, logged_at = $5, logged_date = $6, title = $7, current_revision_number = $8
        WHERE id = $1 AND user_id = $2`,
      [entryId, tx.userId, t.status, t.meal_slot, new Date(t.logged_at), t.logged_date, t.title, rev],
    );
  }
  const after = await entrySnapshot(tx, entryId);
  await insertRevision(tx, ctx, {
    entryId,
    revision: rev,
    op: 'undo',
    before,
    after,
    diff: diffSnapshots(before, after),
    undoOf: target,
    idempotencyKey: opts.idempotencyKey,
    toolInvocationId: opts.toolInvocationId ?? null,
    reason: `Undo of revision ${target}`,
  });
  const redo = makeUndo('meals_undo', { meal_entry_id: entryId, revision_number: rev }, now);
  await audit(tx, ctx, {
    action: 'meal_entry.undo',
    entityType: 'meal_entry',
    entityId: entryId,
    metadata: { undid_revision: target, revision_number: rev, entry_status: after.status, undo: redo },
    toolInvocationId: opts.toolInvocationId ?? null,
  });
  return { entry: await oneEntry(tx, entryId), revision_number: rev, undid_revision: target, entry_status: after.status, redo };
}

// ─────────────────────────────────────────── bulk engine

export interface BulkResult {
  mode: BulkMealInput['mode'];
  dry_run: boolean;
  entries: MealEntryDto[];
  undo: UndoRef[];
  totals: NutrientTotals;
  warnings: Warning[];
  unresolved: (UnresolvedItem & { entry_index: number })[];
}

async function copyEntryItems(tx: UserTx, entryId: string, scale: number): Promise<PreparedItem[]> {
  const rows = await activeItemRows(tx, entryId);
  return rows.map((r) => prepareFromRow(r, round(Number(r.grams) * scale, 2), round(Number(r.quantity_original) * scale, 3), r.unit_original, 'repeat'));
}

async function runBulk(tx: UserTx, ctx: ActorContext, now: Date, input: BulkMealInput): Promise<BulkResult> {
  const profile = await getProfileInfo(tx);
  const created: MealWriteResult[] = [];
  const warnings: Warning[] = [];
  const unresolved: BulkResult['unresolved'] = [];
  switch (input.mode) {
    case 'items': {
      const prepared: { when: ResolvedWhen; items: PreparedItem[]; title: string | null | undefined; notes: string | null | undefined }[] = [];
      for (const [entryIndex, e] of input.entries.entries()) {
        const res = await prepareSpecs(tx, e.items);
        for (const u of res.unresolved) unresolved.push({ ...u, entry_index: entryIndex });
        prepared.push({ when: await resolveWhen(tx, profile, now, e), items: res.items, title: e.title, notes: e.notes });
      }
      if (unresolved.length && !input.dry_run) throw Errors.ambiguous('Some items need a food choice before the batch can be saved', { unresolved });
      for (const p of prepared) {
        if (!p.items.length) continue;
        created.push(await createMealFromPrepared(tx, ctx, profile, now, p.when, p.items, { title: p.title, notes: p.notes }));
      }
      break;
    }
    case 'copy_day': {
      const sources = await tx.query<{ id: string; meal_slot: MealSlot; logged_at: Date; title: string | null }>(
        `SELECT id, meal_slot, logged_at, title FROM meal_entries WHERE user_id = $1 AND logged_date = $2 AND status = 'active'
           AND ($3::text[] IS NULL OR meal_slot = ANY($3::text[])) ORDER BY logged_at`,
        [tx.userId, input.from_date, input.meal_slots ?? null],
      );
      if (!sources.rows.length) throw Errors.notFound(`Meals on ${input.from_date}`);
      for (const s of sources.rows) {
        const items = await copyEntryItems(tx, s.id, 1);
        if (!items.length) continue;
        const time = localTimeOfDay(profile.timezone, s.logged_at);
        const loggedAt = zonedInstant(input.to_date, time, profile.timezone);
        created.push(
          await createMealFromPrepared(tx, ctx, profile, now, { loggedDate: input.to_date, loggedAt, slot: s.meal_slot }, items, {
            title: s.title,
            repeatOf: s.id,
          }),
        );
      }
      break;
    }
    case 'copy_meal': {
      const src = await tx.query<{ id: string; meal_slot: MealSlot; title: string | null; logged_at: Date }>(
        `SELECT id, meal_slot, title, logged_at FROM meal_entries WHERE user_id = $1 AND id = $2`,
        [tx.userId, input.meal_entry_id],
      );
      const s = src.rows[0];
      if (!s) throw Errors.notFound('Meal entry');
      const items = await copyEntryItems(tx, s.id, input.scale);
      const slot = input.meal_slot ?? s.meal_slot;
      const when = input.to_date
        ? await resolveWhen(tx, profile, now, { logged_date: input.to_date, meal_slot: slot })
        : await resolveWhen(tx, profile, now, { meal_slot: slot });
      created.push(await createMealFromPrepared(tx, ctx, profile, now, when, items, { title: s.title, repeatOf: s.id }));
      break;
    }
    case 'split_recipe': {
      const rec = await tx.query<{ food_id: string | null; servings: string; name: string }>(
        `SELECT food_id, servings, name FROM recipes WHERE user_id = $1 AND id = $2 AND archived_at IS NULL`,
        [tx.userId, input.recipe_id],
      );
      const r = rec.rows[0];
      if (!r?.food_id) throw Errors.notFound('Recipe');
      const food = (await loadFoods(tx, [r.food_id])).get(r.food_id);
      if (!food) throw Errors.notFound('Recipe food');
      const portions = (await loadPortions(tx, [r.food_id])).get(r.food_id) ?? [];
      let servingsUsed = 0;
      for (const p of input.portions) {
        const qty = p.grams ?? p.servings ?? 1;
        const unit = p.grams !== undefined ? 'g' : 'serving';
        if (p.grams === undefined) servingsUsed += qty;
        const item = prepareFromFood(food, portions, qty, unit, 'recipe', null);
        const when = await resolveWhen(tx, profile, now, { logged_date: p.logged_date, meal_slot: p.meal_slot });
        created.push(await createMealFromPrepared(tx, ctx, profile, now, when, [item], { title: r.name }));
      }
      if (servingsUsed > Number(r.servings) + 1e-9) {
        warnings.push({ code: 'ASSUMPTION_APPLIED', message: `Logged ${servingsUsed} servings but the recipe yields ${Number(r.servings)}.` });
      }
      break;
    }
  }
  for (const c of created) warnings.push(...c.warnings);
  const entries = created.map((c) => c.entry);
  const totals = markUnresolved(aggregateTotals(
    entries.flatMap((e) => e.items.map((i) => ({ values: { energy_kcal: i.nutrients.energy_kcal, protein_g: i.nutrients.protein_g, carbohydrate_g: i.nutrients.carbohydrate_g, fat_g: i.nutrients.fat_g, fiber_g: i.nutrients.fiber_g }, estimated: [] }))),
  ), unresolved.length);
  if (input.dry_run && unresolved.length) {
    warnings.push({ code: 'NUTRIENT_DATA_INCOMPLETE', message: `${unresolved.length} item(s) are unresolved or ambiguous; preview totals are incomplete lower bounds.` });
  }
  if (created.length > 0) {
    await audit(tx, ctx, { action: 'meal_entry.bulk', entityType: 'meal_entry', entityId: null, metadata: { mode: input.mode, count: created.length, dry_run: input.dry_run } });
  }
  return { mode: input.mode, dry_run: input.dry_run, entries, undo: created.map((c) => c.undo), totals, warnings: dedupeWarnings(warnings), unresolved };
}

function dedupeWarnings(ws: readonly Warning[]): Warning[] {
  const seen = new Set<string>();
  return ws.filter((w) => {
    const k = `${w.code}:${w.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function bulkMeals(tx: UserTx, ctx: ActorContext, now: Date, input: BulkMealInput): Promise<BulkResult> {
  if (input.dry_run) return dryRun(tx, () => runBulk(tx, ctx, now, input));
  // The whole batch is all-or-nothing; a keyed retry replays the first batch instead of duplicating it.
  return withIdempotency(tx, ctx, input.idempotency_key, `meals.bulk.${input.mode}`, withoutKey(input), () =>
    withSavepoint(tx, () => runBulk(tx, ctx, now, input)));
}

// ─────────────────────────────────────────── day completeness / targets / day view

export async function setDayCompleteness(tx: UserTx, ctx: ActorContext, input: DayCompletenessInput): Promise<{ date: string; status: string; diary_coverage: number | null; source: 'user' }> {
  const coverage = input.diary_coverage ?? (input.status === 'complete' ? 1 : input.status === 'skipped' || input.status === 'unlogged' ? 0 : null);
  await tx.query(
    `INSERT INTO diary_days (user_id, logged_date, completeness_status, diary_coverage, source, notes)
     VALUES ($1, $2, $3, $4, 'user', $5)
     ON CONFLICT (user_id, logged_date) DO UPDATE SET completeness_status = EXCLUDED.completeness_status, diary_coverage = EXCLUDED.diary_coverage,
            source = 'user', notes = COALESCE(EXCLUDED.notes, diary_days.notes)`,
    [tx.userId, input.date, input.status, coverage, input.notes ?? null],
  );
  await audit(tx, ctx, { action: 'diary_day.update', entityType: 'diary_day', entityId: null, metadata: { date: input.date, status: input.status, diary_coverage: coverage } });
  return { date: input.date, status: input.status, diary_coverage: coverage, source: 'user' };
}

export async function macroTargetsFor(tx: UserTx, date: string): Promise<MacroTargetsDto | null> {
  const { rows } = await tx.query<{ id: string; energy_kcal: string | null; protein_g: string | null; carbohydrate_g: string | null; fat_g: string | null; fiber_g: string | null }>(
    `SELECT id, energy_kcal, protein_g, carbohydrate_g, fat_g, fiber_g FROM goals
      WHERE user_id = $1 AND kind = 'nutrition_targets' AND status = 'active' AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)
      ORDER BY effective_from DESC LIMIT 1`,
    [tx.userId, date],
  );
  const g = rows[0];
  if (!g) return null;
  return { goal_id: g.id, energy_kcal: toNum(g.energy_kcal), protein_g: toNum(g.protein_g), carbohydrate_g: toNum(g.carbohydrate_g), fat_g: toNum(g.fat_g), fiber_g: toNum(g.fiber_g) };
}

export interface DiaryDayInfo {
  status: 'complete' | 'partial' | 'skipped' | 'unlogged';
  coverage: number | null;
  source: 'user' | 'system' | null;
}

export async function diaryDays(tx: UserTx, from: string, to: string): Promise<Map<string, DiaryDayInfo>> {
  const { rows } = await tx.query<{ logged_date: string; completeness_status: DiaryDayInfo['status']; diary_coverage: string | null; source: 'user' | 'system' }>(
    `SELECT logged_date, completeness_status, diary_coverage, source FROM diary_days WHERE user_id = $1 AND logged_date BETWEEN $2 AND $3`,
    [tx.userId, from, to],
  );
  return new Map(rows.map((r) => [r.logged_date, { status: r.completeness_status, coverage: toNum(r.diary_coverage), source: r.source }]));
}

export async function getNutritionDay(tx: UserTx, date: string): Promise<NutritionDayDto & { hydration: HydrationDay }> {
  const entries = await loadMealEntries(tx, { from: date, to: date });
  const items = await loadDayItems(tx, date, date);
  const totals = aggregateTotals(items.map(itemContribution));
  const targets = await macroTargetsFor(tx, date);
  const diary = (await diaryDays(tx, date, date)).get(date);
  const micros = new Map<string, { amount: number; unit: string; known: number; unknown: number }>();
  for (const it of items) {
    const per = it.nutrient_snapshot_json?.micronutrients_per_100g ?? {};
    const grams = Number(it.grams);
    for (const [code, m] of Object.entries(per)) {
      const cur = micros.get(code) ?? { amount: 0, unit: m.unit, known: 0, unknown: 0 };
      if (m.amount === null || m.amount === undefined) cur.unknown += 1;
      else {
        cur.amount += (m.amount * grams) / 100;
        cur.known += 1;
      }
      micros.set(code, cur);
    }
  }
  const micronutrients = [...micros.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, m]) => ({ code, amount: m.known ? round(m.amount, 2) : null, unit: m.unit, known_count: m.known, unknown_count: Math.max(m.unknown, items.length - m.known - m.unknown) }));
  const warnings: Warning[] = [];
  if (totals.unknown?.length) warnings.push({ code: 'NUTRIENT_DATA_INCOMPLETE', message: `Some items have unknown ${totals.unknown.join(', ')}; totals are lower bounds.` });
  const status: DiaryDayInfo['status'] = diary?.status ?? (entries.length ? 'partial' : 'unlogged');
  return {
    date,
    totals,
    targets,
    logging_completeness: status,
    diary_coverage: diary?.coverage ?? null,
    diary_day_source: diary?.source ?? null,
    entries,
    micronutrients,
    warnings,
    hydration: await getHydrationDay(tx, date),
  };
}

export function remainingMacros(totals: NutrientTotals, targets: MacroTargetsDto | null): MacroRemainingDto {
  const remaining = (code: keyof MacroRemainingDto, dp: number): number | null => {
    const target = targets?.[code];
    if (target == null) return null;
    const coverage = totals.coverage?.[code];
    let consumed = totals[code];
    if (coverage && coverage.known_count + coverage.estimated_count > 0) {
      const known = coverage.known_sum ?? consumed;
      const estimated = coverage.estimated_count > 0 ? coverage.estimated_sum ?? totals.estimated_totals?.[code] : null;
      consumed = estimated == null ? known : (known ?? 0) + estimated;
    } else if (coverage?.unknown_count) {
      consumed = null;
    }
    return consumed == null ? null : round(target - consumed, dp);
  };
  return {
    energy_kcal: remaining('energy_kcal', 0),
    protein_g: remaining('protein_g', 1),
    carbohydrate_g: remaining('carbohydrate_g', 1),
    fat_g: remaining('fat_g', 1),
  };
}

export { MACRO_CODES };
