import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPERIAL_UNITS, METRIC_UNITS } from '../../lib/client/units';
import { CoachDrawer } from './CoachDrawer';
import { ClarificationCard, ExerciseChoices } from './Cards';
import { Instrument } from './Instruments';
import { planCoachQuickLog, quickLogPresets } from './QuickLogBar';

const state = vi.hoisted(() => ({ imperial: false }));
vi.mock('./CoachProvider', async (importOriginal) => ({
  ...await importOriginal<typeof import('./CoachProvider')>(),
  useCoach: () => ({ open: false, thread: [], compose: vi.fn() }),
}));
vi.mock('../../lib/client/units', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/client/units')>();
  return { ...actual, useUnits: () => state.imperial ? actual.IMPERIAL_UNITS : actual.METRIC_UNITS };
});
vi.mock('../../lib/client/hooks', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/client/hooks')>(),
  useApi: () => ({
    initial: false, data: {
      weight: { unit: 'lb', rate_per_week: { value: 1.5 } },
      tdee: {
        method: 'blended', prior_kcal: 2150, mean_intake_kcal: 2049, estimate_kcal: 2196,
        math: [
          'Prior: Prior kcal/day = 1535.7142857142858 × 1.4 = 2150',
          'Weighted intake = 22535.46 kcal / 11 coverage weight = 2048.6781818181817.',
          'Filtered weekly rate = -0.3005497257877342 kg/week.',
        ],
        windows: [{ end_date: '2026-11-30', candidate_kcal: 2379, updated_kcal: 2196, held: false, reasons: [] }],
      },
    },
  }),
}));

afterEach(() => {
  state.imperial = false;
  vi.unstubAllGlobals();
});

describe('Coach instruments and Quick Log', () => {
  it('emits no drawer controls on a closed first render', () => {
    vi.stubGlobal('React', React);
    expect(renderToStaticMarkup(createElement(CoachDrawer))).toBe('');
  });

  it('shows server candidate choices and requires review for a missing product', () => {
    vi.stubGlobal('React', React);
    const html = renderToStaticMarkup(createElement(ClarificationCard, {
      disabled: false, onChoose: vi.fn(), result: {
        status: 'awaiting_clarification', mode: 'offline_grammar', message: '', run_id: null,
        pending_confirmation: null, proposals: [], warnings: [], cost: null, tool_calls: [], undo: null,
        contains_untrusted_content: false, parsed_intent: null,
        clarification: { question: 'Which yogurt?', options: [], item_index: 0 },
        staged_items: [{
          index: 0, name: 'Branded yogurt', quantity: 100, unit: 'g', prep: null, slot: 'snack', resolution: 'ambiguous',
          food_id: null, food_name: null, grams: null, energy_kcal: null, protein_g: null,
          match_quality: 'generic_fallback', missing_brand_or_product: true,
          candidates: [{ food_id: 'plain', name: 'Plain yogurt', preparation_state: 'unspecified' }],
        }],
      },
    }));
    expect(html).toContain('Generic substitute');
    expect(html).toContain('Requested brand or product missing');
    expect(html).toContain('Plain yogurt');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Review portions/);
  });

  it('shows exercise and variant choices in a program confirmation diff', () => {
    vi.stubGlobal('React', React);
    const exercise = { exercise_name: 'Unmatched lift', resolution_status: 'unresolved', resolution_issue: {
      reason: 'unknown_variant', candidates: [{ exercise_name: 'Pull-up', variant_name: 'Weighted' }],
    } };
    const html = renderToStaticMarkup(createElement(ExerciseChoices, { data: { diff: { after: { days: [{ name: 'Pull', planned_exercises: [exercise] }] } } } }));
    expect(html).toContain('Pull · Unmatched lift');
    expect(html).toContain('Pull-up · Weighted');
  });

  it.each([[true, '-0.66 lb/wk'], [false, '-0.30 kg/wk']] as const)('shows the closed-window TDEE rate and rounded formula details (imperial %s)', (imperial, rate) => {
    vi.stubGlobal('React', React);
    state.imperial = imperial;
    const html = renderToStaticMarkup(createElement(Instrument, { tool: 'tdee_math', seed: '' }));
    expect(html.match(/scope="row"/g)).toHaveLength(4);
    expect(html).toContain('2,049 kcal/day');
    expect(html).toContain(rate);
    expect(html).toContain('Show formula details');
    expect(html).not.toMatch(/\d\.\d{3,}/);
  });

  it('previews each rounded imperial suggestion in the same unit the user chose', () => {
    const presets = quickLogPresets(IMPERIAL_UNITS);
    expect(planCoachQuickLog(presets.today.chips[0])[0]).toMatchObject({ kind: 'weight', value: 173, unit: 'lb' });
    expect(planCoachQuickLog(presets.nutrition.chips[1])[0]).toMatchObject({ kind: 'water', ml: 473 });
    expect(planCoachQuickLog(presets.training.chips[0])[0]).toMatchObject({ kind: 'sets', lines: [{ load: 185, unit: 'lb' }] });
    expect(planCoachQuickLog(presets.progress.chips[0])[0]).toMatchObject({ kind: 'weight', value: 172, unit: 'lb' });
    expect(planCoachQuickLog(presets.progress.chips[1])[0]).toMatchObject({ kind: 'measure', value: 32, unit: 'in' });
    expect(planCoachQuickLog(presets.cardio.chips[0])[0]).toMatchObject({ kind: 'cardio', input: { distance: { value: 3, unit: 'mi' } } });
    expect(planCoachQuickLog(presets.goals.chips[1])[0]).toMatchObject({ kind: 'goal', values: { target_weight_kg: 74.8427, target_rate_kg_per_week: -0.4082 } });
  });

  it('honors independent fluid, energy and stone overrides on a metric profile', () => {
    const presets = quickLogPresets({ ...METRIC_UNITS, fluid_unit: 'fl oz', body_weight_unit: 'st', energy_unit: 'kJ' });
    expect(presets.today.chips[0]).toBe('Weighed 12 st 5 lb');
    expect(presets.nutrition.chips[1]).toBe('16 oz water');
    expect(presets.progress.chips[0]).toMatch(/st \d+ lb/);
    expect(planCoachQuickLog(presets.progress.chips[0])[0]).toMatchObject({ kind: 'weight', unit: 'lb' });
    expect(planCoachQuickLog(presets.goals.chips[0])[0]).toMatchObject({ kind: 'goal', values: { energy_kcal: 2350, protein_g: 180 } });
  });
});
