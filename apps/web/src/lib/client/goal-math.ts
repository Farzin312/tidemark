/**
 * Goal planning maths for the Goals screen. Everything here is a projection for display — the server owns the
 * stored goal, the energy floor and the safety notes.
 */
import { addDays } from './format';

/** Energy stored in a kilogram of body mass change (the same constant the expenditure estimate uses). */
export const KCAL_PER_KG = 7700;

export interface ConePoint {
  week: number;
  date: string;
  plan: number;
  lo: number;
  hi: number;
}

export interface Cone {
  points: ConePoint[];
  /** null when the pace is zero or the target is already met. */
  weeksToGoal: number | null;
  arrival: string | null;
  horizonWeeks: number;
  direction: -1 | 0 | 1;
}

/**
 * Projects weight from `start` toward `target` at `pace` kg/week.
 * The cone spans a pace `band` (default 25 %) slower to faster than planned, widened by `startHalfWidth` — today's
 * trend uncertainty. Every series stops at the target rather than overshooting it.
 */
export function projectCone(input: { start: number; startHalfWidth: number; target: number; pace: number; today: string; band?: number }): Cone {
  const { start, startHalfWidth, target, today } = input;
  const band = input.band ?? 0.25;
  const pace = Math.abs(input.pace);
  const gap = target - start;
  const direction: -1 | 0 | 1 = Math.abs(gap) < 0.05 ? 0 : gap > 0 ? 1 : -1;
  const weeksToGoal = direction === 0 || pace <= 0 ? null : Math.abs(gap) / pace;
  const horizonWeeks = Math.min(156, Math.max(8, Math.ceil((weeksToGoal ?? 8) * 1.2)));

  const toward = (rate: number, week: number) => {
    if (direction === 0) return start;
    const moved = start + direction * rate * week;
    return direction > 0 ? Math.min(target, moved) : Math.max(target, moved);
  };

  const points: ConePoint[] = [];
  for (let week = 0; week <= horizonWeeks; week += 1) {
    const plan = toward(pace, week);
    const fast = toward(pace * (1 + band), week);
    const slow = toward(pace * (1 - band), week);
    points.push({
      week,
      date: addDays(today, week * 7),
      plan,
      lo: Math.min(plan, fast, slow) - startHalfWidth,
      hi: Math.max(plan, fast, slow) + startHalfWidth,
    });
  }
  return { points, weeksToGoal, arrival: weeksToGoal === null ? null : addDays(today, Math.round(weeksToGoal * 7)), horizonWeeks, direction };
}

/** Daily energy gap implied by a weekly rate: negative = deficit. */
export function dailyEnergyGap(rateKgPerWeek: number): number {
  return (rateKgPerWeek * KCAL_PER_KG) / 7;
}

export interface MacroSplit {
  proteinG: number;
  fatG: number;
  carbG: number;
  proteinKcal: number;
  fatKcal: number;
  carbKcal: number;
  /** Protein + fat alone exceed the total — carbohydrate would be negative. */
  over: boolean;
}

/** Protein in grams and fat as a share of energy are chosen; carbohydrate takes whatever is left. */
export function macroSplit(kcal: number, proteinG: number, fatPct: number): MacroSplit {
  const proteinKcal = proteinG * 4;
  const fatKcal = (kcal * fatPct) / 100;
  const rest = kcal - proteinKcal - fatKcal;
  return {
    proteinG: Math.round(proteinG),
    fatG: Math.round(fatKcal / 9),
    carbG: Math.max(0, Math.round(rest / 4)),
    proteinKcal,
    fatKcal,
    carbKcal: Math.max(0, rest),
    over: rest < 0,
  };
}
