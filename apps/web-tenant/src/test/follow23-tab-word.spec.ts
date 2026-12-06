// PC-56 FOLLOW-23 N-4 (F22-4) · THE CONSOLE TAB SAYS "NOT PAID / CANCELLED". Since FOLLOW-22 a failed loan / co-op payout in this tab reads
// "not paid" (no money ever left), and a member's own reversed withdrawal shows its own row word; the tab's name no longer says "Reversed"
// in any locale. The tab id (`reversed_cancelled`) and the statuses it holds are unchanged.
import { QUEUE_TABS } from '../features/payouts/org-console';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

describe('FOLLOW-23 N-4 · the reversed / cancelled tab reads "Not paid / cancelled"', () => {
  it.each([
    ['en', en, 'Not paid / cancelled'], ['hi', hi, 'Bhugtaan nahin hua / radd'], ['gu', gu, 'Chukvani nathi thai / radd'], ['ar', ar, 'لم يُدفع / ملغاة'],
  ] as const)('%s', (_l, cat, want) => {
    const c = cat as Record<string, string>;
    expect(c['po.tab.reversed_cancelled']).toBe(want);
    expect(c['po.tab.reversed_cancelled']).not.toMatch(/revers|wapas|pachu|معكوس/i);
    // it starts with the same word the rows use for a failed loan / co-op payout
    expect(c['po.tab.reversed_cancelled'].toLowerCase().startsWith(c['po.status.not_paid'].toLowerCase())).toBe(true);
  });
  it('the tab id is unchanged', () => { expect(QUEUE_TABS).toContain('reversed_cancelled'); });
});
