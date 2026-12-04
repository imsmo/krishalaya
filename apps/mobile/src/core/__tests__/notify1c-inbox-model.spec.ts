// src/core/__tests__/notify1c-inbox-model.spec.ts · PC-56 NOTIFY-1c (founder D-13 / D-10) · the app inbox's pure rules and the locked rows.
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import { badgeText, inboxTarget, routeExists, INBOX_ROLE_GROUPS } from '../../features/notifications/inbox-model';
import { KNOWN_ROUTES } from '../../features/notifications/known-routes';
import { lockedRows, lockReasonKey, switchablePrefs } from '../../features/notifications/notif-prefs';

const APP = resolve(__dirname, '../../app');
function fsRoutes(): string[] {
  const out = new Set<string>();
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { if (f !== '__tests__') walk(p); continue; }
      if (!f.endsWith('.tsx') || f.startsWith('_layout') || f.startsWith('+')) continue;
      let rel = relative(APP, p).slice(0, -4).split('\\').join('/');
      if (rel === 'index') rel = ''; else if (rel.endsWith('/index')) rel = rel.slice(0, -6);
      out.add(`/${rel}`);
    }
  };
  walk(APP);
  return [...out].sort();
}

describe('NOTIFY-1c · the inbox badge is the server count', () => {
  it('none at 0 / unknown, the number up to 99, then 99+', () => {
    expect(badgeText(0)).toBeUndefined();
    expect(badgeText(null)).toBeUndefined();
    expect(badgeText(NaN)).toBeUndefined();
    expect(badgeText(7)).toBe('7');
    expect(badgeText(99)).toBe('99');
    expect(badgeText(100)).toBe('99+');
  });
});

describe('NOTIFY-1c · deep links only to routes that exist', () => {
  it('KNOWN_ROUTES is exactly src/app (regenerate with scripts/gen-known-routes.mjs)', () => {
    expect([...KNOWN_ROUTES]).toEqual(fsRoutes());
  });
  it('an existing route (with or without its group, with a query) is followed', () => {
    expect(routeExists('/(farmer)/orders/abc-123')).toBe(true);
    expect(routeExists('/orders/abc-123?from=push')).toBe(true);
    expect(inboxTarget({ id: 'n1', payload: { deepLink: '/(buyer)/orders' } })).toBe('/(buyer)/orders');
  });
  it('anything else opens the notice detail: unknown path, external URL, protocol-relative, traversal', () => {
    for (const link of ['/no/such/screen', 'https://example.invalid/x', '//example.invalid/x', '/(farmer)/../admin', 'javascript:alert(1)']) {
      expect([link, inboxTarget({ id: 'n 1', payload: { deepLink: link } })]).toEqual([link, '/(system)/notice/n%201']);
    }
    expect(inboxTarget({ id: 'n2', payload: {} })).toBe('/(system)/notice/n2');
    expect(routeExists('/(system)/notice/n2')).toBe(true);
  });
  it('every role group with a tab bar has its inbox route and declares the tab', () => {
    for (const g of INBOX_ROLE_GROUPS) {
      expect([g, KNOWN_ROUTES.includes(`/(${g})/inbox`)]).toEqual([g, true]);
      const layout = readFileSync(join(APP, `(${g})/_layout.tsx`), 'utf8');
      expect([g, /<Tabs\.Screen name="inbox" options=\{inboxTab\} \/>/.test(layout) && /const inboxTab = useInboxTab\(\)/.test(layout)]).toEqual([g, true]);
    }
  });
});

describe('NOTIFY-1c · locked rows (D-10)', () => {
  const cell = (channel: string, sentOn = true) => ({ channel, sentOn, enabled: true, explicit: false });
  const m = { tiers: [{ tier: 'critical', events: [
    { code: 'payment.success', defaultName: 'Payment', priority: 'critical', locked: true, lockClass: 'money', cells: [cell('push'), cell('email', false)] },
    { code: 'auth.otp', defaultName: 'OTP', priority: 'critical', locked: true, lockClass: 'security', cells: [cell('sms')] },
    { code: 'order.delivered', defaultName: 'Delivered', priority: 'important', locked: true, lockClass: 'own_order', cells: [cell('push')] },
    { code: 'old.locked', defaultName: '', priority: 'critical', locked: true, cells: [] },
    { code: 'bid.outbid', defaultName: 'Outbid', priority: 'important', locked: false, cells: [cell('push')] },
  ] }] } as never;
  it('lists locked events with their reason and channels; an older server reads "other"', () => {
    const rows = lockedRows(m);
    expect(rows.map((r) => [r.eventCode, r.reason, r.channels])).toEqual([
      ['payment.success', 'money', ['push']], ['auth.otp', 'security', ['sms']], ['order.delivered', 'own_order', ['push']], ['old.locked', 'other', []],
    ]);
    expect(rows.map((r) => lockReasonKey(r.reason))).toEqual(['notifPrefs.alwaysOn.money', 'notifPrefs.alwaysOn.security', 'notifPrefs.alwaysOn.order', 'notifPrefs.alwaysOn.other']);
    expect(lockedRows(null)).toEqual([]);
  });
  it('a locked event never gets a toggle', () => {
    const prefs = [{ eventCode: 'payment.success', channel: 'push', isEnabled: true }, { eventCode: 'bid.outbid', channel: 'push', isEnabled: false }];
    expect(switchablePrefs(prefs, lockedRows(m))).toEqual([{ eventCode: 'bid.outbid', channel: 'push', isEnabled: false }]);
  });
});
