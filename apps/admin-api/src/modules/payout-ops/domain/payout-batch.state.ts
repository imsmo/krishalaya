// apps/admin-api/src/modules/payout-ops/domain/payout-batch.state.ts · the payout BATCH state machine, as the platform console
// reads it (PC-56 FOLLOW-12, Law 5).
//
// A MIRROR, NOT A SECOND MACHINE. The machine lives in apps/api/src/modules/payments/domain/payout-batch.state.ts
// (PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_TRANSITIONS) and 0268's trg_payout_batch_moves enforces it in the database. admin-api is a
// separate deployable and never imports tenant-realm code (Law 11), so the two exported constants are COPIED here character for
// character, and `__tests__/follow12-batch-state-mirror.spec.ts` imports the api's table and fails if a single edge drifts.
//
// THE DECISION THIS FILE CARRIES (FOLLOW-12, the lead as product owner): the god-mode console does not get a back door around the
// two-person rule. It follows the tenant plane's machine — it may only ever decide a batch in `pending_approval`, and it has no
// edge of its own. The admin edges 0268 still admits (open → approved | returned) are NOT used by any code after this wave.
export const PAYOUT_BATCH_STATUSES = ['open', 'pending_approval', 'approved', 'rejected', 'expired', 'executing', 'executed', 'failed'] as const;
export type PayoutBatchStatus = (typeof PAYOUT_BATCH_STATUSES)[number];

export const PAYOUT_BATCH_TRANSITIONS: Readonly<Record<PayoutBatchStatus, readonly PayoutBatchStatus[]>> = {
  open: ['executing', 'failed'],
  pending_approval: ['approved', 'rejected', 'expired'],
  approved: ['executing', 'failed'],
  rejected: [],
  expired: [],
  executing: ['executed', 'failed'],
  executed: [],
  failed: [],
};

/** 0114's own status. It is in ck_payout_batch_status (re-admitted by 0174) and a batch returned before FOLLOW-12 stays readable,
 *  but it is not in the machine: nothing moves INTO it any more, and it is terminal in 0268's trigger. */
export const LEGACY_BATCH_STATUSES = ['returned'] as const;

/** Every status a stored batch can carry (the read side: the list filter, the phase badge). */
export const STORED_BATCH_STATUSES = [...PAYOUT_BATCH_STATUSES, ...LEGACY_BATCH_STATUSES] as const;
export type StoredBatchStatus = (typeof STORED_BATCH_STATUSES)[number];

export function isMachineStatus(s: string): s is PayoutBatchStatus {
  return (PAYOUT_BATCH_STATUSES as readonly string[]).includes(s);
}

export function canTransition(from: string, to: string): boolean {
  return isMachineStatus(from) && isMachineStatus(to) && PAYOUT_BATCH_TRANSITIONS[from].includes(to);
}

/** The only state a decision (by anybody) is taken from — the tenant plane's W146 gate. */
export const DECIDABLE_STATUS: PayoutBatchStatus = 'pending_approval';

/** Where a "return to maker" would lead from `from`, read from the machine. The machine has no return edge out of
 *  pending_approval (its exits are approved | rejected | expired, and 'draft' is not a status), so this is null for every state.
 *  It is a function rather than a constant so the day the machine grows a return edge, the console's answer changes with it. */
export function returnTarget(from: string): PayoutBatchStatus | null {
  if (from !== DECIDABLE_STATUS) return null;
  const back = PAYOUT_BATCH_TRANSITIONS[DECIDABLE_STATUS].filter((s) => s === 'open');
  return back[0] ?? null;
}
