// PC-56 FOLLOW-23 N-3 (F22-2) · THE ADMIN REALM SAYS "NOT PAID". admin-api sends `displayStatus` beside the raw `status` on W067's batch rows
// (the SAME rule as apps/api's `payoutDisplay`): a failed loan / co-op payout rested at `reversed` but no money ever left, so the row reads
// "not paid"; only a member's own withdrawal reads "reversed (money returned)". The dashboard's payout-counts tile counts the two apart.
// (sources pinned with comments stripped)
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PAYOUT_STATUS_WORDS, payoutStatusKey, payoutStatusTone, payoutWord } from '../features/payouts/payouts';
import { en } from '../i18n/en';

const code = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')
  .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

describe('FOLLOW-23 N-3 · W067 rows and the payout-counts tile', () => {
  it('the display word wins over the raw status; an older server (no displayStatus) falls back to status', () => {
    expect(payoutWord({ status: 'reversed', displayStatus: 'not_paid' })).toBe('not_paid');
    expect(payoutWord({ status: 'reversed', displayStatus: 'reversed' })).toBe('reversed');
    expect(payoutWord({ status: 'success' })).toBe('success');
    expect(payoutStatusKey('not_paid')).toBe('po.payoutStatus.not_paid');
    expect(payoutStatusKey('mystery')).toBeNull();
    expect(payoutStatusTone('not_paid')).toBe('danger');
  });
  it('en has a word for every status; "not paid" never says reversed or refunded; "reversed" says the money came back', () => {
    for (const s of PAYOUT_STATUS_WORDS) expect(typeof (en as Record<string, string>)[`po.payoutStatus.${s}`]).toBe('string');
    expect(en['po.payoutStatus.not_paid']).toBe('not paid');
    expect(en['po.payoutStatus.not_paid']).not.toMatch(/revers|refund/i);
    expect(en['po.payoutStatus.reversed']).toMatch(/money returned/);
  });
  it('the batch page renders the display word through its key, never the raw enum as the label', () => {
    const page = code('app/recon/payouts/[id]/page.tsx');
    expect(page).toContain('payoutStatusTone(payoutWord(p))');
    expect(page).toContain('t.t(payoutStatusKey(payoutWord(p)) as string)');
    expect(page).not.toContain('label={p.status}');
  });
  it('the tile counts "not paid" apart from "reversed (money returned)"', () => {
    expect(en['rp.tile.payoutCounts']).toBe('{ok} succeeded · {failed} failed · {pending} still moving · {reversed} reversed (money returned) · {notPaid} not paid');
    expect(code('app/dashboard/page.tsx')).toContain('notPaid: String(d.headline.payoutSuccess.counts.notPaid ?? 0)');
  });
});
