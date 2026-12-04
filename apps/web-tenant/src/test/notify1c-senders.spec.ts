// apps/web-tenant/src/test/notify1c-senders.spec.ts · PC-56 NOTIFY-1c · "Your own sender" (founder D-12) helpers and the locked rows'
// wording (D-10) on the console's preferences page.
import { readFileSync } from 'fs';
import { join } from 'path';
import { readOneOf, refusalKey, senderFailureOf, senderKeyFor, statusKey, SENDER_FAILURES, SENDER_REFUSALS } from '../features/settings/senders';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

describe('NOTIFY-1c · senders helpers', () => {
  it('maps the API: 404 → off (the flag), 422 → refused with its codes, 409 → unavailable, else server', () => {
    expect(senderFailureOf({ status: 404, code: 'FEATURE_DISABLED' })).toEqual({ failure: 'off', codes: [] });
    expect(senderFailureOf({ status: 422, code: 'SENDER_FORM_REFUSED', details: { refusals: [{ code: 'DOMAIN_INVALID' }, { code: '<x>' }] } })).toEqual({ failure: 'refused', codes: ['DOMAIN_INVALID'] });
    expect(senderFailureOf({ status: 409, code: 'SENDER_ACT_REFUSED' }).failure).toBe('unavailable');
    expect(senderFailureOf(new Error('net')).failure).toBe('server');
  });
  it('the register key is stable for the same typed sender and differs otherwise', () => {
    const a = senderKeyFor({ channel: 'email', displayName: 'Coop', fromDomain: 'Coop.Example.invalid' });
    expect(a).toBe(senderKeyFor({ channel: 'email', displayName: 'Coop ', fromDomain: 'coop.example.invalid' }));
    expect(a).not.toBe(senderKeyFor({ channel: 'email', displayName: 'Coop', fromDomain: 'other.example.invalid' }));
    expect(a).toMatch(/^tenant-sender:[0-9a-z]+$/);
  });
  it('keys never come from the URL unchecked', () => {
    expect(statusKey('verified')).toBe('senders.status.verified');
    expect(statusKey('<script>')).toBe('senders.status.pending');
    expect(refusalKey('NOPE')).toBe('senders.refusal.other');
    expect(readOneOf('off', SENDER_FAILURES)).toBe('off');
    expect(readOneOf('x', SENDER_FAILURES)).toBeNull();
  });
  it('every key the page can print exists in en / hi / gu / ar', () => {
    const keys = [...Object.keys(en).filter((k) => k.startsWith('senders.') || k.startsWith('notify1c.')),
      ...SENDER_REFUSALS.map(refusalKey), ...SENDER_FAILURES.map((f) => `senders.failure.${f}`)];
    for (const d of [en, hi, gu, ar] as Array<Record<string, string>>) for (const k of keys) expect([k, typeof d[k]]).toEqual([k, 'string']);
  });
  it('the preferences page names the lock class and shows no toggle on a locked cell', () => {
    const src = readFileSync(join(__dirname, '../app/notifications/preferences/page.tsx'), 'utf8');
    expect(src).toMatch(/notify1c\.prefs\.alwaysOn\.money/);
    expect(src).toMatch(/s === 'on' \|\| s === 'off'/);   // only switchable cells render a checkbox
  });
});
