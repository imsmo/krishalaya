// apps/worker/src/jobs/payout-queue-monitor.job.ts · PC-56 PAY-9 — MONEY WAITING TOO LONG PAGES SOMEBODY.
//
// Moved here from apps/api/src/modules/payments/jobs/payout-queue-monitor.job.ts, which was written, documented in the
// payments README as a "monitoring job", and NEVER SCHEDULED by anything — so a payout stuck 'queued' (the executor is
// not draining) or 'processing' (the gateway never confirmed) rotted silently. It now runs on the worker's leader-locked
// scheduler and exports gauges that ops/alerts/payout-alerts.yml pages on.
//
// TWO CORRECTIONS OVER THE ORIGINAL, both of which would have paged falsely every day once batches exist:
//   • "queued too long" counts only payouts the executor is ALLOWED to claim — the same predicate as
//     PayoutRepository.claimQueued (apps/api/src/modules/payments/repositories/payout.repository.ts). A payout waiting
//     for a checker's approval is the 0114 gate working, not a stall. NO GAUGE COUNTS IT TODAY: an earlier version of this
//     comment (and of the runbook) cited a `kv_payouts_awaiting_approval` gauge that never existed (PC-56 FOLLOW-2b, P5).
//   • "processing too long" is measured from when it entered processing (updated_at — set by the claim, and by every
//     later status change), not from created_at, so a payout that legitimately waited for approval is not born stuck.
//
// PC-56 FOLLOW-2b · THE MONITOR HAD FALLEN BEHIND THE CLAIM AND PAGED FALSELY (survey_follow2 item 6). FOLLOW-1a (0257)
// added three conditions to claimQueued — the batch's `execute_at` is due, the destination passes the ₹1 gate
// (`kv_payout_destination_verified`), and a requeued payout's `next_retry_at` backoff has passed — and this CTE kept the
// pre-0257 predicate. Every payout the gate correctly HOLDS was therefore counted "ready to send and not draining" after
// 15 minutes, and paged PayoutQueueNotDraining. Now:
//   • QUEUED_PAYOUT_GATES_SQL evaluates claimQueued's four conditions, word for word, once per queued payout. Only a payout
//     passing all four is `claimable`; only a claimable payout can be "stuck". Its clock starts when the LAST gate opened:
//     created, approved/decided, the batch's execute_at, the retry backoff's end.
//   • a held payout is counted, per reason, in `kv_payout_held{reason}` and `kv_payout_oldest_held_minutes{reason}` —
//     destination_not_verified, batch_not_due, retry_backoff. Each reason is counted on its own: a payout blocked by two
//     gates appears under both, because each is a separate thing a person must clear. Every reason is exported every
//     tick, zeros included, so an alert never reads a stale series.
//   • the step is kept honest by apps/api/src/modules/payments/__tests__/follow2b-payout-monitor-parity.integration.spec.ts,
//     which runs THIS fragment and the real claimQueued against the same fixtures and requires them to agree.
// Read-only: it MOVES NO MONEY, changes no payout and writes no row. pg-native, bounded (aggregates only). Runs as kv_relay,
// which holds EXECUTE on kv_payout_destination_verified (0257 §257.1) and no privilege on bank_accounts.
import { Job, JobCtx } from './index';

/** The executor runs every 5 minutes; three missed ticks means it is not draining. */
export const QUEUED_SLA_MINUTES = 15;
/** RazorpayX confirms by webhook within minutes; two hours without one means the webhook was lost. */
export const PROCESSING_SLA_MINUTES = 120;

/** The reasons a queued payout is HELD by a gate (the gate working, not a stall). Exported every tick, zeros included. */
export const HELD_REASONS = ['destination_not_verified', 'batch_not_due', 'retry_backoff'] as const;
export type HeldReason = (typeof HELD_REASONS)[number];

/** One row per QUEUED payout: claimQueued's four conditions (the claim's own words), the verdict, and the clocks.
 *  Must stay in step with PayoutRepository.claimQueued — the parity integration spec runs both on the same fixtures. */
export const QUEUED_PAYOUT_GATES_SQL = `
  SELECT g.id, g.created_at, g.ready_at,
         (g.batch_ok AND g.destination_ok AND g.retry_ok AND g.purpose_ok) AS claimable,
         NOT g.destination_ok AS held_destination_not_verified,
         g.batch_not_due      AS held_batch_not_due,
         NOT g.retry_ok       AS held_retry_backoff
    FROM (
      SELECT p.id, p.created_at,
             GREATEST(p.created_at, COALESCE(b.approved_at, p.created_at), b.decided_at, b.execute_at, p.next_retry_at) AS ready_at,
             -- claimQueued: unbatched, or inside an approved/executing batch whose execute_at is due
             COALESCE(p.batch_id IS NULL
                      OR (b.status IN ('approved','executing') AND (b.execute_at IS NULL OR b.execute_at <= now())), false) AS batch_ok,
             -- claimQueued: the destination passes the ₹1 gate (0257's definer lookup)
             COALESCE(kv_payout_destination_verified(p.bank_account_id), false) AS destination_ok,
             -- claimQueued: a requeued payout waits out its backoff
             (p.next_retry_at IS NULL OR p.next_retry_at <= now()) AS retry_ok,
             -- claimQueued: a rides_batch purpose is never claimed unbatched
             (p.batch_id IS NOT NULL
              OR NOT EXISTS (SELECT 1 FROM lookup_values lv
                              WHERE lv.id = p.purpose_id AND COALESCE((lv.meta->>'rides_batch')::boolean, false))) AS purpose_ok,
             -- held only by the clock: the batch is approved but its execute_at has not come
             COALESCE(p.batch_id IS NOT NULL AND b.status IN ('approved','executing') AND b.execute_at > now(), false) AS batch_not_due
        FROM payouts p
        LEFT JOIN payout_batches b ON b.id = p.batch_id
       WHERE p.status = 'queued'
    ) g`;

const mins = (expr: string) => `COALESCE(floor(EXTRACT(EPOCH FROM (now() - ${expr})) / 60), 0)::text`;

export const payoutQueueMonitorJob: Job = {
  name: 'payout-queue-monitor',
  intervalSec: 300,
  async run({ client, metrics }: JobCtx) {
    const r = await client.query<Record<string, string>>(
      `WITH gates AS (${QUEUED_PAYOUT_GATES_SQL})
       SELECT
         (SELECT count(*) FROM gates WHERE claimable AND ready_at < now() - make_interval(mins => $1))::text AS queued_stuck,
         (SELECT count(*) FROM payouts
           WHERE status = 'processing' AND updated_at < now() - make_interval(mins => $2))::text AS processing_stuck,
         (SELECT ${mins('min(ready_at)')} FROM gates WHERE claimable) AS oldest_claimable_mins,
         (SELECT count(*) FROM gates WHERE held_destination_not_verified)::text AS held_destination_not_verified,
         (SELECT count(*) FROM gates WHERE held_batch_not_due)::text            AS held_batch_not_due,
         (SELECT count(*) FROM gates WHERE held_retry_backoff)::text            AS held_retry_backoff,
         (SELECT ${mins('min(created_at)')} FROM gates WHERE held_destination_not_verified) AS oldest_held_destination_not_verified,
         (SELECT ${mins('min(created_at)')} FROM gates WHERE held_batch_not_due)            AS oldest_held_batch_not_due,
         (SELECT ${mins('min(created_at)')} FROM gates WHERE held_retry_backoff)            AS oldest_held_retry_backoff`,
      [QUEUED_SLA_MINUTES, PROCESSING_SLA_MINUTES]);
    const row = r.rows[0] ?? {};
    const n = (k: string) => Number(row[k] ?? 0);

    metrics.setGauge('kv_payout_queued_stuck', n('queued_stuck'));
    metrics.setGauge('kv_payout_processing_stuck', n('processing_stuck'));
    metrics.setGauge('kv_payout_oldest_claimable_minutes', n('oldest_claimable_mins'));
    for (const reason of HELD_REASONS) {
      metrics.setGauge('kv_payout_held', n(`held_${reason}`), { reason });
      metrics.setGauge('kv_payout_oldest_held_minutes', n(`oldest_held_${reason}`), { reason });
    }

    // No per-tick row: at one every 5 minutes it would grow ops_job_runs by ~105k rows a year with no reader and no
    // retention rule. The gauges are the signal; Prometheus keeps the trend.
  },
};
