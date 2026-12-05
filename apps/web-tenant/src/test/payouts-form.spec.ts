// apps/web-tenant/src/test/payouts-form.spec.ts · unit tests for the payouts helpers. Money parsing is Law-2
// (float-free) and the destination-add validator sends a well-formed UPI ID only — never a vault reference, never a
// raw account number (KYC-1a E-6) — so its accept/reject behaviour is worth pinning.
import { buildPayoutRequest, buildBankAccount, bankLabel } from '../features/payouts/form';

describe('buildPayoutRequest', () => {
  it('assembles a valid request (amount → minor string)', () => {
    const r = buildPayoutRequest({ amountMajor: '1500.50', bankAccountId: 'ba1' });
    expect(r).toEqual({ ok: true, value: { amountMinor: '150050', bankAccountId: 'ba1', currencyCode: 'INR' } });
  });
  it('rejects missing account / bad amount', () => {
    expect(buildPayoutRequest({ amountMajor: '100', bankAccountId: '' })).toEqual({ ok: false, error: 'account' });
    expect(buildPayoutRequest({ amountMajor: '0', bankAccountId: 'ba1' })).toEqual({ ok: false, error: 'amount' });
    expect(buildPayoutRequest({ amountMajor: 'x', bankAccountId: 'ba1' })).toEqual({ ok: false, error: 'amount' });
  });
});

describe('buildBankAccount', () => {
  // PC-56 KYC-1a (E-6, survey F-9): the console never sends a vault reference — UPI ID only; the server derives the reference
  it('accepts a UPI destination by its UPI ID and sends NO vaultRef', () => {
    const r = buildBankAccount({ upiId: 'farm@okaxis', isPrimary: 'on' } as any);
    expect(r.ok).toBe(true);
    expect(r.ok && r.value).toEqual({ accountKind: 'upi', upiId: 'farm@okaxis', holderName: undefined, isPrimary: true });
    expect(r.ok && 'vaultRef' in r.value).toBe(false);
  });
  it('a vaultRef or bank fields typed into the request are dropped, never forwarded', () => {
    const r = buildBankAccount({ accountKind: 'bank', vaultRef: 'fa_attacker', upiId: 'farm@okaxis', ifsc: 'HDFC0001234', accountLast4: '4321' } as any);
    expect(r.ok && r.value).toEqual({ accountKind: 'upi', upiId: 'farm@okaxis', holderName: undefined, isPrimary: false });
  });
  it('rejects a missing or malformed UPI ID', () => {
    expect(buildBankAccount({ upiId: 'nope' })).toEqual({ ok: false, error: 'upi' });
    expect(buildBankAccount({})).toEqual({ ok: false, error: 'upi' });
  });
});

describe('bankLabel', () => {
  it('masks to last-4 / VPA only', () => {
    expect(bankLabel({ id: '1', accountKind: 'upi', upiId: 'farm@ok', isPrimary: true })).toBe('farm@ok');
    expect(bankLabel({ id: '2', accountKind: 'bank', accountLast4: '4321', ifsc: 'HDFC0001234', isPrimary: false })).toBe('••••4321 · HDFC0001234');
  });
});
