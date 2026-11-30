// Exact base-ten inputs and rational intermediate results. Only public numeric views use float64.
export type DecimalInput = number | string;

export class Rational {
  private constructor(
    readonly numerator: bigint,
    readonly denominator: bigint,
  ) {}

  static from(input: DecimalInput): Rational {
    const text = String(input);
    const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
    if (!match || text.length > 160 || !Number.isFinite(Number(text)))
      throw new RangeError('Expected a finite decimal');
    const scale = (match[3]?.length ?? 0) - Number(match[4] ?? 0);
    if (Math.abs(scale) > 324) throw new RangeError('Decimal exponent out of range');
    const coefficient = BigInt((match[1] ?? '') + match[2] + (match[3] ?? ''));
    return new Rational(coefficient * 10n ** BigInt(Math.max(-scale, 0)), 10n ** BigInt(Math.max(scale, 0)));
  }

  private static reduced(n: bigint, d: bigint) {
    let a = n < 0n ? -n : n;
    let b = d;
    while (b !== 0n) [a, b] = [b, a % b];
    return new Rational(n / a, d / a);
  }

  plus(other: Rational) {
    return Rational.reduced(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }
  times(other: Rational) {
    return Rational.reduced(this.numerator * other.numerator, this.denominator * other.denominator);
  }
  over(other: Rational) {
    if (other.numerator === 0n) throw new RangeError('Zero denominator');
    const sign = other.numerator < 0n ? -1n : 1n;
    return Rational.reduced(
      this.numerator * other.denominator * sign,
      this.denominator * other.numerator * sign,
    );
  }
  fixed(decimals: number): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 100)
      throw new RangeError('Invalid decimal precision');
    const magnitude = this.numerator < 0n ? -this.numerator : this.numerator;
    const rounded = (2n * magnitude * 10n ** BigInt(decimals) + this.denominator) / (2n * this.denominator);
    const digits = rounded.toString().padStart(decimals + 1, '0');
    const sign = rounded > 0n && this.numerator < 0n ? '-' : '';
    return sign + (decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits);
  }
  number() {
    // Round the rational directly to binary64 (nearest, ties-to-even). Converting
    // numerator and denominator independently loses bits and can overflow.
    if (!this.numerator) return 0;
    const sign = this.numerator < 0n ? -1 : 1;
    const n = this.numerator * BigInt(sign);
    const d = this.denominator;
    let exponent = n.toString(2).length - d.toString(2).length;
    const belowPower = exponent >= 0 ? n < d << BigInt(exponent) : n << BigInt(-exponent) < d;
    if (belowPower) exponent--;
    const shift = Math.max(exponent - 52, -1074);
    const scaled = n << BigInt(Math.max(0, -shift));
    const divisor = d << BigInt(Math.max(0, shift));
    let significand = scaled / divisor;
    const twiceRemainder = 2n * (scaled % divisor);
    if (twiceRemainder > divisor || (twiceRemainder === divisor && significand % 2n === 1n)) significand++;
    const result = sign * Number(significand) * 2 ** shift;
    if (!Number.isFinite(result)) throw new RangeError('Result exceeds numeric range');
    return result;
  }
}

export const decimal = Rational.from;
export function amount(value: DecimalInput, positive = false) {
  const n = decimal(value);
  if (n.numerator < 0n || (positive && n.numerator === 0n)) throw new RangeError('Invalid amount');
  return n;
}

export function storageAmount(value: DecimalInput, positive = false) {
  const n = amount(value, positive);
  if (n.numerator * 10000n > 999999999999n * n.denominator) throw new RangeError('Above DECIMAL(12,4) range');
  return n;
}
