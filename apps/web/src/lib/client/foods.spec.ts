import { describe, expect, it } from 'vitest';
import { ESTIMATED_TIP, formatFoodDisplayName, supportsCookedRawToggle } from './foods';

describe('supportsCookedRawToggle', () => {
  it('hides Cooked | Raw for beverages, dairy, yogurt, breads, spreads, and snacks', () => {
    expect(supportsCookedRawToggle({ food_name: 'Beverages, coffee, brewed from grounds', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Milk, reduced fat, fluid, 2% milkfat', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Light + Fit yogurt', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Protein bread', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Salmon cream cheese', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Oat milk, unsweetened', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Rice cakes, lightly salted', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Whey protein powder', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Peanut butter, creamy', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Extra virgin olive oil', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Iced matcha latte', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Greek yoghurt, 0% fat', preparation_state: 'unspecified' })).toBe(false);
  });

  it('shows Cooked | Raw for meats, grains, legumes, eggs, and cookable produce', () => {
    expect(supportsCookedRawToggle({ food_name: 'Chicken breast', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Jasmine rice', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Rolled oats', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Rolled oats', preparation_state: 'dry' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Atlantic salmon fillet', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Ground beef, 93% lean', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Red lentils', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Sweet potatoes', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Eggs, grade A large', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Broccoli florets', preparation_state: 'unspecified' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Extra firm tofu', preparation_state: 'unspecified' })).toBe(true);
  });

  it('always allows switching when preparation_state is explicitly cooked or raw', () => {
    expect(supportsCookedRawToggle({ food_name: 'Unknown bowl', preparation_state: 'cooked' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Unknown bowl', preparation_state: 'raw' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Milk, whole', preparation_state: 'raw' })).toBe(true);
    expect(supportsCookedRawToggle({ food_name: 'Oatmeal porridge', preparation_state: 'cooked' })).toBe(true);
  });

  it('always hides the toggle for ready-to-eat, prepared, or packaged states', () => {
    expect(supportsCookedRawToggle({ food_name: 'Chicken breast', preparation_state: 'ready_to_eat' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Jasmine rice', preparation_state: 'prepared' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Salmon fillet', preparation_state: 'packaged' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'Rolled oats', preparation_state: 'as_packaged' })).toBe(false);
  });

  it('defaults to false for unknown or provisional foods', () => {
    expect(supportsCookedRawToggle({ food_name: 'Clif crunch pack', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: 'House special combo', preparation_state: 'unspecified' })).toBe(false);
    expect(supportsCookedRawToggle({ food_name: '', preparation_state: 'unspecified' })).toBe(false);
  });
});

describe('formatFoodDisplayName', () => {
  it('cleans every real Breakfast diary entry cleanly', () => {
    expect(formatFoodDisplayName('Beverages, coffee, brewed from grounds, prepared with tap water')).toEqual({
      title: 'Brewed Coffee',
      subtitle: 'From grounds',
      provisionalNote: null,
      raw: 'Beverages, coffee, brewed from grounds, prepared with tap water',
    });

    expect(formatFoodDisplayName('Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D')).toEqual({
      title: '2% Reduced-Fat Milk',
      subtitle: 'Vitamin A & D',
      provisionalNote: null,
      raw: 'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D',
    });

    expect(formatFoodDisplayName('Light + Fit yogurt (usual cup, provisional)')).toEqual({
      title: 'Light + Fit Yogurt',
      subtitle: null,
      provisionalNote: 'usual cup, provisional',
      raw: 'Light + Fit yogurt (usual cup, provisional)',
    });

    expect(formatFoodDisplayName('Oroweat White 20g Protein Bread')).toEqual({
      title: 'Oroweat White 20g Protein Bread',
      subtitle: null,
      provisionalNote: null,
      raw: 'Oroweat White 20g Protein Bread',
    });

    expect(formatFoodDisplayName('Salmon cream cheese spread (estimated)')).toEqual({
      title: 'Salmon Cream Cheese Spread',
      subtitle: null,
      provisionalNote: 'estimated',
      raw: 'Salmon cream cheese spread (estimated)',
    });
  });

  it('strips estimation and provisional parenthetical tags into provisionalNote', () => {
    expect(formatFoodDisplayName('Oroweat White 20g Protein Bread (per slice estimated)')).toEqual({
      title: 'Oroweat White 20g Protein Bread',
      subtitle: null,
      provisionalNote: 'per slice estimated',
      raw: 'Oroweat White 20g Protein Bread (per slice estimated)',
    });

    expect(formatFoodDisplayName('Blueberry muffin (est.)')).toEqual({
      title: 'Blueberry Muffin',
      subtitle: null,
      provisionalNote: 'est.',
      raw: 'Blueberry muffin (est.)',
    });

    expect(formatFoodDisplayName('House oatmeal bowl (provisional)')).toEqual({
      title: 'House Oatmeal Bowl',
      subtitle: null,
      provisionalNote: 'provisional',
      raw: 'House oatmeal bowl (provisional)',
    });
  });

  it('transforms general USDA FDC comma-soup across proteins, grains, dairy, and produce', () => {
    expect(formatFoodDisplayName('Chicken, broilers or fryers, breast, meat only, cooked, roasted')).toEqual({
      title: 'Chicken Breast, Cooked',
      subtitle: 'Roasted',
      provisionalNote: null,
      raw: 'Chicken, broilers or fryers, breast, meat only, cooked, roasted',
    });

    expect(formatFoodDisplayName('Beef, ground, 93% lean meat / 7% fat, cooked, pan-browned')).toEqual({
      title: '93% Lean Ground Beef, Cooked',
      subtitle: 'Pan-browned',
      provisionalNote: null,
      raw: 'Beef, ground, 93% lean meat / 7% fat, cooked, pan-browned',
    });

    expect(formatFoodDisplayName('Rice, white, long-grain, regular, cooked')).toEqual({
      title: 'White Long-Grain Rice, Cooked',
      subtitle: null,
      provisionalNote: null,
      raw: 'Rice, white, long-grain, regular, cooked',
    });

    expect(formatFoodDisplayName('Bread, whole-wheat, commercially prepared, toasted')).toEqual({
      title: 'Whole-Wheat Bread',
      subtitle: 'Toasted',
      provisionalNote: null,
      raw: 'Bread, whole-wheat, commercially prepared, toasted',
    });

    expect(formatFoodDisplayName('Yogurt, Greek, plain, nonfat')).toEqual({
      title: 'Plain Nonfat Greek Yogurt',
      subtitle: null,
      provisionalNote: null,
      raw: 'Yogurt, Greek, plain, nonfat',
    });

    expect(formatFoodDisplayName('Fish, salmon, Atlantic, farmed, cooked, dry heat')).toEqual({
      title: 'Atlantic Salmon, Cooked',
      subtitle: 'Farmed · Dry heat',
      provisionalNote: null,
      raw: 'Fish, salmon, Atlantic, farmed, cooked, dry heat',
    });
  });

  it('folds non-duplicate brand into subtitle and avoids repeating brand already in title', () => {
    expect(formatFoodDisplayName('Oroweat White 20g Protein Bread', 'Oroweat')).toEqual({
      title: 'Oroweat White 20g Protein Bread',
      subtitle: null,
      provisionalNote: null,
      raw: 'Oroweat White 20g Protein Bread',
    });

    expect(formatFoodDisplayName('Total 2% Greek Yogurt', 'Fage')).toEqual({
      title: 'Total 2% Greek Yogurt',
      subtitle: 'Fage',
      provisionalNote: null,
      raw: 'Total 2% Greek Yogurt',
    });

    expect(formatFoodDisplayName('Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D', 'Organic Valley')).toEqual({
      title: '2% Reduced-Fat Milk',
      subtitle: 'Organic Valley · Vitamin A & D',
      provisionalNote: null,
      raw: 'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D',
    });
  });

  it('exports ESTIMATED_TIP without em-dashes', () => {
    expect(ESTIMATED_TIP).toBe('Estimated values (not lab-verified)');
    expect(ESTIMATED_TIP).not.toContain(' — ');
  });
});
