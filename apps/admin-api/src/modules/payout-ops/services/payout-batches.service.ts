// apps/admin-api/src/modules/payout-ops/services/payout-batches.service.ts · W066 + W067 (PC-56 ADMIN-6b).
//
// THE MONEY DOOR. This is the first code on the platform that can stop a disbursement, and until 0114 the door had no
// hinge: `payout-execution.cadence-job.ts` claimed every queued payout on a five-minute timer with no reference to a
// batch, so approving one would have gated nothing at all.
import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { PayoutOpsRepository } from '../repositories/payout-ops.repository';
import {
  adminApprovalRefusal, adminReturnRefusal, approvalState, batchMoney, batchPhase, BatchRow, REFUSAL_MESSAGE,
} from '../domain/batch-approval';
import { preflight, preflightForStorage, preflightDrift, PreflightResult } from '../domain/preflight-view';
import { InvalidPayoutOpsError, PayoutBatchRefusedError } from '../domain/payout-ops.errors';

export interface AdminActor { adminId: string; permissions: Set<string>; ip: string | null }

/** A hard ceiling on how many payouts one preflight will examine.
 *
 *  W067 shows 214 and the canon's largest batch is 1,842 milk bills. 5,000 is above both and below the point where a
 *  console request becomes a report — a batch larger than this is a signal that the batching itself has gone wrong, and
 *  the honest response is to say the preflight could not cover it rather than to time out or to check a prefix and call
 *  it a pass. THE PARTIAL CASE IS AN EXPLICIT REFUSAL, not a silently truncated list: a preflight over the first 5,000
 *  of 9,000 payouts that reported PASS would be the most dangerous output this module could produce.
 */
export const PREFLIGHT_LIMIT = 5_000;

@Injectable()
export class PayoutBatchesService {
  private readonly log = new Logger(PayoutBatchesService.name);

  constructor(
    private readonly pool: AdminPool,
    private readonly repo: PayoutOpsRepository,
    private readonly audit: AdminAuditWriter,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* READS                                                                  */
  /* ---------------------------------------------------------------------- */

  async list(q: { status?: string; batchType?: string; tenantId?: string; cursor?: string; limit: number }) {
    const cursor = decodeCursor(q.cursor);
    // PC-56 FOLLOW-12: payout_batches is FORCE RLS and kv_admin holds no BYPASSRLS, so a list is a list OF ONE TENANT — read with
    // that tenant set transaction-locally. With no tenant the database shows kv_admin nothing, and the response says so
    // (`tenantRequired`) rather than presenting "no batches" as a fact about the platform.
    const rows = q.tenantId
      ? await this.pool.withTx(async (c) => {
        await this.repo.scopeToTenant(c, q.tenantId as string);
        return this.repo.listBatches({ ...q, cursor, limit: q.limit }, c);
      })
      : [];
    const last = rows[rows.length - 1];
    return {
      tenantRequired: !q.tenantId,
      items: rows.map((b) => ({
        id: b.id,
        tenantId: b.tenantId,
        batchType: b.batchType,
        count: b.count,
        status: b.status,
        phase: batchPhase(b.status),
        // `total_minor` only accumulates as disbursements SUCCEED, so it is 0 before a run. The list shows it and the detail
        // shows both figures — see `batchMoney`.
        settledMinor: b.totalMinor.toString(),
        openedByAdminId: b.openedByAdminId,
        preparedBy: b.preparedBy,
        decidedBy: b.decidedBy,
        decidedAt: b.decidedAt,
        approvedByAdminId: b.approvedByAdminId,
        approvedAt: b.approvedAt,
        returnedAt: b.returnedAt,
        returnReason: b.returnReason,
        executedAt: b.executedAt,
        createdAt: b.createdAt,
      })),
      nextCursor: rows.length === q.limit && last
        ? Buffer.from(`${last.createdAt}|${last.id}`).toString('base64') : null,
      // W067's alert strip and the held figure read platform-wide. Under FORCE RLS they see nothing for kv_admin — FOLLOW-12
      // finding F12-3 (a platform-wide read needs an admin-realm SELECT policy: a read power, the lead's call). Unchanged here.
      awaitingChecker: (await this.repo.awaitingChecker()).map((a) => ({
        id: a.id, batchType: a.batchType, count: a.count,
        requestedMinor: a.totalMinor.toString(), openedByAdminId: a.openedByAdminId, createdAt: a.createdAt,
      })),
      held: await this.heldSummary(),
    };
  }

  private async heldSummary() {
    const h = await this.repo.awaitingApprovalTotal();
    return h ? { count: h.count, totalMinor: h.totalMinor.toString() } : null;
  }

  /** W067. Returns the batch, its payouts, and a FRESH preflight beside the recorded one — all read inside ONE transaction with
   *  the batch's tenant set (FOLLOW-12): a batch id of another tenant is null here, never that tenant's row. */
  async detail(actor: AdminActor, tenantId: string, id: string, opts: { cursor?: string; limit: number }) {
    return this.pool.withTx(async (c) => {
      await this.repo.scopeToTenant(c, tenantId);
      const b = await this.repo.getBatch(c, id);
      if (!b) return null;

      const requestedMinor = await this.repo.batchRequestedMinor(id, c);
      const money = batchMoney(b.status, requestedMinor, b.totalMinor);

      const subjects = await this.repo.preflightSubjects(id, PREFLIGHT_LIMIT + 1, c);
      // See PREFLIGHT_LIMIT: a truncated preflight is reported as unusable rather than as a verdict over a prefix.
      const overLimit = subjects.length > PREFLIGHT_LIMIT;
      const fresh = overLimit ? null : preflight(subjects);

      const cursor = decodeLinesCursor(opts.cursor);
      const lines = await this.repo.listBatchPayouts(id, { cursor, limit: opts.limit }, c);
      const lastLine = lines[lines.length - 1];

      const blocked = new Map((fresh?.lines ?? []).filter((l) => !l.ok).map((l) => [l.payoutId, l.failures]));

      return {
        id: b.id,
        tenantId: b.tenantId,
        batchType: b.batchType,
        status: b.status,
        phase: batchPhase(b.status),
        count: b.count,
        requestedMinor: money.requestedMinor.toString(),
        settledMinor: money.settledMinor.toString(),
        shortfall: money.shortfall,
        shortfallMinor: money.shortfallMinor.toString(),
        openedByAdminId: b.openedByAdminId,
        preparedBy: b.preparedBy,
        decidedBy: b.decidedBy,
        decidedAt: b.decidedAt,
        approvedByAdminId: b.approvedByAdminId,
        approvedAt: b.approvedAt,
        returnedByAdminId: b.returnedByAdminId,
        returnedAt: b.returnedAt,
        returnReason: b.returnReason,
        executedAt: b.executedAt,
        createdAt: b.createdAt,
        preflight: fresh ? serialisePreflight(fresh) : null,
        preflightOverLimit: overLimit ? { limit: PREFLIGHT_LIMIT } : null,
        recordedPreflight: b.preflight,
        recordedPreflightAt: b.preflightAt,
        drift: fresh && b.status !== 'open' && b.status !== 'pending_approval' ? preflightDrift(b.preflight, fresh) : null,
        approval: approvalState({ status: b.status, preparedBy: b.preparedBy, viewerAdminId: actor.adminId }),
        payouts: lines.map((l) => ({
          id: l.id,
          userId: l.userId,
          purposeCode: l.purposeCode,
          // Four digits and an IFSC. Enough for a checker to recognise a destination, and not an account number.
          bankLast4: l.bankLast4,
          bankIfsc: l.bankIfsc,
          amountMinor: l.amountMinor.toString(),
          status: l.status,
          priority: l.priority,
          failureCode: l.failureCode,
          preflightFailures: blocked.get(l.id) ?? [],
          createdAt: l.createdAt,
        })),
        nextCursor: lines.length === opts.limit && lastLine
          ? Buffer.from(`${lastLine.priority}|${lastLine.createdAt}|${lastLine.id}`).toString('base64') : null,
      };
    });
  }

  /* ---------------------------------------------------------------------- */
  /* THE TWO DECISIONS — refusals only (PC-56 FOLLOW-12)                    */
  /* ---------------------------------------------------------------------- */

  /** Approve. The batch is read FOR UPDATE inside one transaction with its tenant set; the domain gate answers the first refusal by
   *  name (`adminApprovalRefusal`): not pending_approval → PAYOUT_BATCH_NOT_PENDING; the maker (or no recorded maker) →
   *  PAYOUT_BATCH_SAME_PERSON; otherwise PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE — there is no lawful platform write for the decision
   *  (build_follow12_notes.md §STOP). The gate never says "go", and nothing is written: the transaction rolls back on the throw. */
  async approve(actor: AdminActor, tenantId: string, id: string): Promise<never> {
    return this.pool.withTx(async (c) => {
      const b = await this.lockedInTenant(c, tenantId, id);
      const refusal = adminApprovalRefusal({ status: b.status, preparedBy: b.preparedBy, approverAdminId: actor.adminId });
      this.log.warn(`payout batch ${id} (tenant ${tenantId}): approve by ${actor.adminId} refused ${refusal}`);
      throw new PayoutBatchRefusedError(refusal, REFUSAL_MESSAGE[refusal]);
    });
  }

  /** Return to maker. Same shape: pending_approval only, a reason of at least RETURN_REASON_MIN characters, and then the machine
   *  has no return edge out of pending_approval — PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE. Nothing is written. */
  async returnToMaker(actor: AdminActor, tenantId: string, id: string, reason: string): Promise<never> {
    return this.pool.withTx(async (c) => {
      const b = await this.lockedInTenant(c, tenantId, id);
      const refusal = adminReturnRefusal({ status: b.status, reason });
      this.log.warn(`payout batch ${id} (tenant ${tenantId}): return by ${actor.adminId} refused ${refusal}`);
      throw new PayoutBatchRefusedError(refusal, REFUSAL_MESSAGE[refusal]);
    });
  }

  /** Run the preflight without approving, and RECORD IT — including a failing result, which is the evidence that somebody
   *  looked. The one admin write on a batch: the tenant is set inside the transaction, and the audit row names the operator AND
   *  the tenant (FOLLOW-12). */
  async runPreflight(actor: AdminActor, tenantId: string, id: string) {
    return this.pool.withTx(async (c) => {
      await this.lockedInTenant(c, tenantId, id);
      const fresh = await this.freshPreflight(id, c);
      await this.repo.recordPreflight(c, id, preflightForStorage(fresh));
      await this.audit.write(c, {
        actorUserId: actor.adminId,
        action: 'payout.batch.preflight',
        entityType: 'payout_batch',
        entityId: id,
        newValue: { tenantId, pass: fresh.pass, checked: fresh.checked, blocked: fresh.blocked },
        ip: actor.ip,
      });
      return serialisePreflight(fresh);
    });
  }

  /** Set the tenant (transaction-local), then lock the batch. A batch of another tenant — or none — is PAYOUT_BATCH_NOT_FOUND. */
  private async lockedInTenant(c: PoolClient, tenantId: string, id: string): Promise<BatchRow> {
    await this.repo.scopeToTenant(c, tenantId);
    const b = await this.repo.getBatchForUpdate(c, id);
    if (!b) throw new PayoutBatchRefusedError('PAYOUT_BATCH_NOT_FOUND', REFUSAL_MESSAGE.PAYOUT_BATCH_NOT_FOUND);
    return b;
  }

  private async freshPreflight(id: string, c: PoolClient): Promise<PreflightResult> {
    const subjects = await this.repo.preflightSubjects(id, PREFLIGHT_LIMIT + 1, c);
    if (subjects.length > PREFLIGHT_LIMIT) {
      throw new InvalidPayoutOpsError(
        `this batch holds more than ${PREFLIGHT_LIMIT} payouts, which is more than one preflight can examine. `
        + 'A batch that large is itself a signal — split it rather than approving a set nobody has checked in full.');
    }
    return preflight(subjects);
  }
}

function serialisePreflight(r: PreflightResult) {
  return {
    pass: r.pass,
    checked: r.checked,
    blocked: r.blocked,
    payableMinor: r.payableMinor.toString(),
    totalMinor: r.totalMinor.toString(),
    byFailure: r.byFailure,
  };
}

function decodeCursor(c?: string): { c: string; id: string } | undefined {
  if (!c) return undefined;
  const [ts, id] = Buffer.from(c, 'base64').toString('utf8').split('|');
  return ts && id ? { c: ts, id } : undefined;
}

function decodeLinesCursor(c?: string): { pr: number; c: string; id: string } | undefined {
  if (!c) return undefined;
  const [pr, ts, id] = Buffer.from(c, 'base64').toString('utf8').split('|');
  const n = Number(pr);
  // A non-finite priority in a cursor is a corrupt cursor, and starting the page from priority 0 would silently show
  // the operator the top of the queue as though it were their next page.
  return Number.isFinite(n) && ts && id ? { pr: n, c: ts, id } : undefined;
}
