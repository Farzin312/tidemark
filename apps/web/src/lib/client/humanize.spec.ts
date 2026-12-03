import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { humanizeError, humanizeNutrientKey, humanizeWarning } from './humanize';

describe('humanizeNutrientKey', () => {
  it.each([
    ['energy_kcal', 'calories'],
    ['protein_g', 'protein'],
    ['carbohydrate_g', 'carbs'],
    ['fat_g', 'fat'],
    ['fiber_g', 'fiber'],
    ['sugars_g', 'sugar'],
    ['added_sugars_g', 'added sugar'],
    ['saturated_fat_g', 'saturated fat'],
    ['trans_fat_g', 'trans fat'],
    ['sodium_mg', 'sodium'],
    ['potassium_mg', 'potassium'],
    ['cholesterol_mg', 'cholesterol'],
    ['calcium_mg', 'calcium'],
    ['iron_mg', 'iron'],
    ['vitamin_d_ug', 'vitamin D'],
    ['vitamin_c_mg', 'vitamin C'],
    ['vitamin_b12_ug', 'vitamin B12'],
    ['caffeine_mg', 'caffeine'],
    ['soluble_fiber_g', 'soluble fiber'],
    ['magnesium_mg', 'magnesium'],
    ['folic_acid_ug', 'folic acid'],
    ['estimated_energy_kcal', 'estimated energy'],
    ['water_volume', 'water volume'],
  ])('formats %s as %s', (key, label) => {
    expect(humanizeNutrientKey(key)).toBe(label);
  });
});

describe('humanizeWarning', () => {
  it('rewrites the exact warning shown in meal totals', () => {
    expect(humanizeWarning('Some items have unknown protein_g, carbohydrate_g, fat_g, fiber_g; totals are lower bounds.'))
      .toBe('Some logged items are missing protein, carbs, fat, and fiber info, so totals show confirmed minimums.');
  });

  it('rewrites alternate meal warnings using only the listed nutrients', () => {
    expect(humanizeWarning({
      code: 'NUTRIENT_DATA_INCOMPLETE',
      message: 'Unknown for some items: protein_g, fat_g (totals are lower bounds).',
    })).toBe('Some logged items are missing protein and fat info, so totals show confirmed minimums.');
    expect(humanizeWarning('Unknown for some items: vitamin_b12_ug (totals are lower bounds).'))
      .toBe('Some logged items are missing vitamin B12 info, so totals show confirmed minimums.');
  });

  it('explains the offline Coach fallback', () => {
    expect(humanizeWarning({ code: 'SOURCE_UNAVAILABLE', message: 'Model unavailable (TIMEOUT); used the offline coach instead.' }))
      .toBe("Your AI model didn't respond, so Coach handled this offline instead.");
  });

  it('keeps source-specific context for food lookups', () => {
    expect(humanizeWarning({ code: 'SOURCE_UNAVAILABLE', message: 'Open Food Facts is unreachable right now; showing local results only.' }))
      .toBe('Open Food Facts is unreachable right now; showing local results only.');
  });

  it('explains the standard-serving assumption', () => {
    expect(humanizeWarning({ code: 'ASSUMPTION_APPLIED', message: 'Assumed 1 default serving.' }))
      .toBe("Used standard serving sizes where amounts weren't listed.");
  });

  it('keeps the recipe yield warning specific to the amount logged', () => {
    expect(humanizeWarning({ code: 'ASSUMPTION_APPLIED', message: 'Logged 6 servings but the recipe yields 4.' }))
      .toBe('Logged 6 servings but the recipe yields 4.');
  });

  it('cleans up nutrient keys, lower bounds, and em dashes in uncoded warnings', () => {
    expect(humanizeWarning({ code: null, message: 'Totals for fiber_g and magnesium_mg — still lower bounds.' }))
      .toBe('Totals for fiber and magnesium, still confirmed minimums.');
    expect(humanizeWarning('The lower bound for energy_kcal was updated.'))
      .toBe('The confirmed minimum for calories was updated.');
  });
});

describe('humanizeError', () => {
  it.each([
    ['NETWORK_OFFLINE', 0, "You're offline. Your changes weren't sent yet."],
    ['REQUEST_FAILED', 401, 'Your session expired. Sign in again to continue.'],
    ['UNAUTHENTICATED', 400, 'Your session expired. Sign in again to continue.'],
    ['REQUEST_FAILED', 403, 'Permission is needed before running this.'],
    ['CONSENT_REQUIRED', 422, 'Permission is needed before running this.'],
    ['REQUEST_FAILED', 404, "That item couldn't be found. It may have been removed."],
    ['NOT_FOUND', 400, "That item couldn't be found. It may have been removed."],
    ['REQUEST_FAILED', 409, 'This was updated elsewhere. Refresh to load the latest version.'],
    ['CONFLICT', 400, 'This was updated elsewhere. Refresh to load the latest version.'],
    ['REVISION_CONFLICT', 422, 'This was updated elsewhere. Refresh to load the latest version.'],
    ['REQUEST_FAILED', 429, "You're moving fast. Wait a few seconds and try again."],
    ['RATE_LIMITED', 400, "You're moving fast. Wait a few seconds and try again."],
    ['INTERNAL', 500, "The server didn't respond right now. Try again in a moment."],
    ['SOURCE_UNAVAILABLE', 503, "The server didn't respond right now. Try again in a moment."],
    ['API_UNAVAILABLE', 404, "The server didn't respond right now. Try again in a moment."],
  ] as const)('formats %s with status %s', (code, status, expected) => {
    expect(humanizeError(new ApiError(code, 'Request failed.', status))).toBe(expected);
  });

  it('preserves actionable permission explanations', () => {
    const explanation = 'Allow remote vision in Settings to send photos to this model.';
    expect(humanizeError(new ApiError('CONSENT_REQUIRED', explanation, 403))).toBe(explanation);
    expect(humanizeError(new ApiError('FORBIDDEN', '[FORBIDDEN] Forbidden.', 403)))
      .toBe('Permission is needed before running this.');
  });

  it('removes stacked validation prefixes and retains the helpful hint', () => {
    const hint = 'Iron Vanguard unlocks at Lv 10 or Silver First Iron';
    expect(humanizeError(new ApiError('VALIDATION_ERROR', `[VALIDATION_ERROR] Invalid input: ${hint}`, 422)))
      .toBe(hint);
    expect(humanizeError(new Error('Invalid input: [VALIDATION_ERROR] body.quantity: Choose a positive amount.')))
      .toBe('quantity: Choose a positive amount.');
  });

  it('uses the existing fallback for unknown and empty errors', () => {
    expect(humanizeError(undefined)).toBe('Something went wrong.');
    expect(humanizeError(new Error('[VALIDATION_ERROR]'))).toBe('Something went wrong.');
    expect(humanizeError(new Error('Try a different file.'))).toBe('Try a different file.');
  });
});
