/** Training repositories: exercises, exercise_variants, workout_templates, workout_template_days, workout_sessions, exercise_sets, cardio_activities. */
import type { UserTx } from '../scoped-db';
import type {
  CardioActivityRow,
  ExerciseRow,
  ExerciseSetRow,
  ExerciseVariantRow,
  WorkoutSessionRow,
  WorkoutTemplateDayRow,
  WorkoutTemplateRow,
} from './types';

// ─────────────────────────────────────────── exercises

export async function searchExercises(tx: UserTx, query: string, limit = 10): Promise<(ExerciseRow & { score: number })[]> {
  const q = query.trim().toLowerCase();
  const { rows } = await tx.query<ExerciseRow & { score: number }>(
    `SELECT e.*, greatest(similarity(e.search_text, $2), word_similarity($2, e.search_text)) AS score
       FROM exercises e
      WHERE (e.user_id IS NULL OR e.user_id = $1) AND e.archived_at IS NULL
        AND (e.search_text % $2 OR e.search_text ILIKE '%' || $2 || '%' OR $2 = ANY(e.aliases))
      ORDER BY score DESC, e.name LIMIT $3`,
    [tx.userId, q, Math.min(limit, 50)],
  );
  return rows;
}

export async function getExercise(tx: UserTx, id: string): Promise<ExerciseRow | null> {
  const { rows } = await tx.query<ExerciseRow>('SELECT * FROM exercises WHERE id = $2 AND (user_id IS NULL OR user_id = $1)', [tx.userId, id]);
  return rows[0] ?? null;
}

export async function getExerciseBySlug(tx: UserTx, slug: string): Promise<ExerciseRow | null> {
  const { rows } = await tx.query<ExerciseRow>(
    'SELECT * FROM exercises WHERE slug = $2 AND (user_id IS NULL OR user_id = $1) ORDER BY (user_id IS NOT NULL) DESC LIMIT 1',
    [tx.userId, slug],
  );
  return rows[0] ?? null;
}

export async function listVariants(tx: UserTx, exerciseId: string): Promise<ExerciseVariantRow[]> {
  const { rows } = await tx.query<ExerciseVariantRow>(
    'SELECT * FROM exercise_variants WHERE exercise_id = $2 AND (user_id IS NULL OR user_id = $1) AND archived_at IS NULL ORDER BY name',
    [tx.userId, exerciseId],
  );
  return rows;
}

// ─────────────────────────────────────────── templates

export async function getActiveTemplate(tx: UserTx): Promise<{ template: WorkoutTemplateRow; days: WorkoutTemplateDayRow[] } | null> {
  const t = await tx.query<WorkoutTemplateRow>(
    'SELECT * FROM workout_templates WHERE user_id = $1 AND is_active AND archived_at IS NULL',
    [tx.userId],
  );
  const template = t.rows[0];
  if (!template) return null;
  const d = await tx.query<WorkoutTemplateDayRow>(
    'SELECT * FROM workout_template_days WHERE template_id = $1 AND user_id = $2 ORDER BY cycle_position',
    [template.id, tx.userId],
  );
  return { template, days: d.rows };
}

export async function listTemplates(tx: UserTx): Promise<WorkoutTemplateRow[]> {
  const { rows } = await tx.query<WorkoutTemplateRow>(
    'SELECT * FROM workout_templates WHERE user_id = $1 AND archived_at IS NULL ORDER BY is_active DESC, name',
    [tx.userId],
  );
  return rows;
}

/** Advance the rotating cycle after a template session completes (sequence_preserving drift policy). */
export async function advanceCycle(tx: UserTx, templateId: string, completedPosition: number): Promise<WorkoutTemplateRow | null> {
  const { rows } = await tx.query<WorkoutTemplateRow>(
    `UPDATE workout_templates SET
       next_cycle_position = CASE WHEN $3 >= cycle_length THEN 1 ELSE $3 + 1 END,
       cycle_number = CASE WHEN $3 >= cycle_length THEN cycle_number + 1 ELSE cycle_number END
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [templateId, tx.userId, completedPosition],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────── sessions

export async function getInProgressSession(tx: UserTx): Promise<WorkoutSessionRow | null> {
  const { rows } = await tx.query<WorkoutSessionRow>(
    `SELECT * FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress'`,
    [tx.userId],
  );
  return rows[0] ?? null;
}

export async function getSession(tx: UserTx, id: string): Promise<{ session: WorkoutSessionRow; sets: ExerciseSetRow[] } | null> {
  const s = await tx.query<WorkoutSessionRow>('SELECT * FROM workout_sessions WHERE id = $1 AND user_id = $2', [id, tx.userId]);
  const session = s.rows[0];
  if (!session) return null;
  const sets = await tx.query<ExerciseSetRow>(
    'SELECT * FROM exercise_sets WHERE session_id = $1 AND user_id = $2 ORDER BY block_index, set_index',
    [id, tx.userId],
  );
  return { session, sets: sets.rows };
}

export async function listSessions(tx: UserTx, opts: { from?: string; to?: string; status?: string[]; limit?: number } = {}): Promise<WorkoutSessionRow[]> {
  const { rows } = await tx.query<WorkoutSessionRow>(
    `SELECT * FROM workout_sessions WHERE user_id = $1 AND status <> 'deleted'
       AND ($2::date IS NULL OR local_date >= $2) AND ($3::date IS NULL OR local_date <= $3)
       AND ($4::text[] IS NULL OR status = ANY($4))
     ORDER BY local_date DESC, started_at DESC NULLS LAST LIMIT $5`,
    [tx.userId, opts.from ?? null, opts.to ?? null, opts.status ?? null, Math.min(opts.limit ?? 50, 500)],
  );
  return rows;
}

export interface SessionInsert {
  localDate: string;
  userTimezone: string;
  sourceChannel: WorkoutSessionRow['source_channel'];
  status?: WorkoutSessionRow['status'];
  startedAt?: Date | string | null;
  endedAt?: Date | string | null;
  templateId?: string | null;
  templateDayId?: string | null;
  cycleNumber?: number | null;
  cyclePosition?: number | null;
  title?: string | null;
  planSnapshot?: unknown;
  bodyweightRefKg?: number | string | null;
  bodyweightRefSource?: string | null;
  sessionRpe?: number | null;
  notes?: string | null;
  clientMutationId?: string | null;
  agentRunId?: string | null;
}

export async function insertSession(tx: UserTx, s: SessionInsert): Promise<WorkoutSessionRow> {
  const { rows } = await tx.query<WorkoutSessionRow>(
    `INSERT INTO workout_sessions (user_id, template_id, template_day_id, cycle_number, cycle_position, title, local_date, user_timezone,
       started_at, ended_at, status, plan_snapshot_json, bodyweight_ref_kg, bodyweight_ref_source, session_rpe, notes, source_channel,
       client_mutation_id, agent_run_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
    [
      tx.userId, s.templateId ?? null, s.templateDayId ?? null, s.cycleNumber ?? null, s.cyclePosition ?? null, s.title ?? null,
      s.localDate, s.userTimezone, s.startedAt ?? (s.status === 'planned' ? null : new Date()), s.endedAt ?? null,
      s.status ?? 'in_progress', s.planSnapshot === undefined ? null : JSON.stringify(s.planSnapshot), s.bodyweightRefKg ?? null,
      s.bodyweightRefSource ?? null, s.sessionRpe ?? null, s.notes ?? null, s.sourceChannel, s.clientMutationId ?? null, s.agentRunId ?? null,
    ],
  );
  return rows[0]!;
}

export async function finishSession(
  tx: UserTx,
  id: string,
  outcome: { status: 'completed' | 'abandoned' | 'skipped'; endedAt?: Date | string; sessionRpe?: number | null; notes?: string | null },
): Promise<WorkoutSessionRow | null> {
  const { rows } = await tx.query<WorkoutSessionRow>(
    `UPDATE workout_sessions SET status = $3, ended_at = coalesce($4::timestamptz, now()), session_rpe = coalesce($5, session_rpe),
       notes = coalesce($6, notes)
     WHERE id = $1 AND user_id = $2 AND status = 'in_progress' RETURNING *`,
    [id, tx.userId, outcome.status, outcome.endedAt ?? null, outcome.sessionRpe ?? null, outcome.notes ?? null],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────── sets

export interface SetInsert {
  sessionId: string;
  exerciseId: string;
  variantId?: string | null;
  blockIndex: number;
  setIndex: number;
  supersetGroup?: number | null;
  setType?: string;
  loadMode: ExerciseSetRow['load_mode'];
  inputLoad?: number | string | null;
  inputUnit?: 'kg' | 'lb' | null;
  /** 12-decimal exact string from @cadence/domain unit conversion (e.g. '11.339809250000'). */
  canonicalLoadKg?: string | null;
  bodyweightRefKg?: number | string | null;
  bodyweightFraction?: number | string | null;
  effectiveLoadKg?: string | null;
  reps?: number | null;
  rir?: number | null;
  durationS?: number | null;
  distanceM?: number | string | null;
  tempo?: string | null;
  e1rmKg?: number | string | null;
  prFlags?: string[];
  isCompleted?: boolean;
  completedAt?: Date | string | null;
  notes?: string | null;
  clientMutationId?: string | null;
}

export async function insertSet(tx: UserTx, s: SetInsert): Promise<ExerciseSetRow> {
  const { rows } = await tx.query<ExerciseSetRow>(
    `INSERT INTO exercise_sets (user_id, session_id, exercise_id, variant_id, block_index, set_index, superset_group, set_type, load_mode,
       input_load, input_unit, canonical_load_kg, bodyweight_ref_kg, bodyweight_fraction, effective_load_kg, reps, rir, duration_s,
       distance_m, tempo, e1rm_kg, pr_flags, is_completed, completed_at, notes, client_mutation_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING *`,
    [
      tx.userId, s.sessionId, s.exerciseId, s.variantId ?? null, s.blockIndex, s.setIndex, s.supersetGroup ?? null, s.setType ?? 'working',
      s.loadMode, s.inputLoad ?? null, s.inputUnit ?? null, s.canonicalLoadKg ?? null, s.bodyweightRefKg ?? null,
      s.bodyweightFraction ?? null, s.effectiveLoadKg ?? null, s.reps ?? null, s.rir ?? null, s.durationS ?? null, s.distanceM ?? null,
      s.tempo ?? null, s.e1rmKg ?? null, s.prFlags ?? [], s.isCompleted ?? true, s.completedAt ?? new Date(), s.notes ?? null,
      s.clientMutationId ?? null,
    ],
  );
  return rows[0]!;
}

export async function deleteSet(tx: UserTx, setId: string): Promise<boolean> {
  const res = await tx.query('DELETE FROM exercise_sets WHERE id = $1 AND user_id = $2', [setId, tx.userId]);
  return (res.rowCount ?? 0) > 0;
}

/** Historical bests for PR detection: best e1RM, heaviest effective load, best reps at each load. */
export async function exerciseBests(
  tx: UserTx,
  exerciseId: string,
  opts: { excludeSessionId?: string } = {},
): Promise<{ best_e1rm_kg: string | null; best_load_kg: string | null; best_volume_kg: string | null }> {
  const { rows } = await tx.query<{ best_e1rm_kg: string | null; best_load_kg: string | null; best_volume_kg: string | null }>(
    `SELECT max(s.e1rm_kg) AS best_e1rm_kg, max(s.effective_load_kg) AS best_load_kg,
            max(s.effective_load_kg * s.reps) AS best_volume_kg
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id
      WHERE s.user_id = $1 AND s.exercise_id = $2 AND s.is_completed AND s.set_type <> 'warmup'
        AND w.status = 'completed' AND ($3::uuid IS NULL OR s.session_id <> $3)`,
    [tx.userId, exerciseId, opts.excludeSessionId ?? null],
  );
  return rows[0]!;
}

/** Last completed working sets for an exercise ("last time" panel). */
export async function lastPerformance(tx: UserTx, exerciseId: string): Promise<ExerciseSetRow[]> {
  const { rows } = await tx.query<ExerciseSetRow>(
    `WITH last AS (
       SELECT s.session_id FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id
        WHERE s.user_id = $1 AND s.exercise_id = $2 AND w.status = 'completed'
        ORDER BY w.local_date DESC, w.started_at DESC LIMIT 1)
     SELECT s.* FROM exercise_sets s WHERE s.session_id = (SELECT session_id FROM last) AND s.exercise_id = $2
     ORDER BY s.block_index, s.set_index`,
    [tx.userId, exerciseId],
  );
  return rows;
}

// ─────────────────────────────────────────── cardio

export async function listCardio(tx: UserTx, opts: { from?: string; to?: string; limit?: number } = {}): Promise<CardioActivityRow[]> {
  const { rows } = await tx.query<CardioActivityRow>(
    `SELECT * FROM cardio_activities WHERE user_id = $1 AND status = 'active'
       AND ($2::date IS NULL OR local_date >= $2) AND ($3::date IS NULL OR local_date <= $3)
     ORDER BY started_at DESC LIMIT $4`,
    [tx.userId, opts.from ?? null, opts.to ?? null, Math.min(opts.limit ?? 50, 500)],
  );
  return rows;
}

export interface CardioInsert {
  activityType: string;
  localDate: string;
  userTimezone: string;
  startedAt: Date | string;
  durationS: number;
  distanceM?: number | string | null;
  inputDistance?: number | string | null;
  inputDistanceUnit?: string | null;
  avgHeartRate?: number | null;
  maxHeartRate?: number | null;
  elevationGainM?: number | null;
  energyKcalEstimate?: number | null;
  energyEstimateMethod?: 'device' | 'met_formula' | 'user' | null;
  rpe?: number | null;
  sourceChannel: string;
  sessionId?: string | null;
  notes?: string | null;
  clientMutationId?: string | null;
}

export async function insertCardio(tx: UserTx, c: CardioInsert): Promise<CardioActivityRow> {
  const { rows } = await tx.query<CardioActivityRow>(
    `INSERT INTO cardio_activities (user_id, session_id, activity_type, local_date, user_timezone, started_at, duration_s, distance_m,
       input_distance, input_distance_unit, avg_heart_rate, max_heart_rate, elevation_gain_m, energy_kcal_estimate,
       energy_estimate_method, rpe, source_channel, notes, client_mutation_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
    [
      tx.userId, c.sessionId ?? null, c.activityType, c.localDate, c.userTimezone, c.startedAt, c.durationS, c.distanceM ?? null,
      c.inputDistance ?? null, c.inputDistanceUnit ?? null, c.avgHeartRate ?? null, c.maxHeartRate ?? null, c.elevationGainM ?? null,
      c.energyKcalEstimate ?? null, c.energyEstimateMethod ?? null, c.rpe ?? null, c.sourceChannel, c.notes ?? null,
      c.clientMutationId ?? null,
    ],
  );
  return rows[0]!;
}

export async function deleteCardio(tx: UserTx, id: string): Promise<CardioActivityRow | null> {
  const { rows } = await tx.query<CardioActivityRow>(
    `UPDATE cardio_activities SET status = 'deleted', deleted_at = now() WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING *`,
    [id, tx.userId],
  );
  return rows[0] ?? null;
}
