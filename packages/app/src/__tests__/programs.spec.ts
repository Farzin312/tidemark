import { ProgramPresetDto } from '@cadence/contracts';
import { describe, expect, it } from 'vitest';
import { getProgramPreset, listProgramPresets } from '../services/programs';
import { TemplateInput } from '../services/training';

describe('starter workout programs', () => {
  const presets = listProgramPresets();

  it('has eight uniquely identified programs covering all five categories', () => {
    expect(presets).toHaveLength(8);
    expect(new Set(presets.map((p) => p.id)).size).toBe(8);
    expect(new Set(presets.map((p) => p.category))).toEqual(new Set([
      'hypertrophy', 'strength', 'glutes_lower', 'home_dumbbell', 'bootcamp',
    ]));
    expect(getProgramPreset('strength_5x5')?.days_per_week).toBe(3);
    expect(getProgramPreset('unknown')).toBeUndefined();
  });

  it.each(presets)('validates the metadata and full plan for $id', (preset) => {
    expect(() => ProgramPresetDto.parse(preset)).not.toThrow();
    const parsed = TemplateInput.parse(preset);
    expect(parsed.days).toHaveLength(preset.days_per_week);
    expect(parsed.cycle_span_days).toBe(7);
    expect(parsed.schedule_mode).toBe('rotating_cycle');
    expect(parsed.drift_policy).toBe('sequence_preserving');
    const offsets = parsed.days.map((day) => day.day_offset!);
    expect(offsets.every((n, i) => n < parsed.cycle_span_days && (i === 0 || n > offsets[i - 1]!))).toBe(true);
    for (const day of parsed.days) {
      expect(day.planned_exercises.length).toBeGreaterThanOrEqual(4);
      expect(day.planned_exercises.length).toBeLessThanOrEqual(6);
      for (const exercise of day.planned_exercises) {
        expect(exercise).toMatchObject({ exercise_name: expect.any(String), notes: expect.any(String), rest_s: expect.any(Number) });
        if (exercise.duration_s == null) expect(exercise).toMatchObject({ reps_min: expect.any(Number), reps_max: expect.any(Number), target_rir: expect.any(Number) });
      }
    }
  });
});
