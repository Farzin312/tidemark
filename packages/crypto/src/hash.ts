import { createHash, randomBytes, timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';

export function sha256Bytes(input: string | Uint8Array): Buffer {
  return createHash('sha256').update(input).digest();
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Constant-time comparison that also hides length differences (compares SHA-256 digests). */
export function timingSafeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const da = sha256Bytes(a);
  const db = sha256Bytes(b);
  const sameDigest = nodeTimingSafeEqual(da, db);
  const ba = typeof a === 'string' ? Buffer.from(a, 'utf8') : Buffer.from(a);
  const bb = typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b);
  return sameDigest && ba.length === bb.length;
}

/**
 * High-entropy opaque token (default 256 bits), base64url without padding.
 * Optional prefix, e.g. `cad_at_`, `cad_rt_`, `pv_`, `cf_`.
 */
export function generateOpaqueToken(opts: { bytes?: number; prefix?: string } = {}): string {
  const bytes = opts.bytes ?? 32;
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 128) throw new RangeError('token bytes must be an integer in [16, 128]');
  return `${opts.prefix ?? ''}${randomBytes(bytes).toString('base64url')}`;
}

/** Hash an opaque token for storage (`mcp_tokens.token_hash`, `user_invitations.token_hash`, preview tokens). */
export function hashToken(token: string): Buffer {
  return sha256Bytes(token);
}

/** Canonical JSON (sorted keys, no whitespace) for request hashing (`sync_idempotency_keys.request_hash`). */
export function canonicalJson(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'number' && !Number.isFinite(v)) throw new TypeError('canonicalJson: non-finite number');
      return v;
    }
    if (seen.has(v)) throw new TypeError('canonicalJson: cyclic structure');
    seen.add(v);
    if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : walk(x)));
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = walk(x);
    }
    return out;
  };
  return JSON.stringify(walk(value));
}

export function requestHash(value: unknown): Buffer {
  return sha256Bytes(canonicalJson(value));
}
