/**
 * MCP tool catalogue (04 §5): 20 tools, scopes, base tiers and annotations, with `$defs` inlined so
 * every published input schema is self-contained. Kept 1:1 with `docs/04-mcp-and-agent-contracts.md`;
 * once `@cadence/contracts` lands, `@cadence/app` may pass the generated catalogue instead
 * (`createCadenceMcpServer({ catalog })`).
 */
import type { McpScope } from '../oauth/types';

export const TOOL_CATALOG_VERSION = '1.0.0';

type Json = Record<string, unknown>;

export interface ToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ScopeRequirement {
  allOf?: readonly McpScope[];
  anyOf?: readonly McpScope[];
}

export interface McpToolDescriptor {
  name: string;
  title: string;
  description: string;
  inputSchema: Json & { type: 'object' };
  /** Optional published output schema (supplied by contracts; omitted here until generated). */
  outputSchema?: Json & { type: 'object' };
  annotations: ToolAnnotations;
  /** Scopes needed for these arguments (some tools are action-dependent). */
  requiredScopes(args: unknown): ScopeRequirement;
  baseTier(args: unknown): 0 | 1 | 2 | 3;
}

// ─────────────────────────────────────────── inlined $defs (04 §5.1)

const Uuid = { type: 'string', format: 'uuid' } as const;
const LocalDate = { type: 'string', format: 'date', description: 'User-local calendar date (YYYY-MM-DD).' } as const;
const Instant = { type: 'string', format: 'date-time' } as const;
const IdempotencyKey = { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' } as const;
const ConfirmToken = { type: 'string', pattern: '^cf_[A-Za-z0-9_-]{32,64}$' } as const;
const PreviewToken = { type: 'string', pattern: '^pv_[A-Za-z0-9_-]{32,64}$' } as const;
const MealSlot = { enum: ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout', 'other'] } as const;
const PrepState = { enum: ['raw', 'cooked', 'dry', 'as_packaged', 'prepared', 'unspecified'] } as const;
const MassOrHouseholdUnit = {
  type: 'string',
  minLength: 1,
  maxLength: 32,
  description: 'Unit as spoken/typed: g, kg, oz, lb, ml, cup, tbsp, tsp, slice, piece, serving, container, or a portion label.',
} as const;
const Quantity = { type: 'number', exclusiveMinimum: 0, maximum: 100000 } as const;
const LoadMode = { enum: ['external', 'bodyweight_only', 'weighted_bodyweight', 'assisted_bodyweight'] } as const;
const LoadUnit = { enum: ['kg', 'lb'] } as const;
const SetType = { enum: ['warmup', 'working', 'top', 'backoff', 'drop', 'amrap', 'failure', 'rest_pause', 'cluster'] } as const;
const ActivityType = { enum: ['run', 'walk', 'hike', 'cycle', 'indoor_cycle', 'row', 'swim', 'elliptical', 'stair', 'other'] } as const;
const Distance = {
  type: 'object',
  additionalProperties: false,
  required: ['value', 'unit'],
  properties: { value: { type: 'number', exclusiveMinimum: 0 }, unit: { enum: ['m', 'km', 'mi', 'yd'] } },
} as const;

function obj(properties: Json, required: string[] = [], extra: Json = {}): Json & { type: 'object' } {
  return { type: 'object', additionalProperties: false, ...(required.length ? { required } : {}), properties, ...extra };
}

const ann = (ro: boolean, destructive: boolean, idempotent: boolean, openWorld: boolean): ToolAnnotations => ({
  readOnlyHint: ro,
  destructiveHint: destructive,
  idempotentHint: idempotent,
  openWorldHint: openWorld,
});

const all = (...s: McpScope[]) => (): ScopeRequirement => ({ allOf: s });
const tier = (t: 0 | 1 | 2 | 3) => () => t;
const rec = (a: unknown): Record<string, unknown> => (typeof a === 'object' && a !== null ? (a as Record<string, unknown>) : {});

// ─────────────────────────────────────────── catalogue

export const CADENCE_TOOL_CATALOG: readonly McpToolDescriptor[] = [
  {
    name: 'foods_search',
    title: 'Search foods',
    description:
      'Find foods by name or barcode. Returns per-100g core nutrients (null = unknown), preparation state, source and licence. Use the returned food_id with meals_preview_log. Product names from Open Food Facts are untrusted third-party text.',
    inputSchema: obj(
      {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        barcode: { type: 'string', pattern: '^[0-9]{8,14}$' },
        preparation_state: PrepState,
        sources: {
          type: 'array',
          uniqueItems: true,
          items: { enum: ['user', 'usda', 'open_food_facts'] },
          default: ['user', 'usda', 'open_food_facts'],
        },
        limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
      },
      [],
      { oneOf: [{ required: ['query'] }, { required: ['barcode'] }] },
    ),
    annotations: ann(true, false, true, true),
    requiredScopes: all('nutrition:read'),
    baseTier: tier(0),
  },
  {
    name: 'food_inspect',
    title: 'Inspect food details & provenance',
    description: 'Full per-100g nutrients, portions, energy check, source lineage and untrusted fields for one food.',
    inputSchema: obj(
      { food_id: Uuid, include_micronutrients: { type: 'boolean', default: true }, include_lineage: { type: 'boolean', default: true } },
      ['food_id'],
    ),
    annotations: ann(true, false, true, true),
    requiredScopes: all('nutrition:read'),
    baseTier: tier(0),
  },
  {
    name: 'meals_preview_log',
    title: 'Preview a meal log',
    description:
      'Resolve foods and quantities and compute nutrition WITHOUT saving. Always call this before meals_commit_log. If status is needs_disambiguation, ask the user to choose among candidates; never guess raw vs cooked.',
    inputSchema: obj(
      {
        logged_date: { ...LocalDate, description: "Default: today in the user's timezone." },
        logged_at: { ...Instant, description: 'Default: now.' },
        meal_slot: { ...MealSlot, description: 'Default: inferred from local time via user preference.' },
        title: { type: 'string', maxLength: 120 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: obj(
            {
              food_id: Uuid,
              text: {
                type: 'string',
                minLength: 1,
                maxLength: 120,
                description: "Food phrase as the user said it, without the quantity (e.g. 'cooked rice').",
              },
              quantity: Quantity,
              unit: MassOrHouseholdUnit,
              preparation_state: { ...PrepState, description: 'Only if the user stated it.' },
            },
            ['quantity', 'unit'],
            { oneOf: [{ required: ['food_id'] }, { required: ['text'] }] },
          ),
        },
      },
      ['items'],
    ),
    annotations: ann(true, false, false, false),
    requiredScopes: all('nutrition:write'),
    baseTier: tier(0),
  },
  {
    name: 'meals_commit_log',
    title: 'Save a previewed meal',
    description:
      'Commit a meal preview. commit_tier=1 commits immediately; commit_tier=2 returns confirmation_required + confirm_token, call again with the same arguments plus confirm_token.',
    inputSchema: obj(
      {
        preview_token: PreviewToken,
        idempotency_key: IdempotencyKey,
        resolutions: {
          type: 'array',
          maxItems: 20,
          description: "Required for items that were ambiguous; each pick must be one of the preview's candidates.",
          items: obj({ item_index: { type: 'integer', minimum: 0 }, food_id: Uuid }, ['item_index', 'food_id']),
        },
        confirm_token: ConfirmToken,
      },
      ['preview_token', 'idempotency_key'],
    ),
    annotations: ann(false, false, true, false),
    requiredScopes: all('nutrition:write'),
    baseTier: (a) => (Array.isArray(rec(a).resolutions) && (rec(a).resolutions as unknown[]).length > 0 ? 2 : 1),
  },
  {
    name: 'meals_revise',
    title: 'Revise a logged meal',
    description:
      'Change quantities, add/remove/swap items, move slot/time, or delete the entry. First call returns a before/after preview and confirm_token; call again with identical arguments plus confirm_token to commit. Creates a new immutable revision.',
    inputSchema: obj(
      {
        meal_entry_id: Uuid,
        expected_revision: { type: 'integer', minimum: 1 },
        reason: { type: 'string', maxLength: 500 },
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            oneOf: [
              obj({ op: { const: 'set_quantity' }, item_id: Uuid, quantity: Quantity, unit: MassOrHouseholdUnit }, ['op', 'item_id', 'quantity', 'unit']),
              obj({ op: { const: 'remove_item' }, item_id: Uuid }, ['op', 'item_id']),
              obj({ op: { const: 'add_item' }, food_id: Uuid, quantity: Quantity, unit: MassOrHouseholdUnit }, ['op', 'food_id', 'quantity', 'unit']),
              obj({ op: { const: 'swap_food' }, item_id: Uuid, food_id: Uuid }, ['op', 'item_id', 'food_id']),
              obj({ op: { const: 'set_meal_slot' }, meal_slot: MealSlot }, ['op', 'meal_slot']),
              obj({ op: { const: 'set_logged_at' }, logged_at: Instant }, ['op', 'logged_at']),
              obj({ op: { const: 'delete_entry' } }, ['op']),
            ],
          },
        },
        confirm_token: ConfirmToken,
        idempotency_key: { ...IdempotencyKey, description: 'Required when confirm_token is present.' },
      },
      ['meal_entry_id', 'expected_revision', 'changes'],
    ),
    annotations: ann(false, true, true, false),
    requiredScopes: all('nutrition:write'),
    baseTier: (a) => {
      const changes = rec(a).changes;
      return Array.isArray(changes) && changes.some((c) => rec(c).op === 'delete_entry') ? 3 : 2;
    },
  },
  {
    name: 'meals_undo',
    title: 'Undo the latest change to a meal',
    description: 'Undo revision n by appending revision n+1 (operation=undo). Undoing revision 1 soft-deletes the entry.',
    inputSchema: obj(
      {
        meal_entry_id: Uuid,
        revision_number: { type: 'integer', minimum: 1, description: "Must equal the entry's current revision." },
        idempotency_key: IdempotencyKey,
      },
      ['meal_entry_id', 'revision_number', 'idempotency_key'],
    ),
    annotations: ann(false, true, true, false),
    requiredScopes: all('nutrition:write'),
    baseTier: tier(1),
  },
  {
    name: 'meals_query',
    title: 'Read diary',
    description: 'Read diary days, entries, totals and logging completeness (max 93-day range; default today).',
    inputSchema: obj({
      date_from: LocalDate,
      date_to: LocalDate,
      meal_entry_id: Uuid,
      meal_slot: MealSlot,
      include_items: { type: 'boolean', default: true },
      include_revisions: { type: 'boolean', default: false },
      include_deleted: { type: 'boolean', default: false },
    }),
    annotations: ann(true, false, true, false),
    requiredScopes: all('nutrition:read'),
    baseTier: tier(0),
  },
  {
    name: 'body_metrics_log',
    title: 'Log or void a body measurement',
    description: 'op=log records a measurement (Tier 1). op=void is a two-call confirm (Tier 2).',
    inputSchema: obj(
      {
        op: { enum: ['log', 'void'] },
        metric: {
          enum: ['body_weight', 'body_fat_pct', 'waist', 'hips', 'chest', 'neck', 'upper_arm', 'forearm', 'thigh', 'calf', 'resting_heart_rate'],
        },
        value: { type: 'number', exclusiveMinimum: 0 },
        unit: { enum: ['kg', 'lb', 'st', 'cm', 'in', 'pct', 'bpm'] },
        measured_at: Instant,
        side: { enum: ['left', 'right', 'none'], default: 'none' },
        context: obj({ fasted: { type: 'boolean' }, post_void: { type: 'boolean' }, clothing: { enum: ['none', 'light', 'full'] } }),
        measurement_id: Uuid,
        reason: { type: 'string', maxLength: 200 },
        confirm_token: ConfirmToken,
        idempotency_key: {
          ...IdempotencyKey,
          description: "Required on commit (op='log', or op='void' with confirm_token); omitted on Tier-2 preview.",
        },
      },
      ['op'],
      {
        oneOf: [
          { properties: { op: { const: 'log' } }, required: ['metric', 'value', 'unit', 'idempotency_key'] },
          { properties: { op: { const: 'void' } }, required: ['measurement_id', 'reason', 'confirm_token', 'idempotency_key'] },
          { properties: { op: { const: 'void' } }, required: ['measurement_id', 'reason'], not: { required: ['confirm_token'] } },
        ],
      },
    ),
    annotations: ann(false, true, true, false),
    requiredScopes: all('metrics:write'),
    baseTier: (a) => (rec(a).op === 'void' ? 2 : 1),
  },
  {
    name: 'body_metrics_trends',
    title: 'Weight trend & adaptive TDEE (estimates)',
    description: 'EWMA/Kalman trend, weekly rate with CI, optional adaptive TDEE (needs nutrition:read; otherwise tdee=null + SCOPE_LIMITED_RESULT).',
    inputSchema: obj({
      metric: { enum: ['body_weight', 'body_fat_pct', 'waist'], default: 'body_weight' },
      date_from: LocalDate,
      date_to: LocalDate,
      method: { enum: ['kalman', 'ewma', 'both'], default: 'ewma' },
      include_tdee: { type: 'boolean', default: false },
      unit: { enum: ['kg', 'lb', 'cm', 'in', 'pct'] },
    }),
    annotations: ann(true, false, true, false),
    requiredScopes: all('metrics:read'),
    baseTier: tier(0),
  },
  {
    name: 'exercises_search',
    title: 'Search exercises',
    description: 'Search the exercise catalogue (and your custom exercises) with load modes and last-performed hints.',
    inputSchema: obj({
      query: { type: 'string', maxLength: 120 },
      movement_pattern: { type: 'string' },
      equipment: { type: 'string' },
      include_variants: { type: 'boolean', default: true },
      limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
    }),
    annotations: ann(true, false, true, false),
    requiredScopes: all('training:read'),
    baseTier: tier(0),
  },
  {
    name: 'workout_start',
    title: 'Start a workout',
    description: 'Start the next planned session, a specific template day, or an ad-hoc workout.',
    inputSchema: obj(
      {
        next_planned: { const: true, description: "Start the next session per the active template's drift_policy." },
        template_day_id: Uuid,
        ad_hoc_title: { type: 'string', minLength: 1, maxLength: 120 },
        started_at: Instant,
        bodyweight_ref: obj({ value: { type: 'number', exclusiveMinimum: 0 }, unit: LoadUnit }, ['value', 'unit']),
        idempotency_key: IdempotencyKey,
      },
      ['idempotency_key'],
      { oneOf: [{ required: ['next_planned'] }, { required: ['template_day_id'] }, { required: ['ad_hoc_title'] }] },
    ),
    annotations: ann(false, false, true, false),
    requiredScopes: all('training:write'),
    baseTier: tier(1),
  },
  {
    name: 'workout_log_sets',
    title: 'Add, update or remove sets',
    description: 'Tier 1 in an in_progress session; Tier 2 (confirm_token) in a completed session.',
    inputSchema: obj(
      {
        session_id: Uuid,
        op: { enum: ['add', 'update', 'remove'] },
        sets: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          items: obj(
            {
              client_set_id: { ...Uuid, description: 'Client-generated; dedupes retries.' },
              set_id: { ...Uuid, description: 'Required for op=update.' },
              exercise_id: Uuid,
              variant_id: Uuid,
              block_index: { type: 'integer', minimum: 0 },
              set_index: { type: 'integer', minimum: 0 },
              set_type: SetType,
              load_mode: LoadMode,
              load: obj(
                { value: { type: 'number', exclusiveMinimum: 0, maximum: 2000 }, unit: LoadUnit },
                ['value', 'unit'],
                {
                  description:
                    'external: bar/machine load; weighted_bodyweight: ADDED load; assisted_bodyweight: ASSISTANCE magnitude (positive); omit for bodyweight_only.',
                },
              ),
              reps: { type: 'integer', minimum: 0, maximum: 1000 },
              rir: { type: 'number', minimum: 0, maximum: 10, multipleOf: 0.5 },
              duration_s: { type: 'integer', minimum: 1, maximum: 86400 },
              distance: Distance,
              completed_at: Instant,
              notes: { type: 'string', maxLength: 300 },
            },
            ['client_set_id', 'exercise_id', 'load_mode'],
          ),
        },
        remove_set_ids: { type: 'array', items: Uuid, maxItems: 30 },
        confirm_token: ConfirmToken,
        idempotency_key: {
          ...IdempotencyKey,
          description: 'Required on commit (in_progress session, or completed session with confirm_token); omitted on Tier-2 preview.',
        },
      },
      ['session_id', 'op'],
    ),
    annotations: ann(false, true, true, false),
    requiredScopes: all('training:write'),
    // Completed-session edits escalate to Tier 2 server-side (session state is known only to the app).
    baseTier: tier(1),
  },
  {
    name: 'workout_finish',
    title: 'Finish (or abandon / reopen) a workout',
    description: 'finish advances the template cycle; reopen (within 24 h) is the undo; abandon is allowed when no sets are logged.',
    inputSchema: obj(
      {
        session_id: Uuid,
        action: { enum: ['finish', 'abandon', 'reopen'], default: 'finish' },
        ended_at: Instant,
        session_rpe: { type: 'number', minimum: 1, maximum: 10 },
        notes: { type: 'string', maxLength: 2000 },
        idempotency_key: IdempotencyKey,
      },
      ['session_id', 'idempotency_key'],
    ),
    annotations: ann(false, false, true, false),
    requiredScopes: all('training:write'),
    baseTier: tier(1),
  },
  {
    name: 'progress_summary',
    title: 'Progress summary (grounded)',
    description:
      'Deterministic summary computed from stored records only. Sections the token lacks scopes for are omitted (warning SCOPE_LIMITED_RESULT). Observations vs estimates are labelled; correlations are not causal claims; not medical advice.',
    inputSchema: obj({
      period: { enum: ['today', 'week', 'month', 'custom'], default: 'week' },
      date_from: LocalDate,
      date_to: LocalDate,
      sections: {
        type: 'array',
        uniqueItems: true,
        items: { enum: ['nutrition', 'body', 'training', 'goals', 'profile', 'streaks'] },
        default: ['nutrition', 'body', 'training', 'goals', 'profile', 'streaks'],
      },
    }),
    annotations: ann(true, false, true, false),
    requiredScopes: () => ({ anyOf: ['nutrition:read', 'metrics:read', 'training:read', 'goals:read', 'profile:read'] }),
    baseTier: tier(0),
  },
  {
    name: 'goals_get',
    title: 'Read goals and pending proposals',
    description: 'Active goals, pending proposals and optional history.',
    inputSchema: obj({
      kinds: { type: 'array', items: { enum: ['body_weight', 'nutrition_targets', 'training_frequency', 'body_measurement'] } },
      include_history: { type: 'boolean', default: false },
      as_of: LocalDate,
    }),
    annotations: ann(true, false, true, false),
    requiredScopes: all('goals:read'),
    baseTier: tier(0),
  },
  {
    name: 'goals_propose_update',
    title: 'Propose a goal change (requires approval in Cadence)',
    description: 'Creates a PROPOSAL. It never changes active goals. The user must approve it inside Cadence. Return approve_url to the user.',
    inputSchema: obj(
      {
        kind: { enum: ['body_weight', 'nutrition_targets', 'training_frequency', 'body_measurement'] },
        effective_from: LocalDate,
        changes: obj(
          {
            target_weight_kg: { type: 'number', minimum: 20, maximum: 400 },
            target_rate_kg_per_week: { type: 'number', minimum: -1.5, maximum: 1.5 },
            energy_kcal: { type: 'number', exclusiveMinimum: 800, maximum: 10000 },
            protein_g: { type: 'number', minimum: 0 },
            carbohydrate_g: { type: 'number', minimum: 0 },
            fat_g: { type: 'number', minimum: 0 },
            fiber_g: { type: 'number', minimum: 0 },
            sessions_per_week: { type: 'integer', minimum: 0, maximum: 21 },
            measurement_metric: { enum: ['waist', 'hips', 'chest', 'neck', 'upper_arm', 'forearm', 'thigh', 'calf', 'body_fat_pct'] },
            target_value: { type: 'number', exclusiveMinimum: 0, maximum: 500 },
            unit: { enum: ['cm', 'in', 'pct'] },
          },
          [],
          { minProperties: 1 },
        ),
        rationale: { type: 'string', minLength: 10, maxLength: 500 },
        idempotency_key: IdempotencyKey,
      },
      ['kind', 'changes', 'rationale', 'idempotency_key'],
    ),
    annotations: ann(false, false, true, false),
    requiredScopes: all('goals:write'),
    baseTier: tier(3),
  },
  {
    name: 'preferences_manage',
    title: 'Read preferences / manage food aliases',
    description:
      'get / list_aliases (profile:read); set allow-listed nutrition display keys (nutrition:write); propose_alias creates an Inbox proposal (nutrition:write, Tier 3).',
    inputSchema: obj(
      {
        action: { enum: ['get', 'list_aliases', 'set', 'propose_alias'] },
        keys: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        key: {
          enum: ['nutrition.default_meal_slot_by_hour', 'nutrition.show_micronutrients', 'nutrition.preferred_sources'],
          description: 'MCP may only set allow-listed nutrition display keys. agent.*, notifications.*, security and unit keys are UI-only.',
        },
        value: {},
        alias: { type: 'string', minLength: 1, maxLength: 120 },
        food_id: Uuid,
        default_grams: { type: 'number', exclusiveMinimum: 0, maximum: 5000 },
        default_preparation_state: PrepState,
        idempotency_key: IdempotencyKey,
      },
      ['action'],
      {
        oneOf: [
          { properties: { action: { const: 'get' } } },
          { properties: { action: { const: 'list_aliases' } } },
          { properties: { action: { const: 'set' } }, required: ['key', 'value', 'idempotency_key'] },
          { properties: { action: { const: 'propose_alias' } }, required: ['alias', 'food_id', 'idempotency_key'] },
        ],
      },
    ),
    annotations: ann(false, false, true, false),
    requiredScopes: (a) => {
      const action = rec(a).action;
      return action === 'set' || action === 'propose_alias' ? { allOf: ['nutrition:write'] } : { allOf: ['profile:read'] };
    },
    baseTier: (a) => {
      const action = rec(a).action;
      return action === 'set' ? 1 : action === 'propose_alias' ? 3 : 0;
    },
  },
  {
    name: 'cardio_log',
    title: 'Log, update or delete a cardio activity',
    description: 'log is Tier 1; update is Tier 2 (confirm_token); delete is Tier 3 (explicit in-app confirmation).',
    inputSchema: obj(
      {
        op: { enum: ['log', 'update', 'delete'] },
        cardio_activity_id: Uuid,
        session_id: { ...Uuid, description: 'Optional parent workout_session.' },
        activity_type: ActivityType,
        started_at: Instant,
        duration_s: { type: 'integer', minimum: 1, maximum: 172800 },
        distance: Distance,
        avg_heart_rate: { type: 'integer', minimum: 25, maximum: 250 },
        max_heart_rate: { type: 'integer', minimum: 25, maximum: 250 },
        rpe: { type: 'number', minimum: 1, maximum: 10 },
        notes: { type: 'string', maxLength: 1000 },
        confirm_token: ConfirmToken,
        idempotency_key: IdempotencyKey,
      },
      ['op'],
      {
        oneOf: [
          { properties: { op: { const: 'log' } }, required: ['activity_type', 'duration_s', 'idempotency_key'] },
          { properties: { op: { const: 'update' } }, required: ['cardio_activity_id', 'confirm_token', 'idempotency_key'] },
          { properties: { op: { const: 'delete' } }, required: ['cardio_activity_id', 'confirm_token', 'idempotency_key'] },
        ],
      },
    ),
    annotations: ann(false, true, true, false),
    requiredScopes: all('training:write'),
    baseTier: (a) => {
      const op = rec(a).op;
      return op === 'delete' ? 3 : op === 'update' ? 2 : 1;
    },
  },
  {
    name: 'cardio_query',
    title: 'Query cardio activities and deterministic pace/HR rollups',
    description: 'List cardio activities and deterministic rollups (max 366-day range).',
    inputSchema: obj({
      date_from: LocalDate,
      date_to: LocalDate,
      activity_type: ActivityType,
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
    }),
    annotations: ann(true, false, true, false),
    requiredScopes: all('training:read'),
    baseTier: tier(0),
  },
  {
    name: 'training_program_manage',
    title: 'Manage workout programs',
    description: 'List or inspect workout routines and starter presets. Install, create, edit, activate, advance or archive a routine. Archiving requires confirmation.',
    inputSchema: obj({
      action: { enum: ['list', 'get', 'install_preset', 'create', 'update', 'activate', 'advance', 'archive'] },
      template_id: Uuid,
      preset_id: { type: 'string', minLength: 1, maxLength: 60 },
      include_presets: { type: 'boolean', default: true },
      name: { type: 'string', minLength: 1, maxLength: 120 },
      description: { type: ['string', 'null'], maxLength: 2000 },
      schedule_mode: { enum: ['rotating_cycle', 'weekly_fixed', 'unscheduled'] },
      cycle_span_days: { type: 'integer', minimum: 1, maximum: 56 },
      drift_policy: { enum: ['sequence_preserving', 'calendar_locked', 'catch_up_window'] },
      catch_up_window_days: { type: ['integer', 'null'], minimum: 1, maximum: 7 },
      activate: { type: 'boolean' },
      advance_direction: { enum: ['next', 'previous'] },
      set_next_cycle_position: { type: 'integer', minimum: 1, maximum: 28 },
      days: {
        type: 'array', minItems: 1, maxItems: 28,
        items: obj({
          name: { type: 'string', minLength: 1, maxLength: 80 },
          focus: { type: ['string', 'null'], maxLength: 120 },
          day_offset: { type: ['integer', 'null'], minimum: 0, maximum: 55 },
          estimated_duration_min: { type: ['integer', 'null'], minimum: 1, maximum: 600 },
          planned_exercises: {
            type: 'array', maxItems: 30,
            items: obj({
              exercise_id: Uuid,
              exercise_slug: { type: 'string', maxLength: 80 },
              exercise_name: { type: 'string', minLength: 1, maxLength: 120 },
              variant_id: { type: ['string', 'null'], format: 'uuid' },
              sets: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
              reps: { type: ['integer', 'null'], minimum: 1, maximum: 100 },
              reps_min: { type: ['integer', 'null'], minimum: 1, maximum: 100 },
              reps_max: { type: ['integer', 'null'], minimum: 1, maximum: 100 },
              duration_s: { type: ['integer', 'null'], minimum: 1, maximum: 7200 },
              target_rir: { type: ['number', 'null'], minimum: 0, maximum: 10 },
              rest_s: { type: ['integer', 'null'], minimum: 10, maximum: 600 },
              superset_group: { type: ['string', 'null'], maxLength: 16 },
              notes: { type: ['string', 'null'], maxLength: 300 },
              load_mode: LoadMode,
            }),
          },
        }, ['name', 'planned_exercises']),
      },
      confirm_token: ConfirmToken,
      idempotency_key: IdempotencyKey,
    }, ['action']),
    annotations: ann(false, true, true, false),
    requiredScopes: (a) => {
      const { action } = rec(a);
      return { allOf: action === 'list' || action === 'get' ? ['training:read'] : ['training:write'] };
    },
    baseTier: (a) => {
      const { action } = rec(a);
      return action === 'list' || action === 'get' ? 0 : action === 'archive' ? 2 : 1;
    },
  },
];

export const CADENCE_TOOL_NAMES = CADENCE_TOOL_CATALOG.map((t) => t.name);

export function getToolDescriptor(name: string, catalog: readonly McpToolDescriptor[] = CADENCE_TOOL_CATALOG): McpToolDescriptor | undefined {
  return catalog.find((t) => t.name === name);
}

/** Scopes missing for a call, for `WWW-Authenticate: insufficient_scope` step-up. */
export function missingScopes(requirement: ScopeRequirement, granted: readonly string[]): McpScope[] {
  const missing: McpScope[] = [];
  for (const s of requirement.allOf ?? []) if (!granted.includes(s)) missing.push(s);
  if (requirement.anyOf && requirement.anyOf.length > 0 && !requirement.anyOf.some((s) => granted.includes(s))) {
    missing.push(...requirement.anyOf);
  }
  return missing;
}
