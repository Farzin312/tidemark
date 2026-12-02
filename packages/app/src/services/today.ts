/** Today dashboard: one read-only snapshot composed from the domain services. */
import type { TodayDashboardDto, Warning } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import { getProfileInfo, todayFor } from '../core';
import { addDays, weekStartOf } from '../util/time';
import { listActivity, unreadInboxCount } from './activity-settings-export';
import { weekCardioTotals } from './cardio';
import { getGamificationSummary } from './gamification';
import { activeGoals } from './goals';
import { getNutritionDay, remainingMacros } from './nutrition';
import { bodySnapshot } from './progress';
import { getStreaks } from './streaks';
import { nextPlanned } from './training';

export async function getToday(tx: UserTx, now: Date, date?: string): Promise<TodayDashboardDto> {
  const profile = await getProfileInfo(tx);
  const today = date ?? todayFor(profile, now);
  const weekFrom = weekStartOf(today, profile.weekStart);
  const weekTo = addDays(weekFrom, 6);

  const day = await getNutritionDay(tx, today);
  const body = await bodySnapshot(tx, now);
  const goals = await activeGoals(tx, today);

  const active = await tx.query<{ id: string; title: string | null; started_at: Date }>(
    `SELECT id, title, started_at FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1`,
    [tx.userId],
  );
  const frequencyGoal = goals.find((g) => g.kind === 'training_frequency');
  const week = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM workout_sessions WHERE user_id = $1 AND status = 'completed' AND local_date BETWEEN $2 AND $3`,
    [tx.userId, weekFrom, weekTo],
  );
  const streaks = await getStreaks(tx, now, profile, date === undefined ? frequencyGoal?.sessions_per_week ?? null : undefined);
  const cardio = await weekCardioTotals(tx, weekFrom, weekTo);
  const a = active.rows[0];
  // Gamification is always "as of now"; reuse today's goals/streaks/body trend only when this dashboard is for today.
  const isToday = today === todayFor(profile, now);
  const gamification = await getGamificationSummary(tx, now, profile, {
    ratePerWeekKg: body.ratePerWeek,
    trendKg: body.trendKg,
    ...(isToday ? { goals, streaks } : {}),
  });

  const warnings: Warning[] = [...day.warnings];
  if (!body.latest) warnings.push({ code: 'ESTIMATE_LOW_CONFIDENCE', message: 'No weigh-ins yet: body trend and TDEE are unavailable.' });

  return {
    date: today,
    timezone: profile.timezone,
    display_name: profile.displayName,
    generated_at: now.toISOString(),
    nutrition: {
      totals: day.totals,
      targets: day.targets,
      remaining: remainingMacros(day.totals, day.targets),
      logging_completeness: day.logging_completeness,
      diary_coverage: day.diary_coverage,
      meals: day.entries,
    },
    body: {
      latest_weigh_in: body.latest,
      trend_kg: body.trendKg,
      trend_change_7d_kg: body.change7d,
      rate_per_week_kg: body.ratePerWeek,
      kind: 'estimate',
    },
    training: {
      active_session: a ? { session_id: a.id, title: a.title, started_at: a.started_at.toISOString() } : null,
      next_planned: await nextPlanned(tx, profile, now),
      sessions_this_week: week.rows[0]?.n ?? 0,
      sessions_target_per_week: frequencyGoal?.sessions_per_week ?? null,
    },
    cardio: { week_count: cardio.count, week_moving_s: cardio.moving_s, week_distance_m: cardio.distance_m },
    goals,
    streaks,
    gamification,
    inbox_unread_count: await unreadInboxCount(tx, now),
    recent_activity: await listActivity(tx, now, { limit: 8 }),
    warnings,
  };
}
