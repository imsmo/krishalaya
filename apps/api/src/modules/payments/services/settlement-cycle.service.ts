// modules/payments/services/settlement-cycle.service.ts · W147's "Close current cycle" (PC-56 TENANT-4c).
// ensure → request (settlement.close) → approve by a DIFFERENT person → generate, resumably → closed.
//
// FIFTH maker-checker site inside a tenant's console (0139 refunds, 0140 credit notes riding it, 0141 charge
// changes, 0143 payout batches). What is signed here is a PERIOD: a fortnight of trade turning into
// documents a member will hold and a bank manager will read.
//
// PC-56 FOLLOW-11 R-3 · SETTLEMENT STATEMENTS BY CYCLE, DARK BEHIND `settlement_cycles` (0144's row, OFF; per tenant). MONEY-ADJACENT —
// Law 9: an approved close issues settlement STATEMENTS (documents). Nothing here creates a ledger row, a wallet move or a payout.
//   • ONE OWNER PER LINE. OFF for the tenant → every act below (request, decide, generate, return) refuses SETTLEMENT_CYCLES_OFF and the
//     nightly kv_relay job statements the tenant's lines as before. ON → cycles own the lines and the nightly job skips the tenant
//     (settlement-statements.cadence-job.ts). A line is linked once (`statement_id IS NULL` under FOR UPDATE), so it is never in two.
//   • NO DEAD END. getById / sellersInPeriod read through the tenancy context (FOLLOW-4's STOP). Generation is resumable (50 sellers a
//     pass, idempotent per seller). A pass that does not finish leaves the cycle `closing` with last_generation_error + a time (0269); a
//     holder of settlement.close may return it to `pending_close` with a reason (audited, through domain/settlement-cycle.ts) so a second
//     person re-approves it, and the next pass resumes.
import { addDays } from '../../../core/jobs/date-window';
import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork, type TxContext } from '../../../core/database/unit-of-work';
import { METRICS, Metrics } from '../../../core/observability/metrics';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { DomainError, ForbiddenError } from '../../../shared/errors/app-error';
import { SettlementCycleRepository, type CycleRow } from '../repositories/settlement-cycle.repository';
import { SettlementStatementService } from './settlement-statement.service';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import {
  DEFAULT_CYCLE_LENGTH, NOTE_FLOOR, approveRefusal, assertTransition, generationErrorOf, isCompletable, isCycleLength, periodFor,
  progressOf, rejectRefusal, requestRefusal, returnRefusal, type CycleLength,
} from '../domain/settlement-cycle';

/** PC-56 FOLLOW-11 R-3: the per-tenant switch (0144's row, OFF). ON for a tenant = cycles own its settlement lines. */
export const SETTLEMENT_CYCLES_FLAG = 'settlement_cycles';

const CYCLE_LENGTH_KEY = 'settlements.cycle_length';
/** How many sellers one generation pass handles. Bounded (Law 5) and RESUMABLE: the pass is called again
 *  until the cycle completes, which is what makes a 100,000-seller close possible at all. */
export const GENERATION_BATCH = 50;

export class SettlementCycleServiceError extends DomainError {}

export interface CycleView extends CycleRow { progress: ReturnType<typeof progressOf> }

@Injectable()
export class SettlementCycleService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(METRICS) private readonly metrics: Metrics,
    private readonly audit: AuditWriter,
    private readonly repo: SettlementCycleRepository,
    private readonly statements: SettlementStatementService,
    private readonly flags: FlagsService,
  ) {}

  /** FOLLOW-11 R-3: every act that moves a cycle toward statements refuses BY NAME while the tenant's cycles are switched off — the
   *  nightly job owns its lines then, and a cycle generating beside it would make two owners. */
  private async assertCyclesOn(tenantId: string): Promise<void> {
    if (!(await this.flags.isEnabled(SETTLEMENT_CYCLES_FLAG, { tenantId }))) {
      throw new SettlementCycleServiceError('SETTLEMENT_CYCLES_OFF', 'settlement cycles are switched off for this organisation; statements are issued nightly', 409);
    }
  }

  private async cycleLength(tx: TxContext, tenantId: string): Promise<CycleLength> {
    const r = await tx.query<{ value: unknown }>(`SELECT value FROM tenant_settings WHERE tenant_id=$1 AND key=$2`, [tenantId, CYCLE_LENGTH_KEY]);
    const raw = r.rows[0]?.value;
    return isCycleLength(raw) ? raw : DEFAULT_CYCLE_LENGTH;
  }

  /** The tenant's live cycle, opened if this is the first time anybody looked. Opening a cycle is not a
   *  decision — the period exists whether or not the console was visited. */
  async ensureLive(tenantId: string, actorUserId: string, now = new Date()): Promise<CycleView> {
    const existing = await this.repo.live(tenantId);
    if (existing) return { ...existing, progress: progressOf(existing) };
    const row = await this.uow.run(tenantId, async (tx) => {
      const period = periodFor(now, await this.cycleLength(tx, tenantId));
      return this.repo.ensureOpen(tx, tenantId, period);
    }, { userId: actorUserId });
    return { ...row, progress: progressOf(row) };
  }

  /** W147's button, step one. The period must have ENDED and there must be sellers to settle — a cycle
   *  closed over nobody produces a status claiming a settlement that did not happen. */
  async requestClose(tenantId: string, actorUserId: string, cycleId: string, ip: string | null, now = new Date()): Promise<CycleView> {
    await this.assertCyclesOn(tenantId);
    return this.uow.run(tenantId, async (tx) => {
      const c = await this.repo.getForUpdate(tx, tenantId, cycleId);
      if (!c) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_FOUND', 'cycle not found', 404);
      const counts = await this.repo.countSellersInPeriod(tx, tenantId, { startIso: c.periodStart, endIso: c.periodEnd });
      const refusal = requestRefusal({ ...c, sellersExpected: c.sellersExpected, statementsGenerated: c.statementsGenerated }, counts.sellers, now);
      if (refusal) throw new SettlementCycleServiceError(refusal, refusal, 409, { cycleId, sellers: counts.sellers, periodEnd: c.periodEnd });

      const ok = await this.repo.requestClose(tx, tenantId, cycleId, actorUserId);
      if (!ok) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_OPEN', 'this cycle is no longer open', 409, { cycleId });
      await this.audit.write(tx, {
        tenantId, actorUserId, action: 'settlement.cycle_close_requested', entityType: 'settlement_cycle', entityId: cycleId,
        newValue: { periodStart: c.periodStart, periodEnd: c.periodEnd, sellers: counts.sellers, grossMinor: counts.grossMinor.toString() }, ip,
      });
      const after = await this.repo.getForUpdate(tx, tenantId, cycleId);
      return { ...after!, progress: progressOf(after!) };
    }, { userId: actorUserId });
  }

  /** Step two: a DIFFERENT person signs, and the expected seller count is frozen with the signature so
   *  progress is measured against what was true when they signed. */
  async decideClose(
    tenantId: string, actorUserId: string, cycleId: string,
    input: { decision: 'approved' | 'rejected'; note?: string }, ip: string | null,
  ): Promise<CycleView> {
    await this.assertCyclesOn(tenantId);
    return this.uow.run(tenantId, async (tx) => {
      const c = await this.repo.getForUpdate(tx, tenantId, cycleId);
      if (!c) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_FOUND', 'cycle not found', 404);
      const note = (input.note ?? '').trim();

      if (input.decision === 'rejected') {
        const refusal = rejectRefusal(c, note);
        if (refusal) throw new SettlementCycleServiceError(refusal, refusal, 409, { cycleId, noteFloor: NOTE_FLOOR });
        const ok = await this.repo.rejectClose(tx, tenantId, cycleId, actorUserId, note);
        if (!ok) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_PENDING', 'this cycle was already decided', 409, { cycleId });
        // The period is still live and still needs settling, so the cycle returns to open rather than
        // becoming a dead row a tenant cannot act on. The rejection stays in the audit trail.
        await this.repo.reopen(tx, tenantId, cycleId);
        await this.audit.write(tx, { tenantId, actorUserId, action: 'settlement.cycle_close_rejected', entityType: 'settlement_cycle', entityId: cycleId, newValue: { note }, ip });
      } else {
        const refusal = approveRefusal(c, actorUserId);
        if (refusal) {
          throw refusal === 'SETTLEMENT_CYCLE_CHECKER_IS_REQUESTER'
            ? new ForbiddenError('You requested this close — a different person must approve it', { code: refusal })
            : new SettlementCycleServiceError(refusal, refusal, 409, { cycleId });
        }
        const counts = await this.repo.countSellersInPeriod(tx, tenantId, { startIso: c.periodStart, endIso: c.periodEnd });
        // FOLLOW-11 R-3: a RE-approval (after a return to pending_close) counts the statements this cycle already issued as well as the
        // sellers still open, so `closed` still means every seller of the cycle has a statement — not only the remainder.
        const already = await this.repo.statementsInCycle(tx, tenantId, cycleId);
        const ok = await this.repo.approveClose(tx, tenantId, cycleId, actorUserId, counts.sellers + already, note || null);
        if (!ok) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_PENDING', 'this cycle was already decided', 409, { cycleId });
        await this.audit.write(tx, {
          tenantId, actorUserId, action: 'settlement.cycle_close_approved', entityType: 'settlement_cycle', entityId: cycleId,
          newValue: { sellersExpected: counts.sellers + already, alreadyStatemented: already, grossMinor: counts.grossMinor.toString() }, ip,
        });
        this.metrics.inc('payments.settlement_cycle_approved', { tenant: tenantId });
      }
      const after = await this.repo.getForUpdate(tx, tenantId, cycleId);
      return { ...after!, progress: progressOf(after!) };
    }, { userId: actorUserId });
  }

  /** ONE BOUNDED, RESUMABLE PASS of generation. This is the honest replacement for W147's "generates 186
   *  statements ... atomically": each seller's statement is its own ACID transaction (the existing,
   *  idempotent `SettlementStatementService.generate`), the pass is bounded, and the cycle's counters are
   *  recomputed from the rows afterwards. A crash at seller 99,000 resumes; it does not roll back a month.
   *  Called by the console (so an operator can watch it finish) and by the worker. */
  async generatePass(tenantId: string, actorUserId: string, cycleId: string, ip: string | null): Promise<CycleView & { generatedNow: number; failed: number }> {
    await this.assertCyclesOn(tenantId);
    const c = await this.repo.getById(tenantId, cycleId);
    if (!c) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_FOUND', 'cycle not found', 404);
    if (c.status !== 'closing') throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_CLOSING', 'only an approved close generates statements', 409, { status: c.status });

    try {
      const sellers = await this.repo.sellersInPeriod(tenantId, { startIso: c.periodStart, endIso: c.periodEnd }, GENERATION_BATCH);
      // Exclusive end: the statement service takes [from, to), and the cycle's last DAY must be included.
      // PC-56 FOLLOW-14 F13-1: INDIA calendar days (basis `ist_day`: midnight IST in SQL), the same days sellersInPeriod counted. Until
      // FOLLOW-14 this passed UTC midnights while the seller count used the session TimeZone — two different days on an IST server.
      const from = c.periodStart;
      const to = addDays(c.periodEnd, 1);

      let generatedNow = 0;
      let failed = 0;
      let firstFailureCode: string | null = null;
      for (const s of sellers) {
        try {
          const row = await this.statements.generate(tenantId, s.sellerUserId, from, to, actorUserId, ip, 'ist_day');
          await this.uow.run(tenantId, async (tx) => {
            await tx.query(`UPDATE settlement_statements SET cycle_id=$3 WHERE id=$2 AND tenant_id=$1 AND cycle_id IS NULL`, [tenantId, row.id, cycleId]);
          }, { userId: actorUserId });
          generatedNow += 1;
        } catch (e) {
          // One seller's statement failing must never stop the cycle: the remainder is visible on the screen
          // and the next pass retries it. Counted, never swallowed silently — and its CODE is recorded on the cycle (FOLLOW-11 R-3).
          failed += 1;
          firstFailureCode ??= codeOf(e);
          this.metrics.inc('payments.settlement_statement_failed', { tenant: tenantId });
        }
      }

      const after = await this.uow.run(tenantId, async (tx) => {
        await this.repo.recount(tx, tenantId, cycleId);
        const row = (await this.repo.getForUpdate(tx, tenantId, cycleId))!;
        const completable = isCompletable(row);
        await this.repo.recordGenerationOutcome(tx, tenantId, cycleId,
          completable ? null : generationErrorOf({ sellersVisited: sellers.length, failed, firstFailureCode, completable }));
        if (completable) {
          assertTransition(row.status, 'closed');
          await this.repo.markClosed(tx, tenantId, cycleId);
          await this.audit.write(tx, { tenantId, actorUserId, action: 'settlement.cycle_closed', entityType: 'settlement_cycle', entityId: cycleId, newValue: { statements: row.statementsGenerated }, ip });
        }
        return (await this.repo.getForUpdate(tx, tenantId, cycleId))!;
      }, { userId: actorUserId });

      return { ...after, progress: progressOf(after), generatedNow, failed };
    } catch (e) {
      // A pass that dies outright (not one seller — the pass) still leaves the cycle saying so, with a time. Best-effort: the original
      // error is what the caller sees.
      await this.uow.run(tenantId, (tx) => this.repo.recordGenerationOutcome(tx, tenantId, cycleId, `SETTLEMENT_GENERATION_PASS_FAILED (${codeOf(e)})`),
        { userId: actorUserId }).catch(() => undefined);
      throw e;
    }
  }

  /** PC-56 FOLLOW-11 R-3 · NO DEAD END: a holder of settlement.close returns a `closing` cycle to `pending_close`, with a reason, to retry
   *  the approval (domain/settlement-cycle.ts `returnRefusal` + `assertTransition`, Law 5; audited). The statements already issued stay
   *  issued and linked; the re-approval (a different person) re-freezes the expected count over the whole cycle. */
  async returnToApproval(tenantId: string, actorUserId: string, cycleId: string, input: { reason: string }, ip: string | null): Promise<CycleView> {
    await this.assertCyclesOn(tenantId);
    return this.uow.run(tenantId, async (tx) => {
      const c = await this.repo.getForUpdate(tx, tenantId, cycleId);
      if (!c) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_FOUND', 'cycle not found', 404);
      const reason = (input.reason ?? '').trim();
      const refusal = returnRefusal(c, reason);
      if (refusal) throw new SettlementCycleServiceError(refusal, refusal, 409, { cycleId, noteFloor: NOTE_FLOOR });
      assertTransition(c.status, 'pending_close');
      const ok = await this.repo.returnToApproval(tx, tenantId, cycleId, actorUserId);
      if (!ok) throw new SettlementCycleServiceError('SETTLEMENT_CYCLE_NOT_CLOSING', 'this cycle is no longer generating', 409, { cycleId });
      await this.audit.write(tx, {
        tenantId, actorUserId, action: 'settlement.cycle_returned_to_approval', entityType: 'settlement_cycle', entityId: cycleId,
        newValue: { reason, statementsGenerated: c.statementsGenerated, sellersExpected: c.sellersExpected, lastGenerationError: c.lastGenerationError }, ip,
      });
      const after = (await this.repo.getForUpdate(tx, tenantId, cycleId))!;
      return { ...after, progress: progressOf(after) };
    }, { userId: actorUserId });
  }
}

/** The refusal code of a failed seller statement (a DomainError's code), or a fixed word — never the message, which may carry data. */
function codeOf(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,80}$/.test(code) ? code : 'UNEXPECTED';
}
