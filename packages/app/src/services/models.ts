/**
 * BYOM model connections: CRUD with AES-256-GCM envelope encryption of API keys (AAD = connection id + user id),
 * SSRF-checked egress for provider calls, capability probing, and in-process resolution for the planner.
 * DTOs carry only `has_secret` + `secret_last4` — never plaintext or ciphertext.
 */
import type { ModelConnectionDto, ModelConnectionPatchDto, ModelConnectionUpsertDto, ModelDefaultsDto, ModelPurpose } from '@cadence/contracts';
import {
  createChatProvider,
  probeModelConnection,
  type Capabilities,
  type FetchFn,
  type PricingTable,
  type ProbeResult,
  type ResolvedConnection,
} from '@cadence/agent';
import { decryptSecret, encryptSecret, type Keyring } from '@cadence/crypto';
import type { QueryResultRow, ScopedDb, SystemTx, UserTx } from '@cadence/db';
import { checkUrl, EgressError, resolveAndCheck, safeFetch, type SafeResponse } from '@cadence/food-sources';
import type { AppConfig } from '../config';
import type { ActorContext, AuditInput } from '../core';
import { audit, uuidv7 } from '../core';
import { AppError, Errors } from '../errors';

interface ConnRow {
  id: string;
  user_id: string | null;
  display_name: string;
  purpose: ModelConnectionDto['purpose'];
  provider_kind: ModelConnectionDto['provider_kind'];
  provider_label: ModelConnectionDto['provider_label'];
  base_url: string;
  model_id: string;
  data_egress: ModelConnectionDto['data_egress'];
  secret_last4: string | null;
  capabilities_json: Record<string, unknown>;
  capabilities_overrides_json: Record<string, unknown> | null;
  compatibility_tier: ModelConnectionDto['compatibility_tier'];
  pricing_json: Record<string, unknown> | null;
  timeout_ms: number;
  max_retries: number;
  is_default: boolean;
  status: ModelConnectionDto['status'];
  last_error_code: string | null;
  last_verified_at: Date | null;
  created_at: Date;
  request_options_json: Record<string, string>;
}

const PUBLIC_COLS = `id, user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress, secret_last4, capabilities_json,
  capabilities_overrides_json, compatibility_tier, pricing_json, timeout_ms, max_retries, is_default, status, last_error_code, last_verified_at, created_at, request_options_json`;

const CAPABILITY_FLAGS = ['tools', 'strictToolSchemas', 'forcedToolChoice', 'parallelToolCalls', 'jsonMode', 'streaming', 'vision'] as const;

/** Saved manual overrides (`capabilities_overrides_json`), keeping only known keys with the right types. */
export function capabilityOverrides(json: Record<string, unknown> | null | undefined): Partial<Capabilities> {
  const out: Partial<Capabilities> = {};
  if (!json || typeof json !== 'object') return out;
  for (const k of CAPABILITY_FLAGS) if (typeof json[k] === 'boolean') out[k] = json[k];
  for (const k of ['maxContextTokens', 'maxOutputTokens'] as const) {
    const v = json[k];
    if (typeof v === 'number' && Number.isInteger(v) && v > 0) out[k] = v;
  }
  return out;
}

/** Probed capabilities with manual overrides merged on top (overrides always win). */
export function effectiveCapabilities(r: Pick<ConnRow, 'capabilities_json' | 'capabilities_overrides_json'>): Record<string, unknown> {
  const overrides = capabilityOverrides(r.capabilities_overrides_json);
  const merged: Record<string, unknown> = { ...(r.capabilities_json ?? {}), ...overrides };
  if (Object.keys(overrides).length > 0) merged.source = 'manual_override';
  return merged;
}

export function toModelConnectionDto(r: ConnRow): ModelConnectionDto {
  return {
    id: r.id,
    scope: r.user_id ? 'user' : 'instance',
    display_name: r.display_name,
    purpose: r.purpose,
    provider_kind: r.provider_kind,
    provider_label: r.provider_label,
    base_url: r.base_url,
    model_id: r.model_id,
    data_egress: r.data_egress,
    has_secret: r.secret_last4 !== null,
    secret_last4: r.secret_last4,
    capabilities: effectiveCapabilities(r),
    compatibility_tier: r.compatibility_tier,
    pricing: r.pricing_json,
    timeout_ms: r.timeout_ms,
    max_retries: r.max_retries,
    is_default: r.is_default,
    status: r.status,
    last_error_code: r.last_error_code,
    last_verified_at: r.last_verified_at ? r.last_verified_at.toISOString() : null,
    created_at: r.created_at.toISOString(),
  };
}

function isPrivateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === '::1' ||
    /^f[cd][0-9a-f]{2}:/.test(h) ||
    h === 'host.docker.internal'
  );
}

export type ModelEgressProfile = 'strict_public' | 'model_provider';
export type ModelCallerRole = 'owner' | 'admin' | 'member';

/**
 * `model_provider` (loopback / LAN allowed) only when CADENCE_ALLOW_PRIVATE_MODEL_HOSTS=true AND — on a multi-user
 * instance — the caller is the owner or an admin. Members always get strict public egress so they cannot use the
 * server as a pivot into the operator's private network. `role` omitted = legacy instance-wide behaviour.
 */
export function modelEgressProfile(config: AppConfig, role?: ModelCallerRole | null): ModelEgressProfile {
  if (!config.allowPrivateModelHosts) return 'strict_public';
  if (config.mode === 'multi_user' && role !== undefined && role !== 'owner' && role !== 'admin') return 'strict_public';
  return 'model_provider';
}

/** The caller's role, read inside their own (RLS-scoped) transaction; unknown → `member` (least privilege). */
export async function callerRole(tx: UserTx): Promise<ModelCallerRole> {
  const { rows } = await tx.query<{ role: ModelCallerRole }>(`SELECT role FROM users WHERE id = $1 AND status = 'active'`, [tx.userId]);
  const role = rows[0]?.role;
  return role === 'owner' || role === 'admin' ? role : 'member';
}

const PROFILE_OF = new WeakMap<object, ModelEgressProfile>();
/** Manual overrides only (not probe results) — what `runProbe` must honour without freezing stale probe output. */
const OVERRIDES_OF = new WeakMap<object, Partial<Capabilities>>();

/** The egress profile `resolveConnection` resolved for this caller (null for connections built elsewhere). */
export function connectionEgressProfile(conn: ResolvedConnection): ModelEgressProfile | null {
  return PROFILE_OF.get(conn) ?? null;
}

// ─────────────────────────────────────────── household model sharing

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run a fixed, read-only lookup across tenants from inside a user transaction. Under enforced RLS the transaction
 * runs as `cadence_app` and cannot see another user's rows, so the lookup temporarily assumes `cadence_ingest` (the
 * BYPASSRLS system role from 0008) and restores `cadence_app` before returning — the same connection and transaction,
 * no extra pool checkout. Without enforced RLS it is a plain query. Callers must scope every statement themselves.
 */
async function crossTenantRead<T>(tx: UserTx, fallback: T, fn: () => Promise<T>): Promise<T> {
  const { rows } = await tx.query<{ role: string }>('SELECT current_user::text AS role');
  if (rows[0]?.role !== 'cadence_app') return fn();
  // A login role that cannot assume cadence_ingest degrades to "nothing shared" instead of aborting the transaction.
  await tx.query('SAVEPOINT cadence_household_read');
  try {
    await tx.query('SET LOCAL ROLE cadence_ingest');
  } catch {
    await tx.query('ROLLBACK TO SAVEPOINT cadence_household_read');
    return fallback;
  }
  try {
    const out = await fn();
    await tx.query('SET LOCAL ROLE cadence_app');
    await tx.query('RELEASE SAVEPOINT cadence_household_read');
    return out;
  } catch (err) {
    // Rolling back to the savepoint also reverts the role switch (back to cadence_app).
    await tx.query('ROLLBACK TO SAVEPOINT cadence_household_read').catch(() => {});
    throw err;
  }
}

/**
 * The household owner whose model connections the caller (a linked household profile) inherits, or `null`.
 * Requires the double-sided link — the caller's own `household.managed_by` (readable under RLS) AND the owner's
 * `household.profile_ids` listing the caller — an active owner, and the owner's opt-in `household.share_models`.
 */
export async function householdSharedOwnerId(tx: UserTx): Promise<string | null> {
  const { rows } = await tx.query<{ value_json: unknown }>(
    `SELECT value_json FROM preferences WHERE user_id = $1 AND namespace = 'household' AND key = 'managed_by'`, [tx.userId],
  );
  const ownerId = rows[0]?.value_json;
  if (typeof ownerId !== 'string' || !UUID_RE.test(ownerId) || ownerId.toLowerCase() === tx.userId.toLowerCase()) return null;
  const shared = await crossTenantRead(tx, false, async () => {
    const r = await tx.query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1::uuid AND role = 'owner' AND status = 'active')
          AND EXISTS (SELECT 1 FROM preferences WHERE user_id = $1::uuid AND namespace = 'household' AND key = 'profile_ids'
                         AND jsonb_typeof(value_json) = 'array' AND value_json @> jsonb_build_array($2::text))
          AND EXISTS (SELECT 1 FROM preferences WHERE user_id = $1::uuid AND namespace = 'household' AND key = 'share_models'
                         AND value_json = 'true'::jsonb) AS ok`,
      [ownerId, tx.userId],
    );
    return r.rows[0]?.ok === true;
  });
  return shared ? ownerId : null;
}

/** Public (secret-free) columns of the shared owner's connections, optionally narrowed to one id / purpose. */
async function householdConnectionRows<R extends QueryResultRow = ConnRow>(
  tx: UserTx,
  ownerId: string,
  opts: { id?: string; purpose?: ModelPurpose; withSecret?: boolean; activeOnly?: boolean } = {},
): Promise<R[]> {
  const cols = opts.withSecret ? `${PUBLIC_COLS}, secret_ciphertext, secret_nonce, secret_auth_tag, wrapped_dek, key_version` : PUBLIC_COLS;
  return crossTenantRead<R[]>(tx, [], async () => {
    const { rows } = await tx.query<R>(
      `SELECT ${cols} FROM model_connections
        WHERE user_id = $1 AND ($2::uuid IS NULL OR id = $2) AND ($3::text IS NULL OR purpose = $3) AND (NOT $4::boolean OR status = 'active')
        ORDER BY purpose, is_default DESC, created_at`,
      [ownerId, opts.id ?? null, opts.purpose ?? null, opts.activeOnly === true],
    );
    return rows;
  });
}

/** A shared household connection as the linked profile sees it: read-only (`scope: 'instance'`), no key hints. */
function toInheritedDto(r: ConnRow): ModelConnectionDto {
  return { ...toModelConnectionDto(r), scope: 'instance', secret_last4: null };
}

/**
 * Egress policy for model providers. DNS is ALWAYS resolved and every address checked against the active profile:
 * private / loopback hosts (Ollama, LM Studio) pass only under `model_provider`, while cloud-metadata
 * (169.254.169.254, fd00:ec2::254), link-local and other reserved ranges stay blocked in every profile.
 */
export async function assertModelHostAllowed(config: AppConfig, baseUrl: string, role?: ModelCallerRole | null): Promise<void> {
  return assertHostForProfile(config, baseUrl, modelEgressProfile(config, role));
}

function validForLocalModels(baseUrl: string): boolean {
  try {
    checkUrl(baseUrl, 'model_provider');
    return true;
  } catch {
    return false;
  }
}

async function assertHostForProfile(config: AppConfig, baseUrl: string, profile: ModelEgressProfile): Promise<void> {
  const denied = (err: EgressError): AppError =>
    new AppError(
      'POLICY_DENIED',
      `Destination not allowed: ${err.message}.${
        profile === 'strict_public'
          ? config.allowPrivateModelHosts
            ? ' Only the owner or an admin may use private / local model hosts on this instance.'
            : ' Set CADENCE_ALLOW_PRIVATE_MODEL_HOSTS=true for local models.'
          : ''
      }`,
      422,
      { field: 'base_url' },
    );
  let url: URL;
  try {
    url = checkUrl(baseUrl, profile);
  } catch (err) {
    if (err instanceof EgressError) {
      // A URL that is well-formed for local models (e.g. `http://127.0.0.1:11434`) but refused by strict public egress
      // is a policy decision, not a malformed URL.
      if (err.code === 'EGRESS_INVALID_URL' && profile === 'strict_public' && validForLocalModels(baseUrl)) throw denied(err);
      throw err.code === 'EGRESS_INVALID_URL' ? Errors.validation(err.message, 'base_url') : denied(err);
    }
    throw Errors.validation(err instanceof Error ? err.message : 'Invalid base URL', 'base_url');
  }
  try {
    await resolveAndCheck(url.hostname, profile);
  } catch (err) {
    if (err instanceof EgressError) throw denied(err);
    throw err;
  }
}

const MODEL_TIMEOUT_MS = 180_000;
const MODEL_MAX_BYTES = 16 * 1024 * 1024;

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new DOMException('The operation was aborted', 'AbortError');
}

/**
 * FetchFn handed to provider adapters. Every request goes through `safeFetch`: scheme/port checks, DNS resolution with
 * every address validated against the egress profile, a socket pinned to the validated IP (no DNS rebinding), and no
 * redirects. Any BodyInit (JSON string, multipart FormData for STT) is serialised first; the buffered `SafeResponse`
 * is converted back into a standard `Response`.
 */
export function modelFetch(config: AppConfig, scope?: ResolvedConnection | ModelEgressProfile | null): FetchFn {
  const profile =
    scope === 'strict_public' || scope === 'model_provider'
      ? scope
      : (scope ? connectionEgressProfile(scope) : null) ?? modelEgressProfile(config);
  return async (input, init) => {
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) throw abortError(signal);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    let body: string | Buffer | undefined;
    if (init?.body !== undefined && init.body !== null) {
      if (typeof init.body === 'string') body = init.body;
      else {
        const req = new Request('http://serialize.invalid/', { method: 'POST', body: init.body });
        body = Buffer.from(await req.arrayBuffer());
        const ct = req.headers.get('content-type');
        if (ct && !headers['content-type']) headers['content-type'] = ct;
      }
    }
    const method = (init?.method?.toUpperCase() as 'GET' | 'POST' | 'HEAD' | undefined) ?? 'GET';
    const request = safeFetch(input, { profile, method, headers, ...(body !== undefined ? { body } : {}), maxRedirects: 0, timeoutMs: MODEL_TIMEOUT_MS, maxBytes: MODEL_MAX_BYTES });
    let res: SafeResponse;
    try {
      res = signal
        ? await new Promise<SafeResponse>((resolve, reject) => {
            const onAbort = () => reject(abortError(signal));
            signal.addEventListener('abort', onAbort, { once: true });
            request.then(
              (v) => {
                signal.removeEventListener('abort', onAbort);
                resolve(v);
              },
              (e: unknown) => {
                signal.removeEventListener('abort', onAbort);
                reject(e instanceof Error ? e : new Error(String(e)));
              },
            );
          })
        : await request;
    } catch (err) {
      if (err instanceof EgressError && (err.code === 'EGRESS_BLOCKED' || err.code === 'EGRESS_INVALID_URL')) {
        throw new AppError('POLICY_DENIED', `Model destination blocked: ${err.message}`, 422, { field: 'base_url' });
      }
      throw err;
    }
    const outHeaders = new Headers();
    for (const [k, v] of Object.entries(res.headers)) outHeaders.set(k, v);
    const nullBody = method === 'HEAD' || res.status === 204 || res.status === 304;
    return new Response(nullBody ? null : new Uint8Array(res.body), { status: res.status, headers: outHeaders });
  };
}

type ModelWriteTx = UserTx | SystemTx;

function connectionOwner(tx: ModelWriteTx): string | null {
  return tx.kind === 'user' ? tx.userId : null;
}

export async function modelMutationScope(tx: UserTx, id: string): Promise<ModelConnectionDto['scope']> {
  const { rows } = await tx.query<{ user_id: string | null }>(
    'SELECT user_id FROM model_connections WHERE id = $1 AND (user_id = $2 OR user_id IS NULL)', [id, tx.userId],
  );
  const row = rows[0];
  if (!row) {
    const ownerId = await householdSharedOwnerId(tx);
    if (ownerId && (await householdConnectionRows(tx, ownerId, { id })).length) {
      throw Errors.forbidden('Shared household models are managed by the household owner');
    }
    throw Errors.notFound('Model connection');
  }
  if (row.user_id !== null) return 'user';
  if (await callerRole(tx) === 'member') throw Errors.forbidden('Only owners and admins can manage instance model connections');
  return 'instance';
}

export function withInstanceModelWrite<T>(db: ScopedDb, ctx: ActorContext, fn: (tx: SystemTx) => Promise<T>): Promise<T> {
  return db.withSystemTransaction(async (tx) => {
    const { rows } = await tx.query<{ role: ModelCallerRole }>(
      "SELECT role FROM users WHERE id = $1 AND status = 'active' FOR SHARE", [ctx.userId],
    );
    if (rows[0]?.role !== 'owner' && rows[0]?.role !== 'admin') {
      throw Errors.forbidden('Only owners and admins can manage instance model connections');
    }
    return fn(tx);
  });
}

async function auditModelWrite(tx: ModelWriteTx, ctx: ActorContext, event: AuditInput): Promise<void> {
  if (tx.kind === 'user') {
    await audit(tx, ctx, event);
    return;
  }
  await tx.query(
    `INSERT INTO audit_events (actor_type, actor_ref, action, outcome, entity_type, entity_id, request_id, metadata_json)
     VALUES ('admin', $1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [ctx.userId, event.action, event.outcome ?? 'success', event.entityType, event.entityId, ctx.requestId ?? null, JSON.stringify(event.metadata ?? {})],
  );
}

async function lockDefault(tx: ModelWriteTx, owner: string | null, purpose: ModelPurpose): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`model_default:${owner ?? 'instance'}:${purpose}`]);
}

async function clearDefault(tx: ModelWriteTx, owner: string | null, purpose: ModelPurpose): Promise<void> {
  await tx.query('UPDATE model_connections SET is_default = false WHERE user_id IS NOT DISTINCT FROM $1 AND purpose = $2 AND is_default', [owner, purpose]);
}

async function loadRow(tx: ModelWriteTx, id: string): Promise<ConnRow> {
  const { rows } = await tx.query<ConnRow>(`SELECT ${PUBLIC_COLS} FROM model_connections WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`, [id, connectionOwner(tx)]);
  const r = rows[0];
  if (!r) throw Errors.notFound('Model connection');
  return r;
}

export async function listModelConnections(tx: UserTx): Promise<ModelConnectionDto[]> {
  const { rows } = await tx.query<ConnRow>(`SELECT ${PUBLIC_COLS} FROM model_connections WHERE user_id = $1 OR user_id IS NULL ORDER BY purpose, is_default DESC, created_at`, [tx.userId]);
  const own = rows.map(toModelConnectionDto);
  const ownerId = await householdSharedOwnerId(tx);
  if (!ownerId) return own;
  // Linked household profile: the owner's shared connections, read-only and secret-free, after the caller's own.
  const inherited = (await householdConnectionRows(tx, ownerId)).map(toInheritedDto);
  return [...own, ...inherited].sort((a, b) => (a.purpose < b.purpose ? -1 : a.purpose > b.purpose ? 1 : 0));
}

export async function createModelConnection(tx: ModelWriteTx, ctx: ActorContext, config: AppConfig, keyring: Keyring | null, input: ModelConnectionUpsertDto): Promise<ModelConnectionDto> {
  const owner = connectionOwner(tx);
  await assertModelHostAllowed(config, input.base_url, tx.kind === 'user' ? await callerRole(tx) : undefined);
  const id = uuidv7();
  const host = new URL(input.base_url).hostname;
  const egress = isPrivateHost(host) ? 'local_network' : 'remote_third_party';
  let enc: ReturnType<typeof encryptSecret> | null = null;
  if (input.api_key) {
    if (!keyring) throw new AppError('INTERNAL', 'CADENCE_MASTER_KEY is not configured; API keys cannot be stored', 500);
    enc = encryptSecret({ id, userId: owner }, input.api_key, keyring);
  }
  await lockDefault(tx, owner, input.purpose);
  if (input.is_default) await clearDefault(tx, owner, input.purpose);
  const existingDefault = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM model_connections WHERE user_id IS NOT DISTINCT FROM $1 AND purpose = $2 AND is_default`, [owner, input.purpose]);
  const makeDefault = input.is_default ?? (existingDefault.rows[0]?.n ?? 0) === 0;
  await tx.query(
    `INSERT INTO model_connections (id, user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress,
                                    secret_ciphertext, secret_nonce, secret_auth_tag, wrapped_dek, key_version, secret_last4, timeout_ms, max_retries, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
    [
      id,
      owner,
      input.display_name,
      input.purpose,
      input.provider_kind,
      input.provider_label,
      input.base_url.replace(/\/+$/, ''),
      input.model_id,
      egress,
      enc?.secretCiphertext ?? null,
      enc?.secretNonce ?? null,
      enc?.secretAuthTag ?? null,
      enc?.wrappedDek ?? null,
      enc?.keyVersion ?? null,
      enc?.secretLast4 ?? null,
      input.timeout_ms ?? (egress === 'local_network' ? 180_000 : 60_000),
      input.max_retries ?? 2,
      makeDefault,
    ],
  );
  await auditModelWrite(tx, ctx, { action: 'model_connection.create', entityType: 'model_connection', entityId: id, metadata: { purpose: input.purpose, provider_label: input.provider_label, data_egress: egress } });
  return toModelConnectionDto(await loadRow(tx, id));
}

export async function updateModelConnection(tx: ModelWriteTx, ctx: ActorContext, id: string, input: ModelConnectionPatchDto): Promise<ModelConnectionDto> {
  const owner = connectionOwner(tx);
  if (input.is_default) await lockDefault(tx, owner, (await loadRow(tx, id)).purpose);
  const { rows } = await tx.query<{ purpose: ModelPurpose; capabilities_overrides_json: Record<string, unknown> | null }>(
    `SELECT purpose, capabilities_overrides_json FROM model_connections WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2 FOR UPDATE`,
    [id, owner],
  );
  const row = rows[0];
  if (!row) throw Errors.notFound('Model connection');
  const changed: string[] = [];
  if (input.display_name !== undefined) {
    await tx.query(`UPDATE model_connections SET display_name = $3 WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`, [id, owner, input.display_name]);
    changed.push('display_name');
  }
  if (input.capabilities_overrides) {
    const next: Record<string, unknown> = { ...capabilityOverrides(row.capabilities_overrides_json) };
    for (const [k, v] of Object.entries(input.capabilities_overrides)) {
      if (v === null) delete next[k];
      else if (typeof v === 'boolean') next[k] = v;
    }
    await tx.query(`UPDATE model_connections SET capabilities_overrides_json = $3::jsonb WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`, [id, owner, JSON.stringify(next)]);
    changed.push('capabilities_overrides');
  }
  if (input.is_default !== undefined) {
    if (input.is_default) await clearDefault(tx, owner, row.purpose);
    await tx.query(`UPDATE model_connections SET is_default = $3 WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`, [id, owner, input.is_default]);
    if (input.is_default) {
      await auditModelWrite(tx, ctx, { action: 'model_connection.set_default', entityType: 'model_connection', entityId: id, metadata: { purpose: row.purpose } });
    }
    changed.push('is_default');
  }
  await auditModelWrite(tx, ctx, { action: 'model_connection.update', entityType: 'model_connection', entityId: id, metadata: { fields: changed } });
  return toModelConnectionDto(await loadRow(tx, id));
}

export async function deleteModelConnection(tx: ModelWriteTx, ctx: ActorContext, id: string): Promise<{ id: string; deleted: true }> {
  const res = await tx.query(`DELETE FROM model_connections WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`, [id, connectionOwner(tx)]);
  if (!res.rowCount) throw Errors.notFound('Model connection');
  await auditModelWrite(tx, ctx, { action: 'model_connection.delete', entityType: 'model_connection', entityId: id });
  return { id, deleted: true };
}

function pricingFrom(json: Record<string, unknown> | null): PricingTable | null {
  if (!json) return null;
  const input = Number(json.input_per_mtok_usd);
  const output = Number(json.output_per_mtok_usd);
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null;
  return { currency: 'USD', asOf: String(json.as_of ?? '1970-01-01'), inputPerMTokUsd: input, outputPerMTokUsd: output };
}

/**
 * Decrypts the key inside @cadence/app only; the plaintext lives just long enough to build the adapter. When `config`
 * is given, the caller's role-scoped egress profile is enforced on the stored base URL (DNS-checked) and remembered
 * on the returned connection so `runProbe` / `modelFetch(config, conn)` pin the same profile.
 */
export async function resolveConnection(tx: UserTx, keyring: Keyring | null, id: string, config?: AppConfig): Promise<ResolvedConnection> {
  const { rows } = await tx.query<ConnRow & { secret_ciphertext: Buffer | null; secret_nonce: Buffer | null; secret_auth_tag: Buffer | null; wrapped_dek: Buffer | null; key_version: number | null }>(
    `SELECT ${PUBLIC_COLS}, secret_ciphertext, secret_nonce, secret_auth_tag, wrapped_dek, key_version FROM model_connections WHERE id = $1 AND (user_id = $2 OR user_id IS NULL)`,
    [id, tx.userId],
  );
  let r = rows[0];
  let inherited = false;
  if (!r) {
    // A linked household profile may use (never see or edit) the owner's shared connections.
    const ownerId = await householdSharedOwnerId(tx);
    if (ownerId) r = (await householdConnectionRows<NonNullable<typeof r>>(tx, ownerId, { id, withSecret: true }))[0];
    inherited = r !== undefined;
  }
  if (!r) throw Errors.notFound('Model connection');
  let apiKey: string | null = null;
  if (r.secret_ciphertext && r.secret_nonce && r.secret_auth_tag && r.wrapped_dek && r.key_version) {
    if (!keyring) throw new AppError('INTERNAL', 'CADENCE_MASTER_KEY is not configured', 500);
    apiKey = decryptSecret(
      { id: r.id, userId: r.user_id },
      { secretCiphertext: r.secret_ciphertext, secretNonce: r.secret_nonce, secretAuthTag: r.secret_auth_tag, wrappedDek: r.wrapped_dek, keyVersion: r.key_version },
      keyring,
    );
  }
  // Operator-provisioned instance connections (user_id NULL) keep the instance-wide profile; user-supplied base URLs
  // are held to the caller's role-scoped profile.
  // Connections the owner shares with their household keep the owner's (instance-wide) profile, like instance rows:
  // the base URL was chosen by the owner, never by the linked profile.
  const role = r.user_id === null || inherited ? undefined : await callerRole(tx);
  if (config) await assertModelHostAllowed(config, r.base_url, role);
  const resolved: ResolvedConnection = {
    id: r.id,
    kind: r.provider_kind,
    baseUrl: r.base_url,
    model: r.model_id,
    apiKey,
    isLocal: r.data_egress === 'local_network',
    timeoutMs: r.timeout_ms,
    extraHeaders: r.request_options_json ?? {},
    pricing: pricingFrom(r.pricing_json),
    capabilities: effectiveCapabilities(r) as Partial<Capabilities>,
  };
  OVERRIDES_OF.set(resolved, capabilityOverrides(r.capabilities_overrides_json));
  if (config) PROFILE_OF.set(resolved, modelEgressProfile(config, role));
  else if (role === 'member') PROFILE_OF.set(resolved, 'strict_public');
  return resolved;
}

/** The caller's default active connection for a purpose (own rows before instance-wide, then `is_default`, then oldest). */
export async function defaultConnectionId(tx: UserTx, purpose: ModelPurpose): Promise<string | null> {
  const { rows } = await tx.query<{ id: string; user_id: string | null }>(
    `SELECT id, user_id FROM model_connections WHERE (user_id = $1 OR user_id IS NULL) AND purpose = $2 AND status = 'active' ORDER BY (user_id IS NULL), is_default DESC, created_at LIMIT 1`,
    [tx.userId, purpose],
  );
  const best = rows[0];
  if (best && best.user_id !== null) return best.id;
  // Linked household profiles inherit the owner's shared connections ahead of instance-wide ones.
  const ownerId = await householdSharedOwnerId(tx);
  if (ownerId) {
    const shared = await householdConnectionRows<{ id: string }>(tx, ownerId, { purpose, activeOnly: true });
    if (shared[0]) return shared[0].id;
  }
  return best?.id ?? null;
}

export function defaultChatConnectionId(tx: UserTx): Promise<string | null> {
  return defaultConnectionId(tx, 'chat');
}

export function defaultSttConnectionId(tx: UserTx): Promise<string | null> {
  return defaultConnectionId(tx, 'stt');
}

export function defaultVisionConnectionId(tx: UserTx): Promise<string | null> {
  return defaultConnectionId(tx, 'vision');
}

export async function getModelDefaults(tx: UserTx): Promise<ModelDefaultsDto> {
  const [chat, stt, tts, vision] = await Promise.all((['chat', 'stt', 'tts', 'vision'] as const).map((p) => defaultConnectionId(tx, p)));
  return { default_chat_connection_id: chat ?? null, default_stt_connection_id: stt ?? null, default_tts_connection_id: tts ?? null, default_vision_connection_id: vision ?? null };
}

/**
 * Make one of the caller's own connections the default for its purpose (`null` clears the user's default for that
 * purpose). The connection's purpose must match; instance-wide rows cannot be re-flagged by members.
 */
export async function setDefaultConnection(tx: UserTx, ctx: ActorContext, purpose: ModelPurpose, id: string | null): Promise<void> {
  await lockDefault(tx, tx.userId, purpose);
  if (id !== null) {
    const { rows } = await tx.query<{ purpose: string }>(`SELECT purpose FROM model_connections WHERE id = $1 AND user_id = $2`, [id, tx.userId]);
    const row = rows[0];
    if (!row) throw Errors.notFound('Model connection');
    if (row.purpose !== purpose) throw Errors.validation(`That connection is a '${row.purpose}' model, not '${purpose}'`, `model_defaults.${purpose}`);
  }
  await clearDefault(tx, tx.userId, purpose);
  if (id !== null) await tx.query(`UPDATE model_connections SET is_default = true WHERE id = $1 AND user_id = $2`, [id, tx.userId]);
  await audit(tx, ctx, { action: 'model_connection.set_default', entityType: 'model_connection', entityId: id, metadata: { purpose } });
}

export interface ProbeOutcome {
  connection: ModelConnectionDto;
  probe: Pick<ProbeResult, 'ok' | 'mode' | 'errors' | 'checks'> & { capabilities: Record<string, unknown> };
}

/** Probe outside any DB transaction (network I/O); callers pass the resolved connection and persist the result after. */
export async function runProbe(config: AppConfig, conn: ResolvedConnection, role?: ModelCallerRole | null, opts: { vision?: boolean } = {}): Promise<ProbeResult> {
  const profile = role !== undefined ? modelEgressProfile(config, role) : connectionEgressProfile(conn) ?? modelEgressProfile(config);
  await assertHostForProfile(config, conn.baseUrl, profile);
  // Probe with manual overrides only — merged probe output must not freeze into "overrides" on re-probe.
  const overrides = OVERRIDES_OF.get(conn) ?? {};
  const probeConn: ResolvedConnection = { ...conn, capabilities: overrides };
  const provider = createChatProvider({ connection: probeConn, fetchFn: modelFetch(config, profile), retries: 0 });
  return probeModelConnection(provider, AbortSignal.timeout(Math.min(conn.timeoutMs ?? 60_000, 60_000)), { vision: opts.vision ?? true });
}

export async function recordProbe(tx: ModelWriteTx, ctx: ActorContext, id: string, result: ProbeResult): Promise<ProbeOutcome> {
  const updated = await tx.query(
    `UPDATE model_connections SET capabilities_json = $3::jsonb, capabilities_probed_at = now(), status = $4, last_error_code = $5,
            last_verified_at = CASE WHEN $6::boolean THEN now() ELSE last_verified_at END
      WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2`,
    [id, connectionOwner(tx), JSON.stringify(result.capabilities), result.ok ? 'active' : 'error', result.ok ? null : (result.errors[0] ?? 'PROBE_FAILED').slice(0, 60), result.ok],
  );
  if (!updated.rowCount) throw Errors.notFound('Model connection');
  await auditModelWrite(tx, ctx, { action: 'model_connection.probe', entityType: 'model_connection', entityId: id, outcome: result.ok ? 'success' : 'failed', metadata: { mode: result.mode, errors: result.errors.slice(0, 5) } });
  return {
    connection: toModelConnectionDto(await loadRow(tx, id)),
    probe: { ok: result.ok, mode: result.mode, errors: result.errors, checks: result.checks, capabilities: { ...result.capabilities } },
  };
}
