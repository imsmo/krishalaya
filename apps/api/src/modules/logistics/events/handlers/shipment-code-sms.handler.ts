// modules/logistics/events/handlers/shipment-code-sms.handler.ts · PC-56 NOTIFY-1a — THE DELIVERY CODE REACHES THE BUYER.
//
// Consumes `logistics.delivery_otp_issued` (→ the order's BUYER, purpose `parcel_delivery`) and `logistics.pickup_otp_issued` (→ the order's
// SELLER, purpose `parcel_pickup`). Before this wave nothing consumed either event: the code was generated, hashed, written in plaintext
// into the outbox and never sent, so no shipment could be proved delivered (survey_notify1 §1G, F-2).
//
// THE SHAPE (the staff-invite handler's precedent, identity/events/handlers/staff-invited.handler.ts):
//   • the event carries NO code ({v:2, shipmentId, orderId}); the code is read from the shipment's SEALED copy (0251) and opened with the KEK
//     (AAD `delivery_otp:<id>` / `pickup_otp:<id>`) — only while the shipment is still in the state the code belongs to;
//   • the recipient is resolved through the ORDERS module's public service (`OrderService.partiesInTx` — never orders' repository) and
//     their phone + language through IDENTITY's (`UserService.smsContactInTx`);
//   • all table work runs in kv_app's unit of work for the event's tenant (HOTFIX-2: the relay's kv_relay holds nothing on these tables);
//     the provider call happens OUTSIDE any of our transactions;
//   • `notify_sms` OFF (the shipped default, Law 10) ⇒ nothing is sent and the attempt is recorded `suppressed · channel_off` — the buyer
//     still reads the code on their own order page (founder D-4), so the switch never blocks a delivery;
//   • every attempt is a `shipment_code_sends` row — NEVER the code, NEVER the phone;
//   • a provider failure is RECORDED and then THROWN, so the relay quarantines the event (no silent success); the SMS sender is itself
//     resilience-wrapped (core/auth/sms.msg91.ts, Law 12). Idempotent: an event whose code was already texted is not texted twice.
import { Logger } from '@nestjs/common';
import { OutboxEvent, OutboxHandler } from '../../../../core/outbox/event-envelope';
import { TxContext, UnitOfWork } from '../../../../core/database/unit-of-work';
import { SmsSender, OtpPurpose } from '../../../../core/auth/otp.service';
import { openEnvelope } from '../../../../core/secrets/secret-envelope';
import { Metrics } from '../../../../core/observability/metrics';
import { ShipmentEventType } from '../../domain/logistics.events';
import { ShipmentStatus } from '../../domain/shipment.state';
import { ShipmentRepository } from '../../repositories/shipment.repository';
import { ShipmentService } from '../../services/shipment.service';

/** The per-channel SMS delivery kill-switch (0251, OFF by default). */
export const NOTIFY_SMS_FLAG = 'notify_sms';
/** MSG91's `otp_expiry` for a shipment code. The code itself lives until the shipment leaves the state it was issued for (the state machine
 *  burns it); a day is the provider-side ceiling so the SMS never claims a shorter life than the code has on a slow delivery day. */
export const SHIPMENT_CODE_TTL_MIN = 1440;

export interface CodeParties { partiesInTx(tx: TxContext, tenantId: string, orderId: string): Promise<{ buyerUserId: string; sellerUserId: string } | null> }
export interface CodeContacts { smsContactInTx(tx: TxContext, userId: string): Promise<{ phone: string; languageCode: string } | null> }
export interface CodeFlags { isEnabled(key: string, ctx?: { tenantId?: string }): Promise<boolean> }
export interface CodeWords { t(key: string, lang?: string, params?: Record<string, string | number>): string }

interface Spec {
  eventType: string; kind: 'delivery' | 'pickup'; recipientRole: 'buyer' | 'seller'; purpose: OtpPurpose; liveStatus: ShipmentStatus;
  messageKey: string; aad: (shipmentId: string) => string;
}

type Prepared =
  | { kind: 'done' }
  | { kind: 'send'; phone: string; lang: string; sealed: string };

export class ShipmentCodeSendError extends Error {
  constructor(kind: string, shipmentId: string, readonly code: string) {
    // never the phone, never the code — the relay prints this message
    super(`${kind} code SMS not sent for shipment ${shipmentId}: ${code}`);
    this.name = 'ShipmentCodeSendError';
  }
}

export abstract class ShipmentCodeSmsHandler implements OutboxHandler {
  abstract readonly eventType: string;
  protected abstract readonly spec: Spec;
  private readonly log = new Logger('ShipmentCodeSms');
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: ShipmentRepository,
    private readonly orders: CodeParties,
    private readonly users: CodeContacts,
    private readonly sms: SmsSender,
    private readonly flags: CodeFlags,
    private readonly words: CodeWords,
    private readonly kek: Buffer,
    private readonly metrics: Metrics,
  ) {}

  // The relay's transaction (kv_relay) is deliberately NOT used: every read and write runs in kv_app's unit of work (HOTFIX-2).
  async handle(event: OutboxEvent): Promise<void> {
    const sp = this.spec;
    const shipmentId = typeof event.payload.shipmentId === 'string' ? event.payload.shipmentId : null;
    if (!event.tenantId || !shipmentId) return;   // malformed — fail closed, never invent a recipient
    const tenantId = event.tenantId;
    const record = (tx: TxContext, outcome: 'sent' | 'suppressed' | 'failed', reason: string | null) =>
      this.repo.recordCodeSendTx(tx, { tenantId, shipmentId, outboxEventId: event.id, codeKind: sp.kind, recipientRole: sp.recipientRole, outcome, reason });

    const prep: Prepared = await this.uow.run(tenantId, async (tx) => {
      if (await this.repo.codeSentForEventTx(tx, tenantId, event.id)) return { kind: 'done' } as const;   // at-least-once relay
      const s = await this.repo.getForUpdate(tx, tenantId, shipmentId);
      const sealed = s ? (sp.kind === 'delivery' ? s.deliveryOtpSealed : s.pickupOtpSealed) : null;
      // the code has already been burnt (delivered / failed / picked up) or replaced: a stale event sends nothing
      if (!s || s.status !== sp.liveStatus || !sealed) { this.metrics.inc('logistics.code_sms', { kind: sp.kind, outcome: 'stale' }); return { kind: 'done' } as const; }
      if (!(await this.flags.isEnabled(NOTIFY_SMS_FLAG, { tenantId }).catch(() => false))) {
        await record(tx, 'suppressed', 'channel_off');
        this.metrics.inc('logistics.code_sms', { kind: sp.kind, outcome: 'suppressed' });
        return { kind: 'done' } as const;
      }
      const parties = await this.orders.partiesInTx(tx, tenantId, s.orderId);
      const recipient = parties ? (sp.recipientRole === 'buyer' ? parties.buyerUserId : parties.sellerUserId) : null;
      const contact = recipient ? await this.users.smsContactInTx(tx, recipient) : null;
      if (!contact) {
        // nobody to text: a retry cannot fix it — recorded, and the buyer still has the order page
        await record(tx, 'failed', 'no_address');
        this.metrics.inc('logistics.code_sms', { kind: sp.kind, outcome: 'no_address' });
        return { kind: 'done' } as const;
      }
      return { kind: 'send', phone: contact.phone, lang: contact.languageCode, sealed } as const;
    }, { userId: undefined });
    if (prep.kind !== 'send') return;

    const code = openEnvelope(this.kek, prep.sealed, sp.aad(shipmentId));
    try {
      await this.sms.sendOtp(prep.phone, { code, ttlMin: SHIPMENT_CODE_TTL_MIN, purpose: sp.purpose, locale: prep.lang },
        this.words.t(sp.messageKey, prep.lang, { code }));
    } catch (e) {
      const reason = 'provider_error';
      await this.uow.run(tenantId, (tx) => record(tx, 'failed', reason), { userId: undefined });
      this.metrics.inc('logistics.code_sms', { kind: sp.kind, outcome: 'failed' });
      this.log.warn(`shipment ${shipmentId}: ${sp.kind} code SMS not sent (recorded; the event is quarantined for retry)`);
      void e;   // the provider's own words are not repeated: they could carry the number
      throw new ShipmentCodeSendError(sp.kind, shipmentId, reason);
    }
    await this.uow.run(tenantId, (tx) => record(tx, 'sent', null), { userId: undefined });
    this.metrics.inc('logistics.code_sms', { kind: sp.kind, outcome: 'sent' });
  }
}

/** `logistics.delivery_otp_issued` → the order's BUYER (`parcel_delivery`). */
export class DeliveryCodeSmsHandler extends ShipmentCodeSmsHandler {
  readonly eventType = ShipmentEventType.DeliveryOtpIssued;
  protected readonly spec: Spec = {
    eventType: ShipmentEventType.DeliveryOtpIssued, kind: 'delivery', recipientRole: 'buyer', purpose: 'parcel_delivery', liveStatus: 'out_for_delivery',
    messageKey: 'sms.otp_delivery', aad: ShipmentService.deliveryCodeAad,
  };
}

/** `logistics.pickup_otp_issued` → the order's SELLER (`parcel_pickup`). */
export class PickupCodeSmsHandler extends ShipmentCodeSmsHandler {
  readonly eventType = ShipmentEventType.PickupOtpIssued;
  protected readonly spec: Spec = {
    eventType: ShipmentEventType.PickupOtpIssued, kind: 'pickup', recipientRole: 'seller', purpose: 'parcel_pickup', liveStatus: 'pickup_scheduled',
    messageKey: 'sms.otp_pickup', aad: ShipmentService.pickupCodeAad,
  };
}
