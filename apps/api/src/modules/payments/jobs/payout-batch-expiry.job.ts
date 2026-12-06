// modules/payments/jobs/payout-batch-expiry.job.ts · PC-56 FOLLOW-17b E-1 — THE PAYOUT-BATCH EXPIRY CLOCK (kv_relay finds, kv_app expires).
//
// BUILT, DARK, BEHIND `payout_batch_expiry` (0274, seeded OFF). MONEY-ADJACENT (Law 9, the lead's decision of 2026-12-06 under the
// founder's delegation): a pending_approval payout batch whose cut-off has passed with no decision is a decision nobody took. It moves
// pending_approval → expired (payout-batch.state.ts) and its payouts go back to the queue, unpaid, exactly as a rejection sends them
// (PayoutBatchExpiryService). It pays nothing, calls no wallet and never touches an approved batch (F17-2 is the executor's question).
// Until this clock an undecided batch held `uq_payout_batch_pending` for its (tenant, batch type) for ever (F16-3): no next batch of that
// type could be prepared or submitted.
//
// `PayoutBatchExpiryClock` is a provider-registered `ScheduledJob` (payments.module.ts) at the cadence table's `payout-batch-expiry` row, on
// the runner's kv_relay pool. THE FLAG IS READ FIRST: while it is OFF the clock opens no kv_relay connection and runs no query, and says so
// by name. ON: kv_relay reads the due batch ids (PayoutBatchRepository.findDueForExpiry — kv_relay already reads payout_batches; no grant,
// no lock, no write as kv_relay), then each batch is expired in its own tenant's transaction as kv_app. One batch failing never stops
// another.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { PayoutBatchExpiryService } from '../services/payout-batch-expiry.service';

export const PAYOUT_BATCH_EXPIRY_JOB = 'payout-batch-expiry';
/** PC-56 FOLLOW-17b E-1: the kill-switch (0274, OFF). A platform flag: read without a tenant (`isEnabled(key)`), so only an untargeted
 *  100 % rollout turns it on. */
export const PAYOUT_BATCH_EXPIRY_FLAG = 'payout_batch_expiry';

export interface PayoutBatchExpiryResult { switchedOff: boolean; expired: number; released: number; unchanged: number; failed: number }

export class PayoutBatchExpiryJob {
  constructor(private readonly systemPool: Pool, private readonly repo: PayoutBatchRepository, private readonly expiry: PayoutBatchExpiryService,
              private readonly flags: FlagsService) {}

  async run(limit = 200): Promise<PayoutBatchExpiryResult> {
    if (!(await this.flags.isEnabled(PAYOUT_BATCH_EXPIRY_FLAG))) return { switchedOff: true, expired: 0, released: 0, unchanged: 0, failed: 0 };
    const client = await this.systemPool.connect();
    let due: Array<{ id: string; tenantId: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      due = await this.repo.findDueForExpiry(tx, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    let expired = 0, released = 0, unchanged = 0, failed = 0;
    for (const d of due) {
      try {
        const r = await this.expiry.expire(d.tenantId, d.id);
        if (r) { expired++; released += r.releasedClaims; } else unchanged++;
      } catch { failed++; }
    }
    return { switchedOff: false, expired, released, unchanged, failed };
  }
}

/** The job as a registered `ScheduledJob` — the interval is the cadence table's (`cadenceOf('payout-batch-expiry')`, never a literal
 *  here); `tick` is the testable seam (the live spec passes a kv_relay pool). */
export class PayoutBatchExpiryClock implements ScheduledJob {
  readonly name = PAYOUT_BATCH_EXPIRY_JOB;
  private readonly log = new Logger(PayoutBatchExpiryClock.name);
  constructor(readonly intervalMs: number, private readonly repo: PayoutBatchRepository, private readonly expiry: PayoutBatchExpiryService,
              private readonly flags: FlagsService) {}
  tick(pool: Pool): Promise<PayoutBatchExpiryResult> {
    return new PayoutBatchExpiryJob(pool, this.repo, this.expiry, this.flags).run();
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${PAYOUT_BATCH_EXPIRY_FLAG} OFF`);
    else if (r.expired + r.failed > 0) this.log.log(`${this.name}: ${r.expired} expired, ${r.released} payouts released to the queue, ${r.failed} failed`);
  }
}
