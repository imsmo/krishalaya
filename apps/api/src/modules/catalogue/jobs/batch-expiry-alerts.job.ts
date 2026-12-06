// modules/catalogue/jobs/batch-expiry-alerts.job.ts
// Worker job (kv_relay): emit a catalogue.batch_expiring alert for in-stock store batches expiring within N days
// (FOLLOW-14: at its 7 / 1 / 0-day milestones only — below). Claims across tenants, bounded per tick; each alert is written to the
// outbox in its own tx via ProductBatchService.flagExpiring (no batch state change). Mirrors offers/jobs/expire-offers.job.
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
//
// PC-56 FOLLOW-14 F13-5 · MILESTONES, NOT A DAILY DRIP. Until FOLLOW-14 this re-sent a reminder EVERY DAY for every in-stock batch
// expiring within 30 days (or already expired) — and FOLLOW-13 gave the reminder a reader, so the repetition would have been real.
// Now a batch gets at most ONE reminder per milestone — 7 days before its expiry date, 1 day before, on the day
// (domain/batch-expiry-milestones.ts; named constants, TODO tenant setting) — counted in India calendar days. The claim reads only
// batches whose expiry date is exactly a milestone day; ProductBatchService.flagExpiring records (batch, milestone) in
// `batch_expiry_reminders` (0271) in the reminder's own transaction and writes nothing when it was already sent, so re-running the job
// the same day is a no-op. An already-expired batch is no longer reminded daily.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { ProductBatchRepository } from '../repositories/product-batch.repository';
import { ProductBatchService } from '../services/product-batch.service';
import { istCalendarDay } from '../../../core/jobs/date-window';
import { milestoneExpiryDates, milestoneOn } from '../domain/batch-expiry-milestones';

export const BATCH_EXPIRY_ALERTS_JOB = 'batch-expiry-alerts';
/** PC-56 FOLLOW-10b P-2: the kill-switch (0267, OFF). A platform flag: read without a tenant (`isEnabled(key)`), so only an
 *  untargeted 100 % rollout turns it on. */
export const BATCH_EXPIRY_ALERTS_FLAG = 'batch_expiry_alerts';

export interface BatchExpiryAlertsResult { switchedOff: boolean; alerted: number; failed: number }

export class BatchExpiryAlertsJob {
  constructor(private readonly systemPool: Pool, private readonly repo: ProductBatchRepository, private readonly batches: ProductBatchService,
              private readonly flags: FlagsService) {}

  /** `alerted` counts reminders actually written; a milestone already sent is neither alerted nor failed. */
  async run(limit = 500, now: Date = new Date()): Promise<BatchExpiryAlertsResult> {
    if (!(await this.flags.isEnabled(BATCH_EXPIRY_ALERTS_FLAG))) return { switchedOff: true, alerted: 0, failed: 0 };
    const today = istCalendarDay(now);
    const client = await this.systemPool.connect();
    let due: Array<{ id: string; tenantId: string; productId: string; expiryDate: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      due = await this.repo.findExpiringSoon(tx, milestoneExpiryDates(today), limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    let alerted = 0, failed = 0;
    for (const d of due) {
      const daysBefore = milestoneOn(d.expiryDate, today);
      if (daysBefore === null) continue;   // the claim reads milestone days only; a row outside them is not a reminder
      try { if (await this.batches.flagExpiring(d.tenantId, d.id, d.productId, d.expiryDate, daysBefore)) alerted++; } catch { failed++; }
    }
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
    return new BatchExpiryAlertsJob(pool, this.repo, this.batches, this.flags).run(undefined, now);
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${BATCH_EXPIRY_ALERTS_FLAG} OFF`);
    else if (r.alerted + r.failed > 0) this.log.log(`${this.name}: ${r.alerted} reminder(s) queued, ${r.failed} failed`);
  }
}
