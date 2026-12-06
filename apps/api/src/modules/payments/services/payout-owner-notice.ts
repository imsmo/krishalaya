// modules/payments/services/payout-owner-notice.ts · PC-56 FOLLOW-22 N-1 — A FAILED LOAN OR CO-OP PAYOUT REACHES ITS OWNER (F21-4).
//
// MONEY-ADJACENT (Law 9): words only, no money moves. The ONE place that turns a settlement plan's `ownerNotice` (domain/payout-settlement.ts)
// into the outbox event `payments.payout_owner_replan`. Both settle paths call it — the executor (`PayoutService.settleLegs`) and the
// webhook's `settleProcessing` (so reconciliation too) — inside the settling transaction, as kv_app under RLS:
//   • loan / co-op → the people are resolved HERE (`ownerReplanRecipients`, payout-owner-recipients.repository.ts, the rule in `OWNER_RECIPIENTS`) and travel in
//     the payload (`recipientUserIds`); the notification map routes the event to `payout.owner_replan` (push + in-app × en / hi / gu);
//   • unidentified → no tenant member is named (`recipientUserIds: []`, and the map row only notifies a tenant owner kind), and platform ops
//     get the FOLLOW-19 ops signal: one audit row (actor system; producer, outcome, failure code, via — no amount, no account) beside the
//     outbox event, exactly the shape `payout.recon_escalated` has.
// A member withdrawal never reaches here: its plan has no owner notice (its failure returned the member's own money).
import { TxContext } from '../../../core/database/unit-of-work';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { ownerReplanRecipients } from '../repositories/payout-owner-recipients.repository';
import {
  ownerReplanPayload, OWNER_RECIPIENTS, PAYOUT_OWNER_REPLAN_OPS_AUDIT, SettlementOutcome, SettlementPayout, SettlementPlan,
} from '../domain/payout-settlement';

export type OwnerReplanVia = 'executor' | 'webhook' | 'reconciliation';

export async function emitOwnerReplan(
  deps: { audit: Pick<AuditWriter, 'write'>; recipients?: typeof ownerReplanRecipients },
  tx: TxContext, tenantId: string, p: SettlementPayout, plan: SettlementPlan,
  o: { outcome: SettlementOutcome; failureCode: string | null; via: OwnerReplanVia },
  write: (payload: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  if (!plan.ownerNotice) return;
  const rule = OWNER_RECIPIENTS[plan.ownerNotice.owner];
  const recipientUserIds = rule ? await (deps.recipients ?? ownerReplanRecipients)(tx, tenantId, rule) : [];
  await write(ownerReplanPayload(p, plan, { ...o, recipientUserIds }));
  if (plan.ownerNotice.owner === 'platform_ops') {
    await deps.audit.write(tx, { tenantId, actorUserId: 'system', action: PAYOUT_OWNER_REPLAN_OPS_AUDIT, entityType: 'payout', entityId: p.id,
      newValue: { producer: plan.producer, outcome: o.outcome, failureCode: o.failureCode, via: o.via }, ip: null });
  }
}
