// PC-56 NOTIFY-1b · the transactional senders, the router, the ladder, the boot rules, the receipts' parsers (unit).
import { generateKeyPairSync, createSign } from 'node:crypto';
import { msg91FlowBody, msg91FlowSend, variablesInOrder, toMsg91Mobile } from '../../../core/auth/msg91-flow';
import { Msg91TransactionalSender } from '../gateway/msg91-transactional.sender';
import { SesEmailSender, classifySesError, formatFrom, sesSendInput } from '../gateway/ses-email.sender';
import { ChannelRouter } from '../gateway/channel-router';
import { emailAddressHasher } from '../gateway/gateway.provider';
import { MAX_DISPATCH_ATTEMPTS, RETRY_LADDER_MS, nextRetryAt, isRetriedPriority } from '../domain/delivery-log';
import { notifyBootVerdict } from '../domain/boot-rules';
import { NotificationTemplate } from '../domain/notification-template.entity';
import { Notification } from '../domain/notification.entity';
import { SnsVerifier, canonicalString, isTrustedCertUrl, parseSns, SnsMessage } from '../gateway/sns-signature';
import { flattenDlr, MSG91_FAILED, MSG91_DELIVERED } from '../controllers/v1/provider-receipts.controller';

/** A pass-through resilience: the real policy (timeout / breaker) is core/resilience's own suite; here the classification is the subject. */
const passthrough = { configure: () => undefined, run: (_d: string, fn: () => Promise<unknown>) => fn() } as never;
const json = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
const CFG = { authKey: 'test-auth-key', senderId: 'KRSHLY', baseUrl: 'http://127.0.0.1:1' };
const TEST_PHONE = '+910000000001';   // not a real number

describe('NOTIFY-1b · MSG91 transactional (DLT) request shape', () => {
  it('template id + sender + mobile without "+" + the variables by name — and NO body', () => {
    const b = msg91FlowBody(CFG, { templateId: 'DLT-TPL-1', mobile: TEST_PHONE, variables: [{ name: 'amount', value: '₹500' }, { name: 'last4', value: '4321' }] });
    expect(b).toEqual({ template_id: 'DLT-TPL-1', sender: 'KRSHLY', short_url: '0', recipients: [{ mobiles: '910000000001', amount: '₹500', last4: '4321' }] });
    expect(JSON.stringify(b)).not.toMatch(/"(body|message|text|content)"/);
  });
  it('a variable can never overwrite the recipient', () => {
    const b = msg91FlowBody(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [{ name: 'mobiles', value: '919999999999' }] }) as { recipients: Array<Record<string, string>> };
    expect(b.recipients[0].mobiles).toBe('910000000001');
  });
  it('toMsg91Mobile strips everything but digits', () => { expect(toMsg91Mobile('+91 00000-00001')).toBe('910000000001'); });
  it('5xx / 429 / 408 / network are TRANSIENT (thrown); 4xx and `type: error` are DEFINITIVE', async () => {
    await expect(msg91FlowSend(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [] }, json(503, {}))).rejects.toMatchObject({ retryable: true });
    await expect(msg91FlowSend(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [] }, json(429, {}))).rejects.toMatchObject({ retryable: true });
    await expect(msg91FlowSend(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [] }, (async () => { throw new TypeError('fetch failed'); }) as never)).rejects.toMatchObject({ retryable: true });
    await expect(msg91FlowSend(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [] }, json(400, { type: 'error', message: 'Template not approved' }))).resolves.toEqual({ status: 'rejected', httpStatus: 400, reason: 'provider_rejected' });
    await expect(msg91FlowSend(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [] }, json(200, { type: 'error', message: 'Invalid mobile number' }))).resolves.toEqual({ status: 'rejected', httpStatus: 200, reason: 'invalid_number' });
    await expect(msg91FlowSend(CFG, { templateId: 't', mobile: TEST_PHONE, variables: [] }, json(200, { type: 'success', message: 'req-123' }))).resolves.toEqual({ status: 'accepted', requestId: 'req-123' });
  });
  it('the notice sender: 5xx → failed RETRYABLE; 4xx → failed NOT retryable (never retried); 2xx → accepted with the request id', async () => {
    expect(await new Msg91TransactionalSender(CFG, passthrough, json(500, {})).send({ idempotencyKey: 'k', to: TEST_PHONE, templateRef: 't', variables: [] }))
      .toEqual({ status: 'failed', reason: 'notifier_unavailable', retryable: true });
    expect(await new Msg91TransactionalSender(CFG, passthrough, json(400, { type: 'error', message: 'bad template' })).send({ idempotencyKey: 'k', to: TEST_PHONE, templateRef: 't', variables: [] }))
      .toEqual({ status: 'failed', reason: 'provider_rejected', retryable: false });
    expect(await new Msg91TransactionalSender(CFG, passthrough, json(200, { type: 'success', request_id: 'r-9' })).send({ idempotencyKey: 'k', to: TEST_PHONE, templateRef: 't', variables: [] }))
      .toEqual({ status: 'accepted', providerMsgRef: 'r-9' });
  });
  it('variablesInOrder (the invite words): the slots in order of first appearance, only those with values', () => {
    expect(variablesInOrder('{org} added you as {role}. Code {code}, valid {days} days. {org}', { org: 'Coop', role: 'Clerk', code: '123', days: '7', extra: 'x' }))
      .toEqual([{ name: 'org', value: 'Coop' }, { name: 'role', value: 'Clerk' }, { name: 'code', value: '123' }, { name: 'days', value: '7' }]);
  });
});

describe('NOTIFY-1b · template variables in DLT order (never the body)', () => {
  const t = NotificationTemplate.rehydrate({ id: 't', eventCode: 'payout.credited', channel: 'sms', languageCode: 'gu', tenantId: null, subject: null,
    body: '₹{{amount}} જમા — ખાતું {{last4}}. {{amount}}', providerTemplateRef: 'DLT-1', isActive: true });
  it('by name, in the order the words declare them, once each; a per-language value picks the template language', () => {
    expect(t.variables({ last4: '4321', amount: { en: '500', gu: '૫૦૦' }, unrelated: 'x' })).toEqual([{ name: 'amount', value: '૫૦૦' }, { name: 'last4', value: '4321' }]);
  });
  it('a template with no slot sends no variable (the provider renders the registered words)', () => {
    const plain = NotificationTemplate.rehydrate({ ...t.toJSON(), body: 'Payment received.' } as never);
    expect(plain.variables({ amount: '1' })).toEqual([]);
  });
});

describe('NOTIFY-1b · SES v2 request shape and classification', () => {
  const m = { idempotencyKey: 'n-1', to: 'member@example.invalid', fromName: 'Sabar Dairy via Krishalaya', subject: 'Payment received', body: 'Your payment arrived.', tags: { notification_id: 'n-1' } };
  it('from = "<Tenant> via Krishalaya" <verified address>, the configuration set, UTF-8 text', () => {
    expect(sesSendInput({ fromAddress: 'notify@mail.example.invalid', configurationSet: 'kv-notify' }, m)).toEqual({
      FromEmailAddress: '"Sabar Dairy via Krishalaya" <notify@mail.example.invalid>',
      Destination: { ToAddresses: ['member@example.invalid'] },
      Content: { Simple: { Subject: { Data: 'Payment received', Charset: 'UTF-8' }, Body: { Text: { Data: 'Your payment arrived.', Charset: 'UTF-8' } } } },
      ConfigurationSetName: 'kv-notify',
      EmailTags: [{ Name: 'notification_id', Value: 'n-1' }],
    });
  });
  it('a Gujarati display name is RFC 2047-encoded; header injection is stripped', () => {
    expect(formatFrom('સાબર ડેરી via Krishalaya', 'a@example.invalid')).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <a@example\.invalid>$/);
    expect(formatFrom('Evil\r\nBcc: x@example.invalid', 'a@example.invalid')).not.toMatch(/[\r\n]/);
  });
  it('5xx / 429 / throttling / no status are retryable; a 400 rejection is definitive', () => {
    expect(classifySesError({ $metadata: { httpStatusCode: 503 } })).toMatchObject({ retryable: true });
    expect(classifySesError({ name: 'TooManyRequestsException', $metadata: { httpStatusCode: 400 } })).toMatchObject({ retryable: true });
    expect(classifySesError(new Error('socket hang up'))).toMatchObject({ retryable: true });
    expect(classifySesError({ name: 'MessageRejected', $metadata: { httpStatusCode: 400 } })).toEqual({ status: 'failed', reason: 'provider_rejected', retryable: false });
  });
  it('the sender returns the SES MessageId on success and never throws', async () => {
    const ok = new SesEmailSender({ region: 'ap-south-1', fromAddress: 'n@example.invalid', configurationSet: 'c' }, passthrough, { send: async () => ({ MessageId: 'ses-1' }) } as never);
    expect(await ok.send(m)).toEqual({ status: 'accepted', providerMsgRef: 'ses-1' });
    const bad = new SesEmailSender({ region: 'ap-south-1', fromAddress: 'n@example.invalid', configurationSet: 'c' }, passthrough, { send: async () => { throw Object.assign(new Error('x'), { name: 'MessageRejected', $metadata: { httpStatusCode: 400 } }); } } as never);
    expect(await bad.send(m)).toEqual({ status: 'failed', reason: 'provider_rejected', retryable: false });
    const down = new SesEmailSender({ region: 'ap-south-1', fromAddress: 'n@example.invalid', configurationSet: 'c' }, passthrough, { send: async () => { throw Object.assign(new Error('x'), { $metadata: { httpStatusCode: 500 } }); } } as never);
    expect(await down.send(m)).toEqual({ status: 'failed', reason: 'notifier_unavailable', retryable: true });
  });
});

describe('NOTIFY-1b · the channel router', () => {
  const sms = { providerCode: 'msg91', requiresTemplateRef: true, send: async () => ({ status: 'accepted' as const, providerMsgRef: null }) };
  const email = { providerCode: 'ses', send: async () => ({ status: 'accepted' as const, providerMsgRef: null }) };
  const base = { hashEmail: emailAddressHasher('pepper'), fromNameFormat: '{tenant} via Krishalaya', platformFromName: 'Krishalaya' };
  it('a real sender → deferred (the dispatch job sends it); none → inline in dev/test, UNAVAILABLE in production', () => {
    const r = new ChannelRouter({ ...base, sms, email, legacyInline: false });
    expect(r.routeFor('sms')).toMatchObject({ kind: 'deferred', channel: 'sms' });
    expect(r.routeFor('email')).toMatchObject({ kind: 'deferred', channel: 'email' });
    expect(r.routeFor('whatsapp')).toEqual({ kind: 'unavailable' });
    expect(new ChannelRouter({ ...base, sms: null, email: null, legacyInline: true }).routeFor('email')).toEqual({ kind: 'inline' });
    expect(new ChannelRouter({ ...base, sms: null, email: null, legacyInline: false }).routeFor('sms')).toEqual({ kind: 'unavailable' });
  });
  it('D-2 · the From name; the address hash is normalised and never the address', () => {
    const r = new ChannelRouter({ ...base, sms: null, email: null, legacyInline: true });
    expect(r.fromName('Sabar Dairy')).toBe('Sabar Dairy via Krishalaya');
    expect(r.fromName(null)).toBe('Krishalaya');
    expect(r.hashEmail(' Member@Example.invalid ')).toBe(r.hashEmail('member@example.invalid'));
    expect(r.hashEmail('member@example.invalid')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('NOTIFY-1b · the retry ladder (D-9)', () => {
  const now = new Date('2026-12-05T10:00:00Z');
  it('1 m · 5 m · 30 m · 2 h · 12 h, then final', () => {
    expect(RETRY_LADDER_MS).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 43_200_000]);
    expect(MAX_DISPATCH_ATTEMPTS).toBe(6);
    const at = (n: number) => nextRetryAt({ priority: 'critical', retryable: true, attemptsMade: n, now })?.getTime() ?? null;
    expect([1, 2, 3, 4, 5].map((n) => (at(n)! - now.getTime()))).toEqual(RETRY_LADDER_MS);
    expect(at(6)).toBeNull();
  });
  it('only critical / important, only transient: a 4xx or a routine notice is never retried', () => {
    expect(nextRetryAt({ priority: 'important', retryable: true, attemptsMade: 1, now })).not.toBeNull();
    expect(nextRetryAt({ priority: 'critical', retryable: false, attemptsMade: 1, now })).toBeNull();
    expect(nextRetryAt({ priority: 'informational', retryable: true, attemptsMade: 1, now })).toBeNull();
    expect(nextRetryAt({ priority: 'promotional', retryable: true, attemptsMade: 1, now })).toBeNull();
    expect(isRetriedPriority('informational')).toBe(false);
  });
  it('the entity walks the ladder through the state machine: queued → (attempt) → failed+next → queued → sent', () => {
    const n = Notification.queue({ id: 'n', tenantId: 't', userId: 'u', eventCode: 'payment.success', channel: 'sms', templateId: null, templateVersionId: null, languageCode: 'en', payload: {} });
    n.scheduleDispatch(now);
    expect(n.nextAttemptAt).toEqual(now);
    n.beginAttempt(); expect(n.attempts).toBe(1); expect(n.nextAttemptAt).toBeNull();
    n.retryLater('notifier_unavailable', new Date(now.getTime() + 60_000));
    expect(n.status).toBe('failed'); expect(n.nextAttemptAt?.getTime()).toBe(now.getTime() + 60_000);
    n.beginAttempt(); expect(n.status).toBe('queued'); expect(n.attempts).toBe(2);
    n.markSent('ref', 25); expect(n.status).toBe('sent'); expect(n.nextAttemptAt).toBeNull();
    expect(() => n.scheduleDispatch(now)).toThrow();
  });
});

describe('NOTIFY-1b · boot rules (E-9)', () => {
  const ok = { isProd: true, servingEmailTemplates: 21, servingSmsNoticeTemplates: 28, hasEmailSender: true, hasSmsSender: true, smsPriceSet: true };
  it('production refuses a serving email template with no SES, and a serving SMS notice with no MSG91', () => {
    expect(notifyBootVerdict(ok)).toEqual({ refuse: [], warn: [] });
    expect(notifyBootVerdict({ ...ok, hasEmailSender: false }).refuse).toHaveLength(1);
    expect(notifyBootVerdict({ ...ok, hasSmsSender: false }).refuse).toHaveLength(1);
    expect(notifyBootVerdict({ ...ok, hasEmailSender: false, servingEmailTemplates: 0 }).refuse).toHaveLength(0);
  });
  it('an unset SMS price is loud, not a refusal; outside production nothing is refused', () => {
    expect(notifyBootVerdict({ ...ok, smsPriceSet: false })).toMatchObject({ refuse: [], warn: [expect.stringMatching(/price_unset/)] });
    expect(notifyBootVerdict({ ...ok, isProd: false, hasEmailSender: false, hasSmsSender: false, smsPriceSet: false })).toEqual({ refuse: [], warn: [] });
  });
});

describe('NOTIFY-1b · SNS signature verification', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const TOPIC = 'arn:aws:sns:ap-south-1:000000000000:kv-ses-events';
  const sign = (m: Omit<SnsMessage, 'Signature'>, algo = 'RSA-SHA256') => {
    const s = createSign(algo); s.update(canonicalString(m as SnsMessage)); return { ...m, Signature: s.sign(privateKey, 'base64') } as SnsMessage;
  };
  const base = { Type: 'Notification', MessageId: 'm-1', TopicArn: TOPIC, Message: '{"eventType":"Bounce"}', Timestamp: '2026-12-05T10:00:00.000Z',
    SignatureVersion: '2', SigningCertURL: 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-test.pem' };
  const fetches: string[] = [];
  const v = new SnsVerifier(TOPIC, async (u) => { fetches.push(u); return pem; });
  it('a correctly signed message from the configured topic verifies (v2 SHA256 and v1 SHA1)', async () => {
    expect(await v.verify(sign(base))).toEqual({ ok: true });
    expect(await v.verify(sign({ ...base, SignatureVersion: '1' }, 'RSA-SHA1'))).toEqual({ ok: true });
  });
  it('a tampered message, another topic, a foreign certificate URL, an unknown version are all refused', async () => {
    expect(await v.verify({ ...sign(base), Message: '{"eventType":"Delivery"}' })).toEqual({ ok: false, reason: 'mismatch' });
    expect(await v.verify(sign({ ...base, TopicArn: 'arn:aws:sns:ap-south-1:999:other' }))).toEqual({ ok: false, reason: 'wrong_topic' });
    expect(await v.verify(sign({ ...base, SigningCertURL: 'https://attacker.example.invalid/x.pem' }))).toEqual({ ok: false, reason: 'bad_cert_url' });
    expect(await v.verify(sign({ ...base, SignatureVersion: '3' }))).toEqual({ ok: false, reason: 'bad_version' });
    expect(fetches.every((u) => u.startsWith('https://sns.ap-south-1.amazonaws.com/'))).toBe(true);
  });
  it('no topic configured → refused; the URL rule', async () => {
    expect(await new SnsVerifier(null, async () => pem).verify(sign(base))).toEqual({ ok: false, reason: 'wrong_topic' });
    expect(isTrustedCertUrl('https://sns.us-east-1.amazonaws.com/a.pem')).toBe(true);
    expect(isTrustedCertUrl('http://sns.us-east-1.amazonaws.com/a.pem')).toBe(false);
    expect(isTrustedCertUrl('https://sns.us-east-1.amazonaws.com.evil.example/a.pem')).toBe(false);
    expect(isTrustedCertUrl('https://sns.us-east-1.amazonaws.com:8443/a.pem')).toBe(false);
    expect(parseSns('not json')).toBeNull();
  });
});

describe('NOTIFY-1b · MSG91 DLR parsing', () => {
  it('flattens data[].report[] and classifies status codes', () => {
    expect(flattenDlr({ data: [{ requestId: 'r1', report: [{ status: '1' }, { status: 2 }] }, { nope: true }] }))
      .toEqual([{ requestId: 'r1', status: '1' }, { requestId: 'r1', status: '2' }]);
    expect(flattenDlr(null)).toEqual([]);
    expect(MSG91_DELIVERED.has('1')).toBe(true);
    expect(MSG91_FAILED.has('2')).toBe(true);
    expect(MSG91_FAILED.has('8')).toBe(false);
  });
});
