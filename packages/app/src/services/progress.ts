/**
 * Body + progress: measurement logging (single/bulk backfill, void), Kalman-filtered weight trend with 95% bands
 * and EWMA, adaptive TDEE (Mifflin–St Jeor prior → weekly energy-balance closes) with show-your-math, and the
 * Progress overview. Every derived number is labelled `estimate`.
 */
import { z } from 'zod/v4';
import type { NutrientTotals, ProgressOverviewDto, UndoRef, Warning } from '@cadence/contracts';
import { BODY_METRICS } from '@cadence/contracts';
import { adaptiveTdee, calculateBodyTrends, mifflinStJeorPrior, type DailyTrend } from '@cadence/domain';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit, getProfileInfo, makeUndo, todayFor, type ProfileInfo } from '../core';
import { Errors } from '../errors';
import { round, toNum } from '../util/num';
import { addDays, calendarDateIn, daysBetween, zonedInstant } from '../util/time';
import { aggregateTotals, itemContribution, loadDayItems, MACRO_CODES } from './food-core';
import { diaryDays, macroTargetsFor } from './nutrition';
import { personalRecords, sessionSummaries } from './training';

export const ENGINE_VERSION_BODY = 'cadence-body@1.0.0';

const MetricUnits: Readonly<Record<(typeof BODY_METRICS)[number], readonly string[]>> = {
  body_weight: ['kg', 'lb', 'st'],
  body_fat_pct: ['pct'],
  resting_heart_rate: ['bpm'],
  waist: ['cm', 'in'],
  hips: ['cm', 'in'],
  chest: ['cm', 'in'],
  neck: ['cm', 'in'],
  upper_arm: ['cm', 'in'],
  forearm: ['cm', 'in'],
  thigh: ['cm', 'in'],
  calf: ['cm', 'in'],
};

export const MeasurementInput = z
  .object({
    metric: z.enum(BODY_METRICS).default('body_weight'),
    value: z.number().gt(0).max(1000),
    unit: z.enum(['kg', 'lb', 'st', 'cm', 'in', 'pct', 'bpm']),
    measured_at: z.iso.datetime({ offset: true }).optional(),
    /** Backfill convenience: a local date (uses 07:00 local time). */
    local_date: z.iso.date().optional(),
    side: z.enum(['left', 'right', 'none']).default('none'),
    context: z.object({ fasted: z.boolean().optional(), post_void: z.boolean().optional(), clothing: z.enum(['none', 'light', 'full']).optional() }).optional(),
    notes: z.string().max(500).nullable().optional(),
  })
  .refine((v) => MetricUnits[v.metric].includes(v.unit), { message: 'unit does not fit metric', path: ['unit'] });
export type MeasurementInput = z.infer<typeof MeasurementInput>;

export const MeasurementBulkInput = z.object({ measurements: z.array(MeasurementInput).min(1).max(400) });

export const ProgressQuery = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  unit: z.enum(['kg', 'lb']).optional(),
});

function toCanonical(value: number, unit: string): { value: number; unit: 'kg' | 'cm' | 'pct' | 'bpm' } {
  switch (unit) {
    case 'kg':
      return { value: round(value, 3), unit: 'kg' };
    case 'lb':
      return { value: round(value * 0.45359237, 3), unit: 'kg' };
    case 'st':
      return { value: round(value * 6.35029318, 3), unit: 'kg' };
    case 'in':
      return { value: round(value * 2.54, 3), unit: 'cm' };
    case 'cm':
      return { value: round(value, 3), unit: 'cm' };
    case 'pct':
      return { value: round(value, 3), unit: 'pct' };
    default:
      return { value: round(value, 3), unit: 'bpm' };
  }
}

// ─────────────────────────────────────────── weight trend

export interface WeighInRow {
  id: string;
  local_date: string;
  measured_at: Date;
  value: number;
  excluded: boolean;
}

export async function loadWeighIns(tx: UserTx): Promise<WeighInRow[]> {
  const { rows } = await tx.query<{ id: string; local_date: string; measured_at: Date; v: string; excluded_from_trend: boolean }>(
    `SELECT id, local_date, measured_at, value_canonical AS v, excluded_from_trend FROM body_measurements
      WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' ORDER BY measured_at`,
    [tx.userId],
  );
  return rows.map((r) => ({ id: r.id, local_date: r.local_date, measured_at: r.measured_at, value: Number(r.v), excluded: r.excluded_from_trend }));
}

export function weightTrends(weighIns: readonly WeighInRow[], now: Date, endDate: string): DailyTrend[] {
  const usable = weighIns.filter((w) => !w.excluded);
  if (!usable.length) return [];
  return calculateBodyTrends(
    usable.map((w) => ({ id: w.id, local_date: w.local_date, timestamp: w.measured_at.toISOString(), weightKg: w.value })),
    now.toISOString(),
    endDate,
  );
}

// ─────────────────────────────────────────── TDEE

const ACTIVITY_FACTORS: Readonly<Record<string, number>> = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very_active: 1.9 };

export interface TdeeResult {
  estimate_kcal: number;
  ci95_low?: number;
  ci95_high?: number;
  method: 'cold_start_mifflin' | 'blended' | 'energy_balance';
  window_days?: number;
  mean_intake_kcal?: number;
  excluded_days?: Record<string, unknown>[];
  math?: string[];
  prior_kcal: number;
  updates_applied: number;
  windows: { end_date: string; held: boolean; updated_kcal: number; candidate_kcal: number | null; reasons: string[] }[];
}

export async function computeTdee(tx: UserTx, profile: ProfileInfo, now: Date, trends: readonly DailyTrend[], weighIns: readonly WeighInRow[]): Promise<TdeeResult | null> {
  const latest = weighIns.filter((w) => !w.excluded).at(-1);
  if (!latest) return null;
  const today = todayFor(profile, now);
  const age = profile.birthYear ? new Date(`${today}T00:00:00Z`).getUTCFullYear() - profile.birthYear : null;
  const factor = ACTIVITY_FACTORS[profile.activityLevel ?? ''] ?? 1.4;
  const math: string[] = [];
  let prior: number;
  if (profile.heightCm && age) {
    const p = mifflinStJeorPrior({ weightKg: latest.value, heightCm: profile.heightCm, ageYears: age, equationVariant: profile.sex ?? 'neutral', activityFactor: factor });
    prior = p.priorKcal;
    math.push(...p.mathSteps.map((s) => `Prior: ${s}`));
  } else {
    prior = latest.value * 32;
    math.push(`Prior: height/birth year missing, so prior = ${latest.value} kg × 32 kcal/kg = ${round(prior, 0)} kcal/day.`);
  }
  const yesterday = addDays(today, -1);
  const firstMeal = await tx.query<{ d: string | null }>(`SELECT min(logged_date)::text AS d FROM meal_entries WHERE user_id = $1 AND status = 'active'`, [tx.userId]);
  const firstDate = [weighIns[0]?.local_date, firstMeal.rows[0]?.d ?? undefined].filter((d): d is string => !!d).sort()[0] ?? today;
  const items = await loadDayItems(tx, firstDate, yesterday);
  const kcalByDate = new Map<string, number>();
  for (const it of items) {
    const e = toNum(it.energy_kcal);
    if (e !== null) kcalByDate.set(it.logged_date, (kcalByDate.get(it.logged_date) ?? 0) + e);
  }
  const diary = await diaryDays(tx, firstDate, yesterday);
  const intakeDays: { date: string; kcal: number | null; coverage: number; reviewed: boolean }[] = [];
  for (let d = firstDate; d <= yesterday; d = addDays(d, 1)) {
    const info = diary.get(d);
    const kcal = kcalByDate.get(d) ?? null;
    const coverage = info?.coverage ?? (info?.status === 'complete' ? 1 : 0);
    intakeDays.push({ date: d, kcal, coverage: Math.max(0, Math.min(1, coverage)), reviewed: info !== undefined && (info.status === 'complete' || info.status === 'partial') && kcal !== null });
  }
  const closes: string[] = [];
  for (let end = yesterday; daysBetween(firstDate, end) >= 13; end = addDays(end, -7)) closes.unshift(end);
  let current = prior;
  let applied = 0;
  const windows: TdeeResult['windows'] = [];
  let last: ReturnType<typeof adaptiveTdee> | null = null;
  for (const end of closes) {
    const r = adaptiveTdee({ endDate: end, firstClosedDate: firstDate, previousKcal: current, intakeDays, trends: trends.filter((t) => t.date <= end) });
    windows.push({ end_date: end, held: r.held, updated_kcal: round(r.updatedKcal, 0), candidate_kcal: r.candidateKcal === null ? null : round(r.candidateKcal, 0), reasons: r.reasons });
    if (!r.held) applied += 1;
    current = r.updatedKcal;
    last = r;
  }
  if (last) math.push(...last.mathSteps);
  else math.push('No 14-day window has closed yet; using the prior.');
  const method: TdeeResult['method'] = applied === 0 ? 'cold_start_mifflin' : applied >= 3 ? 'energy_balance' : 'blended';
  const spread = method === 'energy_balance' ? 0.06 : method === 'blended' ? 0.1 : 0.15;
  return {
    estimate_kcal: round(current, 0),
    ci95_low: round(current * (1 - spread), 0),
    ci95_high: round(current * (1 + spread), 0),
    method,
    window_days: 14,
    ...(last?.intakeKcal !== null && last?.intakeKcal !== undefined ? { mean_intake_kcal: round(last.intakeKcal, 0) } : {}),
    excluded_days: (last?.excludedDates ?? []).map((date) => {
      const info = diary.get(date);
      return { date, reason: !info ? 'not reviewed' : info.status !== 'complete' && (info.coverage ?? 0) < 0.7 ? `${info.status} day (coverage ${info.coverage ?? 0})` : 'no intake' };
    }),
    math,
    prior_kcal: round(prior, 0),
    updates_applied: applied,
    windows,
  };
}

// ─────────────────────────────────────────── measurements

export interface MeasurementResult {
  measurement_id: string;
  metric: string;
  value_canonical: number;
  canonical_unit: 'kg' | 'cm' | 'pct' | 'bpm';
  local_date: string;
  plausibility: 'ok' | 'unusual_jump';
  undo: UndoRef;
}

async function insertMeasurement(tx: UserTx, ctx: ActorContext, profile: ProfileInfo, now: Date, input: MeasurementInput, trendKg: number | null): Promise<MeasurementResult> {
  const at = input.measured_at ? new Date(input.measured_at) : input.local_date ? zonedInstant(input.local_date, '07:00', profile.timezone) : now;
  if (at.getTime() > now.getTime() + 5 * 60_000) throw Errors.validation('Measurements cannot be in the future', 'measured_at');
  const canon = toCanonical(input.value, input.unit);
  const local = calendarDateIn(profile.timezone, at);
  const plausibility: MeasurementResult['plausibility'] =
    input.metric === 'body_weight' && trendKg !== null && Math.abs(canon.value - trendKg) / trendKg > 0.025 ? 'unusual_jump' : 'ok';
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO body_measurements (user_id, metric, measured_at, local_date, user_timezone, value_canonical, canonical_unit, input_value, input_unit, side,
                                    context_json, source_channel, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13) RETURNING id`,
    [tx.userId, input.metric, at, local, profile.timezone, canon.value, canon.unit, input.value, input.unit, input.side, JSON.stringify(input.context ?? {}), ctx.channel, input.notes ?? null],
  );
  const id = rows[0]!.id;
  const undo = makeUndo('body_metrics_log', { op: 'void', measurement_id: id, reason: 'undo' }, now);
  await audit(tx, ctx, {
    action: 'body_measurement.log',
    entityType: 'body_measurement',
    entityId: id,
    metadata: { metric: input.metric, value: canon.value, unit: canon.unit, local_date: local, plausibility, undo },
  });
  return { measurement_id: id, metric: input.metric, value_canonical: canon.value, canonical_unit: canon.unit, local_date: local, plausibility, undo };
}

async function currentTrendKg(tx: UserTx, profile: ProfileInfo, now: Date): Promise<number | null> {
  const w = await loadWeighIns(tx);
  const t = weightTrends(w, now, todayFor(profile, now));
  return t.length ? t[t.length - 1]!.filteredKg : null;
}

export async function logMeasurement(tx: UserTx, ctx: ActorContext, now: Date, input: MeasurementInput): Promise<MeasurementResult> {
  const profile = await getProfileInfo(tx);
  return insertMeasurement(tx, ctx, profile, now, input, await currentTrendKg(tx, profile, now));
}

export async function logMeasurementsBulk(tx: UserTx, ctx: ActorContext, now: Date, inputs: readonly MeasurementInput[]): Promise<MeasurementResult[]> {
  const profile = await getProfileInfo(tx);
  const trend = await currentTrendKg(tx, profile, now);
  const out: MeasurementResult[] = [];
  for (const i of inputs) out.push(await insertMeasurement(tx, ctx, profile, now, i, trend));
  return out;
}

export async function voidMeasurement(tx: UserTx, ctx: ActorContext, id: string, reason: string): Promise<{ measurement_id: string; status: 'deleted' }> {
  const res = await tx.query(`UPDATE body_measurements SET status = 'deleted', deleted_at = now() WHERE id = $1 AND user_id = $2 AND status = 'active'`, [id, tx.userId]);
  if (!res.rowCount) throw Errors.notFound('Measurement');
  await audit(tx, ctx, { action: 'body_measurement.void', entityType: 'body_measurement', entityId: id, metadata: { reason: reason.slice(0, 200) } });
  return { measurement_id: id, status: 'deleted' };
}

// ─────────────────────────────────────────── overview

export type ProgressOverview = ProgressOverviewDto & {
  weight: ProgressOverviewDto['weight'] & { ewma: { date: string; value: number }[] };
  tdee: (ProgressOverviewDto['tdee'] & { prior_kcal: number; updates_applied: number; windows: TdeeResult['windows'] }) | null;
};

export async function getProgressOverview(tx: UserTx, now: Date, q: z.infer<typeof ProgressQuery> = {}): Promise<ProgressOverview> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -29);
  if (from > to) throw Errors.validation('from must be on or before to', 'from');
  const unit = q.unit ?? (profile.bodyWeightUnit === 'lb' ? 'lb' : 'kg');
  const conv = (kg: number) => (unit === 'lb' ? round(kg / 0.45359237, 2) : round(kg, 2));
  const weighIns = await loadWeighIns(tx);
  const trends = weightTrends(weighIns, now, to);
  const inRange = trends.filter((t) => t.date >= from && t.date <= to);
  const final = inRange.at(-1);
  const tdee = await computeTdee(tx, profile, now, trends, weighIns);
  const warnings: Warning[] = [];
  if (tdee && tdee.method !== 'energy_balance') {
    warnings.push({ code: 'ESTIMATE_LOW_CONFIDENCE', message: `TDEE is ${tdee.method === 'cold_start_mifflin' ? 'still the equation prior' : 'partly based on the prior'}; it sharpens with complete diary days and regular weigh-ins.` });
  }
  // measurements
  const ms = await tx.query<{ metric: (typeof BODY_METRICS)[number]; v: string; unit: string; local_date: string; prev: string | null }>(
    `SELECT DISTINCT ON (m.metric) m.metric, m.value_canonical AS v, m.canonical_unit AS unit, m.local_date,
            (SELECT p.value_canonical FROM body_measurements p WHERE p.user_id = m.user_id AND p.metric = m.metric AND p.status = 'active'
                AND p.local_date <= m.local_date - 30 ORDER BY p.measured_at DESC LIMIT 1) AS prev
       FROM body_measurements m WHERE m.user_id = $1 AND m.status = 'active' AND m.metric <> 'body_weight'
      ORDER BY m.metric, m.measured_at DESC`,
    [tx.userId],
  );
  // nutrition
  const items = await loadDayItems(tx, from, to);
  const byDate = new Map<string, typeof items>();
  for (const it of items) byDate.set(it.logged_date, [...(byDate.get(it.logged_date) ?? []), it]);
  const diary = await diaryDays(tx, from, to);
  const dayTotals = [...byDate.entries()].map(([date, list]) => ({ date, totals: aggregateTotals(list.map(itemContribution)) }));
  const avg: Record<string, number | null> = {};
  for (const c of MACRO_CODES) {
    const vals = dayTotals.map((d) => d.totals[c]).filter((v): v is number => v !== null && v !== undefined);
    avg[c] = vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, c === 'energy_kcal' ? 0 : 1) : null;
  }
  const avgTotals: NutrientTotals = {
    energy_kcal: avg.energy_kcal ?? null,
    protein_g: avg.protein_g ?? null,
    carbohydrate_g: avg.carbohydrate_g ?? null,
    fat_g: avg.fat_g ?? null,
    fiber_g: avg.fiber_g ?? null,
    unknown: [...new Set(dayTotals.flatMap((d) => d.totals.unknown ?? []))],
  };
  let adherent = 0;
  let judged = 0;
  for (const d of dayTotals) {
    if (diary.get(d.date)?.status !== 'complete') continue;
    const target = (await macroTargetsFor(tx, d.date))?.energy_kcal ?? null;
    if (target === null || d.totals.energy_kcal === null || d.totals.energy_kcal === undefined) continue;
    judged += 1;
    if (Math.abs(d.totals.energy_kcal - target) / target <= 0.1) adherent += 1;
  }
  // training
  const sessions = await sessionSummaries(tx, `w.status = 'completed' AND w.local_date BETWEEN $2 AND $3`, [from, to], 500);
  const tpl = await tx.query<{ cycle_length: number; cycle_span_days: number }>(`SELECT cycle_length, cycle_span_days FROM workout_templates WHERE user_id = $1 AND is_active LIMIT 1`, [tx.userId]);
  const span = daysBetween(from, to) + 1;
  const plannedSessions = tpl.rows[0] ? Math.round((span / tpl.rows[0].cycle_span_days) * tpl.rows[0].cycle_length) : null;
  return {
    range: { from, to },
    generated_at: now.toISOString(),
    weight: {
      kind: 'estimate',
      engine_version: ENGINE_VERSION_BODY,
      unit,
      observations: weighIns
        .filter((w) => w.local_date >= from && w.local_date <= to)
        .map((w) => ({ measured_at: w.measured_at.toISOString(), local_date: w.local_date, value: conv(w.value), excluded_from_trend: w.excluded })),
      trend: inRange.map((t) => ({ date: t.date, value: conv(t.filteredKg), ci95_low: conv(t.bandKg[0]), ci95_high: conv(t.bandKg[1]) })),
      rate_per_week: final
        ? {
            value: conv(final.weeklyRateKg),
            ci95_low: conv(final.weeklyRateKg - final.bandHalfWidthKg * 0.5),
            ci95_high: conv(final.weeklyRateKg + final.bandHalfWidthKg * 0.5),
            unit: `${unit}/week`,
          }
        : null,
      ewma: inRange.map((t) => ({ date: t.date, value: conv(t.ewmaKg) })),
    },
    tdee: tdee
      ? {
          estimate_kcal: tdee.estimate_kcal,
          ...(tdee.ci95_low !== undefined ? { ci95_low: tdee.ci95_low } : {}),
          ...(tdee.ci95_high !== undefined ? { ci95_high: tdee.ci95_high } : {}),
          method: tdee.method,
          ...(tdee.window_days !== undefined ? { window_days: tdee.window_days } : {}),
          ...(tdee.mean_intake_kcal !== undefined ? { mean_intake_kcal: tdee.mean_intake_kcal } : {}),
          excluded_days: tdee.excluded_days ?? [],
          math: tdee.math ?? [],
          prior_kcal: tdee.prior_kcal,
          updates_applied: tdee.updates_applied,
          windows: tdee.windows,
        }
      : null,
    measurements: ms.rows.map((m) => ({
      metric: m.metric,
      latest_value: Number(m.v),
      unit: m.unit,
      local_date: m.local_date,
      change_30d: m.prev === null ? null : round(Number(m.v) - Number(m.prev), 2),
    })),
    nutrition: {
      days_in_range: span,
      days_complete: [...diary.values()].filter((d) => d.status === 'complete').length,
      days_partial: [...diary.values()].filter((d) => d.status === 'partial').length,
      avg_daily: avgTotals,
      target_adherence_pct: judged ? round((adherent / judged) * 100, 1) : null,
    },
    training: {
      sessions_completed: sessions.length,
      sessions_planned: plannedSessions,
      total_sets: sessions.reduce((s, x) => s + x.set_count, 0),
      total_volume_kg: round(sessions.reduce((s, x) => s + x.volume_kg, 0), 1),
      prs: await personalRecords(tx, from),
    },
    warnings,
  };
}

/** Latest weigh-in + trend numbers for the Today dashboard. */
export async function bodySnapshot(tx: UserTx, now: Date): Promise<{
  latest: { measurement_id: string; value_kg: number; measured_at: string; local_date: string } | null;
  trendKg: number | null;
  change7d: number | null;
  ratePerWeek: number | null;
  tdeeKcal: number | null;
}> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const weighIns = await loadWeighIns(tx);
  const trends = weightTrends(weighIns, now, today);
  const last = trends.at(-1);
  const weekAgo = trends.find((t) => t.date === addDays(today, -7));
  const latest = weighIns.filter((w) => !w.excluded).at(-1);
  const tdee = await computeTdee(tx, profile, now, trends, weighIns);
  return {
    latest: latest ? { measurement_id: latest.id, value_kg: latest.value, measured_at: latest.measured_at.toISOString(), local_date: latest.local_date } : null,
    trendKg: last ? round(last.filteredKg, 2) : null,
    change7d: last && weekAgo ? round(last.filteredKg - weekAgo.filteredKg, 2) : null,
    ratePerWeek: last ? round(last.weeklyRateKg, 2) : null,
    tdeeKcal: tdee?.estimate_kcal ?? null,
  };
}
