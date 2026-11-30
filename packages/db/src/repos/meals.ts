/** Meals & diary repositories: meal_entries, meal_entry_items, meal_entry_revisions (append-only), diary_days. */
import type { UserTx } from '../scoped-db';
import type { DiaryDayRow, MealEntryItemRow, MealEntryRevisionRow, MealEntryRow } from './types';

export interface MealWithItems extends MealEntryRow {
  items: MealEntryItemRow[];
}

export async function listMealsForDate(tx: UserTx, date: string, opts: { includeDeleted?: boolean } = {}): Promise<MealWithItems[]> {
  const meals = await tx.query<MealEntryRow>(
    `SELECT * FROM meal_entries WHERE user_id = $1 AND logged_date = $2 AND ($3::boolean OR status = 'active')
     ORDER BY logged_at, id`,
    [tx.userId, date, opts.includeDeleted ?? false],
  );
  if (meals.rows.length === 0) return [];
  const items = await tx.query<MealEntryItemRow>(
    `SELECT * FROM meal_entry_items WHERE user_id = $1 AND meal_entry_id = ANY($2::uuid[]) AND status = 'active'
     ORDER BY meal_entry_id, position`,
    [tx.userId, meals.rows.map((m) => m.id)],
  );
  const byMeal = new Map<string, MealEntryItemRow[]>();
  for (const it of items.rows) {
    const list = byMeal.get(it.meal_entry_id) ?? [];
    list.push(it);
    byMeal.set(it.meal_entry_id, list);
  }
  return meals.rows.map((m) => ({ ...m, items: byMeal.get(m.id) ?? [] }));
}

export async function getMeal(tx: UserTx, mealId: string): Promise<MealWithItems | null> {
  const m = await tx.query<MealEntryRow>('SELECT * FROM meal_entries WHERE id = $1 AND user_id = $2', [mealId, tx.userId]);
  const meal = m.rows[0];
  if (!meal) return null;
  const items = await tx.query<MealEntryItemRow>(
    `SELECT * FROM meal_entry_items WHERE meal_entry_id = $1 AND user_id = $2 AND status = 'active' ORDER BY position`,
    [mealId, tx.userId],
  );
  return { ...meal, items: items.rows };
}

/** Locks the meal row for a revision (optimistic `expected_revision` check is done by the caller). */
export async function lockMeal(tx: UserTx, mealId: string): Promise<MealEntryRow | null> {
  const { rows } = await tx.query<MealEntryRow>('SELECT * FROM meal_entries WHERE id = $1 AND user_id = $2 FOR UPDATE', [mealId, tx.userId]);
  return rows[0] ?? null;
}

/** Stored per-day macro totals (from the snapshot-derived denormalised item columns). */
export async function dayTotals(tx: UserTx, date: string): Promise<{ energy_kcal: string | null; protein_g: string | null; carbohydrate_g: string | null; fat_g: string | null; fiber_g: string | null; item_count: number; unknown_energy_items: number }> {
  const { rows } = await tx.query<{ energy_kcal: string | null; protein_g: string | null; carbohydrate_g: string | null; fat_g: string | null; fiber_g: string | null; item_count: number; unknown_energy_items: number }>(
    `SELECT sum(i.energy_kcal) AS energy_kcal, sum(i.protein_g) AS protein_g, sum(i.carbohydrate_g) AS carbohydrate_g,
            sum(i.fat_g) AS fat_g, sum(i.fiber_g) AS fiber_g, count(i.id)::int AS item_count,
            count(i.id) FILTER (WHERE i.energy_kcal IS NULL)::int AS unknown_energy_items
       FROM meal_entries m JOIN meal_entry_items i ON i.meal_entry_id = m.id AND i.status = 'active'
      WHERE m.user_id = $1 AND m.logged_date = $2 AND m.status = 'active'`,
    [tx.userId, date],
  );
  return rows[0]!;
}

/** Daily energy series for TDEE/adaptive estimation (only days with at least one active item). */
export async function dailyEnergySeries(tx: UserTx, from: string, to: string): Promise<{ logged_date: string; energy_kcal: string | null; completeness_status: string | null }[]> {
  const { rows } = await tx.query<{ logged_date: string; energy_kcal: string | null; completeness_status: string | null }>(
    `SELECT m.logged_date, sum(i.energy_kcal) AS energy_kcal, d.completeness_status
       FROM meal_entries m
       JOIN meal_entry_items i ON i.meal_entry_id = m.id AND i.status = 'active'
       LEFT JOIN diary_days d ON d.user_id = m.user_id AND d.logged_date = m.logged_date
      WHERE m.user_id = $1 AND m.status = 'active' AND m.logged_date BETWEEN $2 AND $3
      GROUP BY m.logged_date, d.completeness_status ORDER BY m.logged_date`,
    [tx.userId, from, to],
  );
  return rows;
}

export interface MealInsert {
  loggedDate: string;
  loggedAt: Date | string;
  userTimezone: string;
  mealSlot: MealEntryRow['meal_slot'];
  sourceChannel: MealEntryRow['source_channel'];
  title?: string | null;
  notes?: string | null;
  clientMutationId?: string | null;
  agentRunId?: string | null;
  repeatOfMealEntryId?: string | null;
}

export interface MealItemInsert {
  position: number;
  itemKind: 'food' | 'recipe';
  foodId: string | null;
  recipeId?: string | null;
  grams: number | string;
  quantityOriginal: number | string;
  unitOriginal: string;
  portionId?: string | null;
  preparationState: string;
  resolutionMethod: string;
  resolutionConfidence?: number | null;
  nutrientSnapshot: Record<string, unknown>;
  snapshotFoodNutrientId?: string | null;
  energyKcal: number | string | null;
  proteinG: number | string | null;
  carbohydrateG: number | string | null;
  fatG: number | string | null;
  fiberG: number | string | null;
}

export async function insertMeal(tx: UserTx, m: MealInsert): Promise<MealEntryRow> {
  const { rows } = await tx.query<MealEntryRow>(
    `INSERT INTO meal_entries (user_id, logged_date, logged_at, user_timezone, meal_slot, title, notes, source_channel,
       client_mutation_id, agent_run_id, repeat_of_meal_entry_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [
      tx.userId, m.loggedDate, m.loggedAt, m.userTimezone, m.mealSlot, m.title ?? null, m.notes ?? null, m.sourceChannel,
      m.clientMutationId ?? null, m.agentRunId ?? null, m.repeatOfMealEntryId ?? null,
    ],
  );
  return rows[0]!;
}

export async function insertMealItems(tx: UserTx, mealId: string, revision: number, items: readonly MealItemInsert[]): Promise<MealEntryItemRow[]> {
  const out: MealEntryItemRow[] = [];
  for (const it of items) {
    const { rows } = await tx.query<MealEntryItemRow>(
      `INSERT INTO meal_entry_items (user_id, meal_entry_id, position, item_kind, food_id, recipe_id, grams, quantity_original,
         unit_original, portion_id, preparation_state, resolution_method, resolution_confidence, nutrient_snapshot_json,
         snapshot_food_nutrient_id, energy_kcal, protein_g, carbohydrate_g, fat_g, fiber_g, created_by_revision, updated_by_revision)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,$20,$21,$21) RETURNING *`,
      [
        tx.userId, mealId, it.position, it.itemKind, it.foodId, it.recipeId ?? null, it.grams, it.quantityOriginal, it.unitOriginal,
        it.portionId ?? null, it.preparationState, it.resolutionMethod, it.resolutionConfidence ?? null,
        JSON.stringify(it.nutrientSnapshot), it.snapshotFoodNutrientId ?? null, it.energyKcal, it.proteinG, it.carbohydrateG,
        it.fatG, it.fiberG, revision,
      ],
    );
    out.push(rows[0]!);
  }
  return out;
}

export async function removeMealItem(tx: UserTx, itemId: string, revision: number): Promise<boolean> {
  const res = await tx.query(
    `UPDATE meal_entry_items SET status = 'removed', removed_at = now(), updated_by_revision = $3
      WHERE id = $1 AND user_id = $2 AND status = 'active'`,
    [itemId, tx.userId, revision],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Quantity change keeps the frozen per-100 g snapshot and rescales the stored totals (snapshot guard allows this). */
export async function rescaleMealItem(
  tx: UserTx,
  itemId: string,
  revision: number,
  change: { grams: number | string; quantityOriginal: number | string; unitOriginal: string; portionId?: string | null; totals: Pick<MealItemInsert, 'energyKcal' | 'proteinG' | 'carbohydrateG' | 'fatG' | 'fiberG'> },
): Promise<MealEntryItemRow | null> {
  const { rows } = await tx.query<MealEntryItemRow>(
    `UPDATE meal_entry_items SET grams = $3, quantity_original = $4, unit_original = $5, portion_id = $6,
       energy_kcal = $7, protein_g = $8, carbohydrate_g = $9, fat_g = $10, fiber_g = $11, updated_by_revision = $12
     WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING *`,
    [
      itemId, tx.userId, change.grams, change.quantityOriginal, change.unitOriginal, change.portionId ?? null,
      change.totals.energyKcal, change.totals.proteinG, change.totals.carbohydrateG, change.totals.fatG, change.totals.fiberG, revision,
    ],
  );
  return rows[0] ?? null;
}

export async function updateMealHeader(
  tx: UserTx,
  mealId: string,
  patch: { revision: number; mealSlot?: string; loggedDate?: string; loggedAt?: Date | string; title?: string | null; notes?: string | null; deleted?: boolean },
): Promise<MealEntryRow | null> {
  const { rows } = await tx.query<MealEntryRow>(
    `UPDATE meal_entries SET current_revision_number = $3,
       meal_slot = coalesce($4, meal_slot), logged_date = coalesce($5::date, logged_date), logged_at = coalesce($6::timestamptz, logged_at),
       title = CASE WHEN $7::boolean THEN $8 ELSE title END, notes = CASE WHEN $9::boolean THEN $10 ELSE notes END,
       status = CASE WHEN $11::boolean IS NULL THEN status WHEN $11 THEN 'deleted' ELSE 'active' END,
       deleted_at = CASE WHEN $11::boolean IS NULL THEN deleted_at WHEN $11 THEN now() ELSE NULL END
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [
      mealId, tx.userId, patch.revision, patch.mealSlot ?? null, patch.loggedDate ?? null, patch.loggedAt ?? null,
      patch.title !== undefined, patch.title ?? null, patch.notes !== undefined, patch.notes ?? null, patch.deleted ?? null,
    ],
  );
  return rows[0] ?? null;
}

export interface RevisionInsert {
  mealEntryId: string;
  revisionNumber: number;
  operation: MealEntryRevisionRow['operation'];
  beforeSnapshot: unknown | null;
  afterSnapshot: unknown;
  diff?: unknown[];
  reason?: string | null;
  sourceChannel: MealEntryRevisionRow['source_channel'];
  actorType: MealEntryRevisionRow['actor_type'];
  undoOfRevisionNumber?: number | null;
  idempotencyKey?: string | null;
  agentRunId?: string | null;
  toolInvocationId?: string | null;
  mcpClientId?: string | null;
}

export async function appendMealRevision(tx: UserTx, r: RevisionInsert): Promise<MealEntryRevisionRow> {
  const { rows } = await tx.query<MealEntryRevisionRow>(
    `INSERT INTO meal_entry_revisions (user_id, meal_entry_id, revision_number, operation, before_snapshot, after_snapshot, diff_json,
       reason, source_channel, actor_type, undo_of_revision_number, idempotency_key, agent_run_id, tool_invocation_id, mcp_client_id)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [
      tx.userId, r.mealEntryId, r.revisionNumber, r.operation, r.beforeSnapshot === null ? null : JSON.stringify(r.beforeSnapshot),
      JSON.stringify(r.afterSnapshot), JSON.stringify(r.diff ?? []), r.reason ?? null, r.sourceChannel, r.actorType,
      r.undoOfRevisionNumber ?? null, r.idempotencyKey ?? null, r.agentRunId ?? null, r.toolInvocationId ?? null, r.mcpClientId ?? null,
    ],
  );
  return rows[0]!;
}

export async function listMealRevisions(tx: UserTx, mealId: string): Promise<MealEntryRevisionRow[]> {
  const { rows } = await tx.query<MealEntryRevisionRow>(
    'SELECT * FROM meal_entry_revisions WHERE meal_entry_id = $1 AND user_id = $2 ORDER BY revision_number',
    [mealId, tx.userId],
  );
  return rows;
}

// ─────────────────────────────────────────── diary days

export async function listDiaryDays(tx: UserTx, from: string, to: string): Promise<DiaryDayRow[]> {
  const { rows } = await tx.query<DiaryDayRow>(
    'SELECT * FROM diary_days WHERE user_id = $1 AND logged_date BETWEEN $2 AND $3 ORDER BY logged_date',
    [tx.userId, from, to],
  );
  return rows;
}

export async function upsertDiaryDay(
  tx: UserTx,
  d: { loggedDate: string; status: DiaryDayRow['completeness_status']; coverage?: number | null; source: DiaryDayRow['source']; notes?: string | null },
): Promise<DiaryDayRow> {
  const { rows } = await tx.query<DiaryDayRow>(
    `INSERT INTO diary_days (user_id, logged_date, completeness_status, diary_coverage, source, notes) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (user_id, logged_date) DO UPDATE SET
       completeness_status = CASE WHEN diary_days.source = 'user' AND EXCLUDED.source = 'system' THEN diary_days.completeness_status
                                  ELSE EXCLUDED.completeness_status END,
       diary_coverage = EXCLUDED.diary_coverage,
       source = CASE WHEN diary_days.source = 'user' THEN 'user' ELSE EXCLUDED.source END,
       notes = coalesce(EXCLUDED.notes, diary_days.notes)
     RETURNING *`,
    [tx.userId, d.loggedDate, d.status, d.coverage ?? null, d.source, d.notes ?? null],
  );
  return rows[0]!;
}
