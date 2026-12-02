import { describe, expect, it } from 'vitest';
import { getToolDescriptor } from '@cadence/mcp';
import { CustomFoodInput, normalizeCustomFood, parseMealDump } from '../index';
import { isNonConsumptionStatement } from '../services/coach-offline';
import { hasExerciseModifierConflict, normalizeExerciseText } from '../services/training';

describe('exercise modifier guard', () => {
  it.each([
    ['Reverse Nordic Curl', 'Nordic Hamstring Curl'],
    ['Hamstring curls', 'Nordic Hamstring Curl'],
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
    ['Flat Dumbbell Bench Press', 'Incline Dumbbell Bench Press'],
    ['Weighted neutral-grip pull-ups', 'Wide-grip pull-ups'],
    ['Standard-grip lat pulldowns', 'Wide-grip lat pulldowns'],
    ['Close-grip lat pulldown', 'Underhand-grip lat pulldown'],
    ['Single-arm cable row', 'Bilateral cable row'],
    ['Single-leg leg curl', 'Lying leg curl'],
    ['Bulgarian split squat', 'Split squat'],
    ['Weighted pull-up', 'Assisted pull-up'],
    ['Bodyweight pull-up', 'Weighted pull-up'],
    ['Band-assisted pull-up', 'Machine-assisted pull-up'],
    ['DB bench press', 'BB bench press'],
    ['Cable lateral raise', 'Machine lateral raise'],
    ['Smith squat', 'Barbell squat'],
    ['Trap-bar deadlift', 'Barbell deadlift'],
    ['Landmine row', 'KB row'],
    ['EZ-bar preacher curl', 'Standing barbell curl'],
  ])('separates %s from %s', (query, candidate) => {
    expect(hasExerciseModifierConflict(normalizeExerciseText(query), candidate)).toBe(true);
    expect(hasExerciseModifierConflict(normalizeExerciseText(candidate), query)).toBe(true);
  });

  it.each([
    ['Reverse Nordic', 'Reverse Nordic Curl'],
    ['Straight Leg Deadlift', 'Stiff-Legged Deadlift'],
    ['Bench Press', 'Incline Barbell Bench Press'],
    ['Leg Curl', 'Seated Leg Curl'],
    ['SLDL', 'Stiff-Legged Deadlift'],
    ['RDL', 'Romanian Deadlift'],
    ['Single-arm cable rows', 'One-Arm Cable Row'],
    ['Narrow-grip lat pulldown', 'Close-grip lat pulldown'],
    ['Pronated-grip lat pulldown', 'Standard-grip lat pulldown'],
    ['Underhand-grip lat pulldown', 'Supinated-grip lat pulldown'],
  ])('allows %s and %s to be compared', (query, candidate) => {
    expect(hasExerciseModifierConflict(normalizeExerciseText(query), candidate)).toBe(false);
  });
});

describe('conversational meal delimiters', () => {
  it.each([
    ['I had my usual coffee and a Light + Fit yogurt', ['my usual coffee', 'Light + Fit yogurt']],
    ['PB + J, Half + Half; Dannon Light + Fit Greek yogurt', ['PB + J', 'Half + Half', 'Dannon Light + Fit Greek yogurt']],
    ['coffee with 2% milk', ['coffee with 2% milk']],
    ['coffee with 1.5% milk', ['coffee with 1.5% milk']],
    ['coffee with milk\ntea and toast', ['coffee with milk', 'tea', 'toast']],
  ])('preserves food phrases in %s', (text, names) => {
    expect(parseMealDump(text).parts.map((part) => part.text)).toEqual(names);
  });

  it('splits explicitly portioned foods on with or plus', () => {
    expect(parseMealDump('Lunch: 200g chicken with 150g rice + an egg with some salsa')).toMatchObject({
      slot: 'lunch',
      parts: [
        { text: 'chicken', quantity: 200, unit: 'g' },
        { text: 'rice', quantity: 150, unit: 'g' },
        { text: 'egg', quantity: 1, unit: 'piece' },
        { text: 'salsa', quantity: 1, unit: 'serving', assumed: true },
      ],
    });
  });
});

it('publishes the optional nullable variant name in the MCP workout plan schema', () => {
  expect(getToolDescriptor('training_program_manage')?.inputSchema).toMatchObject({
    properties: { days: { items: { properties: { planned_exercises: { items: { properties: {
      variant_name: { anyOf: [{ type: 'string', minLength: 1, maxLength: 120 }, { type: 'null' }] },
    } } } } } } },
  });
});

it('publishes distinct optional, swap, unilateral and deload prescriptions in the MCP schema', () => {
  expect(getToolDescriptor('training_program_manage')?.inputSchema).toMatchObject({
    properties: { days: { items: { properties: {
      is_deload: { type: 'boolean' },
      planned_exercises: { items: { properties: {
        optional: { type: 'boolean' }, alternatives: { type: 'array' }, is_unilateral: { type: 'boolean' },
        progression_rule: { properties: { type: { enum: ['double_progression', 'linear_load', 'rpe_cap', 'manual'] } } },
        resolution_mode: { enum: ['require_match', 'preserve_unresolved'] },
      } } },
    } } } },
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
