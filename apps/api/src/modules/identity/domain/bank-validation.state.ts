// modules/identity/domain/bank-validation.state.ts · PC-56 KYC-1b (E-3, Law 5) · THE ₹1 BANK-ACCOUNT CHECK, AS A STATE MACHINE.
//
//   requested ──(vendor accepted: fav_… id)──▶ created ──(completed · active · our name rule passes)──▶ verified
//       │                                         ├──(completed · active · name rule fails / no name)──▶ name_mismatch ──▶ manual_approved
//       │                                         │                                                                    └─▶ manual_rejected
//       │                                         ├──(completed · account_status invalid)──────────────▶ invalid
//       └──(vendor refused / unreachable)──▶ failed ◀──(vendor status failed)──────┘
//
// Terminal: verified, failed, invalid, manual_approved, manual_rejected. 0255's trigger enforces the same moves underneath, and the
// second-person rule on the two manual decisions. `outcomeOf` is the ONE mapping from a vendor result to a status: `failed` or an
// `invalid` account is never verified, whatever else the payload says; a completed check verifies only when OUR name rule passed.
import { DomainError } from '../../../shared/errors/app-error';

export const BANK_VALIDATION_STATUSES = ['requested', 'created', 'verified', 'name_mismatch', 'failed', 'invalid', 'manual_approved', 'manual_rejected'] as const;
export type BankValidationStatus = (typeof BANK_VALIDATION_STATUSES)[number];

const TRANSITIONS: Readonly<Record<BankValidationStatus, readonly BankValidationStatus[]>> = Object.freeze({
  requested: ['created', 'failed'],
  created: ['verified', 'name_mismatch', 'failed', 'invalid'],
  name_mismatch: ['manual_approved', 'manual_rejected'],
  verified: [], failed: [], invalid: [], manual_approved: [], manual_rejected: [],
});

export class IllegalBankValidationTransitionError extends DomainError {
  constructor(from: string, to: string) { super('BANK_VALIDATION_ILLEGAL_TRANSITION', `Cannot move the bank check ${from}→${to}`, 409, { from, to }); }
}

export function canBankValidationTransition(from: BankValidationStatus, to: BankValidationStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}
export function assertBankValidationTransition(from: BankValidationStatus, to: BankValidationStatus): void {
  if (!canBankValidationTransition(from, to)) throw new IllegalBankValidationTransitionError(from, to);
}
export function isTerminalBankValidation(s: BankValidationStatus): boolean { return TRANSITIONS[s].length === 0; }
/** The statuses that open the payout gate (with `penny_verified_at`): ONLY these two. */
export function bankValidationPasses(s: BankValidationStatus): boolean { return s === 'verified' || s === 'manual_approved'; }

/** A vendor result, already mapped (no registered name in here — the name rule's verdict only). */
export interface BankValidationResult {
  vendorStatus: 'created' | 'completed' | 'failed';
  accountStatus: 'active' | 'invalid' | null;
  nameMatch: boolean;                  // OUR rule (domain/name-match.ts), never the vendor's score
}
export type BankValidationOutcome =
  | { status: 'created' }
  | { status: 'verified' }
  | { status: 'name_mismatch' }
  | { status: 'invalid'; reason: 'account_invalid' }
  | { status: 'failed'; reason: string };

/** Vendor result → the next status. Order matters and is the point: failed, then invalid, then the name, then (only then) verified. */
export function outcomeOf(r: BankValidationResult, failureReason?: string | null): BankValidationOutcome {
  if (r.vendorStatus === 'failed') return { status: 'failed', reason: (failureReason ?? 'vendor_failed').slice(0, 80) };
  if (r.vendorStatus === 'created') return { status: 'created' };
  if (r.accountStatus === 'invalid') return { status: 'invalid', reason: 'account_invalid' };
  if (r.accountStatus !== 'active') return { status: 'failed', reason: 'account_status_unknown' };
  return r.nameMatch ? { status: 'verified' } : { status: 'name_mismatch' };
}

/** The name result written on `bank_accounts.penny_name_result` for a status (null = not decided yet). */
export function pennyNameResultFor(s: BankValidationStatus): 'match' | 'mismatch' | 'manual_approved' | 'manual_rejected' | null {
  switch (s) {
    case 'verified': return 'match';
    case 'name_mismatch': return 'mismatch';
    case 'manual_approved': return 'manual_approved';
    case 'manual_rejected': return 'manual_rejected';
    default: return null;
  }
}

/** A manual decision on a name mismatch — every refusal at once, by name. The DB trigger says the same (23514). */
export type BankReviewRefusal = 'NOT_A_MISMATCH' | 'OWN_ACCOUNT' | 'MAKER_IS_CHECKER' | 'NO_PERMISSION' | 'NOTE_REQUIRED';
export const BANK_REVIEW_MIN_NOTE = 20;
export function bankReviewRefusals(v: { status: BankValidationStatus; userId: string | null; requestedBy: string }, actor: { userId: string; canReview: boolean }, note: string | null | undefined): BankReviewRefusal[] {
  const r: BankReviewRefusal[] = [];
  if (!actor.canReview) r.push('NO_PERMISSION');
  if (v.status !== 'name_mismatch') r.push('NOT_A_MISMATCH');
  if (v.userId !== null && actor.userId === v.userId) r.push('OWN_ACCOUNT');
  if (actor.userId === v.requestedBy) r.push('MAKER_IS_CHECKER');
  if ((note ?? '').replace(/\s+/g, ' ').trim().length < BANK_REVIEW_MIN_NOTE) r.push('NOTE_REQUIRED');
  return r;
}

/** E-4 · what the person / the desk is told about an account, BY NAME: verified, or BANK_NOT_VERIFIED with the plain reason. With the
 *  switch OFF an unverified account says `switched_off` — never "pending", never auto-verified (OFF-as-OFF). */
export type BankGateReason = 'switched_off' | 'not_checked' | 'in_progress' | 'name_mismatch' | 'failed' | 'invalid' | 'rejected';
export interface BankGateView { verified: boolean; code: 'BANK_VERIFIED' | 'BANK_NOT_VERIFIED'; reason: BankGateReason | null }
export function bankGateView(a: { pennyVerifiedAt: Date | string | null; pennyNameResult: string | null }, latest: BankValidationStatus | null, switchOn: boolean): BankGateView {
  if (a.pennyVerifiedAt && (a.pennyNameResult === 'match' || a.pennyNameResult === 'manual_approved')) return { verified: true, code: 'BANK_VERIFIED', reason: null };
  const no = (reason: BankGateReason): BankGateView => ({ verified: false, code: 'BANK_NOT_VERIFIED', reason });
  if (latest === 'name_mismatch') return no('name_mismatch');
  if (latest === 'manual_rejected') return no('rejected');
  if (latest === 'invalid') return no('invalid');
  if (!switchOn) return no('switched_off');
  if (latest === 'requested' || latest === 'created') return no('in_progress');
  if (latest === 'failed') return no('failed');
  return no('not_checked');
}
