// modules/memberships/jobs/membership-renewals.job.ts
// The membership LAPSE clock (kv_relay claim, kv_app transitions). It does NOT auto-charge a renewal — auto-debiting a wallet needs a
// stored mandate/consent (deferred). Renewal is member-initiated (UserMembershipService.renew). The clock only moves the status.
//
// PC-56 FOLLOW-11 R-1 (FOLLOW-7 S-4) · BUILT, DARK, BEHIND `membership_auto_lapse` (0269, seeded OFF). The founder handed the rule over;
// the lead decided it as product owner, for the founder to confirm or reopen:
//   • a membership whose `current_period_end` has passed moves active → past_due the day after (UTC date);
//   • past_due → expired after MEMBERSHIP_GRACE_DAYS (7: lapses on day 8); a renewal during grace returns it to active;
//   • every move goes through user-membership.state.ts (`lapseStepFor` + `assertTransition`, Law 5) and sends ONE notice through the
//     outbox (`memberships.past_due` → membership.past_due, `memberships.expired` → membership.lapsed; Law 4, copy en/hi/gu).
// Until FOLLOW-11 this class was "instantiated by apps/worker" — nothing ever did (FOLLOW-7 S-4), and kv_relay held nothing on
// user_memberships, so no paid membership has ever lapsed. `MembershipLapseClock` below is a provider-registered `ScheduledJob`
// (memberships.module.ts) at the cadence table's `membership-lapse` row, on the runner's kv_relay pool. 0269 grants kv_relay SELECT on
// exactly the five columns `findDueForLapse` reads; the transition itself is UserMembershipService.lapse, as kv_app, under RLS.
// THE FLAG IS READ FIRST: while it is OFF the clock opens no kv_relay connection and runs no query, and says so by name.
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { MEMBERSHIP_GRACE_DAYS } from '../domain/user-membership.state';
import { UserMembershipRepository } from '../repositories/user-membership.repository';
import { UserMembershipService } from '../services/user-membership.service';

export const MEMBERSHIP_LAPSE_JOB = 'membership-lapse';
/** PC-56 FOLLOW-11 R-1: the kill-switch (0269, OFF). A platform flag: read without a tenant (`isEnabled(key)`), so only an untargeted
 *  100 % rollout turns it on. */
export const MEMBERSHIP_AUTO_LAPSE_FLAG = 'membership_auto_lapse';

export interface MembershipLapseResult { switchedOff: boolean; pastDue: number; lapsed: number; unchanged: number; failed: number }

export class MembershipRenewalsJob {
  constructor(private readonly systemPool: Pool, private readonly repo: UserMembershipRepository, private readonly memberships: UserMembershipService,
              private readonly flags: FlagsService) {}

  async run(now: Date = new Date(), limit = 200): Promise<MembershipLapseResult> {
    if (!(await this.flags.isEnabled(MEMBERSHIP_AUTO_LAPSE_FLAG))) return { switchedOff: true, pastDue: 0, lapsed: 0, unchanged: 0, failed: 0 };
    const todayIso = now.toISOString().slice(0, 10);
    const client = await this.systemPool.connect();
    let due: Array<{ id: string; tenantId: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: 'system' };
      due = await this.repo.findDueForLapse(tx, todayIso, MEMBERSHIP_GRACE_DAYS, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    let pastDue = 0, lapsed = 0, unchanged = 0, failed = 0;
    for (const d of due) {
      try {
        const to = await this.memberships.lapse(d.tenantId, d.id, todayIso);
        if (to === 'past_due') pastDue++; else if (to === 'expired') lapsed++; else unchanged++;
      } catch { failed++; }
    }
    return { switchedOff: false, pastDue, lapsed, unchanged, failed };
  }
}

/** PC-56 FOLLOW-11 R-1: the job as a registered `ScheduledJob` — the interval is the cadence table's (`cadenceOf('membership-lapse')`,
 *  never a literal here); `tick` is the testable seam (the live spec passes a kv_relay pool and a chosen day). */
export class MembershipLapseClock implements ScheduledJob {
  readonly name = MEMBERSHIP_LAPSE_JOB;
  private readonly log = new Logger(MembershipLapseClock.name);
  constructor(readonly intervalMs: number, private readonly repo: UserMembershipRepository, private readonly memberships: UserMembershipService,
              private readonly flags: FlagsService) {}
  tick(pool: Pool, now: Date = new Date()): Promise<MembershipLapseResult> {
    return new MembershipRenewalsJob(pool, this.repo, this.memberships, this.flags).run(now);
  }
  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) this.log.log(`${this.name}: skipped: ${MEMBERSHIP_AUTO_LAPSE_FLAG} OFF`);
    else if (r.pastDue + r.lapsed + r.failed > 0) this.log.log(`${this.name}: ${r.pastDue} past due, ${r.lapsed} lapsed, ${r.failed} failed`);
  }
}
