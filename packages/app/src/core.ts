/**
 * Shared application plumbing: actor context, dependency bag, profile lookup, audit, idempotency,
 * tool-invocation bookkeeping and opaque tokens. Every service receives a `UserTx` from `ScopedDb`.
 */
import { randomBytes } from 'node:crypto';
import type { UndoRef } from '@cadence/contracts';
import { canonicalJson, generateOpaqueToken, hashToken, requestHash, type Keyring } from '@cadence/crypto';
import type { ScopedDb, UserTx } from '@cadence/db';
import type { OpenFoodFactsClient, UsdaFdcClient } from '@cadence/food-sources';
import type { AppConfig } from './config';
import { AppError, Errors } from './errors';
import { localDate } from './util/time';

export type Actor = 'user' | 'agent' | 'mcp_client';
export type Channel = 'manual' | 'agent' | 'mcp';

export interface ActorContext {
  readonly userId: string;
  readonly actor: Actor;
  readonly channel: Channel;
  readonly agentRunId?: string | null;
  readonly mcpClientRowId?: string | null;
  readonly requestId?: string;
}

export function userCtx(userId: string): ActorContext {
  return { userId, actor: 'user', channel: 'manual' };
}

export interface AppDeps {
  readonly db: ScopedDb;
  readonly config: AppConfig;
  readonly keyring: Keyring | null;
  readonly off: OpenFoodFactsClient | null;
  /** USDA FoodData Central text search (read-only runtime candidates); present only when `USDA_FDC_API_KEY` is set. */
  readonly usda?: UsdaFdcClient | null;
  readonly now: () => Date;
}

/** UUIDv7 (time-ordered, RFC 9562 variant) for rows whose id is needed before insert (AAD binding etc.). */
export function uuidv7(now: number = Date.now()): string {
  const b = randomBytes(16);
  const ts = BigInt(now);
  for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = 0x70 | (b[6]! & 0x0f);
  b[8] = 0x80 | (b[8]! & 0x3f);
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value: string, entity: string): void {
  if (!UUID_RE.test(value)) throw Errors.notFound(entity);
}

// ─────────────────────────────────────────── profile

export interface ProfileInfo {
  timezone: string;
  dayBoundaryMinutes: number;
  weekStart: number;
  displayName: string | null;
  unitSystem: 'metric' | 'imperial';
  loadUnit: 'kg' | 'lb';
  bodyWeightUnit: 'kg' | 'lb' | 'st';
  distanceUnit: 'km' | 'mi';
  energyUnit: 'kcal' | 'kJ';
  birthYear: number | null;
  sex: 'male' | 'female' | null;
  heightCm: number | null;
  activityLevel: string | null;
}

export async function getProfileInfo(tx: UserTx): Promise<ProfileInfo> {
  const { rows } = await tx.query<{
    timezone: string;
    day_boundary_minutes: number;
    week_start: number;
    display_name: string | null;
    unit_system: 'metric' | 'imperial';
    load_unit: 'kg' | 'lb';
    body_weight_unit: 'kg' | 'lb' | 'st';
    distance_unit: 'km' | 'mi';
    energy_unit: 'kcal' | 'kJ';
    birth_year: number | null;
    sex_for_energy_equations: 'male' | 'female' | null;
    height_cm: string | null;
    activity_level: string | null;
  }>(
    `SELECT timezone, day_boundary_minutes, week_start, display_name, unit_system, load_unit, body_weight_unit, distance_unit, energy_unit,
            birth_year, sex_for_energy_equations, height_cm, activity_level
       FROM profiles WHERE user_id = $1`,
    [tx.userId],
  );
  const p = rows[0];
  if (!p) {
    return {
      timezone: 'UTC', dayBoundaryMinutes: 0, weekStart: 1, displayName: null, unitSystem: 'metric', loadUnit: 'kg', bodyWeightUnit: 'kg', distanceUnit: 'km',
      energyUnit: 'kcal', birthYear: null, sex: null, heightCm: null, activityLevel: null,
    };
  }
  return {
    timezone: p.timezone,
    dayBoundaryMinutes: p.day_boundary_minutes,
    weekStart: p.week_start,
    displayName: p.display_name,
    unitSystem: p.unit_system,
    loadUnit: p.load_unit,
    bodyWeightUnit: p.body_weight_unit,
    distanceUnit: p.distance_unit,
    energyUnit: p.energy_unit,
    birthYear: p.birth_year,
    sex: p.sex_for_energy_equations,
    heightCm: p.height_cm === null ? null : Number(p.height_cm),
    activityLevel: p.activity_level,
  };
}

export function todayFor(profile: ProfileInfo, now: Date): string {
  return localDate(profile.timezone, now, profile.dayBoundaryMinutes);
}

export async function getPreferenceValue<T>(tx: UserTx, namespace: string, key: string): Promise<T | undefined> {
  const { rows } = await tx.query<{ value_json: T }>(
    `SELECT value_json FROM preferences WHERE user_id = $1 AND namespace = $2 AND key = $3`,
    [tx.userId, namespace, key],
  );
  return rows[0]?.value_json;
}

export async function setPreferenceValue(tx: UserTx, namespace: string, key: string, value: unknown, by: Actor | 'system' = 'user'): Promise<void> {
  await tx.query(
    `INSERT INTO preferences (user_id, namespace, key, value_json, updated_by)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (user_id, namespace, key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by`,
    [tx.userId, namespace, key, JSON.stringify(value), by],
  );
}

// ─────────────────────────────────────────── audit

export interface AuditInput {
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  outcome?: 'success' | 'denied' | 'failed';
  metadata?: Record<string, unknown>;
  toolInvocationId?: string | null;
}

export async function audit(tx: UserTx, ctx: ActorContext, a: AuditInput): Promise<string> {
  const meta = JSON.stringify(a.metadata ?? {});
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO audit_events (user_id, actor_type, actor_ref, action, outcome, entity_type, entity_id, request_id, agent_run_id,
                               tool_invocation_id, mcp_client_id, metadata_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb) RETURNING id`,
    [
      tx.userId,
      ctx.actor,
      ctx.agentRunId ?? ctx.mcpClientRowId ?? null,
      a.action,
      a.outcome ?? 'success',
      a.entityType ?? null,
      a.entityId ?? null,
      ctx.requestId ?? null,
      ctx.agentRunId ?? null,
      a.toolInvocationId ?? null,
      ctx.mcpClientRowId ?? null,
      meta.length > 6000 ? JSON.stringify({ truncated: true }) : meta,
    ],
  );
  return rows[0]!.id;
}

export function undoExpiry(now: Date, hours = 24): string {
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

export function makeUndo(tool: UndoRef['tool'], args: Record<string, unknown>, now: Date, hours = 24): UndoRef {
  return { tool, args, expires_at: undoExpiry(now, hours) };
}

// ─────────────────────────────────────────── idempotency (sync_idempotency_keys)

export type IdemChannel = 'pwa_sync' | 'ui' | 'agent' | 'mcp';

export function idemChannel(ctx: ActorContext): IdemChannel {
  return ctx.channel === 'mcp' ? 'mcp' : ctx.channel === 'agent' ? 'agent' : 'ui';
}

/**
 * Runs `fn` inside a SAVEPOINT: on any error the partial writes made by `fn` are rolled back (even when an outer
 * caller catches the error and keeps using the transaction), then the error is rethrown. All-or-nothing per call.
 */
export async function withSavepoint<T>(tx: UserTx, fn: () => Promise<T>): Promise<T> {
  const name = `sp_${randomBytes(6).toString('hex')}`;
  await tx.query(`SAVEPOINT ${name}`);
  try {
    const out = await fn();
    await tx.query(`RELEASE SAVEPOINT ${name}`);
    return out;
  } catch (err) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`);
    await tx.query(`RELEASE SAVEPOINT ${name}`);
    throw err;
  }
}

/** Keys whose `withIdempotency` body is currently executing, per transaction (nested calls reuse the outer claim). */
const activeIdemKeys = new WeakMap<UserTx, Set<string>>();

/**
 * Runs `fn` at most once per (user, idempotency_key). Same key + same payload returns the stored response;
 * same key + different payload → 422 IDEMPOTENCY_KEY_REUSED.
 *
 * Concurrency: a transaction-scoped advisory lock on (user, key) serialises concurrent requests carrying the same key,
 * so the second one waits for the first to commit and then replays its stored response instead of executing twice.
 * Atomicity: the key claim + `fn` run in one savepoint — if `fn` fails, neither the claim nor `fn`'s partial rows
 * survive, so a retry can execute cleanly. A nested call with a key already being executed in the same transaction
 * (e.g. a tool wrapper around a service that is itself idempotent) simply runs `fn`.
 */
export async function withIdempotency<T>(
  tx: UserTx,
  ctx: ActorContext,
  key: string | undefined,
  scope: string,
  payload: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();
  const active = activeIdemKeys.get(tx) ?? new Set<string>();
  if (active.has(key)) return fn();
  const hash = requestHash({ scope, payload });
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`idem:${tx.userId}:${key}`]);
  const existing = await tx.query<{ request_hash: Buffer; status: string; response_body: T | null; scope: string }>(
    `SELECT request_hash, status, response_body, scope FROM sync_idempotency_keys WHERE user_id = $1 AND idempotency_key = $2 FOR UPDATE`,
    [tx.userId, key],
  );
  const row = existing.rows[0];
  if (row) {
    if (!Buffer.from(row.request_hash).equals(hash) || row.scope !== scope) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used with a different request', 422);
    }
    if (row.status === 'completed' && row.response_body !== null) return row.response_body;
    if (row.status === 'in_progress') throw new AppError('IDEMPOTENCY_IN_PROGRESS', 'The same request is still executing', 409);
  }
  active.add(key);
  activeIdemKeys.set(tx, active);
  try {
    return await withSavepoint(tx, async () => {
      await tx.query(
        `INSERT INTO sync_idempotency_keys (user_id, idempotency_key, scope, request_hash, channel, status)
         VALUES ($1, $2, $3, $4, $5, 'in_progress')
         ON CONFLICT (user_id, idempotency_key) DO NOTHING`,
        [tx.userId, key, scope, hash, idemChannel(ctx)],
      );
      const result = await fn();
      const body = JSON.stringify(result ?? null);
      await tx.query(
        `UPDATE sync_idempotency_keys SET status = 'completed', response_status = 200, response_body = $3::jsonb, completed_at = now()
          WHERE user_id = $1 AND idempotency_key = $2`,
        [tx.userId, key, body.length > 60_000 ? JSON.stringify({ truncated: true }) : body],
      );
      return result;
    });
  } finally {
    active.delete(key);
  }
}

// ─────────────────────────────────────────── tool invocations / confirm tokens

export function newPreviewToken(): string {
  return generateOpaqueToken({ prefix: 'pv_', bytes: 32 });
}
export function newConfirmToken(): string {
  return generateOpaqueToken({ prefix: 'cf_', bytes: 32 });
}
export function tokenHash(token: string): Buffer {
  return hashToken(token);
}
export function inputHash(value: unknown): Buffer {
  return requestHash(value);
}
export { canonicalJson };

export type InvocationChannel = 'agent' | 'mcp' | 'ui_quick_action';

export function invocationChannel(ctx: ActorContext): InvocationChannel {
  if (ctx.channel === 'agent' && ctx.agentRunId) return 'agent';
  if (ctx.channel === 'mcp' && ctx.mcpClientRowId) return 'mcp';
  return 'ui_quick_action';
}

export interface InvocationInsert {
  toolName: string;
  riskTier: 0 | 1 | 2 | 3;
  status: 'executed' | 'previewed' | 'awaiting_confirmation' | 'committed' | 'rejected' | 'expired' | 'failed' | 'undone' | 'proposal_created';
  input: unknown;
  output?: unknown;
  previewTokenHash?: Buffer | null;
  previewExpiresAt?: Date | null;
  errorCode?: string | null;
  idempotencyKey?: string | null;
  scopesUsed?: readonly string[];
  affected?: unknown[];
  confirmedVia?: 'ui' | 'mcp_second_call' | 'mcp_elicitation' | 'auto_policy' | null;
}

export function toolInvocationInputTooLarge(inputJson: string): boolean {
  return Buffer.byteLength(inputJson) > 30_000;
}

export async function insertInvocation(tx: UserTx, ctx: ActorContext, inv: InvocationInsert): Promise<string> {
  const channel = invocationChannel(ctx);
  const inputJson = JSON.stringify(inv.input ?? {});
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO tool_invocations (user_id, agent_run_id, mcp_client_id, channel, tool_name, tool_version, risk_tier, status, input_json, input_sha256,
                                   output_json, error_code, preview_token_hash, preview_expires_at, idempotency_key, scopes_used, affected_entities,
                                   confirmed_at, confirmed_via)
     VALUES ($1, $2, $3, $4, $5, '1.0.0', $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12, $13, $14, $15, $16::jsonb, $17, $18)
     RETURNING id`,
    [
      tx.userId,
      channel === 'agent' ? ctx.agentRunId : null,
      channel === 'mcp' ? ctx.mcpClientRowId : null,
      channel,
      inv.toolName,
      inv.riskTier,
      inv.status,
      toolInvocationInputTooLarge(inputJson) ? JSON.stringify({ truncated: true }) : inputJson,
      inputHash(inv.input ?? {}),
      inv.output === undefined ? null : JSON.stringify(inv.output),
      inv.errorCode ?? null,
      inv.previewTokenHash ?? null,
      inv.previewTokenHash ? (inv.previewExpiresAt ?? new Date(Date.now() + 15 * 60_000)) : null,
      inv.idempotencyKey ?? null,
      inv.scopesUsed ?? [],
      JSON.stringify(inv.affected ?? []),
      inv.confirmedVia ? new Date() : null,
      inv.confirmedVia ?? null,
    ],
  );
  return rows[0]!.id;
}

export interface PendingInvocation {
  id: string;
  tool_name: string;
  status: string;
  input_json: Record<string, unknown>;
  input_sha256: Buffer;
  output_json: Record<string, unknown> | null;
  preview_expires_at: Date | null;
  channel: string;
  mcp_client_id: string | null;
  risk_tier: number;
}

export async function findInvocationByToken(tx: UserTx, token: string): Promise<PendingInvocation | null> {
  const { rows } = await tx.query<PendingInvocation>(
    `SELECT id, tool_name, status, input_json, input_sha256, output_json, preview_expires_at, channel, mcp_client_id, risk_tier
       FROM tool_invocations WHERE user_id = $1 AND preview_token_hash = $2 FOR UPDATE`,
    [tx.userId, tokenHash(token)],
  );
  return rows[0] ?? null;
}

export async function setInvocationStatus(
  tx: UserTx,
  id: string,
  status: InvocationInsert['status'],
  opts: { output?: unknown; confirmedVia?: InvocationInsert['confirmedVia']; errorCode?: string | null; affected?: unknown[] } = {},
): Promise<void> {
  await tx.query(
    `UPDATE tool_invocations
        SET status = $3,
            output_json = COALESCE($4::jsonb, output_json),
            confirmed_at = CASE WHEN $5::text IS NULL THEN confirmed_at ELSE now() END,
            confirmed_via = COALESCE($5, confirmed_via),
            error_code = COALESCE($6, error_code),
            affected_entities = COALESCE($7::jsonb, affected_entities)
      WHERE id = $1 AND user_id = $2`,
    [
      id,
      tx.userId,
      status,
      opts.output === undefined ? null : JSON.stringify(opts.output),
      opts.confirmedVia ?? null,
      opts.errorCode ?? null,
      opts.affected === undefined ? null : JSON.stringify(opts.affected),
    ],
  );
}

// ─────────────────────────────────────────── notifications (Inbox)

export interface NotificationInsert {
  category: 'proposal_pending' | 'sync_conflict' | 'undo_available' | 'system' | 'missed_log_question' | 'daily_digest' | 'weekly_digest' | 'workout_reminder' | 'goal_progress' | 'suggestion';
  title: string;
  body?: string | null;
  explainWhy: string;
  action?: Record<string, unknown> | null;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  dedupeKey: string;
}

export async function insertNotification(tx: UserTx, n: NotificationInsert): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO notifications (user_id, category, status, title, body, explain_why, action_json, related_entity_type, related_entity_id,
                                dedupe_key, delivered_at)
     VALUES ($1, $2, 'delivered', $3, $4, $5, $6::jsonb, $7, $8, $9, now())
     ON CONFLICT (user_id, dedupe_key) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, status = 'delivered',
            snoozed_until = NULL, read_at = NULL, updated_at = now()
     RETURNING id`,
    [
      tx.userId,
      n.category,
      n.title.slice(0, 120),
      n.body ? n.body.slice(0, 1000) : null,
      n.explainWhy.slice(0, 300),
      n.action ? JSON.stringify(n.action) : null,
      n.relatedEntityType ?? null,
      n.relatedEntityId ?? null,
      n.dedupeKey,
    ],
  );
  return rows[0]!.id;
}

export function approveUrl(config: AppConfig, path: string): string {
  return `${config.publicUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Strips undefined so a payload hashes identically regardless of optional-field spelling. */
export function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T;
}
