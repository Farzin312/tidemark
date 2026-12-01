/** Identity & governance repositories: users, profiles, preferences, consent, goals, audit, idempotency, notifications, invitations. */
import type { SystemTx, UserTx } from '../scoped-db';
import type {
  AuditRow,
  ConsentRow,
  GoalRow,
  IdempotencyRow,
  NotificationRow,
  PreferenceRow,
  ProfileRow,
  UserRow,
} from './types';

// ─────────────────────────────────────────── users (system scope: login / setup)

export async function findUserByEmail(tx: SystemTx, email: string, opts: { forUpdate?: boolean } = {}): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>(`SELECT * FROM users WHERE email = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`, [email]);
  return rows[0] ?? null;
}

/** Case-insensitive (citext) username lookup. */
export async function findUserByUsername(tx: SystemTx, username: string, opts: { forUpdate?: boolean } = {}): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>(`SELECT * FROM users WHERE username = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`, [username]);
  return rows[0] ?? null;
}

/**
 * Login identifier dispatch: anything containing `@` is an email, everything else a username. `forUpdate` row-locks
 * the account so concurrent wrong-password attempts serialize on the lockout counter.
 */
export async function findUserByIdentifier(tx: SystemTx, identifier: string, opts: { forUpdate?: boolean } = {}): Promise<UserRow | null> {
  const id = identifier.trim();
  if (!id) return null;
  return id.includes('@') ? findUserByEmail(tx, id.toLowerCase(), opts) : findUserByUsername(tx, id, opts);
}

export async function findUserByGoogleSub(tx: SystemTx, sub: string, opts: { forUpdate?: boolean } = {}): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>(`SELECT * FROM users WHERE google_sub = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`, [sub]);
  return rows[0] ?? null;
}

/** Link a verified Google subject to an existing account (only when none is linked yet). Returns false otherwise. */
export async function linkGoogleSub(tx: SystemTx, userId: string, sub: string): Promise<boolean> {
  const res = await tx.query(
    `UPDATE users SET google_sub = $2, email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1 AND (google_sub IS NULL OR google_sub = $2)`,
    [userId, sub],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function getUserById(tx: SystemTx, id: string): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function countUsers(tx: SystemTx): Promise<number> {
  const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
  return rows[0]?.n ?? 0;
}

export interface CreateUserInput {
  email?: string | null;
  username?: string | null;
  /** Argon2id hash; omitted for Google-only accounts (password login then always fails). */
  passwordHash?: string | null;
  googleSub?: string | null;
  /** Mark the email verified (Google `email_verified === true`). */
  emailVerified?: boolean;
  role: UserRow['role'];
  displayName?: string;
  timezone?: string;
}

export async function createUser(tx: SystemTx, input: CreateUserInput): Promise<UserRow> {
  const { rows } = await tx.query<UserRow>(
    `INSERT INTO users (email, username, password_hash, google_sub, role, email_verified_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN now() ELSE NULL END) RETURNING *`,
    [input.email ?? null, input.username ?? null, input.passwordHash ?? null, input.googleSub ?? null, input.role, input.emailVerified === true],
  );
  const user = rows[0]!;
  await tx.query(`INSERT INTO profiles (user_id, display_name, timezone) VALUES ($1, $2, $3)`, [
    user.id,
    input.displayName ?? null,
    input.timezone ?? 'UTC',
  ]);
  return user;
}

export async function recordLoginResult(tx: SystemTx, userId: string, ok: boolean, lockUntil?: Date | null): Promise<void> {
  if (ok) {
    await tx.query(`UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`, [userId]);
  } else {
    await tx.query(`UPDATE users SET failed_login_count = failed_login_count + 1, locked_until = $2 WHERE id = $1`, [
      userId,
      lockUntil ?? null,
    ]);
  }
}

// ─────────────────────────────────────────── current user

export async function getCurrentUser(tx: UserTx): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>('SELECT * FROM users WHERE id = $1', [tx.userId]);
  return rows[0] ?? null;
}

/** Bumps session_epoch (password change, sign-out-everywhere, role change) — invalidates every cookie. */
export async function bumpSessionEpoch(tx: UserTx): Promise<number> {
  const { rows } = await tx.query<{ session_epoch: number }>(
    'UPDATE users SET session_epoch = session_epoch + 1 WHERE id = $1 RETURNING session_epoch',
    [tx.userId],
  );
  return rows[0]?.session_epoch ?? 0;
}

export async function setPasswordHash(tx: UserTx, passwordHash: string): Promise<void> {
  await tx.query('UPDATE users SET password_hash = $2, session_epoch = session_epoch + 1 WHERE id = $1', [tx.userId, passwordHash]);
}

// ─────────────────────────────────────────── profiles

export async function getProfile(tx: UserTx): Promise<ProfileRow | null> {
  const { rows } = await tx.query<ProfileRow>('SELECT * FROM profiles WHERE user_id = $1', [tx.userId]);
  return rows[0] ?? null;
}

const PROFILE_COLUMNS = [
  'display_name', 'timezone', 'locale', 'unit_system', 'body_weight_unit', 'load_unit', 'length_unit', 'distance_unit',
  'energy_unit', 'week_start', 'day_boundary_minutes', 'birth_year', 'sex_for_energy_equations', 'height_cm',
  'activity_level', 'onboarding_completed_at',
] as const;
export type ProfilePatch = Partial<Pick<ProfileRow, (typeof PROFILE_COLUMNS)[number]>>;

export async function updateProfile(tx: UserTx, patch: ProfilePatch): Promise<ProfileRow> {
  const entries = Object.entries(patch).filter(([k, v]) => v !== undefined && (PROFILE_COLUMNS as readonly string[]).includes(k));
  if (entries.length === 0) {
    const current = await getProfile(tx);
    if (!current) throw new Error('profile missing');
    return current;
  }
  const sets = entries.map(([k], i) => `${k} = $${i + 2}`).join(', ');
  const { rows } = await tx.query<ProfileRow>(`UPDATE profiles SET ${sets} WHERE user_id = $1 RETURNING *`, [
    tx.userId,
    ...entries.map(([, v]) => v),
  ]);
  return rows[0]!;
}

// ─────────────────────────────────────────── preferences

export async function listPreferences(tx: UserTx, namespace?: string): Promise<PreferenceRow[]> {
  const { rows } = await tx.query<PreferenceRow>(
    `SELECT * FROM preferences WHERE user_id = $1 AND ($2::text IS NULL OR namespace = $2) ORDER BY namespace, key`,
    [tx.userId, namespace ?? null],
  );
  return rows;
}

export async function getPreference<T = unknown>(tx: UserTx, namespace: string, key: string): Promise<T | undefined> {
  const { rows } = await tx.query<{ value_json: T }>(
    'SELECT value_json FROM preferences WHERE user_id = $1 AND namespace = $2 AND key = $3',
    [tx.userId, namespace, key],
  );
  return rows[0]?.value_json;
}

export async function setPreference(
  tx: UserTx,
  namespace: string,
  key: string,
  value: unknown,
  updatedBy: PreferenceRow['updated_by'] = 'user',
): Promise<PreferenceRow> {
  const { rows } = await tx.query<PreferenceRow>(
    `INSERT INTO preferences (user_id, namespace, key, value_json, updated_by) VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (user_id, namespace, key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [tx.userId, namespace, key, JSON.stringify(value), updatedBy],
  );
  return rows[0]!;
}

// ─────────────────────────────────────────── consent (append-only)

export async function recordConsent(
  tx: UserTx,
  input: {
    consentType: string;
    decision: ConsentRow['decision'];
    policyVersion: string;
    sourceChannel: 'ui' | 'setup_wizard' | 'mcp_consent_screen' | 'system';
    subjectType?: ConsentRow['subject_type'];
    subjectId?: string | null;
    scopes?: string[];
    details?: Record<string, unknown>;
    ipHash?: Buffer | null;
    userAgent?: string | null;
  },
): Promise<ConsentRow> {
  const { rows } = await tx.query<ConsentRow>(
    `INSERT INTO consent_records (user_id, consent_type, subject_type, subject_id, decision, scopes, policy_version,
       details_json, source_channel, ip_hash, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11) RETURNING *`,
    [
      tx.userId,
      input.consentType,
      input.subjectType ?? 'none',
      input.subjectId ?? null,
      input.decision,
      input.scopes ?? [],
      input.policyVersion,
      JSON.stringify(input.details ?? {}),
      input.sourceChannel,
      input.ipHash ?? null,
      input.userAgent ?? null,
    ],
  );
  return rows[0]!;
}

/** Current state = latest row per (consent_type, subject_id). */
export async function currentConsents(tx: UserTx): Promise<ConsentRow[]> {
  const { rows } = await tx.query<ConsentRow>(
    `SELECT DISTINCT ON (consent_type, subject_id) * FROM consent_records
     WHERE user_id = $1 ORDER BY consent_type, subject_id, created_at DESC, id DESC`,
    [tx.userId],
  );
  return rows;
}

// ─────────────────────────────────────────── goals

export async function listGoals(tx: UserTx, opts: { status?: GoalRow['status'][]; asOf?: string } = {}): Promise<GoalRow[]> {
  const { rows } = await tx.query<GoalRow>(
    `SELECT * FROM goals WHERE user_id = $1
       AND ($2::text[] IS NULL OR status = ANY($2))
       AND ($3::date IS NULL OR (effective_from <= $3 AND (effective_to IS NULL OR effective_to > $3)))
     ORDER BY kind, effective_from DESC`,
    [tx.userId, opts.status ?? null, opts.asOf ?? null],
  );
  return rows;
}

export async function getGoal(tx: UserTx, id: string): Promise<GoalRow | null> {
  const { rows } = await tx.query<GoalRow>('SELECT * FROM goals WHERE id = $1 AND user_id = $2', [id, tx.userId]);
  return rows[0] ?? null;
}

export interface GoalInsert {
  kind: GoalRow['kind'];
  status: GoalRow['status'];
  effectiveFrom: string;
  effectiveTo?: string | null;
  targetWeightKg?: number | null;
  targetRateKgPerWeek?: number | null;
  energyKcal?: number | null;
  proteinG?: number | null;
  carbohydrateG?: number | null;
  fatG?: number | null;
  fiberG?: number | null;
  sessionsPerWeek?: number | null;
  target?: Record<string, unknown>;
  rationale?: string | null;
  proposedBy?: GoalRow['proposed_by'];
  proposalToolInvocationId?: string | null;
  supersedesGoalId?: string | null;
  decidedAt?: Date | null;
}

export async function insertGoal(tx: UserTx, g: GoalInsert): Promise<GoalRow> {
  const { rows } = await tx.query<GoalRow>(
    `INSERT INTO goals (user_id, kind, status, effective_from, effective_to, target_weight_kg, target_rate_kg_per_week,
       energy_kcal, protein_g, carbohydrate_g, fat_g, fiber_g, sessions_per_week, target_json, rationale, proposed_by,
       proposal_tool_invocation_id, supersedes_goal_id, decided_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19) RETURNING *`,
    [
      tx.userId, g.kind, g.status, g.effectiveFrom, g.effectiveTo ?? null, g.targetWeightKg ?? null, g.targetRateKgPerWeek ?? null,
      g.energyKcal ?? null, g.proteinG ?? null, g.carbohydrateG ?? null, g.fatG ?? null, g.fiberG ?? null, g.sessionsPerWeek ?? null,
      JSON.stringify(g.target ?? {}), g.rationale ?? null, g.proposedBy ?? 'user', g.proposalToolInvocationId ?? null,
      g.supersedesGoalId ?? null, g.decidedAt ?? null,
    ],
  );
  return rows[0]!;
}

export async function setGoalStatus(tx: UserTx, id: string, status: GoalRow['status'], opts: { effectiveTo?: string | null; decided?: boolean } = {}): Promise<GoalRow | null> {
  const { rows } = await tx.query<GoalRow>(
    `UPDATE goals SET status = $3,
       effective_to = CASE WHEN $4::boolean THEN $5::date ELSE effective_to END,
       decided_at = CASE WHEN $6::boolean THEN now() ELSE decided_at END
     WHERE id = $1 AND user_id = $2 RETURNING *`,
    [id, tx.userId, status, opts.effectiveTo !== undefined, opts.effectiveTo ?? null, opts.decided ?? false],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────── audit (append-only)

export interface AuditInsert {
  actorType: AuditRow['actor_type'];
  action: string;
  outcome?: AuditRow['outcome'];
  actorRef?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  requestId?: string | null;
  agentRunId?: string | null;
  toolInvocationId?: string | null;
  mcpClientId?: string | null;
  ipHash?: Buffer | null;
  metadata?: Record<string, unknown>;
}

const auditParams = (userId: string | null, a: AuditInsert): unknown[] => [
  userId, a.actorType, a.actorRef ?? null, a.action, a.outcome ?? 'success', a.entityType ?? null, a.entityId ?? null,
  a.requestId ?? null, a.agentRunId ?? null, a.toolInvocationId ?? null, a.mcpClientId ?? null, a.ipHash ?? null,
  JSON.stringify(a.metadata ?? {}),
];
const AUDIT_SQL = `INSERT INTO audit_events (user_id, actor_type, actor_ref, action, outcome, entity_type, entity_id, request_id,
   agent_run_id, tool_invocation_id, mcp_client_id, ip_hash, metadata_json)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) RETURNING *`;

export async function appendAudit(tx: UserTx, a: AuditInsert): Promise<AuditRow> {
  const { rows } = await tx.query<AuditRow>(AUDIT_SQL, auditParams(tx.userId, a));
  return rows[0]!;
}

/** Instance/system events (user_id may be NULL). */
export async function appendSystemAudit(tx: SystemTx, userId: string | null, a: AuditInsert): Promise<AuditRow> {
  const { rows } = await tx.query<AuditRow>(AUDIT_SQL, auditParams(userId, a));
  return rows[0]!;
}

/** Activity timeline (newest first). */
export async function listAudit(tx: UserTx, opts: { limit?: number; before?: Date; entityType?: string } = {}): Promise<AuditRow[]> {
  const { rows } = await tx.query<AuditRow>(
    `SELECT * FROM audit_events WHERE user_id = $1
       AND ($2::timestamptz IS NULL OR created_at < $2) AND ($3::text IS NULL OR entity_type = $3)
     ORDER BY created_at DESC, id DESC LIMIT $4`,
    [tx.userId, opts.before ?? null, opts.entityType ?? null, Math.min(opts.limit ?? 50, 500)],
  );
  return rows;
}

// ─────────────────────────────────────────── idempotency (02 §3.2)

export type IdempotencyClaim =
  | { state: 'claimed'; row: IdempotencyRow }
  | { state: 'replay'; row: IdempotencyRow }
  | { state: 'in_progress'; row: IdempotencyRow }
  | { state: 'key_reused'; row: IdempotencyRow };

/** Claim a key. Same key + same hash → replay stored response; different hash → IDEMPOTENCY_KEY_REUSED. */
export async function claimIdempotencyKey(
  tx: UserTx,
  input: { key: string; scope: string; requestHash: Buffer; channel: IdempotencyRow['channel']; lockSeconds?: number },
): Promise<IdempotencyClaim> {
  const inserted = await tx.query<IdempotencyRow>(
    `INSERT INTO sync_idempotency_keys (user_id, idempotency_key, scope, request_hash, channel, locked_until)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
     ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING *`,
    [tx.userId, input.key, input.scope, input.requestHash, input.channel, input.lockSeconds ?? 30],
  );
  if (inserted.rows[0]) return { state: 'claimed', row: inserted.rows[0] };
  const { rows } = await tx.query<IdempotencyRow>(
    'SELECT * FROM sync_idempotency_keys WHERE user_id = $1 AND idempotency_key = $2 FOR UPDATE',
    [tx.userId, input.key],
  );
  const row = rows[0]!;
  if (!row.request_hash.equals(input.requestHash) || row.scope !== input.scope) return { state: 'key_reused', row };
  if (row.status === 'in_progress') return { state: 'in_progress', row };
  return { state: 'replay', row };
}

export async function completeIdempotencyKey(
  tx: UserTx,
  key: string,
  result: { status: 'completed' | 'failed_permanent'; responseStatus: number; responseBody: unknown; resourceType?: string; resourceId?: string },
): Promise<void> {
  await tx.query(
    `UPDATE sync_idempotency_keys SET status = $3, response_status = $4, response_body = $5::jsonb,
       resource_type = $6, resource_id = $7, completed_at = now(), locked_until = NULL
     WHERE user_id = $1 AND idempotency_key = $2`,
    [tx.userId, key, result.status, result.responseStatus, JSON.stringify(result.responseBody), result.resourceType ?? null, result.resourceId ?? null],
  );
}

export async function pruneExpiredIdempotencyKeys(tx: SystemTx): Promise<number> {
  const res = await tx.query('DELETE FROM sync_idempotency_keys WHERE expires_at < now()');
  return res.rowCount ?? 0;
}

// ─────────────────────────────────────────── notifications (Inbox)

export async function listNotifications(tx: UserTx, opts: { status?: string[]; limit?: number } = {}): Promise<NotificationRow[]> {
  const { rows } = await tx.query<NotificationRow>(
    `SELECT * FROM notifications WHERE user_id = $1 AND ($2::text[] IS NULL OR status = ANY($2))
     ORDER BY created_at DESC LIMIT $3`,
    [tx.userId, opts.status ?? null, Math.min(opts.limit ?? 50, 200)],
  );
  return rows;
}

export async function countUnreadNotifications(tx: UserTx): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND status IN ('pending','delivered')`,
    [tx.userId],
  );
  return rows[0]?.n ?? 0;
}

export async function upsertNotification(
  tx: UserTx,
  n: {
    category: string;
    title: string;
    explainWhy: string;
    dedupeKey: string;
    body?: string | null;
    action?: Record<string, unknown> | null;
    relatedEntityType?: string | null;
    relatedEntityId?: string | null;
    status?: string;
  },
): Promise<NotificationRow> {
  const { rows } = await tx.query<NotificationRow>(
    `INSERT INTO notifications (user_id, category, title, body, explain_why, action_json, related_entity_type, related_entity_id, dedupe_key, status)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)
     ON CONFLICT (user_id, dedupe_key) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body
     RETURNING *`,
    [
      tx.userId, n.category, n.title, n.body ?? null, n.explainWhy, n.action ? JSON.stringify(n.action) : null,
      n.relatedEntityType ?? null, n.relatedEntityId ?? null, n.dedupeKey, n.status ?? 'delivered',
    ],
  );
  return rows[0]!;
}

export async function markNotificationRead(tx: UserTx, id: string): Promise<boolean> {
  const res = await tx.query(
    `UPDATE notifications SET status = 'read', read_at = now() WHERE id = $1 AND user_id = $2 AND status IN ('pending','delivered')`,
    [id, tx.userId],
  );
  return (res.rowCount ?? 0) > 0;
}

// ─────────────────────────────────────────── invitations (multi_user)

/**
 * Expiry is computed from the database clock (`now() + ttl`) — the same clock `consumeInvitation` and the
 * `ui_expiry_chk` constraint use — so app/server clock skew can never mint an already-invalid invite.
 */
export async function createInvitation(
  tx: UserTx,
  input: { tokenHash: Buffer; email: string; role: 'admin' | 'member'; ttlSeconds: number },
): Promise<{ id: string; expires_at: Date }> {
  const { rows } = await tx.query<{ id: string; expires_at: Date }>(
    `INSERT INTO user_invitations (token_hash, email, role, invited_by_user_id, expires_at)
     VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5)) RETURNING id, expires_at`,
    [input.tokenHash, input.email, input.role, tx.userId, input.ttlSeconds],
  );
  return rows[0]!;
}

/** Pending (unconsumed, unrevoked, unexpired) invitation for an email — used by Google sign-up (system scope). */
export async function consumeInvitationForEmail(tx: SystemTx, email: string): Promise<{ id: string; email: string; role: 'admin' | 'member' } | null> {
  const { rows } = await tx.query<{ id: string; email: string; role: 'admin' | 'member' }>(
    `UPDATE user_invitations SET consumed_at = now()
      WHERE id = (SELECT id FROM user_invitations
                   WHERE email = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
                   ORDER BY created_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, email, role`,
    [email],
  );
  return rows[0] ?? null;
}

/** Atomically consume a valid invitation (system scope: the invitee has no account yet). */
export async function consumeInvitation(tx: SystemTx, tokenHash: Buffer): Promise<{ id: string; email: string; role: 'admin' | 'member' } | null> {
  const { rows } = await tx.query<{ id: string; email: string; role: 'admin' | 'member' }>(
    `UPDATE user_invitations SET consumed_at = now()
     WHERE token_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
     RETURNING id, email, role`,
    [tokenHash],
  );
  return rows[0] ?? null;
}
