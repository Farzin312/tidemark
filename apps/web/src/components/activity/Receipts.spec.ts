import { describe, expect, it } from 'vitest';
import { matchesScope } from './Receipts';

describe('receipt scopes', () => {
  it.each([
    ['meal.created', 'meal_entry'],
    ['workout.completed', 'workout_session'],
    ['body.weight_logged', 'body_measurement'],
    ['cardio.logged', 'cardio_activity'],
    ['goal.created', 'goal'],
    ['hydration.log', 'preference'],
  ])('includes historic and current athlete action %s', (action, entity_type) => {
    const receipt = { action, entity_type, kind: 'other' as const };
    expect(matchesScope(receipt, 'athlete')).toBe(true);
    expect(matchesScope(receipt, 'system')).toBe(false);
  });

  it('keeps sign-ins one tap away even when the athlete performed them manually', () => {
    const receipt = { action: 'auth.login', entity_type: null, kind: 'security_event' as const };
    expect(matchesScope(receipt, 'athlete')).toBe(false);
    expect(matchesScope(receipt, 'system')).toBe(true);
    expect(matchesScope(receipt, 'all')).toBe(true);
  });
});
