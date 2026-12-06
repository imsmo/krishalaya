// modules/payments/domain/payout-batch.state.ts
// Lifecycle of a payout BATCH (the bookkeeping envelope around a set of disbursements — a daily
// settlement run or a weekly ambassador run). The batch is NOT the money transaction of record (each
// payout's wallet move is its own ACID tx via the wallet boundary); the batch records how many
// payouts were grouped + the settled total, so a run is auditable and reconcilable.
//   open              — created by the platform sweep; payouts may still be claimed into it.
//   pending_approval  — PC-56 TENANT-4b: a TENANT batch a maker prepared, waiting on a checker (W146).
//   approved          — signed; the executor may disburse it once execute_at arrives.
//   rejected          — a checker declined it, with a reason. Terminal, and never executed.
//   expired           — the cut-off passed unapproved: the queue has moved on, so it rolls to a NEW
//                       batch rather than being signed against a list that no longer exists (W146).
//   executing  — disbursement of the claimed payouts is in progress.
//   executed   — the run finished; total_minor + count are final.
//   failed     — the run was abandoned before/while executing (operator/abort); reopened as a NEW batch.
import { DomainError } from '../../../shared/errors/app-error';

export const PAYOUT_BATCH_STATUSES = ['open', 'pending_approval', 'approved', 'rejected', 'expired', 'executing', 'executed', 'failed'] as const;
export type PayoutBatchStatus = (typeof PAYOUT_BATCH_STATUSES)[number];

// Exported (PC-56 HARDEN-2): trg_payout_batch_moves mirrors this table plus ONE named edge real code writes (approved → executed in one
// persist) — 0270 (FOLLOW-13) refused 0268's admin open → approved | returned; follow13-0270.spec.ts and harden2-0268.spec.ts compare.
export const PAYOUT_BATCH_TRANSITIONS: Readonly<Record<PayoutBatchStatus, readonly PayoutBatchStatus[]>> = {
  open: ['executing', 'failed'],
  // The approval plane. Note what is ABSENT: pending_approval cannot reach 'executing' directly, so no
  // code path — including a future one written by somebody who has not read W146 — can disburse a batch
  // that was never signed. That is the whole point of putting the gate in the machine.
  pending_approval: ['approved', 'rejected', 'expired'],
  approved: ['executing', 'failed'],
  rejected: [],
  expired: [],
  executing: ['executed', 'failed'],
  executed: [],
  failed: [],
};
// PC-56 FOLLOW-12: no code writes the admin realm's two edges any more (admin-api payout-ops refuses by name and mirrors THIS table in
// apps/admin-api/src/modules/payout-ops/domain/payout-batch.state.ts, drift-checked by follow12-batch-state-mirror.spec.ts).
// PC-56 FOLLOW-13 (0270): the database refuses them too, for every role, and kv_admin lost the columns they wrote (F12-2).

export class IllegalPayoutBatchTransitionError extends DomainError {
  constructor(from: PayoutBatchStatus, to: PayoutBatchStatus) {
    super('PAYOUT_BATCH_ILLEGAL_TRANSITION', `Cannot move payout batch from ${from} to ${to}`, 409, { from, to });
  }
}

/** PC-56 FOLLOW-12 (HARDEN-2 F3) · the legacy sweep's move open → executing. Its writer (`runBatch`) was deleted in FOLLOW-1a and
 *  0174's ck_payout_batch_approval_evidence refuses it in the database; the edge stays in the table above because 0268's trigger
 *  mirrors it (harden2-0268.spec.ts). The domain now refuses it BY NAME: an open run batch reaches `executing` only after it has
 *  been signed, and nothing in this code base can sign an open batch (FOLLOW-12). */
export class PayoutBatchNotApprovedError extends DomainError {
  constructor(from: PayoutBatchStatus) {
    super('PAYOUT_BATCH_NOT_APPROVED', `A ${from} payout batch cannot start executing: only a signed (approved) batch runs`, 409, { from });
  }
}
/** Starting a run is legal only from a signed batch. */
export function assertMayStartExecuting(from: PayoutBatchStatus): void {
  if (from !== 'approved') throw new PayoutBatchNotApprovedError(from);
}

export function canTransition(from: PayoutBatchStatus, to: PayoutBatchStatus): boolean {
  return PAYOUT_BATCH_TRANSITIONS[from].includes(to);
}
export function assertTransition(from: PayoutBatchStatus, to: PayoutBatchStatus): void {
  if (!canTransition(from, to)) throw new IllegalPayoutBatchTransitionError(from, to);
}
export function isTerminal(s: PayoutBatchStatus): boolean { return PAYOUT_BATCH_TRANSITIONS[s].length === 0; }

/** Is this batch inside the tenant approval plane (as opposed to a platform sweep)? */
export function isApprovalPlane(s: PayoutBatchStatus): boolean {
  return s === 'pending_approval' || s === 'approved' || s === 'rejected' || s === 'expired';
}

/* ------------------------------------------------------------------------------------------------
 * PC-56 FOLLOW-15 R-1 · THE RUN-BATCH SUBMIT — the money's owner names its maker (migration 0272)
 * ---------------------------------------------------------------------------------------------- */

/** The batch types born `open` with no maker: LoanDisbursementRepository.insertBatch ('loan_disbursement') and
 *  CoopPayoutRepository.insertBatch ('coop_<purpose>'). Their money is the tenant's (build_follow15_notes.md §1). */
export function isRunBatchType(batchType: string): boolean {
  return batchType === 'loan_disbursement' || batchType.startsWith('coop_');
}

/** THE ONE CONDITIONED EDGE. It is NOT in PAYOUT_BATCH_TRANSITIONS on purpose: a bare open → pending_approval is still illegal for
 *  every role. It exists only as the submit — a run batch, its maker (a live member of the batch's tenant) and the time written once,
 *  in the same persist — and 0272's trg_payout_batch_moves admits exactly that shape (follow15-owner-signs.spec.ts compares the two). */
export const RUN_BATCH_SUBMIT_EDGE: readonly [PayoutBatchStatus, PayoutBatchStatus] = Object.freeze(['open', 'pending_approval'] as const);

export class RunBatchNotSubmittableError extends DomainError {
  constructor(code: 'RUN_BATCH_NOT_OPEN' | 'RUN_BATCH_NOT_A_RUN', from: PayoutBatchStatus, batchType: string) {
    super(code, code === 'RUN_BATCH_NOT_OPEN'
      ? `Only an open run batch with no maker can be submitted (this one is ${from})`
      : `Only a loan-disbursement or co-op run batch can be submitted (this one is ${batchType})`, 409, { from, batchType });
  }
}

/** May this batch take the submit edge? Law 5: the service asks here and never sets the status itself. A batch that already names a
 *  maker is not open in this sense: the submit names the maker once. */
export function assertMaySubmitRunBatch(from: PayoutBatchStatus, batchType: string, preparedBy: string | null): void {
  if (from !== RUN_BATCH_SUBMIT_EDGE[0] || preparedBy !== null) throw new RunBatchNotSubmittableError('RUN_BATCH_NOT_OPEN', from, batchType);
  if (!isRunBatchType(batchType)) throw new RunBatchNotSubmittableError('RUN_BATCH_NOT_A_RUN', from, batchType);
}

/* ------------------------------------------------------------------------------------------------
 * PC-56 FOLLOW-17b E-1 · AN UNDECIDED BATCH EXPIRES AT ITS CUT-OFF (migration 0274, flag payout_batch_expiry)
 * ---------------------------------------------------------------------------------------------- */

/** The expiry step for one batch, decided HERE (Law 5) and nowhere else: a `pending_approval` batch whose cut-off has passed (the same
 *  instant `windowState` calls it `locked` — no checker may decide it any more, PAYOUT_BATCH_LOCKED) moves to `expired`. Every other
 *  status answers null — above all `approved`: a signed batch is the executor's, never this clock's (F17-2) — and so does a batch with
 *  no cut-off (none is ever prepared or submitted without one since 0273; such a batch is never expired by guesswork). `now` is the
 *  DATABASE's clock, read under the row lock, so the step and the SQL that finds the batch measure the same instant. */
export function expiryStepFor(from: PayoutBatchStatus, cutOffAt: Date | null, now: Date): 'expired' | null {
  if (from !== 'pending_approval' || cutOffAt === null) return null;
  if (now.getTime() < cutOffAt.getTime()) return null;
  assertTransition(from, 'expired');
  return 'expired';
}

/* ------------------------------------------------------------------------------------------------
 * PC-56 FOLLOW-18 D-1 · AN APPROVED BATCH ALWAYS FINISHES (migration 0275, flag payout_batch_stall_release)
 * ---------------------------------------------------------------------------------------------- */

/** STALL_GRACE: how long past its `execute_at` a SIGNED batch may hold a never-sent payout before that payout leaves it, unpaid. 72 h =
 *  three times the longest retry backoff step (RETRY_BACKOFF_MINUTES' 24 h), a weekend plus a bank holiday for a payee to fix a ₹1-check
 *  failure, 864 executor ticks. 0275's payouts trigger holds the SAME number (`interval '72 hours'`; follow18-stall-release.spec.ts
 *  compares). TODO(platform setting): make it a platform setting_definitions row — read in the trigger and here — rather than a constant. */
export const PAYOUT_BATCH_STALL_GRACE_HOURS = 72;
export const PAYOUT_BATCH_STALL_GRACE_MS = PAYOUT_BATCH_STALL_GRACE_HOURS * 3_600_000;

/** The batch statuses a stuck item may leave: SIGNED, not yet closed. Never a draft (pending_approval / open: those release by their own
 *  rules), never a closed batch (executed / failed: history). */
export const STALL_RELEASE_BATCH_STATUSES: readonly PayoutBatchStatus[] = Object.freeze(['approved', 'executing'] as const);

/** The durable columns of a payout that say whether it was EVER sent (build_follow18_notes.md §0 S-4). */
export interface PayoutSendMarks {
  status: string;
  autoAttempts: number;
  gatewayPayoutId: string | null;
  failureCode: string | null;
  failureReason: string | null;
  nextRetryAt: Date | null;
}

/** NEVER SENT: still `queued`, and no mark of ever having left the queue — no counted attempt (0275: the counter never goes down and the
 *  way back into the queue must raise it, so 0 means "never out of the queue"), no provider reference, no failure, no backoff. A payout
 *  that MIGHT be in flight (processing, or one that ever was) is never never-sent. 0275's trigger checks the same five columns. */
export function neverSent(p: PayoutSendMarks): boolean {
  return p.status === 'queued' && p.autoAttempts === 0 && p.gatewayPayoutId === null && p.failureCode === null
    && p.failureReason === null && p.nextRetryAt === null;
}

/** Is this batch STALLED — signed, and more than the grace past its execute_at on the DATABASE clock? A batch with no execute_at is never
 *  stalled by guesswork (none is prepared or submitted without one since 0273). */
export function isStalledBatch(status: PayoutBatchStatus, executeAt: Date | null, now: Date): boolean {
  if (!STALL_RELEASE_BATCH_STATUSES.includes(status) || executeAt === null) return false;
  return now.getTime() > executeAt.getTime() + PAYOUT_BATCH_STALL_GRACE_MS;
}

/** The stall-release step for ONE payout of ONE batch, decided HERE (Law 5) and nowhere else: a never-sent payout of a stalled batch is
 *  'release' (batch_id → NULL; it STAYS queued — no payout status moves, so payout.state.ts is not asked); anything else is null. */
export function stallReleaseFor(batch: { status: PayoutBatchStatus; executeAt: Date | null }, payout: PayoutSendMarks, now: Date): 'release' | null {
  return isStalledBatch(batch.status, batch.executeAt, now) && neverSent(payout) ? 'release' : null;
}
