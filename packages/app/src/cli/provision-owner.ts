/**
 * Provision (or re-provision) the sole instance owner from the environment — the production-safe alternative to the
 * web `/setup` flow.
 *
 *   OWNER_USERNAME=… OWNER_EMAIL=… OWNER_PASSWORD=… npm run auth:provision-owner
 *
 * Inputs (read ONLY from `process.env`, never from argv, so they stay out of shell history / `ps`):
 *   OWNER_USERNAME      optional*  lowercase login handle (3–32 chars: a-z 0-9 . _ -)
 *   OWNER_EMAIL         optional*  email login           (*at least one of username / email is required)
 *   OWNER_PASSWORD      required   ≥ 12 characters (hashed with Argon2id; never logged)
 *   OWNER_DISPLAY_NAME  optional
 *   OWNER_TIMEZONE      optional   IANA zone (default UTC on create)
 *   OWNER_EMAIL_VERIFIED optional  `true` marks the email verified (you control the mailbox). Required for a Gmail
 *                                  owner who also wants "Sign in with Google" to auto-link to this password account.
 *   OWNER_UNLINK_GOOGLE optional   `true` clears any linked Google identity
 *   OWNER_GOOGLE_SUB    optional   pin a specific Google subject
 *
 * Behaviour (one system transaction under the shared bootstrap advisory lock):
 *   - no owner yet  → create the owner + profile
 *   - owner exists  → update its username/email/password, re-activate it, clear the lockout, bump `session_epoch`
 *                     (signs out every device) AND revoke every active MCP token, then update the profile
 *                     name/timezone. A changed email resets verification (and unlinks Google) unless
 *                     OWNER_EMAIL_VERIFIED=true re-asserts it.
 *   - another account already uses the requested username/email → abort without changes
 * Appends a `system` audit record and prints a non-secret summary.
 */
import { pathToFileURL } from 'node:url';
import { hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@cadence/crypto';
import { createPool, identityRepo, loadRootEnv, ScopedDb, type Pool, type UserRow } from '@cadence/db';
import { BOOTSTRAP_LOCK_KEY, NEW_USERNAME_PATTERN } from '../auth';
import { isValidTimezone } from '../util/time';

export interface ProvisionOwnerInput {
  username?: string | undefined;
  email?: string | undefined;
  password: string;
  displayName?: string | undefined;
  timezone?: string | undefined;
  unlinkGoogle?: boolean | undefined;
  googleSub?: string | null | undefined;
  /** Mark the email verified (`OWNER_EMAIL_VERIFIED=true`). */
  emailVerified?: boolean | undefined;
}

export interface ProvisionOwnerResult {
  userId: string;
  action: 'created' | 'updated';
  username: string | null;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Validate + normalise. Throws with a message that never contains the password. */
export function normalizeOwnerInput(raw: ProvisionOwnerInput): Required<Pick<ProvisionOwnerInput, 'password'>> & {
  username: string | null;
  email: string | null;
  displayName: string | null;
  timezone: string | null;
} {
  const username = raw.username?.trim().toLowerCase() || null;
  const email = raw.email?.trim().toLowerCase() || null;
  if (!username && !email) throw new Error('Set OWNER_USERNAME and/or OWNER_EMAIL');
  if (username && !NEW_USERNAME_PATTERN.test(username)) throw new Error('OWNER_USERNAME must be 3–32 chars: a-z, 0-9, ".", "_" or "-", starting with a letter or digit');
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) throw new Error('OWNER_EMAIL is not a valid email address');
  if (typeof raw.password !== 'string' || raw.password.length < MIN_PASSWORD_LENGTH) throw new Error(`OWNER_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (raw.password.length > MAX_PASSWORD_LENGTH) throw new Error('OWNER_PASSWORD is too long');
  const displayName = raw.displayName?.trim() || null;
  if (displayName && displayName.length > 80) throw new Error('OWNER_DISPLAY_NAME must be at most 80 characters');
  const timezone = raw.timezone?.trim() || null;
  if (timezone && !isValidTimezone(timezone)) throw new Error('OWNER_TIMEZONE must be a valid IANA timezone (e.g. America/New_York)');
  return { username, email, password: raw.password, displayName, timezone };
}

export async function provisionOwner(pool: Pool, raw: ProvisionOwnerInput): Promise<ProvisionOwnerResult> {
  const input = normalizeOwnerInput(raw);
  const passwordHash = await hashPassword(input.password);
  const db = new ScopedDb(pool);
  return db.withSystemTransaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_LOCK_KEY]);
    const { rows } = await tx.query<UserRow>(`SELECT * FROM users WHERE role = 'owner' FOR UPDATE`);
    const owner = rows[0] ?? null;

    // Refuse to steal an identifier that belongs to a different account.
    const conflicts = await tx.query<{ id: string }>(
      `SELECT id FROM users WHERE id IS DISTINCT FROM $1::uuid AND (($2::citext IS NOT NULL AND username = $2::citext) OR ($3::citext IS NOT NULL AND email = $3::citext)) LIMIT 1`,
      [owner?.id ?? null, input.username, input.email],
    );
    if (conflicts.rows[0]) throw new Error('Another account already uses OWNER_USERNAME or OWNER_EMAIL; no changes made');

    if (!owner) {
      const created = await identityRepo.createUser(tx, {
        email: input.email,
        username: input.username,
        passwordHash,
        role: 'owner',
        emailVerified: raw.emailVerified === true && input.email !== null,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        timezone: input.timezone ?? 'UTC',
      });
      await identityRepo.appendSystemAudit(tx, created.id, { actorType: 'system', action: 'auth.provision_owner', metadata: { action: 'created', via: 'cli', email_verified: raw.emailVerified === true && input.email !== null } });
      return { userId: created.id, action: 'created' as const, username: input.username };
    }

    const emailChanged = Boolean(input.email && owner.email && input.email !== owner.email.toLowerCase());
    const clearGoogle = raw.unlinkGoogle === true || emailChanged;
    const explicitGoogleSub = raw.googleSub?.trim() || null;
    const verifyEmail = raw.emailVerified === true;

    const updated = await tx.query<{ username: string | null }>(
      `UPDATE users
          SET username = coalesce($2::citext, username),
              email = coalesce($3::citext, email),
              email_verified_at = CASE WHEN $8 THEN (CASE WHEN $5 THEN now() ELSE coalesce(email_verified_at, now()) END)
                                       WHEN $5 THEN NULL ELSE email_verified_at END,
              google_sub = CASE WHEN $6::text IS NOT NULL THEN $6 ELSE CASE WHEN $7 THEN NULL ELSE google_sub END END,
              password_hash = $4,
              status = 'active',
              deletion_requested_at = NULL,
              failed_login_count = 0,
              locked_until = NULL,
              session_epoch = session_epoch + 1
        WHERE id = $1
        RETURNING username::text AS username`,
      [owner.id, input.username, input.email, passwordHash, emailChanged, explicitGoogleSub, clearGoogle, verifyEmail],
    );
    // Sessions die with the epoch bump; MCP tokens are independent bearer credentials and must be revoked too.
    const mcp = await tx.query(`UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = 'password_change' WHERE user_id = $1 AND revoked_at IS NULL`, [owner.id]);
    const profile = await tx.query(
      `UPDATE profiles SET display_name = coalesce($2, display_name), timezone = coalesce($3, timezone) WHERE user_id = $1`,
      [owner.id, input.displayName, input.timezone],
    );
    if ((profile.rowCount ?? 0) === 0) {
      await tx.query(`INSERT INTO profiles (user_id, display_name, timezone) VALUES ($1, $2, $3)`, [owner.id, input.displayName, input.timezone ?? 'UTC']);
    }
    await identityRepo.appendSystemAudit(tx, owner.id, {
      actorType: 'system',
      action: 'auth.provision_owner',
      metadata: { action: 'updated', via: 'cli', sessions_revoked: true, mcp_tokens_revoked: mcp.rowCount ?? 0, google_unlinked: clearGoogle && !explicitGoogleSub, email_verified: verifyEmail },
    });
    return { userId: owner.id, action: 'updated' as const, username: updated.rows[0]?.username ?? null };
  });
}

async function main(): Promise<void> {
  loadRootEnv();
  const env = process.env;
  const input: ProvisionOwnerInput = {
    username: env.OWNER_USERNAME,
    email: env.OWNER_EMAIL,
    password: env.OWNER_PASSWORD ?? '',
    displayName: env.OWNER_DISPLAY_NAME,
    timezone: env.OWNER_TIMEZONE,
    unlinkGoogle: /^(1|true|yes)$/i.test(env.OWNER_UNLINK_GOOGLE ?? ''),
    googleSub: env.OWNER_GOOGLE_SUB?.trim() || undefined,
    emailVerified: /^(1|true|yes)$/i.test(env.OWNER_EMAIL_VERIFIED ?? ''),
  };
  const pool = createPool({ max: 1, applicationName: 'cadence-provision-owner' });
  try {
    const res = await provisionOwner(pool, input);
    console.log(`owner ready: username=${res.username ?? '—'}, role=owner, action=${res.action}${res.action === 'updated' ? ', sessions revoked' : ''}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    // Error messages above never include the password or hash.
    console.error(`provision-owner failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
