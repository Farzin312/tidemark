/**
 * Cardio: single/bulk logging with exact distance conversion, generated pace (s/km), MET energy estimate,
 * Zone 1–5 heart-rate minutes (estimated from avg HR vs. 220 − age reference), soft delete and the overview.
 */
import { z } from 'zod/v4';
import type { CardioActivityDto, CardioActivityType, CardioOverviewDto, UndoRef } from '@cadence/contracts';
import { CARDIO_ACTIVITY_TYPES } from '@cadence/contracts';
import { cardioPace, distanceMeters, heartRateSummary } from '@cadence/domain';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit, getProfileInfo, makeUndo, todayFor, type ProfileInfo } from '../core';
import { Errors } from '../errors';
import { round, toNum } from '../util/num';
import { addDays, calendarDateIn, weekStartOf } from '../util/time';

export const CardioInput = z
  .object({
    activity_type: z.enum(CARDIO_ACTIVITY_TYPES),
    started_at: z.iso.datetime({ offset: true }).optional(),
    duration_s: z.number().int().min(1).max(172800),
    distance: z.object({ value: z.number().gt(0).max(100000), unit: z.enum(['m', 'km', 'mi', 'yd']) }).nullable().optional(),
    avg_heart_rate: z.number().int().min(25).max(250).nullable().optional(),
    max_heart_rate: z.number().int().min(25).max(250).nullable().optional(),
    elevation_gain_m: z.number().min(0).max(20000).nullable().optional(),
    energy_kcal: z.number().min(0).max(20000).nullable().optional(),
    rpe: z.number().min(1).max(10).nullable().optional(),
    notes: z.string().max(1000).nullable().optional(),
    session_id: z.uuid().nullable().optional(),
  })
  .refine((v) => v.avg_heart_rate == null || v.max_heart_rate == null || v.max_heart_rate >= v.avg_heart_rate, {
    message: 'max_heart_rate must be >= avg_heart_rate',
    path: ['max_heart_rate'],
  });
export type CardioInput = z.infer<typeof CardioInput>;

export const CardioBulkInput = z.object({ activities: z.array(CardioInput).min(1).max(50) });

export const CardioQuery = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  activity_type: z.enum(CARDIO_ACTIVITY_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Compendium-style MET values by activity (moderate effort); scaled by pace for runs/walks. */
const MET: Readonly<Record<CardioActivityType, number>> = {
  run: 9.8, walk: 3.5, hike: 6.0, cycle: 7.5, indoor_cycle: 7.0, row: 7.0, swim: 6.0, elliptical: 5.0, stair: 9.0, other: 5.0,
};

function metFor(type: CardioActivityType, paceSPerKm: number | null): number {
  if (type === 'run' && paceSPerKm) {
    const kmh = 3600 / paceSPerKm;
    return Math.min(16, Math.max(6, kmh * 1.0));
  }
  if (type === 'walk' && paceSPerKm) {
    const kmh = 3600 / paceSPerKm;
    return kmh >= 6.4 ? 5.0 : kmh >= 5.6 ? 4.3 : 3.5;
  }
  return MET[type];
}

interface CardioRow {
  id: string;
  activity_type: CardioActivityType;
  local_date: string;
  started_at: Date;
  duration_s: number;
  distance_m: string | null;
  input_distance: string | null;
  input_distance_unit: 'm' | 'km' | 'mi' | 'yd' | null;
  avg_pace_s_per_km: string | null;
  avg_heart_rate: number | null;
  max_heart_rate: number | null;
  elevation_gain_m: string | null;
  energy_kcal_estimate: string | null;
  rpe: string | null;
  notes: string | null;
  source_channel: CardioActivityDto['source_channel'];
}

const COLS = `id, activity_type, local_date, started_at, duration_s, distance_m, input_distance, input_distance_unit, avg_pace_s_per_km, avg_heart_rate,
  max_heart_rate, elevation_gain_m, energy_kcal_estimate, rpe, notes, source_channel`;

export type CardioActivity = CardioActivityDto & { hr_zones: { zone: number; minutes: number }[] | null; pace_display: string | null };

export function formatPace(sPerKm: number | null): string | null {
  if (sPerKm === null || !Number.isFinite(sPerKm)) return null;
  const total = Math.round(sPerKm);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}/km`;
}

function refMaxHr(profile: ProfileInfo, now: Date): number {
  const age = profile.birthYear ? now.getUTCFullYear() - profile.birthYear : 35;
  return 220 - age;
}

function zonesFor(row: Pick<CardioRow, 'avg_heart_rate' | 'duration_s'>, refMax: number): { zone: number; minutes: number }[] | null {
  if (row.avg_heart_rate === null) return null;
  const summary = heartRateSummary([{ bpm: row.avg_heart_rate, seconds: row.duration_s }], refMax);
  return summary.zones.map((z) => ({ zone: z.zone, minutes: round(z.seconds / 60, 1) }));
}

function toDto(r: CardioRow, refMax: number): CardioActivity {
  const pace = toNum(r.avg_pace_s_per_km);
  return {
    id: r.id,
    activity_type: r.activity_type,
    local_date: r.local_date,
    started_at: r.started_at.toISOString(),
    duration_s: r.duration_s,
    distance_m: toNum(r.distance_m),
    input_distance: toNum(r.input_distance),
    input_distance_unit: r.input_distance_unit,
    avg_pace_s_per_km: pace,
    avg_heart_rate: r.avg_heart_rate,
    max_heart_rate: r.max_heart_rate,
    elevation_gain_m: toNum(r.elevation_gain_m),
    energy_kcal_estimate: toNum(r.energy_kcal_estimate),
    rpe: toNum(r.rpe),
    notes: r.notes,
    source_channel: r.source_channel,
    hr_zones: zonesFor(r, refMax),
    pace_display: formatPace(pace),
  };
}

async function latestWeightKg(tx: UserTx): Promise<number | null> {
  const { rows } = await tx.query<{ v: string }>(
    `SELECT value_canonical AS v FROM body_measurements WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' ORDER BY measured_at DESC LIMIT 1`,
    [tx.userId],
  );
  return toNum(rows[0]?.v);
}

export interface CardioWriteResult {
  activity: CardioActivity;
  undo: UndoRef;
}

async function insertOne(tx: UserTx, ctx: ActorContext, profile: ProfileInfo, now: Date, input: CardioInput, weightKg: number | null): Promise<CardioWriteResult> {
  const startedAt = input.started_at ? new Date(input.started_at) : new Date(now.getTime() - input.duration_s * 1000);
  const local = calendarDateIn(profile.timezone, startedAt);
  const distanceM = input.distance ? round(distanceMeters(input.distance.value, input.distance.unit), 2) : null;
  const pace = cardioPace([{ distanceM, movingSeconds: input.duration_s }]).secondsPerKm;
  let energy: number | null = null;
  let method: 'device' | 'met_formula' | 'user' | null = null;
  if (input.energy_kcal !== null && input.energy_kcal !== undefined) {
    energy = round(input.energy_kcal, 1);
    method = 'user';
  } else if (weightKg) {
    energy = round(metFor(input.activity_type, pace) * weightKg * (input.duration_s / 3600), 1);
    method = 'met_formula';
  }
  const { rows } = await tx.query<CardioRow>(
    `INSERT INTO cardio_activities (user_id, session_id, activity_type, local_date, user_timezone, started_at, duration_s, distance_m, input_distance, input_distance_unit,
                                    avg_heart_rate, max_heart_rate, elevation_gain_m, energy_kcal_estimate, energy_estimate_method, rpe, source_channel, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING ${COLS}`,
    [
      tx.userId,
      input.session_id ?? null,
      input.activity_type,
      local,
      profile.timezone,
      startedAt,
      input.duration_s,
      distanceM,
      input.distance?.value ?? null,
      input.distance?.unit ?? null,
      input.avg_heart_rate ?? null,
      input.max_heart_rate ?? null,
      input.elevation_gain_m ?? null,
      energy,
      method,
      input.rpe ?? null,
      ctx.channel,
      input.notes ?? null,
    ],
  );
  const row = rows[0]!;
  const undo = makeUndo('cardio_log', { op: 'delete', cardio_activity_id: row.id }, now);
  await audit(tx, ctx, {
    action: 'cardio_activity.log',
    entityType: 'cardio_activity',
    entityId: row.id,
    metadata: { activity_type: input.activity_type, duration_s: input.duration_s, distance_m: distanceM, undo },
  });
  return { activity: toDto(row, refMaxHr(profile, now)), undo };
}

export async function logCardio(tx: UserTx, ctx: ActorContext, now: Date, input: CardioInput): Promise<CardioWriteResult> {
  const profile = await getProfileInfo(tx);
  return insertOne(tx, ctx, profile, now, input, await latestWeightKg(tx));
}

export async function logCardioBulk(tx: UserTx, ctx: ActorContext, now: Date, inputs: readonly CardioInput[]): Promise<CardioWriteResult[]> {
  const profile = await getProfileInfo(tx);
  const weight = await latestWeightKg(tx);
  const out: CardioWriteResult[] = [];
  for (const i of inputs) out.push(await insertOne(tx, ctx, profile, now, i, weight));
  return out;
}

export async function deleteCardio(tx: UserTx, ctx: ActorContext, id: string): Promise<{ id: string; deleted: true }> {
  const res = await tx.query(`UPDATE cardio_activities SET status = 'deleted', deleted_at = now() WHERE id = $1 AND user_id = $2 AND status = 'active'`, [id, tx.userId]);
  if (!res.rowCount) throw Errors.notFound('Cardio activity');
  await audit(tx, ctx, { action: 'cardio_activity.delete', entityType: 'cardio_activity', entityId: id });
  return { id, deleted: true };
}

export async function restoreCardio(tx: UserTx, ctx: ActorContext, id: string): Promise<{ id: string; restored: true }> {
  const res = await tx.query(`UPDATE cardio_activities SET status = 'active', deleted_at = NULL WHERE id = $1 AND user_id = $2 AND status = 'deleted'`, [id, tx.userId]);
  if (!res.rowCount) throw Errors.notFound('Cardio activity');
  await audit(tx, ctx, { action: 'cardio_activity.restore', entityType: 'cardio_activity', entityId: id });
  return { id, restored: true };
}

export type CardioOverview = CardioOverviewDto & {
  activities: CardioActivity[];
  zone_totals_7d: { zone: number; minutes: number }[];
  weekly_series: { week_start: string; total_moving_s: number; total_distance_m: number | null; count: number; avg_pace_s_per_km: number | null }[];
};

export async function getCardioOverview(tx: UserTx, now: Date, q: z.infer<typeof CardioQuery>): Promise<CardioOverview> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -55);
  const { rows } = await tx.query<CardioRow>(
    `SELECT ${COLS} FROM cardio_activities WHERE user_id = $1 AND status = 'active' AND local_date BETWEEN $2 AND $3 AND ($4::text IS NULL OR activity_type = $4)
      ORDER BY started_at DESC LIMIT $5`,
    [tx.userId, from, to, q.activity_type ?? null, q.limit],
  );
  const refMax = refMaxHr(profile, now);
  const activities = rows.map((r) => toDto(r, refMax));
  const withDistance = activities.filter((a) => a.distance_m !== null);
  const pace = cardioPace(withDistance.map((a) => ({ distanceM: a.distance_m, movingSeconds: a.duration_s })));
  const hrActs = activities.filter((a) => a.avg_heart_rate !== null);
  const hrWeighted = hrActs.reduce((s, a) => s + a.avg_heart_rate! * a.duration_s, 0);
  const hrSecs = hrActs.reduce((s, a) => s + a.duration_s, 0);
  const byType = new Map<CardioActivityType, { count: number; secs: number; dist: number | null }>();
  for (const a of activities) {
    const cur = byType.get(a.activity_type) ?? { count: 0, secs: 0, dist: null };
    cur.count += 1;
    cur.secs += a.duration_s;
    if (a.distance_m !== null) cur.dist = (cur.dist ?? 0) + a.distance_m;
    byType.set(a.activity_type, cur);
  }
  const weeks = new Map<string, { secs: number; dist: number | null; count: number; distSecs: number }>();
  for (const a of activities) {
    const w = weekStartOf(a.local_date, profile.weekStart);
    const cur = weeks.get(w) ?? { secs: 0, dist: null, count: 0, distSecs: 0 };
    cur.secs += a.duration_s;
    cur.count += 1;
    if (a.distance_m !== null) {
      cur.dist = (cur.dist ?? 0) + a.distance_m;
      cur.distSecs += a.duration_s;
    }
    weeks.set(w, cur);
  }
  const weekly = [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week_start, v]) => ({ week_start, total_moving_s: v.secs, total_distance_m: v.dist === null ? null : round(v.dist, 2), count: v.count }));
  const zoneTotals = [1, 2, 3, 4, 5].map((zone) => ({ zone, minutes: 0 }));
  const from7 = addDays(today, -6);
  for (const a of activities) {
    if (a.local_date < from7 || !a.hr_zones) continue;
    for (const z of a.hr_zones) zoneTotals[z.zone - 1]!.minutes = round(zoneTotals[z.zone - 1]!.minutes + z.minutes, 1);
  }
  const totalDistance = withDistance.length ? round(withDistance.reduce((s, a) => s + a.distance_m!, 0), 2) : null;
  return {
    range: { from, to },
    activities,
    rollups: {
      total_moving_s: activities.reduce((s, a) => s + a.duration_s, 0),
      total_distance_m: totalDistance,
      avg_pace_s_per_km: pace.secondsPerKm === null ? null : round(pace.secondsPerKm, 1),
      avg_heart_rate: hrSecs ? round(hrWeighted / hrSecs, 0) : null,
      distance_activities_count: withDistance.length,
      stationary_activities_count: activities.length - withDistance.length,
    },
    by_type: [...byType.entries()].map(([activity_type, v]) => ({
      activity_type,
      count: v.count,
      total_moving_s: v.secs,
      total_distance_m: v.dist === null ? null : round(v.dist, 2),
    })),
    weekly,
    zone_totals_7d: zoneTotals,
    weekly_series: [...weeks.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([week_start, v]) => ({
        week_start,
        total_moving_s: v.secs,
        total_distance_m: v.dist === null ? null : round(v.dist, 2),
        count: v.count,
        avg_pace_s_per_km: v.dist ? round((v.distSecs * 1000) / v.dist, 1) : null,
      })),
  };
}

export async function weekCardioTotals(tx: UserTx, from: string, to: string): Promise<{ count: number; moving_s: number; distance_m: number | null }> {
  const { rows } = await tx.query<{ n: number; s: number | null; d: string | null }>(
    `SELECT count(*)::int AS n, sum(duration_s)::int AS s, sum(distance_m)::text AS d FROM cardio_activities WHERE user_id = $1 AND status = 'active' AND local_date BETWEEN $2 AND $3`,
    [tx.userId, from, to],
  );
  const r = rows[0];
  return { count: r?.n ?? 0, moving_s: r?.s ?? 0, distance_m: toNum(r?.d ?? null) === null ? null : round(Number(r!.d), 2) };
}
