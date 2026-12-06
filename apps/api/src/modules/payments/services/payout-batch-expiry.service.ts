// modules/payments/services/payout-batch-expiry.service.ts · PC-56 FOLLOW-17b E-1 — AN UNDECIDED BATCH EXPIRES; ITS PAYOUTS WAIT, UNPAID.
//
// One batch, one transaction, as kv_app under RLS in the batch's own tenant (the FOLLOW-11 R-1 pattern: kv_relay only FINDS the batch):
//   1. re-read the batch FOR UPDATE with the database clock;
//   2. ask payout-batch.state.ts (`expiryStepFor`, Law 5) — only a pending_approval batch past its cut-off moves; approved is never touched;
//   3. pending_approval → expired (status, updated_at: no decision column — nobody decided);
//   4. release its payouts with the REJECT PATH'S OWN SQL (PayoutBatchRepository.releaseClaims — the same statement
//      PayoutApprovalService.decide runs on a rejection): batch_id → NULL, the payout stays `queued`, unpaid, for the next batch, which
//      needs two people again. 0274 admits that release from an expired batch exactly as 0268 did from a rejected one;
//   5. ONE audit row, actor 'system' (AuditWriter records NULL / role system — FOLLOW-13 T-1);
//   6. ONE outbox event `payments.payout_batch_expired` → `payout.batch_expired` to the maker (Law 4, same transaction).
// Idempotent: an expired (or decided) batch answers null at step 2 — nothing is written twice. No money moves; no wallet is called.
import { Inject, Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { istCalendarDay } from '../../../core/jobs/date-window';
import { expiryStepFor } from '../domain/payout-batch.state';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';

export const PAYOUT_BATCH_EXPIRED_EVENT = 'payments.payout_batch_expired';
/** The system actor: AuditWriter's one documented name for a job with no human (it writes actor NULL, role `system`). */
const SYSTEM_ACTOR = 'system';

export interface PayoutBatchExpired { batchId: string; releasedClaims: number }

/** DD/MM/YYYY of the India calendar day an instant falls on (the batch-expiry and settlement days are India days). */
export function indiaDayDdMmYyyy(at: Date): string { return istCalendarDay(at).split('-').reverse().join('/'); }

@Injectable()
export class PayoutBatchExpiryService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    private readonly repo: PayoutBatchRepository,
    private readonly audit: AuditWriter,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
  ) {}

  /** Expire ONE overdue undecided batch and release its payouts. null = nothing to do (gone, decided, already expired, not yet due). */
  async expire(tenantId: string, batchId: string): Promise<PayoutBatchExpired | null> {
    return this.uow.run(tenantId, async (tx) => {
      const b = await this.repo.lockForExpiry(tx, tenantId, batchId);
      if (!b) return null;
      if (expiryStepFor(b.status, b.cutOffAt, b.dbNow) !== 'expired') return null;
      if (!(await this.repo.expirePending(tx, tenantId, batchId))) return null;
      // the reject path's release, verbatim (after the batch is expired: 0274 admits RELEASE from 'expired' as from 'rejected')
      const released = await this.repo.releaseClaims(tx, tenantId, batchId);
      await this.audit.write(tx, {
        tenantId, actorUserId: SYSTEM_ACTOR, action: 'payout.batch_expired', entityType: 'payout_batch', entityId: batchId,
        oldValue: { status: 'pending_approval', preparedBy: b.preparedBy },
        newValue: { status: 'expired', batchType: b.batchType, cutOffAt: b.cutOffAt?.toISOString() ?? null, releasedClaims: released },
        reason: 'the cut-off passed with no decision', ip: null,
      });
      await this.outbox.write(tx, {
        tenantId, aggregateType: 'payout_batch', aggregateId: batchId, eventType: PAYOUT_BATCH_EXPIRED_EVENT,
        payload: {
          v: 1, batchId, batchType: b.batchType, makerUserId: b.preparedBy, payoutCount: released,
          executeOn: b.executeAt ? indiaDayDdMmYyyy(b.executeAt) : null, expiredByRole: SYSTEM_ACTOR,
        },
      });
      return { batchId, releasedClaims: released };
    }, { userId: SYSTEM_ACTOR });
  }
}
