// modules/payments/services/payout-reconciliation.service.ts · PC-56 FOLLOW-19 R-2 — ONE STALE `processing` PAYOUT, RECONCILED.
//
// MONEY TERRITORY (Law 9). Dark behind `payout_reconciliation` (the clock reads it first). One payout, ONE tenant transaction as kv_app
// under RLS: lock the row → still processing and past the grace? → ask the provider (READ ONLY, `getPayoutStatus`) → the decision table
// (domain/payout-recon.ts `reconActionFor`):
//   • a DEFINITIVE provider state settles the payout through the webhook's OWN path (`RazorpayPayoutWebhookHandler.settleProcessing`: the same
//     wallet legs, idempotency keys, status moves, events and reversal audit row) — then one `payout.reconciled` audit row (actor system);
//   • `queued / pending / processing` at the provider: the gateway id is stored if it was missing (so the webhook can find it); nothing else;
//   • `not_found`: nothing changes — never failed, never re-sent; counted; once it has been processing 24 h, ONE ops alert (audit
//     `payout.recon_escalated` + outbox `payments.payout_recon_unresolved`, no amount, no account), never repeated;
//   • `unknown`: nothing changes.
// PC-56 FOLLOW-20 P-1: the provider is asked about `providerReferenceFor(payout)` (= payouts.id), the SAME reference createPayout sent.
// It NEVER calls createPayout: the only provider method it holds is the read. A webhook and reconciliation can never both settle a payout:
// both lock the row and act only on `processing`, and the wallet legs are idempotent on the same keys.
import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { PAYOUT_GATEWAY, PayoutGateway } from '../gateway/payout-gateway.port';
import { PayoutRepository } from '../repositories/payout.repository';
import { RazorpayPayoutWebhookHandler } from '../events/handlers/razorpay-webhook.handler';
import {
  pastGrace, reconActionFor, reconFailureCode, shouldEscalate,
  PAYOUT_RECON_AUDIT_ESCALATED, PAYOUT_RECON_AUDIT_SETTLED, PAYOUT_RECON_UNRESOLVED_EVENT,
} from '../domain/payout-recon';
import { providerReferenceFor } from '../domain/payout-provider-reference';

export type ReconOutcome = 'settled' | 'recorded_id' | 'still_pending' | 'not_found' | 'escalated' | 'unknown' | 'skipped';

@Injectable()
export class PayoutReconciliationService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(PAYOUT_GATEWAY) private readonly gateway: Pick<PayoutGateway, 'getPayoutStatus'>,
    private readonly repo: PayoutRepository,
    private readonly settle: RazorpayPayoutWebhookHandler,   // the webhook's own settle path (settleProcessing), nothing else of it
    private readonly audit: AuditWriter,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
  ) {}

  async reconcile(tenantId: string, payoutId: string): Promise<{ outcome: ReconOutcome; status?: string; reason?: string }> {
    return this.uow.run(tenantId, async (tx) => {
      const locked = await this.repo.lockForRecon(tx, tenantId, payoutId);
      // settled by the webhook (or anything else) since the claim read it, or not yet past the grace: nothing to do
      if (!locked || locked.payout.status !== 'processing' || !pastGrace(locked.ageMinutes)) return { outcome: 'skipped' as const };
      const p = locked.payout; const v = p.toProps();

      const res = await this.gateway.getPayoutStatus({ gatewayPayoutId: v.gatewayPayoutId ?? undefined, referenceId: providerReferenceFor(v) });
      const act = reconActionFor(res);

      if (act.kind === 'settle') {
        const recorded = v.gatewayPayoutId === null;
        if (recorded) p.recordGatewayId(act.gatewayPayoutId);
        const failureCode = act.outcome === 'processed' ? null : reconFailureCode(act.providerStatus);
        await this.settle.settleProcessing(tx, tenantId, p, act.outcome, failureCode, 'reconciliation');
        await this.audit.write(tx, { tenantId, actorUserId: 'system', action: PAYOUT_RECON_AUDIT_SETTLED, entityType: 'payout', entityId: payoutId,
          oldValue: { status: 'processing' },
          newValue: { status: p.status, providerStatus: act.providerStatus, gatewayIdRecorded: recorded, via: 'reconciliation' }, ip: null });
        return { outcome: 'settled' as const, status: p.status };
      }
      if (act.kind === 'record_id') {
        if (v.gatewayPayoutId !== null) return { outcome: 'still_pending' as const, status: p.status };
        p.recordGatewayId(act.gatewayPayoutId);
        await this.repo.update(tx, p);
        return { outcome: 'recorded_id' as const, status: p.status };
      }
      if (act.kind === 'not_found') {
        if (!shouldEscalate(locked.ageMinutes)) return { outcome: 'not_found' as const, status: p.status };
        if (await this.repo.reconEscalated(tx, tenantId, payoutId, v.createdAt, PAYOUT_RECON_AUDIT_ESCALATED)) return { outcome: 'not_found' as const, status: p.status };
        const hoursInProcessing = Math.floor(locked.ageMinutes / 60);
        await this.audit.write(tx, { tenantId, actorUserId: 'system', action: PAYOUT_RECON_AUDIT_ESCALATED, entityType: 'payout', entityId: payoutId,
          newValue: { reason: 'not_found_at_provider', hoursInProcessing, gatewayIdKnown: v.gatewayPayoutId !== null }, ip: null });
        await this.outbox.write(tx, { tenantId, aggregateType: 'payout', aggregateId: payoutId, eventType: PAYOUT_RECON_UNRESOLVED_EVENT,
          payload: { v: 1, payoutId, reason: 'not_found_at_provider', hoursInProcessing } });
        return { outcome: 'escalated' as const, status: p.status };
      }
      return { outcome: 'unknown' as const, status: p.status, reason: act.reason };
    }, { userId: 'system' });
  }
}
