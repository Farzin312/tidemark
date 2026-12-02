/**
 * Food search precision against the seeded catalogue + transactional / idempotent meal writes (PostgreSQL).
 * Runs in a throwaway database; external catalogues are disabled so the suite stays offline and deterministic.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createPool, resolveDatabaseUrl, runMigrations, seedCatalog, type Pool } from '@cadence/db';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CadenceApi, createAppContainer, type AppContainer } from '../index';
import { userCtx } from '../core';
import { loadFoods, loadPortions } from '../services/food-core';
import { resolveFoodText } from '../services/foods';
import { createMealFromPrepared, prepareFromFood, prepareSpecs, reviseMeal } from '../services/nutrition';

const now = new Date('2026-12-01T17:00:00.000Z');
const today = '2026-12-01';
const database = `cadence_food_tx_test_${process.pid}`;
let control: pg.Client;
let pool: Pool;
let app: AppContainer;
let api: CadenceApi;

beforeAll(async () => {
  const base = resolveDatabaseUrl();
  control = new pg.Client({ connectionString: base });
  await control.connect();
  await control.query(`CREATE DATABASE ${database}`);
  const testUrl = new URL(base);
  testUrl.pathname = database;
  pool = createPool({ connectionString: testUrl.toString(), max: 8 });
  await runMigrations(pool);
  await seedCatalog(pool);
  app = createAppContainer({
    pool, now: () => now, enforceRls: false,
    config: {
      appEnv: 'development', nodeEnv: 'test', mode: 'single_user', databaseUrl: testUrl.toString(),
      publicUrl: 'http://localhost:3000', masterKeyB64: randomBytes(32).toString('base64'),
      sessionSecret: randomBytes(32).toString('base64'), offEnabled: false, usdaApiKey: undefined,
    },
  });
  api = new CadenceApi(app);
}, 60_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  if (control) {
    await control.query(`DROP DATABASE IF EXISTS ${database}`);
    await control.end();
  }
});

async function account() {
  const { rows } = await pool.query<{ id: string }>('INSERT INTO users (email, role) VALUES ($1, $2) RETURNING id', [`${randomUUID()}@example.test`, 'member']);
  const user = rows[0]!.id;
  await pool.query("INSERT INTO profiles (user_id, timezone) VALUES ($1, 'America/New_York')", [user]);
  return user;
}

async function catalogId(name: string) {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM foods WHERE name = $1 AND user_id IS NULL LIMIT 1', [name]);
  return rows[0]!.id;
}

async function counts(user: string) {
  const { rows } = await pool.query<{ entries: number; items: number; revisions: number; keys: number }>(
    `SELECT (SELECT count(*)::int FROM meal_entries WHERE user_id = $1) AS entries,
            (SELECT count(*)::int FROM meal_entry_items WHERE user_id = $1) AS items,
            (SELECT count(*)::int FROM meal_entry_revisions WHERE user_id = $1) AS revisions,
            (SELECT count(*)::int FROM sync_idempotency_keys WHERE user_id = $1) AS keys`,
    [user],
  );
  return rows[0]!;
}

const key = () => `k${randomUUID().replace(/-/g, '')}`;
const DARK_CHOCOLATE = 'Chocolate, dark, 70-85% cacao solids';
const TUNA = 'Fish, tuna, light, canned in water, drained solids';
const GREEK = 'Yogurt, Greek, plain, nonfat';
const CHICKEN = 'Chicken, broiler, breast, meat only, roasted';

describe('food search precision (seeded catalogue)', () => {
  it('never substitutes dark chocolate for chocolate mini croissants and leaves the item unresolved', async () => {
    const user = await account();
    const query = 'Stop & Shop chocolate mini croissants';
    const search = await api.searchFoods(user, { q: query });
    expect(search.results.map((r) => r.name)).not.toContain(DARK_CHOCOLATE);
    expect(search.match_quality).toBe('unresolved');
    expect(await app.db.withUserTransaction(user, (tx) => resolveFoodText(tx, query))).toBeNull();
    const prepared = await app.db.withUserTransaction(user, (tx) => prepareSpecs(tx, [{ text: query, quantity: 1, unit: 'serving' }]));
    expect(prepared).toMatchObject({ items: [], unresolved: [{ reason: 'unresolved', match_quality: 'unresolved', missing_brand_or_product: true, candidates: [] }] });
    await expect(api.createMeal(user, { meal_slot: 'breakfast', items: [{ text: query, quantity: 1, unit: 'serving' }] })).rejects.toMatchObject({ status: 422 });
    expect(await counts(user)).toEqual({ entries: 0, items: 0, revisions: 0, keys: 0 });
    // No custom food was auto-created for the missing product.
    expect((await pool.query('SELECT 1 FROM foods WHERE user_id = $1', [user])).rowCount).toBe(0);
  });

  it('flags the matching custom food as a generic fallback when the retailer is missing, still without dark chocolate', async () => {
    const user = await account();
    const croissants = await api.createFood(user, { name: 'Chocolate Mini Croissants', per_100g: { energy_kcal: 420 }, is_estimated: true });
    const query = 'Stop & Shop chocolate mini croissants';
    const search = await api.searchFoods(user, { q: query });
    expect(search.results.map((r) => r.name)).toEqual(['Chocolate Mini Croissants']);
    expect(search.matches).toEqual([expect.objectContaining({ food_id: croissants.id, match_quality: 'generic_fallback', missing_brand_or_product: true })]);
    expect(search.results[0]!.match.score).toBeLessThan(0.5);
    expect(await api.searchFoods(user, { q: 'chocolate mini croissants' })).toMatchObject({
      match_quality: 'exact', matches: [{ food_id: croissants.id, match_quality: 'exact', missing_brand_or_product: false }],
    });
    expect(await api.searchFoods(user, { q: 'mini croissants' })).toMatchObject({
      match_quality: 'strong', matches: [{ food_id: croissants.id, match_quality: 'strong' }],
    });
    const resolved = await app.db.withUserTransaction(user, (tx) => resolveFoodText(tx, query));
    expect(resolved).toMatchObject({ ambiguous: true, matchQuality: 'generic_fallback', missingBrandOrProduct: true });
  });

  it('never substitutes light tuna for Light + Fit yogurt; the generic Greek yogurt is an explicit fallback', async () => {
    const user = await account();
    const query = 'Dannon Light + Fit Greek yogurt';
    const search = await api.searchFoods(user, { q: query });
    expect(search.results.map((r) => r.name)).not.toContain(TUNA);
    const greek = search.results.find((r) => r.name === GREEK)!;
    expect(greek.match.score).toBeLessThanOrEqual(0.44);
    expect(search.matches).toContainEqual(expect.objectContaining({
      food_id: greek.food_id, match_quality: 'generic_fallback', missing_brand_or_product: true, substitute_reason: expect.stringContaining('dannon light fit'),
    }));
    expect(search.match_quality).toBe('generic_fallback');
    // Hits stay contract-shaped (strict tool schema): match metadata lives beside them.
    expect(Object.keys(greek)).not.toContain('match_quality');

    const light = await api.searchFoods(user, { q: 'Light + Fit' });
    expect(light.results.map((r) => r.name)).not.toContain(TUNA);
    expect(light.match_quality).toBe('unresolved');

    const prepared = await app.db.withUserTransaction(user, (tx) => prepareSpecs(tx, [{ text: query, quantity: 1, unit: 'serving' }]));
    expect(prepared.items).toEqual([]);
    expect(prepared.unresolved).toEqual([expect.objectContaining({
      reason: 'ambiguous', match_quality: 'generic_fallback', missing_brand_or_product: true,
      candidates: [expect.objectContaining({ name: GREEK, match_quality: 'generic_fallback', missing_brand_or_product: true })],
    })]);
  });

  it('resolves exact and strong matches automatically', async () => {
    const user = await account();
    const greek = await app.db.withUserTransaction(user, (tx) => resolveFoodText(tx, 'greek yogurt'));
    expect(greek).toMatchObject({ ambiguous: false, matchQuality: 'strong', food: { name: GREEK } });
    const product = await api.createFood(user, { name: 'Light + Fit Greek Yogurt', brand: 'Dannon', per_100g: { energy_kcal: 53, protein_g: 9.4 } });
    const exact = await api.searchFoods(user, { q: 'Dannon Light + Fit Greek yogurt 12g protein' });
    expect(exact.results[0]).toMatchObject({ food_id: product.id });
    expect(exact.matches?.[0]).toMatchObject({ match_quality: 'exact', missing_brand_or_product: false });
    expect(exact.results.map((r) => r.name)).not.toContain(TUNA);
    await api.upsertFoodAlias(user, { alias: 'my weekday yogurt', food_id: product.id });
    const alias = await api.searchFoods(user, { q: 'my weekday yogurt 150 kcal, 12 g protein' });
    expect(alias.results[0]).toMatchObject({ food_id: product.id, match: { method: 'alias' } });
    expect(alias.matches?.[0]).toMatchObject({ match_quality: 'exact' });
    const prepared = await app.db.withUserTransaction(user, (tx) => prepareSpecs(tx, [{ text: 'Dannon Light + Fit Greek yogurt', quantity: 150, unit: 'g' }]));
    expect(prepared).toMatchObject({ unresolved: [], items: [{ foodId: product.id, grams: 150, matchQuality: 'exact', missingBrandOrProduct: false }] });
  });

  it('finds accented custom foods from accented and unaccented queries', async () => {
    const user = await account();
    const cafe = await api.createFood(user, { name: 'Café au lait', per_100g: { energy_kcal: 40 } });
    const brulee = await api.createFood(user, { name: 'Crème brûlée', per_100g: { energy_kcal: 290 } });
    for (const q of ['café au lait', 'cafe au lait', 'CAFÉ AU LAIT']) {
      const res = await api.searchFoods(user, { q });
      expect(res.results[0]).toMatchObject({ food_id: cafe.id });
      expect(res.matches?.[0]?.match_quality).toBe('exact');
    }
    expect((await api.searchFoods(user, { q: 'creme brulee' })).results[0]).toMatchObject({ food_id: brulee.id });
    expect((await api.searchFoods(user, { q: 'crème brûlée' })).results[0]).toMatchObject({ food_id: brulee.id });
  });
});

describe('honest previews', () => {
  it('reports partial / unavailable coverage for previews with unresolved items', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const preview = await api.bulkMeals(user, {
      mode: 'items', dry_run: true,
      entries: [
        { logged_date: today, meal_slot: 'lunch', items: [{ food_id: chicken, quantity: 100, unit: 'g' }, { text: 'Stop & Shop chocolate mini croissants', quantity: 1, unit: 'serving' }] },
      ],
    });
    expect(preview.unresolved).toEqual([expect.objectContaining({ entry_index: 0, item_index: 1, match_quality: 'unresolved' })]);
    expect(preview.totals.energy_kcal).toBeGreaterThan(0);
    expect(preview.totals.coverage?.energy_kcal).toMatchObject({ completeness_status: 'partial', unknown_count: 1 });
    expect(preview.warnings.map((w) => w.code)).toContain('NUTRIENT_DATA_INCOMPLETE');

    const empty = await api.bulkMeals(user, {
      mode: 'items', dry_run: true,
      entries: [{ logged_date: today, meal_slot: 'lunch', items: [{ text: 'Light + Fit', quantity: 1, unit: 'serving' }] }],
    });
    expect(empty.entries).toEqual([]);
    expect(empty.totals.coverage?.energy_kcal?.completeness_status).toBe('unavailable');
    expect(Object.values(empty.totals.coverage ?? {}).some((c) => c.completeness_status === 'complete')).toBe(false);
    expect(await counts(user)).toEqual({ entries: 0, items: 0, revisions: 0, keys: 0 });
  });
});

describe('transactional meal writes', () => {
  it('rolls back every partial row when an item insert fails mid-create, even if the caller catches', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    await app.db.withUserTransaction(user, async (tx) => {
      const food = (await loadFoods(tx, [chicken])).get(chicken)!;
      const portions = (await loadPortions(tx, [chicken])).get(chicken) ?? [];
      const good = prepareFromFood(food, portions, 100, 'g', 'manual_pick', null);
      const bad = { ...prepareFromFood(food, portions, 50, 'g', 'manual_pick', null), foodId: randomUUID() };
      const when = { loggedDate: today, loggedAt: now, slot: 'lunch' as const };
      const profile = { timezone: 'America/New_York' } as Parameters<typeof createMealFromPrepared>[2];
      await expect(createMealFromPrepared(tx, userCtx(user), profile, now, when, [good, bad])).rejects.toThrow();
      // The transaction is still usable and holds no orphaned entry/item/revision rows.
      const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM meal_entries WHERE user_id = $1', [user]);
      expect(rows[0]!.n).toBe(0);
    });
    expect(await counts(user)).toEqual({ entries: 0, items: 0, revisions: 0, keys: 0 });
  });

  it('rolls back an invalid revision atomically (items, revision row and entry stay at revision 1)', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const created = await api.createMeal(user, { logged_date: today, meal_slot: 'dinner', items: [{ food_id: chicken, quantity: 120, unit: 'g' }] });
    const itemId = created.entry.items[0]!.id;
    await app.db.withUserTransaction(user, async (tx) => {
      await expect(reviseMeal(tx, userCtx(user), now, created.entry.id, { expected_revision: 1, changes: [{ op: 'remove_item', item_id: itemId }] }))
        .rejects.toMatchObject({ status: 422 });
      const { rows } = await tx.query<{ status: string }>('SELECT status FROM meal_entry_items WHERE id = $1', [itemId]);
      expect(rows[0]!.status).toBe('active');
    });
    expect(await counts(user)).toMatchObject({ entries: 1, items: 1, revisions: 1 });
    const { rows } = await pool.query<{ current_revision_number: number }>('SELECT current_revision_number FROM meal_entries WHERE id = $1', [created.entry.id]);
    expect(rows[0]!.current_revision_number).toBe(1);
  });

  it('commits nothing when any required item is unresolved', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const k = key();
    await expect(api.createMeal(user, {
      logged_date: today, meal_slot: 'lunch',
      items: [{ food_id: chicken, quantity: 100, unit: 'g' }, { text: 'Dannon Light + Fit Greek yogurt', quantity: 1, unit: 'serving' }],
    }, k)).rejects.toMatchObject({ status: 422 });
    // Nothing persisted — not even the idempotency claim — so the same key can be retried once resolved.
    expect(await counts(user)).toEqual({ entries: 0, items: 0, revisions: 0, keys: 0 });
    const greek = await catalogId(GREEK);
    const ok = await api.createMeal(user, {
      logged_date: today, meal_slot: 'lunch',
      items: [{ food_id: chicken, quantity: 100, unit: 'g' }, { food_id: greek, quantity: 170, unit: 'g' }],
    }, k);
    expect(ok.entry.items).toHaveLength(2);
    expect(await counts(user)).toEqual({ entries: 1, items: 2, revisions: 1, keys: 1 });
  });
});

describe('idempotent meal writes', () => {
  it('replays a keyed create instead of logging twice, and rejects key reuse with a different body', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const body = { logged_date: today, meal_slot: 'lunch', items: [{ food_id: chicken, quantity: 150, unit: 'g' }] };
    const k = key();
    const first = await api.createMeal(user, body, k);
    const second = await api.createMeal(user, body, k);
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.entry.totals).toEqual(first.entry.totals);
    expect(await counts(user)).toEqual({ entries: 1, items: 1, revisions: 1, keys: 1 });
    await expect(api.createMeal(user, { ...body, items: [{ food_id: chicken, quantity: 200, unit: 'g' }] }, k))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', status: 422 });
    const { rows } = await pool.query<{ idempotency_key: string }>('SELECT idempotency_key FROM meal_entry_revisions WHERE meal_entry_id = $1', [first.entry.id]);
    expect(rows).toEqual([{ idempotency_key: k }]);
  });

  it('serialises concurrent keyed creates into exactly one meal', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const body = { logged_date: today, meal_slot: 'snack', items: [{ food_id: chicken, quantity: 90, unit: 'g' }] };
    const k = key();
    const results = await Promise.all(Array.from({ length: 5 }, () => api.createMeal(user, body, k)));
    expect(new Set(results.map((r) => r.entry.id)).size).toBe(1);
    expect(await counts(user)).toEqual({ entries: 1, items: 1, revisions: 1, keys: 1 });
  });

  it('replays a keyed revision (no REVISION_CONFLICT, no second revision) including under concurrency', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const created = await api.createMeal(user, { logged_date: today, meal_slot: 'dinner', items: [{ food_id: chicken, quantity: 100, unit: 'g' }] });
    const patch = { expected_revision: 1, changes: [{ op: 'set_quantity', item_id: created.entry.items[0]!.id, quantity: 200, unit: 'g' }] };
    const k = key();
    const results = await Promise.all(Array.from({ length: 4 }, () => api.reviseMeal(user, created.entry.id, patch, k)));
    expect(results.map((r) => r.revision_number)).toEqual([2, 2, 2, 2]);
    const again = await api.reviseMeal(user, created.entry.id, patch, k);
    expect(again.revision_number).toBe(2);
    expect(await counts(user)).toMatchObject({ entries: 1, revisions: 2, keys: 1 });
    const day = await api.nutritionDay(user, { date: today });
    expect(day.entries[0]!.items).toEqual([expect.objectContaining({ grams: 200 })]);
  });

  it('keeps unkeyed concurrent revisions honest: exactly one wins, the rest conflict', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const created = await api.createMeal(user, { logged_date: today, meal_slot: 'dinner', items: [{ food_id: chicken, quantity: 100, unit: 'g' }] });
    const patch = { expected_revision: 1, changes: [{ op: 'set_quantity', item_id: created.entry.items[0]!.id, quantity: 150, unit: 'g' }] };
    const settled = await Promise.allSettled(Array.from({ length: 3 }, () => api.reviseMeal(user, created.entry.id, patch)));
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((s) => s.status === 'rejected').map((s) => (s as PromiseRejectedResult).reason.code)).toEqual(['REVISION_CONFLICT', 'REVISION_CONFLICT']);
    expect(await counts(user)).toMatchObject({ revisions: 2 });
  });

  it('makes keyed bulk batches all-or-nothing and replayable', async () => {
    const user = await account();
    const chicken = await catalogId(CHICKEN);
    const greek = await catalogId(GREEK);
    const batch = {
      mode: 'items', entries: [
        { logged_date: today, meal_slot: 'breakfast', items: [{ food_id: greek, quantity: 170, unit: 'g' }] },
        { logged_date: today, meal_slot: 'lunch', items: [{ food_id: chicken, quantity: 120, unit: 'g' }] },
      ],
    };
    const k = key();
    const first = await api.bulkMeals(user, batch, k);
    const second = await api.bulkMeals(user, batch, k);
    expect(second.entries.map((e) => e.id)).toEqual(first.entries.map((e) => e.id));
    expect(await counts(user)).toEqual({ entries: 2, items: 2, revisions: 2, keys: 1 });
  });
});

describe('external import and personal history ranking', () => {
  it('imports a chosen USDA catalogue food idempotently (cached by FDC id) and audits it', async () => {
    const user = await account();
    const { rows } = await pool.query<{ food_id: string; external_id: string }>(
      `SELECT s.food_id, s.external_id FROM food_sources s JOIN foods f ON f.id = s.food_id
        WHERE s.source_type LIKE 'usda_%' AND f.name = $1 LIMIT 1`, [CHICKEN],
    );
    const seeded = rows[0]!;
    const before = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM foods');
    const imported = await api.importExternalFood(user, { source: 'usda', external_id: seeded.external_id });
    expect(imported).toMatchObject({ id: seeded.food_id, name: CHICKEN });
    expect((await api.importExternalFood(user, { source: 'usda', external_id: seeded.external_id })).id).toBe(seeded.food_id);
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM foods')).rows[0]!.n).toBe(before.rows[0]!.n);
    const audit = await pool.query<{ action: string; entity_id: string }>(
      "SELECT action, entity_id FROM audit_events WHERE user_id = $1 AND action = 'food.imported'", [user],
    );
    expect(audit.rows).toEqual([
      { action: 'food.imported', entity_id: seeded.food_id },
      { action: 'food.imported', entity_id: seeded.food_id },
    ]);
    // Uncached ids need a configured source (offline instance here); malformed input is rejected.
    await expect(api.importExternalFood(user, { source: 'usda', external_id: '999999999' })).rejects.toMatchObject({ status: 422 });
    await expect(api.importExternalFood(user, { source: 'open_food_facts', external_id: '0000000000000' })).rejects.toMatchObject({ status: 422 });
    await expect(Promise.resolve().then(() => api.importExternalFood(user, { source: 'myfitnesspal', external_id: '1' }))).rejects.toMatchObject({ status: 400 });
  });

  it('boosts the food the user actually logs, attaches usual grams, and ignores deleted history', async () => {
    const user = await account();
    const alpha = await api.createFood(user, { name: 'Fixture skyr alpha', preparation_state: 'as_packaged', per_100g: { energy_kcal: 60, protein_g: 11 } });
    const beta = await api.createFood(user, { name: 'Fixture skyr betaa', preparation_state: 'as_packaged', per_100g: { energy_kcal: 62, protein_g: 11 } });
    const baseline = await api.searchFoods(user, { q: 'fixture skyr' });
    const ids = baseline.results.map((r) => r.food_id);
    expect(ids).toEqual(expect.arrayContaining([alpha.id, beta.id]));
    expect(baseline.results.find((r) => r.food_id === beta.id)).not.toHaveProperty('history');
    // Without history the tie falls to the stable id order; log the *other* one so the boost must reorder.
    const later = ids.indexOf(alpha.id) < ids.indexOf(beta.id) ? beta : alpha;
    for (const [i, grams] of [150, 200, 200].entries()) {
      await api.createMeal(user, { logged_date: today, meal_slot: 'breakfast', items: [{ food_id: later.id, quantity: grams, unit: 'g' }] }, `hist-${i}-${randomUUID()}`);
    }
    const deleted = await api.createMeal(user, { logged_date: today, meal_slot: 'snack', items: [{ food_id: later === alpha ? beta.id : alpha.id, quantity: 100, unit: 'g' }] });
    await api.deleteMeal(user, deleted.entry.id, { expected_revision: String(deleted.entry.revision_number) });

    const boosted = await api.searchFoods(user, { q: 'fixture skyr', meal_slot: 'breakfast' });
    expect(boosted.results[0]).toMatchObject({ food_id: later.id, history: { use_count: 3, last_grams: 200, typical_grams: 200 } });
    const other = boosted.results.find((r) => r.food_id !== later.id && (r.food_id === alpha.id || r.food_id === beta.id));
    expect(other).not.toHaveProperty('history');
    expect(boosted.results[0]!.match.score).toBeGreaterThan(other!.match.score);
    // Typos still find it, and recent foods carry the same history metadata.
    expect((await api.searchFoods(user, { q: 'fixtur skyr' })).results.map((r) => r.food_id)).toContain(later.id);
    expect((await api.recentFoods(user, { meal_slot: 'breakfast' })).results[0]).toMatchObject({ food_id: later.id, history: { use_count: 3 } });
  });
});
