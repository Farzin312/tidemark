import { createHash, timingSafeEqual } from 'node:crypto';

/** RFC 7636 §4.1: 43–128 chars of [A-Z / a-z / 0-9 / "-" / "." / "_" / "~"]. */
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
/** base64url(SHA-256) is exactly 43 chars without padding (matches `mt_pkce_chk`). */
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function isValidCodeVerifier(v: unknown): v is string {
  return typeof v === 'string' && VERIFIER_RE.test(v);
}

export function isValidCodeChallenge(c: unknown): c is string {
  return typeof c === 'string' && CHALLENGE_RE.test(c);
}

/**
 * Only `S256` is supported. `plain` (and a missing method, which RFC 7636 would default to `plain`)
 * is rejected unconditionally (OAuth 2.1, 04 §2.5).
 */
export function isSupportedChallengeMethod(method: unknown): method is 'S256' {
  return method === 'S256';
}

export function computeS256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** Constant-time `BASE64URL(SHA256(verifier)) == challenge`. */
export function verifyPkceS256(verifier: unknown, challenge: string): boolean {
  if (!isValidCodeVerifier(verifier) || !isValidCodeChallenge(challenge)) return false;
  const a = Buffer.from(computeS256Challenge(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}
