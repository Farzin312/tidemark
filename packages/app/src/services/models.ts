/**
 * BYOM model connections: CRUD with AES-256-GCM envelope encryption of API keys (AAD = connection id + user id),
 * SSRF-checked egress for provider calls, capability probing, and in-process resolution for the planner.
 * DTOs carry only `has_secret` + `secret_last4` — never plaintext or ciphertext.
 */
import type { ModelConnectionDto, ModelConnectionUpsertDto } from '@cadence/contracts';
import { createChatProvider, probeModelConnection, type FetchFn, type PricingTable, type ProbeResult, type ResolvedConnection } from '@cadence/agent';
import { decryptSecret, encryptSecret, type Keyring } from '@cadence/crypto';
import type { UserTx } from '@cadence/db';
import { checkUrl, EgressError, resolveAndCheck, safeFetch, type SafeResponse } from '@cadence/food-sources';
import type { AppConfig } from '../config';
import type { ActorContext } from '../core';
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
  compatibility_tier, pricing_json, timeout_ms, max_retries, is_default, status, last_error_code, last_verified_at, created_at, request_options_json`;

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
    capabilities: r.capabilities_json ?? {},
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
  const { rows } = await tx.query<{ role: ModelCallerRole }>(`SELECT role FROM users WHERE id = $1`, [tx.userId]);
  const role = rows[0]?.role;
  return role === 'owner' || role === 'admin' ? role : 'member';
}

const PROFILE_OF = new WeakMap<object, ModelEgressProfile>();

/** The egress profile `resolveConnection` resolved for this caller (null for connections built elsewhere). */
export function connectionEgressProfile(conn: ResolvedConnection): ModelEgressProfile | null {
  return PROFILE_OF.get(conn) ?? null;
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

async function loadRow(tx: UserTx, id: string): Promise<ConnRow> {
  const { rows } = await tx.query<ConnRow>(`SELECT ${PUBLIC_COLS} FROM model_connections WHERE id = $1 AND (user_id = $2 OR user_id IS NULL)`, [id, tx.userId]);
  const r = rows[0];
  if (!r) throw Errors.notFound('Model connection');
  return r;
}

export async function listModelConnections(tx: UserTx): Promise<ModelConnectionDto[]> {
  const { rows } = await tx.query<ConnRow>(`SELECT ${PUBLIC_COLS} FROM model_connections WHERE user_id = $1 OR user_id IS NULL ORDER BY purpose, is_default DESC, created_at`, [tx.userId]);
  return rows.map(toModelConnectionDto);
}

export async function createModelConnection(tx: UserTx, ctx: ActorContext, config: AppConfig, keyring: Keyring | null, input: ModelConnectionUpsertDto): Promise<ModelConnectionDto> {
  await assertModelHostAllowed(config, input.base_url, await callerRole(tx));
  const id = uuidv7();
  const host = new URL(input.base_url).hostname;
  const egress = isPrivateHost(host) ? 'local_network' : 'remote_third_party';
  let enc: ReturnType<typeof encryptSecret> | null = null;
  if (input.api_key) {
    if (!keyring) throw new AppError('INTERNAL', 'CADENCE_MASTER_KEY is not configured; API keys cannot be stored', 500);
    enc = encryptSecret({ id, userId: tx.userId }, input.api_key, keyring);
  }
  if (input.is_default) await tx.query(`UPDATE model_connections SET is_default = false WHERE user_id = $1 AND purpose = $2 AND is_default`, [tx.userId, input.purpose]);
  const existingDefault = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM model_connections WHERE user_id = $1 AND purpose = $2 AND is_default`, [tx.userId, input.purpose]);
  const makeDefault = input.is_default ?? (existingDefault.rows[0]?.n ?? 0) === 0;
  await tx.query(
    `INSERT INTO model_connections (id, user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress,
                                    secret_ciphertext, secret_nonce, secret_auth_tag, wrapped_dek, key_version, secret_last4, timeout_ms, max_retries, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
    [
      id,
      tx.userId,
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
  await audit(tx, ctx, { action: 'model_connection.create', entityType: 'model_connection', entityId: id, metadata: { purpose: input.purpose, provider_label: input.provider_label, data_egress: egress } });
  return toModelConnectionDto(await loadRow(tx, id));
}

export async function deleteModelConnection(tx: UserTx, ctx: ActorContext, id: string): Promise<{ id: string; deleted: true }> {
  const res = await tx.query(`DELETE FROM model_connections WHERE id = $1 AND user_id = $2`, [id, tx.userId]);
  if (!res.rowCount) throw Errors.notFound('Model connection');
  await audit(tx, ctx, { action: 'model_connection.delete', entityType: 'model_connection', entityId: id });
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
  const r = rows[0];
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
  const role = r.user_id === null ? undefined : await callerRole(tx);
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
  };
  if (config) PROFILE_OF.set(resolved, modelEgressProfile(config, role));
  else if (role === 'member') PROFILE_OF.set(resolved, 'strict_public');
  return resolved;
}

export async function defaultChatConnectionId(tx: UserTx): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM model_connections WHERE (user_id = $1 OR user_id IS NULL) AND purpose = 'chat' AND status = 'active' ORDER BY (user_id IS NULL), is_default DESC, created_at LIMIT 1`,
    [tx.userId],
  );
  return rows[0]?.id ?? null;
}

export async function defaultSttConnectionId(tx: UserTx): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM model_connections WHERE (user_id = $1 OR user_id IS NULL) AND purpose = 'stt' AND status = 'active' ORDER BY (user_id IS NULL), is_default DESC, created_at LIMIT 1`,
    [tx.userId],
  );
  return rows[0]?.id ?? null;
}

export interface ProbeOutcome {
  connection: ModelConnectionDto;
  probe: Pick<ProbeResult, 'ok' | 'mode' | 'errors' | 'checks'> & { capabilities: Record<string, unknown> };
}

/** Probe outside any DB transaction (network I/O); callers pass the resolved connection and persist the result after. */
export async function runProbe(config: AppConfig, conn: ResolvedConnection, role?: ModelCallerRole | null): Promise<ProbeResult> {
  const profile = role !== undefined ? modelEgressProfile(config, role) : connectionEgressProfile(conn) ?? modelEgressProfile(config);
  await assertHostForProfile(config, conn.baseUrl, profile);
  const provider = createChatProvider({ connection: conn, fetchFn: modelFetch(config, profile), retries: 0 });
  return probeModelConnection(provider, AbortSignal.timeout(Math.min(conn.timeoutMs ?? 60_000, 60_000)));
}

export async function recordProbe(tx: UserTx, ctx: ActorContext, id: string, result: ProbeResult): Promise<ProbeOutcome> {
  await tx.query(
    `UPDATE model_connections SET capabilities_json = $3::jsonb, capabilities_probed_at = now(), status = $4, last_error_code = $5,
            last_verified_at = CASE WHEN $6::boolean THEN now() ELSE last_verified_at END
      WHERE id = $1 AND user_id = $2`,
    [id, tx.userId, JSON.stringify(result.capabilities), result.ok ? 'active' : 'error', result.ok ? null : (result.errors[0] ?? 'PROBE_FAILED').slice(0, 60), result.ok],
  );
  await audit(tx, ctx, { action: 'model_connection.probe', entityType: 'model_connection', entityId: id, outcome: result.ok ? 'success' : 'failed', metadata: { mode: result.mode, errors: result.errors.slice(0, 5) } });
  return {
    connection: toModelConnectionDto(await loadRow(tx, id)),
    probe: { ok: result.ok, mode: result.mode, errors: result.errors, checks: result.checks, capabilities: { ...result.capabilities } },
  };
}
