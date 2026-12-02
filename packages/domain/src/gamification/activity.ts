import { calendarDate, dayNumber } from '../body/trends';
import {
  DAILY_COMBO_MIN_QUESTS, DAILY_QUEST_RULES, XP_AWARDS,
  type DailyQuestDto, type DailyQuestId, type GamificationDaySummary, type GamificationInput,
  type GamificationStreakSummary, type TideRingProgress,
} from './types';

const NUTRITION_TARGET_FRACTION = 0.9;

function recordedAmount(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

export function count(value: number | null | undefined) {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(recordedAmount(value) ?? 0));
}

function targetAmount(value: number | null | undefined) {
  return recordedAmount(value) || null;
}

function ring(value: number | null, target: number | null, completion = 1): TideRingProgress {
  const progress = value === null || target === null ? null : Math.min(1, value / target);
  return { value, target, progress, closed: progress !== null && progress >= completion };
}

function withinMacroTarget(value: number | null | undefined, target: number | null | undefined) {
  const progress = recordedAmount(value);
  const goal = targetAmount(target);
  return progress !== null && goal !== null && progress / goal >= NUTRITION_TARGET_FRACTION && progress / goal <= 1.1;
}

function summarizeDay(row: GamificationDaySummary, input: GamificationInput) {
  const targets = { ...input.goals?.targets, ...row.targets };
  const hydration = row.date === input.today ? input.hydration : undefined;
  const meals = count(row.meals_logged);
  const workouts = count(row.completed_workouts);
  const cardio = count(row.cardio_sessions);
  const strength = workouts > 0 || count(row.completed_strength_sets) > 0;
  const prs = count(row.prs);
  const weighedIn = count(row.weigh_ins) > 0;
  const hydrated = recordedAmount(hydration ? hydration.today_total_ml : row.hydration_ml);
  const volume = recordedAmount(row.volume_kg) ?? 0;
  const fuel = ring(recordedAmount(row.energy_kcal), targetAmount(targets.energy_kcal), NUTRITION_TARGET_FRACTION);
  const protein = ring(recordedAmount(row.protein_g), targetAmount(targets.protein_g), NUTRITION_TARGET_FRACTION);
  const move = ring(workouts + cardio, targetAmount(targets.move_sessions));
  const hydrate = ring(hydrated, targetAmount(hydration ? hydration.target_ml : targets.hydration_ml));
  const rings = [fuel, protein, move, hydrate];
  const configured = rings.filter(({ target }) => target !== null);
  const closed = configured.filter((entry) => entry.closed).length;
  const perfect = closed === rings.length || (closed > 0 && closed === configured.length && meals > 0 && (hydrated ?? 0) > 0);

  return {
    date: row.date,
    meals, workouts, cardio, strength, prs, weighedIn, volume,
    active: row.active === true || strength || meals > 0 || cardio > 0 || prs > 0 || weighedIn || (hydrated ?? 0) > 0,
    weeklyTrainingTarget: row.weekly_training_target === undefined ? undefined : count(row.weekly_training_target),
    macroDay: withinMacroTarget(row.protein_g, targets.protein_g)
      && withinMacroTarget(row.carbs_g, targets.carbs_g)
      && withinMacroTarget(row.fat_g, targets.fat_g),
    rings: { fuel, protein, move, hydrate, rings_closed: closed, perfect_day: perfect },
  };
}

export function streakMultiplier(currentDays: number): number {
  if (currentDays >= 60) return 2;
  if (currentDays >= 21) return 1.5;
  if (currentDays >= 7) return 1.25;
  if (currentDays >= 3) return 1.1;
  return 1;
}

/** A zero target marks a quest whose corresponding goal has yet to be configured. */
function dailyQuests(day: ReturnType<typeof summarizeDay>): DailyQuestDto[] {
  const { protein, hydrate } = day.rings;
  const quest = (id: DailyQuestId, progress: number, target: number, completed = target > 0 && progress >= target) => ({
    id, ...DAILY_QUEST_RULES[id], progress, target, completed,
  });
  return [
    quest('quest_fuel', day.meals, 1),
    quest('quest_protein', protein.value ?? 0, (protein.target ?? 0) * NUTRITION_TARGET_FRACTION, protein.closed),
    quest('quest_move', day.workouts + day.cardio, 1),
    quest('quest_hydrate', hydrate.value ?? 0, hydrate.target ?? 0, hydrate.closed),
    quest('quest_weigh_in', Number(day.weighedIn), 1),
  ];
}

function summarizeStreak(today: number, activeDays: Set<number>, input: GamificationInput['streak']): GamificationStreakSummary {
  const reportedLast = input?.last_active_date == null ? null : dayNumber(input.last_active_date);
  const reportedCurrent = count(input?.current_days);
  if (reportedLast !== null && reportedLast <= today && reportedCurrent > 0) activeDays.add(reportedLast);

  let longest = count(input?.longest_days);
  let length = 0;
  let last: number | null = null;
  for (const day of [...activeDays].sort((a, b) => a - b)) {
    length = last === day - 1 ? length + 1 : 1;
    if (day === reportedLast) length = Math.max(length, reportedCurrent);
    longest = Math.max(longest, length);
    last = day;
  }
  return {
    current_days: last !== null && today - last <= 1 ? length : 0,
    longest_days: longest,
    last_active_date: last === null ? null : calendarDate(last),
    at_risk: last === today - 1,
  };
}

function summarizeMilestones(milestones: GamificationInput['milestones']) {
  const byId = new Map<string, { achieved: boolean; progress: number }>();
  for (const milestone of milestones ?? []) {
    const previous = byId.get(milestone.id);
    const achieved = milestone.status === 'achieved' || previous?.achieved === true;
    const progress = achieved ? 1 : Math.max(previous?.progress ?? 0, Math.min(1, recordedAmount(milestone.progress_fraction) ?? 0));
    byId.set(milestone.id, { achieved, progress });
  }
  let achieved = 0;
  let progress = 0;
  for (const milestone of byId.values()) {
    if (milestone.achieved) achieved++;
    progress += milestone.progress;
  }
  return { tracked: byId.size, achieved, progress: byId.size === 0 ? 0 : progress / byId.size };
}

export function summarizeGamificationActivity(input: GamificationInput) {
  const todayNumber = dayNumber(input.today);
  const datedRows = new Map<number, GamificationDaySummary>();
  for (const row of input.days ?? []) {
    const date = dayNumber(row.date);
    if (date > todayNumber) continue;
    if (datedRows.has(date)) throw new RangeError('Expected one gamification summary per day');
    datedRows.set(date, row);
  }
  if (!datedRows.has(todayNumber)) datedRows.set(todayNumber, { date: input.today });

  const days = [...datedRows.entries()].sort(([a], [b]) => a - b)
    .map(([number, row]) => ({ number, ...summarizeDay(row, input) }));
  const totals = {
    meals_logged: 0, meal_days: 0, completed_workouts: 0, volume_kg: 0, prs: 0, cardio_sessions: 0,
    weigh_ins: 0, hydration_target_days: 0, hydration_days: 0, fuel_days: 0, protein_days: 0, macro_days: 0,
    dual_macro_fuel_days: 0, perfect_days_count: 0, total_rings_closed: 0, strength_days_count: 0, daily_quests_xp: 0,
  };
  const activeDays = new Set<number>();
  let questStreak = 0;
  let previousActiveDay: number | null = null;
  let todayQuests: DailyQuestDto[] = [];
  let todayCombo = false;
  let recentStrengthDays = 0;
  let recentCardioDays = 0;

  for (const day of days) {
    totals.meals_logged += day.meals;
    totals.meal_days += Number(day.meals > 0);
    totals.completed_workouts += day.workouts;
    totals.volume_kg += day.volume;
    totals.prs += day.prs;
    totals.cardio_sessions += day.cardio;
    totals.weigh_ins += Number(day.weighedIn);
    totals.hydration_target_days += Number(day.rings.hydrate.closed);
    totals.hydration_days += Number((day.rings.hydrate.value ?? 0) > 0);
    totals.fuel_days += Number(day.rings.fuel.closed);
    totals.protein_days += Number(day.rings.protein.closed);
    totals.macro_days += Number(day.macroDay);
    totals.dual_macro_fuel_days += Number(day.rings.fuel.closed && day.rings.protein.closed);
    totals.perfect_days_count += Number(day.rings.perfect_day);
    totals.total_rings_closed += day.rings.rings_closed;
    totals.strength_days_count += Number(day.strength);
    if (day.active) {
      activeDays.add(day.number);
      questStreak = previousActiveDay === day.number - 1 ? questStreak + 1 : 1;
      previousActiveDay = day.number;
    }
    const quests = dailyQuests(day);
    const completedQuests = quests.filter(({ completed }) => completed);
    const combo = completedQuests.length >= DAILY_COMBO_MIN_QUESTS;
    const questXp = completedQuests.reduce((total, { xp_reward }) => total + xp_reward, combo ? XP_AWARDS.daily_quests : 0);
    // Recompute each day at its earned streak length, so a later reset cannot remove past XP.
    totals.daily_quests_xp += Math.round(questXp * streakMultiplier(day.active ? questStreak : 0));
    if (day.number === todayNumber) {
      todayQuests = quests;
      todayCombo = combo;
    }
    if (todayNumber - day.number < 7) {
      recentStrengthDays += Number(day.strength);
      recentCardioDays += Number(day.cardio > 0);
    }
  }

  totals.meals_logged = Math.max(totals.meals_logged, count(input.total_meals_logged));
  totals.completed_workouts = Math.max(totals.completed_workouts, count(input.total_completed_workouts));
  totals.volume_kg = Math.min(Number.MAX_VALUE, Math.max(totals.volume_kg, recordedAmount(input.total_volume_kg) ?? 0));
  totals.prs = Math.max(totals.prs, count(input.total_prs));
  totals.cardio_sessions = Math.max(totals.cardio_sessions, count(input.total_cardio_sessions));
  totals.weigh_ins = Math.max(totals.weigh_ins, count(input.body?.weigh_in_days));
  totals.hydration_target_days = Math.max(totals.hydration_target_days, count(input.total_hydration_target_days));
  totals.hydration_days = Math.max(totals.hydration_days, totals.hydration_target_days);

  return {
    days,
    today: days[days.length - 1]!,
    totals,
    recentStrengthDays,
    recentCardioDays,
    todayQuests,
    todayCombo,
    defaultWeeklyTrainingTarget: count(input.goals?.weekly_training_target),
    streak: summarizeStreak(todayNumber, activeDays, input.streak),
    milestones: summarizeMilestones(input.milestones),
  };
}

export type GamificationActivity = ReturnType<typeof summarizeGamificationActivity>;
