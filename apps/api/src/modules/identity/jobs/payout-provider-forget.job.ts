// modules/identity/jobs/payout-provider-forget.job.ts · PC-56 KYC-1c (D-18) · THE PAYOUT PROVIDER FORGETS AN ERASED PERSON.
//
// The erasure executor (0245, extended by 0256) destroys our vault reference and, for every bank account that held a RazorpayX fund
// account (`fa_…`), queues one `payout_provider_erasures` row (pending, carrying the provider id only while pending). This job:
//   1. takes due pending rows (bounded), PATCHes each fund account `{ "active": false }` through FUND_ACCOUNT_DEACTIVATOR;
//   2. records the outcome on the row: `deactivated` · `already_gone` ("is not a valid id") · `provider_refused` (another 4xx — final) —
//      the provider id is cleared in the same UPDATE (CHECK ck_ppe_ref_only_while_pending; only its SHA-256 stays) — or, on a retryable
//      failure, attempts+1, a code, and the next try backed off (5 min → 24 h);
//   3. for every erasure whose rows are now all final, calls kv_payout_forget_close (0256, SECURITY DEFINER) which writes the evidence
//      into dsr_erasure_actions: `razorpayx_fund_accounts` (deactivated, or refused if any was refused) and `razorpayx_contacts`
//      (REFUSED by name — `contact_deactivation_undocumented`: RazorpayX documents no contact deactivation).
// Runs on the runner's kv_relay pool (BYPASSRLS — erasure crosses tenants; the table has no tenant column). kv_relay may UPDATE only the
// outcome columns (0256 grants; trigger trg_ppe_moves keeps identity fields fixed and a final row final). Registered unconditionally:
// erasure is a statutory right with no kill-switch (0214/0223/0245 precedent). DEGRADE, NEVER DIE: a provider outage leaves rows
// pending with a code and is counted — never thrown.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import type { Metrics } from '../../../core/observability/metrics';
import { DeactivationOutcome, FundAccountDeactivator } from '../gateway/fund-account-deactivation.port';

export const PAYOUT_PROVIDER_FORGET_JOB = 'identity-payout-provider-forget';
export const PAYOUT_FORGET_BATCH = 50;

/** Backoff before the next try after `attempts` failures: 5 min, 10, 20, … capped at 24 h. */
export function forgetBackoffSeconds(attempts: number): number {
  return Math.min(300 * 2 ** Math.max(0, attempts - 1), 86_400);
}

export interface ForgetReport { tried: number; deactivated: number; alreadyGone: number; refused: number; retry: number; closed: number }

export class PayoutProviderForgetJob implements ScheduledJob {
  readonly name = PAYOUT_PROVIDER_FORGET_JOB;
  private readonly log = new Logger(PayoutProviderForgetJob.name);
  constructor(readonly intervalMs: number, private readonly deactivator: FundAccountDeactivator, private readonly metrics?: Metrics) {}

  async sweep(pool: Pool): Promise<ForgetReport> {
    const rep: ForgetReport = { tried: 0, deactivated: 0, alreadyGone: 0, refused: 0, retry: 0, closed: 0 };
    const due = await pool.query<{ id: string; request_id: string; fund_account_ref: string; attempts: number }>(
      `SELECT id, request_id, fund_account_ref, attempts
         FROM payout_provider_erasures
        WHERE status = 'pending' AND provider_code = $1 AND next_attempt_at <= now()
        ORDER BY next_attempt_at, id
        LIMIT ${PAYOUT_FORGET_BATCH}`, [this.deactivator.providerCode]);
    const touched = new Set<string>();
    for (const row of due.rows) {
      rep.tried++;
      let out: DeactivationOutcome;
      try { out = await this.deactivator.deactivate(row.fund_account_ref); }
      catch { out = { kind: 'retry', code: 'adapter_error' }; }
      if (out.kind === 'retry') {
        const attempts = row.attempts + 1;
        await pool.query(
          `UPDATE payout_provider_erasures
              SET attempts = $2, last_error = $3, next_attempt_at = now() + make_interval(secs => $4)
            WHERE id = $1 AND status = 'pending'`, [row.id, attempts, out.code, forgetBackoffSeconds(attempts)]);
        rep.retry++;
      } else {
        const status = out.kind === 'deactivated' ? 'deactivated' : out.kind === 'already_gone' ? 'already_gone' : 'provider_refused';
        await pool.query(
          `UPDATE payout_provider_erasures
              SET status = $2, fund_account_ref = NULL, resolved_at = now(), attempts = attempts + 1, last_error = $3
            WHERE id = $1 AND status = 'pending'`, [row.id, status, out.kind === 'refused' ? out.code : null]);
        if (out.kind === 'deactivated') rep.deactivated++; else if (out.kind === 'already_gone') rep.alreadyGone++; else rep.refused++;
        touched.add(row.request_id);
      }
      this.metrics?.inc('kv_payout_forget_total', { outcome: out.kind });
    }
    for (const requestId of touched) {
      const c = await pool.query<{ closed: boolean }>(`SELECT kv_payout_forget_close($1) AS closed`, [requestId]);
      if (c.rows[0]?.closed) rep.closed++;
    }
    return rep;
  }

  async run(pool: Pool): Promise<void> {
    const r = await this.sweep(pool);
    if (r.tried) this.log.log(`${this.name}: ${r.tried} tried · ${r.deactivated} deactivated · ${r.alreadyGone} already gone · ${r.refused} refused · ${r.retry} to retry · ${r.closed} erasure(s) closed`);
  }
}
