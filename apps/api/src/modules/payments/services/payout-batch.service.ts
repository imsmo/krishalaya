// modules/payments/services/payout-batch.service.ts
// A batch is a bookkeeping envelope: it groups queued payouts (prepared by a maker, signed by a checker —
// PayoutApprovalService) and records the settled total + count so a run is auditable. The MONEY moves per-payout,
// each in its own ACID tx via PayoutService.execute (wallet boundary, Law 2), driven by the ONE disbursement path —
// the cadence claim (PayoutRepository.claimQueued), which takes an approved batch's payouts only once `execute_at`
// has arrived (PC-56 FOLLOW-1a). This service never moves money: it CLOSES a finished batch (approved → executing →
// executed) and serves the reads. The close runs on the worker's privileged Pool (kv_relay); reads serve from the
// replica (CQRS), tenant-scoped.
import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { METRICS, Metrics } from '../../../core/observability/metrics';
import { TxContext } from '../../../core/database/unit-of-work';
import { PayoutBatch } from '../domain/payout-batch.entity';
import { PayoutBatchStatus } from '../domain/payout-batch.state';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { PaymentsPublisher } from '../events/payments.publisher';
import { decodePayoutBatchCursor } from '../dto/query-payout-batch.dto';
import { batchCloseVerdict } from '../domain/payout-approval';

/** PC-56 FOLLOW-1a · one close pass: how many batches were looked at, closed, and left (and why). */
export interface CloseFinishedResult { examined: number; closed: number; left: Record<string, number> }

@Injectable()
export class PayoutBatchService {
  constructor(
    @Inject(METRICS) private readonly metrics: Metrics,
    private readonly repo: PayoutBatchRepository,
    private readonly publisher: PaymentsPublisher,
  ) {}

  /* PC-56 FOLLOW-1a · WHAT WAS HERE AND WHY IT WENT (founder D-3, D-4).
   *  • `runBatch` opened an `open` batch with no tenant, claimed EVERY tenant's queued payouts into it, then failed 0174's
   *    evidence CHECK at `markExecuting` — stranding the claimed (already reserved) money in the platform payouts account,
   *    across tenants, through no approval and no pre-flight. Its only caller was the unwired `WagePriorityLaneJob`. Both
   *    are deleted; the wage lane loses nothing, because the cadence claim already serves `priority ASC` first.
   *  • `runApproved` was a second executor beside the cadence claim, with no production caller (a spec and a unit guard
   *    only) — and, had it been wired, it double-counted (`count` rehydrated as the item count, then `addSettled` added
   *    one per success). The cadence claim stays the ONE disbursement path; it now honours `execute_at` itself (D-4), and
   *    the batch reaches `executed` through `closeFinished` below. `executionVerdict` stays the domain's statement of the
   *    "is it due" rule, read by `batchCloseVerdict`, and its table of unit tests stays. */

  /** THE BATCH CLOSE (PC-56 FOLLOW-1a, D-4). STATUS BOOKKEEPING ONLY — it moves no money and disburses nothing. For each
   *  approved-and-due or executing batch, under its own lock and in its own transaction: when every payout in it has
   *  settled (`batchCloseVerdict`), it moves `approved → executing → executed` through the state machine, records what
   *  actually left (Σ of the successful payouts), and emits `batch_executed` in the same transaction (Law 4). Run after
   *  each cadence tick on the worker's privileged pool. One batch failing to close never blocks the others.
   *  PC-56 FOLLOW-25 C-3 (F18-3): `only` names the batches to examine instead of the candidate list — the stall-release clock passes
   *  the batches it has just released from, so they close in the SAME tick. Every named batch goes through the very same lock →
   *  `batchCloseVerdict` → close below (a batch that is not approved-and-due / executing, or still holds an unsettled item, is left). */
  async closeFinished(pool: Pool, limit = 50, only?: readonly string[]): Promise<CloseFinishedResult> {
    const ids = only ? [...new Set(only)].slice(0, Math.min(Math.max(limit, 1), 500))
      : await this.withTx(pool, (tx) => this.repo.closeCandidates(tx, Math.min(Math.max(limit, 1), 500)));
    const out: CloseFinishedResult = { examined: ids.length, closed: 0, left: {} };
    for (const id of ids) {
      try {
        const verdict = await this.withTx(pool, async (tx) => {
          const head = await this.repo.lockForClose(tx, id);
          if (!head) return 'locked_elsewhere';
          const b = head.batch.toProps();
          const items = await this.repo.itemsForClose(tx, id);
          const v = batchCloseVerdict({ status: b.status, tenantId: b.tenantId, executeAt: head.executeAt }, items.statuses, head.dbNow);
          if (!v.close) return v.reason;
          head.batch.close(items.settledMinor, head.dbNow);
          await this.repo.update(tx, head.batch);
          await this.publisher.batchExecuted(tx, b.tenantId, id, head.batchType, items.settledMinor, b.count);
          return 'closed';
        });
        if (verdict === 'closed') { out.closed++; this.metrics.inc('payments.payout_batch_closed', {}); }
        else out.left[verdict] = (out.left[verdict] ?? 0) + 1;
      } catch {
        out.left.error = (out.left.error ?? 0) + 1;
        this.metrics.inc('payments.payout_batch_close_failed', {});
      }
    }
    return out;
  }

  // --- reads (replica, CQRS) ---
  // TENANT-4b: both reads now REQUIRE a tenant. They used to take none, and any holder of payout.approve
  // could read another FPO's runs — see the repository header.
  async getById(tenantId: string, id: string) { const b = await this.repo.getById(tenantId, id); return b ? this.serialize(b) : null; }
  async list(q: { tenantId: string; status?: PayoutBatchStatus; batchType?: string; cursor?: string; limit: number }) {
    const items = (await this.repo.list({ tenantId: q.tenantId, status: q.status, batchType: q.batchType, cursor: decodePayoutBatchCursor(q.cursor), limit: q.limit })).map((b) => this.serialize(b));
    const last = items[items.length - 1];
    return { items, nextCursor: items.length === q.limit && last ? Buffer.from(`${last.createdAt}|${last.id}`).toString('base64') : null };
  }

  private serialize(b: PayoutBatch) {
    const v = b.toProps();
    return { id: v.id, tenantId: v.tenantId, batchType: v.batchType, totalMinor: v.totalMinor.toString(), count: v.count, status: v.status, executedAt: v.executedAt, createdAt: v.createdAt };
  }

  private async withTx<T>(pool: Pool, fn: (tx: TxContext) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      const r = await fn(tx);
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
