// modules/communication/__tests__/notify1c-consent-sender.spec.ts · PC-56 NOTIFY-1c · unit tests:
//   D-11 the unsubscribe token (sign / verify / expiry / tamper / constant-time / replay-neutral) and the promo-only headers;
//   D-10 the locked-code refusal (typed 409, its i18n key, its class) and the own_order exception to the security-copy rule;
//   D-12 the sender state machine and the router's rule (verified AND flag on), and the dispatch job's read of it.
import { createHmac } from 'crypto';
import {
  emailLinksFor, listUnsubscribeHeaders, signUnsubscribeToken, verifyUnsubscribeToken, UNSUBSCRIBE_TOKEN_TTL_DAYS,
} from '../domain/unsubscribe-token';
import { sesSendInput } from '../gateway/ses-email.sender';
import { CannotOptOutError, UnsubscribeTokenRefusedError } from '../domain/communication.errors';
import { NotificationEvent } from '../domain/notification-event.entity';
import { isSecurityCopy } from '../domain/template-override';
import {
  assertSenderMove, canMoveSender, IllegalSenderTransition, normaliseLocalPart, normaliseSenderDomain, normaliseSmsHeader, statusFromDkim, useTenantSender,
} from '../domain/tenant-sender.state';
import { reviewSenderForm, senderView } from '../services/tenant-sender.service';
import { PreferenceService } from '../services/preference.service';
import { NotificationService, TENANT_OWN_SENDER_FLAG } from '../services/notification.service';

const SECRET = 'unit-test-unsubscribe-key-0123456789abcdef';
const U = '00000000-0000-4000-8000-0000000000aa';
const T = '00000000-0000-4000-8000-0000000000bb';
const NOW = new Date('2026-12-01T00:00:00Z');

describe('NOTIFY-1c · the unsubscribe token (D-11)', () => {
  it('signs and verifies: the claims round-trip, 90-day expiry', () => {
    const tok = signUnsubscribeToken(SECRET, { userId: U, tenantId: T, now: NOW });
    const v = verifyUnsubscribeToken(SECRET, tok, NOW);
    expect(v).toEqual({ ok: true, claims: { userId: U, tenantId: T, category: 'promotional', expiresAt: new Date(NOW.getTime() + UNSUBSCRIBE_TOKEN_TTL_DAYS * 86_400_000) } });
  });
  it('expired → expired (and a second before expiry still verifies)', () => {
    const tok = signUnsubscribeToken(SECRET, { userId: U, tenantId: T, now: NOW, ttlDays: 1 });
    expect(verifyUnsubscribeToken(SECRET, tok, new Date(NOW.getTime() + 86_399_000)).ok).toBe(true);
    expect(verifyUnsubscribeToken(SECRET, tok, new Date(NOW.getTime() + 86_400_000))).toEqual({ ok: false, reason: 'expired' });
  });
  it('a tampered payload, a tampered MAC, another key, an unsigned token → bad_signature / malformed', () => {
    const tok = signUnsubscribeToken(SECRET, { userId: U, tenantId: T, now: NOW });
    const [payload, mac] = tok.split('.');
    const other = Buffer.from(JSON.stringify({ v: 1, u: '00000000-0000-4000-8000-0000000000cc', t: T, c: 'promotional', e: 9_999_999_999 })).toString('base64url');
    expect(verifyUnsubscribeToken(SECRET, `${other}.${mac}`, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    const flipped = mac.slice(0, -2) + (mac.endsWith('AA') ? 'AB' : 'AA');
    expect(verifyUnsubscribeToken(SECRET, `${payload}.${flipped}`, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyUnsubscribeToken('another-key-0123456789abcdef0123456789', tok, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyUnsubscribeToken(SECRET, payload, NOW)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyUnsubscribeToken(SECRET, `${payload}.`, NOW)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyUnsubscribeToken(SECRET, 42, NOW)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyUnsubscribeToken(SECRET, 'x'.repeat(700), NOW)).toEqual({ ok: false, reason: 'malformed' });
  });
  it('the MAC is domain-separated (a bare HMAC of the payload is refused) and a well-signed but foreign shape is refused', () => {
    const payload = Buffer.from(JSON.stringify({ v: 1, u: U, t: T, c: 'promotional', e: 9_999_999_999 })).toString('base64url');
    const bare = createHmac('sha256', SECRET).update(payload).digest('base64url');
    expect(verifyUnsubscribeToken(SECRET, `${payload}.${bare}`, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    const sign = (o: unknown) => { const p = Buffer.from(JSON.stringify(o)).toString('base64url'); return `${p}.${createHmac('sha256', SECRET).update('kv-unsubscribe.v1.' + p).digest('base64url')}`; };
    expect(verifyUnsubscribeToken(SECRET, sign({ v: 2, u: U, t: T, c: 'promotional', e: 9_999_999_999 }), NOW)).toEqual({ ok: false, reason: 'unsupported' });
    expect(verifyUnsubscribeToken(SECRET, sign({ v: 1, u: U, t: T, c: 'transactional', e: 9_999_999_999 }), NOW)).toEqual({ ok: false, reason: 'unsupported' });
    expect(verifyUnsubscribeToken(SECRET, sign({ v: 1, u: 'not-a-uuid', t: T, c: 'promotional', e: 9_999_999_999 }), NOW)).toEqual({ ok: false, reason: 'malformed' });
  });
  it('no key configured → unconfigured (never "anything goes"); signing refuses too', () => {
    expect(verifyUnsubscribeToken('', 'a.b', NOW)).toEqual({ ok: false, reason: 'unconfigured' });
    expect(() => signUnsubscribeToken('', { userId: U, tenantId: T })).toThrow();
  });
  it('the refusal is typed: 410 when expired, 400 otherwise, with its i18n code', () => {
    const status = (e: unknown) => { const x = e as { status?: number; httpStatus?: number }; return x.httpStatus ?? x.status; };
    expect(status(new UnsubscribeTokenRefusedError('expired'))).toBe(410);
    const bad = new UnsubscribeTokenRefusedError('bad_signature') as unknown as { code: string };
    expect(bad.code).toBe('UNSUBSCRIBE_TOKEN_REFUSED');
    expect(status(bad)).toBe(400);
  });
});

describe('NOTIFY-1c · unsubscribe headers only on promotional email (D-11)', () => {
  const cfg = { secret: SECRET, apiBaseUrl: 'https://api.example.invalid/', webBaseUrl: 'https://shop.example.invalid' };
  it('promotional → the signed link + List-Unsubscribe + List-Unsubscribe-Post=One-Click', () => {
    const l = emailLinksFor('promotional', cfg, { userId: U, tenantId: T, lang: 'gu', now: NOW });
    expect(l.kind).toBe('promotional');
    if (l.kind !== 'promotional') throw new Error('unreachable');
    expect(l.url).toMatch(/^https:\/\/shop\.example\.invalid\/unsubscribe\?t=[A-Za-z0-9_.-]+&lang=gu$/);
    expect(l.headers).toEqual([
      { name: 'List-Unsubscribe', value: expect.stringMatching(/^<https:\/\/api\.example\.invalid\/v1\/notifications\/unsubscribe\?t=[A-Za-z0-9_.-]+>$/) },
      { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
    ]);
    const t = decodeURIComponent(l.url.split('t=')[1].split('&')[0]);
    expect(verifyUnsubscribeToken(SECRET, t, NOW).ok).toBe(true);
  });
  it.each(['critical', 'important', 'informational'])('%s → the manage-notifications link and NO headers', (priority) => {
    expect(emailLinksFor(priority, cfg, { userId: U, tenantId: T, lang: 'en', now: NOW })).toEqual({ kind: 'transactional', footerKey: 'notify.email.footer.manage', url: 'https://shop.example.invalid/account/preferences', headers: [] });
  });
  it('a promotional email with no key or no URL is REFUSED (never sent without a working unsubscribe)', () => {
    expect(emailLinksFor('promotional', { ...cfg, secret: '' }, { userId: U, tenantId: T, lang: 'en' })).toEqual({ kind: 'refused' });
    expect(emailLinksFor('promotional', { ...cfg, apiBaseUrl: '' }, { userId: U, tenantId: T, lang: 'en' })).toEqual({ kind: 'refused' });
    expect(emailLinksFor('important', { ...cfg, webBaseUrl: '' }, { userId: U, tenantId: T, lang: 'en' })).toEqual({ kind: 'transactional_unlinked', headers: [] });
  });
  it('SES carries the headers only when given, CR/LF stripped; the tenant From when given', () => {
    const m = { idempotencyKey: 'n', to: 'member@example.invalid', fromName: 'Coop', subject: 's', body: 'b', tags: {} };
    expect(sesSendInput({ fromAddress: 'notify@mail.example.invalid', configurationSet: 'c' }, m).Content.Simple).not.toHaveProperty('Headers');
    const withH = sesSendInput({ fromAddress: 'notify@mail.example.invalid', configurationSet: 'c' }, { ...m, fromAddress: 'news@coop.example.invalid', headers: [...listUnsubscribeHeaders('https://api.example.invalid/x\r\nBcc: y')] });
    expect(withH.Content.Simple.Headers).toEqual([{ Name: 'List-Unsubscribe', Value: '<https://api.example.invalid/x  Bcc: y>' }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' }]);
    expect(withH.FromEmailAddress).toBe('"Coop" <news@coop.example.invalid>');
  });
});

describe('NOTIFY-1c · locked notices (D-10)', () => {
  const ev = (code: string, userCanOptOut: boolean, lockClass: 'money' | 'security' | 'own_order' | null) =>
    NotificationEvent.rehydrate({ code, defaultName: code, priority: 'important', defaultChannels: ['push'], userCanOptOut, batchable: false, lockClass });
  function prefService(event: NotificationEvent | null) {
    const prefs = { upsertMany: jest.fn(), upsert: jest.fn() };
    const svc = new PreferenceService(
      { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn({ query: jest.fn(async () => ({ rows: [] })) })) } as never,
      { write: jest.fn() } as never, { getByCode: jest.fn(async () => event) } as never, prefs as never, {} as never,
      { write: jest.fn() } as never, { remember: jest.fn((_k: string, _u: string, _e: string, fn: () => unknown) => fn()) } as never, {} as never,
      { isEnabled: jest.fn(async () => true) } as never,
    );
    return { svc, prefs };
  }
  it('opting out of a locked code is a typed 409 with the i18n key and the lock class — nothing is written', async () => {
    const { svc, prefs } = prefService(ev('payout.credited', false, 'money'));
    const err = await svc.setPreferences(T, U, [{ eventCode: 'payout.credited', channel: 'push', isEnabled: false }]).catch((e) => e);
    expect(err).toBeInstanceOf(CannotOptOutError);
    expect(err.code).toBe('NOTIFICATION_CANNOT_OPT_OUT');
    expect(err.details).toEqual({ eventCode: 'payout.credited', lockClass: 'money', i18nKey: 'error.NOTIFICATION_CANNOT_OPT_OUT' });
    expect(prefs.upsertMany).not.toHaveBeenCalled();
    expect(prefs.upsert).not.toHaveBeenCalled();
  });
  it('the event entity carries its class', () => {
    expect(ev('auth.otp', false, 'security').lockClass).toBe('security');
    expect(ev('bid.outbid', true, null).lockClass ?? null).toBeNull();
  });
  it('an own_order lock does NOT make the wording platform-only; money / security / critical still do', () => {
    expect(isSecurityCopy({ priority: 'important', userCanOptOut: false, lockClass: 'own_order' })).toBe(false);
    expect(isSecurityCopy({ priority: 'important', userCanOptOut: false, lockClass: 'money' })).toBe(true);
    expect(isSecurityCopy({ priority: 'important', userCanOptOut: false, lockClass: null })).toBe(true);
    expect(isSecurityCopy({ priority: 'critical', userCanOptOut: true, lockClass: null })).toBe(true);
    expect(isSecurityCopy({ priority: 'important', userCanOptOut: true, lockClass: null })).toBe(false);
  });
});

describe('NOTIFY-1c · the sender state machine (D-12)', () => {
  it('provider moves for email; operator moves for both; SMS has no provider move; disabled is final', () => {
    expect(canMoveSender('email', 'pending', 'verified', 'provider')).toBe(true);
    expect(canMoveSender('email', 'pending', 'failed', 'provider')).toBe(true);
    expect(canMoveSender('email', 'failed', 'pending', 'provider')).toBe(true);
    expect(canMoveSender('email', 'verified', 'failed', 'provider')).toBe(true);
    expect(canMoveSender('sms', 'pending', 'verified', 'provider')).toBe(false);
    expect(canMoveSender('sms', 'pending', 'verified', 'operator')).toBe(true);
    expect(canMoveSender('email', 'verified', 'disabled', 'operator')).toBe(true);
    expect(canMoveSender('email', 'verified', 'disabled', 'provider')).toBe(false);
    for (const to of ['pending', 'verified', 'failed'] as const) for (const a of ['provider', 'operator'] as const) expect(canMoveSender('email', 'disabled', to, a)).toBe(false);
    expect(() => assertSenderMove('sms', 'disabled', 'verified', 'operator')).toThrow(IllegalSenderTransition);
  });
  it('the DKIM status maps to a status', () => {
    expect(statusFromDkim('SUCCESS', true)).toBe('verified');
    expect(statusFromDkim('SUCCESS', false)).toBeNull();
    expect(statusFromDkim('FAILED', null)).toBe('failed');
    expect(statusFromDkim('PENDING', null)).toBe('pending');
    expect(statusFromDkim('TEMPORARY_FAILURE', null)).toBe('pending');
    expect(statusFromDkim(undefined, null)).toBeNull();
  });
  it('THE ROUTER RULE: the tenant sender only when verified AND the flag is on', () => {
    expect(useTenantSender({ status: 'verified' }, true)).toBe(true);
    expect(useTenantSender({ status: 'verified' }, false)).toBe(false);
    for (const s of ['pending', 'failed', 'disabled'] as const) expect(useTenantSender({ status: s }, true)).toBe(false);
    expect(useTenantSender(null, true)).toBe(false);
  });
  it('the form: domains, headers and local parts are normalised or refused', () => {
    expect(normaliseSenderDomain('Mail.Coop.Example.Invalid.')).toBe('mail.coop.example.invalid');
    for (const bad of ['coop', 'http://coop.example.invalid', 'a@coop.example.invalid', '*.coop.example.invalid', '']) expect(normaliseSenderDomain(bad)).toBeNull();
    expect(normaliseSmsHeader(' kvcoop ')).toBe('KVCOOP');
    expect(normaliseSmsHeader('KV1234')).toBeNull();
    expect(normaliseLocalPart(undefined)).toBe('notify');
    expect(normaliseLocalPart('bad local')).toBeNull();
    expect(reviewSenderForm({ channel: 'email', displayName: 'Coop', fromDomain: 'coop.example.invalid', smsHeader: 'ABCDEF' }).refusals).toEqual([{ field: 'smsHeader', code: 'NOT_FOR_CHANNEL' }]);
    expect(reviewSenderForm({ channel: 'sms', displayName: 'C', smsHeader: 'AB' }).refusals.map((r) => r.code)).toEqual(['DISPLAY_NAME_LENGTH', 'HEADER_INVALID']);
  });
  it('the view gives the DKIM CNAMEs and the From; never the creator', () => {
    const v = senderView({ id: 's', tenantId: T, channel: 'email', fromDomain: 'coop.example.invalid', fromLocalPart: 'notify', smsHeader: null, displayName: 'Coop', status: 'pending',
      providerIdentityStatus: null, dkimStatus: 'PENDING', dkimTokens: ['tok1'], lastCheckedAt: null, failureReason: null, verifiedAt: null, createdBy: U,
      createdAt: NOW, updatedAt: NOW, disabledAt: null, disabledReason: null });
    expect(v.dnsRecords).toEqual([{ type: 'CNAME', name: 'tok1._domainkey.coop.example.invalid', value: 'tok1.dkim.amazonses.com' }]);
    expect(v.fromAddress).toBe('notify@coop.example.invalid');
    expect(v).not.toHaveProperty('createdBy');
  });
});

describe('NOTIFY-1c · the dispatch job reads the tenant sender only behind the flag (D-12)', () => {
  function svc(flagOn: boolean, row: unknown) {
    const flags = { isEnabled: jest.fn(async (k: string) => k === TENANT_OWN_SENDER_FLAG && flagOn) };
    const senders = { verifiedFor: jest.fn(async () => row) };
    const metrics = { inc: jest.fn(), observe: jest.fn(), gauge: jest.fn() };
    const s = new NotificationService({} as never, {} as never, metrics as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      flags as never, undefined, undefined, undefined, undefined, undefined, undefined, senders as never, undefined);
    return { s: s as unknown as { tenantSenderFor: (tx: unknown, t: string, c: 'email' | 'sms') => Promise<unknown> }, senders, flags };
  }
  const verifiedEmail = { channel: 'email', status: 'verified', fromDomain: 'coop.example.invalid', fromLocalPart: 'notify', displayName: 'Coop "Dairy"\r\n', smsHeader: null };
  it('flag OFF → the platform sender, and the table is not even read', async () => {
    const h = svc(false, verifiedEmail);
    expect(await h.s.tenantSenderFor({}, T, 'email')).toBeNull();
    expect(h.senders.verifiedFor).not.toHaveBeenCalled();
  });
  it('flag ON + verified → the tenant From (display name sanitised); flag ON + not verified → platform', async () => {
    expect(await svc(true, verifiedEmail).s.tenantSenderFor({}, T, 'email')).toEqual({ fromAddress: 'notify@coop.example.invalid', displayName: 'Coop  Dairy', smsHeader: null });
    expect(await svc(true, { ...verifiedEmail, status: 'pending' }).s.tenantSenderFor({}, T, 'email')).toBeNull();
    expect(await svc(true, null).s.tenantSenderFor({}, T, 'email')).toBeNull();
    expect(await svc(true, { channel: 'sms', status: 'verified', smsHeader: 'KVCOOP', displayName: 'Coop', fromDomain: null, fromLocalPart: null }).s.tenantSenderFor({}, T, 'sms'))
      .toEqual({ fromAddress: null, displayName: 'Coop', smsHeader: 'KVCOOP' });
  });
});
