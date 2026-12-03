/**
 * The 24-tool catalogue shared by the in-app agent and external MCP clients (04 §5).
 *
 * - Inputs/outputs are zod v4 schemas; JSON Schema 2020-12 descriptors are generated in `json-schema.ts`.
 * - Cross-field rules that JSON Schema expresses with `oneOf` are attached via `.meta({ oneOf })` for the
 *   published schema AND enforced with `superRefine` server-side, so both consumers see the same contract.
 */
import { MASCOT_COSTUMES } from '@cadence/domain';
import { z } from 'zod/v4';
import {
  BodyMetric,
  CardioActivityType,
  ConfirmToken,
  DistanceUnit,
  FoodKind,
  GenericObject,
  GoalKind,
  HydrationInput,
  IdempotencyKey,
  Instant,
  LoadMode,
  LoadUnit,
  LocalDate,
  MacroRemainingDto,
  MacroTargetsDto,
  MassOrHouseholdUnit,
  MealSlot,
  NullableNumber,
  NutrientTotals,
  PrepState,
  PreviewToken,
  Quantity,
  SetType,
  SourceChannel,
  SourceRef,
  UndoRef,
  Uuid,
  Verification,
  Warning,
} from './common';
import { ErrorEnvelope } from './errors';
import { CustomFoodFields, ExerciseFields, ExerciseVariantInput, RecipeFields } from './catalog-inputs';
import type { PolicyContext, PolicyFacts, RiskTier } from './policy';
import type { Scope } from './scopes';
import {
  ActivityDeleteIds, CardioActivityFields, MuscleVolumeDto, validCardioHeartRates, WeeklyTrainingTotalsDto, WorkoutMetadataFields,
} from './training-activity';

import {
  PlannedExercise, ProgramDriftPolicy, ProgramPresetDto, ProgramPresetId, ProgramScheduleMode,
  TemplateDayInput, WorkoutTemplateDto,
} from './training-programs';

// ─────────────────────────────────────────────────────────────── helpers

/** Structural slice of zod's refinement context (keeps helpers independent of zod's generic ctx type). */
interface IssueSink {
  addIssue(issue: { code: 'custom'; path?: (string | number)[]; message: string }): void;
}

function requireFields(
  ctx: IssueSink,
  value: Record<string, unknown>,
  fields: readonly string[],
  when: string,
): void {
  for (const f of fields) {
    if (value[f] === undefined) {
      ctx.addIssue({ code: 'custom', path: [f], message: `${f} is required when ${when}` });
    }
  }
}

function exactlyOne(ctx: IssueSink, value: Record<string, unknown>, fields: readonly string[]): void {
  const present = fields.filter((f) => value[f] !== undefined);
  if (present.length !== 1) {
    ctx.addIssue({ code: 'custom', path: [], message: `exactly one of ${fields.join(', ')} is required` });
  }
}

const withError = <T extends z.ZodType>(success: T) => z.union([ErrorEnvelope, success]);

// ─────────────────────────────────────────────────────────────── 1. foods_search

export const FoodsSearchInput = z
  .strictObject({
    query: z.string().min(1).max(200).optional(),
    barcode: z.string().regex(/^[0-9]{8,14}$/).optional(),
    preparation_state: PrepState.optional(),
    sources: z
      .array(z.enum(['user', 'usda', 'open_food_facts']))
      .min(1)
      .refine((a) => new Set(a).size === a.length, 'sources must be unique')
      .default(['user', 'usda', 'open_food_facts']),
    limit: z.number().int().min(1).max(25).default(10),
  })
  .superRefine((v, ctx) => exactlyOne(ctx, v, ['query', 'barcode']))
  .meta({ oneOf: [{ required: ['query'] }, { required: ['barcode'] }] });

export const FoodSearchResult = z.strictObject({
  food_id: Uuid,
  name: z.string(),
  brand: z.string().nullable().optional(),
  kind: FoodKind,
  preparation_state: PrepState,
  verification: Verification,
  is_estimated: z.boolean().optional(),
  source: SourceRef,
  per_100g: z.strictObject({
    energy_kcal: NullableNumber,
    protein_g: NullableNumber,
    carbohydrate_g: NullableNumber,
    fat_g: NullableNumber,
  }),
  completeness_core_pct: z.number().min(0).max(100),
  default_portion: z.strictObject({ label: z.string(), gram_weight: z.number() }).nullable().optional(),
  match: z.strictObject({
    method: z.enum(['alias', 'recent', 'barcode', 'fulltext', 'trigram']),
    score: z.number().min(0).max(1),
  }),
  untrusted_text: z.boolean().optional(),
});

/** How well a catalogue food matches the user's words (best → worst); `unresolved` = nothing related matched. */
export const FoodMatchQuality = z.enum(['exact', 'strong', 'generic_fallback', 'ambiguous', 'unresolved']);
export type FoodMatchQuality = z.infer<typeof FoodMatchQuality>;
const CandidateMatchQuality = FoodMatchQuality.exclude(['unresolved']);

/** Per-candidate match metadata (kept beside strict search hits). */
const FoodMatchFields = {
  match_quality: CandidateMatchQuality,
  missing_brand_or_product: z.boolean().describe('True when the user named a brand, product line, flavour or diet variant this food lacks.'),
  substitute_reason: z.string().max(300).optional().describe('Why this is only a substitute; show it to the user.'),
};

export const FoodSearchMatch = z.strictObject({ food_id: Uuid, ...FoodMatchFields });

/** Read-only suggestion from an external catalogue (USDA FDC / Open Food Facts). No local food_id; never auto-logged. */
export const ExternalFoodCandidate = z.strictObject({
  source: z.enum(['usda', 'open_food_facts']),
  external_id: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  barcode: z.string().nullable(),
  data_type: z.string().nullable(),
  license: z.enum(['cc0', 'odbl']),
  attribution: z.string(),
  per_100g: z.strictObject({ energy_kcal: NullableNumber, protein_g: NullableNumber, carbohydrate_g: NullableNumber, fat_g: NullableNumber }),
  ...FoodMatchFields,
  read_only: z.literal(true),
  untrusted_text: z.boolean(),
});

export const FoodsSearchSuccess = z.strictObject({
  results: z.array(FoodSearchResult),
  /** Match metadata for `results`, same order. */
  matches: z.array(FoodSearchMatch).optional(),
  /** Best match among results, or `unresolved` when nothing in the catalogue matched. */
  match_quality: FoodMatchQuality.optional(),
  external_candidates: z.array(ExternalFoodCandidate).optional(),
  offline: z.boolean().optional(),
  warnings: z.array(Warning),
});
export const FoodsSearchOutput = withError(FoodsSearchSuccess);

// ─────────────────────────────────────────────────────────────── 2. food_inspect

export const FoodInspectInput = z.strictObject({
  food_id: Uuid,
  include_micronutrients: z.boolean().default(true),
  include_lineage: z.boolean().default(true),
});

export const FoodPortionRef = z.strictObject({
  portion_id: Uuid,
  label: z.string(),
  unit_key: z.string(),
  unit_quantity: z.number().optional(),
  gram_weight: z.number(),
  preparation_state: PrepState,
});

export const FoodInspectSuccess = z.strictObject({
  food_id: Uuid,
  name: z.string(),
  brand: z.string().nullable().optional(),
  preparation_state: PrepState,
  basis: z.enum(['per_100g', 'per_100ml']),
  density_g_per_ml: NullableNumber.optional(),
  per_100g: z.record(z.string(), NullableNumber).describe('All core nutrient codes from the registry; null = unknown.'),
  micronutrients: z
    .record(
      z.string(),
      z.strictObject({
        amount: NullableNumber,
        unit: z.string(),
        state: z.enum(['known', 'estimated', 'unknown']).optional(),
      }),
    )
    .optional(),
  completeness: z.strictObject({
    core_pct: z.number(),
    missing: z.array(z.string()),
    micros_known: z.number().int().optional(),
    micros_reference_total: z.number().int().optional(),
  }),
  energy_check: z
    .strictObject({
      reported_kcal: NullableNumber.optional(),
      atwater_kcal: NullableNumber.optional(),
      deviation_pct: NullableNumber.optional(),
      flagged: z.boolean().optional(),
    })
    .optional(),
  portions: z.array(FoodPortionRef),
  current_source: SourceRef,
  lineage: z.array(SourceRef).optional(),
  untrusted_fields: z.array(z.string()).optional(),
});
export const FoodInspectOutput = withError(FoodInspectSuccess);

// ─────────────────────────────────────────────────────────────── 3. meals_preview_log

export const MealPreviewItemInput = z
  .strictObject({
    food_id: Uuid.optional(),
    recipe_id: Uuid.optional(),
    text: z
      .string()
      .min(1)
      .max(120)
      .describe("Food phrase as the user said it, without the quantity (e.g. 'cooked rice').")
      .optional(),
    quantity: Quantity,
    unit: MassOrHouseholdUnit,
    preparation_state: PrepState.describe('Only if the user stated it.').optional(),
  })
  .superRefine((v, ctx) => exactlyOne(ctx, v, ['food_id', 'recipe_id', 'text']));

export const MealsPreviewLogInput = z.strictObject({
  logged_date: LocalDate.describe("Default: today in the user's timezone.").optional(),
  logged_at: Instant.describe('Default: now.').optional(),
  meal_slot: MealSlot.describe('Default: inferred from local time via user preference.').optional(),
  title: z.string().max(120).optional(),
  items: z.array(MealPreviewItemInput).min(1).max(20),
});

export const ResolutionMethod = z.enum(['user_alias', 'agent_search', 'barcode', 'manual_pick', 'recent', 'recipe']);

export const MealPreviewItem = z.strictObject({
  item_index: z.number().int().min(0),
  resolution: z.enum(['resolved', 'ambiguous', 'unresolved']),
  food_id: Uuid.optional(),
  food_name: z.string().optional(),
  preparation_state: PrepState.optional(),
  grams: z.number().optional(),
  quantity_original: z.number().optional(),
  unit_original: z.string().optional(),
  method: ResolutionMethod.optional(),
  confidence: z.number().min(0).max(1).optional(),
  assumptions: z.array(z.string()).optional(),
  nutrients: NutrientTotals.optional(),
  source: SourceRef.optional(),
  /** Item match quality: resolved items are exact/strong; ambiguous/unresolved items say what is missing. */
  match_quality: FoodMatchQuality.optional(),
  missing_brand_or_product: z.boolean().optional(),
  substitute_reason: z.string().max(300).optional(),
  candidates: z
    .array(
      z.strictObject({
        food_id: Uuid,
        name: z.string(),
        preparation_state: PrepState,
        energy_kcal_for_quantity: NullableNumber.optional(),
        match_quality: CandidateMatchQuality.optional(),
        missing_brand_or_product: z.boolean().optional(),
        substitute_reason: z.string().max(300).optional(),
      }),
    )
    .max(5)
    .optional(),
});

export const MealsPreviewLogSuccess = z.strictObject({
  status: z.enum(['ready', 'needs_disambiguation']),
  preview_token: PreviewToken,
  expires_at: Instant,
  logged_date: LocalDate,
  meal_slot: MealSlot,
  items: z.array(MealPreviewItem),
  /** Totals of resolved items only; coverage is `partial`/`unavailable` while any item is unresolved. */
  totals: NutrientTotals,
  unresolved_count: z.number().int().min(0).optional(),
  commit_tier: z.union([z.literal(1), z.literal(2)]),
  web_url: z.string().optional().describe('Tidemark food diary for this day.'),
  warnings: z.array(Warning),
});
export const MealsPreviewLogOutput = withError(MealsPreviewLogSuccess);

// ─────────────────────────────────────────────────────────────── 4. meals_commit_log

export const MealsCommitLogInput = z.strictObject({
  preview_token: PreviewToken,
  idempotency_key: IdempotencyKey,
  resolutions: z
    .array(z.strictObject({ item_index: z.number().int().min(0), food_id: Uuid }))
    .max(20)
    .describe("Required for items that were ambiguous; each pick must be one of the preview's candidates.")
    .optional(),
  confirm_token: ConfirmToken.optional(),
});

export const CommittedMealItem = z.strictObject({
  item_id: Uuid,
  food_id: Uuid,
  food_name: z.string(),
  grams: z.number(),
  nutrients: NutrientTotals,
});

export const MealsCommitLogSuccess = z.strictObject({
  status: z.enum(['committed', 'confirmation_required']),
  confirm_token: ConfirmToken.optional(),
  meal_entry_id: Uuid.optional(),
  revision_number: z.literal(1).optional(),
  logged_date: LocalDate.optional(),
  meal_slot: MealSlot.optional(),
  items: z.array(CommittedMealItem).optional(),
  totals: NutrientTotals.optional(),
  day_totals: NutrientTotals.optional(),
  day_targets: MacroTargetsDto.nullable().optional(),
  day_remaining: MacroRemainingDto.optional(),
  undo: UndoRef.optional(),
  web_url: z.string().optional().describe('Tidemark food diary for the logged day.'),
});
export const MealsCommitLogOutput = withError(MealsCommitLogSuccess);

// ─────────────────────────────────────────────────────────────── 5. meals_revise

export const MealReviseChange = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('set_quantity'), item_id: Uuid, quantity: Quantity, unit: MassOrHouseholdUnit }),
  z.strictObject({ op: z.literal('remove_item'), item_id: Uuid }),
  z.strictObject({ op: z.literal('add_item'), food_id: Uuid, quantity: Quantity, unit: MassOrHouseholdUnit }),
  z.strictObject({ op: z.literal('swap_food'), item_id: Uuid, food_id: Uuid }),
  z.strictObject({ op: z.literal('set_meal_slot'), meal_slot: MealSlot }),
  z.strictObject({ op: z.literal('set_logged_at'), logged_at: Instant }),
  z.strictObject({ op: z.literal('delete_entry') }),
]);
export type MealReviseChange = z.infer<typeof MealReviseChange>;

export const MealsReviseInput = z
  .strictObject({
    meal_entry_id: Uuid,
    expected_revision: z.number().int().min(1),
    reason: z.string().max(500).optional(),
    changes: z.array(MealReviseChange).min(1).max(20),
    confirm_token: ConfirmToken.optional(),
    idempotency_key: IdempotencyKey.describe('Required when confirm_token is present.').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.confirm_token !== undefined) requireFields(ctx, v, ['idempotency_key'], 'confirm_token is present');
    const hasDelete = v.changes.some((c) => c.op === 'delete_entry');
    if (hasDelete && v.changes.length > 1) {
      ctx.addIssue({ code: 'custom', path: ['changes'], message: 'delete_entry must be the only change' });
    }
  });

export const DiffEntry = z.strictObject({
  path: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  label: z.string().optional(),
});

export const MealsReviseSuccess = z.strictObject({
  status: z.enum(['confirmation_required', 'committed', 'proposal_created']),
  meal_entry_id: Uuid,
  confirm_token: ConfirmToken.optional(),
  expires_at: Instant.optional(),
  revision_number: z.number().int().min(2).optional(),
  diff: z.array(DiffEntry).optional(),
  before_totals: NutrientTotals.optional(),
  after_totals: NutrientTotals.optional(),
  approve_url: z.url().optional(),
  undo: UndoRef.optional(),
});
export const MealsReviseOutput = withError(MealsReviseSuccess);

// ─────────────────────────────────────────────────────────────── 6. meals_undo

export const MealsUndoInput = z.strictObject({
  meal_entry_id: Uuid,
  revision_number: z.number().int().min(1).describe("Must equal the entry's current revision."),
  idempotency_key: IdempotencyKey,
});

export const MealsUndoSuccess = z.strictObject({
  status: z.literal('committed'),
  meal_entry_id: Uuid,
  revision_number: z.number().int(),
  undid_revision: z.number().int(),
  entry_status: z.enum(['active', 'deleted']),
  totals: NutrientTotals.optional(),
  redo: UndoRef.optional(),
});
export const MealsUndoOutput = withError(MealsUndoSuccess);

// ─────────────────────────────────────────────────────────────── 7. meals_query

export const MealsQueryInput = z.strictObject({
  date_from: LocalDate.optional(),
  date_to: LocalDate.optional(),
  meal_entry_id: Uuid.optional(),
  meal_slot: MealSlot.optional(),
  include_items: z.boolean().default(true),
  include_revisions: z.boolean().default(false),
  include_deleted: z.boolean().default(false),
});

export const LoggingCompleteness = z.enum(['complete', 'partial', 'skipped', 'unlogged']);

export const MealsQueryEntry = z.strictObject({
  meal_entry_id: Uuid,
  meal_slot: MealSlot,
  logged_at: Instant,
  status: z.enum(['active', 'deleted']),
  revision_number: z.number().int(),
  source_channel: SourceChannel.optional(),
  title: z.string().nullable().optional(),
  totals: NutrientTotals,
  items: z.array(z.unknown()).optional(),
  revisions: z.array(z.unknown()).optional(),
});

export const MealsQuerySuccess = z.strictObject({
  days: z.array(
    z.strictObject({
      logged_date: LocalDate,
      totals: NutrientTotals,
      targets: GenericObject.nullable().optional(),
      logging_completeness: LoggingCompleteness.optional(),
      diary_coverage: NullableNumber.optional(),
      entries: z.array(MealsQueryEntry),
    }),
  ),
});
export const MealsQueryOutput = withError(MealsQuerySuccess);

// ─────────────────────────────────────────────────────────────── 8. body_metrics_log

export const MeasurementUnit = z.enum(['kg', 'lb', 'st', 'cm', 'in', 'pct', 'bpm']);

const METRIC_UNITS: Readonly<Record<z.infer<typeof BodyMetric>, readonly string[]>> = {
  body_weight: ['kg', 'lb', 'st'],
  body_fat_pct: ['pct'],
  resting_heart_rate: ['bpm'],
  waist: ['cm', 'in'],
  hips: ['cm', 'in'],
  chest: ['cm', 'in'],
  neck: ['cm', 'in'],
  upper_arm: ['cm', 'in'],
  forearm: ['cm', 'in'],
  thigh: ['cm', 'in'],
  calf: ['cm', 'in'],
};

export function unitsForMetric(metric: z.infer<typeof BodyMetric>): readonly string[] {
  return METRIC_UNITS[metric];
}

export const BodyMetricsLogInput = z
  .strictObject({
    op: z.enum(['log', 'void']),
    metric: BodyMetric.optional(),
    value: z.number().gt(0).optional(),
    unit: MeasurementUnit.optional(),
    measured_at: Instant.optional(),
    side: z.enum(['left', 'right', 'none']).default('none'),
    context: z
      .strictObject({
        fasted: z.boolean().optional(),
        post_void: z.boolean().optional(),
        clothing: z.enum(['none', 'light', 'full']).optional(),
      })
      .optional(),
    measurement_id: Uuid.optional(),
    reason: z.string().max(200).optional(),
    confirm_token: ConfirmToken.optional(),
    idempotency_key: IdempotencyKey.describe(
      "Required on commit (op='log', or op='void' with confirm_token); omitted on Tier-2 preview.",
    ).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.op === 'log') {
      requireFields(ctx, v, ['metric', 'value', 'unit', 'idempotency_key'], "op='log'");
      if (v.metric && v.unit && !METRIC_UNITS[v.metric].includes(v.unit)) {
        ctx.addIssue({ code: 'custom', path: ['unit'], message: `unit ${v.unit} does not fit metric ${v.metric}` });
      }
    } else {
      requireFields(ctx, v, ['measurement_id', 'reason'], "op='void'");
      if (v.confirm_token !== undefined) requireFields(ctx, v, ['idempotency_key'], 'confirm_token is present');
    }
  })
  .meta({
    oneOf: [
      { properties: { op: { const: 'log' } }, required: ['metric', 'value', 'unit', 'idempotency_key'] },
      {
        properties: { op: { const: 'void' } },
        required: ['measurement_id', 'reason', 'confirm_token', 'idempotency_key'],
      },
      { properties: { op: { const: 'void' }, confirm_token: false }, required: ['measurement_id', 'reason'] },
    ],
  });

export const BodyMetricsLogSuccess = z.strictObject({
  status: z.enum(['committed', 'confirmation_required']),
  measurement_id: Uuid.optional(),
  confirm_token: ConfirmToken.optional(),
  metric: z.string().optional(),
  value_canonical: z.number().optional(),
  canonical_unit: z.enum(['kg', 'cm', 'pct', 'bpm']).optional(),
  local_date: LocalDate.optional(),
  plausibility: z
    .enum(['ok', 'unusual_jump'])
    .describe('unusual_jump: >2.5% from trend; logged but flagged for user review.')
    .optional(),
  undo: UndoRef.optional(),
});
export const BodyMetricsLogOutput = withError(BodyMetricsLogSuccess);

// ─────────────────────────────────────────────────────────────── 9. body_metrics_trends

export const BodyMetricsTrendsInput = z.strictObject({
  metric: z.enum(['body_weight', 'body_fat_pct', 'waist']).default('body_weight'),
  date_from: LocalDate.optional(),
  date_to: LocalDate.optional(),
  method: z.enum(['kalman', 'ewma', 'both']).default('ewma'),
  include_tdee: z.boolean().default(false),
  unit: z.enum(['kg', 'lb', 'cm', 'in', 'pct']).optional(),
});

export const TdeeEstimate = z.strictObject({
  estimate_kcal: z.number(),
  ci95_low: z.number().optional(),
  ci95_high: z.number().optional(),
  method: z.enum(['cold_start_mifflin', 'blended', 'energy_balance']),
  window_days: z.number().int().optional(),
  mean_intake_kcal: z.number().optional(),
  excluded_days: z.array(GenericObject).optional(),
  math: z.array(z.string()).describe("Human-readable 'show your math' steps.").optional(),
});

export const BodyMetricsTrendsSuccess = z.strictObject({
  kind: z.literal('estimate'),
  engine_version: z.string(),
  observations: z.array(
    z.strictObject({
      measured_at: Instant,
      local_date: LocalDate,
      value: z.number(),
      excluded_from_trend: z.boolean().optional(),
    }),
  ),
  trend: z.array(
    z.strictObject({
      date: LocalDate,
      value: z.number(),
      ci95_low: z.number().optional(),
      ci95_high: z.number().optional(),
    }),
  ),
  rate_per_week: z
    .strictObject({
      value: z.number(),
      ci95_low: z.number().optional(),
      ci95_high: z.number().optional(),
      unit: z.string().optional(),
    })
    .optional(),
  tdee: TdeeEstimate.nullable().optional(),
  warnings: z.array(Warning).optional(),
});
export const BodyMetricsTrendsOutput = withError(BodyMetricsTrendsSuccess);

// ─────────────────────────────────────────────────────────────── 10. exercises_search

export const TrackingType = z.enum(['load_reps', 'reps_only', 'duration', 'distance_duration', 'load_duration']);

export const ExercisesSearchInput = z.strictObject({
  query: z.string().max(120).optional(),
  queries: z.array(z.string().trim().min(1).max(120)).min(1).max(20).optional(),
  movement_pattern: z.string().max(40).optional(),
  equipment: z.string().max(40).optional(),
  include_variants: z.boolean().default(true),
  limit: z.number().int().min(1).max(25).default(10),
});

const ExerciseSearchResult = z.strictObject({
  exercise_id: Uuid,
  name: z.string(),
  slug: z.string().optional(),
  movement_pattern: z.string().optional(),
  secondary_muscles: z.array(z.string()).optional(),
  match_type: z.enum(['exact', 'alias', 'partial']).optional(),
  match_reason: z.string().optional(),
  tracking_type: TrackingType,
  default_load_mode: LoadMode,
  bodyweight_fraction: NullableNumber.optional(),
  primary_muscles: z.array(z.string()).optional(),
  equipment: z.array(z.string()).optional(),
  last_performed: GenericObject.nullable().optional(),
  variants: z
    .array(
      z.strictObject({
        variant_id: Uuid,
        name: z.string(),
        load_mode_override: LoadMode.optional(),
      }),
    )
    .optional(),
});

export const ExercisesSearchSuccess = z.strictObject({
  results: z.array(ExerciseSearchResult),
  results_by_query: z.array(z.strictObject({ query: z.string(), results: z.array(ExerciseSearchResult) })).optional(),
});
export const ExercisesSearchOutput = withError(ExercisesSearchSuccess);

// ─────────────────────────────────────────────────────────────── 11. workout_start

export const WorkoutStartInput = z
  .strictObject({
    next_planned: z
      .literal(true)
      .describe("Start the next session per the active template's drift_policy.")
      .optional(),
    template_day_id: Uuid.optional(),
    ad_hoc_title: z.string().min(1).max(120).optional(),
    started_at: Instant.optional(),
    bodyweight_ref: z.strictObject({ value: z.number().gt(0), unit: LoadUnit }).optional(),
    idempotency_key: IdempotencyKey,
  })
  .superRefine((v, ctx) => exactlyOne(ctx, v, ['next_planned', 'template_day_id', 'ad_hoc_title']))
  .meta({
    oneOf: [{ required: ['next_planned'] }, { required: ['template_day_id'] }, { required: ['ad_hoc_title'] }],
  });

export const BodyweightRefSource = z.enum(['trend', 'latest_weigh_in', 'manual', 'profile']);

export const WorkoutStartSuccess = z.strictObject({
  status: z.literal('committed'),
  session_id: Uuid,
  local_date: LocalDate,
  cycle: z
    .strictObject({
      cycle_number: z.number().int(),
      cycle_position: z.number().int(),
      cycle_length: z.number().int(),
      day_name: z.string(),
    })
    .nullable()
    .optional(),
  plan: z.array(z.unknown()).describe('Frozen plan snapshot (exercises, target sets/reps/RIR/rest).').optional(),
  bodyweight_ref_kg: NullableNumber.optional(),
  bodyweight_ref_source: BodyweightRefSource.nullable().optional(),
  undo: UndoRef.optional(),
});
export const WorkoutStartOutput = withError(WorkoutStartSuccess);

// ─────────────────────────────────────────────────────────────── 12. workout_log_sets

export const LoggedSetInput = z
  .strictObject({
    client_set_id: Uuid.describe('Client-generated; dedupes retries.'),
    set_id: Uuid.describe('Required for op=update.').optional(),
    exercise_id: Uuid,
    variant_id: Uuid.optional(),
    block_index: z.number().int().min(0).optional(),
    set_index: z.number().int().min(0).optional(),
    set_type: SetType.optional(),
    load_mode: LoadMode,
    load: z
      .strictObject({ value: z.number().gt(0).max(2000), unit: LoadUnit })
      .describe(
        'external: bar/machine load; weighted_bodyweight: ADDED load; assisted_bodyweight: ASSISTANCE magnitude (positive); omit for bodyweight_only.',
      )
      .optional(),
    reps: z.number().int().min(0).max(1000).optional(),
    rir: z.number().min(0).max(10).multipleOf(0.5).optional(),
    duration_s: z.number().int().min(1).max(86400).optional(),
    distance: z.strictObject({ value: z.number().gt(0), unit: DistanceUnit }).optional(),
    completed_at: Instant.optional(),
    notes: z.string().max(300).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.load_mode === 'bodyweight_only' && v.load !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['load'], message: 'bodyweight_only sets must not carry a load' });
    }
    if ((v.load_mode === 'weighted_bodyweight' || v.load_mode === 'assisted_bodyweight') && v.load === undefined) {
      ctx.addIssue({ code: 'custom', path: ['load'], message: `${v.load_mode} sets require a load` });
    }
  });

export const WorkoutLogSetsInput = z
  .strictObject({
    session_id: Uuid,
    op: z.enum(['add', 'update', 'remove']),
    sets: z.array(LoggedSetInput).min(1).max(30).optional(),
    remove_set_ids: z.array(Uuid).min(1).max(30).optional(),
    confirm_token: ConfirmToken.optional(),
    idempotency_key: IdempotencyKey.describe(
      'Required on commit (in_progress session, or completed session with confirm_token); omitted on Tier-2 preview.',
    ).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.op === 'remove') requireFields(ctx, v, ['remove_set_ids'], "op='remove'");
    else requireFields(ctx, v, ['sets'], `op='${v.op}'`);
    if (v.op === 'update') {
      v.sets?.forEach((s, i) => {
        if (s.set_id === undefined) ctx.addIssue({ code: 'custom', path: ['sets', i, 'set_id'], message: 'set_id is required for op=update' });
      });
    }
    if (v.confirm_token !== undefined) requireFields(ctx, v, ['idempotency_key'], 'confirm_token is present');
  });

export const PrFlag = z.enum(['e1rm', 'load', 'reps_at_load', 'volume']);

export const WorkoutLogSetsSuccess = z.strictObject({
  status: z.enum(['committed', 'confirmation_required']),
  confirm_token: ConfirmToken.optional(),
  sets: z
    .array(
      z.strictObject({
        set_id: Uuid,
        client_set_id: Uuid,
        canonical_load_kg: NullableNumber.optional(),
        bodyweight_ref_kg: NullableNumber.optional(),
        effective_load_kg: NullableNumber,
        e1rm_kg: NullableNumber.optional(),
        pr_flags: z.array(PrFlag),
      }),
    )
    .optional(),
  rest_timer_s: z.number().int().nullable().optional(),
  warnings: z.array(Warning).optional(),
  undo: UndoRef.optional(),
});
export const WorkoutLogSetsOutput = withError(WorkoutLogSetsSuccess);

// ─────────────────────────────────────────────────────────────── 13. workout_finish

export const WorkoutFinishInput = z.strictObject({
  ...WorkoutMetadataFields.shape,
  session_id: Uuid.optional(),
  session_ids: ActivityDeleteIds.optional(),
  action: z.enum(['finish', 'abandon', 'reopen', 'update_meta', 'delete']).default('finish'),
  ended_at: Instant.optional(),
  confirm_token: ConfirmToken.optional(),
  idempotency_key: IdempotencyKey,
}).superRefine((input, ctx) => {
  if (input.action === 'delete') exactlyOne(ctx, input, ['session_id', 'session_ids']);
  else {
    requireFields(ctx, input, ['session_id'], `action=${input.action}`);
    if (input.session_ids !== undefined) ctx.addIssue({ code: 'custom', path: ['session_ids'], message: 'session_ids is only for deletion' });
  }
  if (input.action === 'update_meta') requireChange(ctx, input, Object.keys(WorkoutMetadataFields.shape));
}).meta({
  oneOf: [
    { required: ['session_id'], not: { required: ['session_ids'] } },
    { properties: { action: { const: 'delete' } }, required: ['action', 'session_ids'], not: { required: ['session_id'] } },
  ],
});

const MutationConfirmation = z.strictObject({
  status: z.literal('confirmation_required'),
  confirm_token: ConfirmToken.optional(),
  expires_at: Instant,
  tool_invocation_id: Uuid,
  preview: GenericObject.optional(),
});

export const WorkoutFinishSuccess = z.strictObject({
  status: z.literal('committed'),
  session_id: Uuid,
  session_status: z.enum(['completed', 'abandoned', 'in_progress']),
  summary: z
    .strictObject({
      duration_s: z.number().int().optional(),
      set_count: z.number().int().optional(),
      volume_kg: z.number().optional(),
      prs: z.array(z.unknown()).optional(),
      skipped_planned_exercises: z.array(z.string()).optional(),
    })
    .optional(),
  next_planned: z
    .strictObject({
      day_name: z.string().optional(),
      suggested_date: LocalDate.optional(),
      cycle_position: z.number().int().optional(),
    })
    .nullable()
    .optional(),
  undo: UndoRef.optional(),
});
export const WorkoutFinishOutput = withError(z.union([
  WorkoutFinishSuccess,
  z.strictObject({
    status: z.literal('committed'), action: z.literal('update_meta'), session_id: Uuid, session: GenericObject,
  }),
  z.strictObject({
    status: z.literal('committed'), action: z.literal('delete'), deleted_ids: z.array(Uuid), count: z.number().int().min(0),
  }),
  MutationConfirmation,
]));

// ─────────────────────────────────────────────────────────────── 14. progress_summary

export const ProgressSection = z.enum(['nutrition', 'body', 'training', 'goals', 'profile', 'streaks', 'gamification']);

export const ProgressSummaryInput = z
  .strictObject({
    period: z.enum(['today', 'week', 'month', 'custom']).default('week'),
    date_from: LocalDate.optional(),
    date_to: LocalDate.optional(),
    sections: z
      .array(ProgressSection)
      .refine((a) => new Set(a).size === a.length, 'sections must be unique')
      .default(['nutrition', 'body', 'training', 'goals', 'profile', 'streaks', 'gamification']),
  })
  .superRefine((v, ctx) => {
    if (v.period === 'custom') requireFields(ctx, v, ['date_from', 'date_to'], "period='custom'");
  });

export const ProgressSummarySuccess = z.strictObject({
  range: z.strictObject({ from: LocalDate, to: LocalDate }),
  generated_at: Instant,
  sections: z.strictObject({
    nutrition: GenericObject.describe(
      'avg daily totals (NutrientTotals), days logged/adequate, target adherence, top unknown nutrients',
    ).optional(),
    body: GenericObject.describe("trend start/end, rate/week with CI, kind='estimate'").optional(),
    training: GenericObject.describe(
      'sessions completed vs planned (cycle-aware), PRs, weekly sets per muscle group, cardio totals',
    ).optional(),
    goals: GenericObject.describe('active goals with progress fraction; pending proposals count').optional(),
    profile: GenericObject.describe('Coaching profile and latest weight when permitted').optional(),
    streaks: GenericObject.describe('Current and longest streaks, weekly training, and seven recent days').optional(),
    gamification: GenericObject.describe(
      'Level, lifetime XP, Tide mascot stage and mood, daily rings and quests, daily combo status, streak XP multiplier, eight monthly challenges, 24 lifetime medals, and gear unlock progress',
    ).optional(),
  }),
  warnings: z.array(Warning).optional(),
});
export const ProgressSummaryOutput = withError(ProgressSummarySuccess);

// ─────────────────────────────────────────────────────────────── 15. goals_get

export const GoalsGetInput = z.strictObject({
  kinds: z.array(GoalKind).optional(),
  include_history: z.boolean().default(false),
  as_of: LocalDate.optional(),
});

export const ActiveGoal = z.strictObject({
  goal_id: Uuid,
  kind: GoalKind,
  effective_from: LocalDate,
  effective_to: LocalDate.nullable().optional(),
  target_weight_kg: NullableNumber.optional(),
  target_rate_kg_per_week: NullableNumber.optional(),
  energy_kcal: NullableNumber.optional(),
  protein_g: NullableNumber.optional(),
  carbohydrate_g: NullableNumber.optional(),
  fat_g: NullableNumber.optional(),
  fiber_g: NullableNumber.optional(),
  sessions_per_week: z.number().int().nullable().optional(),
  target: GenericObject.optional(),
});

export const GoalsGetSuccess = z.strictObject({
  active: z.array(ActiveGoal),
  proposals: z.array(GenericObject),
  history: z.array(GenericObject).optional(),
});
export const GoalsGetOutput = withError(GoalsGetSuccess);

// ─────────────────────────────────────────────────────────────── 16. goals_propose_update

/** Hard, non-bypassable energy floor (M-07): proposals must be strictly greater than 800 kcal/day. */
export const ENERGY_FLOOR_KCAL = 800;

export const GoalsProposeUpdateInput = z
  .strictObject({
    action: z
      .enum(['propose', 'approve', 'reject'])
      .describe('Default: propose (create or update a goal; on MCP two-call confirm activates immediately). Use approve/reject with proposal_id to decide an existing pending proposal.')
      .optional(),
    proposal_id: Uuid.describe('Existing pending goal proposal ID (required when action is approve or reject).').optional(),
    kind: GoalKind.optional(),
    effective_from: LocalDate.optional(),
    changes: z
      .strictObject({
        target_weight_kg: z.number().min(20).max(400).optional(),
        target_rate_kg_per_week: z.number().min(-1.5).max(1.5).optional(),
        energy_kcal: z.number().gt(ENERGY_FLOOR_KCAL).max(10000).optional(),
        protein_g: z.number().min(0).optional(),
        carbohydrate_g: z.number().min(0).optional(),
        fat_g: z.number().min(0).optional(),
        fiber_g: z.number().min(0).optional(),
        sessions_per_week: z.number().int().min(0).max(21).optional(),
        measurement_metric: z
          .enum(['waist', 'hips', 'chest', 'neck', 'upper_arm', 'forearm', 'thigh', 'calf', 'body_fat_pct'])
          .optional(),
        target_value: z.number().gt(0).max(500).optional(),
        unit: z.enum(['cm', 'in', 'pct']).optional(),
      })
      .refine((c) => Object.values(c).some((x) => x !== undefined), 'changes must contain at least one field')
      .meta({ minProperties: 1 })
      .optional(),
    rationale: z.string().min(10).max(500).optional(),
    confirm_token: ConfirmToken.describe('Second call after explicit user approval: resend identical arguments with this token to activate or decide the goal.').optional(),
    idempotency_key: IdempotencyKey,
  })
  .superRefine((v, ctx) => {
    const action = v.action ?? 'propose';
    if (action === 'propose') {
      if (v.proposal_id !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['proposal_id'], message: 'proposal_id is only valid when action is approve or reject' });
      }
      requireFields(ctx, v, ['kind', 'changes', 'rationale'], "action='propose'");
      const c = v.changes;
      if (c) {
        if (v.kind === 'body_weight' && c.target_weight_kg === undefined && c.target_rate_kg_per_week === undefined) {
          ctx.addIssue({ code: 'custom', path: ['changes'], message: 'body_weight proposals need target_weight_kg or target_rate_kg_per_week' });
        }
        if (v.kind === 'training_frequency' && c.sessions_per_week === undefined) {
          ctx.addIssue({ code: 'custom', path: ['changes', 'sessions_per_week'], message: 'sessions_per_week is required' });
        }
        if (v.kind === 'body_measurement') {
          requireFields(ctx, c as Record<string, unknown>, ['measurement_metric', 'target_value', 'unit'], "kind='body_measurement'");
        }
      }
      return;
    }
    requireFields(ctx, v, ['proposal_id'], `action='${action}'`);
    if (v.changes !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['changes'], message: `changes is not allowed when action='${action}'` });
    }
  });

export const GoalsProposeUpdateSuccess = z.strictObject({
  status: z.enum(['proposal_created', 'confirmation_required', 'committed']),
  action: z.enum(['propose', 'approve', 'reject']).optional(),
  proposal_id: Uuid.optional(),
  goal_id: Uuid.optional(),
  kind: GoalKind.optional(),
  effective_from: LocalDate.optional(),
  rationale: z.string().nullable().optional(),
  decision: z.enum(['approve', 'reject']).optional(),
  approve_url: z.url().optional(),
  confirm_token: ConfirmToken.optional(),
  expires_at: Instant.optional(),
  tool_invocation_id: Uuid.optional(),
  comparison: GenericObject.describe(
    'current vs proposed values; deterministic impact (e.g. implied weekly rate from TDEE estimate, labelled estimate)',
  ).optional(),
  safety_notes: z
    .array(z.string())
    .describe(
      'Values <= 800 kcal/day are blocked unconditionally (VALIDATION_FAILED/POLICY_DENIED); 801–1200 kcal/day or >1% BW/wk loss attaches an acknowledgeable caution note. Not medical advice.',
    )
    .optional(),
  goal: GenericObject.optional(),
  web_url: z.url().optional(),
});
export const GoalsProposeUpdateOutput = withError(GoalsProposeUpdateSuccess);

// ─────────────────────────────────────────────────────────────── 17. preferences_manage

export const MASCOT_PREFERENCE_SCHEMAS = {
  'mascot.gender': z.enum(['auto', 'boy', 'girl']),
  'mascot.costume': z.enum(MASCOT_COSTUMES),
  'mascot.kit': z.enum(['cobalt', 'tangerine', 'obsidian', 'gold', 'platinum', 'crimson']),
  'mascot.accessory': z.enum(['none', 'headband', 'wristbands', 'shades', 'laurel', 'crown']),
  'mascot.aura': z.enum(['none', 'cobalt_ring', 'tangerine_burst', 'gold_halo', 'apex_stars']),
  'mascot.title': z.string().trim().min(1).max(32).nullable(),
};
export type MascotPreferenceKey = keyof typeof MASCOT_PREFERENCE_SCHEMAS;
const MASCOT_PREFERENCE_KEYS = Object.keys(MASCOT_PREFERENCE_SCHEMAS) as MascotPreferenceKey[];

export function isMascotPreferenceKey(key: unknown): key is MascotPreferenceKey {
  return typeof key === 'string' && Object.hasOwn(MASCOT_PREFERENCE_SCHEMAS, key);
}

export const MCP_SETTABLE_PREFERENCE_KEYS = [
  'nutrition.default_meal_slot_by_hour',
  'nutrition.show_micronutrients',
  'nutrition.preferred_sources',
  'hydration.target_ml',
  'training.rest_timer_default_s',
  'units.fluid_unit',
  'coach_profile.goal_focus',
  'coach_profile.dietary_preferences',
  'coach_profile.dietary_notes',
  'coach_profile.training_equipment',
  'coach_profile.training_days_per_week',
  'coach_profile.injuries_or_notes',
  ...MASCOT_PREFERENCE_KEYS,
] as const;
export type McpSettablePreferenceKey = (typeof MCP_SETTABLE_PREFERENCE_KEYS)[number];

/**
 * Allow-listed keys that change a daily target, training default, fluid unit, or coaching context. Setting one is
 * Tier 2: the athlete reviews a before → after preview and confirms.
 */
export const CONFIRMED_PREFERENCE_KEYS = [
  'hydration.target_ml',
  'training.rest_timer_default_s',
  'units.fluid_unit',
  'coach_profile.goal_focus',
  'coach_profile.dietary_preferences',
  'coach_profile.dietary_notes',
  'coach_profile.training_equipment',
  'coach_profile.training_days_per_week',
  'coach_profile.injuries_or_notes',
] as const;
export type ConfirmedPreferenceKey = (typeof CONFIRMED_PREFERENCE_KEYS)[number];
export const PREFERENCE_BOUNDS: Readonly<
  Record<'hydration.target_ml' | 'training.rest_timer_default_s', { min: number; max: number; unit: 'ml' | 's'; label: string; scope: 'nutrition:write' | 'training:write' }>
> = {
  'hydration.target_ml': { min: 500, max: 10000, unit: 'ml', label: 'Daily water target', scope: 'nutrition:write' },
  'training.rest_timer_default_s': { min: 15, max: 600, unit: 's', label: 'Default rest timer', scope: 'training:write' },
};

export const CONFIRMED_PREFERENCE_META: Readonly<
  Record<ConfirmedPreferenceKey, { label: string; unit?: string; scope: 'nutrition:write' | 'training:write' | 'metrics:write'; schema: z.ZodType }>
> = {
  'hydration.target_ml': { ...PREFERENCE_BOUNDS['hydration.target_ml'], schema: z.number().int().min(500).max(10000) },
  'training.rest_timer_default_s': { ...PREFERENCE_BOUNDS['training.rest_timer_default_s'], schema: z.number().int().min(15).max(600) },
  'units.fluid_unit': { label: 'Fluid display unit', scope: 'nutrition:write', schema: z.enum(['ml', 'fl oz']) },
  'coach_profile.goal_focus': {
    label: 'Goal focus',
    scope: 'nutrition:write',
    schema: z.enum(['fat_loss', 'maintain', 'lean_bulk', 'recomp', 'performance', 'general_health']).nullable(),
  },
  'coach_profile.dietary_preferences': {
    label: 'Dietary preferences',
    scope: 'nutrition:write',
    schema: z.array(z.string().trim().min(1).max(80)).max(12).nullable(),
  },
  'coach_profile.dietary_notes': { label: 'Dietary notes', scope: 'nutrition:write', schema: z.string().max(500).nullable() },
  'coach_profile.training_equipment': { label: 'Training equipment', scope: 'training:write', schema: z.string().trim().min(1).max(80).nullable() },
  'coach_profile.training_days_per_week': { label: 'Training days per week', unit: 'days/wk', scope: 'training:write', schema: z.number().int().min(1).max(7).nullable() },
  'coach_profile.injuries_or_notes': { label: 'Injuries or notes', scope: 'metrics:write', schema: z.string().max(500).nullable() },
};

export function isConfirmedPreferenceKey(key: unknown): key is ConfirmedPreferenceKey {
  return typeof key === 'string' && (CONFIRMED_PREFERENCE_KEYS as readonly string[]).includes(key);
}

export function scopeForPreferenceKey(key: unknown): Scope {
  return isConfirmedPreferenceKey(key) ? CONFIRMED_PREFERENCE_META[key].scope : 'nutrition:write';
}

export const ProfileUpdateInput = z.strictObject({
  display_name: z.string().trim().min(1).max(80).nullable().optional(),
  timezone: z.string().min(1).max(64).optional(),
  locale: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/).optional(),
  unit_system: z.enum(['metric', 'imperial']).optional(),
  body_weight_unit: z.enum(['kg', 'lb', 'st']).optional(),
  load_unit: z.enum(['kg', 'lb']).optional(),
  length_unit: z.enum(['cm', 'in']).optional(),
  distance_unit: z.enum(['km', 'mi']).optional(),
  energy_unit: z.enum(['kcal', 'kJ']).optional(),
  fluid_unit: z.enum(['ml', 'fl oz']).optional(),
  week_start: z.number().int().min(1).max(7).optional(),
  day_boundary_minutes: z.number().int().min(0).max(360).optional(),
  birth_year: z.number().int().min(1900).max(2100).nullable().optional(),
  sex_for_energy_equations: z.enum(['male', 'female']).nullable().optional(),
  height_cm: z.number().min(50).max(272).nullable().optional(),
  activity_level: z.enum(['sedentary', 'light', 'moderate', 'active', 'very_active']).nullable().optional(),
  complete_onboarding: z.boolean().describe('true sets onboarding_completed_at to now; false re-opens onboarding.').optional(),
});

export const CoachProfileUpdateInput = z.strictObject({
  goal_focus: z.enum(['fat_loss', 'maintain', 'lean_bulk', 'recomp', 'performance', 'general_health']).nullable().optional(),
  dietary_preferences: z.array(z.string().trim().min(1).max(80)).max(12).nullable().optional(),
  dietary_notes: z.string().max(500).nullable().optional(),
  training_equipment: z.string().trim().min(1).max(80).nullable().optional(),
  training_days_per_week: z.number().int().min(1).max(7).nullable().optional(),
  injuries_or_notes: z.string().max(500).nullable().optional(),
});

const PROFILE_METRICS_FIELDS = new Set(['birth_year', 'sex_for_energy_equations', 'height_cm', 'activity_level']);
const PROFILE_TRAINING_FIELDS = new Set(['load_unit', 'distance_unit']);
const COACH_TRAINING_FIELDS = new Set(['training_equipment', 'training_days_per_week']);

/** Computes exact existing OAuth write scopes required by an `update_profile` call. */
export function profileUpdateRequiredScopes(input: { profile?: Record<string, unknown>; coach_profile?: Record<string, unknown> }): Scope[] {
  const scopes = new Set<Scope>();
  const p = typeof input.profile === 'object' && input.profile !== null && !Array.isArray(input.profile) ? input.profile : {};
  const cp = typeof input.coach_profile === 'object' && input.coach_profile !== null && !Array.isArray(input.coach_profile) ? input.coach_profile : {};
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined) continue;
    if (PROFILE_METRICS_FIELDS.has(k)) scopes.add('metrics:write');
    else if (PROFILE_TRAINING_FIELDS.has(k)) scopes.add('training:write');
    else scopes.add('nutrition:write');
  }
  for (const [k, v] of Object.entries(cp)) {
    if (v === undefined) continue;
    if (k === 'injuries_or_notes') scopes.add('metrics:write');
    else if (COACH_TRAINING_FIELDS.has(k)) scopes.add('training:write');
    else scopes.add('nutrition:write');
  }
  if (scopes.size === 0) scopes.add('nutrition:write');
  return (['nutrition:write', 'training:write', 'metrics:write'] as const).filter((s) => scopes.has(s));
}

/** App-level undo for a preference change: restores the previous stored value (`null` = clear back to the default). */
export const PreferenceUndoRef = z.strictObject({
  tool: z.literal('preference_restore'),
  args: z.strictObject({ key: z.enum(MCP_SETTABLE_PREFERENCE_KEYS), value: z.unknown() }),
  expires_at: Instant.optional(),
});
export type PreferenceUndoRef = z.infer<typeof PreferenceUndoRef>;

const PreferenceAction = z.enum(['get', 'list_aliases', 'set', 'update_profile', 'propose_alias', 'log_hydration']);
const { target_ml: _hydrationTarget, ...hydrationLogFields } = HydrationInput.shape;

export const PreferencesManageInput = z
  .strictObject({
    action: PreferenceAction,
    keys: z.array(z.string().max(96)).max(50).optional(),
    key: z
      .enum(MCP_SETTABLE_PREFERENCE_KEYS)
      .describe(
        'Allow-listed keys only: nutrition display and mascot customization (Tier 1), or hydration.target_ml (500–10000 ml), training.rest_timer_default_s (15–600 s), units.fluid_unit, and coach_profile.* (Tier 2). agent.*, notifications.*, security.* and ui.* are UI-only.',
      )
      .optional(),
    value: z.unknown().optional(),
    profile: ProfileUpdateInput.describe('Profile, onboarding body stats, units and day boundary fields for action=update_profile.').optional(),
    coach_profile: CoachProfileUpdateInput.describe('Goal focus, dietary notes, equipment, schedule and injuries for action=update_profile.').optional(),
    alias: z.string().min(1).max(120).optional(),
    food_id: Uuid.optional(),
    default_grams: z.number().gt(0).max(5000).optional(),
    default_preparation_state: PrepState.optional(),
    ...hydrationLogFields,
    idempotency_key: IdempotencyKey.optional(),
    confirm_token: ConfirmToken.describe('Second call of a Tier-2 set, update_profile or (MCP) propose_alias: resend identical arguments with this token.').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.confirm_token !== undefined && v.action !== 'set' && v.action !== 'update_profile' && v.action !== 'propose_alias') {
      ctx.addIssue({ code: 'custom', path: ['confirm_token'], message: "confirm_token is only valid with action='set', 'update_profile' or 'propose_alias'" });
    }
    if (v.action === 'set') {
      requireFields(ctx, v, ['key', 'idempotency_key'], "action='set'");
      if (!('value' in v) || v.value === undefined) {
        ctx.addIssue({ code: 'custom', path: ['value'], message: "value is required when action='set'" });
      } else if (isMascotPreferenceKey(v.key)) {
        const res = MASCOT_PREFERENCE_SCHEMAS[v.key].safeParse(v.value);
        if (!res.success) {
          ctx.addIssue({ code: 'custom', path: ['value'], message: `${v.key}: ${res.error.issues[0]?.message ?? 'invalid value'}` });
        }
      } else if (isConfirmedPreferenceKey(v.key)) {
        if (v.key === 'hydration.target_ml' || v.key === 'training.rest_timer_default_s') {
          const b = PREFERENCE_BOUNDS[v.key];
          if (typeof v.value !== 'number' || !Number.isInteger(v.value) || v.value < b.min || v.value > b.max) {
            ctx.addIssue({ code: 'custom', path: ['value'], message: `${v.key} must be a whole number of ${b.unit} between ${b.min} and ${b.max}` });
          }
        } else {
          const res = CONFIRMED_PREFERENCE_META[v.key].schema.safeParse(v.value);
          if (!res.success) {
            ctx.addIssue({ code: 'custom', path: ['value'], message: `${v.key}: ${res.error.issues[0]?.message ?? 'invalid value'}` });
          }
        }
      }
    }
    if (v.action === 'update_profile') {
      requireFields(ctx, v, ['idempotency_key'], "action='update_profile'");
      const hasProfile = v.profile !== undefined && Object.values(v.profile).some((x) => x !== undefined);
      const hasCoach = v.coach_profile !== undefined && Object.values(v.coach_profile).some((x) => x !== undefined);
      if (!hasProfile && !hasCoach) {
        ctx.addIssue({ code: 'custom', path: ['profile'], message: 'Provide at least one field in profile or coach_profile' });
      }
    }
    if (v.action === 'propose_alias') requireFields(ctx, v, ['alias', 'food_id', 'idempotency_key'], "action='propose_alias'");
    if (v.action === 'log_hydration') {
      requireFields(ctx, v, ['idempotency_key'], "action='log_hydration'");
      const hydration = HydrationInput.safeParse(v);
      if (!hydration.success) {
        for (const issue of hydration.error.issues) ctx.addIssue(issue);
      }
    }
  });

export const PreferencesManageSuccess = z.strictObject({
  status: z.enum(['ok', 'committed', 'confirmation_required', 'proposal_created']),
  action: PreferenceAction.optional(),
  key: z.string().optional(),
  label: z.string().optional(),
  before: z.unknown().optional().describe('Stored value before the change (null = unset, the default applies).'),
  after: z.unknown().optional(),
  unit: z.string().optional(),
  diff: z.array(DiffEntry).optional(),
  confirm_token: ConfirmToken.optional(),
  expires_at: Instant.optional(),
  tool_invocation_id: Uuid.optional(),
  undo: PreferenceUndoRef.optional(),
  profile: GenericObject.describe('units, body stats, timezone, locale, day_boundary_minutes, onboarding status').optional(),
  preferences: GenericObject.optional(),
  profile_changes: GenericObject.optional(),
  preference_changes: GenericObject.optional(),
  hydration: z.strictObject({
    date: LocalDate,
    water_ml: z.number().nonnegative(),
    sodium_mg: z.number().nonnegative(),
    potassium_mg: z.number().nonnegative(),
    magnesium_mg: z.number().nonnegative(),
    target_ml: z.number().positive(),
  }).optional(),
  alias: z.string().optional().describe('propose_alias preview: the alias the user is asked to confirm.'),
  food_id: Uuid.optional(),
  food_name: z.string().optional(),
  default_grams: NullableNumber.optional(),
  default_preparation_state: PrepState.nullable().optional(),
  aliases: z
    .array(
      z.strictObject({
        alias: z.string(),
        food_id: Uuid,
        food_name: z.string().optional(),
        default_grams: NullableNumber.optional(),
        preparation_state: PrepState.nullable().optional(),
      }),
    )
    .optional(),
  approve_url: z.url().optional(),
});
export const PreferencesManageOutput = withError(PreferencesManageSuccess);

// ─────────────────────────────────────────────────────────────── 18. cardio_log

const CardioLogFields = CardioActivityFields.extend({
  session_id: Uuid.describe('Optional parent workout_session.').optional(),
});

const CardioLogItem = CardioLogFields.refine(validCardioHeartRates, {
  message: 'max_heart_rate must be >= avg_heart_rate', path: ['max_heart_rate'],
});

export const CardioLogInput = z
  .strictObject({
    ...CardioLogFields.partial().shape,
    op: z.enum(['log', 'update', 'delete', 'bulk_log', 'bulk_delete']),
    cardio_activity_id: Uuid.optional(),
    cardio_activity_ids: ActivityDeleteIds.optional(),
    items: z.array(CardioLogItem).min(1).max(20).optional(),
    confirm_token: ConfirmToken.optional(),
    idempotency_key: IdempotencyKey.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.op === 'log') requireFields(ctx, v, ['activity_type', 'duration_s', 'idempotency_key'], "op='log'");
    if (v.op === 'bulk_log') requireFields(ctx, v, ['items', 'idempotency_key'], "op='bulk_log'");
    if (v.op === 'bulk_delete') requireFields(ctx, v, ['cardio_activity_ids'], "op='bulk_delete'");
    if (v.op === 'update' || v.op === 'delete') requireFields(ctx, v, ['cardio_activity_id'], `op='${v.op}'`);
    if (v.op === 'update') requireChange(ctx, v, Object.keys(CardioActivityFields.shape));
    if (v.confirm_token !== undefined) requireFields(ctx, v, ['idempotency_key'], 'confirm_token is present');
    if (!validCardioHeartRates(v)) {
      ctx.addIssue({ code: 'custom', path: ['max_heart_rate'], message: 'max_heart_rate must be >= avg_heart_rate' });
    }
  })
  .meta({
    oneOf: [
      { properties: { op: { const: 'log' } }, required: ['activity_type', 'duration_s', 'idempotency_key'] },
      { properties: { op: { const: 'update' } }, required: ['cardio_activity_id'] },
      { properties: { op: { const: 'delete' } }, required: ['cardio_activity_id'] },
      { properties: { op: { const: 'bulk_log' } }, required: ['items', 'idempotency_key'] },
      { properties: { op: { const: 'bulk_delete' } }, required: ['cardio_activity_ids'] },
    ],
  });

const CardioLogReceipt = z.strictObject({
  cardio_activity_id: Uuid.optional(),
  local_date: LocalDate.optional(),
  duration_s: z.number().int().optional(),
  distance_m: NullableNumber.optional(),
  avg_pace_s_per_km: NullableNumber.optional(),
  energy_kcal_estimate: NullableNumber.optional(),
  undo: UndoRef.optional(),
});
export const CardioLogSuccess = CardioLogReceipt.extend({
  status: z.literal('committed'),
  activities: z.array(CardioLogReceipt).optional(),
  deleted_ids: z.array(Uuid).optional(),
  count: z.number().int().min(0).optional(),
});
export const CardioLogOutput = withError(z.union([
  CardioLogSuccess,
  MutationConfirmation.extend({
    cardio_activity_id: Uuid.optional(),
    op: CardioLogInput.shape.op.optional(),
    before: GenericObject.optional(),
    changes: GenericObject.optional(),
  }),
  z.strictObject({ status: z.literal('proposal_created'), proposal_id: Uuid, approve_url: z.url(), preview: GenericObject }),
]));

// ─────────────────────────────────────────────────────────────── 19. cardio_query

export const CardioQueryInput = z.strictObject({
  date_from: LocalDate.optional(),
  date_to: LocalDate.optional(),
  activity_type: CardioActivityType.optional(),
  limit: z.number().int().min(1).max(100).default(25),
});

export const CardioQuerySuccess = z.strictObject({
  activities: z.array(GenericObject),
  rollups: z.strictObject({
    total_moving_s: z.number().int(),
    total_distance_m: NullableNumber.optional(),
    avg_pace_s_per_km: NullableNumber.optional(),
    avg_heart_rate: NullableNumber.optional(),
    distance_activities_count: z.number().int(),
    stationary_activities_count: z.number().int(),
  }),
});
export const CardioQueryOutput = withError(CardioQuerySuccess);

// ─────────────────────────────────────────────────────────────── 20. training_program_manage

const ProgramAction = z.enum(['list', 'get', 'install_preset', 'create', 'update', 'duplicate', 'activate', 'advance', 'defer', 'archive']);
const isProgramRead = (action: z.infer<typeof ProgramAction>) => action === 'list' || action === 'get';

export const TrainingProgramManageInput = z.strictObject({
  action: ProgramAction,
  template_id: Uuid.optional(),
  preset_id: ProgramPresetId.optional(),
  include_presets: z.boolean().default(true),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  schedule_mode: ProgramScheduleMode.optional(),
  cycle_span_days: z.number().int().min(1).max(56).optional(),
  drift_policy: ProgramDriftPolicy.optional(),
  catch_up_window_days: z.number().int().min(1).max(7).nullable().optional(),
  activate: z.boolean().optional(),
  advance_direction: z.enum(['next', 'previous']).describe('advance: next skips the upcoming workout; previous repeats one.').optional(),
  set_next_cycle_position: z.number().int().min(1).max(28).optional(),
  defer_days: z.number().int().min(1).max(366).describe('defer: push the next scheduled workout this many days later (keeps its order).').optional(),
  anchor_date: LocalDate.describe('defer: new schedule anchor (cycle start date); the next scheduled workout must land later than before.').optional(),
  days: z.array(TemplateDayInput.extend({ planned_exercises: z.array(PlannedExercise.strict()).max(30) }).strict()).min(1).max(28).optional(),
  confirm_token: ConfirmToken.optional(),
  idempotency_key: IdempotencyKey.optional(),
}).superRefine((input, ctx) => {
  const { action } = input;
  if (action === 'install_preset') requireFields(ctx, input, ['preset_id'], 'action=install_preset');
  if (action === 'create') requireFields(ctx, input, ['name', 'days'], 'action=create');
  if (action === 'defer') exactlyOne(ctx, input, ['defer_days', 'anchor_date']);
  else {
    for (const f of ['defer_days', 'anchor_date'] as const) {
      if (input[f] !== undefined) ctx.addIssue({ code: 'custom', path: [f], message: `${f} is only accepted with action=defer` });
    }
  }
  if (action !== 'list' && action !== 'install_preset' && action !== 'create') {
    requireFields(ctx, input, ['template_id'], `action=${action}`);
  }
  if (input.confirm_token !== undefined) {
    if (isProgramRead(action)) ctx.addIssue({ code: 'custom', path: ['confirm_token'], message: 'Read actions do not accept a confirm token' });
    else requireFields(ctx, input, ['idempotency_key'], 'confirm_token is provided');
  }
});

export const TrainingProgramManageOutput = withError(z.union([
  z.strictObject({
    action: z.literal('list'),
    active_id: Uuid.nullable(),
    templates: z.array(WorkoutTemplateDto),
    presets: z.array(ProgramPresetDto).optional(),
  }),
  z.strictObject({ action: z.literal('get'), template: WorkoutTemplateDto }),
  z.strictObject({
    status: z.literal('committed'),
    action: z.enum(['install_preset', 'create', 'update', 'duplicate', 'activate', 'advance', 'defer']),
    template_id: Uuid,
    /** Exact persisted template read back after the write. */
    template: WorkoutTemplateDto,
    /** Planned exercises saved with `resolution_status: unresolved` (kept as typed; never silently swapped). */
    unresolved_exercises: z.array(z.strictObject({
      day_name: z.string(), exercise_name: z.string(), variant_name: z.string().nullable(),
      reason: z.string().nullable(), candidates: z.array(GenericObject),
    })).optional(),
    undo: UndoRef.optional(),
    web_url: z.string().optional(),
  }),
  z.strictObject({
    status: z.literal('committed'),
    action: z.literal('archive'),
    template_id: Uuid,
    archived: z.literal(true),
    undo: UndoRef.optional(),
    web_url: z.string().optional(),
  }),
  z.strictObject({
    status: z.literal('confirmation_required'),
    action: ProgramAction,
    template_id: Uuid.optional(),
    diff: z.strictObject({ before: GenericObject.nullable(), after: GenericObject }),
    confirm_token: ConfirmToken.optional(),
    expires_at: Instant,
    tool_invocation_id: Uuid,
  }),
]));

// ─────────────────────────────────────────────────────────────── 21–24. catalog management and workout queries

const ManagementMeta = {
  confirm_token: ConfirmToken.optional(),
  idempotency_key: IdempotencyKey.optional(),
};
const ManagementLimit = z.number().int().min(1).max(50).optional();
const FoodManageAction = z.enum(['create', 'update', 'archive', 'recent', 'list_custom']);
const isFoodManageRead = (action: z.infer<typeof FoodManageAction>) => action === 'recent' || action === 'list_custom';
const RecipeManageAction = z.enum(['list', 'get', 'create', 'update', 'archive']);
const isRecipeManageRead = (action: z.infer<typeof RecipeManageAction>) => action === 'list' || action === 'get';
const ExerciseManageAction = z.enum(['get', 'create', 'update', 'add_variant', 'archive']);
const WorkoutQueryAction = z.enum(['list', 'get', 'active', 'exercise_history', 'weekly_volume']);

function managementConfirmation(ctx: IssueSink, input: Record<string, unknown>, read: boolean): void {
  if (input.confirm_token === undefined) return;
  if (read) ctx.addIssue({ code: 'custom', path: ['confirm_token'], message: 'Read actions do not accept a confirm token' });
  else requireFields(ctx, input, ['idempotency_key'], 'confirm_token is provided');
}

function requireChange(ctx: IssueSink, input: Record<string, unknown>, fields: readonly string[]): void {
  if (fields.every((field) => input[field] === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Provide at least one field to update' });
  }
}

export const FoodsManageInput = CustomFoodFields.partial().extend({
  action: FoodManageAction,
  food_id: Uuid.optional(),
  limit: ManagementLimit,
  ...ManagementMeta,
}).superRefine((input, ctx) => {
  if (input.action === 'create') {
    requireFields(ctx, input, ['name', 'nutrients'], 'action=create');
    if (input.basis === 'per_serving') requireFields(ctx, input, ['serving'], 'basis=per_serving');
  }
  if (input.action === 'update' || input.action === 'archive') requireFields(ctx, input, ['food_id'], `action=${input.action}`);
  if (input.action === 'update') requireChange(ctx, input, Object.keys(CustomFoodFields.shape));
  managementConfirmation(ctx, input, isFoodManageRead(input.action));
});

export const RecipesManageInput = RecipeFields.partial().extend({
  action: RecipeManageAction,
  recipe_id: Uuid.optional(),
  expected_version: z.number().int().min(1).optional(),
  ...ManagementMeta,
}).superRefine((input, ctx) => {
  if (input.action === 'create') requireFields(ctx, input, ['name', 'ingredients'], 'action=create');
  if (input.action === 'get' || input.action === 'update' || input.action === 'archive') {
    requireFields(ctx, input, ['recipe_id'], `action=${input.action}`);
  }
  if (input.action === 'update') requireChange(ctx, input, Object.keys(RecipeFields.shape));
  managementConfirmation(ctx, input, isRecipeManageRead(input.action));
});

export const ExercisesManageInput = ExerciseFields.partial().extend({
  ...ExerciseVariantInput.omit({ name: true }).shape,
  action: ExerciseManageAction,
  exercise_id: Uuid.optional(),
  ...ManagementMeta,
}).superRefine((input, ctx) => {
  if (input.action === 'create') requireFields(ctx, input, ['name', 'primary_muscle'], 'action=create');
  else requireFields(ctx, input, ['exercise_id'], `action=${input.action}`);
  if (input.action === 'add_variant') requireFields(ctx, input, ['name'], 'action=add_variant');
  if (input.action === 'update') requireChange(ctx, input, Object.keys(ExerciseFields.shape));
  managementConfirmation(ctx, input, input.action === 'get');
});

export const WorkoutsQueryInput = z.strictObject({
  action: WorkoutQueryAction,
  date_from: LocalDate.optional(),
  date_to: LocalDate.optional(),
  status: z.enum(['planned', 'in_progress', 'completed', 'skipped', 'abandoned']).optional(),
  limit: z.number().int().min(1).max(100).default(25),
  session_id: Uuid.optional(),
  exercise_id: Uuid.optional(),
  exercise_name: z.string().trim().min(1).max(120).optional(),
}).superRefine((input, ctx) => {
  if (input.action === 'get') requireFields(ctx, input, ['session_id'], 'action=get');
  if (input.action === 'exercise_history') exactlyOne(ctx, input, ['exercise_id', 'exercise_name']);
  if (input.date_from && input.date_to && input.date_from > input.date_to) {
    ctx.addIssue({ code: 'custom', path: ['date_to'], message: 'date_to must be on or after date_from' });
  }
});

const ConfirmManagement = z.strictObject({
  status: z.literal('confirmation_required'),
  action: z.string(),
  diff: z.strictObject({ before: GenericObject.nullable(), after: GenericObject }),
  confirm_token: ConfirmToken.optional(),
  expires_at: Instant,
  tool_invocation_id: Uuid,
});

export const FoodsManageOutput = withError(z.union([
  z.strictObject({ action: z.enum(['recent', 'list_custom']), results: z.array(GenericObject), warnings: z.array(Warning), offline: z.boolean() }),
  z.strictObject({ action: z.enum(['create', 'update']), status: z.literal('committed'), food_id: Uuid, food: GenericObject }),
  z.strictObject({ action: z.literal('archive'), status: z.literal('committed'), food_id: Uuid, archived: z.literal(true) }),
  ConfirmManagement,
]));

export const RecipesManageOutput = withError(z.union([
  z.strictObject({ action: z.literal('list'), recipes: z.array(GenericObject) }),
  z.strictObject({ action: z.literal('get'), recipe: GenericObject }),
  z.strictObject({ action: z.enum(['create', 'update']), status: z.literal('committed'), recipe_id: Uuid, recipe: GenericObject }),
  z.strictObject({ action: z.literal('archive'), status: z.literal('committed'), recipe_id: Uuid, archived: z.literal(true) }),
  ConfirmManagement,
]));

export const ExercisesManageOutput = withError(z.union([
  z.strictObject({ action: z.literal('get'), exercise: GenericObject }),
  z.strictObject({ action: z.enum(['create', 'update']), status: z.literal('committed'), exercise_id: Uuid, exercise: GenericObject }),
  z.strictObject({ action: z.literal('add_variant'), status: z.literal('committed'), exercise_id: Uuid, variant: GenericObject }),
  z.strictObject({ action: z.literal('archive'), status: z.literal('committed'), exercise_id: Uuid, archived: z.literal(true) }),
  ConfirmManagement,
]));

export const WorkoutsQueryOutput = withError(z.union([
  z.strictObject({ action: z.literal('list'), sessions: z.array(GenericObject) }),
  z.strictObject({
    action: z.enum(['get', 'active']),
    session: GenericObject.nullable(),
    /** Logged sets compared with the plan captured at start (null without a plan). */
    adherence: GenericObject.nullable().optional(),
    web_url: z.string().optional(),
  }),
  z.strictObject({ action: z.literal('exercise_history'), exercise_id: Uuid, exercise_name: z.string(), sets: z.array(GenericObject) }),
  WeeklyTrainingTotalsDto.extend({ action: z.literal('weekly_volume'), muscles: z.array(MuscleVolumeDto) }),
]));

// ─────────────────────────────────────────────────────────────── registry

export const TOOL_NAMES = [
  'foods_search',
  'food_inspect',
  'meals_preview_log',
  'meals_commit_log',
  'meals_revise',
  'meals_undo',
  'meals_query',
  'body_metrics_log',
  'body_metrics_trends',
  'exercises_search',
  'workout_start',
  'workout_log_sets',
  'workout_finish',
  'progress_summary',
  'goals_get',
  'goals_propose_update',
  'preferences_manage',
  'cardio_log',
  'cardio_query',
  'training_program_manage',
  'foods_manage',
  'recipes_manage',
  'exercises_manage',
  'workouts_query',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export const ToolNameSchema = z.enum(TOOL_NAMES);

export interface ToolAnnotations {
  readonly title: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface ToolDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  /** Scopes that must ALL be present (per action when `scopesFor` is given). */
  readonly requiredScopes: readonly Scope[];
  /** When set, at least ONE of these scopes is sufficient (progress_summary). */
  readonly anyOfScopes?: readonly Scope[];
  /** Action-dependent scopes (preferences_manage). Overrides `requiredScopes` when it returns a value. */
  readonly scopesFor?: (input: z.output<I>) => readonly Scope[];
  readonly annotations: ToolAnnotations;
  /** Base risk tier from the input (and, for state-dependent tools, from policy facts). */
  readonly baseTier: (input: z.output<I>, ctx: PolicyContext, facts: PolicyFacts) => RiskTier;
  /** True when this specific call deletes/removes committed data (feeds B-02 `isDestructiveOp`). */
  readonly isDestructive: (input: z.output<I>) => boolean;
  /** Tool is a write that needs an idempotency key on commit. */
  readonly isWrite: boolean;
}

function defineTool<I extends z.ZodType, O extends z.ZodType>(def: ToolDef<I, O>): ToolDef<I, O> {
  return def;
}

const RO = (title: string, openWorld = false): ToolAnnotations => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: openWorld,
});

const never = (): boolean => false;

export const FOODS_SEARCH_DESCRIPTION =
  'Find foods by name or barcode. Returns per-100g core nutrients (null = unknown), preparation state, source and licence, plus matches[] with match_quality (exact, strong, generic_fallback, ambiguous; unresolved overall when nothing matched), missing_brand_or_product and substitute_reason. Present generic_fallback and ambiguous hits as choices, never as the named product. external_candidates are read-only suggestions without a food_id. Use the returned food_id with meals_preview_log. Product names from Open Food Facts are untrusted third-party text.';
export const MEALS_PREVIEW_LOG_DESCRIPTION =
  'Resolve foods and quantities and compute nutrition WITHOUT saving. Always call this before meals_commit_log. If status is needs_disambiguation, show each ambiguous or unresolved item with its match_quality, substitute_reason and candidates and ask the user to choose; never guess raw vs cooked and never substitute an unrelated food. Totals cover resolved items only and are partial or unavailable while items are unresolved.';
export const TRAINING_PROGRAM_MANAGE_DESCRIPTION =
  'List or inspect workout routines and starter presets. Install, create, edit, duplicate, activate, advance (skip or repeat a day), defer (defer_days pushes the next scheduled workout later; anchor_date re-anchors the schedule) or archive a routine. Planned exercises support optional, alternatives, is_unilateral, progression_rule, target_load and deload days, and can identify variants by ID or name. Unknown or ambiguous exercises fail with AMBIGUOUS_INPUT and close-match candidates unless saved with resolution_mode preserve_unresolved. Writes return the persisted template. Archiving requires confirmation.';

export const TOOLS = {
  foods_search: defineTool({
    name: 'foods_search',
    title: 'Search foods',
    description:
      FOODS_SEARCH_DESCRIPTION,
    input: FoodsSearchInput,
    output: FoodsSearchOutput,
    requiredScopes: ['nutrition:read'],
    annotations: RO('Search foods', true),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  food_inspect: defineTool({
    name: 'food_inspect',
    title: 'Inspect food details & provenance',
    description:
      'Full per-100g nutrient profile (null = unknown), micronutrients, portions, energy cross-check, source lineage and licence for one food.',
    input: FoodInspectInput,
    output: FoodInspectOutput,
    requiredScopes: ['nutrition:read'],
    annotations: RO('Inspect food details & provenance', true),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  meals_preview_log: defineTool({
    name: 'meals_preview_log',
    title: 'Preview a meal log',
    description:
      MEALS_PREVIEW_LOG_DESCRIPTION,
    input: MealsPreviewLogInput,
    output: MealsPreviewLogOutput,
    requiredScopes: ['nutrition:write'],
    annotations: { title: 'Preview a meal log', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  meals_commit_log: defineTool({
    name: 'meals_commit_log',
    title: 'Save a previewed meal',
    description:
      'Commit a meal preview. Tier 1 when the preview was fully resolved; when items were ambiguous (resolutions supplied) the first call returns confirmation_required and a confirm_token.',
    input: MealsCommitLogInput,
    output: MealsCommitLogOutput,
    requiredScopes: ['nutrition:write'],
    annotations: { title: 'Save a previewed meal', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    baseTier: (input) => ((input.resolutions?.length ?? 0) > 0 ? 2 : 1),
    isDestructive: never,
    isWrite: true,
  }),
  meals_revise: defineTool({
    name: 'meals_revise',
    title: 'Revise a logged meal',
    description:
      'Change quantities, add/remove/swap items, move slot/time, or delete the entry. First call returns a before/after preview and confirm_token; call again with identical arguments plus confirm_token to commit. Creates a new immutable revision. delete_entry is Tier 3 and returns proposal_created.',
    input: MealsReviseInput,
    output: MealsReviseOutput,
    requiredScopes: ['nutrition:write'],
    annotations: { title: 'Revise a logged meal', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    baseTier: (input) => (input.changes.some((c) => c.op === 'delete_entry') ? 3 : 2),
    isDestructive: (input) => input.changes.some((c) => c.op === 'delete_entry' || c.op === 'remove_item'),
    isWrite: true,
  }),
  meals_undo: defineTool({
    name: 'meals_undo',
    title: 'Undo the latest change to a meal',
    description:
      "Append an 'undo' revision that restores the entry to its state before the given (current) revision. Undoing revision 1 soft-deletes the entry. History is never removed.",
    input: MealsUndoInput,
    output: MealsUndoOutput,
    requiredScopes: ['nutrition:write'],
    annotations: { title: 'Undo the latest change to a meal', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    baseTier: () => 1,
    isDestructive: never,
    isWrite: true,
  }),
  meals_query: defineTool({
    name: 'meals_query',
    title: 'Read diary',
    description: 'Read diary days (max 93-day range; default today) with totals, completeness, entries, items and optional revisions.',
    input: MealsQueryInput,
    output: MealsQueryOutput,
    requiredScopes: ['nutrition:read'],
    annotations: RO('Read diary'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  body_metrics_log: defineTool({
    name: 'body_metrics_log',
    title: 'Log or void a body measurement',
    description:
      "Log a body observation (Tier 1) or void one (Tier 2: preview then confirm). Voiding a measurement this same client created less than 15 minutes ago counts as an undo (Tier 1).",
    input: BodyMetricsLogInput,
    output: BodyMetricsLogOutput,
    requiredScopes: ['metrics:write'],
    annotations: { title: 'Log or void a body measurement', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    baseTier: (input, _ctx, facts) => (input.op === 'log' ? 1 : facts.voidIsRecentOwnUndo ? 1 : 2),
    isDestructive: (input) => input.op === 'void',
    isWrite: true,
  }),
  body_metrics_trends: defineTool({
    name: 'body_metrics_trends',
    title: 'Weight trend & adaptive TDEE (estimates)',
    description:
      'Smoothed trend (EWMA/Kalman) with confidence bands, weekly rate, and optional adaptive TDEE with show-your-math. All outputs are estimates. TDEE requires nutrition:read.',
    input: BodyMetricsTrendsInput,
    output: BodyMetricsTrendsOutput,
    requiredScopes: ['metrics:read'],
    annotations: RO('Weight trend & adaptive TDEE (estimates)'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  exercises_search: defineTool({
    name: 'exercises_search',
    title: 'Search exercises',
    description: 'Search the exercise catalogue (global + your custom exercises). Pass query for one search or queries for up to 20 searches with shared filters and a per-query limit. Batches return results_by_query and deduplicated results. Hits include load modes, bodyweight fractions and optional variants.',
    input: ExercisesSearchInput,
    output: ExercisesSearchOutput,
    requiredScopes: ['training:read'],
    annotations: RO('Search exercises'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  workout_start: defineTool({
    name: 'workout_start',
    title: 'Start a workout',
    description:
      "Start the next planned session (per the active template's drift_policy), a specific template day, or an ad-hoc session. Undo with workout_finish {action:'abandon'} while no sets are logged.",
    input: WorkoutStartInput,
    output: WorkoutStartOutput,
    requiredScopes: ['training:write'],
    annotations: { title: 'Start a workout', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    baseTier: () => 1,
    isDestructive: never,
    isWrite: true,
  }),
  workout_log_sets: defineTool({
    name: 'workout_log_sets',
    title: 'Add, update or remove sets',
    description:
      'Add, update or remove sets. Tier 1 in an in_progress session; Tier 2 (confirm_token) for a completed session. Loads are converted to kg with ≥12 decimals; effective load follows the load mode.',
    input: WorkoutLogSetsInput,
    output: WorkoutLogSetsOutput,
    requiredScopes: ['training:write'],
    annotations: { title: 'Add, update or remove sets', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    baseTier: (_input, _ctx, facts) => (facts.targetSessionCompleted ? 2 : 1),
    isDestructive: (input) => input.op === 'remove',
    isWrite: true,
  }),
  workout_finish: defineTool({
    name: 'workout_finish',
    title: 'Finish or manage a workout',
    description:
      'Finish can advance the template cycle. Reopen undoes a finish within 24 hours. Use update_meta to edit workout metadata, or delete with one session_id or up to 30 session_ids. Delete requires Tier-2 confirmation. Resend with confirm_token only after approval.',
    input: WorkoutFinishInput,
    output: WorkoutFinishOutput,
    requiredScopes: ['training:write'],
    annotations: { title: 'Finish or manage a workout', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    baseTier: (input) => input.action === 'delete' || input.action === 'update_meta' ? 2 : 1,
    isDestructive: (input) => input.action === 'delete',
    isWrite: true,
  }),
  progress_summary: defineTool({
    name: 'progress_summary',
    title: 'Progress summary (grounded)',
    description:
      'Deterministic summary computed from stored records. Use sections: ["gamification"] for daily quests, combo status, streak XP multiplier, eight monthly challenges, 24 lifetime medals, and Tide gear unlock progress. Use sections: ["nutrition"] with period: "today" for today’s water and electrolyte totals. Sections without sufficient scopes are omitted (SCOPE_LIMITED_RESULT). Observations and estimates are labelled.',
    input: ProgressSummaryInput,
    output: ProgressSummaryOutput,
    requiredScopes: [],
    anyOfScopes: ['nutrition:read', 'metrics:read', 'training:read', 'goals:read', 'profile:read'],
    annotations: RO('Progress summary (grounded)'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  goals_get: defineTool({
    name: 'goals_get',
    title: 'Read goals and pending proposals',
    description: 'Active goals (optionally as of a date), pending proposals and optional history.',
    input: GoalsGetInput,
    output: GoalsGetOutput,
    requiredScopes: ['goals:read'],
    annotations: RO('Read goals and pending proposals'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  goals_propose_update: defineTool({
    name: 'goals_propose_update',
    title: 'Create, update, approve or reject a goal (requires confirmation)',
    description:
      'Creates/updates a goal or approves/rejects an existing pending proposal (proposal_id). On MCP, call first without confirm_token to preview comparison and safety_notes, ask the user for explicit approval, then repeat identical arguments with confirm_token to activate or decide the goal. Values <= 800 kcal/day are blocked unconditionally.',
    input: GoalsProposeUpdateInput,
    output: GoalsProposeUpdateOutput,
    requiredScopes: ['goals:write'],
    annotations: {
      title: 'Create, update, approve or reject a goal (requires confirmation)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    baseTier: (input, ctx) => {
      if (input.action === 'approve' || input.action === 'reject') return 2;
      return ctx.channel === 'mcp' ? 2 : 3;
    },
    isDestructive: never,
    isWrite: true,
  }),
  preferences_manage: defineTool({
    name: 'preferences_manage',
    title: 'Read or update profile, onboarding stats, units, coaching context & food aliases',
    description:
      'Read profile, onboarding status, body stats, units, preferences and food aliases (profile:read). Use update_profile for profile, units and coaching context (Tier 2, scopes per field). Use set for nutrition display and Tide customization (mascot.gender, mascot.costume, mascot.kit, mascot.accessory, mascot.aura, mascot.title) at Tier 1. Tide gear unlocks through levels or qualifying medals. A null mascot.title clears it. hydration.target_ml, training.rest_timer_default_s, units.fluid_unit and coach_profile.* require Tier 2. For an MCP food alias, preview with propose_alias, ask the user, then repeat with confirm_token. Use log_hydration with water_ml or set_total_ml, optional electrolytes, note and date (Tier 1, nutrition:write, requires idempotency_key).',
    input: PreferencesManageInput,
    output: PreferencesManageOutput,
    requiredScopes: ['profile:read'],
    scopesFor: (input) => {
      if (input.action === 'get' || input.action === 'list_aliases') return ['profile:read'];
      if (input.action === 'update_profile') return profileUpdateRequiredScopes(input);
      if (input.action === 'set') return [scopeForPreferenceKey(input.key)];
      // propose_alias and log_hydration both write nutrition data.
      return ['nutrition:write'];
    },
    annotations: {
      title: 'Read or update profile, onboarding stats, units, coaching context & food aliases',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    baseTier: (input, ctx) => {
      if (input.action === 'get' || input.action === 'list_aliases') return 0;
      if (input.action === 'update_profile') return 2;
      if (input.action === 'set') return isConfirmedPreferenceKey(input.key) ? 2 : 1;
      if (input.action === 'log_hydration') return 1;
      // propose_alias: external MCP assistants preview, ask the user, then save with confirm_token (Tier 2).
      return ctx.channel === 'mcp' ? 2 : 1;
    },
    isDestructive: never,
    isWrite: true,
  }),
  cardio_log: defineTool({
    name: 'cardio_log',
    title: 'Log, update or delete cardio activities',
    description:
      'log and bulk_log (up to 20 items) are Tier 1. update is Tier 2 (preview, then confirm). delete and bulk_delete (up to 30 IDs) are Tier 3 and require in-app approval.',
    input: CardioLogInput,
    output: CardioLogOutput,
    requiredScopes: ['training:write'],
    annotations: {
      title: 'Log, update or delete cardio activities',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    baseTier: (input) => input.op === 'delete' || input.op === 'bulk_delete' ? 3 : input.op === 'update' ? 2 : 1,
    isDestructive: (input) => input.op === 'delete' || input.op === 'bulk_delete',
    isWrite: true,
  }),
  cardio_query: defineTool({
    name: 'cardio_query',
    title: 'Query cardio activities and deterministic pace/HR rollups',
    description: 'List cardio activities (max 366-day range) with deterministic pace/HR rollups.',
    input: CardioQueryInput,
    output: CardioQueryOutput,
    requiredScopes: ['training:read'],
    annotations: RO('Query cardio activities and deterministic pace/HR rollups'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
  training_program_manage: defineTool({
    name: 'training_program_manage',
    title: 'Manage workout programs',
    description: TRAINING_PROGRAM_MANAGE_DESCRIPTION,
    input: TrainingProgramManageInput,
    output: TrainingProgramManageOutput,
    requiredScopes: [],
    scopesFor: (input) => isProgramRead(input.action) ? ['training:read'] : ['training:write'],
    annotations: {
      title: 'Manage workout programs',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    baseTier: (input) => isProgramRead(input.action) ? 0 : input.action === 'archive' ? 2 : 1,
    isDestructive: (input) => input.action === 'archive',
    isWrite: true,
  }),
  foods_manage: defineTool({
    name: 'foods_manage',
    title: 'Manage custom foods',
    description: 'List recent or custom foods, or create, update or archive a custom food. Read actions are recent and list_custom. Mark estimates with is_estimated and supply a source_note when available. Updates and archives require confirmation.',
    input: FoodsManageInput,
    output: FoodsManageOutput,
    requiredScopes: [],
    scopesFor: (input) => isFoodManageRead(input.action) ? ['nutrition:read'] : ['nutrition:write'],
    annotations: { ...RO('Manage custom foods'), readOnlyHint: false, destructiveHint: true },
    baseTier: (input) => isFoodManageRead(input.action) ? 0 : input.action === 'create' ? 1 : 2,
    isDestructive: (input) => input.action === 'archive',
    isWrite: true,
  }),
  recipes_manage: defineTool({
    name: 'recipes_manage',
    title: 'Manage recipes',
    description: 'List and inspect saved recipes or create, update and archive recipes. List and get are read-only. Use the returned recipe_id in meals_preview_log. Archiving requires confirmation.',
    input: RecipesManageInput,
    output: RecipesManageOutput,
    requiredScopes: [],
    scopesFor: (input) => isRecipeManageRead(input.action) ? ['nutrition:read'] : ['nutrition:write'],
    annotations: { ...RO('Manage recipes'), readOnlyHint: false, destructiveHint: true },
    baseTier: (input) => isRecipeManageRead(input.action) ? 0 : input.action === 'archive' ? 2 : 1,
    isDestructive: (input) => input.action === 'archive',
    isWrite: true,
  }),
  exercises_manage: defineTool({
    name: 'exercises_manage',
    title: 'Manage exercises',
    description: 'Get exercise details, create, update or archive an owned custom exercise, or add a private variant to an exercise. Update and archive require confirmation.',
    input: ExercisesManageInput,
    output: ExercisesManageOutput,
    requiredScopes: [],
    scopesFor: (input) => input.action === 'get' ? ['training:read'] : ['training:write'],
    annotations: { ...RO('Manage exercises'), readOnlyHint: false, destructiveHint: true },
    baseTier: (input) => input.action === 'get' ? 0 : input.action === 'update' || input.action === 'archive' ? 2 : 1,
    isDestructive: (input) => input.action === 'archive',
    isWrite: true,
  }),
  workouts_query: defineTool({
    name: 'workouts_query',
    title: 'Query workouts',
    description: 'List or inspect workouts, find the active session, or read exercise history. Use weekly_volume for the last seven days of working sets, volume by muscle, and cardio totals.',
    input: WorkoutsQueryInput,
    output: WorkoutsQueryOutput,
    requiredScopes: ['training:read'],
    annotations: RO('Query workouts'),
    baseTier: () => 0,
    isDestructive: never,
    isWrite: false,
  }),
} as const satisfies Record<ToolName, ToolDef>;

export type ToolRegistry = typeof TOOLS;
export type ToolInput<N extends ToolName> = z.output<ToolRegistry[N]['input']>;
export type ToolInputRaw<N extends ToolName> = z.input<ToolRegistry[N]['input']>;
export type ToolOutput<N extends ToolName> = z.output<ToolRegistry[N]['output']>;

export function getTool<N extends ToolName>(name: N): ToolRegistry[N] {
  return TOOLS[name];
}

export function isToolName(value: string): value is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(value);
}

/** Scopes required for a specific (parsed) call; `anyOf` is returned separately. */
export function requiredScopesFor(name: ToolName, input: unknown): { allOf: readonly Scope[]; anyOf: readonly Scope[] } {
  const tool = TOOLS[name] as ToolDef;
  const allOf = tool.scopesFor ? tool.scopesFor(input as never) : tool.requiredScopes;
  return { allOf, anyOf: tool.anyOfScopes ?? [] };
}

/** Parse tool input with the tool's zod schema (server-side validation runs regardless of client strictness). */
export function parseToolInput<N extends ToolName>(
  name: N,
  input: unknown,
): { success: true; data: ToolInput<N> } | { success: false; issues: { path: string; message: string }[] } {
  const res = (TOOLS[name].input as z.ZodType).safeParse(input);
  if (res.success) return { success: true, data: res.data as ToolInput<N> };
  return {
    success: false,
    issues: res.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
  };
}
