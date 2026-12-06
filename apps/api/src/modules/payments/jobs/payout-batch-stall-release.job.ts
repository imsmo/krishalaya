// modules/payments/jobs/payout-batch-stall-release.job.ts · PC-56 FOLLOW-18 D-1 — THE STALL-RELEASE CLOCK (kv_relay finds, kv_app releases).
//
// BUILT, DARK, BEHIND `payout_batch_stall_release` (0275, seeded OFF). MONEY TERRITORY (Law 9, the lead's decision under the founder's
// delegation): a SIGNED payout batch (approved / executing) closes only once every payout in it has settled, and `claimQueued` skips a
// payout whose destination fails the ₹1 check — or claims nothing while the executor is off. Such a batch stalled for ever, and because
// `uq_payout_batch_pending` covers 'approved' it blocked every later prepare / submit of its type (F17-2). This clock takes a payout that
// was NEVER SENT out of a batch more than 72 h past its execute_at — unpaid, still queued, for a new two-person batch
// (PayoutBatchStallReleaseService); the EXISTING close then finishes the batch. It pays nothing, calls no wallet and no provider, and never
// touches a payout that might be in flight (0275's trigger refuses it, for every role).
//
// `PayoutBatchStallReleaseClock` is a provider-registered `ScheduledJob` (payments.module.ts) at the cadence table's
// `payout-batch-stall-release` row, on the runner's kv_relay pool. THE FLAG IS READ FIRST: while it is OFF the clock opens no kv_relay
// connection and runs no query, and says so by name. ON: kv_relay reads the stalled batch ids (PayoutBatchRepository.findStalledForRelease
// — kv_relay already reads payout_batches and payouts; no grant, no lock, no write as kv_relay), then each batch is released in its own
// tenant's transaction as kv_app. One batch failing never stops another; its refusal is reported by name.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { PayoutBatchStallReleaseService } from '../services/payout-batch-stall-release.service';

export const PAYOUT_BATCH_STALL_RELEASE_JOB = 'payout-batch-stall-release';
/** PC-56 FOLLOW-18 D-1: the kill-switch (0275, OFF). A platform flag: read without a tenant (`isEnabled(key)`), so only an untargeted
 *  100 % rollout turns it on. */
export const PAYOUT_BATCH_STALL_RELEASE_FLAG = 'payout_batch_stall_release';

export interface PayoutBatchStallReleaseResult {
  switchedOff: boolean; batches: number; released: number; unchanged: number; failed: number;
  /** Each failed batch with its error — a trigger refusal arrives here by its NAME (e.g. PAYOUT_IMMUTABLE_FIELD). */
  failures: Array<{ batchId: string; message: string }>;
}

export class PayoutBatchStallReleaseJob {
  constructor(private readonly systemPool: Pool, private readonly repo: PayoutBatchRepository, private readonly svc: PayoutBatchStallReleaseService,
              private readonly flags: FlagsService) {}

  async run(limit = 200): Promise<PayoutBatchStallReleaseResult> {
    if (!(await this.flags.isEnabled(PAYOUT_BATCH_STALL_RELEASE_FLAG))) {
      return { switchedOff: true, batches: 0, released: 0, unchanged: 0, failed: 0, failures: [] };
    }
    const client = await this.systemPool.connect();
    let stalled: Array<{ id: string; tenantId: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      stalled = await this.repo.findStalledForRelease(tx, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    const out: PayoutBatchStallReleaseResult = { switchedOff: false, batches: 0, released: 0, unchanged: 0, failed: 0, failures: [] };
    for (const s of stalled) {
      try {
        const r = await this.svc.release(s.tenantId, s.id);
        if (r) { out.batches++; out.released += r.released.length; } else out.unchanged++;
      } catch (e) {
        out.failed++;
        out.failures.push({ batchId: s.id, message: (e as Error).message });
      }
    }
    return out;
  }
}

/** The job as a registered `ScheduledJob` — the interval is the cadence table's (`cadenceOf('payout-batch-stall-release')`, never a literal
 *  here); `tick` is the testable seam (the live spec passes a kv_relay pool). */
export class PayoutBatchStallReleaseClock implements ScheduledJob {
  readonly name = PAYOUT_BATCH_STALL_RELEASE_JOB;
  private readonly log = new Logger(PayoutBatchStallReleaseClock.name);
  constructor(readonly intervalMs: number, private readonly repo: PayoutBatchRepository, private readonly svc: PayoutBatchStallReleaseService,
              private readonly flags: FlagsService) {}
  tick(pool: Pool): Promise<PayoutBatchStallReleaseResult> {
    return new PayoutBatchStallReleaseJob(pool, this.repo, this.svc, this.flags).run();
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${PAYOUT_BATCH_STALL_RELEASE_FLAG} OFF`);
    else if (r.batches + r.failed > 0) {
      this.log.log(`${this.name}: ${r.released} never-sent payouts released from ${r.batches} stalled batches, ${r.failed} failed`);
      for (const f of r.failures) this.log.warn(`${this.name}: batch ${f.batchId} not released: ${f.message}`);
    }
  }
}
