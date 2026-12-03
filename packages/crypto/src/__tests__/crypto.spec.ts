import { randomBytes } from 'node:crypto';
import { EncryptJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  createKeyring,
  CryptoError,
  decryptSecret,
  deriveKek,
  deriveSessionKey,
  dekAad,
  encryptSecret,
  generateOpaqueToken,
  hashPassword,
  loadMasterKey,
  needsRehash,
  rewrapDek,
  sealSessionToken,
  secretAad,
  sessionCookieName,
  sessionCookieOptions,
  sha256Bytes,
  sha256Hex,
  timingSafeEqual,
  unsealSessionToken,
  verifyPassword,
  WRAPPED_DEK_BYTES,
} from '../index';

const MASTER_B64 = randomBytes(32).toString('base64');
const CONN = '0193f1b0-7c2e-7aa1-9e51-3c6d2f0a1b11';
const USER = '0193f1b0-0000-7000-8000-00000000aaaa';
const OTHER_USER = '0193f1b0-0000-7000-8000-00000000bbbb';
const API_KEY = 'sk-test-0123456789abcdefWXYZ';

describe('envelope encryption (AES-256-GCM + HKDF KEK)', () => {
  const master = loadMasterKey(MASTER_B64);

  it('round-trips and produces DB-shaped columns', () => {
    const ring = createKeyring({ masterKey: master });
    const enc = encryptSecret({ id: CONN, userId: USER }, API_KEY, ring);
    expect(enc.secretNonce).toHaveLength(12);
    expect(enc.secretAuthTag).toHaveLength(16);
    expect(enc.wrappedDek).toHaveLength(WRAPPED_DEK_BYTES);
    expect(enc.keyVersion).toBe(1);
    expect(enc.secretLast4).toBe('WXYZ');
    expect(enc.secretCiphertext.toString('utf8')).not.toContain('sk-test');
    expect(decryptSecret({ id: CONN, userId: USER }, enc, ring)).toBe(API_KEY);
  });

  it('binds the ciphertext to connection id and owner (AAD)', () => {
    const ring = createKeyring({ masterKey: master });
    const enc = encryptSecret({ id: CONN, userId: USER }, API_KEY, ring);
    expect(() => decryptSecret({ id: CONN, userId: OTHER_USER }, enc, ring)).toThrow(CryptoError);
    expect(() => decryptSecret({ id: '0193f1b0-7c2e-7aa1-9e51-000000000000', userId: USER }, enc, ring)).toThrow(CryptoError);
    expect(() => decryptSecret({ id: CONN, userId: null }, enc, ring)).toThrow(CryptoError);
  });

  it("uses the 'instance' sentinel when user_id is NULL (B-01)", () => {
    expect(secretAad(CONN, null).toString()).toBe(`model_connections|${CONN}|instance`);
    expect(secretAad(CONN, undefined).toString()).toBe(`model_connections|${CONN}|instance`);
    expect(secretAad(CONN, USER).toString()).toBe(`model_connections|${CONN}|${USER}`);
    expect(dekAad(CONN, 2).toString()).toBe(`dek|${CONN}|v2`);
    const ring = createKeyring({ masterKey: master });
    const enc = encryptSecret({ id: CONN, userId: null }, API_KEY, ring);
    expect(decryptSecret({ id: CONN, userId: null }, enc, ring)).toBe(API_KEY);
  });

  it('KEK rotation v1 → v2 re-wraps only the DEK and the unchanged ciphertext still decrypts (B-01)', () => {
    const ringV1 = createKeyring({ masterKey: master, currentVersion: 1 });
    const enc = encryptSecret({ id: CONN, userId: USER }, API_KEY, ringV1);

    const ringV2 = createKeyring({ masterKey: master, currentVersion: 2 });
    const rotated = rewrapDek(CONN, enc, ringV2);
    expect(rotated.keyVersion).toBe(2);
    expect(rotated.wrappedDek.equals(enc.wrappedDek)).toBe(false);

    const after = { ...enc, wrappedDek: rotated.wrappedDek, keyVersion: rotated.keyVersion };
    // ciphertext/nonce/tag untouched, decrypts under v2
    expect(decryptSecret({ id: CONN, userId: USER }, after, ringV2)).toBe(API_KEY);
    // v1 records keep decrypting until the rewrap completes
    expect(decryptSecret({ id: CONN, userId: USER }, enc, ringV2)).toBe(API_KEY);
    // the wrapped DEK is bound to its version: claiming v1 for a v2-wrapped DEK fails
    expect(() => decryptSecret({ id: CONN, userId: USER }, { ...after, keyVersion: 1 }, ringV2)).toThrow(CryptoError);
  });

  it('supports rotating to a brand-new master secret per version', () => {
    const newMaster = randomBytes(32);
    const ringV1 = createKeyring({ masterKey: master });
    const enc = encryptSecret({ id: CONN, userId: USER }, API_KEY, ringV1);
    const ringV2 = createKeyring({ masterKey: newMaster, currentVersion: 2, masters: { 1: master, 2: newMaster } });
    const rotated = rewrapDek(CONN, enc, ringV2);
    expect(decryptSecret({ id: CONN, userId: USER }, { ...enc, ...rotated }, ringV2)).toBe(API_KEY);
  });

  it('derives distinct KEKs per version and rejects bad keys', () => {
    expect(deriveKek(master, 1).equals(deriveKek(master, 2))).toBe(false);
    expect(() => loadMasterKey(Buffer.alloc(16).toString('base64'))).toThrow(CryptoError);
    expect(() => loadMasterKey(undefined)).toThrow(CryptoError);
    expect(() => createKeyring({ masterKey: master, currentVersion: 1 }).kekFor(2)).toThrow(CryptoError);
  });

  it('pads secret_last4 to exactly 4 characters', () => {
    const ring = createKeyring({ masterKey: master });
    expect(encryptSecret({ id: CONN, userId: USER }, 'ab', ring).secretLast4).toHaveLength(4);
  });
});

describe('Argon2id passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const h = await hashPassword('CadenceDemo2026!');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(h).toMatch(/m=19456,t=2,p=1/);
    expect(needsRehash(h)).toBe(false);
    expect(await verifyPassword(h, 'CadenceDemo2026!')).toBe(true);
    expect(await verifyPassword(h, 'CadenceDemo2026?')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
    expect(await verifyPassword(null, 'x')).toBe(false);
  });

  it('rejects short passwords', async () => {
    await expect(hashPassword('short')).rejects.toThrow(RangeError);
  });
});

describe('JWE sealed session cookies', () => {
  const key = deriveSessionKey(randomBytes(32).toString('base64'));

  it('round-trips {uid, epoch, iat, exp}', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const token = await sealSessionToken({ uid: USER, epoch: 3 }, key, { now });
    expect(token.split('.')).toHaveLength(5); // compact JWE
    const claims = await unsealSessionToken(token, key, { now });
    expect(claims).toMatchObject({ uid: USER, epoch: 3 });
    expect(claims!.exp - claims!.iat).toBe(14 * 24 * 3600);
  });

  it('rejects tampered, foreign-key and expired tokens', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const token = await sealSessionToken({ uid: USER, epoch: 0 }, key, { now });
    const tampered = token.slice(0, -4) + (token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(await unsealSessionToken(tampered, key, { now })).toBeNull();
    expect(await unsealSessionToken(token, deriveSessionKey(randomBytes(32).toString('base64')), { now })).toBeNull();
    expect(await unsealSessionToken(token, key, { now: new Date('2026-12-30T12:00:00Z') })).toBeNull();
    expect(await unsealSessionToken('garbage', key)).toBeNull();
    expect(await unsealSessionToken(undefined, key)).toBeNull();
  });

  it('round-trips the optional household pair {hh, hhEpoch} and omits it when not provided', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const plain = await unsealSessionToken(await sealSessionToken({ uid: USER, epoch: 1 }, key, { now }), key, { now });
    expect(plain).not.toBeNull();
    expect(plain).not.toHaveProperty('hh');
    expect(plain).not.toHaveProperty('hhEpoch');
    const linked = await unsealSessionToken(await sealSessionToken({ uid: USER, epoch: 1, hh: OTHER_USER, hhEpoch: 7 }, key, { now }), key, { now });
    expect(linked).toMatchObject({ uid: USER, epoch: 1, hh: OTHER_USER, hhEpoch: 7 });
    const self = await unsealSessionToken(await sealSessionToken({ uid: USER, epoch: 0, hh: USER, hhEpoch: 0 }, key, { now }), key, { now });
    expect(self).toMatchObject({ uid: USER, hh: USER, hhEpoch: 0 });
  });

  it('refuses to seal, and rejects on unseal, a malformed or half-present household pair', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    await expect(sealSessionToken({ uid: USER, epoch: 1, hh: OTHER_USER }, key, { now })).rejects.toThrow(TypeError);
    await expect(sealSessionToken({ uid: USER, epoch: 1, hhEpoch: 2 }, key, { now })).rejects.toThrow(TypeError);
    await expect(sealSessionToken({ uid: USER, epoch: 1, hh: '', hhEpoch: 2 }, key, { now })).rejects.toThrow(TypeError);
    // Forge tokens with the right key but malformed household claims (as a buggy or hostile issuer would).
    const forge = (claims: Record<string, unknown>) =>
      new EncryptJWT({ uid: USER, epoch: 1, ...claims })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'JWT' })
        .setIssuer('cadence')
        .setAudience('cadence-session')
        .setIssuedAt(Math.floor(now.getTime() / 1000))
        .setExpirationTime(Math.floor(now.getTime() / 1000) + 3600)
        .encrypt(key);
    expect(await unsealSessionToken(await forge({}), key, { now })).toMatchObject({ uid: USER });
    for (const bad of [{ hh: OTHER_USER }, { hhEpoch: 3 }, { hh: '', hhEpoch: 3 }, { hh: 42, hhEpoch: 3 }, { hh: OTHER_USER, hhEpoch: '3' }, { hh: OTHER_USER, hhEpoch: 1.5 }, { hh: null, hhEpoch: null }]) {
      expect(await unsealSessionToken(await forge(bad), key, { now })).toBeNull();
    }
  });

  it('chooses __Host- in HTTPS production and cadence_session_dev on http://localhost', () => {
    expect(sessionCookieName({ publicUrl: 'https://cadence.example.home', nodeEnv: 'production' })).toBe('__Host-cadence_session');
    expect(sessionCookieName({ publicUrl: 'http://localhost:3000', nodeEnv: 'development' })).toBe('cadence_session_dev');
    expect(sessionCookieName({ publicUrl: 'http://localhost:3000', nodeEnv: 'production' })).toBe('__Host-cadence_session');
    expect(sessionCookieOptions({ publicUrl: 'https://cadence.example.home', nodeEnv: 'production' })).toMatchObject({ secure: true, httpOnly: true, sameSite: 'lax', path: '/' });
    expect(sessionCookieOptions({ publicUrl: 'http://localhost:3000' }).secure).toBe(false);
    expect(() => sessionCookieOptions({ publicUrl: 'http://cadence.lan', nodeEnv: 'production' })).toThrow();
  });
});

describe('hashing helpers', () => {
  it('computes SHA-256 and compares in constant time', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Bytes('abc')).toHaveLength(32);
    expect(timingSafeEqual('token-a', 'token-a')).toBe(true);
    expect(timingSafeEqual('token-a', 'token-b')).toBe(false);
    expect(timingSafeEqual('token', 'token-longer')).toBe(false);
  });

  it('generates base64url opaque tokens with prefixes', () => {
    const t = generateOpaqueToken({ prefix: 'cad_at_' });
    expect(t).toMatch(/^cad_at_[A-Za-z0-9_-]{43}$/);
    expect(generateOpaqueToken()).not.toBe(generateOpaqueToken());
    expect(() => generateOpaqueToken({ bytes: 4 })).toThrow(RangeError);
  });

  it('canonicalises JSON with sorted keys', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[1,{"y":2,"z":1}]},"b":1}');
  });
});
