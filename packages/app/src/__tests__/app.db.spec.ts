/**
 * Live-PostgreSQL integration tests for @cadence/app. Creates a throwaway database (cadence_app_test_<pid>), applies
 * every migration, seeds the demo account, drives the application API exactly as the HTTP routes do, then drops it.
 * Requires DATABASE_URL (root .env) with CREATEDB privilege.
 *
 *   npx vitest run packages/app/src/__tests__/app.db.spec.ts
 */
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { hashPassword, pkceChallengeS256, verifyGoogleIdToken } from '@cadence/crypto';
import { createPool, DEMO_EMAIL, identityRepo, resolveDatabaseUrl, runMigrations, seedDatabase, type Pool } from '@cadence/db';
import { OpenFoodFactsClient } from '@cadence/food-sources';
import { REFRESH_TOKEN_TTL_MS } from '@cadence/mcp';
import { provisionOwner } from '../cli/provision-owner';
import { normalizeUserInput, provisionUser } from '../cli/provision-user';
import { modelEgressProfile } from '../services/models';
import {
  AppError,
  assertSameOrigin,
  CadenceApi,
  clientIpOf,
  createAppContainer,
  errorResponse,
  GoogleAuthError,
  loadConfig,
  runTool,
  toSessionUser,
  type AppConfig,
  type AppContainer,
  type CommandResponse,
  type GoogleAuthComplete,
} from '../index';

const DEMO_PASSWORD = 'CadenceDemo2026!';
const NOW = new Date('2026-11-30T17:00:00.000Z'); // 12:00 in America/New_York
const TODAY = '2026-11-30';

const baseUrl = resolveDatabaseUrl();
const testDbName = `cadence_app_test_${process.pid}`;
const testUrl = (() => {
  const u = new URL(baseUrl);
  u.pathname = `/${testDbName}`;
  return u.toString();
})();

let admin: pg.Client;
let pool: Pool;
let container: AppContainer;
let api: CadenceApi;
let userId: string;

async function expectAppError(p: Promise<unknown>, code: string, status: number): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const e = err as AppError;
    expect({ code: e.code, status: e.status }).toEqual({ code, status });
    return e;
  }
  throw new Error(`expected ${code}`);
}

/** Invite links carry the token in the URL fragment (`/setup#invite=…&email=…`), never the query string. */
function inviteParams(inviteUrl: string): URLSearchParams {
  const u = new URL(inviteUrl);
  expect(u.search).toBe('');
  return new URLSearchParams(u.hash.slice(1));
}

const inviteTokenOf = (inviteUrl: string): string => inviteParams(inviteUrl).get('invite')!;

/** A live MCP access token (and its client) for `uid`; returns the token row id. */
async function seedMcpToken(p: Pool, uid: string): Promise<string> {
  const client = await p.query<{ id: string }>(
    `INSERT INTO mcp_oauth_clients (client_id, registration_type, client_name, redirect_uris) VALUES ($1, 'dynamic', 'Synthetic client', ARRAY['http://127.0.0.1:9/cb']) RETURNING id`,
    [`synthetic-client-${randomBytes(8).toString('hex')}`],
  );
  const tok = await p.query<{ id: string }>(
    `INSERT INTO mcp_tokens (user_id, client_id, token_type, token_hash, family_id, scopes, resource, expires_at)
     VALUES ($1, $2, 'access', $3, cadence_uuid_v7(), ARRAY['nutrition:read'], 'http://localhost:3000/api/mcp', now() + interval '1 hour') RETURNING id`,
    [uid, client.rows[0]!.id, randomBytes(32)],
  );
  return tok.rows[0]!.id;
}

async function activeMcpTokens(p: Pool, uid: string): Promise<number> {
  return (await p.query<{ n: number }>(`SELECT count(*)::int AS n FROM mcp_tokens WHERE user_id = $1 AND revoked_at IS NULL`, [uid])).rows[0]!.n;
}

async function foodId(name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM foods WHERE name = $1 AND user_id IS NULL LIMIT 1`, [name]);
  if (!rows[0]) throw new Error(`seed food missing: ${name}`);
  return rows[0].id;
}

const CHICKEN_COOKED = 'Chicken, broiler, breast, meat only, roasted';
const RICE_COOKED = 'Rice, white, long-grain, regular, enriched, cooked';

beforeAll(async () => {
  admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${testDbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${testDbName}`);
  pool = createPool({ connectionString: testUrl, max: 6, applicationName: 'cadence-app-test' });
  await runMigrations(pool);
  const seed = await seedDatabase(pool, { today: TODAY });
  userId = seed.userId;
  container = createAppContainer({
    pool,
    now: () => NOW,
    config: {
      appEnv: 'development',
      databaseUrl: testUrl,
      publicUrl: 'http://localhost:3000',
      nodeEnv: 'test',
      mode: 'single_user',
      sessionSecret: randomBytes(32).toString('base64'),
      masterKeyB64: randomBytes(32).toString('base64'),
      demoLoginEnabled: true,
      offEnabled: false,
      allowPrivateModelHosts: false,
    },
    mcpJsonResponse: true,
  });
  api = new CadenceApi(container);
}, 180_000);

afterAll(async () => {
  await container?.close();
  await pool?.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS ${testDbName}`);
    await admin.end();
  }
}, 60_000);

describe('auth', () => {
  it('logs in with the seeded password, resolves the session cookie, and rejects a wrong password', async () => {
    const issue = await container.auth.loginWithPassword(DEMO_EMAIL, DEMO_PASSWORD);
    expect(issue.user.email).toBe(DEMO_EMAIL);
    expect(issue.cookie.httpOnly).toBe(true);
    expect(issue.cookie.sameSite).toBe('lax');
    const session = await container.auth.getCurrentUser(issue.token);
    expect(session?.user.id).toBe(userId);
    expect(toSessionUser(session!.user)).toMatchObject({ user_id: userId, email: DEMO_EMAIL, is_demo: true, role: 'owner' });
    expect(await container.auth.getCurrentUser('garbage')).toBeNull();
    await expectAppError(container.auth.loginWithPassword(DEMO_EMAIL, 'wrong-password-123'), 'UNAUTHENTICATED', 401);
  });

  it('demo login issues a session for the seeded owner; logout-everywhere revokes it and every MCP token (MED-4)', async () => {
    const issue = await container.auth.loginDemoOwner();
    expect(issue.user.id).toBe(userId);
    expect((await container.auth.getCurrentUser(issue.token))?.user.id).toBe(userId);
    await seedMcpToken(pool, userId);
    expect(await activeMcpTokens(pool, userId)).toBeGreaterThan(0);
    await container.auth.logoutSession(userId);
    expect(await activeMcpTokens(pool, userId)).toBeGreaterThan(0); // a plain sign-out leaves connected apps alone
    await container.auth.logoutSession(userId, { everywhere: true });
    expect(await container.auth.getCurrentUser(issue.token)).toBeNull();
    expect(await activeMcpTokens(pool, userId)).toBe(0);
    const { rows } = await pool.query<{ reason: string }>(`SELECT DISTINCT revoked_reason AS reason FROM mcp_tokens WHERE user_id = $1`, [userId]);
    expect(rows.map((r) => r.reason)).toEqual(['user_revoked']);
  });
});

describe('today + body trend / TDEE', () => {
  it('composes the Today dashboard with a Kalman weight trend and a grounded TDEE estimate', async () => {
    const today = await api.today(userId, {});
    expect(today.date).toBe(TODAY);
    expect(today.timezone).toBe('America/New_York');
    expect(today.body.kind).toBe('estimate');
    expect(today.body.trend_kg).not.toBeNull();
    const { rows } = await pool.query<{ min: string; max: string }>(
      `SELECT min(value_canonical)::text AS min, max(value_canonical)::text AS max FROM body_measurements WHERE user_id = $1 AND metric = 'body_weight' AND deleted_at IS NULL`,
      [userId],
    );
    const trend = today.body.trend_kg!;
    expect(trend).toBeGreaterThanOrEqual(Number(rows[0]!.min) - 0.5);
    expect(trend).toBeLessThanOrEqual(Number(rows[0]!.max) + 0.5);

    const progress = await api.progress(userId, { days: '42' });
    expect(progress.weight.trend.length).toBeGreaterThan(0);
    expect(progress.tdee).not.toBeNull();
    expect(progress.tdee!.estimate_kcal).toBeGreaterThan(1200);
    expect(progress.tdee!.estimate_kcal).toBeLessThan(5000);
    expect(progress.tdee!.prior_kcal).toBeGreaterThan(1000);
  });
});

describe('nutrition', () => {
  it('logs a compound meal, saves revision #2, and undoes back to revision #1 totals', async () => {
    const chicken = await foodId(CHICKEN_COOKED);
    const rice = await foodId(RICE_COOKED);
    const created = await api.createMeal(userId, {
      logged_date: TODAY,
      meal_slot: 'lunch',
      items: [
        { food_id: chicken, quantity: 200, unit: 'g' },
        { food_id: rice, quantity: 150, unit: 'g' },
      ],
    }, 'test-compound-meal-0001');
    expect(created.revision_number).toBe(1);
    expect(created.entry.items).toHaveLength(2);
    const kcal1 = created.entry.totals.energy_kcal!;
    expect(kcal1).toBeGreaterThan(400);

    const riceItem = created.entry.items.find((i) => i.food_id === rice)!;
    const revised = await api.reviseMeal(userId, created.entry.id, {
      expected_revision: 1,
      reason: 'more rice',
      changes: [{ op: 'set_quantity', item_id: riceItem.id, quantity: 180, unit: 'g' }],
    });
    expect(revised.revision_number).toBe(2);
    expect(revised.after_totals.energy_kcal!).toBeGreaterThan(kcal1);

    await expectAppError(api.reviseMeal(userId, created.entry.id, { expected_revision: 1, changes: [{ op: 'set_title', title: 'stale' }] }), 'REVISION_CONFLICT', 409);

    const undone = await api.undoMeal(userId, created.entry.id, {});
    expect(JSON.stringify(undone)).toContain(String(Math.round(kcal1)));
    const day = await api.nutritionDay(userId, { date: TODAY });
    const entry = day.entries.find((e) => e.id === created.entry.id)!;
    expect(Math.round(entry.totals.energy_kcal!)).toBe(Math.round(kcal1));
  });

  it('commits a bulk day (UI payload), copies a day, and splits a recipe into portions', async () => {
    const chicken = await foodId(CHICKEN_COOKED);
    const bulk = await api.bulkMeals(userId, {
      meals: [
        { logged_date: '2026-11-29', meal_slot: 'breakfast', items: [{ food_id: chicken, quantity: 120, unit: 'g' }] },
        { logged_date: '2026-11-29', meal_slot: 'dinner', items: [{ food_id: chicken, quantity: 180, unit: 'g' }] },
      ],
    }, 'test-bulk-day-000001');
    expect(bulk.mode).toBe('items');
    expect(bulk.entries).toHaveLength(2);
    expect(bulk.undo.length).toBeGreaterThanOrEqual(1);

    const copied = await api.bulkMeals(userId, { mode: 'copy_day', from_date: '2026-11-29', to_date: '2026-12-01', meal_slots: ['dinner'] });
    expect(copied.entries.length).toBeGreaterThanOrEqual(1);
    expect(copied.entries.every((e) => e.logged_date === '2026-12-01' && e.meal_slot === 'dinner')).toBe(true);

    const recipes = await api.listRecipes(userId);
    expect(recipes.length).toBeGreaterThan(0);
    const split = await api.bulkMeals(userId, {
      mode: 'split_recipe',
      recipe_id: recipes[0]!.id,
      portions: [
        { logged_date: '2026-12-02', meal_slot: 'lunch', servings: 1 },
        { logged_date: '2026-12-03', meal_slot: 'lunch', servings: 1 },
      ],
    });
    expect(split.entries).toHaveLength(2);
    expect(split.entries[0]!.totals.energy_kcal).toBe(split.entries[1]!.totals.energy_kcal);
  });

  it('logs hydration with the UI payload and keeps unknown nutrients as null on custom foods', async () => {
    const h = await api.logHydration(userId, { logged_date: TODAY, amount_ml: 500 });
    expect(h.total_ml).toBeGreaterThanOrEqual(500);
    expect(h.entries.at(-1)).toMatchObject({ amount_ml: 500, kind: 'water' });
    const food = await api.createFood(userId, {
      name: 'Test Protein Bar',
      brand: 'Acme',
      preparation_state: 'as_packaged',
      per_100g: { energy_kcal: 380, protein_g: 30, fat_g: null, carbohydrate_g: 40 },
      serving: { label: '1 bar', gram_weight: 60 },
    });
    const fat = food.core.find((c) => c.code === 'fat_g');
    expect(fat?.amount ?? null).toBeNull();
  });
});

describe('goals', () => {
  it('rejects energy targets at or below the 800 kcal floor and activates a valid target', async () => {
    const e = await expectAppError(api.createGoal(userId, { kind: 'nutrition_targets', mode: 'activate', energy_kcal: 750, protein_g: 150 }), 'GOAL_FLOOR_VIOLATION', 422);
    expect(e.field).toBe('energy_kcal');
    const ok = await api.createGoal(userId, { kind: 'nutrition_targets', mode: 'activate', energy_kcal: 2300, protein_g: 170, carbohydrate_g: 250, fat_g: 70 });
    expect(ok.status).toBe('active');
    expect(ok.goal.energy_kcal).toBe(2300);
    const proposal = await api.createGoal(userId, { kind: 'nutrition_targets', changes: { energy_kcal: 2400 }, rationale: 'UI proposal payload' });
    expect(proposal.status).toBe('proposed');
  });
});

describe('training', () => {
  it('logs weighted and assisted bodyweight sets with PR flags and advances the rotating schedule on finish', async () => {
    const before = await api.training(userId);
    expect(before.template?.schedule_mode).toBe('rotating_cycle');
    const nextBefore = before.next_planned;
    expect(nextBefore).not.toBeNull();

    const started = await api.startWorkout(userId, { next_planned: true });
    const sessionId = started.session.id;
    const ex = async (slug: string) => (await pool.query<{ id: string }>(`SELECT id FROM exercises WHERE slug = $1`, [slug])).rows[0]!.id;
    const logged = await api.logSets(userId, sessionId, {
      sets: [
        { exercise_id: await ex('pull-up'), load_mode: 'weighted_bodyweight', load: { value: 10, unit: 'kg' }, reps: 8 },
        { exercise_id: await ex('assisted-pull-up'), load_mode: 'assisted_bodyweight', load: { value: 20, unit: 'kg' }, reps: 10 },
        { exercise_id: await ex('barbell-bench-press'), load: { value: 200, unit: 'kg' }, reps: 5 },
      ],
    });
    expect(logged.sets).toHaveLength(3);
    const [weighted, assisted, bench] = logged.sets;
    expect(Number(weighted!.effective_load_kg)).toBeGreaterThan(Number(weighted!.canonical_load_kg));
    expect(Number(assisted!.effective_load_kg)).toBeLessThan(Number(assisted!.bodyweight_ref_kg));
    expect(bench!.pr_flags.length).toBeGreaterThan(0);
    expect(logged.prs.some((p) => p.exercise_name === 'Barbell Bench Press')).toBe(true);

    const finished = await api.finishWorkout(userId, sessionId, { action: 'finish' });
    expect(finished.session.status).toBe('completed');
    expect(finished.advanced).toBe(true);
    expect(finished.next_planned).not.toBeNull();
    expect(`${finished.next_planned!.cycle_number}:${finished.next_planned!.cycle_position}`).not.toBe(`${nextBefore!.cycle_number}:${nextBefore!.cycle_position}`);

    const overview = await api.training(userId);
    expect(overview.muscle_volume_7d.length).toBeGreaterThan(0);
    expect(overview.e1rm_trends.length).toBeGreaterThan(0);
  });
});

describe('cardio', () => {
  it('derives pace from distance + duration and summarises heart-rate zones', async () => {
    const r = await api.logCardio(userId, { activity_type: 'run', duration_s: 1470, distance: { value: 5, unit: 'km' }, avg_heart_rate: 156 });
    expect(r.activity.distance_m).toBe(5000);
    expect(r.activity.avg_pace_s_per_km).toBeCloseTo(294, 0);
    const o = await api.cardio(userId, {});
    expect(o.zone_totals_7d.reduce((s, z) => s + z.minutes, 0)).toBeGreaterThan(0);
    expect(o.weekly_series.length).toBeGreaterThan(0);
  });
});

describe('offline coach (POST /command)', () => {
  const run = (text: string, extra: Record<string, unknown> = {}): Promise<CommandResponse> => api.command(userId, { text, offline_only: true, ...extra });

  it('executes a multi-domain compound message in order with individual undo refs', async () => {
    const res = await run('77.8kg this morning; bench 4x8 @ 85kg; lunch 200g roasted chicken breast and 150g cooked long-grain white rice; 500ml water');
    expect(res.provider_mode).toBe('offline');
    const domains = res.receipts!.map((r) => `${r.domain}:${r.status}`);
    expect(domains).toEqual(['body:committed', 'sets:committed', 'meal:committed', 'hydration:committed']);
    expect(res.receipts!.every((r) => r.undo.length > 0)).toBe(true);
    expect(res.undo_all!.length).toBeGreaterThanOrEqual(4);
    const hydrationUndo = res.receipts![3]!.undo[0]!;
    expect(hydrationUndo.tool).toBe('hydration_remove');
    await api.undo(userId, hydrationUndo);
  });

  it('parses cardio, body metrics, biometrics, assisted/weighted sets, workout finish and goals', async () => {
    const res = await run(
      'ran 5km in 24:30 avg hr 156; 30m zone 2 walk; waist 81.5cm; resting hr 54; sleep 7.5h; 9200 steps; pull-ups 3x8 BW+10kg, dips 3x10 assisted 20kg; finish workout; set 2350 kcal and 180g protein',
    );
    const byDomain = res.receipts!.map((r) => `${r.domain}:${r.status}`);
    expect(byDomain).toEqual([
      'cardio:committed',
      'cardio:committed',
      'body:committed',
      'body:committed',
      'body:committed',
      'body:committed',
      'sets:committed',
      'workout_control:committed',
      'goal:committed',
    ]);
    const walk = res.receipts![1]!;
    expect(walk.summary).toContain('30 min');
    const floor = await run('set 700 kcal and 150g protein');
    expect(floor.receipts![0]).toMatchObject({ domain: 'goal', status: 'failed', error_code: 'GOAL_FLOOR_VIOLATION' });
  });

  it('revises "make the rice 180g cooked" through confirm and supports copy-yesterday', async () => {
    const rev = await run('actually make the rice 180g cooked');
    expect(rev.status).toBe('awaiting_confirmation');
    expect(rev.pending_confirmation?.tool_name).toBe('meals_revise');
    const confirmed = await api.confirm(userId, { tool_invocation_id: rev.pending_confirmation!.tool_invocation_id, decision: 'approve' });
    expect(confirmed.tool_calls[0]?.status).toBe('committed');
    expect(confirmed.message).toMatch(/Saved revision #\d+: \d+ kcal → \d+ kcal/);

    const copy = await run('copy yesterday dinner');
    expect(copy.receipts![0]).toMatchObject({ domain: 'copy', status: 'committed' });
  });

  it('proposes goal changes from chat as rich inline cards and decides them via /command/confirm', async () => {
    const base = await run('set 2400 kcal and 170g protein');
    expect(base.receipts![0]).toMatchObject({ domain: 'goal', status: 'committed' });
    const activeKcal = async () => (await api.goals(userId)).active.find((g) => g.kind === 'nutrition_targets')?.energy_kcal;
    expect(await activeKcal()).toBe(2400);

    const res = await run('drop calories by 200', { channel: 'chat' });
    expect(res.receipts![0]).toMatchObject({ domain: 'goal', status: 'needs_confirmation' });
    expect(res.proposals).toHaveLength(1);
    const card = res.proposals[0]!;
    expect(card).toMatchObject({
      kind: 'goals_propose_update',
      title: 'Update your nutrition targets goal?',
      approve_url: expect.stringContaining('/goals?proposal='),
      tool_invocation_id: expect.any(String),
      comparison: { energy_kcal: { current: 2400, proposed: 2200, delta: -200 }, protein_g: { current: 170, proposed: 170, delta: 0 } },
    });
    expect(card.summary).toContain('Calories 2400 kcal → 2200 kcal');
    expect(card.safety_notes ?? []).toEqual([]);
    expect(await activeKcal()).toBe(2400); // nothing changes until approved

    const approved = await api.confirm(userId, { tool_invocation_id: card.tool_invocation_id!, decision: 'approve' });
    expect(approved.tool_calls[0]).toMatchObject({ tool_name: 'goals_propose_update', status: 'committed' });
    const goals = await api.goals(userId);
    expect(goals.active.find((g) => g.kind === 'nutrition_targets')).toMatchObject({ id: card.id, energy_kcal: 2200, protein_g: 170 });
    await expectAppError(api.confirm(userId, { tool_invocation_id: card.tool_invocation_id!, decision: 'approve' }), 'STATE_MISMATCH', 409);

    // "propose …" from the quick command bar also stays a proposal; declining rejects the goal row.
    const proposed = await run('propose bump protein to 190g');
    expect(proposed.proposals[0]).toMatchObject({ comparison: { protein_g: { current: 170, proposed: 190 }, energy_kcal: { current: 2200, proposed: 2200 } } });
    const declined = await api.confirm(userId, { tool_invocation_id: proposed.proposals[0]!.tool_invocation_id!, decision: 'reject' });
    expect(declined.tool_calls[0]).toMatchObject({ status: 'rejected' });
    expect((await api.goals(userId)).proposals.some((g) => g.id === proposed.proposals[0]!.id)).toBe(false);
    expect(await activeKcal()).toBe(2200);
  });

  it('enforces the 800 kcal floor on relative reductions in every channel', async () => {
    await run('set 1000 kcal');
    for (const channel of ['quick_command', 'chat'] as const) {
      const res = await run('drop calories by 250', { channel });
      expect(res.receipts![0]).toMatchObject({ domain: 'goal', status: 'failed', error_code: 'GOAL_FLOOR_VIOLATION' });
      expect(res.proposals).toHaveLength(0);
    }
    const ok = await run('raise calories by 1300');
    expect(ok.receipts![0]).toMatchObject({ domain: 'goal', status: 'committed' });
    expect((await api.goals(userId)).active.find((g) => g.kind === 'nutrition_targets')?.energy_kcal).toBe(2300);
    const absolute = await run('change my calorie goal to 2200', { channel: 'chat' });
    expect(absolute.proposals[0]?.comparison).toMatchObject({ energy_kcal: { current: 2300, proposed: 2200 } });
    await api.confirm(userId, { tool_invocation_id: absolute.proposals[0]!.tool_invocation_id!, decision: 'reject' });
  });

  it('parses natural goal phrasing with the athlete\'s units', async () => {
    const { parseGoal } = await import('../services/coach-offline');
    expect(parseGoal('change my calorie goal to 2200')).toMatchObject({ nutrition: { energy_kcal: 2200 }, nutritionDelta: null });
    expect(parseGoal('drop calories by 200')).toMatchObject({ nutritionDelta: { energy_kcal: -200 }, nutrition: null });
    expect(parseGoal('raise calories by 150')).toMatchObject({ nutritionDelta: { energy_kcal: 150 } });
    expect(parseGoal('cut 300 calories')).toMatchObject({ nutritionDelta: { energy_kcal: -300 } });
    expect(parseGoal('bump protein to 190g')).toMatchObject({ nutrition: { protein_g: 190 } });
    expect(parseGoal('set target weight to 165 lb')).toMatchObject({ targetWeight: { value: 165, unit: 'lb' } });
    expect(parseGoal('set target weight to 75', { weightUnit: 'lb' })).toMatchObject({ targetWeight: { value: 75, unit: 'lb' } });
    expect(parseGoal('train 4x a week')).toMatchObject({ sessionsPerWeek: 4 });
    expect(parseGoal('set water target to 3000 ml')).toMatchObject({ waterTargetMl: 3000, nutrition: null });
    expect(parseGoal('change water goal to 100 oz')).toMatchObject({ waterTargetMl: 2957 });
    expect(parseGoal('set water goal to 100', { fluidUnit: 'fl oz' })).toMatchObject({ waterTargetMl: 2957 });
    expect(parseGoal('set water target to 3 l')).toMatchObject({ waterTargetMl: 3000 });
    expect(parseGoal('set rest timer to 90s')).toMatchObject({ restTimerS: 90 });
    expect(parseGoal('set rest timer to 2 min')).toMatchObject({ restTimerS: 120 });
    expect(parseGoal('recommend 2200 kcal')).toMatchObject({ propose: true, nutrition: { energy_kcal: 2200 } });
    // Logs and meals are not goals.
    expect(parseGoal('500ml water')).toBeNull();
    expect(parseGoal('lunch 30g protein powder')).toBeNull();
    expect(parseGoal('bench 4x8 @ 85kg rest 90s')).toBeNull();
  });

  it('stages water target and rest timer changes from chat as Tier-2 confirmations, and applies them with undo from the command bar', async () => {
    const water = await run('set water target to 3000 ml', { channel: 'chat' });
    expect(water.status).toBe('awaiting_confirmation');
    expect(water.receipts![0]).toMatchObject({ domain: 'goal', status: 'needs_confirmation' });
    expect(water.pending_confirmation).toMatchObject({
      tool_name: 'preferences_manage', risk_tier: 2,
      preview: { key: 'hydration.target_ml', label: 'Daily water target', after: 3000, unit: 'ml', status: 'confirmation_required' },
    });
    const pending = await pool.query<{ status: string; risk_tier: number }>(`SELECT status, risk_tier FROM tool_invocations WHERE id = $1`, [water.pending_confirmation!.tool_invocation_id]);
    expect(pending.rows[0]).toEqual({ status: 'awaiting_confirmation', risk_tier: 2 });
    const before = (await api.settings(userId)).preferences['hydration.target_ml'];
    expect(before).not.toBe(3000);

    const ok = await api.confirm(userId, { tool_invocation_id: water.pending_confirmation!.tool_invocation_id, decision: 'approve' });
    expect(ok.tool_calls[0]).toMatchObject({ tool_name: 'preferences_manage', status: 'committed' });
    expect(ok.message).toMatch(/Daily water target .* → 3000 ml/);
    expect((await api.settings(userId)).preferences['hydration.target_ml']).toBe(3000);
    const restoreRef = ok.undo_all?.[0];
    expect(restoreRef).toMatchObject({ tool: 'preference_restore', args: { key: 'hydration.target_ml' } });

    const rest = await run('please suggest setting my rest timer to 90s');
    expect(rest.pending_confirmation).toMatchObject({ preview: { key: 'training.rest_timer_default_s', after: 90, unit: 's' } });
    const declined = await api.confirm(userId, { tool_invocation_id: rest.pending_confirmation!.tool_invocation_id, decision: 'reject' });
    expect(declined.message).toContain('Cancelled');

    const outOfRange = await run('set rest timer to 5s', { channel: 'chat' });
    expect(outOfRange.receipts![0]).toMatchObject({ status: 'failed', error_code: 'VALIDATION_FAILED' });

    // Direct quick command: applied now, with an undo that restores the previous value.
    const restBefore = (await api.settings(userId)).preferences['training.rest_timer_default_s'];
    const direct = await run('set rest timer to 3 min');
    expect(direct.receipts![0]).toMatchObject({ domain: 'goal', status: 'committed' });
    expect((await api.settings(userId)).preferences['training.rest_timer_default_s']).toBe(180);
    const undo = direct.receipts![0]!.undo[0]!;
    expect(undo).toMatchObject({ tool: 'preference_restore', args: { key: 'training.rest_timer_default_s', value: restBefore ?? null } });
    await api.undo(userId, undo);
    expect((await api.settings(userId)).preferences['training.rest_timer_default_s']).toBe(restBefore);

    // Restore the water target for later tests.
    await api.undo(userId, restoreRef!);
  });

  it('exposes every Tier-2 confirmation in pending_confirmations for compound water and rest timer changes', async () => {
    const compound = await run('set water target to 3000 ml; set rest timer to 90s', { channel: 'chat' });
    expect(compound.status).toBe('awaiting_confirmation');
    expect(compound.pending_confirmations).toHaveLength(2);
    expect(compound.pending_confirmation).toEqual(compound.pending_confirmations![0]);
    expect(compound.pending_confirmations!.map((p) => p.preview.key)).toEqual([
      'hydration.target_ml',
      'training.rest_timer_default_s',
    ]);
    for (const p of compound.pending_confirmations!) {
      await api.confirm(userId, { tool_invocation_id: p.tool_invocation_id, decision: 'reject' });
    }
  });

  it('stages everything without writing when bulk_stage_only is set', async () => {
    const { rows: before } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM meal_entries WHERE user_id = $1`, [userId]);
    const res = await run('breakfast 2 hard-boiled eggs and 1 banana; 500ml water; weight 78kg', { bulk_stage_only: true });
    expect(res.receipts!.every((r) => r.status === 'staged')).toBe(true);
    expect(res.staged_items!.length).toBe(2);
    expect(res.staged_actions!.map((a) => a.domain)).toEqual(['hydration', 'body']);
    const { rows: after } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM meal_entries WHERE user_id = $1`, [userId]);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('answers TDEE and macro-gap questions from stored data', async () => {
    const tdee = await run('explain my TDEE');
    expect(tdee.coach_cards?.[0]?.kind).toBe('tdee');
    const gap = await run('macros left');
    expect(gap.coach_cards?.[0]?.kind).toBe('macro_gap');
  });
});

describe('export', () => {
  it('neutralises CSV formula injection and isolates ODbL-derived rows in the JSON export', async () => {
    const chicken = await foodId(CHICKEN_COOKED);
    await api.createMeal(userId, { logged_date: TODAY, meal_slot: 'snack', title: '=HYPERLINK("http://evil")', items: [{ food_id: chicken, quantity: 50, unit: 'g' }] });
    const csv = await api.exportCsv(userId, { kind: 'meals', from: TODAY, to: TODAY });
    expect(csv.content).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(csv.content).toContain(`'=HYPERLINK`);

    const offContainer: AppContainer = {
      ...container,
      deps: {
        ...container.deps,
        off: new OpenFoodFactsClient({
          userAgent: 'CadenceTest/1.0 (test@cadence.invalid)',
          fetcher: async () => ({
            status: 200,
            json: <T,>() =>
              ({
                status: 1,
                product: {
                  code: '3017620422003',
                  product_name: 'Hazelnut spread',
                  brands: 'TestBrand',
                  nutriments: { 'energy-kcal_100g': 539, proteins_100g: 6.3, fat_100g: 30.9, carbohydrates_100g: 57.5 },
                },
              }) as T,
          }),
        }),
      },
    };
    const offApi = new CadenceApi(offContainer);
    const found = await offApi.searchFoods(userId, { barcode: '3017620422003' });
    expect(found.results.length).toBeGreaterThan(0);
    const offFood = found.results[0]!;
    await api.createMeal(userId, { logged_date: TODAY, meal_slot: 'snack', items: [{ food_id: offFood.food_id, quantity: 20, unit: 'g' }] });
    const json = await api.exportJson(userId, { from: TODAY, to: TODAY });
    expect(json.odbl_open_food_facts.license).toBe('ODbL-1.0');
    expect(json.odbl_open_food_facts.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(json.data)).not.toContain('Hazelnut spread');
    expect(JSON.stringify(json.odbl_open_food_facts)).toContain('Hazelnut spread');
  });
});

describe('MCP resource server', () => {
  it('answers unauthenticated requests with 401 + RFC 9728 resource metadata', async () => {
    const res = await container.mcp.handle(
      new Request('http://localhost:3000/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
      }),
    );
    expect(res.status).toBe(401);
    const www = res.headers.get('www-authenticate') ?? '';
    expect(www).toMatch(/^Bearer /);
    expect(www).toContain('resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"');

    const meta = (await container.oauthRoutes.protectedResourceMetadata(new Request('http://localhost:3000/.well-known/oauth-protected-resource')).json()) as Record<string, unknown>;
    expect(meta.resource).toBe('http://localhost:3000/api/mcp');
    expect(meta.authorization_servers).toEqual(['http://localhost:3000']);
    const as = (await container.oauthRoutes.authorizationServerMetadata(new Request('http://localhost:3000/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('registers a client in Postgres (DCR) and lists no granted clients before consent', async () => {
    const res = await container.oauthRoutes.register(
      new Request('http://localhost:3000/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Test MCP Client', redirect_uris: ['http://127.0.0.1:8765/callback'], scope: 'nutrition:read nutrition:write' }),
      }),
      { ipKey: 'test' },
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { client_id: string; client_secret?: string };
    expect(body.client_secret).toBeUndefined();
    const stored = await container.oauthStore.findClientByClientId(body.client_id);
    expect(stored?.clientName).toBe('Test MCP Client');
    expect(stored?.expiresAt).not.toBeNull();
  });
});

describe('distributed PostgreSQL rate limiting', () => {
  it('allows up to the limit, then answers 429 with Retry-After and X-RateLimit-* headers, shared across instances', async () => {
    const subject = `probe-user-${randomBytes(4).toString('hex')}`;
    // A second container on the same database stands in for another serverless instance.
    const other = createAppContainer({ pool, now: () => NOW, config: { ...container.config } });
    try {
      for (let i = 1; i <= 10; i++) {
        const c = i % 2 === 0 ? other : container;
        const r = await c.enforceRateLimit('ai:probe', subject);
        expect(r).toMatchObject({ allowed: true, limit: 10, remaining: 10 - i, retryAfterS: 0 });
      }
      const err = await expectAppError(container.enforceRateLimit('ai:probe', subject), 'RATE_LIMITED', 429);
      const res = errorResponse(err);
      expect(res.status).toBe(429);
      const windowEnd = Math.floor(NOW.getTime() / 60_000) * 60 + 60;
      expect(res.headers.get('x-ratelimit-limit')).toBe('10');
      expect(res.headers.get('x-ratelimit-remaining')).toBe('0');
      expect(res.headers.get('x-ratelimit-reset')).toBe(String(windowEnd));
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      const soft = await other.rateLimit('ai:probe', subject);
      expect(soft).toMatchObject({ allowed: false, remaining: 0 });

      const { rows } = await pool.query<{ hits: number }>(`SELECT hits FROM ops.rate_limit_buckets WHERE bucket_key = $1`, [`ai:probe:${subject}`]);
      expect(rows[0]?.hits).toBe(12);
    } finally {
      await other.close();
    }
  });

  it('keys IP buckets by a non-reversible hash and backs the OAuth/MCP RateLimiterPort with Postgres', async () => {
    const ipHash = container.hashClientIp('203.0.113.7');
    expect(ipHash).toMatch(/^[0-9a-f]{32}$/);
    expect(ipHash).not.toContain('203');
    for (let i = 0; i < 15; i++) expect((await container.enforceRateLimit('auth:login', ipHash)).allowed).toBe(true);
    await expectAppError(container.enforceRateLimit('auth:login', ipHash), 'RATE_LIMITED', 429);

    // DCR: `dcr:<ip>` → `oauth:register:<ipHash>` at 10/hour regardless of the caller's window.
    const dcr = await container.rateLimiter.consume('dcr:198.51.100.9', 10, 60 * 60_000);
    expect(dcr).toMatchObject({ allowed: true, limit: 10, remaining: 9 });
    const { rows } = await pool.query<{ bucket_key: string }>(`SELECT bucket_key FROM ops.rate_limit_buckets WHERE bucket_key LIKE 'oauth:register:%'`);
    expect(rows.map((r) => r.bucket_key)).toContain(`oauth:register:${container.hashClientIp('198.51.100.9')}`);
    expect(rows.some((r) => r.bucket_key.includes('198.51.100.9'))).toBe(false);

    // MCP resource server: `mcp:all:<family>` → `mcp:<family>` at 120/min.
    const mcp = await container.rateLimiter.consume('mcp:all:family-1', 120, 60_000);
    expect(mcp).toMatchObject({ allowed: true, limit: 120, remaining: 119 });

    // OAuth token endpoint: rate-limit headers on every response.
    const tokenRes = await container.oauthRoutes.token(
      new Request('http://localhost:3000/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '192.0.2.44' },
        body: 'grant_type=authorization_code&code=bogus',
      }),
    );
    expect(tokenRes.status).toBeGreaterThanOrEqual(400);
    expect(tokenRes.headers.get('x-ratelimit-limit')).toBe('120');
    expect(tokenRes.headers.get('x-ratelimit-remaining')).toBe('119');
  });
});

describe('same-origin CSRF defence', () => {
  const PUBLIC = 'http://localhost:3000';
  const post = (headers: Record<string, string>, path = '/api/v1/meals') =>
    new Request(`${PUBLIC}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'cadence_session=sealed', ...headers }, body: '{}' });

  it('rejects a cross-origin cookie-authenticated POST with 403 CSRF_ORIGIN_MISMATCH', async () => {
    const issue = await container.auth.loginDemoOwner();
    const req = post({ origin: 'https://evil.example', cookie: `${container.auth.cookieName}=${issue.token}` });
    let caught: unknown = null;
    try {
      assertSameOrigin(req, container.config.publicUrl);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AppError);
    const res = errorResponse(caught);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { ok: boolean; error: { code: string } }).error.code).toBe('CSRF_ORIGIN_MISMATCH');

    expect(() => assertSameOrigin(post({ referer: 'https://evil.example/page' }), PUBLIC)).toThrow(AppError);
    expect(() => assertSameOrigin(post({ origin: 'null' }), PUBLIC)).toThrow(AppError);
    expect(() => assertSameOrigin(new Request(`${PUBLIC}/api/v1/meals/x`, { method: 'DELETE', headers: { origin: 'https://evil.example' } }), PUBLIC)).toThrow(AppError);
  });

  it('allows same-origin, preview-host, header-less CLI and Bearer protocol requests', () => {
    expect(() => assertSameOrigin(post({ origin: PUBLIC }), PUBLIC)).not.toThrow();
    expect(() => assertSameOrigin(post({ referer: `${PUBLIC}/nutrition` }), PUBLIC)).not.toThrow();
    expect(() => assertSameOrigin(post({}), PUBLIC)).not.toThrow();
    expect(() =>
      assertSameOrigin(post({ origin: 'https://cadence-git-feature.vercel.app', 'x-forwarded-host': 'cadence-git-feature.vercel.app', 'x-forwarded-proto': 'https' }), PUBLIC),
    ).not.toThrow();
    expect(() => assertSameOrigin(new Request(`${PUBLIC}/api/v1/today`, { headers: { origin: 'https://evil.example' } }), PUBLIC)).not.toThrow();
    expect(() => assertSameOrigin(post({ origin: 'https://evil.example', authorization: 'Bearer x' }, '/api/mcp'), PUBLIC)).not.toThrow();
    expect(() => assertSameOrigin(post({ origin: 'https://evil.example' }, '/oauth/token'), PUBLIC)).not.toThrow();
  });
});

describe('multi-user mode: RLS probe', () => {
  let multi: AppContainer;
  let mApi: CadenceApi;

  beforeAll(() => {
    multi = createAppContainer({ pool, now: () => NOW, config: { ...container.config, mode: 'multi_user' }, mcpJsonResponse: true });
    mApi = new CadenceApi(multi);
  });
  afterAll(async () => {
    await multi?.close();
  });

  it('enables Postgres RLS exactly when the cadence_app role is assumable, and enforces it unconditionally in multi_user production', async () => {
    const { rows } = await pool.query<{ member: boolean }>(`SELECT pg_has_role(current_user, oid, 'MEMBER') AS member FROM pg_roles WHERE rolname = 'cadence_app'`);
    await mApi.goals(userId); // first user transaction triggers the lazy probe
    expect(multi.db.enforcesRls).toBe(rows[0]?.member === true);
    console.info(`[test] multi_user RLS enforcement: ${multi.db.enforcesRls}`);
    expect(container.db.enforcesRls).toBe(false); // single_user mode never switches roles

    const prod = createAppContainer({ pool, now: () => NOW, config: { ...container.config, mode: 'multi_user', appEnv: 'production', demoLoginEnabled: false } });
    try {
      expect(prod.db.enforcesRls).toBe(true);
      const who = await prod.db.withUserTransaction(userId, (tx) => tx.query<{ current_user: string }>('SELECT current_user'));
      expect(who.rows[0]?.current_user).toBe('cadence_app');
    } finally {
      await prod.close();
    }
  });

});

// `auto` = RLS on (self-hosted Postgres 16 with cadence_app); `false` = managed Postgres (Supabase) where isolation
// rests solely on ScopedDb's tenant-scoped queries + composite owner FKs.
describe.each([['auto' as const], [false as const]])('multi-user isolation, invitations and sign-out (enforceRls=%s)', (enforceRls) => {
  let multi: AppContainer;
  let mApi: CadenceApi;

  beforeAll(() => {
    multi = createAppContainer({ pool, now: () => NOW, enforceRls, config: { ...container.config, mode: 'multi_user' }, mcpJsonResponse: true });
    mApi = new CadenceApi(multi);
  });
  afterAll(async () => {
    await multi?.close();
  });

  it('invite → register user B → B cannot see or modify the owner’s data → sign-out-everywhere → revoke invites', async () => {
    const owner = userId;
    const pendingEmail = `pending-${randomBytes(3).toString('hex')}@example.com`;
    const email = `user-b-${randomBytes(3).toString('hex')}@example.com`;
    const invite = await multi.auth.createInvite(owner, { email, role: 'member' });
    const url = new URL(invite.invite_url);
    expect(url.origin + url.pathname).toBe('http://localhost:3000/setup');
    expect(invite.invite_url).toContain('/setup#invite=inv_');
    expect(inviteParams(invite.invite_url).get('email')).toBe(email);
    const inviteToken = inviteTokenOf(invite.invite_url);
    expect(inviteToken).toMatch(/^inv_/);

    await expectAppError(multi.auth.registerUser({ email, password: 'UserB-Password-2026!' }), 'POLICY_DENIED', 403);
    const issueB = await multi.auth.registerUser({ email, password: 'UserB-Password-2026!', invite_token: inviteToken, timezone: 'Europe/Berlin' });
    expect(issueB.user.role).toBe('member');
    const userB = issueB.user.id;
    expect(userB).not.toBe(owner);
    expect((await multi.auth.getCurrentUser(issueB.token))?.user.id).toBe(userB);
    await expectAppError(multi.auth.registerUser({ email: `again-${email}`, password: 'UserB-Password-2026!', invite_token: inviteToken }), 'POLICY_DENIED', 403);

    // Owner-owned fixtures: a meal, a workout, a proposed goal and a BYOM model connection.
    const meal = await mApi.createMeal(owner, { logged_date: TODAY, meal_slot: 'dinner', items: [{ food_id: await foodId(CHICKEN_COOKED), quantity: 100, unit: 'g' }] });
    const workout = await mApi.startWorkout(owner, { title: 'Owner session' }).catch(async () => {
      const { rows: active } = await pool.query<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' LIMIT 1`, [owner]);
      return { session: { id: active[0]!.id } };
    });
    const goal = await mApi.createGoal(owner, { kind: 'nutrition_targets', changes: { energy_kcal: 2500 }, rationale: 'owner proposal' });
    const model = await mApi.createModel(owner, {
      display_name: 'Owner OpenAI',
      purpose: 'chat',
      provider_kind: 'openai_compatible',
      provider_label: 'openai',
      base_url: 'https://api.openai.com/v1',
      model_id: 'gpt-test',
      api_key: 'sk-owner-secret-key',
    });
    const goalId = (goal as { goal: { id: string } }).goal.id;
    const modelId = (model as { id: string }).id;

    // Reads: B sees none of the owner's rows.
    const dayB = await mApi.nutritionDay(userB, { date: TODAY });
    expect(dayB.entries).toHaveLength(0);
    expect(JSON.stringify(await mApi.goals(userB))).not.toContain(goalId);
    expect(JSON.stringify(await mApi.models(userB))).not.toContain(modelId);
    expect(JSON.stringify(await mApi.models(userB))).not.toContain('sk-owner');
    await expectAppError(mApi.workout(userB, workout.session.id), 'NOT_FOUND', 404);

    // Writes: every attempt on the owner's ids is a 404 and leaves the rows untouched.
    await expectAppError(mApi.reviseMeal(userB, meal.entry.id, { expected_revision: 1, changes: [{ op: 'set_title', title: 'pwned' }] }), 'NOT_FOUND', 404);
    await expectAppError(mApi.deleteMeal(userB, meal.entry.id, {}), 'NOT_FOUND', 404);
    await expectAppError(mApi.finishWorkout(userB, workout.session.id, { action: 'finish' }), 'NOT_FOUND', 404);
    await expectAppError(mApi.decideGoal(userB, goalId, { decision: 'approve' }), 'NOT_FOUND', 404);
    await expectAppError(mApi.deleteModel(userB, modelId), 'NOT_FOUND', 404);
    await expectAppError(mApi.probeModel(userB, modelId), 'NOT_FOUND', 404);
    const { rows } = await pool.query<{ title: string | null; deleted_at: Date | null }>(`SELECT title, deleted_at FROM meal_entries WHERE id = $1`, [meal.entry.id]);
    expect(rows[0]).toMatchObject({ deleted_at: null });
    expect(rows[0]?.title).not.toBe('pwned');
    expect((await mApi.workout(owner, workout.session.id)).status).toBe('in_progress');
    expect(JSON.stringify(await mApi.models(owner))).toContain(modelId);

    // Members cannot manage invitations.
    await expectAppError(multi.auth.listInvites(userB), 'POLICY_DENIED', 403);
    await expectAppError(multi.auth.createInvite(userB, { email: 'x@example.com', role: 'member' }), 'POLICY_DENIED', 403);

    // Sign-out-everywhere bumps session_epoch: B's existing cookie is dead immediately.
    const second = await multi.auth.loginWithPassword(email, 'UserB-Password-2026!');
    await multi.auth.logoutSession(userB, { everywhere: true });
    expect(await multi.auth.getCurrentUser(issueB.token)).toBeNull();
    expect(await multi.auth.getCurrentUser(second.token)).toBeNull();
    const fresh = await multi.auth.loginWithPassword(email, 'UserB-Password-2026!');
    expect((await multi.auth.getCurrentUser(fresh.token))?.user.id).toBe(userB);

    // Owner lists invites and revokes an unused one; consumed / already-revoked / foreign invites are 404.
    const pending = await multi.auth.createInvite(owner, { email: pendingEmail, role: 'member' });
    const listed = await multi.auth.listInvites(owner);
    expect(listed.find((i) => i.id === invite.id)).toMatchObject({ status: 'consumed', invited_by: DEMO_EMAIL });
    expect(listed.find((i) => i.id === pending.id)?.status).toBe('pending');
    await expectAppError(multi.auth.revokeInvite(owner, invite.id), 'NOT_FOUND', 404);
    expect(await multi.auth.revokeInvite(owner, pending.id)).toEqual({ id: pending.id, revoked: true });
    await expectAppError(multi.auth.revokeInvite(owner, pending.id), 'NOT_FOUND', 404);
    expect((await multi.auth.listInvites(owner)).find((i) => i.id === pending.id)?.status).toBe('revoked');
    const revokedToken = inviteTokenOf(pending.invite_url);
    await expectAppError(multi.auth.registerUser({ email: pendingEmail, password: 'Pending-Password-2026!', invite_token: revokedToken }), 'POLICY_DENIED', 403);
  });
});

describe('maintenance sweep', () => {
  it('prunes expired rate-limit windows and reports clean counts', async () => {
    await pool.query(
      `INSERT INTO ops.rate_limit_buckets (bucket_key, window_start, expires_at, hits) VALUES ('test:expired', '2026-11-01T00:00:00Z', '2026-11-01T00:01:00Z', 3)`,
    );
    // Seed this test's own live window (relative to the container clock) so it does not depend on earlier specs.
    const liveKey = `ai:probe:maintenance-live-${process.pid}`;
    await pool.query(
      `INSERT INTO ops.rate_limit_buckets (bucket_key, window_start, expires_at, hits) VALUES ($1, $2, $3, 1) ON CONFLICT DO NOTHING`,
      [liveKey, NOW.toISOString(), new Date(NOW.getTime() + 24 * 3600_000).toISOString()],
    );
    const r = await container.runMaintenanceSweep();
    expect(r.rate_limit_buckets_pruned).toBeGreaterThanOrEqual(1);
    for (const k of ['oauth_codes_pruned', 'oauth_tokens_pruned', 'oauth_clients_pruned', 'idempotency_keys_pruned', 'previews_expired', 'undo_notifications_expired'] as const) {
      expect(Number.isInteger(r[k]) && r[k] >= 0).toBe(true);
    }
    const { rows } = await pool.query(`SELECT 1 FROM ops.rate_limit_buckets WHERE bucket_key = 'test:expired'`);
    expect(rows).toHaveLength(0);
    // Live windows survive.
    const { rows: live } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ops.rate_limit_buckets WHERE bucket_key = $1`, [liveKey]);
    expect(live[0]!.n).toBe(1);
  });
});

describe('audit regressions', () => {
  it('blocks in-app agent self-confirmation via confirm_token and omits confirm_token from agent previews (B-1)', async () => {
    const foodRows = await api.searchFoods(userId, { query: 'chicken' });
    const food = foodRows.results[0]!;
    const created = await api.createMeal(userId, { logged_date: TODAY, meal_slot: 'dinner', items: [{ food_id: food.food_id, quantity: 120, unit: 'g' }] });

    const agentPreview = await runTool(
      container.deps,
      { userId, actor: 'agent', channel: 'agent' },
      'meals_revise',
      { meal_entry_id: created.entry.id, expected_revision: 1, changes: [{ op: 'set_meal_slot', meal_slot: 'lunch' }] },
      { channel: 'agent' },
    );
    expect(agentPreview.ok).toBe(true);
    if (!agentPreview.ok) throw new Error('expected ok preview');
    expect(agentPreview.status).toBe('awaiting_confirmation');
    expect(agentPreview.data.confirm_token).toBeUndefined();

    // Even if an MCP confirm_token exists, channel: 'agent' cannot redeem it.
    const reg = await container.oauthRoutes.register(
      new Request('http://localhost:3000/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Regression Client', redirect_uris: ['http://127.0.0.1:8766/callback'], scope: 'nutrition:read nutrition:write' }),
      }),
      { ipKey: 'reg-b1' },
    );
    const { client_id } = (await reg.json()) as { client_id: string };
    const stored = await container.oauthStore.findClientByClientId(client_id);
    const mcpPreview = await runTool(
      container.deps,
      { userId, actor: 'mcp_client', channel: 'mcp', mcpClientRowId: stored!.id },
      'meals_revise',
      { meal_entry_id: created.entry.id, expected_revision: 1, changes: [{ op: 'set_meal_slot', meal_slot: 'lunch' }] },
      { channel: 'mcp' },
    );
    expect(mcpPreview.ok).toBe(true);
    if (!mcpPreview.ok) throw new Error('expected ok mcp preview');
    const mcpToken = mcpPreview.data.confirm_token as string;
    expect(typeof mcpToken).toBe('string');

    const replayViaAgent = await runTool(
      container.deps,
      { userId, actor: 'agent', channel: 'agent' },
      'meals_revise',
      {
        meal_entry_id: created.entry.id,
        expected_revision: 1,
        changes: [{ op: 'set_meal_slot', meal_slot: 'lunch' }],
        confirm_token: mcpToken,
        idempotency_key: `b1-regression-${randomBytes(8).toString('hex')}`,
      },
      { channel: 'agent' },
    );
    expect(replayViaAgent).toMatchObject({ ok: false, error: { code: 'POLICY_DENIED' } });
  });

  /**
   * The connected-apps list compares token expiry with PostgreSQL's `now()`, so its grants cannot use the fixed NOW:
   * they would expire for good 30 days after that date. This app's clock is the database's, moved back by `ageMs`.
   */
  async function appOnDatabaseClock(ageMs = 0): Promise<AppContainer> {
    const { rows } = await pool.query<{ now: Date }>('SELECT now() AS now');
    const issuedAt = new Date(rows[0]!.now.getTime() - ageMs);
    return createAppContainer({ pool, now: () => issuedAt, config: { ...container.config } });
  }

  /** Register a client, approve it as `userId` and exchange the code for access + refresh tokens. */
  async function authorizeMcpClient(app: AppContainer, ipKey: string) {
    const reg = await app.oauthRoutes.register(
      new Request('http://localhost:3000/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Consent Revoke App', redirect_uris: ['http://127.0.0.1:8767/callback'], scope: 'nutrition:read' }),
      }),
      { ipKey },
    );
    const { client_id } = (await reg.json()) as { client_id: string };
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authParams = {
      response_type: 'code',
      client_id,
      redirect_uri: 'http://127.0.0.1:8767/callback',
      scope: 'nutrition:read',
      resource: 'http://localhost:3000/api/mcp',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 's1',
    };
    const v1 = await app.oauth.validateAuthorizationRequest(authParams, { userId });
    expect(v1.ok).toBe(true);
    if (!v1.ok) throw new Error('expected valid request');
    expect(v1.autoApprove).toBe(false);
    const decided = await app.oauth.decideAuthorization({ request: v1.request, userId, decision: 'approve', grantedScopes: ['nutrition:read'] });
    const code = new URL(decided.redirectTo).searchParams.get('code')!;
    const tokRes = await app.oauthRoutes.token(
      new Request('http://localhost:3000/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'http://127.0.0.1:8767/callback',
          client_id,
          code_verifier: verifier,
          resource: 'http://localhost:3000/api/mcp',
        }),
      }),
    );
    expect(tokRes.status).toBe(200);
    return authParams;
  }

  it('revoking an MCP client writes a revoked consent record so subsequent authorization prompts again (M-1)', async () => {
    const app = await appOnDatabaseClock();
    try {
      const appApi = new CadenceApi(app);
      const authParams = await authorizeMcpClient(app, 'reg-m1');

      const v2 = await app.oauth.validateAuthorizationRequest(authParams, { userId });
      expect(v2.ok && v2.autoApprove).toBe(true);

      const clients = await appApi.mcpClients(userId);
      const target = clients.find((c) => c.client_id === authParams.client_id);
      expect(target).toBeDefined();
      await appApi.revokeMcpClient(userId, target!.id);

      const v3 = await app.oauth.validateAuthorizationRequest(authParams, { userId });
      expect(v3.ok).toBe(true);
      if (!v3.ok) throw new Error('expected valid request after revoke');
      expect(v3.autoApprove).toBe(false);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['lists an authorized MCP client an hour before its refresh token expires', REFRESH_TOKEN_TTL_MS - 3600_000, true],
    ['drops an authorized MCP client an hour after its refresh token expires, without a revocation', REFRESH_TOKEN_TTL_MS + 3600_000, false],
  ] as const)('%s', async (_title, ageMs, listed) => {
    const app = await appOnDatabaseClock(ageMs);
    try {
      const { client_id } = await authorizeMcpClient(app, `reg-expiry-${listed}`);
      const clients = await new CadenceApi(app).mcpClients(userId);
      expect(clients.some((c) => c.client_id === client_id)).toBe(listed);
      // The refresh token is still unrevoked either way, so only its age can hide the client.
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM mcp_tokens t JOIN mcp_oauth_clients c ON c.id = t.client_id
          WHERE c.client_id = $1 AND t.token_type = 'refresh' AND t.revoked_at IS NULL`,
        [client_id],
      );
      expect(rows[0]!.n).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('trusts platform client-IP headers only on their platform; spoofed headers cannot rotate the rate-limit identity (MED-3)', () => {
    const keys = ['VERCEL', 'FLY_APP_NAME', 'CADENCE_CLIENT_IP_HEADER', 'CADENCE_TRUSTED_PROXY_HOPS'] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const reqWith = (headers: Record<string, string>) => new Request('http://localhost/', { headers });
    const spoofed = { 'x-forwarded-for': '1.2.3.4, 203.0.113.9', 'x-vercel-forwarded-for': '198.51.100.22', 'cf-connecting-ip': '198.51.100.23', 'fly-client-ip': '198.51.100.24' };
    try {
      for (const k of keys) delete process.env[k];
      // Docker / Railway / bare Node: platform headers are client-controlled → ignored; rightmost XFF hop wins.
      expect(clientIpOf(reqWith({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }))).toBe('203.0.113.9');
      expect(clientIpOf(reqWith(spoofed))).toBe('203.0.113.9');
      expect(clientIpOf(reqWith({ 'x-vercel-forwarded-for': '198.51.100.22', 'x-real-ip': '192.0.2.7' }))).toBe('192.0.2.7');
      expect(clientIpOf(reqWith({ 'cf-connecting-ip': '198.51.100.23' }))).toBe('local');
      process.env.CADENCE_TRUSTED_PROXY_HOPS = '2';
      expect(clientIpOf(reqWith({ 'x-forwarded-for': '9.9.9.9, 1.2.3.4, 203.0.113.9' }))).toBe('1.2.3.4');
      delete process.env.CADENCE_TRUSTED_PROXY_HOPS;

      process.env.VERCEL = '1';
      expect(clientIpOf(reqWith(spoofed))).toBe('198.51.100.22');
      expect(clientIpOf(reqWith({ 'x-real-ip': '192.0.2.8', 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }))).toBe('192.0.2.8');
      delete process.env.VERCEL;

      process.env.FLY_APP_NAME = 'tidemark';
      expect(clientIpOf(reqWith(spoofed))).toBe('198.51.100.24');
      delete process.env.FLY_APP_NAME;

      process.env.CADENCE_CLIENT_IP_HEADER = 'CF-Connecting-IP';
      expect(clientIpOf(reqWith(spoofed))).toBe('198.51.100.23');
      expect(clientIpOf(reqWith({ 'x-forwarded-for': '1.2.3.4' }))).toBe('local');
      process.env.CADENCE_CLIENT_IP_HEADER = 'x-forwarded-for';
      expect(clientIpOf(reqWith(spoofed))).toBe('203.0.113.9');
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it('rejects fractional energy targets like 800.4 kcal with 422 GOAL_FLOOR_VIOLATION (Minor 8)', async () => {
    await expectAppError(api.createGoal(userId, { kind: 'nutrition_targets', mode: 'activate', energy_kcal: 800.4, protein_g: 150 }), 'GOAL_FLOOR_VIOLATION', 422);
  });
});

// ─────────────────────────────────────────── Wave 5.1: usernames, lockout, auth status, Google OIDC, provisioning

const GOOGLE_CLIENT_ID = 'synthetic-client.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = 'synthetic-google-client-secret';

/** Fake Google: an RSA signing key + local JWKS, a token endpoint that enforces PKCE, and a real ID-token verifier. */
const fakeGoogle = (() => {
  let privateKey: CryptoKey;
  let jwks: JWTVerifyGetKey;
  const claimsByCode = new Map<string, Record<string, unknown>>();
  const challengeByCode = new Map<string, string>();
  const tokenRequests: URLSearchParams[] = [];
  return {
    tokenRequests,
    async init() {
      const kp = await generateKeyPair('RS256');
      privateKey = kp.privateKey;
      jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    },
    fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body ?? ''));
      tokenRequests.push(body);
      const code = body.get('code') ?? '';
      const claims = claimsByCode.get(code);
      const verifier = body.get('code_verifier') ?? '';
      if (!claims || pkceChallengeS256(verifier) !== challengeByCode.get(code)) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      claimsByCode.delete(code); // codes are single-use
      const idToken = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return new Response(JSON.stringify({ id_token: idToken, access_token: 'synthetic-access', token_type: 'Bearer' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    verifyIdToken: (idToken: string, opts: { clientId: string; expectedNonce: string }) => verifyGoogleIdToken(idToken, { ...opts, jwks }),
    /** Run start() → (simulated Google consent) → complete() for the given ID-token claims. */
    async signIn(
      g: AppContainer,
      claims: Record<string, unknown>,
      opts: { tamperState?: boolean; tamperCookie?: boolean; wrongNonce?: boolean; next?: string; inviteToken?: string } = {},
    ): Promise<GoogleAuthComplete> {
      const start = await g.googleAuth.start({ next: opts.next ?? '/today', inviteToken: opts.inviteToken });
      const url = new URL(start.authorizeUrl);
      const code = `code-${randomBytes(6).toString('hex')}`;
      challengeByCode.set(code, url.searchParams.get('code_challenge')!);
      claimsByCode.set(code, {
        iss: 'https://accounts.google.com',
        aud: GOOGLE_CLIENT_ID,
        azp: GOOGLE_CLIENT_ID,
        email_verified: true,
        name: 'Google Person',
        nonce: opts.wrongNonce ? 'not-the-login-nonce' : url.searchParams.get('nonce'),
        ...claims,
      });
      const state = url.searchParams.get('state')!;
      return g.googleAuth.complete({
        code,
        state: opts.tamperState ? `${state}x` : state,
        stateCookieValue: opts.tamperCookie ? `${start.stateCookieValue.slice(0, -6)}AAAAAA` : start.stateCookieValue,
      });
    },
  };
})();

function googleContainer(p: Pool, over: Partial<AppConfig> = {}): AppContainer {
  return createAppContainer({
    pool: p,
    now: () => NOW,
    enforceRls: false,
    config: {
      ...container.config,
      mode: 'multi_user',
      appEnv: 'staging',
      googleClientId: GOOGLE_CLIENT_ID,
      googleClientSecret: GOOGLE_CLIENT_SECRET,
      googleOpenSignup: false,
      ...over,
    },
    google: { fetch: fakeGoogle.fetch, verifyIdToken: fakeGoogle.verifyIdToken },
  });
}

async function expectGoogleDenied(p: Promise<unknown>, reason: string): Promise<void> {
  const err = await p.then(() => null).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(GoogleAuthError);
  expect((err as GoogleAuthError).reason).toBe(reason);
}

async function createPasswordUser(c: AppContainer, u: { email?: string; username?: string; password: string; role?: 'admin' | 'member' }): Promise<string> {
  const passwordHash = await hashPassword(u.password);
  return c.db.withSystemTransaction(async (tx) => (await identityRepo.createUser(tx, { email: u.email ?? null, username: u.username ?? null, passwordHash, role: u.role ?? 'member' })).id);
}

beforeAll(async () => {
  await fakeGoogle.init();
});

describe('username login and lockout', () => {
  it('signs in by username (case-insensitive) or email and exposes the username on the session DTO', async () => {
    const hex = randomBytes(3).toString('hex');
    const username = `lifter_${hex}`;
    const email = `lifter-${hex}@example.com`;
    const id = await createPasswordUser(container, { email, username, password: 'Synthetic-Lifter-Pass-1' });
    const byName = await container.auth.loginWithPassword(username.toUpperCase(), 'Synthetic-Lifter-Pass-1');
    expect(byName.user).toMatchObject({ id, username, email });
    expect(toSessionUser(byName.user)).toMatchObject({ user_id: id, username, email, is_demo: false });
    const byEmail = await container.auth.loginWithPassword(` ${email.toUpperCase()} `, 'Synthetic-Lifter-Pass-1');
    expect(byEmail.user.id).toBe(id);
    const unknown = await expectAppError(container.auth.loginWithPassword(`nobody_${hex}`, 'Synthetic-Lifter-Pass-1'), 'UNAUTHENTICATED', 401);
    expect(unknown.message).toBe('Email, username, or password is incorrect');
  });

  it('limits failures per (identifier, IP) pair: 429 for real AND unknown identifiers, while another IP still signs in (MED-2, LOW-2)', async () => {
    const hex = randomBytes(3).toString('hex');
    const username = `pair_${hex}`;
    const email = `pair-${hex}@example.com`;
    const id = await createPasswordUser(container, { email, username, password: 'Synthetic-Pair-Pass-1' });
    const ipA = Buffer.from(container.hashClientIp(`198.51.100.${hex.length}`), 'hex');
    const ipB = Buffer.from(container.hashClientIp('203.0.113.77'), 'hex');
    const ghost = `ghost_${hex}`;
    for (let i = 0; i < 5; i++) {
      const real = await expectAppError(container.auth.loginWithPassword(username, `wrong-password-${i}`, { ipHash: ipA }), 'UNAUTHENTICATED', 401);
      const unknown = await expectAppError(container.auth.loginWithPassword(ghost, `wrong-password-${i}`, { ipHash: ipA }), 'UNAUTHENTICATED', 401);
      expect(real.message).toBe(unknown.message);
    }
    // 6th attempt from the same IP: refused BEFORE the account lookup — even with the right password — and the
    // response for an unknown identifier is byte-identical (no enumeration through the lockout).
    const realLimited = await expectAppError(container.auth.loginWithPassword(username, 'Synthetic-Pair-Pass-1', { ipHash: ipA }), 'RATE_LIMITED', 429);
    const ghostLimited = await expectAppError(container.auth.loginWithPassword(ghost, 'Synthetic-Pair-Pass-1', { ipHash: ipA }), 'RATE_LIMITED', 429);
    expect({ message: realLimited.message, retry: realLimited.retryAfterS }).toEqual({ message: ghostLimited.message, retry: ghostLimited.retryAfterS });
    expect(realLimited.retryAfterS).toBeGreaterThan(0);
    // The pair is (identifier, IP): the same account by email from IP A is a different pair, and so is IP B.
    let row = (await pool.query<{ failed_login_count: number; locked_until: Date | null }>(`SELECT failed_login_count, locked_until FROM users WHERE id = $1`, [id])).rows[0]!;
    expect(row).toEqual({ failed_login_count: 5, locked_until: null });
    const fromB = await container.auth.loginWithPassword(username, 'Synthetic-Pair-Pass-1', { ipHash: ipB });
    expect(fromB.user.id).toBe(id);
    row = (await pool.query<{ failed_login_count: number; locked_until: Date | null }>(`SELECT failed_login_count, locked_until FROM users WHERE id = $1`, [id])).rows[0]!;
    expect(row).toEqual({ failed_login_count: 0, locked_until: null });
    // Bucket keys are HMACs: neither the identifier nor the IP hash is stored in clear.
    const leaked = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ops.rate_limit_buckets WHERE bucket_key LIKE $1 OR bucket_key LIKE $2 OR bucket_key LIKE $3`, [`%${username}%`, `%${ghost}%`, `%${ipA.toString('hex')}%`]);
    expect(leaked.rows[0]!.n).toBe(0);
    expect(container.auth.loginPairKey(username.toUpperCase(), ipA)).toBe(container.auth.loginPairKey(` ${username} `, ipA));
    expect(container.auth.loginPairKey(username, ipA)).not.toBe(container.auth.loginPairKey(username, ipB));
  });

  it('serializes concurrent attempts per pair so the 5-attempt budget cannot be raced', async () => {
    const hex = randomBytes(3).toString('hex');
    const username = `race_${hex}`;
    const id = await createPasswordUser(container, { username, password: 'Synthetic-Race-Pass-1' });
    const ip = Buffer.from(container.hashClientIp(`192.0.2.${hex.charCodeAt(0)}`), 'hex');
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => container.auth.loginWithPassword(username, `wrong-password-${i}`, { ipHash: ip })));
    const codes = attempts.map((a) => (a.status === 'rejected' ? (a.reason as AppError).code : 'OK')).sort();
    expect(codes).toEqual(['RATE_LIMITED', 'RATE_LIMITED', 'RATE_LIMITED', 'UNAUTHENTICATED', 'UNAUTHENTICATED', 'UNAUTHENTICATED', 'UNAUTHENTICATED', 'UNAUTHENTICATED']);
    const { rows } = await pool.query<{ failed_login_count: number }>(`SELECT failed_login_count FROM users WHERE id = $1`, [id]);
    expect(rows[0]!.failed_login_count).toBe(5);
  });

  it('locks an account after 25 distributed failures and answers the generic 401 while locked (no lock oracle)', async () => {
    const hex = randomBytes(3).toString('hex');
    const username = `spray_${hex}`;
    const email = `spray-${hex}@example.com`;
    const id = await createPasswordUser(container, { email, username, password: 'Synthetic-Spray-Pass-1' });
    for (let ip = 0; ip < 5; ip++) {
      const ipHash = Buffer.from(container.hashClientIp(`10.${ip}.0.${hex.charCodeAt(1)}`), 'hex');
      for (let i = 0; i < 5; i++) await expectAppError(container.auth.loginWithPassword(i % 2 ? email : username, `wrong-${ip}-${i}`, { ipHash }), 'UNAUTHENTICATED', 401);
    }
    const { rows } = await pool.query<{ failed_login_count: number; locked_until: Date | null }>(`SELECT failed_login_count, locked_until FROM users WHERE id = $1`, [id]);
    expect(rows[0]!.failed_login_count).toBe(25);
    expect(rows[0]!.locked_until?.getTime()).toBe(NOW.getTime() + 15 * 60_000);
    // A fresh IP with the RIGHT password still gets the same generic 401 as an unknown identifier.
    const fresh = Buffer.from(container.hashClientIp('203.0.113.250'), 'hex');
    const locked = await expectAppError(container.auth.loginWithPassword(username, 'Synthetic-Spray-Pass-1', { ipHash: fresh }), 'UNAUTHENTICATED', 401);
    const unknown = await expectAppError(container.auth.loginWithPassword(`nobody_${hex}`, 'Synthetic-Spray-Pass-1', { ipHash: fresh }), 'UNAUTHENTICATED', 401);
    expect(locked.message).toBe(unknown.message);
    expect(locked.retryAfterS).toBeUndefined();
    const audit = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'auth.login' AND metadata_json->>'reason' = 'locked'`, [id]);
    expect(audit.rows[0]!.n).toBe(1);
  }, 60_000);

  it('registers with an optional lowercase username and rejects a taken one', async () => {
    const m = createAppContainer({ pool, now: () => NOW, enforceRls: false, config: { ...container.config, mode: 'multi_user' } });
    try {
      const hex = randomBytes(3).toString('hex');
      const invite1 = await m.auth.createInvite(userId, { email: `u1-${hex}@example.com`, role: 'member' });
      const t1 = inviteTokenOf(invite1.invite_url);
      const r = await m.auth.registerUser({ email: `u1-${hex}@example.com`, username: `member_${hex}`, password: 'Synthetic-Member-Pass-1', invite_token: t1 });
      expect(r.user.username).toBe(`member_${hex}`);
      const invite2 = await m.auth.createInvite(userId, { email: `u2-${hex}@example.com`, role: 'member' });
      const t2 = inviteTokenOf(invite2.invite_url);
      await expectAppError(m.auth.registerUser({ email: `u2-${hex}@example.com`, username: `MEMBER_${hex}`.toLowerCase(), password: 'Synthetic-Member-Pass-2', invite_token: t2 }), 'USERNAME_TAKEN', 409);
      // The failed registration rolled back: the invite is still redeemable.
      expect((await m.auth.listInvites(userId)).find((i) => i.id === invite2.id)?.status).toBe('pending');
      // Invite expiry is set from the database clock (independent of the pinned app clock).
      const { rows } = await pool.query<{ ok: boolean }>(`SELECT expires_at > now() + interval '6 days' AS ok FROM user_invitations WHERE id = $1`, [invite2.id]);
      expect(rows[0]!.ok).toBe(true);
    } finally {
      await m.close();
    }
  });
});

describe('auth status (GET /api/v1/auth/status)', () => {
  const mk = (over: Partial<AppConfig>, p: Pool = pool) => createAppContainer({ pool: p, now: () => NOW, enforceRls: false, config: { ...container.config, ...over } });

  it('reports dev / staging / production capabilities on a populated instance', async () => {
    const dev = mk({ appEnv: 'development', mode: 'single_user', setupToken: undefined, demoLoginEnabled: true, googleClientId: undefined, googleClientSecret: undefined });
    const staging = mk({ appEnv: 'staging', mode: 'multi_user', setupToken: 'synthetic-setup-token', demoLoginEnabled: true, googleClientId: GOOGLE_CLIENT_ID, googleClientSecret: GOOGLE_CLIENT_SECRET });
    const prod = mk({ appEnv: 'production', mode: 'multi_user', setupToken: undefined, demoLoginEnabled: false, googleClientId: GOOGLE_CLIENT_ID, googleClientSecret: undefined });
    try {
      expect(await new CadenceApi(dev).authStatus()).toEqual({
        env: 'development', mode: 'single_user', demo_login_enabled: true, google_auth_enabled: false, has_owner: true, registration_mode: 'closed', setup_token_required: false,
      });
      // multi_user staging keeps demo login hidden too unless CADENCE_ALLOW_MULTI_USER_DEMO=true (tested in HIGH-1 below).
      expect(await new CadenceApi(staging).authStatus()).toEqual({
        env: 'staging', mode: 'multi_user', demo_login_enabled: false, google_auth_enabled: true, has_owner: true, registration_mode: 'invite_only', setup_token_required: true,
      });
      expect(await new CadenceApi(prod).authStatus()).toEqual({
        env: 'production', mode: 'multi_user', demo_login_enabled: false, google_auth_enabled: false, has_owner: true, registration_mode: 'invite_only', setup_token_required: true,
      });
      expect((await new CadenceApi(prod).health()).env).toBe('production');
      if (process.env.CADENCE_DEMO_LOGIN === undefined) {
        // HIGH-1: demo login defaults ON only in development.
        expect(loadConfig({ appEnv: 'production' }).demoLoginEnabled).toBe(false);
        expect(loadConfig({ appEnv: 'staging' }).demoLoginEnabled).toBe(false);
        expect(loadConfig({ appEnv: 'development' }).demoLoginEnabled).toBe(true);
      }
      // LOW-4: staging requires a setup token even when none is configured.
      const stagingNoToken = mk({ appEnv: 'staging', mode: 'multi_user', setupToken: undefined });
      try {
        expect((await new CadenceApi(stagingNoToken).authStatus()).setup_token_required).toBe(true);
      } finally {
        await stagingNoToken.close();
      }
    } finally {
      await Promise.all([dev.close(), staging.close(), prod.close()]);
    }
  });

  it('fails closed (no initial-owner registration) instead of throwing when the database is unreachable', async () => {
    const dead = createPool({ connectionString: 'postgresql://nobody:nothing@127.0.0.1:1/none', max: 1, connectionTimeoutMillis: 500 });
    const c1 = mk({ appEnv: 'production', mode: 'single_user' }, dead);
    const c2 = mk({ appEnv: 'staging', mode: 'multi_user' }, dead);
    try {
      expect(await new CadenceApi(c1).authStatus()).toMatchObject({ has_owner: true, registration_mode: 'closed' });
      expect(await new CadenceApi(c2).authStatus()).toMatchObject({ has_owner: true, registration_mode: 'invite_only' });
      expect((await new CadenceApi(c1).health()).database).toBe('unreachable');
    } finally {
      await Promise.all([c1.close(), c2.close()]);
      await dead.end();
    }
  });
});

describe('Google OAuth 2.0 + PKCE + OIDC sign-in', () => {
  let g: AppContainer;
  beforeAll(() => {
    g = googleContainer(pool);
  });
  afterAll(async () => {
    await g?.close();
  });

  it('builds a PKCE S256 + nonce authorization request and a short-lived HttpOnly state cookie', async () => {
    const start = await g.googleAuth.start({ next: 'https://evil.example/steal' });
    const url = new URL(start.authorizeUrl);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: 'http://localhost:3000/api/v1/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('state')).not.toBe(url.searchParams.get('nonce'));
    expect(start.stateCookieName).toBe('cadence_google_oauth_dev');
    expect(start.cookieOptions).toEqual({ httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 600 });
    expect(start.stateCookieValue).not.toContain(url.searchParams.get('state')!);
  });

  it('links a verified Gmail account, blocks third-party and pre-registered (unverified) takeover, and signs returning google_sub in (MED-1)', async () => {
    const hex = randomBytes(3).toString('hex');
    const thirdPartyEmail = `third-${hex}@example.com`;
    const thirdId = await createPasswordUser(g, { email: thirdPartyEmail, password: 'Synthetic-Linker-Pass-1' });
    await pool.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [thirdId]);
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `1001${hex}`, email: thirdPartyEmail }), 'account_conflict');

    // Pre-account hijack: an attacker pre-registers victim@gmail.com with a password and never verifies it. The
    // victim's Google sign-in must NOT link into that account (the attacker's password would keep working).
    const preEmail = `victim-${hex}@gmail.com`;
    const preId = await createPasswordUser(g, { email: preEmail, password: 'Attacker-Chosen-Pass-1' });
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `1002${hex}`, email: preEmail }), 'account_conflict');
    expect((await pool.query<{ google_sub: string | null }>(`SELECT google_sub FROM users WHERE id = $1`, [preId])).rows[0]!.google_sub).toBeNull();

    // A passwordless account (e.g. provisioned for Google-only use) has nothing to hijack: it links.
    const passwordlessEmail = `nopass-${hex}@googlemail.com`;
    const passwordlessId = await g.db.withSystemTransaction(async (tx) => (await identityRepo.createUser(tx, { email: passwordlessEmail, role: 'member' })).id);
    const linkedPasswordless = await fakeGoogle.signIn(g, { sub: `1003${hex}`, email: passwordlessEmail });
    expect(linkedPasswordless).toMatchObject({ outcome: 'linked' });
    expect(linkedPasswordless.issue.user.id).toBe(passwordlessId);

    const email = `linker-${hex}@gmail.com`;
    const sub = `1000${hex}`;
    const id = await createPasswordUser(g, { email, password: 'Synthetic-Linker-Pass-1' });
    await pool.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [id]);
    const linked = await fakeGoogle.signIn(g, { sub, email: email.toUpperCase() }, { next: 'https://evil.example/x' });
    expect(linked.outcome).toBe('linked');
    expect(linked.issue.user.id).toBe(id);
    expect(linked.next).toBe('/');
    expect((await g.auth.getCurrentUser(linked.issue.token))?.user.id).toBe(id);
    const last = fakeGoogle.tokenRequests.at(-1)!;
    expect(Object.fromEntries(last)).toMatchObject({ grant_type: 'authorization_code', client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, redirect_uri: 'http://localhost:3000/api/v1/auth/google/callback' });
    const { rows } = await pool.query<{ google_sub: string; email_verified_at: Date | null }>(`SELECT google_sub, email_verified_at FROM users WHERE id = $1`, [id]);
    expect(rows[0]).toMatchObject({ google_sub: sub });
    expect(rows[0]!.email_verified_at).not.toBeNull();

    // Returning user: matched by google_sub even if their Google email changed.
    const again = await fakeGoogle.signIn(g, { sub, email: `renamed-${hex}@example.com` }, { next: '/training?tab=log' });
    expect(again).toMatchObject({ outcome: 'signed_in', next: '/training?tab=log' });
    expect(again.issue.user.id).toBe(id);
    // The password still works alongside Google.
    expect((await g.auth.loginWithPassword(email, 'Synthetic-Linker-Pass-1')).user.id).toBe(id);
    const audit = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'auth.login' AND metadata_json->>'method' = 'google'`, [id]);
    expect(audit.rows[0]!.n).toBe(2);
  });

  it('requires the single-use invite token for Google invited signup and rejects uninvited sign-ups cleanly', async () => {
    const hex = randomBytes(3).toString('hex');
    const invitedEmail = `invited-${hex}@example.com`;
    // On staging the seeded demo owner may not manage invitations (HIGH-1) — mint the invite from a dev container.
    await expectAppError(g.auth.createInvite(userId, { email: invitedEmail, role: 'admin' }), 'POLICY_DENIED', 403);
    const inviter = createAppContainer({ pool, now: () => NOW, enforceRls: false, config: { ...container.config, mode: 'multi_user', appEnv: 'development' } });
    const invite = await inviter.auth.createInvite(userId, { email: invitedEmail, role: 'admin' });
    const inviteToken = inviteTokenOf(invite.invite_url);
    // Having an email matching an invite without holding the invite token must NOT consume or redeem it.
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `2000${hex}`, email: invitedEmail, name: 'Invited Admin' }), 'invite_required');
    const created = await fakeGoogle.signIn(g, { sub: `2000${hex}`, email: invitedEmail, name: 'Invited Admin' }, { inviteToken });
    expect(created.outcome).toBe('created');
    expect(created.issue.user).toMatchObject({ role: 'admin', email: invitedEmail, display_name: 'Invited Admin', username: null });
    expect((await inviter.auth.listInvites(userId)).find((i) => i.id === invite.id)?.status).toBe('consumed');
    await inviter.close();
    // Google-only accounts have no password: password login fails with the generic error (timing-equalised).
    await expectAppError(g.auth.loginWithPassword(invitedEmail, 'any-password-at-all'), 'UNAUTHENTICATED', 401);

    const before = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users`);
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `3000${hex}`, email: `stranger-${hex}@example.com` }), 'invite_required');
    expect((await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users`)).rows[0]!.n).toBe(before.rows[0]!.n);

    const open = googleContainer(pool, { googleOpenSignup: true });
    const single = googleContainer(pool, { mode: 'single_user' });
    try {
      const self = await fakeGoogle.signIn(open, { sub: `4000${hex}`, email: `open-${hex}@example.com` });
      expect(self).toMatchObject({ outcome: 'created' });
      expect(self.issue.user.role).toBe('member');
      await expectGoogleDenied(fakeGoogle.signIn(single, { sub: `5000${hex}`, email: `closed-${hex}@example.com` }), 'registration_closed');
    } finally {
      await Promise.all([open.close(), single.close()]);
    }
  });

  it('rejects invalid state, tampered state cookies, nonce mismatches, unverified emails and disabled accounts', async () => {
    const hex = randomBytes(3).toString('hex');
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `6000${hex}`, email: `s-${hex}@example.com` }, { tamperState: true }), 'invalid_state');
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `6000${hex}`, email: `s-${hex}@example.com` }, { tamperCookie: true }), 'invalid_state');
    await expectGoogleDenied(g.googleAuth.complete({ code: 'x', state: 'y', stateCookieValue: null }), 'invalid_state');
    const start = await g.googleAuth.start({});
    await expectGoogleDenied(g.googleAuth.complete({ code: null, state: new URL(start.authorizeUrl).searchParams.get('state'), stateCookieValue: start.stateCookieValue }), 'missing_code');
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `6000${hex}`, email: `n-${hex}@example.com` }, { wrongNonce: true }), 'invalid_id_token');
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `6000${hex}`, email: `a-${hex}@example.com`, aud: 'another-client' }), 'invalid_id_token');
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `6000${hex}`, email: `u-${hex}@example.com`, email_verified: false }), 'email_unverified');

    const disabledEmail = `disabled-${hex}@example.com`;
    const id = await createPasswordUser(g, { email: disabledEmail, password: 'Synthetic-Disabled-Pass-1' });
    await pool.query(`UPDATE users SET status = 'disabled', google_sub = $2 WHERE id = $1`, [id, `7000${hex}`]);
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `7000${hex}`, email: disabledEmail }), 'account_disabled');
    await expectGoogleDenied(fakeGoogle.signIn(g, { sub: `7001${hex}`, email: disabledEmail }), 'account_disabled');
  });

  it('is disabled (404 → /login?oauth_error=disabled) without a client id and secret', async () => {
    const off = googleContainer(pool, { googleClientSecret: undefined });
    try {
      expect(off.googleAuth.enabled).toBe(false);
      await expectGoogleDenied(off.googleAuth.start({}), 'disabled');
    } finally {
      await off.close();
    }
  });
});

describe('empty instance: bootstrap, fail-closed production setup, owner provisioning', () => {
  const emptyDb = `cadence_app_empty_${process.pid}`;
  const emptyUrl = (() => {
    const u = new URL(baseUrl);
    u.pathname = `/${emptyDb}`;
    return u.toString();
  })();
  let ePool: Pool;
  const opened: AppContainer[] = [];
  const mk = (over: Partial<AppConfig>): AppContainer => {
    const c = googleContainer(ePool, { mode: 'single_user', appEnv: 'development', setupToken: undefined, ...over });
    opened.push(c);
    return c;
  };
  const userCount = async (): Promise<number> => (await ePool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users`)).rows[0]!.n;

  beforeAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${emptyDb} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${emptyDb}`);
    ePool = createPool({ connectionString: emptyUrl, max: 4, applicationName: 'cadence-app-empty-test' });
    await runMigrations(ePool);
  }, 120_000);

  afterAll(async () => {
    await Promise.all(opened.map((c) => c.close()));
    await ePool?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${emptyDb}`);
  }, 60_000);

  it('offers initial-owner setup only while empty; production web setup and Google bootstrap fail closed', async () => {
    const prod = mk({ appEnv: 'production', mode: 'multi_user', demoLoginEnabled: false, googleClientSecret: undefined });
    expect(await new CadenceApi(prod).authStatus()).toEqual({
      env: 'production', mode: 'multi_user', demo_login_enabled: false, google_auth_enabled: false, has_owner: false, registration_mode: 'initial_owner', setup_token_required: true,
    });
    const denied = await expectAppError(prod.auth.registerUser({ email: 'owner@example.com', password: 'Synthetic-Owner-Pass-1' }), 'POLICY_DENIED', 403);
    expect(denied.message).toBe('A setup token or CLI provisioning is required to create the owner account in production');

    const tokened = mk({ appEnv: 'staging', setupToken: 'synthetic-setup-token-1234' });
    await expectAppError(tokened.auth.registerUser({ email: 'owner@example.com', password: 'Synthetic-Owner-Pass-1', setup_token: 'wrong-token' }), 'POLICY_DENIED', 403);
    await expectAppError(tokened.auth.registerUser({ email: 'owner@example.com', password: 'Synthetic-Owner-Pass-1' }), 'POLICY_DENIED', 403);

    await expectGoogleDenied(fakeGoogle.signIn(mk({ appEnv: 'production' }), { sub: '9000001', email: 'g-owner@example.com' }), 'registration_closed');
    await expectGoogleDenied(fakeGoogle.signIn(tokened, { sub: '9000001', email: 'g-owner@example.com' }), 'registration_closed');

    // LOW-4: staging WITHOUT a setup token fails closed too (web setup and Google bootstrap).
    const stagingNoToken = mk({ appEnv: 'staging', mode: 'multi_user' });
    expect(await new CadenceApi(stagingNoToken).authStatus()).toMatchObject({ registration_mode: 'initial_owner', setup_token_required: true });
    const stagingDenied = await expectAppError(stagingNoToken.auth.registerUser({ email: 'owner@example.com', password: 'Synthetic-Owner-Pass-1' }), 'POLICY_DENIED', 403);
    expect(stagingDenied.message).toBe('A setup token or CLI provisioning is required to create the owner account in staging');
    await expectGoogleDenied(fakeGoogle.signIn(stagingNoToken, { sub: '9000003', email: 'g-owner@gmail.com' }), 'registration_closed');
    expect(await userCount()).toBe(0);
  });

  it('dev Google sign-in bootstraps the owner; concurrent first-owner registrations create exactly one owner', async () => {
    const dev = mk({});
    const first = await fakeGoogle.signIn(dev, { sub: '9000002', email: 'g-owner@example.com' });
    expect(first.outcome).toBe('created');
    expect(first.issue.user.role).toBe('owner');
    expect((await new CadenceApi(dev).authStatus()).registration_mode).toBe('closed');
    expect(await dev.db.purgeUser(first.issue.user.id)).toBe(true);

    const results = await Promise.allSettled([
      dev.auth.registerUser({ email: 'race-a@example.com', password: 'Synthetic-Race-Pass-1' }),
      dev.auth.registerUser({ email: 'race-b@example.com', password: 'Synthetic-Race-Pass-2' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'POLICY_DENIED' });
    const winner = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ user: { id: string; role: string } }>).value.user;
    expect(winner.role).toBe('owner');
    expect(await dev.db.purgeUser(winner.id)).toBe(true);
    expect(await userCount()).toBe(0);
  });

  it('provisions the owner from env-style input idempotently, revoking sessions on re-provision', async () => {
    const dev = mk({});
    const r1 = await provisionOwner(ePool, { username: 'Owner_Main', email: 'Owner@Example.com', password: 'Synthetic-Owner-Pass-1', displayName: 'Owner', timezone: 'Europe/Berlin' });
    expect(r1).toMatchObject({ action: 'created', username: 'owner_main' });
    const s1 = await dev.auth.loginWithPassword('OWNER_MAIN', 'Synthetic-Owner-Pass-1');
    expect(s1.user).toMatchObject({ id: r1.userId, role: 'owner', username: 'owner_main', email: 'owner@example.com', timezone: 'Europe/Berlin', display_name: 'Owner' });
    expect(await new CadenceApi(dev).authStatus()).toMatchObject({ has_owner: true, registration_mode: 'closed' });

    // Lock the owner out, then re-provision: new password, lockout cleared, every session revoked.
    await ePool.query(`UPDATE users SET failed_login_count = 5, locked_until = $2 WHERE id = $1`, [r1.userId, new Date(NOW.getTime() + 3600_000)]);
    const r2 = await provisionOwner(ePool, { username: 'owner_main', password: 'Synthetic-Owner-Pass-2' });
    expect(r2).toMatchObject({ action: 'updated', userId: r1.userId, username: 'owner_main' });
    expect(await dev.auth.getCurrentUser(s1.token)).toBeNull();
    await expectAppError(dev.auth.loginWithPassword('owner_main', 'Synthetic-Owner-Pass-1'), 'UNAUTHENTICATED', 401);
    const s2 = await dev.auth.loginWithPassword('owner@example.com', 'Synthetic-Owner-Pass-2');
    expect(s2.user).toMatchObject({ id: r1.userId, timezone: 'Europe/Berlin', display_name: 'Owner' });
    expect((await ePool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE role = 'owner'`)).rows[0]!.n).toBe(1);

    // Changing owner email clears any previously linked Google identity so the old Google user can't regain access.
    await ePool.query(`UPDATE users SET google_sub = 'old-google-sub-123' WHERE id = $1`, [r1.userId]);
    await provisionOwner(ePool, { username: 'owner_main', email: 'owner-rotated@example.com', password: 'Synthetic-Owner-Pass-2' });
    const gRow = await ePool.query<{ google_sub: string | null }>(`SELECT google_sub FROM users WHERE id = $1`, [r1.userId]);
    expect(gRow.rows[0]!.google_sub).toBeNull();

    const audit = await ePool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'auth.provision_owner'`, [r1.userId]);
    expect(audit.rows[0]!.n).toBe(3);

    // Refuses to take another account's identifier; never echoes the password.
    await ePool.query(`INSERT INTO users (email, role) VALUES ('member@example.com', 'member')`);
    await expect(provisionOwner(ePool, { email: 'member@example.com', password: 'Synthetic-Owner-Pass-3' })).rejects.toThrow(/Another account/);
    const short = await provisionOwner(ePool, { username: 'owner_main', password: 'short-pass' }).catch((e: Error) => e);
    expect((short as Error).message).toMatch(/at least 12/);
    expect((short as Error).message).not.toContain('short-pass');
    await expect(provisionOwner(ePool, { password: 'Synthetic-Owner-Pass-3' })).rejects.toThrow(/OWNER_USERNAME/);
  });

  it('re-provisioning the owner revokes MCP tokens and OWNER_EMAIL_VERIFIED marks the email verified (MED-1, MED-4)', async () => {
    const dev = mk({});
    const { rows } = await ePool.query<{ id: string; email_verified_at: Date | null }>(`SELECT id, email_verified_at FROM users WHERE role = 'owner'`);
    const ownerId = rows[0]!.id;
    expect(rows[0]!.email_verified_at).toBeNull(); // the email was rotated in the previous test → verification reset
    await seedMcpToken(ePool, ownerId);
    const s1 = await dev.auth.loginWithPassword('owner_main', 'Synthetic-Owner-Pass-2');
    const r = await provisionOwner(ePool, { username: 'owner_main', password: 'Synthetic-Owner-Pass-4', emailVerified: true });
    expect(r).toMatchObject({ action: 'updated', userId: ownerId });
    expect(await dev.auth.getCurrentUser(s1.token)).toBeNull();
    expect(await activeMcpTokens(ePool, ownerId)).toBe(0);
    const after = await ePool.query<{ email_verified_at: Date | null; reasons: string[] }>(
      `SELECT u.email_verified_at, array(SELECT DISTINCT revoked_reason FROM mcp_tokens WHERE user_id = u.id) AS reasons FROM users u WHERE u.id = $1`,
      [ownerId],
    );
    expect(after.rows[0]!.email_verified_at).not.toBeNull();
    expect(after.rows[0]!.reasons).toEqual(['password_change']);
  });

  it('provisions members and admins from env-style input, never touching the owner (auth:provision-user)', async () => {
    const dev = mk({});
    expect(normalizeUserInput({ username: 'Some_Member', password: 'Synthetic-Member-Pass-1' })).toMatchObject({ username: 'some_member', role: 'member', emailVerified: false });
    expect(() => normalizeUserInput({ username: 'x_owner', password: 'Synthetic-Member-Pass-1', role: 'owner' })).toThrow(/auth:provision-owner/);
    expect(() => normalizeUserInput({ username: 'x_root', password: 'Synthetic-Member-Pass-1', role: 'superuser' })).toThrow(/USER_ROLE/);
    expect(() => normalizeUserInput({ password: 'Synthetic-Member-Pass-1' })).toThrow(/USER_USERNAME/);
    const short = (() => {
      try {
        normalizeUserInput({ username: 'shorty', password: 'tiny-pass' });
        return null;
      } catch (e) {
        return e as Error;
      }
    })();
    expect(short?.message).toMatch(/at least 12/);
    expect(short?.message).not.toContain('tiny-pass');

    const c1 = await provisionUser(ePool, { username: 'Household_One', email: 'Household@Example.com', password: 'Synthetic-House-Pass-1', displayName: 'House', timezone: 'Europe/Paris', emailVerified: true });
    expect(c1).toMatchObject({ action: 'created', username: 'household_one', role: 'member' });
    const s1 = await dev.auth.loginWithPassword('household_one', 'Synthetic-House-Pass-1');
    expect(s1.user).toMatchObject({ id: c1.userId, role: 'member', email: 'household@example.com', timezone: 'Europe/Paris', display_name: 'House' });
    expect((await ePool.query<{ v: Date | null }>(`SELECT email_verified_at AS v FROM users WHERE id = $1`, [c1.userId])).rows[0]!.v).not.toBeNull();

    // Re-provision: promote to admin + new password → every session and MCP token is revoked, the lockout cleared.
    await seedMcpToken(ePool, c1.userId);
    await ePool.query(`UPDATE users SET failed_login_count = 25, locked_until = $2 WHERE id = $1`, [c1.userId, new Date(NOW.getTime() + 3600_000)]);
    const u1 = await provisionUser(ePool, { email: 'household@example.com', password: 'Synthetic-House-Pass-2', role: 'admin' });
    expect(u1).toMatchObject({ action: 'updated', userId: c1.userId, username: 'household_one', role: 'admin' });
    expect(await dev.auth.getCurrentUser(s1.token)).toBeNull();
    expect(await activeMcpTokens(ePool, c1.userId)).toBe(0);
    await expectAppError(dev.auth.loginWithPassword('household_one', 'Synthetic-House-Pass-1'), 'UNAUTHENTICATED', 401);
    expect((await dev.auth.loginWithPassword('household_one', 'Synthetic-House-Pass-2')).user.role).toBe('admin');

    // Never modifies the owner; never merges two different accounts.
    await expect(provisionUser(ePool, { username: 'owner_main', password: 'Synthetic-House-Pass-3' })).rejects.toThrow(/instance owner/);
    await expect(provisionUser(ePool, { username: 'household_one', email: 'member@example.com', password: 'Synthetic-House-Pass-3' })).rejects.toThrow(/two different accounts/);
    const audit = await ePool.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'auth.provision_user'`, [c1.userId]);
    expect(audit.rows[0]!.n).toBe(2);
    expect((await ePool.query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE role = 'owner'`)).rows[0]!.n).toBe(1);
  });

  it('seeds the demo account as a MEMBER once an owner exists, so it can never manage invitations (HIGH-1)', async () => {
    const seeded = await seedDatabase(ePool, { today: TODAY });
    expect(seeded.createdUser).toBe(true);
    const { rows } = await ePool.query<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [seeded.userId]);
    expect(rows[0]!.role).toBe('member');
    const m = mk({ mode: 'multi_user' });
    await expectAppError(m.auth.createInvite(seeded.userId, { email: 'x@example.com', role: 'member' }), 'POLICY_DENIED', 403);
  }, 180_000);
});

// ─────────────────────────────────────────── Track 1: demo guards, invite oversight, user management, model egress

describe('demo login cannot bypass invite-only registration (HIGH-1)', () => {
  it('refuses demo login on multi-user staging unless explicitly allowed, and the demo account can never manage invites or users', async () => {
    const off = createAppContainer({ pool, now: () => NOW, enforceRls: false, config: { ...container.config, demoLoginEnabled: false } });
    const staging = createAppContainer({ pool, now: () => NOW, enforceRls: false, config: { ...container.config, mode: 'multi_user', appEnv: 'staging', demoLoginEnabled: true } });
    const saved = process.env.CADENCE_ALLOW_MULTI_USER_DEMO;
    try {
      await expectAppError(off.auth.loginDemoOwner(), 'POLICY_DENIED', 403);
      delete process.env.CADENCE_ALLOW_MULTI_USER_DEMO;
      await expectAppError(staging.auth.loginDemoOwner(), 'POLICY_DENIED', 403);
      process.env.CADENCE_ALLOW_MULTI_USER_DEMO = 'true';
      const demo = await staging.auth.loginDemoOwner();
      expect(demo.user.email).toBe(DEMO_EMAIL);
      // Even holding the owner role, the demo account cannot mint, list or revoke invitations — or manage users.
      const denied = await expectAppError(staging.auth.createInvite(demo.user.id, { email: 'friend@example.com', role: 'member' }), 'POLICY_DENIED', 403);
      expect(denied.message).toBe('The demo account cannot manage invitations');
      await expectAppError(staging.auth.listInvites(demo.user.id), 'POLICY_DENIED', 403);
      await expectAppError(staging.auth.listUsers(demo.user.id), 'POLICY_DENIED', 403);
    } finally {
      if (saved === undefined) delete process.env.CADENCE_ALLOW_MULTI_USER_DEMO;
      else process.env.CADENCE_ALLOW_MULTI_USER_DEMO = saved;
      await Promise.all([off.close(), staging.close()]);
    }
  });

  it('unconditionally disables demo login and demo password sign-in in production, and gates staging status on opt-in', async () => {
    const keys = ['CADENCE_ENV', 'VERCEL_ENV', 'CADENCE_DEMO_LOGIN', 'CADENCE_ALLOW_MULTI_USER_DEMO'] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const prodForced = createAppContainer({
      pool,
      now: () => NOW,
      enforceRls: false,
      config: { ...container.config, mode: 'multi_user', appEnv: 'production', demoLoginEnabled: true },
    });
    const stagingMulti = createAppContainer({
      pool,
      now: () => NOW,
      enforceRls: false,
      config: { ...container.config, mode: 'multi_user', appEnv: 'staging', demoLoginEnabled: true },
    });
    try {
      process.env.CADENCE_ENV = 'production';
      process.env.CADENCE_DEMO_LOGIN = 'true';
      expect(loadConfig().demoLoginEnabled).toBe(false);

      delete process.env.CADENCE_ENV;
      process.env.VERCEL_ENV = 'production';
      process.env.CADENCE_DEMO_LOGIN = 'true';
      expect(loadConfig().demoLoginEnabled).toBe(false);

      expect((await new CadenceApi(prodForced).authStatus()).demo_login_enabled).toBe(false);
      await expectAppError(prodForced.auth.loginDemoOwner(), 'POLICY_DENIED', 403);
      await expectAppError(prodForced.auth.loginWithPassword(DEMO_EMAIL, DEMO_PASSWORD), 'UNAUTHENTICATED', 401);

      delete process.env.CADENCE_ALLOW_MULTI_USER_DEMO;
      expect((await new CadenceApi(stagingMulti).authStatus()).demo_login_enabled).toBe(false);
      process.env.CADENCE_ALLOW_MULTI_USER_DEMO = 'true';
      expect((await new CadenceApi(stagingMulti).authStatus()).demo_login_enabled).toBe(true);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      await Promise.all([prodForced.close(), stagingMulti.close()]);
    }
  });

  it('treats template placeholders (REPLACE_WITH_… / CHANGE_ME…) as unset secrets', () => {
    const keys = ['CADENCE_SETUP_TOKEN', 'GOOGLE_CLIENT_ID'] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      process.env.CADENCE_SETUP_TOKEN = 'REPLACE_WITH_STAGING_SETUP_TOKEN';
      process.env.GOOGLE_CLIENT_ID = 'REPLACE_WITH_STAGING_CLIENT_ID.apps.googleusercontent.com';
      expect(loadConfig().setupToken).toBeUndefined();
      expect(loadConfig().googleClientId).toBeUndefined();
      process.env.CADENCE_SETUP_TOKEN = 'change_me_please';
      expect(loadConfig().setupToken).toBeUndefined();
      process.env.CADENCE_SETUP_TOKEN = 'synthetic-real-setup-token';
      expect(loadConfig().setupToken).toBe('synthetic-real-setup-token');
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

describe('owner oversight of invitations and owner-only user management (MED-5)', () => {
  let m: AppContainer;
  beforeAll(() => {
    // `auto` → Postgres RLS (cadence_app) backs the admin-scoped invitation queries when the role is assumable.
    m = createAppContainer({ pool, now: () => NOW, config: { ...container.config, mode: 'multi_user', appEnv: 'development' } });
  });
  afterAll(async () => {
    await m?.close();
  });

  it('owner sees and revokes every invitation; admins see/revoke only their own and cannot invite admins', async () => {
    const hex = randomBytes(3).toString('hex');
    const adminName = `admin_${hex}`;
    const adminId = await createPasswordUser(m, { username: adminName, email: `admin-${hex}@example.com`, password: 'Synthetic-Admin-Pass-1', role: 'admin' });
    const memberId = await createPasswordUser(m, { username: `member_${hex}`, password: 'Synthetic-Member-Pass-1' });

    const escalation = await expectAppError(m.auth.createInvite(adminId, { email: `boss-${hex}@example.com`, role: 'admin' }), 'POLICY_DENIED', 403);
    expect(escalation.message).toBe('Only the owner can invite an admin');
    await expectAppError(m.auth.createInvite(memberId, { email: `x-${hex}@example.com`, role: 'member' }), 'POLICY_DENIED', 403);
    const byAdmin = await m.auth.createInvite(adminId, { email: `friend-${hex}@example.com`, role: 'member' });
    expect(byAdmin.invite_url).toMatch(/\/setup#invite=inv_/);
    const byOwner = await m.auth.createInvite(userId, { email: `colleague-${hex}@example.com`, role: 'admin' });

    const adminView = await m.auth.listInvites(adminId);
    expect(adminView.map((i) => i.id)).toContain(byAdmin.id);
    expect(adminView.map((i) => i.id)).not.toContain(byOwner.id);
    expect(adminView.find((i) => i.id === byAdmin.id)?.invited_by).toBe(adminName);

    const ownerView = await m.auth.listInvites(userId);
    expect(ownerView.find((i) => i.id === byAdmin.id)).toMatchObject({ status: 'pending', invited_by: adminName });
    expect(ownerView.find((i) => i.id === byOwner.id)).toMatchObject({ status: 'pending', invited_by: DEMO_EMAIL, role: 'admin' });

    await expectAppError(m.auth.revokeInvite(adminId, byOwner.id), 'NOT_FOUND', 404);
    expect(await m.auth.revokeInvite(userId, byAdmin.id)).toEqual({ id: byAdmin.id, revoked: true });
    await expectAppError(m.auth.revokeInvite(adminId, byAdmin.id), 'NOT_FOUND', 404);
    expect((await m.auth.listInvites(adminId)).find((i) => i.id === byAdmin.id)?.status).toBe('revoked');
    const audit = await pool.query<{ user_id: string }>(`SELECT user_id FROM audit_events WHERE action = 'auth.invite_revoke' AND entity_id = $1`, [byAdmin.id]);
    expect(audit.rows.map((r) => r.user_id)).toEqual([userId]);
    expect(await m.auth.revokeInvite(userId, byOwner.id)).toEqual({ id: byOwner.id, revoked: true });
  });

  it('lists users for the owner only and disables/re-enables accounts (sessions + MCP tokens die on disable)', async () => {
    const hex = randomBytes(3).toString('hex');
    const adminId = await createPasswordUser(m, { username: `mgr_${hex}`, password: 'Synthetic-Admin-Pass-2', role: 'admin' });
    const memberName = `fam_${hex}`;
    const memberId = await createPasswordUser(m, { username: memberName, password: 'Synthetic-Family-Pass-1' });
    const session = await m.auth.loginWithPassword(memberName, 'Synthetic-Family-Pass-1');
    await seedMcpToken(pool, memberId);

    await expectAppError(m.auth.listUsers(adminId), 'POLICY_DENIED', 403);
    await expectAppError(m.auth.listUsers(memberId), 'POLICY_DENIED', 403);
    const users = await m.auth.listUsers(userId);
    expect(users[0]).toMatchObject({ id: userId, role: 'owner', status: 'active' });
    const roles = users.map((u) => u.role);
    expect(roles.lastIndexOf('admin')).toBeLessThan(roles.indexOf('member'));
    expect(users.find((u) => u.id === memberId)).toMatchObject({ username: memberName, role: 'member', status: 'active', email: null });
    expect(JSON.stringify(users)).not.toMatch(/argon2|password_hash|session_epoch/);

    await expectAppError(m.auth.setUserStatus(adminId, memberId, 'disabled'), 'POLICY_DENIED', 403);
    await expectAppError(m.auth.setUserStatus(userId, userId, 'disabled'), 'POLICY_DENIED', 403);
    await expectAppError(m.auth.setUserStatus(userId, 'not-a-uuid', 'disabled'), 'NOT_FOUND', 404);
    await expectAppError(m.auth.setUserStatus(userId, '00000000-0000-4000-8000-000000000000', 'disabled'), 'NOT_FOUND', 404);

    const disabled = await m.auth.setUserStatus(userId, memberId, 'disabled');
    expect(disabled).toMatchObject({ id: memberId, status: 'disabled', role: 'member' });
    expect(await m.auth.getCurrentUser(session.token)).toBeNull();
    expect(await activeMcpTokens(pool, memberId)).toBe(0);
    await expectAppError(m.auth.loginWithPassword(memberName, 'Synthetic-Family-Pass-1', { ipHash: Buffer.from(m.hashClientIp('192.0.2.200'), 'hex') }), 'UNAUTHENTICATED', 401);
    const audit = await pool.query<{ user_id: string; status: string }>(
      `SELECT user_id, metadata_json->>'status' AS status FROM audit_events WHERE action = 'auth.user_status' AND entity_id = $1 ORDER BY created_at, id`,
      [memberId],
    );
    expect(audit.rows).toEqual([{ user_id: userId, status: 'disabled' }]);

    expect(await m.auth.setUserStatus(userId, memberId, 'active')).toMatchObject({ status: 'active' });
    expect((await m.auth.loginWithPassword(memberName, 'Synthetic-Family-Pass-1')).user.id).toBe(memberId);

    await pool.query(`UPDATE users SET status = 'pending_deletion', deletion_requested_at = now() WHERE id = $1`, [adminId]);
    await expectAppError(m.auth.setUserStatus(userId, adminId, 'active'), 'CONFLICT', 409);
  });
});

describe('model egress is role-scoped on multi-user instances', () => {
  it('only the owner or an admin may reach private / LAN model hosts; members always get strict public egress', async () => {
    const multiPrivate = { ...container.config, mode: 'multi_user' as const, allowPrivateModelHosts: true };
    expect(modelEgressProfile(multiPrivate, 'owner')).toBe('model_provider');
    expect(modelEgressProfile(multiPrivate, 'admin')).toBe('model_provider');
    expect(modelEgressProfile(multiPrivate, 'member')).toBe('strict_public');
    expect(modelEgressProfile({ ...multiPrivate, allowPrivateModelHosts: false }, 'owner')).toBe('strict_public');
    expect(modelEgressProfile({ ...multiPrivate, mode: 'single_user' }, 'member')).toBe('model_provider');

    const pm = createAppContainer({ pool, now: () => NOW, enforceRls: false, config: multiPrivate });
    const pmApi = new CadenceApi(pm);
    const hex = randomBytes(3).toString('hex');
    const memberId = await createPasswordUser(pm, { username: `egress_${hex}`, password: 'Synthetic-Egress-Pass-1' });
    const local = { display_name: 'Local Ollama', purpose: 'chat', provider_kind: 'openai_compatible', provider_label: 'ollama', base_url: 'http://127.0.0.1:11434/v1', model_id: 'llama-test' };
    try {
      const denied = await expectAppError(pmApi.createModel(memberId, local), 'POLICY_DENIED', 422);
      expect(denied.message).toMatch(/Only the owner or an admin/);
      const created = (await pmApi.createModel(userId, { ...local, display_name: `Owner Ollama ${hex}` })) as { id: string; data_egress: string };
      expect(created.data_egress).toBe('local_network');
      // A private connection planted for a member (e.g. before this policy) is refused at resolution time too.
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO model_connections (user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress, timeout_ms, max_retries, is_default)
         VALUES ($1, 'Planted', 'chat', 'openai_compatible', 'ollama', 'http://127.0.0.1:11434/v1', 'llama-test', 'local_network', 60000, 0, false) RETURNING id`,
        [memberId],
      );
      await expectAppError(pmApi.probeModel(memberId, rows[0]!.id), 'POLICY_DENIED', 422);
    } finally {
      await pm.close();
    }
  });
});
