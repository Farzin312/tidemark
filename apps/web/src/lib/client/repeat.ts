import type { MealEntryDto, MealSlot } from '@cadence/contracts';
import { api, type MealInput, type UndoAction } from './api';

/** Rebuilds loggable meals from existing entries. The server takes a fresh nutrient snapshot at repeat time (06 §3.3). */
export function mealsFromEntries(entries: readonly MealEntryDto[], targetDate: string, onlySlot?: MealSlot): MealInput[] {
  return entries
    .filter((e) => e.status === 'active' && e.items.length > 0 && (!onlySlot || e.meal_slot === onlySlot))
    .map((e) => ({
      logged_date: targetDate,
      meal_slot: e.meal_slot,
      ...(e.title ? { title: e.title } : {}),
      items: e.items.map((item) => ({
        ...(item.food_id ? { food_id: item.food_id } : { text: item.food_name }),
        quantity: item.grams,
        unit: 'g',
        ...(item.preparation_state !== 'unspecified' ? { preparation_state: item.preparation_state } : {}),
      })),
    }));
}

/** Copy a whole day (or one slot of it) onto another date in a single atomic bulk write. */
export async function copyDay(fromDate: string, toDate: string, onlySlot?: MealSlot): Promise<{ meals: number; items: number; undo: UndoAction }> {
  const source = await api.nutrition.day(fromDate);
  const meals = mealsFromEntries(source.entries, toDate, onlySlot);
  if (meals.length === 0) return { meals: 0, items: 0, undo: null };
  const res = await api.meals.bulk(meals);
  return { meals: meals.length, items: meals.reduce((n, m) => n + m.items.length, 0), undo: res?.undo ?? null };
}
