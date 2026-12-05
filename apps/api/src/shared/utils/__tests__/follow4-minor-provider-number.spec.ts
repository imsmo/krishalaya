// shared/utils/__tests__/follow4-minor-provider-number.spec.ts · PC-56 FOLLOW-4 M-1.
// The checked minor → JSON-number helper: it REFUSES by name and never rounds, and for every amount it accepts the JSON it produces is
// byte-identical to what the provider edges sent before (`Number(x)`).
import { MinorUnitsUnsafeError, minorToProviderNumber } from '../money';

const MAX = Number.MAX_SAFE_INTEGER;            // 2^53 − 1
const MAXB = BigInt(MAX);

/** Deterministic spread of amounts over every magnitude 10^0 … 2^53−1 (seeded, so a failure reproduces). */
function amounts(): bigint[] {
  const out: bigint[] = [0n, 1n, 2n, 99n, 100n, 101n, 999_999n, 10_000_000n, MAXB - 1n, MAXB, 2n ** 52n, 2n ** 52n + 1n, 2n ** 31n, 2n ** 32n];
  let seed = 0x2545f491n;
  const next = () => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return seed; };
  for (let digits = 1; digits <= 16; digits++) {
    for (let i = 0; i < 40; i++) {
      const v = next() % (10n ** BigInt(digits));
      out.push(v > MAXB ? v % MAXB : v);
    }
  }
  return out;
}

const refusal = (f: () => unknown): string | null => {
  try { f(); return null; } catch (e) {
    expect(e).toBeInstanceOf(MinorUnitsUnsafeError);
    expect((e as MinorUnitsUnsafeError).code).toBe('MINOR_UNITS_UNSAFE');
    expect((e as MinorUnitsUnsafeError).httpStatus).toBe(422);
    return (e as MinorUnitsUnsafeError).reason;
  }
};

describe('minorToProviderNumber — unchanged for every valid amount (property over a range incl. 0 and 2^53−1)', () => {
  const all = amounts();

  it('covers the range it claims', () => {
    expect(all).toContain(0n);
    expect(all).toContain(MAXB);
    expect(all.length).toBeGreaterThan(600);
  });

  it.each([['bigint'], ['string'], ['number']])('as %s: the JSON body is byte-identical to Number(x), and the value is exact', (kind) => {
    for (const v of all) {
      const input = kind === 'bigint' ? v : kind === 'string' ? v.toString() : Number(v);
      const before = JSON.stringify({ amount: Number(input as any) });
      const after = JSON.stringify({ amount: minorToProviderNumber(input, { nonNegative: true }) });
      expect(after).toBe(before);
      expect(BigInt(minorToProviderNumber(input))).toBe(v);              // exact: no rounding anywhere in the accepted range
    }
  });

  it('negative values are passed through exactly unless the caller says nonNegative', () => {
    for (const v of [-1n, -100n, -MAXB]) expect(minorToProviderNumber(v)).toBe(Number(v));
    expect(minorToProviderNumber('-250')).toBe(-250);
  });
});

describe('minorToProviderNumber — refuses by name (MINOR_UNITS_UNSAFE)', () => {
  it('a non-integer number', () => {
    expect(refusal(() => minorToProviderNumber(12.5))).toBe('not_integer');
    expect(refusal(() => minorToProviderNumber(0.1))).toBe('not_integer');
    expect(refusal(() => minorToProviderNumber(Number.NaN))).toBe('not_integer');
    expect(refusal(() => minorToProviderNumber(Number.POSITIVE_INFINITY))).toBe('not_integer');
  });

  it('a negative value where the caller says so', () => {
    expect(refusal(() => minorToProviderNumber(-1n, { nonNegative: true }))).toBe('negative');
    expect(refusal(() => minorToProviderNumber('-1', { nonNegative: true }))).toBe('negative');
    expect(refusal(() => minorToProviderNumber(-1, { nonNegative: true }))).toBe('negative');
    expect(refusal(() => minorToProviderNumber(0n, { nonNegative: true }))).toBeNull();
  });

  it('above Number.MAX_SAFE_INTEGER (and below its negative), in every input form', () => {
    expect(refusal(() => minorToProviderNumber(MAXB + 1n))).toBe('unsafe_magnitude');
    expect(refusal(() => minorToProviderNumber((MAXB + 1n).toString()))).toBe('unsafe_magnitude');
    expect(refusal(() => minorToProviderNumber(2 ** 53))).toBe('unsafe_magnitude');
    expect(refusal(() => minorToProviderNumber(10n ** 30n))).toBe('unsafe_magnitude');
    expect(refusal(() => minorToProviderNumber(-(MAXB + 1n)))).toBe('unsafe_magnitude');
    expect(refusal(() => minorToProviderNumber(MAXB))).toBeNull();
  });

  it('a non-numeric string', () => {
    for (const s of ['', ' ', 'abc', '12.50', '1e3', '0x10', '+5', ' 12', '12 ', '1_000', '--1', '₹100', 'NaN', 'Infinity']) {
      expect(refusal(() => minorToProviderNumber(s))).toBe('not_numeric');
    }
  });

  it('anything that is not a bigint, string or number', () => {
    for (const v of [null, undefined, {}, [], true]) expect(refusal(() => minorToProviderNumber(v as any))).toBe('not_numeric');
  });

  it('the refusal does not echo the amount (it may be a customer\'s)', () => {
    try { minorToProviderNumber('9007199254740993'); } catch (e) {
      expect((e as Error).message).not.toContain('9007199254740993');
      expect(JSON.stringify((e as MinorUnitsUnsafeError).details)).not.toContain('9007199254740993');
    }
  });
});
