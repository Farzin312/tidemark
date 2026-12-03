export type MascotStage = 'rookie' | 'steady' | 'forged' | 'vanguard' | 'titan' | 'apex';
export const MASCOT_COSTUMES = ['training', 'streetwear', 'track_pro', 'iron_knight', 'dojo_master', 'apex_champion'] as const;
export type MascotCostume = (typeof MASCOT_COSTUMES)[number];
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

export type DailyQuestId = 'quest_fuel' | 'quest_protein' | 'quest_move' | 'quest_hydrate' | 'quest_weigh_in';

export interface DailyQuestDto {
  id: DailyQuestId;
  title: string;
  description: string;
  xp_reward: number;
  completed: boolean;
  progress: number;
  target: number;
  unit: string;
}

export const DAILY_QUEST_RULES = {
  quest_fuel: { title: 'Fuel Up', description: 'Log a meal today.', xp_reward: 25, unit: 'meals' },
  quest_protein: { title: 'Protein Anchor', description: 'Reach 90% of your configured protein target.', xp_reward: 35, unit: 'g' },
  quest_move: { title: 'Make a Move', description: 'Complete a workout or cardio session.', xp_reward: 50, unit: 'sessions' },
  quest_hydrate: { title: 'Hydration Check', description: 'Reach your configured water target.', xp_reward: 25, unit: 'ml' },
  quest_weigh_in: { title: 'Weigh In', description: 'Log a weigh-in today.', xp_reward: 25, unit: 'weigh-ins' },
} as const satisfies Record<DailyQuestId, Omit<DailyQuestDto, 'id' | 'completed' | 'progress' | 'target'>>;

export const MONTHLY_CHALLENGE_IDS = [
  'monthly_consistency', 'monthly_iron', 'monthly_protein', 'monthly_pr_hunter', 'monthly_perfect_weeks',
  'monthly_hydration', 'monthly_cardio', 'monthly_volume',
] as const;
export type MonthlyChallengeId = (typeof MONTHLY_CHALLENGE_IDS)[number];
export type MonthlyChallengeUnit =
  | 'active_days' | 'workouts' | 'training_target_weeks' | 'protein_days' | 'prs' | 'perfect_weeks'
  | 'hydration_days' | 'cardio_sessions' | 'volume_kg';

export interface MonthlyChallengeDto {
  id: MonthlyChallengeId;
  month: string;
  tier: MonthlyChallengeTier;
  value: number;
  unit: MonthlyChallengeUnit;
  /** Threshold for earning the challenge. Higher thresholds determine its tier. */
  threshold: number;
  next_tier_threshold: number | null;
  progress_fraction: number;
  times_earned: number;
  /** Chronological YYYY-MM values, including the current month once earned. */
  months_earned: readonly string[];
}

export const MEDAL_IDS = [
  'first_iron', 'pr_breaker', 'tonnage_titan', 'split_devotee', 'heavy_volume_day', 'iron_cadence',
  'fuel_architect', 'protein_anchor', 'hydration_wave', 'macro_maestro', 'meal_architect', 'fuel_rhythm',
  'tide_rising', 'scale_clarity', 'cardio_engine', 'perfect_week', 'consistent_month', 'perfect_day_club',
  'course_set', 'goal_crusher', 'monthly_champion', 'all_rounder', 'ring_closer', 'tide_ascendant',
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

export interface MascotUnlockItem {
  id: string;
  kind: 'costume' | 'kit' | 'accessory' | 'aura';
  value: string;
  label: string;
  required_level: number;
  unlock_medal?: { medal_id: MedalId; min_tier: Exclude<MedalTier, 'locked'> };
  unlock_hint: string;
  stage: MascotStage;
  description: string;
}

/** Sorted by required level, with catalog order breaking ties for the next unlock. */
export const MASCOT_UNLOCKS: readonly MascotUnlockItem[] = [
  { id: 'costume_training', kind: 'costume', value: 'training', label: 'Starter Kit', required_level: 1, stage: 'rookie', unlock_hint: 'Starter outfit', description: 'Tide’s signature athletic training gear.' },
  { id: 'kit_cobalt', kind: 'kit', value: 'cobalt', label: 'Cobalt Kit', required_level: 1, stage: 'rookie', unlock_hint: 'Level 1', description: 'Tide’s cobalt training kit.' },
  { id: 'kit_tangerine', kind: 'kit', value: 'tangerine', label: 'Tangerine Kit', required_level: 1, stage: 'rookie', unlock_hint: 'Level 1', description: 'Tide’s tangerine training kit.' },
  { id: 'accessory_none', kind: 'accessory', value: 'none', label: 'No Accessory', required_level: 1, stage: 'rookie', unlock_hint: 'Level 1', description: 'Wear the kit on its own.' },
  { id: 'accessory_headband', kind: 'accessory', value: 'headband', label: 'Headband', required_level: 1, stage: 'rookie', unlock_hint: 'Level 1', description: 'A sporty training headband.' },
  { id: 'aura_none', kind: 'aura', value: 'none', label: 'No Aura', required_level: 1, stage: 'rookie', unlock_hint: 'Level 1', description: 'Show Tide without an aura.' },
  { id: 'aura_cobalt_ring', kind: 'aura', value: 'cobalt_ring', label: 'Cobalt Ring', required_level: 1, stage: 'rookie', unlock_hint: 'Level 1', description: 'A cobalt ring around Tide.' },
  {
    id: 'kit_obsidian', kind: 'kit', value: 'obsidian', label: 'Obsidian Kit', required_level: 3, stage: 'steady',
    unlock_medal: { medal_id: 'fuel_architect', min_tier: 'bronze' }, unlock_hint: 'Level 3 or Bronze Fuel Architect', description: 'A dark training kit.',
  },
  { id: 'accessory_wristbands', kind: 'accessory', value: 'wristbands', label: 'Wristbands', required_level: 3, stage: 'steady', unlock_hint: 'Level 3', description: 'A pair of training wristbands.' },
  { id: 'aura_tangerine_burst', kind: 'aura', value: 'tangerine_burst', label: 'Tangerine Burst', required_level: 3, stage: 'steady', unlock_hint: 'Level 3', description: 'A burst of tangerine around Tide.' },
  {
    id: 'costume_streetwear', kind: 'costume', value: 'streetwear', label: 'Street Runner', required_level: 3, stage: 'steady',
    unlock_medal: { medal_id: 'tide_rising', min_tier: 'bronze' }, unlock_hint: 'Lv 3 or Bronze Tide Rising', description: 'Cobalt & tangerine zip hoodie with dark runners and sporty shades.',
  },
  {
    id: 'costume_track_pro', kind: 'costume', value: 'track_pro', label: 'Track Sprinter', required_level: 6, stage: 'steady',
    unlock_medal: { medal_id: 'cardio_engine', min_tier: 'bronze' }, unlock_hint: 'Lv 6 or Bronze Cardio Engine', description: 'Aero sprint kit with speed stripes and headband.',
  },
  {
    id: 'kit_gold', kind: 'kit', value: 'gold', label: 'Gold Kit', required_level: 8, stage: 'forged',
    unlock_medal: { medal_id: 'pr_breaker', min_tier: 'silver' }, unlock_hint: 'Level 8 or Silver PR Breaker', description: 'A gold training kit.',
  },
  {
    id: 'accessory_shades', kind: 'accessory', value: 'shades', label: 'Shades', required_level: 8, stage: 'forged',
    unlock_medal: { medal_id: 'all_rounder', min_tier: 'bronze' }, unlock_hint: 'Level 8 or Bronze All Rounder', description: 'A pair of sporty shades.',
  },
  { id: 'aura_gold_halo', kind: 'aura', value: 'gold_halo', label: 'Gold Halo', required_level: 8, stage: 'forged', unlock_hint: 'Level 8', description: 'A gold halo around Tide.' },
  {
    id: 'costume_iron_knight', kind: 'costume', value: 'iron_knight', label: 'Iron Vanguard', required_level: 10, stage: 'forged',
    unlock_medal: { medal_id: 'first_iron', min_tier: 'silver' }, unlock_hint: 'Lv 10 or Silver First Iron', description: 'Armored Cobalt & Silver shoulder pauldrons and gauntlets.',
  },
  {
    id: 'costume_dojo_master', kind: 'costume', value: 'dojo_master', label: 'Dojo Sensei', required_level: 15, stage: 'forged',
    unlock_medal: { medal_id: 'perfect_week', min_tier: 'silver' }, unlock_hint: 'Lv 15 or Silver Perfect Week', description: 'White & Cobalt martial arts gi with gold-tangerine belt.',
  },
  {
    id: 'kit_platinum', kind: 'kit', value: 'platinum', label: 'Platinum Kit', required_level: 16, stage: 'vanguard',
    unlock_medal: { medal_id: 'ring_closer', min_tier: 'gold' }, unlock_hint: 'Level 16 or Gold Ring Closer', description: 'A platinum training kit.',
  },
  { id: 'accessory_laurel', kind: 'accessory', value: 'laurel', label: 'Laurel', required_level: 16, stage: 'vanguard', unlock_hint: 'Level 16', description: 'A laurel wreath for Tide.' },
  { id: 'aura_apex_stars', kind: 'aura', value: 'apex_stars', label: 'Apex Stars', required_level: 16, stage: 'vanguard', unlock_hint: 'Level 16', description: 'A cluster of stars around Tide.' },
  {
    id: 'costume_apex_champion', kind: 'costume', value: 'apex_champion', label: 'Apex Legend', required_level: 25, stage: 'vanguard',
    unlock_medal: { medal_id: 'monthly_champion', min_tier: 'gold' }, unlock_hint: 'Lv 25 or Gold Monthly Champion', description: 'Royal Cobalt & Gold champion jacket, cape, and laurel crown.',
  },
  {
    id: 'kit_crimson', kind: 'kit', value: 'crimson', label: 'Crimson Kit', required_level: 32, stage: 'titan',
    unlock_medal: { medal_id: 'tonnage_titan', min_tier: 'obsidian' }, unlock_hint: 'Level 32 or Obsidian Tonnage Titan', description: 'A crimson training kit.',
  },
  { id: 'accessory_crown', kind: 'accessory', value: 'crown', label: 'Crown', required_level: 32, stage: 'titan', unlock_hint: 'Level 32', description: 'A crown for Tide.' },
];

export interface MascotUnlocksSummary {
  unlocked_count: number;
  total_count: number;
  next_unlock: MascotUnlockItem | null;
  unlocked_ids: readonly string[];
  earned_titles: readonly string[];
}

export const DAILY_COMBO_MIN_QUESTS = 3;

export const XP_AWARDS = {
  meals_logged: 10,
  completed_workouts: 80,
  prs: 50,
  cardio_sessions: 40,
  weigh_ins: 10,
  streak_days: 15,
  hydration_target_days: 15,
  medal_tiers: { bronze: 50, silver: 100, gold: 200, obsidian: 400 },
  monthly_challenges: 75,
  /** Base XP added for a daily quest combo, before that day’s streak multiplier. */
  daily_quests: 50,
} as const;

export type GamificationXpBreakdown = { -readonly [Source in keyof typeof XP_AWARDS]: number };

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
  /** Live multiplier. Each historical quest day retains the multiplier it earned. */
  streak_multiplier: number;
  daily_quests: readonly DailyQuestDto[];
  daily_combo_completed: boolean;
  unlocks: MascotUnlocksSummary;
  monthly_challenges: readonly MonthlyChallengeDto[];
  medals: readonly MedalProgressDto[];
}
