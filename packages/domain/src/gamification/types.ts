export type MascotStage = 'rookie' | 'steady' | 'forged' | 'vanguard' | 'titan' | 'apex';
export type MascotMood = 'idle' | 'celebrating' | 'training' | 'fueling' | 'encouraging' | 'strong_bulk';
export type TrainingStance = 'balanced' | 'lean_mass' | 'endurance' | 'consistency';
export type MedalTier = 'locked' | 'bronze' | 'silver' | 'gold' | 'obsidian';
export type MedalCategory = 'strength' | 'nutrition' | 'consistency' | 'mastery';
export type MonthlyChallengeTier = 'locked' | 'bronze' | 'silver' | 'gold' | 'platinum';

export interface TideRingTargets {
  energy_kcal?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  move_sessions?: number | null;
  hydration_ml?: number | null;
}

export interface GamificationDaySummary {
  /** Local calendar date (YYYY-MM-DD). Supply one row per date. */
  date: string;
  meals_logged?: number;
  energy_kcal?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  hydration_ml?: number | null;
  completed_workouts?: number;
  completed_strength_sets?: number;
  volume_kg?: number;
  cardio_sessions?: number;
  prs?: number;
  weigh_ins?: number;
  active?: boolean;
  /** An explicit null marks an unconfigured target. Omitted fields use the goal defaults. */
  targets?: TideRingTargets;
  /** Last supplied target in a week takes precedence over the goal default. */
  weekly_training_target?: number | null;
}

export interface GamificationGoals {
  targets?: TideRingTargets;
  weekly_training_target?: number | null;
  body_goal?: 'cut' | 'maintain' | 'recomp' | 'gain' | 'surplus' | null;
  training_focus?: 'strength' | 'endurance' | 'consistency' | null;
}

export interface GamificationBodySummary {
  weekly_weight_change_kg?: number | null;
  weigh_in_days?: number;
}

export interface GamificationHydrationSummary {
  target_ml: number | null;
  today_total_ml: number | null;
}

export interface GamificationStreakInput {
  /** Contiguous active days ending on last_active_date. */
  current_days?: number;
  last_active_date?: string | null;
  longest_days?: number;
}

export interface GamificationStreakSummary {
  current_days: number;
  longest_days: number;
  last_active_date: string | null;
  at_risk: boolean;
}

export interface GamificationGoalMilestone {
  id: string;
  status: 'active' | 'achieved';
  progress_fraction?: number | null;
}

export interface GamificationInput {
  today: string;
  days?: readonly GamificationDaySummary[];
  goals?: GamificationGoals;
  body?: GamificationBodySummary;
  hydration?: GamificationHydrationSummary;
  streak?: GamificationStreakInput;
  milestones?: readonly GamificationGoalMilestone[];
  /** Optional all-time totals through today, including any entries in days. */
  total_meals_logged?: number;
  total_completed_workouts?: number;
  total_volume_kg?: number;
  total_cardio_sessions?: number;
  total_prs?: number;
  total_hydration_target_days?: number;
}

export interface TideRingProgress {
  value: number | null;
  target: number | null;
  progress: number | null;
  closed: boolean;
}

export interface TideRingsSummary {
  fuel: TideRingProgress;
  protein: TideRingProgress;
  move: TideRingProgress;
  hydrate: TideRingProgress;
  rings_closed: number;
  perfect_day: boolean;
  perfect_weeks_count: number;
}

export const MONTHLY_CHALLENGE_IDS = [
  'monthly_consistency', 'monthly_iron', 'monthly_protein', 'monthly_pr_hunter', 'monthly_perfect_weeks',
] as const;
export type MonthlyChallengeId = (typeof MONTHLY_CHALLENGE_IDS)[number];
export type MonthlyChallengeUnit = 'active_days' | 'workouts' | 'training_target_weeks' | 'protein_days' | 'prs' | 'perfect_weeks';

export interface MonthlyChallengeDto {
  id: MonthlyChallengeId;
  month: string;
  tier: MonthlyChallengeTier;
  value: number;
  unit: MonthlyChallengeUnit;
  /** Threshold for earning the challenge. Higher thresholds determine its tier. */
  threshold: number;
  progress_fraction: number;
  times_earned: number;
  /** Chronological YYYY-MM values, including the current month once earned. */
  months_earned: readonly string[];
}

export const MEDAL_IDS = [
  'first_iron', 'pr_breaker', 'tonnage_titan', 'split_devotee', 'heavy_volume_day',
  'fuel_architect', 'protein_anchor', 'hydration_wave', 'macro_maestro',
  'tide_rising', 'scale_clarity', 'cardio_engine', 'perfect_week', 'consistent_month',
  'course_set', 'goal_crusher', 'monthly_champion', 'all_rounder',
] as const;
export type MedalId = (typeof MEDAL_IDS)[number];

export interface MedalProgressDto {
  id: MedalId;
  category: MedalCategory;
  tier: MedalTier;
  value: number;
  next_threshold: number | null;
  progress_fraction: number;
  repeatable: boolean;
  /** Number of qualifying occurrences, including the first. Lifetime medals use zero. */
  repeat_count: number;
  hint: string;
}

export const MASCOT_STAGES = [
  { stage: 'rookie', min_level: 1, rank_title: 'Tide Rookie' },
  { stage: 'steady', min_level: 3, rank_title: 'Steady Tide' },
  { stage: 'forged', min_level: 8, rank_title: 'Iron Forged' },
  { stage: 'vanguard', min_level: 16, rank_title: 'Tide Vanguard' },
  { stage: 'titan', min_level: 32, rank_title: 'Tide Titan' },
  { stage: 'apex', min_level: 60, rank_title: 'Apex Tide' },
] as const satisfies readonly { stage: MascotStage; min_level: number; rank_title: string }[];

export const XP_AWARDS = {
  meals_logged: 10,
  completed_workouts: 80,
  prs: 50,
  cardio_sessions: 40,
  weigh_ins: 10,
  streak_days: 15,
  hydration_target_days: 15,
  medal_tiers: { bronze: 50, silver: 100, gold: 200, obsidian: 400 },
} as const;

export type GamificationXpBreakdown = { [Source in keyof typeof XP_AWARDS]: number };

export interface GamificationLevel {
  level: number;
  xp: number;
  xp_in_level: number;
  xp_for_next_level: number;
  rank_title: string;
}

export interface MascotState {
  stage: MascotStage;
  strength_score: number;
  vitality_score: number;
  goal_momentum: number;
  mood: MascotMood;
  training_stance: TrainingStance;
  caption: string;
  next_stage: MascotStage | null;
  levels_to_next_stage: number | null;
}

export interface GamificationSummary {
  as_of_date: string;
  level: GamificationLevel;
  xp_breakdown: GamificationXpBreakdown;
  mascot: MascotState;
  rings: TideRingsSummary;
  streak: GamificationStreakSummary;
  monthly_challenges: readonly MonthlyChallengeDto[];
  medals: readonly MedalProgressDto[];
}
