import { calendarDate } from '../body/trends';
import { summarizeGamificationActivity, type GamificationActivity } from './activity';
import {
  MEDAL_IDS, MONTHLY_CHALLENGE_IDS,
  type GamificationInput, type MedalCategory, type MedalId, type MedalProgressDto, type MedalTier,
  type MonthlyChallengeDto, type MonthlyChallengeId, type MonthlyChallengeTier, type MonthlyChallengeUnit,
  type TideRingsSummary,
} from './types';

type Thresholds = readonly [number, number, number, number];
const MEDAL_TIERS = ['locked', 'bronze', 'silver', 'gold', 'obsidian'] as const satisfies readonly MedalTier[];
const MONTHLY_TIERS = ['locked', 'bronze', 'silver', 'gold', 'platinum'] as const satisfies readonly MonthlyChallengeTier[];
const MONTHLY_RULES = {
  monthly_consistency: { unit: 'active_days', thresholds: [20, 23, 26, 28] },
  monthly_iron: { unit: 'workouts', thresholds: [12, 16, 20, 24] },
  monthly_protein: { unit: 'protein_days', thresholds: [18, 21, 24, 28] },
  monthly_pr_hunter: { unit: 'prs', thresholds: [2, 4, 6, 8] },
  monthly_perfect_weeks: { unit: 'perfect_weeks', thresholds: [2, 3, 4, 5] },
  monthly_hydration: { unit: 'hydration_days', thresholds: [15, 20, 25, 28] },
  monthly_cardio: { unit: 'cardio_sessions', thresholds: [4, 8, 12, 16] },
  monthly_volume: { unit: 'volume_kg', thresholds: [5000, 10000, 20000, 40000] },
} as const satisfies Record<MonthlyChallengeId, { unit: MonthlyChallengeUnit; thresholds: Thresholds }>;
const IRON_TRAINING_WEEKS = 4;

type MedalRule = { category: MedalCategory; thresholds: Thresholds; hint: string };
const MEDAL_RULES = {
  first_iron: { category: 'strength', thresholds: [1, 10, 50, 150], hint: 'Complete strength workouts.' },
  pr_breaker: { category: 'strength', thresholds: [1, 5, 15, 40], hint: 'Set personal records.' },
  tonnage_titan: { category: 'strength', thresholds: [1000, 10000, 50000, 250000], hint: 'Build lifetime training volume.' },
  split_devotee: { category: 'strength', thresholds: [1, 4, 12, 30], hint: 'Meet your weekly strength training target.' },
  heavy_volume_day: { category: 'strength', thresholds: [5000, 10000, 20000, 40000], hint: 'Build training volume in a single day.' },
  iron_cadence: { category: 'strength', thresholds: [3, 12, 40, 120], hint: 'Log strength training on more days.' },
  fuel_architect: { category: 'nutrition', thresholds: [3, 14, 45, 120], hint: 'Close your Fuel ring on more days.' },
  protein_anchor: { category: 'nutrition', thresholds: [3, 14, 45, 120], hint: 'Close your Protein ring on more days.' },
  hydration_wave: { category: 'nutrition', thresholds: [3, 14, 45, 120], hint: 'Meet your hydration target on more days.' },
  macro_maestro: { category: 'nutrition', thresholds: [1, 7, 30, 90], hint: 'Log days within 10% of all three macro targets.' },
  meal_architect: { category: 'nutrition', thresholds: [5, 25, 100, 300], hint: 'Log more meals.' },
  fuel_rhythm: { category: 'nutrition', thresholds: [3, 14, 45, 120], hint: 'Close Fuel and Protein on the same day.' },
  tide_rising: { category: 'consistency', thresholds: [3, 7, 21, 60], hint: 'Build your longest activity streak.' },
  scale_clarity: { category: 'consistency', thresholds: [3, 10, 30, 90], hint: 'Log weigh-ins on more days.' },
  cardio_engine: { category: 'consistency', thresholds: [1, 10, 30, 100], hint: 'Complete cardio sessions.' },
  perfect_week: { category: 'consistency', thresholds: [1, 4, 12, 30], hint: 'Complete seven perfect days in a calendar week.' },
  consistent_month: { category: 'consistency', thresholds: [1, 3, 6, 12], hint: 'Log activity on 20 days in a calendar month.' },
  perfect_day_club: { category: 'consistency', thresholds: [3, 14, 45, 120], hint: 'Complete more perfect days.' },
  course_set: { category: 'mastery', thresholds: [1, 3, 6, 12], hint: 'Set goal milestones to work toward.' },
  goal_crusher: { category: 'mastery', thresholds: [1, 3, 6, 12], hint: 'Reach goal milestones.' },
  monthly_champion: { category: 'mastery', thresholds: [1, 5, 15, 30], hint: 'Earn monthly challenges across any months.' },
  all_rounder: { category: 'mastery', thresholds: [1, 2, 3, 4], hint: 'Log strength workouts, meals, hydration, and cardio.' },
  ring_closer: { category: 'mastery', thresholds: [10, 50, 200, 500], hint: 'Close Tide Rings across your logged days.' },
  tide_ascendant: { category: 'mastery', thresholds: [3, 8, 16, 32], hint: 'Reach higher levels with Tide.' },
} as const satisfies Record<MedalId, MedalRule>;

type MonthStats = Record<MonthlyChallengeUnit, number>;

function summarizeCalendar({ days, defaultWeeklyTrainingTarget }: GamificationActivity) {
  const months = new Map<string, MonthStats>();
  const weeks = new Map<number, { workouts: number; weeklyTarget: number; perfectDays: number }>();
  function monthFor(date: string) {
    const month = date.slice(0, 7);
    let stats = months.get(month);
    if (!stats) {
      stats = {
        active_days: 0, workouts: 0, training_target_weeks: 0, protein_days: 0, prs: 0, perfect_weeks: 0,
        hydration_days: 0, cardio_sessions: 0, volume_kg: 0,
      };
      months.set(month, stats);
    }
    return stats;
  }

  for (const day of days) {
    const month = monthFor(day.date);
    month.active_days += Number(day.active);
    month.workouts += day.workouts;
    month.protein_days += Number(day.rings.protein.closed);
    month.prs += day.prs;
    month.hydration_days += Number((day.rings.hydrate.value ?? 0) > 0);
    month.cardio_sessions += day.cardio;
    month.volume_kg = Math.min(Number.MAX_VALUE, month.volume_kg + day.volume);

    // Monday to Sunday. Attribute each weekly result to its Sunday, even across month boundaries.
    const sunday = day.number + 6 - ((day.number + 3) % 7 + 7) % 7;
    const week = weeks.get(sunday) ?? { workouts: 0, weeklyTarget: defaultWeeklyTrainingTarget, perfectDays: 0 };
    week.workouts += day.workouts;
    week.weeklyTarget = day.weeklyTrainingTarget ?? week.weeklyTarget;
    week.perfectDays += Number(day.rings.perfect_day);
    weeks.set(sunday, week);
  }

  let perfectWeeks = 0;
  let trainingTargetWeeks = 0;
  for (const [sunday, week] of weeks) {
    const perfect = week.perfectDays === 7;
    const trainingTargetMet = week.weeklyTarget > 0 && week.workouts >= week.weeklyTarget;
    if (!perfect && !trainingTargetMet) continue;
    const month = monthFor(calendarDate(sunday));
    perfectWeeks += Number(perfect);
    trainingTargetWeeks += Number(trainingTargetMet);
    month.perfect_weeks += Number(perfect);
    month.training_target_weeks += Number(trainingTargetMet);
  }

  return { months, perfectWeeks, trainingTargetWeeks };
}

function tierIndex(value: number, thresholds: Thresholds) {
  return thresholds.filter((threshold) => value >= threshold).length;
}

function challengeResult(id: MonthlyChallengeId, stats: MonthStats) {
  const { unit, thresholds } = MONTHLY_RULES[id];
  const threshold = thresholds[0];
  const value = stats[unit];
  const progress_fraction = Math.min(1, value / threshold);
  const trainingProgress = Math.min(1, stats.training_target_weeks / IRON_TRAINING_WEEKS);
  const ironBronze = id === 'monthly_iron' && trainingProgress === 1;
  if (id === 'monthly_iron' && !ironBronze && trainingProgress > progress_fraction) {
    return {
      tier: 'locked',
      unit: 'training_target_weeks', value: stats.training_target_weeks,
      threshold: IRON_TRAINING_WEEKS, next_tier_threshold: IRON_TRAINING_WEEKS, progress_fraction: trainingProgress,
    } as const;
  }
  // Either path earns Bronze. Subsequent tiers use workout counts.
  const tier = Math.max(Number(ironBronze), tierIndex(value, thresholds));
  return {
    tier: MONTHLY_TIERS[tier]!, unit, value, threshold,
    next_tier_threshold: thresholds[tier] ?? null, progress_fraction: ironBronze ? 1 : progress_fraction,
  };
}

function monthlyChallenges(current: string, months: Map<string, MonthStats>): MonthlyChallengeDto[] {
  const history = [...months.keys()].filter((month) => month <= current).sort();
  return MONTHLY_CHALLENGE_IDS.map((id) => {
    const months_earned = history.filter((month) => challengeResult(id, months.get(month)!).tier !== 'locked');
    return {
      id, month: current, ...challengeResult(id, months.get(current)!),
      months_earned, times_earned: months_earned.length,
    };
  });
}

function medalFor(id: MedalId, value: number, occurrences?: number): MedalProgressDto {
  const { category, thresholds, hint } = MEDAL_RULES[id];
  const tier = tierIndex(value, thresholds);
  const next_threshold = thresholds[tier] ?? null;
  return {
    id, category, tier: MEDAL_TIERS[tier]!, value, hint, next_threshold,
    progress_fraction: next_threshold === null ? 1 : value / next_threshold,
    repeatable: occurrences !== undefined,
    repeat_count: occurrences ?? 0,
  };
}

export function tideAscendantMedal(level: number): MedalProgressDto {
  return medalFor('tide_ascendant', level);
}

function medalProgress(
  { days, totals, streak, milestones }: GamificationActivity,
  { months, perfectWeeks, trainingTargetWeeks }: ReturnType<typeof summarizeCalendar>,
  challenges: readonly MonthlyChallengeDto[],
): MedalProgressDto[] {
  let largestVolumeDay = 0;
  let heavyVolumeDays = 0;
  for (const day of days) {
    largestVolumeDay = Math.max(largestVolumeDay, day.volume);
    if (day.volume >= MEDAL_RULES.heavy_volume_day.thresholds[0]) heavyVolumeDays++;
  }
  const consistentMonths = [...months.values()]
    .filter(({ active_days }) => active_days >= MONTHLY_RULES.monthly_consistency.thresholds[0]).length;
  const challengesEarned = challenges.reduce((total, challenge) => total + challenge.times_earned, 0);
  const activities = [totals.completed_workouts, totals.meals_logged, totals.hydration_days, totals.cardio_sessions]
    .filter((value) => value > 0).length;
  const values: Record<Exclude<MedalId, 'tide_ascendant'>, number> = {
    first_iron: totals.completed_workouts,
    pr_breaker: totals.prs,
    tonnage_titan: totals.volume_kg,
    split_devotee: trainingTargetWeeks,
    heavy_volume_day: largestVolumeDay,
    iron_cadence: totals.strength_days_count,
    fuel_architect: totals.fuel_days,
    protein_anchor: totals.protein_days,
    hydration_wave: totals.hydration_target_days,
    macro_maestro: totals.macro_days,
    meal_architect: totals.meals_logged,
    fuel_rhythm: totals.dual_macro_fuel_days,
    tide_rising: streak.longest_days,
    scale_clarity: totals.weigh_ins,
    cardio_engine: totals.cardio_sessions,
    perfect_week: perfectWeeks,
    consistent_month: consistentMonths,
    perfect_day_club: totals.perfect_days_count,
    course_set: milestones.tracked,
    goal_crusher: milestones.achieved,
    monthly_champion: challengesEarned,
    all_rounder: activities,
    ring_closer: totals.total_rings_closed,
  };
  const occurrences: Partial<Record<MedalId, number>> = {
    split_devotee: trainingTargetWeeks,
    heavy_volume_day: heavyVolumeDays,
    perfect_week: perfectWeeks,
    consistent_month: consistentMonths,
    goal_crusher: milestones.achieved,
    monthly_champion: challengesEarned,
  };

  return MEDAL_IDS.filter((id) => id !== 'tide_ascendant').map((id) => medalFor(id, values[id], occurrences[id]));
}

export function computeTideRings(input: GamificationInput): TideRingsSummary {
  const activity = summarizeGamificationActivity(input);
  return { ...activity.today.rings, perfect_weeks_count: summarizeCalendar(activity).perfectWeeks };
}

export function computeMonthlyChallenges(input: GamificationInput): MonthlyChallengeDto[] {
  const activity = summarizeGamificationActivity(input);
  return monthlyChallenges(input.today.slice(0, 7), summarizeCalendar(activity).months);
}

export function computeAchievements(activity: GamificationActivity) {
  const calendar = summarizeCalendar(activity);
  const challenges = monthlyChallenges(activity.today.date.slice(0, 7), calendar.months);
  return {
    rings: { ...activity.today.rings, perfect_weeks_count: calendar.perfectWeeks },
    monthly_challenges: challenges,
    medals: medalProgress(activity, calendar, challenges),
  };
}
