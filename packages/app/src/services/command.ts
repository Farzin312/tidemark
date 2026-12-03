/**
 * Command bar: `POST /command` and `/command/confirm`.
 *
 * - BYOM: when a chat model connection exists (and `offline_only` is false) the agent planner runs with a real
 *   ToolDispatcherPort over the shared 24-tool executor. API keys are decrypted only here, inside @cadence/app.
 * - Offline coach: a deterministic grammar for meal dumps, meal revisions, bulk workouts, cardio, weight, and
 *   grounded answers (macro gap, TDEE math, next workout). It never invents numbers: every figure comes from the DB.
 */
import { z } from 'zod/v4';
import {
  AGENT_PROMPT_VERSION,
  buildSystemPrompt,
  createChatProvider,
  createToolRegistry,
  runAgentPlanner,
  type AgentRunResult,
  type AgentToolDefinition,
  type ChatMessage,
  type CircuitBreakerRegistry,
  type DispatchRequest,
  type DispatchResult,
  type JsonSchemaObject,
  type ToolDispatcherPort,
  type ToolRegistry,
} from '@cadence/agent';
import {
  getToolDescriptors,
  parseToolInput,
  TOOL_NAMES,
  TOOLS,
  DEFAULT_POLICY_FACTS,
  UNDO_TOOLS,
  type CommandResultDto,
  type MealSlot,
  type PrepState,
  type PreferenceUndoRef,
  type ToolName,
  type UndoRef,
} from '@cadence/contracts';
import { MASCOT_UNLOCKS } from '@cadence/domain';
import type { ActorContext, AppDeps } from '../core';
import { findInvocationByToken, getPreferenceValue, getProfileInfo, setInvocationStatus, todayFor } from '../core';
import { AppError, Errors, toAppError } from '../errors';
import { baseResult, fmtKcal, isNonConsumptionStatement, runOffline, splitClauses, type ClauseDomain } from './coach-offline';
import { coachingProfileContext } from './coach-profile';
import { getGamificationSummary, getMascotCustomization } from './gamification';
import { activeGoals } from './goals';
import { getStreaks } from './streaks';
import type { AppUndoRef } from './daily-log';
import { modelFetch, resolveConnection, defaultChatConnectionId } from './models';
import { reviseMeal, type MealChange } from './nutrition';
import { decideInvocation, proposalCard, runTool } from './tools';

import { listProgramPresets } from './programs';
import { getActiveProgram } from './training';

export { parseCardio, parseMealDump, parseWorkoutLines, parseBody, parseHydration, parseGoal, parseSetLine, splitClauses } from './coach-offline';

export const COACH_MODES = ['quick_log', 'nutritionist', 'strength', 'analyst', 'meal_prep'] as const;
export type CoachMode = (typeof COACH_MODES)[number];

export const CommandInput = z.object({
  text: z.string().trim().min(1).max(4000),
  channel: z.enum(['chat', 'voice', 'quick_command']).default('quick_command'),
  input_kind: z.enum(['text', 'voice_transcript']).default('text'),
  transcript_confidence: z.number().min(0).max(1).optional(),
  parent_run_id: z.uuid().optional(),
  clarification_choice: z.string().max(200).optional(),
  client_request_id: z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  offline_only: z.boolean().default(false),
  coach_mode: z.enum(COACH_MODES).optional(),
  /** Parse and resolve a meal dump without saving (the UI shows a staging list and commits via /meals/bulk). */
  bulk_stage_only: z.boolean().default(false),
  /** Prior turns for chat continuity (BYOM only). */
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(20).optional(),
});
export type CommandInput = z.infer<typeof CommandInput>;

export const ConfirmInput = z
  .object({
    tool_invocation_id: z.uuid().optional(),
    confirm_token: z.string().regex(/^cf_[A-Za-z0-9_-]{32,64}$/).optional(),
    decision: z.enum(['approve', 'reject']).default('approve'),
    run_id: z.uuid().optional(),
  })
  .refine((v) => v.tool_invocation_id !== undefined || v.confirm_token !== undefined, { message: 'tool_invocation_id or confirm_token is required' });
export type ConfirmInput = z.infer<typeof ConfirmInput>;

export interface StagedItem {
  index: number;
  /** Which clause of a compound message this row came from. */
  clause_index: number;
  name: string;
  quantity: number;
  unit: string;
  prep: PrepState | null;
  slot: MealSlot;
  resolution: 'resolved' | 'ambiguous' | 'unresolved';
  food_id: string | null;
  food_name: string | null;
  grams: number | null;
  energy_kcal: number | null;
  protein_g: number | null;
  /** Wave 2A match precision: resolved rows are exact/strong; others explain what is missing. */
  match_quality?: 'exact' | 'strong' | 'generic_fallback' | 'ambiguous' | 'unresolved';
  missing_brand_or_product?: boolean;
  substitute_reason?: string;
  candidates: { food_id: string; name: string; preparation_state: PrepState; match_quality?: 'exact' | 'strong' | 'generic_fallback' | 'ambiguous'; substitute_reason?: string }[];
}

export interface CoachCard {
  kind: 'macro_gap' | 'tdee' | 'next_workout' | 'meal' | 'workout' | 'cardio' | 'weight' | 'revision' | 'help';
  title: string;
  lines: string[];
  data?: Record<string, unknown>;
}

/** Per-clause action receipt for compound messages ("77.8kg; bench 4x8 @ 85kg; 500ml water"). */
export interface CoachReceipt {
  index: number;
  domain: ClauseDomain | 'agent';
  clause: string;
  status: 'committed' | 'staged' | 'needs_confirmation' | 'needs_clarification' | 'failed';
  summary: string;
  /** Individual undo refs for this clause (contracts tools or app-level `hydration_remove` / `daily_metric_restore` / `preference_restore`). */
  undo: CoachUndoRef[];
  error_code?: string;
  data?: Record<string, unknown>;
}

/** A parsed, unsaved non-meal clause (`bulk_stage_only`). */
export interface StagedAction {
  index: number;
  domain: ClauseDomain;
  clause: string;
  summary: string;
  payload: Record<string, unknown>;
}

/** Any undo ref the coach can hand back; all of them are redeemable at `POST /api/v1/undo`. */
export type CoachUndoRef = UndoRef | AppUndoRef | PreferenceUndoRef;

/** Only contract-level tool undo refs fit `CommandResultDto.undo`; app-level ones travel in receipts / `undo_all`. */
export function isContractUndo(u: unknown): u is UndoRef {
  return typeof u === 'object' && u !== null && (UNDO_TOOLS as readonly string[]).includes(String((u as { tool?: unknown }).tool));
}

export type CommandResponse = CommandResultDto & {
  provider_mode: 'byom' | 'offline';
  coach_mode: CoachMode;
  staged_items?: StagedItem[];
  staged_actions?: StagedAction[];
  coach_cards?: CoachCard[];
  receipts?: CoachReceipt[];
  /** Every undo ref produced by this command, in clause order. */
  undo_all?: CoachUndoRef[];
  reply?: string;
};

export interface CommandDeps extends AppDeps {
  breakers: CircuitBreakerRegistry;
}

// ─────────────────────────────────────────── agent tool registry (24 tools, generated from contracts)

let registryCache: ToolRegistry | null = null;

export function agentToolRegistry(): ToolRegistry {
  if (registryCache) return registryCache;
  const descriptors = getToolDescriptors();
  const defs: AgentToolDefinition[] = TOOL_NAMES.map((name) => {
    const tool = TOOLS[name];
    const d = descriptors[name];
    return {
      name,
      title: tool.title,
      description: tool.description,
      inputSchema: d.inputSchema as unknown as JsonSchemaObject,
      requiredScopes: tool.requiredScopes,
      readOnly: tool.annotations.readOnlyHint,
      validate(args: unknown) {
        const r = parseToolInput(name, args);
        return r.success
          ? { ok: true as const, value: r.data }
          : { ok: false as const, issues: r.issues.map((i) => ({ path: i.path, expected: 'valid value', received: 'invalid', message: i.message })) };
      },
      baseTier(args: unknown) {
        const r = parseToolInput(name, args);
        if (!r.success) return tool.isWrite ? 1 : 0;
        return (tool.baseTier as (i: unknown, c: { channel: 'agent' }, f: typeof DEFAULT_POLICY_FACTS) => 0 | 1 | 2 | 3)(r.data, { channel: 'agent' }, DEFAULT_POLICY_FACTS);
      },
      isDestructiveOp(args: unknown) {
        const r = parseToolInput(name, args);
        return r.success ? (tool.isDestructive as (i: unknown) => boolean)(r.data) : false;
      },
      ...(name === 'meals_revise'
        ? {
            revisionTarget(args: unknown) {
              const a = args as { meal_entry_id?: unknown; expected_revision?: unknown };
              return typeof a.meal_entry_id === 'string' && typeof a.expected_revision === 'number' ? { entityId: a.meal_entry_id, expectedRevision: a.expected_revision } : null;
            },
          }
        : {}),
      ...(name === 'meals_commit_log' || name === 'meals_revise'
        ? {
            committedEntity(result: unknown) {
              const r = result as { meal_entry_id?: unknown; revision_number?: unknown };
              return typeof r.meal_entry_id === 'string' && typeof r.revision_number === 'number' ? { entityId: r.meal_entry_id, revision: r.revision_number } : null;
            },
          }
        : {}),
    };
  });
  registryCache = createToolRegistry(defs, '1.0.0');
  return registryCache;
}

/** ToolDispatcherPort over the shared executor: every planner call goes through the same tier policy as MCP. */
export function createAgentDispatcher(deps: AppDeps, ctx: ActorContext, autoExecuteTier1: boolean): ToolDispatcherPort {
  return {
    async execute(req: DispatchRequest): Promise<DispatchResult> {
      const r = await runTool(deps, { ...ctx, agentRunId: req.runId }, req.toolName, req.args, {
        channel: 'agent',
        mode: req.mode,
        runTainted: req.runTainted,
        autoExecuteTier1,
        confirmedVia: req.confirmedVia,
      });
      if (!r.ok) return { ok: false, error: { code: r.error.code, message: r.error.message, retryable: r.error.retryable, ...(r.error.details ? { details: r.error.details } : {}) } };
      return { ok: true, status: r.status, data: { ...r.data, tool_invocation_id: r.invocationId }, untrusted: r.untrusted };
    },
  };
}

// ─────────────────────────────────────────── entry points

export async function runCommand(deps: CommandDeps, ctx: ActorContext, input: CommandInput): Promise<CommandResponse> {
  const prefs = await deps.db.withUserTransaction(ctx.userId, async (tx) => ({
    mode: ((await getPreferenceValue<string>(tx, 'coach', 'default_mode')) ?? 'quick_log') as CoachMode,
    auto: (await getPreferenceValue<boolean>(tx, 'agent', 'auto_execute_tier1')) === true,
    connectionId: input.offline_only ? null : await defaultChatConnectionId(tx),
  }));
  const coachMode: CoachMode = input.coach_mode ?? (COACH_MODES.includes(prefs.mode) ? prefs.mode : 'quick_log');
  if (prefs.connectionId && !input.bulk_stage_only && !isNonConsumptionStatement(input.text)) {
    try {
      return await runHybrid(deps, ctx, input, coachMode, prefs.connectionId, prefs.auto);
    } catch (err) {
      const e = toAppError(err);
      // Provider outage → deterministic fallback; never lose the user's input.
      const res = await runOffline(deps, ctx, input, coachMode);
      res.warnings.push({ code: 'SOURCE_UNAVAILABLE', message: `Model unavailable (${e.code}); used the offline coach instead.` });
      return res;
    }
  }
  return runOffline(deps, ctx, input, coachMode);
}

export async function confirmCommand(deps: CommandDeps, ctx: ActorContext, input: ConfirmInput): Promise<CommandResponse> {
  const res = baseResult('offline_grammar', 'quick_log', 'offline');
  return deps.db.withUserTransaction(ctx.userId, async (tx) => {
    let id = input.tool_invocation_id ?? null;
    if (input.confirm_token) {
      const inv = await findInvocationByToken(tx, input.confirm_token);
      if (!inv) throw new AppError('PREVIEW_EXPIRED', 'Unknown or expired confirm_token', 410);
      id = inv.id;
    }
    const { rows } = await tx.query<{ id: string; tool_name: string; channel: string; status: string; input_json: Record<string, unknown>; preview_expires_at: Date | null; risk_tier: number; agent_run_id: string | null }>(
      `SELECT id, tool_name, channel, status, input_json, preview_expires_at, risk_tier, agent_run_id FROM tool_invocations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [id, tx.userId],
    );
    const inv = rows[0];
    if (!inv) throw Errors.notFound('Pending confirmation');
    res.run_id = inv.agent_run_id;
    const toolName = inv.tool_name as ToolName;
    if (inv.channel === 'ui_quick_action' && inv.tool_name === 'meals_revise' && inv.status === 'awaiting_confirmation') {
      // Offline-coach revision (uses the app's richer change set, e.g. swap_state).
      if (inv.preview_expires_at && inv.preview_expires_at < deps.now()) {
        await setInvocationStatus(tx, inv.id, 'expired');
        throw new AppError('PREVIEW_EXPIRED', 'This confirmation expired; ask again', 410);
      }
      if (input.decision === 'reject') {
        await setInvocationStatus(tx, inv.id, 'rejected', { confirmedVia: 'ui' });
        res.message = 'Cancelled. Nothing was changed.';
        res.tool_calls.push({ tool_invocation_id: inv.id, tool_name: 'meals_revise', status: 'rejected', risk_tier: 2, summary: 'Revision cancelled', error_code: null });
        return res;
      }
      const stored = inv.input_json as { meal_entry_id: string; expected_revision: number; reason?: string; changes: MealChange[] };
      const r = await reviseMeal(tx, ctx, deps.now(), stored.meal_entry_id, { expected_revision: stored.expected_revision, reason: stored.reason, changes: stored.changes }, { toolInvocationId: inv.id });
      await setInvocationStatus(tx, inv.id, 'committed', { output: { revision_number: r.revision_number }, confirmedVia: 'ui', affected: [{ type: 'meal_entry', id: stored.meal_entry_id, revision: r.revision_number }] });
      res.message = `Saved revision #${r.revision_number}: ${fmtKcal(r.before_totals.energy_kcal)} → ${fmtKcal(r.after_totals.energy_kcal)}.`;
      res.undo = r.undo;
      res.tool_calls.push({ tool_invocation_id: inv.id, tool_name: 'meals_revise', status: 'committed', risk_tier: 2, summary: res.message, error_code: null });
      res.reply = res.message;
      return res;
    }
    const out = await decideInvocation(deps, tx, ctx, inv.id, input.decision);
    res.message = out.status === 'committed' ? confirmedMessage(toolName, out.result) : 'Cancelled. Nothing was changed.';
    res.tool_calls.push({ tool_invocation_id: inv.id, tool_name: toolName, status: out.status, risk_tier: Math.min(3, Math.max(0, inv.risk_tier)) as 0 | 1 | 2 | 3, summary: res.message, error_code: null });
    const undo = (out.result as { undo?: unknown } | null)?.undo;
    if (isContractUndo(undo)) res.undo = undo;
    else if (undo && typeof undo === 'object') res.undo_all = [undo as CoachUndoRef];
    if (inv.agent_run_id && out.status === 'committed') {
      await tx.query(`UPDATE agent_runs SET status = 'completed', finished_at = coalesce(finished_at, now()) WHERE id = $1 AND user_id = $2 AND status = 'awaiting_confirmation'`, [inv.agent_run_id, tx.userId]);
    }
    res.reply = res.message;
    return res;
  });
}

/** Human confirmation line for an approved pending change. */
function confirmedMessage(toolName: ToolName, result: Record<string, unknown> | null): string {
  const r = result ?? {};
  if (toolName === 'preferences_manage' && r.action === 'update_profile') {
    const n = Array.isArray(r.diff) ? r.diff.length : 0;
    return `Saved profile${n ? ` (${n} setting${n === 1 ? '' : 's'})` : ''}.`;
  }
  if (toolName === 'preferences_manage' && r.action === 'log_hydration') return 'Saved hydration.';
  if (toolName === 'preferences_manage' && typeof r.key === 'string') {
    const unit = typeof r.unit === 'string' ? ` ${r.unit}` : '';
    const label = typeof r.label === 'string' ? r.label : r.key;
    const before = r.before === null || r.before === undefined ? '—' : Array.isArray(r.before) ? r.before.join(', ') : `${String(r.before)}${unit}`;
    const after = r.after === null || r.after === undefined ? '—' : Array.isArray(r.after) ? r.after.join(', ') : `${String(r.after)}${unit}`;
    return `Saved: ${label} ${before} → ${after}.`;
  }
  if (toolName === 'goals_propose_update' && typeof r.goal_id === 'string') {
    if (r.decision === 'reject') return 'Goal proposal declined.';
    const kind = (r.goal as { kind?: string } | undefined)?.kind;
    return `Goal approved${kind ? `: ${kind.replace(/_/g, ' ')}` : ''}. It is now active.`;
  }
  return `Done: ${toolName.replace(/_/g, ' ')}.`;
}

// ─────────────────────────────────────────── BYOM planner

/** Hydration, sleep and step clauses are routed through the deterministic grammar. */
function isDeterministicOnly(c: { domain: ClauseDomain; text: string }): boolean {
  return c.domain === 'body' && /\b(sleep|slept|steps?)\b/i.test(c.text);
}

/**
 * BYOM with full domain coverage: clauses the tool catalogue cannot express are executed deterministically first;
 * the rest of the message goes to the planner. Receipts from both paths are merged in order.
 */
async function runHybrid(deps: CommandDeps, ctx: ActorContext, input: CommandInput, coachMode: CoachMode, connectionId: string, autoTier1: boolean): Promise<CommandResponse> {
  const unit = await deps.db.withUserTransaction(ctx.userId, async (tx) => ((await getProfileInfo(tx)).bodyWeightUnit === 'lb' ? ('lb' as const) : ('kg' as const)));
  const clauses = splitClauses(input.text, unit);
  const local = clauses.filter((c) => isDeterministicOnly(c));
  if (!local.length) return runByom(deps, ctx, input, coachMode, connectionId, autoTier1);
  const rest = clauses.filter((c) => !isDeterministicOnly(c));
  const localRes = await runOffline(deps, ctx, { ...input, text: local.map((c) => c.text).join('; ') }, coachMode);
  if (!rest.length) return localRes;
  const res = await runByom(deps, ctx, { ...input, text: rest.map((c) => c.text).join('; ') }, coachMode, connectionId, autoTier1);
  const offset = res.receipts?.length ?? 0;
  res.receipts = [...(res.receipts ?? []), ...(localRes.receipts ?? []).map((r) => ({ ...r, index: r.index + offset }))];
  res.undo_all = [...(res.undo_all ?? []), ...(localRes.undo_all ?? [])];
  res.coach_cards = [...(res.coach_cards ?? []), ...(localRes.coach_cards ?? [])];
  res.warnings.push(...localRes.warnings);
  res.message = [res.message, localRes.message].filter(Boolean).join(' ');
  res.reply = res.message;
  if (res.undo && localRes.undo_all?.length) res.undo = null;
  return res;
}

const MODE_HINTS: Record<CoachMode, string> = {
  quick_log: 'Mode: Auto. Automatically choose and call the right read or write tools for each request, including progress questions, meal, workout and hydration logs, program creation, quest checks and equipping Tide costumes. The user can ask in plain language. Follow all tool confirmation rules. Keep routine receipts concise and give actionable coaching grounded in tool results.',
  nutritionist: 'Mode: nutritionist. Explain macro trade-offs briefly, grounded only in tool results. Not medical advice.',
  strength: 'Mode: strength coach. Use workout tools for sets, loads and progression. Use training_program_manage to inspect or manage routines, install starter presets by ID, skip the next workout (advance) or push it later (defer with defer_days). Use workouts_query get for plan adherence.',
  analyst: 'Mode: analyst. Use progress_summary and body_metrics_trends; label estimates; no causal claims.',
  meal_prep: 'Mode: meal prep. Help plan batch meals and portions; prefer recipes and preview-before-commit.',
};

const COMPOUND_HINT =
  'A single message may combine several domains separated by ";", new lines or "and" (e.g. weight; sets; a meal). Handle every clause in order with the matching tool, one tool call per clause, and summarise each result.';

async function runByom(deps: CommandDeps, ctx: ActorContext, input: CommandInput, coachMode: CoachMode, connectionId: string, autoTier1: boolean): Promise<CommandResponse> {
  const now = deps.now();
  const registry = agentToolRegistry();
  const setup = await deps.db.withUserTransaction(ctx.userId, async (tx) => {
    const profile = await getProfileInfo(tx);
    const connection = await resolveConnection(tx, deps.keyring, connectionId, deps.config);
    const goals = await activeGoals(tx, todayFor(profile, now));
    const activeProgram = await getActiveProgram(tx);
    const coachingProfile = await coachingProfileContext(tx, profile, now, true);
    const streaks = await getStreaks(tx, now, profile, goals.find((goal) => goal.kind === 'training_frequency')?.sessions_per_week ?? null);
    const gamification = await getGamificationSummary(tx, now, profile, { goals, ratePerWeekKg: null });
    const customization = await getMascotCustomization(tx);
    const coachContext = {
      active_program: activeProgram ? {
        id: activeProgram.id, name: activeProgram.name, schedule_mode: activeProgram.schedule_mode,
        next_cycle_position: activeProgram.next_cycle_position, days: activeProgram.days.map((day) => day.name),
      } : null,
      available_preset_ids: listProgramPresets().map((preset) => preset.id),
      profile: coachingProfile,
      profile_sex: profile.sex,
      active_goals: goals.map((goal) => ({
        kind: goal.kind, target_weight_kg: goal.target_weight_kg, target_rate_kg_per_week: goal.target_rate_kg_per_week,
        energy_kcal: goal.energy_kcal, protein_g: goal.protein_g, carbohydrate_g: goal.carbohydrate_g,
        fat_g: goal.fat_g, fiber_g: goal.fiber_g, sessions_per_week: goal.sessions_per_week, target: goal.target,
      })),
      logging_streak_days: streaks.logging_streak_days,
      mascot: {
        customization,
        ...gamification.level,
        stage: gamification.mascot.stage,
        streak_multiplier: gamification.streak_multiplier,
        daily_quests: gamification.daily_quests,
        daily_combo_completed: gamification.daily_combo_completed,
        unlocks: { ...gamification.unlocks, catalog: MASCOT_UNLOCKS },
      },
    };
    let history: ChatMessage[] | null = null;
    if (input.parent_run_id) {
      const p = await tx.query<{ plan_json: { messages?: ChatMessage[] } | null }>(`SELECT plan_json FROM agent_runs WHERE id = $1 AND user_id = $2`, [input.parent_run_id, tx.userId]);
      history = p.rows[0]?.plan_json?.messages ?? null;
    }
    const run = await tx.query<{ id: string }>(
      `INSERT INTO agent_runs (user_id, model_connection_id, parent_run_id, channel, input_kind, input_text, transcript_confidence, status, model_id_snapshot,
                               provider_kind_snapshot, prompt_version, tool_catalog_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'running', $8, $9, $10, $11) RETURNING id`,
      [tx.userId, connectionId, input.parent_run_id ?? null, input.channel, input.input_kind, input.text.slice(0, 4000), input.transcript_confidence ?? null, connection.model, connection.kind, AGENT_PROMPT_VERSION, registry.catalogVersion],
    );
    // Probed capabilities with saved manual overrides already merged on top (resolveConnection).
    return { profile, coachContext, connection, history, capabilities: (connection.capabilities ?? {}) as Record<string, unknown>, runId: run.rows[0]!.id };
  });

  const context = {
    now: now.toISOString(),
    localDate: todayFor(setup.profile, now),
    timezone: setup.profile.timezone,
    units: { body_weight: setup.profile.bodyWeightUnit === 'lb' ? ('lb' as const) : ('kg' as const), load: setup.profile.loadUnit, energy: setup.profile.energyUnit },
    autoExecuteTier1: autoTier1,
    appUrl: deps.config.publicUrl,
    coachContext: setup.coachContext,
  };
  const systemPrompt = [
    buildSystemPrompt(context, registry, setup.capabilities.tools === false),
    MODE_HINTS[coachMode],
    COMPOUND_HINT,
  ].join('\n\n');
  const history: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...(setup.history?.filter((m) => m.role !== 'system') ?? input.history ?? []),
  ];
  const provider = createChatProvider({ connection: setup.connection, fetchFn: modelFetch(deps.config, setup.connection) });
  const agentCtx: ActorContext = { userId: ctx.userId, actor: 'agent', channel: 'agent', agentRunId: setup.runId, ...(ctx.requestId ? { requestId: ctx.requestId } : {}) };
  const started = Date.now();
  let result: AgentRunResult;
  try {
    result = await runAgentPlanner({
      runId: setup.runId,
      provider,
      registry,
      dispatcher: createAgentDispatcher(deps, agentCtx, autoTier1),
      userText: input.clarification_choice ? `${input.text}\n(choice: ${input.clarification_choice})` : input.text,
      context,
      inputKind: input.input_kind,
      history,
      capabilities: setup.capabilities as never,
      breaker: deps.breakers.get(connectionId),
      totalTimeoutMs: setup.connection.isLocal ? 180_000 : 90_000,
    });
  } catch (err) {
    await deps.db.withUserTransaction(ctx.userId, (tx) =>
      tx.query(`UPDATE agent_runs SET status = 'failed', error_code = 'PROVIDER_ERROR', finished_at = now(), latency_ms = $3 WHERE id = $1 AND user_id = $2`, [setup.runId, tx.userId, Date.now() - started]),
    );
    throw err;
  }

  const res = baseResult('agent', coachMode, 'byom');
  res.run_id = setup.runId;
  res.status = result.status;
  res.contains_untrusted_content = result.containsUntrustedContent;
  res.message = result.summary ?? result.clarification?.question ?? result.errorMessage ?? (result.status === 'awaiting_confirmation' ? 'Please review and confirm.' : 'Done.');
  res.reply = res.message;
  for (const inv of result.invocations) {
    const data = (inv.result ?? {}) as { tool_invocation_id?: string; undo?: CoachUndoRef; approve_url?: string; proposal_id?: string; expires_at?: string };
    if (!TOOL_NAMES.includes(inv.toolName as ToolName)) continue;
    res.tool_calls.push({
      tool_invocation_id: typeof data.tool_invocation_id === 'string' ? data.tool_invocation_id : null,
      tool_name: inv.toolName as ToolName,
      status: inv.status === 'invalid_args' || inv.status === 'skipped' ? 'failed' : inv.status,
      risk_tier: (inv.effectiveTier ?? 0) as 0 | 1 | 2 | 3,
      summary: inv.error ? `${inv.error.code}: ${inv.error.message}` : inv.toolName.replace(/_/g, ' '),
      error_code: inv.error?.code ?? null,
    });
    if (isContractUndo(data.undo)) res.undo = data.undo;
    res.receipts = [
      ...(res.receipts ?? []),
      {
        index: res.receipts?.length ?? 0,
        domain: 'agent',
        clause: inv.toolName,
        status: inv.status === 'committed' || inv.status === 'executed' ? 'committed' : inv.status === 'awaiting_confirmation' ? 'needs_confirmation' : inv.status === 'proposal_created' ? 'staged' : 'failed',
        summary: inv.error ? `${inv.toolName}: ${inv.error.message}` : inv.toolName.replace(/_/g, ' '),
        undo: data.undo ? [data.undo] : [],
        ...(inv.error ? { error_code: inv.error.code } : {}),
      },
    ];
    if (data.undo) res.undo_all = [...(res.undo_all ?? []), data.undo];
    if (inv.status === 'proposal_created') {
      const args = (inv.args && typeof inv.args === 'object' ? inv.args : {}) as Record<string, unknown>;
      const card = proposalCard(inv.toolName as ToolName, args, data as Record<string, unknown>, typeof data.tool_invocation_id === 'string' ? data.tool_invocation_id : null);
      if (card) res.proposals.push(card);
    }
  }
  const allPendings: NonNullable<CommandResultDto['pending_confirmation']>[] = [];
  for (const pending of result.pendingConfirmations) {
    const data = (pending.result ?? {}) as { tool_invocation_id?: string; expires_at?: string };
    if (data.tool_invocation_id) {
      allPendings.push({
        tool_invocation_id: data.tool_invocation_id,
        tool_name: pending.toolName as ToolName,
        risk_tier: pending.effectiveTier === 1 ? 1 : 2,
        expires_at: data.expires_at ?? new Date(now.getTime() + 15 * 60_000).toISOString(),
        preview: (pending.result ?? {}) as Record<string, unknown>,
      });
    }
  }
  if (allPendings.length) {
    res.pending_confirmation = allPendings[0]!;
    res.pending_confirmations = allPendings;
  }
  if (result.clarification) res.clarification = { question: result.clarification.question, options: result.clarification.options.slice(0, 5), item_index: result.clarification.itemIndex ?? null };
  if (result.failedIntent) res.parsed_intent = { tool: result.failedIntent.toolName, args: result.failedIntent.args as Record<string, unknown> };
  res.cost = {
    basis: result.cost.costBasis,
    usd_micros: result.cost.costUsdMicros,
    input_tokens: result.usage?.inputTokens ?? null,
    output_tokens: result.usage?.outputTokens ?? null,
  };
  const tail = result.messages.filter((m) => m.role !== 'system').slice(-40);
  let planJson = JSON.stringify({ messages: tail });
  while (Buffer.byteLength(planJson, 'utf8') > 500_000 && tail.length > 0) {
    tail.shift();
    planJson = JSON.stringify({ messages: tail, truncated: true });
  }
  await deps.db.withUserTransaction(ctx.userId, (tx) =>
    tx.query(
      `UPDATE agent_runs SET status = $3, final_message = $4, plan_json = $5::jsonb, input_tokens = $6, output_tokens = $7, llm_call_count = $8,
              cost_usd_micros = $9, cost_basis = $10, latency_ms = $11, error_code = $12, contains_untrusted_content = $13,
              finished_at = CASE WHEN $3 IN ('running','awaiting_confirmation','awaiting_clarification') THEN NULL ELSE now() END
        WHERE id = $1 AND user_id = $2`,
      [
        setup.runId,
        tx.userId,
        result.status,
        res.message.slice(0, 4000),
        planJson,
        result.usage?.inputTokens ?? null,
        result.usage?.outputTokens ?? null,
        Math.min(result.llmCalls, 32767),
        result.cost.costBasis === 'unknown' ? null : result.cost.costUsdMicros,
        result.cost.costBasis,
        Date.now() - started,
        result.errorCode ?? null,
        result.containsUntrustedContent,
      ],
    ),
  );
  return res;
}
