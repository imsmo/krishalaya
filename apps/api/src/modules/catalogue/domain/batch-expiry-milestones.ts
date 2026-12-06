// modules/catalogue/domain/batch-expiry-milestones.ts · PC-56 FOLLOW-14 F13-5 — EXPIRY REMINDERS ARE MILESTONES, NOT A DAILY DRIP.
//
// A store batch gets AT MOST ONE reminder per milestone: 7 days before its expiry date, 1 day before, and on the expiry day itself — three
// in its whole life, never one a day. The day is the India calendar day (core/jobs/date-window.ts istCalendarDay): a batch's expiry date
// is a whole day in the seller's calendar. The clock claims only batches whose expiry date is exactly one of today + milestone; a day the
// clock does not run is a milestone skipped, never a burst later ("at most one", not "exactly one").
// Durability: the (batch, milestone) pair is recorded in `batch_expiry_reminders` (0271) in the SAME transaction as the outbox event, so
// a re-run the same day — or any later day — writes nothing for a milestone already sent. The outbox event id changes on every write,
// so it could never be the dedupe key.
//
// TODO(tenant setting): the milestones are a platform constant for now. A tenant (or a seller) may want 30 / 7 / 1 for slow-moving
// stock; that belongs in tenant settings (Law 6), with this list as its default.
import { addDays } from '../../../core/jobs/date-window';

/** Days before the expiry date at which a reminder is due. Each is ONE reminder in a batch's life. */
export const BATCH_EXPIRY_MILESTONE_DAYS = [7, 1, 0] as const;
export type BatchExpiryMilestone = (typeof BATCH_EXPIRY_MILESTONE_DAYS)[number];

/** The expiry dates due on `today` (an IST calendar day): one per milestone, e.g. '2026-12-06' → 13/12, 07/12, 06/12. */
export function milestoneExpiryDates(today: string): string[] {
  return BATCH_EXPIRY_MILESTONE_DAYS.map((d) => addDays(today, d));
}

/** The milestone a batch expiring on `expiryDate` reaches on `today`, or null when today is not one of its milestone days. */
export function milestoneOn(expiryDate: string, today: string): BatchExpiryMilestone | null {
  for (const d of BATCH_EXPIRY_MILESTONE_DAYS) if (addDays(today, d) === expiryDate) return d;
  return null;
}
