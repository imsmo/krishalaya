// modules/communication/jobs/notification-dispatch.cadence-job.ts · PC-56 NOTIFY-1b (N1-B3, F-7, founder D-9) · THE DISPATCH JOB.
//
// The fan-out runs INSIDE the relay's per-event transaction, so it never calls a real provider: an SMS or email bound for MSG91 / SES is
// written `queued` with `next_attempt_at = now()` and this job carries it. A hung provider therefore never holds an outbox claim (Law 12).
//
// PER ROW, THREE STEPS, NEVER ONE TRANSACTION ACROSS THE NETWORK:
//   1. CLAIM (kv_relay, `app.tenant_id` = the row's tenant, `FOR UPDATE SKIP LOCKED` — a second pod moves on): every check that needs no
//      provider (address, DLT id, verified email, the suppression list, the SMS budget), then the attempt is counted and the row LEASED
//      (`next_attempt_at` = now + DISPATCH_LEASE_MS) and the transaction COMMITS;
//   2. SEND — the provider call, outside every transaction (each sender has its own short timeout and bulkhead);
//   3. SETTLE — a second short transaction re-locks the leased row (same attempt number) and writes sent · retry later (the ladder:
//      1 m · 5 m · 30 m · 2 h · 12 h, critical / important only, transient only) · failed final (+ ops notice, or the routine SMS fallback).
// A process that dies between 1 and 3 leaves a leased row that the next tick takes after the lease; the provider dedups on the row id.
//
// Lives in apps/api's ScheduledJobsRunner (the held-release job's pattern): sending re-runs module logic the pg-only worker cannot import.
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { METRICS, Metrics } from '../../../core/observability/metrics';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { NotificationService, PreparedSend } from '../services/notification.service';
import { NotificationRepository } from '../repositories/notification.repository';

/** Rows examined per tick. */
export const DISPATCH_CLAIM_LIMIT = 100;
/** Ten seconds: a payment receipt should not wait a minute for its SMS. */
export const DISPATCH_TICK_MS = 10_000;

export interface DispatchTally { examined: number; sent: number; retrying: number; failed: number; settledUnsent: number; skipped: number; errors: number }

@Injectable()
export class NotificationDispatchCadenceJob implements ScheduledJob {
  readonly name = 'notification-dispatch';
  readonly intervalMs = DISPATCH_TICK_MS;
  private readonly log = new Logger(NotificationDispatchCadenceJob.name);

  constructor(
    @Inject(METRICS) private readonly metrics: Metrics,
    private readonly notifications: NotificationService,
    private readonly repo: NotificationRepository,
  ) {}

  async run(pool: Pool, now: Date = new Date()): Promise<void> { await this.tick(pool, now); }

  async tick(pool: Pool, now: Date = new Date()): Promise<DispatchTally> {
    const t: DispatchTally = { examined: 0, sent: 0, retrying: 0, failed: 0, settledUnsent: 0, skipped: 0, errors: 0 };
    const due = await this.repo.dueForDispatch(pool, now, DISPATCH_CLAIM_LIMIT);
    for (const d of due) {
      t.examined += 1;
      let prepared: PreparedSend | null = null;
      try {
        prepared = await this.inTx(pool, d.tenantId, async (tx) => {
          const n = await this.repo.claimDue(tx, d.id, d.createdAt, now);
          return n ? this.notifications.prepareDispatch(tx, n) : null;
        });
      } catch (e) {
        t.errors += 1;
        this.log.warn(`dispatch claim ${d.id} failed: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (!prepared) { t.skipped += 1; continue; }   // taken by another pod, or no longer due
      if (prepared.kind === 'settled') { t.settledUnsent += 1; continue; }
      const send = prepared;
      const outcome = await this.notifications.sendPrepared(send);   // ← OUTSIDE every transaction
      try {
        const status = await this.inTx(pool, d.tenantId, (tx) => this.notifications.settleDispatch(tx, send, outcome));
        if (status === 'sent') t.sent += 1;
        else if (status === 'failed' && outcome.status === 'failed' && outcome.retryable) t.retrying += 1;
        else if (status === 'failed') t.failed += 1;
        else t.skipped += 1;
      } catch (e) {
        t.errors += 1;
        // the lease expires and the next tick retries the row (the provider dedups on its id)
        this.log.warn(`dispatch settle ${d.id} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (t.examined > 0) {
      this.metrics.inc('comm.dispatch.tick', { sent: String(t.sent), failed: String(t.failed), errors: String(t.errors) });
      this.log.log(`notification-dispatch: ${t.sent} sent, ${t.retrying} to retry, ${t.failed} failed, ${t.settledUnsent} settled unsent, ${t.skipped} skipped, ${t.errors} error(s)`);
    }
    return t;
  }

  private async inTx<T>(pool: Pool, tenantId: string | null, fn: (tx: TxContext) => Promise<T>): Promise<T> {
    const client: PoolClient = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId ?? '']);
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as unknown[]) as never, tenantId: tenantId ?? '', userId: 'system' };
      const out = await fn(tx);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
