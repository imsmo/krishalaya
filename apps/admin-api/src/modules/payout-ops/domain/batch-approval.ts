// apps/admin-api/src/modules/payout-ops/domain/batch-approval.ts · W066/W067's gate, PURE (PC-56 ADMIN-6b).
//
// ---------------------------------------------------------------------------
// WHAT THIS REPLACES: A BATCH THAT WAS A REPORT PRETENDING TO BE A CONTROL
// ---------------------------------------------------------------------------
// Before 0114 a payout batch was a bookkeeping envelope written AFTER the fact: `PayoutBatchService.runBatch` opened
// one, claimed queued payouts into it, disbursed them, and recorded the total. There was no approval step anywhere in
// that sequence, no columns to record one, and the executor that actually moves money
// (`payout-execution.cadence-job.ts`, every 5 minutes) never looked at a batch at all.
//
// So W066's "every batch checker-approved before execution" and W067's "Approve & execute · maker Priya S. ≠ checker
// (you) enforced" described a control that existed in neither the schema nor the code. This module is the state machine
// that makes the batch a gate, and 0114's trigger is what makes it one even if this module is bypassed.
//
// PC-56 FOLLOW-12 · THE CONSOLE OBEYS THE BATCH STATE MACHINE TOO. The approve / return gate below used to act on an `open` batch:
// 0143's CHECKs refused both writes (approve: ck_payout_batch_decision_shape; return without a maker: ck_payout_batch_plane), and
// kv_admin, which holds no BYPASSRLS, could not even see the row without `app.tenant_id`. The lead's decision: the platform console
// does not get a back door around the two-person rule. It may decide ONLY a `pending_approval` batch (`payout-batch.state.ts`, the
// mirror of the api's machine), never its maker's — and a lawful admin write for that decision does not exist without widening a
// CHECK (decided_by REFERENCES users, and an operator has no users row; ck_payout_batch_decision_shape needs decided_by; 0268
// writes approved_by_admin_id only on open → approved). That widening is the lead's and the founder's to choose, so the last answer
// of each gate is the NAMED refusal PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE, and nothing is written. build_follow12_notes.md §STOP.
import { isSecondPerson } from '../../../core/approval/two-person-rule';
import { PayoutBatchRefusal } from './payout-ops.errors';
import {
  DECIDABLE_STATUS, PAYOUT_BATCH_TRANSITIONS, STORED_BATCH_STATUSES, canTransition,
} from './payout-batch.state';

/** Every status a stored batch can carry — the machine's eight plus 0114's legacy `returned`. The list filter's enum. */
export const BATCH_STATUSES = STORED_BATCH_STATUSES;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

/** The states from which money may leave. Written as its own exported constant rather than inlined into a comparison,
 *  because it is the single most important fact in this module and the SQL claim gate in apps/api has to agree with it
 *  exactly — a disagreement between the two would either strand a run or open the door. */
export const EXECUTABLE_STATUSES: readonly BatchStatus[] = Object.freeze(['approved', 'executing']);

export interface BatchRow {
  id: string;
  tenantId: string | null;
  batchType: string;
  totalMinor: bigint;
  count: number;
  status: string;
  executedAt: string | null;
  openedByAdminId: string | null;
  /** The tenant plane's maker (users.id) — one half of the two-person rule. */
  preparedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  approvedByAdminId: string | null;
  approvedAt: string | null;
  returnedByAdminId: string | null;
  returnedAt: string | null;
  returnReason: string | null;
  preflight: Record<string, unknown> | null;
  preflightAt: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------------------------------------ */
/* THE DECISION GATES (write side) — each returns the FIRST refusal, by name                         */
/* ------------------------------------------------------------------------------------------------ */

/** A return needs a reason a human wrote and can be read by the person whose work was refused. 20 characters, matching 0114's
 *  ck_payout_batch_return_reason and 0143's ck_payout_batch_decision_note: "no" is not a review. */
export const RETURN_REASON_MIN = 20;

/** Approve. Order: the state (only pending_approval), then the two people (the operator is not the maker, and a batch with no
 *  recorded maker cannot prove a second person — HARDEN-2's unconditional rule, the api's `approvalRefusal`), then the honest end:
 *  no lawful platform write exists for pending_approval → approved (see the header). Never returns "go". */
export function adminApprovalRefusal(i: { status: string; preparedBy: string | null; approverAdminId: string }): PayoutBatchRefusal {
  if (i.status !== DECIDABLE_STATUS || !canTransition(i.status, 'approved')) return 'PAYOUT_BATCH_NOT_PENDING';
  if (!i.approverAdminId || !i.preparedBy || i.preparedBy === i.approverAdminId) return 'PAYOUT_BATCH_SAME_PERSON';
  return 'PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE';
}

/** Return to maker. Only a pending_approval batch could be returned (an open run batch has no maker to return it to), with a
 *  reason of at least RETURN_REASON_MIN trimmed characters; then the machine is asked where a return leads — it has no return
 *  edge out of pending_approval (`returnTarget` is null), so the answer is the named refusal and nothing is written. */
export function adminReturnRefusal(i: { status: string; reason: string }): PayoutBatchRefusal {
  if (i.status !== DECIDABLE_STATUS) return 'PAYOUT_BATCH_NOT_PENDING';
  if ((i.reason ?? '').trim().length < RETURN_REASON_MIN) return 'PAYOUT_BATCH_NOTE_TOO_SHORT';
  // `returnTarget('pending_approval')` is null: the machine has no return edge, so there is nowhere lawful to send the batch.
  return 'PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE';
}

/** The sentence the server sends with each refusal (the console renders its own i18n copy from the code). */
export const REFUSAL_MESSAGE: Record<PayoutBatchRefusal, string> = {
  PAYOUT_BATCH_NOT_FOUND: 'no such payout batch in this tenant',
  PAYOUT_BATCH_NOT_PENDING: 'only a batch awaiting approval (pending_approval) can be decided; this one is not',
  PAYOUT_BATCH_SAME_PERSON: 'the person who prepared this batch cannot decide it, and a batch with no recorded maker cannot be decided',
  PAYOUT_BATCH_NOTE_TOO_SHORT: `a return needs at least ${RETURN_REASON_MIN} characters explaining what the maker should change`,
  PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE:
    "a tenant's payout batch is decided by a second person in that organisation; the platform console has no lawful way to sign or return it",
};

/* ------------------------------------------------------------------------------------------------ */
/* THE DECISION PANEL (read side) — what the console DRAWS                                           */
/* ------------------------------------------------------------------------------------------------ */

/** No kind draws a control: after FOLLOW-12 the console can only explain. Each kind is the read-side twin of a refusal above. */
export type ApprovalState =
  | { kind: 'not_pending'; status: string }
  | { kind: 'needs_other_operator' }
  | { kind: 'platform_cannot_decide' };

export interface ApprovalInputs { status: string; preparedBy: string | null; viewerAdminId: string | null }

export function approvalState(i: ApprovalInputs): ApprovalState {
  if (i.status !== DECIDABLE_STATUS) return { kind: 'not_pending', status: i.status };
  if (!i.preparedBy || !isSecondPerson(i.preparedBy, i.viewerAdminId)) return { kind: 'needs_other_operator' };
  return { kind: 'platform_cannot_decide' };
}

/* ------------------------------------------------------------------------------------------------ */
/* WHAT THE SCREEN SAYS ABOUT A BATCH                                                                */
/* ------------------------------------------------------------------------------------------------ */

/** The header badge. `awaiting_checker` is a DERIVED state: a batch is `pending_approval` in the database and awaiting a checker
 *  (in its own organisation) on the console. An `open` batch is a run batch (loan disbursement, co-op) that nobody has prepared
 *  for a decision — `unsigned_run`, not "awaiting checker": no checker anywhere can sign it as it stands. */
export type BatchPhase =
  | 'unsigned_run' | 'awaiting_checker' | 'approved' | 'rejected' | 'expired' | 'returned' | 'executing' | 'executed' | 'failed'
  | 'unknown';

export function batchPhase(status: string): BatchPhase {
  switch (status) {
    case 'open': return 'unsigned_run';
    case 'pending_approval': return 'awaiting_checker';
    case 'approved': return 'approved';
    case 'rejected': return 'rejected';
    case 'expired': return 'expired';
    case 'returned': return 'returned';
    case 'executing': return 'executing';
    case 'executed': return 'executed';
    case 'failed': return 'failed';
    default: return 'unknown';
  }
}

/** Re-exported for the mirror spec. */
export { PAYOUT_BATCH_TRANSITIONS };


/** Money the batch has ACTUALLY moved, versus money it was approved for.
 *
 *  `payout_batches.total_minor` is incremented by `addSettled` on each SUCCESSFUL disbursement — so on an executed
 *  batch it is what left, and on an open one it is 0. The figure a checker signs is the Σ of the payouts inside it,
 *  which is a different number from a different table. Both are reported and labelled, because a screen showing one
 *  under the heading of the other is how "₹4,82,120 executed" comes to mean "₹4,82,120 was attempted".
 */
export interface BatchMoney {
  /** Σ amount_minor over the payouts in the batch — the figure under review. */
  requestedMinor: bigint;
  /** `payout_batches.total_minor` — what the run recorded as settled. */
  settledMinor: bigint;
  /** True once the batch has run and the two disagree: some payouts failed. */
  shortfall: boolean;
  shortfallMinor: bigint;
}

export function batchMoney(status: string, requestedMinor: bigint, settledMinor: bigint): BatchMoney {
  // Before execution the settled figure is meaningfully zero rather than a shortfall, so the comparison is only made
  // on a batch that has finished. An 'executing' batch is mid-run and a partial total there is expected, not a finding.
  const finished = status === 'executed' || status === 'failed';
  const diff = requestedMinor - settledMinor;
  return {
    requestedMinor,
    settledMinor,
    shortfall: finished && diff > 0n,
    shortfallMinor: finished && diff > 0n ? diff : 0n,
  };
}

