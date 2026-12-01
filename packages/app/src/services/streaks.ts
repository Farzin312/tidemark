/** Calendar-based logging and training consistency derived from active records. */
import type { StreakDayDto, StreaksSummaryDto } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import { getProfileInfo, todayFor, type ProfileInfo } from '../core';
import { addDays, daysBetween, weekStartOf } from '../util/time';
import { activeGoals } from './goals';

interface ActivityRow {
  date: string;
  has_meal: boolean;
  workouts: number;
  has_cardio: boolean;
  has_weigh_in: boolean;
  kcal: number | null;
  protein_g: number | null;
  protein_target_g: number | null;
}

function dailyStreak(dates: readonly string[], today: string) {
  let longest = 0;
  let length = 0;
  let previous: string | undefined;
  for (const date of dates) {
    length = previous && daysBetween(previous, date) === 1 ? length + 1 : 1;
    longest = Math.max(longest, length);
    previous = date;
  }
  return { current: previous && daysBetween(previous, today) <= 1 ? length : 0, longest };
}

export async function getStreaks(tx: UserTx, now: Date, profile?: ProfileInfo, sessionsTarget?: number | null): Promise<StreaksSummaryDto> {
  const p = profile ?? await getProfileInfo(tx);
  const today = todayFor(p, now);
  const target = sessionsTarget !== undefined
    ? sessionsTarget
    : (await activeGoals(tx, today)).find((goal) => goal.kind === 'training_frequency')?.sessions_per_week ?? null;
  const { rows } = await tx.query<ActivityRow>(
    `WITH meals AS (
       SELECT e.logged_date AS day, sum(i.energy_kcal)::float8 AS kcal, sum(i.protein_g)::float8 AS protein_g
         FROM meal_entries e LEFT JOIN meal_entry_items i
           ON i.meal_entry_id = e.id AND i.user_id = e.user_id AND i.status = 'active'
        WHERE e.user_id = $1 AND e.status = 'active' AND e.logged_date <= $2::date GROUP BY e.logged_date
     ), workouts AS (
       SELECT local_date AS day, count(*)::int AS n FROM workout_sessions
        WHERE user_id = $1 AND status = 'completed' AND local_date <= $2::date GROUP BY local_date
     ), cardio AS (
       SELECT DISTINCT local_date AS day FROM cardio_activities
        WHERE user_id = $1 AND status = 'active' AND local_date <= $2::date
     ), weigh AS (
       SELECT DISTINCT local_date AS day FROM body_measurements
        WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' AND local_date <= $2::date
     ), days AS (SELECT day FROM meals UNION SELECT day FROM workouts UNION SELECT day FROM cardio UNION SELECT day FROM weigh)
     SELECT to_char(days.day, 'YYYY-MM-DD') AS date, meals.day IS NOT NULL AS has_meal,
            coalesce(workouts.n, 0) AS workouts, cardio.day IS NOT NULL AS has_cardio,
            weigh.day IS NOT NULL AS has_weigh_in, meals.kcal, meals.protein_g,
            goal.protein_g::float8 AS protein_target_g
       FROM days LEFT JOIN meals USING (day) LEFT JOIN workouts USING (day)
                 LEFT JOIN cardio USING (day) LEFT JOIN weigh USING (day)
       LEFT JOIN LATERAL (
         SELECT g.protein_g FROM goals g
          WHERE meals.day IS NOT NULL AND g.user_id = $1 AND g.kind = 'nutrition_targets'
            AND g.effective_from <= days.day AND (g.status = 'active' OR (g.status = 'superseded' AND g.effective_to IS NOT NULL))
            AND (g.effective_to IS NULL OR g.effective_to > days.day)
          ORDER BY g.effective_from DESC, g.created_at DESC LIMIT 1
       ) goal ON true
      ORDER BY days.day`,
    [tx.userId, today],
  );

  const logging = dailyStreak(rows.map((r) => r.date), today);
  const nutrition = dailyStreak(rows.filter((r) => r.has_meal).map((r) => r.date), today);
  const protein = dailyStreak(rows.filter((r) =>
    r.protein_g !== null && r.protein_target_g !== null && r.protein_g >= r.protein_target_g,
  ).map((r) => r.date), today);
  const thisWeek = weekStartOf(today, p.weekStart);
  const weeks = new Map<string, number>();
  for (const row of rows) {
    if (row.workouts === 0) continue;
    const week = weekStartOf(row.date, p.weekStart);
    weeks.set(week, (weeks.get(week) ?? 0) + row.workouts);
  }
  const sessionsThisWeek = weeks.get(thisWeek) ?? 0;
  const weeklyMinimum = Math.max(1, target ?? 1);
  const firstQualifiedWeek = sessionsThisWeek >= weeklyMinimum ? thisWeek : addDays(thisWeek, -7);
  let trainingWeeks = 0;
  for (let week = firstQualifiedWeek; (weeks.get(week) ?? 0) >= weeklyMinimum; week = addDays(week, -7)) trainingWeeks++;

  const byDate = new Map(rows.map((row) => [row.date, row]));
  const last7: StreakDayDto[] = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(today, i - 6);
    const row = byDate.get(date);
    return {
      date, has_meal: row?.has_meal ?? false, has_workout: (row?.workouts ?? 0) > 0,
      has_cardio: row?.has_cardio ?? false, has_weigh_in: row?.has_weigh_in ?? false,
      active: row !== undefined, kcal: row?.kcal ?? null, protein_g: row?.protein_g ?? null,
    };
  });
  const loggedToday = byDate.has(today);
  const thirtyDaysAgo = addDays(today, -29);
  return {
    logging_streak_days: logging.current,
    longest_logging_streak_days: logging.longest,
    logged_today: loggedToday,
    streak_at_risk: !loggedToday && logging.current > 0,
    nutrition_streak_days: nutrition.current,
    longest_nutrition_streak_days: nutrition.longest,
    protein_streak_days: protein.current,
    training_weeks_streak: trainingWeeks,
    sessions_this_week: sessionsThisWeek,
    sessions_target: target,
    weigh_in_days_7d: last7.filter((row) => row.has_weigh_in).length,
    active_days_30d: rows.filter((row) => row.date >= thirtyDaysAgo).length,
    last_7_days: last7,
  };
}
