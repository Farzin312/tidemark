/**
 * Activity feed (audit_events → ActivityItemDto), Inbox (notifications) + actions, Undo execution,
 * Settings read/update, MCP client list/revoke, and data export (CSV with formula neutralisation; JSON with
 * Open Food Facts (ODbL) rows isolated into their own attributed section).
 */
import { z } from 'zod/v4';
import { APP_UNDO_TOOLS, executeAppUndo } from './daily-log';
import { isMascotPreferenceKey, MASCOT_PREFERENCE_SCHEMAS, PreferenceUndoRef, UndoRef, type ActivityItemDto, type ActivityKind, type InboxItemDto, type McpClientDto, type SettingsDto } from '@cadence/contracts';
import { identityRepo, mcpRepo, type UserTx } from '@cadence/db';
import type { AppConfig } from '../config';
import type { ActorContext } from '../core';
import { audit, getProfileInfo } from '../core';
import { AppError, Errors } from '../errors';
import { toCsv } from '../util/csv';
import { toNum } from '../util/num';
import { isValidTimezone } from '../util/time';
import { deleteCardio, restoreCardio } from './cardio';
import { COACH_PROFILE_PREFS } from './coach-profile';
import { lockMascotPreferences, MASCOT_PREFERENCE_DEFAULTS, prepareMascotPreference } from './gamification';
import { decideGoal } from './goals';
import { HydrationTargetInput } from './hydration';
import { undoMeal } from './nutrition';
import { voidMeasurement } from './progress';
import { deleteSets, finishWorkout, undoTemplateChange } from './training';
import { getModelDefaults, setDefaultConnection } from './models';

const Uuid = z.uuid();

// ─────────────────────────────────────────── activity feed

interface AuditRowX {
  id: string;
  occurred_at: Date;
  actor_type: ActivityItemDto['actor_type'];
  action: string;
  outcome: ActivityItemDto['outcome'];
  entity_type: string | null;
  entity_id: string | null;
  metadata_json: Record<string, unknown> | null;
  client_name: string | null;
}

export const ActivityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.iso.datetime({ offset: true }).optional(),
  channel: z.enum(['manual', 'agent', 'mcp', 'system', 'all']).optional(),
  entity_type: z.string().max(64).optional(),
  /** Only events on this local day (user's timezone + day boundary). */
  date: z.iso.date().optional(),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

function activityKind(action: string, meta: Record<string, unknown>): ActivityKind {
  switch (action) {
    case 'meal_entry.create':
    case 'meal_entry.bulk':
      return 'meal_logged';
    case 'meal_entry.revise':
      return 'meal_revised';
    case 'meal_entry.undo':
      return 'meal_undone';
    case 'meal_entry.delete':
      return 'meal_deleted';
    case 'body_measurement.log':
      return meta.metric === 'body_weight' ? 'weight_logged' : 'measurement_logged';
    case 'body_measurement.void':
      return 'measurement_voided';
    case 'workout_session.start':
      return 'workout_started';
    case 'workout_session.finish':
      return 'workout_finished';
    case 'exercise_set.log':
    case 'exercise_set.complete':
      return 'sets_logged';
    case 'cardio_activity.log':
      return 'cardio_logged';
    case 'goal.proposed':
      return 'goal_proposed';
    case 'goal.activated':
      return 'goal_activated';
    case 'settings.update':
    case 'preference.update':
      return 'preference_changed';
    case 'food_alias.confirm':
      return 'alias_confirmed';
    case 'mcp_client.authorize':
      return 'mcp_client_authorized';
    default:
      if (action.startsWith('auth.') || action.startsWith('mcp_client.') || action.startsWith('mcp_token.')) return 'security_event';
      return 'other';
  }
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null;
}

function activityText(action: string, meta: Record<string, unknown>): { title: string; detail: string | null } {
  const kcal = toNum(meta.energy_kcal as string | number | null | undefined);
  switch (action) {
    case 'meal_entry.create':
      return { title: `Logged ${str(meta.meal_slot) ?? 'meal'}`, detail: [`${str(meta.item_count) ?? '?'} item(s)`, kcal !== null ? `${Math.round(kcal)} kcal` : null].filter(Boolean).join(' · ') };
    case 'meal_entry.bulk':
      return { title: `Bulk meal log (${str(meta.mode) ?? 'items'})`, detail: `${str(meta.count) ?? '0'} entr(ies)` };
    case 'meal_entry.revise':
      return { title: `Revised meal (rev #${str(meta.revision_number) ?? '?'})`, detail: str(meta.reason) };
    case 'meal_entry.undo':
      return { title: 'Undid a meal change', detail: str(meta.undid_revision) ? `revision #${str(meta.undid_revision)}` : null };
    case 'meal_entry.delete':
      return { title: 'Deleted a meal', detail: null };
    case 'body_measurement.log':
      return { title: `Logged ${(str(meta.metric) ?? 'measurement').replace(/_/g, ' ')}`, detail: `${str(meta.value) ?? '?'} ${str(meta.unit) ?? ''}`.trim() };
    case 'body_measurement.void':
      return { title: 'Removed a measurement', detail: str(meta.reason) };
    case 'workout_session.start':
      return { title: `Started workout${str(meta.title) ? `: ${str(meta.title)}` : ''}`, detail: null };
    case 'workout_session.finish':
      return { title: 'Finished workout', detail: meta.advanced === true ? 'Schedule advanced' : null };
    case 'exercise_set.log': {
      const prs = Array.isArray(meta.prs) ? meta.prs.length : 0;
      return { title: `Logged ${str(meta.count) ?? '?'} set(s)`, detail: prs ? `${prs} PR(s)` : null };
    }
    case 'cardio_activity.log':
      return { title: `Logged ${(str(meta.activity_type) ?? 'cardio').replace(/_/g, ' ')}`, detail: meta.duration_s ? `${Math.round(Number(meta.duration_s) / 60)} min` : null };
    case 'goal.proposed':
      return { title: withKind('Goal proposed', meta.kind), detail: 'Needs your approval' };
    case 'goal.activated':
      return { title: withKind('Goal activated', meta.kind), detail: null };
    case 'auth.login':
      return { title: 'Signed in', detail: str(meta.method) };
    default:
      return { title: humanizeAction(action), detail: null };
  }
}

/** "Goal proposed (nutrition targets)"; the parenthetical is omitted when the kind is missing or blank. */
function withKind(title: string, kind: unknown): string {
  const k = (str(kind) ?? '').replace(/_/g, ' ').trim();
  return k ? `${title} (${k})` : title;
}

const ACTION_VERBS: Readonly<Record<string, string>> = {
  log: 'logged', logged: 'logged', create: 'created', created: 'created', add: 'added', added: 'added',
  update: 'updated', updated: 'updated', delete: 'deleted', deleted: 'deleted', remove: 'removed', removed: 'removed',
  undo: 'undone', undone: 'undone', void: 'voided', voided: 'voided', archive: 'archived', archived: 'archived',
  propose: 'proposed', proposed: 'proposed', confirm: 'confirmed', confirmed: 'confirmed', reject: 'rejected', rejected: 'rejected',
  activate: 'activated', activated: 'activated', revoke: 'revoked', revoked: 'revoked', authorize: 'authorized', authorized: 'authorized',
  start: 'started', started: 'started', finish: 'finished', finished: 'finished', complete: 'completed', completed: 'completed',
  set_target: 'target set', set_total: 'total set', set_default: 'default set', install: 'installed', installed: 'installed',
  duplicate: 'duplicated', export: 'exported', import: 'imported', restore: 'restored', revise: 'revised', accept: 'accepted', dismiss: 'dismissed',
  snooze: 'snoozed', login: 'signed in', logout: 'signed out',
};
/** Entries the athlete logs: their create/log events read as "<Thing> logged". */
const LOGGED_SUBJECTS = new Set(['meal', 'meal entry', 'hydration', 'cardio', 'cardio activity', 'body measurement', 'measurement', 'exercise set', 'daily metric']);

/** Fallback receipt title for audit actions without a bespoke label: "hydration.log" → "Hydration logged". */
export function humanizeAction(action: string): string {
  const dot = action.lastIndexOf('.');
  const subject = (dot > 0 ? action.slice(0, dot) : action).replace(/[._]+/g, ' ').trim();
  const rawVerb = dot > 0 ? action.slice(dot + 1) : '';
  let verb = ACTION_VERBS[rawVerb] ?? rawVerb.replace(/_/g, ' ').trim();
  if ((rawVerb === 'create' || rawVerb === 'created') && LOGGED_SUBJECTS.has(subject)) verb = 'logged';
  const text = [subject, verb].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Activity';
}

function channelOf(actor: AuditRowX['actor_type']): ActivityItemDto['source_channel'] {
  return actor === 'user' ? 'manual' : actor === 'agent' ? 'agent' : actor === 'mcp_client' ? 'mcp' : 'system';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listActivity(tx: UserTx, now: Date, q: Partial<ActivityQuery> = {}): Promise<ActivityItemDto[]> {
  const limit = q.limit ?? 50;
  const actorFilter =
    q.channel && q.channel !== 'all' ? { manual: ['user'], agent: ['agent'], mcp: ['mcp_client'], system: ['system', 'admin'] }[q.channel] : null;
  const profile = q.date ? await getProfileInfo(tx) : null;
  const { rows } = await tx.query<AuditRowX>(
    `SELECT a.id, a.created_at AS occurred_at, a.actor_type, a.action, a.outcome, a.entity_type, a.entity_id::text AS entity_id, a.metadata_json, c.client_name
       FROM audit_events a LEFT JOIN mcp_oauth_clients c ON c.id = a.mcp_client_id
      WHERE a.user_id = $1 AND ($2::timestamptz IS NULL OR a.created_at < $2)
        AND ($3::text[] IS NULL OR a.actor_type = ANY($3)) AND ($4::text IS NULL OR a.entity_type = $4)
        AND ($6::date IS NULL OR ((a.created_at AT TIME ZONE $7::text) - make_interval(mins => $8::int))::date = $6::date)
        AND a.action NOT IN ('model_connection.probe')
      ORDER BY a.created_at DESC, a.id DESC LIMIT $5`,
    [tx.userId, q.before ?? null, actorFilter, q.entity_type ?? null, limit, q.date ?? null, profile?.timezone ?? 'UTC', profile?.dayBoundaryMinutes ?? 0],
  );
  // Undo is offered only on the most recent event for an entity (older undo refs are stale).
  const seen = new Set<string>();
  return rows.map((r) => {
    const meta = r.metadata_json ?? {};
    const key = r.entity_type && r.entity_id ? `${r.entity_type}:${r.entity_id}` : null;
    let undo: UndoRef | null = null;
    if (key && !seen.has(key) && r.outcome === 'success') {
      const parsed = UndoRef.safeParse(meta.undo);
      if (parsed.success && (!parsed.data.expires_at || new Date(parsed.data.expires_at) > now)) undo = parsed.data;
    }
    if (key) seen.add(key);
    const text = activityText(r.action, meta);
    return {
      id: r.id,
      occurred_at: r.occurred_at.toISOString(),
      kind: activityKind(r.action, meta),
      action: r.action,
      title: text.title,
      detail: text.detail || null,
      actor_type: r.actor_type,
      source_channel: channelOf(r.actor_type),
      mcp_client_name: r.client_name,
      entity_type: r.entity_type,
      entity_id: r.entity_id && UUID_RE.test(r.entity_id) ? r.entity_id : null,
      outcome: r.outcome,
      undo,
    };
  });
}

// ─────────────────────────────────────────── undo execution

const UndoArgs = {
  meals_undo: z.object({ meal_entry_id: Uuid, revision_number: z.number().int().min(1).optional() }),
  body_metrics_log: z.object({ op: z.literal('void'), measurement_id: Uuid, reason: z.string().max(200).default('undo') }),
  workout_log_sets: z.object({ op: z.literal('remove'), session_id: Uuid, remove_set_ids: z.array(Uuid).min(1).max(100) }),
  workout_finish: z.object({ session_id: Uuid, action: z.enum(['finish', 'abandon', 'reopen']) }),
  training_program_manage: z.object({ audit_event_id: Uuid }),
  cardio_log: z.object({ op: z.enum(['delete', 'restore']), cardio_activity_id: Uuid }),
} as const;

export const UndoRequest = z.object({ tool: z.union([UndoRef.shape.tool, z.enum(APP_UNDO_TOOLS), PreferenceUndoRef.shape.tool]), args: z.record(z.string(), z.unknown()) });
export type UndoRequest = z.infer<typeof UndoRequest>;

function parseArgs<S extends z.ZodType>(schema: S, args: unknown): z.infer<S> {
  const r = schema.safeParse(args);
  if (!r.success) throw Errors.validation(`Invalid undo arguments: ${r.error.issues[0]?.message ?? 'invalid'}`, r.error.issues[0]?.path.join('.'));
  return r.data;
}

export async function executeUndo(tx: UserTx, ctx: ActorContext, now: Date, req: UndoRequest): Promise<{ tool: UndoRequest['tool']; result: unknown }> {
  switch (req.tool) {
    case 'hydration_remove':
    case 'daily_metric_restore':
      return { tool: req.tool, result: await executeAppUndo(tx, ctx, now, req.tool, req.args) };
    case 'meals_undo': {
      const a = parseArgs(UndoArgs.meals_undo, req.args);
      return { tool: req.tool, result: await undoMeal(tx, ctx, now, a.meal_entry_id, a.revision_number) };
    }
    case 'body_metrics_log': {
      const a = parseArgs(UndoArgs.body_metrics_log, req.args);
      return { tool: req.tool, result: await voidMeasurement(tx, ctx, a.measurement_id, a.reason) };
    }
    case 'workout_log_sets': {
      const a = parseArgs(UndoArgs.workout_log_sets, req.args);
      return { tool: req.tool, result: await deleteSets(tx, ctx, a.session_id, a.remove_set_ids) };
    }
    case 'workout_finish': {
      const a = parseArgs(UndoArgs.workout_finish, req.args);
      return { tool: req.tool, result: await finishWorkout(tx, ctx, now, a.session_id, { action: a.action }) };
    }
    case 'training_program_manage': {
      const a = parseArgs(UndoArgs.training_program_manage, req.args);
      return { tool: req.tool, result: await undoTemplateChange(tx, ctx, now, a.audit_event_id) };
    }
    case 'cardio_log': {
      const a = parseArgs(UndoArgs.cardio_log, req.args);
      const result = a.op === 'delete' ? await deleteCardio(tx, ctx, a.cardio_activity_id) : await restoreCardio(tx, ctx, a.cardio_activity_id);
      return { tool: req.tool, result };
    }
    case 'preference_restore': {
      // Restores an allow-listed preference changed by the coach / MCP (`null` clears it back to the default).
      const a = parseArgs(PreferenceUndoRef.shape.args, req.args);
      const dot = a.key.indexOf('.');
      const namespace = a.key.slice(0, dot);
      const key = a.key.slice(dot + 1);
      if (dot <= 0 || isInternalPref(namespace, key)) throw Errors.forbidden(`Preference '${a.key}' is managed by the server`);
      if (a.value === null || a.value === undefined) {
        if (isMascotPreferenceKey(a.key)) await lockMascotPreferences(tx);
        await tx.query(`DELETE FROM preferences WHERE user_id = $1 AND namespace = $2 AND key = $3`, [tx.userId, namespace, key]);
      } else {
        const value = isMascotPreferenceKey(a.key) ? await prepareMascotPreference(tx, now, a.key, a.value) : a.value;
        const schema = KNOWN_PREFS[a.key];
        if (schema && !schema.safeParse(value).success) throw Errors.validation(`Invalid value for ${a.key}`, 'args.value');
        await identityRepo.setPreference(tx, namespace, key, value, 'user');
        a.value = value;
      }
      await audit(tx, ctx, { action: 'preference.restore', entityType: 'preference', entityId: null, metadata: { key: a.key } });
      return { tool: req.tool, result: { key: a.key, value: a.value ?? null } };
    }
  }
}

// ─────────────────────────────────────────── inbox

interface NotificationRowX {
  id: string;
  category: InboxItemDto['category'];
  status: InboxItemDto['status'];
  title: string;
  body: string | null;
  explain_why: string;
  action_json: Record<string, unknown> | null;
  created_at: Date;
  read_at: Date | null;
  snoozed_until: Date | null;
}

const N_COLS = 'id, category, status, title, body, explain_why, action_json, created_at, read_at, snoozed_until';

function toInboxDto(r: NotificationRowX, now: Date): InboxItemDto {
  const woke = r.status === 'snoozed' && r.snoozed_until !== null && r.snoozed_until <= now;
  return {
    id: r.id,
    category: r.category,
    status: woke ? 'delivered' : r.status,
    title: r.title,
    body: r.body,
    explain_why: r.explain_why,
    action: r.action_json,
    created_at: r.created_at.toISOString(),
    read_at: r.read_at ? r.read_at.toISOString() : null,
  };
}

export async function listInbox(tx: UserTx, now: Date, opts: { includeClosed?: boolean; limit?: number } = {}): Promise<InboxItemDto[]> {
  const { rows } = await tx.query<NotificationRowX>(
    `SELECT ${N_COLS} FROM notifications
      WHERE user_id = $1 AND channel = 'inbox'
        AND ($2::boolean OR (status IN ('pending','delivered','read') OR (status = 'snoozed' AND snoozed_until <= $3)))
        AND (expires_at IS NULL OR expires_at > $3 OR $2::boolean)
      ORDER BY (status = 'read'), created_at DESC LIMIT $4`,
    [tx.userId, opts.includeClosed === true, now, opts.limit ?? 50],
  );
  return rows.map((r) => toInboxDto(r, now));
}

export async function unreadInboxCount(tx: UserTx, now: Date): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND channel = 'inbox'
        AND (status IN ('pending','delivered') OR (status = 'snoozed' AND snoozed_until <= $2)) AND (expires_at IS NULL OR expires_at > $2)`,
    [tx.userId, now],
  );
  return rows[0]?.n ?? 0;
}

export const InboxActInput = z.object({
  action: z.enum(['read', 'dismiss', 'snooze', 'accept', 'reject']),
  snooze_until: z.iso.datetime({ offset: true }).optional(),
  snooze_hours: z.number().min(0.25).max(24 * 14).optional(),
});
export type InboxActInput = z.infer<typeof InboxActInput>;

export interface InboxHooks {
  /** Approve/reject a pending Tier-1/2 tool invocation (implemented by the command service). */
  confirmTool?: (tx: UserTx, toolInvocationId: string, decision: 'approve' | 'reject') => Promise<unknown>;
}

export async function actOnInbox(
  tx: UserTx,
  ctx: ActorContext,
  now: Date,
  id: string,
  input: InboxActInput,
  hooks: InboxHooks = {},
): Promise<{ item: InboxItemDto; result: unknown }> {
  if (ctx.actor !== 'user') throw Errors.forbidden('Only the account owner can act on inbox items');
  const { rows } = await tx.query<NotificationRowX>(`SELECT ${N_COLS} FROM notifications WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, tx.userId]);
  const n = rows[0];
  if (!n) throw Errors.notFound('Inbox item');
  let result: unknown = null;
  switch (input.action) {
    case 'read':
      await tx.query(`UPDATE notifications SET read_at = coalesce(read_at, $2), status = CASE WHEN status IN ('pending','delivered','snoozed') THEN 'read' ELSE status END, snoozed_until = CASE WHEN status = 'snoozed' THEN NULL ELSE snoozed_until END WHERE id = $1`, [id, now]);
      break;
    case 'dismiss':
      await tx.query(`UPDATE notifications SET status = 'dismissed', snoozed_until = NULL, read_at = coalesce(read_at, $2) WHERE id = $1`, [id, now]);
      break;
    case 'snooze': {
      const until = input.snooze_until ? new Date(input.snooze_until) : new Date(now.getTime() + (input.snooze_hours ?? 4) * 3_600_000);
      if (until <= now) throw Errors.validation('snooze_until must be in the future', 'snooze_until');
      await tx.query(`UPDATE notifications SET status = 'snoozed', snoozed_until = $2 WHERE id = $1`, [id, until]);
      break;
    }
    case 'accept':
    case 'reject': {
      if (n.status === 'acted' || n.status === 'dismissed') throw Errors.conflict('STATE_MISMATCH', `Inbox item is already ${n.status}`);
      const action = n.action_json ?? {};
      const decision = input.action === 'accept' ? 'approve' : 'reject';
      const type = typeof action.type === 'string' ? action.type : null;
      if (type === 'review_goal_proposal' && typeof action.goal_id === 'string') {
        result = await decideGoal(tx, ctx, action.goal_id, { decision });
      } else if ((type === 'confirm_tool' || type === 'confirm_proposal') && typeof action.tool_invocation_id === 'string') {
        if (!hooks.confirmTool) throw new AppError('INTERNAL', 'Tool confirmation is not wired', 500);
        result = await hooks.confirmTool(tx, action.tool_invocation_id, decision);
      } else {
        result = { navigate: typeof action.url === 'string' ? action.url : null, action_type: type };
      }
      await tx.query(
        `UPDATE notifications SET status = $2, snoozed_until = NULL, acted_at = coalesce(acted_at, $3), read_at = coalesce(read_at, $3) WHERE id = $1`,
        [id, input.action === 'accept' ? 'acted' : 'dismissed', now],
      );
      await audit(tx, ctx, { action: `inbox.${input.action}`, entityType: 'notification', entityId: id, metadata: { action_type: type } });
      break;
    }
  }
  const after = await tx.query<NotificationRowX>(`SELECT ${N_COLS} FROM notifications WHERE id = $1`, [id]);
  return { item: toInboxDto(after.rows[0]!, now), result };
}

// ─────────────────────────────────────────── settings

const COACH_MODES = ['quick_log', 'nutritionist', 'strength', 'analyst', 'meal_prep'] as const;

/** Known preference keys get typed validation; any other "namespace.key" is accepted as small JSON. */
const KNOWN_PREFS: Record<string, z.ZodType> = {
  ...MASCOT_PREFERENCE_SCHEMAS,
  ...Object.fromEntries(Object.entries(COACH_PROFILE_PREFS).map(([key, schema]) => [`coach_profile.${key}`, schema])),
  'ui.shell': z.enum(['atelier', 'chronicle']),
  'ui.theme': z.enum(['light', 'dark', 'system']),
  'ui.units': z.enum(['metric', 'imperial']),
  'ui.sound_effects': z.boolean(),
  'ui.mascot_enabled': z.boolean(),
  'units.fluid_unit': z.enum(['ml', 'fl oz']),
  'coach.default_mode': z.enum(COACH_MODES),
  'agent.auto_execute_tier1': z.boolean(),
  'hydration.target_ml': HydrationTargetInput,
  'training.rest_timer_s': z.number().int().min(0).max(900),
  'training.rest_timer_default_s': z.number().int().min(15).max(600),
  'notifications.daily_digest': z.boolean(),
  /** Owner opt-in: linked household profiles may use (never see or edit) the owner's own model connections. */
  'household.share_models': z.boolean(),
  /** Opt-in live voice call mode (BYOM). */
  'voice.call_enabled': z.boolean(),
  'voice.tts_mode': z.enum(['off', 'browser', 'provider']),
  'voice.auto_listen': z.boolean(),
  'voice.voice_name': z.string().trim().min(1).max(64),
  /** Reuse an OpenAI (`api.openai.com`) chat connection's key for Whisper STT / `gpt-4o-mini-tts` when no dedicated audio model exists. */
  'voice.reuse_openai_audio': z.boolean(),
};

const ProfilePatch = z.object({
  display_name: z.string().trim().min(1).max(80).nullable().optional(),
  timezone: z.string().max(64).optional(),
  locale: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/).optional(),
  unit_system: z.enum(['metric', 'imperial']).optional(),
  body_weight_unit: z.enum(['kg', 'lb', 'st']).optional(),
  load_unit: z.enum(['kg', 'lb']).optional(),
  length_unit: z.enum(['cm', 'in']).optional(),
  distance_unit: z.enum(['km', 'mi']).optional(),
  energy_unit: z.enum(['kcal', 'kJ']).optional(),
  week_start: z.number().int().min(1).max(7).optional(),
  day_boundary_minutes: z.number().int().min(0).max(360).optional(),
  birth_year: z.number().int().min(1900).max(2100).nullable().optional(),
  sex_for_energy_equations: z.enum(['male', 'female']).nullable().optional(),
  height_cm: z.number().min(50).max(272).nullable().optional(),
  activity_level: z.enum(['sedentary', 'light', 'moderate', 'active', 'very_active']).nullable().optional(),
  /** ISO instant when onboarding finished (`null` re-opens onboarding). Future instants are clamped to "now". */
  onboarding_completed_at: z.iso.datetime({ offset: true }).nullable().optional(),
});
export { ProfilePatch as ProfilePatchInput };

const ModelDefaultsPatch = z.object({
  chat: Uuid.nullable().optional(),
  stt: Uuid.nullable().optional(),
  tts: Uuid.nullable().optional(),
  vision: Uuid.nullable().optional(),
});

export const SettingsPatchInput = z.object({
  display_name: z.string().trim().min(1).max(80).nullable().optional(),
  timezone: z.string().max(64).optional(),
  profile: ProfilePatch.optional(),
  preferences: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,31}\.[a-z0-9_.]{1,64}$/), z.unknown()).optional(),
  ui: z
    .object({
      shell: z.enum(['atelier', 'chronicle']).optional(),
      theme: z.enum(['light', 'dark', 'system']).optional(),
      units: z.enum(['metric', 'imperial']).optional(),
      /** Celebration sounds for rings, medals and level-ups (UI-only). */
      sound_effects: z.boolean().optional(),
      /** Show the Tide mascot companion (UI-only). */
      mascot_enabled: z.boolean().optional(),
    })
    .optional(),
  coach: z.object({ default_mode: z.enum(COACH_MODES).optional() }).optional(),
  /** Default model connection per purpose (`null` clears the user's default). */
  model_defaults: ModelDefaultsPatch.optional(),
});
export type SettingsPatchInput = z.infer<typeof SettingsPatchInput>;

/** Server-managed namespaces/keys that the settings endpoint neither lists nor accepts. */
function isInternalPref(namespace: string, key: string): boolean {
  return (
    (namespace === 'hydration' && (key.startsWith('log.') || key.startsWith('day_'))) ||
    namespace === 'system' ||
    namespace === 'internal' ||
    // Household link halves are written only by AuthService (create / unlink); a user-writable link would let anyone
    // claim (or forge) membership of a household.
    (namespace === 'household' && key !== 'share_models')
  );
}

export async function getSettings(tx: UserTx, config: AppConfig): Promise<SettingsDto> {
  const user = await identityRepo.getCurrentUser(tx);
  const profile = await identityRepo.getProfile(tx);
  if (!user || !profile) throw Errors.unauthenticated();
  const prefs = await identityRepo.listPreferences(tx);
  const consents = await identityRepo.currentConsents(tx);
  const preferences: Record<string, unknown> = { ...MASCOT_PREFERENCE_DEFAULTS };
  for (const p of prefs) if (!isInternalPref(p.namespace, p.key)) preferences[`${p.namespace}.${p.key}`] = p.value_json;
  return {
    account: {
      user_id: user.id,
      email: user.email,
      role: user.role,
      status: user.status,
      created_at: user.created_at.toISOString(),
      last_login_at: user.last_login_at ? user.last_login_at.toISOString() : null,
    },
    profile: {
      display_name: profile.display_name,
      timezone: profile.timezone,
      locale: profile.locale,
      unit_system: profile.unit_system,
      body_weight_unit: profile.body_weight_unit,
      load_unit: profile.load_unit,
      length_unit: profile.length_unit,
      distance_unit: profile.distance_unit,
      energy_unit: profile.energy_unit,
      week_start: profile.week_start,
      day_boundary_minutes: profile.day_boundary_minutes,
      birth_year: profile.birth_year,
      sex_for_energy_equations: profile.sex_for_energy_equations,
      height_cm: toNum(profile.height_cm),
      activity_level: (profile.activity_level as SettingsDto['profile']['activity_level']) ?? null,
      onboarding_completed_at: profile.onboarding_completed_at ? profile.onboarding_completed_at.toISOString() : null,
    },
    preferences,
    consents: consents.map((c) => ({
      consent_type: c.consent_type,
      subject_id: c.subject_id,
      decision: c.decision,
      policy_version: c.policy_version,
      decided_at: c.created_at.toISOString(),
    })),
    model_defaults: await getModelDefaults(tx),
    instance: {
      mode: config.mode,
      public_url: config.publicUrl,
      off_enabled: config.offEnabled,
      usda_api_configured: Boolean(config.usdaApiKey),
      version: config.version,
    },
  };
}

export async function updateSettings(tx: UserTx, ctx: ActorContext, now: Date, config: AppConfig, input: SettingsPatchInput): Promise<SettingsDto> {
  if (ctx.actor !== 'user') throw Errors.forbidden('Settings can only be changed by the account owner');
  const profile: Record<string, unknown> = { ...(input.profile ?? {}) };
  if (input.display_name !== undefined) profile.display_name = input.display_name;
  if (input.timezone !== undefined) profile.timezone = input.timezone;
  if (typeof profile.timezone === 'string' && !isValidTimezone(profile.timezone)) throw Errors.validation(`Unknown IANA timezone '${profile.timezone}'`, 'timezone');

  const prefs: Record<string, unknown> = { ...(input.preferences ?? {}) };
  if (input.ui?.shell) prefs['ui.shell'] = input.ui.shell;
  if (input.ui?.theme) prefs['ui.theme'] = input.ui.theme;
  if (input.ui?.units) prefs['ui.units'] = input.ui.units;
  if (input.ui?.sound_effects !== undefined) prefs['ui.sound_effects'] = input.ui.sound_effects;
  if (input.ui?.mascot_enabled !== undefined) prefs['ui.mascot_enabled'] = input.ui.mascot_enabled;
  if (input.coach?.default_mode) prefs['coach.default_mode'] = input.coach.default_mode;

  // ui.units mirrors the profile unit system (and its derived display units) so server-side formatting follows the UI.
  const units = prefs['ui.units'];
  if ((units === 'metric' || units === 'imperial') && profile.unit_system === undefined) {
    profile.unit_system = units;
    if (units === 'imperial') Object.assign(profile, { body_weight_unit: profile.body_weight_unit ?? 'lb', load_unit: profile.load_unit ?? 'lb', length_unit: profile.length_unit ?? 'in', distance_unit: profile.distance_unit ?? 'mi' });
    else Object.assign(profile, { body_weight_unit: profile.body_weight_unit ?? 'kg', load_unit: profile.load_unit ?? 'kg', length_unit: profile.length_unit ?? 'cm', distance_unit: profile.distance_unit ?? 'km' });
  }

  // The fluid unit follows a unit-system switch (imperial → fl oz, metric → ml) unless this same patch sets it explicitly.
  const nextSystem = profile.unit_system;
  if ((nextSystem === 'metric' || nextSystem === 'imperial') && !Object.hasOwn(prefs, 'units.fluid_unit')) {
    const current = await identityRepo.getProfile(tx);
    if (!current || current.unit_system !== nextSystem) prefs['units.fluid_unit'] = nextSystem === 'imperial' ? 'fl oz' : 'ml';
  }

  const changedPrefs: string[] = [];
  for (const [flat, rawValue] of Object.entries(prefs)) {
    const dot = flat.indexOf('.');
    const namespace = flat.slice(0, dot);
    const key = flat.slice(dot + 1);
    if (dot <= 0 || !key) throw Errors.validation(`Preference key '${flat}' must be "namespace.key"`, `preferences.${flat}`);
    if (isInternalPref(namespace, key)) throw Errors.forbidden(`Preference '${flat}' is managed by the server`);
    const schema = KNOWN_PREFS[flat];
    let value = rawValue;
    if (isMascotPreferenceKey(flat)) {
      value = await prepareMascotPreference(tx, now, flat, value);
    } else if (schema) {
      const r = schema.safeParse(value);
      if (!r.success) throw Errors.validation(`Invalid value for ${flat}: ${r.error.issues[0]?.message ?? 'invalid'}`, `preferences.${flat}`);
    }
    const json = JSON.stringify(value ?? null);
    if (json.length > 4000) throw Errors.validation(`Preference '${flat}' is too large`, `preferences.${flat}`);
    await identityRepo.setPreference(tx, namespace, key, value ?? null, 'user');
    changedPrefs.push(flat);
  }

  if (typeof profile.onboarding_completed_at === 'string') {
    const at = new Date(profile.onboarding_completed_at);
    profile.onboarding_completed_at = at.getTime() > Date.now() ? new Date() : at;
  }

  // setDefaultConnection audits each change itself (model_connection.set_default).
  for (const purpose of ['chat', 'stt', 'tts', 'vision'] as const) {
    const id = input.model_defaults?.[purpose];
    if (id !== undefined) await setDefaultConnection(tx, ctx, purpose, id);
  }

  const profileKeys = Object.keys(profile).filter((k) => profile[k] !== undefined);
  if (profileKeys.length) await identityRepo.updateProfile(tx, profile as Parameters<typeof identityRepo.updateProfile>[1]);
  if (profileKeys.length || changedPrefs.length) {
    await audit(tx, ctx, { action: 'settings.update', entityType: 'profile', entityId: null, metadata: { profile_fields: profileKeys, preferences: changedPrefs } });
  }
  return getSettings(tx, config);
}

// ─────────────────────────────────────────── MCP clients (user view)

export async function listMcpClients(tx: UserTx): Promise<McpClientDto[]> {
  const rows = await mcpRepo.listAuthorizedClients(tx);
  const { rows: auth } = await tx.query<{ client_id: string; authorized_at: Date }>(
    `SELECT client_id, min(created_at) AS authorized_at FROM mcp_tokens WHERE user_id = $1 GROUP BY client_id`,
    [tx.userId],
  );
  const authorizedAt = new Map(auth.map((a) => [a.client_id, a.authorized_at]));
  return rows.map(({ client, scopes, last_used_at, active_tokens }) => {
    const hosts = new Set<string>();
    for (const u of client.redirect_uris) {
      try {
        hosts.add(new URL(u).host);
      } catch {
        /* ignore malformed legacy rows */
      }
    }
    const at = authorizedAt.get(client.id);
    return {
      id: client.id,
      client_id: client.client_id,
      client_name: client.client_name,
      client_name_verified: false as const,
      client_uri: client.client_uri,
      redirect_hosts: [...hosts],
      registration_type: client.registration_type,
      status: client.status,
      granted_scopes: scopes as McpClientDto['granted_scopes'],
      active_token_count: active_tokens,
      last_used_at: (last_used_at ?? client.last_used_at)?.toISOString() ?? null,
      authorized_at: at ? at.toISOString() : null,
      created_at: client.created_at.toISOString(),
    };
  });
}

export async function revokeMcpClient(tx: UserTx, ctx: ActorContext, clientUuid: string): Promise<{ id: string; revoked_tokens: number }> {
  if (ctx.actor !== 'user') throw Errors.forbidden('Only the account owner can revoke MCP clients');
  const n = await mcpRepo.revokeClientForUser(tx, clientUuid, 'user_revoked');
  if (n === 0) throw Errors.notFound('Authorized MCP client');
  await identityRepo.recordConsent(tx, {
    consentType: 'mcp_client_authorization',
    subjectType: 'mcp_oauth_client',
    subjectId: clientUuid,
    decision: 'revoked',
    policyVersion: 'mcp-consent@1',
    sourceChannel: 'ui',
  });
  await audit(tx, ctx, { action: 'mcp_client.revoke', entityType: 'mcp_oauth_client', entityId: clientUuid, metadata: { revoked_tokens: n } });
  return { id: clientUuid, revoked_tokens: n };
}

// ─────────────────────────────────────────── export

export const ExportQuery = z.object({
  kind: z.enum(['meals', 'workouts', 'body', 'cardio']).default('meals'),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
export type ExportQuery = z.infer<typeof ExportQuery>;

export interface CsvExport {
  filename: string;
  content: string;
}

type Cell = string | number | boolean | null;

function n2(v: string | number | null | undefined): number | null {
  return toNum(v);
}

interface ExportItemRow {
  item_id: string;
  meal_entry_id: string;
  logged_date: string;
  logged_at: Date;
  meal_slot: string;
  title: string | null;
  position: number;
  grams: string;
  quantity_original: string;
  unit_original: string;
  preparation_state: string;
  energy_kcal: string | null;
  protein_g: string | null;
  carbohydrate_g: string | null;
  fat_g: string | null;
  fiber_g: string | null;
  odbl: boolean;
  snapshot: { food_name?: string; brand?: string | null; source?: { source_type?: string; license?: string; external_id?: string | null; version?: string; attribution?: string } } & Record<string, unknown>;
}

async function exportMealItems(tx: UserTx, from: string | null, to: string | null): Promise<ExportItemRow[]> {
  const { rows } = await tx.query<ExportItemRow>(
    `SELECT i.id AS item_id, e.id AS meal_entry_id, to_char(e.logged_date, 'YYYY-MM-DD') AS logged_date, e.logged_at, e.meal_slot, e.title, i.position,
            i.grams, i.quantity_original, i.unit_original, i.preparation_state, i.energy_kcal, i.protein_g, i.carbohydrate_g, i.fat_g, i.fiber_g,
            i.nutrient_snapshot_json AS snapshot, coalesce(fs.license = 'odbl' OR fs.derived_from_odbl, false) AS odbl
       FROM meal_entries e JOIN meal_entry_items i ON i.meal_entry_id = e.id AND i.user_id = e.user_id
       LEFT JOIN food_sources fs ON fs.id = (i.nutrient_snapshot_json->'source'->>'food_source_id')::uuid
      WHERE e.user_id = $1 AND e.status = 'active' AND i.status = 'active'
        AND ($2::date IS NULL OR e.logged_date >= $2) AND ($3::date IS NULL OR e.logged_date <= $3)
      ORDER BY e.logged_date, e.logged_at, e.id, i.position`,
    [tx.userId, from, to],
  );
  return rows;
}

export async function exportCsv(tx: UserTx, ctx: ActorContext, q: ExportQuery): Promise<CsvExport> {
  const from = q.from ?? null;
  const to = q.to ?? null;
  let header: string[];
  let rows: Cell[][];
  switch (q.kind) {
    case 'meals': {
      header = ['date', 'logged_at', 'meal_slot', 'meal_title', 'food', 'brand', 'quantity', 'unit', 'grams', 'preparation_state', 'energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g', 'fiber_g', 'source_type', 'license'];
      const items = await exportMealItems(tx, from, to);
      // null nutrient values stay empty cells (unknown), never 0.
      rows = items.map((i) => [
        i.logged_date,
        i.logged_at.toISOString(),
        i.meal_slot,
        i.title,
        i.snapshot.food_name ?? null,
        i.snapshot.brand ?? null,
        n2(i.quantity_original),
        i.unit_original,
        n2(i.grams),
        i.preparation_state,
        n2(i.energy_kcal),
        n2(i.protein_g),
        n2(i.carbohydrate_g),
        n2(i.fat_g),
        n2(i.fiber_g),
        i.snapshot.source?.source_type ?? null,
        i.snapshot.source?.license ?? null,
      ]);
      break;
    }
    case 'workouts': {
      header = ['date', 'session_title', 'session_status', 'exercise', 'block', 'set', 'set_type', 'load_mode', 'input_load', 'input_unit', 'effective_load_kg', 'reps', 'rir', 'duration_s', 'completed', 'e1rm_kg', 'pr_flags', 'notes'];
      const { rows: r } = await tx.query<Record<string, string | number | boolean | null | string[]>>(
        `SELECT to_char(s.local_date, 'YYYY-MM-DD') AS date, s.title, s.status, x.name AS exercise, es.block_index, es.set_index, es.set_type, es.load_mode,
                es.input_load, es.input_unit, es.effective_load_kg, es.reps, es.rir, es.duration_s, es.is_completed, es.e1rm_kg, es.pr_flags, es.notes
           FROM workout_sessions s JOIN exercise_sets es ON es.session_id = s.id AND es.user_id = s.user_id JOIN exercises x ON x.id = es.exercise_id
          WHERE s.user_id = $1 AND s.status <> 'deleted' AND ($2::date IS NULL OR s.local_date >= $2) AND ($3::date IS NULL OR s.local_date <= $3)
          ORDER BY s.local_date, s.started_at, es.block_index, es.set_index`,
        [tx.userId, from, to],
      );
      rows = r.map((x) => [
        x.date as string,
        x.title as string | null,
        x.status as string,
        x.exercise as string,
        x.block_index as number,
        x.set_index as number,
        x.set_type as string,
        x.load_mode as string,
        n2(x.input_load as string | null),
        x.input_unit as string | null,
        n2(x.effective_load_kg as string | null) === null ? null : Math.round(n2(x.effective_load_kg as string)! * 1000) / 1000,
        x.reps as number | null,
        n2(x.rir as string | null),
        x.duration_s as number | null,
        x.is_completed as boolean,
        n2(x.e1rm_kg as string | null),
        Array.isArray(x.pr_flags) ? x.pr_flags.join('|') : null,
        x.notes as string | null,
      ]);
      break;
    }
    case 'body': {
      header = ['date', 'measured_at', 'metric', 'value', 'unit', 'input_value', 'input_unit', 'side', 'source_channel', 'notes'];
      const { rows: r } = await tx.query<{ date: string; measured_at: Date; metric: string; value_canonical: string; canonical_unit: string; input_value: string; input_unit: string; side: string; source_channel: string; notes: string | null }>(
        `SELECT to_char(local_date, 'YYYY-MM-DD') AS date, measured_at, metric, value_canonical, canonical_unit, input_value, input_unit, side, source_channel, notes
           FROM body_measurements WHERE user_id = $1 AND status = 'active' AND ($2::date IS NULL OR local_date >= $2) AND ($3::date IS NULL OR local_date <= $3)
          ORDER BY measured_at`,
        [tx.userId, from, to],
      );
      rows = r.map((x) => [x.date, x.measured_at.toISOString(), x.metric, n2(x.value_canonical), x.canonical_unit, n2(x.input_value), x.input_unit, x.side, x.source_channel, x.notes]);
      break;
    }
    case 'cardio': {
      header = ['date', 'started_at', 'activity_type', 'duration_s', 'distance_m', 'avg_pace_s_per_km', 'avg_heart_rate', 'max_heart_rate', 'energy_kcal_estimate', 'energy_estimate_method', 'rpe', 'notes'];
      const { rows: r } = await tx.query<{ date: string; started_at: Date; activity_type: string; duration_s: number; distance_m: string | null; avg_pace_s_per_km: string | null; avg_heart_rate: number | null; max_heart_rate: number | null; energy_kcal_estimate: string | null; energy_estimate_method: string | null; rpe: string | null; notes: string | null }>(
        `SELECT to_char(local_date, 'YYYY-MM-DD') AS date, started_at, activity_type, duration_s, distance_m, avg_pace_s_per_km, avg_heart_rate, max_heart_rate,
                energy_kcal_estimate, energy_estimate_method, rpe, notes
           FROM cardio_activities WHERE user_id = $1 AND status = 'active' AND ($2::date IS NULL OR local_date >= $2) AND ($3::date IS NULL OR local_date <= $3)
          ORDER BY started_at`,
        [tx.userId, from, to],
      );
      rows = r.map((x) => [x.date, x.started_at.toISOString(), x.activity_type, x.duration_s, n2(x.distance_m), n2(x.avg_pace_s_per_km), x.avg_heart_rate, x.max_heart_rate, n2(x.energy_kcal_estimate), x.energy_estimate_method, n2(x.rpe), x.notes]);
      break;
    }
  }
  await audit(tx, ctx, { action: 'export.csv', entityType: null, entityId: null, metadata: { kind: q.kind, rows: rows.length, from, to } });
  const span = `${from ?? 'all'}_${to ?? 'now'}`;
  return { filename: `cadence-${q.kind}-${span}.csv`, content: toCsv(header, rows) };
}

export const ODBL_NOTICE =
  'Contains information from Open Food Facts (https://world.openfoodfacts.org), which is made available here under the Open Database License (ODbL) v1.0 (https://opendatacommons.org/licenses/odbl/1-0/). Individual contents are under the Database Contents License.';

export interface JsonExport {
  format: 'cadence.export';
  version: 1;
  exported_at: string;
  instance_version: string;
  /** Licence of `data`: the user's own records plus CC0/user-licensed nutrient snapshots. */
  data_license: 'user_owned_with_cc0_nutrients';
  data: Record<string, unknown>;
  /** Open Food Facts-derived rows, isolated so the ODbL share-alike obligations attach only to this section. */
  odbl_open_food_facts: { license: 'ODbL-1.0'; notice: string; attribution: string; items: Record<string, unknown>[]; foods: Record<string, unknown>[] };
}

export async function exportJson(tx: UserTx, ctx: ActorContext, config: AppConfig, now: Date, q: { from?: string | undefined; to?: string | undefined } = {}): Promise<JsonExport> {
  const from = q.from ?? null;
  const to = q.to ?? null;
  const items = await exportMealItems(tx, from, to);
  const meals = new Map<string, { id: string; logged_date: string; logged_at: string; meal_slot: string; title: string | null; items: Record<string, unknown>[] }>();
  const odblItems: Record<string, unknown>[] = [];
  for (const i of items) {
    let m = meals.get(i.meal_entry_id);
    if (!m) {
      m = { id: i.meal_entry_id, logged_date: i.logged_date, logged_at: i.logged_at.toISOString(), meal_slot: i.meal_slot, title: i.title, items: [] };
      meals.set(i.meal_entry_id, m);
    }
    const base = { item_id: i.item_id, position: i.position, quantity: n2(i.quantity_original), unit: i.unit_original, grams: n2(i.grams), preparation_state: i.preparation_state };
    if (i.odbl || i.snapshot.source?.license === 'odbl' || i.snapshot.source?.source_type === 'open_food_facts') {
      m.items.push({ ...base, source_license: 'odbl', odbl_ref: i.item_id });
      odblItems.push({
        item_id: i.item_id,
        meal_entry_id: i.meal_entry_id,
        food_name: i.snapshot.food_name ?? null,
        brand: i.snapshot.brand ?? null,
        barcode: i.snapshot.source?.external_id ?? null,
        source_version: i.snapshot.source?.version ?? null,
        energy_kcal: n2(i.energy_kcal),
        protein_g: n2(i.protein_g),
        carbohydrate_g: n2(i.carbohydrate_g),
        fat_g: n2(i.fat_g),
        fiber_g: n2(i.fiber_g),
        nutrient_snapshot: i.snapshot,
      });
    } else {
      m.items.push({
        ...base,
        food_name: i.snapshot.food_name ?? null,
        brand: i.snapshot.brand ?? null,
        energy_kcal: n2(i.energy_kcal),
        protein_g: n2(i.protein_g),
        carbohydrate_g: n2(i.carbohydrate_g),
        fat_g: n2(i.fat_g),
        fiber_g: n2(i.fiber_g),
        source: i.snapshot.source ?? null,
        nutrient_snapshot: i.snapshot,
      });
    }
  }

  const dateFilter = (col: string) => `($2::date IS NULL OR ${col} >= $2) AND ($3::date IS NULL OR ${col} <= $3)`;
  const params = [tx.userId, from, to];
  const body = await tx.query(
    `SELECT id, metric, measured_at, to_char(local_date,'YYYY-MM-DD') AS local_date, value_canonical::float8 AS value, canonical_unit AS unit, input_value::float8 AS input_value, input_unit, side, context_json AS context, notes
       FROM body_measurements WHERE user_id = $1 AND status = 'active' AND ${dateFilter('local_date')} ORDER BY measured_at`,
    params,
  );
  const sessions = await tx.query(
    `SELECT s.id, s.title, s.status, to_char(s.local_date,'YYYY-MM-DD') AS local_date, s.started_at, s.ended_at, s.template_id, s.cycle_position,
            coalesce(json_agg(json_build_object('id', es.id, 'exercise', x.name, 'block_index', es.block_index, 'set_index', es.set_index, 'set_type', es.set_type,
              'load_mode', es.load_mode, 'input_load', es.input_load::float8, 'input_unit', es.input_unit, 'effective_load_kg', es.effective_load_kg::float8,
              'reps', es.reps, 'rir', es.rir::float8, 'duration_s', es.duration_s, 'is_completed', es.is_completed, 'e1rm_kg', es.e1rm_kg::float8, 'pr_flags', es.pr_flags)
              ORDER BY es.block_index, es.set_index) FILTER (WHERE es.id IS NOT NULL), '[]') AS sets
       FROM workout_sessions s LEFT JOIN exercise_sets es ON es.session_id = s.id AND es.user_id = s.user_id LEFT JOIN exercises x ON x.id = es.exercise_id
      WHERE s.user_id = $1 AND s.status <> 'deleted' AND ${dateFilter('s.local_date')}
      GROUP BY s.id ORDER BY s.local_date, s.started_at`,
    params,
  );
  const cardio = await tx.query(
    `SELECT id, activity_type, to_char(local_date,'YYYY-MM-DD') AS local_date, started_at, duration_s, distance_m::float8 AS distance_m, avg_pace_s_per_km::float8 AS avg_pace_s_per_km,
            avg_heart_rate, max_heart_rate, energy_kcal_estimate::float8 AS energy_kcal_estimate, energy_estimate_method, rpe::float8 AS rpe, notes
       FROM cardio_activities WHERE user_id = $1 AND status = 'active' AND ${dateFilter('local_date')} ORDER BY started_at`,
    params,
  );
  const goals = await tx.query(
    `SELECT id, kind, status, to_char(effective_from,'YYYY-MM-DD') AS effective_from, to_char(effective_to,'YYYY-MM-DD') AS effective_to,
            target_weight_kg::float8 AS target_weight_kg, energy_kcal::float8 AS energy_kcal, protein_g::float8 AS protein_g, carbohydrate_g::float8 AS carbohydrate_g,
            fat_g::float8 AS fat_g, target_json, rationale, created_at
       FROM goals WHERE user_id = $1 ORDER BY effective_from`,
    [tx.userId],
  );
  const foods = await tx.query<{ id: string; name: string; brand_name: string | null; kind: string; preparation_state: string; license: string | null; odbl: boolean; source_type: string | null; per_100g: Record<string, unknown> | null }>(
    `SELECT f.id, f.name, f.brand_name, f.kind, f.preparation_state, fs.license, coalesce(fs.license = 'odbl' OR fs.derived_from_odbl, false) AS odbl, fs.source_type,
            jsonb_build_object('energy_kcal', fn.energy_kcal::float8, 'protein_g', fn.protein_g::float8, 'carbohydrate_g', fn.carbohydrate_g::float8, 'fat_g', fn.fat_g::float8) AS per_100g
       FROM foods f LEFT JOIN food_nutrients fn ON fn.food_id = f.id AND fn.is_current LEFT JOIN food_sources fs ON fs.id = fn.food_source_id
      WHERE f.user_id = $1 OR (fs.source_type = 'open_food_facts' AND f.id IN (SELECT food_id FROM meal_entry_items WHERE user_id = $1 AND food_id IS NOT NULL))
      ORDER BY f.name`,
    [tx.userId],
  );
  const ownFoods = foods.rows.filter((f) => !f.odbl);
  const odblFoods = foods.rows.filter((f) => f.odbl);
  const recipes = await tx.query(
    `SELECT id, name, description, servings::float8 AS servings, total_cooked_weight_g::float8 AS total_cooked_weight_g, version, created_at FROM recipes WHERE user_id = $1 ORDER BY name`,
    [tx.userId],
  );
  const settings = await getSettings(tx, config);

  await audit(tx, ctx, { action: 'export.json', entityType: null, entityId: null, metadata: { meals: meals.size, odbl_items: odblItems.length, from, to } });
  return {
    format: 'cadence.export',
    version: 1,
    exported_at: now.toISOString(),
    instance_version: config.version,
    data_license: 'user_owned_with_cc0_nutrients',
    data: {
      profile: settings.profile,
      preferences: settings.preferences,
      meals: [...meals.values()],
      body_measurements: body.rows,
      workouts: sessions.rows,
      cardio: cardio.rows,
      goals: goals.rows,
      recipes: recipes.rows,
      custom_foods: ownFoods,
    },
    odbl_open_food_facts: {
      license: 'ODbL-1.0',
      notice: ODBL_NOTICE,
      attribution: '© Open Food Facts contributors',
      items: odblItems,
      foods: odblFoods,
    },
  };
}
