/**
 * Live-PostgreSQL schema tests. Creates a throwaway database (cadence_schema_test_<pid>), applies every migration,
 * seeds it, asserts the invariants, then drops it. Requires DATABASE_URL (root .env) with CREATEDB privilege.
 *
 *   npx vitest run packages/db/src/__tests__/schema.db.spec.ts
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, resolveDatabaseUrl, type Pool } from '../client';
import { listMigrationFiles, runMigrations } from '../migrate';
import { ScopedDb } from '../scoped-db';
import { seedCounts, seedDatabase, seedUuid, type SeedResult } from '../seed';
import * as rateLimitRepo from '../repos/rate-limit';

const EXPECTED_TABLES = [
  'agent_runs', 'audit_events', 'body_measurements', 'cardio_activities', 'consent_records', 'diary_days', 'exercise_sets',
  'exercise_variants', 'exercises', 'food_nutrients', 'food_portions', 'food_sources', 'foods', 'goals', 'meal_entries',
  'meal_entry_items', 'meal_entry_revisions', 'mcp_oauth_clients', 'mcp_tokens', 'model_connections', 'notifications',
  'preferences', 'profiles', 'recipe_ingredients', 'recipes', 'sync_idempotency_keys', 'tool_invocations', 'user_food_aliases',
  'user_invitations', 'users', 'workout_sessions', 'workout_template_days', 'workout_templates',
];

const baseUrl = resolveDatabaseUrl();
const testDbName = `cadence_schema_test_${process.pid}`;
const testUrl = (() => {
  const u = new URL(baseUrl);
  u.pathname = `/${testDbName}`;
  return u.toString();
})();

let admin: pg.Client;
let pool: Pool;
let seed: SeedResult;
let userA: string;
let userB: string;

/** Run `sql` inside a rolled-back transaction and return the Postgres error (or null). */
async function pgError(sql: string, params: unknown[] = [], setup?: (c: pg.PoolClient) => Promise<void>): Promise<{ code?: string; constraint?: string; message: string } | null> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (setup) await setup(c);
    await c.query(sql, params);
    return null;
  } catch (err) {
    const e = err as { code?: string; constraint?: string; message: string };
    return { code: e.code, constraint: e.constraint, message: e.message };
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}

async function one<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await pool.query<T>(sql, params);
  if (!rows[0]) throw new Error(`no row for: ${sql}`);
  return rows[0];
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${testDbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${testDbName}`);
  pool = createPool({ connectionString: testUrl, max: 4, applicationName: 'cadence-schema-test' });
  await runMigrations(pool);
  seed = await seedDatabase(pool, { today: '2026-11-30' });
  userA = seed.userId;
  userB = seedUuid('test:user-b');
  await pool.query(`INSERT INTO users (id, email, role) VALUES ($1, 'b@cadence.test', 'member')`, [userB]);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS ${testDbName} WITH (FORCE)`);
    await admin.end();
  }
}, 60_000);

describe('migrations', () => {
  it('creates exactly the 33 domain tables in public', async () => {
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
    );
    expect(rows.map((r) => r.table_name)).toEqual([...EXPECTED_TABLES].sort());
    expect(rows).toHaveLength(33);
  });

  it('is idempotent (re-run applies nothing) and tracks files outside public', async () => {
    const expectedCount = listMigrationFiles().length;
    const res = await runMigrations(pool);
    expect(res.applied).toEqual([]);
    expect(res.skipped).toHaveLength(expectedCount);
    const t = await one<{ n: number }>(`SELECT count(*)::int AS n FROM ops._cadence_migrations`);
    expect(t.n).toBe(expectedCount);
  });

  it('enforces distributed Postgres rate limits in ops.rate_limit_buckets without adding public tables', async () => {
    const baseTime = new Date('2026-11-30T15:00:05.000Z');
    const key = `test:bucket:${process.pid}`;
    const r1 = await rateLimitRepo.consumeRateLimit(pool, { key, limit: 2, windowSeconds: 60, now: baseTime });
    const r2 = await rateLimitRepo.consumeRateLimit(pool, { key, limit: 2, windowSeconds: 60, now: baseTime });
    const r3 = await rateLimitRepo.consumeRateLimit(pool, { key, limit: 2, windowSeconds: 60, now: baseTime });
    expect(r1).toMatchObject({ allowed: true, count: 1, limit: 2, remaining: 1 });
    expect(r2).toMatchObject({ allowed: true, count: 2, limit: 2, remaining: 0 });
    expect(r3).toMatchObject({ allowed: false, count: 3, limit: 2, remaining: 0 });
    expect(r3.retryAfterS).toBeGreaterThanOrEqual(1);
    const pruned = await rateLimitRepo.pruneExpiredRateLimits(pool, new Date(baseTime.getTime() + 120_000));
    expect(pruned).toBeGreaterThanOrEqual(1);
  });

  it('enables RLS on every user-owned and shared table', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity ORDER BY 1`,
    );
    // Only the instance-level OAuth client registry is intentionally not tenant-scoped.
    expect(rows.map((r) => r.relname)).toEqual(['mcp_oauth_clients']);
  });
});

describe('cadence_uuid_v7()', () => {
  it('produces RFC 9562 version-7 UUIDs with the RFC 4122 variant, time-ordered', async () => {
    const { rows } = await pool.query<{ id: string }>(`SELECT cadence_uuid_v7()::text AS id FROM generate_series(1, 50)`);
    for (const { id } of rows) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    const ts = rows.map(({ id }) => parseInt(id.replace(/-/g, '').slice(0, 12), 16));
    for (let i = 1; i < ts.length; i++) expect(ts[i]!).toBeGreaterThanOrEqual(ts[i - 1]!);
    expect(Math.abs(ts[0]! - Date.now())).toBeLessThan(60_000);
    expect(new Set(rows.map((r) => r.id)).size).toBe(50);
  });

  it('is the default for primary keys', async () => {
    const r = await one<{ id: string }>(
      `INSERT INTO preferences (user_id, namespace, key, value_json) VALUES ($1, 'test', 'uuid_default', '1') RETURNING id::text`,
      [userB],
    );
    expect(r.id[14]).toBe('7');
  });
});

describe('append-only tables', () => {
  it('rejects UPDATE and DELETE on consent_records, audit_events and meal_entry_revisions', async () => {
    for (const [table, sql] of [
      ['consent_records', `UPDATE consent_records SET decision = 'revoked' WHERE user_id = $1`],
      ['consent_records', `DELETE FROM consent_records WHERE user_id = $1`],
      ['audit_events', `UPDATE audit_events SET action = 'x.y' WHERE user_id = $1`],
      ['audit_events', `DELETE FROM audit_events WHERE user_id = $1`],
      ['meal_entry_revisions', `UPDATE meal_entry_revisions SET reason = 'tamper' WHERE user_id = $1`],
      ['meal_entry_revisions', `DELETE FROM meal_entry_revisions WHERE user_id = $1`],
    ] as const) {
      const err = await pgError(sql, [userA]);
      expect(err, `${table}: ${sql}`).not.toBeNull();
      expect(err!.message).toMatch(/append-only|not allowed|forbid|immutable/i);
    }
  });

  it('allows account purge only with cadence.allow_purge (cascades append-only rows)', async () => {
    const purgeUser = seedUuid('test:purge-user');
    await pool.query(`INSERT INTO users (id, email, role) VALUES ($1, 'purge@cadence.test', 'member')`, [purgeUser]);
    await pool.query(
      `INSERT INTO consent_records (user_id, consent_type, decision, policy_version, source_channel) VALUES ($1, 'privacy_policy', 'granted', 't', 'ui')`,
      [purgeUser],
    );
    await pool.query(`INSERT INTO audit_events (user_id, actor_type, action) VALUES ($1, 'user', 'account.created')`, [purgeUser]);

    const blocked = await pgError('DELETE FROM users WHERE id = $1', [purgeUser]);
    expect(blocked).not.toBeNull();

    const db = new ScopedDb(pool);
    expect(await db.purgeUser(purgeUser)).toBe(true);
    const left = await one<{ n: number }>(
      `SELECT (SELECT count(*) FROM consent_records WHERE user_id = $1) + (SELECT count(*) FROM audit_events WHERE user_id = $1) AS n`,
      [purgeUser],
    );
    expect(Number(left.n)).toBe(0);
  });
});

describe('meal item nutrient snapshot guard', () => {
  it('blocks rewriting the snapshot unless the resolved food changes; quantity edits are allowed', async () => {
    const item = await one<{ id: string; food_id: string }>(
      `SELECT id, food_id FROM meal_entry_items WHERE user_id = $1 AND item_kind = 'food' ORDER BY id LIMIT 1`,
      [userA],
    );
    const tamper = await pgError(
      `UPDATE meal_entry_items SET nutrient_snapshot_json = nutrient_snapshot_json || '{"per_100g":{"energy_kcal":1}}' WHERE id = $1`,
      [item.id],
    );
    expect(tamper?.message).toMatch(/nutrient_snapshot_json is immutable/);

    expect(await pgError(`UPDATE meal_entry_items SET grams = grams + 10, updated_by_revision = 2 WHERE id = $1`, [item.id])).toBeNull();

    const otherFood = await one<{ id: string }>(`SELECT id FROM foods WHERE user_id IS NULL AND id <> $1 ORDER BY id LIMIT 1`, [item.food_id]);
    expect(
      await pgError(
        `UPDATE meal_entry_items SET food_id = $2, nutrient_snapshot_json = '{"per_100g":{},"source":{},"engine_version":"t"}' WHERE id = $1`,
        [item.id, otherFood.id],
      ),
    ).toBeNull();
  });

  it('requires per_100g, source and engine_version in the snapshot', async () => {
    const meal = await one<{ id: string }>(`SELECT id FROM meal_entries WHERE user_id = $1 LIMIT 1`, [userA]);
    const food = await one<{ id: string }>(`SELECT id FROM foods WHERE user_id IS NULL LIMIT 1`);
    const err = await pgError(
      `INSERT INTO meal_entry_items (user_id, meal_entry_id, position, item_kind, food_id, grams, quantity_original, unit_original,
         preparation_state, resolution_method, nutrient_snapshot_json, created_by_revision, updated_by_revision)
       VALUES ($1, $2, 99, 'food', $3, 100, 100, 'g', 'raw', 'manual_pick', '{"per_100g":{}}', 1, 1)`,
      [userA, meal.id, food.id],
    );
    expect(err?.constraint).toBe('mei_snap_chk');
  });
});

describe('exercise_sets load-mode CHECKs and exact canonical loads', () => {
  let sessionId: string;
  let exerciseId: string;
  beforeAll(async () => {
    sessionId = (await one<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 ORDER BY local_date LIMIT 1`, [userA])).id;
    exerciseId = (await one<{ id: string }>(`SELECT id FROM exercises WHERE slug = 'pull-up' AND user_id IS NULL`)).id;
  });

  const insertSet = (cols: Record<string, unknown>) => {
    const row: Record<string, unknown> = { user_id: userA, session_id: sessionId, exercise_id: exerciseId, block_index: 90, set_index: 0, reps: 5, ...cols };
    const keys = Object.keys(row);
    return pgError(
      `INSERT INTO exercise_sets (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
      keys.map((k) => row[k]),
    );
  };

  it('weighted/assisted bodyweight require a positive added load (es_bwplus_chk)', async () => {
    expect((await insertSet({ load_mode: 'weighted_bodyweight' }))?.constraint).toBe('es_bwplus_chk');
    expect((await insertSet({ load_mode: 'assisted_bodyweight', input_load: 0, input_unit: 'kg', canonical_load_kg: '0' }))?.constraint).toBe('es_bwplus_chk');
  });

  it('bodyweight_only forbids an external load (es_bwonly_chk)', async () => {
    expect((await insertSet({ load_mode: 'bodyweight_only', input_load: 10, input_unit: 'kg', canonical_load_kg: '10' }))?.constraint).toBe('es_bwonly_chk');
  });

  it('external sets with reps need a load (es_external_chk); load/unit/canonical travel together (es_unit_pair_chk)', async () => {
    expect((await insertSet({ load_mode: 'external' }))?.constraint).toBe('es_external_chk');
    expect((await insertSet({ load_mode: 'external', input_load: 20, canonical_load_kg: '20' }))?.constraint).toBe('es_unit_pair_chk');
  });

  it('assisted load cannot exceed the bodyweight reference (es_assist_chk) and RIR is in half steps', async () => {
    expect(
      (await insertSet({ load_mode: 'assisted_bodyweight', input_load: 100, input_unit: 'kg', canonical_load_kg: '100', bodyweight_ref_kg: 80 }))?.constraint,
    ).toBe('es_assist_chk');
    expect((await insertSet({ load_mode: 'bodyweight_only', rir: 1.3 }))?.constraint).toBe('es_rir_chk');
  });

  it('stores canonical_load_kg with 12 decimals exactly (25 lb = 11.33980925 kg)', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query<{ canonical_load_kg: string; scale: number }>(
        `INSERT INTO exercise_sets (user_id, session_id, exercise_id, block_index, set_index, load_mode, input_load, input_unit,
           canonical_load_kg, bodyweight_ref_kg, bodyweight_fraction, effective_load_kg, reps)
         VALUES ($1, $2, $3, 91, 0, 'weighted_bodyweight', 25, 'lb', $4, 80, 1, 91.33980925, 5)
         RETURNING canonical_load_kg::text, scale(canonical_load_kg) AS scale`,
        [userA, sessionId, exerciseId, '11.33980925'],
      );
      expect(rows[0]).toEqual({ canonical_load_kg: '11.339809250000', scale: 12 });
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    const col = await one<{ numeric_precision: number; numeric_scale: number }>(
      `SELECT numeric_precision, numeric_scale FROM information_schema.columns WHERE table_name = 'exercise_sets' AND column_name = 'canonical_load_kg'`,
    );
    expect(col).toEqual({ numeric_precision: 16, numeric_scale: 12 });
  });

  it('seeded lb loads are exact 12-decimal conversions', async () => {
    const { rows } = await pool.query<{ input_load: string; canonical_load_kg: string; exact: boolean }>(
      `SELECT input_load::text, canonical_load_kg::text, canonical_load_kg = round(input_load * 0.45359237, 12) AS exact
         FROM exercise_sets WHERE user_id = $1 AND input_unit = 'lb'`,
      [userA],
    );
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.every((r) => r.exact)).toBe(true);
  });
});

describe('cross-tenant integrity', () => {
  it('composite owner FKs reject child rows pointing at another tenant’s parent', async () => {
    const session = await one<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 LIMIT 1`, [userA]);
    const exercise = await one<{ id: string }>(`SELECT id FROM exercises WHERE slug = 'barbell-bench-press'`);
    const setErr = await pgError(
      `INSERT INTO exercise_sets (user_id, session_id, exercise_id, block_index, set_index, load_mode, input_load, input_unit, canonical_load_kg, reps)
       VALUES ($1, $2, $3, 80, 0, 'external', 100, 'kg', 100, 5)`,
      [userB, session.id, exercise.id],
    );
    expect(setErr?.code).toBe('23503');
    expect(setErr?.constraint).toBe('es_session_owner_fk');

    const meal = await one<{ id: string }>(`SELECT id FROM meal_entries WHERE user_id = $1 LIMIT 1`, [userA]);
    const food = await one<{ id: string }>(`SELECT id FROM foods WHERE user_id IS NULL LIMIT 1`);
    const itemErr = await pgError(
      `INSERT INTO meal_entry_items (user_id, meal_entry_id, position, item_kind, food_id, grams, quantity_original, unit_original,
         preparation_state, resolution_method, nutrient_snapshot_json, created_by_revision, updated_by_revision)
       VALUES ($1, $2, 50, 'food', $3, 100, 100, 'g', 'raw', 'manual_pick', '{"per_100g":{},"source":{},"engine_version":"t"}', 1, 1)`,
      [userB, meal.id, food.id],
    );
    expect(itemErr?.code).toBe('23503');
    expect(itemErr?.constraint).toBe('mei_entry_owner_fk');

    const recipe = await one<{ id: string }>(`SELECT id FROM recipes WHERE user_id = $1 LIMIT 1`, [userA]);
    const ingErr = await pgError(
      `INSERT INTO recipe_ingredients (recipe_id, user_id, position, food_id, grams, quantity_original, unit_original, preparation_state)
       VALUES ($1, $2, 50, $3, 10, 10, 'g', 'raw')`,
      [recipe.id, userB, food.id],
    );
    expect(ingErr?.code).toBe('23503');
    expect(ingErr?.constraint).toBe('ri_recipe_owner_fk');
  });

  it('visibility triggers reject referencing another tenant’s private food', async () => {
    const privateFood = await one<{ id: string }>(`SELECT id FROM foods WHERE user_id = $1 AND kind = 'user_custom' LIMIT 1`, [userA]);
    const err = await pgError(
      `INSERT INTO user_food_aliases (user_id, alias_text, alias_normalized, food_id, origin, confirmed_at) VALUES ($1, 'x', 'x', $2, 'manual', now())`,
      [userB, privateFood.id],
    );
    expect(err?.code).toBe('42501');
  });

  it('RLS (cadence_app) isolates tenants and shows nothing without cadence.user_id', async () => {
    const asUser = async (uid: string | null): Promise<{ meals: number; foods: number }> => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        if (uid) await c.query(`SELECT set_config('cadence.user_id', $1, true)`, [uid]);
        await c.query('SET LOCAL ROLE cadence_app');
        const r = await c.query<{ meals: number; foods: number }>(
          `SELECT (SELECT count(*)::int FROM meal_entries) AS meals, (SELECT count(*)::int FROM foods WHERE kind = 'user_custom') AS foods`,
        );
        return r.rows[0]!;
      } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
      }
    };
    expect((await asUser(userA)).meals).toBe(seed.counts.meal_entries);
    expect((await asUser(userA)).foods).toBe(5);
    expect(await asUser(userB)).toEqual({ meals: 0, foods: 0 });
    expect(await asUser(null)).toEqual({ meals: 0, foods: 0 });
  });

  it('ScopedDb sets cadence.user_id transaction-locally', async () => {
    const db = new ScopedDb(pool, { enforceRls: true });
    const inside = await db.withUserTransaction(userA, async (tx) => {
      const { rows } = await tx.query<{ uid: string; meals: number }>(
        `SELECT current_setting('cadence.user_id') AS uid, (SELECT count(*)::int FROM meal_entries) AS meals`,
      );
      return rows[0]!;
    });
    expect(inside).toEqual({ uid: userA, meals: seed.counts.meal_entries });
    const after = await one<{ uid: string | null }>(`SELECT nullif(current_setting('cadence.user_id', true), '') AS uid`);
    expect(after.uid).toBeNull();
    await expect(db.withUserTransaction('not-a-uuid', async () => 1)).rejects.toThrow(TypeError);
  });
});

describe('seed', () => {
  it('meets the demo-data contract', () => {
    const c = seed.counts;
    expect(c.users).toBe(1);
    expect(c.global_foods).toBeGreaterThanOrEqual(50);
    expect(c.cc0_sources).toBe(c.global_foods);
    expect(c.recipes).toBe(2);
    expect(c.aliases).toBe(4);
    expect(c.exercises + c.exercise_variants).toBeGreaterThanOrEqual(45);
    expect(c.workout_templates).toBe(1);
    expect(c.workout_template_days).toBe(6);
    expect(c.completed_sessions).toBe(8);
    expect(c.pr_sets).toBeGreaterThan(0);
    expect(c.cardio_activities).toBe(8);
    expect(c.weigh_ins).toBe(18); // 21 days, 3 skipped
    expect(c.diary_complete).toBe(11);
    expect(c.diary_partial).toBe(3);
    expect(c.active_goals).toBe(4);
    expect(c.proposed_goals).toBe(1);
    expect(c.notifications).toBeGreaterThan(0);
    expect(c.audit_events).toBeGreaterThan(0);
  });

  it('records the recipe yield, aliases, explicit unknowns and the active template position', async () => {
    const chili = await one<{ total_cooked_weight_g: string; raw: string }>(
      `SELECT r.total_cooked_weight_g::text, (SELECT sum(grams)::text FROM recipe_ingredients WHERE recipe_id = r.id) AS raw
         FROM recipes r WHERE r.user_id = $1 AND r.name = 'Turkey Chili'`,
      [userA],
    );
    expect(chili).toEqual({ total_cooked_weight_g: '1148.00', raw: '1400.00' });

    const scoop = await one<{ default_grams: string; name: string }>(
      `SELECT a.default_grams::text, f.name FROM user_food_aliases a JOIN foods f ON f.id = a.food_id WHERE a.user_id = $1 AND a.alias_normalized = 'my scoop'`,
      [userA],
    );
    expect(scoop).toEqual({ default_grams: '31.00', name: 'Whey protein isolate, unflavored' });

    const unknown = await one<{ n: number }>(`SELECT count(*)::int AS n FROM food_nutrients WHERE sugars_g IS NULL OR sodium_mg IS NULL`);
    expect(unknown.n).toBeGreaterThan(0);

    const tpl = await one<{ next_cycle_position: number; cycle_number: number; name: string }>(
      `SELECT t.next_cycle_position, t.cycle_number, d.name FROM workout_templates t
         JOIN workout_template_days d ON d.template_id = t.id AND d.cycle_position = t.next_cycle_position
        WHERE t.user_id = $1 AND t.is_active`,
      [userA],
    );
    expect(tpl).toEqual({ next_cycle_position: 4, cycle_number: 2, name: 'Pull' });

    const label = await one<{ energy_kcal: string; derivation: string }>(
      `SELECT n.energy_kcal::text, n.derivation FROM food_nutrients n JOIN foods f ON f.id = n.food_id WHERE f.name = 'Extra virgin olive oil'`,
    );
    expect(label).toEqual({ energy_kcal: '928.5714', derivation: 'label' });
  });

  it('is idempotent: a second run inserts nothing and leaves counts unchanged', async () => {
    const again = await seedDatabase(pool);
    expect(again.createdUser).toBe(false);
    expect(again.anchorDate).toBe(seed.anchorDate);
    expect(Object.values(again.inserted).reduce((a, b) => a + b, 0)).toBe(0);
    expect(await seedCounts(pool, userA)).toEqual(seed.counts);
  }, 60_000);
});
