// modules/payments/services/payout-batch-stall-release.service.ts · PC-56 FOLLOW-18 D-1 — AN APPROVED BATCH ALWAYS FINISHES.
//
// One batch, one transaction, as kv_app under RLS in the batch's own tenant (the FOLLOW-11 R-1 / 17b pattern: kv_relay only FINDS it):
//   1. re-read the batch FOR UPDATE with the database clock;
//   2. lock its QUEUED payouts and ask payout-batch.state.ts (`stallReleaseFor`, Law 5) about each: only a payout that was NEVER SENT
//      (queued, no counted attempt, no provider reference, no failure, no backoff), in a SIGNED batch (approved / executing) more than
//      72 h past its execute_at, leaves;
//   3. release those (batch_id → NULL; they STAY queued and unpaid, and wait for a new two-person batch), the WHERE restating the rule.
//      0275's payouts trigger admits exactly that release and refuses every other from a signed batch — for every role;
//   4. ONE audit row PER RELEASED PAYOUT, actor 'system' (AuditWriter records NULL / role system);
//   5. ONE outbox event `payments.payout_batch_items_released` → `payout.batch_items_released` to the batch's maker (Law 4). No amount.
// The batch itself is NOT moved here: once nothing unsettled is left, the EXISTING close (PayoutBatchService.closeFinished,
// batchCloseVerdict — unchanged) closes it with what actually settled (Σ success). Idempotent: a batch with nothing never-sent left, not yet
// past the grace, closed, or gone answers null — nothing is written twice. No money moves; no wallet, no provider is called.
import { Inject, Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { PAYOUT_BATCH_STALL_GRACE_HOURS, isStalledBatch, stallReleaseFor } from '../domain/payout-batch.state';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { indiaDayDdMmYyyy } from './payout-batch-expiry.service';

export const PAYOUT_BATCH_ITEMS_RELEASED_EVENT = 'payments.payout_batch_items_released';
/** The system actor: AuditWriter's one documented name for a job with no human (it writes actor NULL, role `system`). */
const SYSTEM_ACTOR = 'system';

export interface PayoutBatchItemsReleased { batchId: string; released: string[] }

@Injectable()
export class PayoutBatchStallReleaseService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    private readonly repo: PayoutBatchRepository,
    private readonly audit: AuditWriter,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
  ) {}

  /** Release ONE stalled batch's never-sent payouts. null = nothing to do (gone, not signed, not past the grace, nothing never-sent). */
  async release(tenantId: string, batchId: string): Promise<PayoutBatchItemsReleased | null> {
    return this.uow.run(tenantId, async (tx) => {
      const b = await this.repo.lockForStallRelease(tx, tenantId, batchId);
      if (!b || !isStalledBatch(b.status, b.executeAt, b.dbNow)) return null;
      const items = await this.repo.queuedItemsForUpdate(tx, tenantId, batchId);
      const due = items.filter((p) => stallReleaseFor({ status: b.status, executeAt: b.executeAt }, p, b.dbNow) === 'release').map((p) => p.id);
      if (due.length === 0) return null;
      const released = await this.repo.releaseStalled(tx, tenantId, batchId, due);
      if (released.length === 0) return null;
      for (const payoutId of released) {
        await this.audit.write(tx, {
          tenantId, actorUserId: SYSTEM_ACTOR, action: 'payout.batch_item_released', entityType: 'payout', entityId: payoutId,
          oldValue: { status: 'queued', batchId, batchStatus: b.status },
          newValue: { status: 'queued', batchId: null, executeAt: b.executeAt?.toISOString() ?? null, graceHours: PAYOUT_BATCH_STALL_GRACE_HOURS },
          reason: 'never sent, and the signed batch is past its grace', ip: null,
        });
      }
      await this.outbox.write(tx, {
        tenantId, aggregateType: 'payout_batch', aggregateId: batchId, eventType: PAYOUT_BATCH_ITEMS_RELEASED_EVENT,
        payload: {
          v: 1, batchId, batchType: b.batchType, makerUserId: b.preparedBy, payoutCount: released.length,
          executeOn: b.executeAt ? indiaDayDdMmYyyy(b.executeAt) : null, releasedByRole: SYSTEM_ACTOR,
        },
      });
      return { batchId, released };
    }, { userId: SYSTEM_ACTOR });
  }
}
