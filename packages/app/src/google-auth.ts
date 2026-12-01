/**
 * "Sign in with Google" — Tidemark as an OAuth 2.0 / OpenID Connect relying party (authorization code + PKCE S256).
 *
 *   GET /api/v1/auth/google           → start(): state + nonce + PKCE verifier sealed into a 10-minute HttpOnly
 *                                        SameSite=Lax cookie, 302 to Google
 *   GET /api/v1/auth/google/callback  → complete(): state check, server-side code exchange at Google's fixed token
 *                                        endpoint, ID-token verification (RS256 / issuer / audience / azp / nonce /
 *                                        email_verified), account resolution, standard Tidemark JWE session
 *
 * Account resolution runs in ONE system transaction (bootstrap advisory lock when an account may be created):
 *   1. existing `google_sub`          → must be active → sign in
 *   2. existing email                 → must be active, a Gmail/Googlemail address (Google is authoritative) AND the
 *                                        local account must have a verified email or no password (a password-only,
 *                                        never-verified account could have been pre-registered by an attacker) →
 *                                        link `google_sub` → sign in; otherwise `account_conflict`
 *   3. empty instance, development only, no setup token → create the owner (staging + production fail closed)
 *   4. multi_user + pending invite for the verified email → consume it, create with the invited role
 *   5. multi_user + CADENCE_GOOGLE_OPEN_SIGNUP → create a member
 *   6. otherwise a typed denial (`invite_required` / `registration_closed` / `account_disabled`)
 *
 * `fetch` and the ID-token verifier are injectable so tests never touch Google.
 */
import {
  createPkcePair,
  deriveOAuthStateKey,
  GOOGLE_AUTHORIZE_ENDPOINT,
  GOOGLE_OAUTH_STATE_TTL_SECONDS,
  GOOGLE_TOKEN_ENDPOINT,
  GoogleIdTokenError,
  hashToken,
  randomUrlToken,
  sealGoogleOAuthState,
  timingSafeEqual,
  unsealGoogleOAuthState,
  verifyGoogleIdToken,
  type GoogleIdentity,
} from '@cadence/crypto';
import { identityRepo, type ScopedDb, type SystemTx, type UserRow } from '@cadence/db';
import { BOOTSTRAP_LOCK_KEY, type AuthService, type SessionIssue } from './auth';
import type { AppConfig } from './config';
import { AppError } from './errors';

export const GOOGLE_STATE_COOKIE_SECURE = '__Host-cadence_google_oauth';
export const GOOGLE_STATE_COOKIE_DEV = 'cadence_google_oauth_dev';
export const GOOGLE_CALLBACK_PATH = '/api/v1/auth/google/callback';

export type GoogleAuthErrorCode =
  | 'disabled'
  | 'access_denied'
  | 'invalid_state'
  | 'missing_code'
  | 'token_exchange_failed'
  | 'invalid_id_token'
  | 'email_unverified'
  | 'account_disabled'
  | 'account_conflict'
  | 'invite_required'
  | 'registration_closed'
  | 'rate_limited';

const KNOWN_CODES: ReadonlySet<string> = new Set<GoogleAuthErrorCode>([
  'disabled', 'access_denied', 'invalid_state', 'missing_code', 'token_exchange_failed', 'invalid_id_token', 'email_unverified',
  'account_disabled', 'account_conflict', 'invite_required', 'registration_closed', 'rate_limited',
]);

/** Map any `?error=` / internal code to a fixed, safe vocabulary for `/login?oauth_error=<code>`. */
export function toGoogleAuthErrorCode(value: string | null | undefined): GoogleAuthErrorCode {
  if (value && KNOWN_CODES.has(value)) return value as GoogleAuthErrorCode;
  return 'access_denied';
}

const MESSAGES: Record<GoogleAuthErrorCode, [number, string]> = {
  disabled: [404, 'Google sign-in is not configured on this instance'],
  access_denied: [401, 'Google sign-in was cancelled or denied'],
  invalid_state: [400, 'The Google sign-in attempt expired or was tampered with; please try again'],
  missing_code: [400, 'Google did not return an authorization code'],
  token_exchange_failed: [502, 'Could not complete sign-in with Google'],
  invalid_id_token: [401, 'Google identity could not be verified'],
  email_unverified: [403, 'Your Google account email is not verified'],
  account_disabled: [403, 'This account is disabled'],
  account_conflict: [409, 'This email is already linked to a different Google account'],
  invite_required: [403, 'An invitation is required to create an account on this instance'],
  registration_closed: [403, 'Registration is closed on this instance'],
  rate_limited: [429, 'Too many sign-in attempts; try again shortly'],
};

export class GoogleAuthError extends AppError {
  readonly reason: GoogleAuthErrorCode;
  constructor(reason: GoogleAuthErrorCode, message?: string) {
    const [status, fallback] = MESSAGES[reason];
    super(reason === 'disabled' ? 'NOT_FOUND' : status === 429 ? 'RATE_LIMITED' : status === 403 ? 'POLICY_DENIED' : status === 409 ? 'CONFLICT' : 'UNAUTHENTICATED', message ?? fallback, status, {
      details: { oauth_error: reason },
    });
    this.name = 'GoogleAuthError';
    this.reason = reason;
  }
}

/**
 * A same-origin relative return path, or `/`. Rejects absolute / protocol-relative URLs, backslashes, control
 * characters and anything that would resolve to another origin.
 */
export function safeRelativePath(next: string | null | undefined, fallback = '/'): string {
  if (typeof next !== 'string' || next.length === 0 || next.length > 2048) return fallback;
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\') || /[\u0000-\u001F\u007F]/.test(next)) return fallback;
  try {
    const base = 'http://tidemark.invalid';
    const u = new URL(next, base);
    if (u.origin !== base) return fallback;
    const out = `${u.pathname}${u.search}${u.hash}`;
    return out.startsWith('/') && !out.startsWith('//') ? out : fallback;
  } catch {
    return fallback;
  }
}

export interface GoogleCookieOptions {
  readonly httpOnly: true;
  readonly secure: boolean;
  readonly sameSite: 'lax';
  readonly path: '/';
  readonly maxAge: number;
}

export interface GoogleAuthStart {
  readonly authorizeUrl: string;
  readonly stateCookieName: string;
  readonly stateCookieValue: string;
  readonly cookieOptions: GoogleCookieOptions;
}

export interface GoogleAuthComplete {
  readonly issue: SessionIssue;
  readonly next: string;
  readonly outcome: 'signed_in' | 'linked' | 'created';
}

export type GoogleIdTokenVerifier = (idToken: string, opts: { clientId: string; expectedNonce: string }) => Promise<GoogleIdentity>;

export interface GoogleAuthDeps {
  readonly db: ScopedDb;
  readonly config: AppConfig;
  readonly auth: AuthService;
  readonly now?: () => Date;
  readonly fetch?: typeof fetch;
  readonly verifyIdToken?: GoogleIdTokenVerifier;
}

export class GoogleAuthService {
  readonly #db: ScopedDb;
  readonly #config: AppConfig;
  readonly #auth: AuthService;
  readonly #now: () => Date;
  readonly #fetch: typeof fetch;
  readonly #verify: GoogleIdTokenVerifier;
  readonly #stateKey: Uint8Array | null;

  constructor(deps: GoogleAuthDeps) {
    this.#db = deps.db;
    this.#config = deps.config;
    this.#auth = deps.auth;
    this.#now = deps.now ?? (() => new Date());
    this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
    this.#verify = deps.verifyIdToken ?? ((idToken, opts) => verifyGoogleIdToken(idToken, opts));
    this.#stateKey = deps.config.sessionSecret ? deriveOAuthStateKey(deps.config.sessionSecret) : null;
  }

  get enabled(): boolean {
    return Boolean(this.#config.googleClientId && this.#config.googleClientSecret && this.#stateKey);
  }

  get redirectUri(): string {
    return `${this.#config.publicUrl}${GOOGLE_CALLBACK_PATH}`;
  }

  get stateCookieName(): string {
    return this.#auth.cookie.secure ? GOOGLE_STATE_COOKIE_SECURE : GOOGLE_STATE_COOKIE_DEV;
  }

  get cookieOptions(): GoogleCookieOptions {
    return { httpOnly: true, secure: this.#auth.cookie.secure, sameSite: 'lax', path: '/', maxAge: GOOGLE_OAUTH_STATE_TTL_SECONDS };
  }

  async start(input: { next?: string | null; inviteToken?: string | null } = {}): Promise<GoogleAuthStart> {
    if (!this.enabled) throw new GoogleAuthError('disabled');
    const state = randomUrlToken(32);
    const nonce = randomUrlToken(32);
    const pkce = createPkcePair();
    const next = safeRelativePath(input.next);
    const inviteTrimmed = input.inviteToken?.trim();
    const inviteHash = inviteTrimmed ? hashToken(inviteTrimmed).toString('hex') : undefined;
    const sealed = await sealGoogleOAuthState({ state, nonce, verifier: pkce.verifier, next, ...(inviteHash ? { inviteHash } : {}) }, this.#stateKey!, { now: this.#now() });
    const url = new URL(GOOGLE_AUTHORIZE_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: this.#config.googleClientId!,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: pkce.challenge,
      code_challenge_method: pkce.method,
      prompt: 'select_account',
    }).toString();
    return { authorizeUrl: url.toString(), stateCookieName: this.stateCookieName, stateCookieValue: sealed, cookieOptions: this.cookieOptions };
  }

  async complete(input: { code?: string | null; state?: string | null; stateCookieValue?: string | null; ipHash?: Buffer | null }): Promise<GoogleAuthComplete> {
    if (!this.enabled) throw new GoogleAuthError('disabled');
    const tx = await unsealGoogleOAuthState(input.stateCookieValue, this.#stateKey!, { now: this.#now() });
    if (!tx || !input.state || input.state.length > 512 || !timingSafeEqual(input.state, tx.state)) throw new GoogleAuthError('invalid_state');
    if (!input.code || input.code.length > 2048) throw new GoogleAuthError('missing_code');

    const idToken = await this.#exchangeCode(input.code, tx.verifier);
    let identity: GoogleIdentity;
    try {
      identity = await this.#verify(idToken, { clientId: this.#config.googleClientId!, expectedNonce: tx.nonce });
    } catch (err) {
      if (err instanceof GoogleIdTokenError && err.reason === 'email_unverified') throw new GoogleAuthError('email_unverified');
      throw new GoogleAuthError('invalid_id_token');
    }
    if (!identity.sub || !identity.email) throw new GoogleAuthError('invalid_id_token');

    const resolved = await this.#db.withSystemTransaction((stx) => this.#resolveAccount(stx, identity, input.ipHash ?? null, tx.inviteHash));
    const issue = await this.#auth.issueSessionForVerifiedUser(resolved.userId);
    return { issue, next: tx.next, outcome: resolved.outcome };
  }

  async #exchangeCode(code: string, verifier: string): Promise<string> {
    let res: Response;
    try {
      res = await this.#fetch(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          redirect_uri: this.redirectUri,
          client_id: this.#config.googleClientId!,
          client_secret: this.#config.googleClientSecret!,
        }).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new GoogleAuthError('token_exchange_failed');
    }
    if (!res.ok) throw new GoogleAuthError('token_exchange_failed');
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new GoogleAuthError('token_exchange_failed');
    }
    const idToken = (body as { id_token?: unknown } | null)?.id_token;
    if (typeof idToken !== 'string' || idToken.length === 0) throw new GoogleAuthError('token_exchange_failed');
    return idToken;
  }

  async #resolveAccount(tx: SystemTx, id: GoogleIdentity, ipHash: Buffer | null, inviteHash?: string): Promise<{ userId: string; outcome: GoogleAuthComplete['outcome'] }> {
    const signIn = async (user: UserRow, outcome: GoogleAuthComplete['outcome']) => {
      await identityRepo.recordLoginResult(tx, user.id, true);
      await identityRepo.appendSystemAudit(tx, user.id, { actorType: 'user', action: 'auth.login', ipHash, metadata: { method: 'google', outcome } });
      return { userId: user.id, outcome };
    };
    const existingAccount = async (): Promise<{ userId: string; outcome: GoogleAuthComplete['outcome'] } | null> => {
      const bySub = await identityRepo.findUserByGoogleSub(tx, id.sub, { forUpdate: true });
      if (bySub) {
        if (bySub.status !== 'active') throw new GoogleAuthError('account_disabled');
        return signIn(bySub, 'signed_in');
      }
      const byEmail = await identityRepo.findUserByEmail(tx, id.email, { forUpdate: true });
      if (byEmail) {
        if (byEmail.status !== 'active') throw new GoogleAuthError('account_disabled');
        // Automatic linking is safe ONLY when Google is authoritative for the domain (gmail.com / googlemail.com) AND
        // the local account proved control of that mailbox (verified email) or has no password at all. Otherwise an
        // attacker could pre-register victim@gmail.com with a password, wait for the victim's Google sign-in to link,
        // and keep a working password on the victim's account (pre-account hijack, MED-1).
        const googleAuthoritative = /@(gmail|googlemail)\.com$/i.test(id.email);
        const localProvenOrPasswordless = byEmail.email_verified_at !== null || byEmail.password_hash === null;
        if (!googleAuthoritative || !localProvenOrPasswordless) throw new GoogleAuthError('account_conflict');
        if (!(await identityRepo.linkGoogleSub(tx, byEmail.id, id.sub))) throw new GoogleAuthError('account_conflict');
        await identityRepo.appendSystemAudit(tx, byEmail.id, { actorType: 'user', action: 'auth.google_link', ipHash, metadata: { method: 'google' } });
        return signIn(byEmail, 'linked');
      }
      return null;
    };

    const found = await existingAccount();
    if (found) return found;

    // Creating an account: serialize with first-owner bootstrap, then re-check (a concurrent callback may have won).
    await tx.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_LOCK_KEY]);
    const raced = await existingAccount();
    if (raced) return raced;

    const count = await identityRepo.countUsers(tx);
    let role: UserRow['role'] | null = null;
    let via: 'bootstrap' | 'invite' | 'open_signup' | null = null;
    if (count === 0) {
      // Google cannot carry a setup token: it may bootstrap the owner only on a tokenless DEVELOPMENT instance.
      if (!this.#config.setupToken && this.#config.appEnv === 'development') {
        role = 'owner';
        via = 'bootstrap';
      }
    } else if (this.#config.mode === 'multi_user') {
      // Never redeem an admin/member invitation by email alone: require the sealed single-use invite token hash.
      const inv = inviteHash ? await identityRepo.consumeInvitation(tx, Buffer.from(inviteHash, 'hex')) : null;
      if (inv) {
        if (inv.email.toLowerCase() !== id.email.toLowerCase()) throw new GoogleAuthError('invite_required');
        role = inv.role;
        via = 'invite';
      } else if (this.#config.googleOpenSignup) {
        role = 'member';
        via = 'open_signup';
      } else {
        throw new GoogleAuthError('invite_required');
      }
    }
    if (!role || !via) throw new GoogleAuthError('registration_closed');

    const created = await identityRepo.createUser(tx, {
      email: id.email,
      googleSub: id.sub,
      emailVerified: true,
      role,
      ...(id.name ? { displayName: id.name } : {}),
    });
    await identityRepo.appendSystemAudit(tx, created.id, { actorType: 'user', action: 'auth.register', ipHash, metadata: { role, method: 'google', via } });
    return signIn(created, 'created');
  }
}
