/** Numeric helpers: NULL stays NULL (unknown), exact 12-dp decimal arithmetic for training loads. */
import { roundHalfUp } from '@cadence/domain';

export function toNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function toNumOr(value: string | number | null | undefined, fallback: number): number {
  return toNum(value) ?? fallback;
}

export function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  return roundHalfUp(value.toFixed(Math.min(decimals + 6, 20)), decimals);
}

export function roundOrNull(value: number | null | undefined, decimals: number): number | null {
  return value === null || value === undefined || !Number.isFinite(value) ? null : round(value, decimals);
}

/** Sum ignoring nulls; returns null only when every value is null/empty. */
export function sumKnown(values: readonly (number | null)[]): number | null {
  let any = false;
  let total = 0;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    any = true;
    total += v;
  }
  return any ? total : null;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// ─────────────────────────────────────────── exact decimals (numeric(16,12))

const SCALE_DP = 12;
const SCALE = 10n ** BigInt(SCALE_DP);

/** Parse a decimal (string or finite number) to an integer scaled by 10^12 (half-up). */
export function toScaled(value: string | number): bigint {
  const text = typeof value === 'number' ? numberToPlain(value) : value.trim();
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new RangeError(`Invalid decimal: ${text}`);
  const sign = m[1] === '-' ? -1n : 1n;
  const intPart = BigInt(m[2]!);
  const frac = m[3] ?? '';
  const kept = frac.slice(0, SCALE_DP).padEnd(SCALE_DP, '0');
  let scaled = intPart * SCALE + BigInt(kept);
  const next = frac.charAt(SCALE_DP);
  if (next !== '' && Number(next) >= 5) scaled += 1n;
  return sign * scaled;
}

function numberToPlain(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError('Non-finite number');
  const s = String(n);
  if (!/e/i.test(s)) return s;
  return n.toFixed(SCALE_DP + 2);
}

export function fromScaled(value: bigint): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const intPart = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(SCALE_DP, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${frac}`;
}

function divRound(n: bigint, d: bigint): bigint {
  const neg = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (2n * an + ad) / (2n * ad);
  return neg ? -q : q;
}

export function mulScaled(a: bigint, b: bigint): bigint {
  return divRound(a * b, SCALE);
}

/** Exact mass conversion to kg at 12 dp (lb × 0.45359237). */
export function canonicalKg(value: string | number, unit: 'kg' | 'lb'): string {
  const v = toScaled(value);
  return fromScaled(unit === 'kg' ? v : divRound(v * 45_359_237n, 100_000_000n));
}

/** effective = BW × fraction (+ added | − assistance), never negative; exact at 12 dp. */
export function effectiveLoadKg(
  mode: 'external' | 'bodyweight_only' | 'weighted_bodyweight' | 'assisted_bodyweight',
  canonical: string | null,
  bodyweightKg: string | number | null,
  fraction: string | number | null,
): string | null {
  if (mode === 'external') return canonical;
  if (bodyweightKg === null) return null;
  const supported = mulScaled(toScaled(bodyweightKg), toScaled(fraction ?? 1));
  if (mode === 'bodyweight_only') return fromScaled(supported);
  if (canonical === null) return null;
  const load = toScaled(canonical);
  if (mode === 'weighted_bodyweight') return fromScaled(supported + load);
  const diff = supported - load;
  return fromScaled(diff < 0n ? 0n : diff);
}

/** Trim a numeric(…) string for display: "45.359237000000" → "45.359237". */
export function trimDecimal(value: string | null): string | null {
  if (value === null) return null;
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}
