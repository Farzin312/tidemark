import { summarizeGamificationActivity } from './activity';
import { awardGamificationXp, computeLevelFromXp, resolveMascotState } from './mascot';
import { computeAchievements } from './medals';
import type { GamificationInput, GamificationSummary } from './types';

export function computeGamificationSummary(input: GamificationInput): GamificationSummary {
  const activity = summarizeGamificationActivity(input);
  const achievements = computeAchievements(activity);
  const xp_breakdown = awardGamificationXp(activity, achievements.medals);
  const level = computeLevelFromXp(Object.values(xp_breakdown).reduce((total, xp) => total + xp, 0));

  return {
    as_of_date: input.today,
    level,
    xp_breakdown,
    mascot: resolveMascotState(input, activity, level.level),
    streak: activity.streak,
    ...achievements,
  };
}
