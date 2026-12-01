/** Validated user preferences and biometric facts for coaching context. */
import { z } from 'zod/v4';
import type { UserTx } from '@cadence/db';
import type { ProfileInfo } from '../core';

export const COACH_PROFILE_PREFS = {
  goal_focus: z.enum(['fat_loss', 'maintain', 'lean_bulk', 'recomp', 'performance', 'general_health']),
  dietary_preferences: z.array(z.string().trim().min(1).max(80)).max(12),
  dietary_notes: z.string().max(500),
  training_equipment: z.string().trim().min(1).max(80),
  training_days_per_week: z.number().int().min(1).max(7),
  injuries_or_notes: z.string().max(500),
};

type CoachProfileKey = keyof typeof COACH_PROFILE_PREFS;
type CoachProfile = { [K in CoachProfileKey]?: z.infer<(typeof COACH_PROFILE_PREFS)[K]> };

export async function getCoachProfile(tx: UserTx, keys = Object.keys(COACH_PROFILE_PREFS) as CoachProfileKey[]): Promise<CoachProfile> {
  const { rows } = await tx.query<{ key: CoachProfileKey; value_json: unknown }>(
    "SELECT key, value_json FROM preferences WHERE user_id = $1 AND namespace = 'coach_profile' AND key = ANY($2::text[])",
    [tx.userId, keys],
  );
  return Object.fromEntries(rows.flatMap(({ key, value_json }) => {
    const value = COACH_PROFILE_PREFS[key].safeParse(value_json);
    return value.success ? [[key, value.data]] : [];
  }));
}

export async function coachingProfileContext(tx: UserTx, profile: ProfileInfo, now: Date, withMetrics: boolean) {
  const keys = Object.keys(COACH_PROFILE_PREFS) as CoachProfileKey[];
  const coaching = await getCoachProfile(tx, withMetrics ? keys : keys.filter((key) => key !== 'injuries_or_notes'));
  const weight = withMetrics ? await tx.query<{ kg: number; date: string }>(
    `SELECT value_canonical::float8 AS kg, to_char(local_date, 'YYYY-MM-DD') AS date
       FROM body_measurements WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' AND measured_at <= $2
      ORDER BY measured_at DESC, id DESC LIMIT 1`, [tx.userId, now],
  ) : null;
  return {
    ...(withMetrics && profile.birthYear !== null ? { birth_year: profile.birthYear } : {}),
    ...(withMetrics && profile.sex !== null ? { sex_for_energy_equations: profile.sex } : {}),
    ...(withMetrics && profile.heightCm !== null ? { height_cm: profile.heightCm } : {}),
    ...(profile.activityLevel !== null ? { activity_level: profile.activityLevel } : {}),
    unit_system: profile.unitSystem,
    ...(weight?.rows[0] ? { latest_weight_kg: weight.rows[0].kg, latest_weight_date: weight.rows[0].date } : {}),
    ...(Object.keys(coaching).length > 0 ? { coach_profile: coaching } : {}),
  };
}
