/**
 * Typed client for `/api/v1/**`.
 *
 * Wire contract: `{ ok: true, data } | { ok: false, error: { code, message, field?, details? } }`.
 * - 401 / UNAUTHENTICATED raises a window event the shell turns into a sign-in prompt or a /login redirect.
 * - Writes carry an `Idempotency-Key` header (02 §3.2) so retries and outbox replays are safe.
 * - Queueable writes (meals, sets, measurements, hydration) fall back to the IndexedDB outbox when offline.
 *
 * Only *types* are imported from @cadence/contracts, so no schema runtime ships in the client bundle.
 */
import type {
  ActivityItemDto,
  CardioActivityDto,
  CardioActivityType,
  CardioOverviewDto as CardioOverviewBase,
  CardioPatchInput,
  CommandRequestDto,
  CommandResultDto,
  ExerciseSetDto,
  NutrientTotals,
  ErrorEnvelope,
  FoodDetailDto,
  GamificationSummaryDto,
  GoalDto,
  GoalKind,
  GoalOverviewDto,
  InboxItemDto,
  LoadMode,
  McpClientDto,
  MealEntryDto,
  MealReviseChange,
  MealSlot,
  ModelConnectionDto,
  ModelConnectionUpsertDto,
  NutritionDayDto,
  PrepState,
  ProgressOverviewDto as ProgressOverviewBase,
  RecipeDto,
  SetType,
  SettingsDto,
  TodayDashboardDto,
  ToolOutput,
  TrainingOverviewDto as TrainingOverviewBase,
  UndoRef,
  WorkoutSessionDto,
  WorkoutSessionPatchInput,
} from '@cadence/contracts';
import { idemKey } from './format';

export type {
  GamificationLevelDto,
  GamificationStreakSummaryDto,
  GamificationSummaryDto,
  GamificationXpBreakdownDto,
  MascotStateDto,
  MedalProgressDto,
  MonthlyChallengeDto,
  TideRingProgressDto,
  TideRingsSummaryDto,
} from '@cadence/contracts';
import { outbox, type OutboxEntry, type OutboxKind, type ReplayOutcome } from './outbox';

// ─────────────────────────────────────────────────────────────── derived wire types

type Success<T> = Exclude<T, ErrorEnvelope>;
export interface FoodHistoryMeta {
  use_count: number;
  last_logged_at: string;
  last_grams: number | null;
  typical_grams: number | null;
}
export type FoodSearchResult = Success<ToolOutput<'foods_search'>>['results'][number] & {
  history?: FoodHistoryMeta | null;
};
/** Full `GET /foods` body: hits plus Wave 2A match metadata (`matches[]` in hit order, overall `match_quality`, read-only `external_candidates`). */
export type FoodSearchResponseDto = Success<ToolOutput<'foods_search'>>;
export type FoodMatchQuality = NonNullable<FoodSearchResponseDto['match_quality']>;
export type FoodSearchMatchDto = NonNullable<FoodSearchResponseDto['matches']>[number];
export type ExternalFoodCandidateDto = NonNullable<FoodSearchResponseDto['external_candidates']>[number];
export type ExerciseSearchResult = Success<ToolOutput<'exercises_search'>>['results'][number];

/** App-level undo ref returned via `undo_all` for non-contract tools such as preference/hydration/metric restores. */
export type GenericUndoRef = { tool: string; args: Record<string, unknown> };

/** One-tap undo: a server ref, or a compensating action when one write produced several refs. */
export type UndoAction = UndoRef | GenericUndoRef | (() => Promise<void>) | null;

export interface LoggedSetResult {
  set_id: string;
  client_set_id: string | null;
  exercise_id: string;
  exercise_name: string;
  canonical_load_kg: string | null;
  effective_load_kg: string | null;
  bodyweight_ref_kg: number | null;
  e1rm_kg: number | null;
  e1rm_brzycki_kg?: number | null;
  pr_flags: ExerciseSetDto['pr_flags'];
}

export type TrainingOverviewDto = TrainingOverviewBase;
export interface BulkDeleteResult {
  deleted_ids: string[];
  count: number;
}

/** Optional server fields let older cardio overviews continue to render. */
export type CardioOverviewDto = CardioOverviewBase & {
  zone_totals_7d?: { zone: number; minutes: number }[];
  weekly_series?: { week_start: string; total_moving_s: number; total_distance_m: number | null; count: number; avg_pace_s_per_km: number | null }[];
};
export interface TdeeWindowDto {
  end_date: string;
  held: boolean;
  updated_kcal: number;
  candidate_kcal: number | null;
  reasons: string[];
}
export type ProgressOverviewDto = Omit<ProgressOverviewBase, 'weight' | 'tdee'> & {
  weight: ProgressOverviewBase['weight'] & { ewma?: { date: string; value: number }[] };
  tdee: (NonNullable<ProgressOverviewBase['tdee']> & { prior_kcal?: number; updates_applied?: number; windows?: TdeeWindowDto[] }) | null;
};

export interface CoachCardDto {
  kind: 'macro_gap' | 'tdee' | 'next_workout' | 'meal' | 'workout' | 'cardio' | 'weight' | 'revision' | 'help';
  title: string;
  lines: string[];
  data?: Record<string, unknown>;
}
export interface StagedItemDto {
  index: number;
  name: string;
  quantity: number;
  unit: string;
  prep: PrepState | null;
  slot: MealSlot;
  resolution: 'resolved' | 'ambiguous' | 'unresolved';
  food_id: string | null;
  food_name: string | null;
  grams: number | null;
  energy_kcal: number | null;
  protein_g: number | null;
  match_quality?: FoodMatchQuality;
  missing_brand_or_product?: boolean;
  substitute_reason?: string;
  candidates: { food_id: string; name: string; preparation_state: PrepState; match_quality?: Exclude<FoodMatchQuality, 'unresolved'>; substitute_reason?: string }[];
}
export type ServerCoachMode = 'quick_log' | 'nutritionist' | 'strength' | 'analyst' | 'meal_prep';
export type CommandResponse = CommandResultDto & {
  provider_mode?: 'byom' | 'offline';
  coach_mode?: ServerCoachMode;
  staged_items?: StagedItemDto[];
  coach_cards?: CoachCardDto[];
  undo_all?: GenericUndoRef[];
  reply?: string;
};
export type CommandInput = Partial<CommandRequestDto> & {
  text: string;
  coach_mode?: ServerCoachMode;
  bulk_stage_only?: boolean;
  history?: { role: 'user' | 'assistant'; content: string }[];
};

export type { OutboxEntry };

/** Public instance capabilities (`GET /auth/status`): what `/login` and `/setup` are allowed to offer. */
export interface AuthStatusDto {
  env: 'development' | 'staging' | 'production';
  mode: 'single_user' | 'multi_user';
  demo_login_enabled: boolean;
  google_auth_enabled: boolean;
  has_owner: boolean;
  registration_mode: 'initial_owner' | 'invite_only' | 'closed';
  setup_token_required: boolean;
}

export interface SessionUser {
  user_id: string;
  email: string | null;
  username?: string | null;
  display_name: string | null;
  role?: string;
  timezone?: string;
  is_demo?: boolean;
}

export interface MealItemInput {
  food_id?: string;
  recipe_id?: string;
  text?: string;
  quantity: number;
  unit: string;
  preparation_state?: PrepState;
}

export interface MealInput {
  logged_date: string;
  meal_slot: MealSlot;
  title?: string;
  items: MealItemInput[];
}

export interface SetInput {
  client_set_id: string;
  /** Exactly one of `exercise_id` / `exercise` (a name the server resolves). */
  exercise_id?: string;
  exercise?: string;
  /** The exercise variant performed (e.g. Weighted Pull-Up), when picked from the plan. */
  variant_id?: string | null;
  set_type?: SetType;
  load_mode?: LoadMode;
  load?: { value: number; unit: 'kg' | 'lb' };
  reps?: number;
  rir?: number;
  duration_s?: number;
  notes?: string;
}

export interface SetsLoggedDto {
  session?: WorkoutSessionDto;
  sets?: LoggedSetResult[];
  prs?: { exercise_name: string; flags: string[]; e1rm_kg: number | null }[];
  undo?: UndoRef | null;
}

export interface WorkoutStartedDto {
  session: WorkoutSessionDto;
  undo?: UndoRef | null;
}

export interface WorkoutFinishedDto {
  session: WorkoutSessionDto;
  next_planned: TrainingOverviewBase['next_planned'];
  advanced: boolean;
  undo: UndoRef | null;
}

export interface WorkoutAdherenceMovementDto {
  index: number;
  optional: boolean;
  is_deload: boolean;
  prescribed_sets: number;
  completed_sets: number;
  compliant_sets: number;
  per_side?: {
    left: { completed: number; compliant: number };
    right: { completed: number; compliant: number };
  };
  status: 'met' | 'incomplete' | 'off_target' | 'unresolved';
}

export interface WorkoutAdherenceDto {
  movements: WorkoutAdherenceMovementDto[];
  required_prescribed_sets: number;
  required_compliant_sets: number;
  adherence_fraction: number | null;
  extra_working_set_indexes: number[];
}

export type WorkoutSessionViewDto = WorkoutSessionDto & {
  adherence?: WorkoutAdherenceDto | null;
};

export type WorkoutStartInput = (
  | { next_planned: true }
  | { template_day_id: string }
  | { ad_hoc_title: string }
  /** Clone a past session's sets as a plan, optionally adding load to every weighted set. */
  | { clone_session_id: string; overload_kg?: number }
) & {
  /** Backdate the session start (ISO instant); the server defaults to now. */
  started_at?: string;
};

export interface MealWriteDto {
  entry: MealEntryDto;
  revision_number: number;
  day_totals?: NutrientTotals;
  undo?: UndoRef | null;
  warnings?: { code: string; message: string }[];
  assumptions?: string[];
}

export interface BulkMealsDto {
  entries: MealEntryDto[];
  undo: UndoAction;
  unresolved: {
    entry_index: number; text?: string; reason?: string;
    match_quality?: FoodMatchQuality; missing_brand_or_product?: boolean; substitute_reason?: string;
    candidates?: { food_id: string; name: string; preparation_state: PrepState; score?: number; match_quality?: Exclude<FoodMatchQuality, 'unresolved'>; substitute_reason?: string }[];
  }[];
  warnings: { code: string; message: string }[];
}

export interface CardioLoggedDto {
  activity: CardioActivityDto;
  undo?: UndoRef | null;
}

export interface GoalWriteDto {
  goal: GoalDto;
  status: 'active' | 'proposed';
  approve_url: string | null;
  safety_notes: string[];
  comparison: Record<string, unknown> | null;
}

export interface GoalValues {
  target_weight_kg?: number | null;
  target_rate_kg_per_week?: number | null;
  energy_kcal?: number | null;
  protein_g?: number | null;
  carbohydrate_g?: number | null;
  fat_g?: number | null;
  fiber_g?: number | null;
  sessions_per_week?: number | null;
}

export interface CardioInput {
  activity_type: CardioActivityType;
  started_at?: string;
  duration_s: number;
  distance?: { value: number; unit: 'm' | 'km' | 'mi' | 'yd' };
  avg_heart_rate?: number;
  max_heart_rate?: number;
  elevation_gain_m?: number;
  rpe?: number;
  notes?: string;
}

export interface MeasurementInput {
  metric: string;
  value: number;
  unit: string;
  measured_at?: string;
  /** Backfill convenience: the server stamps 07:00 local time on this date. */
  local_date?: string;
}

export interface MeasurementLoggedDto {
  measurement_id?: string;
  metric?: string;
  local_date?: string;
  plausibility?: 'ok' | 'unusual_jump' | string;
  undo?: UndoRef | null;
}

export interface HydrationEntry {
  id: string;
  amount_ml: number;
  logged_at: string;
  kind?: string | null;
}

export interface HydrationDay {
  date: string;
  total_ml: number;
  target_ml: number | null;
  sodium_mg: number | null;
  potassium_mg: number | null;
  magnesium_mg: number | null;
  entries: HydrationEntry[];
}

/** One day of water exactly as `GET|POST /hydration` answers it. */
export interface HydrationDayDto {
  date: string;
  total_ml: number;
  target_ml: number;
  entries: Array<{ id: string; ml: number; at: string }>;
}

/** `POST /hydration`: add a delta, set the day's total outright, and/or change the daily target. */
export interface HydrationUpdateInput {
  date?: string;
  add_ml?: number;
  set_total_ml?: number;
  target_ml?: number;
}

/**
 * Custom food. Two accepted shapes: the original per-100 g form (`per_100g` + `serving.gram_weight`), or the
 * basis form (`basis` + `nutrients` + `serving.grams`) used by quick estimates, where the server scales a
 * per-serving entry to 100 g. In both, `null` = unknown — never coerced to 0.
 */
export interface CustomFoodInput {
  name: string;
  /** `null` clears it on an update. */
  brand?: string | null;
  barcode_gtin?: string;
  barcode?: string | null;
  preparation_state: PrepState;
  /** null = unknown; never coerced to 0. */
  per_100g?: Record<string, number | null>;
  basis?: 'per_100g' | 'per_serving';
  /** Values on `basis`; null = unknown. */
  nutrients?: Record<string, number | null>;
  serving?: { label: string; gram_weight?: number; grams?: number; unit_key?: string };
  /** A guess rather than a label or lab value; stored as `verification: 'unverified'`. */
  is_estimated?: boolean;
  source_note?: string;
  /** Shortcut phrase saved with the food so the next log matches it at once. */
  alias?: string;
}

/** A saved shortcut phrase ("my coffee") pointing at a food or recipe, with an optional default weight. */
export interface FoodAliasDto {
  id: string;
  alias_text: string;
  food_id: string;
  food_name: string;
  food_kind: 'generic' | 'branded' | 'recipe' | 'user_custom';
  recipe_id: string | null;
  default_grams: number | null;
  default_preparation_state: PrepState | null;
  use_count: number;
  last_used_at: string | null;
}

export interface FoodAliasInput {
  alias: string;
  food_id: string;
  default_grams?: number | null;
  default_preparation_state?: PrepState | null;
}

export interface RecipeInput {
  name: string;
  description?: string;
  servings: number;
  yield_basis: 'measured_cooked_weight' | 'sum_of_ingredients' | 'servings_only';
  total_cooked_weight_g?: number;
  /** Shortcut phrase saved alongside, pointing at the recipe ("usual breakfast"). */
  alias?: string;
  /** A food, or another saved recipe's `food_id` (one level deep: a preset of recipes). */
  ingredients: { food_id: string; quantity: number; unit: string; preparation_state?: PrepState }[];
}

export interface GoalProposalInput {
  kind: GoalKind;
  effective_from?: string;
  changes: Record<string, number | string>;
  rationale: string;
}

// ─────────────────────────────────────────────────────────────── workout programs (templates)

export type ScheduleMode = 'rotating_cycle' | 'weekly_fixed' | 'unscheduled';
export type DriftPolicy = 'sequence_preserving' | 'calendar_locked' | 'catch_up_window';
export type ProgramCategory = 'hypertrophy' | 'strength' | 'glutes_lower' | 'home_dumbbell' | 'bootcamp';
export type ProgramLevel = 'beginner' | 'intermediate' | 'advanced';

/** One prescribed exercise on a program day: sets × (reps | reps_min–reps_max | duration) · RIR · rest. */
export interface PlannedExerciseDto {
  exercise_id?: string;
  exercise_slug?: string;
  exercise_name?: string;
  primary_muscles?: string[];
  variant_id?: string | null;
  /** Display name of the chosen variant ("Weighted Pull-Up"). */
  variant_name?: string | null;
  sets: number;
  reps?: number | null;
  reps_min?: number | null;
  reps_max?: number | null;
  duration_s?: number | null;
  target_rir?: number | null;
  rest_s?: number | null;
  superset_group?: string | null;
  notes?: string | null;
  load_mode?: LoadMode;
  /** Eccentric-pause-concentric-pause seconds, e.g. "3-1-1-0". */
  tempo?: string | null;
  /** Fallback exercises when the prescribed one is unavailable (max 5). */
  alternatives?: string[];
  /** Wave 2B flexibility: may be skipped without lowering adherence. */
  optional?: boolean;
  is_unilateral?: boolean;
  target_load?: { value: number; unit: 'kg' | 'lb' };
  progression_rule?: { type: 'double_progression' | 'linear_load' | 'rpe_cap' | 'manual'; notes?: string; increment?: { value: number; unit: 'kg' | 'lb' }; rpe_cap?: number };
  is_deload?: boolean;
  deload?: { set_fraction?: number; load_fraction?: number };
  /** Anatomy for a new custom lift created with the routine (name comes from `exercise_name`). */
  custom_exercise?: Record<string, unknown>;
  /** `preserve_unresolved` saves an unmatched name as typed instead of failing with candidates. */
  resolution_mode?: 'require_match' | 'preserve_unresolved';
  /** Read-back: how the saved exercise resolved against the catalogue. */
  resolution_status?: 'resolved' | 'custom' | 'unresolved';
  resolution_issue?: {
    reason: 'unknown_exercise' | 'ambiguous_exercise' | 'unknown_variant' | 'ambiguous_variant';
    candidates: { exercise_id: string; exercise_name: string; variant_id?: string; variant_name?: string }[];
  };
}

export interface WorkoutTemplateDayInput {
  name: string;
  focus?: string | null;
  day_offset?: number | null;
  estimated_duration_min?: number | null;
  planned_exercises: PlannedExerciseDto[];
  is_deload?: boolean;
  deload?: { set_fraction?: number; load_fraction?: number };
}

export interface WorkoutTemplateDayDto extends WorkoutTemplateDayInput {
  id: string;
  cycle_position: number;
  focus: string | null;
  day_offset: number | null;
  estimated_duration_min: number | null;
}

export interface WorkoutTemplateSummaryDto {
  id: string;
  name: string;
  description?: string | null;
  schedule_mode: ScheduleMode;
  cycle_length: number;
  cycle_span_days: number;
  drift_policy: DriftPolicy;
  catch_up_window_days?: number | null;
  anchor_date: string;
  next_cycle_position: number;
  cycle_number: number;
  is_active?: boolean;
  days: WorkoutTemplateDayDto[];
}

export interface ProgramPresetDto {
  id: string;
  name: string;
  tagline: string;
  description: string;
  category: ProgramCategory;
  goal: string;
  level: ProgramLevel;
  equipment: string[];
  days_per_week: number;
  cycle_span_days: number;
  schedule_mode: ScheduleMode;
  drift_policy: DriftPolicy;
  days: Array<{ name: string; focus: string; day_offset: number | null; estimated_duration_min: number; planned_exercises: PlannedExerciseDto[] }>;
}

/** `GET /templates`: the account's programs plus the starter library. */
export interface TemplatesListDto {
  active_id: string | null;
  templates: WorkoutTemplateSummaryDto[];
  presets: ProgramPresetDto[];
}

export interface TemplateInput {
  id?: string;
  name: string;
  description?: string | null;
  schedule_mode: ScheduleMode;
  cycle_span_days: number;
  drift_policy?: DriftPolicy;
  catch_up_window_days?: number | null;
  /** Make this the running program on save (the server defaults to `true`). */
  activate?: boolean;
  days: WorkoutTemplateDayInput[];
}

export interface TemplatePatch {
  name?: string;
  description?: string | null;
  schedule_mode?: ScheduleMode;
  cycle_span_days?: number;
  drift_policy?: DriftPolicy;
  catch_up_window_days?: number | null;
  is_active?: boolean;
  /** Manually move the cursor: skip or repeat a day. */
  advance?: 'next' | 'previous';
  /** Push the next scheduled workout later (keeps order) or re-anchor the schedule; never combined with `advance`. */
  defer?: { defer_days: number } | { anchor_date: string };
  set_next_cycle_position?: number;
  days?: WorkoutTemplateDayInput[];
}

export interface TemplateArchivedDto {
  archived: true;
  template_id: string;
}

/** `GET /workouts/previous-sets`: the most recent completed session's sets, per requested exercise id. */
export interface PreviousSetsDto {
  by_exercise: Record<
    string,
    {
      session_id: string;
      local_date: string;
      sets: Array<{ set_index: number; weight_kg: number | null; reps: number | null; rpe: number | null; set_type: string }>;
    }
  >;
}

/** `PATCH /workouts/:id/sets/:setId`. Omitted fields are left alone; `null` clears a value. */
export interface SetUpdateInput {
  /** In `load_unit` (kilograms when omitted). Send this or `weight_kg`, never both. */
  weight?: number | null;
  load_unit?: 'kg' | 'lb';
  weight_kg?: number | null;
  reps?: number | null;
  rpe?: number | null;
  set_type?: string;
  notes?: string | null;
  is_completed?: boolean;
}

export interface CustomExerciseInput {
  name: string;
  primary_muscle: string;
  equipment?: string | string[];
  movement_pattern?: string;
  load_mode?: string;
}

export interface ExerciseCreatedDto {
  exercise: { id: string; name: string; primary_muscle: string; load_mode?: string; equipment?: string | null };
}

export interface TemplateSavedDto {
  template: { id: string; name: string };
}

/** Default model connection per purpose, as `SettingsDto.model_defaults` reports it. */
export interface ModelDefaults {
  default_chat_connection_id: string | null;
  default_stt_connection_id: string | null;
  default_tts_connection_id: string | null;
  default_vision_connection_id: string | null;
}

/** Settings as the client reads them: the published DTO plus fields newer servers add. */
export type SettingsView = Omit<SettingsDto, 'profile' | 'model_defaults'> & {
  profile: SettingsDto['profile'] & { onboarding_completed_at?: string | null };
  model_defaults?: ModelDefaults;
  /** The connection photos are analysed with (`model_defaults.default_vision_connection_id`); null = none chosen. */
  defaultVisionConnectionId: string | null;
};

export interface SettingsPatch {
  display_name?: string | null;
  timezone?: string;
  profile?: Partial<SettingsDto['profile']> & { onboarding_completed_at?: string | null };
  /** Shorthand for `model_defaults.vision`. */
  defaultVisionConnectionId?: string | null;
  /** Default connection per purpose; `null` clears it. */
  model_defaults?: { chat?: string | null; stt?: string | null; tts?: string | null; vision?: string | null };
  /** Flattened "namespace.key" → value. */
  preferences?: Record<string, unknown>;
  ui?: {
    shell?: 'atelier' | 'chronicle';
    theme?: 'light' | 'dark' | 'system';
    units?: 'metric' | 'imperial';
    /** Celebration sounds (`ui.sound_effects`). */
    sound_effects?: boolean;
    /** Show the Tide mascot (`ui.mascot_enabled`). */
    mascot_enabled?: boolean;
  };
}

type RawSettings = Omit<SettingsView, 'defaultVisionConnectionId'> & { defaultVisionConnectionId?: string | null };

function toSettingsView(raw: RawSettings): SettingsView {
  return { ...raw, defaultVisionConnectionId: raw.model_defaults?.default_vision_connection_id ?? raw.defaultVisionConnectionId ?? null };
}

function toSettingsBody(patch: SettingsPatch): Record<string, unknown> {
  const { defaultVisionConnectionId, model_defaults, ...rest } = patch;
  if (defaultVisionConnectionId === undefined) return model_defaults ? { ...rest, model_defaults } : rest;
  return { ...rest, model_defaults: { ...model_defaults, vision: defaultVisionConnectionId } };
}

/** `PATCH /models/:id` — rename, make default for its purpose, or override a probed capability. */
export interface ModelConnectionPatch {
  display_name?: string;
  is_default?: boolean;
  capabilities_overrides?: { vision?: boolean | null; tools?: boolean | null; strictToolSchemas?: boolean | null; jsonMode?: boolean | null };
}

export type ExportKind = 'meals' | 'workouts' | 'body' | 'cardio';

export interface InviteDto {
  id: string;
  email: string;
  role: string;
  expires_at: string;
  consumed_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** Who created the invite (handle or email). Present only for owners. */
  invited_by?: string | null;
}

/** One account on this instance, as the owner sees it under Settings → Team & invites. */
export interface ManagedUserDto {
  id: string;
  username: string | null;
  email: string | null;
  display_name: string | null;
  role: 'owner' | 'admin' | 'member';
  status: 'active' | 'disabled' | 'pending_deletion';
  created_at: string;
  last_login_at: string | null;
}

/** The one-time response to creating an invite — the only moment the token is visible. */
export interface InviteCreatedDto {
  id: string;
  email: string;
  role: string;
  expires_at: string;
  invite_url: string;
}

export interface ProbeResultDto {
  compatibility_tier: ModelConnectionDto['compatibility_tier'];
  ok?: boolean;
  latency_ms?: number | null;
  message?: string | null;
  mode?: string | null;
  checks?: unknown;
  input_tokens?: number | null;
  output_tokens?: number | null;
  usd_micros?: number | null;
  cost_basis?: 'priced' | 'local_zero' | 'unknown' | null;
  capabilities?: Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────── calendar, consents, vision

export interface CalendarDayDto {
  date: string;
  kcal: number;
  meals: number;
  workouts: number;
  cardio: number;
  weighed_in: boolean;
}

/** One month of activity markers. `today` is the server's day for this user (timezone + day boundary applied). */
export interface CalendarMonthDto {
  month: string;
  today: string;
  days: CalendarDayDto[];
}

// ─────────────────────────────────────────────────────────────── streaks & consistency

export interface StreakDayDto {
  date: string;
  has_meal: boolean;
  has_workout: boolean;
  has_cardio: boolean;
  has_weigh_in: boolean;
  /** Anything at all was logged on this day. */
  active: boolean;
  kcal: number | null;
  protein_g: number | null;
}

export interface StreaksSummaryDto {
  logging_streak_days: number;
  longest_logging_streak_days: number;
  logged_today: boolean;
  /** A streak is running but nothing is logged today yet. */
  streak_at_risk: boolean;
  nutrition_streak_days: number;
  longest_nutrition_streak_days: number;
  protein_streak_days: number;
  training_weeks_streak: number;
  sessions_this_week: number;
  sessions_target: number | null;
  weigh_in_days_7d: number;
  active_days_30d: number;
  last_7_days: StreakDayDto[];
}

/** `GET /today`. `streaks` and `gamification` are optional so an older server still renders. */
export type TodayView = TodayDashboardDto & { streaks?: StreaksSummaryDto; gamification?: GamificationSummaryDto };
/** `GET /calendar`. `streaks` is optional so an older server still renders. */
export type CalendarView = CalendarMonthDto & { streaks?: StreaksSummaryDto };

export type ConsentType = 'external_ai_transmission' | 'remote_stt' | 'remote_vision' | 'tts';

export interface ConsentStatusDto {
  consent_type: ConsentType;
  decision: 'granted' | 'revoked' | 'none';
  subject_type: 'none' | 'model_connection' | 'mcp_oauth_client';
  subject_id: string | null;
  updated_at: string | null;
}

export interface ConsentUpdateInput {
  consent_type: ConsentType;
  decision: 'granted' | 'revoked';
  subject_type?: 'none' | 'model_connection';
  /** Required with `model_connection`, omitted otherwise. */
  subject_id?: string;
}

export type VisionKind = 'meal' | 'label' | 'scale' | 'workout';
export type VisionConfidence = 'high' | 'medium' | 'low';

export interface VisionMealItem {
  name: string;
  quantity: number;
  unit: string;
  estimated_grams: number | null;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g?: number | null;
  kcal_range?: [number, number] | null;
  confidence: VisionConfidence;
}

export interface VisionLabel {
  name?: string | null;
  brand?: string | null;
  serving_size?: string | null;
  serving_grams?: number | null;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g?: number | null;
  sodium_mg?: number | null;
  saturated_fat_g?: number | null;
  sugars_g?: number | null;
}

export interface VisionScale {
  weight: number;
  unit: 'kg' | 'lb';
  body_fat_pct?: number | null;
  measured_date?: string | null;
  confidence: VisionConfidence;
}

export interface VisionWorkout {
  title?: string | null;
  exercises: { name: string; sets: { reps?: number | null; weight?: number | null; unit?: string | null; rpe?: number | null }[] }[];
  notes?: string | null;
}

/** `POST /vision/analyze`: a model's reading of one photo. Every number in it is an estimate until the user confirms. */
export interface VisionAnalysisDto {
  kind: VisionKind;
  summary: string;
  confidence: VisionConfidence;
  caveats: string[];
  items?: VisionMealItem[];
  label?: VisionLabel;
  scale?: VisionScale;
  workout?: VisionWorkout;
  model_id: string;
}

/** A connection purpose as newer servers know it (`vision` joined `chat` / `stt` / `tts`). */
export type ModelPurpose = 'chat' | 'stt' | 'tts' | 'vision';
export type ModelConnection = Omit<ModelConnectionDto, 'purpose'> & { purpose: ModelPurpose };
export type ModelConnectionInput = Omit<ModelConnectionUpsertDto, 'purpose' | 'scope'> & {
  purpose: ModelPurpose;
  /** `instance` shares the connection with every account; only an owner or admin may create one. Default `user`. */
  scope?: 'user' | 'instance';
};

export interface PasswordChangeInput {
  /** Omitted only by accounts that have no password yet (e.g. Google sign-in). */
  current_password?: string;
  new_password: string;
}

export interface AccountUpdateInput {
  username?: string;
  email?: string;
  /** Required by the server when the email changes on a password account. */
  current_password?: string;
}

export interface TranscriptDto {
  text: string;
  confidence?: number | null;
  engine?: string | null;
  language?: string | null;
}

export interface Queued {
  queued: true;
  outbox_id: string;
}

export function isQueued(value: unknown): value is Queued {
  return typeof value === 'object' && value !== null && (value as { queued?: unknown }).queued === true;
}

// ─────────────────────────────────────────────────────────────── household profiles & voice calls

export interface HouseholdProfileDto {
  id: string;
  display_name: string | null;
  sex: 'male' | 'female' | 'unspecified';
  mascot_gender: 'auto' | 'boy' | 'girl';
  role: 'owner' | 'admin' | 'member';
  is_owner: boolean;
  /** The profile this browser session is acting as right now. */
  is_active: boolean;
  has_password: boolean;
}

export interface HouseholdProfilesDto {
  can_switch: boolean;
  active_user_id: string;
  owner_id: string | null;
  share_models: boolean;
  profiles: HouseholdProfileDto[];
}

export interface HouseholdProfileCreateInput {
  display_name: string;
  sex?: 'male' | 'female' | 'unspecified';
  mascot_gender?: 'auto' | 'boy' | 'girl';
  unit_system?: 'metric' | 'imperial';
}

export interface HouseholdProfilePatch {
  display_name?: string;
  sex?: 'male' | 'female' | 'unspecified';
  mascot_gender?: 'auto' | 'boy' | 'girl';
}

export interface HouseholdSwitchResult {
  user: SessionUser;
  active_user_id: string;
}

export type VoiceSupport = 'dedicated' | 'openai_reusable' | 'browser_only';

export interface VoiceCapabilitiesDto {
  has_chat: boolean;
  chat_provider_label: string | null;
  chat_model_id: string | null;
  chat_display_name: string | null;
  stt_support: VoiceSupport;
  tts_support: VoiceSupport;
  provider_note: string;
  consents: { remote_stt: boolean; tts: boolean };
  preferences: {
    call_enabled: boolean;
    tts_mode: 'off' | 'browser' | 'provider';
    auto_listen: boolean;
    voice_name: string;
    reuse_openai_audio: boolean;
  };
}

// ─────────────────────────────────────────────────────────────── errors

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly field: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, message: string, status: number, extra: { field?: string; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.field = extra.field;
    this.details = extra.details;
  }

  /** The request never reached the server. */
  get offline(): boolean {
    return this.code === 'NETWORK_OFFLINE';
  }
  get unauthenticated(): boolean {
    return this.status === 401 || this.code === 'UNAUTHENTICATED';
  }
  /** The route exists in the contract but this instance does not serve it (yet). */
  get unavailable(): boolean {
    return this.code === 'API_UNAVAILABLE';
  }
}

/** A 403 that one tap can clear: the user has not allowed this kind of remote AI transfer yet. */
export interface ConsentGate {
  consent_type: ConsentType;
  connection_id: string | null;
}

const CONSENT_TYPES: readonly ConsentType[] = ['external_ai_transmission', 'remote_stt', 'remote_vision', 'tts'];

/** Reads `CONSENT_REQUIRED` off a thrown error; `fallback` names the consent when the server omits `details`. */
export function consentGate(error: unknown, fallback?: ConsentType): ConsentGate | null {
  if (!(error instanceof ApiError) || error.code !== 'CONSENT_REQUIRED') return null;
  const raw = error.details?.consent_type;
  const type = CONSENT_TYPES.find((t) => t === raw) ?? fallback;
  if (!type) return null;
  const connection = error.details?.connection_id;
  return { consent_type: type, connection_id: typeof connection === 'string' && connection ? connection : null };
}

/** 422 `NO_VISION_MODEL`: no vision-capable connection exists yet — the fix lives in Settings → Models. */
export function isNoVisionModel(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NO_VISION_MODEL';
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.offline) return "You're offline. Nothing was sent.";
    if (error.unavailable) return 'This instance did not answer that request.';
    return error.message;
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}

export const UNAUTH_EVENT = 'cadence:unauthenticated';
export const DATA_EVENT = 'cadence:data-changed';

/** Tell every mounted `useApi` reader that server data changed. */
export function notifyDataChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DATA_EVENT));
}

// ─────────────────────────────────────────────────────────────── transport

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  query?: Query;
  body?: unknown;
  form?: FormData;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Auth probes must not trigger the global sign-in redirect. */
  silentAuth?: boolean;
}

const BASE = '/api/v1';

function buildUrl(path: string, query?: Query): string {
  if (!query) return BASE + path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return BASE + path + (qs ? `?${qs}` : '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function request<T>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (method !== 'GET') headers['Idempotency-Key'] = opts.idempotencyKey ?? idemKey();

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: opts.signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiError('NETWORK_OFFLINE', 'Network unreachable.', 0);
  }

  let payload: unknown = null;
  const isJson = (res.headers.get('content-type') ?? '').includes('json');
  if (isJson) {
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
  }

  const raiseUnauth = () => {
    if (!opts.silentAuth && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(UNAUTH_EVENT));
  };

  // `{ ok: true, data }` is the envelope; a body that is itself `{ ok: true, … }` is returned whole.
  if (isRecord(payload) && payload.ok === true) return ('data' in payload ? payload.data : payload) as T;

  if (isRecord(payload) && isRecord(payload.error)) {
    const e = payload.error;
    const code = typeof e.code === 'string' ? e.code : 'INTERNAL';
    const err = new ApiError(code, typeof e.message === 'string' ? e.message : 'Request failed.', res.status, {
      field: typeof e.field === 'string' ? e.field : undefined,
      details: isRecord(e.details) ? e.details : undefined,
    });
    if (err.unauthenticated) raiseUnauth();
    throw err;
  }

  if (res.status === 401) {
    raiseUnauth();
    throw new ApiError('UNAUTHENTICATED', 'Sign in to continue.', 401);
  }
  if (!isJson || !res.ok) {
    throw new ApiError(
      res.status === 404 || !isJson ? 'API_UNAVAILABLE' : 'INTERNAL',
      res.status === 404 ? `No handler for ${method} ${BASE}${path}.` : `Unexpected ${res.status} from the server.`,
      res.status,
    );
  }
  // Tolerate a bare JSON body (no envelope) from a 2xx response.
  return payload as T;
}

/** Binary responses (e.g. TTS audio). Non-OK answers are parsed through `request`'s JSON error envelope → `ApiError`. */
async function requestBlob(method: Method, path: string, opts: RequestOptions = {}): Promise<Blob> {
  const headers: Record<string, string> = { Accept: 'audio/*, application/json' };
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (method !== 'GET') headers['Idempotency-Key'] = opts.idempotencyKey ?? idemKey();
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), { method, headers, body, credentials: 'same-origin', cache: 'no-store', signal: opts.signal });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiError('NETWORK_OFFLINE', 'Network unreachable.', 0);
  }
  const type = res.headers.get('content-type') ?? '';
  if (res.ok && !type.includes('json')) return res.blob();
  let payload: unknown = null;
  try {
    payload = type.includes('json') ? await res.json() : null;
  } catch {
    payload = null;
  }
  if (isRecord(payload) && isRecord(payload.error)) {
    const e = payload.error;
    const err = new ApiError(typeof e.code === 'string' ? e.code : 'INTERNAL', typeof e.message === 'string' ? e.message : 'Request failed.', res.status, {
      field: typeof e.field === 'string' ? e.field : undefined,
      details: isRecord(e.details) ? e.details : undefined,
    });
    if (err.unauthenticated && !opts.silentAuth && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(UNAUTH_EVENT));
    throw err;
  }
  if (res.status === 401) {
    if (!opts.silentAuth && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(UNAUTH_EVENT));
    throw new ApiError('UNAUTHENTICATED', 'Sign in to continue.', 401);
  }
  throw new ApiError(res.status === 404 ? 'API_UNAVAILABLE' : 'INTERNAL', `Unexpected ${res.status} from the server.`, res.status);
}

/** Normalises list endpoints that may answer `[...]` or `{ items | results | <key>: [...] }`. */
function asList<T>(data: unknown, ...keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (isRecord(data)) {
    for (const key of [...keys, 'items', 'results', 'data']) {
      const value = data[key];
      if (Array.isArray(value)) return value as T[];
    }
  }
  return [];
}

/** `GET /templates` should answer `{ active_id, templates, presets }`; tolerate a bare list or missing keys. */
function normaliseTemplatesList(data: unknown): TemplatesListDto {
  const templates = asList<WorkoutTemplateSummaryDto>(data, 'templates').filter((t) => isRecord(t) && typeof t.id === 'string');
  const presets = isRecord(data) ? asList<ProgramPresetDto>(data.presets, 'presets').filter((p) => isRecord(p) && typeof p.id === 'string') : [];
  const rawActive = isRecord(data) ? data.active_id : undefined;
  const active_id = typeof rawActive === 'string' ? rawActive : (templates.find((t) => t.is_active)?.id ?? null);
  return {
    active_id,
    templates: templates.map((t) => ({ ...t, days: Array.isArray(t.days) ? t.days : [], is_active: t.is_active ?? t.id === active_id })),
    presets: presets.map((p) => ({ ...p, equipment: Array.isArray(p.equipment) ? p.equipment : [], days: Array.isArray(p.days) ? p.days : [] })),
  };
}

async function queueable<T>(
  kind: OutboxKind,
  label: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
): Promise<T | Queued> {
  const idempotencyKey = idemKey();
  try {
    return await request<T>(method, path, { body, idempotencyKey });
  } catch (error) {
    if (error instanceof ApiError && error.offline) {
      const entry = await outbox.enqueue({ method, path, body, idempotency_key: idempotencyKey, kind, label });
      return { queued: true, outbox_id: entry.id };
    }
    throw error;
  }
}

/** Replays one buffered mutation with its original idempotency key. */
export async function sendOutboxEntry(entry: OutboxEntry): Promise<ReplayOutcome> {
  try {
    await request<unknown>(entry.method, entry.path, { body: entry.body, idempotencyKey: entry.idempotency_key, silentAuth: true });
    return { kind: 'ok' };
  } catch (error) {
    if (error instanceof ApiError && (error.offline || error.status >= 500 || error.status === 429 || error.unauthenticated)) {
      return { kind: 'offline' };
    }
    return { kind: 'rejected', message: errorMessage(error) };
  }
}

function normaliseHydration(data: unknown, date: string): HydrationDay {
  const rec = isRecord(data) ? data : {};
  const entries = asList<Record<string, unknown>>(data, 'entries', 'logs').map((e, i) => ({
    id: typeof e.id === 'string' ? e.id : `h${i}`,
    amount_ml: typeof e.amount_ml === 'number' ? e.amount_ml : typeof e.ml === 'number' ? e.ml : typeof e.volume_ml === 'number' ? e.volume_ml : 0,
    logged_at: typeof e.logged_at === 'string' ? e.logged_at : typeof e.at === 'string' ? e.at : '',
    kind: typeof e.kind === 'string' ? e.kind : null,
  }));
  const total =
    typeof rec.total_ml === 'number' ? rec.total_ml : entries.reduce((sum, e) => sum + e.amount_ml, 0);
  const target = typeof rec.target_ml === 'number' ? rec.target_ml : null;
  const mg = (key: string) => (typeof rec[key] === 'number' ? (rec[key] as number) : null);
  return {
    date: typeof rec.date === 'string' ? rec.date : date,
    total_ml: total,
    target_ml: target,
    sodium_mg: mg('sodium_mg'),
    potassium_mg: mg('potassium_mg'),
    magnesium_mg: mg('magnesium_mg'),
    entries,
  };
}

/** The fallback daily target when a server omits one (the same reference the gauge draws against). */
const HYDRATION_TARGET_ML = 2500;

function toHydrationDto(data: unknown, date: string): HydrationDayDto {
  const day = normaliseHydration(data, date);
  return {
    date: day.date,
    total_ml: day.total_ml,
    target_ml: day.target_ml ?? HYDRATION_TARGET_ML,
    entries: day.entries.map((e) => ({ id: e.id, ml: e.amount_ml, at: e.logged_at })),
  };
}

/** A bulk write returns one undo ref per entry; fold them into a single one-tap action. */
function combineUndo(value: unknown): UndoAction {
  const refs = (Array.isArray(value) ? value : value ? [value] : []).filter(
    (r): r is UndoRef => isRecord(r) && typeof r.tool === 'string' && isRecord(r.args),
  );
  if (refs.length === 0) return null;
  if (refs.length === 1) return refs[0] ?? null;
  return async () => {
    for (const ref of [...refs].reverse()) await request<unknown>('POST', '/undo', { body: { tool: ref.tool, args: ref.args } });
  };
}

function normaliseBulk(data: unknown): BulkMealsDto {
  const rec = isRecord(data) ? data : {};
  return {
    entries: asList<MealEntryDto>(data, 'entries'),
    undo: combineUndo(rec.undo),
    unresolved: Array.isArray(rec.unresolved) ? (rec.unresolved as BulkMealsDto['unresolved']) : [],
    warnings: Array.isArray(rec.warnings) ? (rec.warnings as BulkMealsDto['warnings']) : [],
  };
}

// ─────────────────────────────────────────────────────────────── typed surface

export const api = {
  auth: {
    me: (silent = false) => request<SessionUser>('GET', '/auth/me', { silentAuth: silent }),
    /** Public: environment, demo/Google availability and the registration mode. */
    status: (signal?: AbortSignal) => request<AuthStatusDto>('GET', '/auth/status', { signal, silentAuth: true }),
    /** `identifier` is an email address or a username. */
    login: (identifier: string, password: string) =>
      request<SessionUser>('POST', '/auth/login', { body: { identifier, password }, silentAuth: true }),
    demo: () => request<SessionUser>('POST', '/auth/demo', { body: {}, silentAuth: true }),
    register: (input: { email: string; password: string; username?: string; display_name?: string; setup_token?: string; invite_token?: string; timezone?: string }) =>
      request<SessionUser>('POST', '/auth/register', { body: input, silentAuth: true }),
    /** `everywhere` bumps the session epoch, ending every browser and installed-app session for this account. */
    logout: (opts: { everywhere?: boolean } = {}) =>
      request<unknown>('POST', '/auth/logout', { body: opts.everywhere ? { everywhere: true } : {}, silentAuth: true }),
    invites: {
      list: async (signal?: AbortSignal) => asList<InviteDto>(await request<unknown>('GET', '/auth/invites', { signal }), 'invites'),
      create: (input: { email: string; role: 'admin' | 'member' }) => request<InviteCreatedDto>('POST', '/auth/invites', { body: input }),
      revoke: (id: string) => request<unknown>('DELETE', `/auth/invites/${id}`),
    },
    /** Self-service: change the signed-in account's password. */
    changePassword: (input: PasswordChangeInput) => request<unknown>('POST', '/auth/password', { body: input }),
    /** Self-service: change the signed-in account's username and/or email. */
    updateAccount: (input: AccountUpdateInput) => request<unknown>('PATCH', '/auth/account', { body: input }),
    /** Owner-only member management. */
    users: {
      list: async (signal?: AbortSignal) => asList<ManagedUserDto>(await request<unknown>('GET', '/auth/users', { signal }), 'users'),
      setStatus: (id: string, status: 'active' | 'disabled') => request<ManagedUserDto>('PATCH', `/auth/users/${id}`, { body: { status } }),
    },
  },

  today: (date: string, signal?: AbortSignal) => request<TodayView>('GET', '/today', { query: { date }, signal }),

  /** `GET /gamification` — level/XP, Tide mascot, daily rings, monthly challenges and medals (derived on read). */
  gamification: {
    get: (signal?: AbortSignal) => request<GamificationSummaryDto>('GET', '/gamification', { signal }),
  },

  calendar: {
    /** `month` is `YYYY-MM`; omitted, the server answers for the month containing its `today`. */
    month: (month?: string, signal?: AbortSignal) => request<CalendarView>('GET', '/calendar', { query: { month }, signal }),
  },

  consents: {
    list: async (signal?: AbortSignal) => asList<ConsentStatusDto>(await request<unknown>('GET', '/consents', { signal }), 'consents'),
    /** Records a decision; resolves to the refreshed list when the server returns one. */
    update: async (input: ConsentUpdateInput): Promise<ConsentStatusDto[] | null> => {
      const res = await request<unknown>('POST', '/consents', { body: input });
      if (Array.isArray(res)) return res as ConsentStatusDto[];
      if (res && typeof res === 'object' && Array.isArray((res as { consents?: unknown }).consents)) return (res as { consents: ConsentStatusDto[] }).consents;
      return null;
    },
  },

  vision: {
    /** Send an image prepared with `prepareVisionImage` (JPEG, metadata stripped). `auto` lets the model classify it. */
    analyze: (file: File, kind: VisionKind | 'auto' = 'auto', note?: string, signal?: AbortSignal) => {
      const form = new FormData();
      form.append('image', file, file.name || 'photo.jpg');
      form.append('kind', kind);
      if (note && note.trim()) form.append('note', note.trim().slice(0, 500));
      return request<VisionAnalysisDto>('POST', '/vision/analyze', { form, signal });
    },
  },

  nutrition: {
    day: (date: string, signal?: AbortSignal) => request<NutritionDayDto>('GET', '/nutrition', { query: { date }, signal }),
    setDay: (date: string, logging_completeness: 'complete' | 'partial' | 'skipped') =>
      request<unknown>('PATCH', '/nutrition/day', { body: { date, logging_completeness } }),
  },

  meals: {
    create: (meal: MealInput) => queueable<MealWriteDto>('meal', mealLabel(meal), 'POST', '/meals', meal),
    bulk: async (meals: MealInput[]) => normaliseBulk(await request<unknown>('POST', '/meals/bulk', { body: { meals } })),
    revise: (id: string, expected_revision: number, changes: MealReviseChange[]) =>
      request<MealWriteDto>('PATCH', `/meals/${id}`, { body: { expected_revision, changes } }),
    remove: (id: string, expected_revision: number) =>
      request<{ undo?: UndoRef | null }>('DELETE', `/meals/${id}`, { query: { expected_revision } }),
    undo: (id: string, revision_number: number) =>
      request<unknown>('POST', `/meals/${id}/undo`, { body: { revision_number } }),
  },

  foods: {
    search: async (
      params: { query?: string; barcode?: string; preparation_state?: PrepState; limit?: number; meal_slot?: MealSlot; sources?: readonly ('user' | 'usda' | 'open_food_facts')[]; include_external?: boolean },
      signal?: AbortSignal,
    ) => {
      const { sources, ...rest } = params;
      return asList<FoodSearchResult>(await request<unknown>('GET', '/foods', { query: { ...rest, ...(sources?.length ? { sources: sources.join(',') } : {}) }, signal }));
    },
    /** Same search with match metadata (`matches`, `match_quality`, `external_candidates`, `warnings`). */
    searchDetailed: async (
      params: { query?: string; barcode?: string; preparation_state?: PrepState; limit?: number; meal_slot?: MealSlot; sources?: readonly ('user' | 'usda' | 'open_food_facts')[]; include_external?: boolean },
      signal?: AbortSignal,
    ): Promise<FoodSearchResponseDto & { results: FoodSearchResult[]; offline?: boolean }> => {
      const { sources, ...rest } = params;
      const data = await request<unknown>('GET', '/foods', { query: { ...rest, ...(sources?.length ? { sources: sources.join(',') } : {}) }, signal });
      const rec = isRecord(data) ? data : {};
      return { ...(rec as Partial<FoodSearchResponseDto>), results: asList<FoodSearchResult>(data), warnings: Array.isArray(rec.warnings) ? rec.warnings as FoodSearchResponseDto['warnings'] : [] };
    },
    /** Foods this user logged most recently (and matching meal slot when provided). */
    recent: async (limit = 20, signal?: AbortSignal, opts?: { meal_slot?: MealSlot }) =>
      asList<FoodSearchResult>(await request<unknown>('GET', '/foods/recent', { query: { limit, ...(opts?.meal_slot ? { meal_slot: opts.meal_slot } : {}) }, signal })),
    /** Persist an external USDA FDC or Open Food Facts suggestion when the user explicitly selects it. */
    importExternal: (input: { source: 'usda' | 'open_food_facts'; external_id: string }) =>
      request<FoodDetailDto>('POST', '/foods/import', { body: input }),
    /** This user's own custom and estimated foods (not archived). */
    listCustom: async (signal?: AbortSignal) => asList<FoodSearchResult>(await request<unknown>('GET', '/foods/custom', { signal }), 'foods'),
    get: (id: string) => request<FoodDetailDto>('GET', `/foods/${encodeURIComponent(id)}`),
    create: (food: CustomFoodInput) => request<FoodDetailDto>('POST', '/foods', { body: food }),
    /** Edit one of this user's custom foods. */
    update: (id: string, patch: Partial<CustomFoodInput>) => request<FoodDetailDto>('PATCH', `/foods/${encodeURIComponent(id)}`, { body: patch }),
    /** Soft-archive one of this user's custom foods; logged meals keep their values. */
    archive: (id: string) => request<{ archived: true; food_id: string }>('DELETE', `/foods/${encodeURIComponent(id)}`),
    aliases: {
      list: async (signal?: AbortSignal) => asList<FoodAliasDto>(await request<unknown>('GET', '/foods/aliases', { signal }), 'aliases'),
      upsert: (input: FoodAliasInput) => request<{ alias: FoodAliasDto }>('POST', '/foods/aliases', { body: input }),
      remove: (id: string) => request<{ deleted: boolean; id: string }>('DELETE', `/foods/aliases/${encodeURIComponent(id)}`),
    },
  },

  recipes: {
    list: async (signal?: AbortSignal) => asList<RecipeDto>(await request<unknown>('GET', '/recipes', { signal }), 'recipes'),
    create: (recipe: RecipeInput) => request<RecipeDto>('POST', '/recipes', { body: recipe }),
    update: (id: string, recipe: Partial<RecipeInput>) => request<RecipeDto>('PATCH', `/recipes/${id}`, { body: recipe }),
    remove: (id: string) => request<unknown>('DELETE', `/recipes/${id}`),
  },

  hydration: {
    get: async (date: string, signal?: AbortSignal) =>
      normaliseHydration(await request<unknown>('GET', '/hydration', { query: { date }, signal }), date),
    add: (date: string, amount_ml: number, kind: 'water' | 'electrolyte' = 'water') =>
      queueable<unknown>('hydration', `${kind === 'electrolyte' ? 'Electrolytes' : 'Water'} +${amount_ml} ml`, 'POST', '/hydration', {
        date,
        add_ml: amount_ml,
        ...(kind === 'electrolyte' ? { kind } : {}),
      }),
    /**
     * Add water, set the day's total, or change the target. Only a plain `+N ml` queues offline: an absolute
     * total or a new target is only correct against the live day, so those fail instead of replaying later.
     */
    update: async (input: HydrationUpdateInput): Promise<HydrationDayDto | Queued> => {
      const addOnly = input.add_ml !== undefined && input.add_ml > 0 && input.set_total_ml === undefined && input.target_ml === undefined;
      const res = addOnly
        ? await queueable<unknown>('hydration', `Water +${input.add_ml} ml`, 'POST', '/hydration', input)
        : await request<unknown>('POST', '/hydration', { body: input });
      return isQueued(res) ? res : toHydrationDto(res, input.date ?? '');
    },
  },

  goals: {
    overview: (signal?: AbortSignal) => request<GoalOverviewDto>('GET', '/goals', { signal }),
    propose: (input: GoalProposalInput) => request<GoalWriteDto>('POST', '/goals', { body: input }),
    /** Activates immediately (the user's own edit); the server enforces the energy floor with 422. */
    activate: (input: GoalValues & { kind: GoalKind; rationale?: string }) => request<GoalWriteDto>('POST', '/goals', { body: { ...input, mode: 'activate' } }),
    decide: (id: string, decision: 'accept' | 'reject') => request<unknown>('POST', `/goals/${id}/decide`, { body: { decision } }),
  },

  training: {
    overview: (signal?: AbortSignal) => request<TrainingOverviewDto>('GET', '/training', { signal }),
  },

  exercises: {
    search: async (query: string, signal?: AbortSignal) =>
      asList<ExerciseSearchResult>(await request<unknown>('GET', '/exercises', { query: { query, limit: 25 }, signal }), 'exercises'),
    /** A custom exercise owned by this account. */
    create: (body: CustomExerciseInput) => request<ExerciseCreatedDto>('POST', '/exercises', { body }),
    archive: (id: string) => request<{ exercise_id: string; archived: true }>('DELETE', `/exercises/${encodeURIComponent(id)}`),
  },

  workouts: {
    start: (input: WorkoutStartInput) => request<WorkoutStartedDto>('POST', '/workouts', { body: input }),
    get: (id: string, signal?: AbortSignal) => request<WorkoutSessionViewDto>('GET', `/workouts/${id}`, { signal }),
    update: (id: string, body: WorkoutSessionPatchInput) => request<WorkoutSessionDto>('PATCH', `/workouts/${encodeURIComponent(id)}`, { body }),
    remove: (id: string) => request<BulkDeleteResult>('DELETE', `/workouts/${encodeURIComponent(id)}`),
    bulkRemove: (sessionIds: readonly string[]) => request<BulkDeleteResult>('DELETE', '/workouts', { body: { session_ids: sessionIds } }),
    addSets: (id: string, sets: SetInput[]) =>
      queueable<SetsLoggedDto>('sets', `${sets.length} set${sets.length === 1 ? '' : 's'}`, 'POST', `/workouts/${id}/sets`, { sets }),
    removeSet: (id: string, setId: string) => request<WorkoutSessionDto>('DELETE', `/workouts/${id}/sets/${setId}`),
    /** What was done last time, per exercise: the ghost numbers beside a new set. Unknown ids are simply absent. */
    previousSets: async (exerciseIds: string[], signal?: AbortSignal): Promise<PreviousSetsDto> => {
      const ids = [...new Set(exerciseIds.filter(Boolean))];
      if (ids.length === 0) return { by_exercise: {} };
      const res = await request<Partial<PreviousSetsDto> | null>('GET', '/workouts/previous-sets', { query: { exercise_ids: ids.join(',') }, signal });
      return { by_exercise: res?.by_exercise ?? {} };
    },
    updateSet: (workoutId: string, setId: string, body: SetUpdateInput) =>
      request<WorkoutSessionDto>('PATCH', `/workouts/${encodeURIComponent(workoutId)}/sets/${encodeURIComponent(setId)}`, { body }),
    /** Answers with the session as it stands after the set is gone. */
    deleteSet: (workoutId: string, setId: string) =>
      request<WorkoutSessionDto>('DELETE', `/workouts/${encodeURIComponent(workoutId)}/sets/${encodeURIComponent(setId)}`),
    saveAsTemplate: (workoutId: string, body: { name: string; description?: string }) =>
      request<TemplateSavedDto>('POST', `/workouts/${encodeURIComponent(workoutId)}/save-template`, { body }),
    finish: (id: string, input: { action?: 'finish' | 'abandon' | 'reopen'; session_rpe?: number; notes?: string } = {}) =>
      request<WorkoutFinishedDto>('POST', `/workouts/${id}/finish`, { body: { action: 'finish', ...input } }),
  },

  templates: {
    list: async (signal?: AbortSignal): Promise<TemplatesListDto> => normaliseTemplatesList(await request<unknown>('GET', '/templates', { signal })),
    get: (id: string, signal?: AbortSignal) => request<WorkoutTemplateSummaryDto>('GET', `/templates/${encodeURIComponent(id)}`, { signal }),
    create: (input: TemplateInput) => request<WorkoutTemplateSummaryDto>('POST', '/templates', { body: input }),
    /** Copies a starter program into this account; `activate` makes it the running program. */
    installPreset: (preset_id: string, opts: { name?: string; activate?: boolean } = {}) =>
      request<WorkoutTemplateSummaryDto>('POST', '/templates', { body: { preset_id, ...opts } }),
    update: (id: string, patch: TemplatePatch) => request<WorkoutTemplateSummaryDto>('PATCH', `/templates/${encodeURIComponent(id)}`, { body: patch }),
    /** Soft-archives: the program leaves the list; logged sessions keep their history. */
    archive: (id: string) => request<TemplateArchivedDto>('DELETE', `/templates/${encodeURIComponent(id)}`),
  },

  cardio: {
    overview: (params: { from?: string; to?: string; limit?: number } = {}, signal?: AbortSignal) =>
      request<CardioOverviewDto>('GET', '/cardio', { query: params, signal }),
    log: (input: CardioInput) => request<CardioLoggedDto>('POST', '/cardio', { body: input }),
    update: (id: string, body: CardioPatchInput) => request<CardioActivityDto>('PATCH', `/cardio/${encodeURIComponent(id)}`, { body }),
    bulkRemove: (ids: readonly string[]) => request<BulkDeleteResult>('DELETE', '/cardio', { body: { ids } }),
    remove: (id: string) => request<unknown>('DELETE', `/cardio/${id}`),
  },

  progress: {
    overview: (days: number, signal?: AbortSignal) => request<ProgressOverviewDto>('GET', '/progress', { query: { days }, signal }),
  },

  body: {
    log: (input: MeasurementInput) =>
      queueable<MeasurementLoggedDto>(
        'measurement',
        `${input.metric.replace(/_/g, ' ')} ${input.value} ${input.unit}`,
        'POST',
        '/body/measurements',
        input,
      ),
    void: (measurement_id: string, reason = 'Removed by user') =>
      request<unknown>('DELETE', '/body/measurements', { query: { measurement_id, reason } }),
    /** Remove one measurement by id (`DELETE /body/measurements/:id`). */
    remove: (id: string) => request<{ undo?: UndoRef | null } | null>('DELETE', `/body/measurements/${encodeURIComponent(id)}`),
  },

  command: {
    send: (input: CommandInput) => request<CommandResponse>('POST', '/command', { body: input }),
    confirm: (tool_invocation_id: string, decision: 'approve' | 'reject', run_id?: string | null) =>
      request<CommandResponse>('POST', '/command/confirm', {
        body: { tool_invocation_id, decision, ...(run_id ? { run_id } : {}) },
      }),
  },

  voice: {
    transcribe: (audio: Blob, filename: string, durationS?: number) => {
      const form = new FormData();
      form.append('audio', audio, filename);
      if (durationS !== undefined && durationS > 0) form.append('duration_s', String(Math.round(durationS)));
      return request<TranscriptDto>('POST', '/voice/transcribe', { form });
    },
    /** What live voice calls can use for this account (STT / TTS support, consents, `voice.*` preferences). */
    capabilities: (signal?: AbortSignal) => request<VoiceCapabilitiesDto>('GET', '/voice/capabilities', { signal }),
    /**
     * Provider text-to-speech → audio `Blob`. Errors arrive as JSON and are thrown as `ApiError`, so
     * `consentGate(err, 'tts')` and `err.code === 'TTS_DISABLED'` work like any other call.
     */
    speak: (text: string, voice?: string, signal?: AbortSignal) => requestBlob('POST', '/voice/speak', { body: voice ? { text, voice } : { text }, signal }),
  },

  /** Linked household profiles (one owner session, isolated per-profile data). */
  profiles: {
    list: (signal?: AbortSignal) => request<HouseholdProfilesDto>('GET', '/auth/profiles', { signal }),
    create: (body: HouseholdProfileCreateInput) => request<HouseholdProfileDto>('POST', '/auth/profiles', { body }),
    /** Re-issues the session cookie for `userId`; every cached reader should refetch afterwards. */
    switch: async (userId: string) => {
      const res = await request<HouseholdSwitchResult>('POST', '/auth/profiles/switch', { body: { user_id: userId } });
      notifyDataChanged();
      return res;
    },
    update: (id: string, patch: HouseholdProfilePatch) => request<HouseholdProfileDto>('PATCH', `/auth/profiles/${encodeURIComponent(id)}`, { body: patch }),
    remove: (id: string) => request<{ id: string; removed: true }>('DELETE', `/auth/profiles/${encodeURIComponent(id)}`),
  },

  activity: {
    list: async (params: { channel?: string; limit?: number; before?: string } = {}, signal?: AbortSignal) =>
      asList<ActivityItemDto>(await request<unknown>('GET', '/activity', { query: params, signal }), 'activity'),
  },

  inbox: {
    list: async (signal?: AbortSignal) => asList<InboxItemDto>(await request<unknown>('GET', '/inbox', { signal }), 'inbox'),
    act: (id: string, action: 'accept' | 'snooze' | 'dismiss' | 'reject' | 'read') => request<unknown>('POST', `/inbox/${id}/act`, { body: { action } }),
  },

  undo: (ref: UndoRef | GenericUndoRef) => request<unknown>('POST', '/undo', { body: { tool: ref.tool, args: ref.args } }),

  settings: {
    get: async (signal?: AbortSignal) => toSettingsView(await request<RawSettings>('GET', '/settings', { signal })),
    patch: async (patch: SettingsPatch) => toSettingsView(await request<RawSettings>('PATCH', '/settings', { body: toSettingsBody(patch) })),
    /** Profile-only patch (`PATCH /settings/profile`), e.g. `{ onboarding_completed_at }`. */
    patchProfile: async (profile: NonNullable<SettingsPatch['profile']>) => toSettingsView(await request<RawSettings>('PATCH', '/settings/profile', { body: profile })),
  },

  /** Same-origin download links; the session cookie authenticates them. */
  exportUrl: {
    csv: (kind: ExportKind, range: { from?: string; to?: string } = {}) => buildUrl('/export/csv', { kind, ...range }),
    json: (range: { from?: string; to?: string } = {}) => buildUrl('/export/json', { download: 1, ...range }),
  },

  models: {
    list: async (signal?: AbortSignal) => asList<ModelConnection>(await request<unknown>('GET', '/models', { signal }), 'models', 'connections'),
    /** `scope: 'instance'` (owner or admin only) shares the connection with every account; `user` is the default and is not sent. */
    create: ({ scope, ...input }: ModelConnectionInput) =>
      request<ModelConnection>('POST', '/models', { body: scope === 'instance' ? { ...input, scope } : input }),
    update: (id: string, patch: ModelConnectionPatch) => request<ModelConnection>('PATCH', `/models/${id}`, { body: patch }),
    remove: (id: string) => request<unknown>('DELETE', '/models', { query: { id } }),
    probe: (id: string) => request<ProbeResultDto>('POST', `/models/${id}/probe`, { body: {} }),
  },

  mcp: {
    clients: async (signal?: AbortSignal) => asList<McpClientDto>(await request<unknown>('GET', '/mcp/clients', { signal }), 'clients'),
    revoke: (id: string) => request<unknown>('DELETE', '/mcp/clients', { query: { id } }),
  },
};

/** Runs a one-tap undo, whichever form the write handed back. */
export async function runUndo(action: UndoAction): Promise<void> {
  if (!action) return;
  if (typeof action === 'function') await action();
  else await api.undo(action);
}

function mealLabel(meal: MealInput): string {
  const names = meal.items.map((i) => i.text ?? 'item').slice(0, 2).join(', ');
  return `${meal.meal_slot} · ${names}${meal.items.length > 2 ? '…' : ''}`;
}

/** Manual "Sync now" + the automatic `online` replay both go through here. */
export function installOutbox(): () => void {
  return outbox.install(sendOutboxEntry);
}
