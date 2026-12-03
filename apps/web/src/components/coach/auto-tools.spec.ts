import { describe, expect, it } from 'vitest';
import { detectAutoInstrument } from './auto-tools';

describe('detectAutoInstrument', () => {
  it.each([
    ['Warm-up ramp to 100 kg', 'warmup_ramp', '100 kg', true],
    ['Can you plan warm-up sets from 45 lb to 225 pounds?', 'warmup_ramp', '225 lb', true],
    ['Build a 15-minute finisher for my legs', 'finisher', '15', true],
    ['Give me a 20 min AMRAP', 'finisher', '20', true],
    ['Can you suggest a chest finisher?', 'finisher', 'chest', true],
    ['Why did my weight spike? Can I filter my weigh-ins?', 'spike_filter', '', true],
    ['Should I convert raw oats to cooked weight?', 'yield_check', '', true],
    ['How do I calculate the cooked yield of this recipe?', 'yield_check', '', true],
    ['Split my chili into Mon–Fri lunches', 'prep_split', '', true],
    ['How did I do this week?', 'week_recap', 'hype', true],
    ['When should I increase my load?', 'overload', '', false],
    ['Show my weekly sets and muscle balance', 'cycle_insight', '', false],
    ['Can you audit my micronutrients?', 'micro_audit', '', false],
    ['45g protein under 420 kcal?', 'macro_gap', '45g protein under 420 kcal?', false],
    ['Why did my TDEE move this week?', 'tdee_math', '', false],
  ] as const)('routes %s', (prompt, tool, seed, localOnlyCalculator) => {
    expect(detectAutoInstrument(prompt)).toEqual({ tool, seed, localOnlyCalculator });
  });

  it.each([
    'Log 200g of cooked chicken',
    '100 g vitamin gummies',
    'Warmup cookies 100 g',
    '500 ml water',
    'I drank 500 ml water during my 20-minute finisher',
    'Can you log a 15-minute finisher?',
    'I just did a chest finisher',
    'Log the warm-up ramp to 100 kg',
    '3x8 bench press 100 kg',
    '3x8 warmup squats 30 kg',
    'Start my workout with a 15-minute finisher',
    'Finished my workout with a chest finisher',
    'Weight 78 kg',
    'Run 5 km 24:30',
    'Cycle 45 min 18 km',
    'Ran 5 km and did a 15-minute finisher',
    'Show my week recap; 150 g rice',
    'Show my Tide level and daily quests',
    'Help me build a workout',
    'Build me a workout with a chest finisher',
    'Customize my Tide companion',
    '   ',
  ])('leaves %s on the normal command path', (prompt) => {
    expect(detectAutoInstrument(prompt)).toBeNull();
  });
});
