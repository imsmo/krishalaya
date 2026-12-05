// modules/catalogue/jobs/batch-expiry-alerts.job.ts
// Worker job (kv_relay): emit a catalogue.batch_expiring alert for in-stock store batches expiring within N days
// (default 30). Claims across tenants, bounded per tick; each alert is written to the outbox in its own tx via
// ProductBatchService.flagExpiring (no batch state change). Runs daily — re-emits a reminder per due batch; the communication
// layer dedups/rate-limits per recipient. Mirrors offers/jobs/expire-offers.job.
//
// PC-56 FOLLOW-10b P-2 (FOLLOW-7 S-2) · BUILT, DARK, BEHIND `batch_expiry_alerts` (0267, seeded OFF). NOT MONEY.
//   • It was "NOT a DI provider — apps/worker instantiates it with the kv_relay pool": nothing ever did, and kv_relay held nothing on
//     product_batches (0079 REVOKE ALL), so no batch-expiry reminder has ever gone out. `BatchExpiryAlertsClock` below is now a
//     provider-registered `ScheduledJob` (catalogue.module.ts) at the cadence table's `batch-expiry-alerts` row (daily), on the runner's
//     kv_relay pool; 0267 grants kv_relay SELECT on exactly the seven columns `findExpiringSoon` reads.
//   • THE FLAG IS READ FIRST: while it is OFF the job opens no connection and runs no query on product_batches, and says so by name
//     (`switchedOff`, and the clock's log line "skipped: batch_expiry_alerts OFF").
//   • The claim no longer takes `FOR UPDATE SKIP LOCKED`: the row lock was released at the claim's own COMMIT, before any alert was
//     written, so it guarded nothing — and holding it would need an UPDATE privilege for a job that updates nothing. One tick at a time
//     is the runner's advisory lock (core/jobs/jobs.runner.ts), as for every registered clock.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { ProductBatchRepository } from '../repositories/product-batch.repository';
import { ProductBatchService } from '../services/product-batch.service';

export const BATCH_EXPIRY_ALERTS_JOB = 'batch-expiry-alerts';
/** PC-56 FOLLOW-10b P-2: the kill-switch (0267, OFF). A platform flag: read without a tenant (`isEnabled(key)`), so only an
 *  untargeted 100 % rollout turns it on. */
export const BATCH_EXPIRY_ALERTS_FLAG = 'batch_expiry_alerts';

export interface BatchExpiryAlertsResult { switchedOff: boolean; alerted: number; failed: number }

export class BatchExpiryAlertsJob {
  constructor(private readonly systemPool: Pool, private readonly repo: ProductBatchRepository, private readonly batches: ProductBatchService,
              private readonly flags: FlagsService) {}

  async run(withinDays = 30, limit = 500, now: Date = new Date()): Promise<BatchExpiryAlertsResult> {
    if (!(await this.flags.isEnabled(BATCH_EXPIRY_ALERTS_FLAG))) return { switchedOff: true, alerted: 0, failed: 0 };
    const client = await this.systemPool.connect();
    let due: Array<{ id: string; tenantId: string; productId: string; expiryDate: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      due = await this.repo.findExpiringSoon(tx, now, withinDays, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    let alerted = 0, failed = 0;
    for (const d of due) { try { await this.batches.flagExpiring(d.tenantId, d.id, d.productId, d.expiryDate); alerted++; } catch { failed++; } }
    return { switchedOff: false, alerted, failed };
  }
}

/** PC-56 FOLLOW-10b P-2: the job as a registered `ScheduledJob` — the interval is the cadence table's (`cadenceOf('batch-expiry-alerts')`,
 *  never a literal here); `tick` is the testable seam (the live spec passes a kv_relay pool). */
export class BatchExpiryAlertsClock implements ScheduledJob {
  readonly name = BATCH_EXPIRY_ALERTS_JOB;
  private readonly log = new Logger(BatchExpiryAlertsClock.name);
  constructor(readonly intervalMs: number, private readonly repo: ProductBatchRepository, private readonly batches: ProductBatchService,
              private readonly flags: FlagsService) {}
  tick(pool: Pool, now: Date = new Date()): Promise<BatchExpiryAlertsResult> {
    return new BatchExpiryAlertsJob(pool, this.repo, this.batches, this.flags).run(undefined, undefined, now);
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${BATCH_EXPIRY_ALERTS_FLAG} OFF`);
    else if (r.alerted + r.failed > 0) this.log.log(`${this.name}: ${r.alerted} reminder(s) queued, ${r.failed} failed`);
  }
}
