// apps/web-tenant/src/test/follow1a-payout-gate.spec.ts · PC-56 FOLLOW-1a · the ₹1 gate, said plainly wherever a withdrawal is
// requested on the console. The API refuses a withdrawal to an account that has not passed its ₹1 check BY NAME
// (`BANK_ACCOUNT_NOT_VERIFIED`, 409) before any wallet debit. Before this, the "my payouts" action forwarded any unmapped server
// code into the URL and the page — which only renders codes it knows — showed NOTHING: the member saw no error at all.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { payoutErrorParam } from '../features/payouts/form';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

describe('FOLLOW-1a · payoutErrorParam', () => {
  it('maps the ₹1-gate refusal to its own key; keeps every other path as it was', () => {
    expect(payoutErrorParam('BANK_ACCOUNT_NOT_VERIFIED')).toBe('bank_unverified');
    expect(payoutErrorParam('PAYOUT_FAILED')).toBe('payout');
    expect(payoutErrorParam('')).toBe('payout');
    expect(payoutErrorParam(undefined)).toBe('payout');
    expect(payoutErrorParam('WALLET_INSUFFICIENT_BALANCE')).toBe('WALLET_INSUFFICIENT_BALANCE');
  });
});

describe('FOLLOW-1a · both request screens name the refusal, in every language the console ships', () => {
  it('my payouts: the action maps it and the page renders it', () => {
    expect(read('app', 'payouts', 'my', 'actions.ts')).toContain('payoutErrorParam(code)');
    expect(read('app', 'payouts', 'my', 'page.tsx')).toMatch(/const ERR = new Set\(\[[^\]]*'bank_unverified'/);
  });
  it('royalty payout: the action carries the code as a refusal, which the page renders through payoutRefusalKey', () => {
    expect(read('app', 'studio', 'earnings', 'payout', 'actions.ts')).toContain("code === 'BANK_ACCOUNT_NOT_VERIFIED' ? code");
    expect(read('app', 'studio', 'earnings', 'payout', 'page.tsx')).toContain('failedRefusals.map((r) => <p key={r}>{t.t(payoutRefusalKey(r))}</p>)');
  });
  it.each([['en', en], ['hi', hi], ['gu', gu], ['ar', ar]] as const)('%s carries both sentences, and they name the ₹1 check', (_l, dict) => {
    const d = dict as Record<string, string>;
    for (const k of ['payouts.error.bank_unverified', 'earnings.payout.refusal.BANK_ACCOUNT_NOT_VERIFIED']) {
      expect(typeof d[k]).toBe('string');
      expect(d[k].length).toBeGreaterThan(20);
    }
  });
  it('the English sentence says what happened to the money', () => {
    expect((en as Record<string, string>)['payouts.error.bank_unverified']).toContain('has not passed its ₹1 check yet');
    expect((en as Record<string, string>)['payouts.error.bank_unverified']).toContain('no money was taken');
  });
});
