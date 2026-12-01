import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createPkcePair,
  deriveOAuthStateKey,
  deriveSessionKey,
  GoogleIdTokenError,
  pkceChallengeS256,
  sealGoogleOAuthState,
  sealSessionToken,
  unsealGoogleOAuthState,
  unsealSessionToken,
  verifyGoogleIdToken,
} from '../index';

const SECRET = 'synthetic-test-secret-0123456789-abcdefghijklmnop';
const CLIENT_ID = 'synthetic-client.apps.googleusercontent.com';
const NOW = new Date('2026-11-30T12:00:00Z');

describe('PKCE S256', () => {
  it('matches the RFC 7636 appendix B test vector and generates 43-char verifiers', () => {
    expect(pkceChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const p = createPkcePair();
    expect(p.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.challenge).toBe(pkceChallengeS256(p.verifier));
    expect(p.method).toBe('S256');
  });
});

describe('Google OAuth state JWE', () => {
  const key = deriveOAuthStateKey(SECRET);
  const payload = { state: 'st-1', nonce: 'nn-1', verifier: 'v'.repeat(43), next: '/today' };

  it('round-trips and rejects tampering, expiry and the wrong key', async () => {
    const sealed = await sealGoogleOAuthState(payload, key, { now: NOW });
    expect(await unsealGoogleOAuthState(sealed, key, { now: NOW })).toEqual(payload);
    expect(await unsealGoogleOAuthState(`${sealed.slice(0, -4)}AAAA`, key, { now: NOW })).toBeNull();
    expect(await unsealGoogleOAuthState(sealed, key, { now: new Date(NOW.getTime() + 11 * 60_000) })).toBeNull();
    expect(await unsealGoogleOAuthState(sealed, deriveOAuthStateKey(`${SECRET}-other`), { now: NOW })).toBeNull();
    expect(await unsealGoogleOAuthState(undefined, key)).toBeNull();
  });

  it('can never be confused with a session token (distinct key derivation and iss/aud)', async () => {
    const sessionKey = deriveSessionKey(SECRET);
    expect(Buffer.from(sessionKey).equals(Buffer.from(key))).toBe(false);
    const state = await sealGoogleOAuthState(payload, key, { now: NOW });
    const session = await sealSessionToken({ uid: '00000000-0000-7000-8000-000000000000', epoch: 0 }, sessionKey, { now: NOW });
    expect(await unsealSessionToken(state, sessionKey, { now: NOW })).toBeNull();
    expect(await unsealSessionToken(state, key, { now: NOW })).toBeNull();
    expect(await unsealGoogleOAuthState(session, key, { now: NOW })).toBeNull();
    expect(await unsealGoogleOAuthState(session, sessionKey, { now: NOW })).toBeNull();
  });
});

describe('verifyGoogleIdToken', () => {
  let jwks: JWTVerifyGetKey;
  let sign: (claims: Record<string, unknown>, opts?: { alg?: string; key?: CryptoKey }) => Promise<string>;
  let otherKey: CryptoKey;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const other = await generateKeyPair('RS256');
    otherKey = other.privateKey;
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test-kid', alg: 'RS256', use: 'sig' };
    jwks = createLocalJWKSet({ keys: [jwk] });
    sign = (claims, opts = {}) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: 'test-kid' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(opts.key ?? privateKey);
  });

  const good = { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: '1234567890', email: 'Person@Example.com', email_verified: true, nonce: 'n-1', name: 'Test Person' };

  it('accepts a valid RS256 token and normalises the email', async () => {
    const id = await verifyGoogleIdToken(await sign(good), { clientId: CLIENT_ID, expectedNonce: 'n-1', jwks });
    expect(id).toEqual({ sub: '1234567890', email: 'person@example.com', name: 'Test Person' });
    const legacyIss = await verifyGoogleIdToken(await sign({ ...good, iss: 'accounts.google.com' }), { clientId: CLIENT_ID, expectedNonce: 'n-1', jwks });
    expect(legacyIss.sub).toBe('1234567890');
  });

  it.each([
    ['wrong issuer', { iss: 'https://evil.example' }, 'invalid_token'],
    ['wrong audience', { aud: 'someone-else' }, 'invalid_token'],
    ['azp mismatch', { azp: 'someone-else' }, 'azp_mismatch'],
    ['nonce mismatch', { nonce: 'other' }, 'nonce_mismatch'],
    ['missing nonce', { nonce: undefined }, 'nonce_mismatch'],
    ['unverified email', { email_verified: false }, 'email_unverified'],
    ['string email_verified', { email_verified: 'true' }, 'email_unverified'],
    ['missing email', { email: undefined }, 'missing_claims'],
  ] as const)('rejects %s', async (_label, patch, reason) => {
    const claims: Record<string, unknown> = { ...good, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete claims[k];
    const err = await verifyGoogleIdToken(await sign(claims), { clientId: CLIENT_ID, expectedNonce: 'n-1', jwks }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleIdTokenError);
    expect((err as GoogleIdTokenError).reason).toBe(reason);
  });

  it('rejects a token signed by an unknown key and non-RS256 algorithms', async () => {
    await expect(verifyGoogleIdToken(await sign(good, { key: otherKey }), { clientId: CLIENT_ID, expectedNonce: 'n-1', jwks })).rejects.toBeInstanceOf(GoogleIdTokenError);
    const hs = await new SignJWT(good).setProtectedHeader({ alg: 'HS256', kid: 'test-kid' }).setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode('x'.repeat(32)));
    await expect(verifyGoogleIdToken(hs, { clientId: CLIENT_ID, expectedNonce: 'n-1', jwks })).rejects.toBeInstanceOf(GoogleIdTokenError);
  });
});
