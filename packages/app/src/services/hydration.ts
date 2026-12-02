/** Hydration days and electrolyte logs stored in user preferences. */
import type { HydrationInput } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import { audit, getPreferenceValue, getProfileInfo, setPreferenceValue, todayFor, uuidv7, type ActorContext } from '../core';
import { Errors } from '../errors';
import { round } from '../util/num';

export { HydrationInput, HydrationTargetInput } from '@cadence/contracts';

export interface HydrationEntry {
  id: string;
  at: string;
  water_ml: number | null;
  sodium_mg: number | null;
  potassium_mg: number | null;
  magnesium_mg: number | null;
  note: string | null;
}

export interface HydrationDay {
  date: string;
  water_ml: number;
  sodium_mg: number;
  potassium_mg: number;
  magnesium_mg: number;
  target_ml: number;
  entries: HydrationEntry[];
}

function hydrationKey(date: string): string {
  return `day_${date.replace(/-/g, '_')}`;
}

type StoredDay = Omit<HydrationDay, 'target_ml' | 'entries'> & {
  entries: Array<Omit<HydrationEntry, 'id'> & { id?: string }>;
};

async function lockHydrationDay(tx: UserTx, date: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`hydration:${tx.userId}:${date}`]);
}

export async function getHydrationDay(tx: UserTx, date: string): Promise<HydrationDay> {
  const stored = (await getPreferenceValue<StoredDay>(tx, 'hydration', hydrationKey(date)))
    ?? await getPreferenceValue<StoredDay>(tx, 'hydration', `log.d${date.replace(/-/g, '')}`);
  const target = await getPreferenceValue<number>(tx, 'hydration', 'target_ml');
  return {
    date,
    water_ml: stored?.water_ml ?? 0,
    sodium_mg: stored?.sodium_mg ?? 0,
    potassium_mg: stored?.potassium_mg ?? 0,
    magnesium_mg: stored?.magnesium_mg ?? 0,
    target_ml: typeof target === 'number' && target > 0 ? target : 2500,
    entries: (stored?.entries ?? []).map((entry, index) => ({ ...entry, id: entry.id ?? `${date}-${index}` })),
  };
}

export async function logHydration(tx: UserTx, ctx: ActorContext, now: Date, input: HydrationInput): Promise<HydrationDay> {
  const profile = await getProfileInfo(tx);
  const date = input.date ?? todayFor(profile, now);
  await lockHydrationDay(tx, date);
  const day = await getHydrationDay(tx, date);
  const target = input.target_ml ?? day.target_ml;
  if (input.target_ml !== undefined) {
    await setPreferenceValue(tx, 'hydration', 'target_ml', target, ctx.actor);
    await audit(tx, ctx, { action: 'hydration.set_target', entityType: 'preference', metadata: { target_ml: target } });
  }

  const water = input.set_total_ml === undefined ? input.water_ml ?? null : round(input.set_total_ml - day.water_ml, 1);
  if (water === null && input.sodium_mg === undefined && input.potassium_mg === undefined && input.magnesium_mg === undefined) {
    return { ...day, target_ml: target };
  }
  const entries = [...day.entries];
  // Reduce recent water amounts first so the remaining log agrees with an absolute downward correction.
  if (water !== null && water < 0) {
    let remaining = -water;
    for (let index = entries.length - 1; index >= 0 && remaining > 0; index--) {
      const entry = entries[index]!;
      const removed = Math.min(remaining, entry.water_ml ?? 0);
      if (removed === 0) continue;
      remaining = round(remaining - removed, 1);
      const waterMl = round((entry.water_ml ?? 0) - removed, 1);
      if (waterMl === 0 && entry.sodium_mg == null && entry.potassium_mg == null && entry.magnesium_mg == null && !entry.note) {
        entries.splice(index, 1);
      } else {
        entries[index] = { ...entry, water_ml: waterMl };
      }
    }
  }
  const entry: HydrationEntry = {
    id: uuidv7(now.getTime()),
    at: now.toISOString(),
    water_ml: water === null ? null : Math.max(0, water),
    sodium_mg: input.sodium_mg ?? null,
    potassium_mg: input.potassium_mg ?? null,
    magnesium_mg: input.magnesium_mg ?? null,
    note: input.note ?? null,
  };
  if ((water !== null && water > 0) || input.water_ml === 0 || entry.sodium_mg !== null || entry.potassium_mg !== null || entry.magnesium_mg !== null) {
    entries.push(entry);
  }
  const next = {
    date,
    water_ml: round(input.set_total_ml ?? day.water_ml + (water ?? 0), 1),
    sodium_mg: round(day.sodium_mg + (input.sodium_mg ?? 0), 1),
    potassium_mg: round(day.potassium_mg + (input.potassium_mg ?? 0), 1),
    magnesium_mg: round(day.magnesium_mg + (input.magnesium_mg ?? 0), 1),
    entries: entries.slice(-100),
  };
  // Retain running totals when the preference's 16 KiB limit trims older entry details.
  while ((await tx.query<{ fits: boolean }>('SELECT pg_column_size($1::jsonb) <= 16384 AS fits', [JSON.stringify(next)])).rows[0]?.fits === false) {
    next.entries.shift();
  }
  await setPreferenceValue(tx, 'hydration', hydrationKey(date), next, ctx.actor);
  await audit(tx, ctx, {
    action: input.set_total_ml === undefined ? 'hydration.log' : 'hydration.set_total',
    entityType: 'preference',
    metadata: input.set_total_ml === undefined ? { date, ...stripNulls(entry) } : { date, previous_ml: day.water_ml, total_ml: next.water_ml },
  });
  return { ...next, target_ml: target };
}

function stripNulls(o: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
}

export async function removeHydrationEntry(tx: UserTx, ctx: ActorContext, date: string, at: string, id?: string): Promise<HydrationDay> {
  await lockHydrationDay(tx, date);
  const day = await getHydrationDay(tx, date);
  const idx = day.entries.findIndex((e) => id === undefined ? e.at === at : e.id === id);
  if (idx < 0) throw Errors.notFound('Hydration entry');
  const entry = day.entries[idx]!;
  const sub = (total: number, v: number | null) => round(Math.max(0, total - (v ?? 0)), 1);
  const entries: HydrationEntry[] = day.entries.filter((_, i) => i !== idx);
  const next = {
    date,
    water_ml: sub(day.water_ml, entry.water_ml),
    sodium_mg: sub(day.sodium_mg, entry.sodium_mg),
    potassium_mg: sub(day.potassium_mg, entry.potassium_mg),
    magnesium_mg: sub(day.magnesium_mg, entry.magnesium_mg),
    entries,
  };
  await setPreferenceValue(tx, 'hydration', hydrationKey(date), next, ctx.actor);
  await audit(tx, ctx, { action: 'hydration.remove', entityType: 'preference', entityId: null, metadata: { date, at, water_ml: entry.water_ml } });
  return { ...next, target_ml: day.target_ml };
}

