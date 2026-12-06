// core/jobs/clock-cadence.ts · PC-56 HOTFIX-5 · B1 (founder D2) — THE CADENCE TABLE FOR THE ORDER AND OFFER CLOCKS.
//
// `SellerConfirmTimeoutJob`, `AutoCompleteQualityWindowJob` and `ExpireOffersJob` were written, provided and exported, and registered
// NOWHERE (survey C-2 / F-1): no order ever auto-cancelled (2c's reservation held stock for ever), no delivered order ever completed (the
// farmer's escrow was never released), no offer ever expired. They are now registered in `SCHEDULED_JOB_REGISTRY` by their modules, and
// each takes its interval from THIS table — never a literal in the job class — so the founder's Law 9 review reads every money clock's
// cadence in one place. The runner (core/jobs/jobs.runner.ts) runs each under its own advisory lock, so N pods never race one sweep.
//
//   seller-confirm-timeout    every 5 min   the 24 h acceptance window (orders.acceptance_deadline) is late by at most one tick
//   quality-window-complete   every 15 min  the 24 h quality window (orders.quality_window_ends) — escrow release is not minute-critical
//   offers-expire             every 5 min   an offer's expires_at (72 h default) is late by at most one tick
//   group-lots-deadline       every 15 min  PC-56 STORE-3c · B8 (founder D3): an unfilled `pledging` group lot past its pledge_deadline is
//                                           cancelled (`target_missed`) — no money moves; a lot closes at most one tick late
//   dispute-seller-response-timeout  every 15 min  PC-56 HOTFIX-7 · B23 (survey STORE-5 C-6 / F-10): a dispute still `open` past its
//                                           `seller_respond_by` (raised + 48 h) moves to `under_review` (a moderator picks it up) and emits
//                                           `disputes.dispute_under_review` — no money moves, no notice is sent (nothing maps the event to a
//                                           template); the 48 h window is late by at most one tick
//   dispute-sla-escalation    every 60 min  PC-56 HOTFIX-7 · B23: an active dispute (open / seller_responded / under_review) past its `sla_due_at`
//                                           (raised + 7 d) moves to `escalated` and emits `disputes.dispute_escalated` (the support module opens a
//                                           P1 ticket, idempotent per dispute) — no money moves, no notice; the 7-day SLA is late by at most an hour
//   review-prompts            every 60 min  PC-56 STORE-5a · B3 (founder D3, survey C-4 / F-10): ONE `review.prompt` per recorded eligibility (an
//                                           order or booking completed within the last 7 days, its window still open) and ONE `review.reminder`
//                                           `reviews.reminder_after_days` after the invite while the window is open and nobody has reviewed the
//                                           order — no money moves; an invite is late by at most an hour
//   trace-anchor              every 24 h    PC-56 STORE-5b · D3 (founder Q14, survey C-3 / F-9): the DAILY PLATFORM SEAL — every lot whose chain
//                                           head is not what its seal stamps (never sealed, or events added since) is re-sealed (`blockchain_anchor`,
//                                           `anchored_at`, `anchored_event_count`), per organisation with `traceability` ON; audited per lot
//                                           (`trace.lot_sealed`) — no money moves; a new event waits at most a day ("not yet sealed")
//   certificate-expiry        every 24 h    PC-56 STORE-5b · D1 (survey C-5): a VERIFIED certificate past its `valid_until` flips to `expired`
//                                           (`catalogue.certificate_expired` — no consumer needed: the badge rule reads the certificate at read
//                                           time); flag-independent (expiry is a fact) — no money moves; the public read already says "expired"
//                                           the day validity passes, before this clock runs
//   batch-expiry-alerts       every 6 h     PC-56 FOLLOW-10b P-2 (FOLLOW-7 S-2): `catalogue.batch_expiring` reminders to the outbox — behind
//                                           `batch_expiry_alerts` (0267, OFF: no query at all while OFF) — no money moves. FOLLOW-14 F13-5:
//                                           at most ONE per batch per milestone (7 days before expiry, 1 day before, on the day; IST days),
//                                           deduped durably in batch_expiry_reminders (0271), so a repeat tick is a no-op. Every 6 h (was
//                                           24 h) because a milestone is a single DAY: a 24 h timer that drifts across midnight could skip one
//   equipment-booking-confirm-timeout  every 15 min  PC-56 FOLLOW-10b P-3 (FOLLOW-7 S-3, OPS4-B15): a hire still `requested` | `quoted`
//                                           past its `scheduled_at` is cancelled (`confirm_timeout`, through equipment-booking.state.ts) —
//                                           behind `equipment_booking_timeout` (0267, OFF) — no money moves (no escrow before `confirmed`)
//   membership-lapse          every 60 min  PC-56 FOLLOW-11 R-1 (FOLLOW-7 S-4): a membership past its `current_period_end` moves
//                                           active → past_due (the day after) and past_due → expired after the 7-day grace, through
//                                           user-membership.state.ts, one notice each — behind `membership_auto_lapse` (0269, OFF: no
//                                           query while OFF) — no money moves (no auto-charge); a move is late by at most an hour
//   payout-batch-expiry       every 15 min  PC-56 FOLLOW-17b E-1 (MONEY-ADJACENT, Law 9; 0274): a pending_approval payout batch whose
//                                           cut_off_at has passed undecided moves to expired (payout-batch.state.ts) and its payouts go
//                                           back to the queue, unpaid, as a rejection sends them — behind `payout_batch_expiry` (0274, OFF:
//                                           no query while OFF) — no money moves; approved batches are never touched; an undecided batch
//                                           holds its type's uq_payout_batch_pending slot at most one tick past its cut-off
//   payout-batch-stall-release every 60 min PC-56 FOLLOW-18 D-1 (MONEY TERRITORY, Law 9; 0275): a payout that was NEVER SENT, queued in a
//                                           SIGNED batch more than 72 h past its execute_at, leaves the batch unpaid (still queued, for a new
//                                           two-person batch); the existing close then finishes the batch — behind `payout_batch_stall_release`
//                                           (0275, OFF: no query while OFF) — no money moves; the payouts trigger refuses any payout that
//                                           might be in flight; hourly is ample against a 72 h grace
//   payout-reconciliation every 15 min      PC-56 FOLLOW-19 R-2 (MONEY TERRITORY, Law 9; no migration): a payout resting in `processing`
//                                           longer than 30 min is looked up at the provider, READ ONLY; a DEFINITIVE provider state settles it
//                                           through the webhook's own path, anything else changes nothing — behind `payout_reconciliation`
//                                           (seed core/0009, OFF: no query and no provider call while OFF); it never creates or re-sends a payout
export const CLOCK_CADENCE_MS = Object.freeze({
  'seller-confirm-timeout': 5 * 60_000,
  'quality-window-complete': 15 * 60_000,
  'offers-expire': 5 * 60_000,
  'group-lots-deadline': 15 * 60_000,
  'dispute-seller-response-timeout': 15 * 60_000,
  'dispute-sla-escalation': 60 * 60_000,
  'review-prompts': 60 * 60_000,
  'trace-anchor': 24 * 60 * 60_000,
  'certificate-expiry': 24 * 60 * 60_000,
  'batch-expiry-alerts': 6 * 60 * 60_000,
  'equipment-booking-confirm-timeout': 15 * 60_000,
  'membership-lapse': 60 * 60_000,
  'payout-batch-expiry': 15 * 60_000,
  'payout-batch-stall-release': 60 * 60_000,
  'payout-reconciliation': 15 * 60_000,
} as const);

export type ClockName = keyof typeof CLOCK_CADENCE_MS;
export const CLOCK_NAMES = Object.freeze(Object.keys(CLOCK_CADENCE_MS) as ClockName[]);

/** The registered interval for one clock. */
export function cadenceOf(name: ClockName): number { return CLOCK_CADENCE_MS[name]; }
