// modules/memberships/domain/user-membership.state.ts · the user_memberships.status state machine (Law 5).
// Mirrors the documented values in db/migrations/0015_audit_additions.sql (user_memberships.status):
//   active | past_due | cancelled | expired
import { DomainError } from '../../../shared/errors/app-error';

export const MEMBERSHIP_STATUSES = ['active', 'past_due', 'cancelled', 'expired'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

const TRANSITIONS: Readonly<Record<MembershipStatus, readonly MembershipStatus[]>> = Object.freeze({
  active:    ['past_due', 'cancelled', 'expired'],
  past_due:  ['active', 'cancelled', 'expired'],   // renewed (active) or lapses
  cancelled: [],
  expired:   [],
});

export class IllegalMembershipTransitionError extends DomainError {
  constructor(from: string, to: string) { super('MEMBERSHIP_ILLEGAL_TRANSITION', `Cannot move membership ${from}→${to}`, 409, { from, to }); }
}
export function canTransition(from: MembershipStatus, to: MembershipStatus): boolean { return TRANSITIONS[from]?.includes(to) ?? false; }
export function assertTransition(from: MembershipStatus, to: MembershipStatus): void { if (!canTransition(from, to)) throw new IllegalMembershipTransitionError(from, to); }
/** Whether the member currently enjoys the tier's benefits (active, or in the grace window). */
export function hasBenefits(s: MembershipStatus): boolean { return s === 'active' || s === 'past_due'; }
export function isLive(s: MembershipStatus): boolean { return s === 'active' || s === 'past_due'; }

/* ------------------------------------------------------------------------------------------------
 * PC-56 FOLLOW-11 R-1 (FOLLOW-7 S-4) · THE LAPSE RULE — dark behind `membership_auto_lapse` (0269, OFF)
 * ---------------------------------------------------------------------------------------------- */

/** The grace a member keeps after `current_period_end` before the membership lapses. A NAMED CONSTANT: no membership rule lives in
 *  `setting_definitions` yet. TODO(memberships.grace_days): move to a platform setting `memberships.grace_days` (scope platform, default
 *  7) once the settings desk holds membership rules — the founder's to confirm (FOLLOW-11 R-1). */
export const MEMBERSHIP_GRACE_DAYS = 7;

/** `YYYY-MM-DD` plus `n` whole days, in UTC (a date has no time zone). */
export function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The ONE move the lapse clock may make for a membership on `todayIso`, or null. Days are whole UTC dates:
 *   • active,   today >  period end              → past_due (the day after the paid period ends);
 *   • past_due, today >  period end + grace      → expired  (day 8 with the 7-day grace);
 *   • active,   today >  period end + grace      → expired  directly (a backlog row the clock first meets after its grace: ONE
 *     transition and one notice, not two in the same hour — active → expired is already a legal move);
 *   • anything else (not live, no period end, not yet due)                 → null.
 * A renewal during grace (UserMembership.renew) moves the period end forward and the status back to active — this rule then has
 * nothing to do until the new period ends.
 */
export function lapseStepFor(status: MembershipStatus, periodEndIso: string | null, todayIso: string, graceDays: number = MEMBERSHIP_GRACE_DAYS): MembershipStatus | null {
  if (!periodEndIso || !isLive(status)) return null;
  if (todayIso > addDaysIso(periodEndIso, graceDays)) return 'expired';
  if (status === 'active' && todayIso > periodEndIso) return 'past_due';
  return null;
}
