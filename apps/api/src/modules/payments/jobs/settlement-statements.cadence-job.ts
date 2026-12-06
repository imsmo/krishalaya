// modules/payments/jobs/settlement-statements.cadence-job.ts
// KV-BL-P0-9-follow-on — wraps the existing (previously-unwired) SettlementStatementsJob as a
// `ScheduledJob` so `core/jobs/jobs.runner.ts` can run it on a nightly cadence inside apps/api. See
// `settlement-statements.job.ts` for the job itself (unchanged — this class only supplies the [from, to)
// window + wires it into the runner; nothing about the job's own logic/idempotency changes).
//
// WHY THIS IS PILOT-RELEVANT (not GA-deferred): settlement_statements backs the seller wallet-statement
// screen (Screen-Data-Catalog #21/59) and the direct-orders flow (payments/orders — always-ON core
// modules, unlike auctions/dairy/fintech which are OFF for the pilot) already writes settlement_lines
// per completed order via OrderCompletedHandler. Without this job those lines would accumulate forever
// and a seller's wallet-statement screen would show nothing — the domain logic already exists
// (SettlementStatementService.generate, idempotent per seller+period) and was simply never scheduled.
//
// PC-56 FOLLOW-11 R-3: the run SKIPS every tenant for which `settlement_cycles` is ON (cycles own its lines — never both). With the flag
// OFF, as seeded, the run is unchanged.
//
// PC-56 FOLLOW-13 T-1 · HONEST AND DARK, BEHIND `settlement_statements_nightly` (0270, seeded OFF). MONEY-ADJACENT (documents only; Law 9).
//   • THE ACTOR. This class passed `'system-scheduled-job'`; `AuditWriter` maps only `'system'` to a NULL actor, so every
//     `settlement.statement_generated` audit INSERT failed (`invalid input syntax for type uuid`), every statement rolled back, and the
//     nightly cadence had NEVER issued one (FOLLOW-11 Finding 1). It now passes `SYSTEM_ACTOR` ('system'), the job's own default and the
//     writer's one system name — the row records actor NULL, role `system`. Fixed HERE, not in AuditWriter: one caller was wrong, and
//     widening the writer's name set would let any future string that merely looks systemic hide a missing human actor.
//   • THE FLAG IS READ FIRST. While it is OFF the tick opens no connection and runs no query (no seller is read, no statement or audit
//     row is attempted), and says so by name: `switchedOff` and the log line "skipped: settlement_statements_nightly OFF". A platform
//     flag, read without a tenant: only an untargeted 100 % rollout turns it on.
//   • NEVER BOTH (FOLLOW-11) still holds with the flag ON: a tenant whose `settlement_cycles` is ON is skipped — per tenant, the cycle
//     close and this nightly job are alternatives. Pre-check before ON: db/scripts/report-settlement-statements-nightly.js (read-only).
//
// PC-56 FOLLOW-14 F13-1 · THE SETTLEMENT DAY IS THE INDIA CALENDAR DAY (MONEY-ADJACENT, documents only; Law 9 by the lead). "Yesterday"
//   is yesterday's IST day (`previousIstDayWindow`), and its edges are midnight IST in SQL (`AT TIME ZONE 'Asia/Kolkata'`, basis
//   `ist_day`) — until FOLLOW-14 they were midnight in the DATABASE SESSION's TimeZone (FOLLOW-13 finding F13-1), so the same night
//   meant a different day on a UTC server and an IST one. A line at 18:29Z belongs to that IST day; one at 18:30Z to the next.
import { Injectable, Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import { ScheduledJob } from '../../../core/jobs/scheduled-job';
import { previousIstDayWindow } from '../../../core/jobs/date-window';
import { SettlementLineRepository } from '../repositories/settlement-line.repository';
import { SettlementStatementService } from '../services/settlement-statement.service';
import { SettlementStatementsJob } from './settlement-statements.job';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { SETTLEMENT_CYCLES_FLAG } from '../services/settlement-cycle.service';

/** PC-56 FOLLOW-13 T-1: the kill-switch (0270, OFF). A platform flag: read without a tenant (`isEnabled(key)`). */
export const SETTLEMENT_STATEMENTS_NIGHTLY_FLAG = 'settlement_statements_nightly';
/** The one actor name `AuditWriter` records as a system act (actor NULL, role `system`) — core/audit/audit.writer.ts SYSTEM_ACTOR. */
export const SYSTEM_ACTOR = 'system';

export interface SettlementStatementsNightlyResult { switchedOff: boolean; from: string; to: string; generated: number; skipped: number; failed: number }

@Injectable()
export class SettlementStatementsCadenceJob implements ScheduledJob {
  readonly name = 'settlement-statements';
  private readonly log = new Logger(SettlementStatementsCadenceJob.name);

  constructor(
    readonly intervalMs: number,
    private readonly lines: SettlementLineRepository,
    private readonly statements: SettlementStatementService,
    private readonly flags: FlagsService,
  ) {}

  /** Generates yesterday's (IST, FOLLOW-14) settlement statements for every tenant/seller with un-statemented
   *  lines. `pool` is the runner's shared kv_relay (BYPASSRLS) pool — the same role
   *  `SettlementStatementsJob`'s `systemPool` parameter expects, so this is unchanged from how
   *  apps/worker would have driven it, just triggered from apps/api's own timer instead.
   *  `tick` is the testable seam (the live spec passes a kv_relay pool and a chosen day). */
  async tick(pool: Pool, now: Date = new Date()): Promise<SettlementStatementsNightlyResult> {
    const { from, to } = previousIstDayWindow(now);
    if (!(await this.flags.isEnabled(SETTLEMENT_STATEMENTS_NIGHTLY_FLAG))) return { switchedOff: true, from, to, generated: 0, skipped: 0, failed: 0 };
    const job = new SettlementStatementsJob(pool, this.lines, this.statements,
      (tenantId) => this.flags.isEnabled(SETTLEMENT_CYCLES_FLAG, { tenantId }));
    const result = await job.run(from, to, SYSTEM_ACTOR);
    return { switchedOff: false, from, to, ...result };
  }

  async run(pool: Pool): Promise<void> {
    const r = await this.tick(pool);
    if (r.switchedOff) { this.log.log(`${this.name}: skipped: ${SETTLEMENT_STATEMENTS_NIGHTLY_FLAG} OFF`); return; }
    this.log.log(`settlement-statements cycle [${r.from}, ${r.to}): generated=${r.generated} skipped=${r.skipped} failed=${r.failed}`);
  }
}
