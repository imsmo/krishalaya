// modules/identity/jobs/bank-validation-poll.job.ts · PC-56 KYC-1b (E-3) · THE POLL FALLBACK FOR THE ₹1 CHECK.
// A check still `created` after `kyc.bank_validation.poll_after_minutes` (no webhook arrived) is fetched by id
// (GET /v1/fund_accounts/validations/:id, documented) and applied through the same state machine as the webhook. Registered in
// SCHEDULED_JOB_REGISTRY (advisory-locked per tick); reads only `tenants` on the runner's pool and acts per tenant in kv_app's unit of
// work under RLS (the 11b pattern). DEGRADE, NEVER DIE: a vendor outage is counted and logged by number, never thrown.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { BankValidationService } from '../services/bank-validation.service';

export const BANK_VALIDATION_POLL_JOB = 'identity-bank-validation-poll';

export class BankValidationPollJob implements ScheduledJob {
  readonly name = BANK_VALIDATION_POLL_JOB;
  private readonly log = new Logger(BankValidationPollJob.name);
  constructor(readonly intervalMs: number, private readonly svc: BankValidationService) {}

  async sweep(pool: Pool): Promise<{ tenants: number; checked: number; applied: number; failed: number }> {
    const r = await pool.query(`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`);
    let checked = 0, applied = 0, failed = 0;
    for (const { id } of r.rows as Array<{ id: string }>) {
      const out = await this.svc.pollTenant(id).catch(() => ({ checked: 0, applied: 0, failed: 1 }));
      checked += out.checked; applied += out.applied; failed += out.failed;
    }
    return { tenants: r.rows.length, checked, applied, failed };
  }

  async run(pool: Pool): Promise<void> {
    const r = await this.sweep(pool);
    if (r.checked || r.failed) this.log.log(`${this.name}: ${r.checked} checked, ${r.applied} applied, ${r.failed} failed across ${r.tenants} tenant(s)`);
  }
}
