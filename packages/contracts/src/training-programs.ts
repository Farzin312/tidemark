import { z } from 'zod/v4';
import { LoadMode, LocalDate, Uuid } from './common';
import { ExerciseFields } from './catalog-inputs';

export const ProgramScheduleMode = z.enum(['rotating_cycle', 'weekly_fixed', 'unscheduled']);
export const ProgramDriftPolicy = z.enum(['sequence_preserving', 'calendar_locked', 'catch_up_window']);
export const ProgramDefer = z.union([
  z.strictObject({ defer_days: z.number().int().min(1).max(366) }),
  z.strictObject({ anchor_date: LocalDate }),
]);

const LoadTarget = z.strictObject({ value: z.number().min(0).max(2000), unit: z.enum(['kg', 'lb']) });
const ProgressionRule = z.strictObject({
  type: z.enum(['double_progression', 'linear_load', 'rpe_cap', 'manual']),
  notes: z.string().trim().max(300).optional(),
  increment: LoadTarget.optional(),
  rpe_cap: z.number().min(1).max(10).optional(),
});
const Deload = z.strictObject({
  set_fraction: z.number().gt(0).max(1).optional(),
  load_fraction: z.number().gt(0).max(1).optional(),
});

export const TemplateDayMetadata = z.object({ is_deload: z.boolean().optional(), deload: Deload.optional() });
export const WorkoutPlanDayMetadata = TemplateDayMetadata.extend({
  kind: z.literal('day_metadata'),
});

const PlanCustomExercise = ExerciseFields.omit({ name: true }).extend({
  equipment: ExerciseFields.shape.equipment.unwrap(),
  movement_pattern: ExerciseFields.shape.movement_pattern.unwrap(),
});

const ExerciseResolution = z.enum(['resolved', 'custom', 'unresolved']);
const ExerciseResolutionIssue = z.strictObject({
  reason: z.enum(['unknown_exercise', 'ambiguous_exercise', 'unknown_variant', 'ambiguous_variant']),
  candidates: z.array(z.strictObject({
    exercise_id: Uuid, exercise_name: z.string(), variant_id: Uuid.optional(), variant_name: z.string().optional(),
  })),
});

const plannedExerciseFields = {
  exercise_id: Uuid.optional(),
  exercise_slug: z.string().max(80).optional(),
  exercise_name: z.string().trim().min(1).max(120).optional(),
  variant_id: Uuid.nullable().optional(),
  variant_name: z.string().trim().min(1).max(120).nullable().optional(),
  sets: z.number().int().min(1).max(20).default(3),
  reps: z.number().int().min(1).max(100).nullable().optional(),
  reps_min: z.number().int().min(1).max(100).nullable().optional(),
  reps_max: z.number().int().min(1).max(100).nullable().optional(),
  duration_s: z.number().int().min(1).max(7200).nullable().optional(),
  target_rir: z.number().min(0).max(10).nullable().optional(),
  rest_s: z.number().int().min(10).max(600).nullable().optional(),
  superset_group: z.string().trim().max(16).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  load_mode: LoadMode.optional(),
  target_load: LoadTarget.optional(),
  tempo: z.string().trim().max(24).nullable().optional(),
  alternatives: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
  optional: z.boolean().optional(),
  is_unilateral: z.boolean().optional(),
  is_deload: z.boolean().optional(),
  deload: Deload.optional(),
  progression_rule: ProgressionRule.optional(),
};

export const PlannedExercise = z.object({
  ...plannedExerciseFields,
  custom_exercise: PlanCustomExercise.optional(),
  resolution_mode: z.enum(['require_match', 'preserve_unresolved']).optional(),
})
  .refine((p) => Boolean(p.exercise_id || p.exercise_slug || p.exercise_name), {
    message: 'Provide an exercise ID, slug, or name',
  })
  .refine((p) => p.reps_min == null || p.reps_max == null || p.reps_max >= p.reps_min, {
    path: ['reps_max'], message: 'reps_max must be at least reps_min',
  })
  .refine((p) => !p.custom_exercise || Boolean(p.exercise_name && !p.exercise_id && !p.exercise_slug && !p.variant_id && !p.variant_name), {
    path: ['custom_exercise'], message: 'Custom exercise anatomy requires a name and no catalog or variant identifiers',
  });

export const TemplateDayInput = TemplateDayMetadata.extend({
  name: z.string().trim().min(1).max(80),
  focus: z.string().max(120).nullable().optional(),
  day_offset: z.number().int().min(0).max(55).nullable().optional(),
  estimated_duration_min: z.number().int().min(1).max(600).nullable().optional(),
  planned_exercises: z.array(PlannedExercise).max(30).default([]),
});

/** Enriched plan as stored for new templates. Legacy plans may still omit the newer fields. */
export const PlannedExerciseDto = z.looseObject({
  ...plannedExerciseFields,
  sets: z.number().int().optional(),
  primary_muscles: z.array(z.string()).optional(),
  resolution_status: ExerciseResolution.optional(),
  resolution_issue: ExerciseResolutionIssue.optional(),
});
export type PlannedExerciseDto = z.infer<typeof PlannedExerciseDto>;

export const WorkoutPlanSnapshot = TemplateDayMetadata.extend({
  kind: z.literal('template_day'),
  day_name: z.string(),
  day_offset: z.number().int().nullable(),
  scheduled_date: LocalDate.nullable(),
  template_version: z.number().int().min(1),
  cursor: z.object({ cycle_number: z.number().int().min(1), position: z.number().int().min(1) }).nullable(),
  planned_exercises: z.array(PlannedExerciseDto),
});

export const TemplateDayDto = TemplateDayMetadata.strict().extend({
  id: Uuid,
  cycle_position: z.number().int().min(1),
  day_offset: z.number().int().nullable(),
  name: z.string(),
  focus: z.string().nullable(),
  estimated_duration_min: z.number().int().nullable(),
  planned_exercises: z.array(PlannedExerciseDto),
});
export type TemplateDayDto = z.infer<typeof TemplateDayDto>;

export const WorkoutTemplateDto = z.strictObject({
  id: Uuid,
  name: z.string(),
  description: z.string().nullable(),
  schedule_mode: ProgramScheduleMode,
  cycle_length: z.number().int(),
  cycle_span_days: z.number().int(),
  drift_policy: ProgramDriftPolicy,
  catch_up_window_days: z.number().int().nullable(),
  anchor_date: LocalDate,
  next_cycle_position: z.number().int().min(1),
  cycle_number: z.number().int().min(1),
  is_active: z.boolean(),
  days: z.array(TemplateDayDto),
});
export type WorkoutTemplateDto = z.infer<typeof WorkoutTemplateDto>;

export const ProgramPresetId = z.string().min(1).max(60);
export const ProgramPresetDto = z.strictObject({
  id: ProgramPresetId,
  name: z.string(),
  tagline: z.string(),
  description: z.string(),
  category: z.enum(['hypertrophy', 'strength', 'glutes_lower', 'home_dumbbell', 'bootcamp']),
  goal: z.string(),
  level: z.enum(['beginner', 'intermediate']),
  equipment: z.array(z.string()).readonly(),
  days_per_week: z.number().int().min(1).max(7),
  cycle_span_days: z.number().int().min(1).max(56),
  schedule_mode: ProgramScheduleMode,
  drift_policy: ProgramDriftPolicy,
  days: z.array(TemplateDayInput).readonly(),
}).readonly();
export type ProgramPreset = z.infer<typeof ProgramPresetDto>;
