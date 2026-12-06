// modules/payments/events/handlers/razorpay-webhook.handler.ts
// Async PAYOUT confirmation from RazorpayX (the disbursement leg PayoutService.execute leaves in
// 'processing' when the gateway returns asynchronously). RazorpayX later POSTs a signed webhook:
//   payout.processed → the money actually left → post the producer's success legs (a member withdrawal:
//                       platform Payouts → Gateway), flip the payout to 'success', emit payments.payout_succeeded.
//   payout.failed / payout.reversed → the disbursement did NOT happen → REVERSE the reservation where one was
//                       taken (a member withdrawal: platform Payouts → that member's main wallet; a loan / co-op
//                       payout took none, so nothing is posted and its owner is told), payout 'reversed',
//                       emit payments.payout_failed. The legs come from domain/payout-settlement.ts (PC-56 FOLLOW-21).
//
// Trust model mirrors the payment webhook: UNAUTHENTICATED ingress, trusted ONLY by the HMAC over the
// raw body; the tenant comes from the signature-verified payout `notes.tenant_id`. Idempotent on the
// gateway event id AND on the wallet idempotency keys — a replay can never double-move money. Money
// flows ONLY through the wallet boundary (Law 2). Fails CLOSED: a bad signature throws (401), an
// unknown/terminal payout is a no-op. Webhook bodies/secrets are NEVER logged.
import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../../../../core/database/unit-of-work';
import { Payout } from '../../domain/payout.entity';
import { IDEMPOTENCY_SERVICE, IdempotencyService } from '../../../../core/idempotency/idempotency.service';
import { METRICS, Metrics, timed } from '../../../../core/observability/metrics';
import { AuditWriter } from '../../../../core/audit/audit.writer';
import { WALLET_SERVICE, WalletPort } from '../../../../core/wallet/wallet.port';
import { settlementLegsFor } from '../../domain/payout-settlement';
import { emitOwnerReplan } from '../../services/payout-owner-notice';
import { PayoutRepository } from '../../repositories/payout.repository';
import { PaymentsPublisher } from '../payments.publisher';
import { PayoutWebhookSignatureError } from '../../domain/payments.errors';
import { BadRequestError } from '../../../../shared/errors/app-error';
import { AppConfig } from '../../../../core/config/app-config';
import { RAZORPAYX_EVENT_REGISTRY, RazorpayxEventRegistry } from '../../../../core/webhooks/razorpayx-event.registry';

export type PayoutOutcome = 'processed' | 'failed' | 'reversed';
interface ParsedPayoutEvent { eventId: string; outcome: PayoutOutcome; gatewayPayoutId: string; tenantId: string; failureCode: string | null; }

@Injectable()
export class RazorpayPayoutWebhookHandler {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(IDEMPOTENCY_SERVICE) private readonly idem: IdempotencyService,
    @Inject(METRICS) private readonly metrics: Metrics,
    @Inject(WALLET_SERVICE) private readonly wallet: WalletPort,
    private readonly audit: AuditWriter,
    private readonly repo: PayoutRepository,
    private readonly publisher: PaymentsPublisher,
    private readonly config: AppConfig,
    // PC-56 KYC-1b (E-3): identity's ₹1 bank-check events arrive on this same signed path; optional so every existing test that builds
    // the handler without it keeps compiling (and an unregistered event stays "ignored", as before).
    @Optional() @Inject(RAZORPAYX_EVENT_REGISTRY) private readonly delegates?: RazorpayxEventRegistry,
  ) {}

  // Resolved via AppConfig (the only place env is read). In production this NEVER falls back to a shared
  // literal — an unconfigured payout webhook secret throws here, so a forged callback can't be accepted.
  private secret(): string {
    const s = this.config.payments.payoutWebhookSecret;
    if (!s) throw new Error('FATAL: payout webhook secret not configured (RAZORPAYX_WEBHOOK_SECRET)');
    return s;
  }

  /** Sign a body the way the gateway/sandbox would — exported shape used by tests to craft webhooks. */
  sign(rawBody: string): string { return createHmac('sha256', this.secret()).update(rawBody).digest('hex'); }

  private verify(rawBody: string, signature: string): boolean {
    const a = Buffer.from(this.sign(rawBody)); const b = Buffer.from(signature ?? '');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Public, unauthenticated ingress. Verify HMAC → parse → idempotent (event id) → confirm. Returns
   *  an accepted/ignored envelope; throws on a forged signature (401, fail closed). */
  async ingest(rawBody: string, signature: string): Promise<{ ok: true; ignored?: boolean; payoutId?: string; status?: string }> {
    if (!this.verify(rawBody, signature)) throw new PayoutWebhookSignatureError();   // hostile → never trust
    // PC-56 KYC-1b: a module's own RazorpayX event (e.g. fund_account.validation.*) — handed over ONLY after the signature passed
    const delegated = await this.delegate(rawBody);
    if (delegated) return delegated;
    const ev = this.parse(rawBody);
    if (!ev) return { ok: true, ignored: true };                                     // not a payout event → ignore
    return this.idem.remember(ev.eventId, 'system', 'payments.payout_webhook', () =>
      timed(this.metrics, 'payments.payout_webhook', { outcome: ev.outcome }, () => this.confirm(ev)));
  }

  private async delegate(rawBody: string): Promise<{ ok: true; ignored?: boolean; [k: string]: unknown } | null> {
    if (!this.delegates) return null;
    let body: Record<string, unknown>;
    try { body = JSON.parse(rawBody); } catch { return null; }   // parse() below answers a malformed body as before
    const d = this.delegates.delegateFor(body?.event);
    if (!d) return null;
    return { ok: true as const, ...(await d(body)) };
  }

  /** Finalize the async payout in its (signature-verified) tenant context. Idempotent. */
  private async confirm(ev: ParsedPayoutEvent) {
    return this.uow.run(ev.tenantId, async (tx) => {
      const p = await this.repo.getByGatewayIdForUpdate(tx, ev.tenantId, ev.gatewayPayoutId);
      if (!p) return { ok: true as const, ignored: true };                  // unknown gateway id → no-op (no enumeration)
      if (p.status !== 'processing') return { ok: true as const, payoutId: p.id, status: p.status };  // already terminal → idempotent
      await this.settleProcessing(tx, ev.tenantId, p, ev.outcome, ev.failureCode, 'webhook');
      return { ok: true as const, payoutId: p.id, status: p.status };
    }, { userId: 'system' });
  }

  /** THE ONE SETTLE PATH for a `processing` payout the provider has decided (PC-56 FOLLOW-19 R-2 lifted it, byte for byte, out of
   *  `confirm` so reconciliation can re-use it — the webhook's money behaviour is unchanged; only the audit row's `via` is a parameter).
   *  The caller holds the row lock (FOR UPDATE) and has checked `p.status === 'processing'`.
   *    processed          → the legs of `settlementLegsFor(payout, 'success')` (a member withdrawal: wallet `payout-exec:<id>`, platform
   *                         Payouts → Gateway in the payout's currency; a loan / co-op payout: none), success, payments.payout_succeeded;
   *    failed / reversed  → the legs of `settlementLegsFor(payout, 'failure')` (a member withdrawal: wallet `payout-reverse:<id>`, platform
   *                         Payouts → that member's main wallet in the payout's currency; a loan / co-op payout: NONE, and the owner is told
   *                         through `payments.payout_owner_replan`), failed → reversed in one persist, payments.payout_failed, audit
   *                         payout.reversed (actor system, `via`).
   *  (PC-56 FOLLOW-21 L-1 / L-2.)
   *  Idempotent twice over: the status guard under the lock, and the wallet's own idempotency keys. */
  async settleProcessing(tx: TxContext, tenantId: string, p: Payout, outcome: PayoutOutcome, failureCode: string | null, via: 'webhook' | 'reconciliation'): Promise<void> {
    const v = p.toProps();
    // PC-56 FOLLOW-21 L-1 / L-2: the legs are `settlementLegsFor`'s — the producer's mirror (success) or exact inverse (failure), every leg
    // in the payout's own currency (they used to carry none, so an AED payout settled in INR: F19-3). A loan / co-op payout has no reservation:
    // no legs, and on failure its owner is told (F19-4: the payee's wallet used to be credited with money nobody had debited).
    const settleOutcome = outcome === 'processed' ? 'success' as const : 'failure' as const;
    const code = settleOutcome === 'success' ? null : (failureCode ?? 'gateway_failed');
    const plan = settlementLegsFor(v, settleOutcome);
    if (plan.legs.length > 0) {
      await this.wallet.post(tx, { tenantId, txnType: 'payout', idempotencyKey: plan.idempotencyKey, referenceType: 'payout', referenceId: p.id, initiatedBy: 'system', legs: plan.legs });
    }

    if (settleOutcome === 'success') {
      p.markSuccess();
      await this.repo.update(tx, p);
      await this.publisher.payoutSucceeded(tx, tenantId, p.id, v.amountMinor);
    } else {
      // failed / reversed → the disbursement did not happen: payout failed → reversed (money back only where a reservation was taken)
      p.markFailed(code, null);
      p.reverse();
      await this.repo.update(tx, p);
      await this.publisher.payoutFailed(tx, tenantId, p.id, code as string);
      await this.audit.write(tx, { tenantId, actorUserId: 'system', action: 'payout.reversed', entityType: 'payout', entityId: p.id, newValue: { failureCode: code, via }, ip: null });
    }
    // PC-56 FOLLOW-22 N-1: the owner's people ride in the payload (resolved in this tx as kv_app); an unidentified payout → the ops signal.
    await emitOwnerReplan({ audit: this.audit }, tx, tenantId, v, plan, { outcome: settleOutcome, failureCode: code, via },
      (payload) => this.publisher.payoutOwnerReplan(tx, tenantId, p.id, payload));
  }

  /** Parse the RazorpayX payout webhook envelope. Defensive: any shape mismatch → null (ignored). */
  private parse(rawBody: string): ParsedPayoutEvent | null {
    let body: any;
    try { body = JSON.parse(rawBody); } catch { throw new BadRequestError('malformed payout webhook body'); }
    const map: Record<string, PayoutOutcome> = { 'payout.processed': 'processed', 'payout.failed': 'failed', 'payout.reversed': 'reversed' };
    const outcome = map[body?.event];
    if (!outcome) return null;
    const entity = body?.payload?.payout?.entity ?? body?.payout ?? {};
    const gatewayPayoutId = entity?.id;
    const tenantId = entity?.notes?.tenant_id;
    const eventId = body?.id ?? (gatewayPayoutId ? `${body?.event}:${gatewayPayoutId}` : undefined);
    if (!gatewayPayoutId || !tenantId || !eventId) return null;
    return { eventId, outcome, gatewayPayoutId, tenantId, failureCode: entity?.failure_reason ?? entity?.status_details?.reason ?? null };
  }
}
