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
import { catalogCounts, seedCatalog, seedCounts, seedDatabase, seedUuid, type SeedResult } from '../seed';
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
    // 0012: even the instance-level OAuth client registry has RLS now — no public table is left unprotected.
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});

describe('Supabase Data API hardening (0012)', () => {
  it('enables RLS on mcp_oauth_clients: cadence_app sees 0 rows without a user, and only clients it authorised with one', async () => {
    const rls = await one<{ relrowsecurity: boolean }>(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_oauth_clients'::regclass`);
    expect(rls.relrowsecurity).toBe(true);
    const client = await one<{ id: string }>(
      `INSERT INTO mcp_oauth_clients (client_id, registration_type, client_name, redirect_uris) VALUES ($1, 'dynamic', 'Schema test client', ARRAY['http://127.0.0.1:9/cb']) RETURNING id`,
      [`schema-test-client-${process.pid}-${Date.now()}`],
    );
    await pool.query(
      `INSERT INTO mcp_tokens (user_id, client_id, token_type, token_hash, family_id, scopes, resource, expires_at)
       VALUES ($1, $2, 'access', gen_random_bytes(32), cadence_uuid_v7(), ARRAY['nutrition:read'], 'http://localhost:3000/api/mcp', now() + interval '1 hour')`,
      [userA, client.id],
    );
    const visible = async (uid: string | null): Promise<number> => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        if (uid) await c.query(`SELECT set_config('cadence.user_id', $1, true)`, [uid]);
        await c.query('SET LOCAL ROLE cadence_app');
        return (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_oauth_clients`)).rows[0]!.n;
      } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
      }
    };
    expect(await visible(null)).toBe(0);
    expect(await visible(userB)).toBe(0);
    expect(await visible(userA)).toBe(1);
    // The owning login role (system transactions: OAuth AS/RS) is unaffected.
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_oauth_clients WHERE id = $1`, [client.id])).n).toBe(1);
    // cadence_app can never write the registry.
    const err = await pgError(`UPDATE mcp_oauth_clients SET client_name = 'pwned'`, [], async (c) => {
      await c.query(`SELECT set_config('cadence.user_id', $1, true)`, [userA]);
      await c.query('SET LOCAL ROLE cadence_app');
    });
    const after = await one<{ client_name: string }>(`SELECT client_name FROM mcp_oauth_clients WHERE id = $1`, [client.id]);
    expect(err === null || err.code === '42501').toBe(true);
    expect(after.client_name).toBe('Schema test client');
  });

  it('leaves Supabase anon / authenticated with no privileges on public or ops (skipped where the roles do not exist)', async () => {
    const { rows: roles } = await pool.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') ORDER BY 1`);
    for (const { rolname } of roles) {
      const priv = await one<{ tables: number; schema_usage: boolean; ops_usage: boolean }>(
        `SELECT (SELECT count(*)::int FROM information_schema.role_table_grants WHERE grantee = $1 AND table_schema IN ('public', 'ops')) AS tables,
                has_schema_privilege($1, 'public', 'USAGE') AS schema_usage,
                has_schema_privilege($1, 'ops', 'USAGE') AS ops_usage`,
        [rolname],
      );
      expect(priv.tables).toBe(0);
      expect(priv.ops_usage).toBe(false);
    }
    // The migration itself is recorded (it ran cleanly on this cluster whether or not those roles exist).
    const applied = await one<{ n: number }>(`SELECT count(*)::int AS n FROM ops._cadence_migrations WHERE name LIKE '0012_%'`);
    expect(applied.n).toBe(1);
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

describe('catalog-only seed (production-safe)', () => {
  const catalogDb = `cadence_catalog_test_${process.pid}`;
  const catalogUrl = (() => {
    const u = new URL(baseUrl);
    u.pathname = `/${catalogDb}`;
    return u.toString();
  })();
  let cPool: Pool;

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${catalogDb} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${catalogDb}`);
    // Pool size 1: the seed must count inside its own transaction (no re-entry into the pool).
    cPool = createPool({ connectionString: catalogUrl, max: 1, applicationName: 'cadence-catalog-test' });
    await runMigrations(cPool);
  }, 120_000);

  afterAll(async () => {
    await cPool?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${catalogDb} WITH (FORCE)`);
  }, 60_000);

  it('seeds global foods and exercises with ZERO users, on a size-1 pool, and is idempotent', async () => {
    const first = await seedCatalog(cPool, { fetchedAt: new Date('2026-11-30T00:00:00Z') });
    expect(first.counts.users).toBe(0);
    expect(first.counts.global_foods).toBeGreaterThanOrEqual(50);
    expect(first.counts.global_food_sources).toBe(first.counts.global_foods);
    expect(first.counts.global_food_nutrients).toBe(first.counts.global_foods);
    expect(first.counts.global_food_portions).toBeGreaterThanOrEqual(first.counts.global_foods);
    expect(first.counts.global_exercises + first.counts.global_exercise_variants).toBeGreaterThanOrEqual(45);
    expect(first.inserted.foods).toBe(first.counts.global_foods);
    expect(first.inserted.exercises).toBe(first.counts.global_exercises);

    const again = await seedCatalog(cPool);
    expect(Object.values(again.inserted).every((n) => n === 0)).toBe(true);
    expect(again.counts).toEqual(first.counts);
    expect((await cPool.query<{ n: number }>('SELECT count(*)::int AS n FROM users')).rows[0]!.n).toBe(0);
    // Exactly one default portion per global food.
    const dup = await cPool.query(`SELECT food_id FROM food_portions WHERE user_id IS NULL AND is_default GROUP BY food_id HAVING count(*) > 1`);
    expect(dup.rows).toHaveLength(0);
  }, 120_000);

  it('converges under concurrent runs and reuses pre-existing rows imported under different ids', async () => {
    // Re-point one food's current nutrient profile and first portion at foreign ids, as a different importer might have.
    const food = await cPool.query<{ id: string }>(`SELECT f.id FROM foods f WHERE f.user_id IS NULL ORDER BY f.name LIMIT 1`);
    const foodId = food.rows[0]!.id;
    await cPool.query(`UPDATE food_nutrients SET id = $2 WHERE food_id = $1 AND is_current`, [foodId, seedUuid('foreign:nutrient')]);
    await cPool.query(`UPDATE food_portions SET id = $2 WHERE food_id = $1 AND is_default`, [foodId, seedUuid('foreign:portion')]);
    const before = await catalogCounts(cPool);
    const p2 = createPool({ connectionString: catalogUrl, max: 1, applicationName: 'cadence-catalog-test-2' });
    try {
      const [a, b] = await Promise.all([seedCatalog(cPool), seedCatalog(p2)]);
      expect(Object.values(a.inserted).every((n) => n === 0)).toBe(true);
      expect(Object.values(b.inserted).every((n) => n === 0)).toBe(true);
    } finally {
      await p2.end();
    }
    expect(await catalogCounts(cPool)).toEqual(before);
  }, 120_000);

  it('adds nothing to an instance that already holds the demo seed (shared writers)', async () => {
    const res = await seedCatalog(pool);
    expect(Object.values(res.inserted).every((n) => n === 0)).toBe(true);
    expect(res.counts.global_foods).toBe(seed.counts.global_foods);
    expect(res.counts.global_exercises).toBe(seed.counts.exercises);
  }, 60_000);
});

describe('usernames and Google subjects (0010)', () => {
  const insertUser = (cols: Record<string, unknown>) => {
    const keys = Object.keys(cols);
    return pgError(`INSERT INTO users (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => cols[k]));
  };

  it('validates the username shape (ASCII, 3–32 chars, alphanumeric first)', async () => {
    expect(await insertUser({ username: 'coach.ana_01', role: 'member' })).toBeNull();
    for (const bad of ['ab', '.dot', 'has space', 'jöhn', 'x'.repeat(33), '-dash']) {
      expect((await insertUser({ username: bad, role: 'member' }))?.constraint, bad).toBe('users_username_chk');
    }
  });

  it('keeps usernames unique case-insensitively and google_sub unique byte-exactly', async () => {
    const err = await pgError(
      `INSERT INTO users (username, role) VALUES ('Mixed.Case', 'member'); INSERT INTO users (username, role) VALUES ('mixed.case', 'member')`,
    );
    expect(err?.code).toBe('23505');
    expect(err?.constraint).toBe('users_username_uq');
    const sub = await pgError(
      `INSERT INTO users (email, google_sub, role) VALUES ('g1@cadence.test', '10001', 'member'); INSERT INTO users (email, google_sub, role) VALUES ('g2@cadence.test', '10001', 'member')`,
    );
    expect(sub?.constraint).toBe('users_google_sub_uq');
    expect(await pgError(`INSERT INTO users (email, google_sub, role) VALUES ('g1@cadence.test', 'abc', 'member'); INSERT INTO users (email, google_sub, role) VALUES ('g2@cadence.test', 'ABC', 'member')`)).toBeNull();
  });

  it('requires an email or a username', async () => {
    expect((await insertUser({ google_sub: '20002', role: 'member' }))?.constraint).toBe('users_identifier_chk');
  });
});

describe('RLS on shared catalogues (0010)', () => {
  /** Run `fn` as cadence_app for `uid` inside a transaction that is always rolled back. */
  async function asApp<T>(uid: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('cadence.user_id', $1, true)`, [uid]);
      await c.query('SET LOCAL ROLE cadence_app');
      return await fn(c);
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
  }

  it('lets a regular user READ global rows but never DELETE or UPDATE them', async () => {
    const before = await one<{ foods: number; ex: number }>(
      `SELECT (SELECT count(*)::int FROM foods WHERE user_id IS NULL) AS foods, (SELECT count(*)::int FROM exercises WHERE user_id IS NULL) AS ex`,
    );
    await asApp(userB, async (c) => {
      const visible = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM foods WHERE user_id IS NULL`);
      expect(visible.rows[0]!.n).toBe(before.foods);
      const nutrients = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM food_nutrients n JOIN foods f ON f.id = n.food_id WHERE f.user_id IS NULL`);
      expect(nutrients.rows[0]!.n).toBeGreaterThan(0);
      for (const sql of [
        `DELETE FROM food_nutrients WHERE food_id IN (SELECT id FROM foods WHERE user_id IS NULL)`,
        `DELETE FROM food_portions WHERE user_id IS NULL`,
        `DELETE FROM food_sources WHERE user_id IS NULL`,
        `DELETE FROM exercise_variants WHERE user_id IS NULL`,
        `DELETE FROM exercises WHERE user_id IS NULL`,
        `DELETE FROM foods WHERE user_id IS NULL`,
        `DELETE FROM model_connections WHERE user_id IS NULL`,
        `UPDATE foods SET name = 'pwned' WHERE user_id IS NULL`,
        `UPDATE exercises SET name = 'pwned' WHERE user_id IS NULL`,
        `UPDATE food_nutrients SET energy_kcal = 1 WHERE food_id IN (SELECT id FROM foods WHERE user_id IS NULL)`,
      ]) {
        const r = await c.query(sql);
        expect(r.rowCount, sql).toBe(0);
      }
    });
    const after = await one<{ foods: number; ex: number; pwned: number }>(
      `SELECT (SELECT count(*)::int FROM foods WHERE user_id IS NULL) AS foods, (SELECT count(*)::int FROM exercises WHERE user_id IS NULL) AS ex,
              (SELECT count(*)::int FROM foods WHERE name = 'pwned') AS pwned`,
    );
    expect(after).toEqual({ ...before, pwned: 0 });
  });

  it('still lets a user insert, update and delete their OWN catalogue rows, but not plant global ones', async () => {
    await asApp(userB, async (c) => {
      const ins = await c.query<{ id: string }>(
        `INSERT INTO foods (user_id, kind, name, search_text) VALUES ($1, 'user_custom', 'B snack', 'b snack') RETURNING id`,
        [userB],
      );
      const id = ins.rows[0]!.id;
      expect((await c.query(`UPDATE foods SET name = 'B snack 2' WHERE id = $1`, [id])).rowCount).toBe(1);
      expect((await c.query(`DELETE FROM foods WHERE id = $1`, [id])).rowCount).toBe(1);
      await c.query('SAVEPOINT plant');
      const planted = await c.query(`INSERT INTO exercises (slug, name, search_text, tracking_type, source) VALUES ('planted', 'Planted', 'planted', 'reps_only', 'seed')`).catch((e: { code?: string }) => e);
      expect((planted as { code?: string }).code).toBe('42501');
      await c.query('ROLLBACK TO SAVEPOINT plant');
    });
  });

  it('visibility triggers reject an RLS-hidden private parent instead of treating it as global', async () => {
    const privateFood = await one<{ id: string }>(`SELECT id FROM foods WHERE user_id = $1 AND kind = 'user_custom' LIMIT 1`, [userA]);
    const err = await asApp(userB, async (c) =>
      c
        .query(`INSERT INTO user_food_aliases (user_id, alias_text, alias_normalized, food_id, origin, confirmed_at) VALUES ($1, 'x', 'x', $2, 'manual', now())`, [
          userB,
          privateFood.id,
        ])
        .then(() => null)
        .catch((e: { code?: string; message: string }) => e),
    );
    expect(err?.code).toBe('42501');
    expect(err?.message).toMatch(/not visible/);
  });
});

describe('extensions schema privileges & cadence_uuid_v7 search_path (0011)', () => {
  it('resolves cadence_uuid_v7() cleanly under both cadence_app and cadence_ingest even with restricted caller search_path', async () => {
    const uuidV7Re = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    for (const role of ['cadence_app', 'cadence_ingest'] as const) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL ROLE ${role}`);
        await c.query(`SET LOCAL search_path = public`);
        const { rows } = await c.query<{ id: string }>(`SELECT cadence_uuid_v7() AS id`);
        expect(rows[0]!.id, role).toMatch(uuidV7Re);
      } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
      }
    }
  });
});

describe('vision purpose and remote_vision consent (0013)', () => {
  async function asApp<T>(uid: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('cadence.user_id', $1, true)`, [uid]);
      await c.query('SET LOCAL ROLE cadence_app');
      return await fn(c);
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
  }
  const insertVisionConn = (c: pg.PoolClient, uid: string) =>
    c.query<{ id: string }>(
      `INSERT INTO model_connections (user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress, is_default)
       VALUES ($1, 'Vision', 'vision', 'openai_compatible', 'ollama', 'http://127.0.0.1:11434/v1', 'llava', 'local_network', true) RETURNING id`,
      [uid],
    );

  it('accepts purpose=vision (one default per user+purpose) and still rejects unknown purposes', async () => {
    await asApp(userB, async (c) => {
      const { rows } = await insertVisionConn(c, userB);
      expect(rows[0]!.id).toBeTruthy();
      await c.query('SAVEPOINT s');
      const dup = await insertVisionConn(c, userB).then(() => null, (e: { constraint?: string }) => e.constraint);
      expect(dup).toBe('mc_one_default_uq');
      await c.query('ROLLBACK TO SAVEPOINT s');
    });
    const bad = await pgError(
      `INSERT INTO model_connections (user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress)
       VALUES ($1, 'X', 'image_gen', 'openai_compatible', 'custom', 'https://x.example/v1', 'm', 'remote_third_party')`,
      [userB],
    );
    expect(bad?.constraint).toBe('mc_purpose_chk');
  });

  it('records remote_vision consents (global and connection-scoped) under RLS, isolated per tenant', async () => {
    await asApp(userB, async (c) => {
      const conn = (await insertVisionConn(c, userB)).rows[0]!.id;
      await c.query(
        `INSERT INTO consent_records (user_id, consent_type, decision, policy_version, source_channel) VALUES ($1, 'remote_vision', 'granted', 'ai-egress@1', 'ui')`,
        [userB],
      );
      await c.query(
        `INSERT INTO consent_records (user_id, consent_type, subject_type, subject_id, decision, policy_version, source_channel)
         VALUES ($1, 'remote_vision', 'model_connection', $2, 'revoked', 'ai-egress@1', 'ui')`,
        [userB, conn],
      );
      const mine = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM consent_records WHERE consent_type = 'remote_vision'`);
      expect(mine.rows[0]!.n).toBe(2);
      // Planting a consent for another tenant is refused by RLS WITH CHECK.
      await c.query('SAVEPOINT s');
      const foreign = await c
        .query(`INSERT INTO consent_records (user_id, consent_type, decision, policy_version, source_channel) VALUES ($1, 'remote_vision', 'granted', 'x', 'ui')`, [userA])
        .then(() => null, (e: { code?: string }) => e.code);
      expect(foreign).toBe('42501');
      await c.query('ROLLBACK TO SAVEPOINT s');
    });
    await asApp(userA, async (c) => {
      const theirs = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM consent_records WHERE user_id = $1`, [userB]);
      expect(theirs.rows[0]!.n).toBe(0);
    });
    expect((await pgError(`INSERT INTO consent_records (user_id, consent_type, decision, policy_version, source_channel) VALUES ($1, 'remote_telepathy', 'granted', 'x', 'ui')`, [userB]))?.constraint).toBe(
      'consent_type_chk',
    );
  });
});
