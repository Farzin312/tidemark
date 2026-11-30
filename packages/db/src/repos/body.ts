/** Body repositories: body_measurements (weigh-ins, girths, body-fat %, resting HR). */
import type { UserTx } from '../scoped-db';
import type { BodyMeasurementRow } from './types';

export async function listMeasurements(
  tx: UserTx,
  opts: { metric?: string; from?: string; to?: string; includeExcluded?: boolean; limit?: number } = {},
): Promise<BodyMeasurementRow[]> {
  const { rows } = await tx.query<BodyMeasurementRow>(
    `SELECT * FROM body_measurements WHERE user_id = $1 AND status = 'active'
       AND ($2::text IS NULL OR metric = $2) AND ($3::date IS NULL OR local_date >= $3) AND ($4::date IS NULL OR local_date <= $4)
       AND ($5::boolean OR NOT excluded_from_trend)
     ORDER BY measured_at LIMIT $6`,
    [tx.userId, opts.metric ?? null, opts.from ?? null, opts.to ?? null, opts.includeExcluded ?? true, Math.min(opts.limit ?? 1000, 5000)],
  );
  return rows;
}

export async function latestMeasurement(tx: UserTx, metric: string): Promise<BodyMeasurementRow | null> {
  const { rows } = await tx.query<BodyMeasurementRow>(
    `SELECT * FROM body_measurements WHERE user_id = $1 AND metric = $2 AND status = 'active' ORDER BY measured_at DESC LIMIT 1`,
    [tx.userId, metric],
  );
  return rows[0] ?? null;
}

export interface MeasurementInsert {
  metric: string;
  measuredAt: Date | string;
  localDate: string;
  userTimezone: string;
  valueCanonical: number | string;
  canonicalUnit: BodyMeasurementRow['canonical_unit'];
  inputValue: number | string;
  inputUnit: string;
  sourceChannel: string;
  side?: BodyMeasurementRow['side'];
  context?: Record<string, unknown>;
  notes?: string | null;
  clientMutationId?: string | null;
  excludedFromTrend?: boolean;
  exclusionReason?: string | null;
}

export async function insertMeasurement(tx: UserTx, m: MeasurementInsert): Promise<BodyMeasurementRow> {
  const { rows } = await tx.query<BodyMeasurementRow>(
    `INSERT INTO body_measurements (user_id, metric, measured_at, local_date, user_timezone, value_canonical, canonical_unit,
       input_value, input_unit, side, context_json, source_channel, notes, client_mutation_id, excluded_from_trend, exclusion_reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16) RETURNING *`,
    [
      tx.userId, m.metric, m.measuredAt, m.localDate, m.userTimezone, m.valueCanonical, m.canonicalUnit, m.inputValue, m.inputUnit,
      m.side ?? 'none', JSON.stringify(m.context ?? {}), m.sourceChannel, m.notes ?? null, m.clientMutationId ?? null,
      m.excludedFromTrend ?? false, m.excludedFromTrend ? (m.exclusionReason ?? 'user_excluded') : null,
    ],
  );
  return rows[0]!;
}

/** Soft delete (void). Returns the row as it was voided, or null if not found/already void. */
export async function voidMeasurement(tx: UserTx, id: string): Promise<BodyMeasurementRow | null> {
  const { rows } = await tx.query<BodyMeasurementRow>(
    `UPDATE body_measurements SET status = 'deleted', deleted_at = now() WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING *`,
    [id, tx.userId],
  );
  return rows[0] ?? null;
}

export async function setTrendExclusion(tx: UserTx, id: string, excluded: boolean, reason?: string): Promise<BodyMeasurementRow | null> {
  const { rows } = await tx.query<BodyMeasurementRow>(
    `UPDATE body_measurements SET excluded_from_trend = $3, exclusion_reason = CASE WHEN $3 THEN $4 ELSE NULL END
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [id, tx.userId, excluded, reason ?? 'user_excluded'],
  );
  return rows[0] ?? null;
}
