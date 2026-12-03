/**
 * Training: sessions (template day / ad-hoc / clone with progressive overload), single + bulk set logging with
 * exact canonical kg (numeric(16,12)), effective load per load mode, Epley/Brzycki e1RM, live PR flags,
 * finish/abandon/reopen with the rotating-cycle cursor (e.g. 6 sessions in 14 days), templates and the overview.
 */
import { z } from 'zod/v4';
import {
  CustomExerciseInput, CustomExercisePatchInput, ExerciseVariantInput, LOAD_MODES, SET_TYPES, PlannedExercise, ProgramDefer, ProgramDriftPolicy, ProgramScheduleMode, TemplateDayInput, TemplateDayMetadata, WorkoutPlanDayMetadata, WorkoutPlanSnapshot,
  type ExerciseSetDto, type LoadMode, type NextPlannedSessionDto, type PlannedExerciseDto,
  type TrainingOverviewDto, type UndoRef, type WorkoutSessionDto, type WorkoutSessionPatchInput, type WorkoutTemplateDto,
} from '@cadence/contracts';
import { compareTrainingAdherence, distanceMeters, estimatedOneRepMax, nextCyclePosition, nextScheduledSession } from '@cadence/domain';
import type { UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit, getProfileInfo, makeUndo, todayFor, undoExpiry, uuidv7, type ProfileInfo } from '../core';
import { AppError, Errors } from '../errors';
import { canonicalKg, effectiveLoadKg, round, toNum, toScaled, trimDecimal } from '../util/num';
import { addDays, daysBetween, localDate, weekStartOf } from '../util/time';
import { weekCardioTotals } from './cardio';
import { normalizeFoodText } from './food-core';

const Uuid = z.uuid();
const InstantS = z.iso.datetime({ offset: true });

export { CustomExerciseInput, CustomExercisePatchInput, ExerciseVariantInput };

export const WorkoutStartInput = z
  .object({
    template_day_id: Uuid.optional(),
    next_planned: z.boolean().optional(),
    title: z.string().trim().min(1).max(120).optional(),
    clone_session_id: Uuid.optional(),
    overload_kg: z.number().min(-50).max(50).default(0),
    started_at: InstantS.optional(),
    bodyweight_ref: z.object({ value: z.number().gt(0), unit: z.enum(['kg', 'lb']) }).optional(),
  })
  .refine((v) => [v.template_day_id, v.next_planned ? true : undefined, v.title, v.clone_session_id].filter((x) => x !== undefined).length >= 1, {
    message: 'Provide template_day_id, next_planned, title or clone_session_id',
  });
export type WorkoutStartInput = z.infer<typeof WorkoutStartInput>;

const SetFields = z.object({
    exercise_id: Uuid.optional(),
    exercise: z.string().trim().min(1).max(120).optional(),
    variant_id: Uuid.nullable().optional(),
    block_index: z.number().int().min(0).max(200).optional(),
    set_index: z.number().int().min(0).max(200).optional(),
    set_type: z.enum(SET_TYPES).default('working'),
    load_mode: z.enum(LOAD_MODES).optional(),
    load: z.object({ value: z.number().min(0).max(2000), unit: z.enum(['kg', 'lb']) }).nullable().optional(),
    reps: z.number().int().min(0).max(1000).nullable().optional(),
    rir: z.number().min(0).max(10).multipleOf(0.5).nullable().optional(),
    duration_s: z.number().int().min(1).max(86400).nullable().optional(),
    distance: z.object({ value: z.number().gt(0), unit: z.enum(['m', 'km', 'mi', 'yd']) }).nullable().optional(),
    completed: z.boolean().default(true),
    completed_at: InstantS.optional(),
    notes: z.string().max(300).nullable().optional(),
    client_set_id: Uuid.optional(),
  });
export const SetInput = SetFields.refine((v) => (v.exercise_id === undefined) !== (v.exercise === undefined), { message: 'exactly one of exercise_id, exercise is required' });
export type SetInput = z.infer<typeof SetInput>;

export const WorkoutSetPatchInput = z.strictObject({
  ...SetFields.pick({
    load: true, reps: true, rir: true, duration_s: true, distance: true, notes: true,
  }).partial().shape,
  set_type: z.enum(SET_TYPES).optional(),
  completed: z.boolean().optional(),
  is_completed: z.boolean().optional(),
  weight: z.number().min(0).max(2000).nullable().optional(),
  load_unit: z.enum(['kg', 'lb']).optional(),
  weight_kg: z.number().min(0).max(2000).nullable().optional(),
  rpe: z.number().min(0).max(10).multipleOf(0.5).nullable().optional(),
}).refine((input) => Object.keys(input).length > 0, 'Nothing to update')
  .refine((input) => [input.weight, input.weight_kg, input.load].filter((value) => value !== undefined).length <= 1, { message: 'Provide one weight field', path: ['weight'] })
  .refine((input) => input.load_unit === undefined || input.weight !== undefined, { message: 'load_unit requires weight', path: ['load_unit'] })
  .refine((input) => input.rpe === undefined || input.rir === undefined, { message: 'Provide rpe or rir', path: ['rpe'] })
  .refine((input) => input.completed === undefined || input.is_completed === undefined, { message: 'Provide one completion field', path: ['is_completed'] });
type WorkoutSetPatchInput = z.infer<typeof WorkoutSetPatchInput>;

export const PreviousSetsInput = z.array(Uuid).min(1).max(30);
export const SaveWorkoutTemplateInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).optional(),
});

export const LogSetsInput = z.object({ sets: z.array(SetInput).min(1).max(60) });
export type LogSetsInput = z.infer<typeof LogSetsInput>;

export const FinishInput = z.object({
  action: z.enum(['finish', 'abandon', 'reopen']).default('finish'),
  ended_at: InstantS.optional(),
  session_rpe: z.number().min(1).max(10).optional(),
  notes: z.string().max(2000).optional(),
});
export type FinishInput = z.infer<typeof FinishInput>;

export const TemplateInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).nullable().optional(),
  schedule_mode: ProgramScheduleMode.default('rotating_cycle'),
  cycle_span_days: z.number().int().min(1).max(56),
  drift_policy: ProgramDriftPolicy.default('sequence_preserving'),
  catch_up_window_days: z.number().int().min(1).max(7).nullable().optional(),
  anchor_date: z.iso.date().optional(),
  activate: z.boolean().default(true),
  days: z.array(TemplateDayInput).min(1).max(28),
});
export type TemplateInput = z.infer<typeof TemplateInput>;

export const TemplatePatchInput = z.object({
  schedule_mode: ProgramScheduleMode.optional(),
  cycle_span_days: z.number().int().min(1).max(56).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  drift_policy: ProgramDriftPolicy.optional(),
  catch_up_window_days: z.number().int().min(1).max(7).nullable().optional(),
  is_active: z.boolean().optional(),
  /** Manually move the cursor (skip / repeat a day). */
  advance: z.enum(['next', 'previous']).optional(),
  defer: ProgramDefer.optional(),
  set_next_cycle_position: z.number().int().min(1).max(28).optional(),
  days: z.array(TemplateDayInput).min(1).max(28).optional(),
}).refine((p) => !p.defer || (!p.advance && p.set_next_cycle_position === undefined), {
  path: ['defer'], message: 'Defer and advance must be requested separately',
});
export type TemplatePatchInput = z.infer<typeof TemplatePatchInput>;

// ─────────────────────────────────────────── exercises

export interface ExerciseRecord {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
  tracking_type: 'load_reps' | 'reps_only' | 'duration' | 'distance_duration' | 'load_duration';
  default_load_mode: LoadMode;
  bodyweight_fraction: string | null;
  movement_pattern: string;
  primary_muscles: string[];
  secondary_muscles: string[];
  equipment: string[];
  is_unilateral: boolean;
  source: string;
}

const EX_COLS = `e.id, e.slug, e.name, e.aliases, e.tracking_type, e.default_load_mode, e.bodyweight_fraction, e.movement_pattern, e.primary_muscles, e.secondary_muscles, e.equipment, e.is_unilateral, e.source`;

const EXERCISE_SYNONYMS: readonly [RegExp, string][] = [
  [/\bdb\b/g, 'dumbbell'],
  [/\bbb\b/g, 'barbell'],
  [/\bkb\b/g, 'kettlebell'],
  [/\bohp\b/g, 'overhead press'],
  [/\brdl\b/g, 'romanian deadlift'],
  [/\bsldl\b/g, 'stiff legged deadlift'],
  [/\b(pull|chin|push)\s*ups?\b/g, '$1 up'],
  [/\bpull\s*downs?\b/g, 'pulldown'],
  [/\b(curl|dip|row|squat|lunge|raise|extension|nordic|deadlift|shrug)s\b/g, '$1'],
  [/\b(press|crunch)es\b/g, '$1'],
  [/\bflies\b/g, 'fly'],
  [/\bcalves\b/g, 'calf'],
  [/\bhamstring curl\b/g, 'leg curl'],
  [/\b(stiff|straight) legs?(?:ged)?\b/g, 'stiff legged'],
  [/\bsingle (arm|leg)\b/g, 'one $1'],
  [/\b(?:underhand|supinated)\b/g, 'supinated'],
  [/\b(?:overhand|pronated|standard)\b/g, 'standard'],
  [/\bnarrow\b/g, 'close'],
];

export function normalizeExerciseText(text: string): string {
  let t = normalizeFoodText(text);
  for (const [re, rep] of EXERCISE_SYNONYMS) t = t.replace(re, rep);
  return t.replace(/\s+/g, ' ').trim();
}

const IDENTITY_MODIFIERS = [
  /\b(?:nordic|reverse|bulgarian|sumo|stiff legged|romanian)\b/g,
  /\b(?:wide|neutral|close|supinated|standard)\b/g,
  /\b(?:one arm|one leg|unilateral|bilateral)\b/g,
  /\b(?:weighted|assisted|bodyweight)\b/g,
];
const EQUIPMENT = /\b(?:dumbbell|barbell|cable|machine|smith|kettlebell|band|ez bar|trap bar|landmine)\b/g;
const ANGLE = /\b(?:incline|decline|flat)\b/g;
const POSTURE = /\b(?:seated|standing|lying|preacher)\b/g;
const MOVEMENT_ACTION = /\b(?:curl|press|row|raise|fly|squat|lunge|deadlift|pulldown|pushdown|pull up|chin up|push up|extension|dip|shrug|calf|crunch)\b/g;
const MOVEMENT_SUBTYPES: Readonly<Record<string, RegExp>> = {
  curl: /\b(?:hammer|concentration|spider|drag|zottman|wrist|leg|cross body|bayesian)\b/g,
  press: /\b(?:bench|chest|shoulder|overhead|military|arnold|floor|leg|push|squeeze|landmine)\b/g,
  row: /\b(?:bent over|chest supported|inverted|upright|pendlay|meadows|renegade|seal|t bar|yates|high|low)\b/g,
};

const EXERCISE_MODIFIER_CONFLICTS: readonly [RegExp, RegExp][] = [
  [/\bfront\b/, /\b(?:back|hack|goblet|sissy)\b/],
  [/\bsissy\b/, /\b(?:back|goblet|hack|split)\b/],
];

function modifierSignature(text: string, pattern: RegExp) {
  return [...new Set(text.match(pattern) ?? [])].sort().join(',');
}

export function hasExerciseModifierConflict(queryNorm: string, candidateText: string): boolean {
  const candidate = normalizeExerciseText(candidateText);
  for (const pattern of IDENTITY_MODIFIERS) {
    if (modifierSignature(queryNorm, pattern) !== modifierSignature(candidate, pattern)) return true;
  }
  for (const pattern of [EQUIPMENT, ANGLE, POSTURE]) {
    const a = modifierSignature(queryNorm, pattern);
    const b = modifierSignature(candidate, pattern);
    if (a && b && a !== b) return true;
  }
  return EXERCISE_MODIFIER_CONFLICTS.some(([a, b]) =>
    (a.test(queryNorm) && b.test(candidate)) || (b.test(queryNorm) && a.test(candidate)),
  );
}

function acceptsExerciseFuzzyMatch(query: string, name: string) {
  const candidate = normalizeExerciseText(name);
  const actions = query.match(MOVEMENT_ACTION) ?? [];
  const candidateActions = new Set(candidate.match(MOVEMENT_ACTION));
  if (actions.some((action) => !candidateActions.has(action))) return false;
  const subtypes = actions.flatMap((action) => MOVEMENT_SUBTYPES[action] ?? []);
  return !hasExerciseModifierConflict(query, candidate)
    && [EQUIPMENT, ANGLE, POSTURE, ...subtypes].every((pattern) => {
      const required = modifierSignature(query, pattern);
      return !required || required === modifierSignature(candidate, pattern);
    });
}

type ExerciseMatch = { match_type: 'exact' | 'alias' | 'partial'; match_reason: string };
type ScoredExercise = ExerciseRecord & { score: number; exact: boolean };

function exerciseMatch(row: ScoredExercise, q: string): ExerciseMatch {
  if (row.exact) return { match_type: 'exact', match_reason: 'Exercise name matches the query' };
  const alias = row.aliases.find((value) => normalizeExerciseText(value) === q);
  if (alias !== undefined) return { match_type: 'alias', match_reason: `Matched alias "${alias}"` };
  if (normalizeExerciseText(row.name) === q) return { match_type: 'exact', match_reason: 'Normalized exercise name matches the query' };
  return { match_type: 'partial', match_reason: q ? 'Similar exercise name or alias' : 'Matches catalog filters' };
}

const MATCH_PRIORITY = { exact: 0, alias: 1, partial: 2 } as const;

async function exerciseCandidatesByQuery(
  tx: UserTx, queries: readonly { normalized: string; text: string }[], pattern?: string, equipment?: string,
) {
  const { rows } = await tx.query<ScoredExercise & { query_index: number }>(
    `SELECT ${EX_COLS}, (search.position - 1)::int AS query_index,
            CASE WHEN search.normalized = '' THEN 1 ELSE GREATEST(
              similarity(e.search_text, search.normalized), word_similarity(search.normalized, e.search_text),
              COALESCE((SELECT max(word_similarity(search.normalized, lower(a))) FROM unnest(e.aliases) a), 0)
            ) END::float8 AS score,
            (lower(e.name) = lower(search.original) OR e.search_text = search.normalized) AS exact
       FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS search(normalized, original, position)
       CROSS JOIN exercises e
      WHERE (e.user_id IS NULL OR e.user_id = $1) AND e.archived_at IS NULL
        AND ($4::text IS NULL OR e.movement_pattern = $4)
        AND ($5::text IS NULL OR $5 = ANY(e.equipment))
      ORDER BY search.position, score DESC, CASE WHEN search.normalized <> '' THEN length(e.name) END, e.name, e.user_id NULLS LAST, e.id`,
    [tx.userId, queries.map((q) => q.normalized), queries.map((q) => q.text.trim()), pattern ?? null, equipment ?? null],
  );
  const groups = queries.map((): (ExerciseMatch & { row: ScoredExercise })[] => []);
  for (const { query_index: index, ...row } of rows) {
    groups[index]!.push({ row, ...exerciseMatch(row, queries[index]!.normalized) });
  }
  return groups.map((group) => group.sort((a, b) => MATCH_PRIORITY[a.match_type] - MATCH_PRIORITY[b.match_type]));
}

async function exerciseCandidates(tx: UserTx, normalized: string, text: string) {
  return (await exerciseCandidatesByQuery(tx, [{ normalized, text }]))[0]!;
}

export async function resolveExercise(tx: UserTx, text: string): Promise<ExerciseRecord | null> {
  const q = normalizeExerciseText(text);
  if (!q) return null;
  const candidates = await exerciseCandidates(tx, q, text);
  const direct = candidates.filter(({ match_type }) => match_type !== 'partial');
  if (direct.length) return direct[1]?.match_type === direct[0]!.match_type ? null : direct[0]!.row;
  const [best, second] = candidates.filter(({ row }) => row.score >= 0.72 && acceptsExerciseFuzzyMatch(q, row.name));
  return best && (!second || best.row.score - second.row.score >= 0.08) ? best.row : null;
}

export async function loadExercises(tx: UserTx, ids: readonly string[], includeArchived = true): Promise<Map<string, ExerciseRecord>> {
  if (!ids.length) return new Map();
  const { rows } = await tx.query<ExerciseRecord>(`SELECT ${EX_COLS} FROM exercises e WHERE e.id = ANY($1::uuid[]) AND (e.user_id IS NULL OR e.user_id = $2) AND ($3::boolean OR e.archived_at IS NULL)`, [
    [...new Set(ids)],
    tx.userId, includeArchived,
  ]);
  return new Map(rows.map((r) => [r.id, r]));
}

export const ExerciseSearchQuery = z.object({
  q: z.string().trim().max(120).optional(),
  movement_pattern: z.string().max(40).optional(),
  equipment: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

type ExerciseInput = z.infer<typeof CustomExerciseInput>;
type ExercisePatch = z.infer<typeof CustomExercisePatchInput>;

function exerciseSlug(name: string): string {
  const stem = normalizeExerciseText(name).replaceAll(' ', '-').slice(0, 46).replace(/-+$/, '') || 'exercise';
  return `${stem}-${uuidv7().replaceAll('-', '')}`;
}

function exerciseTags(value: string | readonly string[]): string[] {
  return [...new Set((typeof value === 'string' ? [value] : value).map((tag) => tag.toLowerCase()))];
}

export async function createCustomExercise(tx: UserTx, ctx: ActorContext, input: ExerciseInput) {
  const { rows } = await tx.query<ExerciseRecord>(
    `INSERT INTO exercises AS e
       (user_id, slug, name, search_text, tracking_type, default_load_mode, movement_pattern, primary_muscles, equipment,
        aliases, secondary_muscles, bodyweight_fraction, instructions, is_unilateral, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'user') RETURNING ${EX_COLS}`,
    [tx.userId, exerciseSlug(input.name), input.name, normalizeExerciseText(input.name) || input.name.toLowerCase(),
      input.tracking_type ?? (input.load_mode === 'bodyweight_only' ? 'reps_only' : 'load_reps'), input.load_mode,
      input.movement_pattern, exerciseTags(input.primary_muscle), exerciseTags(input.equipment),
      input.aliases ?? [], exerciseTags(input.secondary_muscles ?? []), input.bodyweight_fraction ?? null,
      input.instructions ?? null, input.is_unilateral ?? false],
  );
  const exercise = rows[0]!;
  await audit(tx, ctx, { action: 'exercise.create', entityType: 'exercise', entityId: exercise.id });
  return { exercise: {
    id: exercise.id, name: exercise.name, primary_muscle: exercise.primary_muscles[0]!,
    load_mode: exercise.default_load_mode, equipment: exercise.equipment[0] ?? null,
  } };
}

interface VariantRow {
  id: string;
  exercise_id: string;
  name: string;
  slug: string;
  grip: string | null;
  stance: string | null;
  angle_degrees: number | null;
  equipment_override: string[] | null;
  load_mode_override: LoadMode | null;
  bodyweight_fraction_override: string | null;
}

const VARIANT_COLS = 'id, exercise_id, name, slug, grip, stance, angle_degrees, equipment_override, load_mode_override, bodyweight_fraction_override';

function variantDto(row: VariantRow) {
  return { ...row, variant_id: row.id, bodyweight_fraction_override: toNum(row.bodyweight_fraction_override) };
}

export async function getExercise(tx: UserTx, exerciseId: string) {
  const { rows } = await tx.query<ExerciseRecord & { user_id: string | null; instructions: string | null }>(
    `SELECT ${EX_COLS}, e.user_id, e.instructions FROM exercises e
      WHERE e.id = $1 AND (e.user_id IS NULL OR e.user_id = $2) AND e.archived_at IS NULL`,
    [exerciseId, tx.userId],
  );
  const row = rows[0];
  if (!row) throw Errors.notFound('Exercise');
  const variants = await tx.query<VariantRow>(
    `SELECT ${VARIANT_COLS} FROM exercise_variants WHERE exercise_id = $1 AND (user_id IS NULL OR user_id = $2)
      AND archived_at IS NULL ORDER BY name, id`, [exerciseId, tx.userId],
  );
  const { user_id, source: _source, ...exercise } = row;
  return {
    ...exercise, exercise_id: row.id, is_owned_by_user: user_id === tx.userId,
    bodyweight_fraction: toNum(row.bodyweight_fraction), variants: variants.rows.map(variantDto),
  };
}

export async function updateCustomExercise(tx: UserTx, ctx: ActorContext, exerciseId: string, patch: ExercisePatch) {
  const values: Record<string, unknown> = {
    name: patch.name,
    search_text: patch.name === undefined ? undefined : normalizeExerciseText(patch.name) || patch.name.toLowerCase(),
    primary_muscles: patch.primary_muscle === undefined ? undefined : exerciseTags(patch.primary_muscle),
    secondary_muscles: patch.secondary_muscles === undefined ? undefined : exerciseTags(patch.secondary_muscles),
    equipment: patch.equipment === undefined ? undefined : exerciseTags(patch.equipment),
    movement_pattern: patch.movement_pattern,
    default_load_mode: patch.load_mode,
    tracking_type: patch.tracking_type,
    bodyweight_fraction: patch.bodyweight_fraction,
    aliases: patch.aliases,
    instructions: patch.instructions,
    is_unilateral: patch.is_unilateral,
  };
  const entries = Object.entries(values).filter(([, value]) => value !== undefined);
  if (!entries.length) throw Errors.validation('Nothing to update');
  const updated = await tx.query(
    `UPDATE exercises SET ${entries.map(([column], i) => `${column} = $${i + 3}`).join(', ')}
      WHERE id = $1 AND user_id = $2 AND archived_at IS NULL`,
    [exerciseId, tx.userId, ...entries.map(([, value]) => value)],
  );
  if (!updated.rowCount) throw Errors.notFound('Custom exercise');
  await audit(tx, ctx, { action: 'exercise.update', entityType: 'exercise', entityId: exerciseId });
  return getExercise(tx, exerciseId);
}

export async function archiveCustomExercise(tx: UserTx, ctx: ActorContext, exerciseId: string) {
  const updated = await tx.query(
    'UPDATE exercises SET archived_at = now() WHERE user_id = $1 AND id = $2 AND archived_at IS NULL',
    [tx.userId, exerciseId],
  );
  if (!updated.rowCount) throw Errors.notFound('Custom exercise');
  await audit(tx, ctx, { action: 'exercise.archive', entityType: 'exercise', entityId: exerciseId });
  return { exercise_id: exerciseId, archived: true as const };
}

export async function createExerciseVariant(tx: UserTx, ctx: ActorContext, exerciseId: string, input: z.infer<typeof ExerciseVariantInput>) {
  await getExercise(tx, exerciseId);
  const { rows } = await tx.query<VariantRow>(
    `INSERT INTO exercise_variants
       (exercise_id, user_id, slug, name, grip, stance, angle_degrees, equipment_override, load_mode_override, bodyweight_fraction_override)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${VARIANT_COLS}`,
    [exerciseId, tx.userId, exerciseSlug(input.name), input.name, input.grip ?? null, input.stance ?? null,
      input.angle_degrees ?? null, input.equipment_override ? exerciseTags(input.equipment_override) : null,
      input.load_mode_override ?? null, input.bodyweight_fraction_override ?? null],
  );
  const variant = variantDto(rows[0]!);
  await audit(tx, ctx, { action: 'exercise_variant.create', entityType: 'exercise_variant', entityId: variant.id, metadata: { exercise_id: exerciseId } });
  return { variant };
}

export async function searchExercises(tx: UserTx, query: z.infer<typeof ExerciseSearchQuery>) {
  return (await searchExercisesByQuery(tx, [query.q ?? ''], query))[0]!;
}

export async function searchExercisesByQuery(
  tx: UserTx, texts: readonly string[], filters: Omit<z.infer<typeof ExerciseSearchQuery>, 'q'> & { include_variants?: boolean },
) {
  const queries = texts.map((text) => ({ text, normalized: normalizeExerciseText(text) }));
  const candidates = await exerciseCandidatesByQuery(tx, queries, filters.movement_pattern, filters.equipment);
  const allVariants = queries.some(({ normalized }) => normalized.includes(' ')) ? await catalogVariants(tx) : null;
  const variantsByExercise = new Map<string, PlanVariant[]>();
  const indexVariants = (variants: readonly PlanVariant[]) => {
    for (const variant of variants) {
      const existing = variantsByExercise.get(variant.exercise_id);
      if (existing) existing.push(variant);
      else variantsByExercise.set(variant.exercise_id, [variant]);
    }
  };
  if (allVariants) indexVariants(allVariants);
  const groups = candidates.map((group, index) => {
    const q = queries[index]!.normalized;
    return group.flatMap((candidate) => {
      const { row, match_type } = candidate;
      if (!q || match_type !== 'partial') return [candidate];
      const variant = q.includes(' ') && variantsByExercise.get(row.id)?.find((v) => variantLabels(row, v).includes(q));
      if (variant) return [{ row, match_type: 'alias' as const, match_reason: `Matched variant "${variant.name}"` }];
      return row.score > 0.35 && acceptsExerciseFuzzyMatch(q, row.name) ? [candidate] : [];
    }).sort((a, b) => MATCH_PRIORITY[a.match_type] - MATCH_PRIORITY[b.match_type]).slice(0, filters.limit);
  });
  const ids = [...new Set(groups.flatMap((group) => group.map(({ row }) => row.id)))];
  if (ids.length && allVariants === null && filters.include_variants !== false) {
    const { rows } = await tx.query<PlanVariant>(
      `SELECT id, exercise_id, name, slug, load_mode_override FROM exercise_variants
        WHERE exercise_id = ANY($1::uuid[]) AND (user_id IS NULL OR user_id = $2) AND archived_at IS NULL
        ORDER BY name, id`,
      [ids, tx.userId],
    );
    indexVariants(rows);
  }
  const last = ids.length
    ? await tx.query<{ exercise_id: string; local_date: string; effective_load_kg: string | null; reps: number | null }>(
        `SELECT DISTINCT ON (s.exercise_id) s.exercise_id, w.local_date, s.effective_load_kg, s.reps
           FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id
          WHERE s.user_id = $1 AND s.exercise_id = ANY($2::uuid[]) AND s.is_completed AND w.status <> 'deleted'
          ORDER BY s.exercise_id, s.completed_at DESC NULLS LAST`,
        [tx.userId, ids],
      )
    : { rows: [] };
  const lastBy = new Map(last.rows.map((l) => [l.exercise_id, l]));
  return groups.map((group) => group.map(({ row: r, match_type, match_reason }) => {
    const l = lastBy.get(r.id);
    return {
      exercise_id: r.id,
      slug: r.slug,
      name: r.name,
      tracking_type: r.tracking_type,
      default_load_mode: r.default_load_mode,
      bodyweight_fraction: toNum(r.bodyweight_fraction),
      primary_muscles: r.primary_muscles,
      secondary_muscles: r.secondary_muscles,
      movement_pattern: r.movement_pattern,
      match_type,
      match_reason,
      equipment: r.equipment,
      last_performed: l ? { local_date: l.local_date, effective_load_kg: l.effective_load_kg === null ? null : round(Number(l.effective_load_kg), 2), reps: l.reps } : null,
      variants: (filters.include_variants === false ? [] : variantsByExercise.get(r.id) ?? [])
        .map((v) => ({ variant_id: v.id, name: v.name, ...(v.load_mode_override ? { load_mode_override: v.load_mode_override } : {}) })),
    };
  }));
}

// ─────────────────────────────────────────── bodyweight reference

export async function bodyweightRef(tx: UserTx): Promise<{ kg: number; source: 'latest_weigh_in' } | null> {
  const { rows } = await tx.query<{ v: string }>(
    `SELECT value_canonical AS v FROM body_measurements WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' ORDER BY measured_at DESC LIMIT 1`,
    [tx.userId],
  );
  return rows[0] ? { kg: round(Number(rows[0].v), 2), source: 'latest_weigh_in' } : null;
}

// ─────────────────────────────────────────── session DTO

interface SessionRow {
  id: string;
  template_id: string | null;
  template_day_id: string | null;
  cycle_number: number | null;
  cycle_position: number | null;
  title: string | null;
  local_date: string;
  user_timezone: string;
  started_at: Date | null;
  ended_at: Date | null;
  status: WorkoutSessionDto['status'];
  plan_snapshot_json: unknown;
  bodyweight_ref_kg: string | null;
  bodyweight_ref_source: WorkoutSessionDto['bodyweight_ref_source'];
  session_rpe: string | null;
  notes: string | null;
  source_channel: WorkoutSessionDto['source_channel'];
  day_name: string | null;
}

interface SetRow {
  id: string;
  session_id: string;
  exercise_id: string;
  variant_id: string | null;
  block_index: number;
  set_index: number;
  set_type: ExerciseSetDto['set_type'];
  load_mode: LoadMode;
  input_load: string | null;
  input_unit: 'kg' | 'lb' | null;
  canonical_load_kg: string | null;
  bodyweight_ref_kg: string | null;
  bodyweight_fraction: string | null;
  effective_load_kg: string | null;
  reps: number | null;
  rir: string | null;
  duration_s: number | null;
  distance_m: string | null;
  e1rm_kg: string | null;
  pr_flags: ExerciseSetDto['pr_flags'];
  is_completed: boolean;
  completed_at: Date | null;
  notes: string | null;
  client_mutation_id: string | null;
}

const SESSION_COLS = `w.id, w.template_id, w.template_day_id, w.cycle_number, w.cycle_position, w.title, w.local_date, w.user_timezone, w.started_at, w.ended_at,
  w.status, w.plan_snapshot_json, w.bodyweight_ref_kg, w.bodyweight_ref_source, w.session_rpe, w.notes, w.source_channel, d.name AS day_name`;
const SET_COLS = `id, session_id, exercise_id, variant_id, block_index, set_index, set_type, load_mode, input_load, input_unit, canonical_load_kg, bodyweight_ref_kg,
  bodyweight_fraction, effective_load_kg, reps, rir, duration_s, distance_m, e1rm_kg, pr_flags, is_completed, completed_at, notes, client_mutation_id`;

function toSetDto(s: SetRow): ExerciseSetDto {
  return {
    id: s.id,
    block_index: s.block_index,
    set_index: s.set_index,
    set_type: s.set_type,
    load_mode: s.load_mode,
    input_load: toNum(s.input_load),
    input_unit: s.input_unit,
    canonical_load_kg: s.canonical_load_kg,
    bodyweight_ref_kg: toNum(s.bodyweight_ref_kg),
    bodyweight_fraction: toNum(s.bodyweight_fraction),
    effective_load_kg: s.effective_load_kg,
    reps: s.reps,
    rir: toNum(s.rir),
    duration_s: s.duration_s,
    distance_m: toNum(s.distance_m),
    e1rm_kg: toNum(s.e1rm_kg),
    pr_flags: s.pr_flags ?? [],
    is_completed: s.is_completed,
    completed_at: s.completed_at ? s.completed_at.toISOString() : null,
    notes: s.notes,
  };
}

function setVolume(s: Pick<SetRow, 'effective_load_kg' | 'reps' | 'is_completed' | 'set_type'>): number {
  if (!s.is_completed || s.set_type === 'warmup' || s.effective_load_kg === null || !s.reps) return 0;
  return Number(s.effective_load_kg) * s.reps;
}

async function loadSessionRow(tx: UserTx, id: string, lock = false): Promise<SessionRow> {
  const { rows } = await tx.query<SessionRow>(
    `SELECT ${SESSION_COLS} FROM workout_sessions w LEFT JOIN workout_template_days d ON d.id = w.template_day_id
      WHERE w.id = $1 AND w.user_id = $2 ${lock ? 'FOR UPDATE OF w' : ''}`,
    [id, tx.userId],
  );
  const r = rows[0];
  if (!r || r.status === 'deleted') throw Errors.notFound('Workout session');
  return r;
}

export async function getSession(tx: UserTx, id: string): Promise<WorkoutSessionDto> {
  const s = await loadSessionRow(tx, id);
  const sets = await tx.query<SetRow>(`SELECT ${SET_COLS} FROM exercise_sets WHERE session_id = $1 AND user_id = $2 ORDER BY block_index, set_index`, [id, tx.userId]);
  const exercises = await loadExercises(tx, sets.rows.map((r) => r.exercise_id));
  const variantIds = sets.rows.flatMap((r) => (r.variant_id ? [r.variant_id] : []));
  const variants = variantIds.length
    ? new Map((await tx.query<{ id: string; name: string }>(`SELECT id, name FROM exercise_variants WHERE id = ANY($1::uuid[])`, [variantIds])).rows.map((v) => [v.id, v.name]))
    : new Map<string, string>();
  const blocks = new Map<number, SetRow[]>();
  for (const r of sets.rows) blocks.set(r.block_index, [...(blocks.get(r.block_index) ?? []), r]);
  const completed = sets.rows.filter((r) => r.is_completed);
  const duration = s.started_at && s.ended_at ? Math.round((s.ended_at.getTime() - s.started_at.getTime()) / 1000) : null;
  const snapshot = readWorkoutSnapshot(s.plan_snapshot_json);
  return {
    id: s.id,
    title: s.title,
    status: s.status,
    local_date: s.local_date,
    started_at: s.started_at ? s.started_at.toISOString() : null,
    ended_at: s.ended_at ? s.ended_at.toISOString() : null,
    cycle: s.template_id || s.cycle_position ? { template_id: s.template_id, cycle_number: s.cycle_number, cycle_position: s.cycle_position, day_name: snapshot?.day_name ?? s.day_name } : null,
    plan: snapshot ? [...snapshot.planned_exercises, ...dayMetadata(snapshot)] : Array.isArray(s.plan_snapshot_json) ? s.plan_snapshot_json : s.plan_snapshot_json ? [s.plan_snapshot_json] : null,
    bodyweight_ref_kg: toNum(s.bodyweight_ref_kg),
    bodyweight_ref_source: s.bodyweight_ref_source,
    session_rpe: toNum(s.session_rpe),
    notes: s.notes,
    source_channel: s.source_channel,
    blocks: [...blocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([blockIndex, list]) => {
        const first = list[0]!;
        const ex = exercises.get(first.exercise_id);
        return {
          block_index: blockIndex,
          exercise_id: first.exercise_id,
          exercise_name: ex?.name ?? 'Exercise',
          variant_id: first.variant_id,
          variant_name: first.variant_id ? (variants.get(first.variant_id) ?? null) : null,
          tracking_type: ex?.tracking_type ?? 'load_reps',
          load_mode: first.load_mode,
          sets: list.map(toSetDto),
        };
      }),
    summary: {
      duration_s: duration,
      set_count: completed.length,
      volume_kg: round(completed.reduce((a, r) => a + setVolume(r), 0), 2),
      pr_count: completed.filter((r) => r.pr_flags.length > 0).length,
    },
  };
}

/** Evaluate logged sets against the plan captured when the workout started. */
export async function getWorkoutAdherence(tx: UserTx, id: string) {
  const session = await loadSessionRow(tx, id);
  const raw = session.plan_snapshot_json;
  const plan = readWorkoutSnapshot(raw) ?? readPlanDay(raw);
  if (!plan.planned_exercises.some((item) => item.exercise_id || item.exercise_name || item.exercise_slug)) return null;
  const { rows } = await tx.query<SetRow & { exercise_name: string; exercise_slug: string; exercise_aliases: string[]; variant_name: string | null }>(
    `SELECT s.*, e.name AS exercise_name, e.slug AS exercise_slug, e.aliases AS exercise_aliases, v.name AS variant_name
       FROM exercise_sets s JOIN exercises e ON e.id = s.exercise_id
       LEFT JOIN exercise_variants v ON v.id = s.variant_id
       WHERE s.session_id = $1 AND s.user_id = $2 ORDER BY s.block_index, s.set_index`,
    [id, tx.userId],
  );
  return compareTrainingAdherence(plan, rows.map((set) => {
    const side = setSideFromNotes(set.notes);
    return {
      ...set, rir: toNum(set.rir), bodyweight_ref_kg: toNum(set.bodyweight_ref_kg), bodyweight_fraction: toNum(set.bodyweight_fraction),
      load: set.input_load != null && set.input_unit ? { value: Number(set.input_load), unit: set.input_unit } : null,
      ...(side ? { side } : {}),
    };
  }));
}

/**
 * The set API has no side column: the live logger tags unilateral sets with a "Left side" / "Right side" note.
 * A note naming both sides (or neither) leaves the set untagged, which adherence counts as covering both sides.
 */
export function setSideFromNotes(notes: string | null | undefined): 'left' | 'right' | null {
  if (!notes) return null;
  const left = /\bleft[\s-]+side\b/i.test(notes);
  const right = /\bright[\s-]+side\b/i.test(notes);
  return left === right ? null : left ? 'left' : 'right';
}

export async function exerciseHistory(tx: UserTx, query: { exercise_id?: string; exercise_name?: string; limit?: number }) {
  const exercise = query.exercise_id
    ? (await loadExercises(tx, [query.exercise_id])).get(query.exercise_id)
    : await resolveExercise(tx, query.exercise_name ?? '');
  if (!exercise) throw Errors.notFound('Exercise');
  const { rows } = await tx.query<SetRow & { local_date: string; session_title: string | null }>(
    `SELECT s.*, w.local_date, w.title AS session_title
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id AND w.user_id = s.user_id
      WHERE s.user_id = $1 AND s.exercise_id = $2 AND s.is_completed AND w.status <> 'deleted'
      ORDER BY s.completed_at DESC NULLS LAST, w.started_at DESC NULLS LAST, s.set_index, s.id LIMIT $3`,
    [tx.userId, exercise.id, query.limit ?? 25],
  );
  return {
    exercise_id: exercise.id,
    exercise_name: exercise.name,
    sets: rows.map((row) => ({ ...toSetDto(row), session_id: row.session_id, session_title: row.session_title, local_date: row.local_date, variant_id: row.variant_id })),
  };
}

export async function getActiveWorkout(tx: UserTx): Promise<WorkoutSessionDto | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1`,
    [tx.userId],
  );
  return rows[0] ? getSession(tx, rows[0].id) : null;
}

export function listWorkoutSessions(tx: UserTx, query: { date_from?: string; date_to?: string; status?: string; limit: number }) {
  return sessionSummaries(tx, `($2::date IS NULL OR w.local_date >= $2)
    AND ($3::date IS NULL OR w.local_date <= $3) AND ($4::text IS NULL OR w.status = $4)`,
  [query.date_from ?? null, query.date_to ?? null, query.status ?? null], query.limit);
}

export async function previousSets(tx: UserTx, exerciseIds: string[]) {
  const { rows } = await tx.query<{
    exercise_id: string; session_id: string; local_date: string;
    set_index: number; weight_kg: number | null; reps: number | null; rpe: number | null; set_type: ExerciseSetDto['set_type'];
  }>(
    `SELECT requested.exercise_id, latest.id AS session_id, to_char(latest.local_date, 'YYYY-MM-DD') AS local_date,
            sets.set_index, sets.weight_kg, sets.reps, sets.rpe, sets.set_type
       FROM (SELECT DISTINCT unnest($2::uuid[]) AS exercise_id) requested
       CROSS JOIN LATERAL (
         SELECT w.id, w.local_date FROM workout_sessions w
          WHERE w.user_id = $1 AND w.status = 'completed'
            AND EXISTS (SELECT 1 FROM exercise_sets s WHERE s.session_id = w.id AND s.user_id = $1
                         AND s.exercise_id = requested.exercise_id AND s.is_completed)
          ORDER BY w.local_date DESC, w.ended_at DESC NULLS LAST, w.id DESC LIMIT 1
       ) latest
       CROSS JOIN LATERAL (
         SELECT block_index, set_index, canonical_load_kg::float8 AS weight_kg, reps, (10 - rir)::float8 AS rpe, set_type
           FROM exercise_sets
          WHERE session_id = latest.id AND user_id = $1 AND exercise_id = requested.exercise_id AND is_completed
          ORDER BY block_index, set_index LIMIT 60
       ) sets
      ORDER BY requested.exercise_id, sets.block_index, sets.set_index`,
    [tx.userId, exerciseIds],
  );
  type PreviousSet = Omit<(typeof rows)[number], 'exercise_id' | 'session_id' | 'local_date'>;
  const byExercise: Record<string, { session_id: string; local_date: string; sets: PreviousSet[] }> = {};
  for (const { exercise_id, session_id, local_date, ...set } of rows) {
    const entry = byExercise[exercise_id] ??= { session_id, local_date, sets: [] };
    entry.sets.push(set);
  }
  return { by_exercise: byExercise };
}

// ─────────────────────────────────────────── start

export interface StartResult {
  session: WorkoutSessionDto;
  undo: UndoRef;
}

export async function startWorkout(tx: UserTx, ctx: ActorContext, now: Date, input: WorkoutStartInput): Promise<StartResult> {
  if (input.template_day_id || input.next_planned || input.clone_session_id) await lockWorkoutTemplates(tx);
  const profile = await getProfileInfo(tx);
  const active = await tx.query<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' LIMIT 1`, [tx.userId]);
  if (active.rows[0]) {
    throw new AppError('CONFLICT_ACTIVE_WORKOUT', 'Finish or abandon the workout in progress first', 409, { details: { session_id: active.rows[0].id } });
  }
  const startedAt = input.started_at ? new Date(input.started_at) : now;
  const local = localDate(profile.timezone, startedAt, 0);
  let bw: { kg: number; source: 'latest_weigh_in' | 'manual' } | null = null;
  if (input.bodyweight_ref) bw = { kg: input.bodyweight_ref.unit === 'kg' ? input.bodyweight_ref.value : round(Number(canonicalKg(input.bodyweight_ref.value, 'lb')), 2), source: 'manual' };
  else bw = await bodyweightRef(tx);

  let templateId: string | null = null;
  let dayId: string | null = input.template_day_id ?? null;
  let cycleNumber: number | null = null;
  let cyclePosition: number | null = null;
  let title: string | null = input.title ?? null;
  let plan: unknown = null;
  if (input.next_planned && !dayId) {
    const active = await activeTemplate(tx);
    const days = active ? await templateDays(tx, active.id) : [];
    if (!active || !days.length) throw Errors.validation('No active template with a next planned session', 'next_planned');
    dayId = scheduleSelection(active, days, todayFor(profile, startedAt)).day.id;
  }
  if (dayId) {
    const { rows } = await tx.query<TemplateRow>(
      `SELECT ${TEMPLATE_COLUMNS} FROM workout_templates
        WHERE id = (SELECT template_id FROM workout_template_days WHERE id = $1 AND user_id = $2)
          AND user_id = $2 AND archived_at IS NULL FOR SHARE`, [dayId, tx.userId],
    );
    const template = rows[0];
    if (!template) throw Errors.notFound('Template day');
    const days = await templateDays(tx, template.id);
    const day = days.find((d) => d.id === dayId);
    if (!day) throw Errors.notFound('Template day');
    const selected = scheduleSelection(template, days, todayFor(profile, startedAt));
    const advances = selected.day.id === dayId;
    if (input.next_planned && !input.template_day_id && !advances) {
      throw Errors.conflict('STATE_MISMATCH', 'The planned workout changed before it could be started');
    }
    templateId = template.id;
    cycleNumber = selected.cycleNumber;
    cyclePosition = day.cycle_position;
    title = title ?? day.name;
    const prescription = readPlanDay(day.planned_exercises);
    const [hydrated] = await hydratePlannedExercises(tx, [prescription.planned_exercises]);
    plan = {
      ...prescription, planned_exercises: hydrated!, kind: 'template_day',
      day_name: day.name, day_offset: day.day_offset,
      scheduled_date: advances ? selected.scheduledDate : null,
      template_version: template.version,
      cursor: advances ? { cycle_number: template.cycle_number, position: template.next_cycle_position } : null,
    } satisfies z.infer<typeof WorkoutPlanSnapshot>;
  }
  let cloneSets: SetRow[] = [];
  if (input.clone_session_id) {
    const src = await loadSessionRow(tx, input.clone_session_id);
    cloneSets = (
      await tx.query<SetRow>(`SELECT ${SET_COLS} FROM exercise_sets WHERE session_id = $1 AND user_id = $2 AND is_completed ORDER BY block_index, set_index`, [src.id, tx.userId])
    ).rows;
    title = title ?? (src.title ? `${src.title} (repeat)` : 'Repeat workout');
    const snapshot = readWorkoutSnapshot(src.plan_snapshot_json);
    plan = plan ?? (snapshot
      ? { ...snapshot, cursor: null }
      : { cloned_from: src.id, overload_kg: input.overload_kg });
    if (!dayId && src.template_day_id) {
      templateId = src.template_id;
      dayId = src.template_day_id;
      cyclePosition = src.cycle_position;
      const t = src.template_id ? await tx.query<{ cycle_number: number }>(`SELECT cycle_number FROM workout_templates WHERE id = $1`, [src.template_id]) : null;
      cycleNumber = t?.rows[0]?.cycle_number ?? src.cycle_number;
    }
  }
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO workout_sessions (user_id, template_id, template_day_id, cycle_number, cycle_position, title, local_date, user_timezone, started_at, status,
                                   plan_snapshot_json, bodyweight_ref_kg, bodyweight_ref_source, source_channel, agent_run_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'in_progress', $10::jsonb, $11, $12, $13, $14) RETURNING id`,
    [tx.userId, templateId, dayId, cycleNumber, cyclePosition, title ?? 'Workout', local, profile.timezone, startedAt, plan === null ? null : JSON.stringify(plan), bw?.kg ?? null, bw?.source ?? null, ctx.channel, ctx.agentRunId ?? null],
  );
  const sessionId = rows[0]!.id;
  if (cloneSets.length) {
    // Pre-populate planned (not yet completed) sets with progressive overload on loaded sets.
    const planned: SetInput[] = cloneSets.map((s) => {
      const unit = s.input_unit ?? 'kg';
      const baseKg = s.canonical_load_kg === null ? null : Number(s.canonical_load_kg);
      const overloadable = s.load_mode === 'external' || s.load_mode === 'weighted_bodyweight';
      let load: SetInput['load'] = null;
      if (s.input_load !== null && baseKg !== null) {
        const nextKg = overloadable ? Math.max(0, baseKg + input.overload_kg) : s.load_mode === 'assisted_bodyweight' ? Math.max(0, baseKg - input.overload_kg) : baseKg;
        load = unit === 'kg' ? { value: round(nextKg, 3), unit: 'kg' } : { value: round(nextKg / 0.45359237, 2), unit: 'lb' };
        if (load.value === 0 && s.load_mode !== 'external') load = null;
      }
      return {
        exercise_id: s.exercise_id,
        variant_id: s.variant_id,
        block_index: s.block_index,
        set_index: s.set_index,
        set_type: s.set_type,
        load_mode: load === null && s.load_mode !== 'external' ? 'bodyweight_only' : s.load_mode,
        load,
        reps: s.reps,
        rir: toNum(s.rir),
        duration_s: s.duration_s,
        completed: false,
      } as SetInput;
    });
    await insertSets(tx, ctx, now, await loadSessionRow(tx, sessionId), planned);
  }
  const undo = makeUndo('workout_finish', { session_id: sessionId, action: 'abandon' }, now);
  await audit(tx, ctx, { action: 'workout_session.start', entityType: 'workout_session', entityId: sessionId, metadata: { title, template_day_id: dayId, cycle_position: cyclePosition, cloned_from: input.clone_session_id ?? null, undo } });
  return { session: await getSession(tx, sessionId), undo };
}

// ─────────────────────────────────────────── sets

export interface LoggedSetResult {
  set_id: string;
  client_set_id: string | null;
  exercise_id: string;
  exercise_name: string;
  canonical_load_kg: string | null;
  effective_load_kg: string | null;
  bodyweight_ref_kg: number | null;
  e1rm_kg: number | null;
  e1rm_brzycki_kg: number | null;
  pr_flags: ExerciseSetDto['pr_flags'];
}

interface PriorBest {
  e1rm: number | null;
  load: number | null;
  volume: number | null;
  loadAtReps: Map<number, number>;
  count: number;
}

interface PrObservation {
  e: string | null;
  reps: number | null;
  e1rm: string | null;
}

function emptyBest(): PriorBest {
  return { e1rm: null, load: null, volume: null, loadAtReps: new Map(), count: 0 };
}

function observeSet(best: PriorBest, row: PrObservation): void {
  best.count++;
  const load = toNum(row.e);
  const e1rm = toNum(row.e1rm);
  if (e1rm !== null) best.e1rm = Math.max(best.e1rm ?? 0, e1rm);
  if (load !== null) {
    best.load = Math.max(best.load ?? 0, load);
    if (row.reps) {
      best.volume = Math.max(best.volume ?? 0, load * row.reps);
      best.loadAtReps.set(row.reps, Math.max(best.loadAtReps.get(row.reps) ?? 0, load));
    }
  }
}

function prFlags(best: PriorBest, load: number, reps: number | null, e1rm: number | null): ExerciseSetDto['pr_flags'] {
  const flags: ExerciseSetDto['pr_flags'] = [];
  if (best.count === 0) return flags;
  if (e1rm !== null && best.e1rm !== null && e1rm > best.e1rm) flags.push('e1rm');
  if (best.load !== null && load > best.load) flags.push('load');
  if (reps && best.loadAtReps.has(reps) && load > best.loadAtReps.get(reps)!) flags.push('reps_at_load');
  if (reps && best.volume !== null && load * reps > best.volume) flags.push('volume');
  return flags;
}

async function priorBest(tx: UserTx, exerciseId: string, variantId: string | null, mode: LoadMode, excludeIds: readonly string[]): Promise<PriorBest> {
  const { rows } = await tx.query<PrObservation>(
    `SELECT s.effective_load_kg AS e, s.reps, s.e1rm_kg AS e1rm
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id
      WHERE s.user_id = $1 AND s.exercise_id = $2 AND s.variant_id IS NOT DISTINCT FROM $3 AND s.load_mode = $4 AND s.is_completed
        AND s.set_type <> 'warmup' AND w.status <> 'deleted' AND NOT (s.id = ANY($5::uuid[]))`,
    [tx.userId, exerciseId, variantId, mode, excludeIds],
  );
  const best = emptyBest();
  for (const row of rows) observeSet(best, row);
  return best;
}

function calculateSetMetrics(mode: LoadMode, canonical: string | null, bw: string | null, fraction: string | null, reps: number | null, field: string) {
  if ((mode === 'weighted_bodyweight' || mode === 'assisted_bodyweight') && (canonical === null || Number(canonical) <= 0)) {
    throw Errors.validation(`${mode} sets require a positive load`, field);
  }
  if (mode === 'external' && canonical === null && reps !== null) throw Errors.validation('External-load sets with reps need a load', field);
  if (mode === 'bodyweight_only' && canonical !== null && Number(canonical) > 0) throw Errors.validation('bodyweight_only sets must not carry a load', field);
  if (mode === 'assisted_bodyweight' && bw !== null && canonical !== null && toScaled(canonical) > toScaled(bw)) {
    throw Errors.validation('Assistance cannot exceed the bodyweight reference', field);
  }
  const effective = effectiveLoadKg(mode, canonical, bw, fraction);
  const estimate = effective !== null && reps !== null && reps >= 1 && Number(effective) > 0
    ? estimatedOneRepMax(Number(effective), reps)
    : null;
  const e1rm = estimate?.epleyKg == null ? null : round(estimate.epleyKg, 2);
  const brzycki = estimate?.brzyckiKg == null ? null : round(estimate.brzyckiKg, 2);
  return { effective, e1rm, brzycki };
}

async function insertSets(tx: UserTx, ctx: ActorContext, now: Date, session: SessionRow, sets: readonly SetInput[]): Promise<LoggedSetResult[]> {
  const exerciseIds: string[] = [];
  const resolved: ExerciseRecord[] = [];
  for (const s of sets) {
    if (s.exercise_id) exerciseIds.push(s.exercise_id);
  }
  const byId = await loadExercises(tx, exerciseIds);
  for (const [i, s] of sets.entries()) {
    const ex = s.exercise_id ? byId.get(s.exercise_id) : await resolveExercise(tx, s.exercise!);
    if (!ex) throw Errors.validation(`Unknown exercise "${s.exercise ?? s.exercise_id}"`, `sets.${i}.exercise`);
    resolved.push(ex);
  }
  const variantIds = sets.flatMap((s) => (s.variant_id ? [s.variant_id] : []));
  const variants = variantIds.length
    ? new Map(
        (
          await tx.query<{ id: string; exercise_id: string; load_mode_override: LoadMode | null; bodyweight_fraction_override: string | null }>(
            `SELECT id, exercise_id, load_mode_override, bodyweight_fraction_override FROM exercise_variants WHERE id = ANY($1::uuid[]) AND (user_id IS NULL OR user_id = $2)`,
            [variantIds, tx.userId],
          )
        ).rows.map((v) => [v.id, v]),
      )
    : new Map<string, { id: string; exercise_id: string; load_mode_override: LoadMode | null; bodyweight_fraction_override: string | null }>();
  const existing = await tx.query<{ exercise_id: string; variant_id: string | null; block_index: number; max_set: number }>(
    `SELECT exercise_id, variant_id, block_index, max(set_index)::int AS max_set FROM exercise_sets WHERE session_id = $1 AND user_id = $2 GROUP BY exercise_id, variant_id, block_index`,
    [session.id, tx.userId],
  );
  const blockOf = new Map<string, number>();
  const nextSet = new Map<number, number>();
  let nextBlock = 0;
  for (const r of existing.rows) {
    blockOf.set(`${r.exercise_id}:${r.variant_id ?? ''}`, r.block_index);
    nextSet.set(r.block_index, r.max_set + 1);
    nextBlock = Math.max(nextBlock, r.block_index + 1);
  }
  const bwRef = session.bodyweight_ref_kg;
  const results: LoggedSetResult[] = [];
  const insertedIds: string[] = [];
  for (const [i, s] of sets.entries()) {
    const ex = resolved[i]!;
    const variant = s.variant_id ? variants.get(s.variant_id) : undefined;
    if (s.variant_id && (!variant || variant.exercise_id !== ex.id)) throw Errors.validation('variant_id does not belong to the exercise', `sets.${i}.variant_id`);
    let mode: LoadMode = s.load_mode ?? variant?.load_mode_override ?? ex.default_load_mode;
    // A bodyweight exercise logged with an added load is weighted unless the caller said otherwise.
    if (!s.load_mode && mode === 'bodyweight_only' && s.load && s.load.value > 0) mode = 'weighted_bodyweight';
    if (mode === 'bodyweight_only' && s.load && s.load.value > 0) throw Errors.validation('bodyweight_only sets must not carry a load', `sets.${i}.load`);
    const hasLoad = s.load !== null && s.load !== undefined && mode !== 'bodyweight_only';
    const canonical = hasLoad ? canonicalKg(s.load!.value, s.load!.unit) : null;
    const fraction = mode === 'external' ? null : (variant?.bodyweight_fraction_override ?? ex.bodyweight_fraction ?? '1');
    const bw = mode === 'external' ? null : bwRef;
    const reps = s.reps ?? null;
    const distanceM = s.distance ? round(distanceMeters(s.distance.value, s.distance.unit), 2) : null;
    if (reps === null && !s.duration_s && distanceM === null) throw Errors.validation('A set needs reps, duration or distance', `sets.${i}.reps`);
    const { effective, e1rm, brzycki } = calculateSetMetrics(mode, canonical, bw, fraction, reps, `sets.${i}.load`);
    const key = `${ex.id}:${s.variant_id ?? ''}`;
    let block = s.block_index ?? blockOf.get(key);
    if (block === undefined) {
      block = nextBlock++;
      blockOf.set(key, block);
    } else if (block >= nextBlock) nextBlock = block + 1;
    const setIndex = s.set_index ?? nextSet.get(block) ?? 0;
    nextSet.set(block, Math.max(nextSet.get(block) ?? 0, setIndex + 1));
    const flags = s.completed && s.set_type !== 'warmup' && effective !== null
      ? prFlags(await priorBest(tx, ex.id, s.variant_id ?? null, mode, insertedIds), Number(effective), reps, e1rm)
      : [];
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO exercise_sets (user_id, session_id, exercise_id, variant_id, block_index, set_index, set_type, load_mode, input_load, input_unit, canonical_load_kg,
                                  bodyweight_ref_kg, bodyweight_fraction, effective_load_kg, reps, rir, duration_s, distance_m, e1rm_kg, pr_flags, is_completed,
                                  completed_at, notes, client_mutation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::text[], $21, $22, $23, $24)
       ON CONFLICT (user_id, client_mutation_id) DO UPDATE SET notes = exercise_sets.notes
       RETURNING id`,
      [
        tx.userId,
        session.id,
        ex.id,
        s.variant_id ?? null,
        block,
        setIndex,
        s.set_type,
        mode,
        hasLoad ? s.load!.value : null,
        hasLoad ? s.load!.unit : null,
        canonical,
        bw,
        fraction,
        effective,
        reps,
        s.rir ?? null,
        s.duration_s ?? null,
        distanceM,
        e1rm,
        flags,
        s.completed,
        s.completed ? (s.completed_at ? new Date(s.completed_at) : now) : null,
        s.notes ?? null,
        s.client_set_id ?? null,
      ],
    );
    const id = rows[0]!.id;
    insertedIds.push(id);
    results.push({
      set_id: id,
      client_set_id: s.client_set_id ?? null,
      exercise_id: ex.id,
      exercise_name: ex.name,
      canonical_load_kg: canonical,
      effective_load_kg: effective,
      bodyweight_ref_kg: bw === null ? null : Number(bw),
      e1rm_kg: e1rm,
      e1rm_brzycki_kg: brzycki,
      pr_flags: flags,
    });
  }
  return results;
}

export interface LogSetsResult {
  session: WorkoutSessionDto;
  sets: LoggedSetResult[];
  prs: { exercise_name: string; flags: string[]; e1rm_kg: number | null }[];
  undo: UndoRef;
}

export async function logSets(tx: UserTx, ctx: ActorContext, now: Date, sessionId: string, input: LogSetsInput): Promise<LogSetsResult> {
  await lockWorkoutRecords(tx);
  const session = await loadSessionRow(tx, sessionId, true);
  if (session.status !== 'in_progress' && session.status !== 'completed') {
    throw new AppError('SESSION_NOT_OPEN', `Session is ${session.status}`, 409);
  }
  const sets = await insertSets(tx, ctx, now, session, input.sets);
  const undo = makeUndo('workout_log_sets', { session_id: sessionId, op: 'remove', remove_set_ids: sets.map((s) => s.set_id) }, now);
  await audit(tx, ctx, {
    action: 'exercise_set.log',
    entityType: 'workout_session',
    entityId: sessionId,
    metadata: { count: sets.length, prs: sets.filter((s) => s.pr_flags.length).map((s) => ({ exercise: s.exercise_name, flags: s.pr_flags })), undo },
  });
  return {
    session: await getSession(tx, sessionId),
    sets,
    prs: sets.filter((s) => s.pr_flags.length).map((s) => ({ exercise_name: s.exercise_name, flags: s.pr_flags, e1rm_kg: s.e1rm_kg })),
    undo,
  };
}

type PrHistoryCursor = Pick<SetRow, 'id' | 'exercise_id' | 'variant_id' | 'load_mode'> & { logged_at: string };

async function lockWorkoutRecords(tx: UserTx): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`workout_records:${tx.userId}`]);
}

async function refreshPrHistory(tx: UserTx, start: PrHistoryCursor): Promise<void> {
  const { rows } = await tx.query<PrObservation & { id: string; eligible: boolean; refresh: boolean; pr_flags: ExerciseSetDto['pr_flags'] }>(
    `SELECT s.id, s.effective_load_kg AS e, s.reps, s.e1rm_kg AS e1rm, s.pr_flags,
            (s.is_completed AND s.set_type <> 'warmup') AS eligible,
            (s.created_at, s.id) >= ($5::timestamptz, $6::uuid) AS refresh
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id
      WHERE s.user_id = $1 AND s.exercise_id = $2 AND s.variant_id IS NOT DISTINCT FROM $3
        AND s.load_mode = $4 AND w.status <> 'deleted'
      ORDER BY s.created_at, s.id`,
    [tx.userId, start.exercise_id, start.variant_id, start.load_mode, start.logged_at, start.id],
  );
  const best = emptyBest();
  const changes: Array<{ id: string; flags: ExerciseSetDto['pr_flags'] }> = [];
  for (const row of rows) {
    if (row.refresh) {
      const flags = row.eligible && row.e !== null ? prFlags(best, Number(row.e), row.reps, toNum(row.e1rm)) : [];
      if (flags.join(',') !== row.pr_flags.join(',')) changes.push({ id: row.id, flags });
    }
    if (row.eligible) observeSet(best, row);
  }
  if (changes.length) {
    await tx.query(
      `UPDATE exercise_sets s SET pr_flags = revised.flags
        FROM jsonb_to_recordset($2::jsonb) AS revised(id uuid, flags text[])
       WHERE s.user_id = $1 AND s.id = revised.id`,
      [tx.userId, JSON.stringify(changes)],
    );
  }
}

export async function updateSet(tx: UserTx, ctx: ActorContext, now: Date, sessionId: string, setId: string, patch: WorkoutSetPatchInput): Promise<WorkoutSessionDto> {
  await lockWorkoutRecords(tx);
  const session = await loadSessionRow(tx, sessionId, true);
  if (session.status !== 'in_progress' && session.status !== 'completed') throw new AppError('SESSION_NOT_OPEN', `Session is ${session.status}`, 409);
  const { rows } = await tx.query<SetRow & PrHistoryCursor>(
    `SELECT ${SET_COLS}, created_at::text AS logged_at FROM exercise_sets WHERE id = $1 AND session_id = $2 AND user_id = $3`,
    [setId, sessionId, tx.userId],
  );
  const set = rows[0];
  if (!set) throw Errors.notFound('Set');
  let load = patch.load;
  if (patch.weight_kg !== undefined) load = patch.weight_kg === null ? null : { value: patch.weight_kg, unit: 'kg' };
  if (patch.weight !== undefined) load = patch.weight === null ? null : { value: patch.weight, unit: patch.load_unit ?? set.input_unit ?? 'kg' };
  const inputLoad = load === undefined ? set.input_load : load?.value ?? null;
  const unit = load === undefined ? set.input_unit : load?.unit ?? null;
  const canonical = load === undefined ? set.canonical_load_kg : load ? canonicalKg(load.value, load.unit) : null;
  const reps = patch.reps === undefined ? set.reps : patch.reps;
  const duration = patch.duration_s === undefined ? set.duration_s : patch.duration_s;
  const distance = patch.distance === undefined ? toNum(set.distance_m) : patch.distance ? round(distanceMeters(patch.distance.value, patch.distance.unit), 2) : null;
  if (distance !== null && (distance <= 0 || distance >= 10_000_000)) throw Errors.validation('Distance is outside the supported range', 'distance');
  if (reps === null && duration === null && distance === null) throw Errors.validation('A set needs reps, duration or distance', 'reps');
  const { effective, e1rm } = calculateSetMetrics(set.load_mode, canonical, set.bodyweight_ref_kg, set.bodyweight_fraction, reps, 'load');
  const rir = patch.rpe !== undefined ? patch.rpe === null ? null : 10 - patch.rpe : patch.rir === undefined ? toNum(set.rir) : patch.rir;
  const completed = patch.completed ?? patch.is_completed ?? set.is_completed;
  if (!completed && session.status === 'completed') throw Errors.validation('Reopen the workout before marking a set incomplete', 'completed');
  const setType = patch.set_type ?? set.set_type;
  await tx.query(
    `UPDATE exercise_sets SET set_type = $4, input_load = $5, input_unit = $6, canonical_load_kg = $7, effective_load_kg = $8,
            reps = $9, rir = $10, duration_s = $11, distance_m = $12, notes = $13, is_completed = $14, completed_at = $15, e1rm_kg = $16
      WHERE id = $1 AND session_id = $2 AND user_id = $3`,
    [setId, sessionId, tx.userId, setType, inputLoad, unit, canonical, effective, reps, rir, duration, distance,
      patch.notes === undefined ? set.notes : patch.notes, completed, completed ? set.completed_at ?? now : null, e1rm],
  );
  if (load !== undefined || reps !== set.reps || completed !== set.is_completed || setType !== set.set_type) await refreshPrHistory(tx, set);
  await audit(tx, ctx, { action: 'exercise_set.update', entityType: 'workout_session', entityId: sessionId, metadata: { set_id: setId, fields: Object.keys(patch) } });
  return getSession(tx, sessionId);
}

export async function completePlannedSet(tx: UserTx, ctx: ActorContext, now: Date, sessionId: string, setId: string, patch: { reps?: number | null; load?: { value: number; unit: 'kg' | 'lb' } | null; rir?: number | null }): Promise<LogSetsResult> {
  await lockWorkoutRecords(tx);
  const session = await loadSessionRow(tx, sessionId, true);
  const { rows } = await tx.query<SetRow>(`SELECT ${SET_COLS} FROM exercise_sets WHERE id = $1 AND session_id = $2 AND user_id = $3`, [setId, sessionId, tx.userId]);
  const s = rows[0];
  if (!s) throw Errors.notFound('Set');
  await tx.query(`DELETE FROM exercise_sets WHERE id = $1 AND user_id = $2`, [setId, tx.userId]);
  const load = patch.load !== undefined ? patch.load : s.input_load !== null && s.input_unit ? { value: Number(s.input_load), unit: s.input_unit } : null;
  const sets = await insertSets(tx, ctx, now, session, [
    {
      exercise_id: s.exercise_id,
      variant_id: s.variant_id,
      block_index: s.block_index,
      set_index: s.set_index,
      set_type: s.set_type,
      load_mode: s.load_mode,
      load,
      reps: patch.reps !== undefined ? patch.reps : s.reps,
      rir: patch.rir !== undefined ? patch.rir : toNum(s.rir),
      duration_s: s.duration_s,
      completed: true,
    } as SetInput,
  ]);
  const undo = makeUndo('workout_log_sets', { session_id: sessionId, op: 'remove', remove_set_ids: sets.map((x) => x.set_id) }, now);
  await audit(tx, ctx, { action: 'exercise_set.complete', entityType: 'workout_session', entityId: sessionId, metadata: { set_id: sets[0]?.set_id } });
  return { session: await getSession(tx, sessionId), sets, prs: sets.filter((x) => x.pr_flags.length).map((x) => ({ exercise_name: x.exercise_name, flags: x.pr_flags, e1rm_kg: x.e1rm_kg })), undo };
}

export async function deleteSets(tx: UserTx, ctx: ActorContext, sessionId: string, setIds: readonly string[]): Promise<WorkoutSessionDto> {
  await lockWorkoutRecords(tx);
  await loadSessionRow(tx, sessionId, true);
  const { rows } = await tx.query<PrHistoryCursor & { is_completed: boolean }>(
    `WITH deleted AS (
       DELETE FROM exercise_sets WHERE session_id = $1 AND user_id = $2 AND id = ANY($3::uuid[])
       RETURNING id, exercise_id, variant_id, load_mode, created_at, is_completed
     ) SELECT id, exercise_id, variant_id, load_mode, created_at::text AS logged_at, is_completed FROM deleted ORDER BY created_at, id`,
    [sessionId, tx.userId, setIds],
  );
  if (rows.length === 0) throw Errors.notFound('Set');
  const groups = new Set<string>();
  for (const row of rows) {
    const key = `${row.exercise_id}:${row.variant_id ?? ''}:${row.load_mode}`;
    if (!row.is_completed || groups.has(key)) continue;
    groups.add(key);
    await refreshPrHistory(tx, row);
  }
  await audit(tx, ctx, { action: 'exercise_set.delete', entityType: 'workout_session', entityId: sessionId, metadata: { set_ids: rows.map((row) => row.id) } });
  return getSession(tx, sessionId);
}

export async function updateWorkoutSession(
  tx: UserTx, ctx: ActorContext, now: Date, sessionId: string, patch: WorkoutSessionPatchInput,
): Promise<WorkoutSessionDto> {
  const session = await loadSessionRow(tx, sessionId, true);
  const date = patch.local_date ?? session.local_date;
  // Move the start in the original timezone. Shift the end by the same elapsed time.
  await tx.query(
    `WITH moved AS (
       SELECT CASE WHEN local_date = $6::date THEN started_at
                   ELSE ($6::date + (started_at AT TIME ZONE user_timezone)::time) AT TIME ZONE user_timezone
              END AS start
         FROM workout_sessions WHERE user_id = $1 AND id = $2
     )
     UPDATE workout_sessions w SET title = $3, notes = $4, session_rpe = $5, local_date = $6,
            started_at = moved.start, ended_at = moved.start + (w.ended_at - w.started_at), updated_at = $7
       FROM moved WHERE w.user_id = $1 AND w.id = $2`,
    [tx.userId, sessionId, patch.title === undefined ? session.title : patch.title,
      patch.notes === undefined ? session.notes : patch.notes, patch.session_rpe === undefined ? session.session_rpe : patch.session_rpe,
      date, now],
  );
  await audit(tx, ctx, { action: 'workout_session.update', entityType: 'workout_session', entityId: sessionId, metadata: { fields: Object.keys(patch) } });
  return getSession(tx, sessionId);
}

export async function deleteWorkoutSessions(tx: UserTx, ctx: ActorContext, sessionIds: readonly string[]) {
  await lockWorkoutRecords(tx);
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE workout_sessions SET status = 'deleted', deleted_at = now(), updated_at = now()
      WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status <> 'deleted' RETURNING id`,
    [tx.userId, sessionIds],
  );
  const deleted_ids = rows.map(({ id }) => id);
  if (deleted_ids.length) {
    const { rows: affected } = await tx.query<PrHistoryCursor>(
      `SELECT DISTINCT ON (exercise_id, variant_id, load_mode) id, exercise_id, variant_id, load_mode, created_at::text AS logged_at
         FROM exercise_sets WHERE user_id = $1 AND session_id = ANY($2::uuid[]) AND is_completed AND set_type <> 'warmup'
        ORDER BY exercise_id, variant_id, load_mode, created_at, id`,
      [tx.userId, deleted_ids],
    );
    for (const cursor of affected) await refreshPrHistory(tx, cursor);
    for (const id of deleted_ids) await audit(tx, ctx, { action: 'workout_session.delete', entityType: 'workout_session', entityId: id });
  }
  return { deleted_ids, count: deleted_ids.length };
}

// ─────────────────────────────────────────── finish / abandon / reopen

export interface FinishResult {
  session: WorkoutSessionDto;
  next_planned: NextPlannedSessionDto | null;
  advanced: boolean;
  undo: UndoRef | null;
}

export async function finishWorkout(tx: UserTx, ctx: ActorContext, now: Date, sessionId: string, input: FinishInput): Promise<FinishResult> {
  await lockWorkoutTemplates(tx);
  const s = await loadSessionRow(tx, sessionId, true);
  const profile = await getProfileInfo(tx);
  let advanced = false;
  let undo: UndoRef | null = null;
  if (input.action === 'finish') {
    if (s.status !== 'in_progress') throw new AppError('SESSION_NOT_OPEN', `Session is ${s.status}`, 409);
    const endedAt = input.ended_at ? new Date(input.ended_at) : now;
    if (s.started_at && endedAt < s.started_at) throw Errors.validation('ended_at is before started_at', 'ended_at');
    await tx.query(`DELETE FROM exercise_sets WHERE session_id = $1 AND user_id = $2 AND NOT is_completed`, [sessionId, tx.userId]);
    await tx.query(
      `UPDATE workout_sessions SET status = 'completed', ended_at = $3, session_rpe = COALESCE($4, session_rpe), notes = COALESCE($5, notes) WHERE id = $1 AND user_id = $2`,
      [sessionId, tx.userId, endedAt, input.session_rpe ?? null, input.notes ?? null],
    );
    let cursorBefore: { position: number; cycle_number: number } | null = null;
    let cursorAfter: { position: number; cycle_number: number; version: number } | null = null;
    if (s.template_id && s.template_day_id && s.cycle_position && s.cycle_number) {
      const { rows } = await tx.query<TemplateRow>(
        `SELECT ${TEMPLATE_COLUMNS} FROM workout_templates WHERE id = $1 AND user_id = $2 AND archived_at IS NULL FOR UPDATE`,
        [s.template_id, tx.userId],
      );
      const tpl = rows[0];
      const snapshot = readWorkoutSnapshot(s.plan_snapshot_json);
      const expected = snapshot ? snapshot.cursor : { position: s.cycle_position, cycle_number: s.cycle_number };
      if (tpl && expected && (!snapshot || snapshot.template_version === tpl.version)
        && tpl.next_cycle_position === expected.position && tpl.cycle_number === expected.cycle_number
        && s.cycle_position <= tpl.cycle_length) {
        const next = nextCyclePosition(s.cycle_position, tpl.cycle_length);
        const cycle = s.cycle_number + (next <= s.cycle_position ? 1 : 0);
        cursorBefore = { position: tpl.next_cycle_position, cycle_number: tpl.cycle_number };
        cursorAfter = { position: next, cycle_number: cycle, version: tpl.version };
        await tx.query(`UPDATE workout_templates SET next_cycle_position = $3, cycle_number = $4 WHERE id = $1 AND user_id = $2`, [
          s.template_id, tx.userId, next, cycle,
        ]);
        advanced = true;
      }
    }
    undo = makeUndo('workout_finish', { session_id: sessionId, action: 'reopen' }, now);
    await audit(tx, ctx, { action: 'workout_session.finish', entityType: 'workout_session', entityId: sessionId, metadata: { advanced, cursor_before: cursorBefore, cursor_after: cursorAfter, undo } });
  } else if (input.action === 'abandon') {
    if (s.status !== 'in_progress') throw new AppError('SESSION_NOT_OPEN', `Session is ${s.status}`, 409);
    const n = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM exercise_sets WHERE session_id = $1 AND user_id = $2 AND is_completed`, [sessionId, tx.userId]);
    if ((n.rows[0]?.n ?? 0) > 0) throw new AppError('STATE_MISMATCH', 'Sets are already logged; finish the session instead of abandoning it', 409);
    await tx.query(`DELETE FROM exercise_sets WHERE session_id = $1 AND user_id = $2`, [sessionId, tx.userId]);
    await tx.query(`UPDATE workout_sessions SET status = 'abandoned', ended_at = $3 WHERE id = $1 AND user_id = $2`, [sessionId, tx.userId, now < (s.started_at ?? now) ? s.started_at : now]);
    await audit(tx, ctx, { action: 'workout_session.abandon', entityType: 'workout_session', entityId: sessionId });
  } else {
    if (s.status !== 'completed' && s.status !== 'abandoned') throw new AppError('STATE_MISMATCH', `Session is ${s.status}`, 409);
    if (s.ended_at && now.getTime() - s.ended_at.getTime() > 24 * 3600_000) throw new AppError('UNDO_NOT_AVAILABLE', 'Sessions can be reopened within 24 hours', 409);
    const other = await tx.query<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' AND id <> $2`, [tx.userId, sessionId]);
    if (other.rows[0]) throw new AppError('CONFLICT_ACTIVE_WORKOUT', 'Another workout is in progress', 409);
    const fin = await tx.query<{ metadata_json: {
      advanced?: boolean;
      cursor_before?: { position: number; cycle_number: number } | null;
      cursor_after?: { position: number; cycle_number: number; version: number } | null;
    } }>(
      `SELECT metadata_json FROM audit_events WHERE user_id = $1 AND entity_id = $2 AND action = 'workout_session.finish' ORDER BY created_at DESC LIMIT 1`,
      [tx.userId, sessionId],
    );
    const meta = fin.rows[0]?.metadata_json;
    if (s.status === 'completed' && meta?.advanced && meta.cursor_before && s.template_id) {
      const after = meta.cursor_after;
      await tx.query(
        `UPDATE workout_templates SET next_cycle_position = $3, cycle_number = $4
          WHERE id = $1 AND user_id = $2 AND archived_at IS NULL
            AND ($5::int IS NULL OR (version = $5 AND next_cycle_position = $6 AND cycle_number = $7))`,
        [s.template_id, tx.userId, meta.cursor_before.position, meta.cursor_before.cycle_number,
          after?.version ?? null, after?.position ?? null, after?.cycle_number ?? null],
      );
    }
    await tx.query(`UPDATE workout_sessions SET status = 'in_progress', ended_at = NULL WHERE id = $1 AND user_id = $2`, [sessionId, tx.userId]);
    await audit(tx, ctx, { action: 'workout_session.reopen', entityType: 'workout_session', entityId: sessionId });
  }
  return { session: await getSession(tx, sessionId), next_planned: await nextPlanned(tx, profile, now), advanced, undo };
}

// ─────────────────────────────────────────── templates & schedule

interface TemplateRow {
  id: string;
  name: string;
  description: string | null;
  schedule_mode: 'rotating_cycle' | 'weekly_fixed' | 'unscheduled';
  cycle_length: number;
  cycle_span_days: number;
  drift_policy: 'sequence_preserving' | 'calendar_locked' | 'catch_up_window';
  catch_up_window_days: number | null;
  anchor_date: string;
  is_active: boolean;
  next_cycle_position: number;
  cycle_number: number;
  version: number;
}

const TEMPLATE_COLUMNS = `id, name, description, schedule_mode, cycle_length, cycle_span_days, drift_policy,
  catch_up_window_days, anchor_date, is_active, next_cycle_position, cycle_number, version`;

async function activeTemplate(tx: UserTx): Promise<TemplateRow | null> {
  const { rows } = await tx.query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS}
       FROM workout_templates WHERE user_id = $1 AND is_active AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
    [tx.userId],
  );
  return rows[0] ?? null;
}

interface DayRow {
  id: string;
  cycle_position: number;
  day_offset: number | null;
  name: string;
  focus: string | null;
  estimated_duration_min: number | null;
  planned_exercises: (PlannedExerciseDto | z.infer<typeof WorkoutPlanDayMetadata>)[];
}

const TEMPLATE_DAY_COLUMNS = 'id, cycle_position, day_offset, name, focus, estimated_duration_min, planned_exercises';

async function templateDays(tx: UserTx, templateId: string): Promise<DayRow[]> {
  const { rows } = await tx.query<DayRow>(
    `SELECT ${TEMPLATE_DAY_COLUMNS} FROM workout_template_days WHERE template_id = $1 AND user_id = $2 ORDER BY cycle_position`,
    [templateId, tx.userId],
  );
  return rows;
}

function readWorkoutSnapshot(raw: unknown) {
  if (!raw || typeof raw !== 'object' || !('kind' in raw) || raw.kind !== 'template_day') return null;
  const snapshot = WorkoutPlanSnapshot.safeParse(raw);
  return snapshot.success ? snapshot.data : null;
}

function readPlanDay(raw: unknown) {
  const items = Array.isArray(raw) ? raw : [];
  const planned_exercises: PlannedExerciseDto[] = [];
  let metadata: z.infer<typeof TemplateDayMetadata> = {};
  for (const item of items) {
    if (item?.kind === 'day_metadata') {
      const parsed = WorkoutPlanDayMetadata.safeParse(item);
      if (parsed.success) {
        const { kind: _kind, ...fields } = parsed.data;
        metadata = fields;
      }
    } else if (item && typeof item === 'object') {
      planned_exercises.push(item);
    }
  }
  return { planned_exercises, ...metadata };
}

function scheduleSelection(t: TemplateRow, days: readonly DayRow[], today: string) {
  // Legacy templates can lack offsets. Keep their cursor usable until the schedule is edited.
  const policy = t.schedule_mode === 'unscheduled' || days.some((day) => day.day_offset == null)
    ? 'sequence_preserving' : t.drift_policy;
  const selection = nextScheduledSession({
    policy, dayIds: days.map((day) => day.id), lastCompleted: null,
    cursor: { cycleNumber: t.cycle_number, position: t.next_cycle_position },
    ...(t.schedule_mode !== 'unscheduled' ? { calendar: {
      today, anchorDate: t.anchor_date, spanDays: t.cycle_span_days,
      dayOffsets: days.map((day) => day.day_offset), catchUpWindowDays: t.catch_up_window_days ?? undefined,
    } } : {}),
  });
  return { ...selection, day: days[selection.position - 1]!, policy };
}

async function suggestedSchedule(tx: UserTx, t: TemplateRow, days: readonly DayRow[], today: string) {
  const selection = scheduleSelection(t, days, today);
  let suggested = selection.scheduledDate;
  if (suggested !== null) {
    suggested = suggested < today ? today : suggested;
    if (selection.policy === 'sequence_preserving') {
      const { rows } = await tx.query<{ local_date: string; cycle_number: number; cycle_position: number }>(
        `SELECT local_date, cycle_number, cycle_position FROM workout_sessions
          WHERE user_id = $1 AND template_id = $2 AND status = 'completed' AND cycle_number IS NOT NULL
            AND cycle_position IS NOT NULL AND (cycle_number, cycle_position) < ($3::int, $4::int)
          ORDER BY cycle_number DESC, cycle_position DESC, local_date DESC LIMIT 1`,
        [tx.userId, t.id, selection.cycleNumber, selection.position],
      );
      const last = rows[0];
      const lastOffset = last ? days[last.cycle_position - 1]?.day_offset : null;
      if (last && lastOffset != null && selection.day.day_offset != null) {
        const gap = (selection.cycleNumber - last.cycle_number) * t.cycle_span_days + selection.day.day_offset - lastOffset;
        const afterLast = addDays(last.local_date, Math.max(gap, 1));
        if (afterLast > suggested) suggested = afterLast;
      }
    }
  }
  return { ...selection, suggested };
}

export async function nextPlanned(tx: UserTx, profile: ProfileInfo, now: Date): Promise<NextPlannedSessionDto | null> {
  const t = await activeTemplate(tx);
  if (!t) return null;
  const days = await templateDays(tx, t.id);
  if (!days.length) return null;
  const next = await suggestedSchedule(tx, t, days, todayFor(profile, now));
  return {
    template_id: t.id,
    template_day_id: next.day.id,
    day_name: next.day.name,
    focus: next.day.focus,
    cycle_number: next.cycleNumber,
    cycle_position: next.position,
    cycle_length: t.cycle_length,
    suggested_date: next.suggested,
    estimated_duration_min: next.day.estimated_duration_min,
    planned_exercise_count: readPlanDay(next.day.planned_exercises).planned_exercises.length,
  };
}

type PlanExerciseInput = z.infer<typeof PlannedExercise>;

async function loadPlanExercisesBySlug(tx: UserTx, slugs: readonly string[], includeArchived = false) {
  if (!slugs.length) return new Map<string, ExerciseRecord>();
  const { rows } = await tx.query<ExerciseRecord>(
    `SELECT DISTINCT ON (e.slug) ${EX_COLS} FROM exercises e
      WHERE e.slug = ANY($1::text[]) AND (e.user_id IS NULL OR e.user_id = $2)
        AND ($3::boolean OR e.archived_at IS NULL)
      ORDER BY e.slug, e.user_id NULLS LAST`,
    [[...new Set(slugs)], tx.userId, includeArchived],
  );
  return new Map(rows.map((e) => [e.slug, e]));
}

type PlanVariant = Pick<VariantRow, 'id' | 'exercise_id' | 'name' | 'slug' | 'load_mode_override'>;
type ExerciseIssue = NonNullable<PlannedExerciseDto['resolution_issue']>;
type PlanResolution =
  | { exercise: ExerciseRecord; variant?: PlanVariant }
  | { issue: ExerciseIssue; exercise?: ExerciseRecord }
  | { custom: NonNullable<PlanExerciseInput['custom_exercise']> };

function resolutionCandidate(exercise: ExerciseRecord, variant?: PlanVariant): ExerciseIssue['candidates'][number] {
  return {
    exercise_id: exercise.id, exercise_name: exercise.name,
    ...(variant ? { variant_id: variant.id, variant_name: variant.name } : {}),
  };
}

async function catalogVariants(tx: UserTx, exercise?: ExerciseRecord) {
  const { rows } = await tx.query<PlanVariant>(
    `SELECT v.id, v.exercise_id, v.name, v.slug, v.load_mode_override
       FROM exercise_variants v JOIN exercises e ON e.id = v.exercise_id
       WHERE (v.user_id IS NULL OR v.user_id = $1) AND v.archived_at IS NULL
         AND (e.user_id IS NULL OR e.user_id = $1) AND e.archived_at IS NULL
         AND ($2::uuid IS NULL OR v.exercise_id = $2)
       ORDER BY v.name, v.id`, [tx.userId, exercise?.id ?? null],
  );
  return rows;
}

function variantLabels(exercise: ExerciseRecord, variant: PlanVariant) {
  const name = normalizeExerciseText(variant.name);
  const slug = normalizeExerciseText(variant.slug);
  const base = normalizeExerciseText(exercise.name);
  return [name, slug, ...[base, ...exercise.aliases.map(normalizeExerciseText)].flatMap((label) => [
    `${name} ${label}`, `${slug} ${label}`, `${label} ${name}`, `${label} ${slug}`,
  ])];
}

async function resolvePlanVariant(tx: UserTx, exercise: ExerciseRecord, plan: PlanExerciseInput): Promise<PlanResolution> {
  if (!plan.variant_id && !plan.variant_name) return { exercise };
  const variants = await catalogVariants(tx, exercise);
  const q = normalizeExerciseText(plan.variant_name ?? '');
  const matches = variants.filter((variant) => plan.variant_id ? variant.id === plan.variant_id : variantLabels(exercise, variant).includes(q));
  if (matches.length === 1) return { exercise, variant: matches[0] };
  return { exercise, issue: {
    reason: matches.length ? 'ambiguous_variant' : 'unknown_variant',
    candidates: (matches.length ? matches : variants).slice(0, 5).map((variant) => resolutionCandidate(exercise, variant)),
  } };
}

async function resolveExerciseForPlan(tx: UserTx, spec: PlanExerciseInput): Promise<PlanResolution> {
  // Explicit references take precedence and fail closed when missing or inaccessible.
  const byId = spec.exercise_id ? (await loadExercises(tx, [spec.exercise_id], false)).get(spec.exercise_id) : undefined;
  const bySlug = !spec.exercise_id && spec.exercise_slug ? (await loadPlanExercisesBySlug(tx, [spec.exercise_slug])).get(spec.exercise_slug) : undefined;
  const explicit = byId ?? bySlug;
  if (explicit) return resolvePlanVariant(tx, explicit, spec);

  const text = spec.exercise_name ?? spec.exercise_slug?.replaceAll('-', ' ') ?? '';
  const q = normalizeExerciseText(text);
  const candidates = q ? await exerciseCandidates(tx, q, text) : [];
  const close = candidates.filter((candidate) => candidate.match_type !== 'partial' || candidate.row.score >= 0.35);
  if (spec.exercise_id || spec.exercise_slug) {
    return { issue: { reason: 'unknown_exercise', candidates: close.slice(0, 5).map(({ row }) => resolutionCandidate(row)) } };
  }

  const named = candidates.filter(({ match_type }) => match_type !== 'partial');
  if (spec.custom_exercise && !named.length) return { custom: spec.custom_exercise };
  const exact = named.filter(({ match_type }) => match_type === 'exact');
  const direct = exact.length ? exact : named;
  if (direct.length === 1) return resolvePlanVariant(tx, direct[0]!.row, spec);
  if (direct.length > 1) {
    return { issue: { reason: 'ambiguous_exercise', candidates: direct.slice(0, 5).map(({ row }) => resolutionCandidate(row)) } };
  }

  const byExercise = new Map(candidates.map(({ row }) => [row.id, row]));
  const variants = await catalogVariants(tx);
  const variationMatches = variants.flatMap((variant) => {
    const exercise = byExercise.get(variant.exercise_id);
    // A bare variant label such as "Seated" requires an explicit base exercise.
    return exercise && q.includes(' ') && variantLabels(exercise, variant).includes(q) ? [{ exercise, variant }] : [];
  });
  if (variationMatches.length === 1) {
    const embedded = variationMatches[0]!;
    if (!spec.variant_id && !spec.variant_name) return embedded;
    const explicitVariant = await resolvePlanVariant(tx, embedded.exercise, spec);
    if ('issue' in explicitVariant || !('variant' in explicitVariant) || explicitVariant.variant?.id === embedded.variant.id) return explicitVariant;
    return { exercise: embedded.exercise, issue: {
      reason: 'ambiguous_variant',
      candidates: [resolutionCandidate(embedded.exercise, embedded.variant), resolutionCandidate(embedded.exercise, explicitVariant.variant)],
    } };
  }
  if (variationMatches.length > 1) {
    return { issue: { reason: 'ambiguous_exercise', candidates: variationMatches.slice(0, 5).map(({ exercise, variant }) => resolutionCandidate(exercise, variant)) } };
  }

  const similar = close.filter(({ row }) => {
    const name = normalizeExerciseText(row.name);
    return !(row.source === 'user' && row.movement_pattern === 'other' && row.primary_muscles.includes('full_body'))
      && acceptsExerciseFuzzyMatch(q, name) && acceptsExerciseFuzzyMatch(name, q);
  });
  const [best, second] = similar;
  if (best && best.row.score >= 0.82 && (!second || best.row.score - second.row.score >= 0.12)) {
    return resolvePlanVariant(tx, best.row, spec);
  }
  const plausible = close.filter(({ row }) => row.score >= 0.72 && acceptsExerciseFuzzyMatch(q, row.name));
  const [firstPlausible, secondPlausible] = plausible;
  const queryWords = new Set(q.split(' '));
  const closeVariants = variants.flatMap((variant) => {
    const exercise = byExercise.get(variant.exercise_id);
    if (!exercise) return [];
    const words = new Set(normalizeExerciseText(variant.name).split(' '));
    const shared = [...words].filter((word) => queryWords.has(word)).length;
    const score = shared / (words.size + queryWords.size - shared);
    return score >= 0.5 ? [{ score, candidate: resolutionCandidate(exercise, variant) }] : [];
  }).sort((a, b) => b.score - a.score);
  return { issue: {
    reason: firstPlausible && secondPlausible && firstPlausible.row.score - secondPlausible.row.score < 0.12
      ? 'ambiguous_exercise' : 'unknown_exercise',
    candidates: [...closeVariants.map(({ candidate }) => candidate), ...close.map(({ row }) => resolutionCandidate(row))].slice(0, 5),
  } };
}

function plannedExerciseDto(plan: PlanExerciseInput, resolution: Exclude<PlanResolution, { custom: unknown }>): PlannedExerciseDto {
  const exercise = resolution.exercise;
  const variant = 'variant' in resolution ? resolution.variant : undefined;
  const issue = 'issue' in resolution ? resolution.issue : undefined;
  const { custom_exercise: _custom, resolution_mode: _mode, variant_id: planVariantId, ...prescription } = plan;
  return {
    ...prescription,
    ...(exercise ? {
      exercise_id: exercise.id, exercise_slug: exercise.slug, exercise_name: exercise.name,
      primary_muscles: exercise.primary_muscles,
      load_mode: plan.load_mode ?? variant?.load_mode_override ?? exercise.default_load_mode,
      ...(plan.is_unilateral === undefined && exercise.is_unilateral ? { is_unilateral: true } : {}),
    } : {}),
    ...(variant ? { variant_id: variant.id } : (planVariantId === null || issue) ? { variant_id: null } : {}),
    variant_name: variant?.name ?? (issue ? plan.variant_name ?? null : null),
    reps: plan.reps ?? null,
    reps_min: plan.reps_min ?? null,
    reps_max: plan.reps_max ?? null,
    duration_s: plan.duration_s ?? null,
    target_rir: plan.target_rir ?? null,
    rest_s: plan.rest_s ?? null,
    superset_group: plan.superset_group ?? null,
    notes: plan.notes ?? null,
    resolution_status: issue ? 'unresolved' : exercise?.source === 'user' ? 'custom' : 'resolved',
    ...(issue ? { resolution_issue: issue } : {}),
  };
}

type DayInput = z.infer<typeof TemplateDayInput>;

async function resolvePlanDays(tx: UserTx, ctx: ActorContext, days: readonly DayInput[]) {
  const customSpecs = new Map<string, NonNullable<PlanExerciseInput['custom_exercise']>>();
  const customSpecJson = new Map<string, string>();
  for (const day of days) {
    for (const plan of day.planned_exercises) {
      if (!plan.custom_exercise || !plan.exercise_name) continue;
      const key = normalizeExerciseText(plan.exercise_name);
      const specJson = JSON.stringify(plan.custom_exercise);
      const prior = customSpecJson.get(key);
      if (prior && prior !== specJson) throw Errors.ambiguous('Conflicting custom exercise definitions', { exercise_name: plan.exercise_name });
      customSpecs.set(key, plan.custom_exercise);
      customSpecJson.set(key, specJson);
    }
  }
  const unresolved = [];
  const pending: { plan: PlanExerciseInput; resolution: PlanResolution }[][] = [];
  for (const [dayIndex, day] of days.entries()) {
    const list = [];
    for (const [index, plan] of day.planned_exercises.entries()) {
      const key = plan.exercise_name ? normalizeExerciseText(plan.exercise_name) : '';
      const reusedCustom = !plan.custom_exercise && !plan.exercise_id && !plan.exercise_slug && plan.resolution_mode !== 'preserve_unresolved' && key
        ? customSpecs.get(key)
        : undefined;
      const resolution = reusedCustom
        ? { custom: reusedCustom }
        : await resolveExerciseForPlan(tx, plan);
      if ('issue' in resolution && plan.resolution_mode !== 'preserve_unresolved') {
        const field = plan.variant_id ? '.variant_id' : plan.variant_name ? '.variant_name' : '';
        unresolved.push({
          day: day.name, path: `days.${dayIndex}.planned_exercises.${index}${field}`,
          exercise_name: plan.exercise_name ?? resolution.exercise?.name ?? plan.exercise_slug ?? plan.exercise_id,
          ...resolution.issue,
        });
      }
      list.push({ plan, resolution });
    }
    pending.push(list);
  }
  if (unresolved.length) throw Errors.ambiguous('Choose catalog entries or provide custom exercise anatomy', { unresolved });

  // Resolve every day before writing any custom movements. They cannot affect a later name lookup in this import.
  const customByName = new Map<string, { id: string; anatomy: string }>();
  const result: PlannedExerciseDto[][] = [];
  for (const list of pending) {
    const items = [];
    for (const { plan, resolution } of list) {
      if (!('custom' in resolution)) {
        items.push(plannedExerciseDto(plan, resolution));
        continue;
      }
      const name = plan.exercise_name!;
      const key = normalizeExerciseText(name);
      const anatomy = JSON.stringify(resolution.custom);
      let existing = customByName.get(key);
      if (existing && existing.anatomy !== anatomy) throw Errors.ambiguous('Conflicting custom exercise definitions', { exercise_name: name });
      if (!existing) {
        const input = CustomExerciseInput.parse({ name, load_mode: plan.load_mode, is_unilateral: plan.is_unilateral, ...resolution.custom });
        const { exercise } = await createCustomExercise(tx, ctx, input);
        existing = { id: exercise.id, anatomy };
        customByName.set(key, existing);
      }
      const exercise = (await loadExercises(tx, [existing.id])).get(existing.id);
      if (!exercise) throw Errors.internal('Could not load the exercise created for the workout plan');
      items.push(plannedExerciseDto(plan, { exercise }));
    }
    result.push(items);
  }
  return result;
}

function dayMetadata(day: z.infer<typeof TemplateDayMetadata>) {
  return day.is_deload !== undefined || day.deload !== undefined
    ? [{ kind: 'day_metadata' as const, ...(day.is_deload !== undefined ? { is_deload: day.is_deload } : {}), ...(day.deload ? { deload: day.deload } : {}) }]
    : [];
}

async function writeDays(tx: UserTx, templateId: string, days: readonly DayInput[], plans: readonly PlannedExerciseDto[][]): Promise<void> {
  await tx.query(`DELETE FROM workout_template_days WHERE template_id = $1 AND user_id = $2 AND cycle_position > $3`, [templateId, tx.userId, days.length]);
  // Offsets are unique within a template. Clear them before reassigning, keeping existing day IDs.
  await tx.query(`UPDATE workout_template_days SET day_offset = NULL WHERE template_id = $1 AND user_id = $2 AND day_offset IS NOT NULL`, [templateId, tx.userId]);
  for (const [i, d] of days.entries()) {
    await tx.query(
      `INSERT INTO workout_template_days (template_id, user_id, cycle_position, day_offset, name, focus, planned_exercises, estimated_duration_min)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       ON CONFLICT (template_id, cycle_position) DO UPDATE SET day_offset = EXCLUDED.day_offset, name = EXCLUDED.name,
         focus = EXCLUDED.focus, planned_exercises = EXCLUDED.planned_exercises, estimated_duration_min = EXCLUDED.estimated_duration_min`,
      [templateId, tx.userId, i + 1, d.day_offset ?? null, d.name, d.focus ?? null, JSON.stringify([...plans[i]!, ...dayMetadata(d)]), d.estimated_duration_min ?? null],
    );
  }
}

function validateTemplateSchedule(mode: TemplateRow['schedule_mode'], drift: TemplateRow['drift_policy'], span: number, days: readonly { day_offset?: number | null }[]) {
  if (span < days.length) throw Errors.validation('cycle_span_days must be ≥ the number of days', 'cycle_span_days');
  if (mode === 'weekly_fixed' && span !== 7) throw Errors.validation('weekly_fixed templates span 7 days', 'cycle_span_days');
  let lastOffset = -1;
  for (const day of days) {
    if (day.day_offset == null) {
      if (mode !== 'unscheduled' && drift !== 'sequence_preserving') {
        throw Errors.validation('Calendar schedules require an offset for every workout day', 'days');
      }
      continue;
    }
    if (day.day_offset >= span) throw Errors.validation('day_offset must be < cycle_span_days', 'days');
    if (day.day_offset <= lastOffset) throw Errors.validation('day_offset must increase with cycle position', 'days');
    lastOffset = day.day_offset;
  }
}

export async function lockWorkoutTemplates(tx: UserTx): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`workout_templates:${tx.userId}`]);
}

export async function createTemplate(tx: UserTx, ctx: ActorContext, now: Date, input: TemplateInput) {
  validateTemplateSchedule(input.schedule_mode, input.drift_policy, input.cycle_span_days, input.days);
  await lockWorkoutTemplates(tx);
  const plans = await resolvePlanDays(tx, ctx, input.days);
  const profile = await getProfileInfo(tx);
  if (input.activate) await tx.query(`UPDATE workout_templates SET is_active = false, version = version + 1 WHERE user_id = $1 AND is_active`, [tx.userId]);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO workout_templates (user_id, name, description, schedule_mode, cycle_length, cycle_span_days, drift_policy, catch_up_window_days, anchor_date, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [
      tx.userId,
      input.name,
      input.description ?? null,
      input.schedule_mode,
      input.days.length,
      input.cycle_span_days,
      input.drift_policy,
      input.drift_policy === 'catch_up_window' ? (input.catch_up_window_days ?? 2) : null,
      input.anchor_date ?? todayFor(profile, now),
      input.activate,
    ],
  );
  const id = rows[0]!.id;
  await writeDays(tx, id, input.days, plans);
  await audit(tx, ctx, { action: 'workout_template.create', entityType: 'workout_template', entityId: id, metadata: { name: input.name, days: input.days.length } });
  return getTemplate(tx, id);
}

export async function duplicateTemplate(tx: UserTx, ctx: ActorContext, now: Date, templateId: string, input: { name?: string; activate?: boolean }) {
  const template = await getTemplate(tx, templateId);
  return createTemplate(tx, ctx, now, TemplateInput.parse({
    name: input.name ?? `${template.name.slice(0, 113)} (copy)`,
    description: template.description,
    schedule_mode: template.schedule_mode,
    cycle_span_days: template.cycle_span_days,
    drift_policy: template.drift_policy,
    catch_up_window_days: template.catch_up_window_days,
    activate: input.activate ?? false,
    days: template.days.map((day) => ({
      ...day, planned_exercises: day.planned_exercises.map((item) => ({
        ...item,
        ...(item.resolution_status === 'unresolved' || (item.variant_name && !item.variant_id && !item.resolution_status)
          ? { resolution_mode: 'preserve_unresolved' } : {}),
      })),
    })),
  }));
}

export async function saveWorkoutTemplate(tx: UserTx, ctx: ActorContext, now: Date, sessionId: string, input: z.infer<typeof SaveWorkoutTemplateInput>) {
  await lockWorkoutTemplates(tx);
  await loadSessionRow(tx, sessionId, true);
  const session = await getSession(tx, sessionId);
  const planned = session.blocks.flatMap((block) => {
    const performed = block.sets.filter((set) => set.is_completed);
    if (performed.length === 0) return [];
    const first = performed[0]!;
    return [{
      exercise_id: block.exercise_id, variant_id: block.variant_id, sets: performed.length, load_mode: first.load_mode,
      reps: first.reps && performed.every((set) => set.reps === first.reps) ? first.reps : null,
      duration_s: first.duration_s && performed.every((set) => set.duration_s === first.duration_s) ? first.duration_s : null,
    }];
  });
  if (planned.length === 0) throw Errors.validation('Log at least one completed set before saving a template');
  const template = await createTemplate(tx, ctx, now, {
    ...input, schedule_mode: 'unscheduled', activate: false, drift_policy: 'sequence_preserving', cycle_span_days: 1,
    days: [{ name: input.name.slice(0, 80), planned_exercises: planned }],
  });
  return { template };
}

export async function updateTemplate(tx: UserTx, ctx: ActorContext, templateId: string, patch: TemplatePatchInput, now = new Date()) {
  await lockWorkoutTemplates(tx);
  const { rows } = await tx.query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS}
       FROM workout_templates WHERE id = $1 AND user_id = $2 AND archived_at IS NULL FOR UPDATE`,
    [templateId, tx.userId],
  );
  const t = rows[0];
  if (!t) throw Errors.notFound('Template');
  const scheduleMode = patch.schedule_mode ?? t.schedule_mode;
  const drift = patch.drift_policy ?? t.drift_policy;
  const span = patch.cycle_span_days ?? t.cycle_span_days;
  const cycleLength = patch.days?.length ?? t.cycle_length;
  const window = drift === 'catch_up_window' ? (patch.catch_up_window_days === undefined ? t.catch_up_window_days ?? 2 : patch.catch_up_window_days ?? 2) : null;
  if (patch.days || patch.schedule_mode !== undefined || patch.cycle_span_days !== undefined || patch.drift_policy !== undefined) {
    validateTemplateSchedule(scheduleMode, drift, span, patch.days ?? await templateDays(tx, templateId));
  }
  if (patch.set_next_cycle_position !== undefined && patch.set_next_cycle_position > cycleLength) {
    throw Errors.validation('Position exceeds cycle length', 'set_next_cycle_position');
  }
  if (patch.defer && (patch.advance || patch.set_next_cycle_position !== undefined)) {
    throw Errors.validation('Defer and advance must be requested separately', 'defer');
  }
  let pos = Math.min(t.next_cycle_position, cycleLength);
  let cycle = t.cycle_number;
  let anchor = t.anchor_date;
  if (patch.days) {
    const plans = await resolvePlanDays(tx, ctx, patch.days);
    await writeDays(tx, templateId, patch.days, plans);
  }
  if (patch.advance || patch.defer || patch.set_next_cycle_position !== undefined) {
    const days = await templateDays(tx, templateId);
    const today = todayFor(await getProfileInfo(tx), now);
    const schedule = {
      ...t, schedule_mode: scheduleMode, drift_policy: drift, catch_up_window_days: window,
      cycle_span_days: span, cycle_length: cycleLength, next_cycle_position: pos,
    };
    const selected = await suggestedSchedule(tx, schedule, days, today);
    pos = selected.position;
    cycle = selected.cycleNumber;
    if (patch.defer) {
      if (scheduleMode === 'weekly_fixed') {
        const shift = 'defer_days' in patch.defer
          ? patch.defer.defer_days
          : daysBetween(t.anchor_date ?? today, patch.defer.anchor_date);
        if (shift % 7 !== 0) {
          throw Errors.validation('Deferring a weekly_fixed schedule must stay aligned in whole weeks (multiples of 7 days)', 'defer');
        }
      }
      const offset = selected.day.day_offset;
      if (offset == null || selected.suggested == null) throw Errors.validation('Deferring requires a scheduled workout day', 'defer');
      const daysFromAnchor = (cycle - 1) * span + offset;
      anchor = 'anchor_date' in patch.defer
        ? patch.defer.anchor_date : addDays(selected.suggested, patch.defer.defer_days - daysFromAnchor);
      if (addDays(anchor, daysFromAnchor) <= selected.suggested) {
        throw Errors.validation('Defer must move the selected workout to a later date', 'defer.anchor_date');
      }
    } else if (patch.advance === 'next') {
      const next = nextCyclePosition(pos, cycleLength);
      if (next <= pos) cycle++;
      pos = next;
    } else if (patch.advance === 'previous') {
      if (pos > 1) pos--;
      else if (cycle > 1) {
        cycle--;
        pos = cycleLength;
      }
    }
    pos = patch.set_next_cycle_position ?? pos;
  }
  const scheduleChanged = Boolean(
    patch.days
    || patch.advance
    || patch.defer
    || patch.set_next_cycle_position !== undefined
    || patch.drift_policy !== undefined
    || patch.catch_up_window_days !== undefined
    || patch.cycle_span_days !== undefined
    || patch.schedule_mode !== undefined,
  );
  if (patch.is_active === true) await tx.query(`UPDATE workout_templates SET is_active = false, version = version + 1 WHERE user_id = $1 AND is_active AND id <> $2`, [tx.userId, templateId]);
  await tx.query(
    `UPDATE workout_templates SET name = COALESCE($3, name), description = CASE WHEN $4::boolean THEN $5 ELSE description END, drift_policy = $6,
            catch_up_window_days = $7, is_active = COALESCE($8, is_active), cycle_length = $9, next_cycle_position = $10, cycle_number = $11,
            schedule_mode = $12, cycle_span_days = $13, anchor_date = $14, version = CASE WHEN $15::boolean THEN version + 1 ELSE version END
      WHERE id = $1 AND user_id = $2`,
    [
      templateId,
      tx.userId,
      patch.name ?? null,
      patch.description !== undefined,
      patch.description ?? null,
      drift,
      window,
      patch.is_active ?? null,
      cycleLength,
      pos,
      cycle,
      scheduleMode,
      span,
      anchor,
      scheduleChanged,
    ],
  );
  await audit(tx, ctx, { action: 'workout_template.update', entityType: 'workout_template', entityId: templateId, metadata: { advance: patch.advance ?? null, defer: patch.defer ?? null, anchor_date: anchor, next_cycle_position: pos, cycle_number: cycle } });
  return getTemplate(tx, templateId);
}

export async function archiveTemplate(tx: UserTx, ctx: ActorContext, templateId: string): Promise<void> {
  await lockWorkoutTemplates(tx);
  const { rows } = await tx.query(
    `UPDATE workout_templates SET archived_at = now(), is_active = false, version = version + 1
      WHERE id = $1 AND user_id = $2 AND archived_at IS NULL RETURNING id`,
    [templateId, tx.userId],
  );
  if (!rows.length) throw Errors.notFound('Template');
  await audit(tx, ctx, { action: 'workout_template.archive', entityType: 'workout_template', entityId: templateId });
}

const TemplateUndoState = z.object({
  id: Uuid,
  is_active: z.boolean(),
  archived: z.boolean(),
  version: z.number().int(),
  next_cycle_position: z.number().int(),
  cycle_number: z.number().int(),
  anchor_date: z.iso.date().optional(),
});
type TemplateUndoState = z.infer<typeof TemplateUndoState>;

const TemplateUndoSnapshot = z.object({
  expires_at: InstantS,
  before: TemplateUndoState,
  after: TemplateUndoState,
  replaced_active: z.object({ id: Uuid, version: z.number().int() }).nullable(),
});

async function templateUndoState(tx: UserTx, templateId: string): Promise<TemplateUndoState> {
  const { rows } = await tx.query<TemplateUndoState>(
    `SELECT id, is_active, archived_at IS NOT NULL AS archived, version, next_cycle_position, cycle_number, anchor_date
       FROM workout_templates WHERE id = $1 AND user_id = $2 FOR UPDATE`,
    [templateId, tx.userId],
  );
  if (!rows[0]) throw Errors.notFound('Template');
  return rows[0];
}

export async function withTemplateUndo<T>(tx: UserTx, ctx: ActorContext, now: Date, templateId: string, change: () => Promise<T>) {
  await lockWorkoutTemplates(tx);
  const before = await templateUndoState(tx, templateId);
  const previousActive = before.is_active ? null : await activeTemplate(tx);
  const result = await change();
  const after = await templateUndoState(tx, templateId);
  const replacedActive = after.is_active && previousActive ? { id: previousActive.id, version: previousActive.version + 1 } : null;
  const auditId = await audit(tx, ctx, {
    action: 'workout_template.undo_available', entityType: 'workout_template', entityId: templateId,
    metadata: { expires_at: undoExpiry(now), before, after, replaced_active: replacedActive },
  });
  return { result, undo: makeUndo('training_program_manage', { audit_event_id: auditId }, now) };
}

export async function undoTemplateChange(tx: UserTx, ctx: ActorContext, now: Date, auditId: string) {
  await lockWorkoutTemplates(tx);
  const { rows } = await tx.query<{ metadata_json: unknown }>(
    `SELECT metadata_json FROM audit_events
      WHERE id = $1 AND user_id = $2 AND action = 'workout_template.undo_available'`,
    [auditId, tx.userId],
  );
  const snapshot = TemplateUndoSnapshot.safeParse(rows[0]?.metadata_json);
  if (!snapshot.success) throw Errors.notFound('Template change');
  const { before, after, replaced_active: replacedActive, expires_at } = snapshot.data;
  if (new Date(expires_at) < now) throw new AppError('PREVIEW_EXPIRED', 'This template change can no longer be undone', 410);
  const current = await templateUndoState(tx, after.id);
  if (current.version !== after.version || current.next_cycle_position !== after.next_cycle_position || current.cycle_number !== after.cycle_number) {
    throw Errors.conflict('STATE_MISMATCH', 'The template has changed since this action');
  }
  if (before.is_active && !after.is_active && await activeTemplate(tx)) {
    throw Errors.conflict('STATE_MISMATCH', 'Another program is now active');
  }
  if (replacedActive) {
    const previous = await templateUndoState(tx, replacedActive.id);
    if (previous.version !== replacedActive.version || previous.archived || previous.is_active) {
      throw Errors.conflict('STATE_MISMATCH', 'The previous active program has changed');
    }
  }
  await tx.query(
    `UPDATE workout_templates SET archived_at = NULL, is_active = $3, next_cycle_position = $4, cycle_number = $5, anchor_date = COALESCE($6, anchor_date), version = version + 1
      WHERE id = $1 AND user_id = $2`,
    [before.id, tx.userId, before.is_active, before.next_cycle_position, before.cycle_number, before.anchor_date ?? null],
  );
  if (replacedActive) {
    await tx.query(`UPDATE workout_templates SET is_active = true, version = version + 1 WHERE id = $1 AND user_id = $2`, [replacedActive.id, tx.userId]);
  }
  await audit(tx, ctx, { action: 'workout_template.undo', entityType: 'workout_template', entityId: before.id, metadata: { undo_of: auditId } });
  return getTemplate(tx, before.id);
}

async function hydratePlannedExercises(tx: UserTx, plans: PlannedExerciseDto[][]): Promise<PlannedExerciseDto[][]> {
  const exercises = plans.flat();
  const legacy = exercises.filter((p) => p && !p.exercise_name && p.resolution_status !== 'unresolved');
  const variantIds = [...new Set(exercises.flatMap((p) =>
    p?.variant_id && !p.variant_name && Uuid.safeParse(p.variant_id).success ? [p.variant_id] : [],
  ))];
  if (!legacy.length && !variantIds.length) return plans;
  const byId = await loadExercises(tx, legacy.flatMap((p) => typeof p.exercise_id === 'string' && Uuid.safeParse(p.exercise_id).success ? [p.exercise_id] : []));
  const bySlug = await loadPlanExercisesBySlug(tx, legacy.flatMap((p) => typeof p.exercise_slug === 'string' ? [p.exercise_slug] : []), true);
  const variants = new Map<string, Pick<VariantRow, 'name' | 'exercise_id'>>();
  if (variantIds.length) {
    const { rows } = await tx.query<Pick<VariantRow, 'id' | 'name' | 'exercise_id'>>(
      `SELECT id, name, exercise_id FROM exercise_variants
        WHERE id = ANY($1::uuid[]) AND (user_id IS NULL OR user_id = $2)`,
      [variantIds, tx.userId],
    );
    for (const row of rows) variants.set(row.id, row);
  }
  return plans.map((plan) => plan.map((p) => {
    if (!p || p.resolution_status === 'unresolved') return p;
    const ex = (p.exercise_id ? byId.get(p.exercise_id) : undefined) ?? (p.exercise_slug ? bySlug.get(p.exercise_slug) : undefined);
    const exerciseId = ex?.id ?? p.exercise_id;
    const variant = p.variant_id && !p.variant_name ? variants.get(p.variant_id) : undefined;
    const withVariant = variant && (!exerciseId || variant.exercise_id === exerciseId) ? { ...p, variant_name: variant.name } : p;
    if (p.exercise_name) return withVariant;
    const name = ex?.name ?? p.exercise_slug?.split('-').filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(' ');
    return { ...withVariant, ...(name ? { exercise_name: name } : {}), primary_muscles: ex?.primary_muscles ?? p.primary_muscles ?? [] };
  }));
}

async function loadTemplateDetails(tx: UserTx, templateId?: string): Promise<WorkoutTemplateDto[]> {
  const { rows } = await tx.query<TemplateRow & { days: DayRow[] }>(
    `SELECT ${TEMPLATE_COLUMNS}, (
         SELECT COALESCE(jsonb_agg(to_jsonb(day) ORDER BY day.cycle_position), '[]'::jsonb)
         FROM (SELECT ${TEMPLATE_DAY_COLUMNS} FROM workout_template_days WHERE template_id = t.id AND user_id = t.user_id) day
       ) AS days
       FROM workout_templates t WHERE user_id = $1 AND archived_at IS NULL AND ($2::uuid IS NULL OR id = $2)
       ORDER BY is_active DESC, created_at DESC, id DESC`,
    [tx.userId, templateId ?? null],
  );
  const days = rows.flatMap((template) => template.days);
  const readDays = days.map((day) => readPlanDay(day.planned_exercises));
  const plans = await hydratePlannedExercises(tx, readDays.map((day) => day.planned_exercises));
  const plansByDay = new Map(days.map((day, i) => [day.id, { ...readDays[i]!, planned_exercises: plans[i]! }]));
  return rows.map(({ version: _version, ...t }) => ({
    ...t,
    days: t.days.map(({ planned_exercises: _raw, ...day }) => ({ ...day, ...plansByDay.get(day.id)! })),
  }));
}

export async function getTemplate(tx: UserTx, templateId: string): Promise<WorkoutTemplateDto> {
  const [template] = await loadTemplateDetails(tx, templateId);
  if (!template) throw Errors.notFound('Template');
  return template;
}

export function listTemplates(tx: UserTx): Promise<WorkoutTemplateDto[]> {
  return loadTemplateDetails(tx);
}

export async function getActiveProgram(tx: UserTx): Promise<WorkoutTemplateDto | null> {
  const active = await activeTemplate(tx);
  if (!active) return null;
  const [program] = await loadTemplateDetails(tx, active.id);
  return program?.is_active ? program : null;
}

// ─────────────────────────────────────────── overview

export type TrainingOverview = TrainingOverviewDto;

export async function sessionSummaries(tx: UserTx, where: string, params: unknown[], limit: number) {
  const { rows } = await tx.query<{
    id: string;
    title: string | null;
    status: WorkoutSessionDto['status'];
    local_date: string;
    started_at: Date | null;
    ended_at: Date | null;
    cycle_position: number | null;
    set_count: number;
    volume: string | null;
    pr_count: number;
  }>(
    `SELECT w.id, w.title, w.status, w.local_date, w.started_at, w.ended_at, w.cycle_position,
            count(s.id) FILTER (WHERE s.is_completed)::int AS set_count,
            sum(CASE WHEN s.is_completed AND s.set_type <> 'warmup' AND s.reps > 0 THEN s.effective_load_kg * s.reps ELSE 0 END)::text AS volume,
            count(s.id) FILTER (WHERE s.is_completed AND cardinality(s.pr_flags) > 0)::int AS pr_count
       FROM workout_sessions w LEFT JOIN exercise_sets s ON s.session_id = w.id
      WHERE w.user_id = $1 AND w.status <> 'deleted' AND ${where}
      GROUP BY w.id ORDER BY w.local_date DESC, w.started_at DESC NULLS LAST LIMIT ${limit}`,
    [tx.userId, ...params],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    local_date: r.local_date,
    duration_s: r.started_at && r.ended_at ? Math.round((r.ended_at.getTime() - r.started_at.getTime()) / 1000) : null,
    set_count: r.set_count,
    volume_kg: round(Number(r.volume ?? 0), 2),
    pr_count: r.pr_count,
    cycle_position: r.cycle_position,
  }));
}

export async function personalRecords(tx: UserTx, from: string | null, limit = 12) {
  const { rows } = await tx.query<{ exercise_id: string; name: string; e1rm_kg: string; local_date: string; set_id: string }>(
    `SELECT DISTINCT ON (s.exercise_id) s.exercise_id, e.name, s.e1rm_kg, w.local_date, s.id AS set_id
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id JOIN exercises e ON e.id = s.exercise_id
      WHERE s.user_id = $1 AND s.is_completed AND s.e1rm_kg IS NOT NULL AND w.status <> 'deleted' AND 'e1rm' = ANY(s.pr_flags)
        AND ($2::date IS NULL OR w.local_date >= $2::date)
      ORDER BY s.exercise_id, s.e1rm_kg DESC, w.local_date DESC`,
    [tx.userId, from],
  );
  return rows
    .map((r) => ({ exercise_id: r.exercise_id, exercise_name: r.name, flag: 'e1rm' as const, value: Number(r.e1rm_kg), unit: 'kg', achieved_on: r.local_date, set_id: r.set_id }))
    .sort((a, b) => b.achieved_on.localeCompare(a.achieved_on))
    .slice(0, limit);
}

export async function getTrainingOverview(tx: UserTx, now: Date): Promise<TrainingOverview> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const template = await getActiveProgram(tx);
  const active = (await sessionSummaries(tx, `w.status = 'in_progress'`, [], 1))[0] ?? null;
  const recent = await sessionSummaries(tx, `w.status IN ('completed','abandoned')`, [], 30);
  const weekStart = weekStartOf(today, profile.weekStart);
  const from7 = addDays(today, -6);
  const muscleRows = await tx.query<{
    local_date: string; exercise_id: string; name: string; primary_muscles: string[]; secondary_muscles: string[];
    sets: number; volume: string | null;
  }>(
    `SELECT w.local_date, s.exercise_id, e.name, e.primary_muscles, e.secondary_muscles, count(*)::int AS sets,
            sum(s.effective_load_kg * s.reps)::text AS volume
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id JOIN exercises e ON e.id = s.exercise_id
      WHERE s.user_id = $1 AND s.is_completed AND s.set_type <> 'warmup' AND w.status = 'completed' AND w.local_date BETWEEN $2 AND $3
      GROUP BY w.local_date, s.exercise_id, e.id`,
    [tx.userId, weekStart < from7 ? weekStart : from7, today],
  );
  const history = await tx.query<{ muscle: string; last_trained_date: string }>(
    `SELECT muscle, max(w.local_date) AS last_trained_date
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id JOIN exercises e ON e.id = s.exercise_id
       CROSS JOIN LATERAL unnest(e.primary_muscles) AS target(muscle)
      WHERE s.user_id = $1 AND s.is_completed AND s.set_type <> 'warmup' AND w.status = 'completed' AND w.local_date <= $2
      GROUP BY muscle`,
    [tx.userId, today],
  );
  type MuscleExercise = NonNullable<TrainingOverview['muscle_volume_7d'][number]['exercises']>[number];
  const weekly = new Map<string, number>();
  const muscles = new Map(history.rows.map(({ muscle, last_trained_date }) => [muscle, {
    muscle, last_trained_date: last_trained_date as string | null, sets: 0, secondary_sets: 0, volume_kg: 0,
    exercises: new Map<string, MuscleExercise>(),
  }]));
  let weeklyTotalSets = 0;
  let weeklyVolume = 0;
  for (const r of muscleRows.rows) {
    const primary = new Set(r.primary_muscles);
    if (r.local_date >= weekStart) {
      for (const muscle of primary) weekly.set(muscle, (weekly.get(muscle) ?? 0) + r.sets);
    }
    if (r.local_date < from7) continue;
    const volume = Number(r.volume ?? 0);
    weeklyTotalSets += r.sets;
    weeklyVolume += volume;
    for (const muscle of new Set([...primary, ...r.secondary_muscles])) {
      const current = muscles.get(muscle) ?? {
        muscle, last_trained_date: null, sets: 0, secondary_sets: 0, volume_kg: 0, exercises: new Map<string, MuscleExercise>(),
      };
      if (primary.has(muscle)) {
        current.sets += r.sets;
        current.volume_kg += volume;
      } else {
        current.secondary_sets += r.sets;
      }
      const exercise = current.exercises.get(r.exercise_id) ?? { exercise_id: r.exercise_id, exercise_name: r.name, sets: 0, volume_kg: 0 };
      exercise.sets += r.sets;
      exercise.volume_kg += volume;
      current.exercises.set(r.exercise_id, exercise);
      muscles.set(muscle, current);
    }
  }
  const cardio = await weekCardioTotals(tx, from7, today);
  const sessions7 = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM workout_sessions WHERE user_id = $1 AND status = 'completed' AND local_date BETWEEN $2 AND $3`, [
    tx.userId,
    from7,
    today,
  ]);
  const goal = await tx.query<{ n: number | null }>(
    `SELECT sessions_per_week AS n FROM goals WHERE user_id = $1 AND kind = 'training_frequency' AND status = 'active' AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2) LIMIT 1`,
    [tx.userId, today],
  );
  const trendRows = await tx.query<{ exercise_id: string; name: string; local_date: string; e1rm: string }>(
    `SELECT s.exercise_id, e.name, w.local_date, max(s.e1rm_kg)::text AS e1rm
       FROM exercise_sets s JOIN workout_sessions w ON w.id = s.session_id JOIN exercises e ON e.id = s.exercise_id
      WHERE s.user_id = $1 AND s.is_completed AND s.e1rm_kg IS NOT NULL AND w.status <> 'deleted' AND w.local_date >= $2
      GROUP BY s.exercise_id, e.name, w.local_date ORDER BY w.local_date`,
    [tx.userId, addDays(today, -90)],
  );
  const trends = new Map<string, { exercise_id: string; exercise_name: string; points: { date: string; e1rm_kg: number }[] }>();
  for (const r of trendRows.rows) {
    const cur = trends.get(r.exercise_id) ?? { exercise_id: r.exercise_id, exercise_name: r.name, points: [] };
    cur.points.push({ date: r.local_date, e1rm_kg: round(Number(r.e1rm), 2) });
    trends.set(r.exercise_id, cur);
  }
  return {
    template,
    next_planned: await nextPlanned(tx, profile, now),
    active_session: active,
    recent_sessions: recent,
    personal_records: await personalRecords(tx, null),
    weekly_sets_by_muscle: Object.fromEntries(weekly),
    weekly_total_sets: weeklyTotalSets,
    weekly_total_volume_kg: round(weeklyVolume, 1),
    cardio_last_7d: { sessions: cardio.count, moving_s: cardio.moving_s, distance_m: cardio.distance_m },
    sessions_last_7d: sessions7.rows[0]?.n ?? 0,
    sessions_target_per_week: goal.rows[0]?.n ?? null,
    muscle_volume_7d: [...muscles.values()]
      .map(({ exercises, ...muscle }) => ({
        ...muscle,
        volume_kg: round(muscle.volume_kg, 1),
        exercises: [...exercises.values()]
          .map((exercise) => ({ ...exercise, volume_kg: round(exercise.volume_kg, 1) }))
          .sort((a, b) => b.sets - a.sets || a.exercise_name.localeCompare(b.exercise_name)),
      }))
      .sort((a, b) => b.sets - a.sets || b.secondary_sets - a.secondary_sets || a.muscle.localeCompare(b.muscle)),
    e1rm_trends: [...trends.values()].sort((a, b) => b.points.length - a.points.length).slice(0, 6),
  };
}

export { trimDecimal, daysBetween };
