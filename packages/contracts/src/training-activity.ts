import { z } from 'zod/v4';
import { CardioActivityType, DistanceUnit, Instant, LocalDate, Uuid } from './common';

export const ActivityDeleteIds = z.array(Uuid).min(1).max(30);

export const WorkoutMetadataFields = z.strictObject({
  title: z.string().trim().min(1).max(120).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  session_rpe: z.number().min(1).max(10).nullable().optional(),
  local_date: LocalDate.optional(),
});

export const WorkoutSessionPatchInput = WorkoutMetadataFields.refine(
  (patch) => Object.values(patch).some((value) => value !== undefined), { message: 'Nothing to update' },
);
export type WorkoutSessionPatchInput = z.infer<typeof WorkoutSessionPatchInput>;

export const CardioActivityFields = z.strictObject({
  activity_type: CardioActivityType,
  started_at: Instant.optional(),
  duration_s: z.number().int().min(1).max(172800),
  distance: z.strictObject({ value: z.number().gt(0).max(100000), unit: DistanceUnit }).nullable().optional(),
  avg_heart_rate: z.number().int().min(25).max(250).nullable().optional(),
  max_heart_rate: z.number().int().min(25).max(250).nullable().optional(),
  rpe: z.number().min(1).max(10).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export function validCardioHeartRates({ avg_heart_rate, max_heart_rate }: { avg_heart_rate?: number | null; max_heart_rate?: number | null }) {
  return avg_heart_rate == null || max_heart_rate == null || max_heart_rate >= avg_heart_rate;
}

export const CardioPatchInput = CardioActivityFields.partial()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), { message: 'Nothing to update' })
  .refine(validCardioHeartRates, { message: 'max_heart_rate must be >= avg_heart_rate', path: ['max_heart_rate'] });
export type CardioPatchInput = z.infer<typeof CardioPatchInput>;

const NonNegativeCount = z.number().int().min(0);
const NonNegativeVolume = z.number().min(0);

export const CardioWeekTotalsDto = z.strictObject({
  sessions: NonNegativeCount,
  moving_s: NonNegativeCount,
  distance_m: NonNegativeVolume.nullable(),
});

export const MuscleVolumeDto = z.strictObject({
  muscle: z.string(),
  sets: NonNegativeCount,
  volume_kg: NonNegativeVolume,
  secondary_sets: NonNegativeCount.optional(),
  last_trained_date: LocalDate.nullable().optional(),
  exercises: z.array(z.strictObject({
    exercise_id: Uuid,
    exercise_name: z.string(),
    sets: z.number().int().min(1),
    volume_kg: NonNegativeVolume,
  })).optional(),
});

export const WeeklyTrainingTotalsDto = z.strictObject({
  weekly_total_sets: NonNegativeCount,
  weekly_total_volume_kg: NonNegativeVolume,
  sessions_last_7d: NonNegativeCount,
  cardio_last_7d: CardioWeekTotalsDto,
});
