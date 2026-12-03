/**
 * Sealed session cookies (ADR-002, 02 §7.6): `jose` compact JWE (`dir` + `A256GCM`) carrying `{uid, epoch, iat, exp}`
 * plus the optional household pair `{hh, hhEpoch}` (linked household profiles under one owner session).
 * Verification of `users.session_epoch` and `users.status === 'active'` is the caller's job (needs the DB).
 */
import { hkdfSync } from 'node:crypto';
import { EncryptJWT, jwtDecrypt, errors as joseErrors } from 'jose';

export const SESSION_COOKIE_SECURE = '__Host-cadence_session';
export const SESSION_COOKIE_DEV = 'cadence_session_dev';
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14-day rolling session
export const SESSION_REISSUE_AFTER_SECONDS = 24 * 60 * 60; // re-issue when older than 24 h

const ISSUER = 'cadence';
const AUDIENCE = 'cadence-session';

export interface SessionClaims {
  readonly uid: string;
  readonly epoch: number;
  readonly iat: number;
  readonly exp: number;
  /**
   * Household owner (user id) whose session this is running under — set on direct owner sign-ins and on household
   * profile switches. Always paired with `hhEpoch` (the owner's `session_epoch` at issue time); absent for standalone
   * member / admin sessions.
   */
  readonly hh?: string;
  readonly hhEpoch?: number;
}

/** Derive the 256-bit content-encryption key from `CADENCE_SESSION_SECRET` (base64 or raw string, ≥ 32 bytes). */
export function deriveSessionKey(secret: string): Uint8Array {
  const trimmed = secret.trim();
  const b64 = Buffer.from(trimmed, 'base64');
  const ikm = b64.length >= 32 && b64.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '') ? b64 : Buffer.from(trimmed, 'utf8');
  if (ikm.length < 32) throw new RangeError('CADENCE_SESSION_SECRET must provide at least 32 bytes of entropy');
  return new Uint8Array(hkdfSync('sha256', ikm, 'cadence-session', 'jwe-a256gcm-v1', 32));
}

export async function sealSessionToken(
  payload: { uid: string; epoch: number; hh?: string | undefined; hhEpoch?: number | undefined },
  key: Uint8Array,
  opts: { now?: Date; ttlSeconds?: number } = {},
): Promise<string> {
  const hasHh = payload.hh !== undefined;
  if (hasHh !== (payload.hhEpoch !== undefined)) throw new TypeError('sealSessionToken: hh and hhEpoch must be provided together');
  if (hasHh && (typeof payload.hh !== 'string' || payload.hh === '' || !Number.isInteger(payload.hhEpoch))) {
    throw new TypeError('sealSessionToken: hh must be a non-empty string and hhEpoch an integer');
  }
  const iat = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  const exp = iat + (opts.ttlSeconds ?? SESSION_TTL_SECONDS);
  return new EncryptJWT({ uid: payload.uid, epoch: payload.epoch, ...(hasHh ? { hh: payload.hh, hhEpoch: payload.hhEpoch } : {}) })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'JWT' })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .encrypt(key);
}

/** Returns `null` for any invalid, tampered, or expired token (never throws on bad input). */
export async function unsealSessionToken(token: string | undefined | null, key: Uint8Array, opts: { now?: Date } = {}): Promise<SessionClaims | null> {
  if (!token || token.length > 4096) return null;
  try {
    const { payload } = await jwtDecrypt(token, key, {
      issuer: ISSUER,
      audience: AUDIENCE,
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      ...(opts.now ? { currentDate: opts.now } : {}),
    });
    const { uid, epoch, iat, exp, hh, hhEpoch } = payload as Record<string, unknown>;
    if (typeof uid !== 'string' || typeof epoch !== 'number' || typeof iat !== 'number' || typeof exp !== 'number') return null;
    if (hh === undefined && hhEpoch === undefined) return { uid, epoch, iat, exp };
    // Household claims travel as a pair: one without the other, or a malformed value, invalidates the whole token.
    if (typeof hh !== 'string' || hh === '' || typeof hhEpoch !== 'number' || !Number.isInteger(hhEpoch)) return null;
    return { uid, epoch, iat, exp, hh, hhEpoch };
  } catch (err) {
    if (err instanceof joseErrors.JOSEError || err instanceof TypeError) return null;
    return null;
  }
}

export function shouldReissueSession(claims: SessionClaims, now: Date = new Date()): boolean {
  return Math.floor(now.getTime() / 1000) - claims.iat > SESSION_REISSUE_AFTER_SECONDS;
}

export interface CookieEnv {
  readonly publicUrl: string;
  readonly nodeEnv?: string | undefined;
}

/** True only for local development over plain-HTTP localhost (the `cadence_session_dev` fallback, m-05). */
export function isLocalDevHttp(env: CookieEnv): boolean {
  if (env.nodeEnv === 'production') return false;
  try {
    const u = new URL(env.publicUrl);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
  } catch {
    return false;
  }
}

export function sessionCookieName(env: CookieEnv): string {
  return isLocalDevHttp(env) ? SESSION_COOKIE_DEV : SESSION_COOKIE_SECURE;
}

export interface SessionCookieOptions {
  readonly name: string;
  readonly httpOnly: true;
  readonly secure: boolean;
  readonly sameSite: 'lax';
  readonly path: '/';
  readonly maxAge: number;
}

/** Production startup must fail fast on non-HTTPS public URLs. */
export function sessionCookieOptions(env: CookieEnv): SessionCookieOptions {
  const dev = isLocalDevHttp(env);
  if (!dev && !env.publicUrl.startsWith('https://')) {
    throw new Error('CADENCE_PUBLIC_URL must be https:// outside local development (secure __Host- session cookie)');
  }
  return { name: dev ? SESSION_COOKIE_DEV : SESSION_COOKIE_SECURE, httpOnly: true, secure: !dev, sameSite: 'lax', path: '/', maxAge: SESSION_TTL_SECONDS };
}
