/**
 * Month calendar: which local days had meals, workouts, cardio or a weigh-in. Day attribution follows each table's
 * stored local date — `meal_entries.logged_date` already applies the user's `day_boundary_minutes` shift (a 1 a.m.
 * snack with a 3 h boundary belongs to the previous day), while workouts, cardio and body measurements use their
 * stored `local_date` exactly as the rest of the app displays them. `today` uses timezone + day boundary.
 */
import { z } from 'zod/v4';
import type { CalendarDaySummary, CalendarSummaryDto } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import { getProfileInfo, todayFor } from '../core';
import { Errors } from '../errors';
import { getStreaks } from './streaks';

export const MonthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must be YYYY-MM');

function monthBounds(month: string): { first: string; next: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  return { first: `${month}-01`, next: `${String(nextY).padStart(4, '0')}-${String(nextM).padStart(2, '0')}-01` };
}

interface DayRow {
  date: string;
  kcal: string | null;
  meals: number;
  workouts: number;
  cardio: number;
  weighed_in: boolean;
}

export async function calendarMonth(tx: UserTx, now: Date, month?: string): Promise<CalendarSummaryDto> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const m = month ?? today.slice(0, 7);
  const parsed = MonthString.safeParse(m);
  if (!parsed.success) throw Errors.badRequest('month must be YYYY-MM', 'month');
  const { first, next } = monthBounds(parsed.data);
  const { rows } = await tx.query<DayRow>(
    `WITH meals AS (
       SELECT e.logged_date AS d, count(DISTINCT e.id)::int AS meals, sum(i.energy_kcal) AS kcal
         FROM meal_entries e
         LEFT JOIN meal_entry_items i ON i.meal_entry_id = e.id AND i.user_id = e.user_id AND i.status = 'active'
        WHERE e.user_id = $1 AND e.status = 'active' AND e.logged_date >= $2::date AND e.logged_date < $3::date
        GROUP BY e.logged_date),
     workouts AS (
       SELECT local_date AS d, count(*)::int AS n FROM workout_sessions
        WHERE user_id = $1 AND status IN ('completed', 'in_progress') AND local_date >= $2::date AND local_date < $3::date
        GROUP BY local_date),
     cardio AS (
       SELECT local_date AS d, count(*)::int AS n FROM cardio_activities
        WHERE user_id = $1 AND status = 'active' AND local_date >= $2::date AND local_date < $3::date
        GROUP BY local_date),
     weigh AS (
       SELECT DISTINCT local_date AS d FROM body_measurements
        WHERE user_id = $1 AND status = 'active' AND metric = 'body_weight' AND local_date >= $2::date AND local_date < $3::date),
     days AS (SELECT d FROM meals UNION SELECT d FROM workouts UNION SELECT d FROM cardio UNION SELECT d FROM weigh)
     SELECT to_char(days.d, 'YYYY-MM-DD') AS date, meals.kcal::text AS kcal, coalesce(meals.meals, 0) AS meals,
            coalesce(workouts.n, 0) AS workouts, coalesce(cardio.n, 0) AS cardio, (weigh.d IS NOT NULL) AS weighed_in
       FROM days
       LEFT JOIN meals ON meals.d = days.d
       LEFT JOIN workouts ON workouts.d = days.d
       LEFT JOIN cardio ON cardio.d = days.d
       LEFT JOIN weigh ON weigh.d = days.d
      ORDER BY days.d`,
    [tx.userId, first, next],
  );
  const days: CalendarDaySummary[] = rows.map((r) => ({
    date: r.date,
    kcal: r.kcal === null ? 0 : Math.round(Number(r.kcal)),
    meals: r.meals,
    workouts: r.workouts,
    cardio: r.cardio,
    weighed_in: r.weighed_in,
  }));
  return { month: parsed.data, today, days, streaks: await getStreaks(tx, now, profile) };
}
