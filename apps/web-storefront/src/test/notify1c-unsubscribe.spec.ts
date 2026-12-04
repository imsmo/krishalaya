// apps/web-storefront/src/test/notify1c-unsubscribe.spec.ts · PC-56 NOTIFY-1c · the one-click unsubscribe landing page's helpers (D-11) and
// the locked rows' wording (D-10): "always on — about your own money / orders / account", and NO toggle on a locked row.
import { readFileSync } from 'fs';
import { join } from 'path';
import { readToken, unsubscribeFailureOf, unsubscribeHref, readOneOf, UNSUBSCRIBE_DONE } from '../features/notify1c/unsubscribe';
import { lockReasonKey, matrixView } from '../features/store4c/preferences';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

const TOK = 'eyJ2IjoxLCJ1IjoiYSJ9.' + 'A'.repeat(43);

describe('NOTIFY-1c · unsubscribe helpers', () => {
  it('accepts only the token shape (payload.mac, base64url, bounded)', () => {
    expect(readToken(TOK)).toBe(TOK);
    expect(readToken([TOK, 'x'])).toBe(TOK);
    for (const bad of [undefined, '', 'nodot', `${TOK}<script>`, 'a.b', `${'A'.repeat(600)}.${'B'.repeat(43)}`]) expect(readToken(bad as never)).toBeNull();
  });
  it('maps the API refusal: 410 → expired, 400 / code → invalid, else server', () => {
    expect(unsubscribeFailureOf({ status: 410, code: 'UNSUBSCRIBE_TOKEN_REFUSED' })).toBe('expired');
    expect(unsubscribeFailureOf({ status: 400 })).toBe('invalid');
    expect(unsubscribeFailureOf({ code: 'UNSUBSCRIBE_TOKEN_REFUSED' })).toBe('invalid');
    expect(unsubscribeFailureOf(new Error('net'))).toBe('server');
  });
  it('hrefs and the done whitelist', () => {
    expect(unsubscribeHref(TOK, { done: 'unsubscribed' })).toBe(`/unsubscribe?t=${TOK}&done=unsubscribed`);
    expect(unsubscribeHref(null, { failure: 'invalid' })).toBe('/unsubscribe?failure=invalid');
    expect(readOneOf('unsubscribed', UNSUBSCRIBE_DONE)).toBe('unsubscribed');
    expect(readOneOf('deleted', UNSUBSCRIBE_DONE)).toBeNull();
  });
  it('every page key exists in en / hi / gu / ar', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith('notify1c.'));
    expect(keys.length).toBe(14);
    for (const d of [hi, gu, ar] as Array<Record<string, string>>) for (const k of keys) expect([k, typeof d[k]]).toEqual([k, 'string']);
  });
});

describe('NOTIFY-1c · locked rows (D-10)', () => {
  it('the wording names the reason; an older server (no class) keeps "Always on"', () => {
    expect(lockReasonKey('money')).toBe('notify1c.prefs.alwaysOn.money');
    expect(lockReasonKey('own_order')).toBe('notify1c.prefs.alwaysOn.order');
    expect(lockReasonKey('security')).toBe('notify1c.prefs.alwaysOn.security');
    expect(lockReasonKey(null)).toBe('store4c.prefs.alwaysOn');
    expect((en as Record<string, string>)['notify1c.prefs.alwaysOn.money']).toMatch(/always on.*own money/i);
  });
  it('the view carries the class for a locked event only', () => {
    const cell = (channel: string) => ({ channel, sentOn: true, enabled: true, explicit: null });
    const v = matrixView({ tiers: [{ tier: 'critical', events: [
      { code: 'payment.success', defaultName: 'Payment', priority: 'critical', locked: true, lockClass: 'money', cells: [cell('push')] },
      { code: 'order.packed', defaultName: 'Packed', priority: 'critical', locked: false, lockClass: 'money', cells: [cell('push')] },
    ] }] } as never);
    expect(v.tiers[0].events.map((e) => e.lockClass)).toEqual(['money', null]);
  });
  it('the screen renders NO checkbox on a locked row', () => {
    const src = readFileSync(join(__dirname, '../components/account/PreferencesScreen.tsx'), 'utf8');
    expect(src).toMatch(/e\.locked\s*\n?\s*\?\s*e\.cells\.map\(\(c\) => <span/);
    expect(src).not.toMatch(/disabled=\{e\.locked\}/);
  });
});
