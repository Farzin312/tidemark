/**
 * Authentication: Argon2id passwords, JWE-sealed session cookies (HttpOnly, SameSite=Lax, Path=/, Secure outside
 * local http dev), email-or-username login, the demo login, registration (first owner / invite), invitations and
 * owner-only user management. Session validity is tied to `users.session_epoch` so sign-out-everywhere and password
 * changes revoke every cookie (sign-out-everywhere also revokes MCP tokens).
 *
 * Brute force: failed attempts are counted per (identifier, client IP) pair in `ops.rate_limit_buckets`
 * (`auth:login_pair`, 5 / 15 min, HMAC-keyed subject). The pair bucket is checked BEFORE the account lookup, so real
 * and unknown identifiers return the identical 429 and an attacker on one IP cannot lock the owner out of their own
 * network. A per-account backstop (`MAX_DISTRIBUTED_FAILED` = 25 failures → 15-minute lock, answered with the generic
 * 401) caps distributed credential stuffing.
 *
 * Bootstrap: creating the first (owner) account takes `pg_advisory_xact_lock(BOOTSTRAP_LOCK_KEY)` — shared with Google
 * sign-up and the `auth:provision-owner` CLI — and outside `development` fails closed without a setup token.
 */
import { createHmac, hkdfSync } from 'node:crypto';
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
import { DEMO_EMAIL, identityRepo, mcpRepo, rateLimitRepo, type ScopedDb, type SystemTx } from '@cadence/db';
import type { AppConfig, AppEnv } from './config';
import { isValidTimezone } from './util/time';
import { AppError, Errors } from './errors';
import { RATE_LIMITS, rateLimitingDisabled } from './rate-limit';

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
  /** Username (or email) of the inviting owner/admin. */
  invited_by?: string | null;
}

/** Owner-only user directory row (`GET /api/v1/auth/users`). */
export interface ManagedUserSummary {
  id: string;
  username: string | null;
  email: string | null;
  display_name: string | null;
  role: 'owner' | 'admin' | 'member';
  status: 'active' | 'disabled' | 'pending_deletion';
  created_at: string;
  last_login_at: string | null;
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

/** Per-account backstop against distributed credential stuffing (many IPs): lock for LOCK_MINUTES after this many. */
const MAX_DISTRIBUTED_FAILED = 25;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
  /** HMAC key for `auth:login_pair` subjects (never the raw identifier / IP in the table). */
  readonly #pairKey: Buffer;
  readonly #now: () => Date;
  readonly cookie: SessionCookieOptions;

  constructor(db: ScopedDb, config: AppConfig, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#config = config;
    if (!config.sessionSecret) throw new Error('CADENCE_SESSION_SECRET is required');
    this.#key = deriveSessionKey(config.sessionSecret);
    this.#pairKey = Buffer.from(hkdfSync('sha256', config.sessionSecret, 'cadence-login-pair', 'cadence auth:login_pair v1', 32));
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

  /** `auth:login_pair:<hmac(identifier, ipHash)>` — the per-(identifier, client IP) failed-attempt bucket. */
  loginPairKey(identifierRaw: string, ipHash?: Buffer | null): string {
    const normalized = identifierRaw.trim().toLowerCase();
    const ip = ipHash && ipHash.length > 0 ? ipHash.toString('hex') : 'local';
    return `auth:login_pair:${createHmac('sha256', this.#pairKey).update(`${normalized}:${ip}`).digest('hex').slice(0, 40)}`;
  }

  /**
   * Password login by email OR username (identifiers containing `@` are emails).
   *
   *   1. Serialize on the (identifier, IP) pair and peek its `auth:login_pair` bucket: 5 failures in 15 minutes answer
   *      429 `RATE_LIMITED` BEFORE the account is looked up — identical for real and unknown identifiers (no
   *      enumeration, no Argon2id work for the attacker).
   *   2. Look the account up `FOR UPDATE`. Unknown, disabled, distributed-locked (25 failures from any IPs) and
   *      passwordless (Google-only) accounts all run a dummy Argon2id verification and answer the generic 401.
   *   3. Every failure consumes one pair hit; wrong passwords also count toward the per-account backstop. Success
   *      resets the account counters and clears the pair bucket.
   */
  async loginWithPassword(identifierRaw: string, password: string, meta: { ipHash?: Buffer | null } = {}): Promise<SessionIssue> {
    const raw = identifierRaw.trim();
    const identifier = raw.includes('@') ? raw.toLowerCase() : raw;
    const now = this.#now();
    const pairPolicy = RATE_LIMITS['auth:login_pair'];
    const pairKey = this.loginPairKey(raw, meta.ipHash ?? null);
    const limited = !rateLimitingDisabled();
    type Outcome = { ok: true; userId: string } | { ok: false; reason: 'pair_limited'; retryAfterS: number } | { ok: false; reason: 'invalid' | 'disabled' | 'locked'; userId: string | null };
    const outcome = await this.#db.withSystemTransaction(async (tx): Promise<Outcome> => {
      if (limited) {
        // Concurrent attempts for the same pair serialize here, so the 5-attempt budget cannot be raced.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [pairKey]);
        const peek = await rateLimitRepo.getRateLimit(tx, { key: pairKey, limit: pairPolicy.limit, windowSeconds: pairPolicy.windowS, now });
        if (!peek.allowed) return { ok: false, reason: 'pair_limited', retryAfterS: peek.retryAfterS };
      }
      const fail = async (reason: 'invalid' | 'disabled' | 'locked', userId: string | null): Promise<Outcome> => {
        if (limited) await rateLimitRepo.consumeRateLimit(tx, { key: pairKey, limit: pairPolicy.limit, windowSeconds: pairPolicy.windowS, now });
        return { ok: false, reason, userId };
      };
      const user = identifier ? await identityRepo.findUserByIdentifier(tx, identifier, { forUpdate: true }) : null;
      // Always run a verification to keep timing similar for unknown / disabled / locked / passwordless accounts.
      if (!user) {
        await verifyPassword(await dummyHash(), password).catch(() => false);
        return fail('invalid', null);
      }
      if (user.status !== 'active' || (this.#config.appEnv === 'production' && user.email?.toLowerCase() === DEMO_EMAIL)) {
        await verifyPassword(await dummyHash(), password).catch(() => false);
        return fail('disabled', user.id);
      }
      if (user.locked_until && user.locked_until > now) {
        await verifyPassword(await dummyHash(), password).catch(() => false);
        await identityRepo.appendSystemAudit(tx, user.id, { actorType: 'user', action: 'auth.login', outcome: 'denied', ipHash: meta.ipHash ?? null, metadata: { reason: 'locked' } });
        return fail('locked', user.id);
      }
      if (!user.password_hash) {
        // Google-only account: there is no password to guess, but keep the timing identical.
        await verifyPassword(await dummyHash(), password).catch(() => false);
        return fail('invalid', user.id);
      }
      const ok = await verifyPassword(user.password_hash, password);
      if (!ok) {
        const failures = user.failed_login_count + 1;
        const lockUntil = failures >= MAX_DISTRIBUTED_FAILED ? new Date(now.getTime() + LOCK_MINUTES * 60_000) : null;
        await identityRepo.recordLoginResult(tx, user.id, false, lockUntil);
        await identityRepo.appendSystemAudit(tx, user.id, { actorType: 'user', action: 'auth.login', outcome: 'denied', ipHash: meta.ipHash ?? null, metadata: { reason: 'bad_password', locked: lockUntil !== null } });
        return fail('invalid', user.id);
      }
      await identityRepo.recordLoginResult(tx, user.id, true);
      if (limited) await rateLimitRepo.clearRateLimit(tx, pairKey);
      await identityRepo.appendSystemAudit(tx, user.id, { actorType: 'user', action: 'auth.login', ipHash: meta.ipHash ?? null, metadata: { method: 'password', identifier: identifier.includes('@') ? 'email' : 'username' } });
      return { ok: true, userId: user.id };
    });
    if (!outcome.ok) {
      if (outcome.reason === 'pair_limited') {
        throw new AppError('RATE_LIMITED', 'Too many failed attempts. Try again later.', 429, { retryAfterS: outcome.retryAfterS });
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
      demo_login_enabled: this.#isDemoLoginAllowed(),
      google_auth_enabled: Boolean(c.googleClientId && c.googleClientSecret),
      has_owner: hasOwner,
      registration_mode: !hasOwner ? 'initial_owner' : c.mode === 'multi_user' ? 'invite_only' : 'closed',
      setup_token_required: Boolean(c.setupToken) || c.appEnv !== 'development',
    };
  }

  #isDemoLoginAllowed(): boolean {
    const c = this.#config;
    if (c.appEnv === 'production' || !c.demoLoginEnabled) return false;
    if (c.mode === 'multi_user' && c.appEnv !== 'development' && process.env.CADENCE_ALLOW_MULTI_USER_DEMO !== 'true') {
      return false;
    }
    return true;
  }

  /**
   * One-click demo login for the seeded demo account. Unconditionally disabled in `production`; otherwise ON in
   * `development` (default) or `staging` only when explicitly enabled (plus `CADENCE_ALLOW_MULTI_USER_DEMO=true` for
   * multi-user staging) so a public demo account can never bypass invite-only registration.
   */
  async loginDemoOwner(): Promise<SessionIssue> {
    if (this.#config.appEnv === 'production' || !this.#config.demoLoginEnabled) {
      throw Errors.forbidden('Demo login is disabled on this instance');
    }
    if (this.#config.mode === 'multi_user' && this.#config.appEnv !== 'development' && process.env.CADENCE_ALLOW_MULTI_USER_DEMO !== 'true') {
      throw Errors.forbidden('Demo login is disabled on multi-user instances');
    }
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
   * are validated BEFORE the (expensive) Argon2id hash. Outside `development` (staging AND production) an empty
   * instance without `CADENCE_SETUP_TOKEN` fails closed — provision the owner with `npm run auth:provision-owner`.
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
          if (this.#config.appEnv !== 'development') {
            throw Errors.forbidden(`A setup token or CLI provisioning is required to create the owner account in ${this.#config.appEnv}`);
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

  /** Clears the cookie client-side; `everywhere` also bumps session_epoch and revokes every MCP token (all devices + apps). */
  async logoutSession(userId: string, opts: { everywhere?: boolean } = {}): Promise<void> {
    await this.#db.withUserTransaction(userId, async (tx) => {
      let mcpTokensRevoked = 0;
      if (opts.everywhere) {
        await identityRepo.bumpSessionEpoch(tx);
        mcpTokensRevoked = await mcpRepo.revokeAllTokensForUser(tx, 'user_revoked');
      }
      await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.logout', metadata: { everywhere: opts.everywhere === true, ...(opts.everywhere ? { mcp_tokens_revoked: mcpTokensRevoked } : {}) } });
    });
  }

  // ─────────────────────────────────────────── account self-service

  /**
   * Change (or, for password-less accounts such as Google sign-ins, set) the caller's password. Verifies the current
   * password when one exists, stores a new Argon2id hash, and bumps `session_epoch` (every other cookie dies). Returns a
   * fresh session for the current device. Wrong current password → 403 `INVALID_CURRENT_PASSWORD`.
   */
  async changePassword(userId: string, currentPassword: string | undefined, newPassword: string): Promise<SessionIssue> {
    if (newPassword.length < MIN_PASSWORD_LENGTH) throw Errors.badRequest(`New password must be at least ${MIN_PASSWORD_LENGTH} characters`, 'new_password');
    if (newPassword.length > 1024) throw Errors.badRequest('New password is too long', 'new_password');
    let denied: AppError | null = null;
    await this.#db.withUserTransaction(userId, async (tx) => {
      const { rows } = await tx.query<{ password_hash: string | null; email: string | null }>(`SELECT password_hash, email::text AS email FROM users WHERE id = $1 FOR UPDATE`, [tx.userId]);
      const row = rows[0];
      if (!row) throw Errors.unauthenticated();
      this.#assertNotDemo(row.email, 'change the password');
      if (row.password_hash) {
        const ok = currentPassword ? await verifyPassword(row.password_hash, currentPassword) : false;
        if (!ok) {
          // Commit the denied audit row, then refuse (throwing here would roll the audit back).
          denied = new AppError('INVALID_CURRENT_PASSWORD', currentPassword ? 'Current password is incorrect' : 'Enter your current password', 403, { field: 'current_password' });
          await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.password_change', outcome: 'denied', metadata: { reason: currentPassword ? 'wrong_current_password' : 'missing_current_password' } });
          return;
        }
      }
      await identityRepo.setPasswordHash(tx, await hashPassword(newPassword));
      await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.password_change', metadata: { had_password: row.password_hash !== null } });
    });
    if (denied) throw denied;
    const user = await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, userId));
    if (!user) throw Errors.unauthenticated();
    return this.#issue(user);
  }

  /**
   * Change the caller's username and/or email. Email changes require the current password when the account has one
   * (an attacker holding only a session cookie cannot take over the recovery identifier). Emails are trimmed and
   * lower-cased; uniqueness collisions → 409 (`USERNAME_TAKEN` / `CONFLICT`). Changing email clears its verification.
   */
  async updateAccount(userId: string, input: { username?: string | undefined; email?: string | undefined; current_password?: string | undefined }): Promise<CurrentUser> {
    const username = input.username?.trim().toLowerCase();
    const email = input.email?.trim().toLowerCase();
    if (username !== undefined && !NEW_USERNAME_PATTERN.test(username)) throw Errors.badRequest('Usernames are 3–32 characters: letters, digits, . _ -', 'username');
    if (email !== undefined && !EmailString.safeParse(email).success) throw Errors.badRequest('Enter a valid email address', 'email');
    if (username === undefined && email === undefined) throw Errors.badRequest('Provide a username or email to change');
    let denied: AppError | null = null;
    await this.#db.withUserTransaction(userId, async (tx) => {
      const { rows } = await tx.query<{ password_hash: string | null; email: string | null; username: string | null }>(
        `SELECT password_hash, email::text AS email, username::text AS username FROM users WHERE id = $1 FOR UPDATE`,
        [tx.userId],
      );
      const row = rows[0];
      if (!row) throw Errors.unauthenticated();
      this.#assertNotDemo(row.email, 'change account details');
      const emailChanged = email !== undefined && email !== (row.email ?? '').toLowerCase();
      const usernameChanged = username !== undefined && username !== (row.username ?? '').toLowerCase();
      if (emailChanged && row.password_hash) {
        const ok = input.current_password ? await verifyPassword(row.password_hash, input.current_password) : false;
        if (!ok) {
          denied = new AppError('INVALID_CURRENT_PASSWORD', input.current_password ? 'Current password is incorrect' : 'Enter your current password to change your email', 403, { field: 'current_password' });
          await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.account_update', outcome: 'denied', metadata: { fields: ['email'], reason: input.current_password ? 'wrong_current_password' : 'missing_current_password' } });
          return;
        }
      }
      if (!emailChanged && !usernameChanged) return;
      try {
        await tx.query('SAVEPOINT account_update');
        if (usernameChanged) await tx.query(`UPDATE users SET username = $2 WHERE id = $1`, [tx.userId, username]);
        if (emailChanged) await tx.query(`UPDATE users SET email = $2, email_verified_at = NULL WHERE id = $1`, [tx.userId, email]);
        await tx.query('RELEASE SAVEPOINT account_update');
      } catch (err) {
        await tx.query('ROLLBACK TO SAVEPOINT account_update');
        const constraint = (err as { constraint?: string }).constraint ?? '';
        if ((err as { code?: string }).code === '23505') {
          throw constraint.includes('username')
            ? Errors.conflict('USERNAME_TAKEN', 'That username is already taken')
            : Errors.conflict('CONFLICT', 'An account with this email already exists');
        }
        throw err;
      }
      await identityRepo.appendAudit(tx, {
        actorType: 'user',
        action: 'auth.account_update',
        metadata: { fields: [...(usernameChanged ? ['username'] : []), ...(emailChanged ? ['email'] : [])] },
      });
    });
    if (denied) throw denied;
    const user = await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, userId));
    if (!user) throw Errors.unauthenticated();
    const { epoch: _epoch, ...pub } = user;
    return pub;
  }

  /** Outside development the shared public demo account's credentials and identifiers are immutable. */
  #assertNotDemo(email: string | null, what: string): void {
    if (this.#config.appEnv !== 'development' && email?.toLowerCase() === DEMO_EMAIL) throw Errors.forbidden(`The demo account cannot ${what}`);
  }

  /**
   * Invitations visible to the caller: the owner sees EVERY invitation on the instance (with its inviter) for
   * oversight; an admin sees only their own (RLS-scoped).
   */
  async listInvites(userId: string): Promise<InviteSummary[]> {
    const actor = await this.#requireAdmin(userId);
    type Row = { id: string; email: string; role: string; expires_at: Date; consumed_at: Date | null; revoked_at: Date | null; created_at: Date; expired: boolean; invited_by: string | null };
    const toSummary = (r: Row): InviteSummary => ({
      id: r.id,
      email: r.email,
      role: r.role,
      status: r.consumed_at ? 'consumed' : r.revoked_at ? 'revoked' : r.expired ? 'expired' : 'pending',
      expires_at: r.expires_at.toISOString(),
      consumed_at: r.consumed_at?.toISOString() ?? null,
      revoked_at: r.revoked_at?.toISOString() ?? null,
      created_at: r.created_at.toISOString(),
      invited_by: r.invited_by,
    });
    if (actor.role === 'owner') {
      return this.#db.withSystemTransaction(async (tx) => {
        const { rows } = await tx.query<Row>(
          `SELECT i.id, i.email, i.role, i.expires_at, i.consumed_at, i.revoked_at, i.created_at, i.expires_at <= now() AS expired,
                  coalesce(u.username::text, u.email::text) AS invited_by
             FROM user_invitations i LEFT JOIN users u ON u.id = i.invited_by_user_id
            ORDER BY i.created_at DESC LIMIT 200`,
        );
        return rows.map(toSummary);
      });
    }
    const invitedBy = actor.username ?? actor.email;
    return this.#db.withUserTransaction(userId, async (tx) => {
      const { rows } = await tx.query<Row>(
        `SELECT id, email, role, expires_at, consumed_at, revoked_at, created_at, expires_at <= now() AS expired, $2::text AS invited_by
           FROM user_invitations WHERE invited_by_user_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [tx.userId, invitedBy],
      );
      return rows.map(toSummary);
    });
  }

  /**
   * Revoke an unused, unrevoked invitation. The owner may revoke any invitation; an admin only their own.
   * 404 when missing, not theirs, or already used / revoked.
   */
  async revokeInvite(userId: string, inviteId: string): Promise<{ id: string; revoked: true }> {
    const actor = await this.#requireAdmin(userId);
    if (!UUID_RE.test(inviteId)) throw Errors.notFound('Invitation');
    if (actor.role === 'owner') {
      return this.#db.withSystemTransaction(async (tx) => {
        const r = await tx.query<{ id: string }>(
          `UPDATE user_invitations SET revoked_at = now() WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL RETURNING id`,
          [inviteId],
        );
        if (!r.rows[0]) throw Errors.notFound('Pending invitation');
        await identityRepo.appendSystemAudit(tx, actor.id, { actorType: 'user', action: 'auth.invite_revoke', entityType: 'user_invitation', entityId: inviteId });
        return { id: inviteId, revoked: true as const };
      });
    }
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

  /**
   * Returns the invite link once; only its SHA-256 hash is stored. The token travels in the URL FRAGMENT
   * (`/setup#invite=…`) so it never reaches server access logs, proxies or `Referer` headers. Only the owner may
   * invite an admin (no admin → admin escalation chains).
   */
  async createInvite(userId: string, input: z.infer<typeof InviteInput>): Promise<{ id: string; email: string; role: string; expires_at: string; invite_url: string }> {
    if (this.#config.mode !== 'multi_user') throw Errors.forbidden('Invitations require CADENCE_MODE=multi_user');
    const actor = await this.#requireAdmin(userId);
    if (input.role === 'admin' && actor.role !== 'owner') throw Errors.forbidden('Only the owner can invite an admin');
    const token = generateOpaqueToken({ prefix: 'inv_', bytes: 32 });
    // Expiry comes from the database clock (the same clock that redeems it), not this process's clock.
    const created = await this.#db.withUserTransaction(userId, async (tx) => {
      const inv = await identityRepo.createInvitation(tx, { tokenHash: hashToken(token), email: input.email, role: input.role, ttlSeconds: INVITE_TTL_SECONDS });
      await identityRepo.appendAudit(tx, { actorType: 'user', action: 'auth.invite', entityType: 'user_invitation', entityId: inv.id, metadata: { role: input.role } });
      return inv;
    });
    return {
      id: created.id,
      email: input.email,
      role: input.role,
      expires_at: created.expires_at.toISOString(),
      invite_url: `${this.#config.publicUrl}/setup#invite=${encodeURIComponent(token)}&email=${encodeURIComponent(input.email)}`,
    };
  }

  /** Owner-only: every account on the instance (owner first, then admins, then members; oldest first). */
  async listUsers(ownerUserId: string): Promise<ManagedUserSummary[]> {
    await this.#requireOwner(ownerUserId);
    return this.#db.withSystemTransaction(async (tx) => {
      const { rows } = await tx.query<ManagedUserRow>(
        `${MANAGED_USER_SELECT}
          ORDER BY CASE u.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.created_at ASC, u.id ASC
          LIMIT 200`,
      );
      return rows.map(toManagedUser);
    });
  }

  /**
   * Owner-only: enable or disable another account. Disabling bumps `session_epoch` (every cookie dies) and revokes
   * every MCP token. The owner cannot change their own status or another owner's; pending-deletion accounts are left
   * to the deletion workflow (409).
   */
  async setUserStatus(ownerUserId: string, targetUserId: string, status: 'active' | 'disabled'): Promise<ManagedUserSummary> {
    const owner = await this.#requireOwner(ownerUserId);
    if (status !== 'active' && status !== 'disabled') throw Errors.validation('status must be active or disabled', 'status');
    if (!UUID_RE.test(targetUserId)) throw Errors.notFound('User');
    if (targetUserId.toLowerCase() === owner.id.toLowerCase()) throw Errors.forbidden('You cannot change your own account status');
    return this.#db.withSystemTransaction(async (tx) => {
      const { rows } = await tx.query<{ id: string; role: ManagedUserSummary['role']; status: ManagedUserSummary['status'] }>(
        `SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE`,
        [targetUserId],
      );
      const target = rows[0];
      if (!target) throw Errors.notFound('User');
      if (target.role === 'owner') throw Errors.forbidden('The owner account cannot be disabled');
      if (target.status === 'pending_deletion') throw Errors.conflict('CONFLICT', 'This account is pending deletion');
      let mcpTokensRevoked = 0;
      if (status === 'disabled') {
        await tx.query(`UPDATE users SET status = 'disabled', session_epoch = session_epoch + 1 WHERE id = $1`, [targetUserId]);
        const revoked = await tx.query(`UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = 'user_revoked' WHERE user_id = $1 AND revoked_at IS NULL`, [targetUserId]);
        mcpTokensRevoked = revoked.rowCount ?? 0;
      } else {
        await tx.query(`UPDATE users SET status = 'active' WHERE id = $1`, [targetUserId]);
      }
      await identityRepo.appendSystemAudit(tx, owner.id, {
        actorType: 'user',
        action: 'auth.user_status',
        entityType: 'user',
        entityId: targetUserId,
        metadata: { status, previous_status: target.status, ...(status === 'disabled' ? { mcp_tokens_revoked: mcpTokensRevoked } : {}) },
      });
      const updated = await tx.query<ManagedUserRow>(`${MANAGED_USER_SELECT} WHERE u.id = $1`, [targetUserId]);
      return toManagedUser(updated.rows[0]!);
    });
  }

  /**
   * Loads the caller and requires `owner` or `admin`. Outside development the public demo account is never allowed to
   * manage invitations, even if it holds an admin/owner role.
   */
  async #requireAdmin(userId: string): Promise<CurrentUser> {
    const u = UUID_RE.test(userId) ? await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, userId)) : null;
    if (!u || u.status !== 'active' || (u.role !== 'owner' && u.role !== 'admin')) throw Errors.forbidden('Only the owner or an admin can manage invitations');
    if (this.#config.appEnv !== 'development' && u.email?.toLowerCase() === DEMO_EMAIL) throw Errors.forbidden('The demo account cannot manage invitations');
    const { epoch: _epoch, ...pub } = u;
    return pub;
  }

  async #requireOwner(userId: string): Promise<CurrentUser> {
    const u = UUID_RE.test(userId) ? await this.#db.withSystemTransaction((tx) => this.#loadUser(tx, userId)) : null;
    if (!u || u.status !== 'active' || u.role !== 'owner') throw Errors.forbidden('Only the owner can manage users');
    if (this.#config.appEnv !== 'development' && u.email?.toLowerCase() === DEMO_EMAIL) throw Errors.forbidden('The demo account cannot manage users');
    const { epoch: _epoch, ...pub } = u;
    return pub;
  }
}

interface ManagedUserRow {
  id: string;
  username: string | null;
  email: string | null;
  display_name: string | null;
  role: ManagedUserSummary['role'];
  status: ManagedUserSummary['status'];
  created_at: Date;
  last_login_at: Date | null;
}

const MANAGED_USER_SELECT = `SELECT u.id, u.username::text AS username, u.email::text AS email, p.display_name, u.role, u.status, u.created_at, u.last_login_at
   FROM users u LEFT JOIN profiles p ON p.user_id = u.id`;

function toManagedUser(r: ManagedUserRow): ManagedUserSummary {
  return {
    id: r.id,
    username: r.username,
    email: r.email,
    display_name: r.display_name,
    role: r.role,
    status: r.status,
    created_at: r.created_at.toISOString(),
    last_login_at: r.last_login_at?.toISOString() ?? null,
  };
}
