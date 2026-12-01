/**
 * Google OAuth 2.0 / OpenID Connect relying-party primitives (server-only, zero extra dependencies — `jose` only).
 *
 * - `sealGoogleOAuthState` / `unsealGoogleOAuthState`: the short-lived (10 min) browser-bound login transaction
 *   `{ state, nonce, verifier, next }` as a compact JWE (`dir` + `A256GCM`). It uses its own HKDF-derived key AND a
 *   distinct `iss`/`aud`, so it can never be accepted as (or confused with) a Tidemark session token.
 * - `createPkcePair`: RFC 7636 `S256` code verifier + challenge.
 * - `verifyGoogleIdToken`: RS256 signature against Google's JWKS, exact issuer/audience/`azp`/nonce checks,
 *   `email_verified === true`, non-empty `sub` and `email`.
 */
import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const GOOGLE_AUTHORIZE_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URI = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'] as const;
export const GOOGLE_OAUTH_STATE_TTL_SECONDS = 10 * 60;

const STATE_ISSUER = 'cadence-oauth-google';
const STATE_AUDIENCE = 'cadence-oauth-google-state';

export interface GoogleOAuthStatePayload {
  /** Anti-CSRF value echoed back by Google in the callback query. */
  readonly state: string;
  /** OIDC nonce bound into the ID token. */
  readonly nonce: string;
  /** PKCE code verifier (never leaves the server except inside this sealed cookie). */
  readonly verifier: string;
  /** Validated same-origin relative return path. */
  readonly next: string;
  /** Optional hex SHA-256 hash of a single-use invitation token supplied at OAuth start. */
  readonly inviteHash?: string;
}

/** Derive the dedicated 256-bit state-sealing key from `CADENCE_SESSION_SECRET` (distinct HKDF info from sessions). */
export function deriveOAuthStateKey(secret: string): Uint8Array {
  const trimmed = secret.trim();
  const b64 = Buffer.from(trimmed, 'base64');
  const ikm = b64.length >= 32 && b64.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '') ? b64 : Buffer.from(trimmed, 'utf8');
  if (ikm.length < 32) throw new RangeError('CADENCE_SESSION_SECRET must provide at least 32 bytes of entropy');
  return new Uint8Array(hkdfSync('sha256', ikm, 'cadence-oauth-google', 'jwe-a256gcm-state-v1', 32));
}

/** URL-safe random token (default 32 bytes → 43 chars). */
export function randomUrlToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** RFC 7636 PKCE pair: 43-char verifier (32 random bytes) and its `S256` challenge. */
export function createPkcePair(): { verifier: string; challenge: string; method: 'S256' } {
  const verifier = randomUrlToken(32);
  return { verifier, challenge: pkceChallengeS256(verifier), method: 'S256' };
}

export function pkceChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export async function sealGoogleOAuthState(
  payload: GoogleOAuthStatePayload,
  key: Uint8Array,
  opts: { now?: Date; ttlSeconds?: number } = {},
): Promise<string> {
  const iat = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  const exp = iat + (opts.ttlSeconds ?? GOOGLE_OAUTH_STATE_TTL_SECONDS);
  return new EncryptJWT({ st: payload.state, nn: payload.nonce, pv: payload.verifier, nx: payload.next, ...(payload.inviteHash ? { ih: payload.inviteHash } : {}) })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'JWT' })
    .setIssuer(STATE_ISSUER)
    .setAudience(STATE_AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .encrypt(key);
}

/** Returns `null` for any missing, tampered, expired, or wrong-purpose token (never throws on bad input). */
export async function unsealGoogleOAuthState(
  token: string | undefined | null,
  key: Uint8Array,
  opts: { now?: Date } = {},
): Promise<GoogleOAuthStatePayload | null> {
  if (!token || token.length > 4096) return null;
  try {
    const { payload } = await jwtDecrypt(token, key, {
      issuer: STATE_ISSUER,
      audience: STATE_AUDIENCE,
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      requiredClaims: ['iat', 'exp'],
      ...(opts.now ? { currentDate: opts.now } : {}),
    });
    const { st, nn, pv, nx, ih } = payload as Record<string, unknown>;
    if (typeof st !== 'string' || typeof nn !== 'string' || typeof pv !== 'string' || typeof nx !== 'string') return null;
    if (!st || !nn || pv.length < 43 || pv.length > 128) return null;
    if (ih !== undefined && (typeof ih !== 'string' || !/^[0-9a-f]{64}$/i.test(ih))) return null;
    return { state: st, nonce: nn, verifier: pv, next: nx, ...(typeof ih === 'string' ? { inviteHash: ih } : {}) };
  } catch {
    return null;
  }
}

export interface GoogleIdentity {
  readonly sub: string;
  readonly email: string;
  readonly name: string | null;
}

export class GoogleIdTokenError extends Error {
  readonly reason: 'invalid_token' | 'nonce_mismatch' | 'email_unverified' | 'azp_mismatch' | 'missing_claims';
  constructor(reason: GoogleIdTokenError['reason'], message: string) {
    super(message);
    this.name = 'GoogleIdTokenError';
    this.reason = reason;
  }
}

let googleJwks: JWTVerifyGetKey | null = null;
function defaultGoogleJwks(): JWTVerifyGetKey {
  googleJwks ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URI));
  return googleJwks;
}

/**
 * Verify a Google ID token. Throws `GoogleIdTokenError` on any failure; returns the verified `{ sub, email, name }`.
 * `jwks` is injectable for tests (e.g. `createLocalJWKSet`).
 */
export async function verifyGoogleIdToken(
  idToken: string,
  opts: { clientId: string; expectedNonce: string; jwks?: JWTVerifyGetKey; now?: Date },
): Promise<GoogleIdentity> {
  if (!opts.clientId) throw new GoogleIdTokenError('invalid_token', 'Google client id is not configured');
  if (!idToken || idToken.length > 16_384) throw new GoogleIdTokenError('invalid_token', 'Missing or oversized ID token');
  let claims: Record<string, unknown>;
  try {
    const { payload } = await jwtVerify(idToken, opts.jwks ?? defaultGoogleJwks(), {
      algorithms: ['RS256'],
      issuer: [...GOOGLE_ISSUERS],
      audience: opts.clientId,
      requiredClaims: ['iss', 'aud', 'sub', 'exp', 'iat'],
      clockTolerance: 60,
      ...(opts.now ? { currentDate: opts.now } : {}),
    });
    claims = payload as Record<string, unknown>;
  } catch (err) {
    throw new GoogleIdTokenError('invalid_token', `ID token verification failed: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
  if (claims.azp !== undefined && claims.azp !== opts.clientId) throw new GoogleIdTokenError('azp_mismatch', 'ID token azp does not match this client');
  if (typeof claims.nonce !== 'string' || !opts.expectedNonce || claims.nonce !== opts.expectedNonce) {
    throw new GoogleIdTokenError('nonce_mismatch', 'ID token nonce does not match the login transaction');
  }
  if (claims.email_verified !== true) throw new GoogleIdTokenError('email_unverified', 'Google account email is not verified');
  const sub = typeof claims.sub === 'string' ? claims.sub.trim() : '';
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!sub || sub.length > 255 || !email || email.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(email)) {
    throw new GoogleIdTokenError('missing_claims', 'ID token is missing sub or email');
  }
  const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim().slice(0, 80) : null;
  return { sub, email, name };
}
