/**
 * Goals: overview, user-created goals (immediately active), Tier-3 proposals (agent/MCP/user) with an
 * approve_url, and accept/reject decisions. The 800 kcal/day energy floor is enforced here (422
 * GOAL_FLOOR_VIOLATION) before the database CHECK, and can never be bypassed.
 */
import { z } from 'zod/v4';
import type { GoalDto, GoalKind, GoalOverviewDto } from '@cadence/contracts';
import { ENERGY_FLOOR_KCAL, GOAL_KINDS } from '@cadence/contracts';
import type { UserTx } from '@cadence/db';
import type { AppConfig } from '../config';
import type { ActorContext } from '../core';
import { approveUrl, audit, getProfileInfo, insertNotification, todayFor } from '../core';
import { AppError, Errors } from '../errors';
import { clamp, round, toNum } from '../util/num';
import { addDays, weekStartOf } from '../util/time';

const Kind = z.enum(GOAL_KINDS);
const MeasurementMetric = z.enum(['waist', 'hips', 'chest', 'neck', 'upper_arm', 'forearm', 'thigh', 'calf', 'body_fat_pct']);

export const GoalValuesInput = z.object({
  target_weight_kg: z.number().min(20).max(400).nullable().optional(),
  target_rate_kg_per_week: z.number().min(-1.5).max(1.5).nullable().optional(),
  /** No lower bound here on purpose: values ≤ 800 are rejected by the service with 422 GOAL_FLOOR_VIOLATION. */
  energy_kcal: z.number().min(0).max(10000).nullable().optional(),
  protein_g: z.number().min(0).max(1000).nullable().optional(),
  carbohydrate_g: z.number().min(0).max(2000).nullable().optional(),
  fat_g: z.number().min(0).max(1000).nullable().optional(),
  fiber_g: z.number().min(0).max(300).nullable().optional(),
  sessions_per_week: z.number().int().min(0).max(21).nullable().optional(),
  measurement_metric: MeasurementMetric.optional(),
  target_value: z.number().gt(0).max(500).optional(),
  unit: z.enum(['cm', 'in', 'pct']).optional(),
});

export const GoalCreateInput = GoalValuesInput.extend({
  kind: Kind,
  effective_from: z.iso.date().optional(),
  rationale: z.string().max(500).nullable().optional(),
  /** `propose` creates a proposal for review instead of activating immediately. */
  mode: z.enum(['activate', 'propose']).default('activate'),
});
export type GoalCreateInput = z.infer<typeof GoalCreateInput>;

export const GoalDecisionInput = z.object({ decision: z.enum(['approve', 'reject']), acknowledge_safety_notes: z.boolean().optional() });
export type GoalDecisionInput = z.infer<typeof GoalDecisionInput>;

interface GoalRow {
  id: string;
  kind: GoalKind;
  status: GoalDto['status'];
  effective_from: string;
  effective_to: string | null;
  target_weight_kg: string | null;
  target_rate_kg_per_week: string | null;
  energy_kcal: string | null;
  protein_g: string | null;
  carbohydrate_g: string | null;
  fat_g: string | null;
  fiber_g: string | null;
  sessions_per_week: number | null;
  target_json: Record<string, unknown>;
  rationale: string | null;
  proposed_by: GoalDto['proposed_by'];
  decided_at: Date | null;
  created_at: Date;
  supersedes_goal_id: string | null;
}

const GOAL_COLS = `id, kind, status, effective_from, effective_to, target_weight_kg, target_rate_kg_per_week, energy_kcal, protein_g, carbohydrate_g,
  fat_g, fiber_g, sessions_per_week, target_json, rationale, proposed_by, decided_at, created_at, supersedes_goal_id`;

export interface ProgressFacts {
  latestWeightKg: number | null;
  startWeightKg: (from: string) => number | null;
  sessionsThisWeek: number;
  latestMeasurement: (metric: string) => number | null;
}

export function toGoalDto(r: GoalRow, facts?: ProgressFacts): GoalDto {
  let progress: number | null = null;
  if (facts) {
    if (r.kind === 'body_weight' && r.target_weight_kg !== null && facts.latestWeightKg !== null) {
      const start = facts.startWeightKg(r.effective_from);
      const target = Number(r.target_weight_kg);
      if (start !== null && Math.abs(start - target) > 0.05) progress = round(clamp((start - facts.latestWeightKg) / (start - target), 0, 1), 3);
    } else if (r.kind === 'training_frequency' && r.sessions_per_week) {
      progress = round(clamp(facts.sessionsThisWeek / r.sessions_per_week, 0, 1), 3);
    } else if (r.kind === 'body_measurement') {
      const metric = String(r.target_json.metric ?? '');
      const target = toNum(r.target_json.target_value as number | null);
      const start = toNum(r.target_json.start_value as number | null);
      const latest = facts.latestMeasurement(metric);
      if (target !== null && start !== null && latest !== null && Math.abs(start - target) > 0.05) progress = round(clamp((start - latest) / (start - target), 0, 1), 3);
    }
  }
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    effective_from: r.effective_from,
    effective_to: r.effective_to,
    target_weight_kg: toNum(r.target_weight_kg),
    target_rate_kg_per_week: toNum(r.target_rate_kg_per_week),
    energy_kcal: toNum(r.energy_kcal),
    protein_g: toNum(r.protein_g),
    carbohydrate_g: toNum(r.carbohydrate_g),
    fat_g: toNum(r.fat_g),
    fiber_g: toNum(r.fiber_g),
    sessions_per_week: r.sessions_per_week,
    target: r.target_json ?? {},
    rationale: r.rationale,
    proposed_by: r.proposed_by,
    decided_at: r.decided_at ? r.decided_at.toISOString() : null,
    created_at: r.created_at.toISOString(),
    progress_fraction: progress,
  };
}

async function progressFacts(tx: UserTx, today: string, weekStart: number): Promise<ProgressFacts> {
  const w = await tx.query<{ local_date: string; v: string }>(
    `SELECT local_date, value_canonical AS v FROM body_measurements WHERE user_id = $1 AND metric = 'body_weight' AND status = 'active' ORDER BY measured_at`,
    [tx.userId],
  );
  const weights = w.rows.map((r) => ({ date: r.local_date, kg: Number(r.v) }));
  const s = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM workout_sessions WHERE user_id = $1 AND status = 'completed' AND local_date BETWEEN $2 AND $3`,
    [tx.userId, weekStartOf(today, weekStart), today],
  );
  const m = await tx.query<{ metric: string; v: string }>(
    `SELECT DISTINCT ON (metric) metric, value_canonical AS v FROM body_measurements WHERE user_id = $1 AND status = 'active' ORDER BY metric, measured_at DESC`,
    [tx.userId],
  );
  const latestByMetric = new Map(m.rows.map((r) => [r.metric, Number(r.v)]));
  return {
    latestWeightKg: weights.length ? weights[weights.length - 1]!.kg : null,
    startWeightKg: (from) => {
      const before = weights.filter((x) => x.date <= from);
      return (before.length ? before[before.length - 1] : weights[0])?.kg ?? null;
    },
    sessionsThisWeek: s.rows[0]?.n ?? 0,
    latestMeasurement: (metric) => latestByMetric.get(metric) ?? null,
  };
}

export function safetyNotes(g: { energy_kcal?: number | null; target_rate_kg_per_week?: number | null }, latestWeightKg: number | null): string[] {
  const notes: string[] = [];
  if (g.energy_kcal !== null && g.energy_kcal !== undefined && g.energy_kcal > ENERGY_FLOOR_KCAL && g.energy_kcal <= 1200) {
    notes.push(`${g.energy_kcal} kcal/day is a very low intake. Consider professional guidance; this is not medical advice.`);
  }
  if (g.target_rate_kg_per_week !== null && g.target_rate_kg_per_week !== undefined && latestWeightKg && g.target_rate_kg_per_week < -(latestWeightKg * 0.01)) {
    notes.push(`A loss of ${Math.abs(g.target_rate_kg_per_week)} kg/week is more than 1% of body weight per week.`);
  }
  return notes;
}

export function assertEnergyFloor(energy: number | null | undefined): void {
  if (energy !== null && energy !== undefined && Math.round(energy) <= ENERGY_FLOOR_KCAL) throw Errors.goalFloor(energy);
}

function goalApproveUrl(config: AppConfig, goalId: string): string {
  return approveUrl(config, `/goals?proposal=${goalId}`);
}

async function loadGoalRows(tx: UserTx, where: string, params: unknown[] = []): Promise<GoalRow[]> {
  const { rows } = await tx.query<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE user_id = $1 AND ${where} ORDER BY effective_from DESC, created_at DESC`, [tx.userId, ...params]);
  return rows;
}

function comparisonFor(proposal: GoalRow, current: GoalRow | undefined, tdeeKcal: number | null): Record<string, unknown> {
  const fields = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g', 'fiber_g', 'target_weight_kg', 'target_rate_kg_per_week', 'sessions_per_week'] as const;
  const cmp: Record<string, unknown> = {};
  for (const f of fields) {
    const p = toNum(proposal[f] as string | number | null);
    const c = current ? toNum(current[f] as string | number | null) : null;
    if (p !== null || c !== null) cmp[f] = { current: c, proposed: p, delta: p !== null && c !== null ? round(p - c, 2) : null };
  }
  const energy = toNum(proposal.energy_kcal);
  if (energy !== null && tdeeKcal !== null) {
    cmp.implied_weekly_rate_kg = { value: round(((energy - tdeeKcal) * 7) / 7700, 2), kind: 'estimate', basis: `TDEE estimate ${Math.round(tdeeKcal)} kcal` };
  }
  return cmp;
}

export async function getGoalOverview(tx: UserTx, config: AppConfig, now: Date, opts: { tdeeKcal?: number | null } = {}): Promise<GoalOverviewDto> {
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const facts = await progressFacts(tx, today, profile.weekStart);
  const active = await loadGoalRows(tx, `status = 'active' AND (effective_to IS NULL OR effective_to > $2)`, [today]);
  const proposals = await loadGoalRows(tx, `status = 'proposed'`);
  const history = (await loadGoalRows(tx, `status IN ('superseded','archived','rejected')`)).slice(0, 30);
  return {
    as_of: today,
    active: active.map((g) => toGoalDto(g, facts)),
    proposals: proposals.map((p) => {
      const current = active.find((a) => a.kind === p.kind && (a.target_json.metric ?? null) === (p.target_json.metric ?? null));
      return {
        ...toGoalDto(p, facts),
        approve_url: goalApproveUrl(config, p.id),
        safety_notes: safetyNotes({ energy_kcal: toNum(p.energy_kcal), target_rate_kg_per_week: toNum(p.target_rate_kg_per_week) }, facts.latestWeightKg),
        comparison: comparisonFor(p, current, opts.tdeeKcal ?? null),
      };
    }),
    history: history.map((g) => toGoalDto(g)),
  };
}

export async function activeGoals(tx: UserTx, date: string): Promise<GoalDto[]> {
  const profile = await getProfileInfo(tx);
  const facts = await progressFacts(tx, date, profile.weekStart);
  const rows = await loadGoalRows(tx, `status = 'active' AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)`, [date]);
  return rows.map((g) => toGoalDto(g, facts));
}

/** Achievement progress retains the best result reached during each goal's effective dates. */
export async function getGoalMilestones(
  tx: UserTx, today: string, weekStart: number, days: readonly { date: string; workouts: number }[],
) {
  const goals = await loadGoalRows(tx, `effective_from <= $2 AND kind <> 'nutrition_targets'
    AND (status = 'active' OR (status IN ('superseded', 'archived') AND effective_to IS NOT NULL))`, [today]);
  type Measurement = { date: string; value: number };
  const byMetric = new Map<string, Measurement[]>();
  if (goals.some((goal) => goal.kind === 'body_weight' || goal.kind === 'body_measurement')) {
    const { rows } = await tx.query<Measurement & { metric: string }>(
      `SELECT to_char(local_date, 'YYYY-MM-DD') AS date, metric, value_canonical::float8 AS value
         FROM body_measurements
        WHERE user_id = $1 AND status = 'active' AND local_date <= $2
        ORDER BY local_date, measured_at, id`, [tx.userId, today],
    );
    for (const row of rows) {
      const values = byMetric.get(row.metric) ?? [];
      values.push(row);
      byMetric.set(row.metric, values);
    }
  }

  return goals.flatMap((goal) => {
    const inPeriod = (date: string) => date >= goal.effective_from && (goal.effective_to === null || date < goal.effective_to);
    const bestMeasurement = (metric: string, start: number | null, target: number | null) => {
      if (start === null || target === null) return null;
      let best: number | null = null;
      for (const { date, value } of byMetric.get(metric) ?? []) {
        if (inPeriod(date) && (best === null || (target > start ? value > best : value < best))) best = value;
      }
      return best;
    };
    const workoutsByWeek = new Map<string, number>();
    let bestWeek = 0;
    if (goal.kind === 'training_frequency') {
      for (const { date, workouts } of days) {
        if (workouts === 0 || !inPeriod(date)) continue;
        const week = weekStartOf(date, weekStart);
        const total = (workoutsByWeek.get(week) ?? 0) + workouts;
        workoutsByWeek.set(week, total);
        bestWeek = Math.max(bestWeek, total);
      }
    }
    const weights = byMetric.get('body_weight') ?? [];
    const baseline = weights.findLast(({ date }) => date <= goal.effective_from) ?? weights.find(({ date }) => inPeriod(date));
    const progress = toGoalDto(goal, {
      latestWeightKg: bestMeasurement('body_weight', baseline?.value ?? null, toNum(goal.target_weight_kg)),
      startWeightKg: () => baseline?.value ?? null,
      sessionsThisWeek: bestWeek,
      latestMeasurement: (metric) => bestMeasurement(metric, toNum(goal.target_json.start_value as number | null), toNum(goal.target_json.target_value as number | null)),
    }).progress_fraction;
    return progress === null ? [] : [{
      id: goal.id, status: progress >= 1 ? ('achieved' as const) : ('active' as const), progress_fraction: progress,
    }];
  });
}

function validateKindPayload(kind: GoalKind, v: z.infer<typeof GoalValuesInput>): void {
  if (kind === 'body_weight' && (v.target_weight_kg === null || v.target_weight_kg === undefined)) {
    throw Errors.validation('body_weight goals need target_weight_kg', 'target_weight_kg');
  }
  if (kind === 'nutrition_targets' && [v.energy_kcal, v.protein_g, v.carbohydrate_g, v.fat_g].every((x) => x === null || x === undefined)) {
    throw Errors.validation('nutrition_targets goals need at least one of energy_kcal, protein_g, carbohydrate_g, fat_g', 'energy_kcal');
  }
  if (kind === 'training_frequency' && (v.sessions_per_week === null || v.sessions_per_week === undefined)) {
    throw Errors.validation('training_frequency goals need sessions_per_week', 'sessions_per_week');
  }
  if (kind === 'body_measurement' && (!v.measurement_metric || v.target_value === undefined || !v.unit)) {
    throw Errors.validation('body_measurement goals need measurement_metric, target_value and unit', 'measurement_metric');
  }
}

async function insertGoal(
  tx: UserTx,
  ctx: ActorContext,
  kind: GoalKind,
  values: z.infer<typeof GoalValuesInput>,
  effectiveFrom: string,
  status: 'active' | 'proposed',
  rationale: string | null,
  extra: { supersedes?: string | null; toolInvocationId?: string | null } = {},
): Promise<string> {
  const target: Record<string, unknown> = {};
  if (kind === 'body_measurement') {
    target.metric = values.measurement_metric;
    target.target_value = values.target_value;
    target.unit = values.unit;
    const latest = await tx.query<{ v: string }>(
      `SELECT value_canonical AS v FROM body_measurements WHERE user_id = $1 AND metric = $2 AND status = 'active' ORDER BY measured_at DESC LIMIT 1`,
      [tx.userId, values.measurement_metric],
    );
    if (latest.rows[0]) target.start_value = Number(latest.rows[0].v);
  }
  const proposedBy = ctx.actor === 'mcp_client' ? 'mcp_client' : ctx.actor;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO goals (user_id, kind, status, effective_from, target_weight_kg, target_rate_kg_per_week, energy_kcal, protein_g, carbohydrate_g, fat_g, fiber_g,
                        sessions_per_week, target_json, rationale, proposed_by, proposal_tool_invocation_id, supersedes_goal_id, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17, $18) RETURNING id`,
    [
      tx.userId,
      kind,
      status,
      effectiveFrom,
      values.target_weight_kg ?? null,
      values.target_rate_kg_per_week ?? null,
      values.energy_kcal === null || values.energy_kcal === undefined ? null : Math.round(values.energy_kcal),
      values.protein_g ?? null,
      values.carbohydrate_g ?? null,
      values.fat_g ?? null,
      values.fiber_g ?? null,
      values.sessions_per_week ?? null,
      JSON.stringify(target),
      rationale,
      proposedBy,
      extra.toolInvocationId ?? null,
      extra.supersedes ?? null,
      status === 'active' ? new Date() : null,
    ],
  );
  return rows[0]!.id;
}

/** Supersede the current active goal of the same kind/metric, then activate `goalId` (status already set or proposed). */
async function activate(tx: UserTx, goal: GoalRow): Promise<void> {
  const metric = (goal.target_json.metric as string | undefined) ?? '';
  const overlapping = await tx.query<{ id: string; effective_from: string }>(
    `SELECT id, effective_from FROM goals WHERE user_id = $1 AND kind = $2 AND status = 'active' AND id <> $3 AND coalesce(target_json->>'metric','') = $4
        AND (effective_to IS NULL OR effective_to > $5) FOR UPDATE`,
    [tx.userId, goal.kind, goal.id, metric, goal.effective_from],
  );
  for (const o of overlapping.rows) {
    if (o.effective_from < goal.effective_from) {
      await tx.query(`UPDATE goals SET status = 'superseded', effective_to = $3 WHERE id = $1 AND user_id = $2`, [o.id, tx.userId, goal.effective_from]);
    } else {
      await tx.query(`UPDATE goals SET status = 'superseded' WHERE id = $1 AND user_id = $2`, [o.id, tx.userId]);
    }
  }
  await tx.query(`UPDATE goals SET status = 'active', decided_at = COALESCE(decided_at, now()), supersedes_goal_id = COALESCE(supersedes_goal_id, $3) WHERE id = $1 AND user_id = $2`, [
    goal.id,
    tx.userId,
    overlapping.rows[0]?.id ?? null,
  ]);
}

export interface GoalWriteResult {
  goal: GoalDto;
  status: 'active' | 'proposed';
  approve_url: string | null;
  safety_notes: string[];
  comparison: Record<string, unknown> | null;
}

export interface GoalPreviewResult {
  action: 'propose' | 'approve' | 'reject';
  proposal_id?: string;
  kind: GoalKind;
  effective_from: string;
  rationale: string | null;
  safety_notes: string[];
  comparison: Record<string, unknown>;
}

function buildGoalPreviewRow(kind: GoalKind, values: z.infer<typeof GoalValuesInput>, effectiveFrom: string, rationale: string | null): GoalRow {
  const targetJson: Record<string, unknown> = {};
  if (kind === 'body_measurement') {
    targetJson.metric = values.measurement_metric ?? '';
    targetJson.target_value = values.target_value ?? null;
    targetJson.unit = values.unit ?? null;
  }
  const numStr = (v: number | null | undefined) => (v === null || v === undefined ? null : String(v));
  return {
    id: '00000000-0000-0000-0000-000000000000',
    kind,
    status: 'proposed',
    effective_from: effectiveFrom,
    effective_to: null,
    target_weight_kg: numStr(values.target_weight_kg),
    target_rate_kg_per_week: numStr(values.target_rate_kg_per_week),
    energy_kcal: values.energy_kcal === null || values.energy_kcal === undefined ? null : String(Math.round(values.energy_kcal)),
    protein_g: numStr(values.protein_g),
    carbohydrate_g: numStr(values.carbohydrate_g),
    fat_g: numStr(values.fat_g),
    fiber_g: numStr(values.fiber_g),
    sessions_per_week: values.sessions_per_week ?? null,
    target_json: targetJson,
    rationale,
    proposed_by: 'mcp_client',
    decided_at: null,
    created_at: new Date(),
    supersedes_goal_id: null,
  };
}

async function findActiveMatch(tx: UserTx, kind: GoalKind, metric = ''): Promise<GoalRow | undefined> {
  const rows = await loadGoalRows(tx, `status = 'active' AND kind = $2 AND coalesce(target_json->>'metric', '') = $3`, [kind, metric]);
  return rows[0];
}

/** Dry-run preview for a new or updated goal (zero DB mutation; enforces the 800 kcal hard floor). */
export async function previewGoalChange(
  tx: UserTx,
  _config: AppConfig,
  now: Date,
  input: GoalCreateInput,
  opts: { tdeeKcal?: number | null } = {},
): Promise<GoalPreviewResult> {
  assertEnergyFloor(input.energy_kcal);
  validateKindPayload(input.kind, input);
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const effectiveFrom = input.effective_from ?? (input.mode === 'propose' ? addDays(today, 1) : today);
  const facts = await progressFacts(tx, today, profile.weekStart);
  const notes = safetyNotes(input, facts.latestWeightKg);
  const metric = input.kind === 'body_measurement' ? (input.measurement_metric ?? '') : '';
  const current = await findActiveMatch(tx, input.kind, metric);
  const previewRow = buildGoalPreviewRow(input.kind, input, effectiveFrom, input.rationale ?? null);
  return {
    action: 'propose',
    kind: input.kind,
    effective_from: effectiveFrom,
    rationale: input.rationale ?? null,
    safety_notes: notes,
    comparison: comparisonFor(previewRow, current, opts.tdeeKcal ?? null),
  };
}

/** Dry-run preview for approving or rejecting an existing pending goal proposal (`status = 'proposed'`). */
export async function previewGoalDecision(
  tx: UserTx,
  _config: AppConfig,
  now: Date,
  goalId: string,
  decision: 'approve' | 'reject',
  opts: { tdeeKcal?: number | null } = {},
): Promise<GoalPreviewResult> {
  const rows = await tx.query<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE id = $1 AND user_id = $2`, [goalId, tx.userId]);
  const g = rows.rows[0];
  if (!g) throw Errors.notFound('Goal');
  if (g.status !== 'proposed') throw new AppError('STATE_MISMATCH', `Goal is ${g.status}, not proposed`, 409);
  const energyKcal = toNum(g.energy_kcal);
  if (decision === 'approve') assertEnergyFloor(energyKcal);
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const facts = await progressFacts(tx, today, profile.weekStart);
  const notes = safetyNotes({ energy_kcal: energyKcal, target_rate_kg_per_week: toNum(g.target_rate_kg_per_week) }, facts.latestWeightKg);
  const metric = (g.target_json.metric as string | undefined) ?? '';
  const current = await findActiveMatch(tx, g.kind, metric);
  return {
    action: decision,
    proposal_id: g.id,
    kind: g.kind,
    effective_from: g.effective_from,
    rationale: g.rationale,
    safety_notes: notes,
    comparison: comparisonFor(g, current, opts.tdeeKcal ?? null),
  };
}

export async function createGoal(
  tx: UserTx,
  ctx: ActorContext,
  config: AppConfig,
  now: Date,
  input: GoalCreateInput,
  opts: { toolInvocationId?: string | null; tdeeKcal?: number | null; allowConfirmedActivate?: boolean } = {},
): Promise<GoalWriteResult> {
  assertEnergyFloor(input.energy_kcal);
  validateKindPayload(input.kind, input);
  const profile = await getProfileInfo(tx);
  const today = todayFor(profile, now);
  const effectiveFrom = input.effective_from ?? (input.mode === 'propose' ? addDays(today, 1) : today);
  const facts = await progressFacts(tx, today, profile.weekStart);
  const notes = safetyNotes(input, facts.latestWeightKg);
  // Only the user (or an explicitly confirmed MCP two-call confirmation) can activate directly; unconfirmed assistant writes stay proposals.
  const mode = ctx.actor === 'user' || opts.allowConfirmedActivate ? input.mode : 'propose';
  const metric = input.kind === 'body_measurement' ? (input.measurement_metric ?? '') : '';
  const current = await findActiveMatch(tx, input.kind, metric);
  // Always insert as 'proposed' first: the active-goal exclusion constraint is checked per statement, so the current goal
  // must be superseded (in activate()) before this row turns active.
  const id = await insertGoal(tx, ctx, input.kind, input, effectiveFrom, 'proposed', input.rationale ?? null, {
    supersedes: current?.id ?? null,
    toolInvocationId: opts.toolInvocationId ?? null,
  });
  const row = (await loadGoalRows(tx, `id = $2`, [id]))[0]!;
  const comparison = comparisonFor(row, current, opts.tdeeKcal ?? null);
  if (mode === 'activate') {
    await activate(tx, row);
    await audit(tx, ctx, {
      action: 'goal.activated',
      entityType: 'goal',
      entityId: id,
      metadata: {
        kind: input.kind,
        effective_from: effectiveFrom,
        ...(opts.allowConfirmedActivate && ctx.actor !== 'user' ? { confirmed_via: 'mcp_second_call' } : {}),
      },
    });
    const fresh = (await loadGoalRows(tx, `id = $2`, [id]))[0]!;
    return { goal: toGoalDto(fresh, facts), status: 'active', approve_url: null, safety_notes: notes, comparison };
  }
  const url = goalApproveUrl(config, id);
  await insertNotification(tx, {
    category: 'proposal_pending',
    title: `Review proposed ${input.kind.replace('_', ' ')} goal`,
    body: input.rationale ?? null,
    explainWhy: 'Goal changes always need your approval in Tidemark (Tier 3).',
    action: { type: 'review_goal_proposal', goal_id: id, approve_url: url },
    relatedEntityType: 'goal',
    relatedEntityId: id,
    dedupeKey: `goal-proposal:${id}`,
  });
  await audit(tx, ctx, { action: 'goal.proposed', entityType: 'goal', entityId: id, metadata: { kind: input.kind, effective_from: effectiveFrom } });
  return { goal: toGoalDto(row, facts), status: 'proposed', approve_url: url, safety_notes: notes, comparison };
}

export async function decideGoal(
  tx: UserTx,
  ctx: ActorContext,
  goalId: string,
  input: GoalDecisionInput,
  opts: { allowConfirmedDecision?: boolean } = {},
): Promise<GoalDto> {
  if (ctx.actor !== 'user' && !opts.allowConfirmedDecision) {
    throw Errors.forbidden('Only the account owner can decide goal proposals inside Tidemark');
  }
  const rows = await tx.query<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE id = $1 AND user_id = $2 FOR UPDATE`, [goalId, tx.userId]);
  const g = rows.rows[0];
  if (!g) throw Errors.notFound('Goal');
  if (g.status !== 'proposed') throw new AppError('STATE_MISMATCH', `Goal is ${g.status}, not proposed`, 409);
  assertEnergyFloor(toNum(g.energy_kcal));
  if (input.decision === 'approve') {
    await tx.query(`UPDATE goals SET decided_at = now() WHERE id = $1 AND user_id = $2`, [goalId, tx.userId]);
    await activate(tx, g);
  } else {
    await tx.query(`UPDATE goals SET status = 'rejected', decided_at = now() WHERE id = $1 AND user_id = $2`, [goalId, tx.userId]);
  }
  await tx.query(
    `UPDATE notifications SET status = 'acted', acted_at = now(), read_at = COALESCE(read_at, now()) WHERE user_id = $1 AND related_entity_id = $2 AND status <> 'acted'`,
    [tx.userId, goalId],
  );
  await tx.query(
    `UPDATE tool_invocations SET status = $3 WHERE user_id = $1 AND id = (SELECT proposal_tool_invocation_id FROM goals WHERE id = $2) AND status = 'proposal_created'`,
    [tx.userId, goalId, input.decision === 'approve' ? 'committed' : 'rejected'],
  );
  await audit(tx, ctx, {
    action: input.decision === 'approve' ? 'goal.activated' : 'goal.rejected',
    entityType: 'goal',
    entityId: goalId,
    metadata: {
      kind: g.kind,
      ...(opts.allowConfirmedDecision && ctx.actor !== 'user' ? { confirmed_via: 'mcp_second_call' } : {}),
    },
  });
  const fresh = (await loadGoalRows(tx, `id = $2`, [goalId]))[0]!;
  return toGoalDto(fresh);
}
