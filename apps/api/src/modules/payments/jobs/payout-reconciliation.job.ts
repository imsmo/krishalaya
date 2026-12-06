// modules/payments/jobs/payout-reconciliation.job.ts · PC-56 FOLLOW-19 R-2 — THE PAYOUT RECONCILIATION CLOCK (kv_relay finds, kv_app settles).
//
// BUILT, DARK, BEHIND `payout_reconciliation` (seeded OFF). MONEY TERRITORY (Law 9): a payout the executor claimed can rest in `processing`
// for ever — the provider answered `processing` and no webhook came, or the provider call threw and nobody knows whether the money left
// (F18-1). This clock ASKS the provider, read only, about every payout processing longer than the grace (30 min), oldest first, a bounded
// batch per tick, and lets PayoutReconciliationService apply the decision table: a definitive provider state settles the payout through the
// webhook's own path; anything else changes nothing. It never creates, retries, cancels or re-sends a payout.
//
// `PayoutReconciliationClock` is a provider-registered `ScheduledJob` (payments.module.ts) at the cadence table's `payout-reconciliation`
// row, on the runner's kv_relay pool. THE FLAG IS READ FIRST: while it is OFF the clock opens no kv_relay connection, runs no query and
// calls no provider, and says so by name. ON: kv_relay reads the candidate ids (PayoutRepository.findStaleProcessing — kv_relay already
// reads payouts; no grant, no lock, no write as kv_relay), then each payout is reconciled in its own tenant's transaction as kv_app. One
// payout failing never stops another; its error is reported by name.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { PayoutRepository } from '../repositories/payout.repository';
import { PayoutReconciliationService, ReconOutcome } from '../services/payout-reconciliation.service';
import { PAYOUT_RECON_BATCH, PAYOUT_RECON_GRACE_MINUTES } from '../domain/payout-recon';

export const PAYOUT_RECONCILIATION_JOB = 'payout-reconciliation';
/** PC-56 FOLLOW-19 R-2: the kill-switch (seed core/0009, OFF). A platform flag: read without a tenant (`isEnabled(key)`), so only an
 *  untargeted 100 % rollout turns it on. */
export const PAYOUT_RECONCILIATION_FLAG = 'payout_reconciliation';

export interface PayoutReconciliationResult {
  switchedOff: boolean; examined: number;
  counts: Record<ReconOutcome, number>;
  failed: number;
  /** Each failed payout with its error — a trigger refusal arrives here by its NAME. */
  failures: Array<{ payoutId: string; message: string }>;
}

const zero = (): Record<ReconOutcome, number> =>
  ({ settled: 0, recorded_id: 0, still_pending: 0, not_found: 0, escalated: 0, unknown: 0, skipped: 0 });

export class PayoutReconciliationJob {
  constructor(private readonly systemPool: Pool, private readonly repo: PayoutRepository, private readonly svc: PayoutReconciliationService,
              private readonly flags: FlagsService) {}

  async run(limit = PAYOUT_RECON_BATCH): Promise<PayoutReconciliationResult> {
    if (!(await this.flags.isEnabled(PAYOUT_RECONCILIATION_FLAG))) {
      return { switchedOff: true, examined: 0, counts: zero(), failed: 0, failures: [] };
    }
    const client = await this.systemPool.connect();
    let stale: Array<{ id: string; tenantId: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      stale = await this.repo.findStaleProcessing(tx, PAYOUT_RECON_GRACE_MINUTES, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    const out: PayoutReconciliationResult = { switchedOff: false, examined: stale.length, counts: zero(), failed: 0, failures: [] };
    for (const s of stale) {
      try {
        const r = await this.svc.reconcile(s.tenantId, s.id);
        out.counts[r.outcome] += 1;
      } catch (e) {
        out.failed++;
        out.failures.push({ payoutId: s.id, message: (e as Error).message });
      }
    }
    return out;
  }
}

/** The job as a registered `ScheduledJob` — the interval is the cadence table's (`cadenceOf('payout-reconciliation')`, never a literal
 *  here); `tick` is the testable seam (the live spec passes a kv_relay pool). */
export class PayoutReconciliationClock implements ScheduledJob {
  readonly name = PAYOUT_RECONCILIATION_JOB;
  private readonly log = new Logger(PayoutReconciliationClock.name);
  constructor(readonly intervalMs: number, private readonly repo: PayoutRepository, private readonly svc: PayoutReconciliationService,
              private readonly flags: FlagsService) {}
  tick(pool: Pool): Promise<PayoutReconciliationResult> {
    return new PayoutReconciliationJob(pool, this.repo, this.svc, this.flags).run();
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${PAYOUT_RECONCILIATION_FLAG} OFF`);
    else if (r.examined > 0) {
      const c = r.counts;
      this.log.log(`${this.name}: examined=${r.examined} settled=${c.settled} recorded_id=${c.recorded_id} still_pending=${c.still_pending} not_found=${c.not_found} escalated=${c.escalated} unknown=${c.unknown} skipped=${c.skipped} failed=${r.failed}`);
      for (const f of r.failures) this.log.warn(`${this.name}: payout ${f.payoutId} not reconciled: ${f.message}`);
    }
  }
}
