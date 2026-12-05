// shared/utils/money.ts
// Money value object — BIGINT minor units only (Law 2). No floats, ever.
// Immutable, currency-checked arithmetic. Used platform-wide.
import { DomainError } from '../errors/app-error';
import { ErrorCodes } from '../errors/error-codes';
export class CurrencyMismatchError extends Error {
  constructor(a: string, b: string) { super(`CURRENCY_MISMATCH:${a}!=${b}`); }
}
export class Money {
  private constructor(readonly minor: bigint, readonly currency: string) {}
  static of(minor: bigint | number | string, currency = 'INR'): Money {
    return new Money(typeof minor === 'bigint' ? minor : BigInt(minor), currency);
  }
  static zero(currency = 'INR') { return new Money(0n, currency); }
  private same(o: Money) { if (o.currency !== this.currency) throw new CurrencyMismatchError(this.currency, o.currency); }
  add(o: Money) { this.same(o); return new Money(this.minor + o.minor, this.currency); }
  sub(o: Money) { this.same(o); return new Money(this.minor - o.minor, this.currency); }
  /** bps = basis points (100 = 1%). Banker's-safe integer math. */
  pctBps(bps: number) { return new Money((this.minor * BigInt(bps)) / 10000n, this.currency); }
  isPositive() { return this.minor > 0n; }
  gte(o: Money) { this.same(o); return this.minor >= o.minor; }
  toString() { return `${this.currency} ${(Number(this.minor) / 100).toFixed(2)}`; }
  toJSON() { return { minor: this.minor.toString(), currency: this.currency }; }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// PC-56 FOLLOW-4 M-1 · THE ONE CHECKED WAY A MINOR-UNIT AMOUNT BECOMES A JSON NUMBER.
//
// Razorpay / RazorpayX take `amount` as a JSON INTEGER of paise, and OpenSearch's `price_sort` is a `long`. Those are the only places
// a bigint amount may become a JS number, and until now each did `Number(x)` unchecked: exact for every real amount, but silently
// ROUNDED above 2^53−1 and silently passed through when fractional, negative or NaN. This helper refuses instead. It never rounds,
// never clamps and never coerces; for every amount it accepts, the number is exactly `Number(x)`, so the JSON body is byte-identical.
// ---------------------------------------------------------------------------------------------------------------------------------

export type MinorUnsafeReason = 'not_integer' | 'negative' | 'unsafe_magnitude' | 'not_numeric';

/** Refused by name: `MINOR_UNITS_UNSAFE` (422), with the reason. The value itself is not echoed (it may be a customer's amount). */
export class MinorUnitsUnsafeError extends DomainError {
  constructor(readonly reason: MinorUnsafeReason) {
    super(ErrorCodes.MINOR_UNITS_UNSAFE, `minor-unit amount refused at the provider edge: ${reason}`, 422, { reason });
  }
}

const DIGITS = /^-?\d+$/;
const MAX = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * A minor-unit amount (bigint, a string of digits, or an integer number) as a JSON-safe integer number, or a refusal:
 * - not an integer (a fractional number, NaN, Infinity) → `not_integer`;
 * - a string that is not plain digits (optionally a leading `-`) → `not_numeric`;
 * - negative when `opts.nonNegative` → `negative`;
 * - magnitude above Number.MAX_SAFE_INTEGER → `unsafe_magnitude`.
 */
export function minorToProviderNumber(amount: bigint | string | number, opts: { nonNegative?: boolean } = {}): number {
  let n: bigint;
  if (typeof amount === 'bigint') {
    n = amount;
  } else if (typeof amount === 'string') {
    if (!DIGITS.test(amount)) throw new MinorUnitsUnsafeError('not_numeric');
    n = BigInt(amount);
  } else if (typeof amount === 'number') {
    if (!Number.isInteger(amount)) throw new MinorUnitsUnsafeError('not_integer');
    if (!Number.isSafeInteger(amount)) throw new MinorUnitsUnsafeError('unsafe_magnitude');
    n = BigInt(amount);
  } else {
    throw new MinorUnitsUnsafeError('not_numeric');
  }
  if (opts.nonNegative && n < 0n) throw new MinorUnitsUnsafeError('negative');
  if (n > MAX || n < -MAX) throw new MinorUnitsUnsafeError('unsafe_magnitude');
  return Number(n);
}
