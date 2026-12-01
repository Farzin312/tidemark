import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createChatProvider } from '@cadence/agent';
import { HydrationDayDto, StreaksSummaryDto } from '@cadence/contracts';
import { createPool, resolveDatabaseUrl, runMigrations, type Pool } from '@cadence/db';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CadenceApi, createAppContainer, runTool, type AppContainer } from '../index';
import { defaultChatConnectionId, modelFetch, resolveConnection } from '../services/models';

const now = new Date('2026-11-30T17:00:00.000Z');
const today = '2026-11-30';
const database = `cadence_track_a_test_${process.pid}`;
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
  pool = createPool({ connectionString: testUrl.toString(), max: 6 });
  await runMigrations(pool);
  app = createAppContainer({
    pool, now: () => now, enforceRls: true,
    config: {
      appEnv: 'development', nodeEnv: 'test', mode: 'multi_user', databaseUrl: testUrl.toString(),
      publicUrl: 'http://localhost:3000', masterKeyB64: randomBytes(32).toString('base64'),
      sessionSecret: randomBytes(32).toString('base64'), allowPrivateModelHosts: true, offEnabled: false,
    },
  });
  api = new CadenceApi(app);
}, 30_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  if (control) {
    await control.query(`DROP DATABASE IF EXISTS ${database}`);
    await control.end();
  }
});

async function account(role = 'member') {
  const { rows } = await pool.query<{ id: string }>('INSERT INTO users (email, role) VALUES ($1, $2) RETURNING id', [`${randomUUID()}@example.test`, role]);
  const user = rows[0]!.id;
  await pool.query("INSERT INTO profiles (user_id, timezone) VALUES ($1, 'America/New_York')", [user]);
  return user;
}

it('permits only an active owner or admin to manage shared connections under RLS', async () => {
  const [owner, admin, member] = await Promise.all([account('owner'), account('admin'), account()]);
  const key = randomUUID();
  const provider = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401).end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET') {
      res.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
      return;
    }
    let body = '';
    req.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; }).on('end', () => {
      const request = JSON.parse(body) as { messages: { content: unknown }[] };
      const echo = request.messages.some((message) => typeof message.content === 'string' && message.content.startsWith('Call the echo_quantity'));
      const message = echo ? {
        role: 'assistant', content: null,
        tool_calls: [{ id: 'fixture_call', type: 'function', function: { name: 'echo_quantity', arguments: '{"quantity":42,"unit":"g"}' } }],
      } : { role: 'assistant', content: 'hello' };
      res.end(JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ message, finish_reason: echo ? 'tool_calls' : 'stop' }] }));
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  try {
    const raw = {
      scope: 'instance', display_name: 'Shared test provider', purpose: 'chat', provider_label: 'ollama',
      provider_kind: 'openai_compatible', base_url: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      model_id: 'fixture', api_key: key,
    };
    const shared = await api.createModel(owner, raw);
    const second = await api.createModel(admin, { ...raw, display_name: 'Second provider', is_default: true });
    expect(shared).toMatchObject({ scope: 'instance', is_default: true, has_secret: true });
    expect(await api.models(member)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: shared.id, scope: 'instance', is_default: false }),
      expect.objectContaining({ id: second.id, scope: 'instance', is_default: true }),
    ]));
    expect(JSON.stringify(await api.models(member))).not.toContain(key);

    const connection = await app.db.withUserTransaction(member, async (tx) => {
      expect(await defaultChatConnectionId(tx)).toBe(second.id);
      return resolveConnection(tx, app.deps.keyring, second.id, app.config);
    });
    expect(connection.apiKey === key).toBe(true);
    const response = await createChatProvider({ connection, fetchFn: modelFetch(app.config, connection) }).complete({
      messages: [{ role: 'user', content: 'hello' }], toolChoice: 'none',
    });
    expect(response.message.content).toBe('hello');

    await expect(api.updateModel(owner, shared.id, { scope: 'instance', is_default: true, display_name: 'Renamed provider' }))
      .resolves.toMatchObject({ scope: 'instance', is_default: true, display_name: 'Renamed provider' });
    await expect(api.probeModel(admin, shared.id)).resolves.toMatchObject({ ok: true });

    // Each denied operation must fail before making a provider call or modifying stored data.
    for (const operation of [
      () => api.createModel(member, raw),
      () => api.updateModel(member, shared.id, { display_name: 'Denied' }),
      () => api.probeModel(member, shared.id),
      () => api.deleteModel(member, shared.id),
    ]) {
      await expect(operation()).rejects.toMatchObject({ status: 403, code: 'POLICY_DENIED' });
    }
    await pool.query("UPDATE users SET status = 'disabled' WHERE id = $1", [admin]);
    await expect(api.deleteModel(admin, second.id)).rejects.toMatchObject({ status: 403, code: 'POLICY_DENIED' });
    await expect(api.deleteModel(owner, second.id)).resolves.toEqual({ id: second.id, deleted: true });

    const other = await api.createModel(owner, { ...raw, scope: 'user', is_default: false });
    await api.updateSettings(owner, { model_defaults: { chat: other.id } });
    expect((await api.models(owner)).find((model) => model.id === other.id)?.is_default).toBe(true);
    const audit = await pool.query<{ action: string; user_id: string | null }>(
      'SELECT action, user_id FROM audit_events WHERE entity_id = $1 AND actor_ref = $2', [second.id, owner],
    );
    expect(audit.rows).toContainEqual({ action: 'model_connection.delete', user_id: null });
  } finally {
    await new Promise<void>((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

it('reads legacy hydration, serializes concurrent writes and persists the user’s target', async () => {
  const user = await account();
  expect(await api.hydration(user, {})).toMatchObject({ date: today, total_ml: 0, target_ml: 2500 });
  await pool.query(
    "INSERT INTO preferences (user_id, namespace, key, value_json) VALUES ($1, 'hydration', 'log.d20261130', $2::jsonb)",
    [user, JSON.stringify({ water_ml: 125, entries: [{ at: now.toISOString(), water_ml: 125, note: null }] })],
  );
  await api.updateSettings(user, { preferences: { 'hydration.target_ml': 2800 } });
  await Promise.all([api.logHydration(user, { date: today, ml: 250 }), api.logHydration(user, { add_ml: 400 })]);
  const day = HydrationDayDto.parse(await api.hydration(user, { date: today }));
  expect(day).toMatchObject({ total_ml: 775, target_ml: 2800 });
  expect(new Set(day.entries.map((entry) => entry.id)).size).toBe(3);
  expect(day.entries.map((entry) => entry.ml).sort((a, b) => a - b)).toEqual([125, 250, 400]);
  const stored = await pool.query("SELECT key FROM preferences WHERE user_id = $1 AND namespace = 'hydration'", [user]);
  expect(stored.rows).toContainEqual({ key: 'day_2026_11_30' });
  expect((await api.settings(user)).preferences['hydration.day_2026_11_30']).toBeUndefined();
  expect(await api.logHydration(user, { date: today, set_total_ml: 100, target_ml: 3000 })).toMatchObject({
    target_ml: 3000, total_ml: 100, entries: [{ ml: 100 }],
  });
  expect(await api.logHydration(user, { date: today, target_ml: 3200 })).toMatchObject({
    target_ml: 3200, total_ml: 100, entries: [{ ml: 100 }],
  });
});

it('computes calendar streaks from logged days and gates coaching context by OAuth scope', async () => {
  const user = await account();
  await api.updateSettings(user, {
    profile: { birth_year: 1990, sex_for_energy_equations: 'female', height_cm: 172, activity_level: 'active', week_start: 7 },
    preferences: { 'coach_profile.goal_focus': 'performance', 'coach_profile.dietary_notes': 'Avoid peanuts', 'coach_profile.injuries_or_notes': 'Knee notes' },
  });
  await api.createGoal(user, { kind: 'nutrition_targets', mode: 'activate', effective_from: '2026-11-15', protein_g: 20 });
  await api.createGoal(user, { kind: 'training_frequency', mode: 'activate', effective_from: '2026-11-15', sessions_per_week: 2 });
  const food = await api.createFood(user, { name: 'Fixture food', preparation_state: 'as_packaged', per_100g: { energy_kcal: 220, protein_g: 40 } });
  for (const day of ['2026-11-28', '2026-11-29']) {
    await api.createMeal(user, { logged_date: day, meal_slot: 'lunch', items: [{ food_id: food.id, quantity: 100, unit: 'g' }] });
  }
  await pool.query(
    `INSERT INTO workout_sessions (user_id, local_date, user_timezone, started_at, ended_at, status, source_channel)
     SELECT $1, d::date, 'America/New_York', d::timestamptz, d::timestamptz, 'completed', 'manual'
       FROM unnest($2::text[]) d`, [user, ['2026-11-23', '2026-11-27', '2026-11-29']],
  );
  await api.logMeasurement(user, { metric_code: 'body_weight', value: 72, unit: 'kg', measured_at: '2026-11-29T17:00:00Z' });
  const summary = StreaksSummaryDto.parse((await api.today(user, {})).streaks);
  expect(summary).toMatchObject({
    logging_streak_days: 3, longest_logging_streak_days: 3, logged_today: false, streak_at_risk: true,
    nutrition_streak_days: 2, longest_nutrition_streak_days: 2, protein_streak_days: 2,
    training_weeks_streak: 1, sessions_this_week: 1, sessions_target: 2, weigh_in_days_7d: 1, active_days_30d: 4,
  });
  expect(summary.last_7_days.at(-2)).toMatchObject({ has_meal: true, has_workout: true, has_weigh_in: true, kcal: 220, protein_g: 40 });
  expect((await api.calendar(user, { month: '2026-11' })).streaks).toEqual(summary);

  const progress = (scopes: string[]) => runTool(app.deps, { userId: user, actor: 'mcp_client', channel: 'mcp' },
    'progress_summary', { sections: ['profile', 'streaks'] }, { channel: 'mcp', scopes });
  const limited = await progress(['profile:read']);
  expect(limited).toMatchObject({
    ok: true, data: { sections: { profile: { coach_profile: { goal_focus: 'performance', dietary_notes: 'Avoid peanuts' } } } },
  });
  expect(JSON.stringify(limited)).not.toMatch(/latest_weight|birth_year|Knee notes|logging_streak_days/);
  expect(await progress(['profile:read', 'nutrition:read', 'metrics:read', 'training:read', 'goals:read'])).toMatchObject({
    ok: true, data: { sections: { profile: { birth_year: 1990, latest_weight_kg: 72 }, streaks: summary } },
  });
});

it('edits and deletes sets with stable identity and PRs, looks up completed sets and saves a template', async () => {
  const [user, other] = await Promise.all([account(), account()]);
  const { exercise } = await api.createExercise(user, {
    name: 'Fixture press', primary_muscle: 'triceps', equipment: 'dumbbell', load_mode: 'external',
  });
  expect(await api.exercises(other, { q: 'Fixture press' })).toEqual([]);
  const session = await api.startWorkout(user, { title: 'Press' });
  const first = await api.logSets(user, session.session.id, { sets: [{ exercise_id: exercise.id, reps: 5, load: { value: 20, unit: 'kg' } }] });
  const second = await api.logSets(user, session.session.id, { sets: [{ exercise_id: exercise.id, reps: 5, load: { value: 25, unit: 'kg' } }] });
  const [firstId, secondId] = [first.sets[0]!.set_id, second.sets[0]!.set_id];
  expect(second.sets[0]!.pr_flags).toContain('load');
  expect((await api.previousSets(user, { exercise_ids: exercise.id })).by_exercise).toEqual({});
  const edited = await api.updateSet(user, session.session.id, firstId, { weight: 30, load_unit: 'kg', rpe: 8 });
  expect(edited.blocks[0]?.sets[0]).toMatchObject({ id: firstId, input_load: 30, rir: 2 });
  expect(edited.blocks[0]?.sets[1]?.pr_flags).toEqual([]);
  await api.deleteSet(user, session.session.id, firstId);
  const baseline = await api.logSets(user, session.session.id, { sets: [{ exercise_id: exercise.id, reps: 5, load: { value: 27, unit: 'kg' } }] });
  expect(baseline.sets[0]!.pr_flags).toContain('load');
  await api.finishWorkout(user, session.session.id, {});
  const previous = await api.previousSets(user, { exercise_ids: exercise.id });
  expect(previous.by_exercise[exercise.id]).toMatchObject({
    session_id: session.session.id, local_date: today,
    sets: [{ set_index: 1, weight_kg: 25, reps: 5, rpe: null, set_type: 'working' }, { weight_kg: 27 }],
  });
  expect((await api.previousSets(other, { exercise_ids: exercise.id })).by_exercise).toEqual({});
  await expect(api.updateSet(other, session.session.id, secondId, { reps: 3 })).rejects.toMatchObject({ status: 404 });
  await expect(api.deleteSet(other, session.session.id, secondId)).rejects.toMatchObject({ status: 404 });
  const { template } = await api.saveWorkoutTemplate(user, session.session.id, { name: 'Press template', description: 'Saved from logs' });
  expect(template).toMatchObject({
    name: 'Press template', schedule_mode: 'unscheduled',
    days: [{ planned_exercises: [{ exercise_id: exercise.id, sets: 2, reps: 5 }] }],
  });
});
