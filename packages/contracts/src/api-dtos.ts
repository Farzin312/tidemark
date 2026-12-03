/**
 * REST DTOs shared by the Wave-3 application services (`@cadence/app`) and the Next.js UI (`@cadence/web`).
 *
 * Conventions: snake_case wire fields (matches tool contracts + DB), `null` = unknown (never 0),
 * all instants are ISO-8601 with offset, all local dates are `YYYY-MM-DD` in the user's timezone.
 */
import { z } from 'zod/v4';
import {
  BodyMetric,
  CardioActivityType,
  FoodKind,
  GenericObject,
  GoalKind,
  Instant,
  LoadMode,
  LocalDate,
  MacroRemainingDto,
  MacroTargetsDto,
  MealSlot,
  NullableNumber,
  NutrientTotals,
  PrepState,
  SetType,
  SourceChannel,
  SourceRef,
  UndoRef,
  Uuid,
  Verification,
  Warning,
} from './common';
import { Scope } from './scopes';
import { MuscleVolumeDto, WeeklyTrainingTotalsDto } from './training-activity';
import { BodyweightRefSource, LoggingCompleteness, PrFlag, TdeeEstimate, ToolNameSchema, TrackingType } from './tools';

import { TemplateDayDto, WorkoutTemplateDto } from './training-programs';
export { TemplateDayDto, WorkoutTemplateDto } from './training-programs';

// ─────────────────────────────────────────────────────────────── shared building blocks

export { MacroTargetsDto } from './common';

export const MealItemDto = z.strictObject({
  id: Uuid,
  position: z.number().int().min(0),
  item_kind: z.enum(['food', 'recipe']),
  food_id: Uuid.nullable(),
  recipe_id: Uuid.nullable(),
  food_name: z.string(),
  brand: z.string().nullable(),
  grams: z.number(),
  quantity_original: z.number(),
  unit_original: z.string(),
  preparation_state: PrepState,
  resolution_method: z.enum(['manual_pick', 'barcode', 'user_alias', 'agent_search', 'repeat', 'recent', 'recipe']),
  nutrients: NutrientTotals,
  source: SourceRef.nullable(),
  completeness_core_pct: NullableNumber,
});
export type MealItemDto = z.infer<typeof MealItemDto>;

export const MealEntryDto = z.strictObject({
  id: Uuid,
  logged_date: LocalDate,
  logged_at: Instant,
  meal_slot: MealSlot,
  title: z.string().nullable(),
  status: z.enum(['active', 'deleted']),
  revision_number: z.number().int().min(1),
  source_channel: SourceChannel,
  totals: NutrientTotals,
  items: z.array(MealItemDto),
});
export type MealEntryDto = z.infer<typeof MealEntryDto>;

export const NextPlannedSessionDto = z.strictObject({
  template_id: Uuid,
  template_day_id: Uuid,
  day_name: z.string(),
  focus: z.string().nullable(),
  cycle_number: z.number().int().min(1),
  cycle_position: z.number().int().min(1),
  cycle_length: z.number().int().min(1),
  suggested_date: LocalDate.nullable(),
  estimated_duration_min: z.number().int().nullable(),
  planned_exercise_count: z.number().int().min(0),
});
export type NextPlannedSessionDto = z.infer<typeof NextPlannedSessionDto>;

export const ActivityKind = z.enum([
  'meal_logged',
  'meal_revised',
  'meal_undone',
  'meal_deleted',
  'weight_logged',
  'measurement_logged',
  'measurement_voided',
  'workout_started',
  'workout_finished',
  'sets_logged',
  'cardio_logged',
  'goal_proposed',
  'goal_activated',
  'preference_changed',
  'alias_confirmed',
  'mcp_client_authorized',
  'security_event',
  'other',
]);
export type ActivityKind = z.infer<typeof ActivityKind>;

export const ActivityItemDto = z.strictObject({
  id: Uuid,
  occurred_at: Instant,
  kind: ActivityKind,
  action: z.string().describe("Audit action, e.g. 'meal_entry.create'."),
  title: z.string(),
  detail: z.string().nullable(),
  actor_type: z.enum(['user', 'agent', 'mcp_client', 'system', 'admin']),
  source_channel: z.enum(['manual', 'agent', 'mcp', 'system']),
  mcp_client_name: z.string().nullable(),
  entity_type: z.string().nullable(),
  entity_id: Uuid.nullable(),
  outcome: z.enum(['success', 'denied', 'failed']),
  undo: UndoRef.nullable(),
});
export type ActivityItemDto = z.infer<typeof ActivityItemDto>;

export const InboxItemDto = z.strictObject({
  id: Uuid,
  category: z.enum([
    'proposal_pending', 'sync_conflict', 'undo_available', 'system', 'missed_log_question',
    'daily_digest', 'weekly_digest', 'workout_reminder', 'goal_progress', 'suggestion',
  ]),
  status: z.enum(['pending', 'scheduled', 'delivered', 'read', 'acted', 'dismissed', 'snoozed', 'suppressed', 'failed', 'expired']),
  title: z.string(),
  body: z.string().nullable(),
  explain_why: z.string(),
  action: GenericObject.nullable(),
  created_at: Instant,
  read_at: Instant.nullable(),
});
export type InboxItemDto = z.infer<typeof InboxItemDto>;

export const GoalDto = z.strictObject({
  id: Uuid,
  kind: GoalKind,
  status: z.enum(['proposed', 'active', 'superseded', 'archived', 'rejected']),
  effective_from: LocalDate,
  effective_to: LocalDate.nullable(),
  target_weight_kg: NullableNumber,
  target_rate_kg_per_week: NullableNumber,
  energy_kcal: NullableNumber,
  protein_g: NullableNumber,
  carbohydrate_g: NullableNumber,
  fat_g: NullableNumber,
  fiber_g: NullableNumber,
  sessions_per_week: z.number().int().nullable(),
  target: GenericObject.describe('Kind-specific target (e.g. {"metric":"waist","target_value":82,"unit":"cm"}).'),
  rationale: z.string().nullable(),
  proposed_by: z.enum(['user', 'agent', 'mcp_client', 'system']),
  decided_at: Instant.nullable(),
  created_at: Instant,
  /** 0..1 progress toward target when computable (estimate). */
  progress_fraction: NullableNumber,
});
export type GoalDto = z.infer<typeof GoalDto>;

export const StreakDayDto = z.strictObject({
  date: LocalDate,
  has_meal: z.boolean(),
  has_workout: z.boolean(),
  has_cardio: z.boolean(),
  has_weigh_in: z.boolean(),
  active: z.boolean(),
  kcal: NullableNumber,
  protein_g: NullableNumber,
});
export type StreakDayDto = z.infer<typeof StreakDayDto>;

const StreakCount = z.number().int().nonnegative();
export const StreaksSummaryDto = z.strictObject({
  logging_streak_days: StreakCount,
  longest_logging_streak_days: StreakCount,
  logged_today: z.boolean(),
  streak_at_risk: z.boolean(),
  nutrition_streak_days: StreakCount,
  longest_nutrition_streak_days: StreakCount,
  protein_streak_days: StreakCount,
  training_weeks_streak: StreakCount,
  sessions_this_week: StreakCount,
  sessions_target: StreakCount.nullable(),
  weigh_in_days_7d: StreakCount,
  active_days_30d: StreakCount,
  last_7_days: z.array(StreakDayDto),
});
export type StreaksSummaryDto = z.infer<typeof StreaksSummaryDto>;

export const HydrationEntryDto = z.object({
  id: z.string(),
  ml: z.number().nonnegative(),
  at: Instant,
});
export type HydrationEntryDto = z.infer<typeof HydrationEntryDto>;

export const HydrationDayDto = z.object({
  date: LocalDate,
  total_ml: z.number().nonnegative(),
  target_ml: z.number().positive(),
  entries: z.array(HydrationEntryDto),
});
export type HydrationDayDto = z.infer<typeof HydrationDayDto>;

// ─────────────────────────────────────────────────────────────── Gamification (mirrors @cadence/domain gamification types)

const NonNegInt = z.number().int().nonnegative();
const Fraction = z.number().min(0).max(1);
const YearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');

export const MascotStageDto = z.enum(['rookie', 'steady', 'forged', 'vanguard', 'titan', 'apex']);
export const MascotMoodDto = z.enum(['idle', 'celebrating', 'training', 'fueling', 'encouraging', 'strong_bulk']);
export const TrainingStanceDto = z.enum(['balanced', 'lean_mass', 'endurance', 'consistency']);
export const MedalTierDto = z.enum(['locked', 'bronze', 'silver', 'gold', 'obsidian']);
export const MedalCategoryDto = z.enum(['strength', 'nutrition', 'consistency', 'mastery']);
export const MonthlyChallengeTierDto = z.enum(['locked', 'bronze', 'silver', 'gold', 'platinum']);
export const MonthlyChallengeIdDto = z.enum([
  'monthly_consistency', 'monthly_iron', 'monthly_protein', 'monthly_pr_hunter', 'monthly_perfect_weeks',
  'monthly_hydration', 'monthly_cardio', 'monthly_volume',
]);
export const MonthlyChallengeUnitDto = z.enum([
  'active_days', 'workouts', 'training_target_weeks', 'protein_days', 'prs', 'perfect_weeks',
  'hydration_days', 'cardio_sessions', 'volume_kg',
]);
export const MedalIdDto = z.enum([
  'first_iron', 'pr_breaker', 'tonnage_titan', 'split_devotee', 'heavy_volume_day', 'iron_cadence',
  'fuel_architect', 'protein_anchor', 'hydration_wave', 'macro_maestro', 'meal_architect', 'fuel_rhythm',
  'tide_rising', 'scale_clarity', 'cardio_engine', 'perfect_week', 'consistent_month', 'perfect_day_club',
  'course_set', 'goal_crusher', 'monthly_champion', 'all_rounder', 'ring_closer', 'tide_ascendant',
]);

export const DailyQuestIdDto = z.enum(['quest_fuel', 'quest_protein', 'quest_move', 'quest_hydrate', 'quest_weigh_in']);
export const DailyQuestDto = z.strictObject({
  id: DailyQuestIdDto,
  title: z.string(),
  description: z.string(),
  xp_reward: NonNegInt,
  completed: z.boolean(),
  progress: z.number().nonnegative(),
  target: z.number().nonnegative(),
  unit: z.string(),
});
export type DailyQuestDto = z.infer<typeof DailyQuestDto>;

export const TideRingProgressDto = z.strictObject({
  value: NullableNumber,
  target: NullableNumber,
  progress: NullableNumber,
  closed: z.boolean(),
});
export type TideRingProgressDto = z.infer<typeof TideRingProgressDto>;

export const TideRingsSummaryDto = z.strictObject({
  fuel: TideRingProgressDto,
  protein: TideRingProgressDto,
  move: TideRingProgressDto,
  hydrate: TideRingProgressDto,
  rings_closed: z.number().int().min(0).max(4),
  perfect_day: z.boolean(),
  perfect_weeks_count: NonNegInt,
});
export type TideRingsSummaryDto = z.infer<typeof TideRingsSummaryDto>;

export const MonthlyChallengeDto = z.strictObject({
  id: MonthlyChallengeIdDto,
  month: YearMonth,
  tier: MonthlyChallengeTierDto,
  value: z.number().nonnegative(),
  unit: MonthlyChallengeUnitDto,
  threshold: z.number().nonnegative(),
  next_tier_threshold: NullableNumber,
  progress_fraction: Fraction,
  times_earned: NonNegInt,
  months_earned: z.array(YearMonth),
});
export type MonthlyChallengeDto = z.infer<typeof MonthlyChallengeDto>;

export const MedalProgressDto = z.strictObject({
  id: MedalIdDto,
  category: MedalCategoryDto,
  tier: MedalTierDto,
  value: z.number().nonnegative(),
  next_threshold: NullableNumber,
  progress_fraction: Fraction,
  repeatable: z.boolean(),
  repeat_count: NonNegInt,
  hint: z.string(),
});
export type MedalProgressDto = z.infer<typeof MedalProgressDto>;

export const MascotStateDto = z.strictObject({
  stage: MascotStageDto,
  strength_score: z.number(),
  vitality_score: z.number(),
  goal_momentum: z.number(),
  mood: MascotMoodDto,
  training_stance: TrainingStanceDto,
  caption: z.string(),
  next_stage: MascotStageDto.nullable(),
  levels_to_next_stage: NonNegInt.nullable(),
});
export type MascotStateDto = z.infer<typeof MascotStateDto>;

export const MascotUnlockItemDto = z.strictObject({
  id: z.string(),
  kind: z.enum(['costume', 'kit', 'accessory', 'aura']),
  value: z.string(),
  label: z.string(),
  required_level: z.number().int().min(1),
  unlock_medal: z.object({ medal_id: z.string(), min_tier: z.enum(['bronze', 'silver', 'gold', 'obsidian']) }).optional(),
  unlock_hint: z.string(),
  stage: MascotStageDto,
  description: z.string(),
});
export type MascotUnlockItemDto = z.infer<typeof MascotUnlockItemDto>;

export const MascotUnlocksSummaryDto = z.strictObject({
  unlocked_count: NonNegInt,
  total_count: NonNegInt,
  next_unlock: MascotUnlockItemDto.nullable(),
  unlocked_ids: z.array(z.string()),
  earned_titles: z.array(z.string()),
});
export type MascotUnlocksSummaryDto = z.infer<typeof MascotUnlocksSummaryDto>;

export const GamificationLevelDto = z.strictObject({
  level: z.number().int().min(1),
  xp: z.number().nonnegative(),
  xp_in_level: z.number().nonnegative(),
  xp_for_next_level: z.number().positive(),
  rank_title: z.string(),
});
export type GamificationLevelDto = z.infer<typeof GamificationLevelDto>;

export const GamificationStreakSummaryDto = z.strictObject({
  current_days: NonNegInt,
  longest_days: NonNegInt,
  last_active_date: LocalDate.nullable(),
  at_risk: z.boolean(),
});
export type GamificationStreakSummaryDto = z.infer<typeof GamificationStreakSummaryDto>;

export const GamificationXpBreakdownDto = z.strictObject({
  meals_logged: z.number().nonnegative(),
  completed_workouts: z.number().nonnegative(),
  prs: z.number().nonnegative(),
  cardio_sessions: z.number().nonnegative(),
  weigh_ins: z.number().nonnegative(),
  streak_days: z.number().nonnegative(),
  hydration_target_days: z.number().nonnegative(),
  medal_tiers: z.number().nonnegative(),
  monthly_challenges: z.number().nonnegative(),
  daily_quests: z.number().nonnegative(),
});
export type GamificationXpBreakdownDto = z.infer<typeof GamificationXpBreakdownDto>;

export const GamificationSummaryDto = z.strictObject({
  as_of_date: LocalDate,
  level: GamificationLevelDto,
  xp_breakdown: GamificationXpBreakdownDto,
  mascot: MascotStateDto,
  rings: TideRingsSummaryDto,
  streak: GamificationStreakSummaryDto,
  streak_multiplier: z.number().min(1).max(2),
  daily_quests: z.array(DailyQuestDto),
  daily_combo_completed: z.boolean(),
  unlocks: MascotUnlocksSummaryDto,
  monthly_challenges: z.array(MonthlyChallengeDto),
  medals: z.array(MedalProgressDto),
});
export type GamificationSummaryDto = z.infer<typeof GamificationSummaryDto>;

// ─────────────────────────────────────────────────────────────── Today dashboard

export const TodayDashboardDto = z.strictObject({
  streaks: StreaksSummaryDto.optional(),
  gamification: GamificationSummaryDto.optional(),
  date: LocalDate,
  timezone: z.string(),
  display_name: z.string().nullable(),
  generated_at: Instant,
  nutrition: z.strictObject({
    totals: NutrientTotals,
    targets: MacroTargetsDto.nullable(),
    remaining: MacroRemainingDto,
    logging_completeness: LoggingCompleteness,
    diary_coverage: NullableNumber,
    meals: z.array(MealEntryDto),
  }),
  body: z.strictObject({
    latest_weigh_in: z
      .strictObject({ measurement_id: Uuid, value_kg: z.number(), measured_at: Instant, local_date: LocalDate })
      .nullable(),
    trend_kg: NullableNumber.describe('Estimate.'),
    trend_change_7d_kg: NullableNumber,
    rate_per_week_kg: NullableNumber,
    kind: z.literal('estimate'),
  }),
  training: z.strictObject({
    active_session: z.strictObject({ session_id: Uuid, title: z.string().nullable(), started_at: Instant }).nullable(),
    next_planned: NextPlannedSessionDto.nullable(),
    sessions_this_week: z.number().int().min(0),
    sessions_target_per_week: z.number().int().nullable(),
  }),
  cardio: z.strictObject({
    week_count: z.number().int().min(0),
    week_moving_s: z.number().int().min(0),
    week_distance_m: NullableNumber,
  }),
  goals: z.array(GoalDto),
  inbox_unread_count: z.number().int().min(0),
  recent_activity: z.array(ActivityItemDto),
  warnings: z.array(Warning),
});
export type TodayDashboardDto = z.infer<typeof TodayDashboardDto>;

// ─────────────────────────────────────────────────────────────── Nutrition day

export const MicronutrientSummaryDto = z.strictObject({
  code: z.string(),
  amount: NullableNumber,
  unit: z.string(),
  known_count: z.number().int().min(0),
  unknown_count: z.number().int().min(0),
});

export const NutritionDayDto = z.strictObject({
  date: LocalDate,
  totals: NutrientTotals,
  targets: MacroTargetsDto.nullable(),
  logging_completeness: LoggingCompleteness,
  diary_coverage: NullableNumber,
  diary_day_source: z.enum(['user', 'system']).nullable(),
  entries: z.array(MealEntryDto),
  micronutrients: z.array(MicronutrientSummaryDto),
  warnings: z.array(Warning),
});
export type NutritionDayDto = z.infer<typeof NutritionDayDto>;

// ─────────────────────────────────────────────────────────────── Food detail

export const FoodPortionDto = z.strictObject({
  id: Uuid,
  label: z.string(),
  unit_key: z.string(),
  unit_quantity: z.number(),
  gram_weight: z.number(),
  preparation_state: PrepState,
  is_default: z.boolean(),
  source: z.enum(['usda', 'open_food_facts', 'label', 'user', 'derived']),
});
export type FoodPortionDto = z.infer<typeof FoodPortionDto>;

export const NutrientValueDto = z.strictObject({
  code: z.string(),
  amount: NullableNumber,
  unit: z.string(),
  state: z.enum(['known', 'estimated', 'unknown']),
});

export const FoodDetailDto = z.strictObject({
  id: Uuid,
  name: z.string(),
  brand: z.string().nullable(),
  kind: FoodKind,
  preparation_state: PrepState,
  cooking_method: z.string().nullable(),
  barcode_gtin: z.string().nullable(),
  verification: Verification,
  is_estimated: z.boolean().optional(),
  is_owned_by_user: z.boolean(),
  recipe_id: Uuid.nullable(),
  basis: z.enum(['per_100g', 'per_100ml']),
  density_g_per_ml: NullableNumber,
  core: z.array(NutrientValueDto).describe('Registry order; state=unknown renders as an em dash, never 0.'),
  micronutrients: z.array(NutrientValueDto),
  completeness: z.strictObject({
    core_known: z.number().int(),
    core_total: z.number().int(),
    core_pct: z.number(),
    missing: z.array(z.string()),
    extended_missing: z.array(z.string()),
  }),
  energy_check: z.strictObject({
    reported_kcal: NullableNumber,
    atwater_kcal: NullableNumber,
    deviation_pct: NullableNumber,
    flagged: z.boolean(),
  }),
  portions: z.array(FoodPortionDto),
  current_source: SourceRef,
  lineage: z.array(SourceRef),
  aliases: z.array(z.strictObject({ id: Uuid, alias_text: z.string(), default_grams: NullableNumber })),
  untrusted_fields: z.array(z.string()),
});
export type FoodDetailDto = z.infer<typeof FoodDetailDto>;

// ─────────────────────────────────────────────────────────────── Recipe

export const RecipeIngredientDto = z.strictObject({
  id: Uuid,
  position: z.number().int().min(0),
  food_id: Uuid,
  food_name: z.string(),
  grams: z.number(),
  quantity_original: z.number(),
  unit_original: z.string(),
  preparation_state: PrepState,
  note: z.string().nullable(),
  nutrients: NutrientTotals,
});

export const RecipeDto = z.strictObject({
  id: Uuid,
  name: z.string(),
  description: z.string().nullable(),
  servings: z.number(),
  yield_basis: z.enum(['measured_cooked_weight', 'sum_of_ingredients', 'servings_only']),
  total_raw_weight_g: z.number(),
  total_cooked_weight_g: NullableNumber,
  moisture_loss_pct: NullableNumber.describe('(raw − cooked) / raw × 100 when cooked weight was measured.'),
  serving_grams: NullableNumber,
  food_id: Uuid.nullable(),
  version: z.number().int().min(1),
  ingredients: z.array(RecipeIngredientDto),
  totals: NutrientTotals,
  per_100g: NutrientTotals,
  per_serving: NutrientTotals,
  updated_at: Instant,
});
export type RecipeDto = z.infer<typeof RecipeDto>;

// ─────────────────────────────────────────────────────────────── Training

export const ExerciseSetDto = z.strictObject({
  id: Uuid,
  block_index: z.number().int().min(0),
  set_index: z.number().int().min(0),
  set_type: SetType,
  load_mode: LoadMode,
  input_load: NullableNumber,
  input_unit: z.enum(['kg', 'lb']).nullable(),
  canonical_load_kg: z.string().nullable().describe('numeric(16,12) as an exact decimal string.'),
  bodyweight_ref_kg: NullableNumber,
  bodyweight_fraction: NullableNumber,
  effective_load_kg: z.string().nullable().describe('numeric(16,12) as an exact decimal string.'),
  reps: z.number().int().nullable(),
  rir: NullableNumber,
  duration_s: z.number().int().nullable(),
  distance_m: NullableNumber,
  e1rm_kg: NullableNumber,
  pr_flags: z.array(PrFlag),
  is_completed: z.boolean(),
  completed_at: Instant.nullable(),
  notes: z.string().nullable(),
});
export type ExerciseSetDto = z.infer<typeof ExerciseSetDto>;

export const WorkoutBlockDto = z.strictObject({
  block_index: z.number().int().min(0),
  exercise_id: Uuid,
  exercise_name: z.string(),
  variant_id: Uuid.nullable(),
  variant_name: z.string().nullable(),
  tracking_type: TrackingType,
  load_mode: LoadMode,
  sets: z.array(ExerciseSetDto),
});

export const WorkoutSessionDto = z.strictObject({
  id: Uuid,
  title: z.string().nullable(),
  status: z.enum(['planned', 'in_progress', 'completed', 'skipped', 'abandoned', 'deleted']),
  local_date: LocalDate,
  started_at: Instant.nullable(),
  ended_at: Instant.nullable(),
  cycle: z
    .strictObject({
      template_id: Uuid.nullable(),
      cycle_number: z.number().int().nullable(),
      cycle_position: z.number().int().nullable(),
      day_name: z.string().nullable(),
    })
    .nullable(),
  plan: z.array(z.unknown()).nullable(),
  bodyweight_ref_kg: NullableNumber,
  bodyweight_ref_source: BodyweightRefSource.nullable(),
  session_rpe: NullableNumber,
  notes: z.string().nullable(),
  source_channel: SourceChannel,
  blocks: z.array(WorkoutBlockDto),
  summary: z.strictObject({
    duration_s: z.number().int().nullable(),
    set_count: z.number().int().min(0),
    volume_kg: z.number(),
    pr_count: z.number().int().min(0),
  }),
});
export type WorkoutSessionDto = z.infer<typeof WorkoutSessionDto>;

export const WorkoutSessionSummaryDto = z.strictObject({
  id: Uuid,
  title: z.string().nullable(),
  status: WorkoutSessionDto.shape.status,
  local_date: LocalDate,
  duration_s: z.number().int().nullable(),
  set_count: z.number().int().min(0),
  volume_kg: z.number(),
  pr_count: z.number().int().min(0),
  cycle_position: z.number().int().nullable(),
});

export const PersonalRecordDto = z.strictObject({
  exercise_id: Uuid,
  exercise_name: z.string(),
  flag: PrFlag,
  value: z.number(),
  unit: z.string(),
  achieved_on: LocalDate,
  set_id: Uuid,
});

export const TrainingOverviewDto = z.strictObject({
  ...WeeklyTrainingTotalsDto.shape,
  template: WorkoutTemplateDto.partial({ description: true, catch_up_window_days: true, is_active: true })
    .extend({ days: z.array(TemplateDayDto.extend({ planned_exercises: z.array(z.unknown()) })) }).nullable(),
  next_planned: NextPlannedSessionDto.nullable(),
  active_session: WorkoutSessionSummaryDto.nullable(),
  recent_sessions: z.array(WorkoutSessionSummaryDto),
  personal_records: z.array(PersonalRecordDto),
  weekly_sets_by_muscle: z.record(z.string(), z.number().int()),
  sessions_target_per_week: z.number().int().nullable(),
  muscle_volume_7d: z.array(MuscleVolumeDto),
  e1rm_trends: z.array(z.strictObject({
    exercise_id: Uuid,
    exercise_name: z.string(),
    points: z.array(z.strictObject({ date: LocalDate, e1rm_kg: z.number() })),
  })),
});
export type TrainingOverviewDto = z.infer<typeof TrainingOverviewDto>;

// ─────────────────────────────────────────────────────────────── Cardio

export const CardioActivityDto = z.strictObject({
  id: Uuid,
  activity_type: CardioActivityType,
  local_date: LocalDate,
  started_at: Instant,
  duration_s: z.number().int(),
  distance_m: NullableNumber,
  input_distance: NullableNumber,
  input_distance_unit: z.enum(['m', 'km', 'mi', 'yd']).nullable(),
  avg_pace_s_per_km: NullableNumber,
  avg_heart_rate: z.number().int().nullable(),
  max_heart_rate: z.number().int().nullable(),
  elevation_gain_m: NullableNumber,
  energy_kcal_estimate: NullableNumber,
  rpe: NullableNumber,
  notes: z.string().nullable(),
  source_channel: z.enum(['manual', 'agent', 'mcp', 'import', 'device']),
});
export type CardioActivityDto = z.infer<typeof CardioActivityDto>;

export const CardioOverviewDto = z.strictObject({
  range: z.strictObject({ from: LocalDate, to: LocalDate }),
  activities: z.array(CardioActivityDto),
  rollups: z.strictObject({
    total_moving_s: z.number().int(),
    total_distance_m: NullableNumber,
    avg_pace_s_per_km: NullableNumber,
    avg_heart_rate: NullableNumber,
    distance_activities_count: z.number().int(),
    stationary_activities_count: z.number().int(),
  }),
  by_type: z.array(
    z.strictObject({
      activity_type: CardioActivityType,
      count: z.number().int(),
      total_moving_s: z.number().int(),
      total_distance_m: NullableNumber,
    }),
  ),
  weekly: z.array(
    z.strictObject({ week_start: LocalDate, total_moving_s: z.number().int(), total_distance_m: NullableNumber, count: z.number().int() }),
  ),
});
export type CardioOverviewDto = z.infer<typeof CardioOverviewDto>;

// ─────────────────────────────────────────────────────────────── Progress

export const ProgressOverviewDto = z.strictObject({
  range: z.strictObject({ from: LocalDate, to: LocalDate }),
  generated_at: Instant,
  weight: z.strictObject({
    kind: z.literal('estimate'),
    engine_version: z.string(),
    unit: z.enum(['kg', 'lb']),
    observations: z.array(
      z.strictObject({ measured_at: Instant, local_date: LocalDate, value: z.number(), excluded_from_trend: z.boolean() }),
    ),
    trend: z.array(
      z.strictObject({ date: LocalDate, value: z.number(), ci95_low: NullableNumber, ci95_high: NullableNumber }),
    ),
    rate_per_week: z
      .strictObject({ value: z.number(), ci95_low: NullableNumber, ci95_high: NullableNumber, unit: z.string() })
      .nullable(),
  }),
  tdee: TdeeEstimate.nullable(),
  measurements: z.array(
    z.strictObject({ metric: BodyMetric, latest_value: z.number(), unit: z.string(), local_date: LocalDate, change_30d: NullableNumber }),
  ),
  nutrition: z.strictObject({
    days_in_range: z.number().int(),
    days_complete: z.number().int(),
    days_partial: z.number().int(),
    avg_daily: NutrientTotals,
    target_adherence_pct: NullableNumber,
  }),
  training: z.strictObject({
    sessions_completed: z.number().int(),
    sessions_planned: z.number().int().nullable(),
    total_sets: z.number().int(),
    total_volume_kg: z.number(),
    prs: z.array(PersonalRecordDto),
  }),
  warnings: z.array(Warning),
});
export type ProgressOverviewDto = z.infer<typeof ProgressOverviewDto>;

// ─────────────────────────────────────────────────────────────── Goals

export const GoalOverviewDto = z.strictObject({
  as_of: LocalDate,
  active: z.array(GoalDto),
  proposals: z.array(
    GoalDto.extend({
      approve_url: z.string(),
      safety_notes: z.array(z.string()),
      comparison: GenericObject.nullable(),
    }),
  ),
  history: z.array(GoalDto),
});
export type GoalOverviewDto = z.infer<typeof GoalOverviewDto>;

// ─────────────────────────────────────────────────────────────── Command bar / agent

export const CommandRequestDto = z.strictObject({
  text: z.string().min(1).max(4000),
  channel: z.enum(['chat', 'voice', 'quick_command']).default('quick_command'),
  input_kind: z.enum(['text', 'voice_transcript']).default('text'),
  transcript_confidence: z.number().min(0).max(1).optional(),
  parent_run_id: Uuid.optional().describe('Continues a run awaiting clarification.'),
  clarification_choice: z.string().max(200).optional(),
  client_request_id: z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  /** Offline grammar fallback: parse deterministically without calling a model. */
  offline_only: z.boolean().default(false),
});
export type CommandRequestDto = z.infer<typeof CommandRequestDto>;

export const CommandToolCallDto = z.strictObject({
  tool_invocation_id: Uuid.nullable(),
  tool_name: ToolNameSchema,
  status: z.enum(['executed', 'previewed', 'awaiting_confirmation', 'committed', 'rejected', 'expired', 'failed', 'undone', 'proposal_created']),
  risk_tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  summary: z.string(),
  error_code: z.string().nullable(),
});

const PendingConfirmationDto = z.strictObject({
  tool_invocation_id: Uuid,
  tool_name: ToolNameSchema,
  risk_tier: z.union([z.literal(1), z.literal(2)]),
  expires_at: Instant,
  preview: GenericObject,
});

export const CommandResultDto = z.strictObject({
  run_id: Uuid.nullable(),
  status: z.enum(['running', 'awaiting_confirmation', 'awaiting_clarification', 'completed', 'failed', 'cancelled', 'timed_out']),
  message: z.string().describe('Grounded summary (Markdown subset; no HTML, images or auto-links).'),
  mode: z.enum(['agent', 'offline_grammar', 'manual_form']),
  tool_calls: z.array(CommandToolCallDto),
  pending_confirmation: PendingConfirmationDto.nullable(),
  /** Optional ordered queue of all Tier-2 confirmations awaiting approval in one multi-clause turn. */
  pending_confirmations: z.array(PendingConfirmationDto).optional(),
  clarification: z
    .strictObject({ question: z.string(), options: z.array(z.string()).max(5), item_index: z.number().int().nullable() })
    .nullable(),
  proposals: z.array(
    z.strictObject({
      id: Uuid,
      kind: z.string(),
      approve_url: z.string(),
      /** Short card heading, e.g. "Update calorie goal?". */
      title: z.string().optional(),
      /** One-line human summary of the change. */
      summary: z.string().optional(),
      /** Before → after comparison (goal deltas, deleted totals, preference diff). */
      comparison: GenericObject.optional(),
      safety_notes: z.array(z.string()).optional(),
      /** Pending `tool_invocations` row; approve/decline inline via `POST /api/v1/command/confirm`. */
      tool_invocation_id: Uuid.optional(),
    }),
  ),
  undo: UndoRef.nullable(),
  parsed_intent: GenericObject.nullable().describe('Prefill for the manual form when validation repair fails.'),
  cost: z
    .strictObject({
      basis: z.enum(['priced', 'local_zero', 'unknown']),
      usd_micros: z.number().int().nullable(),
      input_tokens: z.number().int().nullable(),
      output_tokens: z.number().int().nullable(),
    })
    .nullable(),
  contains_untrusted_content: z.boolean(),
  warnings: z.array(Warning),
});
export type CommandResultDto = z.infer<typeof CommandResultDto>;

// ─────────────────────────────────────────────────────────────── Settings

/** What a BYOM connection is used for. `vision` = dedicated photo-analysis model (falls back to a vision-capable chat model). */
export const ModelPurpose = z.enum(['chat', 'stt', 'tts', 'vision']);
export type ModelPurpose = z.infer<typeof ModelPurpose>;

/** Default connection per purpose (`null` = none configured). Exposed on `SettingsDto.model_defaults`. */
export const ModelDefaultsDto = z.strictObject({
  default_chat_connection_id: Uuid.nullable(),
  default_stt_connection_id: Uuid.nullable(),
  default_tts_connection_id: Uuid.nullable(),
  default_vision_connection_id: Uuid.nullable(),
});
export type ModelDefaultsDto = z.infer<typeof ModelDefaultsDto>;


export const SettingsDto = z.strictObject({
  account: z.strictObject({
    user_id: Uuid,
    email: z.string().nullable(),
    role: z.enum(['owner', 'admin', 'member']),
    status: z.enum(['active', 'disabled', 'pending_deletion']),
    created_at: Instant,
    last_login_at: Instant.nullable(),
  }),
  profile: z.strictObject({
    display_name: z.string().nullable(),
    timezone: z.string(),
    locale: z.string(),
    unit_system: z.enum(['metric', 'imperial']),
    body_weight_unit: z.enum(['kg', 'lb', 'st']),
    load_unit: z.enum(['kg', 'lb']),
    length_unit: z.enum(['cm', 'in']),
    distance_unit: z.enum(['km', 'mi']),
    energy_unit: z.enum(['kcal', 'kJ']),
    week_start: z.number().int().min(1).max(7),
    day_boundary_minutes: z.number().int().min(0).max(360),
    birth_year: z.number().int().nullable(),
    sex_for_energy_equations: z.enum(['male', 'female']).nullable(),
    height_cm: NullableNumber,
    activity_level: z.enum(['sedentary', 'light', 'moderate', 'active', 'very_active']).nullable(),
    onboarding_completed_at: Instant.nullable().optional(),
  }),
  preferences: z.record(z.string(), z.unknown()).describe('Flattened "namespace.key" → value.'),
  consents: z.array(
    z.strictObject({
      consent_type: z.string(),
      subject_id: Uuid.nullable(),
      decision: z.enum(['granted', 'revoked', 'denied']),
      policy_version: z.string(),
      decided_at: Instant,
    }),
  ),
  model_defaults: ModelDefaultsDto.optional(),
  instance: z.strictObject({
    mode: z.enum(['single_user', 'multi_user']),
    public_url: z.string(),
    off_enabled: z.boolean(),
    usda_api_configured: z.boolean(),
    version: z.string(),
  }),
});
export type SettingsDto = z.infer<typeof SettingsDto>;

export const ModelConnectionDto = z.strictObject({
  id: Uuid,
  scope: z.enum(['user', 'instance']),
  display_name: z.string(),
  purpose: ModelPurpose,
  provider_kind: z.enum(['openai_compatible', 'anthropic_messages']),
  provider_label: z.enum(['openai', 'anthropic', 'ollama', 'lm_studio', 'vllm', 'openrouter', 'whisper_local', 'custom']),
  base_url: z.string(),
  model_id: z.string(),
  data_egress: z.enum(['local_network', 'remote_third_party']),
  /** Secrets never leave the server: only presence + last 4. */
  has_secret: z.boolean(),
  secret_last4: z.string().length(4).nullable(),
  capabilities: GenericObject,
  compatibility_tier: z.enum(['supported', 'limited', 'experimental', 'untested', 'unsupported']).nullable(),
  pricing: GenericObject.nullable(),
  timeout_ms: z.number().int(),
  max_retries: z.number().int(),
  is_default: z.boolean(),
  status: z.enum(['active', 'disabled', 'error']),
  last_error_code: z.string().nullable(),
  last_verified_at: Instant.nullable(),
  created_at: Instant,
});
export type ModelConnectionDto = z.infer<typeof ModelConnectionDto>;

export const ModelConnectionUpsertDto = z.strictObject({
  scope: z.enum(['user', 'instance']).optional(),
  display_name: z.string().min(1).max(80),
  purpose: ModelPurpose,
  provider_kind: z.enum(['openai_compatible', 'anthropic_messages']),
  provider_label: ModelConnectionDto.shape.provider_label,
  base_url: z.string().regex(/^https?:\/\/\S+$/).max(512),
  model_id: z.string().min(1).max(200),
  api_key: z.string().min(1).max(4096).optional().describe('Write-only; encrypted at rest; never returned.'),
  timeout_ms: z.number().int().min(1000).max(600000).optional(),
  max_retries: z.number().int().min(0).max(5).optional(),
  is_default: z.boolean().optional(),
});
export type ModelConnectionUpsertDto = z.infer<typeof ModelConnectionUpsertDto>;

/**
 * `PATCH /api/v1/models/:id` — rename, make default, or save manual capability overrides (e.g. mark a chat model as
 * vision-capable when the probe cannot tell). An override value of `null` removes that override.
 */
export const ModelConnectionPatchDto = z
  .strictObject({
    scope: z.enum(['user', 'instance']).optional(),
    display_name: z.string().min(1).max(80).optional(),
    is_default: z.boolean().optional(),
    capabilities_overrides: z
      .strictObject({
        vision: z.boolean().nullable().optional(),
        tools: z.boolean().nullable().optional(),
        strictToolSchemas: z.boolean().nullable().optional(),
        jsonMode: z.boolean().nullable().optional(),
      })
      .optional(),
  })
  .refine((v) => v.display_name !== undefined || v.is_default !== undefined || v.capabilities_overrides !== undefined, { message: 'Nothing to update' });
export type ModelConnectionPatchDto = z.infer<typeof ModelConnectionPatchDto>;

export const McpClientDto = z.strictObject({
  id: Uuid,
  client_id: z.string(),
  client_name: z.string().describe('SELF-ASSERTED by the client; render as "self-reported by the app".'),
  client_name_verified: z.literal(false),
  client_uri: z.string().nullable(),
  redirect_hosts: z.array(z.string()),
  registration_type: z.enum(['dynamic', 'static', 'metadata_document']),
  status: z.enum(['active', 'disabled', 'expired_unused']),
  granted_scopes: z.array(Scope),
  active_token_count: z.number().int().min(0),
  last_used_at: Instant.nullable(),
  authorized_at: Instant.nullable(),
  created_at: Instant,
});
export type McpClientDto = z.infer<typeof McpClientDto>;

// ─────────────────────────────────────────────────────────────── Vision (photo → structured estimate)

export const VisionKind = z.enum(['meal', 'label', 'scale', 'workout']);
export type VisionKind = z.infer<typeof VisionKind>;
/** Requested analysis kind; `auto` lets the model classify the photo first. */
export const VisionRequestKind = z.enum(['meal', 'label', 'scale', 'workout', 'auto']);
export type VisionRequestKind = z.infer<typeof VisionRequestKind>;
export const VisionConfidence = z.enum(['high', 'medium', 'low']);
export type VisionConfidence = z.infer<typeof VisionConfidence>;

const NonNeg = z.number().min(0);

/** One food the model believes is on the plate. Every number is an ESTIMATE; `kcal_range` is the honest spread. */
export const VisionMealItem = z.strictObject({
  name: z.string().min(1).max(120),
  quantity: NonNeg,
  unit: z.string().min(1).max(32),
  estimated_grams: NonNeg,
  kcal: NonNeg,
  protein_g: NonNeg,
  carbs_g: NonNeg,
  fat_g: NonNeg,
  fiber_g: NonNeg.optional(),
  kcal_range: z.tuple([NonNeg, NonNeg]).optional(),
  confidence: VisionConfidence,
});
export type VisionMealItem = z.infer<typeof VisionMealItem>;

/** Values transcribed from a nutrition-facts panel, per serving as printed. */
export const VisionLabelExtract = z.strictObject({
  name: z.string().max(160).optional(),
  brand: z.string().max(160).optional(),
  serving_size: z.string().max(80).optional(),
  serving_grams: NonNeg.optional(),
  kcal: NonNeg,
  protein_g: NonNeg,
  carbs_g: NonNeg,
  fat_g: NonNeg,
  fiber_g: NonNeg.optional(),
  sodium_mg: NonNeg.optional(),
  saturated_fat_g: NonNeg.optional(),
  sugars_g: NonNeg.optional(),
});
export type VisionLabelExtract = z.infer<typeof VisionLabelExtract>;

/** A bathroom-scale / smart-scale display reading. */
export const VisionScaleExtract = z.strictObject({
  weight: z.number().gt(0).max(1000),
  unit: z.enum(['kg', 'lb']),
  body_fat_pct: z.number().min(1).max(75).optional(),
  measured_date: LocalDate.optional(),
  confidence: VisionConfidence,
});
export type VisionScaleExtract = z.infer<typeof VisionScaleExtract>;

/** An exercise read off a whiteboard / app screenshot / notebook page. */
export const VisionWorkoutExercise = z.strictObject({
  name: z.string().min(1).max(120),
  sets: z
    .array(
      z.strictObject({
        reps: z.number().int().min(0).max(1000).optional(),
        weight: NonNeg.optional(),
        unit: z.enum(['kg', 'lb']).optional(),
        duration_s: z.number().int().min(0).max(86400).optional(),
        distance_m: NonNeg.optional(),
      }),
    )
    .max(50),
  notes: z.string().max(300).optional(),
});
export type VisionWorkoutExercise = z.infer<typeof VisionWorkoutExercise>;

export const VisionAnalyzeResultDto = z.strictObject({
  kind: VisionKind,
  summary: z.string().max(600),
  confidence: VisionConfidence,
  /** Honest caveats: occlusion, hidden oils/sauces, unreadable digits, portion ambiguity. */
  caveats: z.array(z.string().max(300)).max(10),
  items: z.array(VisionMealItem).max(30).optional(),
  label: VisionLabelExtract.optional(),
  scale: VisionScaleExtract.optional(),
  workout: z
    .strictObject({ title: z.string().max(120).optional(), exercises: z.array(VisionWorkoutExercise).max(40), notes: z.string().max(600).optional() })
    .optional(),
  model_id: z.string(),
});
export type VisionAnalyzeResultDto = z.infer<typeof VisionAnalyzeResultDto>;

// ─────────────────────────────────────────────────────────────── Calendar (month activity summary)

export const CalendarDaySummary = z.strictObject({
  date: LocalDate,
  kcal: z.number().min(0).describe('Sum of known meal energy that day (unknown values excluded, never coerced).'),
  meals: z.number().int().min(0),
  workouts: z.number().int().min(0),
  cardio: z.number().int().min(0),
  weighed_in: z.boolean(),
});
export type CalendarDaySummary = z.infer<typeof CalendarDaySummary>;

export const CalendarSummaryDto = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  /** The user's local "today" (timezone + day boundary). */
  today: LocalDate,
  /** Only days with at least one activity, ascending. */
  days: z.array(CalendarDaySummary),
  streaks: StreaksSummaryDto.optional(),
});
export type CalendarSummaryDto = z.infer<typeof CalendarSummaryDto>;

// ─────────────────────────────────────────────────────────────── Consents (AI data egress)

export const ConsentTypeUserManaged = z.enum(['external_ai_transmission', 'remote_stt', 'remote_vision', 'tts']);
export type ConsentTypeUserManaged = z.infer<typeof ConsentTypeUserManaged>;
export const ConsentDecision = z.enum(['granted', 'revoked', 'none']);
export type ConsentDecision = z.infer<typeof ConsentDecision>;

export const ConsentStatusDto = z.strictObject({
  consent_type: ConsentTypeUserManaged,
  /** `none` = never decided. */
  decision: ConsentDecision,
  subject_type: z.enum(['none', 'model_connection']),
  subject_id: Uuid.nullable(),
  updated_at: Instant.nullable(),
});
export type ConsentStatusDto = z.infer<typeof ConsentStatusDto>;

export const UpdateConsentSchema = z
  .strictObject({
    consent_type: ConsentTypeUserManaged,
    decision: z.enum(['granted', 'revoked']),
    subject_type: z.enum(['none', 'model_connection']).optional(),
    subject_id: Uuid.optional(),
  })
  .refine((v) => ((v.subject_type ?? 'none') === 'none') === (v.subject_id === undefined), {
    message: 'subject_id is required with subject_type "model_connection" and forbidden otherwise',
    path: ['subject_id'],
  });
export type UpdateConsentInput = z.infer<typeof UpdateConsentSchema>;

// ─────────────────────────────────────────────────────────────── Account self-service

export const MIN_ACCOUNT_PASSWORD_LENGTH = 12;

export const ChangePasswordSchema = z.strictObject({
  /** Omitted only by accounts that have no password yet (e.g. Google sign-in). */
  current_password: z.string().min(1).max(1024).optional(),
  new_password: z.string().min(MIN_ACCOUNT_PASSWORD_LENGTH).max(1024),
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

export const UpdateAccountSchema = z
  .strictObject({
    username: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, 'Usernames are 3–32 characters: letters, digits, . _ -').optional(),
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)).optional(),
    current_password: z.string().min(1).max(1024).optional(),
  })
  .refine((v) => v.username !== undefined || v.email !== undefined, { message: 'Provide a username or email to change' });
export type UpdateAccountInput = z.infer<typeof UpdateAccountSchema>;

/** Generic REST error body (mirrors the tool ErrorEnvelope). */
export { ErrorEnvelope as ApiErrorDto } from './errors';
