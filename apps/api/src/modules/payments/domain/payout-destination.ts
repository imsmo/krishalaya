// modules/payments/domain/payout-destination.ts · THE ₹1 GATE ON EVERY PAYOUT DESTINATION (PC-56 FOLLOW-1a, founder D-1/D-2).
//
// **WHAT WAS TRUE.** 0255 (KYC-1b) made `kv_bank_account_verified()` "the ONE gate read by every payout pre-flight" — batch
// pre-flight, loans, co-op payouts, go-live, earnings, the admin pre-flight. A member's OWN withdrawal (`POST /v1/payouts`)
// was not on that list: `requestPayout` checked role KYC and ownership, `execute` read only the vault token, the cadence
// claim passed every unbatched payout, and the DB trigger looked only at batches. So the money most often moved — a
// farmer's own withdrawal — went to an account that had never passed the ₹1 check or the name rule.
//
// **WHAT IS TRUE NOW.** One pure verdict, read in two places in the service (before the debit; again under the row lock
// before the gateway call), with the SAME rule enforced by 0257's trigger on `queued → processing` (the guarantee) and by
// the claim's predicate (the manners). The rule is 0255's, unchanged — `penny_verified_at` landed AND the name rule passed
// (`match`, or a second person's `manual_approved`) — plus one refusal that only refuses MORE: the account must still be
// active (`deleted_at IS NULL`). DPDP erasure (0245) soft-deletes the account and destroys the vault token but leaves the
// penny columns, so `kv_bank_account_verified()` alone still reads TRUE on an erased account.
//
// No purpose is exempt (D-2). A UPI destination has no ₹1 check (VPA validation is a later wave), so it reads NOT
// verified and waits — stated, not loosened.

export type DestinationRefusal = 'not_verified' | 'inactive' | 'missing';

export interface DestinationRow {
  /** `kv_bank_account_verified(penny_verified_at, penny_name_result)` — the database's own answer, never re-derived here. */
  verified: boolean;
  /** `deleted_at IS NULL`. */
  active: boolean;
}

export type DestinationVerdict = { allowed: true } | { allowed: false; reason: DestinationRefusal };

/** May money go to this destination? A missing row refuses; an inactive row refuses before its penny state is read. */
export function destinationVerdict(row: DestinationRow | null | undefined): DestinationVerdict {
  if (!row) return { allowed: false, reason: 'missing' };
  if (!row.active) return { allowed: false, reason: 'inactive' };
  if (!row.verified) return { allowed: false, reason: 'not_verified' };
  return { allowed: true };
}

/** The `failure_code` written on a claimed payout refused under the lock (then reversed: the money goes back). */
export const DESTINATION_REFUSED_FAILURE_CODE = 'bank_account_not_verified';
