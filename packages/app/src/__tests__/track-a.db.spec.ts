import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createChatProvider } from '@cadence/agent';
import { GamificationSummaryDto, HydrationDayDto, StreaksSummaryDto, TOOLS, TrainingOverviewDto, TrainingProgramManageOutput, WorkoutTemplateDto, type ToolName } from '@cadence/contracts';
import { createPool, resolveDatabaseUrl, runMigrations, seedCatalog, type Pool } from '@cadence/db';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CadenceApi, createAppContainer, parseMealDump, runTool, type AppContainer } from '../index';
import { resolveFoodText } from '../services/foods';
import { getGamificationSummary } from '../services/gamification';
import { prepareSpecs } from '../services/nutrition';
import type { ToolResult } from '../services/tools';
import { resolveExercise } from '../services/training';
import { defaultChatConnectionId, modelFetch, resolveConnection } from '../services/models';

const now = new Date('2026-11-30T17:00:00.000Z');
const today = '2026-11-30';
const database = `cadence_track_a_test_${process.pid}`;
let control: pg.Client;
let pool: Pool;
let app: AppContainer;
let api: CadenceApi;
let catalogClientId: string;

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
  const client = await pool.query<{ id: string }>(
    `INSERT INTO mcp_oauth_clients (client_id, registration_type, client_name, redirect_uris)
     VALUES ($1, 'dynamic', 'Catalog tests', ARRAY['http://127.0.0.1:9/cb']) RETURNING id`, [randomUUID()],
  );
  catalogClientId = client.rows[0]!.id;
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

it('provides template CRUD, preset installation, legacy hydration and immutable workout plans through CadenceApi', async () => {
  const [user, other] = await Promise.all([account(), account()]);
  await seedCatalog(pool);
  expect(await api.listTemplates(user)).toMatchObject({ active_id: null, templates: [], presets: expect.arrayContaining([expect.objectContaining({ id: 'upper_lower_4' })]) });

  const preset = await api.createTemplate(user, { preset_id: 'upper_lower_4', name: 'Gym program', activate: false });
  expect(preset).toMatchObject({ name: 'Gym program', is_active: false, description: expect.any(String), catch_up_window_days: null });
  expect(preset.days.map((d) => d.name)).toEqual(['Upper A', 'Lower A', 'Upper B', 'Lower B']);
  expect(preset.days[0]!.planned_exercises[0]).toMatchObject({ exercise_name: 'Barbell Bench Press', primary_muscles: ['chest', 'triceps'] });

  const template = await api.createTemplate(user, {
    name: 'My routine', cycle_span_days: 7, drift_policy: 'catch_up_window', catch_up_window_days: 5,
    days: [{ name: 'Strength', day_offset: 4, planned_exercises: [{ exercise_name: 'Kettlebell Swing', sets: 4, reps_min: 8, reps_max: 12, target_rir: 2, rest_s: 90, superset_group: 'swing', notes: 'Brace between sets.' }] }],
  });
  const dayId = template.days[0]!.id;
  const exercise = template.days[0]!.planned_exercises[0]!;
  expect(WorkoutTemplateDto.parse(await api.getTemplate(user, template.id))).toEqual(template);
  expect(await api.listTemplates(user)).toMatchObject({ active_id: template.id, templates: [{ id: template.id }, { id: preset.id }] });
  await expect(api.getTemplate(other, template.id)).rejects.toMatchObject({ status: 404 });

  const { session } = await api.startWorkout(user, { next_planned: true });
  expect(session.plan).toEqual([exercise]);
  const updated = await api.updateTemplate(user, null, {
    id: template.id, name: 'Weekly routine', schedule_mode: 'weekly_fixed', cycle_span_days: 7,
    days: [{ ...template.days[0]!, planned_exercises: [{ ...exercise, sets: 5 }] }],
  });
  expect(updated).toMatchObject({ name: 'Weekly routine', schedule_mode: 'weekly_fixed', catch_up_window_days: 5, days: [{ id: dayId, planned_exercises: [{ sets: 5 }] }] });
  expect((await api.workout(user, session.id)).plan).toEqual([exercise]);
  await expect(api.updateTemplate(user, template.id, { cycle_span_days: 6 })).rejects.toMatchObject({ status: 422 });
  await expect(api.updateTemplate(user, template.id, { schedule_mode: 'rotating_cycle', cycle_span_days: 4 })).rejects.toMatchObject({ status: 422 });

  await pool.query('UPDATE workout_template_days SET planned_exercises = $2::jsonb WHERE id = $1', [dayId, JSON.stringify([
    { exercise_id: exercise.exercise_id, sets: 5 },
    { exercise_slug: 'plank', sets: 3 },
    { exercise_slug: 'retired-seed-exercise', sets: 2 },
  ])]);
  const legacy = await api.getTemplate(user, template.id);
  expect(legacy.days[0]!.planned_exercises).toMatchObject([
    { exercise_name: 'Kettlebell Swing', primary_muscles: ['glutes', 'hamstrings'] },
    { exercise_name: 'Plank', primary_muscles: ['abs'] },
    { exercise_name: 'Retired Seed Exercise', primary_muscles: [] },
  ]);
  expect(TrainingOverviewDto.shape.template.parse((await api.training(user)).template)).toMatchObject({ id: template.id, description: null, is_active: true });

  await expect(api.archiveTemplate(other, template.id)).rejects.toMatchObject({ status: 404 });
  expect(await api.archiveTemplate(user, template.id)).toEqual({ archived: true, template_id: template.id });
  expect(await api.listTemplates(user)).toMatchObject({ active_id: null, templates: [{ id: preset.id, is_active: false }] });
  await expect(api.getTemplate(user, template.id)).rejects.toMatchObject({ status: 404 });
  await expect(api.updateTemplate(user, template.id, { name: 'Archived' })).rejects.toMatchObject({ status: 404 });
  expect(await pool.query("SELECT id FROM audit_events WHERE entity_id = $1 AND action = 'workout_template.archive'", [template.id])).toMatchObject({ rowCount: 1 });
});

it('runs program tool reads and writes with idempotency, confirmation previews and reversible cursor changes', async () => {
  const user = await account();
  await seedCatalog(pool);
  const client = await pool.query<{ id: string }>(
    `INSERT INTO mcp_oauth_clients (client_id, registration_type, client_name, redirect_uris)
     VALUES ($1, 'dynamic', 'Program tests', ARRAY['http://127.0.0.1:9/cb']) RETURNING id`, [randomUUID()],
  );
  const ctx = { userId: user, actor: 'mcp_client', channel: 'mcp', mcpClientRowId: client.rows[0]!.id } as const;
  const tool = (args: object) => runTool(app.deps, ctx, 'training_program_manage', args, { channel: 'mcp', scopes: ['training:read', 'training:write'] });
  const data = (result: ToolResult) => {
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(TrainingProgramManageOutput.safeParse(result.data).success).toBe(true);
    return result.data;
  };

  const firstList = data(await tool({ action: 'list' }));
  expect(firstList).toMatchObject({ active_id: null, templates: [] });
  expect(firstList.presets).toHaveLength(8);
  expect(data(await tool({ action: 'list', include_presets: false }))).toEqual({ action: 'list', active_id: null, templates: [] });

  const install = { action: 'install_preset', preset_id: 'full_body_3', idempotency_key: randomUUID() };
  const installs = await Promise.all([tool(install), tool(install)]);
  expect(data(installs[0]!).template_id).toBe(data(installs[1]!).template_id);
  const installedId = data(installs[0]!).template_id as string;
  expect(data(await tool({ action: 'list' }))).toMatchObject({ active_id: installedId, templates: [{ id: installedId }] });

  const name = 'Zyphlox';
  // Strict identity: an unknown name is never silently auto-created as a custom exercise.
  const silent = await tool({
    action: 'create', name: 'Coach routine', activate: false,
    days: [
      { name: 'Alpha', planned_exercises: [{ exercise_name: name, sets: 2, load_mode: 'bodyweight_only' }] },
      { name: 'Beta', planned_exercises: [{ exercise_name: 'Plank', duration_s: 40 }] },
    ],
  });
  expect(silent).toMatchObject({ ok: false, error: { code: 'AMBIGUOUS_INPUT', details: { unresolved: [
    { day: 'Alpha', path: 'days.0.planned_exercises.0', exercise_name: name, reason: 'unknown_exercise', candidates: [] },
  ] } } });
  expect((await pool.query('SELECT id FROM exercises WHERE user_id = $1', [user])).rowCount).toBe(0);
  const create = await tool({
    action: 'create', name: 'Coach routine', activate: false,
    days: [
      { name: 'Alpha', day_offset: 0, planned_exercises: [{
        exercise_name: name, sets: 2, load_mode: 'bodyweight_only',
        custom_exercise: { primary_muscle: 'full_body', movement_pattern: 'other', equipment: [], load_mode: 'bodyweight_only' },
      }] },
      { name: 'Beta', day_offset: 2, planned_exercises: [{ exercise_name: 'Plank', duration_s: 40 }] },
    ],
  });
  const id = data(create).template_id as string;
  expect(data(create)).toMatchObject({ web_url: expect.stringMatching(/\/training$/) });
  expect(data(create)).not.toHaveProperty('unresolved_exercises');
  const custom = await pool.query('SELECT id, name, primary_muscles, default_load_mode FROM exercises WHERE user_id = $1', [user]);
  expect(custom.rows).toMatchObject([{ name, primary_muscles: ['full_body'], default_load_mode: 'bodyweight_only' }]);
  const exerciseId = custom.rows[0].id;
  expect(data(await tool({ action: 'get', template_id: id }))).toMatchObject({ template: {
    days: [{ planned_exercises: [{ exercise_id: exerciseId, exercise_name: name, sets: 2 }] }, { name: 'Beta' }],
  } });

  const patch = {
    action: 'update', template_id: id,
    days: [
      { name: 'Alpha', day_offset: 0, planned_exercises: [{ exercise_name: name, sets: 5, reps_min: 6, reps_max: 10, target_rir: 2.5, rest_s: 110 }] },
      { name: 'Beta', day_offset: 2, planned_exercises: [{ exercise_name: 'Plank', duration_s: 45 }] },
    ],
  };
  const agent = await runTool(app.deps, { userId: user, actor: 'agent', channel: 'agent' }, 'training_program_manage', patch, { channel: 'agent' });
  expect(agent).toMatchObject({ ok: true, tier: 2, status: 'awaiting_confirmation' });
  expect(data(agent)).toMatchObject({ diff: {
    before: { days: [{ planned_exercises: [{ sets: 2 }] }, { name: 'Beta' }] },
    after: { days: [{ planned_exercises: [{ sets: 5, reps_min: 6, reps_max: 10, target_rir: 2.5, rest_s: 110 }] }, { name: 'Beta' }] },
  } });
  expect((await api.getTemplate(user, id)).days[0]!.planned_exercises[0]!.sets).toBe(2);
  const approved = await api.confirm(user, { tool_invocation_id: data(agent).tool_invocation_id, decision: 'approve' });
  expect(approved.tool_calls).toMatchObject([{ tool_name: 'training_program_manage', status: 'committed' }]);
  expect(data(await tool(patch))).toMatchObject({ template: { days: [
    { planned_exercises: [{ exercise_id: exerciseId, sets: 5, reps_min: 6, reps_max: 10, target_rir: 2.5, rest_s: 110 }] },
    { planned_exercises: [{ duration_s: 45 }] },
  ] } });

  const activated = data(await tool({ action: 'activate', template_id: id }));
  expect(activated).toMatchObject({ template: { is_active: true } });
  expect(await api.listTemplates(user)).toMatchObject({ active_id: id });
  await api.undo(user, activated.undo);
  expect(await api.listTemplates(user)).toMatchObject({ active_id: installedId });
  await tool({ action: 'activate', template_id: id });

  const advanced = data(await tool({ action: 'advance', template_id: id, advance_direction: 'next' }));
  expect(advanced).toMatchObject({ template: { next_cycle_position: 2, cycle_number: 1 } });
  await api.undo(user, advanced.undo);
  expect(await api.getTemplate(user, id)).toMatchObject({ next_cycle_position: 1, cycle_number: 1 });

  // Top-level defer (MCP parity with the web Defer action): shifts the anchor, keeps the cursor, and is undoable.
  const beforeDefer = await api.getTemplate(user, id);
  expect((await tool({ action: 'defer', template_id: id })).ok).toBe(false);
  expect((await tool({ action: 'advance', template_id: id, defer_days: 2 })).ok).toBe(false);
  const deferred = data(await tool({ action: 'defer', template_id: id, defer_days: 2, idempotency_key: randomUUID() }));
  expect(deferred).toMatchObject({
    action: 'defer', template: { next_cycle_position: beforeDefer.next_cycle_position, cycle_number: beforeDefer.cycle_number },
    undo: expect.anything(), web_url: expect.stringMatching(/\/training$/),
  });
  expect((deferred.template as { anchor_date: string }).anchor_date > beforeDefer.anchor_date).toBe(true);
  await api.undo(user, deferred.undo);
  expect(await api.getTemplate(user, id)).toMatchObject({ anchor_date: beforeDefer.anchor_date, next_cycle_position: beforeDefer.next_cycle_position });

  const archive = { action: 'archive', template_id: id };
  const preview = await tool(archive);
  expect(preview).toMatchObject({ ok: true, status: 'awaiting_confirmation', tier: 2 });
  const previewData = data(preview);
  expect(previewData).toMatchObject({
    confirm_token: expect.stringMatching(/^cf_/),
    diff: { before: { name: 'Coach routine', is_active: true, archived: false }, after: { is_active: false, archived: true } },
  });
  expect(await api.listTemplates(user)).toMatchObject({ active_id: id });
  await expect(tool({ ...archive, confirm_token: previewData.confirm_token })).resolves.toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  const archived = data(await tool({ ...archive, confirm_token: previewData.confirm_token, idempotency_key: randomUUID() }));
  expect(archived).toMatchObject({ archived: true, template_id: id });
  expect(await api.listTemplates(user)).toMatchObject({ active_id: null, templates: [{ id: installedId }] });
  await api.undo(user, archived.undo);
  expect(await api.listTemplates(user)).toMatchObject({ active_id: id });
  await expect(api.undo(user, archived.undo)).rejects.toMatchObject({ code: 'STATE_MISMATCH' });

  const split = await api.command(user, { text: 'my split', offline_only: true });
  expect(split.message).toContain('Alpha → Beta');
  const routines = await api.command(user, { text: 'programs', offline_only: true });
  expect(routines.message).toContain('Full Body Foundations');
});

it('confirms a workout plan larger than the tool invocation audit input limit', async () => {
  const user = await account();
  const { exercise } = await api.createExercise(user, { name: 'Fixture exercise', primary_muscle: 'full_body' });
  const days = Array.from({ length: 5 }, (_, i) => ({
    name: `Day ${i + 1}`,
    planned_exercises: Array.from({ length: 20 }, () => ({ exercise_id: exercise.id, notes: 'x'.repeat(300) })),
  }));
  const staged = await runTool(app.deps, { userId: user, actor: 'agent', channel: 'agent' }, 'training_program_manage', {
    action: 'create', name: 'Large plan', days,
  }, { channel: 'agent' });
  expect(staged).toMatchObject({ ok: true, status: 'awaiting_confirmation' });
  if (!staged.ok) throw new Error(staged.error.message);
  expect(await api.listTemplates(user)).toMatchObject({ templates: [] });
  const confirmation = await api.confirm(user, { tool_invocation_id: staged.invocationId });
  expect(confirmation.tool_calls).toMatchObject([{ tool_name: 'training_program_manage', status: 'committed' }]);
  const { templates } = await api.listTemplates(user);
  expect(templates[0]!.days.map((day) => day.planned_exercises.length)).toEqual([20, 20, 20, 20, 20]);
});

async function catalogTool(userId: string, name: ToolName, args: object) {
  const result = await runTool(app.deps, { userId, actor: 'mcp_client', channel: 'mcp', mcpClientRowId: catalogClientId }, name, args, {
    channel: 'mcp', scopes: ['nutrition:read', 'nutrition:write', 'training:read', 'training:write'],
  });
  if (!result.ok) throw new Error(JSON.stringify({ name, error: result.error }));
  const output = TOOLS[name].output.safeParse(result.data);
  if (!output.success) throw new Error(`${name}: ${output.error.message}`);
  return result;
}

it('reads working-set volume and historical muscle dates, then confirms an owned workout deletion', async () => {
  const user = await account();
  const other = await account();
  const { exercise: row } = await api.createExercise(user, {
    name: 'Fixture training row', primary_muscle: 'lats', secondary_muscles: ['lats', 'biceps'],
  });
  await pool.query("UPDATE exercises SET primary_muscles = ARRAY['lats', 'upper_back'] WHERE id = $1", [row.id]);
  const { exercise: squat } = await api.createExercise(user, { name: 'Fixture training squat', primary_muscle: 'quadriceps' });
  const old = (await api.startWorkout(user, { title: 'Older workout', started_at: '2026-11-20T13:00:00Z' })).session;
  const working = { reps: 5, load: { value: 100, unit: 'kg' } };
  await api.logSets(user, old.id, { sets: [{ exercise_id: squat.id, ...working }] });
  await api.finishWorkout(user, old.id, { ended_at: '2026-11-20T14:00:00Z' });
  const recent = (await api.startWorkout(user, { title: 'Recent workout', started_at: '2026-11-29T13:00:00Z' })).session;
  await api.logSets(user, recent.id, { sets: [
    { exercise_id: row.id, ...working }, { exercise_id: row.id, ...working, set_type: 'warmup' },
    { exercise_id: row.id, ...working, completed: false },
  ] });
  expect((await api.training(user)).weekly_total_sets).toBe(0);
  await api.finishWorkout(user, recent.id, { ended_at: '2026-11-29T14:00:00Z' });
  await api.logCardio(user, { activity_type: 'walk', duration_s: 600, distance: { value: 1, unit: 'km' } });
  const before = TrainingOverviewDto.parse(await api.training(user));
  expect(before).toMatchObject({
    weekly_total_sets: 1, weekly_total_volume_kg: 500, weekly_sets_by_muscle: {}, sessions_last_7d: 1,
    cardio_last_7d: { sessions: 1, moving_s: 600, distance_m: 1000 },
    muscle_volume_7d: expect.arrayContaining([
      expect.objectContaining({ muscle: 'lats', sets: 1, secondary_sets: 0, volume_kg: 500, last_trained_date: '2026-11-29',
        exercises: [{ exercise_id: row.id, exercise_name: 'Fixture training row', sets: 1, volume_kg: 500 }] }),
      expect.objectContaining({ muscle: 'biceps', sets: 0, secondary_sets: 1, last_trained_date: null }),
      expect.objectContaining({ muscle: 'quadriceps', sets: 0, last_trained_date: '2026-11-20', exercises: [] }),
    ]),
  });
  expect((await catalogTool(user, 'workouts_query', { action: 'weekly_volume' })).data).toMatchObject({
    action: 'weekly_volume', weekly_total_sets: 1, muscles: before.muscle_volume_7d,
  });
  await expect(api.command(user, { text: 'How many sets this week?', offline_only: true }))
    .resolves.toMatchObject({ message: expect.stringContaining('1 working set') });
  await expect(api.updateWorkoutSession(user, recent.id, { title: null, local_date: '2026-11-30', session_rpe: 8 })).resolves.toMatchObject({
    title: null, session_rpe: 8, local_date: '2026-11-30', started_at: '2026-11-30T13:00:00.000Z', ended_at: '2026-11-30T14:00:00.000Z',
  });
  expect((await api.training(user)).weekly_sets_by_muscle).toEqual({ lats: 1, upper_back: 1 });
  await expect(api.archiveExercise(other, row.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  const archive = { action: 'archive', exercise_id: row.id, idempotency_key: randomUUID() };
  const archivePreview = await catalogTool(user, 'exercises_manage', archive);
  expect(archivePreview.status).toBe('awaiting_confirmation');
  await catalogTool(user, 'exercises_manage', { ...archive, confirm_token: archivePreview.data.confirm_token });
  await expect(api.getExercise(user, row.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect((await api.training(user)).weekly_total_sets).toBe(1);
  const deletion = { action: 'delete', session_ids: [recent.id], idempotency_key: randomUUID() };
  const preview = await catalogTool(user, 'workout_finish', deletion);
  expect(preview).toMatchObject({ status: 'awaiting_confirmation', tier: 2 });
  expect((await api.workout(user, recent.id)).status).toBe('completed');
  expect((await catalogTool(user, 'workout_finish', { ...deletion, confirm_token: preview.data.confirm_token })).data)
    .toMatchObject({ deleted_ids: [recent.id], count: 1 });
  await expect(api.workout(user, recent.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(await api.deleteWorkoutSessions(other, { session_ids: [old.id] })).toEqual({ deleted_ids: [], count: 0 });
});

it('bulk logs cardio, recomputes patched metrics and keeps bulk removal behind approval', async () => {
  const user = await account();
  const other = await account();
  await api.logMeasurement(user, { metric_code: 'body_weight', value: 80, unit: 'kg' });
  const bulk = await catalogTool(user, 'cardio_log', {
    op: 'bulk_log', idempotency_key: randomUUID(), items: [
      { activity_type: 'walk', duration_s: 600, avg_heart_rate: 140, max_heart_rate: 170, notes: 'Old notes' },
      { activity_type: 'indoor_cycle', duration_s: 900 },
    ],
  });
  const [move, stationary] = bulk.data.activities as { cardio_activity_id: string }[];
  const id = move!.cardio_activity_id;
  await expect(api.updateCardio(user, id, { max_heart_rate: 130 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(api.updateCardio(other, id, { notes: null })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  const patch = {
    op: 'update', cardio_activity_id: id, idempotency_key: randomUUID(),
    activity_type: 'cycle', duration_s: 1200, distance: { value: 5, unit: 'km' }, started_at: '2026-11-30T01:30:00Z', notes: null,
  };
  const preview = await catalogTool(user, 'cardio_log', patch);
  expect(preview.status).toBe('awaiting_confirmation');
  expect((await catalogTool(user, 'cardio_log', { ...patch, confirm_token: preview.data.confirm_token })).data).toMatchObject({
    local_date: '2026-11-29', distance_m: 5000, avg_pace_s_per_km: 240, energy_kcal_estimate: 200,
  });
  await expect(api.updateCardio(user, id, { distance: null, avg_heart_rate: null })).resolves.toMatchObject({
    activity_type: 'cycle', notes: null, avg_heart_rate: null, max_heart_rate: 170, distance_m: null, avg_pace_s_per_km: null,
  });
  const otherActivity = (await api.logCardio(other, { activity_type: 'walk', duration_s: 500 })).activity;
  const deletion = await catalogTool(user, 'cardio_log', { op: 'bulk_delete', cardio_activity_ids: [id, stationary!.cardio_activity_id, otherActivity.id] });
  expect(deletion).toMatchObject({ status: 'proposal_created', tier: 3 });
  expect((await api.cardio(user, {})).activities).toHaveLength(2);
  await api.confirm(user, { tool_invocation_id: deletion.invocationId });
  expect((await api.cardio(user, {})).activities).toHaveLength(0);
  expect((await api.cardio(other, {})).activities).toHaveLength(1);
  expect(await api.deleteCardioBulk(user, { ids: [id, otherActivity.id] })).toEqual({ deleted_ids: [], count: 0 });
});

it('batches ordered exercise searches, matching movement and subtype while tolerating typos', async () => {
  const user = await account();
  await seedCatalog(pool);
  const { exercise: incline } = await api.createExercise(user, { name: 'Incline Dumbbell Curl', primary_muscle: 'biceps' });
  const { exercise: preacher } = await api.createExercise(user, { name: 'Dumbbell Preacher Curl', primary_muscle: 'biceps' });
  expect(await api.exercises(user, { q: 'incline curl' })).toMatchObject([{ exercise_id: incline.id }]);
  expect(await api.exercises(user, { q: 'preacher curl' })).toMatchObject([{ exercise_id: preacher.id }]);
  const single = await catalogTool(user, 'exercises_search', { query: 'banch press', limit: 2, include_variants: false });
  expect((single.data.results as unknown[])[0]).toMatchObject({ slug: 'barbell-bench-press' });
  expect(single.data).not.toHaveProperty('results_by_query');

  const batch = await catalogTool(user, 'exercises_search', {
    queries: [' incline curl ', 'preacher curl', 'banch press', 'bench press', 'pendlay row', 'upright row', 'floor press', 'spider curl', 'not a real lift'],
    limit: 2, include_variants: false,
  });
  expect(batch.data.results_by_query).toEqual([
    { query: 'incline curl', results: [expect.objectContaining({ exercise_id: incline.id })] },
    { query: 'preacher curl', results: [expect.objectContaining({ exercise_id: preacher.id })] },
    { query: 'banch press', results: single.data.results },
    { query: 'bench press', results: [expect.objectContaining({ slug: 'barbell-bench-press', match_type: 'alias' }), expect.objectContaining({ slug: 'dumbbell-bench-press' })] },
    { query: 'pendlay row', results: [expect.objectContaining({ slug: 'barbell-row', match_type: 'alias' })] },
    { query: 'upright row', results: [] },
    { query: 'floor press', results: [] },
    { query: 'spider curl', results: [] },
    { query: 'not a real lift', results: [] },
  ]);
  const flat = batch.data.results as { exercise_id: string; variants?: unknown }[];
  expect(flat.slice(0, 2).map((hit) => hit.exercise_id)).toEqual([incline.id, preacher.id]);
  expect(new Set(flat.map((hit) => hit.exercise_id)).size).toBe(flat.length);
  expect(flat.every((hit) => hit.variants === undefined)).toBe(true);

  const filtered = await catalogTool(user, 'exercises_search', { queries: ['banch press', 'bench press'], equipment: 'barbell', limit: 1 });
  expect(filtered.data).toMatchObject({
    results: [{ slug: 'barbell-bench-press', variants: expect.any(Array) }],
    results_by_query: [{ results: [{ slug: 'barbell-bench-press' }] }, { results: [{ slug: 'barbell-bench-press' }] }],
  });
});

it('includes the logged date targets and remaining estimated macros in a meal receipt', async () => {
  const user = await account();
  const date = '2026-11-29';
  await api.createGoal(user, { kind: 'nutrition_targets', mode: 'activate', effective_from: date, energy_kcal: 2000, protein_g: 100 });
  const known = await api.createFood(user, { name: 'Known meal item', per_100g: { energy_kcal: 110, protein_g: 10 } });
  const estimated = await api.createFood(user, {
    name: 'Estimated meal item', per_100g: { energy_kcal: 255, protein_g: 15 }, is_estimated: true, source_note: 'Menu estimate',
  });
  const commit = async (logged_date: string) => {
    const preview = await catalogTool(user, 'meals_preview_log', { logged_date, items: [
      { food_id: known.id, quantity: 100, unit: 'g' }, { food_id: estimated.id, quantity: 100, unit: 'g' },
    ] });
    const args = { preview_token: preview.data.preview_token, idempotency_key: randomUUID() };
    const saved = await catalogTool(user, 'meals_commit_log', args);
    expect((await catalogTool(user, 'meals_commit_log', args)).data).toEqual(saved.data);
    return saved.data;
  };
  expect(await commit('2026-11-28')).toMatchObject({
    day_targets: null,
    day_remaining: { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null },
  });
  expect(await commit(date)).toMatchObject({
    logged_date: date,
    day_totals: { energy_kcal: 110, estimated_totals: { energy_kcal: 255 } },
    day_targets: { energy_kcal: 2000, protein_g: 100 },
    day_remaining: { energy_kcal: 1635, protein_g: 75, carbohydrate_g: null, fat_g: null },
  });
  await api.createGoal(user, { kind: 'nutrition_targets', mode: 'activate', effective_from: today, energy_kcal: 2400 });
  await commit(today);
  expect(await api.today(user, {})).toMatchObject({ nutrition: { remaining: { energy_kcal: 2035 } } });
});

it('logs hydration at Tier 1 with the nutrition scope, idempotency and audit', async () => {
  const user = await account();
  const ctx = { userId: user, actor: 'mcp_client', channel: 'mcp', mcpClientRowId: catalogClientId } as const;
  const date = '2026-11-29';
  const args = { action: 'log_hydration', date, water_ml: 500, sodium_mg: 120, potassium_mg: 60, magnesium_mg: 20, note: 'After training', idempotency_key: randomUUID() };
  await expect(runTool(app.deps, ctx, 'preferences_manage', args, { channel: 'mcp', scopes: ['profile:read', 'nutrition:read'] }))
    .resolves.toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } });
  const log = (body: object) => runTool(app.deps, ctx, 'preferences_manage', body, { channel: 'mcp', scopes: ['nutrition:write'] });
  const receipt = { status: 'committed', action: 'log_hydration', hydration: { date, water_ml: 500, sodium_mg: 120, potassium_mg: 60, magnesium_mg: 20, target_ml: 2500 } };
  const logs = await Promise.all([log(args), log(args)]);
  for (const saved of logs) {
    expect(saved).toMatchObject({ ok: true, tier: 1, status: 'committed', data: receipt });
    if (saved.ok) expect(TOOLS.preferences_manage.output.parse(saved.data)).toEqual(receipt);
  }
  await expect(log({ ...args, water_ml: 501 })).resolves.toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  expect(await api.hydration(user, { date })).toMatchObject({ total_ml: 500, entries: [{ ml: 500 }] });
  await expect(log({ action: 'log_hydration', date, set_total_ml: 250, idempotency_key: randomUUID() }))
    .resolves.toMatchObject({ ok: true, tier: 1, data: { hydration: { water_ml: 250, sodium_mg: 120 } } });
  const audit = await pool.query(
    'SELECT action, mcp_client_id, metadata_json FROM audit_events WHERE user_id = $1 AND action LIKE $2 ORDER BY action', [user, 'hydration.%'],
  );
  expect(audit.rows).toMatchObject([
    { action: 'hydration.log', mcp_client_id: catalogClientId, metadata_json: { note: 'After training' } },
    { action: 'hydration.set_total', mcp_client_id: catalogClientId, metadata_json: { date, previous_ml: 500, total_ml: 250 } },
  ]);
  const staged = await runTool(app.deps, { userId: user, actor: 'agent', channel: 'agent' }, 'preferences_manage', {
    action: 'log_hydration', water_ml: 200, idempotency_key: randomUUID(),
  }, { channel: 'agent', autoExecuteTier1: true, runTainted: true });
  expect(staged).toMatchObject({ ok: true, tier: 2, status: 'awaiting_confirmation' });
  if (!staged.ok) throw new Error(staged.error.message);
  expect(TOOLS.preferences_manage.output.parse(staged.data)).toMatchObject({ action: 'log_hydration', hydration: { water_ml: 200 } });
  expect(await api.hydration(user, {})).toMatchObject({ total_ml: 0 });
  await api.confirm(user, { tool_invocation_id: staged.invocationId });
  expect(await api.hydration(user, {})).toMatchObject({ total_ml: 200 });
});

it('routes BYOM hydration to the shared tools and sends the verified Tide context', async () => {
  const user = await account('admin');
  await api.updateSettings(user, {
    profile: { sex_for_energy_equations: 'female' },
    preferences: { 'mascot.gender': 'girl', 'mascot.kit': 'tangerine', 'mascot.title': 'Tide Captain', 'agent.auto_execute_tier1': true },
  });
  const prompts: string[] = [];
  const provider = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; }).on('end', () => {
      const request = JSON.parse(body) as { messages: { role: string; content: string }[] };
      const { messages } = request;
      prompts.push(messages.find((message) => message.role === 'system')?.content ?? '');
      const read = messages.find((message) => message.role === 'user')?.content.startsWith('How much');
      const toolResult = messages.find((message) => message.role === 'tool');
      const [name, args] = toolResult
        ? ['present_summary', { text: 'Hydration: 500 ml water and 120 mg sodium.' }]
        : read ? ['progress_summary', { period: 'today', sections: ['nutrition'] }]
        : ['preferences_manage', { action: 'log_hydration', water_ml: 500, sodium_mg: 120, note: 'After training', idempotency_key: randomUUID() }];
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{
        message: { role: 'assistant', content: null, tool_calls: [{
          id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) },
        }] },
        finish_reason: 'tool_calls',
      }] }));
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  try {
    await api.createModel(user, {
      display_name: 'Hydration fixture', purpose: 'chat', provider_label: 'ollama', provider_kind: 'openai_compatible',
      base_url: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`, model_id: 'fixture', is_default: true,
    });
    const logged = await api.command(user, { channel: 'chat', text: 'Log 500ml water with 120mg sodium after training' });
    expect(logged).toMatchObject({
      provider_mode: 'byom', status: 'completed', tool_calls: [{ tool_name: 'preferences_manage', risk_tier: 1 }],
    });
    expect(await api.hydration(user, {})).toMatchObject({ total_ml: 500, sodium_mg: 120 });
    const read = await api.command(user, { channel: 'chat', text: 'How much water did I drink?' });
    expect(read).toMatchObject({
      provider_mode: 'byom', status: 'completed', tool_calls: [{ tool_name: 'progress_summary', risk_tier: 0 }],
    });
    expect(await api.hydration(user, {})).toMatchObject({ total_ml: 500, sodium_mg: 120, entries: [{ ml: 500 }] });
    expect(prompts[0]).toContain('"profile_sex":"female"');
    expect(prompts[0]).toContain('"customization":{"gender":"girl","costume":"training","kit":"tangerine","accessory":"none","aura":"none","title":"Tide Captain"}');
    expect(prompts[0]).toContain('"daily_combo_completed":false');
    expect(prompts[0]).toContain('Mode: Auto');
    expect(prompts[0]).toContain('"prompt_version":"agent-system@1.4.0"');
    const progress = await catalogTool(user, 'progress_summary', { period: 'today', sections: ['nutrition'] });
    expect(progress.data).toMatchObject({ sections: { nutrition: { hydration: { water_ml: 500, sodium_mg: 120 } } } });
  } finally {
    await new Promise<void>((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

it('validates the stored Tier-1 auto-execute preference as a boolean', async () => {
  const user = await account();
  const key = 'agent.auto_execute_tier1';
  await expect(api.updateSettings(user, { preferences: { [key]: 'true' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await api.updateSettings(user, { preferences: { [key]: true } });
  expect((await api.settings(user)).preferences[key]).toBe(true);
  await api.updateSettings(user, { preferences: { [key]: false } });
  expect((await api.settings(user)).preferences[key]).toBe(false);
});

it('preserves exercise precision with and without seed entries and duplicates plan details', async () => {
  const user = await account();
  await seedCatalog(pool);
  const slugs = ['reverse-nordic-curl', 'stiff-legged-deadlift'];
  const resolve = (name: string) => app.db.withUserTransaction(user, (tx) => resolveExercise(tx, name), { readOnly: true });
  expect(await resolve('reverse nordic curl')).toMatchObject({ slug: slugs[0] });
  expect(await resolve('straight leg deadlift')).toMatchObject({ slug: slugs[1] });
  expect(await api.exercises(user, { q: 'SLDL' })).toMatchObject([{ slug: slugs[1], match_type: 'alias', movement_pattern: 'hinge', secondary_muscles: [] }]);
  expect(await api.exercises(user, { q: 'reverse nordic curl' })).toMatchObject([{ slug: slugs[0], match_type: 'exact' }]);
  expect((await api.exercises(user, { q: 'seated leg curl' })).map((result) => result.slug)).not.toContain('lying-leg-curl');

  await pool.query('UPDATE exercises SET archived_at = now() WHERE slug = ANY($1::text[]) AND user_id IS NULL', [slugs]);
  try {
    expect(await resolve('reverse nordic curl')).toBeNull();
    expect(await resolve('stiff legged deadlift')).toBeNull();
    expect(await api.exercises(user, { q: 'reverse nordic curl' })).toEqual([]);
    // With the seed entries archived, the distinct lifts are never swapped for their look-alikes (Nordic Hamstring Curl,
    // Romanian Deadlift) and never silently auto-created: the tool reports them as unresolved with close matches.
    await expect(catalogTool(user, 'training_program_manage', {
      action: 'create', name: 'Legs', days: [{ name: 'Day 1', planned_exercises: [
        { exercise_name: 'Reverse Nordic Curl', sets: 2 }, { exercise_name: 'Stiff-Legged Deadlift', sets: 3 },
      ] }],
    })).rejects.toThrow(/AMBIGUOUS_INPUT/);
    const strict = await runTool(app.deps, { userId: user, actor: 'mcp_client', channel: 'mcp', mcpClientRowId: catalogClientId }, 'training_program_manage', {
      action: 'create', name: 'Legs', days: [{ name: 'Day 1', planned_exercises: [{ exercise_name: 'Reverse Nordic Curl', sets: 2 }] }],
    }, { channel: 'mcp', scopes: ['training:read', 'training:write'] });
    expect(strict).toMatchObject({ ok: false, error: { code: 'AMBIGUOUS_INPUT', details: { unresolved: [{
      exercise_name: 'Reverse Nordic Curl', reason: 'unknown_exercise',
    }] } } });
    if (strict.ok) throw new Error('expected a strict identity failure');
    const offered = (strict.error.details!.unresolved as { candidates: { exercise_name: string }[] }[])[0]!.candidates.map((c) => c.exercise_name);
    expect(offered).not.toContain('Reverse Nordic Curl');
    expect((await pool.query('SELECT id FROM exercises WHERE user_id = $1', [user])).rowCount).toBe(0);
    expect(await api.listTemplates(user)).toMatchObject({ templates: [] });

    // preserve_unresolved keeps the name as typed (no exercise_id, no substitute) and reports it in the receipt.
    const kept = await catalogTool(user, 'training_program_manage', {
      action: 'create', name: 'Kept as typed', activate: false, days: [{ name: 'Day 1', planned_exercises: [{
        exercise_name: 'Stiff-Legged Deadlift', sets: 3, resolution_mode: 'preserve_unresolved',
      }] }],
    });
    expect(kept.data).toMatchObject({ unresolved_exercises: [{ day_name: 'Day 1', exercise_name: 'Stiff-Legged Deadlift', reason: 'unknown_exercise' }] });
    expect(WorkoutTemplateDto.parse(kept.data.template).days[0]!.planned_exercises[0]).toMatchObject({
      exercise_name: 'Stiff-Legged Deadlift', resolution_status: 'unresolved',
    });
    expect(WorkoutTemplateDto.parse(kept.data.template).days[0]!.planned_exercises[0]!.exercise_id).toBeUndefined();

    // An explicit custom lift (confirmed anatomy) is created as the user's own exercise, with the plan details intact.
    const plan = await catalogTool(user, 'training_program_manage', {
      action: 'create', name: 'Legs', days: [{ name: 'Day 1', planned_exercises: [{
        exercise_name: 'Reverse Nordic Curl', sets: 2, tempo: ' 3-1-1 ', alternatives: [' Sissy Squat '],
        custom_exercise: { primary_muscle: 'quads', movement_pattern: 'isolation', equipment: [], load_mode: 'bodyweight_only' },
      }] }],
    });
    const template = WorkoutTemplateDto.parse(plan.data.template);
    const exercise = template.days[0]!.planned_exercises[0]!;
    expect(exercise).toMatchObject({ exercise_name: 'Reverse Nordic Curl', tempo: '3-1-1', alternatives: ['Sissy Squat'], resolution_status: 'custom' });
    expect(await api.getExercise(user, exercise.exercise_id!)).toMatchObject({ is_owned_by_user: true });
    const duplicate = await catalogTool(user, 'training_program_manage', { action: 'duplicate', template_id: template.id });
    expect(duplicate.data.template_id).not.toBe(template.id);
    expect(duplicate.data.template).toMatchObject({
      name: 'Legs (copy)', is_active: false, days: [{ planned_exercises: [exercise] }],
    });
  } finally {
    await pool.query('UPDATE exercises SET archived_at = NULL WHERE slug = ANY($1::text[]) AND user_id IS NULL', [slugs]);
  }
});

it('resolves named workout variants, validates explicit IDs and hydrates saved plans', async () => {
  const [user, other] = await Promise.all([account(), account()]);
  await seedCatalog(pool);
  const result = await catalogTool(user, 'training_program_manage', {
    action: 'create', name: 'Six-day routine', schedule_mode: 'rotating_cycle', cycle_span_days: 14,
    days: [
      { name: 'Lower A', planned_exercises: [{ exercise_name: 'Reverse Nordic Curl', tempo: '3-1-1', alternatives: ['Sissy Squat'] }] },
      { name: 'Pull A', planned_exercises: [{ exercise_name: 'Pull-Up', variant_name: 'Weighted Pull-Up', tempo: '2-1-2', alternatives: ['Chin-Up'] }] },
      { name: 'Lower B', planned_exercises: [{ exercise_name: 'Stiff-Legged Deadlift' }] },
      { name: 'Pull B', planned_exercises: [{ exercise_name: 'Pull-Up', variant_name: 'weighted', load_mode: 'bodyweight_only' }] },
      { name: 'Pull C', planned_exercises: [{ exercise_name: 'Pull-Up', variant_name: 'Weighted Pull Ups' }] },
      { name: 'Pull D', planned_exercises: [{ exercise_name: 'Pull-Up', variant_name: 'Uncatalogued variation', resolution_mode: 'preserve_unresolved' }] },
    ],
  });
  // Without preserve_unresolved, an unknown variant is reported with the exercise's real variants — never a silent fallback.
  await expect(api.createTemplate(user, {
    name: 'Strict variant', cycle_span_days: 1,
    days: [{ name: 'Pull D', planned_exercises: [{ exercise_name: 'Pull-Up', variant_name: 'Uncatalogued variation' }] }],
  })).rejects.toMatchObject({ code: 'AMBIGUOUS_INPUT', details: { unresolved: [{
    path: 'days.0.planned_exercises.0.variant_name', exercise_name: 'Pull-Up', reason: 'unknown_variant',
    candidates: expect.arrayContaining([expect.objectContaining({ exercise_name: 'Pull-Up', variant_name: 'Weighted Pull-Up' })]),
  }] } });
  expect(result.data).toMatchObject({ unresolved_exercises: [{ day_name: 'Pull D', exercise_name: 'Pull-Up', variant_name: 'Uncatalogued variation', reason: 'unknown_variant' }] });
  const template = WorkoutTemplateDto.parse(result.data.template);
  expect(template.cycle_length).toBe(6);
  const [nordic, pull, deadlift, slug, fuzzy, unknown] = template.days.map((day) => day.planned_exercises[0]!);
  expect(nordic).toMatchObject({ exercise_slug: 'reverse-nordic-curl', tempo: '3-1-1', alternatives: ['Sissy Squat'] });
  expect(deadlift).toMatchObject({ exercise_slug: 'stiff-legged-deadlift' });
  expect(pull).toMatchObject({
    exercise_slug: 'pull-up', variant_id: expect.any(String), variant_name: 'Weighted Pull-Up', load_mode: 'weighted_bodyweight',
    tempo: '2-1-2', alternatives: ['Chin-Up'],
  });
  expect(slug).toMatchObject({ variant_id: pull!.variant_id, variant_name: pull!.variant_name, load_mode: 'bodyweight_only' });
  expect(fuzzy).toMatchObject({ variant_id: pull!.variant_id, variant_name: pull!.variant_name, load_mode: 'weighted_bodyweight' });
  expect(unknown).toMatchObject({ variant_name: 'Uncatalogued variation', resolution_status: 'unresolved', resolution_issue: { reason: 'unknown_variant' } });
  expect(unknown!.variant_id ?? null).toBeNull();

  const privateVariant = await api.createExerciseVariant(other, pull!.exercise_id!, { name: 'Private Pull-Up' });
  const archivedVariant = await api.createExerciseVariant(user, pull!.exercise_id!, { name: 'Archived Pull-Up' });
  await pool.query('UPDATE exercise_variants SET archived_at = now() WHERE id = $1', [archivedVariant.variant.id]);
  for (const [exerciseId, variantId] of [
    [nordic!.exercise_id!, pull!.variant_id!],
    [pull!.exercise_id!, privateVariant.variant.id],
    [pull!.exercise_id!, archivedVariant.variant.id],
  ]) {
    // Explicit variant IDs that are foreign, private to another user or archived fail with structured diagnostics.
    const invalid = await api.createTemplate(user, {
      name: 'Invalid', cycle_span_days: 1, days: [{ name: 'Day 1', planned_exercises: [{ exercise_id: exerciseId, variant_id: variantId }] }],
    }).then(() => null, (err: unknown) => err as { status: number; code: string; details: { unresolved: { path: string; reason: string; candidates: { variant_id?: string }[] }[] } });
    expect(invalid).toMatchObject({ status: 422, code: 'AMBIGUOUS_INPUT', details: { unresolved: [{ path: 'days.0.planned_exercises.0.variant_id', reason: 'unknown_variant' }] } });
    const offered = invalid!.details.unresolved[0]!.candidates.map((c) => c.variant_id);
    expect(offered).not.toContain(privateVariant.variant.id);
    expect(offered).not.toContain(archivedVariant.variant.id);
  }

  const byId = await api.createTemplate(user, {
    name: 'By ID', cycle_span_days: 1, days: [{ name: 'Day 1', planned_exercises: [{
      exercise_id: pull!.exercise_id, variant_id: pull!.variant_id, variant_name: 'Ignored label',
    }] }],
  });
  expect(byId.days[0]?.planned_exercises[0]).toMatchObject({
    variant_id: pull!.variant_id, variant_name: 'Weighted Pull-Up', load_mode: 'weighted_bodyweight',
  });

  const { rows } = await pool.query(
    'SELECT planned_exercises FROM workout_template_days WHERE id = $1',
    [template.days[1]!.id],
  );
  expect(rows[0]?.planned_exercises).toEqual([pull]);
  await pool.query(
    `UPDATE workout_template_days
        SET planned_exercises = jsonb_set(planned_exercises, '{0}', (planned_exercises->0) - 'variant_name')
      WHERE id = $1`,
    [template.days[1]!.id],
  );
  expect((await api.getTemplate(user, template.id)).days[1]?.planned_exercises).toEqual([pull]);
  expect((await api.listTemplates(user)).templates.find(({ id }) => id === template.id)?.days[1]?.planned_exercises).toEqual([pull]);
});

it('manages private exercises and variants, and queries workout sessions and set history', async () => {
  const [user, other] = await Promise.all([account(), account()]);
  const created = await catalogTool(user, 'exercises_manage', {
    action: 'create', name: 'Loaded step-out', primary_muscle: 'glutes', equipment: ['dumbbell'],
    movement_pattern: 'lunge', aliases: ['stepout DB'],
  });
  expect(created).toMatchObject({ tier: 1, data: { exercise: { is_owned_by_user: true, tracking_type: 'load_reps' } } });
  const exerciseId = created.data.exercise_id as string;
  await expect(api.getExercise(other, exerciseId)).rejects.toMatchObject({ status: 404 });
  await expect(api.createExerciseVariant(other, exerciseId, { name: 'Private variant' })).rejects.toMatchObject({ status: 404 });
  expect((await api.exercises(user, { q: 'STEPOUT-dumbbell' }))[0]).toMatchObject({ exercise_id: exerciseId, match_type: 'alias' });

  const variant = await catalogTool(user, 'exercises_manage', {
    action: 'add_variant', exercise_id: exerciseId, name: 'Offset load', stance: 'split', grip: 'neutral',
  });
  const variantId = (variant.data.variant as { id: string }).id;
  expect((await catalogTool(user, 'exercises_manage', { action: 'get', exercise_id: exerciseId })).data.exercise)
    .toMatchObject({ variants: [{ id: variantId, name: 'Offset load', stance: 'split' }] });

  const update = { action: 'update', exercise_id: exerciseId, name: 'Loaded lateral step-out' };
  const pending = await catalogTool(user, 'exercises_manage', update);
  expect(pending).toMatchObject({ tier: 2, status: 'awaiting_confirmation', data: {
    diff: { before: { name: 'Loaded step-out' }, after: { name: update.name } },
  } });
  expect(await api.getExercise(user, exerciseId)).toMatchObject({ name: 'Loaded step-out' });
  await catalogTool(user, 'exercises_manage', { ...update, confirm_token: pending.data.confirm_token, idempotency_key: randomUUID() });

  expect((await catalogTool(user, 'workouts_query', { action: 'active' })).data.session).toBeNull();
  const { session } = await api.startWorkout(user, { title: 'Leg practice' });
  const logged = await api.logSets(user, session.id, { sets: [{
    exercise_id: exerciseId, variant_id: variantId, load: { value: 12, unit: 'kg' }, reps: 10,
  }] });
  expect((await catalogTool(user, 'workouts_query', { action: 'active' })).data.session).toMatchObject({ id: session.id });
  const details = await catalogTool(user, 'workouts_query', { action: 'get', session_id: session.id });
  expect(details).toMatchObject({ tier: 0, data: { session: {
    id: session.id, blocks: [{ exercise_name: update.name, variant_name: 'Offset load', sets: [{ reps: 10 }] }],
  } } });
  await api.finishWorkout(user, session.id, {});
  const list = await catalogTool(user, 'workouts_query', { action: 'list', date_from: today, date_to: today, status: 'completed' });
  expect(list.data.sessions).toMatchObject([{ id: session.id, status: 'completed', set_count: 1, local_date: today }]);
  expect((await catalogTool(other, 'workouts_query', { action: 'list' })).data.sessions).toEqual([]);
  for (const identity of [{ exercise_id: exerciseId }, { exercise_name: update.name }]) {
    const history = await catalogTool(user, 'workouts_query', { action: 'exercise_history', ...identity, limit: 1 });
    expect(history.data).toMatchObject({ exercise_id: exerciseId, sets: [{
      id: logged.sets[0]!.set_id, session_id: session.id, local_date: today, variant_id: variantId, reps: 10,
    }] });
  }
});

it('logs one breakfast with an estimated food, a saved recipe and one coffee, preserving provenance on edit', async () => {
  const user = await account();
  const estimate = { action: 'create', name: 'Cafe lemon slice', is_estimated: true, source_note: 'Cafe menu estimate',
    basis: 'per_serving', serving: { label: 'Slice', grams: 80, unit_key: 'slice' }, nutrients: { energy_kcal: 220 },
  };
  const made = await catalogTool(user, 'foods_manage', estimate);
  const foodId = made.data.food_id as string;
  expect(made).toMatchObject({ tier: 1, data: { food: {
    verification: 'unverified', is_estimated: true, current_source: { attribution: 'Estimated entry — Cafe menu estimate' },
    portions: [{ gram_weight: 80, is_default: true }],
    core: expect.arrayContaining([
      { code: 'energy_kcal', amount: 275, unit: 'kcal', state: 'estimated' },
      { code: 'protein_g', amount: null, unit: 'g', state: 'unknown' },
    ]),
  } } });
  const { rows: initial } = await pool.query('SELECT id, derivation, estimated_core_codes FROM food_nutrients WHERE food_id = $1', [foodId]);
  expect(initial).toMatchObject([{ derivation: 'imputed', estimated_core_codes: ['energy_kcal'] }]);

  const oats = await api.createFood(user, { name: 'Breakfast oats', per_100g: { energy_kcal: 370, protein_g: 13 } });
  const coffee = await api.createFood(user, { name: 'Breakfast coffee', per_100g: { energy_kcal: 1 }, serving: { label: 'Mug', gram_weight: 240 } });
  const recipe = await catalogTool(user, 'recipes_manage', {
    action: 'create', name: 'Breakfast bowl', servings: 2, total_cooked_weight_g: 120,
    ingredients: [{ food_id: oats.id, quantity: 80, unit: 'g' }], alias: 'my oats',
  });
  const recipeId = recipe.data.recipe_id as string;
  expect(recipe.data.recipe).toMatchObject({ serving_grams: 60, servings: 2 });
  expect(await api.listFoodAliases(user)).toMatchObject([{
    alias_text: 'my oats', food_name: 'Breakfast bowl', recipe_id: recipeId, default_grams: 60,
  }]);
  expect((await catalogTool(user, 'recipes_manage', { action: 'get', recipe_id: recipeId })).data.recipe).toMatchObject({ id: recipeId });
  expect((await catalogTool(user, 'recipes_manage', { action: 'list' })).data.recipes).toMatchObject([{ id: recipeId }]);
  expect((await catalogTool(user, 'recipes_manage', { action: 'update', recipe_id: recipeId, alias: 'my oatmeal' })).data.recipe)
    .toMatchObject({ servings: 2, version: 2 });

  const preview = await catalogTool(user, 'meals_preview_log', {
    meal_slot: 'breakfast', items: [
      { food_id: foodId, quantity: 1, unit: 'serving' },
      { recipe_id: recipeId, quantity: 1, unit: 'serving' },
      { food_id: coffee.id, quantity: 1, unit: 'serving' },
    ],
  });
  expect(preview.data).toMatchObject({ status: 'ready', items: [
    { food_id: foodId, grams: 80, source: { attribution: 'Estimated entry — Cafe menu estimate' } },
    { method: 'recipe', grams: 60 }, { food_id: coffee.id, grams: 240 },
  ] });
  const commit = { preview_token: preview.data.preview_token, idempotency_key: randomUUID() };
  const saved = await catalogTool(user, 'meals_commit_log', commit);
  expect((await catalogTool(user, 'meals_commit_log', commit)).data.meal_entry_id).toBe(saved.data.meal_entry_id);
  const before = await api.nutritionDay(user, { date: today });
  expect(before.entries).toHaveLength(1);
  expect(before.entries[0]!.items.map((item) => item.food_name)).toEqual(['Cafe lemon slice', 'Breakfast bowl', 'Breakfast coffee']);
  expect((await catalogTool(user, 'foods_manage', { action: 'recent' })).data.results).toEqual(expect.arrayContaining([
    expect.objectContaining({ food_id: foodId, verification: 'unverified', is_estimated: true }),
  ]));

  const change = { action: 'update', food_id: foodId, nutrients: { protein_g: 4 } };
  const previewChange = await catalogTool(user, 'foods_manage', change);
  expect(previewChange).toMatchObject({ tier: 2, status: 'awaiting_confirmation', data: {
    diff: {
      before: { core: expect.arrayContaining([expect.objectContaining({ code: 'protein_g', state: 'unknown' })]) },
      after: { core: expect.arrayContaining([expect.objectContaining({ code: 'protein_g', amount: 4, state: 'estimated' })]) },
    },
  } });
  expect(await pool.query('SELECT id FROM food_nutrients WHERE food_id = $1', [foodId])).toMatchObject({ rowCount: 1 });
  await catalogTool(user, 'foods_manage', { ...change, confirm_token: previewChange.data.confirm_token, idempotency_key: randomUUID() });
  const { rows: versions } = await pool.query(`SELECT n.id, n.is_current, n.estimated_core_codes, n.protein_g::float8, s.status
    FROM food_nutrients n JOIN food_sources s ON s.id = n.food_source_id WHERE n.food_id = $1 ORDER BY n.is_current`, [foodId]);
  expect(versions).toMatchObject([
    { id: initial[0].id, is_current: false, status: 'superseded', protein_g: null },
    { is_current: true, status: 'active', protein_g: 4, estimated_core_codes: ['energy_kcal', 'protein_g'] },
  ]);
  expect((await api.nutritionDay(user, { date: today })).entries).toEqual(before.entries);

  for (const [name, id] of [['foods_manage', { food_id: foodId }], ['recipes_manage', { recipe_id: recipeId }]] as const) {
    const args = { action: 'archive', ...id };
    const pending = await catalogTool(user, name, args);
    expect(pending).toMatchObject({ tier: 2, status: 'awaiting_confirmation', data: { diff: { after: { archived: true } } } });
    await catalogTool(user, name, { ...args, confirm_token: pending.data.confirm_token, idempotency_key: randomUUID() });
  }
  expect((await catalogTool(user, 'foods_manage', { action: 'list_custom' })).data.results).not.toContainEqual(expect.objectContaining({ food_id: foodId }));
  expect((await catalogTool(user, 'recipes_manage', { action: 'list' })).data.recipes).toEqual([]);
  expect((await api.nutritionDay(user, { date: today })).entries).toEqual(before.entries);
});

it('normalizes per-serving REST foods, manages aliases and respects explicit grams', async () => {
  const [user, other] = await Promise.all([account(), account()]);
  const food = await api.createFood(user, {
    name: 'House yogurt', basis: 'per_serving', serving: { label: 'Tub', grams: 150, unit_key: 'container' },
    nutrients: { energy_kcal: 105 }, is_estimated: true, source_note: 'Cafe estimate', alias: 'my yogurt',
  });
  expect(food).toMatchObject({ verification: 'unverified', portions: [{ gram_weight: 150, is_default: true }] });
  expect(food.core).toContainEqual({ code: 'energy_kcal', amount: 70, state: 'estimated', unit: 'kcal' });
  const [created] = await api.listFoodAliases(user);
  expect(created).toMatchObject({
    alias_text: 'my yogurt', food_id: food.id, food_name: food.name, food_kind: 'user_custom', recipe_id: null,
    default_grams: 150, default_preparation_state: 'unspecified', use_count: 0, last_used_at: null,
  });
  await expect(api.upsertFoodAlias(other, { alias: 'stolen', food_id: food.id })).rejects.toMatchObject({ status: 404 });
  await expect(api.deleteFoodAlias(other, created!.id)).rejects.toMatchObject({ status: 404 });
  await expect(api.updateFood(other, food.id, { name: 'No' })).rejects.toMatchObject({ status: 404 });
  const upsert = await api.upsertFoodAlias(user, { alias: 'My-Yogurt', food_id: food.id, default_grams: 125, default_preparation_state: 'prepared' });
  expect(upsert).toMatchObject({ id: created!.id, alias_text: 'My-Yogurt', default_grams: 125, default_preparation_state: 'prepared' });

  const preview = await catalogTool(user, 'meals_preview_log', { items: [
    { text: 'my yogurt', quantity: 2, unit: 'default' },
    { text: 'my yogurt', quantity: 1, unit: 'serving' },
    { text: 'my yogurt', quantity: 200, unit: 'g' },
  ] });
  expect(preview.data).toMatchObject({ status: 'ready', items: [
    { method: 'user_alias', grams: 250, unit_original: 'default' },
    { method: 'user_alias', grams: 125, unit_original: 'serving' },
    { method: 'user_alias', grams: 200, unit_original: 'g' },
  ] });
  expect(await api.listFoodAliases(user)).toMatchObject([{ id: upsert.id, use_count: 3, last_used_at: expect.any(String) }]);
  await expect(api.deleteFoodAlias(user, upsert.id)).resolves.toEqual({ id: upsert.id, deleted: true });
  expect(await api.listFoodAliases(user)).toEqual([]);
});

it('resolves habitual aliases by specificity and uses the saved serving in an offline meal', async () => {
  const user = await account();
  const [coffee, usual] = await Promise.all([
    api.createFood(user, { name: 'Plain coffee', per_100g: { energy_kcal: 1 } }),
    api.createFood(user, { name: 'Coffee with 2% milk', per_100g: { energy_kcal: 50, protein_g: 4 } }),
  ]);
  const shortAlias = await api.upsertFoodAlias(user, { alias: 'coffee', food_id: coffee.id, default_grams: 240 });
  const resolve = (text: string) => app.db.withUserTransaction(user, (tx) => resolveFoodText(tx, text));
  expect(await resolve('my usual coffee')).toMatchObject({
    food: { id: coffee.id }, method: 'user_alias', aliasDefaultGrams: 240, ambiguous: false,
  });
  const longAlias = await api.upsertFoodAlias(user, { alias: 'usual coffee', food_id: usual.id, default_grams: 80 });
  const [part] = parseMealDump('1 serving of my usual coffee').parts;
  const prepared = await app.db.withUserTransaction(user, (tx) => prepareSpecs(tx, [{
    text: part!.text, quantity: part!.quantity, unit: part!.unit,
  }]));
  expect(prepared).toMatchObject({
    items: [{ foodId: usual.id, grams: 80, macros: { energy_kcal: 40 }, method: 'user_alias' }], unresolved: [],
  });
  expect(await resolve('a regular coffee usual my')).toMatchObject({ food: { id: coffee.id } });

  await api.upsertFoodAlias(user, { alias: 'coffee with 2% milk', food_id: usual.id, default_grams: 80 });
  const result = await api.command(user, { text: 'I had coffee with 2% milk for breakfast', offline_only: true });
  expect(result).toMatchObject({
    status: 'completed', message: 'Logged breakfast (40 kcal, 3.2 g protein).',
    receipts: [{ status: 'committed', data: { totals: { energy_kcal: 40, protein_g: 3.2 } } }],
  });
  expect(await api.listFoodAliases(user)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: shortAlias.id, use_count: 2 }),
    expect.objectContaining({ id: longAlias.id, use_count: 1 }),
  ]));
});

it('offers generic candidates for a missing branded food and requires a choice before logging', async () => {
  const user = await account();
  await seedCatalog(pool);
  const query = 'Dannon Light + Fit Greek yogurt';
  const name = 'Yogurt, Greek, plain, nonfat';
  const search = await api.searchFoods(user, { q: query });
  const greekYogurt = search.results.find((hit) => hit.name === name);
  expect(greekYogurt?.match.score).toBeLessThanOrEqual(0.44);
  expect(new Set(search.results.map((hit) => hit.food_id)).size).toBe(search.results.length);
  expect((await catalogTool(user, 'foods_search', { query, sources: ['user'] })).data.results).toEqual([]);
  expect((await catalogTool(user, 'foods_search', { query, sources: ['usda'] })).data.results).toContainEqual(
    expect.objectContaining({ food_id: greekYogurt?.food_id, match: greekYogurt?.match }),
  );

  const resolved = await app.db.withUserTransaction(user, (tx) => resolveFoodText(tx, query));
  expect(resolved).toMatchObject({
    ambiguous: true, candidates: expect.arrayContaining([expect.objectContaining({ food: expect.objectContaining({ name }) })]),
  });
  // MCP parity: foods_search exposes per-hit match metadata and an honest overall quality.
  const mcpSearch = (await catalogTool(user, 'foods_search', { query, sources: ['usda'] })).data as {
    results: { food_id: string }[]; matches: { food_id: string; match_quality: string; missing_brand_or_product: boolean }[]; match_quality: string;
  };
  expect(mcpSearch.matches.map((m) => m.food_id)).toEqual(mcpSearch.results.map((r) => r.food_id));
  expect(mcpSearch.matches.find((m) => m.food_id === greekYogurt?.food_id)).toMatchObject({ match_quality: 'generic_fallback', missing_brand_or_product: true });
  expect(['generic_fallback', 'ambiguous']).toContain(mcpSearch.match_quality);
  expect((await catalogTool(user, 'foods_search', { query: 'zzqx unobtainium crumble', sources: ['user'] })).data).toMatchObject({ results: [], match_quality: 'unresolved' });

  const preview = await catalogTool(user, 'meals_preview_log', {
    logged_date: today, items: [{ text: query, quantity: 1, unit: 'serving' }, { text: 'cooked white rice', quantity: 100, unit: 'g' }],
  });
  expect(preview.data).toMatchObject({
    status: 'needs_disambiguation',
    unresolved_count: 1,
    commit_tier: 2,
    web_url: expect.stringMatching(new RegExp(`/nutrition\\?date=${today}$`)),
    items: [{
      resolution: 'ambiguous', match_quality: 'generic_fallback', missing_brand_or_product: true, substitute_reason: expect.any(String),
      candidates: expect.arrayContaining([expect.objectContaining({ name, match_quality: 'generic_fallback' })]),
    }, { resolution: 'resolved', match_quality: expect.stringMatching(/^(exact|strong)$/) }],
    warnings: expect.arrayContaining([expect.objectContaining({ code: 'NUTRIENT_DATA_INCOMPLETE' })]),
  });
  // Partial previews are never "complete": the unresolved yogurt is an unknown contribution.
  const coverage = (preview.data.totals as { coverage: Record<string, { completeness_status: string; unknown_count: number }> }).coverage;
  expect(coverage.energy_kcal).toMatchObject({ completeness_status: 'partial', unknown_count: 1 });
  const onlyUnresolved = await catalogTool(user, 'meals_preview_log', { items: [{ text: query, quantity: 1, unit: 'serving' }] });
  expect((onlyUnresolved.data.totals as typeof preview.data.totals & { coverage: typeof coverage }).coverage.energy_kcal).toMatchObject({ completeness_status: 'unavailable' });
  // No custom food is ever created behind the user's back.
  expect((await pool.query('SELECT id FROM foods WHERE user_id = $1', [user])).rowCount).toBe(0);
  expect(await api.command(user, { text: 'I had a Dannon Light + Fit Greek yogurt for breakfast', offline_only: true }))
    .toMatchObject({ status: 'awaiting_clarification' });
  expect((await api.nutritionDay(user, { date: today })).entries).toEqual([]);
});

it('saves a one-level breakfast preset and carries estimated nutrition across recipe ingredients', async () => {
  const user = await account();
  const [milk, croissants, yogurt] = await Promise.all([
    api.createFood(user, { name: 'Coffee with milk', per_100g: { energy_kcal: 25, protein_g: 2 }, is_estimated: true }),
    api.createFood(user, { name: 'Chocolate Mini Croissants', per_100g: { energy_kcal: 420 }, is_estimated: true }),
    api.createFood(user, { name: 'Light + Fit Yogurt', per_100g: { energy_kcal: 60, protein_g: 10 } }),
  ]);
  const coffee = await api.createRecipe(user, {
    name: 'Morning Coffee', alias: 'morning coffee', servings: 2, total_cooked_weight_g: 200,
    ingredients: [{ food_id: milk.id, quantity: 240, unit: 'g' }],
  });
  const snack = await api.createRecipe(user, {
    name: 'Yogurt Snack', ingredients: [{ food_id: yogurt.id, quantity: 100 }],
  });
  const made = await catalogTool(user, 'recipes_manage', {
    action: 'create', name: 'Usual Breakfast', ingredients: [
      { text: 'morning coffee', quantity: 1, unit: 'serving' },
      { food_id: croissants.id, quantity: 50 },
      { food_id: yogurt.id, quantity: 150 },
    ],
  });
  const breakfast = await api.getRecipe(user, made.data.recipe_id as string);
  expect(breakfast).toMatchObject({
    total_raw_weight_g: 300,
    ingredients: [
      { food_name: 'Morning Coffee', grams: 100, nutrients: { estimated_totals: { energy_kcal: 30, protein_g: 2.4 } } },
      { food_name: 'Chocolate Mini Croissants', grams: 50 },
      { food_name: 'Light + Fit Yogurt', grams: 150 },
    ],
    totals: { energy_kcal: 90, estimated_totals: { energy_kcal: 240 } },
    per_serving: { estimated_totals: { energy_kcal: 330 }, protein_g: null },
  });
  expect((await pool.query(
    'SELECT estimated_core_codes, energy_kcal::float8 AS kcal FROM food_nutrients WHERE food_id = $1 AND is_current',
    [breakfast.food_id],
  )).rows).toEqual([{ estimated_core_codes: ['energy_kcal'], kcal: 110 }]);

  const ingredient = (id: string | null) => ({ food_id: id!, quantity: 100, unit: 'g' });
  await expect(api.createRecipe(user, { name: 'Too deep', ingredients: [ingredient(breakfast.food_id)] }))
    .rejects.toMatchObject({ status: 422, message: 'Nested presets are limited to one level so nutrition stays unambiguous' });
  await expect(api.updateRecipe(user, coffee.id, { ingredients: [ingredient(snack.food_id)] }))
    .rejects.toMatchObject({ status: 422, message: 'Cannot add a preset inside a preset that is already used inside another meal preset' });
  await expect(api.updateRecipe(user, coffee.id, { ingredients: [{ text: 'my morning coffee', quantity: 1, unit: 'serving' }] }))
    .rejects.toMatchObject({ status: 422, message: 'A recipe cannot contain itself' });
  await expect(api.updateRecipe(user, coffee.id, { ingredients: [ingredient(breakfast.food_id)] }))
    .rejects.toMatchObject({ status: 422 });
  await expect(api.updateRecipe(user, breakfast.id, { name: 'Updated Breakfast' })).resolves.toMatchObject({
    version: 2, ingredients: breakfast.ingredients.map(({ id: _id, ...item }) => item),
  });
});

it('serializes concurrent recipe edits that would form a cycle', async () => {
  const user = await account();
  const food = await api.createFood(user, { name: 'Toast', per_100g: { energy_kcal: 200 } });
  const [left, right] = await Promise.all(['Left recipe', 'Right recipe'].map((name) =>
    api.createRecipe(user, { name, ingredients: [{ food_id: food.id, quantity: 100 }] }),
  ));
  const results = await Promise.allSettled([
    api.updateRecipe(user, left!.id, { ingredients: [{ food_id: right!.food_id, quantity: 100 }] }),
    api.updateRecipe(user, right!.id, { ingredients: [{ food_id: left!.food_id, quantity: 100 }] }),
  ]);
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: 'fulfilled' }),
    expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ status: 422 }) }),
  ]));
});

it('lists the caller’s custom and estimated foods with search-hit nutrition and portions', async () => {
  const [user, other] = await Promise.all([account(), account()]);
  const regular = await api.createFood(user, { name: 'Label food', per_100g: { energy_kcal: 40, protein_g: 4 } });
  const estimated = await api.createFood(user, {
    name: 'Market lunch', basis: 'per_serving', nutrients: { energy_kcal: 450 },
    serving: { label: 'Box', grams: 300, unit_key: 'container' }, is_estimated: true, source_note: 'Menu estimate',
  });
  const archived = await api.createFood(user, { name: 'Archived food', per_100g: { energy_kcal: 32 } });
  await api.archiveFood(user, archived.id);
  await api.createFood(other, { name: 'Private food', per_100g: { energy_kcal: 75 } });
  const response = await api.listCustomFoods(user);
  expect(response).toMatchObject({ offline: false, warnings: [], results: [
    { food_id: estimated.id, kind: 'user_custom', is_estimated: true, verification: 'unverified', is_owned_by_user: true,
      per_100g: { energy_kcal: 150, protein_g: null }, source: { source_type: 'user_entry', attribution: expect.stringContaining('Menu estimate') },
      default_portion: { label: 'Box', gram_weight: 300 }, completeness_core_pct: expect.any(Number) },
    { food_id: regular.id, kind: 'user_custom', is_estimated: false, verification: 'user',
      per_100g: { energy_kcal: 40, protein_g: 4 }, default_portion: null },
  ] });
  expect((await api.listCustomFoods(user, { limit: '1' })).results).toEqual(response.results.slice(0, 1));
  expect(() => api.listCustomFoods(user, { limit: '0' })).toThrow('limit');
  expect((await catalogTool(user, 'foods_manage', { action: 'list_custom' })).data.results).toEqual(response.results);
});

it('returns a zero-write offline response for hypothetical food, even with a parsed quantity', async () => {
  const user = await account();
  for (const text of ['I might have yogurt later', "I'm planning to have 200 g of yogurt", 'What if I have 250 g of yogurt?']) {
    const result = await api.command(user, { text, offline_only: true });
    expect(result).toMatchObject({ message: expect.stringContaining('Nothing was logged'), tool_calls: [] });
  }
  expect((await api.nutritionDay(user, { date: today })).entries).toEqual([]);
  expect(await pool.query('SELECT id FROM tool_invocations WHERE user_id = $1', [user])).toMatchObject({ rowCount: 0 });
  expect(await pool.query('SELECT logged_date FROM diary_days WHERE user_id = $1', [user])).toMatchObject({ rowCount: 0 });
});

it('syncs units.fluid_unit with unit-system switches unless the same patch sets it explicitly', async () => {
  const user = await account();
  const fluid = async () => (await api.settings(user)).preferences['units.fluid_unit'];
  await api.updateSettings(user, { profile: { unit_system: 'imperial' } });
  expect(await fluid()).toBe('fl oz');
  await api.updateSettings(user, { ui: { units: 'metric' } });
  expect((await api.settings(user)).profile.unit_system).toBe('metric');
  expect(await fluid()).toBe('ml');
  // An explicit fluid unit in the same patch wins.
  await api.updateSettings(user, { profile: { unit_system: 'imperial' }, preferences: { 'units.fluid_unit': 'ml' } });
  expect(await fluid()).toBe('ml');
  // Re-sending the unchanged unit system keeps the explicit choice.
  await api.updateSettings(user, { profile: { unit_system: 'imperial' } });
  expect(await fluid()).toBe('ml');
  await api.updateSettings(user, { preferences: { 'ui.units': 'metric' } });
  expect(await fluid()).toBe('ml');
  await api.updateSettings(user, { preferences: { 'ui.units': 'imperial' } });
  expect(await fluid()).toBe('fl oz');
  await expect(api.updateSettings(user, { preferences: { 'training.rest_timer_default_s': 5 } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});

it('humanizes fallback receipt titles and omits an empty goal kind', async () => {
  const { humanizeAction } = await import('../services/activity-settings-export');
  expect(humanizeAction('hydration.log')).toBe('Hydration logged');
  expect(humanizeAction('meal.created')).toBe('Meal logged');
  expect(humanizeAction('hydration.set_target')).toBe('Hydration target set');
  expect(humanizeAction('preference.update')).toBe('Preference updated');
  expect(humanizeAction('custom_food.archive')).toBe('Custom food archived');

  const user = await account();
  await api.logHydration(user, { add_ml: 300 });
  await pool.query(
    `INSERT INTO audit_events (user_id, actor_type, action, outcome, metadata_json) VALUES ($1, 'user', 'goal.proposed', 'success', '{}'::jsonb),
            ($1, 'user', 'goal.activated', 'success', '{"kind":"  "}'::jsonb)`, [user],
  );
  const titles = (await api.activity(user, {})).map((item) => item.title);
  expect(titles).toContain('Hydration logged');
  expect(titles).toContain('Goal proposed');
  expect(titles).toContain('Goal activated');
  expect(titles.some((t) => t.includes('()') || /^[a-z]/.test(t))).toBe(false);
});

it('gates water target and rest timer changes behind a Tier-2 before/after confirmation with an undo receipt', async () => {
  const user = await account();
  await api.updateSettings(user, { preferences: { 'hydration.target_ml': 2800 } });
  const idem = () => `pref-${randomUUID().replace(/-/g, '')}`;
  const staged = await runTool(app.deps, { userId: user, actor: 'agent', channel: 'agent' }, 'preferences_manage',
    { action: 'set', key: 'hydration.target_ml', value: 3200, idempotency_key: idem() }, { channel: 'agent', autoExecuteTier1: true });
  expect(staged).toMatchObject({
    ok: true, status: 'awaiting_confirmation', tier: 2,
    data: { status: 'confirmation_required', key: 'hydration.target_ml', label: 'Daily water target', before: 2800, after: 3200, unit: 'ml',
      diff: [{ path: 'hydration.target_ml', before: 2800, after: 3200 }] },
  });
  expect((await api.hydration(user, {})).target_ml).toBe(2800);
  const confirmed = await api.confirm(user, { tool_invocation_id: (staged as Extract<ToolResult, { ok: true }>).invocationId, decision: 'approve' });
  expect(confirmed.tool_calls[0]).toMatchObject({ tool_name: 'preferences_manage', status: 'committed' });
  expect((await api.hydration(user, {})).target_ml).toBe(3200);
  const undo = confirmed.undo_all?.[0];
  expect(undo).toMatchObject({ tool: 'preference_restore', args: { key: 'hydration.target_ml', value: 2800 } });
  await api.undo(user, undo!);
  expect((await api.hydration(user, {})).target_ml).toBe(2800);

  // MCP: two-call protocol with bounds enforced; display keys stay Tier 1.
  const mcpCtx = { userId: user, actor: 'mcp_client' as const, channel: 'mcp' as const, mcpClientRowId: catalogClientId };
  const args = { action: 'set', key: 'training.rest_timer_default_s', value: 90 };
  const first = await runTool(app.deps, mcpCtx, 'preferences_manage', { ...args, idempotency_key: idem() }, { channel: 'mcp', scopes: ['training:write'] });
  expect(first).toMatchObject({ ok: true, status: 'awaiting_confirmation', data: { before: null, after: 90, unit: 's' } });
  const token = (first as Extract<ToolResult, { ok: true }>).data.confirm_token as string;
  expect(await runTool(app.deps, mcpCtx, 'preferences_manage', { ...args, idempotency_key: idem() }, { channel: 'mcp', scopes: ['nutrition:write'] }))
    .toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } });
  const second = await runTool(app.deps, mcpCtx, 'preferences_manage', { ...args, confirm_token: token, idempotency_key: idem() }, { channel: 'mcp', scopes: ['training:write'] });
  expect(second).toMatchObject({ ok: true, status: 'committed', data: { status: 'committed', before: null, after: 90, undo: { tool: 'preference_restore', args: { value: null } } } });
  expect((await api.settings(user)).preferences['training.rest_timer_default_s']).toBe(90);
  for (const value of [10, 601, 90.5]) {
    expect(await runTool(app.deps, mcpCtx, 'preferences_manage', { ...args, value, idempotency_key: idem() }, { channel: 'mcp', scopes: ['training:write'] }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  }
  // units.fluid_unit is an allow-listed, Tier-2 confirmed key; UI-only keys stay rejected by the contract.
  const fluid = await runTool(app.deps, mcpCtx, 'preferences_manage', { action: 'set', key: 'units.fluid_unit', value: 'fl oz', idempotency_key: idem() }, { channel: 'mcp', scopes: ['nutrition:write'] });
  expect(fluid).toMatchObject({ ok: true, status: 'awaiting_confirmation', tier: 2, data: { status: 'confirmation_required', key: 'units.fluid_unit', after: 'fl oz' } });
  expect((await api.settings(user)).preferences['units.fluid_unit']).toBeUndefined();
  const fluidToken = (fluid as Extract<ToolResult, { ok: true }>).data.confirm_token as string;
  expect(await runTool(app.deps, mcpCtx, 'preferences_manage', { action: 'set', key: 'units.fluid_unit', value: 'fl oz', confirm_token: fluidToken, idempotency_key: idem() }, { channel: 'mcp', scopes: ['nutrition:write'] }))
    .toMatchObject({ ok: true, status: 'committed', data: { after: 'fl oz' } });
  expect((await api.settings(user)).preferences['units.fluid_unit']).toBe('fl oz');
  for (const key of ['notifications.daily_digest', 'ui.sound_effects', 'ui.mascot_enabled']) {
    expect(await runTool(app.deps, mcpCtx, 'preferences_manage', { action: 'set', key, value: true, idempotency_key: idem() }, { channel: 'mcp', scopes: ['nutrition:write'] }), key)
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  }
  expect(await runTool(app.deps, mcpCtx, 'preferences_manage', { action: 'set', key: 'nutrition.show_micronutrients', value: true, idempotency_key: idem() }, { channel: 'mcp', scopes: ['nutrition:write'] }))
    .toMatchObject({ ok: true, status: 'committed', tier: 1 });
});

it('runs MCP Tier-2 goal activation, approval and rejection through confirm_token and keeps the 800 kcal floor', async () => {
  const user = await account();
  const idem = () => `goal-${randomUUID().replace(/-/g, '')}`;
  const mcpCtx = { userId: user, actor: 'mcp_client' as const, channel: 'mcp' as const, mcpClientRowId: catalogClientId };
  const run = (args: Record<string, unknown>, scopes = ['goals:read', 'goals:write']) =>
    runTool(app.deps, mcpCtx, 'goals_propose_update', { ...args, idempotency_key: idem() }, { channel: 'mcp', scopes });
  const ok = (r: ToolResult) => r as Extract<ToolResult, { ok: true }>;

  // propose → preview (no mutation) → confirm with identical args → active immediately.
  const args = { kind: 'nutrition_targets', changes: { energy_kcal: 2300, protein_g: 150 }, rationale: 'Fuel heavier training blocks this month.' };
  expect(await run(args, ['goals:read'])).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } });
  const preview = await run(args);
  expect(preview).toMatchObject({ ok: true, status: 'awaiting_confirmation', tier: 2, data: { status: 'confirmation_required' } });
  expect((await api.goals(user)).active).toEqual([]);
  const token = ok(preview).data.confirm_token as string;
  expect(token).toMatch(/^cf_/);
  expect(await run({ ...args, changes: { energy_kcal: 2400, protein_g: 150 }, confirm_token: token })).toMatchObject({ ok: false, error: { code: 'PREVIEW_MISMATCH' } });
  const activated = await run({ ...args, confirm_token: token });
  expect(activated).toMatchObject({ ok: true, status: 'committed', data: { status: 'committed', action: 'propose', goal: { kind: 'nutrition_targets', status: 'active', energy_kcal: 2300, protein_g: 150 } } });
  expect((await api.goals(user)).active).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'nutrition_targets', energy_kcal: 2300 })]));
  expect(await run({ ...args, confirm_token: token })).toMatchObject({ ok: false, error: { code: 'STATE_MISMATCH' } });

  // approve an existing pending proposal (read via goals_get first).
  const pending = await api.createGoal(user, { kind: 'training_frequency', mode: 'propose', sessions_per_week: 4, rationale: 'Four sessions fit the new schedule.' });
  const pendingId = (pending as { goal: { id: string } }).goal.id;
  const read = await runTool(app.deps, mcpCtx, 'goals_get', {}, { channel: 'mcp', scopes: ['goals:read'] });
  expect(JSON.stringify(read)).toContain(pendingId);
  const approvePreview = await run({ action: 'approve', proposal_id: pendingId });
  expect(approvePreview).toMatchObject({ ok: true, status: 'awaiting_confirmation', tier: 2 });
  expect((await api.goals(user)).proposals.map((g) => g.id)).toContain(pendingId);
  const approved = await run({ action: 'approve', proposal_id: pendingId, confirm_token: ok(approvePreview).data.confirm_token });
  expect(approved).toMatchObject({ ok: true, status: 'committed', data: { action: 'approve', decision: 'approve', goal: { id: pendingId, status: 'active', sessions_per_week: 4 } } });

  // reject another pending proposal.
  const other = await api.createGoal(user, { kind: 'body_weight', mode: 'propose', target_weight_kg: 78, target_rate_kg_per_week: 0.25, rationale: 'Lean gain while strength climbs.' });
  const otherId = (other as { goal: { id: string } }).goal.id;
  const rejectPreview = await run({ action: 'reject', proposal_id: otherId });
  const rejected = await run({ action: 'reject', proposal_id: otherId, confirm_token: ok(rejectPreview).data.confirm_token });
  expect(rejected).toMatchObject({ ok: true, status: 'committed', data: { action: 'reject', goal: { id: otherId, status: 'rejected' } } });
  expect((await api.goals(user)).proposals.map((g) => g.id)).not.toContain(otherId);

  // The 800 kcal/day floor is unconditional: rejected before any preview or token exists.
  for (const energy_kcal of [800, 600]) {
    expect(await run({ kind: 'nutrition_targets', changes: { energy_kcal }, rationale: 'Aggressive cut requested by the client.' }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  }
  const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM goals WHERE user_id = $1 AND energy_kcal <= 800", [user]);
  expect(rows[0]!.n).toBe(0);
});

it('updates onboarding profile over MCP with per-field scopes and saves a confirmed food alias with a named preview', async () => {
  const user = await account();
  const idem = () => `prof-${randomUUID().replace(/-/g, '')}`;
  const mcpCtx = { userId: user, actor: 'mcp_client' as const, channel: 'mcp' as const, mcpClientRowId: catalogClientId };
  const run = (args: Record<string, unknown>, scopes: string[]) =>
    runTool(app.deps, mcpCtx, 'preferences_manage', { ...args, idempotency_key: idem() }, { channel: 'mcp', scopes });
  const ok = (r: ToolResult) => r as Extract<ToolResult, { ok: true }>;

  const profile = { action: 'update_profile', profile: { height_cm: 181, birth_year: 1992, unit_system: 'imperial' }, coach_profile: { goal_focus: 'lean_bulk' } };
  // height/birth year need metrics:write in addition to nutrition:write for the unit system and goal focus.
  expect(await run(profile, ['nutrition:write'])).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } });
  const preview = await run(profile, ['nutrition:write', 'metrics:write']);
  expect(preview).toMatchObject({ ok: true, status: 'awaiting_confirmation', tier: 2, data: { status: 'confirmation_required', action: 'update_profile' } });
  expect((await api.settings(user)).profile.height_cm).toBeNull();
  const committed = await run({ ...profile, confirm_token: ok(preview).data.confirm_token }, ['nutrition:write', 'metrics:write']);
  expect(committed).toMatchObject({ ok: true, status: 'committed' });
  const settings = await api.settings(user);
  expect(settings.profile).toMatchObject({ height_cm: 181, birth_year: 1992, unit_system: 'imperial' });
  expect(settings.preferences['coach_profile.goal_focus']).toBe('lean_bulk');

  // Reads: body stats only with metrics:read; UI-only sound/mascot toggles round-trip through settings and `get`.
  await api.updateSettings(user, { ui: { sound_effects: false, mascot_enabled: true } });
  await expect(api.updateSettings(user, { preferences: { 'ui.sound_effects': 'loud' } })).rejects.toMatchObject({ status: 422 });
  const limited = await run({ action: 'get' }, ['profile:read']);
  expect(ok(limited).data.profile).not.toHaveProperty('birth_year');
  expect(ok(limited).data.preferences).toMatchObject({ 'ui.sound_effects': false, 'ui.mascot_enabled': true });
  expect(ok(await run({ action: 'get' }, ['profile:read', 'metrics:read'])).data.profile).toMatchObject({ birth_year: 1992, height_cm: 181 });

  // propose_alias: Tier-2 preview names the food, nothing is saved until confirm_token.
  const food = await api.createFood(user, { name: 'Fixture overnight oats', preparation_state: 'prepared', per_100g: { energy_kcal: 150, protein_g: 6 } });
  const alias = { action: 'propose_alias', alias: 'my oats', food_id: food.id, default_grams: 250, default_preparation_state: 'prepared' };
  expect(await run(alias, ['profile:read'])).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } });
  const aliasPreview = await run(alias, ['nutrition:write']);
  expect(aliasPreview).toMatchObject({
    ok: true, status: 'awaiting_confirmation', tier: 2,
    data: { status: 'confirmation_required', action: 'propose_alias', alias: 'my oats', food_id: food.id, food_name: 'Fixture overnight oats', default_grams: 250, default_preparation_state: 'prepared' },
  });
  expect(await api.listFoodAliases(user)).toEqual([]);
  expect(await run({ ...alias, food_id: randomUUID() }, ['nutrition:write'])).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  const saved = await run({ ...alias, confirm_token: ok(aliasPreview).data.confirm_token }, ['nutrition:write']);
  expect(saved).toMatchObject({ ok: true, status: 'committed', data: { status: 'committed', aliases: [{ alias: 'my oats', food_id: food.id, default_grams: 250 }] } });
  expect(await api.listFoodAliases(user)).toEqual([expect.objectContaining({ alias_text: 'my oats', food_id: food.id })]);
  const origin = await pool.query<{ origin: string }>('SELECT origin FROM user_food_aliases WHERE user_id = $1', [user]);
  expect(origin.rows).toEqual([{ origin: 'mcp_confirmed' }]);
});

it('persists and restores mascot customization with the same unlock rules across Settings, agent and MCP', async () => {
  const user = await account();
  const mcp = { userId: user, actor: 'mcp_client', channel: 'mcp', mcpClientRowId: catalogClientId } as const;
  const set = (key: string, value: unknown) => runTool(app.deps, mcp, 'preferences_manage', {
    action: 'set', key, value, idempotency_key: randomUUID(),
  }, { channel: 'mcp', scopes: ['nutrition:write'] });
  const expectedError = { code: 'VALIDATION_FAILED', message: 'Obsidian Kit requires Level 3 or Bronze Fuel Architect. You are Level 1.' };
  await expect(set('mascot.kit', 'obsidian')).resolves.toMatchObject({ ok: false, error: expectedError });
  await expect(api.updateSettings(user, { preferences: { 'mascot.kit': 'obsidian' } })).rejects.toMatchObject(expectedError);
  await expect(api.undo(user, { tool: 'preference_restore', args: { key: 'mascot.kit', value: 'obsidian' } })).rejects.toMatchObject(expectedError);

  await api.updateSettings(user, { preferences: { 'mascot.title': '  Captain Tide  ', 'mascot.gender': 'auto' } });
  await expect(set('mascot.gender', 'boy')).resolves.toMatchObject({ ok: true, tier: 1, data: { before: 'auto', after: 'boy' } });
  await expect(set('mascot.accessory', 'headband')).resolves.toMatchObject({ ok: true, tier: 1, data: { before: 'none', after: 'headband' } });
  await expect(set('mascot.aura', 'cobalt_ring')).resolves.toMatchObject({ ok: true, tier: 1, data: { before: 'none', after: 'cobalt_ring' } });
  await expect(set('mascot.costume', 'track_pro')).resolves.toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  const title = await set('mascot.title', null);
  expect(title).toMatchObject({
    ok: true, status: 'committed', tier: 1,
    data: { before: 'Captain Tide', after: null, undo: { tool: 'preference_restore', args: { key: 'mascot.title', value: 'Captain Tide' } } },
  });
  if (!title.ok) throw new Error(title.error.message);
  await api.undo(user, title.data.undo as object);
  const read = await runTool(app.deps, mcp, 'preferences_manage', { action: 'get', keys: ['mascot.title', 'mascot.gender'] }, {
    channel: 'mcp', scopes: ['profile:read'],
  });
  expect(read).toMatchObject({ ok: true, data: { preferences: { 'mascot.title': 'Captain Tide', 'mascot.gender': 'boy' } } });

  for (let i = 0; i < 4; i++) {
    await api.logCardio(user, { activity_type: 'walk', duration_s: 600, started_at: `2026-11-30T1${i}:00:00Z` });
  }
  expect((await api.gamification(user)).level.level).toBeGreaterThanOrEqual(3);
  const kit = await runTool(app.deps, { userId: user, actor: 'agent', channel: 'agent' }, 'preferences_manage', {
    action: 'set', key: 'mascot.kit', value: 'obsidian', idempotency_key: randomUUID(),
  }, { channel: 'agent', autoExecuteTier1: true });
  expect(kit).toMatchObject({ ok: true, status: 'committed', tier: 1, data: { before: 'cobalt', after: 'obsidian' } });
  expect((await api.settings(user)).preferences['mascot.kit']).toBe('obsidian');
  await expect(set('mascot.costume', 'streetwear')).resolves.toMatchObject({ ok: true, status: 'committed', data: { before: 'training', after: 'streetwear' } });
  await expect(api.command(user, { text: 'Show my wardrobe', offline_only: true })).resolves.toMatchObject({ message: expect.stringContaining('Street Runner') });
});

it('retains Tide XP when the next training week begins without a new workout', async () => {
  const user = await account();
  await api.createGoal(user, { kind: 'training_frequency', mode: 'activate', effective_from: '2026-11-23', sessions_per_week: 1 });
  const routine = await api.startWorkout(user, { title: 'Sunday session', started_at: '2026-11-29T15:00:00Z' });
  await api.finishWorkout(user, routine.session.id, {});
  const summaryAt = (iso: string) => app.deps.db.withUserTransaction(user, (tx) => getGamificationSummary(tx, new Date(iso)));
  const sunday = await summaryAt('2026-11-29T22:00:00Z');
  const monday = await summaryAt('2026-11-30T06:00:00Z');
  expect(sunday.medals.find(({ id }) => id === 'goal_crusher')).toMatchObject({ tier: 'bronze', value: 1 });
  expect(monday.level).toEqual(sunday.level);
  expect(monday.xp_breakdown).toEqual(sunday.xp_breakdown);
  await api.createGoal(user, { kind: 'training_frequency', mode: 'activate', effective_from: '2026-12-01', sessions_per_week: 2 });
  const nextMonth = await summaryAt('2026-12-01T06:00:00Z');
  expect(nextMonth.medals.find(({ id }) => id === 'goal_crusher')).toMatchObject({ tier: 'bronze', value: 1 });
  expect(nextMonth.level.xp).toBeGreaterThanOrEqual(monday.level.xp);
});

it('derives gamification (rings, XP, mascot, medals) from existing records with zero new tables', async () => {
  const user = await account();
  const empty = GamificationSummaryDto.parse(await api.gamification(user));
  expect(empty).toMatchObject({
    as_of_date: today, level: { level: 1, xp: 0 }, streak: { current_days: 0, longest_days: 0 },
    rings: { rings_closed: 0, perfect_day: false, fuel: { target: null, closed: false }, hydrate: { target: 2500, value: null } },
    mascot: { stage: 'rookie' },
  });
  expect(empty.medals).toHaveLength(24);
  expect(empty.monthly_challenges).toHaveLength(8);

  await api.createGoal(user, { kind: 'nutrition_targets', mode: 'activate', effective_from: '2026-11-01', energy_kcal: 2000, protein_g: 100 });
  const food = await api.createFood(user, { name: 'Fixture power bowl', preparation_state: 'prepared', per_100g: { energy_kcal: 200, protein_g: 12 } });
  await api.createMeal(user, { logged_date: today, meal_slot: 'lunch', items: [{ food_id: food.id, quantity: 1000, unit: 'g' }] });
  const { exercise } = await api.createExercise(user, { name: 'Fixture gamified squat', primary_muscle: 'quadriceps', equipment: 'barbell', load_mode: 'external' });
  const session = await api.startWorkout(user, { title: 'Legs' });
  await api.logSets(user, session.session.id, { sets: [{ exercise_id: exercise.id, reps: 5, load: { value: 100, unit: 'kg' } }] });
  await api.logSets(user, session.session.id, { sets: [{ exercise_id: exercise.id, reps: 5, load: { value: 110, unit: 'kg' } }] });
  await api.finishWorkout(user, session.session.id, {});
  await api.logCardio(user, { activity_type: 'walk', duration_s: 1800, started_at: '2026-11-30T15:00:00Z' });
  await api.logMeasurement(user, { metric_code: 'body_weight', value: 80, unit: 'kg', measured_at: '2026-11-30T13:00:00Z' });
  await api.logHydration(user, { date: today, ml: 2600 });

  const g = GamificationSummaryDto.parse(await api.gamification(user));
  expect(g.rings).toMatchObject({
    fuel: { value: 2000, target: 2000, closed: true },
    protein: { value: 120, target: 100, closed: true },
    move: { value: 2, target: 1, closed: true },
    hydrate: { value: 2600, target: 2500, closed: true },
    rings_closed: 4, perfect_day: true,
  });
  expect(g.xp_breakdown).toMatchObject({ meals_logged: 10, completed_workouts: 80, cardio_sessions: 40, weigh_ins: 10, hydration_target_days: 15 });
  expect(g.xp_breakdown.prs).toBeGreaterThanOrEqual(50);
  expect(g.xp_breakdown.daily_quests).toBe(210);
  expect(g.daily_combo_completed).toBe(true);
  expect(g.daily_quests.every(({ completed }) => completed)).toBe(true);
  for (const [id, value] of [['monthly_hydration', 1], ['monthly_cardio', 1], ['monthly_volume', 1050]] as const) {
    expect(g.monthly_challenges.find((challenge) => challenge.id === id)).toMatchObject({ value, tier: 'locked' });
  }
  expect(g.medals.find((m) => m.id === 'ring_closer')?.value).toBe(4);
  expect(g.level.xp).toBe(Object.values(g.xp_breakdown).reduce((a, b) => a + b, 0));
  expect(g.level.level).toBeGreaterThan(1);
  expect(g.streak).toMatchObject({ current_days: 1, last_active_date: today, at_risk: false });
  expect(g.mascot.mood).toBe('celebrating');
  expect(g.medals.find((m) => m.id === 'first_iron')).toMatchObject({ tier: 'bronze', value: 1 });
  expect(g.medals.find((m) => m.id === 'tonnage_titan')!.value).toBe(1050);

  // Same summary from Today and the MCP progress_summary section.
  expect((await api.today(user, {})).gamification).toEqual(g);
  const mcpCtx = { userId: user, actor: 'mcp_client' as const, channel: 'mcp' as const };
  const full = await runTool(app.deps, mcpCtx, 'progress_summary', { sections: ['gamification'] }, { channel: 'mcp', scopes: ['nutrition:read', 'training:read', 'metrics:read', 'goals:read'] });
  expect(full).toMatchObject({ ok: true, data: { sections: { gamification: g } } });
  const limited = await runTool(app.deps, mcpCtx, 'progress_summary', { sections: ['gamification'] }, { channel: 'mcp', scopes: ['nutrition:read'] });
  expect((limited as Extract<ToolResult, { ok: true }>).data.sections).not.toHaveProperty('gamification');
  expect(JSON.stringify(limited)).toContain("Section 'gamification' omitted");
  const defaults = await runTool(app.deps, mcpCtx, 'progress_summary', {}, { channel: 'mcp', scopes: ['nutrition:read', 'training:read', 'metrics:read', 'goals:read', 'profile:read'] });
  expect((defaults as Extract<ToolResult, { ok: true }>).data.sections).toHaveProperty('gamification');

  // Derived on read: the public schema still has exactly 33 base tables.
  const tables = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'");
  expect(tables.rows[0]!.n).toBe(33);
});
