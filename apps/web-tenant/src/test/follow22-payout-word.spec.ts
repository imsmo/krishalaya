// PC-56 FOLLOW-22 N-2 (F21-6) · THE TRUTHFUL WORD ON EVERY WEB-TENANT PAYOUT SURFACE. A loan / co-op payout that failed posted no wallet
// leg, so the api's `displayStatus` is `not_paid`: the screens show "not paid" (en / hi / gu / ar), never "reversed" or "refunded". A
// member's own failed withdrawal keeps `reversed`, its existing word. The three surfaces render `payoutStatusKey`, never the raw status
// (sources pinned with comments stripped).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PAYOUT_STATUS_WORDS, payoutStatusKey } from '../features/payouts/org-console';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

const code = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')
  .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

describe('FOLLOW-22 N-2 · the word a payout\'s status is shown with', () => {
  it('the display word wins over the raw status; a failed loan / co-op payout reads po.status.not_paid', () => {
    expect(payoutStatusKey({ status: 'reversed', displayStatus: 'not_paid' })).toBe('po.status.not_paid');
    expect(payoutStatusKey({ status: 'reversed', displayStatus: 'reversed' })).toBe('po.status.reversed');
    expect(payoutStatusKey({ status: 'success' })).toBe('po.status.success');          // an older server without displayStatus
    expect(payoutStatusKey({ status: 'mystery' })).toBeNull();                          // never an invented key
  });
  it.each([['en', en], ['hi', hi], ['gu', gu], ['ar', ar]] as const)('%s has a word for every status, and "not paid" never says reversed or refunded', (_l, cat) => {
    for (const s of PAYOUT_STATUS_WORDS) expect(typeof cat[`po.status.${s}`]).toBe('string');
    expect(cat['po.status.not_paid']).not.toMatch(/revers|refund|wapas|pachu|معكوس|مسترد/i);
    expect(cat['po.status.not_paid']).not.toBe(cat['po.status.reversed']);
  });
  it('en reads "not paid"', () => { expect(en['po.status.not_paid']).toBe('not paid'); });
  it('the three surfaces render the display word, not the raw status', () => {
    const my = code('app/payouts/my/page.tsx');
    expect(my).toContain('payoutStatusKey(p)');
    expect(my).not.toMatch(/\{p\.status\}<\/span>/);
    const org = code('app/payouts/page.tsx');
    expect(org).toContain('{statusWord(r)}');
    expect(org).not.toMatch(/t\.t\(`po\.status\.\$\{r\.status\}`\)/);
    const desk = code('app/people/[userId]/page.tsx');
    expect(desk).toContain("a.kind === 'payout' && payoutStatusKey(a)");
  });
});
