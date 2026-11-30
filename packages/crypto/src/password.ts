/** Argon2id password hashing (02 §7.6: m = 19 MiB, t = 2, p = 1 minimum, per OWASP). */
import { hash, verify, type Algorithm } from '@node-rs/argon2';

/** `Algorithm.Argon2id` (a `const enum` in the package typings, so it cannot be imported under isolatedModules). */
const ARGON2ID = 2 as Algorithm;

export const ARGON2_PARAMS = {
  memoryCost: 19456, // KiB = 19 MiB
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 1024;

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new RangeError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (password.length > MAX_PASSWORD_LENGTH) throw new RangeError('password too long');
  const out = await hash(password, { algorithm: ARGON2ID, ...ARGON2_PARAMS });
  if (!out.startsWith('$argon2id$')) throw new Error('unexpected hash format');
  return out;
}

/** Returns false (never throws) for malformed hashes or mismatches. */
export async function verifyPassword(passwordHash: string | null | undefined, password: string): Promise<boolean> {
  if (!passwordHash || !passwordHash.startsWith('$argon2id$') || password.length > MAX_PASSWORD_LENGTH) return false;
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/** True when a stored hash was produced with weaker parameters than the current policy. */
export function needsRehash(passwordHash: string): boolean {
  const m = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(passwordHash);
  if (!m) return true;
  return Number(m[1]) < ARGON2_PARAMS.memoryCost || Number(m[2]) < ARGON2_PARAMS.timeCost;
}
