// mobile · PC-56 FOLLOW-10a (LINT-2 M-1) — the Razorpay amount is refused, never rounded, before the sheet opens.
// Every amount that worked before is sent unchanged (no product change for a valid payment).
jest.mock('react-native-razorpay', () => ({ __esModule: true, default: { open: jest.fn(async () => ({})) } }), { virtual: true });
jest.mock('../config', () => ({ config: { razorpayKeyId: 'key-id-for-tests' } }));

import RazorpayCheckout from 'react-native-razorpay';
import { openCheckout, providerAmount } from '../payments/checkout';

const open = (RazorpayCheckout as unknown as { open: jest.Mock }).open;

describe('FOLLOW-10a · providerAmount', () => {
  it.each([['1', 1], ['4500', 4500], ['9007199254740991', 9007199254740991]])('a whole positive paise string %s is sent as exactly %d', (s, n) => {
    expect(providerAmount(s)).toBe(n);
  });
  it.each(['', '0', '-100', '10.5', '1e3', ' 100', '100 ', '0100', 'abc', '9007199254740992', '99999999999999999999'])(
    'refuses %p with MINOR_UNITS_UNSAFE', (s) => {
      expect(() => providerAmount(s)).toThrow('MINOR_UNITS_UNSAFE');
    });
});

describe('FOLLOW-10a · openCheckout', () => {
  beforeEach(() => open.mockClear());
  it('a valid amount opens the sheet with the same integer as before', async () => {
    await expect(openCheckout({ gatewayOrderId: 'order_x', amountMinor: '25000', description: 'Order payment' })).resolves.toEqual({ ok: true });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toMatchObject({ order_id: 'order_x', amount: 25000, currency: 'INR' });
  });
  it('an unsafe amount never opens the sheet', async () => {
    await expect(openCheckout({ gatewayOrderId: 'order_x', amountMinor: '250.5', description: 'Order payment' })).rejects.toThrow('MINOR_UNITS_UNSAFE');
    expect(open).not.toHaveBeenCalled();
  });
});
