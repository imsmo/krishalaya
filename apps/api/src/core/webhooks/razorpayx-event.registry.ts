// core/webhooks/razorpayx-event.registry.ts · PC-56 KYC-1b (E-3) · OTHER MODULES' RazorpayX EVENTS ON THE ONE SIGNED WEBHOOK PATH.
//
// RazorpayX sends every account-level webhook to the URL the founder registers — the existing, HMAC-verified payout path
// (`POST /v1/payments/webhooks/:provider/payouts`, RAZORPAYX_WEBHOOK_SECRET over the RAW body). The ₹1 bank-account check
// (`fund_account.validation.completed` / `.failed`) belongs to identity, which payments must not import (module blueprint). So the
// payments handler keeps the ONE signature check and, for an event a module registered here, hands it the already-verified, parsed body.
// Nothing reaches a delegate before the signature passed.
import { Injectable } from '@nestjs/common';

export const RAZORPAYX_EVENT_REGISTRY = Symbol('RAZORPAYX_EVENT_REGISTRY');

/** A delegate receives the parsed, SIGNATURE-VERIFIED body. It returns a small envelope (no PII — it becomes the webhook's answer). */
export type RazorpayxEventDelegate = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

@Injectable()
export class RazorpayxEventRegistry {
  private readonly delegates = new Map<string, RazorpayxEventDelegate>();
  register(event: string, d: RazorpayxEventDelegate): void { this.delegates.set(event, d); }
  delegateFor(event: unknown): RazorpayxEventDelegate | null { return typeof event === 'string' ? this.delegates.get(event) ?? null : null; }
}

/** Events whose payload carries a person's bank-registered name: the inbound-webhook receipt stores them REDACTED (never the name). */
export const RAZORPAYX_REDACTED_EVENTS = new Set(['fund_account.validation.completed', 'fund_account.validation.failed']);

/** The raw body as it may be stored in `inbound_webhooks`: for a validation event, `results.registered_name` and the fund account's bank
 *  details are replaced by "[redacted]". The signature is verified over the TRUE raw body, never over this. */
export function redactRazorpayxForReceipt(raw: string): string {
  let b: any;
  try { b = JSON.parse(raw); } catch { return raw; }
  if (!b || typeof b !== 'object' || !RAZORPAYX_REDACTED_EVENTS.has(b.event)) return raw;
  const ent = b?.payload?.['fund_account.validation']?.entity;
  if (ent && typeof ent === 'object') {
    if (ent.results && typeof ent.results === 'object' && 'registered_name' in ent.results) ent.results.registered_name = '[redacted]';
    if (ent.fund_account && typeof ent.fund_account === 'object') {
      if (ent.fund_account.bank_account) ent.fund_account.bank_account = '[redacted]';
      if (ent.fund_account.vpa) ent.fund_account.vpa = '[redacted]';
    }
  }
  return JSON.stringify(b);
}
