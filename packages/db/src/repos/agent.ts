/** Agent repositories: model_connections (encrypted secrets are opaque bytea here), agent_runs, tool_invocations. */
import type { SystemTx, UserTx } from '../scoped-db';
import type { AgentRunRow, ModelConnectionRow, ToolInvocationRow } from './types';

/** Columns safe to return to the UI (never the ciphertext / DEK). */
const PUBLIC_MC_COLUMNS = `id, user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress, secret_last4,
  capabilities_json, capabilities_overrides_json, compatibility_tier, pricing_json, request_options_json, timeout_ms, max_retries,
  is_default, status, last_error_code, last_verified_at, created_at`;

export type PublicModelConnection = Omit<ModelConnectionRow, 'secret_ciphertext' | 'secret_nonce' | 'secret_auth_tag' | 'wrapped_dek' | 'key_version'>;

export async function listModelConnections(tx: UserTx, purpose?: ModelConnectionRow['purpose']): Promise<PublicModelConnection[]> {
  const { rows } = await tx.query<PublicModelConnection>(
    `SELECT ${PUBLIC_MC_COLUMNS} FROM model_connections WHERE (user_id = $1 OR user_id IS NULL) AND ($2::text IS NULL OR purpose = $2)
     ORDER BY (user_id IS NULL), is_default DESC, display_name`,
    [tx.userId, purpose ?? null],
  );
  return rows;
}

/** Full row including encrypted material — only for the server-side provider adapter. */
export async function getModelConnectionWithSecret(tx: UserTx, id: string): Promise<ModelConnectionRow | null> {
  const { rows } = await tx.query<ModelConnectionRow>(
    'SELECT * FROM model_connections WHERE id = $2 AND (user_id = $1 OR user_id IS NULL)',
    [tx.userId, id],
  );
  return rows[0] ?? null;
}

/** User default wins over instance default for the same purpose. */
export async function getDefaultModelConnection(tx: UserTx, purpose: ModelConnectionRow['purpose']): Promise<ModelConnectionRow | null> {
  const { rows } = await tx.query<ModelConnectionRow>(
    `SELECT * FROM model_connections WHERE (user_id = $1 OR user_id IS NULL) AND purpose = $2 AND is_default AND status = 'active'
     ORDER BY (user_id IS NULL) LIMIT 1`,
    [tx.userId, purpose],
  );
  return rows[0] ?? null;
}

export interface ModelConnectionInsert {
  id?: string;
  displayName: string;
  purpose: ModelConnectionRow['purpose'];
  providerKind: ModelConnectionRow['provider_kind'];
  providerLabel: string;
  baseUrl: string;
  modelId: string;
  dataEgress: ModelConnectionRow['data_egress'];
  secret?: { secretCiphertext: Buffer; secretNonce: Buffer; secretAuthTag: Buffer; wrappedDek: Buffer; keyVersion: number; secretLast4: string } | null;
  capabilities?: Record<string, unknown>;
  pricing?: Record<string, unknown> | null;
  timeoutMs?: number;
  maxRetries?: number;
  isDefault?: boolean;
}

/** Insert a per-user connection. The id must be known up-front because it is bound into the secret AAD (B-01). */
export async function insertModelConnection(tx: UserTx, c: ModelConnectionInsert): Promise<PublicModelConnection> {
  if (c.isDefault) {
    await tx.query('UPDATE model_connections SET is_default = false WHERE user_id = $1 AND purpose = $2 AND is_default', [tx.userId, c.purpose]);
  }
  const s = c.secret;
  const { rows } = await tx.query<PublicModelConnection>(
    `INSERT INTO model_connections (id, user_id, display_name, purpose, provider_kind, provider_label, base_url, model_id, data_egress,
       secret_ciphertext, secret_nonce, secret_auth_tag, wrapped_dek, key_version, secret_last4, capabilities_json, pricing_json,
       timeout_ms, max_retries, is_default)
     VALUES (coalesce($1::uuid, cadence_uuid_v7()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19,$20)
     RETURNING ${PUBLIC_MC_COLUMNS}`,
    [
      c.id ?? null, tx.userId, c.displayName, c.purpose, c.providerKind, c.providerLabel, c.baseUrl, c.modelId, c.dataEgress,
      s?.secretCiphertext ?? null, s?.secretNonce ?? null, s?.secretAuthTag ?? null, s?.wrappedDek ?? null, s?.keyVersion ?? null,
      s?.secretLast4 ?? null, JSON.stringify(c.capabilities ?? {}), c.pricing ? JSON.stringify(c.pricing) : null,
      c.timeoutMs ?? 60000, c.maxRetries ?? 2, c.isDefault ?? false,
    ],
  );
  return rows[0]!;
}

export async function setModelConnectionStatus(tx: UserTx, id: string, status: ModelConnectionRow['status'], errorCode?: string | null): Promise<void> {
  await tx.query(
    `UPDATE model_connections SET status = $3, last_error_code = $4,
       last_verified_at = CASE WHEN $3 = 'active' THEN now() ELSE last_verified_at END
     WHERE id = $1 AND user_id = $2`,
    [id, tx.userId, status, errorCode ?? null],
  );
}

export async function deleteModelConnection(tx: UserTx, id: string): Promise<boolean> {
  const res = await tx.query('DELETE FROM model_connections WHERE id = $1 AND user_id = $2', [id, tx.userId]);
  return (res.rowCount ?? 0) > 0;
}

/** Key rotation sweep (system scope): rows still wrapped under an older KEK version. */
export async function listConnectionsNeedingRewrap(tx: SystemTx, currentVersion: number, limit = 100): Promise<ModelConnectionRow[]> {
  const { rows } = await tx.query<ModelConnectionRow>(
    'SELECT * FROM model_connections WHERE key_version IS NOT NULL AND key_version < $1 ORDER BY id LIMIT $2',
    [currentVersion, limit],
  );
  return rows;
}

export async function updateWrappedDek(tx: SystemTx, id: string, wrappedDek: Buffer, keyVersion: number, expectedOldVersion: number): Promise<boolean> {
  const res = await tx.query('UPDATE model_connections SET wrapped_dek = $2, key_version = $3 WHERE id = $1 AND key_version = $4', [
    id,
    wrappedDek,
    keyVersion,
    expectedOldVersion,
  ]);
  return (res.rowCount ?? 0) > 0;
}

// ─────────────────────────────────────────── agent runs

export async function insertAgentRun(
  tx: UserTx,
  r: {
    id?: string;
    channel: AgentRunRow['channel'];
    inputKind: AgentRunRow['input_kind'];
    inputText: string;
    promptVersion: string;
    toolCatalogVersion: string;
    modelConnectionId?: string | null;
    modelIdSnapshot?: string | null;
    providerKindSnapshot?: string | null;
    parentRunId?: string | null;
    transcriptConfidence?: number | null;
  },
): Promise<AgentRunRow> {
  const { rows } = await tx.query<AgentRunRow>(
    `INSERT INTO agent_runs (id, user_id, channel, input_kind, input_text, prompt_version, tool_catalog_version, model_connection_id,
       model_id_snapshot, provider_kind_snapshot, parent_run_id, transcript_confidence)
     VALUES (coalesce($1::uuid, cadence_uuid_v7()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [
      r.id ?? null, tx.userId, r.channel, r.inputKind, r.inputText, r.promptVersion, r.toolCatalogVersion, r.modelConnectionId ?? null,
      r.modelIdSnapshot ?? null, r.providerKindSnapshot ?? null, r.parentRunId ?? null, r.transcriptConfidence ?? null,
    ],
  );
  return rows[0]!;
}

export async function markRunTainted(tx: UserTx, runId: string): Promise<void> {
  await tx.query('UPDATE agent_runs SET contains_untrusted_content = true WHERE id = $1 AND user_id = $2', [runId, tx.userId]);
}

export async function finishAgentRun(
  tx: UserTx,
  runId: string,
  r: {
    status: 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'awaiting_confirmation' | 'awaiting_clarification';
    finalMessage?: string | null;
    plan?: unknown;
    inputTokens?: number | null;
    outputTokens?: number | null;
    cachedInputTokens?: number | null;
    llmCallCount?: number;
    costUsdMicros?: number | null;
    costBasis?: AgentRunRow['cost_basis'];
    latencyMs?: number | null;
    errorCode?: string | null;
  },
): Promise<AgentRunRow | null> {
  const open = r.status === 'awaiting_confirmation' || r.status === 'awaiting_clarification';
  const { rows } = await tx.query<AgentRunRow>(
    `UPDATE agent_runs SET status = $3, final_message = $4, plan_json = $5::jsonb, input_tokens = $6, output_tokens = $7,
       cached_input_tokens = $8, llm_call_count = $9, cost_usd_micros = $10, cost_basis = $11, latency_ms = $12, error_code = $13,
       finished_at = CASE WHEN $14::boolean THEN NULL ELSE now() END
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [
      runId, tx.userId, r.status, r.finalMessage ?? null, r.plan === undefined ? null : JSON.stringify(r.plan), r.inputTokens ?? null,
      r.outputTokens ?? null, r.cachedInputTokens ?? null, r.llmCallCount ?? 0, r.costUsdMicros ?? null, r.costBasis ?? 'unknown',
      r.latencyMs ?? null, r.errorCode ?? null, open,
    ],
  );
  return rows[0] ?? null;
}

export async function listAgentRuns(tx: UserTx, limit = 20): Promise<AgentRunRow[]> {
  const { rows } = await tx.query<AgentRunRow>('SELECT * FROM agent_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [
    tx.userId,
    Math.min(limit, 200),
  ]);
  return rows;
}

// ─────────────────────────────────────────── tool invocations (ledger)

export interface ToolInvocationInsert {
  channel: ToolInvocationRow['channel'];
  toolName: string;
  toolVersion: string;
  riskTier: number;
  status: string;
  input: unknown;
  inputSha256: Buffer;
  agentRunId?: string | null;
  mcpClientId?: string | null;
  mcpSessionRef?: string | null;
  output?: unknown;
  errorCode?: string | null;
  previewTokenHash?: Buffer | null;
  previewExpiresAt?: Date | null;
  confirmedVia?: string | null;
  idempotencyKey?: string | null;
  scopesUsed?: string[];
  affectedEntities?: unknown[];
  durationMs?: number | null;
}

export async function insertToolInvocation(tx: UserTx, t: ToolInvocationInsert): Promise<ToolInvocationRow> {
  const { rows } = await tx.query<ToolInvocationRow>(
    `INSERT INTO tool_invocations (user_id, agent_run_id, mcp_client_id, mcp_session_ref, channel, tool_name, tool_version, risk_tier, status,
       input_json, input_sha256, output_json, error_code, preview_token_hash, preview_expires_at, confirmed_at, confirmed_via,
       idempotency_key, scopes_used, affected_entities, duration_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13,$14,$15, CASE WHEN $16::text IS NULL THEN NULL ELSE now() END,
       $16,$17,$18,$19::jsonb,$20) RETURNING *`,
    [
      tx.userId, t.agentRunId ?? null, t.mcpClientId ?? null, t.mcpSessionRef ?? null, t.channel, t.toolName, t.toolVersion, t.riskTier,
      t.status, JSON.stringify(t.input), t.inputSha256, t.output === undefined ? null : JSON.stringify(t.output), t.errorCode ?? null,
      t.previewTokenHash ?? null, t.previewExpiresAt ?? null, t.confirmedVia ?? null, t.idempotencyKey ?? null, t.scopesUsed ?? [],
      JSON.stringify(t.affectedEntities ?? []), t.durationMs ?? null,
    ],
  );
  return rows[0]!;
}

/** Find a live preview by token hash (single-use: caller transitions status in the same tx with FOR UPDATE). */
export async function findPreviewForUpdate(tx: UserTx, previewTokenHash: Buffer): Promise<ToolInvocationRow | null> {
  const { rows } = await tx.query<ToolInvocationRow>(
    `SELECT * FROM tool_invocations WHERE user_id = $1 AND preview_token_hash = $2 FOR UPDATE`,
    [tx.userId, previewTokenHash],
  );
  return rows[0] ?? null;
}

export async function updateToolInvocation(
  tx: UserTx,
  id: string,
  patch: { status: string; output?: unknown; errorCode?: string | null; confirmedVia?: string | null; affectedEntities?: unknown[]; durationMs?: number | null },
): Promise<ToolInvocationRow | null> {
  const { rows } = await tx.query<ToolInvocationRow>(
    `UPDATE tool_invocations SET status = $3,
       output_json = coalesce($4::jsonb, output_json), error_code = coalesce($5, error_code),
       confirmed_via = coalesce($6, confirmed_via), confirmed_at = CASE WHEN $6::text IS NOT NULL THEN now() ELSE confirmed_at END,
       affected_entities = coalesce($7::jsonb, affected_entities), duration_ms = coalesce($8, duration_ms)
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [
      id, tx.userId, patch.status, patch.output === undefined ? null : JSON.stringify(patch.output), patch.errorCode ?? null,
      patch.confirmedVia ?? null, patch.affectedEntities ? JSON.stringify(patch.affectedEntities) : null, patch.durationMs ?? null,
    ],
  );
  return rows[0] ?? null;
}

export async function listToolInvocations(tx: UserTx, opts: { agentRunId?: string; limit?: number } = {}): Promise<ToolInvocationRow[]> {
  const { rows } = await tx.query<ToolInvocationRow>(
    `SELECT * FROM tool_invocations WHERE user_id = $1 AND ($2::uuid IS NULL OR agent_run_id = $2) ORDER BY created_at DESC LIMIT $3`,
    [tx.userId, opts.agentRunId ?? null, Math.min(opts.limit ?? 50, 500)],
  );
  return rows;
}

/** Expire stale previews (system sweeper). */
export async function expireStalePreviews(tx: SystemTx): Promise<number> {
  const res = await tx.query(
    `UPDATE tool_invocations SET status = 'expired' WHERE status IN ('previewed','awaiting_confirmation') AND preview_expires_at < now()`,
  );
  return res.rowCount ?? 0;
}
