// modules/payments/__tests__/follow4-provider-edges.spec.ts · PC-56 FOLLOW-4 M-1 at the edges themselves.
// Razorpay createOrder / refund and RazorpayX createPayout send the SAME `amount` bytes as before for valid amounts, and a refused amount
// never reaches fetch() or the circuit (resilience.run). listings.index's price_sort is unchanged for every real price.
import { RazorpayGateway } from '../gateway/razorpay.gateway';
import { RazorpayXGateway } from '../gateway/razorpayx.gateway';
import { LISTINGS_INDEX } from '../../../core/search/indices/listings.index';
import { MinorUnitsUnsafeError } from '../../../shared/utils/money';

const MAXB = BigInt(Number.MAX_SAFE_INTEGER);
const VALID = [1n, 100n, 12_345n, 99_999_999n, 2n ** 40n + 7n, MAXB - 1n, MAXB];
const INVALID = [-1n, -100n, MAXB + 1n, 10n ** 20n];

let bodies: string[] = [];
let runs = 0;
const resilience = { run: (_d: string, fn: () => Promise<unknown>) => { runs += 1; return fn(); }, configure: () => {} } as any;
const realFetch = global.fetch;

beforeEach(() => {
  bodies = []; runs = 0;
  global.fetch = jest.fn(async (_url: any, init: any) => {
    bodies.push(String(init.body));
    return { ok: true, status: 200, json: async () => ({ id: 'x_1', status: 'processing' }) } as any;
  }) as any;
});
afterAll(() => { global.fetch = realFetch; });

const rzp = new RazorpayGateway({ keyId: 'rzp_test_x', keySecret: 'ks', webhookSecret: 'whsec' }, resilience);
const rzpx = new RazorpayXGateway({ keyId: 'rzp_test_x', keySecret: 'ks', accountNumber: '0000' }, resilience);

/** The `"amount":<n>` fragment as the pre-FOLLOW-4 code produced it: JSON.stringify of Number(x). */
const legacyAmount = (v: bigint) => `"amount":${JSON.stringify(Number(v))}`;

describe('FOLLOW-4 M-1 · provider bodies are byte-identical for valid amounts', () => {
  it.each(VALID.map((v) => [v]))('createOrder / refund / createPayout send amount %s exactly as Number(x) did', async (v) => {
    await rzp.createOrder({ amountMinor: v, currencyCode: 'INR', receipt: 'r1' });
    await rzp.refund({ gatewayPaymentId: 'pay_1', amountMinor: v, currencyCode: 'INR', receipt: 'r2' });
    await rzpx.createPayout({ amountMinor: v, currencyCode: 'INR', fundAccountRef: 'fa_1', tenantId: 't1', payoutId: 'k1', providerReference: 'k1' } as any);
    expect(bodies).toHaveLength(3);
    for (const b of bodies) {
      expect(b).toContain(legacyAmount(v));
      expect(BigInt(JSON.parse(b).amount)).toBe(v);
    }
    // the whole createOrder body, byte for byte, against the legacy construction
    expect(bodies[0]).toBe(JSON.stringify({ amount: Number(v), currency: 'INR', receipt: 'r1', notes: {} }));
  });
});

describe('FOLLOW-4 M-1 · a refused amount is never sent and never touches the circuit', () => {
  it.each(INVALID.map((v) => [v]))('amount %s → MINOR_UNITS_UNSAFE before fetch / resilience.run', async (v) => {
    await expect(rzp.createOrder({ amountMinor: v, currencyCode: 'INR', receipt: 'r' })).rejects.toBeInstanceOf(MinorUnitsUnsafeError);
    await expect(rzp.refund({ gatewayPaymentId: 'p', amountMinor: v, currencyCode: 'INR', receipt: 'r' })).rejects.toBeInstanceOf(MinorUnitsUnsafeError);
    await expect(rzpx.createPayout({ amountMinor: v, currencyCode: 'INR', fundAccountRef: 'fa', tenantId: 't', payoutId: 'k', providerReference: 'k' } as any)).rejects.toBeInstanceOf(MinorUnitsUnsafeError);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(runs).toBe(0);
  });
});

describe('FOLLOW-4 M-1 · listings price_sort', () => {
  const row = (price_minor: unknown) => ({ id: 'l1', tenant_id: 't1', title: 'x', price_minor, currency_code: 'INR', unit_code: 'kg', quantity_available: '1', organic_claim: 'none', sale_type: 'fixed', seller_user_id: 'u', status: 'published', created_at: new Date(0) });

  it('is Number(price_minor) for every real price (pg hands bigint over as a string)', () => {
    for (const v of VALID) {
      const { doc } = LISTINGS_INDEX.project(row(v.toString()));
      expect(doc.price_sort).toBe(Number(v.toString()));
      expect(doc.price_minor).toBe(v.toString());
    }
  });

  it('refuses a price that could not be an exact long sort key instead of indexing a rounded or 0 key', () => {
    for (const bad of [(MAXB + 1n).toString(), '-5', '12.5', 'abc']) {
      expect(() => LISTINGS_INDEX.project(row(bad))).toThrow(MinorUnitsUnsafeError);
    }
  });
});
