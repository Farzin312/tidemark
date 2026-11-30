/**
 * AES-256-GCM envelope encryption for BYOM provider secrets (02 §7.5, B-01).
 *
 * - KEK_v = HKDF-SHA256(master, salt = "cadence-kek", info = "v{n}") — 32 bytes.
 * - Secret ciphertext AAD = "model_connections|{id}|{user_id ?? 'instance'}" — invariant across KEK rotation.
 * - Wrapped DEK = nonce(12) || ciphertext(32) || tag(16) = 60 bytes, AAD = "dek|{id}|v{key_version}".
 * - Rotation (`rewrapDek`) only re-wraps the DEK; secret ciphertexts stay unchanged and keep decrypting.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const ALG = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
export const WRAPPED_DEK_BYTES = NONCE_BYTES + KEY_BYTES + TAG_BYTES; // 60
export const INSTANCE_SENTINEL = 'instance';

export class CryptoError extends Error {
  readonly code: 'KEY_INVALID' | 'KEY_VERSION_UNKNOWN' | 'DECRYPT_FAILED' | 'INPUT_INVALID';
  constructor(code: CryptoError['code'], message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

/** Decode and validate a base64 32-byte master key (`CADENCE_MASTER_KEY`). */
export function loadMasterKey(base64: string | undefined | null): Buffer {
  if (!base64) throw new CryptoError('KEY_INVALID', 'CADENCE_MASTER_KEY is not set');
  const key = Buffer.from(base64.trim(), 'base64');
  if (key.length !== KEY_BYTES) throw new CryptoError('KEY_INVALID', `master key must decode to ${KEY_BYTES} bytes (got ${key.length})`);
  return key;
}

export function deriveKek(masterKey: Uint8Array, keyVersion: number): Buffer {
  if (!Number.isInteger(keyVersion) || keyVersion < 1) throw new CryptoError('INPUT_INVALID', 'key_version must be an integer >= 1');
  if (masterKey.length !== KEY_BYTES) throw new CryptoError('KEY_INVALID', 'master key must be 32 bytes');
  return Buffer.from(hkdfSync('sha256', masterKey, 'cadence-kek', `v${keyVersion}`, KEY_BYTES));
}

/**
 * Supplies the KEK for each configured version. By default every version is derived from one master key;
 * `masters` lets an operator rotate to an entirely new master secret under a new version.
 */
export interface Keyring {
  readonly currentVersion: number;
  kekFor(version: number): Buffer;
}

export function createKeyring(opts: { masterKey: Uint8Array; currentVersion?: number; masters?: Readonly<Record<number, Uint8Array>> }): Keyring {
  const currentVersion = opts.currentVersion ?? 1;
  const cache = new Map<number, Buffer>();
  return {
    currentVersion,
    kekFor(version: number): Buffer {
      const hit = cache.get(version);
      if (hit) return hit;
      if (version > currentVersion) throw new CryptoError('KEY_VERSION_UNKNOWN', `key_version v${version} is newer than current v${currentVersion}`);
      const master = opts.masters?.[version] ?? opts.masterKey;
      const kek = deriveKek(master, version);
      cache.set(version, kek);
      return kek;
    },
  };
}

export function secretAad(connectionId: string, userId: string | null | undefined): Buffer {
  return Buffer.from(`model_connections|${connectionId}|${userId ?? INSTANCE_SENTINEL}`, 'utf8');
}

export function dekAad(connectionId: string, keyVersion: number): Buffer {
  return Buffer.from(`dek|${connectionId}|v${keyVersion}`, 'utf8');
}

/** Columns persisted on `model_connections` (all-or-none per `mc_secret_all_or_none_chk`). */
export interface EncryptedSecret {
  readonly secretCiphertext: Buffer;
  readonly secretNonce: Buffer;
  readonly secretAuthTag: Buffer;
  readonly wrappedDek: Buffer;
  readonly keyVersion: number;
  readonly secretLast4: string;
}

export interface SecretOwner {
  /** `model_connections.id` */
  readonly id: string;
  /** `model_connections.user_id` — `null` for instance-wide connections. */
  readonly userId: string | null;
}

function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): { nonce: Buffer; ciphertext: Buffer; tag: Buffer } {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALG, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, ciphertext, tag: cipher.getAuthTag() };
}

function open(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, tag: Uint8Array, aad: Uint8Array): Buffer {
  try {
    const decipher = createDecipheriv(ALG, key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new CryptoError('DECRYPT_FAILED', 'authenticated decryption failed');
  }
}

function wrapDek(kek: Uint8Array, dek: Uint8Array, aad: Uint8Array): Buffer {
  const { nonce, ciphertext, tag } = seal(kek, dek, aad);
  return Buffer.concat([nonce, ciphertext, tag]);
}

function unwrapDek(kek: Uint8Array, wrapped: Uint8Array, aad: Uint8Array): Buffer {
  if (wrapped.length !== WRAPPED_DEK_BYTES) throw new CryptoError('INPUT_INVALID', `wrapped_dek must be ${WRAPPED_DEK_BYTES} bytes`);
  const buf = Buffer.from(wrapped);
  return open(kek, buf.subarray(0, NONCE_BYTES), buf.subarray(NONCE_BYTES, NONCE_BYTES + KEY_BYTES), buf.subarray(NONCE_BYTES + KEY_BYTES), aad);
}

/** Display hint stored as `secret_last4` (always exactly 4 chars to satisfy `mc_last4_chk`). */
export function secretLast4(plaintext: string): string {
  const chars = Array.from(plaintext);
  return chars.slice(-4).join('').padStart(4, '•');
}

export function encryptSecret(owner: SecretOwner, plaintext: string, keyring: Keyring): EncryptedSecret {
  if (!plaintext) throw new CryptoError('INPUT_INVALID', 'secret must be non-empty');
  const keyVersion = keyring.currentVersion;
  const dek = randomBytes(KEY_BYTES);
  try {
    const sealed = seal(dek, Buffer.from(plaintext, 'utf8'), secretAad(owner.id, owner.userId));
    const wrappedDek = wrapDek(keyring.kekFor(keyVersion), dek, dekAad(owner.id, keyVersion));
    return {
      secretCiphertext: sealed.ciphertext,
      secretNonce: sealed.nonce,
      secretAuthTag: sealed.tag,
      wrappedDek,
      keyVersion,
      secretLast4: secretLast4(plaintext),
    };
  } finally {
    dek.fill(0);
  }
}

export function decryptSecret(
  owner: SecretOwner,
  record: Pick<EncryptedSecret, 'secretCiphertext' | 'secretNonce' | 'secretAuthTag' | 'wrappedDek' | 'keyVersion'>,
  keyring: Keyring,
): string {
  const dek = unwrapDek(keyring.kekFor(record.keyVersion), record.wrappedDek, dekAad(owner.id, record.keyVersion));
  try {
    return open(dek, record.secretNonce, record.secretCiphertext, record.secretAuthTag, secretAad(owner.id, owner.userId)).toString('utf8');
  } finally {
    dek.fill(0);
  }
}

/**
 * KEK rotation: unwrap with KEK_{from} (AAD v{from}) and re-wrap with KEK_{to} (AAD v{to}).
 * Returns the new `wrapped_dek` + `key_version`; the secret ciphertext/nonce/tag are untouched.
 */
export function rewrapDek(
  connectionId: string,
  record: Pick<EncryptedSecret, 'wrappedDek' | 'keyVersion'>,
  keyring: Keyring,
  toVersion: number = keyring.currentVersion,
): { wrappedDek: Buffer; keyVersion: number } {
  const dek = unwrapDek(keyring.kekFor(record.keyVersion), record.wrappedDek, dekAad(connectionId, record.keyVersion));
  try {
    return { wrappedDek: wrapDek(keyring.kekFor(toVersion), dek, dekAad(connectionId, toVersion)), keyVersion: toVersion };
  } finally {
    dek.fill(0);
  }
}
