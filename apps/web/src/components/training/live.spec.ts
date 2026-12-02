import { describe, expect, it } from 'vitest';
import { completedWork, draftKey, loggingBlock, newRow, planProgress, resolveRows, setToDraft, toSetInput, type BlockDto, type SetDto } from './live';

const plank = { exercise_id: 'plank', exercise_name: 'Plank', duration_s: 45, sets: 1 };
const exercise = { id: 'plank', name: 'Plank', mode: 'bodyweight_only' as const, equipment: null, unilateral: true };
const held: SetDto = {
  id: 'set', block_index: 1, set_index: 0, set_type: 'working', load_mode: 'bodyweight_only',
  input_load: null, input_unit: null, canonical_load_kg: null, bodyweight_ref_kg: null, bodyweight_fraction: null,
  effective_load_kg: null, reps: null, rir: null, duration_s: 51, distance_m: null, e1rm_kg: null, pr_flags: [],
  is_completed: true, completed_at: null, notes: null,
};

function block(index: number, variant: string | null = null): BlockDto {
  return {
    block_index: index, exercise_id: 'plank', exercise_name: 'Plank', variant_id: variant, variant_name: null,
    tracking_type: 'duration', load_mode: 'bodyweight_only', sets: [{ ...held, block_index: index }],
  };
}

describe('live workout logging', () => {
  it('counts complete side pairs, both-side sets, and excludes warm-ups', () => {
    const left = { set_type: 'working', notes: 'Left side' };
    const right = { set_type: 'working', notes: 'Right side · controlled' };
    expect(completedWork([left, left])).toBe(0);
    expect(completedWork([left, left, right, { ...right, set_type: 'warmup' }, { set_type: 'working' }])).toBe(2);
  });

  it('credits a repeated movement to its own slot, even when logged out of order', () => {
    const items = planProgress([plank, plank], [block(1)]);
    expect(items.map((it) => it.done)).toEqual([0, 1]);
    expect(loggingBlock({ ...exercise, planIndex: 0 }, items[0]!, [block(1)], 2)).toBe(0);
    expect(draftKey({ ...exercise, planIndex: 0 })).not.toBe(draftKey({ ...exercise, planIndex: 1 }));
  });

  it('uses variant identity when legacy blocks are out of plan order', () => {
    const plan = [{ ...plank, variant_id: 'left' }, { ...plank, variant_id: 'right' }];
    const items = planProgress(plan, [block(0, 'right')]);
    expect(items.map((it) => it.done)).toEqual([0, 1]);
    expect(loggingBlock({ ...exercise, variant_id: 'left', planIndex: 0 }, items[0]!, [block(0, 'right')], 2)).toBe(2);
    expect(planProgress([plank], [block(9)])[0]?.done).toBe(1);
  });

  it('keeps typed pounds and suggests seconds without fabricating reps', () => {
    const rows = [{ ...newRow(), load: 100, loadUnit: 'lb' as const }, newRow()];
    const views = resolveRows(rows, { logged: [], cue: null, plan: plank, unit: 'kg', defaultType: 'working' });
    expect(views.map((v) => [v.load, v.reps, v.duration_s])).toEqual([[45.36, null, 45], [45.36, null, 45]]);
    const draft = setToDraft(held, { load: 0, reps: 1 }, 'kg');
    const restored = toSetInput({ ...exercise, blockIndex: 1 }, draft, 'left');
    expect(restored).toMatchObject({ block_index: 1, duration_s: 51, notes: 'Left side' });
    expect(restored).not.toHaveProperty('reps');
  });
});
