/**
 * Gamification read model: level/XP, the Tide mascot, daily Tide rings, repeatable monthly challenges and tiered medals.
 *
 * Everything is derived on read from existing records (meal_entries/meal_entry_items, workout_sessions, exercise_sets,
 * cardio_activities, body_measurements, preferences and goals) — no gamification tables are stored. The pure scoring lives
 * in `@cadence/domain` (`computeGamificationSummary`); this service only gathers per-day facts and validates the DTO.
 */
import { GamificationSummaryDto, MASCOT_PREFERENCE_SCHEMAS, type GoalDto, type MascotPreferenceKey } from '@cadence/contracts';
import { MASCOT_UNLOCKS, computeGamificationSummary, type GamificationDaySummary, type GamificationGoals, type GamificationInput } from '@cadence/domain';
import type { UserTx } from '@cadence/db';
import type { output } from 'zod/v4';
import { getProfileInfo, todayFor, type ProfileInfo } from '../core';
import { Errors } from '../errors';
import { toNum } from '../util/num';
import { getCoachProfile } from './coach-profile';
import { activeGoals, getGoalMilestones } from './goals';
import { bodySnapshot } from './progress';

/** Matches `getHydrationDay`: the hydration card shows 2.5 L until the user sets a target. */
const DEFAULT_HYDRATION_TARGET_ML = 2500;
/** One completed workout or cardio session closes the daily Move ring. */
const MOVE_SESSIONS_PER_DAY = 1;
/** Body-weight goal rates within ±50 g/week read as maintenance. */
const MAINTAIN_RATE_KG = 0.05;

interface DayRow {
  date: string;
  meals: number;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  workouts: number;
  strength_sets: number;
  volume_kg: number;
  prs: number;
  cardio: number;
  weigh_ins: number;
  target_kcal: number | null;
  target_protein_g: number | null;
  target_carbs_g: number | null;
  target_fat_g: number | null;
  weekly_training_target: number | null;
}

export interface GamificationPrefetch {
  /** Body trend rate (kg/week) when the caller already computed `bodySnapshot`. */
  ratePerWeekKg?: number | null;
  /** Body trend weight (kg) from the same `bodySnapshot`. */
  trendKg?: number | null;
  /** Active goals as of today when the caller already loaded them. */
  goals?: readonly GoalDto[];
}

export const MASCOT_PREFERENCE_DEFAULTS = {
  'mascot.gender': 'auto',
  'mascot.costume': 'training',
  'mascot.kit': 'cobalt',
  'mascot.accessory': 'none',
  'mascot.aura': 'none',
  'mascot.title': null,
} as const satisfies Record<MascotPreferenceKey, string | null>;

export async function getMascotCustomization(tx: UserTx) {
  const { rows } = await tx.query<{ key: string; value_json: unknown }>(
    "SELECT key, value_json FROM preferences WHERE user_id = $1 AND namespace = 'mascot'", [tx.userId],
  );
  const stored = new Map(rows.map(({ key, value_json }) => [`mascot.${key}`, value_json]));
  function valueFor<K extends MascotPreferenceKey>(key: K): output<(typeof MASCOT_PREFERENCE_SCHEMAS)[K]> {
    const parsed = MASCOT_PREFERENCE_SCHEMAS[key].safeParse(stored.get(key));
    return (parsed.success ? parsed.data : MASCOT_PREFERENCE_DEFAULTS[key]) as output<(typeof MASCOT_PREFERENCE_SCHEMAS)[K]>;
  }
  return {
    gender: valueFor('mascot.gender'),
    costume: valueFor('mascot.costume'),
    kit: valueFor('mascot.kit'),
    accessory: valueFor('mascot.accessory'),
    aura: valueFor('mascot.aura'),
    title: valueFor('mascot.title'),
  };
}

export async function lockMascotPreferences(tx: UserTx) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`mascot:${tx.userId}`]);
}

/** Shared by Settings, both tool channels, and undo. Serialize changes before reading the prior value. */
export async function prepareMascotPreference(tx: UserTx, now: Date, key: MascotPreferenceKey, value: unknown) {
  const parsed = MASCOT_PREFERENCE_SCHEMAS[key].safeParse(value);
  if (!parsed.success) throw Errors.validation(`Invalid value for ${key}: ${parsed.error.issues[0]?.message}`, key);
  await lockMascotPreferences(tx);
  const unlock = MASCOT_UNLOCKS.find((item) => key === `mascot.${item.kind}` && item.value === parsed.data);
  if (unlock && unlock.required_level > 1) {
    const { level, unlocks } = await getGamificationSummary(tx, now, undefined, { ratePerWeekKg: null });
    if (!unlocks.unlocked_ids.includes(unlock.id)) {
      throw Errors.validation(`${unlock.label} requires ${unlock.unlock_hint}. You are Level ${level.level}.`, key);
    }
  }
  return parsed.data;
}

function hydrationDateFromKey(key: string): string | null {
  const day = /^day_(\d{4})_(\d{2})_(\d{2})$/.exec(key);
  if (day) return `${day[1]}-${day[2]}-${day[3]}`;
  const legacy = /^log\.d(\d{4})(\d{2})(\d{2})$/.exec(key);
  return legacy ? `${legacy[1]}-${legacy[2]}-${legacy[3]}` : null;
}

async function loadDayRows(tx: UserTx, today: string): Promise<DayRow[]> {
  const { rows } = await tx.query<DayRow>(
    `WITH meals AS (
       SELECT e.logged_date AS day, count(DISTINCT e.id)::int AS meals,
              sum(i.energy_kcal)::float8 AS kcal, sum(i.protein_g)::float8 AS protein_g,
              sum(i.carbohydrate_g)::float8 AS carbs_g, sum(i.fat_g)::float8 AS fat_g
         FROM meal_entries e LEFT JOIN meal_entry_items i
           ON i.meal_entry_id = e.id AND i.user_id = e.user_id AND i.status = 'active'
        WHERE e.user_id = $1 AND e.status = 'active' AND e.logged_date <= $2::date GROUP BY e.logged_date
     ), workouts AS (
       SELECT local_date AS day, count(*)::int AS n FROM workout_sessions
        WHERE user_id = $1 AND status = 'completed' AND local_date <= $2::date GROUP BY local_date
     ), sets AS (
       SELECT w.local_date AS day, count(*)::int AS n,
              coalesce(sum(CASE WHEN s.effective_load_kg IS NOT NULL AND s.reps > 0 THEN s.effective_load_kg * s.reps ELSE 0 END), 0)::float8 AS volume_kg,
              count(*) FILTER (WHERE cardinality(s.pr_flags) > 0)::int AS prs
         FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id AND w.user_id = s.user_id
        WHERE s.user_id = $1 AND s.is_completed AND s.set_type <> 'warmup'
          AND w.status IN ('completed', 'in_progress') AND w.local_date <= $2::date
        GROUP BY w.local_date
     ), cardio AS (
       SELECT local_date AS day, count(*)::int AS n FROM cardio_activities
        WHERE user_id = $1 AND status = 'active' AND local_date <= $2::date GROUP BY local_date
     ), weigh AS (
       SELECT local_date AS day, count(*)::int AS n FROM body_measurements
        WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' AND local_date <= $2::date GROUP BY local_date
     ), days AS (
       SELECT day FROM meals UNION SELECT day FROM workouts UNION SELECT day FROM sets
       UNION SELECT day FROM cardio UNION SELECT day FROM weigh
     )
     SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
            coalesce(meals.meals, 0) AS meals, meals.kcal, meals.protein_g, meals.carbs_g, meals.fat_g,
            coalesce(workouts.n, 0) AS workouts, coalesce(sets.n, 0) AS strength_sets,
            coalesce(sets.volume_kg, 0)::float8 AS volume_kg, coalesce(sets.prs, 0) AS prs,
            coalesce(cardio.n, 0) AS cardio, coalesce(weigh.n, 0) AS weigh_ins,
            nt.energy_kcal::float8 AS target_kcal, nt.protein_g::float8 AS target_protein_g,
            nt.carbohydrate_g::float8 AS target_carbs_g, nt.fat_g::float8 AS target_fat_g,
            tf.sessions_per_week::int AS weekly_training_target
       FROM days
       LEFT JOIN meals USING (day) LEFT JOIN workouts USING (day) LEFT JOIN sets USING (day)
       LEFT JOIN cardio USING (day) LEFT JOIN weigh USING (day)
       LEFT JOIN LATERAL (
         SELECT g.energy_kcal, g.protein_g, g.carbohydrate_g, g.fat_g FROM goals g
          WHERE g.user_id = $1 AND g.kind = 'nutrition_targets' AND g.effective_from <= days.day
            AND (g.status = 'active' OR (g.status = 'superseded' AND g.effective_to IS NOT NULL))
            AND (g.effective_to IS NULL OR g.effective_to > days.day)
          ORDER BY g.effective_from DESC, g.created_at DESC LIMIT 1
       ) nt ON true
       LEFT JOIN LATERAL (
         SELECT g.sessions_per_week FROM goals g
          WHERE g.user_id = $1 AND g.kind = 'training_frequency' AND g.effective_from <= days.day
            AND (g.status = 'active' OR (g.status = 'superseded' AND g.effective_to IS NOT NULL))
            AND (g.effective_to IS NULL OR g.effective_to > days.day)
          ORDER BY g.effective_from DESC, g.created_at DESC LIMIT 1
       ) tf ON true
      ORDER BY days.day`,
    [tx.userId, today],
  );
  return rows;
}

async function loadHydration(tx: UserTx, today: string): Promise<{ byDate: Map<string, number>; targetMl: number }> {
  const { rows } = await tx.query<{ key: string; value_json: unknown }>(
    `SELECT key, value_json FROM preferences
      WHERE user_id = $1 AND namespace = 'hydration' AND (key = 'target_ml' OR key LIKE 'day\\_%' OR key LIKE 'log.d%')`,
    [tx.userId],
  );
  const byDate = new Map<string, number>();
  let targetMl = DEFAULT_HYDRATION_TARGET_ML;
  for (const row of rows) {
    if (row.key === 'target_ml') {
      if (typeof row.value_json === 'number' && row.value_json > 0) targetMl = row.value_json;
      continue;
    }
    const date = hydrationDateFromKey(row.key);
    if (!date || date > today) continue;
    const v = row.value_json as { water_ml?: unknown } | null;
    const ml = typeof v?.water_ml === 'number' && Number.isFinite(v.water_ml) ? Math.max(0, v.water_ml) : 0;
    // `day_*` (current) wins over the legacy `log.d*` key for the same date, matching `getHydrationDay`.
    if (row.key.startsWith('day_') || !byDate.has(date)) byDate.set(date, ml);
  }
  return { byDate, targetMl };
}

function bodyGoalFrom(goals: readonly GoalDto[], trendKg: number | null, goalFocus: string | undefined): GamificationGoals['body_goal'] {
  const bw = goals.find((g) => g.kind === 'body_weight');
  if (bw) {
    const rate = bw.target_rate_kg_per_week;
    if (rate !== null) return rate < -MAINTAIN_RATE_KG ? 'cut' : rate > MAINTAIN_RATE_KG ? 'gain' : 'maintain';
    if (bw.target_weight_kg !== null && trendKg !== null) {
      const delta = bw.target_weight_kg - trendKg;
      return delta < -0.5 ? 'cut' : delta > 0.5 ? 'gain' : 'maintain';
    }
  }
  switch (goalFocus) {
    case 'fat_loss': return 'cut';
    case 'lean_bulk': return 'gain';
    case 'recomp': return 'recomp';
    case 'maintain': return 'maintain';
    default: return null;
  }
}

/** Deterministic gamification summary for the signed-in user's local "today". Read-only; zero new tables. */
export async function getGamificationSummary(
  tx: UserTx,
  now: Date,
  profile?: ProfileInfo,
  prefetch: GamificationPrefetch = {},
): Promise<GamificationSummaryDto> {
  const p = profile ?? (await getProfileInfo(tx));
  const today = todayFor(p, now);

  const dayRows = await loadDayRows(tx, today);
  const hydration = await loadHydration(tx, today);
  const goals = prefetch.goals ?? await activeGoals(tx, today);
  const coach = await getCoachProfile(tx, ['goal_focus']);
  let ratePerWeekKg = prefetch.ratePerWeekKg;
  let trendKg: number | null = prefetch.trendKg ?? null;
  if (ratePerWeekKg === undefined) {
    const body = await bodySnapshot(tx, now);
    ratePerWeekKg = body.ratePerWeek;
    trendKg = body.trendKg;
  }

  const days = new Map<string, GamificationDaySummary>();
  for (const r of dayRows) {
    days.set(r.date, {
      date: r.date,
      meals_logged: r.meals,
      energy_kcal: toNum(r.kcal),
      protein_g: toNum(r.protein_g),
      carbs_g: toNum(r.carbs_g),
      fat_g: toNum(r.fat_g),
      completed_workouts: r.workouts,
      completed_strength_sets: r.strength_sets,
      volume_kg: Number(r.volume_kg) || 0,
      cardio_sessions: r.cardio,
      prs: r.prs,
      weigh_ins: r.weigh_ins,
      // Explicit nulls mark targets that were not configured on that day (rings stay honest, never fake-closed).
      targets: {
        energy_kcal: toNum(r.target_kcal),
        protein_g: toNum(r.target_protein_g),
        carbs_g: toNum(r.target_carbs_g),
        fat_g: toNum(r.target_fat_g),
      },
      weekly_training_target: r.weekly_training_target,
    });
  }
  for (const [date, ml] of hydration.byDate) {
    const row = days.get(date);
    if (row) row.hydration_ml = ml;
    else if (ml > 0) days.set(date, { date, hydration_ml: ml });
  }

  const nutrition = goals.find((g) => g.kind === 'nutrition_targets');
  const frequency = goals.find((g) => g.kind === 'training_frequency');
  const milestones = await getGoalMilestones(tx, today, p.weekStart, dayRows);
  const input: GamificationInput = {
    today,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    goals: {
      targets: {
        energy_kcal: nutrition?.energy_kcal ?? null,
        protein_g: nutrition?.protein_g ?? null,
        carbs_g: nutrition?.carbohydrate_g ?? null,
        fat_g: nutrition?.fat_g ?? null,
        move_sessions: MOVE_SESSIONS_PER_DAY,
        hydration_ml: hydration.targetMl,
      },
      weekly_training_target: frequency?.sessions_per_week ?? null,
      body_goal: bodyGoalFrom(goals, trendKg, coach.goal_focus),
      training_focus: coach.goal_focus === 'performance' ? 'strength' : null,
    },
    body: {
      weekly_weight_change_kg: ratePerWeekKg ?? null,
      weigh_in_days: dayRows.filter((r) => r.weigh_ins > 0).length,
    },
    hydration: { target_ml: hydration.targetMl, today_total_ml: hydration.byDate.get(today) ?? null },
    milestones,
  };

  return GamificationSummaryDto.parse(computeGamificationSummary(input));
}
