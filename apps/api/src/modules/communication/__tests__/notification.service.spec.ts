// modules/communication/__tests__/notification.service.spec.ts · NotificationService unit tests with fakes.
// Pins: fanout records ONE row per resolved channel; 'inapp' is recorded without an external send; an unknown
// catalog event is skipped (fail-closed, no spam); a gateway failure DEGRADES to a 'failed' row (never throws
// into the relay); opt-out suppresses a channel; mark-read 404s for a non-owner (no IDOR).
import { NotificationService } from '../services/notification.service';
import { NotificationEvent } from '../domain/notification-event.entity';
import { NotificationTemplate } from '../domain/notification-template.entity';
import { NotificationPreference } from '../domain/notification-preference.entity';
import { NotifChannel } from '../domain/communication.events';

// default channels are sms + inapp: sms exercises the external gateway path; inapp needs no send. (The PUSH
// channel now has its own first-party path (push_devices → PUSH_SENDER), covered by notification-push-dispatch.spec.)
const catalog = (over: Partial<any> = {}) => NotificationEvent.rehydrate({ code: 'order.delivered', defaultName: 'Delivered', priority: 'important', defaultChannels: ['sms', 'inapp'] as NotifChannel[], userCanOptOut: true, batchable: false, ...over });
const template = (channel: NotifChannel) => NotificationTemplate.rehydrate({ id: `tmpl-${channel}`, eventCode: 'order.delivered', channel, languageCode: 'en', tenantId: null, subject: null, body: 'Order {{orderNo}} delivered', providerTemplateRef: null, isActive: true });

function harness(opts: { event?: NotificationEvent | null; prefs?: NotificationPreference[]; gatewayStatus?: 'accepted' | 'failed'; routineFlagOn?: boolean } = {}) {
  const inserted: any[] = [];
  const tx = { query: jest.fn() };
  const uow = { run: jest.fn(async (_t: string, fn: any) => fn(tx)) };
  const outbox = { write: jest.fn() };
  const metrics = { inc: jest.fn(), observe: jest.fn() };
  const gateway = { providerCode: 'fake', dispatch: jest.fn(async () => ({ status: opts.gatewayStatus ?? 'accepted', providerMsgRef: 'pmr-1', costMinor: 12 })) };
  const events = { getByCode: jest.fn(async () => (opts.event === undefined ? catalog() : opts.event)) };
  // PC-56 NOTIFY-1a: + the payload allow-list's read (no declared variables here: ids and structural keys pass)
  const templates = { allowedPayloadNames: jest.fn(async () => new Set<string>()), resolve: jest.fn(async (_t: any, _e: string, channel: NotifChannel) => template(channel)), tenantLanguageOrder: jest.fn(async () => [] as string[]) };
  // [PC-56 TENANT-6d-7] The fan-out now asks ONE question per concern for the whole recipient set, and asks the
  // one it never asked before: what language does this person read? A fake that answers `listForUser` cannot notice
  // that nobody reads a language — which is part of why the defect survived four waves that each promised Gujarati.
  const prefs = {
    listForUser: jest.fn(async () => opts.prefs ?? []),
    mapForUsers: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) =>
      [id, new Map((opts.prefs ?? []).filter((p) => p.toJSON().userId === id).map((p) => [p.channel, p.isEnabled]))]))),
  };
  const quiet = { getForUser: jest.fn(async () => null), mapForUsers: jest.fn(async () => new Map()), tenantContext: jest.fn(async () => ({ zone: null, defaultWindow: null })) };
  const pushSender = { providerCode: 'fake', send: jest.fn(async () => ({ sent: 1, invalidTokens: [] })) };
  const devices = { activeTokensForUser: jest.fn(async () => [{ token: 'tok', platform: 'android' }]), deactivate: jest.fn(async () => 1) };
  const notifications = { insert: jest.fn(async (_tx: any, n: any) => { inserted.push(n); }),
    // PC-56 TENANT-4d-5: the fake gains the address check the real repository now performs. `true` here
    // keeps every pre-existing assertion in this file about WHICH channels are attempted — the contactability
    // question is a separate axis and is covered behaviourally in tenant4d5-billing-notices.spec.ts, including
    // the case where it is false.
    contactableOn: jest.fn(async () => true),
    profilesFor: jest.fn(async (_tx: unknown, ids: readonly string[]) => new Map(ids.map((id) => [id, { languageCode: 'en', hasEmail: true, hasPhone: true }]))),
    getForUserUpdate: jest.fn(async () => null), update: jest.fn(), getByProviderRef: jest.fn() };
  // DEV-07/Q24: default OFF (Golden Law 8) unless a test opts in — preserves every pre-existing assertion in
  // this file untouched (they exercise the pre-DEV-07 multi-channel behavior, exactly as before this batch).
  // PC-56 NOTIFY-1a: the per-channel delivery switches (notify_sms / notify_email) ON here — this spine's subject is the send, not the switch
  const flags = { isEnabled: jest.fn(async (key?: string) => (key === 'notify_sms' || key === 'notify_email' ? true : (opts.routineFlagOn ?? false))) };
  const svc = new NotificationService(uow as any, outbox as any, metrics as any, gateway as any, pushSender as any, devices as any, events as any, templates as any, prefs as any, quiet as any, notifications as any, flags as any);
  return { svc, tx, gateway, pushSender, devices, notifications, inserted, metrics, flags };
}

describe('NotificationService.fanout', () => {
  it('records one row per resolved channel; dispatches non-inapp, skips the gateway for inapp', async () => {
    const h = harness();
    await h.svc.fanout(h.tx as any, { tenantId: 't1', eventCode: 'order.delivered', recipients: ['u1'], payload: { orderNo: 'A1' }, dedupeKey: 'evt-1' });
    expect(h.inserted).toHaveLength(2);                              // sms + inapp
    expect(h.gateway.dispatch).toHaveBeenCalledTimes(1);            // only sms went to the external gateway
    const channels = h.inserted.map((n) => n.toProps().channel).sort();
    expect(channels).toEqual(['inapp', 'sms']);
    expect(h.inserted.every((n) => n.status === 'sent')).toBe(true);
  });
  it('skips an uncatalogued event (fail-closed — no spam)', async () => {
    const h = harness({ event: null });
    await h.svc.fanout(h.tx as any, { tenantId: 't1', eventCode: 'nope', recipients: ['u1'], payload: {}, dedupeKey: 'e' });
    expect(h.inserted).toHaveLength(0);
    expect(h.gateway.dispatch).not.toHaveBeenCalled();
  });
  it('DEGRADES on gateway failure: the sms row is recorded failed, no throw', async () => {
    const h = harness({ gatewayStatus: 'failed' });
    await h.svc.fanout(h.tx as any, { tenantId: 't1', eventCode: 'order.delivered', recipients: ['u1'], payload: {}, dedupeKey: 'evt-2' });
    const push = h.inserted.find((n) => n.toProps().channel === 'sms');
    expect(push.status).toBe('failed');
    const inapp = h.inserted.find((n) => n.toProps().channel === 'inapp');
    expect(inapp.status).toBe('sent');                              // inapp unaffected
  });
  it('honors an opt-out: a disabled channel is never SENT — and (PC-56 TENANT-8b, F-4) is RECORDED as suppressed', async () => {
    const h = harness({ prefs: [NotificationPreference.rehydrate({ userId: 'u1', eventCode: 'order.delivered', channel: 'sms', isEnabled: false })] });
    await h.svc.fanout(h.tx as any, { tenantId: 't1', eventCode: 'order.delivered', recipients: ['u1'], payload: {}, dedupeKey: 'evt-3' });
    expect(h.inserted.filter((n) => n.status !== 'suppressed').map((n) => n.toProps().channel)).toEqual(['inapp']);
    expect(h.gateway.dispatch).not.toHaveBeenCalled();
    const sms = h.inserted.find((n) => n.toProps().channel === 'sms');
    expect([sms.status, sms.toProps().suppressedReason, sms.toProps().heldUntil]).toEqual(['suppressed', 'opted_out', null]);
  });
  it('derives a STABLE notification id (idempotent re-delivery → same id → gateway dedup)', async () => {
    const a = harness(); await a.svc.fanout(a.tx as any, { tenantId: 't1', eventCode: 'order.delivered', recipients: ['u1'], payload: {}, dedupeKey: 'evt-X' });
    const b = harness(); await b.svc.fanout(b.tx as any, { tenantId: 't1', eventCode: 'order.delivered', recipients: ['u1'], payload: {}, dedupeKey: 'evt-X' });
    const idsA = a.inserted.map((n) => n.id).sort();
    const idsB = b.inserted.map((n) => n.id).sort();
    expect(idsA).toEqual(idsB);
    expect((a.gateway.dispatch.mock.calls as any[])[0][0].idempotencyKey).toBe(a.inserted.find((n) => n.toProps().channel === 'sms').id);
  });
});

// (mark-read moved to InboxService — PC-56 TENANT-8b; its 404-for-a-non-owner pin lives in tenant8b-inbox.spec.ts.)
