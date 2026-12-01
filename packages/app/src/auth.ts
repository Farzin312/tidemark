/**
 * Authentication: Argon2id passwords, JWE-sealed session cookies (HttpOnly, SameSite=Lax, Path=/, Secure outside
 * local http dev), lockout after repeated failures, email-or-username login, the demo owner login, registration
 * (first owner / invite) and invitations. Session validity is tied to `users.session_epoch` so sign-out-everywhere
 * and password changes revoke every cookie.
 *
 * Bootstrap: creating the first (owner) account takes `pg_advisory_xact_lock(BOOTSTRAP_LOCK_KEY)` — shared with Google
 * sign-up and the `auth:provision-owner` CLI — and fails closed in production without a setup token.
 */
import { z } from 'zod/v4';
import {
  deriveSessionKey,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  MIN_PASSWORD_LENGTH,
  sealSessionToken,
  sessionCookieOptions,
  shouldReissueSession,
  timingSafeEqual,
  unsealSessionToken,
  verifyPassword,
  type SessionCookieOptions,
} from '@cadence/crypto';
import { DEMO_EMAIL, identityRepo, type ScopedDb, type SystemTx } from '@cadence/db';
import type { AppConfig, AppEnv } from './config';
import { isValidTimezone } from './util/time';
import { AppError, Errors } from './errors';

/** Login handle: 3–32 chars, ASCII letters/digits first, then letters/digits/`.`/`_`/`-` (matches users_username_chk). */
export const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/;
/** Usernames are stored lowercase (the column is citext, so lookups are case-insensitive either way). */
export const NEW_USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
/** Shared transaction-scoped advisory lock for first-owner bootstrap (register, Google sign-up, provisioning CLI). */
export const BOOTSTRAP_LOCK_KEY = 72361001;

const EmailString = z.email().max(254);

/**
 * `{ identifier, password }` (email OR username) — and, for backwards compatibility, the legacy `{ email, password }`.
 * When both `identifier` and `email` are sent they must agree. Output is normalised to `{ identifier, password }`.
 */
export const LoginInput = z
  .object({
    identifier: z.string().trim().min(1).max(254).optional(),
    email: z.string().trim().min(1).max(254).optional(),
    password: z.string().min(1).max(1024),
  })
  .superRefine((v, ctx) => {
    const id = v.identifier ?? v.email;
    if (id === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Enter your email or username', path: ['identifier'] });
      return;
    }
    if (v.identifier !== undefined && v.email !== undefined && v.identifier.toLowerCase() !== v.email.toLowerCase()) {
      ctx.addIssue({ code: 'custom', message: 'identifier and email disagree; send only one', path: ['identifier'] });
      return;
    }
    const valid = id.includes('@') ? EmailString.safeParse(id.toLowerCase()).success : USERNAME_PATTERN.test(id);
    if (!valid) ctx.addIssue({ code: 'custom', message: 'Enter a valid email or username', path: [v.identifier !== undefined ? 'identifier' : 'email'] });
  })
  .transform((v) => {
    const id = v.identifier ?? v.email ?? '';
    return { identifier: id.includes('@') ? id.toLowerCase() : id, password: v.password };
  });
export type LoginInput = z.infer<typeof LoginInput>;

export const RegisterInput = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(NEW_USERNAME_PATTERN, 'Username must be 3–32 characters: letters, digits, ".", "_" or "-", starting with a letter or digit')
    .optional(),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(1024),
  display_name: z.string().trim().min(1).max(80).optional(),
  timezone: z.string().max(64).optional(),
  invite_token: z.string().min(16).max(200).optional(),
  setup_token: z.string().min(1).max(200).optional(),
});
export const InviteInput = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(['admin', 'member']).default('member') });
export type RegisterInput = z.infer<typeof RegisterInput>;

/** Public, unauthenticated instance capabilities for `/login` and `/setup` (`GET /api/v1/auth/status`). */
export interface AuthStatusDto {
  env: AppEnv;
  mode: 'single_user' | 'multi_user';
  demo_login_enabled: boolean;
  google_auth_enabled: boolean;
  has_owner: boolean;
  registration_mode: 'initial_owner' | 'invite_only' | 'closed';
  setup_token_required: boolean;
}

export interface CurrentUser {
  id: string;
  email: string | null;
  username: string | null;
  role: 'owner' | 'admin' | 'member';
  status: 'active' | 'disabled' | 'pending_deletion';
  display_name: string | null;
  timezone: string;
}

export interface InviteSummary {
  id: string;
  email: string;
  role: string;
  status: 'pending' | 'consumed' | 'revoked' | 'expired';
  expires_at: string;
  consumed_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface SessionIssue {
  user: CurrentUser;
  /** Sealed JWE (opaque); set it as the cookie value — never log it. */
  token: string;
  cookie: SessionCookieOptions;
}

export interface ResolvedSession {
  user: CurrentUser;
  /** Present when the cookie should be re-issued (rolling session). */
  reissue: SessionIssue | null;
}

const MAX_FAILED = 5;
let dummyHashPromise: Promise<string> | null = null;
/** A real Argon2id hash so unknown-email logins cost the same as wrong-password logins. */
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('cadence-timing-equalizer-0000');
  return dummyHashPromise;
}
const LOCK_MINUTES = 15;
const INVITE_TTL_SECONDS = 7 * 24 * 3600;

export class AuthService {
  readonly #db: ScopedDb;
  readonly #config: AppConfig;
  readonly #key: Uint8Array;
  readonly #now: () => Date;
  readonly cookie: SessionCookieOptions;

  constructor(db: ScopedDb, config: AppConfig, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#config = config;
    if (!config.sessionSecret) throw new Error('CADENCE_SESSION_SECRET is required');
    this.#key = deriveSessionKey(config.sessionSecret);
    this.#now = now;
    this.cookie = sessionCookieOptions({ publicUrl: config.publicUrl, nodeEnv: config.nodeEnv });
  }

  get cookieName(): string {
    return this.cookie.name;
  }

  async #loadUser(tx: SystemTx, id: string): Promise<(CurrentUser & { epoch: number }) | null> {
    const { rows } = await tx.query<{ id: string; email: string | null; username: string | null; role: CurrentUser['role']; status: CurrentUser['status']; session_epoch: number; display_name: string | null; timezone: string | null }>(
      `SELECT u.id, u.email, u.username::text AS username, u.role, u.status, u.session_epoch, p.display_name, p.timezone FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = $1`,
      [id],
    );
    const r = rows[0];
    if (!r) return null;
    return { id: r.id, email: r.email, username: r.username, role: r.role, status: r.status, display_name: r.display_name, timezone: r.timezone ?? 'UTC', epoch: r.session_epoch };
  }

  async #issue(user: CurrentUser & { epoch: number }): Promise<SessionIssue> {
    const token = await sealSessionToken({ uid: user.id, epoch: user.epoch }, this.#key, { now: this.#now() });
    const { epoch: _epoch, ...pub } = user;
    return { user: pub, token, cookie: this.cookie };
  }

  /** Resolve the session cookie → user (null when absent, invalid, expired, revoked or disabled). */
  async getCurrentUser(sessionCookie: string | undefined | null): Promise<ResolvedSession | null> {
    const claims = await unsealSessionToken(sessionCookie, this.#key, { now: this.#now() });
    if (!claims) return null;
    const user = await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, claims.uid));
    if (!user || user.status !== 'active' || user.epoch !== claims.epoch) return null;
    const reissue = shouldReissueSession(claims, this.#now()) ? await this.#issue(user) : null;
    const { epoch: _epoch, ...pub } = user;
    return { user: pub, reissue };
  }

  /**
   * Password login by email OR username (identifiers containing `@` are emails). The account row is locked
   * `FOR UPDATE` so concurrent wrong-password attempts serialize and cannot slip past the 5-failure lockout.
   * Unknown, disabled and passwordless (Google-only) accounts all run a dummy Argon2id verification so response
   * timing does not reveal which identifiers exist.
   */
  async loginWithPassword(identifierRaw: string, password: string, meta: { ipHash?: Buffer | null } = {}): Promise<SessionIssue> {
    const raw = identifierRaw.trim();
    const identifier = raw.includes('@') ? raw.toLowerCase() : raw;
    const now = this.#now();
    const outcome = await this.#db.withSystemTransaction(async (tx) => {
      const user = identifier ? await identityRepo.findUserByIdentifier(tx, identifier, { forUpdate: true }) : null;
      // Always run a verification to keep timing similar for unknown users.
      if (!user) {
        await verifyPassword(await dummyHash(), password).catch(() => false);
        return { ok: false as const, reason: 'invalid' as const, userId: null };
      }
      if (user.status !== 'active') {
        await verifyPassword(await dummyHash(), password).catch(() => false);
        return { ok: false as const, reason: 'disabled' as const, userId: user.id };
      }
      if (user.locked_until && user.locked_until > now) return { ok: false as const, reason: 'locked' as const, userId: user.id, until: user.locked_until };
      if (!user.password_hash) {
        // Google-only account: there is no password to guess, but keep the timing identical.
        await verifyPassword(await dummyHash(), password).catch(() => false);
        return { ok: false as const, reason: 'invalid' as const, userId: user.id };
      }
      const ok = await verifyPassword(user.password_hash, password);
      if (!ok) {
        const failures = user.failed_login_count + 1;
        const lockUntil = failures >= MAX_FAILED ? new Date(now.getTime() + LOCK_MINUTES * 60_000) : null;
        await identityRepo.recordLoginResult(tx, user.id, false, lockUntil);
        await identityRepo.appendSystemAudit(tx, user.id, { actorType: 'user', action: 'auth.login', outcome: 'denied', ipHash: meta.ipHash ?? null, metadata: { reason: 'bad_password', locked: lockUntil !== null } });
        return { ok: false as const, reason: 'invalid' as const, userId: user.id };
      }
      await identityRepo.recordLoginResult(tx, user.id, true);
      await identityRepo.appendSystemAudit(tx, user.id, { actorType: 'user', action: 'auth.login', ipHash: meta.ipHash ?? null, metadata: { method: 'password', identifier: identifier.includes('@') ? 'email' : 'username' } });
      return { ok: true as const, userId: user.id };
    });
    if (!outcome.ok) {
      if (outcome.reason === 'locked') {
        const retry = Math.max(1, Math.ceil(((outcome.until?.getTime() ?? now.getTime()) - now.getTime()) / 1000));
        throw new AppError('RATE_LIMITED', 'Too many failed attempts. Try again later.', 429, { retryAfterS: retry });
      }
      throw Errors.unauthenticated('Email, username, or password is incorrect');
    }
    return this.issueSessionForVerifiedUser(outcome.userId);
  }

  /**
   * Issue a session cookie for a user who has ALREADY been authenticated by a trusted flow (password, Google OIDC).
   * Re-loads the row and refuses inactive accounts. Never expose this to unauthenticated input.
   */
  async issueSessionForVerifiedUser(userId: string): Promise<SessionIssue> {
    const user = await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, userId));
    if (!user || user.status !== 'active') throw Errors.unauthenticated();
    return this.#issue(user);
  }

  /**
   * Public instance capabilities for the sign-in / setup screens. Never throws: when the database is unreachable it
   * fails closed (`has_owner: true`, no initial-owner registration) so SSR `/login` and `/setup` render instead of 500.
   */
  async getAuthStatus(): Promise<AuthStatusDto> {
    const c = this.#config;
    let hasOwner = true;
    try {
      hasOwner = await this.#db.withSystemTransaction(async (tx) => {
        await tx.query(`SET LOCAL statement_timeout = '3000ms'`);
        return (await identityRepo.countUsers(tx)) > 0;
      });
    } catch (err) {
      console.warn('[cadence] auth status: database unavailable; failing closed', err instanceof Error ? err.message : err);
      hasOwner = true;
    }
    return {
      env: c.appEnv,
      mode: c.mode,
      demo_login_enabled: c.demoLoginEnabled,
      google_auth_enabled: Boolean(c.googleClientId && c.googleClientSecret),
      has_owner: hasOwner,
      registration_mode: !hasOwner ? 'initial_owner' : c.mode === 'multi_user' ? 'invite_only' : 'closed',
      setup_token_required: Boolean(c.setupToken) || c.appEnv === 'production',
    };
  }

  /** One-click demo login for the seeded owner (disabled in production unless CADENCE_DEMO_LOGIN=true). */
  async loginDemoOwner(): Promise<SessionIssue> {
    if (!this.#config.demoLoginEnabled) throw Errors.forbidden('Demo login is disabled on this instance');
    const user = await this.#db.withSystemTransaction(async (tx) => {
      const row = await identityRepo.findUserByEmail(tx, DEMO_EMAIL);
      if (!row || row.status !== 'active') return null;
      await identityRepo.recordLoginResult(tx, row.id, true);
      await identityRepo.appendSystemAudit(tx, row.id, { actorType: 'user', action: 'auth.login', metadata: { method: 'demo' } });
      return this.#loadUser(tx, row.id);
    });
    if (!user) throw Errors.notFound('Demo account (run npm run db:seed)');
    return this.#issue(user);
  }

  /**
   * First-owner setup or invite redemption. Runs under the shared bootstrap advisory lock; the setup token and invite
   * are validated BEFORE the (expensive) Argon2id hash. In production an empty instance without `CADENCE_SETUP_TOKEN`
   * fails closed — provision the owner with `npm run auth:provision-owner` instead.
   */
  async registerUser(input: RegisterInput): Promise<SessionIssue> {
    const tz = input.timezone && isValidTimezone(input.timezone) ? input.timezone : 'UTC';
    const username = input.username?.trim().toLowerCase() || undefined;
    if (username !== undefined && !NEW_USERNAME_PATTERN.test(username)) throw Errors.badRequest('Invalid username', 'username');
    const user = await this.#db.withSystemTransaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_LOCK_KEY]);
      const count = await identityRepo.countUsers(tx);
      let role: 'owner' | 'admin' | 'member';
      if (count === 0) {
        const expected = this.#config.setupToken;
        if (!expected) {
          if (this.#config.appEnv === 'production') {
            throw Errors.forbidden('A setup token or CLI provisioning is required to create the owner account in production');
          }
        } else if (!input.setup_token || !timingSafeEqual(input.setup_token, expected)) {
          throw Errors.forbidden('A valid setup token is required to create the owner account');
        }
        role = 'owner';
      } else {
        if (this.#config.mode === 'single_user') throw Errors.forbidden('This instance is single-user; registration is closed');
        if (!input.invite_token) throw Errors.forbidden('An invitation is required to register');
        const inv = await identityRepo.consumeInvitation(tx, hashToken(input.invite_token));
        if (!inv || inv.email.toLowerCase() !== input.email) throw Errors.forbidden('Invitation is invalid, expired or for a different email');
        role = inv.role;
      }
      if (await identityRepo.findUserByEmail(tx, input.email)) throw Errors.conflict('CONFLICT', 'An account with this email already exists');
      if (username && (await identityRepo.findUserByUsername(tx, username))) throw Errors.conflict('USERNAME_TAKEN', 'That username is already taken');
      const passwordHash = await hashPassword(input.password);
      const created = await identityRepo.createUser(tx, {
        email: input.email,
        ...(username ? { username } : {}),
        passwordHash,
        role,
        ...(input.display_name ? { displayName: input.display_name } : {}),
        timezone: tz,
      });
      await identityRepo.appendSystemAudit(tx, created.id, { actorType: 'user', action: 'auth.register', metadata: { role, method: 'password' } });
      return this.#loadUser(tx, created.id);
    });
    if (!user) throw Errors.internal('Registration failed');
    return this.#issue(user);
  }

  /** Clears the cookie client-side; `everywhere` also bumps session_epoch (revokes every device). */
  async logoutSession(userId: string, opts: { everywhere?: boolean } = {}): Promise<void> {
    await this.#db.withUserTransaction(userId, async (tx) => {
      if (opts.everywhere) await identityRepo.bumpSessionEpoch(tx);
      await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.logout', metadata: { everywhere: opts.everywhere === true } });
    });
  }

  async listInvites(userId: string): Promise<InviteSummary[]> {
    await this.#requireAdmin(userId);
    return this.#db.withUserTransaction(userId, async (tx) => {
      const { rows } = await tx.query<{ id: string; email: string; role: string; expires_at: Date; consumed_at: Date | null; revoked_at: Date | null; created_at: Date; expired: boolean }>(
        `SELECT id, email, role, expires_at, consumed_at, revoked_at, created_at, expires_at <= now() AS expired
           FROM user_invitations WHERE invited_by_user_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [tx.userId],
      );
      return rows.map((r) => ({
        id: r.id,
        email: r.email,
        role: r.role,
        status: r.consumed_at ? 'consumed' : r.revoked_at ? 'revoked' : r.expired ? 'expired' : 'pending',
        expires_at: r.expires_at.toISOString(),
        consumed_at: r.consumed_at?.toISOString() ?? null,
        revoked_at: r.revoked_at?.toISOString() ?? null,
        created_at: r.created_at.toISOString(),
      }));
    });
  }

  /** Revoke an unused, unrevoked invitation this owner/admin issued. 404 when missing, not theirs, or already used. */
  async revokeInvite(userId: string, inviteId: string): Promise<{ id: string; revoked: true }> {
    await this.#requireAdmin(userId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(inviteId)) throw Errors.notFound('Invitation');
    return this.#db.withUserTransaction(userId, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `UPDATE user_invitations SET revoked_at = now()
          WHERE id = $1 AND invited_by_user_id = $2 AND consumed_at IS NULL AND revoked_at IS NULL
          RETURNING id`,
        [inviteId, tx.userId],
      );
      if (!r.rows[0]) throw Errors.notFound('Pending invitation');
      await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.invite_revoke', entityType: 'user_invitation', entityId: inviteId });
      return { id: inviteId, revoked: true as const };
    });
  }

  /** Returns the invite link once; only its SHA-256 hash is stored. */
  async createInvite(userId: string, input: z.infer<typeof InviteInput>): Promise<{ id: string; email: string; role: string; expires_at: string; invite_url: string }> {
    if (this.#config.mode !== 'multi_user') throw Errors.forbidden('Invitations require CADENCE_MODE=multi_user');
    await this.#requireAdmin(userId);
    const token = generateOpaqueToken({ prefix: 'inv_', bytes: 32 });
    // Expiry comes from the database clock (the same clock that redeems it), not this process's clock.
    const created = await this.#db.withUserTransaction(userId, async (tx) => {
      const inv = await identityRepo.createInvitation(tx, { tokenHash: hashToken(token), email: input.email, role: input.role, ttlSeconds: INVITE_TTL_SECONDS });
      await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.invite', entityType: 'user_invitation', entityId: inv.id, metadata: { role: input.role } });
      return inv;
    });
    return { id: created.id, email: input.email, role: input.role, expires_at: created.expires_at.toISOString(), invite_url: `${this.#config.publicUrl}/setup?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(input.email)}` };
  }

  async #requireAdmin(userId: string): Promise<void> {
    const u = await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, userId));
    if (!u || (u.role !== 'owner' && u.role !== 'admin')) throw Errors.forbidden('Only the owner or an admin can manage invitations');
  }
}
