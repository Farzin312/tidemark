/**
 * Provision (or re-provision) a non-owner account — admin or member — from the environment. The CLI counterpart of an
 * invitation for operators who prefer not to send invite links (e.g. a household instance).
 *
 *   USER_USERNAME=… USER_EMAIL=… USER_PASSWORD=… USER_ROLE=member npm run auth:provision-user
 *
 * Inputs (read ONLY from `process.env`, never from argv, so they stay out of shell history / `ps`):
 *   USER_USERNAME        optional*  lowercase login handle (3–32 chars: a-z 0-9 . _ -)
 *   USER_EMAIL           optional*  email login            (*at least one of username / email is required)
 *   USER_PASSWORD        required   ≥ 12 characters (hashed with Argon2id; never logged)
 *   USER_ROLE            optional   `member` (default) or `admin`; `owner` is refused — use auth:provision-owner
 *   USER_DISPLAY_NAME    optional
 *   USER_TIMEZONE        optional   IANA zone (default UTC on create)
 *   USER_EMAIL_VERIFIED  optional   `true` marks the email verified (lets a Gmail user auto-link Google sign-in)
 *   USER_UNLINK_GOOGLE   optional   `true` clears any linked Google identity
 *
 * Behaviour (one system transaction):
 *   - the username / email matches no account → create the user + profile
 *   - it matches exactly one non-owner account → update username/email/role/password, re-activate it, clear the
 *     lockout, bump `session_epoch` (signs out every device) and revoke every active MCP token
 *   - it matches the owner, or username and email match two different accounts → abort without changes
 * Appends a `system` audit record and prints a non-secret summary.
 */
import { pathToFileURL } from 'node:url';
import { hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@cadence/crypto';
import { createPool, identityRepo, loadRootEnv, ScopedDb, type Pool, type UserRow } from '@cadence/db';
import { NEW_USERNAME_PATTERN } from '../auth';
import { isValidTimezone } from '../util/time';

export type ProvisionedRole = 'member' | 'admin';

export interface ProvisionUserInput {
  username?: string | undefined;
  email?: string | undefined;
  password: string;
  role?: string | undefined;
  displayName?: string | undefined;
  timezone?: string | undefined;
  emailVerified?: boolean | undefined;
  unlinkGoogle?: boolean | undefined;
}

export interface NormalizedUserInput {
  username: string | null;
  email: string | null;
  password: string;
  role: ProvisionedRole;
  displayName: string | null;
  timezone: string | null;
  emailVerified: boolean;
  unlinkGoogle: boolean;
}

export interface ProvisionUserResult {
  userId: string;
  action: 'created' | 'updated';
  username: string | null;
  role: ProvisionedRole;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Validate + normalise. Throws with a message that never contains the password. */
export function normalizeUserInput(raw: ProvisionUserInput): NormalizedUserInput {
  const username = raw.username?.trim().toLowerCase() || null;
  const email = raw.email?.trim().toLowerCase() || null;
  if (!username && !email) throw new Error('Set USER_USERNAME and/or USER_EMAIL');
  if (username && !NEW_USERNAME_PATTERN.test(username)) throw new Error('USER_USERNAME must be 3–32 chars: a-z, 0-9, ".", "_" or "-", starting with a letter or digit');
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) throw new Error('USER_EMAIL is not a valid email address');
  const roleRaw = raw.role?.trim().toLowerCase() || 'member';
  if (roleRaw === 'owner') throw new Error('USER_ROLE=owner is not allowed; use npm run auth:provision-owner');
  if (roleRaw !== 'member' && roleRaw !== 'admin') throw new Error('USER_ROLE must be "member" or "admin"');
  if (typeof raw.password !== 'string' || raw.password.length < MIN_PASSWORD_LENGTH) throw new Error(`USER_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (raw.password.length > MAX_PASSWORD_LENGTH) throw new Error('USER_PASSWORD is too long');
  const displayName = raw.displayName?.trim() || null;
  if (displayName && displayName.length > 80) throw new Error('USER_DISPLAY_NAME must be at most 80 characters');
  const timezone = raw.timezone?.trim() || null;
  if (timezone && !isValidTimezone(timezone)) throw new Error('USER_TIMEZONE must be a valid IANA timezone (e.g. America/New_York)');
  return {
    username,
    email,
    password: raw.password,
    role: roleRaw,
    displayName,
    timezone,
    emailVerified: raw.emailVerified === true && email !== null,
    unlinkGoogle: raw.unlinkGoogle === true,
  };
}

export async function provisionUser(pool: Pool, raw: ProvisionUserInput): Promise<ProvisionUserResult> {
  const input = normalizeUserInput(raw);
  const passwordHash = await hashPassword(input.password);
  const db = new ScopedDb(pool);
  return db.withSystemTransaction(async (tx) => {
    const { rows: matches } = await tx.query<UserRow>(
      `SELECT * FROM users
        WHERE ($1::citext IS NOT NULL AND username = $1::citext) OR ($2::citext IS NOT NULL AND email = $2::citext)
        ORDER BY id FOR UPDATE`,
      [input.username, input.email],
    );
    if (matches.length > 1) throw new Error('USER_USERNAME and USER_EMAIL belong to two different accounts; no changes made');
    const existing = matches[0] ?? null;
    if (existing?.role === 'owner') throw new Error('That account is the instance owner; use npm run auth:provision-owner; no changes made');

    if (!existing) {
      const created = await identityRepo.createUser(tx, {
        email: input.email,
        username: input.username,
        passwordHash,
        role: input.role,
        emailVerified: input.emailVerified,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        timezone: input.timezone ?? 'UTC',
      });
      await identityRepo.appendSystemAudit(tx, created.id, {
        actorType: 'system',
        action: 'auth.provision_user',
        metadata: { action: 'created', via: 'cli', role: input.role, email_verified: input.emailVerified },
      });
      return { userId: created.id, action: 'created' as const, username: input.username, role: input.role };
    }

    const emailChanged = Boolean(input.email && existing.email && input.email !== existing.email.toLowerCase());
    const clearGoogle = input.unlinkGoogle || emailChanged;
    const updated = await tx.query<{ username: string | null }>(
      `UPDATE users
          SET username = coalesce($2::citext, username),
              email = coalesce($3::citext, email),
              role = $4,
              email_verified_at = CASE WHEN $8 THEN (CASE WHEN $6 THEN now() ELSE coalesce(email_verified_at, now()) END)
                                       WHEN $6 THEN NULL ELSE email_verified_at END,
              google_sub = CASE WHEN $7 THEN NULL ELSE google_sub END,
              password_hash = $5,
              status = 'active',
              deletion_requested_at = NULL,
              failed_login_count = 0,
              locked_until = NULL,
              session_epoch = session_epoch + 1
        WHERE id = $1
        RETURNING username::text AS username`,
      [existing.id, input.username, input.email, input.role, passwordHash, emailChanged, clearGoogle, input.emailVerified],
    );
    const mcp = await tx.query(`UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = 'password_change' WHERE user_id = $1 AND revoked_at IS NULL`, [existing.id]);
    const profile = await tx.query(`UPDATE profiles SET display_name = coalesce($2, display_name), timezone = coalesce($3, timezone) WHERE user_id = $1`, [
      existing.id,
      input.displayName,
      input.timezone,
    ]);
    if ((profile.rowCount ?? 0) === 0) {
      await tx.query(`INSERT INTO profiles (user_id, display_name, timezone) VALUES ($1, $2, $3)`, [existing.id, input.displayName, input.timezone ?? 'UTC']);
    }
    await identityRepo.appendSystemAudit(tx, existing.id, {
      actorType: 'system',
      action: 'auth.provision_user',
      metadata: {
        action: 'updated',
        via: 'cli',
        role: input.role,
        previous_role: existing.role,
        sessions_revoked: true,
        mcp_tokens_revoked: mcp.rowCount ?? 0,
        google_unlinked: clearGoogle,
        email_verified: input.emailVerified,
      },
    });
    return { userId: existing.id, action: 'updated' as const, username: updated.rows[0]?.username ?? null, role: input.role };
  });
}

async function main(): Promise<void> {
  loadRootEnv();
  const env = process.env;
  const input: ProvisionUserInput = {
    username: env.USER_USERNAME,
    email: env.USER_EMAIL,
    password: env.USER_PASSWORD ?? '',
    role: env.USER_ROLE,
    displayName: env.USER_DISPLAY_NAME,
    timezone: env.USER_TIMEZONE,
    emailVerified: /^(1|true|yes)$/i.test(env.USER_EMAIL_VERIFIED ?? ''),
    unlinkGoogle: /^(1|true|yes)$/i.test(env.USER_UNLINK_GOOGLE ?? ''),
  };
  const pool = createPool({ max: 1, applicationName: 'cadence-provision-user' });
  try {
    const res = await provisionUser(pool, input);
    console.log(`user ready: username=${res.username ?? '—'}, role=${res.role}, action=${res.action}${res.action === 'updated' ? ', sessions + MCP tokens revoked' : ''}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    // Error messages above never include the password or hash.
    console.error(`provision-user failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
