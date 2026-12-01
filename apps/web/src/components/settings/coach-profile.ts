/**
 * The coaching profile: the handful of answers (goal, food, training context) the Coach is given alongside the
 * body stats, plus the Day-1 energy estimate first-time setup shows. Pure data and maths — no I/O, no React.
 *
 * Stored as `coach_profile.*` preferences through `PATCH /settings`; the option values below are the wire values.
 */
import { mifflinStJeorPrior } from '@cadence/domain';
import type { SettingsView } from '../../lib/client/api';
import { macroSplit } from '../../lib/client/goal-math';

export type ActivityLevel = NonNullable<SettingsView['profile']['activity_level']>;
export type EnergySex = NonNullable<SettingsView['profile']['sex_for_energy_equations']>;

/** `factor` mirrors the server's activity multipliers, so the estimate here matches Progress → Expenditure. */
export const ACTIVITY_LEVELS: { value: ActivityLevel; label: string; tip: string; factor: number }[] = [
  { value: 'sedentary', label: 'Sedentary', tip: 'Desk job, little deliberate exercise', factor: 1.2 },
  { value: 'light', label: 'Light', tip: 'Light exercise 1–3 days/wk', factor: 1.375 },
  { value: 'moderate', label: 'Moderate', tip: 'Moderate exercise 3–5 days/wk', factor: 1.55 },
  { value: 'active', label: 'Active', tip: 'Hard exercise 6–7 days/wk', factor: 1.725 },
  { value: 'very_active', label: 'Very active', tip: 'Physical job plus training', factor: 1.9 },
];

export type GoalFocus = 'fat_loss' | 'maintain' | 'lean_bulk' | 'recomp' | 'performance';

/** `energy` scales the Day-1 expenditure estimate; `proteinPerKg` sets the protein suggestion. */
export const GOAL_FOCUS: { value: GoalFocus; label: string; blurb: string; energy: number; proteinPerKg: number }[] = [
  { value: 'fat_loss', label: 'Fat loss', blurb: 'About 20% under expenditure, protein kept high.', energy: 0.8, proteinPerKg: 2 },
  { value: 'maintain', label: 'Maintain', blurb: 'Eat at expenditure and hold steady.', energy: 1, proteinPerKg: 1.6 },
  { value: 'lean_bulk', label: 'Lean bulk', blurb: 'About 10% over expenditure for slow gain.', energy: 1.1, proteinPerKg: 1.8 },
  { value: 'recomp', label: 'Recomp', blurb: 'A slight deficit with the highest protein.', energy: 0.95, proteinPerKg: 2.2 },
  { value: 'performance', label: 'Performance', blurb: 'A small surplus to fuel training.', energy: 1.05, proteinPerKg: 1.8 },
];

export const TRAINING_EQUIPMENT: { value: string; label: string }[] = [
  { value: 'full_gym', label: 'Full gym' },
  { value: 'home_dumbbells', label: 'Home dumbbells' },
  { value: 'bodyweight', label: 'Bodyweight' },
  { value: 'cardio_running', label: 'Cardio & running' },
  { value: 'mixed', label: 'Mixed' },
];

export const NO_DIET_PREFERENCE = 'no_preference';

export const DIETARY_PREFERENCES: { value: string; label: string }[] = [
  { value: 'high_protein', label: 'High-protein' },
  { value: 'vegetarian', label: 'Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
  { value: 'pescatarian', label: 'Pescatarian' },
  { value: 'halal', label: 'Halal' },
  { value: 'gluten_free', label: 'Gluten-free' },
  { value: 'dairy_free', label: 'Dairy-free' },
  { value: NO_DIET_PREFERENCE, label: 'No preference' },
];

/** "No preference" stands alone: picking it clears the rest, and picking anything else clears it. */
export function toggleDiet(current: readonly string[], value: string): string[] {
  if (current.includes(value)) return current.filter((v) => v !== value);
  if (value === NO_DIET_PREFERENCE) return [NO_DIET_PREFERENCE];
  return [...current.filter((v) => v !== NO_DIET_PREFERENCE), value];
}

export const NOTE_MAX = 500;

export interface CoachProfile {
  goalFocus: GoalFocus | null;
  dietaryPreferences: string[];
  dietaryNotes: string;
  trainingEquipment: string | null;
  trainingDaysPerWeek: number | null;
  injuriesOrNotes: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Reads the stored profile out of the flat preference map, ignoring anything that is not a known shape. */
export function readCoachProfile(preferences: Record<string, unknown>): CoachProfile {
  const focus = preferences['coach_profile.goal_focus'];
  const diets = preferences['coach_profile.dietary_preferences'];
  const equipment = preferences['coach_profile.training_equipment'];
  const days = preferences['coach_profile.training_days_per_week'];
  return {
    goalFocus: GOAL_FOCUS.find((g) => g.value === focus)?.value ?? null,
    dietaryPreferences: Array.isArray(diets) ? diets.filter((d): d is string => typeof d === 'string') : [],
    dietaryNotes: text(preferences['coach_profile.dietary_notes']),
    trainingEquipment: typeof equipment === 'string' && equipment ? equipment : null,
    trainingDaysPerWeek: typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 7 ? days : null,
    injuriesOrNotes: text(preferences['coach_profile.injuries_or_notes']),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/** The preference writes that turn `stored` into `next`; unanswered (null) choices are never written. */
export function coachProfilePatch(stored: CoachProfile, next: CoachProfile): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (next.goalFocus && next.goalFocus !== stored.goalFocus) patch['coach_profile.goal_focus'] = next.goalFocus;
  if (!sameList(next.dietaryPreferences, stored.dietaryPreferences)) patch['coach_profile.dietary_preferences'] = next.dietaryPreferences;
  if (next.dietaryNotes.trim() !== stored.dietaryNotes.trim()) patch['coach_profile.dietary_notes'] = next.dietaryNotes.trim();
  if (next.trainingEquipment && next.trainingEquipment !== stored.trainingEquipment) patch['coach_profile.training_equipment'] = next.trainingEquipment;
  if (next.trainingDaysPerWeek !== null && next.trainingDaysPerWeek !== stored.trainingDaysPerWeek) patch['coach_profile.training_days_per_week'] = next.trainingDaysPerWeek;
  if (next.injuriesOrNotes.trim() !== stored.injuriesOrNotes.trim()) patch['coach_profile.injuries_or_notes'] = next.injuriesOrNotes.trim();
  return patch;
}

// ─────────────────────────────────────────────────────────────── units

export const LB_PER_KG = 2.20462;
export const CM_PER_IN = 2.54;

export function cmToFtIn(cm: number): { ft: number; inch: number } {
  const total = Math.round(cm / CM_PER_IN);
  return { ft: Math.floor(total / 12), inch: total % 12 };
}

export function ftInToCm(ft: number, inch: number): number {
  return Math.round((ft * 12 + inch) * CM_PER_IN * 10) / 10;
}

// ─────────────────────────────────────────────────────────────── Day-1 energy estimate

export interface Day1Input {
  weightKg: number | null;
  heightCm: number | null;
  birthYear: number | null;
  sex: EnergySex | null;
  activity: ActivityLevel | null;
  /** The calendar year "now", passed in so the estimate stays a pure function. */
  year: number;
}

export interface Day1Estimate {
  /** `mifflin` when height and birth year are known; otherwise the same 32 kcal/kg fallback the server uses. */
  method: 'mifflin' | 'per_kg';
  restingKcal: number | null;
  activityFactor: number;
  tdeeKcal: number;
  /** The working, one line per step, for the "show your math" readout. */
  steps: string[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The starting expenditure estimate. `null` until there is a body weight to work from. */
export function day1Estimate(input: Day1Input): Day1Estimate | null {
  const { weightKg, heightCm, birthYear, sex, year } = input;
  if (weightKg === null || !(weightKg > 0)) return null;
  const level = ACTIVITY_LEVELS.find((a) => a.value === input.activity);
  const activityFactor = level?.factor ?? 1.4;
  const age = birthYear !== null ? year - birthYear : null;
  if (heightCm !== null && heightCm > 0 && age !== null && age > 0) {
    try {
      const prior = mifflinStJeorPrior({ weightKg, heightCm, ageYears: age, equationVariant: sex ?? 'neutral', activityFactor });
      const constant = { male: '+ 5', female: '− 161', neutral: '− 78' }[sex ?? 'neutral'];
      return {
        method: 'mifflin',
        restingKcal: prior.restingKcal,
        activityFactor,
        tdeeKcal: prior.priorKcal,
        steps: [
          `Resting: 10 × ${round1(weightKg)} kg + 6.25 × ${round1(heightCm)} cm − 5 × ${age} y ${constant}${sex ? '' : ' (midpoint, sex not set)'} = ${Math.round(prior.restingKcal).toLocaleString('en-US')} kcal`,
          `Activity: × ${activityFactor}${level ? ` (${level.label.toLowerCase()})` : ' (activity not set)'} = ${Math.round(prior.priorKcal).toLocaleString('en-US')} kcal/day`,
        ],
      };
    } catch {
      // An implausible combination (the equation went non-positive): fall through to the per-kg estimate.
    }
  }
  const tdeeKcal = weightKg * 32;
  return {
    method: 'per_kg',
    restingKcal: null,
    activityFactor,
    tdeeKcal,
    steps: [`Height or birth year missing, so: ${round1(weightKg)} kg × 32 kcal/kg = ${Math.round(tdeeKcal).toLocaleString('en-US')} kcal/day`],
  };
}

export interface TargetSuggestion {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

/** Fat's share of energy in a suggested split; carbohydrate takes what protein and fat leave. */
export const SUGGESTED_FAT_PCT = 28;
/** Suggestions never go below this, well clear of the server's hard energy floor. */
const MIN_SUGGESTED_KCAL = 1200;

export function proteinFor(weightKg: number | null, focus: GoalFocus | null): number | null {
  if (weightKg === null || !(weightKg > 0)) return null;
  const perKg = GOAL_FOCUS.find((g) => g.value === focus)?.proteinPerKg ?? 1.6;
  return Math.round((weightKg * perKg) / 5) * 5;
}

/** Splits `kcal` into macros around a protein target: fat at a fixed share, carbohydrate the remainder. */
export function splitTargets(kcal: number, proteinG: number): TargetSuggestion {
  const split = macroSplit(kcal, proteinG, SUGGESTED_FAT_PCT);
  return { kcal: Math.round(kcal), proteinG: split.proteinG, carbsG: split.carbG, fatG: split.fatG };
}

/** Daily targets from the Day-1 estimate and the chosen focus, rounded to the nearest 10 kcal. */
export function suggestTargets(estimate: Day1Estimate | null, weightKg: number | null, focus: GoalFocus | null): TargetSuggestion | null {
  const protein = proteinFor(weightKg, focus);
  if (!estimate || protein === null) return null;
  const factor = GOAL_FOCUS.find((g) => g.value === focus)?.energy ?? 1;
  const kcal = Math.max(MIN_SUGGESTED_KCAL, Math.round((estimate.tdeeKcal * factor) / 10) * 10);
  return splitTargets(kcal, protein);
}

// ─────────────────────────────────────────────────────────────── first-run guide flag

/** Device-local fallback so a finished guide stays finished even if the server cannot store the timestamp. */
const ONBOARDING_DONE_KEY = 'tidemark.onboarding.done';

export function readOnboardingDone(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeOnboardingDone(): void {
  try {
    window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
  } catch {
    /* storage blocked: the server timestamp is the record */
  }
}

/** Forgets that this device finished the guide. Settings → Profile calls it before re-opening setup. */
export function resetOnboardingFlag(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_DONE_KEY);
  } catch {
    /* storage blocked: nothing was remembered here in the first place */
  }
}
