import { count, summarizeGamificationActivity, type GamificationActivity } from './activity';
import {
  MASCOT_STAGES, MASCOT_UNLOCKS, XP_AWARDS,
  type GamificationInput, type GamificationLevel, type GamificationXpBreakdown, type MascotMood,
  type MascotState, type MascotUnlocksSummary, type MedalProgressDto, type TrainingStance,
} from './types';

const XP_PER_LEVEL = 100;

function levelStart(level: number) {
  return (XP_PER_LEVEL / 2) * level * (level - 1);
}

function stageIndex(level: number) {
  return MASCOT_STAGES.findLastIndex(({ min_level }) => level >= min_level);
}

export function computeLevelFromXp(value: number): GamificationLevel {
  const xp = count(value);
  const estimate = Math.floor((1 + Math.sqrt(1 + 8 * xp / XP_PER_LEVEL)) / 2);
  // Keep exact level boundaries even when the square root rounds up or down.
  const level = levelStart(estimate) > xp ? estimate - 1 : levelStart(estimate + 1) <= xp ? estimate + 1 : estimate;
  return {
    level, xp,
    xp_in_level: xp - levelStart(level),
    xp_for_next_level: XP_PER_LEVEL * level,
    rank_title: MASCOT_STAGES[stageIndex(level)]!.rank_title,
  };
}

const MEDAL_XP = {
  locked: 0,
  bronze: XP_AWARDS.medal_tiers.bronze,
  silver: XP_AWARDS.medal_tiers.bronze + XP_AWARDS.medal_tiers.silver,
  gold: XP_AWARDS.medal_tiers.bronze + XP_AWARDS.medal_tiers.silver + XP_AWARDS.medal_tiers.gold,
  obsidian: XP_AWARDS.medal_tiers.bronze + XP_AWARDS.medal_tiers.silver + XP_AWARDS.medal_tiers.gold + XP_AWARDS.medal_tiers.obsidian,
};

export function medalXp({ tier }: MedalProgressDto): number {
  return MEDAL_XP[tier];
}

export function awardGamificationXp(
  { totals, streak }: GamificationActivity, medals: readonly MedalProgressDto[], monthlyChallengesEarned: number,
): GamificationXpBreakdown {
  return {
    meals_logged: count(totals.meals_logged * XP_AWARDS.meals_logged),
    completed_workouts: count(totals.completed_workouts * XP_AWARDS.completed_workouts),
    prs: count(totals.prs * XP_AWARDS.prs),
    cardio_sessions: count(totals.cardio_sessions * XP_AWARDS.cardio_sessions),
    weigh_ins: count(totals.weigh_ins * XP_AWARDS.weigh_ins),
    streak_days: count(streak.longest_days * XP_AWARDS.streak_days),
    hydration_target_days: count(totals.hydration_target_days * XP_AWARDS.hydration_target_days),
    medal_tiers: medals.reduce((xp, medal) => xp + medalXp(medal), 0),
    monthly_challenges: count(monthlyChallengesEarned * XP_AWARDS.monthly_challenges),
    daily_quests: count(totals.daily_quests_xp),
  };
}

export function computeMascotUnlocks(level: number): MascotUnlocksSummary {
  const nextIndex = MASCOT_UNLOCKS.findIndex(({ required_level }) => required_level > level);
  return {
    unlocked_count: nextIndex < 0 ? MASCOT_UNLOCKS.length : nextIndex,
    total_count: MASCOT_UNLOCKS.length,
    next_unlock: MASCOT_UNLOCKS[nextIndex] ?? null,
  };
}

const CAPTIONS = {
  idle: 'Tide is ready when you are.',
  celebrating: 'That work paid off. Take a moment to celebrate it with Tide.',
  training: 'Every set is practice. Tide is right there with you.',
  fueling: 'You’re giving your next session something to build on.',
  encouraging: 'There’s still time to keep your streak going with an activity that fits your day.',
  strong_bulk: 'Your strength work is worth celebrating. Keep fueling those sessions to help your muscles grow.',
} as const satisfies Record<MascotMood, string>;

function progress(value: number, target: number) {
  return Math.min(1, value / target);
}

export function resolveMascotState(input: GamificationInput, activity: GamificationActivity, inputLevel: number): MascotState {
  const { totals, today, streak, milestones, recentStrengthDays, recentCardioDays } = activity;
  const level = Math.max(1, count(inputLevel));
  const index = stageIndex(level);
  const stage = MASCOT_STAGES[index]!.stage;
  const next = MASCOT_STAGES[index + 1];

  // Body weight can inform encouragement. Scores and evolution depend only on logged actions and achievements.
  const rate = input.body?.weekly_weight_change_kg;
  const risingWeight = rate != null && Number.isFinite(rate) && rate > 0;
  const gainGoal = input.goals?.body_goal === 'gain' || input.goals?.body_goal === 'surplus';
  const strengthTraining = recentStrengthDays > 0;
  const strongBulk = (risingWeight && (strengthTraining || gainGoal)) || (strengthTraining && gainGoal);

  let mood: MascotMood = 'idle';
  if (strongBulk) mood = 'strong_bulk';
  else if (today.prs > 0 || today.rings.perfect_day) mood = 'celebrating';
  else if (today.strength || today.cardio > 0) mood = 'training';
  else if (streak.at_risk) mood = 'encouraging';
  else if (today.meals > 0 || (today.rings.hydrate.value ?? 0) > 0) mood = 'fueling';

  let training_stance: TrainingStance = 'balanced';
  if (strongBulk || gainGoal) training_stance = 'lean_mass';
  else if (input.goals?.training_focus === 'consistency') training_stance = 'consistency';
  else if (input.goals?.training_focus === 'endurance' || (input.goals?.training_focus == null && recentCardioDays > recentStrengthDays)) training_stance = 'endurance';
  else if (streak.at_risk) training_stance = 'consistency';

  const caption = strongBulk && !strengthTraining
    ? 'Fuel your next strength session and give your muscles room to grow at your own pace.'
    : CAPTIONS[mood];
  return {
    stage, mood, training_stance, caption,
    strength_score: Math.round(45 * progress(totals.completed_workouts, 120) + 35 * progress(totals.volume_kg, 250000) + 20 * progress(totals.prs, 40)),
    vitality_score: Math.round(30 * progress(totals.meal_days, 90) + 25 * progress(totals.hydration_target_days, 90)
      + 25 * progress(totals.cardio_sessions, 100) + 20 * progress(streak.longest_days, 60)),
    goal_momentum: Math.round(100 * milestones.progress),
    next_stage: next?.stage ?? null,
    levels_to_next_stage: next ? next.min_level - level : null,
  };
}

export function computeMascotState(input: GamificationInput, level: GamificationLevel): MascotState {
  return resolveMascotState(input, summarizeGamificationActivity(input), level.level);
}
