// modules/communication/__tests__/notify1a-payload-allow-list.spec.ts · PC-56 NOTIFY-1a — the fan-out carries only what a notice may carry
// (F-8) and the per-channel delivery switches are real (F-5): `notify_sms` / `notify_email` OFF ⇒ `suppressed · channel_off`, no dispatch.
import { allowPayload, isReferenceKey, isSecretShapedKey, tokensIn } from '../domain/payload-allow-list';
import { NotificationService } from '../services/notification.service';
import { NotificationEvent } from '../domain/notification-event.entity';
import { NotificationTemplate } from '../domain/notification-template.entity';
import { NotifChannel } from '../domain/communication.events';

describe('NOTIFY-1a · allowPayload (pure)', () => {
  it('keeps declared variables, structural keys and ids; drops the rest and every secret-shaped key', () => {
    const { payload, dropped } = allowPayload(
      { v: 1, orderId: 'o1', recipientUserIds: ['u1'], deepLink: '/orders/o1', title: 'T', body: 'B', amount: '₹10', otp: '123456', resetToken: 'x', phone: '+910000000000', note: 'n' },
      ['amount', 'order.no']);
    expect(payload).toEqual({ v: 1, orderId: 'o1', recipientUserIds: ['u1'], deepLink: '/orders/o1', title: 'T', body: 'B', amount: '₹10' });
    expect(dropped.sort()).toEqual(['note', 'otp', 'phone', 'resetToken']);
  });
  it('a declared variable wins even if secret-shaped (the copy names it on purpose); undeclared secret-shaped ids are still dropped', () => {
    expect(allowPayload({ code: '42', tokenId: 't' }, ['code']).payload).toEqual({ code: '42' });
  });
  it('dotted declarations count by their first segment; tokens are read from bodies', () => {
    expect(allowPayload({ order: { no: 'A1' }, x: 1 }, ['order.no']).payload).toEqual({ order: { no: 'A1' } });
    expect([...tokensIn(['Order {{ order.no }} for {{amount}}', null, '{{name}}'])].sort()).toEqual(['amount', 'name', 'order']);
  });
  it('the key vocabulary', () => {
    expect(isSecretShapedKey('otp')).toBe(true); expect(isSecretShapedKey('pickupOtp')).toBe(true); expect(isSecretShapedKey('pin')).toBe(true);
    expect(isSecretShapedKey('reasonCode')).toBe(false); expect(isSecretShapedKey('spinach')).toBe(false);
    expect(isReferenceKey('orderId')).toBe(true); expect(isReferenceKey('recipientUserIds')).toBe(true); expect(isReferenceKey('id')).toBe(false);
  });
});

function harness(flagsOn: Record<string, boolean>) {
  const inserted: any[] = [];
  const tx = { query: jest.fn() };
  const gateway = { providerCode: 'fake', dispatch: jest.fn(async () => ({ status: 'accepted', providerMsgRef: 'pmr', costMinor: 1 })) };
  const event = NotificationEvent.rehydrate({ code: 'order.delivered', defaultName: 'Delivered', priority: 'important', defaultChannels: ['sms', 'email', 'inapp'] as NotifChannel[], userCanOptOut: true, batchable: false });
  const template = (channel: NotifChannel) => NotificationTemplate.rehydrate({ id: `t-${channel}`, eventCode: 'order.delivered', channel, languageCode: 'en', tenantId: null, subject: null, body: 'Order {{orderNo}} delivered', providerTemplateRef: null, isActive: true });
  const svc = new NotificationService(
    { run: jest.fn(async (_t: string, fn: any) => fn(tx)) } as any, { write: jest.fn() } as any, { inc: jest.fn() } as any, gateway as any,
    { providerCode: 'fake', send: jest.fn() } as any, { activeTokensForUser: jest.fn(async () => []) } as any,
    { getByCode: jest.fn(async () => event) } as any,
    { allowedPayloadNames: jest.fn(async () => new Set(['orderNo'])), resolve: jest.fn(async (_t: any, _e: string, ch: NotifChannel) => template(ch)), tenantLanguageOrder: jest.fn(async () => []) } as any,
    { mapForUsers: jest.fn(async () => new Map()) } as any,
    { mapForUsers: jest.fn(async () => new Map()), tenantContext: jest.fn(async () => ({ zone: null, defaultWindow: null })) } as any,
    { insert: jest.fn(async (_tx: any, n: any) => { inserted.push(n); }), profilesFor: jest.fn(async (_tx: unknown, ids: readonly string[]) => new Map(ids.map((id) => [id, { languageCode: 'en', hasEmail: true, hasPhone: true }]))) } as any,
    { isEnabled: jest.fn(async (k: string) => flagsOn[k] ?? false) } as any,
  );
  return { svc, tx, gateway, inserted };
}
const byChannel = (rows: any[], ch: string) => rows.find((n) => n.toProps().channel === ch);

describe('NOTIFY-1a · the fan-out', () => {
  const input = { tenantId: 't1', eventCode: 'order.delivered', recipients: ['u1'], payload: { v: 1, orderId: 'o1', orderNo: 'A1', otp: '654321', buyerPhone: '+910000000000' }, dedupeKey: 'e1' };

  it('notify_sms and notify_email OFF (the shipped default): sms + email rows are suppressed · channel_off and NOTHING is dispatched; in-app still lands', async () => {
    const h = harness({});
    await h.svc.fanout(h.tx as any, input);
    expect(h.gateway.dispatch).not.toHaveBeenCalled();
    for (const ch of ['sms', 'email']) {
      expect(byChannel(h.inserted, ch).status).toBe('suppressed');
      expect(byChannel(h.inserted, ch).toProps().suppressedReason).toBe('channel_off');
    }
    expect(byChannel(h.inserted, 'inapp').status).toBe('sent');
  });

  it('notify_sms ON, notify_email OFF: only the SMS goes out', async () => {
    const h = harness({ notify_sms: true });
    await h.svc.fanout(h.tx as any, input);
    expect(h.gateway.dispatch).toHaveBeenCalledTimes(1);
    expect((h.gateway.dispatch.mock.calls[0] as any[])[0].channel).toBe('sms');
    expect(byChannel(h.inserted, 'email').toProps().suppressedReason).toBe('channel_off');
  });

  it('the persisted and dispatched payload carries only allowed keys — never the otp or the phone', async () => {
    const h = harness({ notify_sms: true, notify_email: true });
    await h.svc.fanout(h.tx as any, input);
    for (const n of h.inserted) expect(n.toProps().payload).toEqual({ v: 1, orderId: 'o1', orderNo: 'A1' });
    for (const c of h.gateway.dispatch.mock.calls as any[]) {
      expect(c[0].payload).toEqual({ v: 1, orderId: 'o1', orderNo: 'A1' });
      expect(c[0].body).toBe('Order A1 delivered');   // the copy still renders its declared variable
    }
  });
});
