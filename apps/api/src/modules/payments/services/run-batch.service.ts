// modules/payments/services/run-batch.service.ts · PC-56 FOLLOW-15 R-1 — THE MONEY'S OWNER SIGNS (migration 0272).
//
// Loan-disbursement and co-op run batches are born `open` with no maker (LoanDisbursementService.run, CoopPayoutService.confirm) and,
// since FOLLOW-12, had no path to a signature anywhere: the platform console signs nothing and the tenant plane only decides batches a
// maker prepared. Their money is the TENANT's (the FPO is the lender of record — build_follow15_notes.md §1), so the two people who sign
// are two members of that tenant:
//   1. SUBMIT (this service): a live member holding `payout.prepare` names themself the maker — open → pending_approval with
//      prepared_by / prepared_at written once, through payout-batch.state.ts (assertMaySubmitRunBatch, Law 5) and 0272's trigger;
//   2. DECIDE (PayoutApprovalService.decide, unchanged): a DIFFERENT member holding `payout.approve` approves or rejects it.
// Behind `run_batch_approval` (0272, OFF), read FIRST: OFF ⇒ RUN_BATCH_APPROVAL_OFF and nothing is read or written. Idempotent on the
// caller's Idempotency-Key (Law 3). Audited in the same transaction. NO MONEY MOVES HERE: no wallet call, no ledger row, no payout
// status — the batch's queued payouts stay queued, and how an approved batch executes is untouched.
// PC-56 FOLLOW-16 F15-1 (migration 0273): the submit also sets the batch's PAYOUT CLOCK exactly as a maker's prepared batch gets it —
// the maker's execution instant and the cut-off from the tenant's `payouts.batch_cut_off_minutes`, through the SAME function
// (payoutBatchWindow → domain batchWindow). Written once, in this move only (0273's trigger), so an approval never means "pay now":
// the claim still waits for execute_at, and after the cut-off the batch locks like any other.
import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork } from '../../../core/database/unit-of-work';
import { IDEMPOTENCY_SERVICE, IdempotencyService } from '../../../core/idempotency/idempotency.service';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { assertMaySubmitRunBatch } from '../domain/payout-batch.state';
import { PayoutBatchError, payoutBatchWindow } from './payout-approval.service';

/** PC-56 FOLLOW-15 R-1: the per-tenant switch (0272, OFF). */
export const RUN_BATCH_APPROVAL_FLAG = 'run_batch_approval';

export interface SubmitRunBatchResult {
  batchId: string; batchType: string; status: 'pending_approval'; preparedBy: string;
  itemsTotalMinor: string; count: number; needsChecker: true;
  /** FOLLOW-16 F15-1: the batch's payout clock, as prepare returns it. */
  cutOffAt: string; executeAt: string;
}

/** FOLLOW-16 F15-1: what the maker names at submit — the execution instant (the prepare DTO's `executeAt`). */
export interface SubmitRunBatchInput { executeAt: Date }

@Injectable()
export class RunBatchService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(IDEMPOTENCY_SERVICE) private readonly idem: IdempotencyService,
    private readonly repo: PayoutBatchRepository,
    private readonly flags: FlagsService,
    private readonly audit: AuditWriter,
  ) {}

  async submit(
    tenantId: string, actorUserId: string, batchId: string, idempotencyKey: string, ip: string | null,
    input: SubmitRunBatchInput, now = new Date(),
  ): Promise<SubmitRunBatchResult> {
    // THE FLAG FIRST: while it is OFF for this tenant nothing is read, claimed or written (not even the idempotency key).
    if (!(await this.flags.isEnabled(RUN_BATCH_APPROVAL_FLAG, { tenantId }))) {
      throw new PayoutBatchError('RUN_BATCH_APPROVAL_OFF', 'run-batch approval is switched off for this organisation; nothing was changed', 409);
    }
    // The endpoint is fixed (idempotency_keys.key is varchar(120): caller + endpoint + key must fit); the key names the request.
    return this.idem.remember(idempotencyKey, actorUserId, 'payouts.batch.submit', () =>
      this.uow.run(tenantId, async (tx) => {
        const b = await this.repo.getForSubmit(tx, tenantId, batchId);
        if (!b) throw new PayoutBatchError('PAYOUT_BATCH_NOT_FOUND', 'batch not found', 404);
        assertMaySubmitRunBatch(b.status, b.batchType, b.preparedBy);   // Law 5: the state file decides whether the edge exists
        // THE OWNER'S MEMBER: the maker must belong to the tenant whose money this is (a token's permissions are not membership).
        if (!(await this.repo.isLiveMember(tx, tenantId, actorUserId))) {
          throw new PayoutBatchError('RUN_BATCH_MAKER_NOT_MEMBER', 'only a member of the organisation that owns this money can submit it', 403, { batchId });
        }
        // FOLLOW-16 F15-1 · THE SAME CLOCK as a prepared batch: the same function, the same tenant setting (PAYOUT_BATCH_WINDOW_TOO_SOON
        // when the cut-off would already have passed). 0273's trigger refuses a submit that leaves either column NULL.
        const win = await payoutBatchWindow(this.repo, tx, tenantId, input.executeAt, now);
        let moved: boolean;
        try {
          moved = await this.repo.submitRunBatch(tx, tenantId, batchId, actorUserId, win);
        } catch (e) {
          // 0143's uq_payout_batch_pending: one batch per (tenant, type) may await or hold a signature.
          if (String((e as { code?: string }).code) === '23505') {
            throw new PayoutBatchError('PAYOUT_BATCH_ALREADY_PENDING', 'a batch of this type is already awaiting approval', 409, { batchType: b.batchType });
          }
          throw e;
        }
        if (!moved) throw new PayoutBatchError('RUN_BATCH_NOT_OPEN', 'this batch was already submitted', 409, { batchId });
        // The checker signs against the server's own sum of the claimed rows (W146), frozen now — the prepare path's setItemsTotal.
        const sum = await this.repo.sumClaimed(tx, tenantId, batchId);
        await this.repo.setItemsTotal(tx, tenantId, batchId, sum.sumMinor, sum.count);
        await this.audit.write(tx, {
          tenantId, actorUserId, action: 'payout.run_batch_submitted', entityType: 'payout_batch', entityId: batchId,
          oldValue: { status: 'open', preparedBy: null },
          newValue: { status: 'pending_approval', preparedBy: actorUserId, batchType: b.batchType, itemsTotalMinor: sum.sumMinor.toString(), count: sum.count,
            cutOffAt: win.cutOffAt.toISOString(), executeAt: win.executeAt.toISOString() },
          reason: 'run batch submitted by a member of its organisation; a different member decides it', ip,
        });
        return {
          batchId, batchType: b.batchType, status: 'pending_approval' as const, preparedBy: actorUserId,
          itemsTotalMinor: sum.sumMinor.toString(), count: sum.count, needsChecker: true as const,
          cutOffAt: win.cutOffAt.toISOString(), executeAt: win.executeAt.toISOString(),
        };
      }, { userId: actorUserId }));
  }
}
