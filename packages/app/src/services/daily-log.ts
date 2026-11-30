/**
 * Day-level logs that live outside the measurement table: hydration entry removal (undo) and daily biometrics
 * (sleep hours, step count). Daily biometrics are per-day values (a later log replaces the earlier one) stored in
 * `preferences` (`biometrics` / `log.dYYYYMMDD`), audited, and undoable via app-level undo refs.
 */
import { z } from 'zod/v4';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit, getPreferenceValue, getProfileInfo, setPreferenceValue, todayFor } from '../core';
import { Errors } from '../errors';
import { round } from '../util/num';
import { getHydrationDay, type HydrationDay, type HydrationEntry } from './nutrition';

const LocalDate = z.iso.date();

/** App-level undo refs (not part of the 19-tool MCP undo vocabulary). */
export const APP_UNDO_TOOLS = ['hydration_remove', 'daily_metric_restore'] as const;
export type AppUndoTool = (typeof APP_UNDO_TOOLS)[number];
export interface AppUndoRef {
  tool: AppUndoTool;
  args: Record<string, unknown>;
  expires_at?: string;
}

export const HydrationRemoveArgs = z.object({ date: LocalDate, at: z.iso.datetime({ offset: true }) });
export const DailyMetricRestoreArgs = z.object({ date: LocalDate, metric: z.enum(['sleep_h', 'steps']), previous: z.number().min(0).nullable() });

function hydrationKey(date: string): string {
  return `log.d${date.replace(/-/g, '')}`;
}

export async function removeHydrationEntry(tx: UserTx, ctx: ActorContext, date: string, at: string): Promise<HydrationDay> {
  const day = await getHydrationDay(tx, date);
  const idx = day.entries.findIndex((e) => e.at === at);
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

export type DailyMetric = 'sleep_h' | 'steps';

export interface DailyBiometrics {
  date: string;
  sleep_h: number | null;
  steps: number | null;
  updated_at: string | null;
}

export async function getDailyBiometrics(tx: UserTx, date: string): Promise<DailyBiometrics> {
  const v = await getPreferenceValue<Partial<DailyBiometrics>>(tx, 'biometrics', hydrationKey(date));
  return { date, sleep_h: v?.sleep_h ?? null, steps: v?.steps ?? null, updated_at: v?.updated_at ?? null };
}

const LIMITS: Record<DailyMetric, { min: number; max: number }> = { sleep_h: { min: 0, max: 24 }, steps: { min: 0, max: 200_000 } };

export interface DailyMetricResult {
  day: DailyBiometrics;
  previous: number | null;
  undo: AppUndoRef;
}

export async function logDailyMetric(tx: UserTx, ctx: ActorContext, now: Date, input: { metric: DailyMetric; value: number | null; date?: string }): Promise<DailyMetricResult> {
  const lim = LIMITS[input.metric];
  if (input.value !== null && (!Number.isFinite(input.value) || input.value < lim.min || input.value > lim.max)) {
    throw Errors.validation(`${input.metric} must be between ${lim.min} and ${lim.max}`, input.metric);
  }
  const date = input.date ?? todayFor(await getProfileInfo(tx), now);
  const day = await getDailyBiometrics(tx, date);
  const previous = day[input.metric];
  const value = input.value === null ? null : input.metric === 'steps' ? Math.round(input.value) : round(input.value, 2);
  const next: DailyBiometrics = { ...day, [input.metric]: value, updated_at: now.toISOString() };
  await setPreferenceValue(tx, 'biometrics', hydrationKey(date), next, ctx.actor);
  await audit(tx, ctx, { action: 'biometrics.log', entityType: 'preference', entityId: null, metadata: { date, metric: input.metric, value, previous } });
  return {
    day: next,
    previous,
    undo: { tool: 'daily_metric_restore', args: { date, metric: input.metric, previous }, expires_at: new Date(now.getTime() + 24 * 3600_000).toISOString() },
  };
}

export async function executeAppUndo(tx: UserTx, ctx: ActorContext, now: Date, tool: AppUndoTool, args: Record<string, unknown>): Promise<unknown> {
  if (tool === 'hydration_remove') {
    const a = HydrationRemoveArgs.safeParse(args);
    if (!a.success) throw Errors.validation('Invalid undo arguments', a.error.issues[0]?.path.join('.'));
    return removeHydrationEntry(tx, ctx, a.data.date, a.data.at);
  }
  const a = DailyMetricRestoreArgs.safeParse(args);
  if (!a.success) throw Errors.validation('Invalid undo arguments', a.error.issues[0]?.path.join('.'));
  return (await logDailyMetric(tx, ctx, now, { metric: a.data.metric, value: a.data.previous, date: a.data.date })).day;
}
