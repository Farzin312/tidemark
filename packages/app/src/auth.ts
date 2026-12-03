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
import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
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
import { DEMO_EMAIL, identityRepo, mcpRepo, rateLimitRepo, type ScopedDb, type SystemTx, type UserTx } from '@cadence/db';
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
  /**
   * Household owner this session runs under (decrypted JWE `hh` claim only — never request input). Set for direct
   * owner sign-ins and household profile switches; `null` / absent for standalone member and admin sessions.
   */
  householdOwnerId?: string | null;
  /** The owner's `session_epoch` stamped into the cookie (`hhEpoch`); owner revocation invalidates switched sessions. */
  householdOwnerEpoch?: number | null;
}

/** The household view of a session — what the profile switcher endpoints act on. */
export interface HouseholdSession {
  userId: string;
  householdOwnerId?: string | null | undefined;
  householdOwnerEpoch?: number | null | undefined;
}

/** Household profile switcher card (no email / username / secrets). */
export interface HouseholdProfileSummary {
  id: string;
  display_name: string | null;
  sex: 'male' | 'female' | 'unspecified';
  mascot_gender: 'auto' | 'boy' | 'girl';
  role: CurrentUser['role'];
  is_owner: boolean;
  /** The profile this session is currently acting as. */
  is_active: boolean;
  /** Has its own password (can also sign in standalone). Managed household profiles normally do not. */
  has_password: boolean;
}

export interface HouseholdProfilesDto {
  can_switch: boolean;
  active_user_id: string;
  owner_id: string | null;
  /** The owner shares their own AI model connections with linked profiles (`household.share_models`). */
  share_models: boolean;
  profiles: HouseholdProfileSummary[];
}

/** Linked household profiles per owner (managed, passwordless sub-profiles). */
export const MAX_HOUSEHOLD_PROFILES = 8;
const HouseholdSex = z.enum(['male', 'female', 'unspecified']);
const HouseholdMascot = z.enum(['auto', 'boy', 'girl']);
export const HouseholdProfileCreateInput = z.strictObject({
  display_name: z.string().trim().min(1).max(80),
  sex: HouseholdSex.optional(),
  mascot_gender: HouseholdMascot.optional(),
  unit_system: z.enum(['metric', 'imperial']).optional(),
});
export type HouseholdProfileCreateInput = z.infer<typeof HouseholdProfileCreateInput>;
export const HouseholdProfilePatchInput = z.strictObject({
  display_name: z.string().trim().min(1).max(80).optional(),
  sex: HouseholdSex.optional(),
  mascot_gender: HouseholdMascot.optional(),
  remove: z.boolean().optional(),
});
export type HouseholdProfilePatchInput = z.infer<typeof HouseholdProfilePatchInput>;
export const HouseholdSwitchInput = z.strictObject({ user_id: z.uuid() });

function parseHousehold<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue && issue.path.length ? issue.path.map(String).join('.') : undefined;
  throw Errors.badRequest(issue ? `${field ? `${field}: ` : ''}${issue.message}` : 'Invalid input', field);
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

  /**
   * Seal a session cookie. Household stamping (`hh` / `hhEpoch`):
   *   - `household` given (profile switch / rolling re-issue of a household session) → stamped as given;
   *   - otherwise an `owner` signing in directly is stamped as their own household (`hh = self`);
   *   - standalone `member` / `admin` sign-ins are never stamped, so they can never switch profiles.
   */
  async #issue(user: CurrentUser & { epoch: number }, household?: { ownerId: string; ownerEpoch: number }): Promise<SessionIssue> {
    const hh = household ?? (user.role === 'owner' ? { ownerId: user.id, ownerEpoch: user.epoch } : undefined);
    const token = await sealSessionToken(
      { uid: user.id, epoch: user.epoch, ...(hh ? { hh: hh.ownerId, hhEpoch: hh.ownerEpoch } : {}) },
      this.#key,
      { now: this.#now() },
    );
    const { epoch: _epoch, ...pub } = user;
    return { user: pub, token, cookie: this.cookie };
  }

  /** Owner row usable as a household anchor: exists, active, `role = 'owner'` (and, when given, on that epoch). */
  async #loadHouseholdOwner(tx: SystemTx, ownerId: string, epoch?: number | null): Promise<(CurrentUser & { epoch: number }) | null> {
    if (!UUID_RE.test(ownerId)) return null;
    const owner = await this.#loadUser(tx, ownerId);
    if (!owner || owner.status !== 'active' || owner.role !== 'owner') return null;
    if (epoch !== undefined && epoch !== null && owner.epoch !== epoch) return null;
    return owner;
  }

  /**
   * Double-sided household link: the member points at the owner (`household.managed_by`) AND the owner lists the
   * member (`household.profile_ids`). Both preference rows are server-managed (never writable through settings).
   */
  async #isLinked(tx: SystemTx, ownerId: string, memberId: string): Promise<boolean> {
    if (!UUID_RE.test(ownerId) || !UUID_RE.test(memberId) || ownerId.toLowerCase() === memberId.toLowerCase()) return false;
    const { rows } = await tx.query<{ linked: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM preferences WHERE user_id = $2::uuid AND namespace = 'household' AND key = 'managed_by' AND value_json = to_jsonb($1::text))
          AND EXISTS (SELECT 1 FROM preferences WHERE user_id = $1::uuid AND namespace = 'household' AND key = 'profile_ids'
                         AND jsonb_typeof(value_json) = 'array' AND value_json @> jsonb_build_array($2::text)) AS linked`,
      [ownerId, memberId],
    );
    return rows[0]?.linked === true;
  }

  /** Resolve the session cookie → user (null when absent, invalid, expired, revoked or disabled). */
  async getCurrentUser(sessionCookie: string | undefined | null): Promise<ResolvedSession | null> {
    const claims = await unsealSessionToken(sessionCookie, this.#key, { now: this.#now() });
    if (!claims) return null;
    const user = await this.#db.withSystemTransaction(async (tx) => {
      const u = await this.#loadUser(tx, claims.uid);
      if (!u || u.status !== 'active' || u.epoch !== claims.epoch) return null;
      if (claims.hh === undefined) return u;
      if (claims.hh === claims.uid) {
        // The owner's own household session: still the owner, on the stamped epoch.
        return u.role === 'owner' && claims.hhEpoch === u.epoch ? u : null;
      }
      // A switched household session: the owner must still be active on the stamped epoch (password change or
      // sign-out-everywhere bumps it) and the profile must still be linked on both sides.
      const owner = await this.#loadHouseholdOwner(tx, claims.hh, claims.hhEpoch);
      if (!owner || !(await this.#isLinked(tx, owner.id, u.id))) return null;
      return u;
    });
    if (!user) return null;
    const household = claims.hh !== undefined && claims.hhEpoch !== undefined ? { ownerId: claims.hh, ownerEpoch: claims.hhEpoch } : undefined;
    const reissue = shouldReissueSession(claims, this.#now()) ? await this.#issue(user, household) : null;
    const { epoch: _epoch, ...pub } = user;
    return { user: pub, reissue, householdOwnerId: household?.ownerId ?? null, householdOwnerEpoch: household?.ownerEpoch ?? null };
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
      await this.#assertNotManagedProfile(tx, 'set a standalone password');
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
      await this.#assertNotManagedProfile(tx, 'change login credentials');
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

  async #assertNotManagedProfile(tx: UserTx, what: string): Promise<void> {
    const { rows } = await tx.query<{ ok: number }>(
      `SELECT 1 AS ok FROM preferences WHERE user_id = $1 AND namespace = 'household' AND key = 'managed_by' LIMIT 1`,
      [tx.userId],
    );
    if (rows.length > 0) throw Errors.forbidden(`Managed household profiles cannot ${what}`);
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

  // ─────────────────────────────────────────── linked household profiles

  /**
   * The household the session can see. Standalone member / admin sessions (no `hh` claim) only ever see themselves
   * (`can_switch: false`). A household session lists the owner plus every active, double-linked managed profile.
   */
  async listHouseholdProfiles(session: HouseholdSession): Promise<HouseholdProfilesDto> {
    const ownerId = session.householdOwnerId ?? null;
    return this.#db.withSystemTransaction(async (tx) => {
      if (!ownerId) {
        const self = await this.#profileSummaries(tx, [session.userId], null, session.userId);
        return { can_switch: false, active_user_id: session.userId, owner_id: null, share_models: false, profiles: self };
      }
      const owner = await this.#loadHouseholdOwner(tx, ownerId, session.householdOwnerEpoch);
      if (!owner) throw Errors.unauthenticated('Your household session has ended. Sign in again.');
      const ids = await this.#linkedProfileIds(tx, owner.id);
      const profiles = await this.#profileSummaries(tx, [owner.id, ...ids], owner.id, session.userId);
      return { can_switch: true, active_user_id: session.userId, owner_id: owner.id, share_models: await this.#shareModels(tx, owner.id), profiles };
    });
  }

  /** Owner-only (from any household session): create a passwordless managed profile linked to the owner. */
  async createHouseholdProfile(session: HouseholdSession, rawInput: HouseholdProfileCreateInput): Promise<HouseholdProfileSummary> {
    const input = parseHousehold(HouseholdProfileCreateInput, rawInput);
    const ownerId = session.householdOwnerId;
    if (!ownerId) throw Errors.forbidden('Only the household owner can add profiles');
    return this.#db.withSystemTransaction(async (tx) => {
      // Serialise profile creation per owner so the cap cannot be raced.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`household:${ownerId}`]);
      const owner = await this.#loadHouseholdOwner(tx, ownerId, session.householdOwnerEpoch);
      if (!owner) throw Errors.forbidden('Only the household owner can add profiles');
      this.#assertNotDemoHousehold(owner.email);
      const existing = await this.#profileIdsPref(tx, owner.id);
      if (existing.length >= MAX_HOUSEHOLD_PROFILES) {
        throw Errors.conflict('HOUSEHOLD_LIMIT', `A household can have at most ${MAX_HOUSEHOLD_PROFILES} linked profiles`, { max: MAX_HOUSEHOLD_PROFILES });
      }
      const { rows: op } = await tx.query<{ unit_system: 'metric' | 'imperial' }>(`SELECT unit_system FROM profiles WHERE user_id = $1`, [owner.id]);
      const unitSystem = input.unit_system ?? op[0]?.unit_system ?? 'metric';
      // `users_identifier_chk` needs an email or username: managed profiles get an opaque internal handle. It has no
      // password (and no Google link), so it can never be used to sign in — only the owner's session switches to it.
      const handle = `hh-${randomBytes(6).toString('hex')}`;
      const created = await identityRepo.createUser(tx, { role: 'member', email: null, username: handle, passwordHash: null, displayName: input.display_name, timezone: owner.timezone });
      const imperial = unitSystem === 'imperial';
      await tx.query(
        `UPDATE profiles SET sex_for_energy_equations = $2, unit_system = $3, body_weight_unit = $4, load_unit = $5, length_unit = $6, distance_unit = $7
          WHERE user_id = $1`,
        [created.id, input.sex === 'male' || input.sex === 'female' ? input.sex : null, unitSystem, imperial ? 'lb' : 'kg', imperial ? 'lb' : 'kg', imperial ? 'in' : 'cm', imperial ? 'mi' : 'km'],
      );
      const mascot = input.mascot_gender ?? (input.sex === 'female' ? 'girl' : 'boy');
      await this.#setPref(tx, created.id, 'household', 'managed_by', owner.id);
      await this.#setPref(tx, created.id, 'mascot', 'gender', mascot);
      await this.#setPref(tx, created.id, 'agent', 'auto_execute_tier1', true);
      if (imperial) await this.#setPref(tx, created.id, 'units', 'fluid_unit', 'fl oz');
      await this.#setPref(tx, owner.id, 'household', 'profile_ids', [...existing, created.id]);
      await identityRepo.appendSystemAudit(tx, owner.id, {
        actorType: 'user', action: 'household.profile_create', entityType: 'user', entityId: created.id, metadata: { profiles: existing.length + 1 },
      });
      await identityRepo.appendSystemAudit(tx, created.id, {
        actorType: 'system', action: 'household.profile_create', entityType: 'user', entityId: created.id, actorRef: owner.id,
      });
      const [summary] = await this.#profileSummaries(tx, [created.id], owner.id, session.userId);
      return summary!;
    });
  }

  /**
   * Switch the household session to another profile (or back to the owner). Requires a household session whose
   * owner is still active on the stamped epoch, and — for non-owner targets — an active, double-linked profile.
   */
  async switchHouseholdProfile(session: HouseholdSession, targetUserId: string): Promise<SessionIssue> {
    const ownerId = session.householdOwnerId;
    const ownerEpoch = session.householdOwnerEpoch;
    if (!ownerId || ownerEpoch === undefined || ownerEpoch === null) throw Errors.forbidden('Profile switching is only available inside a household');
    if (!UUID_RE.test(targetUserId)) throw Errors.notFound('Household profile');
    const result = await this.#db.withSystemTransaction(async (tx) => {
      const owner = await this.#loadHouseholdOwner(tx, ownerId, ownerEpoch);
      if (!owner) throw Errors.unauthenticated('Your household session has ended. Sign in again.');
      const isOwner = targetUserId.toLowerCase() === owner.id.toLowerCase();
      const target = isOwner ? owner : await this.#loadUser(tx, targetUserId);
      if (!target || target.status !== 'active' || (!isOwner && (target.role === 'owner' || !(await this.#isLinked(tx, owner.id, target.id))))) {
        throw Errors.notFound('Household profile');
      }
      await identityRepo.appendSystemAudit(tx, target.id, {
        actorType: 'user', action: 'auth.profile_switch', actorRef: owner.id, entityType: 'user', entityId: target.id, metadata: { from_user_id: session.userId },
      });
      return { owner, target };
    });
    return this.#issue(result.target, { ownerId: result.owner.id, ownerEpoch: result.owner.epoch });
  }

  /** Owner-only: rename / re-sex / re-skin a managed profile, or `remove: true` to unlink it. */
  async updateHouseholdProfile(session: HouseholdSession, targetUserId: string, rawPatch: HouseholdProfilePatchInput): Promise<HouseholdProfileSummary | { id: string; removed: true }> {
    const patch = parseHousehold(HouseholdProfilePatchInput, rawPatch);
    const ownerId = session.householdOwnerId;
    if (!ownerId) throw Errors.forbidden('Only the household owner can manage profiles');
    if (!UUID_RE.test(targetUserId)) throw Errors.notFound('Household profile');
    return this.#db.withSystemTransaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`household:${ownerId}`]);
      const owner = await this.#loadHouseholdOwner(tx, ownerId, session.householdOwnerEpoch);
      if (!owner) throw Errors.forbidden('Only the household owner can manage profiles');
      if (targetUserId.toLowerCase() === owner.id.toLowerCase()) throw Errors.forbidden('Edit the owner profile in Settings');
      if (!(await this.#isLinked(tx, owner.id, targetUserId))) throw Errors.notFound('Household profile');
      if (patch.remove === true) {
        const remaining = (await this.#profileIdsPref(tx, owner.id)).filter((id) => id.toLowerCase() !== targetUserId.toLowerCase());
        await this.#setPref(tx, owner.id, 'household', 'profile_ids', remaining);
        await tx.query(`DELETE FROM preferences WHERE user_id = $1 AND namespace = 'household' AND key = 'managed_by'`, [targetUserId]);
        // Unlinked managed profiles are unconditionally disabled and every session / MCP token revoked.
        await tx.query(`UPDATE users SET status = 'disabled', session_epoch = session_epoch + 1 WHERE id = $1 AND status = 'active'`, [targetUserId]);
        await tx.query(`UPDATE mcp_tokens SET revoked_at = now(), revoked_reason = 'user_revoked' WHERE user_id = $1 AND revoked_at IS NULL`, [targetUserId]);
        await identityRepo.appendSystemAudit(tx, owner.id, {
          actorType: 'user', action: 'household.profile_remove', entityType: 'user', entityId: targetUserId, metadata: { disabled: true },
        });
        return { id: targetUserId, removed: true as const };
      }
      const fields: string[] = [];
      if (patch.display_name !== undefined) {
        await tx.query(`UPDATE profiles SET display_name = $2 WHERE user_id = $1`, [targetUserId, patch.display_name]);
        fields.push('display_name');
      }
      if (patch.sex !== undefined) {
        await tx.query(`UPDATE profiles SET sex_for_energy_equations = $2 WHERE user_id = $1`, [targetUserId, patch.sex === 'unspecified' ? null : patch.sex]);
        fields.push('sex');
      }
      if (patch.mascot_gender !== undefined) {
        await this.#setPref(tx, targetUserId, 'mascot', 'gender', patch.mascot_gender);
        fields.push('mascot_gender');
      }
      if (fields.length) {
        await identityRepo.appendSystemAudit(tx, owner.id, {
          actorType: 'user', action: 'household.profile_update', entityType: 'user', entityId: targetUserId, metadata: { fields },
        });
      }
      const [summary] = await this.#profileSummaries(tx, [targetUserId], owner.id, session.userId);
      if (!summary) throw Errors.notFound('Household profile');
      return summary;
    });
  }

  /** Raw `household.profile_ids` of the owner (UUID strings only, de-duplicated). */
  async #profileIdsPref(tx: SystemTx, ownerId: string): Promise<string[]> {
    const { rows } = await tx.query<{ value_json: unknown }>(
      `SELECT value_json FROM preferences WHERE user_id = $1 AND namespace = 'household' AND key = 'profile_ids'`, [ownerId],
    );
    const raw = rows[0]?.value_json;
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))];
  }

  /** Owner-listed profiles that still point back at the owner and are active (in the owner's listed order). */
  async #linkedProfileIds(tx: SystemTx, ownerId: string): Promise<string[]> {
    const listed = await this.#profileIdsPref(tx, ownerId);
    if (!listed.length) return [];
    const { rows } = await tx.query<{ user_id: string }>(
      `SELECT p.user_id FROM preferences p JOIN users u ON u.id = p.user_id
        WHERE p.user_id = ANY($2::uuid[]) AND p.namespace = 'household' AND p.key = 'managed_by' AND p.value_json = to_jsonb($1::text)
          AND u.status = 'active' AND u.role <> 'owner'`,
      [ownerId, listed],
    );
    const ok = new Set(rows.map((r) => r.user_id));
    return listed.filter((id) => ok.has(id));
  }

  async #shareModels(tx: SystemTx, ownerId: string): Promise<boolean> {
    const { rows } = await tx.query<{ value_json: unknown }>(
      `SELECT value_json FROM preferences WHERE user_id = $1 AND namespace = 'household' AND key = 'share_models'`, [ownerId],
    );
    return rows[0]?.value_json === true;
  }

  async #profileSummaries(tx: SystemTx, ids: string[], ownerId: string | null, activeUserId: string): Promise<HouseholdProfileSummary[]> {
    if (!ids.length) return [];
    const { rows } = await tx.query<{ id: string; display_name: string | null; sex: string | null; role: CurrentUser['role']; has_password: boolean; mascot: unknown }>(
      `SELECT u.id, p.display_name, p.sex_for_energy_equations AS sex, u.role, (u.password_hash IS NOT NULL) AS has_password,
              (SELECT value_json FROM preferences m WHERE m.user_id = u.id AND m.namespace = 'mascot' AND m.key = 'gender') AS mascot
         FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const r = byId.get(id);
      if (!r) return [];
      return [{
        id: r.id,
        display_name: r.display_name,
        sex: r.sex === 'male' || r.sex === 'female' ? r.sex : 'unspecified',
        mascot_gender: r.mascot === 'boy' || r.mascot === 'girl' ? r.mascot : 'auto',
        role: r.role,
        is_owner: ownerId !== null && r.id === ownerId,
        is_active: r.id === activeUserId,
        has_password: r.has_password,
      }];
    });
  }

  async #setPref(tx: SystemTx, userId: string, namespace: string, key: string, value: unknown): Promise<void> {
    await tx.query(
      `INSERT INTO preferences (user_id, namespace, key, value_json, updated_by) VALUES ($1, $2, $3, $4::jsonb, 'system')
       ON CONFLICT (user_id, namespace, key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by`,
      [userId, namespace, key, JSON.stringify(value)],
    );
  }

  /** Outside development the shared public demo account cannot grow a household. */
  #assertNotDemoHousehold(email: string | null): void {
    if (this.#config.appEnv !== 'development' && email?.toLowerCase() === DEMO_EMAIL) throw Errors.forbidden('The demo account cannot manage household profiles');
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
