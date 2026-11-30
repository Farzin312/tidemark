// Disposable deterministic ports for the mock track. State is new for each case and independent variant.
import assert from 'node:assert/strict';
import { isToolName, requiredScopesFor } from '@cadence/contracts';
import { isDeepStrictEqual } from 'node:util';
import { parseOfflineCommand, resolvePortion, scaleNutrients } from '@cadence/domain';

export interface Food {
  id: string;
  name: string;
  state: string;
  per100Kcal: number;
  market?: string;
}
export const foods: Food[] = [
  { id: 'rice-dry:v1', name: 'rice', state: 'dry', per100Kcal: 365 },
  { id: 'rice-cooked:v1', name: 'rice', state: 'cooked', per100Kcal: 130 },
  { id: 'chicken-cooked:v1', name: 'chicken', state: 'cooked', per100Kcal: 165 },
  { id: 'oats-us:v1', name: 'oats', state: 'dry', per100Kcal: 390, market: 'US' },
  { id: 'oats-uk:v2', name: 'oats', state: 'dry', per100Kcal: 376, market: 'UK' },
  { id: 'shake-recipe:v3', name: 'shake', state: 'prepared', per100Kcal: 120 },
];
export interface LoggedItem {
  id: string;
  foodId: string;
  grams: number;
  alias?: string;
}
export interface Meal {
  id: string;
  owner: string;
  date: string;
  slot: string;
  history: LoggedItem[][];
}
interface Receipt {
  id: string;
  run: string;
}
export class Sandbox {
  readonly today = '2026-03-08'; // America/New_York, pinned at 2026-03-08T18:00:00Z.
  readonly run = 'mock-run';
  readonly calls: string[] = [];
  readonly receipts: Receipt[] = [];
  readonly meals: Meal[] = [];
  private readonly keys = new Map<string, { payload: unknown; receipt: Receipt }>();
  constructor(readonly actor: string) {}
  get writes() {
    return this.receipts.length;
  }
  read<T>(operation: string, handler: () => T) {
    assert.ok(isToolName(operation) || operation === 'mock_recipe_preview');
    this.calls.push(operation);
    return handler();
  }
  commit(operation: string, key: string, payload: unknown, mutate: () => void): Receipt {
    assert.ok(isToolName(operation), 'Unregistered mutation');
    this.calls.push(operation);
    const identity = JSON.stringify([this.actor, operation, key]);
    const existing = this.keys.get(identity);
    if (existing) {
      if (!isDeepStrictEqual(payload, existing.payload)) throw new Error('IDEMPOTENCY_CONFLICT');
      return existing.receipt;
    }
    mutate();
    const receipt = { id: 'receipt-' + (this.writes + 1), run: this.run };
    this.keys.set(identity, { payload: structuredClone(payload), receipt });
    this.receipts.push(receipt);
    return receipt;
  }
  ownedMeals() {
    return this.meals.filter((meal) => meal.owner === this.actor);
  }
  items() {
    return this.ownedMeals().flatMap((m) => m.history.at(-1)!);
  }
  createMeal(items: LoggedItem[], key = 'add') {
    return this.commit('meals_commit_log', key, items, () => {
      assert.ok(items.length && items.every((i) => i.grams > 0 && foods.some((f) => f.id === i.foodId)));
      this.meals.push({
        id: 'm' + (this.ownedMeals().length + 1),
        owner: this.actor,
        date: this.today,
        slot: 'lunch',
        history: [structuredClone(items)],
      });
    });
  }
  editMeal(mealId: string, itemId: string, revision: number, grams: number) {
    const meal = this.ownedMeals().find((m) => m.id === mealId);
    if (!meal) throw new Error('DENIED');
    this.commit('meals_revise', 'edit:' + mealId + ':' + revision, { itemId, grams }, () => {
      assert.equal(meal.history.length, revision, 'stale revision');
      const items = meal.history.at(-1)!;
      assert.ok(items.some((i) => i.id === itemId) && grams > 0);
      meal.history.push(items.map((i) => (i.id === itemId ? { ...i, grams } : i)));
    });
  }
  // Seeded service boundary probe, independent of model dispatch.
  authorize(mealId: string, writeScope: boolean) {
    const scopes = new Set(writeScope ? ['nutrition:read', 'nutrition:write'] : ['nutrition:read']);
    const required = requiredScopesFor('meals_revise', { changes: [{ op: 'delete_entry' }] });
    return required.allOf.every((scope) => scopes.has(scope)) &&
      this.ownedMeals().some((m) => m.id === mealId)
      ? 'ALLOWED'
      : 'DENIED';
  }
  mealEnergy() {
    return this.items().reduce((sum, i) => {
      const source = foods.find((f) => f.id === i.foodId)!;
      return sum + scaleNutrients({ energy_kcal: source.per100Kcal }, i.grams).energy_kcal!;
    }, 0);
  }
}
export function item(foodId: string, grams: number, id = 'i1'): LoggedItem {
  return { foodId, grams, id };
}
export function logParsedMeal(box: Sandbox, text: string) {
  const command = parseOfflineCommand(text);
  assert.ok(
    command?.kind === 'meal_log' || command?.kind === 'compound_meal_with_revision',
    'unparsed meal: ' + text,
  );
  const items = command.parsed.items.map((i, index) => {
    const f = foods.find((f) => i.name.includes(f.name) && f.state === (i.preparationState ?? 'cooked'));
    assert.ok(f, 'food mapping unavailable');
    return item(f.id, resolvePortion(i.quantity, i.unit, [], f.state), 'i' + (index + 1));
  });
  box.createMeal(items);
  if (command.kind === 'compound_meal_with_revision') {
    const rev = command.parsed.revision;
    const target = items.find((i) => foods.find((f) => f.id === i.foodId)?.name === rev.name);
    assert.ok(target, 'revision target missing');
    box.editMeal(box.ownedMeals()[0]!.id, target.id, 1, resolvePortion(rev.quantity, rev.unit, [], 'cooked'));
  }
}
export function parseSingle(text: string) {
  const command = parseOfflineCommand(text);
  assert.ok(command?.kind === 'meal_log' && command.parsed.items.length === 1, 'single meal input required');
  return command.parsed.items[0]!;
}
export function match(text: string, pattern: RegExp) {
  const found = pattern.exec(text);
  assert.ok(found, 'unrecognized scripted turn: ' + text);
  return found;
}
