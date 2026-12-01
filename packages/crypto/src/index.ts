/**
 * @cadence/crypto — SERVER-ONLY. AES-256-GCM envelope encryption, Argon2id, JWE sealed sessions, hashing.
 * Boundary: imports nothing from @cadence/db; never import from client components (web bundle grep enforces it).
 */
if (typeof (globalThis as { window?: unknown }).window !== 'undefined') {
  throw new Error('@cadence/crypto is server-only and must never be bundled for the browser');
}

export const PACKAGE_NAME = '@cadence/crypto';

export * from './hash';
export * from './envelope';
export * from './password';
export * from './session';
export * from './oauth-google';
