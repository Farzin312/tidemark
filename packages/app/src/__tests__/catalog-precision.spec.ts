import { describe, expect, it } from 'vitest';
import { CustomFoodInput, normalizeCustomFood } from '../index';
import { isNonConsumptionStatement } from '../services/coach-offline';
import { hasExerciseModifierConflict, normalizeExerciseText } from '../services/training';

describe('exercise modifier guard', () => {
  it.each([
    ['Reverse Nordic Curl', 'Nordic Hamstring Curl'],
    ['Reverse Lunge', 'Lunge'],
    ['Reverse Fly', 'Fly'],
    ['Curl', 'Reverse Curl'],
    ['Stiff-Legged Deadlift', 'Romanian Deadlift'],
    ['Straight Leg Deadlift', 'Conventional Deadlift'],
    ['Sumo Deadlift', 'Stiff-Legged Deadlift'],
    ['Front Squat', 'Goblet Squat'],
    ['Sissy Squat', 'Split Squat'],
    ['Incline Bench Press', 'Decline Bench Press'],
    ['Seated Leg Curl', 'Lying Leg Curl'],
    ['Seated Shoulder Press', 'Standing Shoulder Press'],
  ])('separates %s from %s', (query, candidate) => {
    expect(hasExerciseModifierConflict(normalizeExerciseText(query), candidate)).toBe(true);
    expect(hasExerciseModifierConflict(normalizeExerciseText(candidate), query)).toBe(true);
  });

  it.each([
    ['Reverse Nordic', 'Reverse Nordic Curl'],
    ['Straight Leg Deadlift', 'Stiff-Legged Deadlift'],
    ['Bench Press', 'Incline Barbell Bench Press'],
    ['Leg Curl', 'Seated Leg Curl'],
  ])('allows %s and %s to be compared', (query, candidate) => {
    expect(hasExerciseModifierConflict(normalizeExerciseText(query), candidate)).toBe(false);
  });
});

describe('food intent and API compatibility', () => {
  it.each([
    'I might have yogurt later',
    'Maybe I’ll eat 200 g of raspberries',
    "I'm planning to have a sandwich",
    'Thinking about eating 1 serving of oats',
    'Should I eat 100 g of cottage cheese?',
    'What if I have 40 g of cashews?',
    "Later I'll drink some milk",
  ])('recognizes hypothetical or future intent in %s', (text) => {
    expect(isNonConsumptionStatement(text)).toBe(true);
  });

  it('keeps ordinary consumption and explicit logging requests eligible', () => {
    expect(isNonConsumptionStatement('I had 200 g of yogurt')).toBe(false);
    expect(isNonConsumptionStatement('Log 150 g of yogurt for breakfast')).toBe(false);
    expect(isNonConsumptionStatement('What should I eat today?')).toBe(false);
  });

  it('normalizes both create-food payloads while retaining estimate metadata', () => {
    const legacy = CustomFoodInput.parse(normalizeCustomFood({
      name: 'Yogurt', barcode_gtin: '12345678', per_100g: { energy_kcal: 70, calcium_mg: 100 },
      serving: { label: 'Tub', gram_weight: 150 }, is_estimated: true, source_note: 'Menu',
    }));
    expect(legacy).toMatchObject({
      basis: 'per_100g', barcode: '12345678', is_estimated: true, source_note: 'Menu',
      nutrients: { energy_kcal: 70 }, micronutrients: { calcium: { amount: 100, unit: 'mg' } },
      serving: { label: 'Tub', grams: 150, unit_key: 'serving' },
    });
    const modern = CustomFoodInput.parse(normalizeCustomFood({
      name: 'Yogurt', basis: 'per_serving', nutrients: { energy_kcal: 105 },
      serving: { label: 'Tub', grams: 150, unit_key: 'container' }, is_estimated: true, source_note: 'Menu', alias: 'my yogurt',
    }));
    expect(modern).toMatchObject({
      basis: 'per_serving', nutrients: { energy_kcal: 105 }, is_estimated: true, source_note: 'Menu', alias: 'my yogurt',
      serving: { label: 'Tub', grams: 150, unit_key: 'container' },
    });
  });
});
