import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY_FACTS, effectiveTier, parseToolInput, requiredScopesFor, TOOLS } from '../index';

describe('batched exercise search', () => {
  it('trims queries and accepts a batch of up to fifteen', () => {
    const input = parseToolInput('exercises_search', { queries: Array(15).fill(' bench press ') });
    expect(input).toMatchObject({ success: true, data: { queries: Array(15).fill('bench press'), limit: 10 } });
  });

  it.each([[], [' '], ['x'.repeat(121)], Array(16).fill('row')].map((queries) => ({ queries })))(
    'rejects invalid query batch $queries',
    ({ queries }) => expect(parseToolInput('exercises_search', { queries }).success).toBe(false),
  );
});

describe('hydration logging through preferences_manage', () => {
  const key = 'hydration_test_idempotency_key';
  const parse = (body: object) => parseToolInput('preferences_manage', { action: 'log_hydration', idempotency_key: key, ...body });

  it('accepts zero water or electrolytes alone and requires only the nutrition write scope', () => {
    const water = parse({ water_ml: 0 });
    expect(water.success).toBe(true);
    expect(parse({ sodium_mg: 100 }).success).toBe(true);
    if (!water.success) throw new Error('Expected a valid hydration log');
    expect(requiredScopesFor('preferences_manage', water.data).allOf).toEqual(['nutrition:write']);
    expect(effectiveTier(TOOLS.preferences_manage, water.data, { channel: 'mcp' }, DEFAULT_POLICY_FACTS)).toBe(1);
    expect(effectiveTier(TOOLS.preferences_manage, water.data, { channel: 'agent' }, DEFAULT_POLICY_FACTS)).toBe(2);
  });

  it.each([
    { note: 'no amount' },
    { water_ml: 500, idempotency_key: undefined },
    { water_ml: 500, set_total_ml: 600 },
    { water_ml: 10001 },
    { set_total_ml: 100001 },
    { sodium_mg: -1 },
    { potassium_mg: 20001 },
    { magnesium_mg: 5001 },
    { water_ml: 100, date: '2026-02-30' },
    { water_ml: 100, note: 'x'.repeat(121) },
  ])('rejects invalid hydration fields (%j)', (body) => {
    expect(parse(body).success).toBe(false);
  });
});
