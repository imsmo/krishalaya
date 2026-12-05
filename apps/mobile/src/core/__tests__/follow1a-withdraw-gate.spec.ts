// apps/mobile/src/core/__tests__/follow1a-withdraw-gate.spec.ts · PC-56 FOLLOW-1a · the ₹1 gate on a member's own withdrawal.
// The API refuses POST /v1/payouts to an account that has not passed its ₹1 check BY NAME — `BANK_ACCOUNT_NOT_VERIFIED`, 409 —
// before the wallet is debited. Classified by status alone that 409 read as "Amount is more than your available balance" on all
// three withdraw screens: false, and it sends the member to the wrong fix. The code is now read first, on every screen.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withdrawErrorKind, withdrawErrorKey } from '../../features/wallet/txn';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import gu from '../i18n/locales/gu.json';

describe('FOLLOW-1a · withdrawErrorKind reads the server\'s code before its status', () => {
  it('BANK_ACCOUNT_NOT_VERIFIED (409) is its own kind — never "exceeds"', () => {
    expect(withdrawErrorKind(409, 'BANK_ACCOUNT_NOT_VERIFIED')).toBe('bank_unverified');
    expect(withdrawErrorKey('bank_unverified')).toBe('withdraw.bankNotVerified');
  });
  it('every other status keeps its meaning (with or without a code)', () => {
    expect(withdrawErrorKind(409, 'WALLET_INSUFFICIENT_BALANCE')).toBe('exceeds');
    expect(withdrawErrorKind(403, 'ROLE_KYC_REQUIRED')).toBe('kyc');
    expect(withdrawErrorKind(500, null)).toBe('failed');
    expect(withdrawErrorKey('kyc')).toBe('withdraw.notAllowed');
    expect(withdrawErrorKey('exceeds')).toBe('withdraw.exceeds');
    expect(withdrawErrorKey('failed')).toBe('withdraw.failed');
  });
});

describe('FOLLOW-1a · the sentence exists in every launch language and every withdraw screen uses the classifier', () => {
  it.each([['en', en], ['hi', hi], ['gu', gu]] as const)('%s', (_l, dict) => {
    const v = (dict as Record<string, string>)['withdraw.bankNotVerified'];
    expect(typeof v).toBe('string');
    expect(v).toContain('₹1');
  });
  it('the English sentence says the account has not passed its ₹1 check and that no money was taken', () => {
    expect((en as Record<string, string>)['withdraw.bankNotVerified']).toContain('has not passed its ₹1 check yet');
    expect((en as Record<string, string>)['withdraw.bankNotVerified']).toContain('No money was taken');
  });
  it.each(['(farmer)/wallet/withdraw.tsx', '(worker)/withdraw.tsx', '(ambassador)/withdraw.tsx'])('%s passes the server code to withdrawErrorKind', (f) => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app', f), 'utf8');
    expect(src).toMatch(/withdrawErrorKind\(e instanceof SdkError \? e\.status : undefined, e instanceof SdkError \? e\.code : undefined\)/);
    expect(src).toContain('withdrawErrorKey(');
    expect(src).not.toMatch(/e\.status === 409 \|\| e\.status === 422\) \? t\('withdraw\.exceeds'\)/);
  });
});
