import { describe, expect, it } from 'vitest';
import { supportsCookedRawToggle } from './foods';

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
