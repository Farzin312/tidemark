/**
 * The 24-tool executor shared by the in-app agent (ToolDispatcherPort) and MCP (McpToolExecutorPort).
 *
 * Policy (04 §4): every call is validated with the contracts zod schema, then the effective tier decides:
 *   Tier 0/1 → execute now · Tier 2 → before/after preview + confirm token (two-call protocol on MCP, confirm card in-app)
 *   Tier 3 → Inbox proposal only (never applied without the owner's approval inside Cadence).
 * Every call is recorded in `tool_invocations`; writes are idempotent via `sync_idempotency_keys`.
 */
import {
  CONFIRMED_PREFERENCE_META,
  CustomExerciseInput,
  CustomFoodInput,
  ExerciseFields,
  ExerciseVariantInput,
  RecipeInput,
  effectiveTier,
  isConfirmedPreferenceKey,
  isMascotPreferenceKey,
  isToolName,
  PREFERENCE_BOUNDS,
  parseToolInput,
  requiredScopesFor,
  tierDisposition,
  TOOLS,
  type NutrientTotals,
  type PolicyFacts,
  type PreferenceUndoRef,
  type RiskTier,
  type ToolInput,
  type ToolName,
  type Warning,
  type WorkoutTemplateDto,
} from '@cadence/contracts';
import { identityRepo, type UserTx } from '@cadence/db';
import { webUrl } from '@cadence/mcp';
import type { ActorContext, AppDeps, InvocationInsert } from '../core';
import {
  approveUrl,
  audit,
  findInvocationByToken,
  getPreferenceValue,
  getProfileInfo,
  inputHash,
  insertInvocation,
  insertNotification,
  newConfirmToken,
  newPreviewToken,
  setInvocationStatus,
  stripUndefined,
  todayFor,
  tokenHash,
  toolInvocationInputTooLarge,
  withIdempotency,
} from '../core';
import { AppError, Errors, toAppError } from '../errors';
import { round, toNum } from '../util/num';
import { addDays, isValidTimezone, weekStartOf } from '../util/time';
import { getSettings } from './activity-settings-export';
import { coachingProfileContext, getCoachProfile } from './coach-profile';
import { getStreaks } from './streaks';
import { getGamificationSummary, MASCOT_PREFERENCE_DEFAULTS, prepareMascotPreference } from './gamification';
import { deleteCardio, deleteCardioBulk, getCardioOverview, logCardio, logCardioBulk, updateCardio, type CardioWriteResult } from './cardio';
import { aggregateTotals, loadMealEntries, sourceRefFromSnapshot } from './food-core';
import { archiveCustomFood, createCustomFood, foodDetail, listCustomFoods, listFoodAliases, recentFoods, searchFoods, updateCustomFood, upsertFoodAlias } from './foods';
import { createGoal, decideGoal, getGoalOverview, previewGoalChange, previewGoalDecision } from './goals';
import { getHydrationDay, logHydration } from './hydration';
import {
  createMealFromPrepared,
  dryRun,
  getNutritionDay,
  macroTargetsFor,
  prepareSpecs,
  preparedTotals,
  remainingMacros,
  resolveWhen,
  reviseMeal,
  undoMeal,
  type PreparedItem,
} from './nutrition';
import { getProgressOverview, loadWeighIns, logMeasurement, voidMeasurement, weightTrends, computeTdee } from './progress';
import { installProgramPreset, listProgramPresets } from './programs';
import { archiveRecipe, createRecipe, getRecipe, listRecipes, updateRecipe } from './recipes';
import {
  archiveCustomExercise, archiveTemplate, createCustomExercise, createExerciseVariant, createTemplate, deleteSets, deleteWorkoutSessions, duplicateTemplate,
  exerciseHistory, finishWorkout, getActiveProgram, getActiveWorkout, getExercise, getSession, getTemplate, getTrainingOverview, getWorkoutAdherence,
  listTemplates, listWorkoutSessions, lockWorkoutTemplates, logSets, nextPlanned, searchExercisesByQuery, startWorkout,
  sessionSummaries, TemplateInput, updateCustomExercise, updateTemplate, updateWorkoutSession, withTemplateUndo,
} from './training';

export type ToolChannel = 'agent' | 'mcp';
export type ToolMode = 'execute' | 'commit' | 'preview' | 'propose';

export interface ToolRunOptions {
  channel: ToolChannel;
  /** Granted OAuth scopes (MCP). Undefined = in-app agent (owner session; all scopes). */
  scopes?: readonly string[];
  runTainted?: boolean;
  autoExecuteTier1?: boolean;
  /** Planner-decided dispatch mode (agent channel). */
  mode?: ToolMode;
  confirmedVia?: 'auto_policy' | null;
}

export interface ToolErrorBody {
  code: string;
  message: string;
  retryable: boolean;
  retry_after_s?: number;
  details?: Record<string, unknown>;
}

export type ToolResult =
  | { ok: true; status: 'executed' | 'committed' | 'awaiting_confirmation' | 'proposal_created'; tier: RiskTier; data: Record<string, unknown>; invocationId: string | null; untrusted: boolean }
  | { ok: false; error: ToolErrorBody };

const PREVIEW_TTL_MS = 15 * 60_000;
const RETRYABLE = new Set(['RATE_LIMITED', 'SOURCE_UNAVAILABLE', 'IDEMPOTENCY_IN_PROGRESS', 'INTERNAL']);

function failure(err: unknown): { ok: false; error: ToolErrorBody } {
  const e = toAppError(err);
  return {
    ok: false,
    error: {
      code: e.code,
      message: e.message,
      retryable: RETRYABLE.has(e.code),
      ...(e.retryAfterS !== undefined ? { retry_after_s: e.retryAfterS } : {}),
      ...(e.details ? { details: e.details } : {}),
    },
  };
}

/** Arguments that define "the same request" for confirm-token matching (no tokens/keys). */
function coreArgs(input: Record<string, unknown>): Record<string, unknown> {
  const { confirm_token: _c, idempotency_key: _i, ...rest } = input;
  return stripUndefined(rest);
}

function isUntrusted(value: unknown, depth = 0): boolean {
  if (depth > 12 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => isUntrusted(v, depth + 1));
  const rec = value as Record<string, unknown>;
  if (rec.untrusted_text === true || rec.is_untrusted_text === true || rec.license === 'odbl') return true;
  return Object.values(rec).some((v) => isUntrusted(v, depth + 1));
}

function scopeAllows(opts: ToolRunOptions, scope: string): boolean {
  return opts.scopes === undefined || opts.scopes.includes(scope);
}

// ─────────────────────────────────────────── entry point

export async function runTool(deps: AppDeps, ctx: ActorContext, name: string, rawArgs: unknown, opts: ToolRunOptions): Promise<ToolResult> {
  if (!isToolName(name)) return failure(Errors.validation(`Unknown tool '${name}'`));
  const parsed = parseToolInput(name, rawArgs ?? {});
  if (!parsed.success) {
    return failure(new AppError('VALIDATION_FAILED', parsed.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; '), 422, { details: { issues: parsed.issues } }));
  }
  const input = parsed.data as Record<string, unknown>;
  const now = deps.now();
  const { allOf, anyOf } = requiredScopesFor(name, input);
  if (allOf.some((scope) => !scopeAllows(opts, scope)) || (anyOf.length > 0 && !anyOf.some((scope) => scopeAllows(opts, scope)))) {
    return failure(new AppError('INSUFFICIENT_SCOPE', 'This action requires additional scopes', 403));
  }
  try {
    if (name === 'foods_search') {
      const i = input as ToolInput<'foods_search'>;
      const res = await searchFoods(deps, ctx, { q: i.query, barcode: i.barcode, preparation_state: i.preparation_state, limit: i.limit, sources: i.sources });
      const data = {
        results: res.results.map(({ recipe_id: _r, is_owned_by_user: _o, default_portion_grams: _g, history: _h, ...hit }) => hit),
        ...(res.matches ? { matches: res.matches } : {}),
        ...(res.match_quality ? { match_quality: res.match_quality } : {}),
        ...(res.external_candidates?.length ? { external_candidates: res.external_candidates } : {}),
        ...(res.offline ? { offline: true } : {}),
        warnings: res.warnings,
      };
      const invocationId = await deps.db.withUserTransaction(ctx.userId, (tx) =>
        insertInvocation(tx, ctx, {
          toolName: name, riskTier: 0, status: 'executed', input,
          output: { count: data.results.length, match_quality: res.match_quality ?? null, external_count: res.external_candidates?.length ?? 0 },
          scopesUsed: ['nutrition:read'],
        }),
      );
      return { ok: true, status: 'executed', tier: 0, data, invocationId, untrusted: isUntrusted(data) };
    }
    return await deps.db.withUserTransaction(ctx.userId, (tx) => dispatchInTx(deps, tx, ctx, now, name, input, opts));
  } catch (err) {
    const f = failure(err);
    try {
      await deps.db.withUserTransaction(ctx.userId, (tx) =>
        insertInvocation(tx, ctx, { toolName: name, riskTier: 0, status: 'failed', input: coreArgs(input), errorCode: f.error.code }),
      );
    } catch {
      /* best effort: never mask the original error */
    }
    return f;
  }
}

async function policyFacts(tx: UserTx, ctx: ActorContext, now: Date, name: ToolName, input: Record<string, unknown>, opts: ToolRunOptions): Promise<PolicyFacts> {
  let targetSessionCompleted = false;
  let voidIsRecentOwnUndo = false;
  if (name === 'workout_log_sets' && typeof input.session_id === 'string') {
    const r = await tx.query<{ status: string }>(`SELECT status FROM workout_sessions WHERE id = $1 AND user_id = $2`, [input.session_id, tx.userId]);
    targetSessionCompleted = r.rows[0]?.status === 'completed';
  }
  if (name === 'body_metrics_log' && input.op === 'void' && typeof input.measurement_id === 'string') {
    const r = await tx.query<{ created_at: Date; source_channel: string }>(
      `SELECT created_at, source_channel FROM body_measurements WHERE id = $1 AND user_id = $2`,
      [input.measurement_id, tx.userId],
    );
    const m = r.rows[0];
    voidIsRecentOwnUndo = !!m && m.source_channel === ctx.channel && now.getTime() - m.created_at.getTime() < 15 * 60_000;
  }
  return {
    ambiguousResolution: false,
    runTainted: opts.runTainted === true,
    autoExecuteTier1: opts.channel === 'mcp' ? true : opts.autoExecuteTier1 === true,
    sameRunSelfCorrection: false,
    isDestructiveOp: false,
    targetSessionCompleted,
    voidIsRecentOwnUndo,
  };
}

async function dispatchInTx(deps: AppDeps, tx: UserTx, ctx: ActorContext, now: Date, name: ToolName, input: Record<string, unknown>, opts: ToolRunOptions): Promise<ToolResult> {
  const tool = TOOLS[name];
  const scopesUsed = requiredScopesFor(name, input).allOf;
  const facts = await policyFacts(tx, ctx, now, name, input, opts);
  const tier = effectiveTier(tool as never, input as never, { channel: opts.channel }, facts) as RiskTier;
  const core = coreArgs(input);

  // Second call of the two-call protocol: only the MCP channel may redeem a confirm_token for its own pending call.
  if (typeof input.confirm_token === 'string') {
    if (opts.channel !== 'mcp') {
      throw Errors.forbidden('confirm_token is only accepted on the MCP channel; confirm in-app via /api/v1/command/confirm');
    }
    const pending = await findInvocationByToken(tx, input.confirm_token);
    if (!pending || pending.tool_name !== name || pending.channel !== 'mcp' || pending.mcp_client_id !== (ctx.mcpClientRowId ?? null)) {
      throw new AppError('PREVIEW_EXPIRED', 'Unknown or expired confirm_token; call again without it to get a fresh preview', 410);
    }
    if (pending.status !== 'awaiting_confirmation') throw Errors.conflict('STATE_MISMATCH', `This confirmation is already ${pending.status}`);
    if (!pending.preview_expires_at || pending.preview_expires_at.getTime() < now.getTime()) {
      await setInvocationStatus(tx, pending.id, 'expired');
      throw new AppError('PREVIEW_EXPIRED', 'confirm_token expired; preview again', 410);
    }
    if (!Buffer.from(pending.input_sha256).equals(inputHash(core))) {
      throw new AppError('PREVIEW_MISMATCH', 'Arguments differ from the previewed call; resend the identical arguments with confirm_token', 409);
    }
    const out = await commitTool(deps, tx, ctx, now, name, input, opts, pending.id);
    await setInvocationStatus(tx, pending.id, 'committed', { output: out.data, confirmedVia: 'mcp_second_call', affected: out.affected });
    return { ok: true, status: 'committed', tier, data: out.data, invocationId: pending.id, untrusted: isUntrusted(out.data) };
  }

  const managementTool = name === 'training_program_manage' || name === 'foods_manage' || name === 'recipes_manage' || name === 'exercises_manage';
  const trainingMutation = name === 'workout_finish' || name === 'cardio_log';
  const disposition = trainingMutation && tier >= 2 ? tierDisposition(tier)
    : managementTool && tier === 2 && opts.mode !== 'propose' ? 'confirm' : opts.mode
    ? opts.mode === 'preview'
      ? 'confirm'
      : opts.mode === 'propose'
        ? 'proposal'
        : 'execute'
    : tierDisposition(tier);

  if (disposition === 'execute') {
    const out = await commitTool(deps, tx, ctx, now, name, input, opts, null);
    const status: InvocationInsert['status'] = tier === 0 ? 'executed' : 'committed';
    const id = await insertInvocation(tx, ctx, {
      toolName: name,
      riskTier: tier,
      status: out.invocationStatus ?? status,
      input: core,
      output: out.data,
      idempotencyKey: typeof input.idempotency_key === 'string' ? input.idempotency_key : null,
      scopesUsed,
      affected: out.affected,
      confirmedVia: tier >= 1 && opts.confirmedVia ? opts.confirmedVia : null,
      ...(out.previewToken ? { previewTokenHash: tokenHash(out.previewToken), previewExpiresAt: new Date(now.getTime() + PREVIEW_TTL_MS) } : {}),
    });
    return { ok: true, status: tier === 0 ? 'executed' : out.status ?? 'committed', tier, data: out.data, invocationId: id, untrusted: isUntrusted(out.data) };
  }

  if (disposition === 'confirm') {
    const preview = await previewTool(deps, tx, ctx, now, name, input, opts);
    const confirmToken = newConfirmToken();
    const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
    const id = await insertInvocation(tx, ctx, {
      toolName: name,
      riskTier: tier,
      status: 'awaiting_confirmation',
      input: core,
      // Preserve oversized arguments so an in-app approval can replay them.
      output: (managementTool || trainingMutation) && toolInvocationInputTooLarge(JSON.stringify(core))
        ? { ...preview, confirm_args: core }
        : preview,
      previewTokenHash: tokenHash(confirmToken),
      previewExpiresAt: expiresAt,
      scopesUsed,
    });
    const data = {
      ...preview,
      status: 'confirmation_required',
      ...(opts.channel === 'mcp' ? { confirm_token: confirmToken } : {}),
      expires_at: expiresAt.toISOString(),
      tool_invocation_id: id,
    };
    return { ok: true, status: 'awaiting_confirmation', tier, data, invocationId: id, untrusted: isUntrusted(preview) };
  }

  // Tier 3: proposal only.
  if (name === 'goals_propose_update') {
    // Insert first so the goal row links back (goals.proposal_tool_invocation_id) and an inline approve can decide it.
    const id = await insertInvocation(tx, ctx, { toolName: name, riskTier: 3, status: 'proposal_created', input: core, scopesUsed });
    const out = await commitTool(deps, tx, ctx, now, name, input, opts, id);
    await setInvocationStatus(tx, id, 'proposal_created', { output: out.data, affected: out.affected });
    return { ok: true, status: 'proposal_created', tier: 3, data: out.data, invocationId: id, untrusted: false };
  }
  const preview = await previewTool(deps, tx, ctx, now, name, input, opts).catch(() => ({}) as Record<string, unknown>);
  const id = await insertInvocation(tx, ctx, { toolName: name, riskTier: 3, status: 'proposal_created', input: core, output: preview, scopesUsed });
  const url = approveUrl(deps.config, `/activity?item=${id}`);
  await insertNotification(tx, {
    category: 'proposal_pending',
    title: proposalTitle(name, input),
    body: 'An assistant asked to make this change. Nothing happens until you approve it.',
    explainWhy: `${ctx.channel === 'mcp' ? 'A connected app' : 'The assistant'} requested a Tier-3 change; these always need your approval inside Tidemark.`,
    action: { type: 'confirm_tool', tool_invocation_id: id, tool_name: name },
    relatedEntityType: 'tool_invocation',
    relatedEntityId: id,
    dedupeKey: `tool-proposal:${id}`,
  });
  await audit(tx, ctx, { action: 'tool.proposed', entityType: 'tool_invocation', entityId: id, metadata: { tool: name } });
  return { ok: true, status: 'proposal_created', tier: 3, data: { status: 'proposal_created', proposal_id: id, approve_url: url, preview }, invocationId: id, untrusted: false };
}

export function proposalTitle(name: ToolName, input: Record<string, unknown>): string {
  switch (name) {
    case 'meals_revise':
      return 'Delete a logged meal?';
    case 'cardio_log':
      if (input.op === 'bulk_delete') return 'Delete multiple cardio activities?';
      return input.op === 'update' ? 'Update a cardio activity?' : 'Delete a cardio activity?';
    case 'body_metrics_log':
      return 'Remove a body measurement?';
    case 'goals_propose_update':
      if (input.action === 'approve') return 'Approve and activate this goal?';
      if (input.action === 'reject') return 'Decline this goal proposal?';
      return `Update your ${String(input.kind ?? 'goal').replace(/_/g, ' ')} goal?`;
    case 'preferences_manage':
      if (input.action === 'update_profile') return 'Update your profile & preferences?';
      if (input.action === 'set' && isConfirmedPreferenceKey(input.key)) return `Change your ${CONFIRMED_PREFERENCE_META[input.key].label.toLowerCase()}?`;
      return `Remember "${String(input.alias ?? '')}" as a food alias?`;
    default:
      return `Approve ${name.replace(/_/g, ' ')}?`;
  }
}

/** Inline proposal card for `CommandResultDto.proposals` (Approve / Decline via `POST /api/v1/command/confirm`). */
export interface ProposalCard {
  id: string;
  kind: string;
  approve_url: string;
  title?: string;
  summary?: string;
  comparison?: Record<string, unknown>;
  safety_notes?: string[];
  tool_invocation_id?: string;
}

const GOAL_FIELD_LABELS: Readonly<Record<string, [string, string]>> = {
  energy_kcal: ['Calories', 'kcal'],
  protein_g: ['Protein', 'g'],
  carbohydrate_g: ['Carbs', 'g'],
  fat_g: ['Fat', 'g'],
  fiber_g: ['Fiber', 'g'],
  target_weight_kg: ['Target weight', 'kg'],
  target_rate_kg_per_week: ['Weekly rate', 'kg/wk'],
  sessions_per_week: ['Sessions', '/wk'],
};

const fmtVal = (v: unknown, unit: string) => (typeof v === 'number' ? `${round(v, 2)}${unit.startsWith('/') ? '' : ' '}${unit}` : '—');

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Builds the rich proposal card from a `proposal_created` tool result. Goal proposals carry `comparison` /
 * `safety_notes` from `createGoal`; other Tier-3 tools carry the `preview` stored on the tool invocation.
 */
export function proposalCard(
  name: ToolName,
  input: Record<string, unknown>,
  data: Record<string, unknown>,
  toolInvocationId: string | null,
): ProposalCard | null {
  const id = typeof data.proposal_id === 'string' ? data.proposal_id : null;
  const approve = typeof data.approve_url === 'string' ? data.approve_url : null;
  if (!id || !approve) return null;
  const card: ProposalCard = { id, kind: name, approve_url: approve, title: proposalTitle(name, input) };
  if (toolInvocationId) card.tool_invocation_id = toolInvocationId;
  if (Array.isArray(data.safety_notes) && data.safety_notes.length) card.safety_notes = data.safety_notes.filter((n): n is string => typeof n === 'string');
  if (name === 'goals_propose_update') {
    const cmp = isRecord(data.comparison) ? data.comparison : null;
    if (cmp) card.comparison = cmp;
    const parts = Object.entries(GOAL_FIELD_LABELS).flatMap(([field, [label, unit]]) => {
      const row = cmp && isRecord(cmp[field]) ? cmp[field] : null;
      if (!row || (row.proposed === null && row.current === null)) return [];
      return [`${label} ${fmtVal(row.current, unit)} → ${fmtVal(row.proposed, unit)}`];
    });
    card.summary = parts.length ? parts.join(' · ') : `Proposed ${String(input.kind ?? 'goal').replace(/_/g, ' ')} goal`;
    return card;
  }
  const preview = isRecord(data.preview) ? data.preview : {};
  if (name === 'meals_revise' && preview.delete === true) {
    const totals = isRecord(preview.before_totals) ? preview.before_totals : {};
    const kcal = typeof totals.energy_kcal === 'number' ? `${Math.round(totals.energy_kcal)} kcal` : 'unknown kcal';
    card.summary = `Delete ${String(preview.meal_slot ?? 'meal')} on ${String(preview.logged_date ?? '?')} (${kcal})`;
    card.comparison = { before: totals, after: null };
  } else if (name === 'cardio_log' && isRecord(preview.before)) {
    const b = preview.before;
    const min = typeof b.duration_s === 'number' ? `${Math.round(b.duration_s / 60)} min` : '';
    card.summary = `${input.op === 'update' ? 'Update' : 'Delete'} ${String(b.activity_type ?? 'cardio').replace(/_/g, ' ')} on ${String(b.local_date ?? '?')}${min ? ` (${min})` : ''}`;
    card.comparison = { before: b, after: input.op === 'update' ? preview.changes ?? null : null };
  } else if (name === 'cardio_log' && Array.isArray(preview.activities)) {
    card.summary = `Delete ${preview.activities.length} cardio activities`;
    card.comparison = { before: { activities: preview.activities }, after: null };
  } else if (name === 'body_metrics_log' && typeof preview.metric === 'string') {
    card.summary = `Remove ${preview.metric.replace(/_/g, ' ')} ${String(preview.value_canonical ?? '?')} ${String(preview.canonical_unit ?? '')} on ${String(preview.local_date ?? '?')}`.replace(/\s+/g, ' ');
    card.comparison = { before: { metric: preview.metric, value: preview.value_canonical, unit: preview.canonical_unit, local_date: preview.local_date }, after: null };
  } else if (name === 'preferences_manage') {
    if (typeof preview.key === 'string') {
      card.summary = `${String(preview.label ?? preview.key)}: ${fmtVal(preview.before, String(preview.unit ?? ''))} → ${fmtVal(preview.after, String(preview.unit ?? ''))}`;
      card.comparison = { key: preview.key, before: preview.before ?? null, after: preview.after ?? null, unit: preview.unit ?? null };
    } else {
      card.summary = `Remember "${String(input.alias ?? '')}" as a food alias`;
      card.comparison = { alias: input.alias ?? null, food_id: input.food_id ?? null, default_grams: input.default_grams ?? null };
    }
  } else if (Object.keys(preview).length) {
    card.comparison = preview;
  }
  return card;
}

const PREFERENCE_DEFAULTS: Readonly<Record<string, unknown>> = { 'hydration.target_ml': 2500, ...MASCOT_PREFERENCE_DEFAULTS };
const PREFERENCE_UNDO_TTL_MS = 24 * 3600_000;

function splitPreferenceKey(key: string): [string, string] {
  const dot = key.indexOf('.');
  return [key.slice(0, dot), key.slice(dot + 1)];
}

function preferenceMeta(key: string): { label: string; unit: string | undefined } {
  if (isConfirmedPreferenceKey(key)) {
    const meta = CONFIRMED_PREFERENCE_META[key];
    return { label: meta.label, unit: meta.unit };
  }
  return { label: splitPreferenceKey(key)[1].replace(/_/g, ' '), unit: undefined };
}

function assertPreferenceValue(key: string, value: unknown): void {
  if (!isConfirmedPreferenceKey(key)) return;
  if (key === 'hydration.target_ml' || key === 'training.rest_timer_default_s') {
    const b = PREFERENCE_BOUNDS[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < b.min || value > b.max) {
      throw Errors.validation(`${key} must be a whole number of ${b.unit} between ${b.min} and ${b.max}`, 'value');
    }
    return;
  }
  const res = CONFIRMED_PREFERENCE_META[key].schema.safeParse(value);
  if (!res.success) {
    throw Errors.validation(`${key}: ${res.error.issues[0]?.message ?? 'invalid value'}`, 'value');
  }
}

/**
 * Persists an allow-listed preference (bounds re-checked server-side) and returns the committed receipt with the
 * before → after values and an app-level `preference_restore` undo ref (redeemable at `POST /api/v1/undo`).
 */
export async function applyPreferenceChange(tx: UserTx, ctx: ActorContext, now: Date, key: string, value: unknown): Promise<Record<string, unknown>> {
  assertPreferenceValue(key, value);
  if (isMascotPreferenceKey(key)) value = await prepareMascotPreference(tx, now, key, value);
  const [ns, k] = splitPreferenceKey(key);
  const stored = (await getPreferenceValue<unknown>(tx, ns, k)) ?? null;
  if (value === null || value === undefined) {
    await tx.query(`DELETE FROM preferences WHERE user_id = $1 AND namespace = $2 AND key = $3`, [tx.userId, ns, k]);
  } else {
    await tx.query(
      `INSERT INTO preferences (user_id, namespace, key, value_json, updated_by) VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (user_id, namespace, key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by`,
      [tx.userId, ns, k, JSON.stringify(value), ctx.actor],
    );
  }
  const { label, unit } = preferenceMeta(key);
  await audit(tx, ctx, {
    action: 'preference.update', entityType: 'preference', entityId: null,
    metadata: isConfirmedPreferenceKey(key) ? { key, before: stored, after: value } : { key },
  });
  const undo: PreferenceUndoRef = {
    tool: 'preference_restore',
    args: { key: key as PreferenceUndoRef['args']['key'], value: stored },
    expires_at: new Date(now.getTime() + PREFERENCE_UNDO_TTL_MS).toISOString(),
  };
  return stripUndefined({
    status: 'committed', action: 'set', preferences: { [key]: value }, key, label,
    before: stored ?? PREFERENCE_DEFAULTS[key] ?? null, after: value, unit, undo,
  });
}

const PROFILE_FIELD_LABELS: Readonly<Record<string, string>> = {
  display_name: 'Display name',
  timezone: 'Timezone',
  locale: 'Locale',
  unit_system: 'Unit system',
  body_weight_unit: 'Body weight unit',
  load_unit: 'Load unit',
  length_unit: 'Body measurement unit',
  distance_unit: 'Distance unit',
  energy_unit: 'Energy unit',
  week_start: 'Week starts on',
  day_boundary_minutes: 'Day ends at',
  birth_year: 'Birth year',
  sex_for_energy_equations: 'Sex (energy equations)',
  height_cm: 'Height (cm)',
  activity_level: 'Activity level',
  onboarding_completed_at: 'Onboarding completed',
};

interface ResolvedProfileUpdate {
  profilePatch: Record<string, unknown>;
  prefPatch: Record<string, unknown>;
  profileChanges: Record<string, { before: unknown; after: unknown }>;
  preferenceChanges: Record<string, { before: unknown; after: unknown }>;
  diff: Array<{ path: string; label: string; before: unknown; after: unknown }>;
}

async function resolveProfileUpdate(tx: UserTx, now: Date, i: ToolInput<'preferences_manage'>): Promise<ResolvedProfileUpdate> {
  const pInput = i.profile ?? {};
  const cInput = i.coach_profile ?? {};
  if (typeof pInput.timezone === 'string' && !isValidTimezone(pInput.timezone)) {
    throw Errors.validation(`Unknown IANA timezone '${pInput.timezone}'`, 'profile.timezone');
  }
  const current = await identityRepo.getProfile(tx);
  if (!current) throw Errors.unauthenticated();
  const currentFluid = (await getPreferenceValue<unknown>(tx, 'units', 'fluid_unit')) ?? null;
  const currentCoach = await getCoachProfile(tx);

  const profilePatch: Record<string, unknown> = {};
  const prefPatch: Record<string, unknown> = {};
  const profileFields = [
    'display_name', 'timezone', 'locale', 'unit_system', 'body_weight_unit', 'load_unit', 'length_unit', 'distance_unit',
    'energy_unit', 'week_start', 'day_boundary_minutes', 'birth_year', 'sex_for_energy_equations', 'height_cm', 'activity_level',
  ] as const;
  for (const field of profileFields) {
    if (pInput[field] !== undefined) profilePatch[field] = pInput[field];
  }
  if (pInput.complete_onboarding !== undefined) {
    profilePatch.onboarding_completed_at = pInput.complete_onboarding ? now : null;
  }
  // Mirror derived units when switching unit_system unless overridden in the same call.
  const nextSystem = pInput.unit_system;
  if ((nextSystem === 'metric' || nextSystem === 'imperial') && current.unit_system !== nextSystem) {
    if (profilePatch.body_weight_unit === undefined) profilePatch.body_weight_unit = nextSystem === 'imperial' ? 'lb' : 'kg';
    if (profilePatch.load_unit === undefined) profilePatch.load_unit = nextSystem === 'imperial' ? 'lb' : 'kg';
    if (profilePatch.length_unit === undefined) profilePatch.length_unit = nextSystem === 'imperial' ? 'in' : 'cm';
    if (profilePatch.distance_unit === undefined) profilePatch.distance_unit = nextSystem === 'imperial' ? 'mi' : 'km';
    if (pInput.fluid_unit === undefined) prefPatch['units.fluid_unit'] = nextSystem === 'imperial' ? 'fl oz' : 'ml';
  }
  if (pInput.fluid_unit !== undefined) prefPatch['units.fluid_unit'] = pInput.fluid_unit;

  for (const [k, v] of Object.entries(cInput)) {
    if (v !== undefined) prefPatch[`coach_profile.${k}`] = v;
  }

  const profileChanges: Record<string, { before: unknown; after: unknown }> = {};
  const preferenceChanges: Record<string, { before: unknown; after: unknown }> = {};
  const diff: Array<{ path: string; label: string; before: unknown; after: unknown }> = [];

  for (const [k, afterRaw] of Object.entries(profilePatch)) {
    const rawBefore = (current as unknown as Record<string, unknown>)[k];
    const before =
      k === 'height_cm'
        ? toNum(rawBefore as string | number | null)
        : rawBefore instanceof Date
          ? rawBefore.toISOString()
          : (rawBefore ?? null);
    const after = afterRaw instanceof Date ? afterRaw.toISOString() : (afterRaw ?? null);
    const label = PROFILE_FIELD_LABELS[k] ?? k.replace(/_/g, ' ');
    profileChanges[k] = { before, after };
    diff.push({ path: `profile.${k}`, label, before, after });
  }
  for (const [flat, afterRaw] of Object.entries(prefPatch)) {
    const before =
      flat === 'units.fluid_unit'
        ? currentFluid
        : (currentCoach[flat.slice('coach_profile.'.length) as keyof typeof currentCoach] ?? null);
    const after = afterRaw ?? null;
    const label = CONFIRMED_PREFERENCE_META[flat as keyof typeof CONFIRMED_PREFERENCE_META]?.label ?? flat;
    preferenceChanges[flat] = { before, after };
    diff.push({ path: flat, label, before, after });
  }
  return { profilePatch, prefPatch, profileChanges, preferenceChanges, diff };
}

async function applyProfileUpdate(tx: UserTx, ctx: ActorContext, now: Date, i: ToolInput<'preferences_manage'>): Promise<Record<string, unknown>> {
  const resolved = await resolveProfileUpdate(tx, now, i);
  const profileKeys = Object.keys(resolved.profilePatch);
  const updatedProfile = profileKeys.length
    ? await identityRepo.updateProfile(tx, resolved.profilePatch as Parameters<typeof identityRepo.updateProfile>[1])
    : (await identityRepo.getProfile(tx))!;
  const updatedPrefs: Record<string, unknown> = {};
  const changedPrefKeys: string[] = [];
  for (const [flat, value] of Object.entries(resolved.prefPatch)) {
    const [ns, k] = splitPreferenceKey(flat);
    if (value === null || value === undefined) {
      await tx.query(`DELETE FROM preferences WHERE user_id = $1 AND namespace = $2 AND key = $3`, [tx.userId, ns, k]);
    } else {
      await identityRepo.setPreference(tx, ns, k, value, ctx.actor);
    }
    updatedPrefs[flat] = value ?? null;
    changedPrefKeys.push(flat);
  }
  if (profileKeys.length || changedPrefKeys.length) {
    await audit(tx, ctx, {
      action: 'settings.update',
      entityType: 'profile',
      entityId: null,
      metadata: { profile_fields: profileKeys, preferences: changedPrefKeys, source: ctx.channel },
    });
  }
  return {
    status: 'committed',
    action: 'update_profile',
    profile: {
      display_name: updatedProfile.display_name,
      timezone: updatedProfile.timezone,
      locale: updatedProfile.locale,
      unit_system: updatedProfile.unit_system,
      body_weight_unit: updatedProfile.body_weight_unit,
      load_unit: updatedProfile.load_unit,
      length_unit: updatedProfile.length_unit,
      distance_unit: updatedProfile.distance_unit,
      energy_unit: updatedProfile.energy_unit,
      week_start: updatedProfile.week_start,
      day_boundary_minutes: updatedProfile.day_boundary_minutes,
      birth_year: updatedProfile.birth_year,
      sex_for_energy_equations: updatedProfile.sex_for_energy_equations,
      height_cm: toNum(updatedProfile.height_cm),
      activity_level: updatedProfile.activity_level ?? null,
      onboarding_completed_at: updatedProfile.onboarding_completed_at ? updatedProfile.onboarding_completed_at.toISOString() : null,
    },
    preferences: updatedPrefs,
    diff: resolved.diff,
  };
}

async function bestEffortTdeeKcal(tx: UserTx, now: Date): Promise<number | null> {
  try {
    const profile = await getProfileInfo(tx);
    const weighIns = await loadWeighIns(tx);
    if (!weighIns.length) return null;
    const today = todayFor(profile, now);
    const trends = weightTrends(weighIns, now, today);
    const tdee = await computeTdee(tx, profile, now, trends, weighIns);
    return tdee?.estimate_kcal ?? null;
  } catch {
    return null;
  }
}

/** Before → after diff for an allow-listed preference write (the Tier-2 confirmation card). */
async function preferencePreview(tx: UserTx, now: Date, key: string, value: unknown): Promise<Record<string, unknown>> {
  assertPreferenceValue(key, value);
  if (isMascotPreferenceKey(key)) value = await prepareMascotPreference(tx, now, key, value);
  const [ns, k] = splitPreferenceKey(key);
  const stored = await getPreferenceValue<unknown>(tx, ns, k);
  const before = stored ?? PREFERENCE_DEFAULTS[key] ?? null;
  const { label, unit } = preferenceMeta(key);
  return stripUndefined({ action: 'set', key, label, before, after: value, unit, diff: [{ path: key, label, before, after: value }] });
}

/**
 * Offline coach / UI path for a Tier-2 preference change: records an `awaiting_confirmation` tool invocation with the
 * before → after preview. The owner approves or declines it through `POST /api/v1/command/confirm`.
 */
export async function stagePreferenceConfirmation(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  key: string,
  value: unknown,
): Promise<{ tool_invocation_id: string; expires_at: string; preview: Record<string, unknown> }> {
  const parsed = parseToolInput('preferences_manage', { action: 'set', key, value, idempotency_key: 'stage_preference_validation' });
  if (!parsed.success) throw new AppError('VALIDATION_FAILED', parsed.issues.map((i) => i.message).join('; '), 422);
  const preview = await preferencePreview(tx, now, key, value);
  const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);
  const id = await insertInvocation(tx, ctx, {
    toolName: 'preferences_manage',
    riskTier: 2,
    status: 'awaiting_confirmation',
    input: { action: 'set', key, value },
    output: preview,
    previewTokenHash: tokenHash(newConfirmToken()),
    previewExpiresAt: expiresAt,
    scopesUsed: requiredScopesFor('preferences_manage', { action: 'set', key, value }).allOf,
  });
  return { tool_invocation_id: id, expires_at: expiresAt.toISOString(), preview: { ...preview, status: 'confirmation_required', tool_invocation_id: id, expires_at: expiresAt.toISOString() } };
}

/**
 * Owner decision on a pending confirmation (Tier 2) or proposal (Tier 3), from the command confirm card or the Inbox.
 * The stored arguments are re-validated and executed with the owner's context.
 */
export async function decideInvocation(
  deps: AppDeps,
  tx: UserTx,
  ctx: ActorContext,
  invocationId: string,
  decision: 'approve' | 'reject',
): Promise<{ tool_invocation_id: string; tool_name: string; status: 'committed' | 'rejected'; result: Record<string, unknown> | null }> {
  if (ctx.actor !== 'user') throw Errors.forbidden('Only the account owner can approve tool calls');
  const now = deps.now();
  const { rows } = await tx.query<{ id: string; tool_name: string; status: string; input_json: Record<string, unknown>; output_json: Record<string, unknown> | null; preview_expires_at: Date | null; risk_tier: number }>(
    `SELECT id, tool_name, status, input_json, output_json, preview_expires_at, risk_tier FROM tool_invocations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
    [invocationId, tx.userId],
  );
  const inv = rows[0];
  if (!inv) throw Errors.notFound('Pending tool call');
  if (inv.status !== 'awaiting_confirmation' && inv.status !== 'proposal_created') throw Errors.conflict('STATE_MISMATCH', `This request is already ${inv.status}`);
  if (inv.status === 'awaiting_confirmation' && inv.preview_expires_at && inv.preview_expires_at < now) {
    await setInvocationStatus(tx, inv.id, 'expired');
    throw new AppError('PREVIEW_EXPIRED', 'This confirmation expired; ask again', 410);
  }
  await tx.query(`UPDATE notifications SET status = 'acted', acted_at = coalesce(acted_at, now()), read_at = coalesce(read_at, now()) WHERE user_id = $1 AND dedupe_key = $2`, [
    tx.userId,
    `tool-proposal:${inv.id}`,
  ]);
  if (decision === 'reject') {
    if (inv.tool_name === 'goals_propose_update' && inv.status === 'proposal_created') {
      const g = await tx.query<{ id: string }>(`SELECT id FROM goals WHERE user_id = $1 AND proposal_tool_invocation_id = $2 AND status = 'proposed' LIMIT 1`, [tx.userId, inv.id]);
      if (g.rows[0]) await decideGoal(tx, ctx, g.rows[0].id, { decision: 'reject' });
    }
    await setInvocationStatus(tx, inv.id, 'rejected', { confirmedVia: 'ui' });
    await audit(tx, ctx, { action: 'tool.rejected', entityType: 'tool_invocation', entityId: inv.id, metadata: { tool: inv.tool_name } });
    return { tool_invocation_id: inv.id, tool_name: inv.tool_name, status: 'rejected', result: null };
  }
  if (!isToolName(inv.tool_name)) throw Errors.internal('Unknown stored tool');
  if (inv.tool_name === 'goals_propose_update' && inv.status === 'proposal_created') {
    // The goal row already exists as a proposal: decide it (activates/rejects) instead of proposing it again.
    const g = await tx.query<{ id: string }>(`SELECT id FROM goals WHERE user_id = $1 AND proposal_tool_invocation_id = $2 AND status = 'proposed' LIMIT 1`, [tx.userId, inv.id]);
    const goalId = g.rows[0]?.id;
    if (!goalId) throw Errors.conflict('STATE_MISMATCH', 'This goal proposal was already decided');
    const goal = await decideGoal(tx, ctx, goalId, { decision: 'approve' });
    await setInvocationStatus(tx, inv.id, 'committed', { output: { ...(inv.output_json ?? {}), goal_id: goalId, goal_status: goal.status }, confirmedVia: 'ui', affected: [{ type: 'goal', id: goalId }] });
    await audit(tx, ctx, { action: 'tool.confirmed', entityType: 'tool_invocation', entityId: inv.id, metadata: { tool: inv.tool_name } });
    return { tool_invocation_id: inv.id, tool_name: inv.tool_name, status: 'committed', result: { status: 'committed', goal_id: goalId, goal } };
  }
  const storedArgs = inv.input_json.truncated === true
    ? inv.output_json?.confirm_args as Record<string, unknown> | undefined
    : inv.input_json;
  const reparsed = parseToolInput(inv.tool_name, { ...storedArgs, ...(TOOLS[inv.tool_name].isWrite ? { idempotency_key: `confirm-${inv.id.replace(/-/g, '')}` } : {}) });
  if (!reparsed.success) throw Errors.validation(`Stored arguments are no longer valid: ${reparsed.issues[0]?.message ?? ''}`);
  const out = await commitTool(deps, tx, ctx, now, inv.tool_name, reparsed.data as Record<string, unknown>, { channel: 'agent' }, inv.id);
  await setInvocationStatus(tx, inv.id, 'committed', { output: out.data, confirmedVia: 'ui', affected: out.affected });
  await audit(tx, ctx, { action: 'tool.confirmed', entityType: 'tool_invocation', entityId: inv.id, metadata: { tool: inv.tool_name } });
  return { tool_invocation_id: inv.id, tool_name: inv.tool_name, status: 'committed', result: out.data };
}

// ─────────────────────────────────────────── per-tool commit / preview

interface CommitOut {
  data: Record<string, unknown>;
  affected?: unknown[];
  status?: 'committed' | 'proposal_created';
  invocationStatus?: InvocationInsert['status'];
  previewToken?: string;
}

function cardioReceipt(activity: CardioWriteResult['activity']) {
  const { id, local_date, duration_s, distance_m, avg_pace_s_per_km, energy_kcal_estimate } = activity;
  return { cardio_activity_id: id, local_date, duration_s, distance_m, avg_pace_s_per_km, energy_kcal_estimate };
}

function totalsOf(items: readonly PreparedItem[]): NutrientTotals {
  return aggregateTotals(items.map((i) => ({ values: i.macros, estimated: i.snapshot.estimated_core_codes ?? [] })));
}

async function applyProgramMutation(tx: UserTx, ctx: ActorContext, now: Date, i: ToolInput<'training_program_manage'>) {
  const templateId = i.template_id!;
  switch (i.action) {
    case 'install_preset':
      return installProgramPreset(tx, ctx, now, i.preset_id!, { name: i.name, activate: i.activate });
    case 'create': {
      const days = i.days!;
      return createTemplate(tx, ctx, now, TemplateInput.parse({
        name: i.name, description: i.description, days, schedule_mode: i.schedule_mode,
        cycle_span_days: i.cycle_span_days ?? (i.schedule_mode === 'weekly_fixed' ? 7 : Math.max(7, days.length, ...days.map((d) => (d.day_offset ?? -1) + 1))),
        drift_policy: i.drift_policy, catch_up_window_days: i.catch_up_window_days, activate: i.activate,
      }));
    }
    case 'duplicate':
      return duplicateTemplate(tx, ctx, now, templateId, { name: i.name, activate: i.activate });
    case 'update':
      return updateTemplate(tx, ctx, templateId, {
        name: i.name, description: i.description, schedule_mode: i.schedule_mode, cycle_span_days: i.cycle_span_days,
        drift_policy: i.drift_policy, catch_up_window_days: i.catch_up_window_days, is_active: i.activate,
        days: i.days, advance: i.advance_direction, set_next_cycle_position: i.set_next_cycle_position,
      }, now);
    case 'activate':
      return updateTemplate(tx, ctx, templateId, { is_active: true }, now);
    case 'advance':
      return updateTemplate(tx, ctx, templateId, {
        advance: i.advance_direction ?? (i.set_next_cycle_position === undefined ? 'next' : undefined),
        set_next_cycle_position: i.set_next_cycle_position,
      }, now);
    case 'defer':
      // Same service path as the web "Defer" action: shifts the schedule anchor, keeps the cycle order.
      return updateTemplate(tx, ctx, templateId, {
        defer: i.anchor_date !== undefined ? { anchor_date: i.anchor_date } : { defer_days: i.defer_days! },
      }, now);
    case 'archive':
      await archiveTemplate(tx, ctx, templateId);
      return null;
    default:
      throw Errors.internal('Expected a workout program mutation');
  }
}

function programPreview(template: WorkoutTemplateDto, archived: boolean) {
  const { id: _id, anchor_date: _anchor, days, ...summary } = template;
  return {
    ...summary, archived, is_active: !archived && template.is_active,
    days: days.map(({ id: _dayId, planned_exercises, ...day }) => ({
      ...day,
      planned_exercises: planned_exercises.map(({ exercise_id: _exerciseId, exercise_slug: _slug, ...plan }) => plan),
    })),
  };
}

/** Planned exercises kept as typed because no catalogue entry/variant matched (with their close-match candidates). */
function unresolvedPlanExercises(template: WorkoutTemplateDto) {
  return template.days.flatMap((day) => day.planned_exercises
    .filter((p) => p.resolution_status === 'unresolved')
    .map((p) => ({
      day_name: day.name,
      exercise_name: p.exercise_name ?? '',
      variant_name: p.variant_name ?? null,
      reason: p.resolution_issue?.reason ?? null,
      candidates: (p.resolution_issue?.candidates ?? []) as Record<string, unknown>[],
    })));
}

async function previewTool(deps: AppDeps, tx: UserTx, ctx: ActorContext, now: Date, name: ToolName, input: Record<string, unknown>, opts: ToolRunOptions): Promise<Record<string, unknown>> {
  switch (name) {
    case 'training_program_manage': {
      const i = input as ToolInput<'training_program_manage'>;
      await lockWorkoutTemplates(tx);
      const before = i.action !== 'create' && i.action !== 'install_preset' && i.template_id ? await getTemplate(tx, i.template_id) : null;
      const activeBefore = await getActiveProgram(tx);
      const { after, activeAfter } = await dryRun(tx, async () => {
        const after = await applyProgramMutation(tx, ctx, now, i);
        return { after, activeAfter: await getActiveProgram(tx) };
      });
      const activeChanged = activeBefore?.id !== activeAfter?.id;
      const activeDiff = (active: WorkoutTemplateDto | null) => activeChanged ? { active_program: active?.name ?? null } : {};
      return {
        action: i.action,
        ...(before ? { template_id: before.id } : {}),
        diff: {
          before: before ? { ...programPreview(before, false), ...activeDiff(activeBefore) } : activeChanged ? activeDiff(activeBefore) : null,
          after: { ...programPreview(after ?? before!, after === null), ...activeDiff(activeAfter) },
        },
      };
    }
    case 'foods_manage': {
      const i = input as ToolInput<'foods_manage'>;
      const before = i.food_id ? await foodDetail(tx, i.food_id) : null;
      const { data } = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
      return { action: i.action, diff: { before, after: data.food ?? { food_id: i.food_id, archived: data.archived } } };
    }
    case 'recipes_manage': {
      const i = input as ToolInput<'recipes_manage'>;
      const before = i.recipe_id ? await getRecipe(tx, i.recipe_id) : null;
      const { data } = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
      return { action: i.action, diff: { before, after: data.recipe ?? { recipe_id: i.recipe_id, archived: data.archived } } };
    }
    case 'exercises_manage': {
      const i = input as ToolInput<'exercises_manage'>;
      const before = i.exercise_id ? await getExercise(tx, i.exercise_id) : null;
      const { data } = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
      return { action: i.action, diff: { before, after: data.exercise ?? data.variant ?? { exercise_id: i.exercise_id, archived: data.archived } } };
    }
    case 'meals_revise': {
      const i = input as ToolInput<'meals_revise'>;
      if (i.changes.some((c) => c.op === 'delete_entry')) {
        const [e] = await loadMealEntries(tx, { ids: [i.meal_entry_id] });
        if (!e) throw Errors.notFound('Meal entry');
        return { meal_entry_id: i.meal_entry_id, delete: true, before_totals: e.totals, meal_slot: e.meal_slot, logged_date: e.logged_date };
      }
      const r = await dryRun(tx, () => reviseMeal(tx, ctx, now, i.meal_entry_id, { expected_revision: i.expected_revision, reason: i.reason, changes: i.changes }));
      return { meal_entry_id: i.meal_entry_id, diff: r.diff, before_totals: r.before_totals, after_totals: r.after_totals };
    }
    case 'body_metrics_log': {
      const i = input as ToolInput<'body_metrics_log'>;
      const r = await tx.query<{ metric: string; value_canonical: string; canonical_unit: string; local_date: string }>(
        `SELECT metric, value_canonical, canonical_unit, to_char(local_date, 'YYYY-MM-DD') AS local_date FROM body_measurements WHERE id = $1 AND user_id = $2 AND status = 'active'`,
        [i.measurement_id, tx.userId],
      );
      const m = r.rows[0];
      if (!m) throw Errors.notFound('Measurement');
      return { measurement_id: i.measurement_id, metric: m.metric, value_canonical: toNum(m.value_canonical), canonical_unit: m.canonical_unit, local_date: m.local_date, op: 'void' };
    }
    case 'goals_propose_update': {
      const i = input as ToolInput<'goals_propose_update'>;
      const tdeeKcal = await bestEffortTdeeKcal(tx, now);
      if (i.action === 'approve' || i.action === 'reject') {
        const p = await previewGoalDecision(tx, deps.config, now, i.proposal_id!, i.action, { tdeeKcal });
        return stripUndefined({ ...p });
      }
      const p = await previewGoalChange(tx, deps.config, now, { kind: i.kind!, effective_from: i.effective_from, rationale: i.rationale, mode: 'activate', ...i.changes! }, { tdeeKcal });
      return stripUndefined({ ...p });
    }
    case 'preferences_manage': {
      const i = input as ToolInput<'preferences_manage'>;
      if (i.action === 'set' && i.key) return preferencePreview(tx, now, i.key, i.value);
      if (i.action === 'update_profile') {
        const r = await resolveProfileUpdate(tx, now, i);
        return { action: 'update_profile', diff: r.diff, profile_changes: r.profileChanges, preference_changes: r.preferenceChanges };
      }
      if (i.action === 'propose_alias') {
        const food = await tx.query<{ name: string }>(
          `SELECT name FROM foods WHERE id = $1 AND (user_id IS NULL OR user_id = $2) AND archived_at IS NULL`,
          [i.food_id, tx.userId],
        );
        if (!food.rows[0]) throw Errors.notFound('Food');
        return {
          action: 'propose_alias',
          alias: i.alias!,
          food_id: i.food_id!,
          food_name: food.rows[0].name,
          default_grams: i.default_grams ?? null,
          default_preparation_state: i.default_preparation_state ?? null,
        };
      }
      const out = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
      if (i.action === 'log_hydration') return { action: i.action, hydration: out.data.hydration };
      return { preview: out.data };
    }
    case 'cardio_log': {
      const i = input as ToolInput<'cardio_log'>;
      if (i.op === 'log' || i.op === 'bulk_log') {
        const out = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
        return { preview: out.data };
      }
      const ids = i.op === 'bulk_delete' ? i.cardio_activity_ids! : [i.cardio_activity_id!];
      const r = await tx.query<{ activity_type: string; duration_s: number; local_date: string; distance_m: string | null }>(
        `SELECT id, activity_type, duration_s, local_date, distance_m FROM cardio_activities
          WHERE id = ANY($1::uuid[]) AND user_id = $2 AND status = 'active' ORDER BY started_at DESC`,
        [ids, tx.userId],
      );
      const activities = r.rows.map((row) => ({ ...row, distance_m: toNum(row.distance_m) }));
      if (!activities.length) throw Errors.notFound('Cardio activity');
      if (i.op === 'bulk_delete') return { activities };
      const changes = i.op === 'update' ? stripUndefined({
        activity_type: i.activity_type, started_at: i.started_at, duration_s: i.duration_s, distance: i.distance,
        avg_heart_rate: i.avg_heart_rate, max_heart_rate: i.max_heart_rate, rpe: i.rpe, notes: i.notes,
      }) : {};
      if (i.op === 'update') await dryRun(tx, () => updateCardio(tx, ctx, now, i.cardio_activity_id!, changes));
      return { cardio_activity_id: i.cardio_activity_id, op: i.op, before: activities[0], changes };
    }
    case 'workout_finish': {
      const i = input as ToolInput<'workout_finish'>;
      if (i.action === 'delete') {
        const sessions = await sessionSummaries(tx, 'w.id = ANY($2::uuid[])', [i.session_ids ?? [i.session_id!]], 30);
        if (!sessions.length) throw Errors.notFound('Workout session');
        return { preview: { action: 'delete', sessions } };
      }
      const out = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
      return { preview: out.data };
    }
    default: {
      // Generic preview: run the commit inside a savepoint and roll it back.
      const out = await dryRun(tx, () => commitTool(deps, tx, ctx, now, name, input, opts, null));
      return { preview: out.data };
    }
  }
}

async function commitTool(
  deps: AppDeps,
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  name: ToolName,
  input: Record<string, unknown>,
  opts: ToolRunOptions,
  invocationId: string | null,
): Promise<CommitOut> {
  const idem = typeof input.idempotency_key === 'string' ? input.idempotency_key : undefined;
  const once = <T>(fn: () => Promise<T>) => withIdempotency(tx, ctx, idem, `tool:${name}`, coreArgs(input), fn);
  switch (name) {
    case 'foods_search':
      throw Errors.internal('foods_search runs outside the transaction');

    case 'foods_manage': {
      const { action, food_id, limit, idempotency_key: _key, confirm_token: _token, ...fields } = input as ToolInput<'foods_manage'>;
      if (action === 'recent' || action === 'list_custom') {
        const result = action === 'recent' ? await recentFoods(tx, limit) : await listCustomFoods(tx, limit);
        return { data: { action, ...result } };
      }
      return once(async () => {
        const food = action === 'create' ? await createCustomFood(tx, ctx, CustomFoodInput.parse(fields))
          : action === 'update' ? await updateCustomFood(tx, ctx, food_id!, fields)
          : await archiveCustomFood(tx, ctx, food_id!);
        return {
          data: { action, status: 'committed', food_id: food.id, ...('archived' in food ? { archived: true } : { food }) },
          affected: [{ type: 'food', id: food.id }],
        };
      });
    }

    case 'recipes_manage': {
      const { action, recipe_id, expected_version, idempotency_key: _key, confirm_token: _token, ...fields } = input as ToolInput<'recipes_manage'>;
      if (action === 'list') return { data: { action, recipes: await listRecipes(tx) } };
      if (action === 'get') return { data: { action, recipe: await getRecipe(tx, recipe_id!) } };
      return once(async () => {
        const recipe = action === 'create' ? await createRecipe(tx, ctx, RecipeInput.parse(fields))
          : action === 'update' ? await updateRecipe(tx, ctx, recipe_id!, { ...fields, expected_version })
          : await archiveRecipe(tx, ctx, recipe_id!);
        return {
          data: { action, status: 'committed', recipe_id: recipe.id, ...('archived' in recipe ? { archived: true } : { recipe }) },
          affected: [{ type: 'recipe', id: recipe.id }],
        };
      });
    }

    case 'exercises_manage': {
      const { action, exercise_id, idempotency_key: _key, confirm_token: _token, ...fields } = input as ToolInput<'exercises_manage'>;
      if (action === 'get') return { data: { action, exercise: await getExercise(tx, exercise_id!) } };
      return once(async () => {
        if (action === 'archive') {
          const result = await archiveCustomExercise(tx, ctx, exercise_id!);
          return { data: { action, status: 'committed', ...result }, affected: [{ type: 'exercise', id: exercise_id }] };
        }
        if (action === 'add_variant') {
          const { variant } = await createExerciseVariant(tx, ctx, exercise_id!, ExerciseVariantInput.strip().parse(fields));
          return { data: { action, status: 'committed', exercise_id, variant }, affected: [{ type: 'exercise_variant', id: variant.id }] };
        }
        const patch = ExerciseFields.partial().strip().parse(fields);
        const exercise = action === 'create'
          ? await getExercise(tx, (await createCustomExercise(tx, ctx, CustomExerciseInput.parse(patch))).exercise.id)
          : await updateCustomExercise(tx, ctx, exercise_id!, patch);
        return {
          data: { action, status: 'committed', exercise_id: exercise.id, exercise },
          affected: [{ type: 'exercise', id: exercise.id }],
        };
      });
    }

    case 'workouts_query': {
      const i = input as ToolInput<'workouts_query'>;
      const { action } = i;
      if (action === 'list') return { data: { action, sessions: await listWorkoutSessions(tx, i) } };
      if (action === 'weekly_volume') {
        const { weekly_total_sets, weekly_total_volume_kg, sessions_last_7d, muscle_volume_7d, cardio_last_7d } = await getTrainingOverview(tx, now);
        return { data: { action, weekly_total_sets, weekly_total_volume_kg, sessions_last_7d, muscles: muscle_volume_7d, cardio_last_7d } };
      }
      if (action === 'get') {
        const session = await getSession(tx, i.session_id!);
        return { data: { action, session, adherence: await getWorkoutAdherence(tx, session.id), web_url: webUrl(deps.config.publicUrl, 'training') } };
      }
      if (action === 'active') {
        const session = await getActiveWorkout(tx);
        return { data: { action, session, ...(session ? { adherence: await getWorkoutAdherence(tx, session.id) } : {}), web_url: webUrl(deps.config.publicUrl, 'training') } };
      }
      return { data: { action, ...await exerciseHistory(tx, i) } };
    }

    case 'training_program_manage': {
      const i = input as ToolInput<'training_program_manage'>;
      if (i.action === 'get') return { data: { action: i.action, template: await getTemplate(tx, i.template_id!) } };
      if (i.action === 'list') {
        const templates = await listTemplates(tx);
        return { data: {
          action: i.action, active_id: templates.find((t) => t.is_active)?.id ?? null, templates,
          ...(i.include_presets ? { presets: listProgramPresets() } : {}),
        } };
      }
      // The same-user lock also orders concurrent calls using the same idempotency key.
      await lockWorkoutTemplates(tx);
      return withIdempotency(tx, ctx, idem ?? invocationId ?? undefined, `tool:${name}`, coreArgs(input), async () => {
        const change = () => applyProgramMutation(tx, ctx, now, i);
        const reversible = i.action === 'archive' || i.action === 'activate' || i.action === 'advance' || i.action === 'defer';
        const { result, undo } = reversible
          ? await withTemplateUndo(tx, ctx, now, i.template_id!, change)
          : { result: await change(), undo: undefined };
        const templateId = result?.id ?? i.template_id!;
        // Read back exactly what was persisted (resolution status, flexibility fields, cursor and anchor).
        const persisted = result ? await getTemplate(tx, templateId) : null;
        const unresolved = persisted ? unresolvedPlanExercises(persisted) : [];
        return {
          data: {
            status: 'committed', action: i.action, template_id: templateId,
            ...(persisted ? { template: persisted } : { archived: true }),
            ...(unresolved.length ? { unresolved_exercises: unresolved } : {}),
            ...(undo ? { undo } : {}),
            web_url: webUrl(deps.config.publicUrl, 'training'),
          },
          affected: [{ type: 'workout_template', id: templateId }],
        };
      });
    }

    case 'food_inspect': {
      const i = input as ToolInput<'food_inspect'>;
      const d = await foodDetail(tx, i.food_id);
      const per100: Record<string, number | null> = {};
      for (const n of d.core) per100[n.code] = n.state === 'unknown' ? null : n.amount;
      const micros: Record<string, { amount: number | null; unit: string; state: 'known' | 'estimated' | 'unknown' }> = {};
      for (const n of d.micronutrients) micros[n.code] = { amount: n.amount, unit: n.unit, state: n.state };
      return {
        data: stripUndefined({
          food_id: d.id,
          name: d.name,
          brand: d.brand,
          preparation_state: d.preparation_state,
          basis: d.basis,
          density_g_per_ml: d.density_g_per_ml,
          per_100g: per100,
          micronutrients: i.include_micronutrients ? micros : undefined,
          completeness: { core_pct: d.completeness.core_pct, missing: d.completeness.missing },
          energy_check: d.energy_check,
          portions: d.portions.map((p) => ({ portion_id: p.id, label: p.label, unit_key: p.unit_key, gram_weight: p.gram_weight, preparation_state: d.preparation_state })),
          current_source: d.current_source,
          lineage: i.include_lineage ? d.lineage : undefined,
          untrusted_fields: d.untrusted_fields.length ? d.untrusted_fields : undefined,
        }),
      };
    }

    case 'meals_preview_log': {
      const i = input as ToolInput<'meals_preview_log'>;
      const prepared = await prepareSpecs(tx, i.items);
      const profile = await getProfileInfo(tx);
      const when = await resolveWhen(tx, profile, now, { logged_date: i.logged_date, logged_at: i.logged_at, meal_slot: i.meal_slot });
      const byIndex = new Map(prepared.unresolved.map((u) => [u.item_index, u]));
      let p = 0;
      const items = i.items.map((_, idx) => {
        const u = byIndex.get(idx);
        if (u) {
          return {
            item_index: idx,
            resolution: u.reason,
            match_quality: u.match_quality,
            missing_brand_or_product: u.missing_brand_or_product,
            ...(u.substitute_reason ? { substitute_reason: u.substitute_reason } : {}),
            candidates: u.candidates.slice(0, 5).map((c) => ({
              food_id: c.food_id, name: c.name, preparation_state: c.preparation_state,
              ...(c.match_quality ? { match_quality: c.match_quality, missing_brand_or_product: c.missing_brand_or_product ?? false } : {}),
              ...(c.substitute_reason ? { substitute_reason: c.substitute_reason } : {}),
            })),
          };
        }
        const it = prepared.items[p++]!;
        const source = sourceRefFromSnapshot(it.snapshot);
        return {
          item_index: idx,
          resolution: 'resolved' as const,
          food_id: it.foodId,
          food_name: it.foodName,
          preparation_state: it.preparationState,
          grams: it.grams,
          quantity_original: it.quantity,
          unit_original: it.unit,
          method: it.method,
          confidence: it.confidence ?? 1,
          assumptions: it.assumptions,
          nutrients: totalsOf([it]),
          ...(source ? { source } : {}),
          ...(it.matchQuality ? { match_quality: it.matchQuality, missing_brand_or_product: it.missingBrandOrProduct ?? false } : {}),
          ...(it.substituteReason ? { substitute_reason: it.substituteReason } : {}),
        };
      });
      const warnings: Warning[] = [];
      const assumptions = prepared.items.flatMap((x) => x.assumptions);
      if (assumptions.length) warnings.push({ code: 'ASSUMPTION_APPLIED', message: assumptions.join('; ') });
      const ambiguous = prepared.unresolved.length > 0;
      if (ambiguous) {
        warnings.push({
          code: 'NUTRIENT_DATA_INCOMPLETE',
          message: `${prepared.unresolved.length} item(s) are ambiguous or unresolved; totals cover resolved items only and are lower bounds.`,
        });
      }
      const lowConfidence = prepared.items.some((x) => x.confidence !== null && x.confidence < 0.75);
      const previewToken = newPreviewToken();
      return {
        previewToken,
        data: {
          status: ambiguous ? 'needs_disambiguation' : 'ready',
          preview_token: previewToken,
          expires_at: new Date(now.getTime() + PREVIEW_TTL_MS).toISOString(),
          logged_date: when.loggedDate,
          meal_slot: when.slot,
          items,
          // Unresolved items count as unknown contributions: never a `complete` total for a partial meal.
          totals: preparedTotals(prepared.items, prepared.unresolved.length),
          ...(ambiguous ? { unresolved_count: prepared.unresolved.length } : {}),
          commit_tier: ambiguous || lowConfidence ? 2 : 1,
          web_url: webUrl(deps.config.publicUrl, 'nutrition', { date: when.loggedDate }),
          warnings,
        },
        invocationStatus: 'previewed',
      };
    }

    case 'meals_commit_log': {
      const i = input as ToolInput<'meals_commit_log'>;
      return once(async () => {
        const pv = await findInvocationByToken(tx, i.preview_token);
        if (!pv || pv.tool_name !== 'meals_preview_log') throw new AppError('PREVIEW_EXPIRED', 'Unknown preview_token; call meals_preview_log again', 410);
        if (pv.status !== 'previewed') throw Errors.conflict('STATE_MISMATCH', `This preview was already ${pv.status}`);
        if (!pv.preview_expires_at || pv.preview_expires_at < now) throw new AppError('PREVIEW_EXPIRED', 'Preview expired; call meals_preview_log again', 410);
        const stored = pv.input_json as ToolInput<'meals_preview_log'>;
        const previewOut = (pv.output_json ?? {}) as { items?: { item_index: number; candidates?: { food_id: string }[] }[] };
        const picks = new Map((i.resolutions ?? []).map((r) => [r.item_index, r.food_id]));
        for (const [idx, foodId] of picks) {
          const cands = previewOut.items?.find((x) => x.item_index === idx)?.candidates ?? [];
          if (!cands.some((c) => c.food_id === foodId)) throw Errors.validation(`Resolution for item ${idx} must be one of the preview's candidates`, 'resolutions');
        }
        const specs = stored.items.map((it, idx) => {
          const pick = picks.get(idx);
          return pick
            ? { food_id: pick, quantity: it.quantity, unit: it.unit, preparation_state: it.preparation_state }
            : it;
        });
        const prepared = await prepareSpecs(tx, specs);
        if (prepared.unresolved.length) {
          throw new AppError('AMBIGUOUS_INPUT', 'Some items still need a choice; pass resolutions for them', 422, { details: { unresolved: prepared.unresolved } });
        }
        const profile = await getProfileInfo(tx);
        const when = await resolveWhen(tx, profile, now, { logged_date: stored.logged_date, logged_at: stored.logged_at, meal_slot: stored.meal_slot });
        const r = await createMealFromPrepared(tx, ctx, profile, now, when, prepared.items, { title: stored.title, idempotencyKey: i.idempotency_key, toolInvocationId: invocationId });
        const dayTargets = await macroTargetsFor(tx, r.entry.logged_date);
        await setInvocationStatus(tx, pv.id, 'committed');
        return {
          data: {
            status: 'committed',
            meal_entry_id: r.entry.id,
            revision_number: 1,
            logged_date: r.entry.logged_date,
            meal_slot: r.entry.meal_slot,
            items: r.entry.items.map((it) => ({ item_id: it.id, food_id: it.food_id ?? '', food_name: it.food_name, grams: it.grams, nutrients: it.nutrients })),
            totals: r.entry.totals,
            day_totals: r.day_totals,
            day_targets: dayTargets,
            day_remaining: remainingMacros(r.day_totals, dayTargets),
            undo: r.undo,
            web_url: webUrl(deps.config.publicUrl, 'nutrition', { date: r.entry.logged_date }),
          },
          affected: [{ type: 'meal_entry', id: r.entry.id, revision: 1 }],
        };
      });
    }

    case 'meals_revise': {
      const i = input as ToolInput<'meals_revise'>;
      return once(async () => {
        const r = await reviseMeal(tx, ctx, now, i.meal_entry_id, { expected_revision: i.expected_revision, reason: i.reason, changes: i.changes, idempotency_key: i.idempotency_key }, { toolInvocationId: invocationId });
        return {
          data: stripUndefined({ status: 'committed', meal_entry_id: i.meal_entry_id, revision_number: r.revision_number, diff: r.diff, before_totals: r.before_totals, after_totals: r.after_totals, undo: r.undo }),
          affected: [{ type: 'meal_entry', id: i.meal_entry_id, revision: r.revision_number }],
        };
      });
    }

    case 'meals_undo': {
      const i = input as ToolInput<'meals_undo'>;
      return once(async () => {
        const r = await undoMeal(tx, ctx, now, i.meal_entry_id, i.revision_number, { idempotencyKey: i.idempotency_key, toolInvocationId: invocationId });
        return {
          data: { status: 'committed', meal_entry_id: i.meal_entry_id, revision_number: r.revision_number, undid_revision: r.undid_revision, entry_status: r.entry_status, totals: r.entry.totals, redo: r.redo },
          affected: [{ type: 'meal_entry', id: i.meal_entry_id, revision: r.revision_number }],
        };
      });
    }

    case 'meals_query': {
      const i = input as ToolInput<'meals_query'>;
      const profile = await getProfileInfo(tx);
      const today = todayFor(profile, now);
      const to = i.date_to ?? i.date_from ?? today;
      const from = i.date_from ?? to;
      if (from > to) throw Errors.validation('date_from must be on or before date_to', 'date_from');
      if ((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000 > 92) throw Errors.validation('Range is limited to 93 days', 'date_to');
      const entries = await loadMealEntries(tx, { from, to, ...(i.meal_entry_id ? { ids: [i.meal_entry_id] } : {}), includeDeleted: i.include_deleted, ...(i.meal_slot ? { slot: i.meal_slot } : {}) });
      const dates = [...new Set(entries.map((e) => e.logged_date))].sort();
      if (!i.meal_entry_id && from === to && !dates.includes(from)) dates.push(from);
      const days = [];
      for (const d of dates) {
        const day = await getNutritionDay(tx, d);
        const dayEntries = entries.filter((e) => e.logged_date === d);
        const revisions = i.include_revisions
          ? await tx.query<{ meal_entry_id: string; revision_number: number; operation: string; reason: string | null; created_at: Date }>(
              `SELECT meal_entry_id, revision_number, operation, reason, created_at FROM meal_entry_revisions WHERE user_id = $1 AND meal_entry_id = ANY($2::uuid[]) ORDER BY meal_entry_id, revision_number`,
              [tx.userId, dayEntries.map((e) => e.id)],
            )
          : null;
        days.push({
          logged_date: d,
          totals: day.totals,
          targets: day.targets,
          logging_completeness: day.logging_completeness,
          diary_coverage: day.diary_coverage,
          entries: dayEntries.map((e) =>
            stripUndefined({
              meal_entry_id: e.id,
              meal_slot: e.meal_slot,
              logged_at: e.logged_at,
              status: e.status,
              revision_number: e.revision_number,
              source_channel: e.source_channel,
              title: e.title,
              totals: e.totals,
              items: i.include_items ? e.items : undefined,
              revisions: revisions ? revisions.rows.filter((r) => r.meal_entry_id === e.id).map((r) => ({ ...r, created_at: r.created_at.toISOString() })) : undefined,
            }),
          ),
        });
      }
      return { data: { days } };
    }

    case 'body_metrics_log': {
      const i = input as ToolInput<'body_metrics_log'>;
      return once(async () => {
        if (i.op === 'void') {
          const r = await voidMeasurement(tx, ctx, i.measurement_id!, i.reason ?? 'voided');
          return { data: { status: 'committed', measurement_id: r.measurement_id }, affected: [{ type: 'body_measurement', id: r.measurement_id }] };
        }
        const r = await logMeasurement(tx, ctx, now, { metric: i.metric!, value: i.value!, unit: i.unit!, measured_at: i.measured_at, side: i.side, context: i.context });
        return {
          data: { status: 'committed', measurement_id: r.measurement_id, metric: r.metric, value_canonical: r.value_canonical, canonical_unit: r.canonical_unit, local_date: r.local_date, plausibility: r.plausibility, undo: r.undo },
          affected: [{ type: 'body_measurement', id: r.measurement_id }],
        };
      });
    }

    case 'body_metrics_trends': {
      const i = input as ToolInput<'body_metrics_trends'>;
      const profile = await getProfileInfo(tx);
      const today = todayFor(profile, now);
      const to = i.date_to ?? today;
      const from = i.date_from ?? addDays(to, -29);
      const lb = i.unit === 'lb';
      const conv = (kg: number) => (lb ? round(kg / 0.45359237, 2) : round(kg, 2));
      if (i.metric !== 'body_weight') {
        const r = await tx.query<{ measured_at: Date; local_date: string; v: string }>(
          `SELECT measured_at, to_char(local_date,'YYYY-MM-DD') AS local_date, value_canonical AS v FROM body_measurements
            WHERE user_id = $1 AND metric = $2 AND status = 'active' AND local_date BETWEEN $3 AND $4 ORDER BY measured_at`,
          [tx.userId, i.metric, from, to],
        );
        const obs = r.rows.map((x) => ({ measured_at: x.measured_at.toISOString(), local_date: x.local_date, value: toNum(x.v) ?? 0 }));
        return { data: { kind: 'estimate', engine_version: 'trend@1', observations: obs, trend: obs.map((o) => ({ date: o.local_date, value: o.value })) } };
      }
      const weighIns = await loadWeighIns(tx);
      const trends = weightTrends(weighIns, now, to);
      const inRange = trends.filter((t) => t.date >= from && t.date <= to);
      const useKalman = i.method !== 'ewma';
      const last = inRange.at(-1);
      let tdee: Record<string, unknown> | null = null;
      if (i.include_tdee && scopeAllows(opts, 'nutrition:read')) {
        const t = await computeTdee(tx, profile, now, trends, weighIns);
        tdee = t
          ? stripUndefined({ estimate_kcal: t.estimate_kcal, ci95_low: t.ci95_low, ci95_high: t.ci95_high, method: t.method, window_days: t.window_days, mean_intake_kcal: t.mean_intake_kcal, excluded_days: t.excluded_days, math: t.math })
          : null;
      }
      const warnings: Warning[] = [];
      if (i.include_tdee && !scopeAllows(opts, 'nutrition:read')) warnings.push({ code: 'SCOPE_LIMITED_RESULT', message: 'TDEE needs nutrition:read; omitted.' });
      return {
        data: stripUndefined({
          kind: 'estimate',
          engine_version: 'body-trends@1',
          observations: weighIns
            .filter((w) => w.local_date >= from && w.local_date <= to)
            .map((w) => ({ measured_at: w.measured_at.toISOString(), local_date: w.local_date, value: conv(w.value), excluded_from_trend: w.excluded })),
          trend: inRange.map((t) => {
            const v = useKalman ? t.filteredKg : t.ewmaKg;
            const band = t.bandHalfWidthKg ?? null;
            return stripUndefined({ date: t.date, value: conv(v), ci95_low: band !== null ? conv(v - band) : undefined, ci95_high: band !== null ? conv(v + band) : undefined });
          }),
          rate_per_week: last && last.weeklyRateKg !== null ? { value: conv(last.weeklyRateKg), unit: lb ? 'lb/week' : 'kg/week' } : undefined,
          tdee: i.include_tdee ? tdee : undefined,
          warnings,
        }),
      };
    }

    case 'exercises_search': {
      const i = input as ToolInput<'exercises_search'>;
      const queries = i.queries ?? [i.query ?? ''];
      const groups = await searchExercisesByQuery(tx, queries, i);
      const resultsByQuery = queries.map((query, index) => ({
        query,
        results: groups[index]!.map(({ variants, ...hit }) => i.include_variants ? { ...hit, variants } : hit),
      }));
      if (!i.queries) return { data: { results: resultsByQuery[0]!.results } };
      const seen = new Set<string>();
      const results = resultsByQuery.flatMap((group) => group.results.filter((hit) => {
        if (seen.has(hit.exercise_id)) return false;
        seen.add(hit.exercise_id);
        return true;
      }));
      return { data: { results, results_by_query: resultsByQuery } };
    }

    case 'workout_start': {
      const i = input as ToolInput<'workout_start'>;
      return once(async () => {
        const r = await startWorkout(tx, ctx, now, { next_planned: i.next_planned, template_day_id: i.template_day_id, title: i.ad_hoc_title, started_at: i.started_at, bodyweight_ref: i.bodyweight_ref, overload_kg: 0 });
        const s = r.session;
        return {
          data: stripUndefined({
            status: 'committed',
            session_id: s.id,
            local_date: s.local_date,
            cycle: s.cycle && s.cycle.cycle_number !== null && s.cycle.cycle_position !== null ? { cycle_number: s.cycle.cycle_number, cycle_position: s.cycle.cycle_position, cycle_length: 0, day_name: s.cycle.day_name ?? '' } : null,
            plan: s.plan ?? undefined,
            bodyweight_ref_kg: s.bodyweight_ref_kg,
            undo: r.undo,
          }),
          affected: [{ type: 'workout_session', id: s.id }],
        };
      });
    }

    case 'workout_log_sets': {
      const i = input as ToolInput<'workout_log_sets'>;
      return once(async () => {
        if (i.op === 'remove') {
          await deleteSets(tx, ctx, i.session_id, i.remove_set_ids ?? []);
          return { data: { status: 'committed', sets: [] }, affected: [{ type: 'workout_session', id: i.session_id }] };
        }
        if (i.op === 'update') await deleteSets(tx, ctx, i.session_id, (i.sets ?? []).flatMap((s) => (s.set_id ? [s.set_id] : [])));
        const r = await logSets(tx, ctx, now, i.session_id, {
          sets: (i.sets ?? []).map((s) => ({
            exercise_id: s.exercise_id,
            variant_id: s.variant_id ?? null,
            block_index: s.block_index,
            set_index: s.set_index,
            set_type: s.set_type ?? 'working',
            load_mode: s.load_mode,
            load: s.load ?? null,
            reps: s.reps ?? null,
            rir: s.rir ?? null,
            duration_s: s.duration_s ?? null,
            distance: s.distance ?? null,
            completed: true,
            completed_at: s.completed_at,
            notes: s.notes ?? null,
            client_set_id: s.client_set_id,
          })),
        });
        return {
          data: {
            status: 'committed',
            sets: r.sets.map((s) => ({
              set_id: s.set_id,
              client_set_id: s.client_set_id ?? s.set_id,
              canonical_load_kg: toNum(s.canonical_load_kg),
              bodyweight_ref_kg: s.bodyweight_ref_kg,
              effective_load_kg: toNum(s.effective_load_kg),
              e1rm_kg: s.e1rm_kg,
              pr_flags: s.pr_flags,
            })),
            rest_timer_s: null,
            undo: r.undo,
          },
          affected: [{ type: 'workout_session', id: i.session_id }],
        };
      });
    }

    case 'workout_finish': {
      const i = input as ToolInput<'workout_finish'>;
      return once(async () => {
        if (i.action === 'delete') {
          const result = await deleteWorkoutSessions(tx, ctx, i.session_ids ?? [i.session_id!]);
          return { data: { status: 'committed', action: i.action, ...result }, affected: result.deleted_ids.map((id) => ({ type: 'workout_session', id })) };
        }
        if (i.action === 'update_meta') {
          const session = await updateWorkoutSession(tx, ctx, now, i.session_id!, stripUndefined({
            title: i.title, notes: i.notes, session_rpe: i.session_rpe, local_date: i.local_date,
          }));
          return { data: { status: 'committed', action: i.action, session_id: session.id, session }, affected: [{ type: 'workout_session', id: session.id }] };
        }
        const r = await finishWorkout(tx, ctx, now, i.session_id!, { action: i.action, ended_at: i.ended_at, session_rpe: i.session_rpe ?? undefined, notes: i.notes ?? undefined });
        const s = r.session;
        const prs = s.blocks.flatMap((b) => b.sets.filter((x) => x.pr_flags.length > 0).map((x) => ({ exercise: b.exercise_name, flags: x.pr_flags })));
        return {
          data: stripUndefined({
            status: 'committed',
            session_id: s.id,
            session_status: s.status === 'completed' || s.status === 'abandoned' ? s.status : 'in_progress',
            summary: { duration_s: s.summary.duration_s ?? undefined, set_count: s.summary.set_count, volume_kg: s.summary.volume_kg, prs },
            next_planned: r.next_planned ? { day_name: r.next_planned.day_name, suggested_date: r.next_planned.suggested_date ?? undefined, cycle_position: r.next_planned.cycle_position } : null,
            undo: r.undo ?? undefined,
          }),
          affected: [{ type: 'workout_session', id: s.id }],
        };
      });
    }

    case 'progress_summary': {
      const i = input as ToolInput<'progress_summary'>;
      const profile = await getProfileInfo(tx);
      const today = todayFor(profile, now);
      const range =
        i.period === 'today'
          ? { from: today, to: today }
          : i.period === 'week'
            ? { from: weekStartOf(today, profile.weekStart), to: today }
            : i.period === 'month'
              ? { from: addDays(today, -29), to: today }
              : { from: i.date_from!, to: i.date_to! };
      const warnings: Warning[] = [];
      const sections: Record<string, unknown> = {};
      const want = (section: (typeof i.sections)[number], ...scopes: string[]) => {
        if (!i.sections.includes(section)) return false;
        const missing = scopes.filter((scope) => !scopeAllows(opts, scope));
        if (missing.length > 0) {
          warnings.push({ code: 'SCOPE_LIMITED_RESULT', message: `Section '${section}' omitted: requires ${missing.join(', ')}.` });
          return false;
        }
        return true;
      };
      if (want('nutrition', 'nutrition:read')) {
        const days: { date: string; kcal: number | null; protein: number | null; completeness: string }[] = [];
        for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
          const nd = await getNutritionDay(tx, d);
          days.push({ date: d, kcal: nd.totals.energy_kcal, protein: nd.totals.protein_g, completeness: nd.logging_completeness });
          if (days.length > 93) break;
        }
        const logged = days.filter((d) => d.kcal !== null && d.kcal > 0);
        const avg = (k: 'kcal' | 'protein') => (logged.length ? round(logged.reduce((a, d) => a + (d[k] ?? 0), 0) / logged.length, 1) : null);
        const nutrition = { kind: 'observation', days_in_range: days.length, days_logged: logged.length, avg_energy_kcal: avg('kcal'), avg_protein_g: avg('protein'), days };
        if (range.from === range.to) {
          const { entries: _entries, ...hydration } = await getHydrationDay(tx, range.from);
          sections.nutrition = { ...nutrition, hydration };
        } else sections.nutrition = nutrition;
      }
      if (want('body', 'metrics:read')) {
        const o = await getProgressOverview(tx, now, { from: range.from, to: range.to });
        const tr = o.weight.trend;
        sections.body = {
          kind: 'estimate',
          unit: o.weight.unit,
          trend_start: tr[0]?.value ?? null,
          trend_end: tr.at(-1)?.value ?? null,
          rate_per_week: o.weight.rate_per_week,
          tdee_kcal: o.tdee?.estimate_kcal ?? null,
          measurements: o.measurements,
        };
      }
      if (want('training', 'training:read')) {
        const t = await getTrainingOverview(tx, now);
        const c = await getCardioOverview(tx, now, { from: range.from, to: range.to, limit: 50 });
        sections.training = {
          kind: 'observation',
          sessions_last_7d: t.sessions_last_7d,
          sessions_target_per_week: t.sessions_target_per_week,
          personal_records: t.personal_records.slice(0, 10),
          weekly_sets_by_muscle: t.weekly_sets_by_muscle,
          muscle_volume_7d: t.muscle_volume_7d,
          cardio: { count: c.activities.length, total_moving_s: c.activities.reduce((a, x) => a + x.duration_s, 0) },
        };
      }
      if (want('goals', 'goals:read')) {
        const g = await getGoalOverview(tx, deps.config, now);
        sections.goals = { active: g.active.map((x) => ({ id: x.id, kind: x.kind, progress_fraction: x.progress_fraction })), pending_proposals: g.proposals.length };
      }
      if (want('profile', 'profile:read')) {
        sections.profile = await coachingProfileContext(tx, profile, now, scopeAllows(opts, 'metrics:read'));
      }
      if (want('streaks', 'nutrition:read', 'training:read', 'metrics:read', 'goals:read')) {
        sections.streaks = await getStreaks(tx, now, profile);
      }
      if (want('gamification', 'nutrition:read', 'training:read', 'metrics:read', 'goals:read')) {
        sections.gamification = await getGamificationSummary(tx, now, profile);
      }
      return { data: { range, generated_at: now.toISOString(), sections, warnings } };
    }

    case 'goals_get': {
      const i = input as ToolInput<'goals_get'>;
      const tdeeKcal = await bestEffortTdeeKcal(tx, now);
      const g = await getGoalOverview(tx, deps.config, now, { tdeeKcal });
      const kinds = i.kinds ? new Set<string>(i.kinds) : null;
      const keep = <T extends { kind: string }>(xs: T[]) => (kinds ? xs.filter((x) => kinds.has(x.kind)) : xs);
      return {
        data: stripUndefined({
          active: keep(g.active).map((x) => ({
            goal_id: x.id,
            kind: x.kind,
            effective_from: x.effective_from,
            effective_to: x.effective_to,
            target_weight_kg: x.target_weight_kg,
            target_rate_kg_per_week: x.target_rate_kg_per_week,
            energy_kcal: x.energy_kcal,
            protein_g: x.protein_g,
            carbohydrate_g: x.carbohydrate_g,
            fat_g: x.fat_g,
            fiber_g: x.fiber_g,
            sessions_per_week: x.sessions_per_week,
            target: x.target,
          })),
          proposals: keep(g.proposals).map((x) => ({
            goal_id: x.id,
            kind: x.kind,
            effective_from: x.effective_from,
            target_weight_kg: x.target_weight_kg,
            target_rate_kg_per_week: x.target_rate_kg_per_week,
            energy_kcal: x.energy_kcal,
            protein_g: x.protein_g,
            carbohydrate_g: x.carbohydrate_g,
            fat_g: x.fat_g,
            fiber_g: x.fiber_g,
            sessions_per_week: x.sessions_per_week,
            target: x.target,
            rationale: x.rationale,
            safety_notes: x.safety_notes,
            comparison: x.comparison,
          })),
          history: i.include_history ? keep(g.history).map((x) => ({ goal_id: x.id, kind: x.kind, status: x.status, effective_from: x.effective_from, effective_to: x.effective_to })) : undefined,
        }),
      };
    }

    case 'goals_propose_update': {
      const i = input as ToolInput<'goals_propose_update'>;
      return once(async () => {
        if (i.action === 'approve' || i.action === 'reject') {
          const allowConfirmedDecision = opts.channel === 'mcp' && typeof input.confirm_token === 'string';
          const goal = await decideGoal(tx, ctx, i.proposal_id!, { decision: i.action }, { allowConfirmedDecision });
          return {
            status: 'committed',
            data: stripUndefined({
              status: 'committed',
              action: i.action,
              goal_id: goal.id,
              proposal_id: goal.id,
              decision: i.action,
              goal,
              web_url: webUrl(deps.config.publicUrl, 'goals'),
            }),
            affected: [{ type: 'goal', id: goal.id }],
          };
        }
        const tdeeKcal = await bestEffortTdeeKcal(tx, now);
        if (opts.channel === 'mcp' && typeof input.confirm_token === 'string') {
          const r = await createGoal(
            tx,
            ctx,
            deps.config,
            now,
            { kind: i.kind!, effective_from: i.effective_from, rationale: i.rationale, mode: 'activate', ...i.changes! },
            { toolInvocationId: invocationId, tdeeKcal, allowConfirmedActivate: true },
          );
          return {
            status: 'committed',
            data: stripUndefined({
              status: 'committed',
              action: 'propose',
              goal_id: r.goal.id,
              goal: r.goal,
              comparison: r.comparison ?? undefined,
              safety_notes: r.safety_notes,
              web_url: webUrl(deps.config.publicUrl, 'goals'),
            }),
            affected: [{ type: 'goal', id: r.goal.id }],
          };
        }
        const r = await createGoal(
          tx,
          ctx,
          deps.config,
          now,
          { kind: i.kind!, effective_from: i.effective_from, rationale: i.rationale, mode: 'propose', ...i.changes! },
          { toolInvocationId: invocationId, tdeeKcal },
        );
        return {
          status: 'proposal_created',
          data: stripUndefined({
            status: 'proposal_created',
            action: 'propose',
            proposal_id: r.goal.id,
            approve_url: r.approve_url ?? approveUrl(deps.config, `/goals?proposal=${r.goal.id}`),
            comparison: r.comparison ?? undefined,
            safety_notes: r.safety_notes,
          }),
          affected: [{ type: 'goal', id: r.goal.id }],
        };
      });
    }

    case 'preferences_manage': {
      const i = input as ToolInput<'preferences_manage'>;
      if (i.action === 'get') {
        const s = await getSettings(tx, deps.config);
        const allowMetrics = scopeAllows(opts, 'metrics:read');
        const allPrefs = Object.fromEntries(
          Object.entries(s.preferences).filter(([k]) => allowMetrics || k !== 'coach_profile.injuries_or_notes'),
        );
        const prefs = i.keys?.length ? Object.fromEntries(Object.entries(allPrefs).filter(([k]) => i.keys!.includes(k))) : allPrefs;
        const p = s.profile;
        return {
          data: {
            status: 'ok',
            profile: stripUndefined({
              display_name: p.display_name,
              timezone: p.timezone,
              locale: p.locale,
              unit_system: p.unit_system,
              body_weight_unit: p.body_weight_unit,
              load_unit: p.load_unit,
              length_unit: p.length_unit,
              distance_unit: p.distance_unit,
              energy_unit: p.energy_unit,
              week_start: p.week_start,
              day_boundary_minutes: p.day_boundary_minutes,
              activity_level: p.activity_level,
              onboarding_completed_at: p.onboarding_completed_at,
              ...(allowMetrics ? { birth_year: p.birth_year, sex_for_energy_equations: p.sex_for_energy_equations, height_cm: p.height_cm } : {}),
            }),
            preferences: prefs,
          },
        };
      }
      if (i.action === 'list_aliases') {
        const aliases = await listFoodAliases(tx);
        return {
          data: {
            status: 'ok',
            aliases: aliases.slice(0, 200).map((a) => ({
              alias: a.alias_text, food_id: a.food_id, food_name: a.food_name,
              default_grams: a.default_grams, preparation_state: a.default_preparation_state,
            })),
          },
        };
      }
      if (i.action === 'update_profile') {
        return once(async () => ({ data: await applyProfileUpdate(tx, ctx, now, i), affected: [{ type: 'profile', id: tx.userId }] }));
      }
      if (i.action === 'set') {
        return once(async () => ({ data: await applyPreferenceChange(tx, ctx, now, i.key!, i.value) }));
      }
      if (i.action === 'log_hydration') {
        return once(async () => {
          const { entries: _entries, ...hydration } = await logHydration(tx, ctx, now, i);
          return { data: { status: 'committed', action: i.action, hydration } };
        });
      }
      // propose_alias (agent: Tier 1 after an explicit "remember that…"; MCP: Tier 2 preview → user approval → confirm_token)
      return once(async () => {
        await upsertFoodAlias(tx, ctx, {
          alias: i.alias!, food_id: i.food_id!, default_grams: i.default_grams, default_preparation_state: i.default_preparation_state,
        });
        return { data: { status: 'committed', aliases: [{ alias: i.alias!, food_id: i.food_id!, default_grams: i.default_grams ?? null, preparation_state: i.default_preparation_state ?? null }] } };
      });
    }

    case 'cardio_log': {
      const i = input as ToolInput<'cardio_log'>;
      const affected = (ids: readonly string[]) => ids.map((id) => ({ type: 'cardio_activity', id }));
      return once(async () => {
        if (i.op === 'delete') {
          const { id } = await deleteCardio(tx, ctx, i.cardio_activity_id!);
          return { data: { status: 'committed', cardio_activity_id: id }, affected: affected([id]) };
        }
        if (i.op === 'bulk_delete') {
          const result = await deleteCardioBulk(tx, ctx, i.cardio_activity_ids!);
          return { data: { status: 'committed', ...result }, affected: affected(result.deleted_ids) };
        }
        if (i.op === 'update') {
          const activity = await updateCardio(tx, ctx, now, i.cardio_activity_id!, {
            activity_type: i.activity_type, started_at: i.started_at, duration_s: i.duration_s, distance: i.distance,
            avg_heart_rate: i.avg_heart_rate, max_heart_rate: i.max_heart_rate, rpe: i.rpe, notes: i.notes,
          });
          return { data: { status: 'committed', ...cardioReceipt(activity) }, affected: affected([activity.id]) };
        }
        if (i.op === 'bulk_log') {
          const results = await logCardioBulk(tx, ctx, now, i.items!);
          const activities = results.map(({ activity, undo }) => ({ ...cardioReceipt(activity), undo }));
          return { data: { status: 'committed', activities, count: activities.length }, affected: affected(results.map(({ activity }) => activity.id)) };
        }
        const { activity, undo } = await logCardio(tx, ctx, now, {
          activity_type: i.activity_type!, started_at: i.started_at, duration_s: i.duration_s!, distance: i.distance,
          avg_heart_rate: i.avg_heart_rate, max_heart_rate: i.max_heart_rate, rpe: i.rpe, notes: i.notes, session_id: i.session_id,
        });
        return { data: { status: 'committed', ...cardioReceipt(activity), undo }, affected: affected([activity.id]) };
      });
    }

    case 'cardio_query': {
      const i = input as ToolInput<'cardio_query'>;
      const o = await getCardioOverview(tx, now, { from: i.date_from, to: i.date_to, activity_type: i.activity_type, limit: i.limit });
      const acts = o.activities;
      const withDist = acts.filter((a) => a.distance_m !== null && a.distance_m > 0);
      const distTotal = withDist.reduce((s, a) => s + (a.distance_m ?? 0), 0);
      const distMoving = withDist.reduce((s, a) => s + a.duration_s, 0);
      const hr = acts.filter((a) => a.avg_heart_rate !== null);
      const hrWeighted = hr.reduce((s, a) => s + (a.avg_heart_rate ?? 0) * a.duration_s, 0);
      const hrTime = hr.reduce((s, a) => s + a.duration_s, 0);
      return {
        data: {
          activities: acts,
          rollups: {
            total_moving_s: acts.reduce((s, a) => s + a.duration_s, 0),
            total_distance_m: withDist.length ? round(distTotal, 2) : null,
            avg_pace_s_per_km: distTotal > 0 ? round(distMoving / (distTotal / 1000), 1) : null,
            avg_heart_rate: hrTime > 0 ? round(hrWeighted / hrTime, 1) : null,
            distance_activities_count: withDist.length,
            stationary_activities_count: acts.length - withDist.length,
          },
        },
      };
    }
  }
}

/** Convenience for the offline coach / tests: today's next planned session + open session id. */
export async function trainingContext(tx: UserTx, now: Date): Promise<{ openSessionId: string | null; next: Awaited<ReturnType<typeof nextPlanned>> }> {
  const profile = await getProfileInfo(tx);
  const open = await tx.query<{ id: string }>(`SELECT id FROM workout_sessions WHERE user_id = $1 AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1`, [tx.userId]);
  return { openSessionId: open.rows[0]?.id ?? null, next: await nextPlanned(tx, profile, now) };
}

export { getSession, preparedTotals };
