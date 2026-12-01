import { z } from 'zod/v4';
import { LoadMode, PrepState, Uuid } from './common';

const NullableNutrient = z.number().min(0).max(100000).nullable().optional();
export const CustomFoodFields = z.strictObject({
  name: z.string().trim().min(1).max(300),
  brand: z.string().trim().max(200).nullable().optional(),
  preparation_state: PrepState.optional(),
  barcode: z.string().regex(/^[0-9]{8,14}$/).nullable().optional(),
  basis: z.enum(['per_100g', 'per_serving']).optional(),
  serving: z.strictObject({
    label: z.string().trim().min(1).max(120),
    unit_key: z.string().regex(/^[a-z_]{1,32}$/).default('serving'),
    grams: z.number().min(0.0001).max(10000),
  }).optional(),
  nutrients: z.strictObject({
    energy_kcal: NullableNutrient,
    protein_g: NullableNutrient,
    fat_g: NullableNutrient,
    saturated_fat_g: NullableNutrient,
    trans_fat_g: NullableNutrient,
    carbohydrate_g: NullableNutrient,
    fiber_g: NullableNutrient,
    sugars_g: NullableNutrient,
    added_sugars_g: NullableNutrient,
    sodium_mg: NullableNutrient,
    cholesterol_mg: NullableNutrient,
    potassium_mg: NullableNutrient,
    alcohol_g: NullableNutrient,
  }),
  micronutrients: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), z.strictObject({
    amount: z.number().min(0).nullable(),
    unit: z.enum(['g', 'mg', 'ug', 'µg']),
  })).optional(),
  alias: z.string().trim().min(1).max(120).optional(),
  is_estimated: z.boolean().optional(),
  source_note: z.string().trim().max(300).nullable().optional(),
});

export const CustomFoodInput = CustomFoodFields.extend({
  preparation_state: PrepState.default('unspecified'),
  basis: z.enum(['per_100g', 'per_serving']).default('per_100g'),
  is_estimated: z.boolean().default(false),
}).superRefine((input, ctx) => {
  if (input.basis === 'per_serving' && !input.serving) {
    ctx.addIssue({ code: 'custom', path: ['serving'], message: 'Serving is required for per-serving nutrients' });
  }
});
export const CustomFoodPatchInput = CustomFoodFields.partial().refine(
  (input) => Object.values(input).some((value) => value !== undefined), 'Nothing to update',
);

export const FoodAliasInput = z.strictObject({
  alias: z.string().trim().min(1).max(120),
  food_id: Uuid,
  default_grams: z.number().min(0.01).max(5000).nullable().optional(),
  default_preparation_state: PrepState.nullable().optional(),
});

export const RecipeIngredientInput = z.strictObject({
  food_id: Uuid.optional(),
  text: z.string().trim().min(1).max(120).optional(),
  quantity: z.number().gt(0).max(50000),
  unit: z.string().trim().min(1).max(32).default('g'),
  preparation_state: PrepState.optional(),
  note: z.string().max(300).nullable().optional(),
}).refine((v) => (v.food_id === undefined) !== (v.text === undefined), { message: 'Exactly one of food_id or text is required' });

export const RecipeFields = z.strictObject({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  servings: z.number().gt(0).max(1000).optional(),
  total_cooked_weight_g: z.number().gt(0).max(100000).nullable().optional(),
  serving_label: z.string().trim().min(1).max(120).optional(),
  alias: z.string().trim().min(1).max(120).optional(),
  ingredients: z.array(RecipeIngredientInput).min(1).max(60),
});
export const RecipeInput = RecipeFields.extend({ servings: z.number().gt(0).max(1000).default(1) });
export const RecipePatchInput = RecipeFields.partial().extend({ expected_version: z.number().int().min(1).optional() });

const ExerciseTag = z.string().trim().min(1).max(40);
export const ExerciseFields = z.strictObject({
  name: z.string().trim().min(1).max(120),
  primary_muscle: ExerciseTag,
  equipment: z.union([ExerciseTag, z.array(ExerciseTag).max(12)]).optional(),
  movement_pattern: z.enum([
    'squat', 'hinge', 'lunge', 'horizontal_push', 'vertical_push', 'horizontal_pull', 'vertical_pull',
    'carry', 'core', 'isolation', 'cardio', 'mobility', 'other',
  ]).optional(),
  load_mode: LoadMode.optional(),
  tracking_type: z.enum(['load_reps', 'reps_only', 'duration', 'distance_duration', 'load_duration']).optional(),
  bodyweight_fraction: z.number().min(0).max(1.2).nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  secondary_muscles: z.array(ExerciseTag).max(12).optional(),
  instructions: z.string().trim().max(2000).nullable().optional(),
  is_unilateral: z.boolean().optional(),
});
export const CustomExerciseInput = ExerciseFields.extend({
  equipment: ExerciseFields.shape.equipment.unwrap().default([]),
  movement_pattern: ExerciseFields.shape.movement_pattern.unwrap().default('other'),
  load_mode: LoadMode.default('external'),
});
export const CustomExercisePatchInput = ExerciseFields.partial().refine(
  (input) => Object.values(input).some((value) => value !== undefined), 'Nothing to update',
);

export const ExerciseVariantInput = z.strictObject({
  name: ExerciseFields.shape.name,
  grip: z.enum(['pronated', 'supinated', 'neutral', 'mixed', 'none']).optional(),
  stance: ExerciseTag.optional(),
  angle_degrees: z.number().int().min(-90).max(90).optional(),
  equipment_override: z.array(ExerciseTag).max(12).optional(),
  load_mode_override: LoadMode.optional(),
  bodyweight_fraction_override: z.number().min(0).max(1.2).optional(),
});
