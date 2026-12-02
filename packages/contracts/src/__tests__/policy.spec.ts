import { describe, expect, it } from 'vitest';
import {
  auditStrictSchema,
  CadenceError,
  DEFAULT_POLICY_FACTS,
  effectiveTier,
  ERROR_CODES,
  getToolDescriptors,
  listToolDescriptors,
  parseScopeString,
  parseToolInput,
  requiredScopesFor,
  SCOPES,
  tierDisposition,
  TOOL_NAMES,
  TOOLS,
  type PolicyContext,
  type PolicyFacts,
  type ToolName,
} from '../index';

const U1 = '0193f1b0-7c2e-7aa1-9e51-3c6d2f0a1b11';
const U2 = '0193f1b0-7c2f-7d10-8a00-000000000001';
const IDEM = '01JDXK7Q2M3N4P5R6S7T8V9W0A';
const PV = `pv_${'a'.repeat(40)}`;
const CF = `cf_${'b'.repeat(40)}`;

/** One minimal valid input per tool. */
const VALID: Record<ToolName, unknown> = {
  foods_search: { query: 'cooked rice' },
  food_inspect: { food_id: U1 },
  meals_preview_log: {
    items: [
      { text: 'cooked rice', quantity: 180, unit: 'g', preparation_state: 'cooked' },
      { text: 'chicken', quantity: 150, unit: 'g' },
    ],
  },
  meals_commit_log: { preview_token: PV, idempotency_key: IDEM },
  meals_revise: {
    meal_entry_id: U1,
    expected_revision: 1,
    changes: [{ op: 'set_quantity', item_id: U2, quantity: 250, unit: 'g' }],
  },
  meals_undo: { meal_entry_id: U1, revision_number: 2, idempotency_key: IDEM },
  meals_query: { date_from: '2026-11-01', date_to: '2026-11-30' },
  body_metrics_log: { op: 'log', metric: 'body_weight', value: 78.4, unit: 'kg', idempotency_key: IDEM },
  body_metrics_trends: { include_tdee: true, method: 'both' },
  exercises_search: { query: 'pull-up' },
  workout_start: { next_planned: true, idempotency_key: IDEM },
  workout_log_sets: {
    session_id: U1,
    op: 'add',
    idempotency_key: IDEM,
    sets: [{ client_set_id: U2, exercise_id: U1, load_mode: 'weighted_bodyweight', load: { value: 25, unit: 'lb' }, reps: 6, rir: 1.5 }],
  },
  workout_finish: { session_id: U1, idempotency_key: IDEM },
  progress_summary: {},
  goals_get: {},
  goals_propose_update: {
    kind: 'nutrition_targets',
    changes: { energy_kcal: 2350 },
    rationale: 'Trend shows slower loss than planned this month.',
    idempotency_key: IDEM,
  },
  preferences_manage: { action: 'get' },
  cardio_log: { op: 'log', activity_type: 'run', duration_s: 1920, distance: { value: 6.4, unit: 'km' }, idempotency_key: IDEM },
  cardio_query: { date_from: '2026-11-01' },
  training_program_manage: { action: 'list' },
  foods_manage: { action: 'create', name: 'Toast', nutrients: { energy_kcal: 250 }, is_estimated: true },
  recipes_manage: { action: 'create', name: 'Breakfast', ingredients: [{ food_id: U1, quantity: 80 }], alias: 'weekday toast' },
  exercises_manage: { action: 'add_variant', exercise_id: U1, name: 'Wide grip', grip: 'pronated' },
  workouts_query: { action: 'exercise_history', exercise_name: 'Reverse Nordic Curl' },
};

/** One invalid input per tool (violates a documented rule). */
const INVALID: Record<ToolName, unknown> = {
  foods_search: { query: 'rice', barcode: '0123456789012' }, // exactly one of query/barcode
  food_inspect: { food_id: 'not-a-uuid' },
  meals_preview_log: { items: [{ food_id: U1, text: 'rice', quantity: 1, unit: 'cup' }] }, // food_id XOR text
  meals_commit_log: { preview_token: 'nope', idempotency_key: IDEM },
  meals_revise: { meal_entry_id: U1, expected_revision: 1, changes: [{ op: 'delete_entry' }], confirm_token: CF }, // idem required w/ confirm
  meals_undo: { meal_entry_id: U1, revision_number: 0, idempotency_key: IDEM },
  meals_query: { include_items: 'yes' },
  body_metrics_log: { op: 'log', metric: 'waist', value: 82, unit: 'kg', idempotency_key: IDEM }, // unit/metric mismatch
  body_metrics_trends: { method: 'median' },
  exercises_search: { limit: 50 },
  workout_start: { next_planned: true, ad_hoc_title: 'x', idempotency_key: IDEM }, // exactly one mode
  workout_log_sets: {
    session_id: U1,
    op: 'add',
    idempotency_key: IDEM,
    sets: [{ client_set_id: U2, exercise_id: U1, load_mode: 'bodyweight_only', load: { value: 10, unit: 'kg' }, reps: 10 }],
  },
  workout_finish: { session_id: U1 }, // idempotency_key required
  progress_summary: { period: 'custom' }, // custom needs range
  goals_get: { kinds: ['body_fat'] },
  goals_propose_update: {
    kind: 'nutrition_targets',
    changes: { energy_kcal: 800 }, // hard floor: must be > 800
    rationale: 'Aggressive cut proposal for testing.',
    idempotency_key: IDEM,
  },
  preferences_manage: { action: 'set', key: 'agent.auto_execute_tier1', value: true, idempotency_key: IDEM }, // not allow-listed
  cardio_log: { op: 'log', activity_type: 'run', duration_s: 600, avg_heart_rate: 170, max_heart_rate: 150, idempotency_key: IDEM },
  cardio_query: { limit: 0 },
  training_program_manage: { action: 'archive', template_id: U1, confirm_token: CF },
  foods_manage: { action: 'create', name: 'Toast', basis: 'per_serving', nutrients: { energy_kcal: 80 } },
  recipes_manage: { action: 'update', recipe_id: U1 },
  exercises_manage: { action: 'update', exercise_id: U1, grip: 'pronated' },
  workouts_query: { action: 'exercise_history', exercise_id: U1, exercise_name: 'Reverse Nordic Curl' },
};

describe('tool catalogue', () => {
  it('has exactly the 24 documented tools', () => {
    expect(TOOL_NAMES).toHaveLength(24);
    expect(Object.keys(TOOLS).sort()).toEqual([...TOOL_NAMES].sort());
    expect(listToolDescriptors()).toHaveLength(24);
  });

  it('defines exactly 9 scopes and 20 error codes', () => {
    expect(SCOPES).toHaveLength(9);
    expect(ERROR_CODES).toHaveLength(20);
    expect(parseScopeString('nutrition:read bogus nutrition:read goals:write')).toEqual(['nutrition:read', 'goals:write']);
  });

  it.each(TOOL_NAMES)('%s: accepts a valid input and rejects an invalid one', (name) => {
    expect(parseToolInput(name, VALID[name]).success).toBe(true);
    expect(parseToolInput(name, INVALID[name]).success).toBe(false);
  });

  it.each(TOOL_NAMES)('%s: rejects unknown properties (strict objects)', (name) => {
    const input = { ...(VALID[name] as object), injected_field: 'x' };
    expect(parseToolInput(name, input).success).toBe(false);
  });

  it.each(TOOL_NAMES)('%s: publishes a self-contained, strict JSON Schema 2020-12 descriptor', (name) => {
    const d = getToolDescriptors()[name];
    expect(d.inputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(d.outputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(d.inputSchema.type).toBe('object');
    expect(d.inputSchema.additionalProperties).toBe(false);
    expect(auditStrictSchema(d.inputSchema)).toEqual([]);
    expect(auditStrictSchema(d.outputSchema)).toEqual([]);
    expect(JSON.stringify(d.inputSchema)).not.toContain('$ref');
    expect(Array.isArray(d.outputSchema.anyOf)).toBe(true); // anyOf [ErrorEnvelope, Success]
    expect(d.annotations.openWorldHint).toBe(name === 'foods_search' || name === 'food_inspect');
  });

  it('mirrors cross-field rules as JSON Schema oneOf', () => {
    const d = getToolDescriptors();
    expect(d.foods_search.inputSchema.oneOf).toEqual([{ required: ['query'] }, { required: ['barcode'] }]);
    expect(d.workout_start.inputSchema.oneOf).toHaveLength(3);
    expect(d.body_metrics_log.inputSchema.oneOf).toHaveLength(3);
  });

  it('uses server-side conditional validation for management actions and meal recipe references', () => {
    const descriptors = getToolDescriptors();
    for (const name of ['foods_manage', 'recipes_manage', 'exercises_manage', 'workouts_query'] as const) {
      expect(JSON.stringify(descriptors[name].inputSchema)).not.toContain('"oneOf"');
    }
    const fromRecipe = { recipe_id: U1, quantity: 1, unit: 'serving' };
    expect(parseToolInput('meals_preview_log', { items: [fromRecipe] }).success).toBe(true);
    expect(parseToolInput('meals_preview_log', { items: [{ ...fromRecipe, food_id: U2 }] }).success).toBe(false);
    expect(parseToolInput('training_program_manage', { action: 'duplicate', template_id: U1 }).success).toBe(true);
  });

  it('resolves management scopes and risk tiers per action', () => {
    const cases = [
      ['foods_manage', 'recent', 'nutrition:read', 0],
      ['foods_manage', 'list_custom', 'nutrition:read', 0],
      ['foods_manage', 'create', 'nutrition:write', 1],
      ['foods_manage', 'update', 'nutrition:write', 2],
      ['foods_manage', 'archive', 'nutrition:write', 2],
      ['recipes_manage', 'list', 'nutrition:read', 0],
      ['recipes_manage', 'get', 'nutrition:read', 0],
      ['recipes_manage', 'create', 'nutrition:write', 1],
      ['recipes_manage', 'update', 'nutrition:write', 1],
      ['recipes_manage', 'archive', 'nutrition:write', 2],
      ['exercises_manage', 'get', 'training:read', 0],
      ['exercises_manage', 'create', 'training:write', 1],
      ['exercises_manage', 'add_variant', 'training:write', 1],
      ['exercises_manage', 'update', 'training:write', 2],
      ['workouts_query', 'exercise_history', 'training:read', 0],
    ] as const;
    for (const [name, action, scope, tier] of cases) {
      expect(requiredScopesFor(name, { action }).allOf).toEqual([scope]);
      expect(effectiveTier(TOOLS[name] as never, { action } as never, { channel: 'mcp' }, DEFAULT_POLICY_FACTS)).toBe(tier);
    }
  });

  it('outputs validate both success and error envelopes', () => {
    const out = TOOLS.meals_undo.output;
    expect(out.safeParse({ status: 'committed', meal_entry_id: U1, revision_number: 3, undid_revision: 2, entry_status: 'active' }).success).toBe(true);
    const err = new CadenceError('UNDO_NOT_AVAILABLE', 'not latest', { details: { current_revision: 3 } }).toEnvelope();
    expect(out.safeParse(err).success).toBe(true);
    expect(err.error.retryable).toBe(false);
  });

  it('validates planned exercise identifiers and rep ranges for program writes', () => {
    const args = (plannedExercise: unknown) => ({
      action: 'create', name: 'Routine', days: [{ name: 'Day 1', planned_exercises: [plannedExercise] }],
    });
    expect(parseToolInput('training_program_manage', args({ exercise_name: 'New exercise', reps_min: 8, reps_max: 12, rest_s: 90 }))).toMatchObject({
      success: true, data: { include_presets: true, days: [{ planned_exercises: [{ sets: 3 }] }] },
    });
    expect(parseToolInput('training_program_manage', args({ sets: 3 })).success).toBe(false);
    expect(parseToolInput('training_program_manage', args({ exercise_name: 'Plank', reps_min: 12, reps_max: 8 })).success).toBe(false);
    expect(requiredScopesFor('training_program_manage', { action: 'list' }).allOf).toEqual(['training:read']);
    expect(requiredScopesFor('training_program_manage', { action: 'archive' }).allOf).toEqual(['training:write']);
  });

  it('resolves action-dependent scopes', () => {
    expect(requiredScopesFor('preferences_manage', { action: 'get' }).allOf).toEqual(['profile:read']);
    expect(requiredScopesFor('preferences_manage', { action: 'propose_alias' }).allOf).toEqual(['nutrition:write']);
    expect(requiredScopesFor('progress_summary', {}).anyOf).toEqual(['nutrition:read', 'metrics:read', 'training:read', 'goals:read', 'profile:read']);
    expect(requiredScopesFor('meals_commit_log', {}).allOf).toEqual(['nutrition:write']);
  });
});

describe('base tiers', () => {
  const mcp: PolicyContext = { channel: 'mcp' };
  const agent: PolicyContext = { channel: 'agent' };
  const f = DEFAULT_POLICY_FACTS;
  const parsed = <N extends ToolName>(n: N, v: unknown) => {
    const r = parseToolInput(n, v);
    if (!r.success) throw new Error(JSON.stringify(r.issues));
    return r.data;
  };

  it('matches the 04 §5.3 tier table', () => {
    expect(TOOLS.foods_search.baseTier(parsed('foods_search', VALID.foods_search), mcp, f)).toBe(0);
    expect(TOOLS.meals_commit_log.baseTier(parsed('meals_commit_log', VALID.meals_commit_log), mcp, f)).toBe(1);
    expect(
      TOOLS.meals_commit_log.baseTier(
        parsed('meals_commit_log', { preview_token: PV, idempotency_key: IDEM, resolutions: [{ item_index: 1, food_id: U1 }] }),
        mcp,
        f,
      ),
    ).toBe(2);
    expect(TOOLS.meals_revise.baseTier(parsed('meals_revise', VALID.meals_revise), mcp, f)).toBe(2);
    expect(
      TOOLS.meals_revise.baseTier(parsed('meals_revise', { meal_entry_id: U1, expected_revision: 1, changes: [{ op: 'delete_entry' }] }), mcp, f),
    ).toBe(3);
    const voidIn = parsed('body_metrics_log', { op: 'void', measurement_id: U1, reason: 'scale glitch' });
    expect(TOOLS.body_metrics_log.baseTier(voidIn, mcp, f)).toBe(2);
    expect(TOOLS.body_metrics_log.baseTier(voidIn, mcp, { ...f, voidIsRecentOwnUndo: true })).toBe(1);
    const sets = parsed('workout_log_sets', VALID.workout_log_sets);
    expect(TOOLS.workout_log_sets.baseTier(sets, mcp, f)).toBe(1);
    expect(TOOLS.workout_log_sets.baseTier(sets, mcp, { ...f, targetSessionCompleted: true })).toBe(2);
    expect(TOOLS.goals_propose_update.baseTier(parsed('goals_propose_update', VALID.goals_propose_update), mcp, f)).toBe(3);
    const alias = parsed('preferences_manage', { action: 'propose_alias', alias: 'my rice', food_id: U1, idempotency_key: IDEM });
    expect(TOOLS.preferences_manage.baseTier(alias, mcp, f)).toBe(3);
    expect(TOOLS.preferences_manage.baseTier(alias, agent, f)).toBe(1);
    expect(TOOLS.cardio_log.baseTier(parsed('cardio_log', VALID.cardio_log), mcp, f)).toBe(1);
    expect(TOOLS.cardio_log.baseTier(parsed('cardio_log', { op: 'update', cardio_activity_id: U1 }), mcp, f)).toBe(2);
    expect(TOOLS.cardio_log.baseTier(parsed('cardio_log', { op: 'delete', cardio_activity_id: U1 }), mcp, f)).toBe(3);
  });
});

describe('preferences_manage allow-list, bounds and tiers', () => {
  const mcp: PolicyContext = { channel: 'mcp' };
  const agent: PolicyContext = { channel: 'agent' };
  const f = DEFAULT_POLICY_FACTS;
  const set = (key: string, value: unknown) => parseToolInput('preferences_manage', { action: 'set', key, value, idempotency_key: IDEM });

  it('keeps agent.*, notifications.*, security and unit keys UI-only', () => {
    for (const key of ['agent.auto_execute_tier1', 'notifications.daily_digest', 'security.mfa_required', 'units.fluid_unit', 'ui.units', 'training.rest_timer_s']) {
      expect(set(key, true).success, key).toBe(false);
    }
  });

  it.each([
    ['hydration.target_ml', 500, true],
    ['hydration.target_ml', 3000, true],
    ['hydration.target_ml', 10000, true],
    ['hydration.target_ml', 499, false],
    ['hydration.target_ml', 10001, false],
    ['hydration.target_ml', 2500.5, false],
    ['hydration.target_ml', '3000', false],
    ['training.rest_timer_default_s', 15, true],
    ['training.rest_timer_default_s', 90, true],
    ['training.rest_timer_default_s', 600, true],
    ['training.rest_timer_default_s', 14, false],
    ['training.rest_timer_default_s', 601, false],
    ['training.rest_timer_default_s', 90.5, false],
  ])('%s = %s → valid %s', (key, value, ok) => {
    expect(set(key, value).success).toBe(ok);
  });

  it('requires Tier-2 confirmation for the water target and rest timer, Tier 1 for display keys', () => {
    const parsed = (key: string, value: unknown) => {
      const r = set(key, value);
      if (!r.success) throw new Error(JSON.stringify(r.issues));
      return r.data;
    };
    for (const ch of [mcp, agent]) {
      expect(TOOLS.preferences_manage.baseTier(parsed('hydration.target_ml', 3000), ch, f)).toBe(2);
      expect(TOOLS.preferences_manage.baseTier(parsed('training.rest_timer_default_s', 90), ch, f)).toBe(2);
      expect(TOOLS.preferences_manage.baseTier(parsed('nutrition.show_micronutrients', true), ch, f)).toBe(1);
      expect(TOOLS.preferences_manage.baseTier(parsed('nutrition.preferred_sources', ['usda']), ch, f)).toBe(1);
      expect(TOOLS.preferences_manage.baseTier(parsed('nutrition.default_meal_slot_by_hour', { '7': 'breakfast' }), ch, f)).toBe(1);
    }
    expect(effectiveTier(TOOLS.preferences_manage, parsed('hydration.target_ml', 3000), mcp, f)).toBe(2);
    expect(effectiveTier(TOOLS.preferences_manage, parsed('training.rest_timer_default_s', 90), agent, { ...f, autoExecuteTier1: true })).toBe(2);
    expect(tierDisposition(2)).toBe('confirm');
  });

  it('maps each confirmed key to a valid scope', () => {
    expect(requiredScopesFor('preferences_manage', { action: 'set', key: 'hydration.target_ml', value: 3000 }).allOf).toEqual(['nutrition:write']);
    expect(requiredScopesFor('preferences_manage', { action: 'set', key: 'training.rest_timer_default_s', value: 90 }).allOf).toEqual(['training:write']);
    expect(requiredScopesFor('preferences_manage', { action: 'set', key: 'nutrition.show_micronutrients', value: true }).allOf).toEqual(['nutrition:write']);
    for (const key of ['hydration.target_ml', 'training.rest_timer_default_s']) {
      for (const scope of requiredScopesFor('preferences_manage', { action: 'set', key, value: 100 }).allOf) expect(SCOPES).toContain(scope);
    }
  });
});

describe('effectiveTier (B-02)', () => {
  const tier1 = { baseTier: () => 1 as const, isDestructive: () => false };
  const tier2 = { baseTier: () => 2 as const, isDestructive: () => false };
  const tier2Destructive = { baseTier: () => 2 as const, isDestructive: () => true };
  const tier3 = { baseTier: () => 3 as const, isDestructive: () => true };
  const tier0 = { baseTier: () => 0 as const, isDestructive: () => false };
  const agent: PolicyContext = { channel: 'agent' };
  const mcp: PolicyContext = { channel: 'mcp' };
  const manual: PolicyContext = { channel: 'manual' };
  const facts = (o: Partial<PolicyFacts> = {}): PolicyFacts => ({ ...DEFAULT_POLICY_FACTS, ...o });
  const optedIn = facts({ autoExecuteTier1: true });

  it('Tier 0 is never escalated', () => {
    expect(effectiveTier(tier0, {}, agent, facts({ runTainted: true, ambiguousResolution: true }))).toBe(0);
  });

  it('ambiguous resolution escalates Tier 1 → 2 on every channel', () => {
    expect(effectiveTier(tier1, {}, mcp, facts({ ambiguousResolution: true }))).toBe(2);
    expect(effectiveTier(tier1, {}, manual, facts({ ambiguousResolution: true }))).toBe(2);
    expect(effectiveTier(tier1, {}, agent, facts({ ambiguousResolution: true, autoExecuteTier1: true }))).toBe(2);
  });

  it('agent Tier 1 requires opt-in auto-execute AND an untainted run', () => {
    expect(effectiveTier(tier1, {}, agent, facts())).toBe(2); // auto_execute_tier1 = false
    expect(effectiveTier(tier1, {}, agent, facts({ autoExecuteTier1: true, runTainted: true }))).toBe(2);
    expect(effectiveTier(tier1, {}, agent, optedIn)).toBe(1);
  });

  it('MCP Tier 1 executes (client approval UI is the checkpoint); taint rule is agent-only', () => {
    expect(effectiveTier(tier1, {}, mcp, facts())).toBe(1);
    expect(effectiveTier(tier1, {}, mcp, facts({ runTainted: true }))).toBe(1);
  });

  it('same-run self-correction downgrades Tier 2 → 1 only when all B-02 guards hold', () => {
    const ok = facts({ sameRunSelfCorrection: true, autoExecuteTier1: true });
    expect(effectiveTier(tier2, {}, agent, ok)).toBe(1);
    // each guard individually blocks the downgrade
    expect(effectiveTier(tier2, {}, agent, { ...ok, runTainted: true })).toBe(2);
    expect(effectiveTier(tier2, {}, agent, { ...ok, autoExecuteTier1: false })).toBe(2);
    expect(effectiveTier(tier2, {}, agent, { ...ok, isDestructiveOp: true })).toBe(2);
    expect(effectiveTier(tier2Destructive, {}, agent, ok)).toBe(2); // tool-declared destructive op
    expect(effectiveTier(tier2, {}, agent, { ...ok, sameRunSelfCorrection: false })).toBe(2);
    // never applies outside the agent channel
    expect(effectiveTier(tier2, {}, mcp, ok)).toBe(2);
    expect(effectiveTier(tier2, {}, manual, ok)).toBe(2);
  });

  it('Tier 3 is never downgraded (delete_entry stays a proposal)', () => {
    const ok = facts({ sameRunSelfCorrection: true, autoExecuteTier1: true });
    expect(effectiveTier(tier3, {}, agent, ok)).toBe(3);
    const realDelete = parseToolInput('meals_revise', { meal_entry_id: U1, expected_revision: 1, changes: [{ op: 'delete_entry' }] });
    if (!realDelete.success) throw new Error('parse');
    expect(effectiveTier(TOOLS.meals_revise, realDelete.data, agent, ok)).toBe(3);
  });

  it('real meals_revise set_quantity self-correction is auto-confirmed; remove_item is not', () => {
    const ok = facts({ sameRunSelfCorrection: true, autoExecuteTier1: true });
    const setQty = parseToolInput('meals_revise', VALID.meals_revise);
    const remove = parseToolInput('meals_revise', { meal_entry_id: U1, expected_revision: 1, changes: [{ op: 'remove_item', item_id: U2 }] });
    if (!setQty.success || !remove.success) throw new Error('parse');
    expect(effectiveTier(TOOLS.meals_revise, setQty.data, agent, ok)).toBe(1);
    expect(effectiveTier(TOOLS.meals_revise, remove.data, agent, ok)).toBe(2);
  });

  it('maps tiers to dispositions', () => {
    expect(tierDisposition(0)).toBe('execute');
    expect(tierDisposition(1)).toBe('execute');
    expect(tierDisposition(2)).toBe('confirm');
    expect(tierDisposition(3)).toBe('proposal');
  });
});
