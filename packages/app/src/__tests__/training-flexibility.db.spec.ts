import { randomBytes, randomUUID } from 'node:crypto';
import { WorkoutPlanSnapshot, WorkoutTemplateDto } from '@cadence/contracts';
import { createPool, resolveDatabaseUrl, runMigrations, seedCatalog, type Pool } from '@cadence/db';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CadenceApi, createAppContainer, userCtx, type AppContainer } from '../index';
import { getWorkoutAdherence, resolveExercise, setSideFromNotes, TemplatePatchInput, updateTemplate } from '../services/training';

const database = `cadence_training_flexibility_test_${process.pid}`;
let control: pg.Client;
let pool: Pool;
let app: AppContainer;
let api: CadenceApi;
let now: Date;

beforeAll(async () => {
  const base = resolveDatabaseUrl();
  control = new pg.Client({ connectionString: base });
  await control.connect();
  await control.query(`CREATE DATABASE ${database}`);
  const url = new URL(base);
  url.pathname = database;
  pool = createPool({ connectionString: url.toString(), max: 6 });
  await runMigrations(pool);
  await seedCatalog(pool);
  app = createAppContainer({
    pool, now: () => now, enforceRls: true,
    config: {
      appEnv: 'development', nodeEnv: 'test', mode: 'multi_user', databaseUrl: url.toString(),
      publicUrl: 'http://localhost:3000', masterKeyB64: randomBytes(32).toString('base64'),
      sessionSecret: randomBytes(32).toString('base64'), allowPrivateModelHosts: false, offEnabled: false,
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

beforeEach(() => { now = new Date('2026-11-30T17:00:00Z'); });

async function account() {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (email, role) VALUES ($1, 'member') RETURNING id`, [`${randomUUID()}@example.test`],
  );
  const user = rows[0]!.id;
  await pool.query("INSERT INTO profiles (user_id, timezone) VALUES ($1, 'America/New_York')", [user]);
  return user;
}

function namedDay(name: string, day_offset: number, ...exerciseNames: string[]) {
  return { name, day_offset, planned_exercises: exerciseNames.map((exercise_name) => ({ exercise_name })) };
}

async function customCatalog(user: string) {
  return (await pool.query('SELECT name, primary_muscles, movement_pattern FROM exercises WHERE user_id = $1 ORDER BY name', [user])).rows;
}

describe('training catalog imports', () => {
  it('seeds idempotent CC0 names and returns exact variants, anatomy, offsets and persisted readback', async () => {
    const user = await account();
    const reseed = await seedCatalog(pool);
    expect(reseed.inserted).toMatchObject({ exercises: 0, exercise_variants: 0 });
    const template = await api.createTemplate(user, {
      name: 'Four separate grips', cycle_span_days: 14,
      days: [
        namedDay('Weighted neutral', 0, 'Weighted neutral-grip pull-ups', 'Seated Hamstring Curls'),
        namedDay('Wide overhand', 2, 'Wide-grip pull-ups', 'Reverse Nordic Curl'),
        namedDay('Standard width', 6, 'Standard-grip lat pulldowns', 'SLDL'),
        namedDay('Wide width', 9, 'Wide-grip lat pulldowns', 'Single-arm cable rows', 'Assisted Dip'),
      ],
    });
    expect(WorkoutTemplateDto.parse(await api.getTemplate(user, template.id))).toEqual(template);
    expect(template.days.map(({ day_offset }) => day_offset)).toEqual([0, 2, 6, 9]);
    const pulls = template.days.map((day) => day.planned_exercises[0]!);
    expect(new Set(pulls.map((plan) => plan.variant_id)).size).toBe(4);
    expect(pulls).toMatchObject([
      { exercise_slug: 'pull-up', variant_name: 'Weighted Neutral-Grip Pull-Up', load_mode: 'weighted_bodyweight', resolution_status: 'resolved' },
      { exercise_slug: 'pull-up', variant_name: 'Wide-Grip Pull-Up', load_mode: 'bodyweight_only' },
      { exercise_slug: 'lat-pulldown', variant_name: 'Standard-Grip Lat Pulldown', load_mode: 'external' },
      { exercise_slug: 'lat-pulldown', variant_name: 'Wide-Grip Lat Pulldown', load_mode: 'external' },
    ]);
    expect(template.days.map((day) => day.planned_exercises[1])).toMatchObject([
      { exercise_slug: 'seated-leg-curl', primary_muscles: ['hamstrings'] }, { exercise_slug: 'reverse-nordic-curl', primary_muscles: ['quadriceps'] },
      { exercise_slug: 'stiff-legged-deadlift' }, { exercise_slug: 'one-arm-cable-row', is_unilateral: true },
    ]);
    expect(template.days[3]!.planned_exercises[2]).toMatchObject({ exercise_slug: 'assisted-dip', load_mode: 'assisted_bodyweight' });
    expect((await api.exercises(user, { q: 'Wide-grip lat pulldowns' }))[0]).toMatchObject({
      slug: 'lat-pulldown', match_type: 'alias',
      variants: expect.arrayContaining([expect.objectContaining({ variant_id: pulls[3]!.variant_id })]),
    });
    expect((await api.exercises(user, { q: 'SLDL' }))[0]).toMatchObject({ slug: 'stiff-legged-deadlift', match_type: 'alias' });
    expect(await customCatalog(user)).toEqual([]);
  });

  it('aggregates unresolved movements and variants, with zero placeholder rows or template writes', async () => {
    const user = await account();
    expect(await app.db.withUserTransaction(user, (tx) => resolveExercise(tx, 'Hamstring curls'), { readOnly: true })).toBeNull();
    await expect(api.createTemplate(user, {
      name: 'Needs disambiguation', cycle_span_days: 7,
      days: [
        namedDay('Lower', 0, 'Hamstring curls', 'Weighted wide-grip pull-ups'),
        { name: 'Upper', day_offset: 3, planned_exercises: [
          { exercise_name: 'Pull-Up', variant_name: 'Uncatalogued variation' },
          { exercise_name: 'Barbell Pinwheel Hold', custom_exercise: { primary_muscle: 'forearms', movement_pattern: 'carry', equipment: ['barbell'] } },
          { exercise_name: 'Resistance Band Bench Press' },
        ] },
      ],
    })).rejects.toMatchObject({
      code: 'AMBIGUOUS_INPUT', status: 422, details: { unresolved: [
        { path: 'days.0.planned_exercises.0', reason: 'ambiguous_exercise', candidates: expect.arrayContaining([
          expect.objectContaining({ exercise_name: 'Seated Leg Curl' }), expect.objectContaining({ exercise_name: 'Lying Leg Curl' }),
        ]) },
        { path: 'days.0.planned_exercises.1', reason: 'unknown_exercise' },
        { path: 'days.1.planned_exercises.0.variant_name', reason: 'unknown_variant', candidates: expect.any(Array) },
        { path: 'days.1.planned_exercises.2', reason: 'unknown_exercise' },
      ] },
    });
    expect(await customCatalog(user)).toEqual([]);
    expect(await api.listTemplates(user)).toMatchObject({ active_id: null, templates: [] });
  });

  it('keeps explicitly unresolved entries independent across days and creates only supplied anatomy', async () => {
    const user = await account();
    const archived = await pool.query<{ id: string }>(
      `UPDATE exercise_variants v SET archived_at = now() FROM exercises e
        WHERE v.exercise_id = e.id AND v.user_id IS NULL
          AND (e.slug, v.slug) IN (('pull-up','weighted-neutral-grip'), ('lat-pulldown','standard-grip')) RETURNING v.id`,
    );
    expect(archived.rowCount).toBe(2);
    try {
      const custom = { exercise_name: 'Barbell Pinwheel Hold', custom_exercise: {
        movement_pattern: 'carry', primary_muscle: 'forearms', equipment: ['barbell'], tracking_type: 'load_duration',
      } };
      const template = await api.createTemplate(user, {
        name: 'Preview unresolved with explicit custom anatomy', cycle_span_days: 7,
        days: [
          { name: 'First', planned_exercises: [
            { exercise_name: 'Weighted neutral-grip pull-ups', resolution_mode: 'preserve_unresolved' },
            { exercise_name: 'Standard-grip lat pulldowns', resolution_mode: 'preserve_unresolved' }, custom,
          ] },
          { name: 'Second', planned_exercises: [
            { exercise_name: 'Wide-grip pull-ups' }, { exercise_name: 'Wide-grip lat pulldowns' },
            { exercise_name: 'Barbell Pinwheel Hold', resolution_mode: 'preserve_unresolved' }, custom,
          ] },
        ],
      });
      const [first, second] = template.days;
      expect(first?.planned_exercises).toMatchObject([
        { exercise_name: 'Weighted neutral-grip pull-ups', resolution_status: 'unresolved', variant_id: null },
        { exercise_name: 'Standard-grip lat pulldowns', resolution_status: 'unresolved', variant_id: null },
        { exercise_name: 'Barbell Pinwheel Hold', resolution_status: 'custom', primary_muscles: ['forearms'] },
      ]);
      expect(second?.planned_exercises).toMatchObject([
        { variant_name: 'Wide-Grip Pull-Up', resolution_status: 'resolved' },
        { variant_name: 'Wide-Grip Lat Pulldown', resolution_status: 'resolved' },
        { exercise_name: 'Barbell Pinwheel Hold', resolution_status: 'unresolved' },
        { exercise_id: first?.planned_exercises[2]?.exercise_id, resolution_status: 'custom' },
      ]);
      expect(await customCatalog(user)).toEqual([{ name: 'Barbell Pinwheel Hold', movement_pattern: 'carry', primary_muscles: ['forearms'] }]);
      expect(await api.getTemplate(user, template.id)).toEqual(template);
    } finally {
      await pool.query('UPDATE exercise_variants SET archived_at = NULL WHERE id = ANY($1::uuid[])', [archived.rows.map(({ id }) => id)]);
    }
  });
});

describe('training schedule and workout adherence', () => {
  it('advances a three-day beginner sequence with rest gaps after a delayed session', async () => {
    const user = await account();
    await api.createTemplate(user, {
      name: 'Beginner three days', cycle_span_days: 7,
      days: [namedDay('A', 0, 'Goblet Squat'), namedDay('B', 2, 'Push-Up'), namedDay('C', 4, 'Seated Cable Row')],
    });
    now = new Date('2026-12-02T17:00:00Z');
    expect((await api.training(user)).next_planned).toMatchObject({ day_name: 'A', suggested_date: '2026-12-02' });
    const { session } = await api.startWorkout(user, { next_planned: true });
    expect(await api.finishWorkout(user, session.id, {})).toMatchObject({
      advanced: true, next_planned: { day_name: 'B', suggested_date: '2026-12-04' },
    });
  });

  it('selects the correct four-week occurrence, skips outside grace and completes catch-up once', async () => {
    const user = await account();
    const template = await api.createTemplate(user, {
      name: 'Shift worker rotation', cycle_span_days: 28, drift_policy: 'calendar_locked',
      days: [namedDay('A', 1), namedDay('B', 2), namedDay('C', 6), namedDay('D', 11), namedDay('E', 13), namedDay('F', 18), namedDay('G', 24), namedDay('H', 26)],
    });
    now = new Date('2026-12-08T17:00:00Z');
    expect((await api.training(user)).next_planned).toMatchObject({ day_name: 'D', suggested_date: '2026-12-11' });
    await api.updateTemplate(user, template.id, { drift_policy: 'catch_up_window', catch_up_window_days: 2 });
    expect((await api.training(user)).next_planned).toMatchObject({ day_name: 'C', suggested_date: '2026-12-08' });
    const { session } = await api.startWorkout(user, { next_planned: true });
    expect(await api.finishWorkout(user, session.id, {})).toMatchObject({
      advanced: true, next_planned: { day_name: 'D', suggested_date: '2026-12-11' },
    });
    now = new Date('2026-12-29T17:00:00Z');
    expect((await api.training(user)).next_planned).toMatchObject({ day_name: 'A', cycle_number: 2, suggested_date: '2026-12-29' });
    const wrapped = await api.startWorkout(user, { next_planned: true });
    expect(wrapped.session.cycle).toMatchObject({ cycle_number: 2, cycle_position: 1 });
    expect(await api.finishWorkout(user, wrapped.session.id, {})).toMatchObject({
      advanced: true, next_planned: { day_name: 'B', cycle_number: 2, suggested_date: '2026-12-30' },
    });
  });

  it('defers the same workout, skips it explicitly and keeps an open snapshot safe during edits', async () => {
    const user = await account();
    const template = await api.createTemplate(user, {
      name: 'Editable calendar', cycle_span_days: 7, drift_policy: 'calendar_locked',
      days: [namedDay('A', 0, 'Push-Up'), namedDay('B', 3, 'Dumbbell Bench Press'), namedDay('C', 5, 'Plank')],
    });
    const patch = (raw: unknown) => app.db.withUserTransaction(user, (tx) =>
      updateTemplate(tx, userCtx(user), template.id, TemplatePatchInput.parse(raw), now));
    expect(await patch({ defer: { defer_days: 2 } })).toMatchObject({ anchor_date: '2026-12-02', next_cycle_position: 1 });
    expect((await api.training(user)).next_planned).toMatchObject({ day_name: 'A', suggested_date: '2026-12-02' });
    expect(await patch({ advance: 'next' })).toMatchObject({ anchor_date: '2026-12-02', next_cycle_position: 2 });
    expect((await api.training(user)).next_planned).toMatchObject({ day_name: 'B', suggested_date: '2026-12-05' });
    expect(await patch({ defer: { anchor_date: '2026-12-04' } })).toMatchObject({ anchor_date: '2026-12-04', next_cycle_position: 2 });
    const { session } = await api.startWorkout(user, { next_planned: true });
    expect(session.plan).toMatchObject([{ exercise_name: 'Dumbbell Bench Press' }]);
    await patch({ days: [namedDay('A', 0), namedDay('Deload B', 4, 'Lying Leg Curl')] });
    const finished = await api.finishWorkout(user, session.id, {});
    expect(finished).toMatchObject({ advanced: false, next_planned: { day_name: 'Deload B', suggested_date: '2026-12-08' } });
    expect(finished.session.cycle).toMatchObject({ day_name: 'B' });
    expect(finished.session.plan).toEqual(session.plan);
  });

  it('compares the frozen deload prescription against mixed load modes, supersets and cardio', async () => {
    const user = await account();
    const template = await api.createTemplate(user, {
      name: 'Deload practice', cycle_span_days: 7,
      days: [{
        name: 'Easy full body', day_offset: 0, is_deload: true, deload: { set_fraction: 0.5, load_fraction: 0.5 },
        planned_exercises: [
          { exercise_name: 'Single-arm cable row', sets: 2, reps_min: 8, reps_max: 12, target_rir: 2, target_load: { value: 40, unit: 'lb' },
            superset_group: 'pair', progression_rule: { type: 'double_progression', increment: { value: 5, unit: 'lb' } } },
          { exercise_name: 'Weighted Neutral-Grip Pull-Up', sets: 2, reps: 8, superset_group: 'pair', target_load: { value: 20, unit: 'kg' } },
          { exercise_name: 'Parallel Bar Dip', alternatives: ['Assisted Dip'], reps: 8, sets: 2 },
          { exercise_name: 'Push-Up', sets: 2, reps: 8 },
          { exercise_name: 'Rowing Machine', sets: 1, duration_s: 60 },
          { exercise_name: 'Plank', sets: 2, duration_s: 30, optional: true, is_deload: false },
        ],
      }],
    });
    expect(await api.getTemplate(user, template.id)).toEqual(template);
    expect(template.days[0]).toMatchObject({ is_deload: true, planned_exercises: [
      { is_unilateral: true, progression_rule: { type: 'double_progression' }, superset_group: 'pair' },
      { superset_group: 'pair' }, { alternatives: ['Assisted Dip'] }, {}, {}, { optional: true, is_deload: false },
    ] });
    const { session } = await api.startWorkout(user, { next_planned: true, bodyweight_ref: { value: 80, unit: 'kg' } });
    expect(session.plan?.at(-1)).toMatchObject({ kind: 'day_metadata', is_deload: true, deload: { set_fraction: 0.5 } });
    const stored = await pool.query('SELECT plan_snapshot_json FROM workout_sessions WHERE id = $1', [session.id]);
    expect(WorkoutPlanSnapshot.parse(stored.rows[0]?.plan_snapshot_json)).toMatchObject({ is_deload: true, day_offset: 0, scheduled_date: '2026-11-30' });
    const [row, pull, _dip, push, cardio] = template.days[0]!.planned_exercises;
    const result = await api.logSets(user, session.id, { sets: [
      { exercise_id: row!.exercise_id, load: { value: 9.0718474, unit: 'kg' }, reps: 10, rir: 2 },
      { exercise_id: pull!.exercise_id, variant_id: pull!.variant_id, load: { value: 10, unit: 'kg' }, reps: 8 },
      { exercise: 'Assisted Dip', load: { value: 35, unit: 'lb' }, reps: 8 },
      { exercise_id: push!.exercise_id, reps: 8 },
      { exercise_id: cardio!.exercise_id, duration_s: 60, distance: { value: 200, unit: 'm' } },
    ] });
    expect(result.session.blocks.map((block) => block.load_mode)).toEqual([
      'external', 'weighted_bodyweight', 'assisted_bodyweight', 'bodyweight_only', 'external',
    ]);
    await api.logCardio(user, {
      activity_type: 'walk', duration_s: 600, distance: { value: 0.5, unit: 'mi' }, session_id: session.id,
    });
    const adherence = await app.db.withUserTransaction(user, (tx) => getWorkoutAdherence(tx, session.id), { readOnly: true });
    expect(adherence).toMatchObject({
      adherence_fraction: 1, required_prescribed_sets: 5, required_compliant_sets: 5,
      movements: [
        { status: 'met', per_side: { left: { completed: 1 }, right: { completed: 1 } } },
        { status: 'met' }, { status: 'met', sets: [{ substituted: true }] }, { status: 'met' }, { status: 'met' },
        { status: 'incomplete', optional: true, is_deload: false, prescribed_sets: 2 },
      ],
    });
    expect((await pool.query(`SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)).rows)
      .toEqual([{ count: 33 }]);
  });

  it('counts "Left side" / "Right side" tagged unilateral sets per side instead of as both sides', async () => {
    expect(setSideFromNotes('Left side')).toBe('left');
    expect(setSideFromNotes(' right side ')).toBe('right');
    expect(setSideFromNotes('Right side · grip slipped')).toBe('right');
    expect(setSideFromNotes('left side then right side')).toBeNull();
    expect(setSideFromNotes(null)).toBeNull();

    const user = await account();
    const template = await api.createTemplate(user, {
      name: 'Unilateral day', cycle_span_days: 7,
      days: [{ name: 'Rows', day_offset: 0, planned_exercises: [{ exercise_name: 'Single-arm cable row', sets: 2, reps: 10 }] }],
    });
    const row = template.days[0]!.planned_exercises[0]!;
    expect(row.is_unilateral).toBe(true);
    const { session } = await api.startWorkout(user, { next_planned: true });
    const set = (notes: string) => ({ exercise_id: row.exercise_id, load: { value: 20, unit: 'kg' as const }, reps: 10, notes });
    await api.logSets(user, session.id, { sets: [set('Left side'), set('Left side')] });
    const adherence = (await app.db.withUserTransaction(user, (tx) => getWorkoutAdherence(tx, session.id), { readOnly: true }))!;
    // Two left-only sets must not satisfy the right side.
    expect(adherence.movements[0]).toMatchObject({
      status: 'incomplete', completed_sets: 0, per_side: { left: { completed: 2 }, right: { completed: 0 } },
    });

    await api.logSets(user, session.id, { sets: [set('Right side'), set('Right side')] });
    const after = (await app.db.withUserTransaction(user, (tx) => getWorkoutAdherence(tx, session.id), { readOnly: true }))!;
    expect(after.movements[0]).toMatchObject({
      status: 'met', completed_sets: 2, per_side: { left: { completed: 2 }, right: { completed: 2 } },
    });
  });

  it('preserves version and cursor when renaming mid-workout, enforces 7-day weekly_fixed defers, and reuses custom definitions across days', async () => {
    const user = await account();
    const customDef = {
      exercise_name: 'Kettlebell Suitcases Carry',
      custom_exercise: {
        movement_pattern: 'carry',
        primary_muscle: 'core',
        equipment: ['kettlebell'],
        tracking_type: 'load_duration',
      },
    };
    const template = await api.createTemplate(user, {
      name: 'Weekly fixed base',
      schedule_mode: 'weekly_fixed',
      cycle_span_days: 7,
      days: [
        { name: 'Mon', day_offset: 0, planned_exercises: [customDef] },
        { name: 'Thu', day_offset: 3, planned_exercises: [customDef] },
      ],
    });
    const firstId = template.days[0]?.planned_exercises[0]?.exercise_id;
    const secondId = template.days[1]?.planned_exercises[0]?.exercise_id;
    expect(firstId).toBeTruthy();
    expect(secondId).toBe(firstId);
    expect(await customCatalog(user)).toHaveLength(1);

    await expect(
      app.db.withUserTransaction(user, (tx) =>
        updateTemplate(tx, userCtx(user), template.id, TemplatePatchInput.parse({ defer: { defer_days: 2 } }), now),
      ),
    ).rejects.toThrow(/multiples of 7 days/);

    const { session } = await api.startWorkout(user, { next_planned: true });
    const vBefore = (await pool.query<{ version: number }>('SELECT version FROM workout_templates WHERE id = $1', [template.id])).rows[0]?.version;
    await api.updateTemplate(user, template.id, { name: 'Renamed weekly fixed' });
    const vAfter = (await pool.query<{ version: number }>('SELECT version FROM workout_templates WHERE id = $1', [template.id])).rows[0]?.version;
    expect(vAfter).toBe(vBefore);

    const finished = await api.finishWorkout(user, session.id, {});
    expect(finished).toMatchObject({ advanced: true, next_planned: { day_name: 'Thu' } });
  });
});
