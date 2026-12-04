// modules/logistics/__tests__/notify1a-delivery-code.spec.ts · PC-56 NOTIFY-1a — unit proof of the delivery-code path:
//   • the sealed copy round-trips under its shipment's AAD and refuses any other (AAD mismatch);
//   • the state machine burns the sealed copy when the shipment leaves the state the code belongs to, and re-issuing replaces both;
//   • MSG91: purpose → template id (F-11), the sign-in template only outside production;
//   • the handler: resolves the BUYER through the orders public service, calls sendOtp with purpose parcel_delivery for the buyer's phone,
//     never logs the code or the phone, records + throws on a provider error, honours notify_sms OFF; the pickup twin texts the SELLER.
import { Logger } from '@nestjs/common';
import { openEnvelope, resolveKek, sealEnvelope } from '../../../core/secrets/secret-envelope';
import { resolveMsg91TemplateId } from '../../../core/auth/sms.msg91';
import { Shipment } from '../domain/shipment.entity';
import { ShipmentService } from '../services/shipment.service';
import { DeliveryCodeSmsHandler, PickupCodeSmsHandler, NOTIFY_SMS_FLAG, ShipmentCodeSendError } from '../events/handlers/shipment-code-sms.handler';
import type { OutboxEvent } from '../../../core/outbox/event-envelope';

const KEK = resolveKek('', false);
const SHIP = '0190d6a0-0000-7000-8000-000000000001';
const OTHER = '0190d6a0-0000-7000-8000-000000000002';
const ORDER = '0190d6a0-0000-7000-8000-0000000000aa';
const BUYER = 'b0000000-0000-4000-8000-000000000001';
const SELLER = 'c0000000-0000-4000-8000-000000000001';
const BUYER_PHONE = '+910000000101';    // fixture numbers: not real
const SELLER_PHONE = '+910000000202';

describe('NOTIFY-1a · the sealed code', () => {
  it('round-trips under its own shipment AAD', () => {
    const t = sealEnvelope(KEK, '482913', ShipmentService.deliveryCodeAad(SHIP));
    expect(t).not.toContain('482913');
    expect(openEnvelope(KEK, t, ShipmentService.deliveryCodeAad(SHIP))).toBe('482913');
  });
  it('refuses another shipment, the other code kind, and another key', () => {
    const t = sealEnvelope(KEK, '482913', ShipmentService.deliveryCodeAad(SHIP));
    expect(() => openEnvelope(KEK, t, ShipmentService.deliveryCodeAad(OTHER))).toThrow();
    expect(() => openEnvelope(KEK, t, ShipmentService.pickupCodeAad(SHIP))).toThrow();
    expect(() => openEnvelope(Buffer.alloc(32, 7), t, ShipmentService.deliveryCodeAad(SHIP))).toThrow(/another key/);
  });
});

describe('NOTIFY-1a · the state machine owns the clear (Law 5)', () => {
  const outForDelivery = () => {
    const s = Shipment.create({ id: SHIP, tenantId: 't', orderId: ORDER });
    s.assign({ riderUserId: 'r' }); s.markPickedUp(null); s.markOutForDelivery('h'.repeat(64), 'sealed-1');
    return s;
  };
  it('dispatch stores hash + sealed copy; delivered burns the sealed copy', () => {
    const s = outForDelivery();
    expect(s.deliveryOtpSealed).toBe('sealed-1');
    s.markDelivered('h'.repeat(64), null);
    expect(s.status).toBe('delivered');
    expect(s.deliveryOtpSealed).toBeNull();
    expect(s.toProps().deliveryOtpSealed).toBeNull();
  });
  it('a failed attempt burns it; re-dispatch replaces BOTH hash and sealed copy', () => {
    const s = outForDelivery();
    s.markFailed('nobody home');
    expect(s.deliveryOtpSealed).toBeNull();
    s.markOutForDelivery('k'.repeat(64), 'sealed-2');
    expect(s.deliveryOtpSealed).toBe('sealed-2');
    expect(s.toProps().deliveryOtpHash).toBe('k'.repeat(64));
    expect(() => s.markDelivered('h'.repeat(64), null)).toThrow();   // the old code no longer verifies
  });
  it('the pickup copy lives only while pickup is scheduled', () => {
    const s = Shipment.create({ id: SHIP, tenantId: 't', orderId: ORDER });
    s.assign({}); s.schedulePickup(new Date(), 60, 'p'.repeat(64), 'sealed-p');
    expect(s.pickupOtpSealed).toBe('sealed-p');
    s.markPickedUp('p'.repeat(64));
    expect(s.pickupOtpSealed).toBeNull();
    expect(s.toProps().pickupOtpHash).toBe('p'.repeat(64));   // the hash stays: it is the proof of possession
  });
});

describe('NOTIFY-1a · MSG91 template per purpose (F-11)', () => {
  const base = { otpTemplateId: 'LOGIN', otpTemplateIdByLocale: { hi: 'LOGIN_HI' }, templateIdByPurpose: { parcel_delivery: 'DELIVERY' } };
  it('a purpose with its own template uses it, whatever the locale', () => {
    expect(resolveMsg91TemplateId({ ...base, allowLoginTemplateFallback: false }, { purpose: 'parcel_delivery', locale: 'hi' })).toBe('DELIVERY');
  });
  it('sign-in purposes use the sign-in template per locale', () => {
    expect(resolveMsg91TemplateId(base, { purpose: 'login', locale: 'hi' })).toBe('LOGIN_HI');
    expect(resolveMsg91TemplateId(base, { purpose: 'change_phone', locale: 'gu' })).toBe('LOGIN');
  });
  it('outside production a purpose without a template falls back to sign-in; in production it is REFUSED by name', () => {
    expect(resolveMsg91TemplateId({ ...base, allowLoginTemplateFallback: true }, { purpose: 'parcel_pickup', locale: 'en' })).toBe('LOGIN');
    expect(() => resolveMsg91TemplateId({ ...base, allowLoginTemplateFallback: false }, { purpose: 'parcel_pickup', locale: 'en' })).toThrow(/parcel_pickup.*MSG91_TEMPLATE_ID_PARCEL_PICKUP/);
  });
});

// ── the handler, against fakes ──
function world(opts: { flagOn?: boolean; status?: string; sealed?: string | null; sendFails?: boolean; alreadySent?: boolean; contact?: boolean } = {}) {
  const code = '731904';
  const sealedDelivery = opts.sealed === undefined ? sealEnvelope(KEK, code, ShipmentService.deliveryCodeAad(SHIP)) : opts.sealed;
  const sealedPickup = sealEnvelope(KEK, code, ShipmentService.pickupCodeAad(SHIP));
  const records: Array<Record<string, unknown>> = [];
  const partiesCalls: string[] = [];
  const tx = { query: jest.fn() } as any;
  const uow = { run: jest.fn(async (_t: string, fn: (tx: any) => unknown) => fn(tx)) } as any;
  const repo = {
    codeSentForEventTx: jest.fn(async () => !!opts.alreadySent),
    getForUpdate: jest.fn(async () => ({ id: SHIP, orderId: ORDER, status: opts.status ?? 'out_for_delivery', deliveryOtpSealed: sealedDelivery, pickupOtpSealed: sealedPickup })),
    recordCodeSendTx: jest.fn(async (_tx: unknown, row: Record<string, unknown>) => { records.push(row); }),
  } as any;
  const orders = { partiesInTx: jest.fn(async (_tx: unknown, _t: string, orderId: string) => { partiesCalls.push(orderId); return { buyerUserId: BUYER, sellerUserId: SELLER }; }) };
  const users = { smsContactInTx: jest.fn(async (_tx: unknown, id: string) => (opts.contact === false ? null : id === BUYER ? { phone: BUYER_PHONE, languageCode: 'gu' } : { phone: SELLER_PHONE, languageCode: 'hi' })) };
  const sms = { send: jest.fn(), sendOtp: jest.fn(async () => { if (opts.sendFails) throw new Error(`msg91 otp send failed (502): gateway down for ${BUYER_PHONE}`); }) } as any;
  const flags = { isEnabled: jest.fn(async (k: string) => (k === NOTIFY_SMS_FLAG ? opts.flagOn !== false : false)) };
  const words = { t: jest.fn((k: string, _l?: string, p?: Record<string, string | number>) => `${k}:${p?.code}`) };
  const metrics = { inc: jest.fn() } as any;
  const args = [uow, repo, orders, users, sms, flags, words, KEK, metrics] as const;
  return { code, records, partiesCalls, repo, orders, users, sms, flags, args };
}
const ev = (type: string): OutboxEvent => ({ id: '42', tenantId: 'tenant-1', aggregateType: 'shipment', aggregateId: SHIP, eventType: type, payload: { v: 2, shipmentId: SHIP, orderId: ORDER } });

describe('NOTIFY-1a · DeliveryCodeSmsHandler', () => {
  let logSpies: jest.SpyInstance[] = [];
  beforeEach(() => {
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
    logSpies.push(jest.spyOn(console, 'log').mockImplementation(() => undefined), jest.spyOn(console, 'error').mockImplementation(() => undefined), jest.spyOn(console, 'warn').mockImplementation(() => undefined));
  });
  afterEach(() => logSpies.forEach((s) => s.mockRestore()));
  const logged = () => JSON.stringify(logSpies.flatMap((s) => s.mock.calls));

  it('resolves the BUYER through the orders public service and texts the buyer the code, purpose parcel_delivery, in their language', async () => {
    const w = world();
    const h = new DeliveryCodeSmsHandler(...w.args);
    expect(h.eventType).toBe('logistics.delivery_otp_issued');
    await h.handle(ev(h.eventType));
    expect(w.partiesCalls).toEqual([ORDER]);
    expect(w.users.smsContactInTx).toHaveBeenCalledWith(expect.anything(), BUYER);
    expect(w.sms.sendOtp).toHaveBeenCalledTimes(1);
    const [phone, ctx, text] = w.sms.sendOtp.mock.calls[0];
    expect(phone).toBe(BUYER_PHONE);
    expect(ctx).toMatchObject({ code: w.code, purpose: 'parcel_delivery', locale: 'gu' });
    expect(text).toBe(`sms.otp_delivery:${w.code}`);
    expect(w.records).toEqual([expect.objectContaining({ outcome: 'sent', reason: null, codeKind: 'delivery', recipientRole: 'buyer', outboxEventId: '42' })]);
    // the record holds neither the code nor the phone
    expect(JSON.stringify(w.records)).not.toContain(w.code);
    expect(JSON.stringify(w.records)).not.toContain(BUYER_PHONE);
    expect(logged()).not.toContain(w.code);
    expect(logged()).not.toContain(BUYER_PHONE);
  });

  it('a provider error is RECORDED and THROWN (the relay quarantines it) — and the error names neither the code nor the phone', async () => {
    const w = world({ sendFails: true });
    const h = new DeliveryCodeSmsHandler(...w.args);
    const err = await h.handle(ev(h.eventType)).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(ShipmentCodeSendError);
    expect(String(err.message)).not.toContain(w.code);
    expect(String(err.message)).not.toContain(BUYER_PHONE);
    expect(w.records).toEqual([expect.objectContaining({ outcome: 'failed', reason: 'provider_error' })]);
    expect(logged()).not.toContain(w.code);
    expect(logged()).not.toContain(BUYER_PHONE);
  });

  it('notify_sms OFF: nothing reaches the port, the attempt is recorded suppressed · channel_off', async () => {
    const w = world({ flagOn: false });
    await new DeliveryCodeSmsHandler(...w.args).handle(ev('logistics.delivery_otp_issued'));
    expect(w.sms.sendOtp).not.toHaveBeenCalled();
    expect(w.sms.send).not.toHaveBeenCalled();
    expect(w.records).toEqual([expect.objectContaining({ outcome: 'suppressed', reason: 'channel_off' })]);
  });

  it('a burnt code (delivered / no sealed copy) and an already-texted event send nothing', async () => {
    for (const o of [{ status: 'delivered' }, { sealed: null }, { alreadySent: true }]) {
      const w = world(o);
      await new DeliveryCodeSmsHandler(...w.args).handle(ev('logistics.delivery_otp_issued'));
      expect(w.sms.sendOtp).not.toHaveBeenCalled();
    }
  });

  it('no textable phone: recorded failed · no_address, not thrown (a retry cannot fix it)', async () => {
    const w = world({ contact: false });
    await new DeliveryCodeSmsHandler(...w.args).handle(ev('logistics.delivery_otp_issued'));
    expect(w.sms.sendOtp).not.toHaveBeenCalled();
    expect(w.records).toEqual([expect.objectContaining({ outcome: 'failed', reason: 'no_address' })]);
  });

  it('a malformed event (no tenant / no shipment id) touches nothing', async () => {
    const w = world();
    await new DeliveryCodeSmsHandler(...w.args).handle({ ...ev('logistics.delivery_otp_issued'), payload: { v: 2 } });
    await new DeliveryCodeSmsHandler(...w.args).handle({ ...ev('logistics.delivery_otp_issued'), tenantId: null });
    expect(w.repo.getForUpdate).not.toHaveBeenCalled();
  });
});

describe('NOTIFY-1a · PickupCodeSmsHandler', () => {
  it('texts the SELLER, purpose parcel_pickup, only while pickup is scheduled', async () => {
    const w = world({ status: 'pickup_scheduled' });
    const h = new PickupCodeSmsHandler(...w.args);
    expect(h.eventType).toBe('logistics.pickup_otp_issued');
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await h.handle(ev(h.eventType));
    const [phone, ctx] = w.sms.sendOtp.mock.calls[0];
    expect(phone).toBe(SELLER_PHONE);
    expect(ctx).toMatchObject({ purpose: 'parcel_pickup', locale: 'hi', code: w.code });
    expect(w.records).toEqual([expect.objectContaining({ outcome: 'sent', codeKind: 'pickup', recipientRole: 'seller' })]);
  });
});
