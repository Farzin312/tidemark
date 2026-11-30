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
import { createPool, DEMO_EMAIL, resolveDatabaseUrl, runMigrations, seedDatabase, type Pool } from '@cadence/db';
import { OpenFoodFactsClient } from '@cadence/food-sources';
import { AppError, assertSameOrigin, CadenceApi, clientIpOf, createAppContainer, errorResponse, runTool, toSessionUser, type AppContainer, type CommandResponse } from '../index';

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
    await admin.query(`DROP DATABASE IF EXISTS ${testDbName} WITH (FORCE)`);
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

  it('demo login issues a session for the seeded owner; logout-everywhere revokes it', async () => {
    const issue = await container.auth.loginDemoOwner();
    expect(issue.user.id).toBe(userId);
    expect((await container.auth.getCurrentUser(issue.token))?.user.id).toBe(userId);
    await container.auth.logoutSession(userId, { everywhere: true });
    expect(await container.auth.getCurrentUser(issue.token)).toBeNull();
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

  it('enables Postgres RLS exactly when the cadence_app role is assumable', async () => {
    const { rows } = await pool.query<{ member: boolean }>(`SELECT pg_has_role(current_user, oid, 'MEMBER') AS member FROM pg_roles WHERE rolname = 'cadence_app'`);
    await mApi.goals(userId); // first user transaction awaits the startup probe
    expect(multi.db.enforcesRls).toBe(rows[0]?.member === true);
    console.info(`[test] multi_user RLS enforcement: ${multi.db.enforcesRls}`);
    expect(container.db.enforcesRls).toBe(false); // single_user mode never switches roles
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
    expect(url.searchParams.get('email')).toBe(email);
    const inviteToken = url.searchParams.get('invite')!;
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
    expect(listed.find((i) => i.id === invite.id)?.status).toBe('consumed');
    expect(listed.find((i) => i.id === pending.id)?.status).toBe('pending');
    await expectAppError(multi.auth.revokeInvite(owner, invite.id), 'NOT_FOUND', 404);
    expect(await multi.auth.revokeInvite(owner, pending.id)).toEqual({ id: pending.id, revoked: true });
    await expectAppError(multi.auth.revokeInvite(owner, pending.id), 'NOT_FOUND', 404);
    expect((await multi.auth.listInvites(owner)).find((i) => i.id === pending.id)?.status).toBe('revoked');
    const revokedToken = new URL(pending.invite_url).searchParams.get('invite')!;
    await expectAppError(multi.auth.registerUser({ email: pendingEmail, password: 'Pending-Password-2026!', invite_token: revokedToken }), 'POLICY_DENIED', 403);
  });
});

describe('maintenance sweep', () => {
  it('prunes expired rate-limit windows and reports clean counts', async () => {
    await pool.query(
      `INSERT INTO ops.rate_limit_buckets (bucket_key, window_start, expires_at, hits) VALUES ('test:expired', '2026-11-01T00:00:00Z', '2026-11-01T00:01:00Z', 3)`,
    );
    const r = await container.runMaintenanceSweep();
    expect(r.rate_limit_buckets_pruned).toBeGreaterThanOrEqual(1);
    for (const k of ['oauth_codes_pruned', 'oauth_tokens_pruned', 'oauth_clients_pruned', 'idempotency_keys_pruned', 'previews_expired', 'undo_notifications_expired'] as const) {
      expect(Number.isInteger(r[k]) && r[k] >= 0).toBe(true);
    }
    const { rows } = await pool.query(`SELECT 1 FROM ops.rate_limit_buckets WHERE bucket_key = 'test:expired'`);
    expect(rows).toHaveLength(0);
    // Live windows survive.
    const { rows: live } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ops.rate_limit_buckets WHERE bucket_key LIKE 'ai:probe:%'`);
    expect(live[0]!.n).toBeGreaterThan(0);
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

  it('revoking an MCP client writes a revoked consent record so subsequent authorization prompts again (M-1)', async () => {
    const reg = await container.oauthRoutes.register(
      new Request('http://localhost:3000/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Consent Revoke App', redirect_uris: ['http://127.0.0.1:8767/callback'], scope: 'nutrition:read' }),
      }),
      { ipKey: 'reg-m1' },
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
    const v1 = await container.oauth.validateAuthorizationRequest(authParams, { userId });
    expect(v1.ok).toBe(true);
    if (!v1.ok) throw new Error('expected valid request');
    expect(v1.autoApprove).toBe(false);
    const decided = await container.oauth.decideAuthorization({ request: v1.request, userId, decision: 'approve', grantedScopes: ['nutrition:read'] });
    const code = new URL(decided.redirectTo).searchParams.get('code')!;
    const tokRes = await container.oauthRoutes.token(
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

    const v2 = await container.oauth.validateAuthorizationRequest(authParams, { userId });
    expect(v2.ok && v2.autoApprove).toBe(true);

    const clients = await api.mcpClients(userId);
    const target = clients.find((c) => c.client_id === client_id);
    expect(target).toBeDefined();
    await api.revokeMcpClient(userId, target!.id);

    const v3 = await container.oauth.validateAuthorizationRequest(authParams, { userId });
    expect(v3.ok).toBe(true);
    if (!v3.ok) throw new Error('expected valid request after revoke');
    expect(v3.autoApprove).toBe(false);
  });

  it('extracts rightmost trusted X-Forwarded-For hop and prioritizes platform headers (M-3)', () => {
    expect(clientIpOf(new Request('http://localhost/', { headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' } }))).toBe('203.0.113.9');
    expect(
      clientIpOf(new Request('http://localhost/', { headers: { 'x-forwarded-for': '1.2.3.4', 'x-vercel-forwarded-for': '198.51.100.22' } })),
    ).toBe('198.51.100.22');
  });

  it('rejects fractional energy targets like 800.4 kcal with 422 GOAL_FLOOR_VIOLATION (Minor 8)', async () => {
    await expectAppError(api.createGoal(userId, { kind: 'nutrition_targets', mode: 'activate', energy_kcal: 800.4, protein_g: 150 }), 'GOAL_FLOOR_VIOLATION', 422);
  });
});
