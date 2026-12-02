/**
 * Shared `$defs` (04 §5.1) expressed as zod v4 schemas.
 *
 * Every object is a `z.strictObject` so the generated JSON Schema 2020-12 carries
 * `additionalProperties: false` (strict tool-use compatibility, 04 §5.0).
 */
import { z } from 'zod/v4';

export const TOOL_CATALOG_VERSION = '1.0.0';

export const Uuid = z.uuid();
export const LocalDate = z.iso.date().describe('User-local calendar date (YYYY-MM-DD).');
export const Instant = z.iso.datetime({ offset: true });
export const IdempotencyKey = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
export const ConfirmToken = z.string().regex(/^cf_[A-Za-z0-9_-]{32,64}$/);
export const PreviewToken = z.string().regex(/^pv_[A-Za-z0-9_-]{32,64}$/);

export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other'] as const;
export const MealSlot = z.enum(MEAL_SLOTS);
export type MealSlot = z.infer<typeof MealSlot>;

export const PREP_STATES = ['raw', 'cooked', 'dry', 'as_packaged', 'prepared', 'unspecified'] as const;
export const PrepState = z.enum(PREP_STATES);
export type PrepState = z.infer<typeof PrepState>;

export const MassOrHouseholdUnit = z
  .string()
  .min(1)
  .max(32)
  .describe('Unit as spoken/typed: g, kg, oz, lb, ml, cup, tbsp, tsp, slice, piece, serving, container, or a portion label.');

export const Quantity = z.number().gt(0).max(100000);

export const LOAD_MODES = ['external', 'bodyweight_only', 'weighted_bodyweight', 'assisted_bodyweight'] as const;
export const LoadMode = z.enum(LOAD_MODES);
export type LoadMode = z.infer<typeof LoadMode>;

export const LoadUnit = z.enum(['kg', 'lb']);
export type LoadUnit = z.infer<typeof LoadUnit>;

export const SET_TYPES = ['warmup', 'working', 'top', 'backoff', 'drop', 'amrap', 'failure', 'rest_pause', 'cluster'] as const;
export const SetType = z.enum(SET_TYPES);
export type SetType = z.infer<typeof SetType>;

export const DistanceUnit = z.enum(['m', 'km', 'mi', 'yd']);
export type DistanceUnit = z.infer<typeof DistanceUnit>;

export const CARDIO_ACTIVITY_TYPES = [
  'run', 'walk', 'hike', 'cycle', 'indoor_cycle', 'row', 'swim', 'elliptical', 'stair', 'other',
] as const;
export const CardioActivityType = z.enum(CARDIO_ACTIVITY_TYPES);
export type CardioActivityType = z.infer<typeof CardioActivityType>;

export const BODY_METRICS = [
  'body_weight', 'body_fat_pct', 'waist', 'hips', 'chest', 'neck', 'upper_arm', 'forearm', 'thigh', 'calf', 'resting_heart_rate',
] as const;
export const BodyMetric = z.enum(BODY_METRICS);
export type BodyMetric = z.infer<typeof BodyMetric>;

export const GOAL_KINDS = ['body_weight', 'nutrition_targets', 'training_frequency', 'body_measurement'] as const;
export const GoalKind = z.enum(GOAL_KINDS);
export type GoalKind = z.infer<typeof GoalKind>;

export const SOURCE_TYPES = [
  'usda_foundation', 'usda_sr_legacy', 'usda_fndds', 'usda_branded', 'open_food_facts', 'user_entry', 'label_ocr', 'recipe_calculation',
] as const;
export const SourceType = z.enum(SOURCE_TYPES);
export type SourceType = z.infer<typeof SourceType>;

export const License = z.enum(['cc0', 'odbl', 'user']);
export type License = z.infer<typeof License>;

export const FoodKind = z.enum(['generic', 'branded', 'recipe', 'user_custom']);
export type FoodKind = z.infer<typeof FoodKind>;

export const Verification = z.enum(['authoritative', 'label_verified', 'community', 'user', 'unverified']);
export type Verification = z.infer<typeof Verification>;

export const SourceChannel = z.enum(['manual', 'agent', 'mcp']);
export type SourceChannel = z.infer<typeof SourceChannel>;

/** `null` = unknown (never coerced to 0). */
export const NullableNumber = z.number().nullable().describe('null = unknown (never coerced to 0).');

export const MacroRemainingDto = z.strictObject({
  energy_kcal: NullableNumber,
  protein_g: NullableNumber,
  carbohydrate_g: NullableNumber,
  fat_g: NullableNumber,
});
export type MacroRemainingDto = z.infer<typeof MacroRemainingDto>;

export const MacroTargetsDto = MacroRemainingDto.extend({
  goal_id: Uuid.nullable(),
  fiber_g: NullableNumber,
});
export type MacroTargetsDto = z.infer<typeof MacroTargetsDto>;

export const HydrationTargetInput = z.number().int().min(500).max(10000);

export const HydrationInput = z
  .object({
    date: LocalDate.optional(),
    water_ml: z.number().min(0).max(10000).describe('Water to add to the day, in ml.').optional(),
    set_total_ml: z.number().min(0).max(100000).describe('New absolute water total for the day, in ml. Use this or water_ml.').optional(),
    target_ml: HydrationTargetInput.optional(),
    sodium_mg: z.number().min(0).max(20000).optional(),
    potassium_mg: z.number().min(0).max(20000).optional(),
    magnesium_mg: z.number().min(0).max(5000).optional(),
    note: z.string().max(120).optional(),
  })
  .refine((v) => [v.water_ml, v.set_total_ml, v.target_ml, v.sodium_mg, v.potassium_mg, v.magnesium_mg].some((value) => value !== undefined), {
    message: 'Provide a hydration amount or target',
  })
  .refine((v) => v.set_total_ml === undefined || v.water_ml === undefined, {
    message: 'Provide a water increment or an absolute total', path: ['set_total_ml'],
  });
export type HydrationInput = z.infer<typeof HydrationInput>;

export const NutrientCoverage = z.strictObject({
  known_sum: NullableNumber.optional(),
  estimated_sum: NullableNumber.optional(),
  known_count: z.number().int().min(0),
  estimated_count: z.number().int().min(0),
  unknown_count: z.number().int().min(0),
  total_count: z.number().int().min(0),
  known_kcal_share: NullableNumber.optional(),
  completeness_status: z.enum(['complete', 'partial', 'unavailable']),
});
export type NutrientCoverage = z.infer<typeof NutrientCoverage>;

export const EstimatedTotals = z
  .strictObject({
    energy_kcal: NullableNumber.optional(),
    protein_g: NullableNumber.optional(),
    carbohydrate_g: NullableNumber.optional(),
    fat_g: NullableNumber.optional(),
    fiber_g: NullableNumber.optional(),
  })
  .describe("Separate totals contributed by items flagged 'estimated' (never silently merged into known).");

export const NutrientTotals = z.strictObject({
  energy_kcal: NullableNumber,
  protein_g: NullableNumber,
  carbohydrate_g: NullableNumber,
  fat_g: NullableNumber,
  fiber_g: NullableNumber,
  estimated_totals: EstimatedTotals.optional(),
  coverage: z
    .record(z.string(), NutrientCoverage)
    .optional()
    .describe('Per-nutrient coverage counts for three-state algebra (07 §1).'),
  unknown: z
    .array(z.string())
    .describe('Nutrient codes for which ≥1 contributing item had NULL (totals are lower bounds).'),
});
export type NutrientTotals = z.infer<typeof NutrientTotals>;

export const SourceRef = z.strictObject({
  source_type: SourceType,
  external_id: z.string().nullable().optional(),
  license: License,
  source_version: z.string(),
  fetched_at: Instant.optional(),
  attribution: z.string().optional(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const UNDO_TOOLS = ['meals_undo', 'body_metrics_log', 'workout_log_sets', 'workout_finish', 'cardio_log', 'training_program_manage'] as const;
export const UndoRef = z.strictObject({
  tool: z.enum(UNDO_TOOLS),
  args: z
    .record(z.string(), z.unknown())
    .describe('Arguments for the undo endpoint or the corresponding tool when supported.'),
  expires_at: Instant.optional(),
});
export type UndoRef = z.infer<typeof UndoRef>;

export const WARNING_CODES = [
  'NUTRIENT_DATA_INCOMPLETE', 'SOURCE_UNAVAILABLE', 'ENERGY_LABEL_MISMATCH', 'ASSUMPTION_APPLIED',
  'UNTRUSTED_TEXT_PRESENT', 'ESTIMATE_LOW_CONFIDENCE', 'BODYWEIGHT_REF_MISSING', 'SCOPE_LIMITED_RESULT',
] as const;
export const WarningCode = z.enum(WARNING_CODES);
export type WarningCode = z.infer<typeof WarningCode>;

export const Warning = z.strictObject({
  code: WarningCode,
  message: z.string(),
  item_index: z.number().int().min(0).optional(),
});
export type Warning = z.infer<typeof Warning>;

export const GenericObject = z.record(z.string(), z.unknown());
