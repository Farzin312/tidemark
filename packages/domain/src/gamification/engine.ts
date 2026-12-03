import { streakMultiplier, summarizeGamificationActivity } from './activity';
import { awardGamificationXp, computeLevelFromXp, computeMascotUnlocks, medalXp, resolveMascotState } from './mascot';
import { computeAchievements, tideAscendantMedal } from './medals';
import type { GamificationInput, GamificationSummary, GamificationXpBreakdown } from './types';

function computeProgress(input: GamificationInput) {
  const activity = summarizeGamificationActivity(input);
  const achievements = computeAchievements(activity);
  const monthlyEarned = achievements.monthly_challenges.reduce((total, challenge) => total + challenge.times_earned, 0);
  const xp_breakdown = awardGamificationXp(activity, achievements.medals, monthlyEarned);
  const baseXp = Object.values(xp_breakdown).reduce((total, xp) => total + xp, 0);
  let level = computeLevelFromXp(baseXp);
  let ascendant = tideAscendantMedal(level.level);
  // Begin with XP earned elsewhere, then count each reachable Tide Ascendant tier once.
  // A medal can contribute to the next tier after it is earned, but cannot unlock itself.
  for (;;) {
    const earnedLevel = computeLevelFromXp(baseXp + medalXp(ascendant));
    level = earnedLevel;
    const next = tideAscendantMedal(level.level);
    if (next.tier === ascendant.tier) {
      ascendant = next;
      break;
    }
    ascendant = next;
  }
  xp_breakdown.medal_tiers += medalXp(ascendant);
  // Keep the breakdown within the level's safe-integer XP limit.
  let remaining = level.xp;
  for (const source of Object.keys(xp_breakdown) as (keyof GamificationXpBreakdown)[]) {
    xp_breakdown[source] = Math.min(xp_breakdown[source], remaining);
    remaining -= xp_breakdown[source];
  }
  return { activity, level, xp_breakdown, ...achievements, medals: [...achievements.medals, ascendant] };
}

export function computeXpBreakdown(input: GamificationInput) {
  return computeProgress(input).xp_breakdown;
}

export function computeMedals(input: GamificationInput) {
  return computeProgress(input).medals;
}

export function computeGamificationSummary(input: GamificationInput): GamificationSummary {
  const { activity, level, ...progress } = computeProgress(input);
  return {
    as_of_date: input.today,
    level,
    ...progress,
    mascot: resolveMascotState(input, activity, level.level),
    streak: activity.streak,
    streak_multiplier: streakMultiplier(activity.streak.current_days),
    daily_quests: activity.todayQuests,
    daily_combo_completed: activity.todayCombo,
    unlocks: computeMascotUnlocks(level.level, progress.medals, progress.monthly_challenges),
  };
}
