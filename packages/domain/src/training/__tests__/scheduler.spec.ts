import { describe, expect, it } from 'vitest';
import { compareTrainingAdherence, type PerformedTrainingSet } from '../adherence';
import { nextScheduledSession, type ScheduleInput } from '../scheduler';

describe('training schedule', () => {
  const calendar = (today: string, dayOffsets: number[], spanDays = 7) => ({
    today, anchorDate: '2026-11-30', dayOffsets, spanDays,
  });
  const beginner = ['beginner-a', 'beginner-b', 'beginner-c'];
  const next = (policy: ScheduleInput['policy'], options?: Partial<ScheduleInput>) =>
    nextScheduledSession({ policy, dayIds: beginner, lastCompleted: null, calendar: calendar('2026-12-04', [0, 2, 4]), ...options });

  it('supports three nonconsecutive workouts and rolls into the next week', () => {
    expect(next('calendar_locked')).toEqual({ dayId: 'beginner-c', position: 3, cycleNumber: 1, scheduledDate: '2026-12-04' });
    expect(next('calendar_locked', { calendar: calendar('2026-12-05', [0, 2, 4]) }))
      .toMatchObject({ dayId: 'beginner-a', cycleNumber: 2, scheduledDate: '2026-12-07' });
    expect(next('sequence_preserving', { calendar: undefined, lastCompleted: 1 }))
      .toMatchObject({ dayId: 'beginner-b', scheduledDate: null });
  });

  it('evaluates irregular shift-worker spacing and a 4-week schedule without a weekly reset', () => {
    const dayIds = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const offsets = [1, 2, 6, 11, 13, 18, 24, 26];
    expect(next('calendar_locked', { dayIds, calendar: calendar('2026-12-08', offsets, 28) }))
      .toMatchObject({ dayId: 'd', cycleNumber: 1, scheduledDate: '2026-12-11' });
    expect(next('calendar_locked', { dayIds, calendar: calendar('2026-12-27', offsets, 28) }))
      .toMatchObject({ dayId: 'a', cycleNumber: 2, scheduledDate: '2026-12-29' });
  });

  it('catches up only within grace and excludes already resolved occurrences', () => {
    const onFriday = calendar('2026-12-04', [0, 2, 4]);
    expect(next('catch_up_window', { calendar: onFriday })).toMatchObject({ dayId: 'beginner-b', scheduledDate: '2026-12-02' });
    expect(next('catch_up_window', { calendar: { ...onFriday, resolvedDates: ['2026-12-02'] } }))
      .toMatchObject({ dayId: 'beginner-c', scheduledDate: '2026-12-04' });
    expect(next('catch_up_window', { calendar: { ...onFriday, catchUpWindowDays: 1 } }))
      .toMatchObject({ dayId: 'beginner-c', scheduledDate: '2026-12-04' });
  });

  it('uses an advanced cursor for a skip and a later anchor for a defer', () => {
    expect(next('calendar_locked', { calendar: calendar('2026-11-30', [0, 2, 4]), cursor: { cycleNumber: 1, position: 2 } }))
      .toMatchObject({ dayId: 'beginner-b', scheduledDate: '2026-12-02' });
    expect(next('calendar_locked', { calendar: { ...calendar('2026-11-30', [0, 2, 4]), anchorDate: '2026-12-03' } }))
      .toMatchObject({ dayId: 'beginner-a', scheduledDate: '2026-12-03' });
  });

  it('supports omitted offsets in sequence mode and validates calendar positions', () => {
    expect(next('sequence_preserving', { calendar: { ...calendar('2026-12-04', [0, 2, 4]), dayOffsets: [0, null, 4] }, lastCompleted: 1 }))
      .toMatchObject({ dayId: 'beginner-b', scheduledDate: null });
    expect(() => next('calendar_locked', { calendar: calendar('2026-12-04', [0, 3, 3]) })).toThrow('Invalid cycle offsets');
    expect(() => next('calendar_locked', { cursor: { cycleNumber: 1, position: 4 } })).toThrow('Invalid schedule cursor');
  });
});

describe('training adherence', () => {
  const performed = (exercise_id: string, patch: Partial<PerformedTrainingSet> = {}): PerformedTrainingSet => ({
    exercise_id, load_mode: 'bodyweight_only', reps: 10, rir: 2, ...patch,
  });

  it('counts paired unilateral sets, ignores warmups and leaves required work missing if one side is unlogged', () => {
    const day = { planned_exercises: [{ exercise_id: 'row', sets: 2, is_unilateral: true, reps_min: 8, reps_max: 12, target_rir: 2 }] };
    const actual = [
      performed('row', { side: 'left' }),
      performed('row', { side: 'left', reps: 13 }),
      performed('row', { side: 'right' }),
      performed('row', { side: 'right', set_type: 'warmup' }),
      performed('row', { side: 'right', is_completed: false }),
    ];
    expect(compareTrainingAdherence(day, actual)).toMatchObject({
      adherence_fraction: 0.5,
      movements: [{
        status: 'incomplete', prescribed_sets: 2, completed_sets: 1, compliant_sets: 1,
        per_side: { left: { completed: 2, compliant: 1 }, right: { completed: 1, compliant: 1 } },
      }],
    });
    expect(compareTrainingAdherence(day, [...actual, performed('row', { side: 'right', rir: 1 })]).movements[0])
      .toMatchObject({ status: 'off_target', completed_sets: 2, compliant_sets: 1 });
  });

  it('credits swaps with shared rep and effort targets and keeps optional work outside the denominator', () => {
    const report = compareTrainingAdherence({ planned_exercises: [
      { exercise_id: 'dip', sets: 1, reps: 10, target_rir: 2, alternatives: ['Assisted Dip (Machine)'] },
      { exercise_id: 'plank', sets: 1, duration_s: 30, optional: true },
    ] }, [
      performed('machine-dip', { exercise_name: 'Assisted Dip (Machine)', load_mode: 'assisted_bodyweight', load: { value: 20, unit: 'kg' } }),
      performed('rowing', { load_mode: 'external', reps: null, duration_s: 90 }),
    ]);
    expect(report).toMatchObject({
      adherence_fraction: 1, required_prescribed_sets: 1, extra_working_set_indexes: [1],
      movements: [
        { status: 'met', sets: [{ substituted: true, deviations: [] }] },
        { status: 'incomplete', optional: true },
      ],
    });
  });

  it('prioritizes the prescribed variant and avoids double credit when an alternative is also prescribed', () => {
    const report = compareTrainingAdherence({ planned_exercises: [
      { exercise_id: 'pull', variant_id: 'wide', sets: 1, alternatives: ['row'] },
      { exercise_id: 'row', sets: 1 },
      { exercise_id: 'pull', variant_id: 'neutral', sets: 1 },
    ] }, [
      performed('row', { exercise_name: 'Row' }),
      performed('pull', { variant_id: 'neutral' }),
    ]);
    expect(report.movements.map((movement) => movement.status)).toEqual(['incomplete', 'met', 'met']);
    expect(report.adherence_fraction).toBeCloseTo(2 / 3);
  });

  it('scales deload sets and load, converts lb, and checks weighted, assisted and unweighted work', () => {
    const report = compareTrainingAdherence({
      is_deload: true, deload: { set_fraction: 0.5, load_fraction: 0.5 },
      planned_exercises: [
        { exercise_id: 'pull', sets: 2, reps: 10, load_mode: 'weighted_bodyweight', target_load: { value: 20, unit: 'lb' } },
        { exercise_id: 'dip', sets: 2, reps: 10, load_mode: 'assisted_bodyweight', target_load: { value: 20, unit: 'kg' } },
        { exercise_id: 'push', sets: 2, reps: 10, load_mode: 'bodyweight_only', target_load: { value: 0, unit: 'kg' }, progression_rule: { type: 'rpe_cap', rpe_cap: 8 } },
        { exercise_id: 'run', sets: 1, duration_s: 60 },
      ],
    }, [
      performed('pull', { load_mode: 'weighted_bodyweight', load: { value: 4.5359237, unit: 'kg' } }),
      performed('dip', { load_mode: 'assisted_bodyweight', bodyweight_ref_kg: 80, load: { value: 50, unit: 'kg' } }),
      performed('push'),
      performed('run', { load_mode: 'external', reps: null, duration_s: 60 }),
    ]);
    expect(report).toMatchObject({ adherence_fraction: 1, required_prescribed_sets: 4 });
    expect(report.movements.every((movement) => movement.status === 'met' && movement.is_deload)).toBe(true);
  });

  it('skips missing RIR, allows any variant when unspecified, enforces 0.5 kg tolerance, and excludes unresolved slots', () => {
    const day = {
      planned_exercises: [
        { exercise_id: 'bench', sets: 1, reps: 8, target_rir: 2, target_load: { value: 100, unit: 'kg' as const } },
        { exercise_id: 'curl', sets: 1, reps: 10, target_load: { value: 20, unit: 'kg' as const } },
        { exercise_id: 'squat', sets: 1, reps: 5, target_load: { value: 100, unit: 'kg' as const } },
        { exercise_id: 'mystery', sets: 3, reps: 10, resolution_status: 'unresolved' },
      ],
    };
    const report = compareTrainingAdherence(day, [
      performed('bench', { variant_id: 'paused', load_mode: 'external', reps: 8, rir: undefined, load: { value: 100.45, unit: 'kg' } }),
      performed('curl', { variant_id: 'incline-db', load_mode: 'external', reps: 10, rir: 2, load: { value: 20.6, unit: 'kg' } }),
      performed('squat', { load_mode: 'external', reps: 5, rir: 2, load: { value: 100, unit: 'kg' } }),
    ]);
    expect(report.required_prescribed_sets).toBe(3);
    expect(report.adherence_fraction).toBeCloseTo(2 / 3);
    expect(report.movements.map((m) => m.status)).toEqual(['met', 'off_target', 'met', 'unresolved']);
  });
});
